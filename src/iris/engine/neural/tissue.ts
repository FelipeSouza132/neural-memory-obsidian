import { Rng } from '../math/rng';
import { Simplex3 } from '../math/simplex';
import { Curve, Texels } from './curve';
import type { GraphData } from './graph';
import type { Clustering } from './layout';

/**
 * O "tecido" da rede: axônios, ramos laterais e dendritos.
 * Aqui só nascem as CURVAS (centro + quadro de cada anel), gravadas numa textura; a malha de cada tubo é um
 * molde único que a GPU repete e veste sobre a curva. Uma rede de mil notas cabe em poucos MB, contra centenas
 * quando cada vértice era guardado. Sem three.js e sem DOM: roda no worker.
 */
export const SAMPLES = 32;
export const STAT_W = 2048;
/** texels por neurônio no começo da textura: (posição, aglomeração), (cor, raio), (eixo, forma) */
export const NEURON_TEXELS = 3;
/** braços que deformam o corpo de cada neurônio (direção, peso) */
export const LOBES = 8;

/** Tubos com o mesmo molde: uma chamada de desenho. */
export interface StrandSet {
  segs: number;
  radial: number;
  count: number;
  a: Float32Array;
  b: Float32Array;
  c: Float32Array | null;
}

export interface TissueData {
  /** textura estática RGBA (STAT_W de largura): neurônios, braços e anéis dos tubos */
  stat: Float32Array;
  filaments: StrandSet[];
  dendrites: StrandSet[];
  /** SAMPLES+1 pontos por aresta, uniformes em comprimento de arco (posição dos impulsos) */
  edgeSamples: Float32Array;
  edgeLen: Float32Array;
}

/** Parâmetros do tecido vindos do painel. */
export interface TissueOptions {
  curvature: number;
  bundling: number;
  twigs: number;
  dendrites: number;
  dendriteLength: number;
  morphology: number;
  /** árvores dendríticas ramificadas e fibras que nascem do corpo (falso = o tecido da 0.2) */
  organic: boolean;
  detail: number;
  clusters: Clustering;
  /** raio do layout (tamanho da célula da grade de densidade) */
  layoutRadius: number;
}

class Strands {
  private a: number[] = [];
  private b: number[] = [];
  private c: number[] = [];
  constructor(private segs: number, private radial: number) {}
  add(a: number[], b: number[], c?: number[]) {
    this.a.push(...a);
    this.b.push(...b);
    if (c) this.c.push(...c);
  }
  out(): StrandSet {
    return { segs: this.segs, radial: this.radial, count: this.a.length / 4, a: Float32Array.from(this.a), b: Float32Array.from(this.b), c: this.c.length ? Float32Array.from(this.c) : null };
  }
}

type V = [number, number, number];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const mad = (a: V, b: V, k: number): V => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/**
 * Grade de densidade das fibras. Cada amostra de curva deposita seu comprimento de arco (trilinear) nos nós;
 * a leitura em um ponto de uma fibra isolada dá ≈ 0,44·célula, então `crowd` ≈ quantas OUTRAS fibras passam a uma célula.
 */
class DensityGrid {
  private data: Float32Array;
  private nx: number;
  private ny: number;
  private nz: number;
  private ox: number;
  private oy: number;
  private oz: number;
  readonly cell: number;

