import type * as THREE from 'three';

/** Camadas de render: o bloom é seletivo — só o que está em LAYER_BLOOM brilha. */
export const LAYER_BLOOM = 1;
/** Oclusores (pretos) existem só no passe do bloom, para esconder filamentos atrás dos corpos. */
export const LAYER_OCCLUDER = 2;

/** Parâmetros da esfera que o Procedural Lab controla (todos multiplicadores, salvo indicação). */
export interface SphereSettings {
  /** quantidade de partículas (absoluta) */
  particles: number;
  size: number;
  rotation: number;
  glow: number;
  bloom: number;
  noise: number;
  deformation: number;
  pulse: number;
  repulsion: number;
  dispersion: number;
  reconstruction: number;
  rings: number;
  zoom: number;
  /** campo de visão vertical em graus */
  fov: number;
}

/** Parâmetros da rede neural que o Procedural Lab controla. */
export interface NeuralSettings {
  /** quantidade de neurônios (absoluta) — reconstrói */
  neurons: number;
  /** densidade relativa de conexões — reconstrói */
  connections: number;
  thickness: number;
  filamentGlow: number;
  nucleus: number;
  pulseSpeed: number;
  frequency: number;
  propagation: number;
  tail: number;
  /** coesão dos agrupamentos no layout — reconstrói */
  clustering: number;
  /** repulsão entre neurônios no layout — reconstrói */
  repulsion: number;
  rotation: number;
  zoom: number;
  bloom: number;
  fov: number;
  // NM: ajustes do painel do Neural Memory (ver src/visual.ts para faixas e padrões)
  minGap: number;
  separation: number;
  spread: number;
  curvature: number;
  bundling: number;
  twigs: number;
  densityComp: number;
  inferredDash: boolean;
  pulseGlow: number;
  pulseSize: number;
  maxFanout: number;
  neuronSize: number;
  sizeContrast: number;
  dendrites: number;
  dendriteLength: number;
  morphology: number;
  roughness: number;
  depthFocus: number;
  bloomRadius: number;
  bloomThreshold: number;
  exposure: number;
  whiteLock: number;
  vignette: number;
  /** NM: pulso em forma de cometa (0 = esfera do Íris, 1 = cometa). Opcional: ausente vale 1. */
  comet?: number;
}

export type QualityMode = 'auto' | 'ultra' | 'high' | 'medium' | 'low';

/** O que os motores leem a cada quadro. */
export interface EngineSettings {
  sphere: SphereSettings;
  neural: NeuralSettings;
  /** intensidade global das animações (0‥2) */
  animation: number;
  quality: QualityMode;
}

/** Estatísticas que cada motor informa ao Lab. */
export interface EngineStat {
  label: string;
  value: number;
}

export interface QualityTier {
  level: number;
  name: string;
  dprCap: number;
  msaa: number;
  /** níveis de mip do bloom (0 = bloom desligado) */
  bloomMips: number;
  /** resolução do passe de bloom relativa ao buffer principal */
  bloomScale: number;
  /** multiplicador efetivo da contagem de partículas da esfera */
  particleScale: number;
  /** 0‥1: detalhe da rede (segmentos de tubo, dendritos) */
  neuralDetail: number;
}

export interface PointerState {
  /** coordenadas normalizadas −1‥1 (y para cima) */
  nx: number;
  ny: number;
  /** pixels CSS relativos ao canvas */
  px: number;
  py: number;
  inside: boolean;
  down: boolean;
  type: 'mouse' | 'touch' | 'pen';
}

export interface FrameContext {
  quality: QualityTier;
  settings: EngineSettings;
  pointer: PointerState;
  width: number;
  height: number;
  pixelRatio: number;
  /** uniform compartilhado: 1 durante o passe do bloom seletivo */
  bloomPass: { value: number };
}

/** Contrato entre o Stage (renderer + pós-processamento) e cada motor/tela. */
export interface SceneEngine {
  readonly id: string;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  /** Multiplicador de bloom que o estado atual do motor pede (1 = neutro). */
  readonly bloomBoost: number;
  update(dt: number, t: number, ctx: FrameContext): void;
  resize(width: number, height: number): void;
  setQuality(q: QualityTier): void;
  activate(input: import('./Input').Input): void;
  /** contagem de objetos para o indicador do Lab */
  stats(): EngineStat[];
  deactivate(): void;
  dispose(): void;
}
