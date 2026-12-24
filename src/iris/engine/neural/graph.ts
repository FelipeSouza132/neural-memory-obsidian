import { vaultOrder } from '../../design/DesignSystem';
import type { Note } from '../../data/notes';

export interface GraphEdge {
  a: number;
  b: number;
  /** força da relação (1 = link simples, 1.6 = link recíproco) */
  w: number;
  /** existe na geometria, mas só aparece quando termina de crescer (nota recém-criada) */
  latent: boolean;
  /** sugerida pelo plugin, não escrita na nota */
  inferred?: boolean;
  /** liga um neurônio que ainda está nascendo */
  birth?: boolean;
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

/** chave única de um par de notas num só número (até 67 milhões de notas) */
const PAIR = 67108864;

/** Constrói o grafo: links escritos primeiro, relações inferidas depois (nunca duplicam um link). */
export function buildGraph(notes: Note[]): GraphData {
  const index = new Map<string, number>();
  notes.forEach((n, i) => index.set(n.id, i));
  const n = notes.length;
  const key = (a: number, b: number) => (a < b ? a * PAIR + b : b * PAIR + a);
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
      dirs.add(i * PAIR + j);
      const k = key(i, j);
      const ex = seen.get(k);
      if (ex === undefined) {
        seen.set(k, edges.length);
        edges.push({ a: Math.min(i, j), b: Math.max(i, j), w: 1, latent: false });
      } else if (dirs.has(j * PAIR + i)) {
        edges[ex].w = 1.6; // link recíproco
      }
    }
  });

  // relações inferidas entram como arestas marcadas `inferred` (mais finas e esmaecidas que as confirmadas)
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

  // força da relação: recíproca pesa mais; tags em comum e mesma pasta reforçam (→ espessura do filamento)
  for (const e of edges) {
    if (e.inferred) continue; // o peso da inferida já vem calculado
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
  const maxD = degree.reduce((m, d) => Math.max(m, d), 1);
  const words = notes.map((nt) => nt.wordCount ?? (nt.body ? nt.body.split(/\s+/).length : 1)); // wordCount
  const maxW = words.reduce((m, w) => Math.max(m, w), 1);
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
