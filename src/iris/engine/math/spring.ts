/**
 * Mola amortecida (semi-implícita, com subpassos para estabilidade).
 * Usada para parâmetros visuais (kick de estado, montagem da rede, câmera).
 */
export class Spring {
  value: number;
  velocity = 0;
  target: number;
  constructor(value = 0, public stiffness = 140, public damping = 16) {
    this.value = value;
    this.target = value;
  }
  step(dt: number): number {
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = this.stiffness * (this.target - this.value) - this.damping * this.velocity;
      this.velocity += a * h;
      this.value += this.velocity * h;
    }
    return this.value;
  }
  /** Razão de amortecimento ζ = c / (2√k). ζ<1 → overshoot. */
  get zeta(): number {
    return this.damping / (2 * Math.sqrt(this.stiffness));
  }
  kick(v: number) {
    this.velocity += v;
  }
  settled(eps = 1e-3): boolean {
    return Math.abs(this.value - this.target) < eps && Math.abs(this.velocity) < eps;
  }
}
