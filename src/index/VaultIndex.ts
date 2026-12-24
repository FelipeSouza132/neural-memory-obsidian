import { getAllTags, normalizePath, TFile, type App, type CachedMetadata, type FileSystemAdapter } from 'obsidian';
import { fold, hash32, termVector } from './text';
import type { NoteRecord } from './relations';

/** Propriedades que não dizem nada sobre o assunto da nota (datas, aparência, metadados do Obsidian). */
const IGNORED_PROPS = new Set([
  'tags', 'tag', 'aliases', 'alias', 'cssclasses', 'cssclass', 'publish', 'position',
  'criada', 'atualizada', 'created', 'updated', 'modified', 'date', 'data', 'fontes',
]);

/** 2: palavras em qualquer alfabeto */
const CACHE_VERSION = 2;
/** quanto a indexação pode segurar a janela antes de devolver a vez (ms) */
const SLICE = 10;
const breathe = () => new Promise<void>((r) => window.setTimeout(r, 0));

interface CacheFile {
  version: number;
  /** identifica o cofre: cache copiado de outro cofre é descartado */
  fingerprint: number;
  savedAt: number;
  records: NoteRecord[];
}

export interface SyncReport {
  added: string[];
  changed: string[];
  removed: string[];
  reused: number;
  ms: number;
}

/**
 * Índice incremental do cofre. Lê notas e metadados; **nunca escreve em nota alguma**.
 * A única escrita é o próprio cache, dentro da pasta do plugin (`assertOwnPath`).
 */
export class VaultIndex {
  readonly records = new Map<string, NoteRecord>();
  private readonly cachePath: string;
  private readonly fingerprint: number;

  constructor(
    private app: App,
    private pluginDir: string,
    private excluded: () => string[],
  ) {
    this.cachePath = normalizePath(`${pluginDir}/cache.json`);
    const adapter = app.vault.adapter as FileSystemAdapter;
    const base = typeof adapter.getBasePath === 'function' ? adapter.getBasePath() : '';
    this.fingerprint = hash32(`${app.vault.getName()}|${base}`);
  }

  /** Nota entra no grafo? Só Markdown, fora das pastas excluídas e dos "arquivos excluídos" do Obsidian. */
  includes(file: TFile | null | undefined): boolean {
    if (!file || file.extension !== 'md') return false;
    const p = file.path.toLowerCase();
    for (const raw of this.excluded()) {
      const ex = normalizePath(raw).toLowerCase();
      if (ex && (p === ex || p.startsWith(ex.endsWith('/') ? ex : ex + '/'))) return false;
    }
    const mc = this.app.metadataCache as unknown as { isUserIgnored?: (path: string) => boolean };
    if (typeof mc.isUserIgnored === 'function' && mc.isUserIgnored(file.path)) return false;
    return true;
  }

  files(): TFile[] {
    return this.app.vault.getMarkdownFiles().filter((f) => this.includes(f));
  }

  // ───────────── cache persistente ─────────────

  private assertOwnPath(path: string) {
    // defesa em profundidade: nada fora da pasta do plugin é escrito
    if (path !== this.cachePath || !path.startsWith(normalizePath(this.pluginDir) + '/')) throw new Error(`Neural Memory: escrita recusada fora da pasta do plugin (${path})`);
  }

  async loadCache(): Promise<'ok' | 'none' | 'other-vault' | 'invalid'> {
    const a = this.app.vault.adapter;
    if (!(await a.exists(this.cachePath))) return 'none';
    try {
      const data = JSON.parse(await a.read(this.cachePath)) as CacheFile;
      if (data.version !== CACHE_VERSION) return 'invalid';
      if (data.fingerprint !== this.fingerprint) return 'other-vault';
      this.records.clear();
      for (const r of data.records) this.records.set(r.path, r);
      return 'ok';
    } catch {
      return 'invalid';
    }
  }

  async saveCache(): Promise<void> {
    this.assertOwnPath(this.cachePath);
    const data: CacheFile = { version: CACHE_VERSION, fingerprint: this.fingerprint, savedAt: Date.now(), records: [...this.records.values()] };
    await this.app.vault.adapter.write(this.cachePath, JSON.stringify(data));
  }

  // ───────────── indexação ─────────────