  constructor(samples: Float32Array, cell: number) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < samples.length; i += 3) {
      const x = samples[i], y = samples[i + 1], z = samples[i + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    if (!Number.isFinite(x0)) (x0 = y0 = z0 = 0), (x1 = y1 = z1 = 1);
    // teto de nós: a célula cresce se a rede for muito grande
    const span = Math.max(x1 - x0, y1 - y0, z1 - z0) + 2 * cell;
    this.cell = Math.max(cell, span / 64);
    const c = this.cell;
    this.ox = x0 - c;
    this.oy = y0 - c;
    this.oz = z0 - c;
    this.nx = Math.ceil((x1 - x0) / c) + 3;
    this.ny = Math.ceil((y1 - y0) / c) + 3;
    this.nz = Math.ceil((z1 - z0) / c) + 3;
    this.data = new Float32Array(this.nx * this.ny * this.nz);
  }

  splat(x: number, y: number, z: number, w: number) {
    const fx = (x - this.ox) / this.cell, fy = (y - this.oy) / this.cell, fz = (z - this.oz) / this.cell;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    const { nx, ny, nz } = this;
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return;
    const tx = fx - ix, ty = fy - iy, tz = fz - iz;
    const b = (iz * ny + iy) * nx + ix;
    const d = this.data;
    const sx = 1, sy = nx, sz = nx * ny;
    d[b] += w * (1 - tx) * (1 - ty) * (1 - tz);
    d[b + sx] += w * tx * (1 - ty) * (1 - tz);
    d[b + sy] += w * (1 - tx) * ty * (1 - tz);
    d[b + sx + sy] += w * tx * ty * (1 - tz);
    d[b + sz] += w * (1 - tx) * (1 - ty) * tz;
    d[b + sx + sz] += w * tx * (1 - ty) * tz;
    d[b + sy + sz] += w * (1 - tx) * ty * tz;
    d[b + sx + sy + sz] += w * tx * ty * tz;
  }

  /** comprimento de fibra por perto, em "fibras" (1 ≈ uma fibra passando exatamente aqui) */
  read(x: number, y: number, z: number): number {
    const fx = (x - this.ox) / this.cell, fy = (y - this.oy) / this.cell, fz = (z - this.oz) / this.cell;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    const { nx, ny, nz } = this;
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return 0;
    const tx = fx - ix, ty = fy - iy, tz = fz - iz;
    const b = (iz * ny + iy) * nx + ix;
    const d = this.data;
    const sy = nx, sz = nx * ny;
    const v =
      d[b] * (1 - tx) * (1 - ty) * (1 - tz) + d[b + 1] * tx * (1 - ty) * (1 - tz) +
      d[b + sy] * (1 - tx) * ty * (1 - tz) + d[b + 1 + sy] * tx * ty * (1 - tz) +
      d[b + sz] * (1 - tx) * (1 - ty) * tz + d[b + 1 + sz] * tx * (1 - ty) * tz +
      d[b + sy + sz] * (1 - tx) * ty * tz + d[b + 1 + sy + sz] * tx * ty * tz;
    return v / (0.444 * this.cell);
  }
}

/** Afasta uma direção sorteada das ligações do neurônio; `k` = quanto do desvio aplicar. */
function steerAway(d0: V, dirs: V[], k: number): V {
  if (!dirs.length || k <= 0) return d0;
  let away = d0;
  const gain = 1.5 / Math.max(1, Math.sqrt(dirs.length));
  for (let it = 0; it < 4; it++) {
    let f: V = [0, 0, 0];
    for (const v of dirs) {
      const c = (dot(away, v) + 0.35) / 1.35;
      if (c > 0) f = mad(f, v, c * c);
    }
    away = unit(mad(away, f, -gain));
  }
  return unit([d0[0] + (away[0] - d0[0]) * k, d0[1] + (away[1] - d0[1]) * k, d0[2] + (away[2] - d0[2]) * k]);
}

