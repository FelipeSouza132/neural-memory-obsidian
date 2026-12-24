import { computeRelations, type NoteRecord, type RelationOptions, type RelationResult } from '../index/relations';
import { buildNetwork, transferables, type NetworkBuild, type NetworkInput } from '../iris/engine/neural/build';

/** Registros compactados para a viagem até o worker: três arrays no lugar de dezenas de milhares de pares. */
export interface PackedRecords {
  heads: Omit<NoteRecord, 'terms'>[];
  /** onde começam os termos de cada nota (uma posição a mais no fim) */
  start: Uint32Array;
  hash: Uint32Array;
  weight: Float32Array;
}

export interface Jobs {
  relations: { arg: { records: PackedRecords; options: RelationOptions }; result: RelationResult };
  network: { arg: NetworkInput; result: NetworkBuild };
}

export function pack(records: NoteRecord[]): PackedRecords {
  const start = new Uint32Array(records.length + 1);
  records.forEach((r, i) => { start[i + 1] = start[i] + r.terms.length; });
  const total = start[records.length];
  const hash = new Uint32Array(total);
  const weight = new Float32Array(total);
  let k = 0;
  const heads = records.map(({ terms, ...head }) => {
    for (const [h, w] of terms) { hash[k] = h; weight[k++] = w; }
    return head;
  });
  return { heads, start, hash, weight };
}

export function unpack(p: PackedRecords): NoteRecord[] {
  return p.heads.map((h, i) => {
    const terms: [number, number][] = [];
    for (let k = p.start[i]; k < p.start[i + 1]; k++) terms.push([p.hash[k], p.weight[k]]);
    return { ...h, terms };
  });
}

/** Executa um trabalho e diz quais buffers podem ser entregues sem cópia. Função pura: igual no worker e fora dele. */
export function runJob<K extends keyof Jobs>(kind: K, arg: Jobs[K]['arg']): { result: Jobs[K]['result']; transfer: ArrayBuffer[] } {
  if (kind === 'relations') {
    const { records, options } = arg as Jobs['relations']['arg'];
    return { result: computeRelations(unpack(records), options), transfer: [] };
  }
  const result = buildNetwork(arg as NetworkInput);
  return { result, transfer: transferables(result) };
}
