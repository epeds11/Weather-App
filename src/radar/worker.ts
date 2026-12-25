import { assemble, assembleObserved } from './decode';
import type { TypeSource } from './observed';

export interface Job { id: number; tiles: (Blob | null)[]; nx: number; ny: number; typed: boolean; source: TypeSource | null }
export interface Done { id: number; data?: Uint8Array; error?: string }

self.onmessage = async (e: MessageEvent<Job>) => {
  const { id, tiles, nx, ny, typed, source } = e.data;
  const post = (m: Done, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
  try {
    const data = await (source ? assembleObserved(tiles, nx, ny, source) : assemble(tiles, nx, ny, typed));
    post({ id, data }, [data.buffer as ArrayBuffer]);
  } catch (err) {
    post({ id, error: String(err) });
  }
};
