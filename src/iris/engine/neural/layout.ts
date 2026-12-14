import { Rng } from '../math/rng';
import type { GraphData } from './graph';

/**
 * Hash espacial uniforme: divide o espaço em células para limitar a repulsão aos vizinhos
 * próximos (exata) e tratar o campo distante pelo centro de massa de cada célula (Barnes–Hut simplificado).
 */
export class SpatialHash {
  cell: number;
  private map = new Map<number, number>();
  cells: { cx: number; cy: number; cz: number; count: number; mx: number; my: number; mz: number; members: number[] }[] = [];

  constructor(cell: number) {
    this.cell = cell;
  }

  private key(ix: number, iy: number, iz: number) {
    return ((ix + 512) * 1024 + (iy + 512)) * 1024 + (iz + 512);
  }

  build(pos: Float32Array, n: number) {
    this.map.clear();
    this.cells.length = 0;
    for (let i = 0; i < n; i++) {
      const ix = Math.floor(pos[i * 3] / this.cell);
      const iy = Math.floor(pos[i * 3 + 1] / this.cell);
      const iz = Math.floor(pos[i * 3 + 2] / this.cell);
      const k = this.key(ix, iy, iz);
      let ci = this.map.get(k);
      if (ci === undefined) {
        ci = this.cells.length;
        this.map.set(k, ci);
        this.cells.push({ cx: ix, cy: iy, cz: iz, count: 0, mx: 0, my: 0, mz: 0, members: [] });
      }
      const c = this.cells[ci];
      c.count++;
      c.mx += pos[i * 3];
      c.my += pos[i * 3 + 1];
      c.mz += pos[i * 3 + 2];
      c.members.push(i);
    }
    for (const c of this.cells) {
      c.mx /= c.count;
      c.my /= c.count;
      c.mz /= c.count;
    }
  }
}

export interface Clustering {
  k: number;
  assign: Uint16Array;
  centroids: Float32Array;
  sizes: number[];
}

/** k-means 3D com inicialização k-means++ (determinística). */
export function kmeans(pos: Float32Array, n: number, k: number, rng: Rng, iters = 14): Clustering {
  k = Math.max(1, Math.min(k, n));
  const cen = new Float32Array(k * 3);
  const first = rng.int(n);
  cen.set(pos.subarray(first * 3, first * 3 + 3), 0);
  const d2 = new Float32Array(n).fill(Infinity);
  for (let c = 1; c < k; c++) {
    let total = 0;
    for (let i = 0; i < n; i++) {
      const dx = pos[i * 3] - cen[(c - 1) * 3];
      const dy = pos[i * 3 + 1] - cen[(c - 1) * 3 + 1];
      const dz = pos[i * 3 + 2] - cen[(c - 1) * 3 + 2];
      d2[i] = Math.min(d2[i], dx * dx + dy * dy + dz * dz);
      total += d2[i];
    }
    let x = rng.next() * total;
    let pick = n - 1;
    for (let i = 0; i < n; i++) {
      x -= d2[i];
      if (x <= 0) {
        pick = i;
        break;
      }
    }
    cen.set(pos.subarray(pick * 3, pick * 3 + 3), c * 3);
  }
  const assign = new Uint16Array(n);
  const sizes = new Array<number>(k).fill(0);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bd = Infinity;
      for (let c = 0; c < k; c++) {
        const dx = pos[i * 3] - cen[c * 3];
        const dy = pos[i * 3 + 1] - cen[c * 3 + 1];
        const dz = pos[i * 3 + 2] - cen[c * 3 + 2];
        const d = dx * dx + dy * dy + dz * dz;
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      assign[i] = best;
    }
    const acc = new Float32Array(k * 3);
    sizes.fill(0);
    for (let i = 0; i < n; i++) {
      const c = assign[i];
      acc[c * 3] += pos[i * 3];
      acc[c * 3 + 1] += pos[i * 3 + 1];
      acc[c * 3 + 2] += pos[i * 3 + 2];
      sizes[c]++;
    }
    for (let c = 0; c < k; c++) {
      if (sizes[c] === 0) continue;
      cen[c * 3] = acc[c * 3] / sizes[c];
      cen[c * 3 + 1] = acc[c * 3 + 1] / sizes[c];
      cen[c * 3 + 2] = acc[c * 3 + 2] / sizes[c];
    }
  }
  return { k, assign, centroids: cen, sizes };
}

