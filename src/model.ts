import type { Note } from './iris/data/notes';
import { vaultOrder } from './iris/design/DesignSystem';
import type { Inferred, NoteRecord } from './index/relations';

/**
 * Registros do índice → notas no formato do motor da Íris.
 * O motor tem três tons por "cofre" (âmbar, laranja, dourado). Num cofre só, os tons
 * marcam as pastas de topo: a maior fica âmbar, a segunda laranja, a terceira dourada, e assim por diante.
 */
export function toNotes(records: NoteRecord[], inferred: Map<string, Inferred[]> | null): Note[] {
  const top = (r: NoteRecord) => (r.folder ? r.folder.split('/')[0] : '');
  const count = new Map<string, number>();
  for (const r of records) count.set(top(r), (count.get(top(r)) ?? 0) + 1);
  const rank = new Map([...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k], i) => [k, i]));
  // ordem estável: o layout é determinístico para a mesma entrada
  const sorted = [...records].sort((a, b) => a.path.localeCompare(b.path));
  return sorted.map((r) => ({
    id: r.path,
    vault: vaultOrder[(rank.get(top(r)) ?? 0) % 3],
    title: r.title,
    path: r.path,
    tags: r.tags,
    body: '',
    modified: new Date(r.mtime).toISOString(),
    links: r.links,
    folder: r.folder || undefined,
    wordCount: Math.max(1, r.words),
    inferredLinks: inferred?.get(r.path)?.map((x) => ({ id: x.id, w: x.w })) ?? [],
  }));
}
