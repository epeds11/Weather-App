import { tilesAllowed } from '../gate';
import { askAnew, reach } from '../net';
import { HOUR, MIN } from '../time';
import { LEAD, steer, type Flow } from './ahead';
import type { Lead, Scanned } from './decode';
import { decode, motionBetween } from './decoder';
import type { Image } from './layer';
import type { TypeSource } from './observed';
import { expectedRun, findRun } from './run';
import { around, backupUrl, buildTimeline, fcstPicture, fcstUrl, floorTo, gridKey, loadOrder, noaaUrl, obsUrl, tilesOf, type Frame, type Grid, type Tile, type Timeline } from './timeline';

const SILENT = 7000; // when the radar server has sent nothing for this long, NOAA's is asked as well
const BACKUP_AHEAD = 2 * HOUR; // without the model, the newest radar can be moved ahead about this far
const MAX_REQUESTS = 12; // the server happily takes twice as many, and older connections let the browser send only 6 of them
const MAX_TILES = 1600; // compressed tiles kept in memory, roughly 10 MB
const MAX_IMAGES = 18; // decoded frames kept, about 1 MB each on a phone

class Missing extends Error {}
/** source is null for forecasts, and for observed frames whose precipitation type is unavailable. */
interface Loaded { blobs: (Blob | null)[]; noaa?: boolean; source: TypeSource | null; /** Set when a forecast had to come from an older run than the others. */ older?: boolean }

/** Downloads radar tiles for every frame and hands out decoded images for the few around the playhead. */
export class RadarLoader {
  timeline: Timeline = buildTimeline(Date.now());
  run: number | null = null;
  grid: Grid | null = null;
  /** Set when the radar server cannot be reached at all. */
  offline = false;
  /** Set when the usual radar server is down and NOAA's is used instead, which covers less time. */
  backup = false;
  /** True once every frame of the timeline has been tried. */
  settled = false;
  onChange: () => void = () => {};
  /** Lets the owner protect images that are on screen from being freed. */
  inUse: () => (Image | null)[] = () => [];
  free: (img: Image) => void = () => {};

  private tiles = new Map<string, Blob>();
  private ready = new Map<number, Loaded>();
  private modelTypes = new Map<number, Promise<(Blob | null)[] | null>>();
  private missing = new Set<number>();
  private images = new Map<string, Image>();
  private pending = new Map<string, Promise<Image | null>>();
  private ctl = new AbortController();
  private active = 0;
  private queue: (() => void)[] = [];
  private seq = 0;
  private gen = 0;
  /** Off when the server stops giving whole pictures, and tiles are used instead. */
  private pictures = true;
  private onlyNow = true;
  private at = this.timeline.latest;