export interface LayoutOptions {
  iterations?: number;
  /** raio alvo (unidades de mundo) da nuvem final */
  radius?: number;
  seed?: number;
  /** multiplicador da coesão por cofre e por agrupamento (Procedural Lab) */
  clustering?: number;
  /** multiplicador da repulsão entre neurônios (Procedural Lab) */
  repulsion?: number;
  /** NM: separação entre comunidades (1 = Íris: âncoras por cofre % 3, sem força extra) */
  separation?: number;
  /** NM: comunidade de cada neurônio (ver `communities`); só vale com separação > 1 */
  community?: Int32Array;
  /** NM: distância mínima entre corpos, em múltiplos da soma dos raios (0 = Íris) */
  minGap?: number;
  /** NM: raio de cada corpo já na escala final (para a distância mínima) */
  radii?: Float32Array;
}

/**
 * NM: comunidade de cada nota pela pasta: o prefixo mais curto cujo grupo não passa de ~30% da rede
 * ("wiki" grande vira "wiki/projetos", "wiki/sistemas"…). Notas na raiz formam um grupo.
 */
export function communities(g: GraphData): Int32Array {
  const n = g.notes.length;
  const cap = Math.max(6, Math.round(n * 0.3));
  const parts = g.notes.map((nt) => (nt.folder ? nt.folder.split('/') : []));
  const count = new Map<string, number>();
  for (const p of parts) for (let d = 1; d <= p.length; d++) { const k = p.slice(0, d).join('/'); count.set(k, (count.get(k) ?? 0) + 1); }
  const ids = new Map<string, number>();
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const p = parts[i];
    let key = '';
    for (let d = 1; d <= p.length; d++) {
      key = p.slice(0, d).join('/');
      if ((count.get(key) ?? 0) <= cap) break;
    }
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    out[i] = id;
  }
  return out;
}

/**
 * NM: passe de distância mínima (já na escala final): empurra pares de corpos mais próximos que
 * `gap × (1,15 × soma dos raios + 0,12)`. Poucos passes, O(n²) com rejeição barata — só na reconstrução.
 */
function enforceGap(pos: Float32Array, n: number, radii: Float32Array, gap: number) {
  let maxR = 0;
  for (let i = 0; i < n; i++) maxR = Math.max(maxR, radii[i]);
  const reach = gap * (2.3 * maxR + 0.12);
  for (let pass = 0; pass < 8; pass++) {
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const xi = pos[i * 3], yi = pos[i * 3 + 1], zi = pos[i * 3 + 2];
      for (let j = i + 1; j < n; j++) {
        let dx = pos[j * 3] - xi;
        if (dx > reach || dx < -reach) continue;
        let dy = pos[j * 3 + 1] - yi;
        if (dy > reach || dy < -reach) continue;
        let dz = pos[j * 3 + 2] - zi;
        if (dz > reach || dz < -reach) continue;
        const need = gap * (1.15 * (radii[i] + radii[j]) + 0.12);
        let d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d >= need) continue;
        if (d < 1e-5) { dx = 0.01 * ((i * 7 + j * 3) % 5 - 2); dy = 0.01; dz = 0.004; d = Math.hypot(dx, dy, dz); }
        const push = ((need - d) * 0.5) / d;
        pos[i * 3] -= dx * push; pos[i * 3 + 1] -= dy * push; pos[i * 3 + 2] -= dz * push;
        pos[j * 3] += dx * push; pos[j * 3 + 1] += dy * push; pos[j * 3 + 2] += dz * push;
        moved++;
      }
    }
    if (!moved) break;
  }
}