  /** Confere o cofre contra o cache: só relê o que mudou (mtime ou tamanho). */
  async syncAll(): Promise<SyncReport> {
    const t0 = performance.now();
    const rep: SyncReport = { added: [], changed: [], removed: [], reused: 0, ms: 0 };
    const live = new Set<string>();
    let slice = performance.now();
    for (const f of this.files()) {
      live.add(f.path);
      const r = this.records.get(f.path);
      if (r && r.mtime === f.stat.mtime && r.size === f.stat.size) {
        rep.reused++;
        continue;
      }
      try {
        await this.indexFile(f);
        (r ? rep.changed : rep.added).push(f.path);
        if (performance.now() - slice > SLICE) {
          await breathe();
          slice = performance.now();
        }
      } catch (e) {
        // um arquivo ilegível (ex.: OneDrive ainda baixando) não derruba a indexação; tenta de novo na próxima mudança
        console.warn(`[Neural Memory] não consegui ler ${f.path}`, e);
      }
    }
    for (const p of [...this.records.keys()]) {
      // confere de novo: uma nota criada durante a varredura não é apagada
      if (!live.has(p) && !this.includes(this.app.vault.getAbstractFileByPath(p) as TFile | null)) {
        this.records.delete(p);
        rep.removed.push(p);
      }
    }
    this.refreshLinks();
    rep.ms = performance.now() - t0;
    return rep;
  }

  async indexFile(file: TFile): Promise<NoteRecord | null> {
    if (!this.includes(file)) {
      this.records.delete(file.path);
      return null;
    }
    const md = await this.app.vault.cachedRead(file);
    const cache = this.app.metadataCache.getFileCache(file);
    const { terms, words } = termVector(md, file.basename);
    const rec: NoteRecord = {
      path: file.path,
      title: file.basename,
      folder: folderOf(file),
      // sem metadados ainda (cofre abrindo): fica marcada para reler na próxima conferência
      mtime: cache ? file.stat.mtime : -1,
      size: file.stat.size,
      tags: tagsOf(cache),
      props: propsOf(cache),
      links: this.linksOf(file.path),
      terms,
      words,
    };
    this.records.set(file.path, rec);
    return rec;
  }

  remove(path: string): boolean {
    return this.records.delete(path);
  }

  rename(oldPath: string, file: TFile) {
    const r = this.records.get(oldPath);
    this.records.delete(oldPath);
    if (r && this.includes(file)) {
      r.path = file.path;
      r.title = file.basename;
      r.folder = folderOf(file);
      this.records.set(file.path, r);
    }
    // os links são atualizados uma vez só, no fim da rodada (flush) ou no "resolved"
  }

  /** Links explícitos já resolvidos pelo Obsidian (inclui os das propriedades, como `fontes: [[x]]`). */
  private linksOf(path: string): string[] {
    const out = this.app.metadataCache.resolvedLinks[path] ?? {};
    return Object.keys(out).filter((p) => p !== path && p.endsWith('.md'));
  }

  /** Os links de todas as notas vêm do metadataCache em memória, que o Obsidian mantém em dia após renomear. Diz se algo mudou. */
  refreshLinks(): boolean {
    const rl = this.app.metadataCache.resolvedLinks;
    if (!rl || Object.keys(rl).length === 0) return false; // ainda não resolvido: fica o que veio do cache
    let changed = false;
    for (const r of this.records.values()) {
      const links = this.linksOf(r.path).filter((p) => this.records.has(p));
      if (links.length !== r.links.length || links.some((p, i) => p !== r.links[i])) changed = true;
      r.links = links;
    }
    return changed;
  }
}

function tagsOf(cache: CachedMetadata | null): string[] {
  if (!cache) return [];
  const tags = getAllTags(cache) ?? [];
  return [...new Set(tags.map((t) => t.replace(/^#/, '').toLowerCase()))];
}

function propsOf(cache: CachedMetadata | null): string[] {
  const fm = cache?.frontmatter;
  if (!fm) return [];
  const out = new Set<string>();
  for (const [k, v] of Object.entries(fm)) {
    const key = fold(k);
    if (IGNORED_PROPS.has(key)) continue;
    const vals = Array.isArray(v) ? v : [v];
    for (const x of vals) {
      if (x === null || x === undefined || typeof x === 'object') continue;
      const s = fold(String(x)).trim();
      if (!s || s.length > 80 || /^\[\[/.test(s) || /^\d{4}-\d{2}-\d{2}/.test(s)) continue;
      out.add(`${key}=${hash32(s).toString(36)}`);
    }
  }
  return [...out];
}

function folderOf(file: TFile): string {
  const p = file.parent?.path ?? '';
  return p === '/' ? '' : p;
}
