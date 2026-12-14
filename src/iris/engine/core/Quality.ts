import type { QualityTier } from './types';

export const TIERS: QualityTier[] = [
  { level: 0, name: 'Ultra', dprCap: 2, msaa: 4, bloomMips: 5, bloomScale: 0.5, particleScale: 1, neuralDetail: 1 },
  { level: 1, name: 'Alta', dprCap: 1.75, msaa: 4, bloomMips: 5, bloomScale: 0.5, particleScale: 1, neuralDetail: 0.85 },
  { level: 2, name: 'Média', dprCap: 1.35, msaa: 2, bloomMips: 4, bloomScale: 0.4, particleScale: 0.7, neuralDetail: 0.65 },
  { level: 3, name: 'Baixa', dprCap: 1, msaa: 0, bloomMips: 3, bloomScale: 0.33, particleScale: 0.45, neuralDetail: 0.45 },
];

/**
 * Qualidade adaptativa: mede o tempo de quadro e sobe/desce de nível com histerese.
 * Degrada rápido (conforto visual primeiro), sobe devagar e desiste de subir se isso falhou há pouco.
 */
export class QualityManager {
  level: number;
  auto = true;
  fps = 60;
  private acc = 0;
  private frames = 0;
  private sinceChange = 0;
  private goodWindows = 0;
  private blockUpUntil = 0;
  private clock = 0;
  private lastUpgrade = -999;
  onChange?: (tier: QualityTier) => void;
  /** NM: quadros por segundo pedidos; os limiares de subir/descer qualidade são relativos a ele */
  targetFps = 60;

  constructor(startLevel: number) {
    this.level = startLevel;
  }

  get tier(): QualityTier {
    return TIERS[this.level];
  }

  setLevel(level: number) {
    const l = Math.max(0, Math.min(TIERS.length - 1, level));
    if (l === this.level) return;
    this.level = l;
    this.sinceChange = 0;
    this.goodWindows = 0;
    this.onChange?.(this.tier);
  }

  /** Chamar uma vez por quadro com o dt real (segundos). */
  sample(dt: number) {
    this.clock += dt;
    this.sinceChange += dt;
    this.acc += dt;
    this.frames++;
    if (this.frames < 45) return;
    const avg = this.acc / this.frames;
    this.fps = 1 / avg;
    this.acc = 0;
    this.frames = 0;
    if (!this.auto || this.sinceChange < 2.5) return;
    // NM: no Íris os limiares eram fixos (42 e 57 fps); aqui seguem o teto de FPS
    const slow = 1 / (this.targetFps * 0.7);
    const fast = 1 / (this.targetFps * 0.95);
    if (avg > slow && this.level < TIERS.length - 1) {
      // caiu abaixo de ~42 fps
      if (this.clock - this.lastUpgrade < 10) this.blockUpUntil = this.clock + 60;
      this.setLevel(this.level + 1);
    } else if (avg < fast && this.level > 0 && this.clock > this.blockUpUntil) {
      this.goodWindows++;
      if (this.goodWindows >= 4) {
        this.lastUpgrade = this.clock;
        this.setLevel(this.level - 1);
      }
    } else if (avg >= fast) {
      this.goodWindows = 0;
    }
  }
}
