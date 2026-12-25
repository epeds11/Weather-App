class HttpError extends Error {
  constructor(public status: number, url: string) { super(`HTTP ${status} from ${new URL(url).host}`); }
}
/** Iowa State University's weather archive, the source of all radar pictures and past weather. */
export const IEM = 'https://mesonet.agron.iastate.edu';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** GET JSON (or plain text) with a timeout. Server errors and dropped connections are retried twice unless told otherwise. */
export async function getJson<T>(url: string, opts: { timeout?: number; cache?: RequestCache; tries?: number; text?: boolean } = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeout ?? 15_000);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: opts.cache });
      if (!r.ok) throw new HttpError(r.status, url);
      return (opts.text ? await r.text() : await r.json()) as T;
    } catch (e) {
      const permanent = e instanceof HttpError && e.status < 500 && e.status !== 429;
      if (permanent || attempt >= (opts.tries ?? 3) - 1 || !navigator.onLine) throw e;
      await sleep(700 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
}
