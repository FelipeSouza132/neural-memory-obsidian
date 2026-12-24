import { afterEach, describe, expect, it } from 'vitest';
import { count, num, setLanguage, t } from '../src/i18n';
import { termVector } from '../src/index/text';

describe('idiomas', () => {
  afterEach(() => setLanguage('auto', 'en'));
  it('segue o Obsidian: português só para português, inglês para o resto', () => {
    for (const [loc, want] of [['pt-br', 'Visão geral'], ['pt', 'Visão geral'], ['en', 'Overview'], ['de', 'Overview'], ['zh-cn', 'Overview']]) {
      setLanguage('auto', loc);
      expect(t('Visão geral')).toBe(want);
    }
  });
  it('a escolha manual vence', () => {
    setLanguage('pt', 'en');
    expect(count(1234, 'nota', 'notas')).toBe('1.234 notas');
    expect(num(0.25, 2)).toBe('0,25');
    setLanguage('en', 'pt-br');
    expect(count(1, 'nota', 'notas')).toBe('1 note');
    expect(t('texto {n}% semelhante', { n: 81 })).toBe('81% similar text');
  });
  it('lê palavras em outros alfabetos', () => {
    expect(termVector('нейронная сеть памяти', 'x').terms.length).toBe(3);
    expect(termVector('conexões neurais', 'x').terms).toEqual(termVector('conexoes neurais', 'x').terms);
  });
});
