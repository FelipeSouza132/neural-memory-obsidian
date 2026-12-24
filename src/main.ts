import { Notice, Plugin, TFile, moment, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import { Calc, CalcClosed } from './calc/Calc';
import { pack } from './calc/jobs';
import { setLanguage, t } from './i18n';
import { hash32 } from './index/text';
import type { Inferred } from './index/relations';
import { VaultIndex } from './index/VaultIndex';
import { toNotes } from './model';
import type { Note } from './iris/data/notes';
import { DEFAULT_SETTINGS, NeuralMemorySettingTab, type NeuralMemorySettings } from './settings';
import { mergeVisual } from './visual';
import { NeuralView, VIEW_TYPE } from './view';

/** O que a view recebe a cada mudança do cofre. */
export interface Snapshot {
  /** muda só quando a estrutura muda (notas, links, sugestões); editar texto não refaz a rede */
  version: number;
  notes: Note[];
  inferred: Map<string, Inferred[]>;
  /** notas criadas desde o último snapshot (animam o nascimento) */
  born: string[];
  /** notas editadas (recebem um impulso) */
  touched: string[];
  /** renomeações: caminho antigo → novo (a seleção acompanha) */
  renamed: Map<string, string>;
  stats: { notes: number; confirmed: number; inferred: number; indexMs: number; relMs: number };
}

/**
 * Regra de custo: com a rede fechada o plugin não faz nada — não lê notas, não ouve o cofre, não ocupa memória.
 * O índice acorda quando uma rede aparece na tela (`wake`), confere o cofre contra o cache (só relê o que mudou)
 * e volta a dormir quando a última rede é fechada (`sleep`).
 */
export default class NeuralMemoryPlugin extends Plugin {
  settings!: NeuralMemorySettings;
  index!: VaultIndex;
  readonly calc = new Calc();
  /** quanto a view esperou pela rede da última vez (ms) */
  lastRebuildMs = 0;
  snap: Snapshot | null = null;
  /** índice carregado e em dia com o cofre */
  private live = false;
  private waking: Promise<void> | null = null;
  private saving: Promise<void> = Promise.resolve();
  private listening = false;
  private unloaded = false;
  private reindexing = false;
  private resyncTimer: number | null = null;
  private dirty = new Set<string>();
  private born = new Set<string>();
  private touched = new Set<string>();
  private renamed = new Map<string, string>();
  private removed = new Set<string>();
  private linksStale = false;
  private flushTimer: number | null = null;
  private saveTimer: number | null = null;
  private version = 0;
  private signature = '';
  private lastIndexMs = 0;

  async onload() {
    await this.loadSettings();
    const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    this.index = new VaultIndex(this.app, dir, () => this.settings.excludedFolders);

    this.registerView(VIEW_TYPE, (leaf) => new NeuralView(leaf, this));
    this.addRibbonIcon('brain-circuit', 'Neural Memory', () => this.activateView());
    this.applyLanguage();
    this.addSettingTab(new NeuralMemorySettingTab(this.app, this));
  }

  /** Idioma escolhido (ou o do Obsidian): comandos e redes abertas. Repetir o id de um comando só troca o nome dele. */
  applyLanguage() {
    setLanguage(this.settings.language, moment.locale());
    this.addCommand({ id: 'open', name: t('Abrir a rede neural'), callback: () => this.activateView() });
    this.addCommand({
      id: 'benchmark',
      name: t('Medir desempenho (20 s, com a rede aberta)'),
      callback: async () => {
        const v = this.views()[0];
        if (!v) return new Notice(`Neural Memory: ${t('abra a rede antes de medir')}`);
        new Notice(`Neural Memory: ${t('medindo por 20 s; deixe a aba visível')}`);
        await v.runBenchmark(20);
      },
    });
    this.addCommand({ id: 'reindex', name: t('Reindexar o cofre do zero'), callback: () => this.reindexAll() });
    for (const v of this.views()) v.relabel();
  }

  onunload() {
    this.unloaded = true;
    this.sleep();
  }

  // ───────────── acordar e dormir ─────────────

  /** Uma rede apareceu na tela: garante o índice em dia e entrega o snapshot às views. */
  wake(): Promise<void> {
    return (this.waking ??= this.doWake().finally(() => { this.waking = null; }));
  }

  private async doWake() {
    if (this.live) {
      if (this.pendingWork()) await this.flush();
      else if (!this.snap) await this.refresh();
      return;
    }
    await this.saving; // o índice pode ter acabado de adormecer: espera o cache terminar de ser gravado
    this.listen();
    const state = await this.index.loadCache();
    await this.metadataReady();
    if (this.gone()) return;
    this.live = true;
    try {
      const rep = await this.index.syncAll();
      this.lastIndexMs = rep.ms;
      if (rep.added.length || rep.changed.length || rep.removed.length || state !== 'ok') this.scheduleSave();
    } catch (e) {
      console.warn('[Neural Memory] falha na indexação inicial', e);
    }
    if (!this.live) return; // fechada durante a indexação
    this.born.clear(); // nada de animar o nascimento do cofre inteiro
    await this.refresh();
    if (this.pendingWork()) this.schedule();
  }

  /** A última rede foi fechada: grava o que falta e devolve a memória. */
  sleep() {
    this.calc.close();
    for (const t of [this.flushTimer, this.saveTimer, this.resyncTimer]) if (t) window.clearTimeout(t);
    if (this.live && (this.saveTimer || this.dirty.size || this.removed.size)) {
      // só o que já foi indexado vai para o cache; o que estava na fila é relido na próxima abertura (mtime)
      this.saving = this.index.saveCache().catch((e) => console.warn('[Neural Memory] cache não gravado', e));
    }
    this.flushTimer = this.saveTimer = this.resyncTimer = null;
    this.live = false;
    this.snap = null;
    this.signature = '';
    this.linksStale = false;
    this.index.records.clear();
    for (const s of [this.dirty, this.removed, this.born, this.touched, this.renamed]) s.clear();
  }

  /** ninguém mais espera a rede: plugin desligado ou todas as abas fechadas */
  private gone() {
    return this.unloaded || !this.views().length;
  }

  viewOpened(v: NeuralView) {
    this.open.add(v);
  }

  viewClosed(v: NeuralView) {
    this.open.delete(v);
    if (!this.open.size) this.sleep();
  }

  /** Os eventos entram na primeira vez que a rede abre e ficam inertes enquanto ela estiver fechada. */
  private listen() {
    if (this.listening) return;
    this.listening = true;
    this.registerEvent(this.app.vault.on('create', (f) => this.onCreate(f)));
    this.registerEvent(this.app.vault.on('delete', (f) => this.onDelete(f)));
    this.registerEvent(this.app.vault.on('rename', (f, old) => this.onRename(f, old)));
    // "changed" chega com o metadataCache já atualizado (melhor que "modify" para tags e links)
    this.registerEvent(this.app.metadataCache.on('changed', (f) => this.onChanged(f)));
    // links resolvidos a cada rodada do metadataCache (inclusive depois de renomear)
    this.registerEvent(this.app.metadataCache.on('resolved', () => {
      this.linksStale = true;
      this.schedule();
    }));
  }

  /** Metadados completos primeiro; se o cofre não tem links, um temporizador garante a partida. */
  private metadataReady(): Promise<void> {
    if (Object.keys(this.app.metadataCache.resolvedLinks).length) return Promise.resolve();
    return new Promise((done) => {
      const ref = this.app.metadataCache.on('resolved', () => finish());
      const timer = window.setTimeout(() => finish(), 3000);
      const finish = () => {
        window.clearTimeout(timer);
        this.app.metadataCache.offref(ref);
        done();
      };
    });
  }

  // ───────────── eventos do cofre ─────────────

  private onCreate(f: TAbstractFile) {
    if (!(f instanceof TFile) || !this.index.includes(f)) return;
    this.born.add(f.path);
    this.markDirty(f.path);
  }

  private onChanged(f: TFile) {
    if (!this.index.includes(f)) return;
    if (!this.born.has(f.path)) this.touched.add(f.path);
    this.markDirty(f.path);
  }

  private onDelete(f: TAbstractFile) {
    if (!(f instanceof TFile) || f.extension !== 'md') return;
    this.dirty.delete(f.path);
    this.removed.add(f.path);
    this.schedule();
  }

  private onRename(f: TAbstractFile, oldPath: string) {
    if (!(f instanceof TFile) || f.extension !== 'md' || !this.live) return;
    const had = this.index.records.has(oldPath);
    const sameName = oldPath.split('/').pop() === f.name;
    this.index.rename(oldPath, f);
    // encadeia A→B→C para a seleção da view acompanhar
    for (const [k, v] of this.renamed) if (v === oldPath) this.renamed.set(k, f.path);
    this.renamed.set(oldPath, f.path);
    // mover pasta só troca o caminho; reler o arquivo só se o nome mudou ou se ele entrou agora no índice
    if (this.index.includes(f) && (!had || !sameName)) this.markDirty(f.path);
    else if (!this.index.includes(f)) this.removed.add(oldPath);
    this.linksStale = true;
    this.schedule();
  }

  private markDirty(path: string) {
    this.dirty.add(path);
    this.schedule();
  }

  private pendingWork() {
    return this.dirty.size > 0 || this.removed.size > 0 || this.linksStale;
  }

  /** Agrupa rajadas (salvamento automático, renomear pasta). Com a aba escondida a fila espera: `wake` a processa. */
  private schedule() {
    if (!this.live) return;
    if (this.flushTimer) window.clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      if (!this.views().some((v) => v.shown)) return;
      this.flush().catch((e) => console.warn('[Neural Memory] falha ao atualizar', e));
    }, 700);
  }

  private async flush() {
    if (!this.live || this.unloaded) return;
    const t0 = performance.now();
    // a fila é copiada e esvaziada antes de qualquer await: eventos que chegam no meio vão para a próxima rodada
    const removed = [...this.removed];
    const dirty = [...this.dirty];
    this.removed.clear();
    this.dirty.clear();
    this.linksStale = false;
    for (const p of removed) this.index.remove(p);
    for (const p of dirty) {
      const f = this.app.vault.getAbstractFileByPath(p);
      try {
        if (f instanceof TFile) await this.index.indexFile(f);
        else this.index.remove(p);
      } catch (e) {
        console.warn(`[Neural Memory] não consegui ler ${p}`, e);
      }
    }
    if (!this.live) return;
    const relinked = this.index.refreshLinks();
    if (!removed.length && !dirty.length && !relinked) return; // "resolved" sem novidade
    this.lastIndexMs = performance.now() - t0;
    this.scheduleSave();
    await this.refresh();
  }

  private scheduleSave() {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      if (this.unloaded || !this.live) return;
      this.saving = this.index.saveCache().catch((e) => console.warn('[Neural Memory] cache não gravado', e));
    }, 4000);
  }

  // ───────────── snapshot para as views ─────────────

  /** redes abertas agora (cada uma se apresenta ao abrir e se despede ao fechar) */
  private open = new Set<NeuralView>();

  private views(): NeuralView[] {
    return [...this.open];
  }

  /** Recalcula relações (no worker) e avisa as views. A versão só sobe se a estrutura mudou. */
  private async refresh() {
    if (!this.live) return;
    const records = [...this.index.records.values()];
    let rel;
    try {
      rel = this.settings.showInferred
        ? await this.calc.run('relations', { records: pack(records), options: { ...this.settings.relations } })
        : { inferred: new Map<string, Inferred[]>(), pairs: 0, ms: 0 };
    } catch (e) {
      if (e instanceof CalcClosed) return;
      throw e;
    }
    if (!this.live || this.unloaded) return;
    const notes = toNotes(records, rel.inferred);
    let confirmed = 0;
    const seen = new Set<string>();
    for (const n of notes) for (const l of n.links) {
      const k = n.id < l ? `${n.id}\u0000${l}` : `${l}\u0000${n.id}`;
      if (!seen.has(k)) (seen.add(k), confirmed++);
    }
    // a força das sugestões fica de fora: mudar uma palavra mexe em todas um pouquinho e não pode reorganizar a rede
    const sig = notes.map((n) => hash32([n.id, n.title, n.tags.join(), n.links.join(), (n.inferredLinks ?? []).map((x) => x.id).sort().join()].join('\u0001'))).join();
    if (sig !== this.signature) this.version++;
    this.signature = sig;
    this.snap = {
      version: this.version,
      notes,
      inferred: rel.inferred,
      born: [...this.born],
      touched: [...this.touched],
      renamed: new Map(this.renamed),
      stats: { notes: notes.length, confirmed, inferred: rel.pairs, indexMs: this.lastIndexMs, relMs: rel.ms },
    };
    this.born.clear();
    this.touched.clear();
    this.renamed.clear();
    for (const v of this.views()) v.onData(this.snap);
  }

  /** Mudança de configuração que altera o grafo. Pastas excluídas mudam quais notas entram: confere o cofre de novo. */
  requestRebuild() {
    if (!this.live) return; // rede fechada: a próxima abertura já usa a configuração nova
    if (this.resyncTimer) window.clearTimeout(this.resyncTimer);
    this.resyncTimer = window.setTimeout(async () => {
      this.resyncTimer = null;
      if (!this.live || this.unloaded) return;
      try {
        await this.index.syncAll();
        this.scheduleSave();
        await this.refresh();
      } catch (e) {
        console.warn('[Neural Memory] falha ao reconferir o cofre', e);
      }
    }, 600);
  }

  applyLiveSettings() {
    for (const v of this.views()) v.applySettings();
  }

  async reindexAll() {
    if (this.reindexing) return;
    if (!this.live) return void new Notice(`Neural Memory: ${t('abra a rede antes de reindexar')}`);
    this.reindexing = true;
    try {
      this.index.records.clear();
      const rep = await this.index.syncAll();
      this.lastIndexMs = rep.ms;
      this.scheduleSave();
      await this.refresh();
      new Notice(`Neural Memory: ${t('{n} notas indexadas em {ms} ms', { n: rep.added.length, ms: Math.round(rep.ms) })}`);
    } finally {
      this.reindexing = false;
    }
  }

  async activateView(openDrawer = false) {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
    if (openDrawer && leaf.view instanceof NeuralView) leaf.view.openDrawer();
  }

  async loadSettings() {
    const data = (await this.loadData()) ?? {};
    // 0.1 → 0.2: "ambient" e "inferredDim" moravam soltos; agora estão dentro de "visual"
    const legacy: Record<string, unknown> = {};
    if (typeof data.ambient === 'boolean') legacy.ambient = data.ambient;
    if (typeof data.inferredDim === 'number') legacy.inferredDim = data.inferredDim;
    delete data.ambient;
    delete data.inferredDim;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...data,
      relations: { ...DEFAULT_SETTINGS.relations, ...(data.relations ?? {}) },
      visual: mergeVisual({ ...legacy, ...(data.visual ?? {}) }),
    };
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}
