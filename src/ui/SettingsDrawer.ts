// Gaveta "Ajustes da rede": painel à direita dentro da própria view. Lê e escreve settings.visual no lugar (o dono do
// objeto é o plugin); quem aplica a mudança no motor é o callback change(), sempre depois de cada alteração.
import { setIcon } from 'obsidian';
import type { NeuralMemorySettings, QualityChoice } from '../settings';
import { BACKGROUNDS, BACKGROUND_LEVEL, FIELDS, IRIS, PRESETS, matchPreset, withPreset, type Background, type FieldSpec, type VisualKey } from '../visual';

export type DrawerChange = 'visual' | 'performance' | 'relations';

export interface DrawerOptions {
  get: () => NeuralMemorySettings; // objeto vivo: a gaveta altera in place
  change: (what: DrawerChange) => Promise<void> | void; // chamado após cada mutação (salva e aplica)
  onToggle?: (open: boolean) => void;
}

type Group = FieldSpec['group'];

const GROUPS: Group[] = ['Espaço', 'Ligações', 'Pulsos', 'Neurônios', 'Câmera e luz'];
const FPS_STEPS = [15, 24, 30, 45, 60];
const QUALITY: { id: QualityChoice; label: string }[] = [
  { id: 'auto', label: 'Automática' },
  { id: 'ultra', label: 'Ultra' },
  { id: 'high', label: 'Alta' },
  { id: 'medium', label: 'Média' },
  { id: 'low', label: 'Baixa' },
];
/** Diâmetro do knob em px: o mesmo número aparece no CSS (.nm-drawer-range) e na conta do tick e do preenchimento. */
const KNOB = 14;
const SAVED = 'Salvo neste cofre';

let seq = 0;

/** Número em pt-BR, até duas casas, sem zeros à direita: 1,4 · 0,25 · 1. */
function trimNum(v: number): string {
  return String(Math.round(v * 100) / 100).replace('.', ',');
}

/** Alinha o valor ao passo do campo (o navegador já faz isso, mas o campo pode vir de um JSON antigo). */
function snap(n: number, step: number | undefined): number {
  if (!step || !Number.isFinite(n)) return n;
  const dec = (String(step).split('.')[1] ?? '').length;
  return Number(n.toFixed(dec));
}

function formatValue(f: FieldSpec, v: number): string {
  switch (f.unit) {
    case '%':
      return `${Math.round(v * 100)}%`;
    case 'int':
      return f.key === 'maxFanout' && v === f.max ? 'sem limite' : String(Math.round(v));
    case 'deg':
      return `${Math.round(v)}°`;
    default:
      return `${trimNum(v)}×`;
  }
}

/** Posição 0..1 do valor no intervalo do campo. */
function fraction(min: number, max: number, v: number): number {
  return Math.min(1, Math.max(0, (v - min) / (max - min)));
}

/** Posição no trilho que bate com o centro do knob (o knob anda de KNOB/2 até largura - KNOB/2). */
function knobCalc(p: number): string {
  return `calc(${KNOB / 2}px + (100% - ${KNOB}px) * ${p})`;
}

function fpsIndex(fps: number): number {
  let best = 0;
  FPS_STEPS.forEach((v, i) => {
    if (Math.abs(v - fps) < Math.abs(FPS_STEPS[best] - fps)) best = i;
  });
  return best;
}

interface RangeCtrl {
  f: FieldSpec;
  input: HTMLInputElement;
  out: HTMLElement;
}

export class SettingsDrawer {
  private readonly opts: DrawerOptions;
  private readonly uid: string;
  private readonly ac = new AbortController();
  private readonly panel: HTMLElement;

  private closeBtn!: HTMLButtonElement;
  private resetBtn!: HTMLButtonElement;
  private statusEl!: HTMLElement;
  private mineEl!: HTMLElement;
  private fpsInput!: HTMLInputElement;
  private fpsOut!: HTMLElement;
  private inferredEl!: HTMLButtonElement;

