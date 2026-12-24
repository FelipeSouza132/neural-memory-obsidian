// Idiomas da interface. O texto em português é a própria chave; o compilador recusa texto sem tradução.
// Idioma novo = mais um dicionário com as mesmas chaves e uma linha em `dictionaries`.

const EN = {
  // comandos e avisos
  'Abrir a rede neural': 'Open the neural network',
  'Medir desempenho (20 s, com a rede aberta)': 'Measure performance (20 s, with the network open)',
  'Reindexar o cofre do zero': 'Reindex the vault from scratch',
  'abra a rede antes de medir': 'open the network before measuring',
  'medindo por 20 s; deixe a aba visível': 'measuring for 20 s; keep the tab visible',
  'abra a rede antes de reindexar': 'open the network before reindexing',
  '{n} notas indexadas em {ms} ms': '{n} notes indexed in {ms} ms',
  '{fps} fps, {ms} ms de JS por quadro, qualidade {q}': '{fps} fps, {ms} ms of JS per frame, {q} quality',
  // rede
  'Abrindo a rede…': 'Opening the network…',
  'Não consegui montar a rede. Feche e abra esta aba para tentar de novo.': 'The network could not be built. Close and reopen this tab to try again.',
  'Este cofre ainda não tem notas em Markdown.': 'This vault has no Markdown notes yet.',
  'Buscar nota': 'Search notes',
  'Ajustes da rede': 'Network settings',
  'Grupos de notas': 'Note groups',
  'Ver a rede inteira (Esc)': 'See the whole network (Esc)',
  'Visão geral': 'Overview',
  nota: 'note',
  notas: 'notes',
  link: 'link',
  links: 'links',
  'sugestão': 'suggestion',
  'sugestões': 'suggestions',
  raiz: 'root',
  geral: 'general',
  'Nenhuma nota com esse nome': 'No note matches',
  Fechar: 'Close',
  'Raiz do cofre': 'Vault root',
  'Abrir nota': 'Open note',
  'e mais {n}': 'and {n} more',
  'Links da nota': 'Links in the note',
  'Sugestões': 'Suggestions',
  'citadas juntas': 'cited together',
  'texto {n}% semelhante': '{n}% similar text',
  // gaveta
  Ajustes: 'Settings',
  'Fechar ajustes': 'Close settings',
  'Restaurar padrão': 'Restore defaults',
  'Salvo neste cofre': 'Saved in this vault',
  'Salvando…': 'Saving…',
  'Não foi salvo': 'Not saved',
  Estilo: 'Style',
  Meu: 'Custom',
  'Íris': 'Iris',
  Original: 'Original',
  Calmo: 'Calm',
  Vivo: 'Vivid',
  Bateria: 'Battery',
  Fundo: 'Background',
  'Tecido neural': 'Neural tissue',
  Nebulosa: 'Nebula',
  'Sem fundo': 'None',
  Intensidade: 'Intensity',
  'Espaço': 'Space',
  'Ligações': 'Links',
  Pulsos: 'Pulses',
  'Neurônios': 'Neurons',
  'Câmera e luz': 'Camera and light',
  'Distância entre neurônios': 'Distance between neurons',
  'Distância mínima': 'Minimum distance',
  'impede corpos sobrepostos': 'keeps bodies from overlapping',
  'Separação dos grupos': 'Group separation',
  'Coesão dos grupos': 'Group cohesion',
  'Tamanho da rede': 'Network size',
  Espessura: 'Thickness',
  'Brilho dos filamentos': 'Filament glow',
  Curvatura: 'Curvature',
  'Feixes entre grupos': 'Bundles between groups',
  'Ramos laterais': 'Side twigs',
  'Compensar regiões densas': 'Balance dense areas',
  'Esmaecer sugestões': 'Fade suggestions',
  'Sugestões tracejadas': 'Dashed suggestions',
  Velocidade: 'Speed',
  'Frequência': 'Frequency',
  'Cauda do brilho': 'Glow trail',
  Alcance: 'Reach',
  'Brilho do pulso': 'Pulse glow',
  'Tamanho do pulso': 'Pulse size',
  'Forma de cometa': 'Comet shape',
  'Ramificações por salto': 'Branches per hop',
  'sem limite': 'no limit',
  'Pulsos espontâneos': 'Spontaneous pulses',
  Tamanho: 'Size',
  'Contraste de tamanho': 'Size contrast',
  'hubs maiores, folhas menores': 'bigger hubs, smaller leaves',
  'Núcleo': 'Nucleus',
  Dendritos: 'Dendrites',
  'Comprimento dos dendritos': 'Dendrite length',
  'Corpos orgânicos': 'Organic bodies',
  'corpo liso, dendritos ramificados e fibras que nascem dele; desligado, o desenho da 0.2': 'smooth body, branching dendrites and fibers that grow out of it; off, the 0.2 look',
  'Variação de forma': 'Shape variation',
  Rugosidade: 'Roughness',
  'Rotação automática': 'Auto-rotation',
  'Campo de visão': 'Field of view',
  Zoom: 'Zoom',
  Movimento: 'Motion',
  Profundidade: 'Depth',
  Bloom: 'Bloom',
  'Raio do bloom': 'Bloom radius',
  'Limiar do bloom': 'Bloom threshold',
  'Exposição': 'Exposure',
  'Puxar para o dourado': 'Shift to gold',
  Vinheta: 'Vignette',
  'Mostrar sugestões': 'Show suggestions',
  'Linha cheia: links que você escreveu. Linha tracejada: ligações sugeridas pelo plugin, que nunca são gravadas nas notas.':
    'Solid line: links you wrote. Dashed line: connections suggested by the plugin, never written to your notes.',
  Desempenho: 'Performance',
  'Limite de quadros': 'Frame limit',
  Qualidade: 'Quality',
  'Automática: baixa sozinha quando os quadros atrasam.': 'Automatic: steps down by itself when frames lag.',
  'Automática': 'Automatic',
  Ultra: 'Ultra',
  Alta: 'High',
  'Média': 'Medium',
  Baixa: 'Low',
  // configurações do Obsidian
  Idioma: 'Language',
  'Automático: segue o idioma do Obsidian.': 'Automatic: follows the language of Obsidian.',
  'Automático': 'Automatic',
  'Menos quadros, menos bateria. A rede só é desenhada com a aba aberta e visível.': 'Fewer frames, less battery. The network is only drawn while its tab is open and visible.',
  'Aparência da rede': 'Network appearance',
  'Fundo, distâncias, ligações, pulsos, neurônios, câmera e luz ficam no botão de ajustes, no alto da própria rede.':
    'Background, distances, links, pulses, neurons, camera and light are in the settings button at the top of the network itself.',
  'Abrir a rede': 'Open the network',
  'Além dos links que você escreveu, a rede mostra ligações sugeridas pelo plugin. Elas nunca são gravadas nas notas.':
    'Besides the links you wrote, the network shows connections suggested by the plugin. They are never written to your notes.',
  'Rigor das sugestões': 'Suggestion strictness',
  'Mais alto: menos sugestões, mais certeiras.': 'Higher: fewer suggestions, more accurate.',
  'Sugestões por nota': 'Suggestions per note',
  'Por tags': 'By tags',
  'Tags em comum, as raras pesam mais.': 'Shared tags; rare ones weigh more.',
  'Por propriedades': 'By properties',
  'Mesmo valor numa propriedade (datas ficam de fora).': 'Same value in a property (dates are ignored).',
  'Por contexto': 'By context',
  'Notas citadas pela mesma nota, ou que citam a mesma nota.': 'Notes linked from the same note, or linking to the same note.',
  'Por semelhança de texto': 'By text similarity',
  'TF-IDF local, sem modelo nem internet.': 'Local TF-IDF, no model and no internet.',
  Notas: 'Notes',
  'Abrir a nota ao selecionar': 'Open the note on selection',
  'Clique num neurônio abre a nota ao lado. Desligado: só pelo cartão ou com duplo clique.': 'Clicking a neuron opens the note beside the network. Off: only from the card or with a double click.',
  'Pastas excluídas': 'Excluded folders',
  'Uma por linha. Os "arquivos excluídos" do Obsidian também ficam de fora.': 'One per line. The "excluded files" of Obsidian are left out too.',
  Sobre: 'About',
  'Do mesmo criador': 'From the same creator',
  'ditado por voz 100% local para Windows e Obsidian. 50 ditados grátis, depois licença única.':
    '100% local voice dictation for Windows and Obsidian. 50 free dictations, then a one-time license.',
} as const;

/** Texto da interface, em português. */
export type Msg = keyof typeof EN;
export type Language = 'pt' | 'en';
export type LanguageChoice = 'auto' | Language;

const dictionaries: Record<Exclude<Language, 'pt'>, Record<Msg, string>> = { en: EN };

let current: Language = 'en';

/** Automático: português para quem usa o Obsidian em português; inglês para todos os outros. */
export function setLanguage(choice: LanguageChoice, appLocale: string): void {
  current = choice === 'pt' || choice === 'en' ? choice : appLocale.toLowerCase().startsWith('pt') ? 'pt' : 'en';
}

export function t(msg: Msg, vars?: Record<string, string | number>): string {
  const text: string = current === 'pt' ? msg : dictionaries[current][msg];
  return vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => String(vars[k] ?? m)) : text;
}

/** Número no formato do idioma, com até `digits` casas. */
export function num(v: number, digits = 0): string {
  return v.toLocaleString(current === 'pt' ? 'pt-BR' : 'en-US', { maximumFractionDigits: digits });
}

export function count(n: number, one: Msg, many: Msg): string {
  return `${num(n)} ${t(n === 1 ? one : many)}`;
}
