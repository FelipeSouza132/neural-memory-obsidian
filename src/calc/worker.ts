// Corpo do worker: embutido como texto no main.js pelo build (o Obsidian distribui um arquivo só).
import { runJob, type Jobs } from './jobs';

interface Request { id: number; kind: keyof Jobs; arg: Jobs[keyof Jobs]['arg'] }

const port = self as unknown as { onmessage: ((e: MessageEvent<Request>) => void) | null; postMessage(m: unknown, transfer?: Transferable[]): void };

port.onmessage = ({ data: { id, kind, arg } }) => {
  try {
    const { result, transfer } = runJob(kind, arg);
    port.postMessage({ id, result }, transfer);
  } catch (e) {
    port.postMessage({ id, error: e instanceof Error ? e.stack ?? e.message : String(e) });
  }
};