  private readonly ranges: RangeCtrl[] = [];
  private readonly switches: { f: FieldSpec; el: HTMLButtonElement }[] = [];
  private readonly presetBtns: { id: string; el: HTMLButtonElement }[] = [];
  private readonly bgBtns: { id: Background; el: HTMLButtonElement }[] = [];
  private bgLevelRow!: HTMLElement;
  private readonly qualityBtns: { id: QualityChoice; el: HTMLButtonElement }[] = [];

  private opened = false;
  private destroyed = false;
  private pending = 0;
  private failed = false;
  private liveFrame = 0;
  private liveBusy = false;
  private liveDirty = false;

  constructor(parent: HTMLElement, opts: DrawerOptions) {
    this.opts = opts;
    this.uid = `nm-drawer-${++seq}`;

    this.panel = parent.createDiv({
      cls: 'nm-drawer-panel',
      attr: { role: 'dialog', 'aria-labelledby': `${this.uid}-title`, 'aria-hidden': 'true' },
    });

    // cabeçalho fixo
    const head = this.panel.createDiv({ cls: 'nm-drawer-head' });
    head.createEl('h2', { cls: 'nm-drawer-title', text: 'Ajustes', attr: { id: `${this.uid}-title` } });
    this.closeBtn = head.createEl('button', { cls: 'nm-icon-btn', attr: { type: 'button', 'aria-label': 'Fechar ajustes' } });
    setIcon(this.closeBtn, 'x');

    // corpo rolável
    const body = this.panel.createDiv({ cls: 'nm-drawer-body' });
    this.buildPresets(body);
    this.buildBackground(body);
    for (const g of GROUPS) this.buildGroup(body, g);
    this.buildConnections(body);
    this.buildPerformance(body);

    // rodapé fixo
    const foot = this.panel.createDiv({ cls: 'nm-drawer-foot' });
    this.statusEl = foot.createSpan({ cls: 'nm-drawer-status', text: SAVED, attr: { 'aria-live': 'polite' } });
    this.resetBtn = foot.createEl('button', { cls: 'nm-drawer-reset', text: 'Restaurar padrão', attr: { type: 'button' } });

    // a gaveta fica sobre a tela 3D: roda do mouse e toque não chegam à câmera, e o teclado não dispara atalhos da view
    this.on(this.panel, 'wheel', (e) => e.stopPropagation());
    this.on(this.panel, 'pointerdown', (e) => e.stopPropagation());
    this.on(this.panel, 'keydown', (e) => {
      const ke = e as KeyboardEvent;
      ke.stopPropagation();
      if (ke.key === 'Escape') {
        ke.preventDefault();
        this.close();
      }
    });
    this.on(this.closeBtn, 'click', () => this.close());
    this.on(this.resetBtn, 'click', () => {
      Object.assign(this.opts.get().visual, { background: IRIS.background, backgroundLevel: IRIS.backgroundLevel });
      this.applyPreset('iris');
    });

    this.refresh();
  }

  open(): void {
    if (this.destroyed || this.opened) return;
    this.opened = true;
    this.refresh();
    this.panel.addClass('is-open');
    this.panel.setAttr('aria-hidden', 'false');
    this.opts.onToggle?.(true);
    this.closeBtn.focus({ preventScroll: true });
  }

  close(): void {
    if (this.destroyed || !this.opened) return;
    this.opened = false;
    this.panel.removeClass('is-open');
    this.panel.setAttr('aria-hidden', 'true');
    this.opts.onToggle?.(false);
  }

