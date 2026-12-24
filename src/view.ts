import { ItemView, Notice, TFile, setIcon, type WorkspaceLeaf } from 'obsidian';
import { CalcClosed } from './calc/Calc';
import type { Stage } from './iris/engine/core/Stage';
import type { EngineSettings, NeuralSettings } from './iris/engine/core/types';
import type { LabelPoint, NeuralMemoryEngine } from './iris/engine/neural/NeuralMemoryEngine';
import type { Note } from './iris/data/notes';
import type NeuralMemoryPlugin from './main';
import type { Snapshot } from './main';
import { count, num, t } from './i18n';
import type { Inferred } from './index/relations';
import { fold } from './index/text';
import { vaults } from './iris/design/DesignSystem';
import { applyLevel, type VisualSettings } from './visual';
import { SettingsDrawer } from './ui/SettingsDrawer';

export const VIEW_TYPE = 'neural-memory-view';

/** Ajustes do painel → parâmetros do motor. */
function toNeural(v: VisualSettings): NeuralSettings {
  const { ambient: _a, inferredDim: _d, motion: _m, ...rest } = v;
  return rest;
}
const QUALITY_LEVEL = { auto: 2, ultra: 0, high: 1, medium: 2, low: 3 } as const;
const MAX_LABELS = 14;
/** largura da gaveta de ajustes (a mesma do CSS): a rede desliza metade disso para continuar à vista */
const DRAWER_W = 340;

/** Por que o plugin sugeriu a ligação. */
function why({ kind, label }: Inferred['reasons'][number]): string {
  return kind === 'context' ? t('citadas juntas') : kind === 'semantic' ? t('texto {n}% semelhante', { n: label }) : label;
}

