// Contrato entre o índice do cofre e o motor 3D.
import type { VaultId } from '../design/DesignSystem';

export interface InferredLink {
  id: string;
  /** força 0‥1 da relação inferida */
  w: number;
}

export interface Note {
  id: string;
  vault: VaultId;
  title: string;
  path: string;
  tags: string[];
  body: string;
  modified: string;
  links: string[];
  folder?: string;
  aliases?: string[];
  centrality?: number;
  frontmatter?: Record<string, unknown>;
  veiledStub?: boolean;
  /** contagem de palavras (o plugin não guarda o corpo da nota) */
  wordCount?: number;
  /** relações inferidas (tags, propriedades, contexto, semântica) — nunca viram link no arquivo */
  inferredLinks?: InferredLink[];
}