  toggle(): void {
    if (this.opened) this.close();
    else this.open();
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** Relê os valores do objeto de ajustes para os controles, sem disparar change. */
  refresh(): void {
    if (this.destroyed) return;
    for (const c of this.ranges) {
      c.input.value = String(this.readNum(c.f.key));
      this.paint(c);
    }
    for (const s of this.switches) this.setSwitch(s.el, this.readBool(s.f.key));
    this.syncPresets();
    this.syncBackground();
    this.syncPerf();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelLive();
    this.ac.abort();
    this.panel.remove();
  }

  // ---- construção ----

  private buildPresets(body: HTMLElement): void {
    body.createDiv({ cls: 'nm-drawer-label', text: 'Estilo' });
    const row = body.createDiv({ cls: 'nm-choices', attr: { role: 'group', 'aria-label': 'Estilo' } });
    for (const p of PRESETS) {
      const el = row.createEl('button', {
        cls: 'nm-choice',
        text: p.label,
        attr: { type: 'button', 'aria-pressed': 'false' },
      });
      this.on(el, 'click', () => this.applyPreset(p.id));
      this.presetBtns.push({ id: p.id, el });
    }
    // "Meu": estado sem nome, acende quando os valores não batem com nenhum estilo pronto
    this.mineEl = row.createEl('span', { cls: 'nm-choice nm-drawer-mine', text: 'Meu' });
  }

  private buildBackground(body: HTMLElement): void {
    body.createDiv({ cls: 'nm-drawer-label', text: 'Fundo' });
    const row = body.createDiv({ cls: 'nm-choices', attr: { role: 'group', 'aria-label': 'Fundo' } });
    for (const b of BACKGROUNDS) {
      const el = row.createEl('button', { cls: 'nm-choice', text: b.label, attr: { type: 'button', 'aria-pressed': 'false' } });
      this.on(el, 'click', () => {
        this.opts.get().visual.background = b.id;
        this.syncBackground();
        void this.run('visual');
      });
      this.bgBtns.push({ id: b.id, el });
    }
    this.bgLevelRow = this.buildRange(body, BACKGROUND_LEVEL);
  }

  private buildGroup(body: HTMLElement, group: Group): void {
    const fields = FIELDS.filter((f) => f.group === group);
    if (fields.length === 0) return;
    body = this.section(body, group, group === GROUPS[0]);
    for (const f of fields) {
      if (f.min === undefined) this.buildSwitch(body, f);
      else this.buildRange(body, f);
    }
  }

  private buildConnections(body: HTMLElement): void {
    body = this.section(body, 'Sugestões');
    const id = `${this.uid}-showInferred`;
    const row = body.createDiv({ cls: 'nm-drawer-row is-switch' });
    row.createEl('label', { cls: 'nm-drawer-label', text: 'Mostrar sugestões', attr: { for: id } });
    this.inferredEl = row.createEl('button', {
      cls: 'nm-drawer-switch',
      attr: { id, type: 'button', role: 'switch', 'aria-checked': 'false' },
    });
    body.createDiv({
      cls: 'nm-drawer-note',
      text: 'Linha cheia: links que você escreveu. Linha tracejada: ligações sugeridas pelo plugin, que nunca são gravadas nas notas.',
    });
    this.on(this.inferredEl, 'click', () => {
      const s = this.opts.get();
      s.showInferred = !s.showInferred;
      this.syncPerf();
      void this.run('relations');
    });
  }

  private buildPerformance(body: HTMLElement): void {
    body = this.section(body, 'Desempenho');

    const id = `${this.uid}-fps`;
    const row = body.createDiv({ cls: 'nm-drawer-row' });
    row.createEl('label', { cls: 'nm-drawer-label', text: 'Limite de quadros', attr: { for: id } });
    const track = row.createDiv({ cls: 'nm-drawer-track' });
    this.fpsInput = track.createEl('input', {
      cls: 'nm-drawer-range',
      attr: { id, type: 'range', min: '0', max: String(FPS_STEPS.length - 1), step: '1' },
    });
    this.fpsOut = row.createSpan({ cls: 'nm-drawer-val' });
    this.on(this.fpsInput, 'input', () => {
      const idx = Math.round(Number(this.fpsInput.value));
      this.fpsOut.setText(`${FPS_STEPS[idx]} fps`);
    });
    this.on(this.fpsInput, 'change', () => {
      const idx = Math.round(Number(this.fpsInput.value));
      this.opts.get().maxFps = FPS_STEPS[idx];
      this.syncPerf();
      void this.run('performance');
    });

    const field = body.createDiv({
      cls: 'nm-drawer-field',
      attr: { title: 'Automática: baixa sozinha quando os quadros atrasam.' },
    });
    field.createDiv({ cls: 'nm-drawer-label', text: 'Qualidade' });
    const chips = field.createDiv({ cls: 'nm-choices', attr: { role: 'group', 'aria-label': 'Qualidade' } });
    for (const q of QUALITY) {
      const el = chips.createEl('button', {
        cls: 'nm-choice',
        text: q.label,
        attr: { type: 'button', 'aria-pressed': 'false' },
      });
      this.on(el, 'click', () => {
        this.opts.get().quality = q.id;
        this.syncPerf();
        void this.run('performance');
      });
      this.qualityBtns.push({ id: q.id, el });
    }
  }

  /** Grupo que abre e fecha; devolve onde colocar os controles. */
  private section(body: HTMLElement, title: string, open = false): HTMLElement {
    const sec = body.createEl('details', { cls: 'nm-drawer-sec' });
    sec.open = open;
    const head = sec.createEl('summary', { cls: 'nm-drawer-sec-title' });
    head.createSpan({ text: title });
    setIcon(head.createSpan({ cls: 'nm-drawer-chevron' }), 'chevron-down');
    return sec.createDiv({ cls: 'nm-drawer-sec-body' });
  }

  private buildRange(body: HTMLElement, f: FieldSpec): HTMLElement {
    const min = f.min ?? 0;
    const max = f.max ?? 1;
    const id = `${this.uid}-${f.key}`;
    const row = body.createDiv({ cls: 'nm-drawer-row', attr: f.hint ? { title: f.hint } : {} });
    row.createEl('label', { cls: 'nm-drawer-label', text: f.label, attr: { for: id } });

    const track = row.createDiv({ cls: 'nm-drawer-track' });
    const input = track.createEl('input', {
      cls: 'nm-drawer-range',
      attr: { id, type: 'range', min: String(min), max: String(max), step: String(f.step ?? 1) },
    });
    // marca do padrão da Íris, para ver de relance quanto já se afastou dele
    const tick = track.createSpan({ cls: 'nm-drawer-tick', attr: { 'aria-hidden': 'true' } });
    tick.style.left = knobCalc(fraction(min, max, IRIS[f.key] as number));

    const out = row.createSpan({ cls: 'nm-drawer-val' });
    const ctrl: RangeCtrl = { f, input, out };
    this.ranges.push(ctrl);

    // ao vivo: aplica a cada quadro (rAF); reorganiza: só ao soltar, para não refazer a rede a cada pixel
    this.on(input, 'input', () => {
      this.write(f.key, snap(Number(input.value), f.step));
      this.paint(ctrl);
      this.syncPresets();
      if (f.apply === 'live') this.emitLive();
    });
    this.on(input, 'change', () => {
      this.write(f.key, snap(Number(input.value), f.step));
      this.paint(ctrl);
      this.syncPresets();
      if (f.apply !== 'live') void this.run('visual');
    });
    return row;
  }

  private buildSwitch(body: HTMLElement, f: FieldSpec): void {
    const id = `${this.uid}-${f.key}`;
    const row = body.createDiv({ cls: 'nm-drawer-row is-switch', attr: f.hint ? { title: f.hint } : {} });
    row.createEl('label', { cls: 'nm-drawer-label', text: f.label, attr: { for: id } });
    const el = row.createEl('button', {
      cls: 'nm-drawer-switch',
      attr: { id, type: 'button', role: 'switch', 'aria-checked': 'false' },
    });
    this.switches.push({ f, el });
    this.on(el, 'click', () => {
      this.write(f.key, !this.readBool(f.key));
      this.setSwitch(el, this.readBool(f.key));
      this.syncPresets();
      void this.run('visual');
    });
  }

  // ---- estado dos controles ----

  /** Texto, aria e preenchimento de um campo; não toca no valor do input (quem arrasta é o navegador). */
  private paint(c: RangeCtrl): void {
    const v = this.readNum(c.f.key);
    const text = formatValue(c.f, v);
    c.out.setText(text);
    c.input.setAttr('aria-valuetext', text);
    c.input.style.setProperty('--nm-fill', knobCalc(fraction(c.f.min ?? 0, c.f.max ?? 1, v)));
  }

  private setSwitch(el: HTMLElement, on: boolean): void {
    el.setAttr('aria-checked', String(on));
    el.toggleClass('is-on', on);
  }

  private syncPresets(): void {
    const cur = matchPreset(this.opts.get().visual);
    for (const p of this.presetBtns) {
      const on = p.id === cur;
      p.el.toggleClass('is-on', on);
      p.el.setAttr('aria-pressed', String(on));
    }
    this.mineEl.toggleClass('is-on', cur === null);
  }

  private syncBackground(): void {
    const cur = this.opts.get().visual.background;
    for (const b of this.bgBtns) {
      b.el.toggleClass('is-on', b.id === cur);
      b.el.setAttr('aria-pressed', String(b.id === cur));
    }
    this.bgLevelRow.toggleClass('is-hidden', cur === 'nenhum');
  }

  private syncPerf(): void {
    const s = this.opts.get();
    const idx = fpsIndex(s.maxFps);
    this.fpsInput.value = String(idx);
    const text = `${FPS_STEPS[idx]} fps`;
    this.fpsOut.setText(text);
    this.fpsInput.setAttr('aria-valuetext', text);
    this.fpsInput.style.setProperty('--nm-fill', knobCalc(idx / (FPS_STEPS.length - 1)));
    for (const q of this.qualityBtns) {
      const on = q.id === s.quality;
      q.el.toggleClass('is-on', on);
      q.el.setAttr('aria-pressed', String(on));
    }
    this.setSwitch(this.inferredEl, s.showInferred);
  }

  private applyPreset(id: string): void {
    const v = this.opts.get().visual;
    Object.assign(v, withPreset(v, id));
    this.cancelLive(); // o change abaixo já leva todos os valores
    this.refresh();
    void this.run('visual');
  }

  // ---- leitura e escrita nos ajustes ----

  private readNum(key: VisualKey): number {
    const v = (this.opts.get().visual as unknown as Record<VisualKey, unknown>)[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : (IRIS[key] as number);
  }

  private readBool(key: VisualKey): boolean {
    const v = (this.opts.get().visual as unknown as Record<VisualKey, unknown>)[key];
    return typeof v === 'boolean' ? v : (IRIS[key] as boolean);
  }

  private write(key: VisualKey, v: number | boolean): void {
    (this.opts.get().visual as unknown as Record<VisualKey, number | boolean>)[key] = v;
  }

  // ---- disparo de change ----

  /** Campos ao vivo: no máximo um quadro por vez, e nunca dois salvamentos em paralelo. */
  private emitLive(): void {
    if (this.liveFrame) return;
    this.liveFrame = requestAnimationFrame(() => {
      this.liveFrame = 0;
      if (this.liveBusy) {
        this.liveDirty = true;
        return;
      }
      this.liveBusy = true;
      void this.run('visual').finally(() => {
        this.liveBusy = false;
        if (this.liveDirty && !this.destroyed) {
          this.liveDirty = false;
          this.emitLive();
        }
      });
    });
  }

  private cancelLive(): void {
    if (this.liveFrame) cancelAnimationFrame(this.liveFrame);
    this.liveFrame = 0;
    this.liveDirty = false;
  }

  private async run(what: DrawerChange): Promise<void> {
    this.pending++;
    this.failed = false;
    this.paintStatus();
    try {
      await this.opts.change(what);
    } catch (err) {
      this.failed = true;
      console.error('Neural Memory: ajuste não salvo', err);
    } finally {
      this.pending--;
      this.paintStatus();
    }
  }

  private paintStatus(): void {
    if (this.destroyed) return;
    const error = this.failed && this.pending === 0;
    this.statusEl.setText(this.pending > 0 ? 'Salvando…' : error ? 'Não foi salvo' : SAVED);
    this.statusEl.toggleClass('is-error', error);
  }

  private on(el: EventTarget, type: string, fn: (e: Event) => void): void {
    el.addEventListener(type, fn, { signal: this.ac.signal });
  }
}