export function buildTissue(g: GraphData, pos: Float32Array, radii: Float32Array, colors: Float32Array, morph: { axis: Float32Array; shape: Float32Array }, o: TissueOptions, seed = 31): TissueData {
  const rng = new Rng(seed);
  const noise = new Simplex3(seed);
  const E = g.edges.length;
  const n = g.notes.length;
  const curv = o.curvature / 0.5;
  const bundling = Math.max(0, Math.min(1, o.bundling));
  const twigMul = Math.max(0, o.twigs);
  const denMul = Math.max(0, o.dendrites);
  const { detail, organic } = o;
  // rede muito grande: cada árvore dendrítica fica um pouco mais simples (na tela elas são minúsculas)
  const thin = Math.max(0.4, Math.min(1, 300 / Math.max(1, n)));
  const tex = new Texels(1 << 18);
  tex.reserve(n * (NEURON_TEXELS + LOBES) * 4);
  const edgeSamples = new Float32Array(E * (SAMPLES + 1) * 3);
  const edgeLen = new Float32Array(E);

  // feixes entre grupos — cada agrupamento tem uma "porta" na face voltada para o outro grupo
  const cl = bundling > 0 && o.clusters.k > 1 ? o.clusters : null;
  let clSpread: Float32Array | null = null;
  if (cl) {
    clSpread = new Float32Array(cl.k);
    const cnt = new Float32Array(cl.k);
    for (let i = 0; i < n; i++) {
      const c = cl.assign[i];
      clSpread[c] += Math.hypot(pos[i * 3] - cl.centroids[c * 3], pos[i * 3 + 1] - cl.centroids[c * 3 + 1], pos[i * 3 + 2] - cl.centroids[c * 3 + 2]);
      cnt[c]++;
    }
    for (let c = 0; c < cl.k; c++) clSpread[c] = cnt[c] ? clSpread[c] / cnt[c] : 0;
  }
  const gate = (c: number, other: number): V => {
    const cc: V = [cl!.centroids[c * 3], cl!.centroids[c * 3 + 1], cl!.centroids[c * 3 + 2]];
    const d: V = [cl!.centroids[other * 3] - cc[0], cl!.centroids[other * 3 + 1] - cc[1], cl!.centroids[other * 3 + 2] - cc[2]];
    const D = Math.hypot(...d) || 1;
    return mad(cc, d, Math.min(clSpread![c] * 0.8, D * 0.3) / D);
  };

  // 1) curvas dos axônios
  const curves: Curve[] = new Array(E);
  const bp = new Float64Array(10 * 3);
  for (let e = 0; e < E; e++) {
    const { a, b } = g.edges[e];
    const A: V = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]];
    const B: V = [pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]];
    const L = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
    const dir: V = [(B[0] - A[0]) / (L || 1), (B[1] - A[1]) / (L || 1), (B[2] - A[2]) / (L || 1)];
    // base ortonormal ao eixo da conexão
    const p1 = unit(cross(dir, [noise.noise(e * 0.7, 1.3, 0.1), noise.noise(e * 0.7, 5.1, 2.2), noise.noise(e * 0.7, 9.4, 4.4)]));
    const p2 = unit(cross(dir, p1));
    const bend = L * 0.3 * curv;
    let c1 = mad(mad(mad(A, dir, L * 0.3), p1, noise.noise(a, b, 3.3) * bend), p2, noise.noise(a, b, 7.7) * bend);
    let c2 = mad(mad(mad(B, dir, -L * 0.3), p1, noise.noise(b, a, 1.1) * bend), p2, noise.noise(b, a, 5.9) * bend);
    let wobble = 0.07 * curv;
    let K = 7;
    if (cl && cl.assign[a] !== cl.assign[b]) {
      // ligação entre grupos sai pela porta do grupo de origem e entra pela do destino (substância branca)
      const gA = gate(cl.assign[a], cl.assign[b]);
      const gB = gate(cl.assign[b], cl.assign[a]);
      c1 = mad(c1, [gA[0] - c1[0], gA[1] - c1[1], gA[2] - c1[2]], bundling);
      c2 = mad(c2, [gB[0] - c2[0], gB[1] - c2[1], gB[2] - c2[2]], bundling);
      wobble *= 1 - 0.75 * bundling;
      K = 9;
    }
    // Bézier cúbica amostrada + ruído simplex nos pontos internos → Catmull-Rom orgânica
    for (let k = 0; k <= K; k++) {
      const t = k / K, s = 1 - t;
      const w0 = s * s * s, w1 = 3 * s * s * t, w2 = 3 * s * t * t, w3 = t * t * t;
      let x = A[0] * w0 + c1[0] * w1 + c2[0] * w2 + B[0] * w3;
      let y = A[1] * w0 + c1[1] * w1 + c2[1] * w2 + B[1] * w3;
      let z = A[2] * w0 + c1[2] * w1 + c2[2] * w2 + B[2] * w3;
      if (k > 0 && k < K) {
        x += noise.noise(x * 0.9, y * 0.9, e) * wobble * L;
        y += noise.noise(y * 0.9, z * 0.9, e + 5) * wobble * L;
        z += noise.noise(z * 0.9, x * 0.9, e + 9) * wobble * L;
      }
      bp[k * 3] = x; bp[k * 3 + 1] = y; bp[k * 3 + 2] = z;
    }
    const curve = (curves[e] = new Curve().set(bp, K + 1));
    edgeLen[e] = curve.length;
    for (let k = 0; k <= SAMPLES; k++) {
      curve.at(k / SAMPLES);
      const q = (e * (SAMPLES + 1) + k) * 3;
      edgeSamples[q] = curve.x;
      edgeSamples[q + 1] = curve.y;
      edgeSamples[q + 2] = curve.z;
    }
  }

  // 2) aglomeração — quantas outras fibras passam perto de cada amostra (e de cada corpo)
  const crowd = new Float32Array(E * (SAMPLES + 1));
  const neuronCrowd = new Float32Array(n);
  if (E > 0) {
    const grid = new DensityGrid(edgeSamples, Math.min(1.6, Math.max(0.5, o.layoutRadius * 0.1)));
    for (let e = 0; e < E; e++) {
      const w = edgeLen[e] / SAMPLES;
      for (let k = 0; k <= SAMPLES; k++) {
        const q = (e * (SAMPLES + 1) + k) * 3;
        grid.splat(edgeSamples[q], edgeSamples[q + 1], edgeSamples[q + 2], k === 0 || k === SAMPLES ? w * 0.5 : w);
      }
    }
    for (let e = 0; e < E; e++) {
      for (let k = 0; k <= SAMPLES; k++) {
        const q = (e * (SAMPLES + 1) + k) * 3;
        // a própria fibra vale ≈ 1 no meio e ≈ ½ nas pontas
        crowd[e * (SAMPLES + 1) + k] = Math.max(0, grid.read(edgeSamples[q], edgeSamples[q + 1], edgeSamples[q + 2]) - (k === 0 || k === SAMPLES ? 0.5 : 1));
      }
    }
    // cada ligação que nasce no corpo conta ≈ ½ ali
    for (let i = 0; i < n; i++) neuronCrowd[i] = Math.max(0, grid.read(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]) - 0.5 * g.adj[i].length);
  }

  // 3) axônios e ramos laterais
  const longFil = new Strands(SAMPLES, 6);
  const shortFil = new Strands(SAMPLES / 2, 5);
  const twigSet = new Strands(8, 4);
  const cp = new Float64Array(6 * 3);
  const cv = new Curve();
  // quanto o corpo "puxa" a raiz de cada fibra: com muitas ligações, cada raiz engrossa menos
  const rootK = (i: number) => (organic ? Math.max(0.3, Math.min(1, 2 / Math.sqrt(Math.max(1, g.adj[i].length)))) : 0);
  // com muitas fibras, só as compridas pedem o molde detalhado
  const longFrom = E > 800 ? 26 : 14;
  for (let e = 0; e < E; e++) {
    const { a, b, w } = g.edges[e];
    const inferred = g.edges[e].inferred ? 1 : 0;
    const len = edgeLen[e];
    const kr = inferred ? 0.25 : 1;
    const segs = len * 5.5 * (0.55 + 0.45 * detail);
    const set = segs > longFrom && detail > 0.5 ? longFil : shortFil;
    const off = tex.strand(curves[e], SAMPLES, 0, 0, 0, (k) => crowd[e * (SAMPLES + 1) + k]);
    set.add([off, set === longFil ? 1 : 2, e, 0], [a, b, w, len], [inferred, 0, rootK(a) * kr, rootK(b) * kr]);

    // ramos laterais (filamentos finos que nascem no axônio e terminam livres)
    const nTwig = Math.round((len / 3.2) * (0.5 + rng.next()) * detail * twigMul);
    for (let t = 0; t < Math.min(Math.max(3, Math.round(3 * twigMul)), nTwig); t++) {
      const u0 = 0.18 + rng.next() * 0.64;
      const c = curves[e].at(u0);
      const tan: V = [c.tx, c.ty, c.tz];
      let cur: V = [c.x, c.y, c.z];
      const side = unit(cross([rng.gauss(), rng.gauss(), rng.gauss()], tan));
      let d = unit([tan[0] * 0.35 + side[0] * 0.9, tan[1] * 0.35 + side[1] * 0.9, tan[2] * 0.35 + side[2] * 0.9]);
      const tl = len * (0.1 + rng.next() * 0.14);
      cp.set(cur, 0);
      for (let s = 1; s <= 3; s++) {
        d = unit(mad(d, [noise.noise(cur[0], cur[1], s), noise.noise(cur[1], cur[2], s + 3), noise.noise(cur[2], cur[0], s + 6)], 0.7));
        cur = mad(cur, d, tl / 3);
        cp.set(cur, s * 3);
      }
      const tw = crowd[e * (SAMPLES + 1) + Math.round(u0 * SAMPLES)];
      twigSet.add([tex.strand(cv.set(cp, 4), 8, 0, 0, 0, () => tw), 1, e, 1], [a, b, w, len], [inferred, u0, 0, 0]);
    }
  }

  // 4) dendritos
  const trunk = new Strands(10, 5);
  const branch = new Strands(6, 4);
  const lobes = n * NEURON_TEXELS * 4;
  for (let i = 0; i < n; i++) {
    const r = radii[i];
    const imp = g.importance[i];
    const C: V = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const links: V[] = [];
    for (const { to } of g.adj[i]) {
      const v: V = [pos[to * 3] - C[0], pos[to * 3 + 1] - C[1], pos[to * 3 + 2] - C[2]];
      if (dot(v, v) > 1e-8) links.push(unit(v));
    }
    const arms: [V, number][] = [];
    // quantidade × "Dendritos" (0 = nenhum)
    const base = (3.5 + imp * 4.5) * (0.55 + 0.45 * detail) * (organic ? 0.5 + 0.5 * thin : 1);
    const count = denMul <= 0 ? 0 : Math.max(Math.round(3 * Math.min(1, denMul)), Math.round(base * denMul));

    /** cresce um ramo a partir de `from`: passos curtos, direção com memória e um campo de ruído que o faz serpentear */
    const grow = (from: V, d: V, len: number, steps: number, wander: number, salt: number, f: number): V[] => {
      const pts: V[] = [from];
      let cur = from;
      for (let s = 1; s <= steps; s++) {
        d = unit(mad(d, [noise.noise(cur[0] * f, cur[1] * f, salt), noise.noise(cur[1] * f, cur[2] * f, salt + 17), noise.noise(cur[2] * f, cur[0] * f, salt + 31)], wander));
        cur = mad(cur, d, len / steps);
        pts.push(cur);
      }
      return pts;
    };
    const lay = (set: Strands, segs: number, pts: V[], r0: number, r1: number, t0: number, t1: number, depth: number) => {
      pts.forEach((p, k) => cp.set(p, k * 3));
      cv.set(cp, pts.length);
      set.add([tex.strand(cv, segs, C[0], C[1], C[2], () => 0), 1, i, depth], [r0, r1, t0, t1]);
    };

    for (let k = 0; k < count; k++) {
      if (!organic) {
        const d0 = steerAway(unit([rng.gauss(), rng.gauss(), rng.gauss()]), links, o.morphology);
        const len = r * (2.3 + rng.next() * 2.6) * (0.85 + 0.5 * imp) * o.dendriteLength;
        const rad = Math.max(0.02, r * 0.115);
        lay(trunk, 10, grow(mad(C, d0, r * 0.55), d0, len, 4, 0.85, i + k, 0.8), rad, 0, 0, 1, 0);
        if (rng.chance(0.75 * detail + 0.15)) {
          const u0 = 0.4 + rng.next() * 0.3;
          cv.at(u0);
          const root: V = [cv.x, cv.y, cv.z];
          const nd = unit(mad([cv.tx, cv.ty, cv.tz], [rng.gauss(), rng.gauss(), rng.gauss()], 0.9));
          lay(branch, 6, grow(root, nd, len * 0.5, 3, 0.8, k + 1, 1), rad * 0.62 * Math.pow(1 - u0, 0.75), 0, u0, 1, 1);
        }
        continue;
      }
      // direção: de alguns sorteios, a mais distante dos outros dendritos e das ligações (árvores espalhadas)
      let d0: V = [0, 1, 0];
      let best = -Infinity;
      for (let t = 0; t < 7; t++) {
        const v = unit([rng.gauss(), rng.gauss(), rng.gauss()]);
        let near = -1;
        for (const [a] of arms) near = Math.max(near, dot(a, v));
        for (const l of links) near = Math.max(near, dot(l, v) * 0.85 - 0.05);
        if (-near > best) { best = -near; d0 = v; }
      }
      const len = r * (2.7 + rng.next() * 2.7) * (0.85 + 0.5 * imp) * o.dendriteLength;
      const rad = Math.max(0.02, r * (0.1 + rng.next() * 0.045));
      arms.push([d0, 0.7 + rng.next() * 0.45]);
      lay(trunk, 10, grow(mad(C, d0, r * 0.9), d0, len, 5, 0.55, i * 1.7 + k * 5.3, 0.75), rad, rad * 0.1, 0, 1, 0);
      // forquilhas: cada filho nasce mais fino que o tronco naquele ponto e abre em ângulo agudo
      const forks = (rng.chance(0.85) ? 1 : 0) + (rng.chance(0.45 * detail * thin) ? 1 : 0) + (rng.chance(imp * 0.55 * detail * thin) ? 1 : 0);
      const stems: { p: V; t: V; u: number }[] = [];
      for (let f = 0; f < forks; f++) {
        const u = Math.min(0.82, 0.24 + f * 0.2 + rng.next() * 0.2);
        cv.at(u);
        stems.push({ p: [cv.x, cv.y, cv.z], t: [cv.tx, cv.ty, cv.tz], u });
      }
      for (const [f, s] of stems.entries()) {
        const side = unit(cross([rng.gauss(), rng.gauss(), rng.gauss()], s.t));
        const nd = unit(mad(s.t, side, 0.55 + rng.next() * 0.55));
        const cl2 = len * (1 - s.u) * (0.65 + rng.next() * 0.5);
        const cr = (rad + (rad * 0.1 - rad) * s.u) * 0.72;
        const tEnd = Math.min(1, s.u + cl2 / len);
        lay(branch, 6, grow(s.p, nd, cl2, 4, 0.6, i * 2.3 + k * 3.1 + f * 7.7, 0.95), cr, cr * 0.12, s.u, tEnd, 1);
        if (rng.chance(0.35 * detail * thin)) {
          cv.at(0.45 + rng.next() * 0.25);
          const p: V = [cv.x, cv.y, cv.z], t: V = [cv.tx, cv.ty, cv.tz];
          const g2 = unit(mad(t, unit(cross([rng.gauss(), rng.gauss(), rng.gauss()], t)), 0.8));
          lay(branch, 6, grow(p, g2, cl2 * 0.5, 3, 0.6, i + k * 9.1 + f, 1.1), cr * 0.45, cr * 0.08, (s.u + tEnd) / 2, 1, 2);
        }
      }
    }

    // braços do corpo: os dendritos e, com menos peso, as ligações escritas mais fortes
    if (organic) {
      const strong = [...g.adj[i]].filter((x) => !g.edges[x.edge].inferred).sort((x, y) => g.edges[y.edge].w - g.edges[x.edge].w || x.to - y.to).slice(0, 3);
      const list = arms.slice(0, LOBES - strong.length);
      for (const { edge } of strong) {
        // a direção em que a fibra realmente sai do corpo, não a reta até o vizinho
        const fromA = g.edges[edge].a === i;
        const c = curves[edge].at(fromA ? Math.min(0.5, (r * 1.2) / edgeLen[edge]) : 1 - Math.min(0.5, (r * 1.2) / edgeLen[edge]));
        list.push([unit([c.x - C[0], c.y - C[1], c.z - C[2]]), 0.6 * rootK(i) + 0.15]);
      }
      list.forEach(([d, w], k) => tex.a.set([d[0], d[1], d[2], w], lobes + (i * LOBES + k) * 4));
    }
  }

  for (let i = 0; i < n; i++) {
    const q = i * NEURON_TEXELS * 4;
    tex.a.set([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], neuronCrowd[i], colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2], radii[i],
      morph.axis[i * 3], morph.axis[i * 3 + 1], morph.axis[i * 3 + 2], morph.shape[i]], q);
  }

  const stat = new Float32Array(Math.max(1, Math.ceil(tex.n / 4 / STAT_W)) * STAT_W * 4);
  stat.set(tex.a.subarray(0, tex.n));
  return {
    stat,
    filaments: [longFil, shortFil, twigSet].map((s) => s.out()).filter((s) => s.count),
    dendrites: [trunk, branch].map((s) => s.out()).filter((s) => s.count),
    edgeSamples,
    edgeLen,
  };
}
