let held: Promise<unknown> | null = null;

/** Pauses radar downloads while something more urgent uses the same server, which limits how much one visitor may ask for at once. */
export function holdTiles(work: Promise<unknown>): void {
  const p = Promise.race([work.catch(() => undefined), new Promise((r) => setTimeout(r, 15_000))]);
  held = p;
  void p.then(() => { if (held === p) held = null; });
}
export async function tilesAllowed(): Promise<void> { while (held) await held; }

/** Runs at most n jobs at a time, in order. */
export function limiter(n: number): <T>(job: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  return async (job) => {
    if (active >= n) await new Promise<void>((r) => queue.push(r)); else active++;
    try { return await job(); } finally { const next = queue.shift(); if (next) next(); else active--; }
  };
}

/** Iowa State's data services turn away visitors who ask for more than a few things at once, so everything shares two places. */
export const turn = limiter(2);
/** Daily weather records are small and quick to look up, and that service takes several at once, so they get a line of their own. */
export const recordTurn = limiter(4);
