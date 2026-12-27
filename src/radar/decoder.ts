import type { Flow } from './ahead';
import { between, run, type Task } from './decode';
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

function ask(job: Job extends infer J ? (J extends Job ? Omit<J, 'id'> : never) : never): Promise<Done> {
  worker ??= start();
  const id = ++seq;
  return new Promise((res) => { jobs.set(id, res); worker!.postMessage({ id, ...job }); });
}
const here = typeof OffscreenCanvas === 'undefined';

/** Turns downloaded tiles into radar values off the main thread, or on it for phones whose workers cannot draw. */
export async function decode(tiles: Task['tiles'], nx: number, ny: number, typed: boolean, more: Omit<Task, 'tiles' | 'nx' | 'ny' | 'typed'> = {}): Promise<Uint8Array> {
  const task: Task = { tiles, nx, ny, typed, ...more };
  if (here) return run(task);
  const d = await ask({ task });
  if (!d.data) throw new Error(d.error);
  return d.data;
}
/** How things moved between two pictures decoded under these names. */
export async function motionBetween(a: string, b: string, minutes: number, quarter?: string): Promise<Flow | null> {
  return here ? between(a, b, minutes, quarter) : (await ask({ pair: [a, b, minutes, quarter] })).flow ?? null;
}