  /** A lone picture from an older run is left out, because storms would hop to where that run had them and back. */
  readyFrames(): Frame[] {
    const same = (t: number): boolean => this.ready.get(t)?.older === false;
    return this.timeline.frames.filter(({ t }) => { const r = this.ready.get(t); return r && !(r.older && same(t - 15 * MIN) && same(t + 15 * MIN)); });
  }
  /** True when the radar picture nearest t loaded but nothing could say what kind of precipitation it was. */
  typeUnknown(t: number): boolean {
    const seen = this.readyFrames().filter((f) => f.kind === 'obs');
    if (!seen.length) return false;
    return !this.ready.get(seen.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)).t)!.source;
  }
  isMissing(f: Frame): boolean { return this.missing.has(f.t); }

  /** Finds the newest finished model run and loads what is new. The time comes from the server, so any publishing delay is allowed for. */
  async refresh(): Promise<void> {
    const n = ++this.asks;
    const { run, late } = await findRun();
    if (n !== this.asks) return;
    // Without an answer, start on the run that should be there. Frames fall back to older runs if it is not.
    if (run === null) void late.then((r) => { if (r && r !== this.run && n === this.asks) void this.renew(r); });
    await this.renew(run ?? Math.max(this.run ?? 0, expectedRun(Date.now())));
  }
  private asks = 0;
  private async renew(run: number): Promise<void> {
    const prev = this.run;
    this.run = run;
    this.timeline = buildTimeline(Date.now());
    const keep = new Set(this.timeline.frames.map((f) => f.t));
    const kinds = new Map(this.timeline.frames.map((f) => [f.t, f.kind]));
    for (const t of [...this.ready.keys()]) {
      // A time that was forecast and is now observed needs its real radar picture.
      if (!keep.has(t) || this.kind.get(t) !== kinds.get(t) || (kinds.get(t) === 'fcst' && prev !== this.run)) this.forget(t);
      else if (kinds.get(t) === 'obs' && !this.ready.get(t)!.source) this.forget(t); // the type may be available by now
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
    this.modelTypes.clear();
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

  private async start(): Promise<void> {
    if (!this.grid || this.run === null) return;
    this.ctl.abort();
    this.ctl = new AbortController();
    for (const go of this.queue.splice(0)) go(); // waiting downloads wake up, see the abort and stop
    const { signal } = this.ctl;
    const gen = ++this.gen;
    const grid = this.grid;
    const tl = this.timeline;
    this.offline = this.backup = false;
    this.heard = this.spared = 0;
    this.usual = new AbortController();
    this.settled = false;
    this.onChange();
    let list = this.onlyNow ? tl.frames.filter((f) => f.kind === 'obs' && tl.latest - f.t <= HOUR).reverse() : loadOrder(tl.frames, tl.latest, this.at);
    list = list.filter((f) => !this.ready.has(f.t) || this.ready.get(f.t)!.noaa); // what came from the backup is asked for again
    if (this.onlyNow && this.ready.has(tl.latest)) list = [];
    const extra = list.filter((f) => f.extra);
    list = list.filter((f) => !f.extra);
    let errors = 0;
    const enough = this.onlyNow ? 4 : MAX_REQUESTS + 2; // one hiccup can fail everything under way at once
    let next = 0;
    let newest = (): void => {};
    const seen = new Promise<void>((r) => { newest = r; });
    if (!list.some((f) => f.t === tl.latest)) newest();
    // Downloads wait in one line, so frames still arrive in order while the line never runs empty.
    const lane = async (): Promise<void> => {
      while (next < list.length && gen === this.gen && errors < enough) {
        const f = list[next++]!;
        try {
          const got = await this.fetchFrame(f, grid, signal);
          if (gen !== this.gen) return;
          const had = this.ready.has(f.t);
          if (!had || !got.noaa) { if (had) this.forget(f.t); this.ready.set(f.t, got); }
          this.kind.set(f.t, f.kind);
          errors = 0;
          if (this.onlyNow) next = list.length;
        } catch (e) {
          if (gen !== this.gen) return;
          if (e instanceof Missing) this.missing.add(f.t);
          else errors++;
        }
        if (f.t === tl.latest) newest();
        this.onChange();
      }
    };
    const first = lane();
    this.lead = this.onlyNow ? null : seen.then(() => this.findLead(grid, tl.latest, signal)).catch(() => null);
    await Promise.all([first, ...Array.from({ length: this.onlyNow ? 0 : MAX_REQUESTS - 1 }, lane)]);
    if (this.backup && !this.onlyNow && gen === this.gen) {
      // The usual server went quiet along the way. What the backup can give is asked for again.
      const all = list;
      list = all.filter((f) => !this.ready.has(f.t) && this.reachable(f)); next = errors = 0;
      await Promise.all(Array.from({ length: MAX_REQUESTS }, lane));
      list = all;
    }
    newest(); // if loading gave up before that frame's turn
    if (gen !== this.gen) return;
    this.settled = !this.onlyNow;
    if (this.backup) for (const f of list) if (!this.ready.has(f.t)) this.missing.add(f.t);
    this.offline = (errors >= enough && !this.backup) || (this.ready.size === 0 && list.length > 0);
    this.trim();
    this.onChange();
    if (this.onlyNow || this.offline) return;
    // The pictures in between come last. If they fail, the others still play.
    list = this.backup ? extra.filter((f) => this.reachable(f)) : extra; next = errors = 0;
    await Promise.all(Array.from({ length: MAX_REQUESTS - 2 }, lane));
    if (gen === this.gen) this.trim();
  }

  private async fetchFrame(f: Frame, grid: Grid, signal: AbortSignal): Promise<Loaded> {
    if (this.backup && !this.reachable(f)) throw new Missing();
    if (f.kind === 'fcst') return this.backup ? { blobs: [null], noaa: true, source: null } : { ...(await this.fetchModel(f.t, this.run!, grid, signal)), source: null };
    const [scan, source] = await Promise.all([this.fetchScan(f.t, grid, signal), this.fetchTypes(f.t, grid, signal)]);
    return { blobs: scan.tiles, noaa: scan.noaa, source };
  }
  /** Without the usual server there are two hours of radar, and that radar moved ahead two hours. */
  private reachable(f: Frame): boolean { return f.kind === 'obs' ? !!backupUrl(f.t, Date.now(), this.grid!) : f.t - this.timeline.latest <= BACKUP_AHEAD; }

  /** One radar scan. If the usual server fails or takes too long, the same picture comes from NOAA. */
  private async fetchScan(t: number, grid: Grid, signal: AbortSignal): Promise<Scanned> {
    const other = backupUrl(t, Date.now(), grid);
    const spare = async (): Promise<Scanned> => ({ tiles: [await this.fetchTile(other!, signal, true)], noaa: true });
    if (this.backup && other) return spare();
    const own = new AbortController(), stop = (): void => own.abort();
    signal.addEventListener('abort', stop);
    try {
      const usual = Promise.all(tilesOf(grid).map((k) => this.fetchTile(obsUrl(t, k), own.signal))).then((tiles): Scanned => ({ tiles, noaa: false }));
      if (!other) return await usual;
      const asked = Date.now();
      let timer = 0;
      const quiet = new Promise<void>((r) => { timer = window.setInterval(() => { if (Date.now() - Math.max(asked, this.heard) > SILENT) r(); }, 500); });
      const failed = usual.then(() => new Promise<never>(() => {}), () => undefined);
      const second = Promise.race([quiet, failed]).then(() => { signal.throwIfAborted(); return spare(); });
      const first = await Promise.any([usual, second]).finally(() => clearInterval(timer)).catch(() => { signal.throwIfAborted(); throw new Error('no radar'); });
      // One missing scan can be a hiccup. Two, with nothing else coming in either, mean the server is down.
      if (!first.noaa) this.spared = 0;
      else if (!signal.aborted && ++this.spared >= 2 && Date.now() - this.heard > SILENT) { this.backup = true; this.usual.abort(); }
      return first;
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
    }
  }
  /** Scans in a row that NOAA had to provide. */
  private spared = 0;
  /** When the usual server last sent anything. */
  private heard = 0;
  /** Stops everything still waiting for the usual server. */
  private usual = new AbortController();

  /** The newest radar and how it is moving. The first forecast frames start from it. */
  private lead: Promise<Lead | null> | null = null;
  private async findLead(grid: Grid, latest: number, signal: AbortSignal): Promise<Lead | null> {
    const t = Math.max(...[...this.ready.keys()].filter((k) => this.kind.get(k) === 'obs' && k <= latest));
    if (!(latest - t <= 20 * MIN)) return null;
    const { blobs, noaa = false, source } = this.ready.get(t)!;
    const area = around(grid), before = floorTo(t - 25 * MIN, 15 * MIN); // the time of a frame, so often here already
    const scan = (at: number): Promise<Scanned> => this.fetchScan(at, area, signal);
    const [wide, old] = await Promise.all([scan(t), scan(before)]);
    return { key: `${t}@${gridKey(grid)}`, t, grid, now: { tiles: blobs, noaa }, source, around: area, wide, before: old, gap: (t - before) / MIN };
  }

  /** One forecast frame. Older runs fill gaps in the newest. */
  private async fetchModel(t: number, run: number, grid: Grid, signal: AbortSignal): Promise<{ blobs: (Blob | null)[]; older: boolean }> {
    const whole = this.pictures ? fcstPicture(t, run, grid) : null;
    if (whole) {
      try { return { blobs: [await this.fetchTile(whole, signal)], older: false }; } catch { signal.throwIfAborted(); }
    }
    const newest = (k: Tile): string | null => fcstUrl(t, run, k);
    const { blobs, from } = await this.fetchSet([newest, ...[1, 2, 3].map((n) => (k: Tile) => fcstUrl(t, run - n * HOUR, k))], grid, signal);
    // The newest run was there after all, so it is the picture service that is not answering.
    if (whole && !from) this.pictures = false;
    return { blobs, older: from > 0 };
  }

  /** Finds out what was falling at a past time. Null when neither source answers, and the frame then shows strength only. */
  private async fetchTypes(t: number, grid: Grid, signal: AbortSignal): Promise<TypeSource | null> {
    const slot = Math.round(t / (15 * MIN)) * 15 * MIN;
    let model = this.modelTypes.get(slot);
    if (!model) {
      const run = Math.min(this.run!, floorTo(slot, HOUR) - HOUR);
      model = this.fetchModel(slot, run, grid, signal).then((m) => m.blobs).catch(() => { this.modelTypes.delete(slot); return null; });
      this.modelTypes.set(slot, model);
    }
    const { url, old } = noaaUrl(t, Date.now(), grid);
    const [m, noaa] = await Promise.all([model, this.fetchTile(url, signal, true).catch(() => null)]);
    signal.throwIfAborted();
    return m || noaa ? { noaa, model: m, old, z: grid.z, key: `${noaa ? url : ''}|${m ? slot : ''}|${gridKey(grid)}` } : null;
  }

  /** Downloads one complete set of tiles from the first address that has it, and says which one that was. */
  private async fetchSet(urls: ((k: Tile) => string | null)[], grid: Grid, signal: AbortSignal): Promise<{ blobs: (Blob | null)[]; from: number }> {
    const tiles = tilesOf(grid);
    const mid = Math.floor(tiles.length / 2);
    for (const [from, url] of urls.entries()) {
      const probe = url(tiles[mid]!);
      if (!probe) continue;
      try {
        // One tile first: if the whole frame is missing, that costs one request instead of a dozen.
        const first = await this.fetchTile(probe, signal);
        return { blobs: await Promise.all(tiles.map((k, i) => (i === mid ? first : this.fetchTile(url(k)!, signal)))), from };
      } catch (e) {
        if (!(e instanceof Missing)) throw e;
      }
    }
    throw new Missing();
  }

  /** NOAA is a different server, so its pictures do not wait behind Iowa State's tiles. */
  private async fetchTile(url: string, signal: AbortSignal, elsewhere = false): Promise<Blob> {
    const hit = this.tiles.get(url);
    if (hit) { this.tiles.delete(url); this.tiles.set(url, hit); return hit; }
    const stop = this.usual.signal;
    if (!elsewhere) {
      if (this.active >= MAX_REQUESTS) await new Promise<void>((r) => this.queue.push(r));
      this.active++;
    }
    try {
      if (!elsewhere) await tilesAllowed();
      signal.throwIfAborted();
      if (!elsewhere) stop.throwIfAborted();
      const opts = { signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(20_000), ...(elsewhere ? [] : [stop])]) : signal };
      let r: Response;
      try { r = await reach(url, opts); } catch (e) {
        if (signal.aborted || (!elsewhere && stop.aborted) || !navigator.onLine) throw e;
        await new Promise((ok) => setTimeout(ok, 600)); // one dropped tile should not cost the whole frame
        r = await reach(url, opts);
      }
      if (!r.ok) r = await (elsewhere ? fetch(url, { ...opts, cache: 'reload' }) : reach(askAnew(url), opts));
      if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) throw new Missing();
      const b = await r.blob();
      if (!elsewhere) this.heard = Date.now();
      this.tiles.set(url, b);
      return b;
    } finally {
      if (!elsewhere) {
        this.active--;
        this.queue.shift()?.();
      }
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
  /** Forecast frames that start from the newest radar are made again when there is newer radar. */
  private led(f: Frame): boolean { return f.kind === 'fcst' && f.t - this.timeline.latest < LEAD; }
  private key(f: Frame): string { return `${f.t}@${this.grid ? gridKey(this.grid) : ''}${this.led(f) ? `+${this.timeline.latest}` : ''}`; }

  image(f: Frame): Promise<Image | null> {
    const have = this.peek(f);
    if (have) return Promise.resolve(have);
    const k = this.key(f);
    let p = this.pending.get(k);
    if (!p) this.pending.set(k, (p = this.decode(f, k).finally(() => this.pending.delete(k))));
    return p;
  }
  private names = new WeakMap<Image, { name: string; t: number }>();
  private moves = new WeakMap<Image, { to: Image; part: number; flow: Flow | null | undefined }>();
  /** How everything moved from one picture to the next. Undefined while that is being worked out, null when it cannot be. */
  between(a: Image, b: Image): Flow | null | undefined {
    const A = this.names.get(a), B = this.names.get(b);
    if (!A || !B || B.t - A.t > (this.lead && B.t - this.timeline.latest < LEAD ? 60 : 30) * MIN || gridKey(a.grid) !== gridKey(b.grid)) return null; // too far apart to follow
    const had = this.moves.get(a), part = this.lead ? steer(((A.t + B.t) / 2 - this.timeline.latest) / MIN) : 0;
    if (had?.to === b && had.part === part) return had.flow;
    // When only the time of "now" has changed, the earlier answer does until the new one is in.
    const move: { to: Image; part: number; flow: Flow | null | undefined } = { to: b, part, flow: had?.to === b ? had.flow : undefined };
    this.moves.set(a, move);
    void this.follow(A, B, part, gridKey(a.grid)).then((f) => { move.flow = f; this.onChange(); });
    return move.flow;
  }
  private async follow(A: { name: string; t: number }, B: { name: string; t: number }, part: number, view: string): Promise<Flow | null> {
    const lead = part > 0 ? await this.lead : null, by = lead && gridKey(lead.grid) === view ? lead : null;
    // Over one step storms hardly move, so their direction comes from a longer one when that picture is at hand.
    const gap = A.t < this.timeline.latest ? 15 : 30, far = B.t - gap * MIN;
    return motionBetween({ a: A.name, b: B.name, minutes: (B.t - A.t) / MIN, far: far < A.t ? { name: A.name.replace(String(A.t), String(far)), minutes: gap } : undefined, steer: by ? { by, part } : undefined });
  }
  private async decode(f: Frame, k: string): Promise<Image | null> {
    const got = this.ready.get(f.t);
    const grid = this.grid;
    if (!got || !grid) return null;
    const typed = !!got.source || f.kind === 'fcst';
    try {
      let from: Lead | null = null;
      if (this.led(f)) for (let wait = null; wait !== this.lead;) from = await (wait = this.lead); // loading may have started over meanwhile
      if (got.noaa && f.kind === 'fcst' && !from) throw new Missing(); // an empty picture would read as a dry forecast
      const data = await decode(got.blobs, grid.nx, grid.ny, typed, { noaa: got.noaa, source: got.source, lead: from && { from, minutes: (f.t - from.t) / MIN }, name: k, z: grid.z });
      if (this.ready.get(f.t) !== got) return null; // replaced while decoding
      const img: Image = { grid, typed, data, tex: null };
      this.names.set(img, { name: k, t: f.t });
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
      if (this.ready.get(f.t) === got) { this.ready.delete(f.t); this.missing.add(f.t); this.onChange(); }
      return null;
    }
  }
  /** Drops decoded images after the graphics context is lost. */
  resetImages(): void { this.images.clear(); }
}
