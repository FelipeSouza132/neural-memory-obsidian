import * as THREE from 'three';
import { Simplex3 } from '../math/simplex';
import { Rng } from '../math/rng';
import type { GraphData } from './graph';

export const SAMPLES = 32;
const FIL_RADIUS = 0.05;
const TWIG_RADIUS = 0.026;

type V4 = [number, number, number, number];

/** NM: Float32Array que cresce dobrando (no Íris eram arrays de JS convertidos no fim). */
class Grow {
  a: Float32Array;
  n = 0;
  constructor(cap = 4096) {
    this.a = new Float32Array(cap);
  }
  need(k: number) {
    if (this.n + k <= this.a.length) return;
    let c = this.a.length * 2;
    while (c < this.n + k) c *= 2;
    const b = new Float32Array(c);
    b.set(this.a.subarray(0, this.n));
    this.a = b;
  }
  out(): Float32Array {
    return this.a.slice(0, this.n);
  }
}

class Accum {
  pos = new Grow(1 << 16);
  nor = new Grow(1 << 16);
  center = new Grow(1 << 16);
  info = new Grow(1 << 16);
  colA = new Grow(1 << 16);
  colB = new Grow(1 << 16);
  weight = new Grow(1 << 14);
  /** NM: atributo extra por vértice (aExtra nos filamentos, aRot nos dendritos) */
  extra = new Grow(1 << 16);
  idx: Uint32Array = new Uint32Array(1 << 16);
  nIdx = 0;
  private P = new THREE.Vector3();

  constructor(private extraSize = 0, private twoColors = true) {}

  /**
   * NM: anexa um tubo ao longo da curva sem criar um TubeGeometry: os mesmos quadros de Frenet e os mesmos
   * pontos (`computeFrenetFrames`, `getPointAt`) e a mesma ordem de vértices e índices do three.js.
   * `infoFn(u)` devolve o vec4 de cada anel e `extraFn(u)` o atributo extra.
   */
  addCurve(curve: THREE.Curve<THREE.Vector3>, segs: number, radius: number, radial: number, infoFn: (u: number) => V4, ca: number[], cb: number[], w = 1, extraFn?: (u: number) => number[]) {
    const frames = curve.computeFrenetFrames(segs, false);
    const ring = radial + 1;
    const count = (segs + 1) * ring;
    const base = this.pos.n / 3;
    this.pos.need(count * 3);
    this.nor.need(count * 3);
    this.center.need(count * 3);
    this.info.need(count * 4);
    this.colA.need(count * 3);
    if (this.twoColors) this.colB.need(count * 3);
    this.weight.need(count);
    this.extra.need(count * this.extraSize);
    const pos = this.pos.a, nor = this.nor.a, cen = this.center.a, inf = this.info.a, cA = this.colA.a, cB = this.colB.a, wt = this.weight.a, ex = this.extra.a;
    const P = this.P;
    for (let i = 0; i <= segs; i++) {
      curve.getPointAt(i / segs, P);
      const N = frames.normals[i];
      const B = frames.binormals[i];
      const u = i / segs;
      const iv = infoFn(u);
      const xv = extraFn ? extraFn(u) : null;
      for (let j = 0; j <= radial; j++) {
        const v = (j / radial) * Math.PI * 2;
        const sn = Math.sin(v);
        const cs = -Math.cos(v);
        let nx = cs * N.x + sn * B.x, ny = cs * N.y + sn * B.y, nz = cs * N.z + sn * B.z;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= l; ny /= l; nz /= l;
        const o3 = this.pos.n;
        pos[o3] = P.x + radius * nx; pos[o3 + 1] = P.y + radius * ny; pos[o3 + 2] = P.z + radius * nz;
        nor[o3] = nx; nor[o3 + 1] = ny; nor[o3 + 2] = nz;
        cen[o3] = P.x; cen[o3 + 1] = P.y; cen[o3 + 2] = P.z;
        cA[o3] = ca[0]; cA[o3 + 1] = ca[1]; cA[o3 + 2] = ca[2];
        if (this.twoColors) { cB[o3] = cb[0]; cB[o3 + 1] = cb[1]; cB[o3 + 2] = cb[2]; }
        this.pos.n += 3; this.nor.n += 3; this.center.n += 3; this.colA.n += 3;
        if (this.twoColors) this.colB.n += 3;
        const o4 = this.info.n;
        inf[o4] = iv[0]; inf[o4 + 1] = iv[1]; inf[o4 + 2] = iv[2]; inf[o4 + 3] = iv[3];
        this.info.n += 4;
        wt[this.weight.n++] = w;
        for (let k = 0; k < this.extraSize; k++) ex[this.extra.n++] = xv ? xv[k] ?? 0 : 0;
      }
    }
    const need = this.nIdx + segs * radial * 6;
    if (need > this.idx.length) {
      let c = this.idx.length * 2;
      while (c < need) c *= 2;
      const b = new Uint32Array(c);
      b.set(this.idx.subarray(0, this.nIdx));
      this.idx = b;
    }
    const ix = this.idx;
    for (let j = 1; j <= segs; j++) {
      for (let i = 1; i <= radial; i++) {
        const a = base + ring * (j - 1) + (i - 1);
        const b = base + ring * j + (i - 1);
        const c = base + ring * j + i;
        const d = base + ring * (j - 1) + i;
        ix[this.nIdx++] = a; ix[this.nIdx++] = b; ix[this.nIdx++] = d;
        ix[this.nIdx++] = b; ix[this.nIdx++] = c; ix[this.nIdx++] = d;
      }
    }
  }

