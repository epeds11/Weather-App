import type { Flow } from './ahead';
import { between, run, type Task } from './decode';

export type Job = { id: number } & ({ task: Task } | { pair: Parameters<typeof between> });
export interface Done { id: number; data?: Uint8Array; flow?: Flow | null; error?: string }

self.onmessage = async (e: MessageEvent<Job>) => {
  const { id } = e.data;
  const post = (m: Done, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
  try {
    if ('pair' in e.data) return post({ id, flow: between(...e.data.pair) });
    const data = await run(e.data.task);
    post({ id, data }, [data.buffer as ArrayBuffer]);
  } catch (err) {
    post({ id, error: String(err) });
  }
};
