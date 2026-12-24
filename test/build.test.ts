import { describe, expect, it } from 'vitest';
import { pack, runJob, unpack } from '../src/calc/jobs';
import type { NoteRecord } from '../src/index/relations';
import { DEFAULT_RELATIONS, computeRelations } from '../src/index/relations';
import type { Note } from '../src/iris/data/notes';
import { buildNetwork, type BuildSettings } from '../src/iris/engine/neural/build';
import { SAMPLES, STAT_W } from '../src/iris/engine/neural/tissue';
import { IRIS, ORIGINAL, matchPreset, withPreset, mergeVisual } from '../src/visual';

const settings = (over: Partial<BuildSettings> = {}): BuildSettings => ({ ...IRIS, ...over });
const note = (i: number, links: number[] = [], inferred: number[] = []): Note => ({
  id: `n${i}.md`, title: `n${i}`, folder: `p${i % 3}`, tags: [`t${i % 4}`], links: links.map((x) => `n${x}.md`), inferredLinks: inferred.map((x) => ({ id: `n${x}.md`, w: 0.5 })), wordCount: 40 + i, vault: 'primary',
} as unknown as Note);
const vault = (n: number) => Array.from({ length: n }, (_, i) => note(i, [(i * 7 + 1) % n, (i * 3 + 2) % n], [(i * 5 + 3) % n]));
const finite = (a: ArrayLike<number>) => Array.from(a).every(Number.isFinite);

describe('montagem da rede', () => {
  it('é determinística e só produz números finitos', () => {
    const run = () => buildNetwork({ notes: vault(40), settings: settings(), detail: 1, bornIds: [] });
    const a = run(), b = run();
    expect(a.pos).toEqual(b.pos);
    expect(a.tissue.stat).toEqual(b.tissue.stat);
    for (const arr of [a.pos, a.radii, a.tissue.stat, a.tissue.edgeSamples, a.tissue.edgeLen]) expect(finite(arr)).toBe(true);
  });

  it('cada fibra liga exatamente os dois corpos dela', () => {
    const r = buildNetwork({ notes: vault(30), settings: settings(), detail: 1, bornIds: [] });
    r.edges.forEach((e, k) => {
      for (const [i, at] of [[e.a, 0], [e.b, SAMPLES]]) {
        for (let c = 0; c < 3; c++) expect(r.tissue.edgeSamples[(k * (SAMPLES + 1) + at) * 3 + c]).toBeCloseTo(r.pos[i * 3 + c], 4);
      }
    });
  });

  it('todo tubo aponta para anéis que existem na textura', () => {
    const r = buildNetwork({ notes: vault(60), settings: settings(), detail: 1, bornIds: [] });
    const texels = r.tissue.stat.length / 4;
    expect(texels % STAT_W).toBe(0);
    for (const s of [...r.tissue.filaments, ...r.tissue.dendrites]) {
      expect(s.a.length).toBe(s.count * 4);
      for (let k = 0; k < s.count; k++) expect(s.a[k * 4] + 2 * s.segs * s.a[k * 4 + 1] + 1).toBeLessThan(texels);
    }
  });

  it('aguenta cofre vazio, nota única e notas sem ligação', () => {
    for (const notes of [[], [note(0)], [note(0), note(1), note(2)]]) {
      const r = buildNetwork({ notes, settings: settings(), detail: 1, bornIds: [] });
      expect(r.pos.length).toBe(notes.length * 3);
      expect(finite(r.pos)).toBe(true);
      expect(finite(r.tissue.stat)).toBe(true);
    }
  });

  it('ligações de nota recém-criada começam latentes', () => {
    const r = buildNetwork({ notes: vault(12), settings: settings(), detail: 1, bornIds: ['n3.md'] });
    for (const e of r.edges) expect(e.latent).toBe(e.a === 3 || e.b === 3);
  });

  it('"Dendritos" em zero não cria nenhum', () => {
    const r = buildNetwork({ notes: vault(12), settings: settings({ dendrites: 0 }), detail: 1, bornIds: [] });
    expect(r.tissue.dendrites).toEqual([]);
  });
});

describe('trabalho no worker', () => {
  const rec = (i: number): NoteRecord => ({ path: `n${i}.md`, title: `n${i}`, folder: '', mtime: 1, size: 1, tags: ['raro'], props: [], links: [], terms: [[i + 4294967000, 0.5], [7, 0.25]], words: 9 });
  it('registros voltam iguais da viagem', () => {
    const r = [rec(0), { ...rec(1), terms: [] }, rec(2)];
    expect(unpack(pack(r))).toEqual(r);
  });
  it('relações são as mesmas dentro e fora dele', () => {
    const r = [rec(0), rec(1), rec(2)];
    const viaJob = runJob('relations', { records: pack(r), options: DEFAULT_RELATIONS }).result;
    expect(viaJob.inferred).toEqual(computeRelations(r, DEFAULT_RELATIONS).inferred);
  });
  it('entrega cada buffer uma vez só', () => {
    const { transfer } = runJob('network', { notes: vault(10), settings: settings(), detail: 1, bornIds: [] });
    expect(new Set(transfer).size).toBe(transfer.length);
  });
});

describe('aparência salva em versões anteriores', () => {
  it('quem usava "Original" continua com o desenho original', () => {
    const { organic: _, ...old } = ORIGINAL;
    expect(matchPreset(mergeVisual(old))).toBe('original');
  });
  it('quem usava o padrão recebe os corpos orgânicos', () => {
    const { organic: _, ...old } = IRIS;
    expect(matchPreset(mergeVisual(old))).toBe('iris');
  });
  it('fundo: "Original" salvo antes dele segue preto, o resto recebe o tecido', () => {
    const { background: _o, ...original } = ORIGINAL;
    const { background: _i, ...iris } = IRIS;
    expect(mergeVisual(original).background).toBe('nenhum');
    expect(mergeVisual(iris).background).toBe('tecido');
    expect(mergeVisual({ ...IRIS, background: 'xyz' as never, backgroundLevel: 99 })).toMatchObject({ background: 'tecido', backgroundLevel: 3 });
  });
  it('fundo: não muda o estilo aceso e sobrevive à troca de estilo', () => {
    const neb = { ...IRIS, background: 'nebulosa' as const, backgroundLevel: 0.6 };
    expect(matchPreset(neb)).toBe('iris');
    expect(withPreset(neb, 'calmo')).toMatchObject({ background: 'nebulosa', backgroundLevel: 0.6, pulseSpeed: 0.6 });
    const orig = withPreset(neb, 'original');
    expect(orig.background).toBe('nenhum');
    expect(withPreset(orig, 'iris').background).toBe('tecido');
    expect(withPreset({ ...IRIS, background: 'nenhum' }, 'vivo').background).toBe('nenhum');
  });
});