export class NeuralView extends ItemView {
  private stage: Stage | null = null;
  private engine: NeuralMemoryEngine | null = null;
  private notes: Note[] = [];
  private snap: Snapshot | null = null;
  /** a aba está visível agora? (o plugin só trabalha para quem está à vista) */
  shown = false;
  private closed = false;
  private starting: Promise<void> | null = null;
  private version = -1;
  private engineSettings!: EngineSettings;
  private root!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private labelLayer!: HTMLElement;
  private labels: HTMLElement[] = [];
  private card!: HTMLElement;
  private statsEl!: HTMLElement;
  private navEl!: HTMLElement;
  private drawer: SettingsDrawer | null = null;
  private visualApplied: VisualSettings | null = null;
  private rebuildTimer = 0;
  /** título exibido: nomes repetidos em pastas diferentes ganham a pasta ("log (notes)") */
  private display = new Map<string, string>();
  private resultsEl!: HTMLElement;
  private searchEl!: HTMLInputElement;
  private emptyEl!: HTMLElement;
  private noteLeaf: WorkspaceLeaf | null = null;
  private userPick = false;
  private frame = 0;
  private lp: LabelPoint = { x: 0, y: 0, visible: false, depth: 0 };
  private reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(leaf: WorkspaceLeaf, private plugin: NeuralMemoryPlugin) {
    super(leaf);
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Neural Memory'; }
  getIcon() { return 'brain-circuit'; }

  async onOpen() {
    this.plugin.viewOpened(this);
    this.contentEl.empty();
    this.contentEl.addClass('nm-host');
    this.root = this.contentEl.createDiv({ cls: 'nm-root' });
    this.canvas = this.root.createEl('canvas', { cls: 'nm-canvas' });
    this.labelLayer = this.root.createDiv({ cls: 'nm-labels' });
    for (let i = 0; i < MAX_LABELS; i++) this.labels.push(this.labelLayer.createDiv({ cls: 'nm-label' }));
    this.buildHud();
    this.setEmpty(t('Abrindo a rede…'));
    // render só com a aba visível; o Stage também pausa quando o Obsidian é minimizado
    this.registerInterval(window.setInterval(() => this.checkVisible(), 400));
    // atalhos: valem com o foco em qualquer lugar da rede (o canvas não segura foco), nunca em campos de texto
    this.root.tabIndex = -1;
    this.registerDomEvent(this.canvas, 'pointerdown', () => this.root.focus({ preventScroll: true }));
    this.registerDomEvent(this.root, 'keydown', (e) => this.onKey(e));
    // aba restaurada na abertura do Obsidian: a rede espera a janela ficar pronta e ociosa, para não atrasar ninguém
    if (this.app.workspace.layoutReady) this.checkVisible();
    else this.app.workspace.onLayoutReady(() => window.requestIdleCallback(() => this.checkVisible(), { timeout: 1500 }));
  }

  /** Mede quadros reais e tempo de JavaScript por quadro (somente em memória, sem gravar arquivos). */
  async runBenchmark(seconds = 20, cap?: number): Promise<void> {
    const st = this.stage;
    const e = this.engine;
    if (!st || !e || st.paused) return;
    if (cap) st.maxFps = cap;
    let frames = 0;
    let jsMs = 0;
    const upd = e.update.bind(e);
    e.update = (...a: Parameters<typeof e.update>) => {
      const t = performance.now();
      upd(...a);
      jsMs += performance.now() - t;
      frames++;
    };
    const t0 = performance.now();
    await new Promise((r) => window.setTimeout(r, seconds * 1000));
    e.update = upd;
    if (cap && this.stage === st) st.maxFps = this.plugin.settings.maxFps;
    const elapsed = (performance.now() - t0) / 1000;
    if (st.paused || this.stage !== st) return;
    const js = num(jsMs / Math.max(1, frames), 2);
    new Notice(`Neural Memory: ${t('{fps} fps, {ms} ms de JS por quadro, qualidade {q}', { fps: num(frames / elapsed, 1), ms: js, q: t(st.quality.tier.name) })}`);
  }

  async onClose() {
    this.closed = true;
    this.shown = false;
    window.clearTimeout(this.rebuildTimer);
    this.disposeStage();
    this.plugin.viewClosed(this);
    this.contentEl.empty();
  }

  onResize() {
    this.stage?.resize();
  }

  // ───────────── motor ─────────────

  /** Primeira vez à vista: carrega o motor 3D e acorda o índice em paralelo. */
  private start(): Promise<void> {
    return (this.starting ??= (async () => {
      const engine = import('./iris/engine');
      await this.plugin.wake();
      // a rede anterior pode ter sido fechada no meio do preparo: aí o índice precisa acordar de novo
      if (!this.plugin.snap && !this.closed) await this.plugin.wake();
      const mod = await engine;
      const snap = this.plugin.snap;
      if (this.closed || !snap) return;
      this.startStage(mod);
      await this.applyData(snap);
    })().catch((e) => this.fail(e)));
  }

  private fail(e: unknown) {
    if (e instanceof CalcClosed || this.closed) return;
    console.error('[Neural Memory] a rede não abriu', e);
    this.setEmpty(t('Não consegui montar a rede. Feche e abra esta aba para tentar de novo.'));
  }

  private startStage({ Stage, NeuralMemoryEngine }: typeof import('./iris/engine')) {
    const s = this.plugin.settings;
    this.engineSettings = { neural: toNeural(s.visual), animation: this.motion(s.visual), quality: s.quality };
    const stage = new Stage(this.canvas, () => this.engineSettings, QUALITY_LEVEL[s.quality]);
    stage.maxFps = s.maxFps;
    stage.onContextRestored = () => {
      this.disposeStage();
      this.startStage({ Stage, NeuralMemoryEngine });
      this.version = -1;
      if (this.plugin.snap) void this.applyData(this.plugin.snap);
    };
    const engine = new NeuralMemoryEngine(stage.bloomPass, (input) => this.plugin.calc.run('network', input));
    engine.setReducedMotion(this.reduced);
    engine.ambient = s.visual.ambient;
    engine.inferredDim = s.visual.inferredDim;
    this.visualApplied = { ...s.visual };
    engine.onCluster = () => this.renderCluster();
    engine.onLoaded = () => this.runSearch();
    stage.register(engine);
    stage.setEngine('memory');
    // clique do usuário (e não seleção programática) é o que abre a nota
    const input = stage.input;
    const tap = input.onTap;
    input.onTap = (x, y) => { this.userPick = true; tap?.(x, y); this.userPick = false; };
    const dbl = input.onDoubleTap;
    input.onDoubleTap = (x, y) => {
      const i = engine.pickAt(x, y);
      dbl?.(x, y);
      if (i !== null) void this.openNote(i, true);
    };
    engine.onSelect = (i) => this.onSelect(i);
    engine.onHover = (i) => { this.canvas.toggleClass('is-over', i !== null); };
    stage.onFrame = () => this.updateLabels();
    if (this.drawer?.isOpen) stage.setViewShift(-DRAWER_W / 2, 0, true);
    this.stage = stage;
    this.engine = engine;
  }

  private disposeStage() {
    this.stage?.dispose(); // também libera o motor, as texturas e o contexto WebGL
    this.stage = null;
    this.engine = null;
  }

  private checkVisible() {
    if (this.closed) return;
    const shown = this.containerEl.isShown() && this.root.offsetWidth > 0 && !document.hidden;
    if (shown === this.shown) return;
    this.shown = shown;
    const st = this.stage;
    if (!shown) {
      // oculta: o laço de quadros para de vez (nem requestAnimationFrame fica pedindo)
      if (st) { st.paused = true; st.stop(); }
      return;
    }
    if (!this.starting) return void this.start();
    if (!st) return;
    st.paused = false;
    if (this.version !== -1) st.start();
    // o que mudou enquanto a aba estava escondida entra agora
    this.plugin.wake().then(() => this.plugin.snap && this.onData(this.plugin.snap)).catch((e) => this.fail(e));
  }

  private motion(v: VisualSettings) {
    return v.motion * (this.reduced ? 0.5 : 1);
  }

  applySettings() {
    const s = this.plugin.settings;
    if (!this.stage || !this.engine) return;
    this.stage.maxFps = s.maxFps;
    this.engineSettings.quality = s.quality;
    this.applyVisual();
    this.drawer?.refresh();
  }

  /** Ajustes visuais: o que é "ao vivo" vale no próximo quadro; o resto refaz a geometria (sem reindexar o cofre). */
  applyVisual() {
    const e = this.engine;
    if (!e) return;
    const v = this.plugin.settings.visual;
    const prev = this.visualApplied ?? v;
    this.engineSettings.neural = toNeural(v);
    this.engineSettings.animation = this.motion(v);
    e.ambient = v.ambient;
    e.inferredDim = v.inferredDim;
    const level = applyLevel(prev, v);
    this.visualApplied = { ...v };
    if (level === 'live' || (!e.count && !e.busy)) return;
    window.clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => void this.build({}), 450);
  }

