/**
 * Texto → vetor de termos, 100% local. Sem modelo, sem rede.
 *
 * Os termos viram hashes de 32 bits antes de ir para o cache: o arquivo em disco não guarda o texto
 * corrido das notas. O hash não é segredo (palavras comuns podem ser adivinhadas por dicionário);
 * a proteção real é o cache ficar fora do git (`.gitignore`).
 */

const STOP = new Set(
  (
    // português
    'a o os as um uma uns umas de do da dos das em no na nos nas por pelo pela pelos pelas para pra com sem sob sobre ' +
    'e ou mas que se como quando onde quem qual quais porque porquê pois entao então ja já nao não sim tambem também ' +
    'mais menos muito muita muitos muitas pouco pouca todo toda todos todas cada outro outra outros outras mesmo mesma ' +
    'este esta estes estas esse essa esses essas isto isso aquilo aquele aquela ele ela eles elas eu voce você nos nós ' +
    'meu minha seu sua nosso nossa dele dela lhe lhes ser estar ter haver foi era sao são está estao estão tem têm ' +
    'fica ficou vai vão faz fazer feito pode podem deve devem entre ate até depois antes ainda agora aqui ali la lá so só ' +
    // inglês
    'the and for with without from into onto this that these those are was were has have had not but you your ' +
    'its our their they them can will would should could about over under than then there here what which who ' +
    // marcação comum
    'http https www com br md png jpg pdf html'
  ).split(/\s+/),
);

/** Palavras em qualquer alfabeto, não só no latino. */
const WORD = /[\p{L}\p{N}][\p{L}\p{N}-]*/gu;

/** Remove acentos e baixa a caixa. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Radical leve por sufixo, suficiente para PT-BR ("conexões"/"conexão" → "conex"). */
export function stem(w: string): string {
  if (w.length <= 4) return w;
  const suf = ['amentos', 'imentos', 'amento', 'imento', 'mente', 'coes', 'cao', 'oes', 'ao', 'ais', 'eis', 'ias', 'ia', 'es', 'os', 'as', 's', 'o', 'a', 'e'];
  for (const s of suf) {
    if (w.endsWith(s) && w.length - s.length >= 4) return w.slice(0, -s.length);
  }
  return w;
}

/** FNV-1a 32 bits. */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Limpa o Markdown para sobrar texto corrido. */
export function stripMarkdown(md: string): string {
  return md
    .replace(/^---\n[\s\S]*?\n---\n?/, ' ') // frontmatter (as propriedades entram por outro caminho)
    .replace(/```[\s\S]*?```/g, ' ') // blocos de código
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[\[[^\]]*\]\]/g, ' ') // embeds
    .replace(/\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, a: string, b?: string) => ` ${b ?? a} `)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, ' $1 ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>]+>/g, ' ');
}

export interface TermVector {
  /** pares [hash do termo, frequência normalizada], ordenados pelo hash */
  terms: [number, number][];
  words: number;
}

/** Tokeniza, filtra e guarda só os termos mais frequentes (o vetor fica pequeno e o cache leve). */
export function termVector(md: string, title: string, maxTerms = 80): TermVector {
  const text = fold(stripMarkdown(md));
  const counts = new Map<number, number>();
  let words = 0;
  const add = (raw: string, weight: number) => {
    if (raw.length < 3 || raw.length > 30 || STOP.has(raw) || /^\d+$/.test(raw)) return;
    const h = hash32(stem(raw));
    counts.set(h, (counts.get(h) ?? 0) + weight);
  };
  for (const m of text.matchAll(WORD)) {
    words++;
    add(m[0], 1);
  }
  // o título pesa mais: diz do que a nota trata
  for (const m of fold(title).matchAll(WORD)) add(m[0], 3);
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, maxTerms);
  const max = top.length ? top[0][1] : 1;
  const terms = top.map(([h, c]) => [h, Math.round((0.5 + 0.5 * (c / max)) * 1000) / 1000] as [number, number]);
  terms.sort((a, b) => a[0] - b[0]);
  return { terms, words };
}