/**
 * Layout 3D dirigido por forças (Fruchterman–Reingold com resfriamento):
 *  - repulsão entre neurônios (vizinhança exata via hash espacial + campo distante por célula)
 *  - atração nas arestas (molas), mais curtas entre neurônios importantes
 *  - coesão com o centróide do cofre e do agrupamento espacial (k-means refeito periodicamente)
 *  - leve gravidade central
 */
export function forceLayout(g: GraphData, opts: LayoutOptions = {}): { pos: Float32Array; clusters: Clustering } {
  const n = g.notes.length;
  if (n === 0) {
    return { pos: new Float32Array(0), clusters: { k: 0, assign: new Uint16Array(0), centroids: new Float32Array(0), sizes: [] } };
  }
  if (n === 1) {
    return { pos: new Float32Array([0, 0, 0]), clusters: { k: 1, assign: new Uint16Array([0]), centroids: new Float32Array([0, 0, 0]), sizes: [1] } };
  }
  const iterations = opts.iterations ?? 280;
  const radius = opts.radius ?? 6;
  const rng = new Rng(opts.seed ?? 11);
  const pos = new Float32Array(n * 3);
  const anchors = [
    [-1.0, 0.35, 0.5],
    [1.05, -0.2, 0.55],
    [0.05, 0.25, -1.1],
  ].map((a) => a.map((v) => v * 3.2));
  // NM: com separação > 1 as âncoras seguem as pastas, no lugar de `cofre % 3`: cada pasta de topo ganha um ponto
  // numa esfera de Fibonacci (maiores primeiro) e as comunidades dela ficam em volta desse ponto
  const sep = Math.max(1, opts.separation ?? 1);
  const comm = sep > 1 && opts.community && opts.community.length === n ? opts.community : null;
  const C = comm ? Math.max(...comm) + 1 : 0;
  const commAnchor: number[][] = [];
  if (comm) {
    const topOf = (i: number) => (g.notes[i].folder ? g.notes[i].folder!.split('/')[0] : '');
    const topCount = new Map<string, number>();
    for (let i = 0; i < n; i++) topCount.set(topOf(i), (topCount.get(topOf(i)) ?? 0) + 1);
    const tops = [...topCount].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
    const T = tops.length;
    const fib = (k: number, N: number, R: number) => {
      const y = N === 1 ? 0 : 1 - (2 * (k + 0.5)) / N;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const th = k * 2.399963229728653;
      return [Math.cos(th) * r * R, y * R, Math.sin(th) * r * R];
    };
    const topAnchor = new Map(tops.map((t, k) => [t, fib(k, T, 3.4 * Math.max(1, Math.cbrt(T / 3)))]));
    // comunidades de cada pasta de topo, em volta da âncora dela
    const commTop: string[] = new Array(C).fill('');
    for (let i = 0; i < n; i++) commTop[comm[i]] = topOf(i);
    const siblings = new Map<string, number[]>();
    for (let c = 0; c < C; c++) siblings.set(commTop[c], [...(siblings.get(commTop[c]) ?? []), c]);
    for (let c = 0; c < C; c++) {
      const sib = siblings.get(commTop[c])!;
      const base = topAnchor.get(commTop[c])!;
      const off = sib.length > 1 ? fib(sib.indexOf(c), sib.length, 1.8) : [0, 0, 0];
      commAnchor.push([base[0] + off[0], base[1] + off[1], base[2] + off[2]]);
    }
  }
  for (let i = 0; i < n; i++) {
    const a = comm ? commAnchor[comm[i]] : anchors[g.vault[i] % 3];
    pos[i * 3] = a[0] + rng.gauss() * 1.5;
    pos[i * 3 + 1] = a[1] + rng.gauss() * 1.5;
    pos[i * 3 + 2] = a[2] + rng.gauss() * 1.5;
  }
  const L = 1.0;
  const cutoff = 4.2 * L;
  const hash = new SpatialHash(cutoff);
  const force = new Float32Array(n * 3);
  const kRep = 1.5 * (opts.repulsion ?? 1);
  const kSpring = 0.09;
  const kVault = 0.014 * (opts.clustering ?? 1);
  const kFolder = 0.014 * (opts.clustering ?? 1);
  const kCluster = 0.02 * (opts.clustering ?? 1);
  const kGrav = 0.0035;
  let clusters = kmeans(pos, n, Math.max(1, Math.min(n, Math.max(3, Math.round(Math.sqrt(n / 2))))), rng, 8);
  const vaultCen = new Float32Array(9);
  const vaultCnt = [0, 0, 0];
  const maxFolder = g.folderGroup ? Math.max(-1, ...g.folderGroup) : -1;
  const folderCount = maxFolder + 1;
  const folderCen = folderCount > 0 ? new Float32Array(folderCount * 3) : null;
  const folderCnt = folderCount > 0 ? new Int32Array(folderCount) : null;

  // NM: grau por neurônio — num cofre real, índices e logs ligam quase tudo e puxariam a rede para um só nó
  const degL = new Float32Array(n);
  for (const e of g.edges) if (!e.latent) (degL[e.a]++, degL[e.b]++);
  const commCen = new Float32Array(C * 3);
  const commCnt = new Float32Array(C);
  const commR = new Float32Array(C);
  const commF = new Float32Array(C * 3);
  const gCen = [0, 0, 0];
  const kComm = 0.02 * (opts.clustering ?? 1);
  // NM: folga entre comunidades vizinhas, em múltiplos da soma dos raios (contato, não repulsão de longo alcance)
  const gapK = 1 + 2.6 * (sep - 1);
  for (let it = 0; it < iterations; it++) {
    const temp = 0.55 * Math.pow(1 - it / iterations, 1.4) + 0.012;
    force.fill(0);
    hash.build(pos, n);

    // repulsão: vizinhança exata (3x3x3 células) + centro de massa das células mais distantes
    for (const c of hash.cells) {
      for (const i of c.members) {
        const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
        const ri = 1 + 0.5 * g.importance[i];
        for (const o of hash.cells) {
          const near = Math.abs(o.cx - c.cx) <= 1 && Math.abs(o.cy - c.cy) <= 1 && Math.abs(o.cz - c.cz) <= 1;
          if (near) {
            for (const j of o.members) {
              if (j <= i) continue;
              let dx = px - pos[j * 3], dy = py - pos[j * 3 + 1], dz = pz - pos[j * 3 + 2];
              let d2 = dx * dx + dy * dy + dz * dz;
              if (d2 > cutoff * cutoff) continue;
              if (d2 < 1e-4) {
                dx = rng.gauss() * 0.01; dy = rng.gauss() * 0.01; dz = rng.gauss() * 0.01;
                d2 = dx * dx + dy * dy + dz * dz + 1e-4;
              }
              const f = (kRep * ri * (1 + 0.5 * g.importance[j])) / (d2 + 0.06);
              const inv = 1 / Math.sqrt(d2);
              force[i * 3] += dx * inv * f; force[i * 3 + 1] += dy * inv * f; force[i * 3 + 2] += dz * inv * f;
              force[j * 3] -= dx * inv * f; force[j * 3 + 1] -= dy * inv * f; force[j * 3 + 2] -= dz * inv * f;
            }
          } else {
            const dx = px - o.mx, dy = py - o.my, dz = pz - o.mz;
            const d2 = dx * dx + dy * dy + dz * dz + 0.5;
            const f = (kRep * 0.5 * o.count) / d2;
            const inv = 1 / Math.sqrt(d2);
            force[i * 3] += dx * inv * f; force[i * 3 + 1] += dy * inv * f; force[i * 3 + 2] += dz * inv * f;
          }
        }
      }
    }

    // molas nas arestas ativas
    for (const e of g.edges) {
      if (e.latent) continue;
      const dx = pos[e.b * 3] - pos[e.a * 3];
      const dy = pos[e.b * 3 + 1] - pos[e.a * 3 + 1];
      const dz = pos[e.b * 3 + 2] - pos[e.a * 3 + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-5;
      const rest = L * (1.25 - 0.45 * Math.min(g.importance[e.a], g.importance[e.b]) - 0.15 * (e.w - 1));
      let f = (kSpring * (d - rest)) * (0.7 + 0.5 * e.w);
      // NM: mola enfraquece em hubs (grau alto) e nas relações inferidas, que não devem deformar a estrutura escrita
      f *= Math.min(1, Math.sqrt(6 / Math.max(degL[e.a], degL[e.b], 1))) * (e.inferred ? 0.5 : 1);
      const fx = (dx / d) * f, fy = (dy / d) * f, fz = (dz / d) * f;
      force[e.a * 3] += fx; force[e.a * 3 + 1] += fy; force[e.a * 3 + 2] += fz;
      force[e.b * 3] -= fx; force[e.b * 3 + 1] -= fy; force[e.b * 3 + 2] -= fz;
    }

    // coesão: centróide do cofre e do agrupamento espacial
    if (it % 20 === 0) clusters = kmeans(pos, n, clusters.k, rng, 4);
    vaultCen.fill(0);
    vaultCnt.fill(0);
    for (let i = 0; i < n; i++) {
      const v = g.vault[i] % 3;
      vaultCen[v * 3] += pos[i * 3]; vaultCen[v * 3 + 1] += pos[i * 3 + 1]; vaultCen[v * 3 + 2] += pos[i * 3 + 2];
      vaultCnt[v]++;
    }
    for (let v = 0; v < 3; v++) {
      if (!vaultCnt[v]) continue;
      vaultCen[v * 3] /= vaultCnt[v]; vaultCen[v * 3 + 1] /= vaultCnt[v]; vaultCen[v * 3 + 2] /= vaultCnt[v];
    }
    if (folderCen && folderCnt && g.folderGroup) {
      folderCen.fill(0);
      folderCnt.fill(0);
      for (let i = 0; i < n; i++) {
        const fg = g.folderGroup[i];
        if (fg < 0) continue;
        folderCen[fg * 3] += pos[i * 3];
        folderCen[fg * 3 + 1] += pos[i * 3 + 1];
        folderCen[fg * 3 + 2] += pos[i * 3 + 2];
        folderCnt[fg]++;
      }
      for (let f = 0; f < folderCount; f++) {
        if (folderCnt[f] < 2) continue;
        folderCen[f * 3] /= folderCnt[f];
        folderCen[f * 3 + 1] /= folderCnt[f];
        folderCen[f * 3 + 2] /= folderCnt[f];
      }
    }
    if (comm) {
      // NM: centróide de cada comunidade, coesão interna e repulsão entre comunidades (move o grupo inteiro)
      commCen.fill(0);
      commCnt.fill(0);
      commF.fill(0);
      for (let i = 0; i < n; i++) {
        const c = comm[i];
        commCen[c * 3] += pos[i * 3]; commCen[c * 3 + 1] += pos[i * 3 + 1]; commCen[c * 3 + 2] += pos[i * 3 + 2];
        commCnt[c]++;
      }
      gCen[0] = gCen[1] = gCen[2] = 0;
      for (let i = 0; i < n; i++) (gCen[0] += pos[i * 3], gCen[1] += pos[i * 3 + 1], gCen[2] += pos[i * 3 + 2]);
      for (let a = 0; a < 3; a++) gCen[a] /= n;
      for (let c = 0; c < C; c++) if (commCnt[c]) for (let a = 0; a < 3; a++) commCen[c * 3 + a] /= commCnt[c];
      commR.fill(0);
      for (let i = 0; i < n; i++) {
        const c = comm[i];
        const dx = pos[i * 3] - commCen[c * 3], dy = pos[i * 3 + 1] - commCen[c * 3 + 1], dz = pos[i * 3 + 2] - commCen[c * 3 + 2];
        commR[c] += dx * dx + dy * dy + dz * dz;
      }
      for (let c = 0; c < C; c++) commR[c] = commCnt[c] ? Math.sqrt(commR[c] / commCnt[c]) + 0.35 : 0;
      // satélites (comunidades pequenas) ficam fora do contato: empurrados, iriam parar longe e encolher o núcleo
      const minComm = Math.max(4, 0.05 * n);
      for (let p = 0; p < C; p++) {
        if (commCnt[p] < minComm) continue;
        for (let q = p + 1; q < C; q++) {
          if (commCnt[q] < minComm) continue;
          const dx = commCen[p * 3] - commCen[q * 3], dy = commCen[p * 3 + 1] - commCen[q * 3 + 1], dz = commCen[p * 3 + 2] - commCen[q * 3 + 2];
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-4;
          const want = gapK * (commR[p] + commR[q]);
          if (d >= want) continue;
          // empurra as duas comunidades; a menor anda mais
          const f = (0.6 * (want - d)) / want / d;
          const wp = commCnt[q] / (commCnt[p] + commCnt[q]), wq = 1 - wp;
          commF[p * 3] += dx * f * wp; commF[p * 3 + 1] += dy * f * wp; commF[p * 3 + 2] += dz * f * wp;
          commF[q * 3] -= dx * f * wq; commF[q * 3 + 1] -= dy * f * wq; commF[q * 3 + 2] -= dz * f * wq;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      const v = g.vault[i] % 3;
      const c = clusters.assign[i];
      const fg = g.folderGroup ? g.folderGroup[i] : -1;
      const cm = comm ? comm[i] : -1;
      for (let a = 0; a < 3; a++) {
        if (cm >= 0) {
          // coesão da comunidade + puxada para o centro da rede (o papel que a coesão por cofre tinha)
          force[i * 3 + a] += (commCen[cm * 3 + a] - pos[i * 3 + a]) * kComm * sep + (gCen[a] - pos[i * 3 + a]) * kVault * 2 + commF[cm * 3 + a];
        } else force[i * 3 + a] += (vaultCen[v * 3 + a] - pos[i * 3 + a]) * kVault;
        if (folderCen && folderCnt && fg >= 0 && folderCnt[fg] >= 2) {
          force[i * 3 + a] += (folderCen[fg * 3 + a] - pos[i * 3 + a]) * kFolder;
        }
        force[i * 3 + a] += (clusters.centroids[c * 3 + a] - pos[i * 3 + a]) * kCluster;
        force[i * 3 + a] -= pos[i * 3 + a] * kGrav;
      }
    }

    // integração com limite de deslocamento (temperatura)
    for (let i = 0; i < n; i++) {
      const fx = force[i * 3], fy = force[i * 3 + 1], fz = force[i * 3 + 2];
      const m = Math.sqrt(fx * fx + fy * fy + fz * fz) + 1e-9;
      const s = Math.min(m, temp) / m;
      pos[i * 3] += fx * s; pos[i * 3 + 1] += fy * s; pos[i * 3 + 2] += fz * s;
    }
  }

  // centraliza e normaliza para o raio alvo
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) (cx += pos[i * 3], cy += pos[i * 3 + 1], cz += pos[i * 3 + 2]);
  cx /= n; cy /= n; cz /= n;
  const radii: number[] = [];
  for (let i = 0; i < n; i++) {
    pos[i * 3] -= cx; pos[i * 3 + 1] -= cy; pos[i * 3 + 2] -= cz;
    radii.push(Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]));
  }
  // normaliza pelo percentil 90 (poucos neurônios periféricos não encolhem a nuvem inteira)
  radii.sort((p, q) => p - q);
  const refR = Math.max(1e-6, radii[Math.min(n - 1, Math.floor(n * 0.9))]);
  const s = radius / refR;
  for (let i = 0; i < pos.length; i++) pos[i] *= s;
  for (let c = 0; c < clusters.k; c++) {
    clusters.centroids[c * 3] = (clusters.centroids[c * 3] - cx) * s;
    clusters.centroids[c * 3 + 1] = (clusters.centroids[c * 3 + 1] - cy) * s;
    clusters.centroids[c * 3 + 2] = (clusters.centroids[c * 3 + 2] - cz) * s;
  }
  if ((opts.minGap ?? 0) > 0 && opts.radii) enforceGap(pos, n, opts.radii, opts.minGap!);
  // agrupamento final já nas coordenadas finais
  clusters = kmeans(pos, n, Math.max(1, Math.min(n, Math.max(3, Math.round(Math.sqrt(n / 2))))), new Rng(5), 12);
  return { pos, clusters };
}