  /** Pede ao motor uma rede com as notas e os ajustes atuais; a anterior continua viva na tela até a nova chegar. */
  private async build(extra: { bornIds?: string[]; pulseIds?: string[]; renamed?: Map<string, string> }) {
    const e = this.engine;
    if (!e) return;
    const t0 = performance.now();
    try {
      await e.load({ notes: this.notes, settings: this.engineSettings.neural, ...extra });
      this.plugin.lastRebuildMs = performance.now() - t0;
    } catch (err) {
      this.fail(err);
    }
  }

  openDrawer() {
    this.drawer?.open();
  }

  /** Dados novos do índice (chamado pelo plugin). */
  onData(snap: Snapshot) {
    if (this.stage) void this.applyData(snap);
  }

  /** Estrutura nova: refaz a rede preservando câmera e seleção. Só texto editado: um impulso na nota. */
  private async applyData(snap: Snapshot) {
    const e = this.engine;
    if (!e || snap === this.snap && this.version === snap.version) return;
    this.snap = snap;
    this.renderStats();
    if (snap.version === this.version) {
      e.pulseIds(snap.touched);
      return;
    }
    const first = this.version === -1;
    this.version = snap.version;
    this.notes = snap.notes;
    this.computeDisplay(snap.notes);
    await this.build({ bornIds: snap.born, pulseIds: snap.touched, renamed: snap.renamed });
    if (this.closed || this.engine !== e) return;
    this.setEmpty(snap.notes.length ? '' : t('Este cofre ainda não tem notas em Markdown.'));
    if (!first) return;
    await this.stage?.warm();
    if (this.closed || !this.stage || this.stage.paused) return;
    if (this.shown) this.stage.start();
  }

  // ───────────── interface ─────────────

