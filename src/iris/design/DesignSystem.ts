/**
 * DesignSystem — fonte única de cor, tipografia e movimento.
 * Regra do produto: fundo #000 absoluto; paleta exclusivamente laranja → âmbar → dourado.
 * Os shaders recebem a mesma rampa (GLSL gerado daqui) e o CSS recebe as mesmas variáveis.
 */
export const palette = {
  void: '#000000',
  ember: '#3b1000',
  rust: '#b03a00',
  orange: '#ff6a00',
  amber: '#ffa21f',
  gold: '#ffcf63',
  paleGold: '#ffeeb4',
  // texto
  text: '#ffe0b0',
  textMuted: 'rgba(255, 178, 80, 0.62)',
  textDim: 'rgba(255, 160, 50, 0.34)',
  line: 'rgba(255, 150, 40, 0.16)',
  lineStrong: 'rgba(255, 170, 60, 0.38)',
} as const;

/** Rampa de energia usada pelos shaders: 0 = brasa apagada … 1 = ouro pálido. */
export const energyRamp: ReadonlyArray<readonly [number, string]> = [
  [0.0, '#000000'],
  [0.12, '#3b1000'],
  [0.32, '#b03a00'],
  [0.52, '#ff6a00'],
  [0.7, '#ffa21f'],
  [0.86, '#ffcf63'],
  [1.0, '#ffeeb4'],
];

/** Três tons dentro da mesma família quente para diferenciar agrupamentos de topo. */
export const vaults = {
  primary: { id: 'primary', label: 'Primary', color: '#ff9114' }, // âmbar
  secondary: { id: 'secondary', label: 'Secondary', color: '#ff4d12' }, // laranja queimado
  accent: { id: 'accent', label: 'Accent', color: '#ffc72e' }, // dourado
} as const;
export type VaultId = keyof typeof vaults;
export const vaultOrder: VaultId[] = ['primary', 'secondary', 'accent'];

export const typography = {
  sans: "'Sora', 'Helvetica Neue', system-ui, -apple-system, 'Segoe UI', sans-serif",
  mono: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
} as const;

export const motion = {
  fast: 160,
  base: 320,
  slow: 640,
  easeOut: 'cubic-bezier(0.22, 1, 0.36, 1)',
  easeInOut: 'cubic-bezier(0.65, 0, 0.35, 1)',
} as const;

/** Cor como vetor RGB 0‥1 (sem conversão de espaço de cor: o pipeline é display-referred). */
export function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const f = (n: number) => n.toFixed(4);
const v3 = (hex: string) => {
  const [r, g, b] = rgb(hex);
  return `vec3(${f(r)}, ${f(g)}, ${f(b)})`;
};

/** GLSL: `vec3 energy(float t)` — rampa de energia do Design System. */
export function energyGLSL(): string {
  const stops = energyRamp;
  let body = `vec3 energy(float t) {\n  t = clamp(t, 0.0, 1.0);\n  vec3 c = ${v3(stops[0][1])};\n`;
  for (let i = 1; i < stops.length; i++) {
    body += `  c = mix(c, ${v3(stops[i][1])}, smoothstep(${f(stops[i - 1][0])}, ${f(stops[i][0])}, t));\n`;
  }
  body += '  return c;\n}\n';
  return body;
}

export function cssVariables(): string {
  const p = palette;
  return `:root{
  --void:${p.void};--ember:${p.ember};--rust:${p.rust};--orange:${p.orange};--amber:${p.amber};--gold:${p.gold};--pale-gold:${p.paleGold};
  --text:${p.text};--text-muted:${p.textMuted};--text-dim:${p.textDim};--line:${p.line};--line-strong:${p.lineStrong};
  --v-primary:${vaults.primary.color};--v-secondary:${vaults.secondary.color};--v-accent:${vaults.accent.color};
  --font-sans:${typography.sans};--font-mono:${typography.mono};
  --ease-out:${motion.easeOut};--ease-in-out:${motion.easeInOut};
  --dur-fast:${motion.fast}ms;--dur-base:${motion.base}ms;--dur-slow:${motion.slow}ms;
  color-scheme: dark;
}`;
}

export function applyDesignSystem(): void {
  const el = document.createElement('style');
  el.id = 'nm-design-system';
  el.textContent = cssVariables();
  document.head.prepend(el);
}
