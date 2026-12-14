import { ItemView, Notice, TFile, setIcon, type WorkspaceLeaf } from 'obsidian';
import { Stage } from './iris/engine/core/Stage';
import type { EngineSettings, NeuralSettings, SphereSettings } from './iris/engine/core/types';
import { NeuralMemoryEngine, type LabelPoint } from './iris/engine/neural/NeuralMemoryEngine';
import type { Note } from './iris/data/notes';
import { cssVariables } from './iris/design/DesignSystem';
import type NeuralMemoryPlugin from './main';
import type { Snapshot } from './main';
import { fold } from './index/text';
import { applyLevel, type VisualSettings } from './visual';
import { SettingsDrawer } from './ui/SettingsDrawer';

export const VIEW_TYPE = 'neural-memory-view';

/** Ajustes do painel → parâmetros do motor. `neurons`/`connections` não valem no modo de notas reais. */
function toNeural(v: VisualSettings): NeuralSettings {
  const { ambient: _a, inferredDim: _d, motion: _m, ...rest } = v;
  return { neurons: 130, connections: 1, ...rest };
}
// a esfera não é desenhada aqui; o contrato do Stage pede os campos
const SPHERE: SphereSettings = {
  particles: 0, size: 1, rotation: 1, glow: 1, bloom: 1, noise: 1, deformation: 1, pulse: 1,
  repulsion: 1, dispersion: 1, reconstruction: 1, rings: 1, zoom: 1, fov: 50,
};
const QUALITY_LEVEL = { auto: 2, ultra: 0, high: 1, medium: 2, low: 3 } as const;
const MAX_LABELS = 14;