  private buildHud() {
    const top = this.root.createDiv({ cls: 'nm-top' });
    this.statsEl = top.createDiv({ cls: 'nm-stats' });

    const search = top.createDiv({ cls: 'nm-search' });
    const box = search.createDiv({ cls: 'nm-search-box' });
    setIcon(box.createSpan({ cls: 'nm-icon' }), 'search');
    this.searchEl = box.createEl('input', { type: 'search', placeholder: t('Buscar nota'), attr: { 'aria-label': t('Buscar nota') } });
    this.resultsEl = search.createDiv({ cls: 'nm-results' });
    const gear = top.createEl('button', { cls: 'nm-icon-btn nm-gear', attr: { type: 'button', 'aria-label': t('Ajustes da rede'), 'aria-expanded': 'false' } });
    setIcon(gear, 'sliders-horizontal');
    this.registerDomEvent(gear, 'click', () => this.drawer?.toggle());
    this.registerDomEvent(this.searchEl, 'input', () => this.runSearch());
    this.registerDomEvent(this.searchEl, 'keydown', (e) => {
      if (e.key === 'Enter') {
        const first = this.resultsEl.querySelector<HTMLElement>('.nm-result');
        first?.click();
      } else if (e.key === 'Escape') {
        this.searchEl.value = '';
        this.runSearch();
      }
    });

    this.navEl = this.root.createDiv({ cls: 'nm-nav', attr: { role: 'navigation', 'aria-label': t('Grupos de notas') } });
    // um só ouvinte para os nomes, que são refeitos a cada mudança de grupos
    this.registerDomEvent(this.navEl, 'click', (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-cluster]');
      if (!b || !this.engine) return;
      const c = Number(b.dataset.cluster);
      if (c < 0) this.engine.overview();
      else this.engine.goToCluster(c);
    });
    // fila única: a roda do mouse corre os grupos de lado
    this.registerDomEvent(this.navEl, 'wheel', (ev) => {
      if (this.navEl.scrollWidth <= this.navEl.clientWidth || !ev.deltaY) return;
      ev.preventDefault();
      this.navEl.scrollLeft += ev.deltaY;
    }, { passive: false });

