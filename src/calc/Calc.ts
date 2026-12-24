import source from 'worker:./worker.ts';
import type { Jobs } from './jobs';

interface Reply { id: number; result?: unknown; error?: string }

/**
 * Cálculo pesado (relações entre notas, layout e curvas) numa thread separada, para a janela do Obsidian nunca
 * travar. O worker nasce no primeiro pedido e some quando a rede é fechada. Se a página recusar workers,
 * o mesmo código roda aqui mesmo.
 */
export class Calc {
  private worker: Worker | null = null;
  private refused = false;
  private seq = 0;
  private waiting = new Map<number, { done: (r: unknown) => void; fail: (e: Error) => void }>();

  async run<K extends keyof Jobs>(kind: K, arg: Jobs[K]['arg']): Promise<Jobs[K]['result']> {
    const w = this.refused ? null : this.open();
    if (w) {
      const id = ++this.seq;
      try {
        return (await new Promise<unknown>((done, fail) => {
          this.waiting.set(id, { done, fail });
          w.postMessage({ id, kind, arg });
        })) as Jobs[K]['result'];
      } catch (e) {
        if (!this.refused) throw e; // o cálculo falhou de verdade; só a recusa do worker tem plano B
      }
    }
    return (await import('./jobs')).runJob(kind, arg).result;
  }

  close() {
    this.worker?.terminate();
    this.worker = null;
    for (const { fail } of this.waiting.values()) fail(new CalcClosed());
    this.waiting.clear();
  }

  private open(): Worker | null {
    if (this.worker) return this.worker;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
      const w = new Worker(url);
      w.onmessage = ({ data }: MessageEvent<Reply>) => {
        const q = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if (data.error !== undefined) q?.fail(new Error(data.error));
        else q?.done(data.result);
      };
      // erro do próprio worker (política de segurança, por exemplo): os pedidos pendentes refazem o cálculo aqui
      w.onerror = () => {
        this.refused = true;
        this.close();
      };
      this.worker = w;
    } catch {
      this.refused = true;
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    return this.worker;
  }
}

/** A rede foi fechada no meio do cálculo: não é erro. */
export class CalcClosed extends Error {}
