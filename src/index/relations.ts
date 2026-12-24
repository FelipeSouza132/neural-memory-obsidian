/**
 * Relações entre notas. Confirmada = link explícito escrito pelo humano.
 * Inferida = sugerida pelo plugin a partir de tags, propriedades, contexto e semelhança de texto.
 * A inferida nunca é gravada na nota: vive só no grafo e no cache do plugin.
 */

export interface NoteRecord {
  path: string;
  title: string;
  folder: string;
  mtime: number;
  size: number;
  tags: string[];
  /** propriedades como `chave=<hash do valor>` (o valor não vai para o cache em claro) */
  props: string[];
  /** destinos resolvidos dos links explícitos (caminhos de arquivo) */
  links: string[];
  terms: [number, number][];
  words: number;
}

export type ReasonKind = 'tag' | 'prop' | 'context' | 'semantic';

export interface Inferred {
  id: string;
  /** força combinada 0‥1 */
  w: number;
  /** label: nomes das tags ou propriedades; em 'semantic', a porcentagem; em 'context', vazio */
  reasons: { kind: ReasonKind; label: string }[];
}

export interface RelationOptions {
  /** força mínima para uma relação inferida existir (0‥1) */
  threshold: number;
  /** máximo de relações inferidas que cada nota propõe */
  perNote: number;
  useTags: boolean;
  useProps: boolean;
  useContext: boolean;
  useSemantic: boolean;
}

export const DEFAULT_RELATIONS: RelationOptions = {
  threshold: 0.38,
  perNote: 3,
  useTags: true,
  useProps: true,
  useContext: true,
  useSemantic: true,
};

interface Acc {
  tag: number;
  prop: number;
  ctx: number;
  sem: number;
  tagNames: string[];
  propNames: string[];
}

const pairKey = (a: number, b: number) => (a < b ? a * 1048576 + b : b * 1048576 + a);

export interface RelationResult {
  /** relações inferidas por caminho de nota */
  inferred: Map<string, Inferred[]>;
  /** total de pares inferidos (cada par contado uma vez) */
  pairs: number;
  ms: number;
}

