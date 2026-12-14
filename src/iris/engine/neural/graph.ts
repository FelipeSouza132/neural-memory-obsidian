import { vaultOrder } from '../../design/DesignSystem';
import type { Note } from '../../data/notes';

export interface GraphEdge {
  a: number;
  b: number;
  /** força da relação (1 = link simples, 1.6 = link recíproco) */
  w: number;
  /** aresta "latente": existe na geometria mas só aparece quando a rede a aprende */
  latent: boolean;
  /** removida pela densidade do Lab (não volta no Learning) */
  pruned?: boolean;
  /** criada pela densidade (proximidade espacial), não por wikilink */
  inferred?: boolean;
  /** liga um neurônio ainda não nascido (Learning) */
  birth?: boolean;
  /** candidata a ser aprendida (Learning) */
  learnable?: boolean;
}

export interface Neighbor {
  to: number;
  edge: number;
}

export interface GraphData {
  notes: Note[];
  index: Map<string, number>;
  edges: GraphEdge[];
  /** adjacência das arestas ATIVAS (não latentes) */
  adj: Neighbor[][];
  degree: number[];
  /** 0‥1 — define o tamanho do neurônio */
  importance: number[];
  vault: number[];
  /** índice de pasta dentro do cofre (-1 quando sem pasta), usado para coesão espacial */
  folderGroup?: number[];
}

/** Constrói o grafo a partir dos wikilinks e garante conectividade (um único componente). */
export function buildGraph(notes: Note[], exact = false): GraphData {
  const index = new Map<string, number>();
  notes.forEach((n, i) => index.set(n.id, i));
  const n = notes.length;
  const key = (a: number, b: number) => (a < b ? a * 100000 + b : b * 100000 + a);
  const seen = new Map<number, number>();
  const edges: GraphEdge[] = [];
  const dirs = new Set<number>();

  if (n === 0) {
    return { notes, index, edges, adj: [], degree: [], importance: [], vault: [], folderGroup: [] };
  }

  notes.forEach((note, i) => {
    for (const id of note.links) {
      const j = index.get(id);
      if (j === undefined || j === i) continue;
      dirs.add(i * 100000 + j);
      const k = key(i, j);
      const ex = seen.get(k);
      if (ex === undefined) {
        seen.set(k, edges.length);
        edges.push({ a: Math.min(i, j), b: Math.max(i, j), w: 1, latent: false });
      } else if (dirs.has(j * 100000 + i)) {
        edges[ex].w = 1.6; // link recíproco
      }
    }
  });

  // NM: relações inferidas entram como arestas marcadas `inferred` (mais finas e esmaecidas que as confirmadas)
  notes.forEach((note, i) => {
    for (const inf of note.inferredLinks ?? []) {
      const j = index.get(inf.id);
      if (j === undefined || j === i) continue;
      const k = key(i, j);
      if (seen.has(k)) continue;
      seen.set(k, edges.length);
      edges.push({ a: Math.min(i, j), b: Math.max(i, j), w: 0.6 + 0.3 * Math.max(0, Math.min(1, inf.w)), latent: false, inferred: true });
    }
  });

  const deg = new Array<number>(n).fill(0);
  for (const e of edges) (deg[e.a]++, deg[e.b]++);

  // conectividade: costura componentes ao maior componente pelo hub mais próximo (mesmo cofre e pasta, se der)
  if (!exact) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const e of edges) parent[find(e.a)] = find(e.b);
  const sizes = new Map<number, number>();
  for (let i = 0; i < n; i++) sizes.set(find(i), (sizes.get(find(i)) ?? 0) + 1);
  let root = find(0);
  for (const [r, s] of sizes) if (s > (sizes.get(root) ?? 0)) root = r;
  for (let i = 0; i < n; i++) {
    if (find(i) === find(root)) continue;
    let best = -1;
    for (let j = 0; j < n; j++) {
      if (find(j) !== find(root)) continue;
      if (best < 0) best = j;
      const sameV = notes[j].vault === notes[i].vault ? 1 : 0;
      const bestSame = notes[best].vault === notes[i].vault ? 1 : 0;
      const sameF = sameV && notes[j].folder && notes[j].folder === notes[i].folder ? 1 : 0;
      const bestF = bestSame && notes[best].folder && notes[best].folder === notes[i].folder ? 1 : 0;
      if (
        sameV > bestSame ||
        (sameV === bestSame && sameF > bestF) ||
        (sameV === bestSame && sameF === bestF && deg[j] > deg[best])
      ) {
        best = j;
      }
    }
    if (best >= 0) {
      edges.push({ a: Math.min(i, best), b: Math.max(i, best), w: 0.85, latent: false });
      deg[i]++;
      deg[best]++;
      parent[find(i)] = find(best);
    }
  }

  }

  // força da relação: recíproca pesa mais; tags em comum e mesma pasta reforçam (→ espessura do filamento)
  for (const e of edges) {
    if (e.inferred) continue; // NM: o peso da inferida já vem calculado
    const ta = new Set(notes[e.a].tags);
    const shared = notes[e.b].tags.filter((t) => ta.has(t) && t !== 'hub').length;
    const sameFolder = notes[e.a].folder && notes[e.a].folder === notes[e.b].folder ? 0.1 : 0;
    e.w = Math.min(2.2, Math.max(0.6, e.w * (1 + 0.25 * Math.min(3, shared) + sameFolder)));
  }
  const adj: Neighbor[][] = Array.from({ length: n }, () => []);
  edges.forEach((e, idx) => {
    adj[e.a].push({ to: e.b, edge: idx });
    adj[e.b].push({ to: e.a, edge: idx });
  });
  const degree = adj.map((l) => l.length);
  const maxD = Math.max(1, ...degree);
  const words = notes.map((nt) => nt.wordCount ?? (nt.body ? nt.body.split(/\s+/).length : 1)); // NM: wordCount
  const maxW = Math.max(1, ...words);
  const importance = degree.map((d, i) => {
    const base = 0.78 * Math.pow(d / maxD, 0.65) + 0.22 * Math.pow(words[i] / maxW, 0.8);
    const ext = notes[i].centrality;
    const v = typeof ext === 'number' && Number.isFinite(ext) ? 0.55 * ext + 0.45 * base : base;
    return Math.min(1, Math.max(0.05, v));
  });
  const vault = notes.map((nt) => Math.max(0, vaultOrder.indexOf(nt.vault)));
  const folderMap = new Map<string, number>();
  const folderGroup = notes.map((nt) => {
    if (!nt.folder) return -1;
    const k = `${nt.vault}:${nt.folder}`;
    let id = folderMap.get(k);
    if (id === undefined) {
      id = folderMap.size;
      folderMap.set(k, id);
    }
    return id;
  });
  return { notes, index, edges, adj, degree, importance, vault, folderGroup };
}

