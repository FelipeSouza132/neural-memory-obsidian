import { Notice, Plugin, TFile, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import { computeRelations, type Inferred } from './index/relations';
import { VaultIndex } from './index/VaultIndex';
import { toNotes } from './model';
import type { Note } from './iris/data/notes';
import { DEFAULT_SETTINGS, NeuralMemorySettingTab, type NeuralMemorySettings } from './settings';
import { mergeVisual } from './visual';
import { NeuralView, VIEW_TYPE } from './view';

/** O que a view recebe a cada mudança do cofre. */
export interface Snapshot {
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

export default class NeuralMemoryPlugin extends Plugin {
  settings!: NeuralMemorySettings;
  index!: VaultIndex;
  /** quanto a view levou para reconstruir a rede da última vez (ms) */
  lastRebuildMs = 0;
  private ready = false;
  private unloaded = false;
  private reindexing = false;
  private resyncTimer: number | null = null;
  private dirty = new Set<string>();
  private born = new Set<string>();
  private touched = new Set<string>();
  private renamed = new Map<string, string>();
  private removed = new Set<string>();
  private flushTimer: number | null = null;
  private saveTimer: number | null = null;
  private snap: Snapshot | null = null;
  private version = 0;
  private lastIndexMs = 0;
  private structureStale = true;

  async onload() {
    await this.loadSettings();
    const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    this.index = new VaultIndex(this.app, dir, () => this.settings.excludedFolders);

    this.registerView(VIEW_TYPE, (leaf) => new NeuralView(leaf, this));
    this.addRibbonIcon('brain-circuit', 'Neural Memory', () => this.activateView());
    this.addCommand({ id: 'open', name: 'Abrir a rede neural', callback: () => this.activateView() });
    this.addCommand({
      id: 'benchmark',
      name: 'Medir desempenho (20 s, com a rede aberta)',
      callback: async () => {
        const v = this.views()[0];
        if (!v) return new Notice('Neural Memory: abra a rede antes de medir');
        new Notice('Neural Memory: medindo por 20 s; deixe a aba visível');
        await v.runBenchmark(20);
      },
    });
    this.addCommand({ id: 'reindex', name: 'Reindexar o cofre do zero', callback: () => this.reindexAll() });
    this.addSettingTab(new NeuralMemorySettingTab(this.app, this));

    // os eventos só entram depois do layout pronto: antes disso o Obsidian emite "create" para todo arquivo existente
    this.app.workspace.onLayoutReady(async () => {
      if (this.unloaded) return;
      // eventos primeiro: o que mudar durante a primeira indexação fica na fila e é processado logo depois
      this.registerEvent(this.app.vault.on('create', (f) => this.onCreate(f)));
      this.registerEvent(this.app.vault.on('delete', (f) => this.onDelete(f)));
      this.registerEvent(this.app.vault.on('rename', (f, old) => this.onRename(f, old)));
      // "changed" chega com o metadataCache já atualizado (melhor que "modify" para tags e links)
      this.registerEvent(this.app.metadataCache.on('changed', (f) => this.onChanged(f)));
      const state = await this.index.loadCache();
      let started = false;
      const run = async () => {
        if (started || this.unloaded) return;
        started = true;
        try {
          const rep = await this.index.syncAll();
          this.lastIndexMs = rep.ms;
          if (rep.added.length || rep.changed.length || rep.removed.length || state !== 'ok') this.scheduleSave();
        } catch (e) {
          console.warn('[Neural Memory] falha na indexação inicial', e);
        } finally {
          this.ready = true;
          this.structureStale = true;
          this.publish();
          if (this.dirty.size || this.removed.size) this.schedule();
        }
      };
      // links resolvidos a cada rodada do metadataCache (inclusive depois de renomear)
      this.registerEvent(this.app.metadataCache.on('resolved', () => {
        if (!this.ready) return void run();
        this.index.refreshLinks();
        this.structureStale = true;
        this.publish();
      }));
      // metadados completos primeiro; se o "resolved" já passou (ou o cofre não tem links), um temporizador garante a partida
      if (Object.keys(this.app.metadataCache.resolvedLinks).length) await run();
      else window.setTimeout(() => void run(), 3000);
    });
  }

  onunload() {
    this.unloaded = true;
    if (this.flushTimer) window.clearTimeout(this.flushTimer);
    if (this.saveTimer) {
      window.clearTimeout(this.saveTimer);
      this.index.saveCache().catch((e) => console.warn('[Neural Memory] cache não gravado', e));
    }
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
    if (!(f instanceof TFile) || f.extension !== 'md') return;
    const had = this.index.records.has(oldPath);
    const sameName = oldPath.split('/').pop() === f.name;
    this.index.rename(oldPath, f);
    // encadeia A→B→C para a seleção da view acompanhar
    for (const [k, v] of this.renamed) if (v === oldPath) this.renamed.set(k, f.path);
    this.renamed.set(oldPath, f.path);
    // mover pasta só troca o caminho; reler o arquivo só se o nome mudou ou se ele entrou agora no índice
    if (this.index.includes(f) && (!had || !sameName)) this.markDirty(f.path);
    else if (!this.index.includes(f)) this.removed.add(oldPath);
    this.schedule();
  }

  private markDirty(path: string) {
    this.dirty.add(path);
    this.schedule();
  }

  /** Agrupa rajadas (salvamento automático, renomear pasta) num único recálculo. */
  private schedule() {
    if (this.flushTimer) window.clearTimeout(this.flushTimer);
    // espera proporcional ao custo da última reconstrução: em cofre grande, digitar não trava o Obsidian a cada pausa
    const wait = Math.min(8000, Math.max(700, this.lastRebuildMs * 4));
    this.flushTimer = window.setTimeout(() => {
      this.flush().catch((e) => console.warn('[Neural Memory] falha ao atualizar', e));
    }, wait);
  }

  private async flush() {
    this.flushTimer = null;
    if (!this.ready || this.unloaded) return;
    const t0 = performance.now();
    // a fila é copiada e esvaziada antes de qualquer await: eventos que chegam no meio vão para a próxima rodada
    const removed = [...this.removed];
    const dirty = [...this.dirty];
    this.removed.clear();
    this.dirty.clear();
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
    if (this.unloaded) return;
    this.index.refreshLinks();
    this.lastIndexMs = performance.now() - t0;
    this.structureStale = true;
    this.scheduleSave();
    this.publish();
  }

  private scheduleSave() {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      if (this.unloaded) return;
      this.index.saveCache().catch((e) => console.warn('[Neural Memory] cache não gravado', e));
    }, 4000);
  }

  // ───────────── snapshot para as views ─────────────

  private views(): NeuralView[] {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).filter((v): v is NeuralView => v instanceof NeuralView);
  }

  /** Relações só são recalculadas quando há uma view aberta para mostrá-las. */
  snapshot(): Snapshot | null {
    if (!this.ready) return null;
    if (this.structureStale || !this.snap) {
      const records = [...this.index.records.values()];
      const rel = this.settings.showInferred
        ? computeRelations(records, this.settings.relations)
        : { inferred: new Map<string, Inferred[]>(), pairs: 0, ms: 0 };
      const notes = toNotes(records, rel.inferred);
      let confirmed = 0;
      const seen = new Set<string>();
      for (const n of notes) for (const l of n.links) {
        const k = n.id < l ? `${n.id}\u0000${l}` : `${l}\u0000${n.id}`;
        if (!seen.has(k)) (seen.add(k), confirmed++);
      }
      this.snap = {
        version: ++this.version,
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
      this.structureStale = false;
    }
    return this.snap;
  }

  private publish() {
    const vs = this.views();
    if (!vs.length) {
      // sem interface aberta: só o índice fica em dia; nada de animar nascimentos antigos depois
      this.born.clear();
      this.touched.clear();
      this.renamed.clear();
      return;
    }
    for (const v of vs) v.onData();
  }

  /** Mudança de configuração que altera o grafo. Pastas excluídas mudam quais notas entram: confere o cofre de novo. */
  requestRebuild() {
    if (this.resyncTimer) window.clearTimeout(this.resyncTimer);
    this.resyncTimer = window.setTimeout(async () => {
      if (!this.ready || this.unloaded) return;
      try {
        await this.index.syncAll();
        this.scheduleSave();
      } catch (e) {
        console.warn('[Neural Memory] falha ao reconferir o cofre', e);
      }
      this.structureStale = true;
      this.publish();
    }, 600);
  }

  applyLiveSettings() {
    for (const v of this.views()) v.applySettings();
  }

  async reindexAll() {
    if (this.reindexing || !this.ready) return;
    this.reindexing = true;
    try {
      this.index.records.clear();
      const rep = await this.index.syncAll();
      this.lastIndexMs = rep.ms;
      this.structureStale = true;
      this.scheduleSave();
      this.publish();
      new Notice(`Neural Memory: ${rep.added.length} notas indexadas em ${Math.round(rep.ms)} ms`);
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
