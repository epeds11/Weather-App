import { assemble, assembleObserved } from './decode';
import type { TypeSource } from './observed';
import type { Done, Job } from './worker';
import DecodeWorker from './worker?worker';

let worker: Worker | null = null;
let seq = 0;
const jobs = new Map<number, (d: Done) => void>();

function start(): Worker {
  const w = new DecodeWorker();
  w.onmessage = (e: MessageEvent<Done>) => { jobs.get(e.data.id)?.(e.data); jobs.delete(e.data.id); };
  // If the worker itself breaks, fail what is waiting instead of leaving it hanging. The next picture starts a new one.
  w.onerror = () => {
    w.terminate();
    worker = null;
    const waiting = [...jobs];
    jobs.clear();
    for (const [id, done] of waiting) done({ id, error: 'the decoder stopped' });
  };
  return w;
}

/** Turns downloaded tiles into radar values off the main thread, or on it for phones whose workers cannot draw. */
export function decode(tiles: (Blob | null)[], nx: number, ny: number, typed: boolean, source: TypeSource | null = null): Promise<Uint8Array> {
  if (typeof OffscreenCanvas === 'undefined') return source ? assembleObserved(tiles, nx, ny, source) : assemble(tiles, nx, ny, typed);
  worker ??= start();
  const id = ++seq;
  return new Promise((res, rej) => {
    jobs.set(id, (d) => (d.data ? res(d.data) : rej(new Error(d.error))));
    worker!.postMessage({ id, tiles, nx, ny, typed, source } satisfies Job);
  });
}