export class NeuralView extends ItemView {
  private stage: Stage | null = null;
  private engine: NeuralMemoryEngine | null = null;
  private notes: Note[] = [];
  private version = -1;
  private engineSettings!: EngineSettings;
  private root!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private labelLayer!: HTMLElement;
  private labels: HTMLElement[] = [];
  private card!: HTMLElement;
  private statsEl!: HTMLElement;
  private clusterEl!: HTMLElement;
  private chipsEl!: HTMLElement;
  private drawer: SettingsDrawer | null = null;
  private visualApplied: VisualSettings | null = null;
  private rebuildTimer = 0;
  /** título exibido: nomes repetidos em pastas diferentes ganham a pasta ("log · notes") */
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
    this.contentEl.empty();
    this.contentEl.addClass('nm-host');
    this.root = this.contentEl.createDiv({ cls: 'nm-root' });
    this.root.createEl('style', { text: cssVariables() }); // variáveis do Design System da Íris, escopo da view
    this.canvas = this.root.createEl('canvas', { cls: 'nm-canvas' });
    this.labelLayer = this.root.createDiv({ cls: 'nm-labels' });
    for (let i = 0; i < MAX_LABELS; i++) this.labels.push(this.labelLayer.createDiv({ cls: 'nm-label' }));
    this.buildHud();
    this.startStage();
    // render só com a aba visível; o Stage também pausa quando o Obsidian é minimizado
    this.registerInterval(window.setInterval(() => this.checkVisible(), 400));
    // atalhos: valem com o foco em qualquer lugar da rede (o canvas não segura foco), nunca em campos de texto
    this.root.tabIndex = -1;
    this.registerDomEvent(this.canvas, 'pointerdown', () => this.root.focus({ preventScroll: true }));
    this.registerDomEvent(this.root, 'keydown', (e) => this.onKey(e));
    this.onData();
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
    const fps = Math.round((frames / elapsed) * 10) / 10;
    const jsPerFrame = Math.round((jsMs / Math.max(1, frames)) * 100) / 100;
    new Notice(`Neural Memory: ${fps} fps, ${jsPerFrame} ms de JS por quadro, qualidade ${st.quality.tier.name}`);
  }

  async onClose() {
    this.disposeStage();
    this.contentEl.empty();
  }

  onResize() {
    this.stage?.resize();
  }

  // ───────────── motor ─────────────

  private startStage() {
    const s = this.plugin.settings;
    this.engineSettings = { sphere: SPHERE, neural: toNeural(s.visual), animation: this.motion(s.visual), quality: s.quality };
    const stage = new Stage(this.canvas, () => this.engineSettings, QUALITY_LEVEL[s.quality]);
    stage.maxFps = s.maxFps;
    stage.onContextRestored = () => {
      this.disposeStage();
      this.startStage();
      this.version = -1;
      this.onData();
    };
    const engine = new NeuralMemoryEngine(stage.bloomPass, () => this.notes);
    engine.setExactMode(true);
    engine.setReducedMotion(this.reduced);
    engine.ambient = s.visual.ambient;
    engine.inferredDim = s.visual.inferredDim;
    this.visualApplied = { ...s.visual };
    engine.onCluster = () => this.renderCluster();
    stage.register(engine);
    stage.setEngine('memory', true);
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
    engine.onHover = (i) => { this.canvas.style.cursor = i === null ? 'grab' : 'pointer'; };
    stage.onFrame = () => this.updateLabels();
    this.stage = stage;
    this.engine = engine;
    stage.start();
  }

  private disposeStage() {
    this.stage?.dispose(); // também libera o motor, as texturas e o contexto WebGL
    this.stage = null;
    this.engine = null;
  }

  private checkVisible() {
    if (!this.stage) return;
    const shown = this.containerEl.isShown() && this.root.offsetWidth > 0 && !document.hidden;
    // oculta: o laço de quadros para de vez (nem requestAnimationFrame fica pedindo)
    if (shown && this.stage.paused) {
      this.stage.paused = false;
      this.stage.start();
      if (this.stale) this.onData();
    }
    else if (!shown && !this.stage.paused) { this.stage.paused = true; this.stage.stop(); }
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
    if (level === 'live' || !e.count) return;
    window.clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => {
      if (!this.engine || this.stage?.paused) { this.stale = true; this.version = -2; return; }
      const t0 = performance.now();
      this.engine.reloadNotes(this.engineSettings.neural, { preserveCamera: true });
      this.plugin.lastRebuildMs = performance.now() - t0;
      this.renderCluster();
    }, 450);
  }

  openDrawer() {
    this.drawer?.open();
  }

  /** Dados novos do índice: reconstrói a rede preservando câmera e seleção, com nascimento e impulso. */
  onData() {
    // aba oculta: não reconstrói agora (custa CPU à toa); reconstrói quando voltar a aparecer
    if (this.stage?.paused && this.version !== -1) {
      this.stale = true;
      return;
    }
    this.stale = false;
    const snap = this.plugin.snapshot();
    if (!snap || !this.engine) {
      this.setEmpty(snap ? '' : 'indexando o cofre…');
      return;
    }
    if (snap.version === this.version) return;
    const first = this.version === -1;
    this.version = snap.version;
    this.notes = snap.notes;
    this.snap = snap;
    const sel = this.engine.selected !== null && this.engine.count ? this.engine.noteAt(this.engine.selected).id : null;
    const selId = sel ? snap.renamed.get(sel) ?? sel : null;
    // a compensação de densidade mora no motor (densityComp); aqui só os nomes repetidos
    this.computeDisplay(snap.notes);
    const t0 = performance.now();
    if (first) this.engine.rebuild(this.engineSettings.neural);
    else this.engine.reloadNotes(this.engineSettings.neural, { preserveCamera: true, newlyBornIds: snap.born, pulseIds: snap.touched, selectedId: selId });
    this.plugin.lastRebuildMs = performance.now() - t0;
    this.setEmpty(snap.notes.length ? '' : 'nenhuma nota Markdown neste cofre');
    this.renderStats();
    this.renderCluster();
    if (selId) this.onSelect(this.engine.indexOf(selId));
    this.runSearch();
  }

  private snap: Snapshot | null = null;
  private stale = false;

  // ───────────── interface ─────────────

  private buildHud() {
    const top = this.root.createDiv({ cls: 'nm-top' });
    const head = top.createDiv({ cls: 'nm-head' });
    head.createDiv({ cls: 'nm-eyebrow', text: 'Neural Memory' });
    this.statsEl = head.createDiv({ cls: 'nm-stats' });

    const search = top.createDiv({ cls: 'nm-search' });
    const box = search.createDiv({ cls: 'nm-search-box' });
    this.searchEl = box.createEl('input', { type: 'search', placeholder: 'pesquisar memória…', attr: { 'aria-label': 'Pesquisar memória' } });
    this.resultsEl = search.createDiv({ cls: 'nm-results' });
    const gear = top.createEl('button', { cls: 'nm-chip nm-gear', attr: { 'aria-label': 'Ajustes da rede', 'aria-expanded': 'false' } });
    setIcon(gear.createSpan({ cls: 'nm-gear-icon' }), 'sliders-horizontal');
    gear.createSpan({ text: 'Ajustes' });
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

    const bottom = this.root.createDiv({ cls: 'nm-bottom' });
    const nav = bottom.createDiv({ cls: 'nm-clusters', attr: { role: 'navigation', 'aria-label': 'Agrupamentos' } });
    nav.createDiv({ cls: 'nm-eyebrow', text: 'Agrupamentos' });
    this.chipsEl = nav.createDiv({ cls: 'nm-cluster-row' });
    this.clusterEl = nav.createDiv({ cls: 'nm-hint', attr: { 'aria-live': 'polite' } });
    // um só ouvinte para os chips, que são refeitos a cada mudança de agrupamentos
    this.registerDomEvent(this.chipsEl, 'click', (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-cluster]');
      if (!b || !this.engine) return;
      const c = Number(b.dataset.cluster);
      if (c < 0) this.engine.overview();
      else this.engine.goToCluster(c);
    });

    const legend = bottom.createDiv({ cls: 'nm-legend' });
    legend.createDiv({ cls: 'nm-leg nm-leg-confirmed', text: 'confirmada · link escrito' });
    legend.createDiv({ cls: 'nm-leg nm-leg-inferred', text: 'inferida · sugestão' });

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
      },
    });
    this.register(() => this.drawer?.destroy());
  }

  private setEmpty(text: string) {
    this.emptyEl.setText(text);
    this.emptyEl.toggleClass('is-on', !!text);
  }

  private renderStats() {
    const st = this.snap?.stats;
    if (!st) return;
    this.statsEl.setText(`${st.notes} neurônios · ${st.confirmed} confirmadas · ${st.inferred} inferidas`);
  }

  /** Chips: visão geral + um por agrupamento; o corrente fica aceso. Refeito só quando a lista ou o corrente mudam. */
  private renderCluster() {
    const e = this.engine;
    if (!e || !this.chipsEl) return;
    const list = e.clusterList();
    const cur = e.currentCluster?.index ?? -1;
    const sig = `${cur}|${list.map((c) => `${c.index}:${c.label}:${c.size}`).join(',')}`;
    if (this.chipsEl.dataset.sig === sig) return;
    this.chipsEl.dataset.sig = sig;
    this.chipsEl.empty();
    const home = this.chipsEl.createEl('button', { cls: `nm-chip nm-pill nm-home${cur < 0 ? ' is-on' : ''}`, attr: { 'data-cluster': '-1', 'aria-pressed': String(cur < 0) } });
    home.createSpan({ cls: 'nm-dot' });
    home.appendText('Visão geral');
    // rótulos repetidos ("wiki", "wiki") ganham número
    const seen = new Map<string, number>();
    for (const c of list) {
      const k = (seen.get(c.label) ?? 0) + 1;
      seen.set(c.label, k);
      const name = k > 1 ? `${c.label} ${k}` : c.label;
      const b = this.chipsEl.createEl('button', { cls: `nm-chip nm-pill${c.index === cur ? ' is-on' : ''}`, attr: { 'data-cluster': String(c.index), 'aria-pressed': String(c.index === cur), title: `${name}: ${c.size} notas` } });
      b.appendText(name);
      b.createSpan({ cls: 'nm-count', text: String(c.size) });
    }
    this.clusterEl.setText(cur < 0 ? 'clique para voar · Esc volta à visão geral · [ ] anterior / próximo' : `${e.currentCluster?.label} · ${e.currentCluster?.size} notas · Esc volta à visão geral`);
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
    const count = new Map<string, number>();
    for (const n of notes) count.set(n.title, (count.get(n.title) ?? 0) + 1);
    this.display.clear();
    for (const n of notes) {
      if ((count.get(n.title) ?? 0) < 2) continue;
      const top = (n.folder ?? '').split('/')[0] || 'raiz';
      this.display.set(n.id, `${n.title} · ${top}`);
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
    if (!hits.length) this.resultsEl.createDiv({ cls: 'nm-result nm-muted', text: 'nada encontrado' });
  }

  private onSelect(i: number | null) {
    this.card.empty();
    this.card.toggleClass('is-on', i !== null);
    if (i === null || !this.engine) return;
    const e = this.engine;
    const n = e.noteAt(i);
    this.card.createDiv({ cls: 'nm-eyebrow', text: n.folder ?? 'raiz do cofre' });
    this.card.createDiv({ cls: 'nm-card-title', text: n.title });
    if (n.tags.length) this.card.createDiv({ cls: 'nm-card-tags', text: n.tags.map((t) => `#${t}`).join('  ') });
    const nb = e.neighbors(i);
    const conf = nb.filter((j) => !e.isInferred(i, j));
    const inf = nb.filter((j) => e.isInferred(i, j));
    const reasons = new Map((this.snap?.inferred.get(n.id) ?? []).map((x) => [x.id, x]));
    const list = (title: string, items: number[], inferred: boolean) => {
      if (!items.length) return;
      const box = this.card.createDiv({ cls: 'nm-rel' });
      box.createDiv({ cls: 'nm-eyebrow', text: `${title} · ${items.length}` });
      for (const j of items.slice(0, 12)) {
        const m = e.noteAt(j);
        const row = box.createDiv({ cls: `nm-rel-item ${inferred ? 'is-inferred' : ''}`, text: m.title });
        const why = reasons.get(m.id);
        if (inferred && why) row.createSpan({ cls: 'nm-why', text: why.reasons.map((r) => r.label).join(' · ') || `força ${why.w}` });
        row.addEventListener('click', () => { this.userPick = true; e.select(j, { fly: true }); this.userPick = false; });
      }
    };
    list('Conexões confirmadas', conf, false);
    list('Conexões inferidas', inf, true);
    const act = this.card.createDiv({ cls: 'nm-actions' });
    const open = act.createEl('button', { cls: 'nm-chip is-strong', text: 'abrir nota' });
    open.addEventListener('click', () => void this.openNote(i, true));
    const close = act.createEl('button', { cls: 'nm-chip', text: 'fechar' });
    close.addEventListener('click', () => e.select(null));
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
    const push = (i: number | null) => { if (i !== null && !want.includes(i) && !e.isVeiled(i) && e.isBorn(i) && want.length < MAX_LABELS) want.push(i); };
    push(e.hovered);
    push(e.selected);
    if (e.selected !== null) for (const j of e.neighbors(e.selected)) push(j);
    else {
      const hubs = [...e.graph.importance.keys()].sort((a, b) => e.graph.importance[b] - e.graph.importance[a]);
      for (const i of hubs.slice(0, 5)) push(i);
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
