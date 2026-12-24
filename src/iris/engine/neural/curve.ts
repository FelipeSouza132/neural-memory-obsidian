/**
 * Curva orgânica sem dependência do three.js: Catmull-Rom centrípeta (a mesma fórmula do three) com
 * tabela de comprimento de arco e quadros por transporte paralelo. Roda no worker.
 */
const DIV = 12; // divisões da tabela de comprimento por trecho

export class Curve {
  private c = new Float64Array(12 * 16);
  private segs = 0;
  private arc = new Float64Array(DIV * 16 + 1);
  length = 0;
  /** último ponto e tangente lidos */
  x = 0; y = 0; z = 0;
  tx = 0; ty = 0; tz = 1;

  /** `p` = pontos de controle em sequência (x, y, z); `n` = quantos */
  set(p: ArrayLike<number>, n: number): this {
    const S = n - 1;
    this.segs = S;
    if (this.c.length < S * 12) this.c = new Float64Array(S * 12);
    if (this.arc.length < S * DIV + 1) this.arc = new Float64Array(S * DIV + 1);
    const at = (i: number, a: number) => (i < 0 ? 2 * p[a] - p[3 + a] : i >= n ? 2 * p[(n - 1) * 3 + a] - p[(n - 2) * 3 + a] : p[i * 3 + a]);
    const gap = (i: number) => {
      const dx = at(i + 1, 0) - at(i, 0), dy = at(i + 1, 1) - at(i, 1), dz = at(i + 1, 2) - at(i, 2);
      return Math.pow(dx * dx + dy * dy + dz * dz, 0.25);
    };
    for (let s = 0; s < S; s++) {
      let d0 = gap(s - 1), d1 = gap(s), d2 = gap(s + 1);
      if (d1 < 1e-4) d1 = 1;
      if (d0 < 1e-4) d0 = d1;
      if (d2 < 1e-4) d2 = d1;
      for (let a = 0; a < 3; a++) {
        const x0 = at(s - 1, a), x1 = at(s, a), x2 = at(s + 1, a), x3 = at(s + 2, a);
        const t1 = ((x1 - x0) / d0 - (x2 - x0) / (d0 + d1) + (x2 - x1) / d1) * d1;
        const t2 = ((x2 - x1) / d1 - (x3 - x1) / (d1 + d2) + (x3 - x2) / d2) * d1;
        const o = s * 12 + a * 4;
        this.c[o] = x1;
        this.c[o + 1] = t1;
        this.c[o + 2] = -3 * x1 + 3 * x2 - 2 * t1 - t2;
        this.c[o + 3] = 2 * x1 - 2 * x2 + t1 + t2;
      }
    }
    let px = p[0], py = p[1], pz = p[2], acc = 0;
    this.arc[0] = 0;
    for (let i = 1; i <= S * DIV; i++) {
      this.eval(i / DIV);
      acc += Math.hypot(this.x - px, this.y - py, this.z - pz);
      px = this.x; py = this.y; pz = this.z;
      this.arc[i] = acc;
    }
    this.length = acc;
    return this;
  }

  /** posição e tangente no parâmetro 0‥trechos */
  private eval(t: number) {
    const s = Math.min(this.segs - 1, Math.max(0, Math.floor(t)));
    const f = t - s, c = this.c, o = s * 12;
    this.x = c[o] + f * (c[o + 1] + f * (c[o + 2] + f * c[o + 3]));
    this.y = c[o + 4] + f * (c[o + 5] + f * (c[o + 6] + f * c[o + 7]));
    this.z = c[o + 8] + f * (c[o + 9] + f * (c[o + 10] + f * c[o + 11]));
    const dx = c[o + 1] + f * (2 * c[o + 2] + 3 * f * c[o + 3]);
    const dy = c[o + 5] + f * (2 * c[o + 6] + 3 * f * c[o + 7]);
    const dz = c[o + 9] + f * (2 * c[o + 10] + 3 * f * c[o + 11]);
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l > 1e-9) { this.tx = dx / l; this.ty = dy / l; this.tz = dz / l; }
  }

  /** ponto (e tangente) na fração `u` do comprimento */
  at(u: number): this {
    const target = Math.min(1, Math.max(0, u)) * this.length;
    let lo = 0, hi = this.segs * DIV;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (this.arc[m] <= target) lo = m;
      else hi = m;
    }
    const w = this.arc[hi] - this.arc[lo];
    this.eval((lo + (w > 1e-12 ? (target - this.arc[lo]) / w : 0)) / DIV);
    return this;
  }
}

/** Texels RGBA que crescem dobrando: vira a textura estática lida pelos shaders. */
export class Texels {
  a: Float32Array;
  n = 0;
  constructor(cap = 1 << 16) {
    this.a = new Float32Array(cap);
  }
  reserve(k: number): number {
    const o = this.n;
    if (o + k > this.a.length) {
      let c = this.a.length * 2;
      while (c < o + k) c *= 2;
      const b = new Float32Array(c);
      b.set(this.a.subarray(0, o));
      this.a = b;
    }
    this.n += k;
    return o;
  }

  /**
   * Grava `segs + 1` anéis da curva, 2 texels por anel: (centro, extra) e o quadro local como quatérnio
   * (x = normal, y = binormal, z = tangente). Devolve o índice do primeiro texel.
   */
  strand(curve: Curve, segs: number, ox: number, oy: number, oz: number, extra: (k: number) => number): number {
    const first = this.reserve((segs + 1) * 8);
    let nx = 0, ny = 0, nz = 0;
    let o = first;
    for (let k = 0; k <= segs; k++) {
      curve.at(k / segs);
      const { tx, ty, tz } = curve;
      if (k === 0) {
        // eixo menos alinhado à tangente dá a primeira normal
        const ax = Math.abs(tx), ay = Math.abs(ty), az = Math.abs(tz);
        const ex = ax <= ay && ax <= az ? 1 : 0, ey = !ex && ay <= az ? 1 : 0, ez = !ex && !ey ? 1 : 0;
        nx = ty * ez - tz * ey; ny = tz * ex - tx * ez; nz = tx * ey - ty * ex;
      } else {
        const d = nx * tx + ny * ty + nz * tz;
        nx -= d * tx; ny -= d * ty; nz -= d * tz;
      }
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
      const a = this.a;
      a[o] = curve.x - ox; a[o + 1] = curve.y - oy; a[o + 2] = curve.z - oz; a[o + 3] = extra(k);
      quat(nx, ny, nz, bx, by, bz, tx, ty, tz, a, o + 4);
      o += 8;
    }
    return first / 4;
  }
}

/** Matriz de rotação (colunas X, Y, Z) → quatérnio. */
function quat(m00: number, m10: number, m20: number, m01: number, m11: number, m21: number, m02: number, m12: number, m22: number, out: Float32Array, o: number) {
  const tr = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = w;
}
