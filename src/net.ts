class HttpError extends Error {
  constructor(public status: number, url: string) { super(`HTTP ${status} from ${new URL(url).host}`); }
}
/** Iowa State University's weather archive, the source of all radar pictures and past weather. */
export const IEM = 'https://mesonet.agron.iastate.edu';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Ask { timeout?: number; cache?: RequestCache; tries?: number; headers?: Record<string, string> }
/** True when the server answered that there is no such file. */
export const isMissing = (e: unknown): boolean => e instanceof HttpError && (e.status === 404 || e.status === 403);

/** GET with a timeout. Server errors and dropped connections are retried twice unless told otherwise. */
async function ask<T>(url: string, opts: Ask, read: (r: Response) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeout ?? 15_000);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: opts.cache, headers: opts.headers });
      if (!r.ok) throw new HttpError(r.status, url);
      return await read(r);
    } catch (e) {
      const permanent = e instanceof HttpError && e.status < 500 && e.status !== 429;
      if (permanent || attempt >= (opts.tries ?? 3) - 1 || !navigator.onLine) throw e;
      await sleep(700 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
}

/** JSON, or plain text when asked. */
export const getJson = <T>(url: string, opts: Ask & { text?: boolean } = {}): Promise<T> => ask(url, opts, async (r) => (opts.text ? await r.text() : await r.json()) as T);
/** Part of a file, from one byte up to but not including another. */
export const getBytes = (url: string, from: number, to: number): Promise<Uint8Array> =>
  ask(url, { headers: { Range: `bytes=${from}-${to - 1}` }, timeout: 20_000 }, async (r) => {
    const all = new Uint8Array(await r.arrayBuffer());
    return r.status === 206 ? all : all.subarray(from, to); // a server may send the whole file instead
  });
