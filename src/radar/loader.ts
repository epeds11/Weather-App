import { tilesAllowed } from '../gate';
import { getJson } from '../net';
import { HOUR } from '../time';
import { assemble } from './decode';
import type { Image } from './layer';
import { RUN_URL, buildTimeline, fcstUrl, floorTo, gridKey, loadOrder, obsUrl, tilesOf, type Frame, type Grid, type Tile, type Timeline } from './timeline';
import type { Done, Job } from './worker';
import DecodeWorker from './worker?worker';

const MAX_REQUESTS = 6;
const MAX_TILES = 1600; // compressed tiles kept in memory, roughly 10 MB
const MAX_IMAGES = 14; // decoded frames kept, about 1 MB each on a phone

class Missing extends Error {}

/** Downloads radar tiles for every frame and hands out decoded images for the few around the playhead. */
export class RadarLoader {
  timeline: Timeline = buildTimeline(Date.now());
  run: number | null = null;
  grid: Grid | null = null;
  /** Set when the radar server cannot be reached at all. */
  offline = false;
  /** True once every frame of the timeline has been tried. */
  settled = false;
  onChange: () => void = () => {};
  /** Lets the owner protect images that are on screen from being freed. */
  inUse: () => (Image | null)[] = () => [];
  free: (img: Image) => void = () => {};

  private tiles = new Map<string, Blob>();
  private ready = new Map<number, (Blob | null)[]>();
  private missing = new Set<number>();
  private images = new Map<string, Image>();
  private pending = new Map<string, Promise<Image | null>>();
  private ctl = new AbortController();
  private active = 0;
  private queue: (() => void)[] = [];
  private worker: Worker | null = null;
  private jobs = new Map<number, (d: Done) => void>();
  private seq = 0;
  private gen = 0;
  private loading = false;
  private typed = false;
  private onlyNow = true;
  private at = this.timeline.latest;

  readyFrames(): Frame[] { return this.timeline.frames.filter((f) => this.ready.has(f.t)); }
  isMissing(f: Frame): boolean { return this.missing.has(f.t); }
  get progress(): number {
    const n = this.timeline.frames.length;
    return (this.ready.size + this.missing.size) / n;
  }

  /** Finds the newest finished model run. The time comes from the server, so any publishing delay is allowed for. */
  async refresh(): Promise<void> {
    const prev = this.run;
    try {
      const j = await getJson<{ model_init_utc: string }>(RUN_URL, { cache: 'no-cache' });
      const t = Date.parse(j.model_init_utc);
      if (Number.isFinite(t)) this.run = t;
    } catch {
      this.run ??= floorTo(Date.now(), HOUR) - 2 * HOUR; // a guess; frames fall back to older runs if it is wrong
    }
    this.timeline = buildTimeline(Date.now());
    const keep = new Set(this.timeline.frames.map((f) => f.t));
    const kinds = new Map(this.timeline.frames.map((f) => [f.t, f.kind]));
    for (const t of [...this.ready.keys()]) {
      // A time that was forecast and is now observed needs its real radar picture.
      if (!keep.has(t) || this.kind.get(t) !== kinds.get(t) || (kinds.get(t) === 'fcst' && prev !== this.run)) this.forget(t);
    }
    this.missing.clear(); // frames that were late may exist by now
    await this.start();
  }
  private kind = new Map<number, Frame['kind']>();
  private forget(t: number): void {
    this.ready.delete(t);
    for (const [k, img] of [...this.images]) {
      if (!k.startsWith(`${t}@`)) continue;
      this.images.delete(k);
      // Still on screen: park it under a dead key so the normal clean-up frees it later.
      if (this.inUse().includes(img)) this.images.set(`old:${++this.seq}`, img);
      else this.free(img);
    }
  }

  setView(grid: Grid): void {
    if (this.grid && gridKey(grid) === gridKey(this.grid)) return;
    this.grid = grid;
    this.ready.clear();
    this.missing.clear();
    void this.start();
  }
  /** The Today preview needs a single frame; the Radar tab needs them all. */
  setMode(onlyNow: boolean, at: number): void {
    this.at = at;
    if (onlyNow === this.onlyNow) return;
    this.onlyNow = onlyNow;
    void this.start();
  }

  /** Switches forecast frames between plain intensity and rain/snow/sleet/ice. Observed radar has no type to show. */
  setTyped(on: boolean): void {
    if (on === this.typed) return;
    this.typed = on;
    for (const f of this.timeline.frames) if (f.kind === 'fcst') { this.forget(f.t); this.missing.delete(f.t); }
    void this.start();
  }

  private async start(): Promise<void> {
    if (!this.grid || this.run === null) return;
    this.ctl.abort();
    this.ctl = new AbortController();
    for (const go of this.queue.splice(0)) go(); // waiting downloads wake up, see the abort and stop
    const { signal } = this.ctl;
    const gen = ++this.gen;
    const grid = this.grid;
    const tl = this.timeline;
    this.offline = false;
    this.loading = true;
    this.settled = false;
    this.onChange();
    let list = this.onlyNow ? tl.frames.filter((f) => f.kind === 'obs' && tl.latest - f.t <= HOUR).reverse() : loadOrder(tl.frames, tl.latest, this.at);
    list = list.filter((f) => !this.ready.has(f.t));
    if (this.onlyNow && this.ready.has(tl.latest)) list = [];
    let errors = 0;
    let next = 0;
    // Two frames at a time keeps the order meaningful while tiles still download in parallel.
    const lane = async (): Promise<void> => {
      while (next < list.length && gen === this.gen && errors < 4) {
        const f = list[next++]!;
        try {
          const blobs = await this.fetchFrame(f, grid, signal);
          if (gen !== this.gen) return;
          this.ready.set(f.t, blobs);
          this.kind.set(f.t, f.kind);
          errors = 0;
          if (this.onlyNow) next = list.length;
        } catch (e) {
          if (gen !== this.gen) return;
          if (e instanceof Missing) this.missing.add(f.t);
          else errors++;
        }
        this.onChange();
      }
    };
    await Promise.all(this.onlyNow ? [lane()] : [lane(), lane()]);
    if (gen !== this.gen) return;
    this.loading = false;
    this.settled = !this.onlyNow;
    this.offline = errors >= 4 || (this.ready.size === 0 && list.length > 0);
    this.trim();
    this.onChange();
  }
  get busy(): boolean { return this.loading; }