  toGeometry(attrNames: { info: string; colA: string; colB?: string; extra?: string }): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.out(), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.out(), 3));
    g.setAttribute('aCenter', new THREE.BufferAttribute(this.center.out(), 3));
    g.setAttribute(attrNames.info, new THREE.BufferAttribute(this.info.out(), 4));
    g.setAttribute(attrNames.colA, new THREE.BufferAttribute(this.colA.out(), 3));
    if (attrNames.colB && this.twoColors) g.setAttribute(attrNames.colB, new THREE.BufferAttribute(this.colB.out(), 3));
    g.setAttribute('aWeight', new THREE.BufferAttribute(this.weight.out(), 1));
    if (attrNames.extra && this.extraSize > 0) g.setAttribute(attrNames.extra, new THREE.BufferAttribute(this.extra.out(), this.extraSize));
    g.setIndex(new THREE.BufferAttribute(this.idx.slice(0, this.nIdx), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 40);
    return g;
  }
}

export interface Tissue {
  filament: THREE.BufferGeometry;
  dendrite: THREE.BufferGeometry;
  /** SAMPLES+1 pontos por aresta, uniformes em comprimento de arco (posição dos impulsos) */
  edgeSamples: Float32Array;
  edgeLen: Float32Array;
  /** NM: quantas outras fibras passam perto do corpo de cada neurônio (compensação de densidade dos dendritos) */
  neuronCrowd: Float32Array;
}

/** NM: parâmetros do tecido vindos do painel. Os neutros (curvatura 0,5, feixes 0, demais 1) refazem o tecido do Íris. */
export interface TissueOptions {
  curvature?: number;
  bundling?: number;
  twigs?: number;
  dendrites?: number;
  dendriteLength?: number;
  /** agrupamentos espaciais (feixes entre grupos) */
  clusters?: { k: number; assign: Uint16Array; centroids: Float32Array };
  /** raio do layout (tamanho da célula da grade de densidade) */
  layoutRadius?: number;
}

const col = (colors: Float32Array, i: number) => [colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]];

/**
 * NM: grade de densidade das fibras. Cada amostra de curva deposita seu comprimento de arco (trilinear) nos nós;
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

/** Rotação de `v` em torno do eixo unitário `k` (Rodrigues) — a mesma do GLSL dos dendritos. */
export function rotateAxis(v: THREE.Vector3, k: THREE.Vector3, ang: number, out = new THREE.Vector3()): THREE.Vector3 {
  const c = Math.cos(ang), s = Math.sin(ang);
  const kd = k.dot(v) * (1 - c);
  const cx = k.y * v.z - k.z * v.y, cy = k.z * v.x - k.x * v.z, cz = k.x * v.y - k.y * v.x;
  return out.set(v.x * c + cx * s + k.x * kd, v.y * c + cy * s + k.y * kd, v.z * c + cz * s + k.z * kd);
}

/**
 * Constrói o "tecido": axônios (Bézier cúbica → Catmull-Rom → tubo, mesma malha do TubeGeometry do three) e dendritos ramificados.
 * Tudo mesclado em duas geometrias para que a rede inteira seja 2 chamadas de desenho.
 * NM: em três passos — curvas, grade de densidade (aglomeração por amostra), tubos — para cada vértice saber
 * quantas fibras o cercam. Com as opções neutras o resultado e a sequência aleatória são os do Íris.
 */