/** Acrescenta arestas latentes (candidatas a "aprendizado") entre vizinhos próximos ainda não ligados. */
export function addLatentEdges(g: GraphData, pos: Float32Array, count: number, rnd: () => number, active: (i: number) => boolean = () => true): number {
  const n = g.notes.length;
  const existing = new Set(g.edges.map((e) => (e.a < e.b ? e.a * 100000 + e.b : e.b * 100000 + e.a)));
  let avg = 0;
  for (const e of g.edges) avg += dist(pos, e.a, e.b);
  avg /= Math.max(1, g.edges.length);
  const cand: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (!active(i)) continue;
    for (let j = i + 1; j < n; j++) {
      if (!active(j) || existing.has(i * 100000 + j)) continue;
      const d = dist(pos, i, j);
      if (d < avg * 1.9 && d > avg * 0.5) cand.push([i, j]);
    }
  }
  let added = 0;
  while (added < count && cand.length) {
    const k = Math.floor(rnd() * cand.length);
    const [a, b] = cand.splice(k, 1)[0];
    g.edges.push({ a, b, w: 0.7, latent: true, learnable: true });
    added++;
  }
  return added;
}

export function dist(pos: Float32Array, i: number, j: number): number {
  const dx = pos[i * 3] - pos[j * 3];
  const dy = pos[i * 3 + 1] - pos[j * 3 + 1];
  const dz = pos[i * 3 + 2] - pos[j * 3 + 2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Refaz a adjacência a partir das arestas não latentes. */
export function rebuildAdjacency(g: GraphData) {
  const n = g.notes.length;
  g.adj = Array.from({ length: n }, () => []);
  g.edges.forEach((e, idx) => {
    if (e.latent) return;
    g.adj[e.a].push({ to: e.b, edge: idx });
    g.adj[e.b].push({ to: e.a, edge: idx });
  });
  g.degree = g.adj.map((l) => l.length);
}

function connected(g: GraphData, skip: number, active: (i: number) => boolean): boolean {
  const n = g.notes.length;
  let start = -1;
  let total = 0;
  for (let i = 0; i < n; i++) if (active(i)) (total++, start < 0 && (start = i));
  if (start < 0) return true;
  const seen = new Uint8Array(n);
  const stack = [start];
  seen[start] = 1;
  let count = 1;
  while (stack.length) {
    const u = stack.pop()!;
    for (const { to, edge } of g.adj[u]) {
      if (edge === skip || seen[to] || !active(to)) continue;
      seen[to] = 1;
      count++;
      stack.push(to);
    }
  }
  return count === total;
}

/**
 * Densidade de conexões (Procedural Lab). factor < 1: remove as relações mais fracas sem desconectar o grafo.
 * factor > 1: acrescenta relações entre vizinhos espaciais próximos ("relação por proximidade").
 * `active(i)` exclui neurônios ainda não nascidos.
 */
export function adjustDensity(g: GraphData, pos: Float32Array, factor: number, active: (i: number) => boolean = () => true): number {
  const live = () => g.edges.filter((e) => !e.latent).length;
  const base = live();
  const target = Math.round(base * factor);
  let changed = 0;
  if (target < base) {
    const order = g.edges.map((e, i) => [e.w + dist(pos, e.a, e.b) * -0.01, i] as const).filter(([, i]) => !g.edges[i].latent).sort((a, b) => a[0] - b[0]);
    for (const [, i] of order) {
      if (live() <= target) break;
      if (!connected(g, i, active)) continue;
      g.edges[i].latent = true;
      g.edges[i].pruned = true;
      rebuildAdjacency(g);
      changed++;
    }
  } else if (target > base) {
    const existing = new Set(g.edges.map((e) => e.a * 100000 + e.b));
    const cand: [number, number, number][] = [];
    const n = g.notes.length;
    for (let i = 0; i < n; i++) {
      if (!active(i)) continue;
      for (let j = i + 1; j < n; j++) {
        if (!active(j) || existing.has(i * 100000 + j)) continue;
        cand.push([dist(pos, i, j), i, j]);
      }
    }
    cand.sort((a, b) => a[0] - b[0]);
    for (const [, a, b] of cand) {
      if (live() >= target) break;
      g.edges.push({ a, b, w: 0.75, latent: false, inferred: true });
      changed++;
    }
    rebuildAdjacency(g);
  }
  return changed;
}
