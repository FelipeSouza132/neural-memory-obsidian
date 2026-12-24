import { rgb, vaultOrder, vaults } from '../../design/DesignSystem';
import type { Note } from '../../data/notes';
import { buildGraph, rebuildAdjacency, type GraphData, type GraphEdge } from './graph';
import { communities, forceLayout, type Clustering } from './layout';
import { buildTissue, type TissueData } from './tissue';

/** Ajustes que mudam posições ou tecido (os demais são uniformes, lidos ao vivo). */
export interface BuildSettings {
  repulsion: number;
  minGap: number;
  separation: number;
  clustering: number;
  spread: number;
  sizeContrast: number;
  curvature: number;
  bundling: number;
  twigs: number;
  dendrites: number;
  dendriteLength: number;
  morphology: number;
  organic: boolean;
}

export interface NetworkInput {
  notes: Note[];
  settings: BuildSettings;
  /** 0‥1: detalhe pedido pela qualidade */
  detail: number;
  /** notas recém-criadas: nascem animadas, com as ligações crescendo depois */
  bornIds: string[];
}

/** Tudo o que a cena precisa, só com dados simples e arrays transferíveis. */
export interface NetworkBuild {
  edges: GraphEdge[];
  importance: number[];
  vault: number[];
  pos: Float32Array;
  radii: Float32Array;
  clusters: Clustering;
  layoutRadius: number;
  tissue: TissueData;
  ms: { layout: number; tissue: number };
}

/** Raio do corpo pela importância; "Contraste de tamanho" afasta hubs e folhas de um raio de referência. */
function bodyRadii(g: GraphData, k: number, contrast: number): Float32Array {
  const scale = Math.max(0.8, k);
  const ref = 0.17 + 0.3 * Math.pow(0.35, 0.8);
  return Float32Array.from(g.importance, (imp) => {
    const r0 = 0.17 + 0.3 * Math.pow(imp, 0.8);
    return (contrast === 1 ? r0 : Math.max(0.07, ref * Math.pow(r0 / ref, contrast))) * scale;
  });
}

/**
 * Forma de cada neurônio: percentil do grau (folha, piramidal, hub) e eixo das ligações —
 * a direção média quando elas apontam para um lado, senão o eixo principal (iteração de potência).
 */
function morphology(g: GraphData, pos: Float32Array): { axis: Float32Array; shape: Float32Array } {
  const n = g.notes.length;
  const axis = new Float32Array(n * 3);
  const shape = new Float32Array(n);
  const deg = g.adj.map((l) => l.length);
  const order = deg.map((_, i) => i).sort((a, b) => deg[a] - deg[b]);
  for (let r = 0; r < n; ) {
    let q = r;
    while (q + 1 < n && deg[order[q + 1]] === deg[order[r]]) q++;
    const pct = n > 1 ? (r + q) / 2 / (n - 1) : 0.5;
    for (let t = r; t <= q; t++) shape[order[t]] = pct;
    r = q + 1;
  }
  for (let i = 0; i < n; i++) {
    const dirs: number[][] = [];
    let m = [0, 0, 0];
    for (const { to } of g.adj[i]) {
      const e = [0, 1, 2].map((a) => pos[to * 3 + a] - pos[i * 3 + a]);
      const l = Math.hypot(...e);
      if (l < 1e-4) continue;
      dirs.push(e.map((x) => x / l));
      m = m.map((x, a) => x + e[a] / l);
    }
    let v = [Math.sin(i * 1.7), Math.cos(i * 2.3), Math.sin(i * 0.7 + 1)];
    if (dirs.length) {
      if (Math.hypot(...m) > 0.35 * dirs.length) v = m;
      else {
        v = dirs[0];
        for (let it = 0; it < 6; it++) {
          m = [0, 0, 0];
          for (const d of dirs) {
            const k = d[0] * v[0] + d[1] * v[1] + d[2] * v[2];
            for (let a = 0; a < 3; a++) m[a] += d[a] * k;
          }
          const l = Math.hypot(...m);
          if (l < 1e-5) break;
          v = m.map((x) => x / l);
        }
      }
    }
    const l = Math.hypot(...v) || 1;
    for (let a = 0; a < 3; a++) axis[i * 3 + a] = v[a] / l;
  }
  return { axis, shape };
}

/** Notas → grafo, layout 3D e tecido. Função pura e determinística: a mesma entrada dá a mesma rede. */
export function buildNetwork({ notes, settings: s, detail, bornIds }: NetworkInput): NetworkBuild {
  const t0 = performance.now();
  const g = buildGraph(notes);
  const n = notes.length;
  const radius = 6.4 + Math.sqrt(Math.max(1, n)) * 0.2;
  // "tamanho da rede" afasta os neurônios sem mudar o tamanho deles (a câmera acompanha o raio)
  const layoutRadius = radius * s.spread;
  const radii = bodyRadii(g, radius / 6.4, s.sizeContrast);
  const { pos, clusters } = forceLayout(g, {
    radius: layoutRadius,
    iterations: n > 200 ? 220 : 280,
    seed: 11,
    clustering: s.clustering,
    repulsion: s.repulsion,
    separation: s.separation,
    community: s.separation > 1 ? communities(g) : undefined,
    minGap: s.minGap,
    radii,
  });
  const t1 = performance.now();
  // as ligações de uma nota que está nascendo ficam latentes até ela terminar de nascer
  const born = new Set(bornIds);
  if (born.size) {
    for (const e of g.edges) if (born.has(notes[e.a].id) || born.has(notes[e.b].id)) e.latent = e.birth = true;
    rebuildAdjacency(g);
  }
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) colors.set(rgb(vaults[vaultOrder[g.vault[i]]].color), i * 3);
  const tissue = buildTissue(g, pos, radii, colors, morphology(g, pos), {
    curvature: s.curvature,
    bundling: s.bundling,
    twigs: s.twigs,
    dendrites: s.dendrites,
    dendriteLength: s.dendriteLength,
    morphology: s.morphology,
    organic: s.organic,
    detail,
    clusters,
    layoutRadius,
  });
  return { edges: g.edges, importance: g.importance, vault: g.vault, pos, radii, clusters, layoutRadius, tissue, ms: { layout: t1 - t0, tissue: performance.now() - t1 } };
}

/** Buffers que podem mudar de dono sem cópia entre o worker e a página. */
export function transferables(b: NetworkBuild): ArrayBuffer[] {
  const sets = [...b.tissue.filaments, ...b.tissue.dendrites];
  const arrays = [b.pos, b.radii, b.clusters.assign, b.clusters.centroids, b.tissue.stat, b.tissue.edgeSamples, b.tissue.edgeLen, ...sets.flatMap((s) => (s.c ? [s.a, s.b, s.c] : [s.a, s.b]))];
  return [...new Set(arrays.map((a) => a.buffer as ArrayBuffer))];
}
