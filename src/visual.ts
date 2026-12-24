// Ajustes visuais da rede: um único contrato lido pelo painel (ui/SettingsDrawer), pelas configurações salvas
// (settings.ts → data.json do plugin, por cofre) e pelo motor (view.ts copia para EngineSettings.neural).

import type { Msg } from './i18n';

/** live = vale no próximo quadro; tissue = refaz filamentos/dendritos; layout = refaz posições e tecido. */
export type Apply = 'live' | 'tissue' | 'layout';

/** Fundo atrás da rede. Não faz parte do estilo: trocar de estilo mantém o fundo escolhido. */
export type Background = 'tecido' | 'nebulosa' | 'nenhum';

export const BACKGROUNDS: { id: Background; label: Msg }[] = [
  { id: 'tecido', label: 'Tecido neural' },
  { id: 'nebulosa', label: 'Nebulosa' },
  { id: 'nenhum', label: 'Sem fundo' },
];

export interface VisualSettings {
  // fundo
  background: Background;
  backgroundLevel: number;
  // espaço
  repulsion: number;
  minGap: number;
  separation: number;
  clustering: number;
  spread: number;
  // ligações
  thickness: number;
  filamentGlow: number;
  curvature: number;
  bundling: number;
  twigs: number;
  densityComp: number;
  inferredDim: number;
  inferredDash: boolean;
  // pulsos
  pulseSpeed: number;
  frequency: number;
  tail: number;
  propagation: number;
  pulseGlow: number;
  pulseSize: number;
  comet: number;
  maxFanout: number;
  ambient: boolean;
  // neurônios
  neuronSize: number;
  sizeContrast: number;
  nucleus: number;
  dendrites: number;
  dendriteLength: number;
  morphology: number;
  organic: boolean;
  roughness: number;
  // câmera e luz
  rotation: number;
  fov: number;
  zoom: number;
  motion: number;
  depthFocus: number;
  bloom: number;
  bloomRadius: number;
  bloomThreshold: number;
  exposure: number;
  whiteLock: number;
  vignette: number;
}

export type VisualKey = keyof VisualSettings;

export interface FieldSpec {
  key: VisualKey;
  label: Msg;
  group: 'Espaço' | 'Ligações' | 'Pulsos' | 'Neurônios' | 'Câmera e luz' | 'Fundo';
  apply: Apply;
  /** ausente = interruptor (boolean) */
  min?: number;
  max?: number;
  step?: number;
  /** como mostrar o valor: multiplicador (1,2×), porcentagem, inteiro ou graus */
  unit?: 'x' | '%' | 'int' | 'deg';
  hint?: Msg;
}

/** Fica fora de FIELDS porque não conta para saber qual estilo está aceso. */
export const BACKGROUND_LEVEL: FieldSpec = { key: 'backgroundLevel', label: 'Intensidade', group: 'Fundo', apply: 'live', min: 0.2, max: 3, step: 0.05, unit: '%' };

