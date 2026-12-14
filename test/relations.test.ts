import { describe, expect, it } from 'vitest';
import { computeRelations, DEFAULT_RELATIONS, type NoteRecord } from '../src/index/relations';
import { hash32, stem, termVector } from '../src/index/text';
import { toNotes } from '../src/model';
import { buildGraph } from '../src/iris/engine/neural/graph';

const rec = (path: string, md: string, extra: Partial<NoteRecord> = {}): NoteRecord => {
  const { terms, words } = termVector(md, path.replace(/\.md$/, ''));
  return { path, title: path.replace(/\.md$/, ''), folder: '', mtime: 1, size: md.length, tags: [], props: [], links: [], terms, words, ...extra };
};

describe('texto', () => {
  it('radical junta singular e plural', () => {
    expect(stem('conexoes')).toBe(stem('conexao'));
    expect(stem('neuronios')).toBe(stem('neuronio'));
  });
  it('cache guarda hash, não palavra', () => {
    const v = termVector('Orçamento mensal do caixa e reserva de emergência', 'financas');
    expect(v.terms.length).toBeGreaterThan(3);
    expect(JSON.stringify(v)).not.toMatch(/orcamento|caixa|reserva/);
    expect(v.terms.some(([h]) => h === hash32(stem('orcamento')))).toBe(true);
  });
  it('ignora frontmatter e código', () => {
    const v = termVector('---\nsegredo: valor\n---\n```js\nconst segredo = 1\n```\ntexto livre', 'x');
    expect(v.terms.some(([h]) => h === hash32(stem('segredo')))).toBe(false);
  });
});

describe('relações', () => {
  const base = [
    rec('a.md', 'rede neural memória sinapse impulso neurônio cérebro', { links: ['b.md'], tags: ['ia'] }),
    rec('b.md', 'receita de bolo de cenoura com chocolate', { tags: ['cozinha'] }),
    rec('c.md', 'neurônio sinapse impulso rede neural memória aprendizado', { tags: ['ia'] }),
    rec('d.md', 'bolo de chocolate receita fácil cenoura', { tags: ['cozinha'] }),
    rec('e.md', 'viagem praia litoral férias', {}),
    rec('f.md', 'planilha orçamento caixa mensal', {}),
  ];
  const r = computeRelations(base, DEFAULT_RELATIONS);
  const ids = (p: string) => (r.inferred.get(p) ?? []).map((x) => x.id);

  it('infere por texto e tag', () => {
    expect(ids('a.md')).toContain('c.md');
    expect(ids('b.md')).toContain('d.md');
  });
  it('não duplica link confirmado como inferido', () => {
    expect(ids('a.md')).not.toContain('b.md');
  });
  it('não liga assuntos sem relação', () => {
    expect(ids('e.md')).not.toContain('f.md');
    expect(ids('a.md')).not.toContain('d.md');
  });
  it('explica o motivo', () => {
    const x = r.inferred.get('a.md')!.find((y) => y.id === 'c.md')!;
    expect(x.reasons.map((q) => q.kind)).toEqual(expect.arrayContaining(['tag', 'semantic']));
  });
  it('desligar tudo zera inferências', () => {
    const none = computeRelations(base, { ...DEFAULT_RELATIONS, useTags: false, useProps: false, useContext: false, useSemantic: false });
    expect(none.pairs).toBe(0);
  });
});

describe('grafo do motor', () => {
  it('marca arestas inferidas e mantém confirmadas', () => {
    const records = [
      rec('a.md', 'rede neural memória sinapse', { links: ['b.md'] }),
      rec('b.md', 'outro assunto'),
      rec('c.md', 'rede neural memória sinapse impulso'),
    ];
    const rel = computeRelations(records, { ...DEFAULT_RELATIONS, threshold: 0.2 });
    const g = buildGraph(toNotes(records, rel.inferred), true);
    const conf = g.edges.filter((e) => !e.inferred);
    const inf = g.edges.filter((e) => e.inferred);
    expect(conf.length).toBe(1);
    expect(inf.length).toBeGreaterThanOrEqual(1);
  });
  it('grande: 2000 notas em tempo razoável', () => {
    const words = 'alfa beta gama delta epsilon zeta eta teta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon'.split(' ');
    const recs: NoteRecord[] = [];
    for (let i = 0; i < 2000; i++) {
      const txt = Array.from({ length: 120 }, (_, k) => words[(i * 7 + k * 13) % words.length] + ((i + k) % 50)).join(' ');
      recs.push(rec(`n${i}.md`, txt, { tags: [`t${i % 40}`], links: i ? [`n${(i * 31) % i}.md`] : [] }));
    }
    const r = computeRelations(recs, DEFAULT_RELATIONS);
    expect(r.ms).toBeLessThan(8000);
    console.log(`2000 notas: ${r.pairs} pares inferidos em ${Math.round(r.ms)} ms`);
  });
});