export function buildTissue(g: GraphData, pos: Float32Array, radii: Float32Array, colors: Float32Array, detail: number, seed = 31, opts: TissueOptions = {}): Tissue {
  const rng = new Rng(seed);
  const noise = new Simplex3(seed);
  const E = g.edges.length;
  const n = g.notes.length;
  const curv = (opts.curvature ?? 0.5) / 0.5;
  const bundling = Math.max(0, Math.min(1, opts.bundling ?? 0));
  const twigMul = Math.max(0, opts.twigs ?? 1);
  const denMul = Math.max(0, opts.dendrites ?? 1);
  const denLen = opts.dendriteLength ?? 1;
  const fil = new Accum(3);
  const edgeSamples = new Float32Array(E * (SAMPLES + 1) * 3);
  const edgeLen = new Float32Array(E);
  const tmp = new THREE.Vector3();
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();

  // NM: feixes entre grupos — cada agrupamento tem uma "porta" na face voltada para o outro grupo
  const cl = bundling > 0 && opts.clusters && opts.clusters.k > 1 ? opts.clusters : null;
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
  const gate = (c: number, other: number, out: THREE.Vector3) => {
    const cx = cl!.centroids[c * 3], cy = cl!.centroids[c * 3 + 1], cz = cl!.centroids[c * 3 + 2];
    const dx = cl!.centroids[other * 3] - cx, dy = cl!.centroids[other * 3 + 1] - cy, dz = cl!.centroids[other * 3 + 2] - cz;
    const D = Math.hypot(dx, dy, dz) || 1;
    const r = Math.min(clSpread![c] * 0.8, D * 0.3);
    return out.set(cx + (dx / D) * r, cy + (dy / D) * r, cz + (dz / D) * r);
  };
  const gA = new THREE.Vector3();
  const gB = new THREE.Vector3();

  // 1) curvas e amostras
  const curves: THREE.CatmullRomCurve3[] = new Array(E);
  for (let e = 0; e < E; e++) {
    const { a, b } = g.edges[e];
    vA.set(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]);
    vB.set(pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
    dir.subVectors(vB, vA);
    const L = dir.length();
    dir.divideScalar(L || 1);
    // base ortonormal ao eixo da conexão
    tmp.set(noise.noise(e * 0.7, 1.3, 0.1), noise.noise(e * 0.7, 5.1, 2.2), noise.noise(e * 0.7, 9.4, 4.4));
    p1.crossVectors(dir, tmp).normalize();
    p2.crossVectors(dir, p1).normalize();
    const bend = L * 0.3 * curv; // NM: curvatura 0,5 = Íris
    const c1 = vA.clone().addScaledVector(dir, L * 0.3).addScaledVector(p1, noise.noise(a, b, 3.3) * bend).addScaledVector(p2, noise.noise(a, b, 7.7) * bend);
    const c2 = vB.clone().addScaledVector(dir, -L * 0.3).addScaledVector(p1, noise.noise(b, a, 1.1) * bend).addScaledVector(p2, noise.noise(b, a, 5.9) * bend);
    let wobble = 0.07 * curv;
    if (cl && cl.assign[a] !== cl.assign[b]) {
      // NM: ligação entre grupos sai pela porta do grupo de origem e entra pela do destino (substância branca)
      gate(cl.assign[a], cl.assign[b], gA);
      gate(cl.assign[b], cl.assign[a], gB);
      c1.lerp(gA, bundling);
      c2.lerp(gB, bundling);
      wobble *= 1 - 0.75 * bundling;
    }
    // Bézier cúbica amostrada + ruído simplex nos pontos internos → Catmull-Rom orgânica
    const bez = new THREE.CubicBezierCurve3(vA, c1, c2, vB);
    const pts = bez.getPoints(cl && cl.assign[a] !== cl.assign[b] ? 9 : 7);
    for (let k = 1; k < pts.length - 1; k++) {
      pts[k].x += noise.noise(pts[k].x * 0.9, pts[k].y * 0.9, e) * wobble * L;
      pts[k].y += noise.noise(pts[k].y * 0.9, pts[k].z * 0.9, e + 5) * wobble * L;
      pts[k].z += noise.noise(pts[k].z * 0.9, pts[k].x * 0.9, e + 9) * wobble * L;
    }
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    curves[e] = curve;
    edgeLen[e] = curve.getLength();
    for (let k = 0; k <= SAMPLES; k++) {
      const q = curve.getPointAt(k / SAMPLES);
      const o = (e * (SAMPLES + 1) + k) * 3;
      edgeSamples[o] = q.x;
      edgeSamples[o + 1] = q.y;
      edgeSamples[o + 2] = q.z;
    }
  }

  // 2) NM: aglomeração — quantas outras fibras passam perto de cada amostra (e de cada corpo)
  const crowd = new Float32Array(E * (SAMPLES + 1));
  const neuronCrowd = new Float32Array(n);
  if (E > 0) {
    const grid = new DensityGrid(edgeSamples, Math.min(1.6, Math.max(0.5, (opts.layoutRadius ?? 8) * 0.1)));
    for (let e = 0; e < E; e++) {
      const w = edgeLen[e] / SAMPLES;
      for (let k = 0; k <= SAMPLES; k++) {
        const o = (e * (SAMPLES + 1) + k) * 3;
        grid.splat(edgeSamples[o], edgeSamples[o + 1], edgeSamples[o + 2], k === 0 || k === SAMPLES ? w * 0.5 : w);
      }
    }
    for (let e = 0; e < E; e++) {
      for (let k = 0; k <= SAMPLES; k++) {
        const o = (e * (SAMPLES + 1) + k) * 3;
        // a própria fibra vale ≈ 1 no meio e ≈ ½ nas pontas
        const self = k === 0 || k === SAMPLES ? 0.5 : 1;
        crowd[e * (SAMPLES + 1) + k] = Math.max(0, grid.read(edgeSamples[o], edgeSamples[o + 1], edgeSamples[o + 2]) - self);
      }
    }
    for (let i = 0; i < n; i++) {
      // cada ligação que nasce no corpo conta ≈ ½ ali
      neuronCrowd[i] = Math.max(0, grid.read(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]) - 0.5 * g.adj[i].length);
    }
  }
  const crowdAt = (e: number, u: number) => {
    const f = Math.max(0, Math.min(1, u)) * SAMPLES;
    const k0 = Math.min(SAMPLES - 1, Math.floor(f));
    const t = f - k0;
    const b = e * (SAMPLES + 1);
    return crowd[b + k0] * (1 - t) + crowd[b + k0 + 1] * t;
  };

  // 3) tubos dos axônios e ramos laterais (mesma ordem de sorteios do Íris)
  for (let e = 0; e < E; e++) {
    const { a, b, w } = g.edges[e];
    const inferred = g.edges[e].inferred ? 1 : 0;
    const curve = curves[e];
    const len = edgeLen[e];
    const segs = Math.max(8, Math.min(40, Math.round(len * 5.5 * (0.55 + 0.45 * detail))));
    fil.addCurve(curve, segs, FIL_RADIUS, 5, (u) => [u, e, 0, 0], col(colors, a), col(colors, b), w, (u) => [crowdAt(e, u), inferred, len]);

    // ramos laterais (filamentos finos que nascem no axônio e terminam livres)
    const nTwig = Math.round((len / 3.2) * (0.5 + rng.next()) * detail * twigMul);
    for (let t = 0; t < Math.min(Math.max(3, Math.round(3 * twigMul)), nTwig); t++) {
      const u0 = 0.18 + rng.next() * 0.64;
      const root = curve.getPointAt(u0);
      const tan = curve.getTangentAt(u0);
      const side = new THREE.Vector3(rng.gauss(), rng.gauss(), rng.gauss()).cross(tan).normalize();
      const d0 = tan.clone().multiplyScalar(0.35).addScaledVector(side, 0.9).normalize();
      const tl = len * (0.1 + rng.next() * 0.14);
      const tp = [root.clone()];
      let cur = root.clone();
      let d = d0;
      for (let s = 1; s <= 3; s++) {
        d = d.clone().add(new THREE.Vector3(noise.noise(cur.x, cur.y, s), noise.noise(cur.y, cur.z, s + 3), noise.noise(cur.z, cur.x, s + 6)).multiplyScalar(0.7)).normalize();
        cur = cur.clone().addScaledVector(d, tl / 3);
        tp.push(cur);
      }
      const tc = new THREE.CatmullRomCurve3(tp, false, 'centripetal');
      const tw = crowdAt(e, u0);
      fil.addCurve(tc, 8, TWIG_RADIUS, 4, (tt) => [u0, e, 1, tt], col(colors, a), col(colors, b), w, () => [tw, inferred, len]);
    }
  }

  // NM: direções das ligações de cada neurônio (dendritos se afastam dos axônios)
  const nbDirs: THREE.Vector3[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (const { to } of g.adj[i]) {
      const v = new THREE.Vector3(pos[to * 3] - pos[i * 3], pos[to * 3 + 1] - pos[i * 3 + 1], pos[to * 3 + 2] - pos[i * 3 + 2]);
      if (v.lengthSq() > 1e-8) nbDirs[i].push(v.normalize());
    }
  }
  const away = new THREE.Vector3();
  const force = new THREE.Vector3();
  const axis = new THREE.Vector3();
  /** rotação (eixo, ângulo) que leva a direção sorteada para longe das ligações; o shader aplica × morfologia */
  const awayRot = (i: number, d0: THREE.Vector3): V4 => {
    const dirs = nbDirs[i];
    if (!dirs.length) return [1, 0, 0, 0];
    away.copy(d0);
    const gain = 1.5 / Math.max(1, Math.sqrt(dirs.length));
    for (let it = 0; it < 4; it++) {
      force.set(0, 0, 0);
      for (const v of dirs) {
        const c = (away.dot(v) + 0.35) / 1.35;
        if (c > 0) force.addScaledVector(v, c * c);
      }
      away.addScaledVector(force, -gain).normalize();
    }
    axis.crossVectors(d0, away);
    const s = axis.length();
    const ang = Math.atan2(s, d0.dot(away));
    if (s < 1e-6) {
      if (ang < 0.01) return [1, 0, 0, 0];
      axis.set(d0.y, -d0.x, 0.0001).normalize().cross(d0).normalize();
      return [axis.x, axis.y, axis.z, ang];
    }
    axis.divideScalar(s);
    return [axis.x, axis.y, axis.z, ang];
  };

  // dendritos: ramificações curtas ao redor de cada corpo
  const den = new Accum(4, false);
  for (let i = 0; i < n; i++) {
    const r = radii[i];
    const imp = g.importance[i];
    const c = col(colors, i);
    const base = (3.5 + imp * 4.5) * (0.55 + 0.45 * detail);
    // NM: quantidade × "Dendritos" (1 = Íris; 0 = nenhum)
    const count = denMul <= 0 ? 0 : Math.max(Math.round(3 * Math.min(1, denMul)), Math.round(base * denMul));
    for (let k = 0; k < count; k++) {
      const d0 = new THREE.Vector3(rng.gauss(), rng.gauss(), rng.gauss()).normalize();
      const rot = awayRot(i, d0);
      const start = new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).addScaledVector(d0, r * 0.55);
      const len = r * (2.3 + rng.next() * 2.6) * (0.85 + 0.5 * imp) * denLen;
      const pts = [start.clone()];
      let cur = start.clone();
      let d = d0.clone();
      const steps = 4;
      for (let s = 1; s <= steps; s++) {
        d = d.add(new THREE.Vector3(noise.noise(cur.x * 0.8, cur.y * 0.8, i + k), noise.noise(cur.y * 0.8, cur.z * 0.8, i + k + 17), noise.noise(cur.z * 0.8, cur.x * 0.8, i + k + 31)).multiplyScalar(0.85)).normalize();
        cur = cur.clone().addScaledVector(d, len / steps);
        pts.push(cur);
      }
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
      const rad = Math.max(0.02, r * 0.115);
      const segs = Math.max(6, Math.round(10 * (0.5 + 0.5 * detail)));
      den.addCurve(curve, segs, rad, 4, (u) => [i, u, 0, 0], c, c, 1, () => rot);
      // sub-ramo
      if (rng.chance(0.75 * detail + 0.15)) {
        const u0 = 0.4 + rng.next() * 0.3;
        const root = curve.getPointAt(u0);
        const tan = curve.getTangentAt(u0);
        const nd = tan.clone().add(new THREE.Vector3(rng.gauss(), rng.gauss(), rng.gauss()).multiplyScalar(0.9)).normalize();
        const sl = len * 0.5;
        const sp = [root.clone()];
        let sc = root.clone();
        let sdv = nd;
        for (let s = 1; s <= 3; s++) {
          sdv = sdv.clone().add(new THREE.Vector3(noise.noise(sc.x, sc.y, s + k), noise.noise(sc.y, sc.z, s + 4), noise.noise(sc.z, sc.x, s + 8)).multiplyScalar(0.8)).normalize();
          sc = sc.clone().addScaledVector(sdv, sl / 3);
          sp.push(sc);
        }
        const scurve = new THREE.CatmullRomCurve3(sp, false, 'centripetal');
        den.addCurve(scurve, 6, rad * 0.62, 4, (uu) => [i, u0 + uu * (1 - u0), 1, 0], c, c, 1, () => rot);
      }
    }
  }

  return {
    filament: fil.toGeometry({ info: 'aInfo', colA: 'aColA', colB: 'aColB', extra: 'aExtra' }),
    dendrite: den.toGeometry({ info: 'aInfo', colA: 'aCol', extra: 'aRot' }),
    edgeSamples,
    edgeLen,
    neuronCrowd,
  };
}