export const FIELDS: FieldSpec[] = [
  { key: 'repulsion', label: 'Distância entre neurônios', group: 'Espaço', apply: 'layout', min: 0.3, max: 3, step: 0.05, unit: 'x' },
  { key: 'minGap', label: 'Distância mínima', group: 'Espaço', apply: 'layout', min: 0, max: 2, step: 0.05, unit: 'x', hint: 'impede corpos sobrepostos' },
  { key: 'separation', label: 'Separação dos grupos', group: 'Espaço', apply: 'layout', min: 1, max: 2.5, step: 0.05, unit: 'x' },
  { key: 'clustering', label: 'Coesão dos grupos', group: 'Espaço', apply: 'layout', min: 0, max: 3, step: 0.05, unit: 'x' },
  { key: 'spread', label: 'Tamanho da rede', group: 'Espaço', apply: 'layout', min: 0.7, max: 1.6, step: 0.05, unit: 'x' },

  { key: 'thickness', label: 'Espessura', group: 'Ligações', apply: 'live', min: 0.3, max: 2.5, step: 0.05, unit: 'x' },
  { key: 'filamentGlow', label: 'Brilho dos filamentos', group: 'Ligações', apply: 'live', min: 0.2, max: 2.5, step: 0.05, unit: 'x' },
  { key: 'curvature', label: 'Curvatura', group: 'Ligações', apply: 'tissue', min: 0, max: 1, step: 0.05, unit: '%' },
  { key: 'bundling', label: 'Feixes entre grupos', group: 'Ligações', apply: 'tissue', min: 0, max: 1, step: 0.05, unit: '%' },
  { key: 'twigs', label: 'Ramos laterais', group: 'Ligações', apply: 'tissue', min: 0, max: 2, step: 0.05, unit: 'x' },
  { key: 'densityComp', label: 'Compensar regiões densas', group: 'Ligações', apply: 'live', min: 0, max: 1, step: 0.05, unit: '%' },
  { key: 'inferredDim', label: 'Esmaecer sugestões', group: 'Ligações', apply: 'live', min: 0, max: 0.95, step: 0.05, unit: '%' },
  { key: 'inferredDash', label: 'Sugestões tracejadas', group: 'Ligações', apply: 'live' },

  { key: 'pulseSpeed', label: 'Velocidade', group: 'Pulsos', apply: 'live', min: 0.2, max: 3, step: 0.05, unit: 'x' },
  { key: 'frequency', label: 'Frequência', group: 'Pulsos', apply: 'live', min: 0, max: 3, step: 0.05, unit: 'x' },
  { key: 'tail', label: 'Cauda do brilho', group: 'Pulsos', apply: 'live', min: 0.2, max: 3, step: 0.05, unit: 'x' },
  { key: 'propagation', label: 'Alcance', group: 'Pulsos', apply: 'live', min: 0, max: 2, step: 0.05, unit: 'x' },
  { key: 'pulseGlow', label: 'Brilho do pulso', group: 'Pulsos', apply: 'live', min: 0.3, max: 2.5, step: 0.05, unit: 'x' },
  { key: 'pulseSize', label: 'Tamanho do pulso', group: 'Pulsos', apply: 'live', min: 0.5, max: 2, step: 0.05, unit: 'x' },
  { key: 'comet', label: 'Forma de cometa', group: 'Pulsos', apply: 'live', min: 0, max: 1, step: 0.05, unit: '%' },
  { key: 'maxFanout', label: 'Ramificações por salto', group: 'Pulsos', apply: 'live', min: 1, max: 12, step: 1, unit: 'int' },
  { key: 'ambient', label: 'Pulsos espontâneos', group: 'Pulsos', apply: 'live' },

  { key: 'neuronSize', label: 'Tamanho', group: 'Neurônios', apply: 'live', min: 0.5, max: 2, step: 0.05, unit: 'x' },
  { key: 'sizeContrast', label: 'Contraste de tamanho', group: 'Neurônios', apply: 'layout', min: 0.3, max: 2, step: 0.05, unit: 'x', hint: 'hubs maiores, folhas menores' },
  { key: 'nucleus', label: 'Núcleo', group: 'Neurônios', apply: 'live', min: 0, max: 2.5, step: 0.05, unit: 'x' },
  { key: 'dendrites', label: 'Dendritos', group: 'Neurônios', apply: 'tissue', min: 0, max: 2, step: 0.05, unit: 'x' },
  { key: 'dendriteLength', label: 'Comprimento dos dendritos', group: 'Neurônios', apply: 'tissue', min: 0.4, max: 1.6, step: 0.05, unit: 'x' },
  { key: 'organic', label: 'Corpos orgânicos', group: 'Neurônios', apply: 'tissue', hint: 'corpo liso, dendritos ramificados e fibras que nascem dele; desligado, o desenho da 0.2' },
  { key: 'morphology', label: 'Variação de forma', group: 'Neurônios', apply: 'tissue', min: 0, max: 1, step: 0.05, unit: '%' },
  { key: 'roughness', label: 'Rugosidade', group: 'Neurônios', apply: 'live', min: 0, max: 2, step: 0.05, unit: 'x' },

  { key: 'rotation', label: 'Rotação automática', group: 'Câmera e luz', apply: 'live', min: 0, max: 3, step: 0.05, unit: 'x' },
  { key: 'fov', label: 'Campo de visão', group: 'Câmera e luz', apply: 'live', min: 25, max: 80, step: 1, unit: 'deg' },
  { key: 'zoom', label: 'Zoom', group: 'Câmera e luz', apply: 'live', min: 0.5, max: 2, step: 0.05, unit: 'x' },
  { key: 'motion', label: 'Movimento', group: 'Câmera e luz', apply: 'live', min: 0, max: 2, step: 0.05, unit: 'x' },
  { key: 'depthFocus', label: 'Profundidade', group: 'Câmera e luz', apply: 'live', min: 0, max: 1, step: 0.05, unit: '%' },
  { key: 'bloom', label: 'Bloom', group: 'Câmera e luz', apply: 'live', min: 0, max: 2.5, step: 0.05, unit: 'x' },
  { key: 'bloomRadius', label: 'Raio do bloom', group: 'Câmera e luz', apply: 'live', min: 0.4, max: 1, step: 0.05, unit: '%' },
  { key: 'bloomThreshold', label: 'Limiar do bloom', group: 'Câmera e luz', apply: 'live', min: 0, max: 1, step: 0.05, unit: '%' },
  { key: 'exposure', label: 'Exposição', group: 'Câmera e luz', apply: 'live', min: 0.5, max: 1.6, step: 0.05, unit: 'x' },
  { key: 'whiteLock', label: 'Puxar para o dourado', group: 'Câmera e luz', apply: 'live', min: 0, max: 1, step: 0.05, unit: '%' },
  { key: 'vignette', label: 'Vinheta', group: 'Câmera e luz', apply: 'live', min: 0, max: 1, step: 0.05, unit: '%' },
];