    this.card = this.root.createDiv({ cls: 'nm-card' });
    this.emptyEl = this.root.createDiv({ cls: 'nm-empty' });
    this.drawer = new SettingsDrawer(this.root, {
      get: () => this.plugin.settings,
      change: async (what) => {
        await this.plugin.saveSettings();
        if (what === 'visual') this.applyVisual();
        else if (what === 'relations') this.plugin.requestRebuild();
        else this.plugin.applyLiveSettings();
      },
      onToggle: (open) => {
        gear.setAttr('aria-expanded', String(open));
        this.root.toggleClass('nm-drawer-open', open);
        this.stage?.setViewShift(open ? -DRAWER_W / 2 : 0, 0);
      },
    });
    this.register(() => this.drawer?.destroy());
  }

  /** Troca de idioma com a rede aberta: refaz só a interface; a cena 3D continua. */
  relabel() {
    if (this.closed || !this.root) return;
    this.engine?.select(null);
    this.drawer?.close();
    this.drawer?.destroy();
    for (const el of Array.from(this.root.children)) if (el !== this.canvas && el !== this.labelLayer) el.remove();
    this.buildHud();
    if (this.notes.length) this.computeDisplay(this.notes);
    this.renderStats();
    this.renderCluster();
  }

  private setEmpty(text: string) {
    this.emptyEl.setText(text);
    this.emptyEl.toggleClass('is-on', !!text);
  }

  private renderStats() {
    const st = this.snap?.stats;
    if (!st) return;
    const parts = [count(st.notes, 'nota', 'notas'), count(st.confirmed, 'link', 'links')];
    if (st.inferred) parts.push(count(st.inferred, 'sugestão', 'sugestões'));
    this.statsEl.setText(parts.join(', '));
  }

  /** Visão geral + um nome por grupo, na cor dos neurônios dele. Refeito só quando a lista ou o corrente mudam. */
  private renderCluster() {
    const e = this.engine;
    if (!e || !this.navEl) return;
    const list = e.clusterList();
    const cur = e.currentCluster?.index ?? -1;
    const sig = `${cur}|${list.map((c) => `${c.index}:${c.label}:${c.size}:${c.vault}`).join(',')}`;
    if (this.navEl.dataset.sig === sig) return;
    this.navEl.dataset.sig = sig;
    this.navEl.empty();
    const item = (index: number, hint: string) => {
      const b = this.navEl.createEl('button', { cls: 'nm-group', attr: { type: 'button', 'data-cluster': String(index), 'aria-pressed': String(index === cur), 'aria-label': hint, 'data-tooltip-position': 'top' } });
      b.toggleClass('is-on', index === cur);
      return b;
    };
    item(-1, t('Ver a rede inteira (Esc)')).setText(t('Visão geral'));
    // rótulos repetidos ("wiki", "wiki") ganham número
    const seen = new Map<string, number>();
    for (const c of list) {
      const k = (seen.get(c.label) ?? 0) + 1;
      seen.set(c.label, k);
      const name = k > 1 ? `${c.label} ${k}` : c.label;
      const b = item(c.index, count(c.size, 'nota', 'notas'));
      b.createSpan({ cls: 'nm-group-dot' }).style.setProperty('--nm-dot', vaults[c.vault].color);
      b.appendText(name);
    }
    this.navEl.querySelector('.is-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === 'Escape' || k === 'h' || k === 'H') {
      if (k === 'Escape' && this.drawer?.isOpen) this.drawer.close();
      else this.engine?.overview();
    } else if (k === '[') this.engine?.goToCluster('prev');
    else if (k === ']') this.engine?.goToCluster('next');
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private computeDisplay(notes: Note[]) {
    const same = new Map<string, number>();
    for (const n of notes) same.set(n.title, (same.get(n.title) ?? 0) + 1);
    this.display.clear();
    for (const n of notes) {
      if ((same.get(n.title) ?? 0) < 2) continue;
      const top = (n.folder ?? '').split('/')[0] || t('raiz');
      this.display.set(n.id, `${n.title} (${top})`);
    }
  }

  private titleOf(n: Note) {
    return this.display.get(n.id) ?? n.title;
  }

  private runSearch() {
    this.resultsEl.empty();
    const q = fold(this.searchEl?.value ?? '').trim();
    if (!this.engine || !q) {
      this.engine?.setResults([]);
      return;
    }
    const terms = q.split(/\s+/);
    const hits: { i: number; score: number }[] = [];
    this.notes.forEach((n, idx) => {
      const i = this.engine!.indexOf(n.id);
      if (i === null) return;
      const hay = fold(`${n.title} ${n.tags.join(' ')} ${n.folder ?? ''}`);
      if (!terms.every((t) => hay.includes(t))) return;
      const title = fold(n.title);
      hits.push({ i, score: (title.startsWith(terms[0]) ? 3 : title.includes(terms[0]) ? 2 : 1) + idx * 0 });
    });
    hits.sort((a, b) => b.score - a.score);
    this.engine.setResults(hits.map((h) => h.i));
    for (const h of hits.slice(0, 8)) {
      const n = this.engine.noteAt(h.i);
      const el = this.resultsEl.createDiv({ cls: 'nm-result', text: this.titleOf(n) });
      el.createSpan({ cls: 'nm-result-path', text: n.folder ?? '/' });
      el.addEventListener('click', () => {
        this.userPick = true;
        this.engine?.select(h.i, { fly: true });
        this.userPick = false;
      });
    }
    if (!hits.length) this.resultsEl.createDiv({ cls: 'nm-result nm-muted', text: t('Nenhuma nota com esse nome') });
  }

  private onSelect(i: number | null) {
    this.card.toggleClass('is-on', i !== null);
    if (i === null || !this.engine) return; // o conteúdo antigo fica até a saída terminar de animar
    this.card.empty();
    const e = this.engine;
    const n = e.noteAt(i);
    const head = this.card.createDiv({ cls: 'nm-card-head' });
    head.createDiv({ cls: 'nm-card-title', text: n.title });
    const close = head.createEl('button', { cls: 'nm-icon-btn', attr: { type: 'button', 'aria-label': t('Fechar') } });
    setIcon(close, 'x');
    close.addEventListener('click', () => e.select(null));
    const where = [n.folder ?? t('Raiz do cofre'), ...n.tags.map((t) => `#${t}`)];
    this.card.createDiv({ cls: 'nm-card-meta', text: where.join('  ') });
    const open = this.card.createEl('button', { cls: 'nm-open', text: t('Abrir nota'), attr: { type: 'button' } });
    open.addEventListener('click', () => void this.openNote(i, true));
    const nb = e.neighbors(i);
    const reasons = new Map((this.snap?.inferred.get(n.id) ?? []).map((x) => [x.id, x]));
    const list = (title: string, items: number[], inferred: boolean) => {
      if (!items.length) return;
      const box = this.card.createDiv({ cls: 'nm-rel' });
      box.createDiv({ cls: `nm-rel-title${inferred ? ' is-inferred' : ''}`, text: title });
      for (const j of items.slice(0, 12)) {
        const m = e.noteAt(j);
        const row = box.createEl('button', { cls: 'nm-rel-item', attr: { type: 'button' } });
        row.createSpan({ text: this.titleOf(m) });
        const link = inferred ? reasons.get(m.id) : undefined;
        if (link?.reasons.length) row.createSpan({ cls: 'nm-why', text: link.reasons.map(why).join(', ') });
        row.addEventListener('click', () => { this.userPick = true; e.select(j); this.userPick = false; });
      }
      if (items.length > 12) box.createDiv({ cls: 'nm-why', text: t('e mais {n}', { n: items.length - 12 }) });
    };
    list(t('Links da nota'), nb.filter((j) => !e.isInferred(i, j)), false);
    list(t('Sugestões'), nb.filter((j) => e.isInferred(i, j)), true);
    if (this.userPick && this.plugin.settings.openOnSelect) void this.openNote(i, false);
  }

  /** Abre a nota numa divisão ao lado, reaproveitada; a rede continua aberta. Só leitura: nada é escrito. */
  private async openNote(i: number, focus: boolean) {
    if (!this.engine) return;
    const file = this.app.vault.getAbstractFileByPath(this.engine.noteAt(i).id);
    if (!(file instanceof TFile)) return;
    const alive = this.noteLeaf && this.app.workspace.getLeavesOfType('markdown').includes(this.noteLeaf);
    if (!alive) this.noteLeaf = this.app.workspace.getLeaf('split', 'vertical');
    try {
      await this.noteLeaf!.openFile(file, { active: focus });
    } catch (err) {
      console.warn('[Neural Memory] não consegui abrir a nota', err);
    }
  }

  /** Rótulos HTML seguem os neurônios: selecionado, vizinhos, resultado da busca, hubs. */
  private updateLabels() {
    const e = this.engine;
    if (!e || !e.count || (this.frame++ & 1)) return;
    const want: number[] = [];
    const push = (i: number | null) => { if (i !== null && !want.includes(i) && e.isBorn(i) && want.length < MAX_LABELS) want.push(i); };
    push(e.hovered);
    push(e.selected);
    if (e.selected !== null) for (const j of e.neighbors(e.selected)) push(j);
    else {
      for (const i of e.topNeurons) push(i);
    }
    const placed: { x: number; y: number; w: number }[] = [];
    for (let k = 0; k < MAX_LABELS; k++) {
      const el = this.labels[k];
      const i = want[k];
      if (i === undefined) { el.removeClass('is-on'); continue; }
      e.project(i, this.lp);
      // rótulo que cairia em cima de outro já posto fica oculto (o primeiro da lista tem prioridade)
      const w = Math.min(300, (i === e.selected ? 8.5 : 7) * this.titleOf(e.noteAt(i)).length);
      const hit = placed.some((q) => Math.abs(q.y - this.lp.y) < 15 && this.lp.x < q.x + q.w && q.x < this.lp.x + w);
      if (!this.lp.visible || hit) { el.removeClass('is-on'); continue; }
      placed.push({ x: this.lp.x, y: this.lp.y, w });
      const title = this.titleOf(e.noteAt(i));
      if (el.textContent !== title) el.setText(title);
      el.style.transform = `translate(${Math.round(this.lp.x + 12)}px, ${Math.round(this.lp.y - 8)}px)`;
      el.toggleClass('is-sel', i === e.selected);
      el.addClass('is-on');
    }
  }
}