export function computeRelations(records: NoteRecord[], opt: RelationOptions = DEFAULT_RELATIONS): RelationResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const n = records.length;
  const idx = new Map<string, number>();
  records.forEach((r, i) => idx.set(r.path, i));
  const acc = new Map<number, Acc>();
  const get = (a: number, b: number): Acc => {
    const k = pairKey(a, b);
    let v = acc.get(k);
    if (!v) acc.set(k, (v = { tag: 0, prop: 0, ctx: 0, sem: 0, tagNames: [], propNames: [] }));
    return v;
  };
  const logN = Math.log(1 + Math.max(2, n));

  // pares já confirmados por link explícito (em qualquer sentido)
  const confirmed = new Set<number>();
  const out: number[][] = records.map(() => []);
  const inn: number[][] = records.map(() => []);
  records.forEach((r, i) => {
    for (const p of r.links) {
      const j = idx.get(p);
      if (j === undefined || j === i) continue;
      confirmed.add(pairKey(i, j));
      out[i].push(j);
      inn[j].push(i);
    }
  });

  /** membros que compartilham uma característica → pontos para cada par (raras pesam mais) */
  const shared = (groups: Map<string, number[]>, maxDf: number, apply: (a: Acc, s: number, name: string) => void) => {
    for (const [name, members] of groups) {
      const df = members.length;
      if (df < 2 || df > maxDf) continue;
      const s = Math.log(1 + n / df) / logN;
      for (let x = 0; x < df; x++) for (let y = x + 1; y < df; y++) apply(get(members[x], members[y]), s, name);
    }
  };

  if (opt.useTags) {
    const groups = new Map<string, number[]>();
    records.forEach((r, i) => r.tags.forEach((t) => (groups.get(t) ?? groups.set(t, []).get(t)!).push(i)));
    shared(groups, Math.max(8, Math.ceil(n * 0.2)), (a, s, name) => {
      a.tag += s;
      if (a.tagNames.length < 3) a.tagNames.push(name);
    });
  }
  if (opt.useProps) {
    const groups = new Map<string, number[]>();
    records.forEach((r, i) => r.props.forEach((p) => (groups.get(p) ?? groups.set(p, []).get(p)!).push(i)));
    shared(groups, Math.max(6, Math.ceil(n * 0.12)), (a, s, name) => {
      a.prop += s;
      const key = name.split('=')[0];
      if (!a.propNames.includes(key) && a.propNames.length < 3) a.propNames.push(key);
    });
  }
  if (opt.useContext) {
    // co-citação (C liga A e B) e acoplamento (A e B ligam o mesmo C)
    const lists = [...out, ...inn];
    for (const L of lists) {
      const m = Math.min(L.length, 60);
      if (m < 2) continue;
      const s = 1 / Math.log2(2 + m);
      for (let x = 0; x < m; x++) for (let y = x + 1; y < m; y++) if (L[x] !== L[y]) get(L[x], L[y]).ctx += s;
    }
  }
  if (opt.useSemantic) {
    // TF-IDF com índice invertido: só pares que dividem algum termo são visitados
    const df = new Map<number, number>();
    for (const r of records) for (const [h] of r.terms) df.set(h, (df.get(h) ?? 0) + 1);
    const maxDf = Math.max(3, Math.ceil(n * 0.3));
    const postings = new Map<number, [number, number][]>();
    const norm = new Float64Array(n);
    records.forEach((r, i) => {
      for (const [h, tf] of r.terms) {
        const d = df.get(h)!;
        if (d < 2 || d > maxDf) continue;
        const w = tf * Math.log(n / d);
        norm[i] += w * w;
        (postings.get(h) ?? postings.set(h, []).get(h)!).push([i, w]);
      }
    });
    const dots = new Map<number, number>();
    for (const list of postings.values()) {
      for (let x = 0; x < list.length; x++) {
        for (let y = x + 1; y < list.length; y++) {
          const k = pairKey(list[x][0], list[y][0]);
          dots.set(k, (dots.get(k) ?? 0) + list[x][1] * list[y][1]);
        }
      }
    }
    for (const [k, d] of dots) {
      const a = Math.floor(k / 1048576);
      const b = k % 1048576;
      const cos = d / Math.sqrt(norm[a] * norm[b] || 1);
      if (cos > 0.12) get(a, b).sem = cos;
    }
  }

  // combinação "noisy-or": cada evidência independente aumenta a chance de a relação ser real
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const scored: { a: number; b: number; w: number; acc: Acc }[] = [];
  for (const [k, v] of acc) {
    if (confirmed.has(k)) continue;
    const a = Math.floor(k / 1048576);
    const b = k % 1048576;
    const parts = [
      0.75 * clamp(v.tag / 1.2),
      0.5 * clamp(v.prop / 1.5),
      0.6 * clamp(v.ctx / 1.6),
      0.95 * clamp((v.sem - 0.12) / 0.38),
    ];
    const w = 1 - parts.reduce((p, x) => p * (1 - x), 1);
    if (w >= opt.threshold) scored.push({ a, b, w, acc: v });
  }
  // cada nota propõe só as suas melhores; o par entra se for das melhores de um dos lados
  const best: number[][] = records.map(() => []);
  scored.sort((x, y) => y.w - x.w);
  const keep = new Set<number>();
  scored.forEach((s, si) => {
    if (best[s.a].length < opt.perNote) best[s.a].push(si);
    if (best[s.b].length < opt.perNote) best[s.b].push(si);
  });
  for (const l of best) for (const si of l) keep.add(si);

  const inferred = new Map<string, Inferred[]>();
  for (const si of keep) {
    const { a, b, w, acc: v } = scored[si];
    const reasons: Inferred['reasons'] = [];
    if (v.tagNames.length) reasons.push({ kind: 'tag', label: v.tagNames.map((t) => `#${t}`).join(' ') });
    if (v.propNames.length) reasons.push({ kind: 'prop', label: v.propNames.join(', ') });
    if (v.ctx > 0.3) reasons.push({ kind: 'context', label: '' });
    if (v.sem > 0.2) reasons.push({ kind: 'semantic', label: String(Math.round(v.sem * 100)) });
    const rw = Math.round(w * 100) / 100;
    (inferred.get(records[a].path) ?? inferred.set(records[a].path, []).get(records[a].path)!).push({ id: records[b].path, w: rw, reasons });
    (inferred.get(records[b].path) ?? inferred.set(records[b].path, []).get(records[b].path)!).push({ id: records[a].path, w: rw, reasons });
  }
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { inferred, pairs: keep.size, ms: t1 - t0 };
}