/** Íris: o visual novo, afinado para cofres densos. Padrão. */
export const IRIS: VisualSettings = {
  background: 'tecido', backgroundLevel: 1,
  repulsion: 1, minGap: 1, separation: 1.3, clustering: 1, spread: 1,
  thickness: 1, filamentGlow: 1, curvature: 0.5, bundling: 0.35, twigs: 1, densityComp: 1, inferredDim: 0.5, inferredDash: true,
  pulseSpeed: 1, frequency: 1, tail: 1, propagation: 1, pulseGlow: 1, pulseSize: 1, comet: 1, maxFanout: 4, ambient: true,
  neuronSize: 1, sizeContrast: 1, nucleus: 1, dendrites: 1, dendriteLength: 0.8, organic: true, morphology: 0.6, roughness: 1,
  rotation: 1, fov: 50, zoom: 1, motion: 1, depthFocus: 0.4, bloom: 1, bloomRadius: 0.75, bloomThreshold: 0.15, exposure: 0.9, whiteLock: 0.25, vignette: 0.55,
};

/**
 * Original: o desenho da versão 0.1. Com estes valores cada melhoria posterior fica desligada.
 * densityComp 0 volta à compensação global antiga, bundling/morphology/depthFocus 0 desligam,
 * maxFanout 12 é "sem limite" para cofres reais, bloomThreshold 0 e whiteLock 0.5 são o pós-processamento de antes.
 */
export const ORIGINAL: VisualSettings = {
  ...IRIS,
  background: 'nenhum',
  minGap: 0, separation: 1, curvature: 0.5, bundling: 0, densityComp: 0, inferredDash: false, comet: 0, maxFanout: 12,
  dendriteLength: 1, organic: false, morphology: 0, depthFocus: 0, bloomRadius: 0.75, bloomThreshold: 0, whiteLock: 0.5,
};

export const PRESETS: { id: string; label: Msg; values: VisualSettings }[] = [
  { id: 'iris', label: 'Íris', values: IRIS },
  { id: 'original', label: 'Original', values: ORIGINAL },
  { id: 'calmo', label: 'Calmo', values: { ...IRIS, pulseSpeed: 0.6, frequency: 0.45, tail: 1.4, rotation: 0.4, motion: 0.6, filamentGlow: 0.85, bloom: 0.85, maxFanout: 3 } },
  { id: 'vivo', label: 'Vivo', values: { ...IRIS, pulseSpeed: 1.4, frequency: 1.8, tail: 1.2, pulseGlow: 1.4, bloom: 1.25, filamentGlow: 1.15, maxFanout: 6, rotation: 1.3 } },
  { id: 'bateria', label: 'Bateria', values: { ...IRIS, frequency: 0.35, ambient: true, bloom: 0.7, rotation: 0.5, motion: 0.6, twigs: 0.4, dendrites: 0.6, depthFocus: 0 } },
];

export function mergeVisual(saved: Partial<VisualSettings> | undefined): VisualSettings {
  const out: VisualSettings = { ...IRIS };
  if (!saved) return out;
  for (const f of [...FIELDS, BACKGROUND_LEVEL]) {
    const v = saved[f.key];
    if (f.min === undefined) {
      if (typeof v === 'boolean') (out as unknown as Record<string, unknown>)[f.key] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      (out as unknown as Record<string, unknown>)[f.key] = Math.min(f.max!, Math.max(f.min, v));
    }
  }
  // quem escolheu "Original" antes de existirem os corpos orgânicos continua com o desenho original
  if (saved.organic === undefined && matchPreset({ ...out, organic: false }) === 'original') out.organic = false;
  // idem para o fundo: o "Original" salvo antes dele continua preto
  if (BACKGROUNDS.some((b) => b.id === saved.background)) out.background = saved.background!;
  else if (matchPreset(out) === 'original') out.background = 'nenhum';
  return out;
}

/** Qual preset os valores atuais reproduzem; null = "Meu". */
export function matchPreset(v: VisualSettings): string | null {
  for (const p of PRESETS) if (FIELDS.every((f) => p.values[f.key] === v[f.key])) return p.id;
  return null;
}

/** Aplica um estilo pronto. O fundo escolhido fica, menos na ida e na volta do "Original", que é preto. */
export function withPreset(cur: VisualSettings, id: string): VisualSettings {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return cur;
  const swap = id === 'original' || (cur.background === 'nenhum' && matchPreset(cur) === 'original');
  return { ...p.values, background: swap ? p.values.background : cur.background, backgroundLevel: cur.backgroundLevel };
}

/** O maior nível de reconstrução que uma mudança de valores pede. */
export function applyLevel(a: VisualSettings, b: VisualSettings): Apply {
  let lvl: Apply = 'live';
  for (const f of FIELDS) {
    if (a[f.key] === b[f.key]) continue;
    if (f.apply === 'layout') return 'layout';
    if (f.apply === 'tissue') lvl = 'tissue';
  }
  return lvl;
}