  private async fetchFrame(f: Frame, grid: Grid, signal: AbortSignal): Promise<(Blob | null)[]> {
    const run = this.run!;
    const typed = this.typed;
    const urls: ((k: Tile) => string | null)[] = f.kind === 'obs'
      ? [(k) => obsUrl(f.t, k)]
      : [0, 1, 2, 3].map((n) => (k: Tile) => fcstUrl(f.t, run - n * HOUR, k, typed)); // older runs fill gaps in the newest
    const tiles = tilesOf(grid);
    const mid = Math.floor(tiles.length / 2);
    for (const url of urls) {
      const probe = url(tiles[mid]!);
      if (!probe) continue;
      try {
        // One tile first: if the whole frame is missing, that costs one request instead of a dozen.
        const first = await this.fetchTile(probe, signal);
        return await Promise.all(tiles.map((k, i) => (i === mid ? first : this.fetchTile(url(k)!, signal))));
      } catch (e) {
        if (!(e instanceof Missing)) throw e;
      }
    }
    throw new Missing();
  }

  private async fetchTile(url: string, signal: AbortSignal): Promise<Blob> {
    const hit = this.tiles.get(url);
    if (hit) { this.tiles.delete(url); this.tiles.set(url, hit); return hit; }
    if (this.active >= MAX_REQUESTS) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      await tilesAllowed();
      signal.throwIfAborted();
      const opts = { signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : signal };
      let r: Response;
      try { r = await fetch(url, opts); } catch (e) {
        if (signal.aborted || !navigator.onLine) throw e;
        await new Promise((ok) => setTimeout(ok, 600)); // one dropped tile should not cost the whole frame
        r = await fetch(url, opts);
      }
      // The server marks even its "not ready" answers as good for 14 days, so ask past the browser's cache once.
      if (!r.ok) r = await fetch(url, { ...opts, cache: 'reload' });
      if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) throw new Missing();
      const b = await r.blob();
      this.tiles.set(url, b);
      return b;
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  private trim(): void {
    for (const k of this.tiles.keys()) { if (this.tiles.size <= MAX_TILES) break; this.tiles.delete(k); }
  }

  /** Decoded image for a loaded frame, straight away if it is in memory. */
  peek(f: Frame): Image | null {
    const k = this.key(f);
    const img = this.images.get(k);
    if (!img) return null;
    this.images.delete(k); this.images.set(k, img);
    return img;
  }
  private key(f: Frame): string { return `${f.t}@${this.grid ? gridKey(this.grid) : ''}`; }

  image(f: Frame): Promise<Image | null> {
    const have = this.peek(f);
    if (have) return Promise.resolve(have);
    const k = this.key(f);
    let p = this.pending.get(k);
    if (!p) this.pending.set(k, (p = this.decode(f, k).finally(() => this.pending.delete(k))));
    return p;
  }
  private async decode(f: Frame, k: string): Promise<Image | null> {
    const blobs = this.ready.get(f.t);
    const grid = this.grid;
    if (!blobs || !grid) return null;
    const typed = this.typed && f.kind === 'fcst';
    try {
      const data = await this.assemble(blobs, grid, typed);
      if (this.ready.get(f.t) !== blobs) return null; // replaced while decoding
      const img: Image = { grid, typed, data, tex: null };
      this.images.set(k, img);
      const used = this.inUse();
      for (const [ok, o] of this.images) {
        if (this.images.size <= MAX_IMAGES) break;
        if (o === img || used.includes(o)) continue;
        this.images.delete(ok);
        this.free(o);
      }
      return img;
    } catch {
      if (this.ready.get(f.t) === blobs) { this.ready.delete(f.t); this.missing.add(f.t); this.onChange(); }
      return null;
    }
  }
  /** Drops decoded images after the graphics context is lost. */
  resetImages(): void { this.images.clear(); }

  private assemble(tiles: (Blob | null)[], g: Grid, typed: boolean): Promise<Uint8Array> {
    if (typeof OffscreenCanvas === 'undefined') return assemble(tiles, g.nx, g.ny, typed);
    if (!this.worker) {
      this.worker = new DecodeWorker();
      this.worker.onmessage = (e: MessageEvent<Done>) => { this.jobs.get(e.data.id)?.(e.data); this.jobs.delete(e.data.id); };
    }
    const id = ++this.seq;
    return new Promise((res, rej) => {
      this.jobs.set(id, (d) => (d.data ? res(d.data) : rej(new Error(d.error))));
      this.worker!.postMessage({ id, tiles, nx: g.nx, ny: g.ny, typed } satisfies Job);
    });
  }
}
