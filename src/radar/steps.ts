import type { City } from '../store';
import { HOUR, MIN } from '../time';
import { FUTURE, PAST, floorTo, gridKey, loadOrder, type Frame, type Grid, type Timeline } from './timeline';

/** Hourly steps over the same hours as the radar, plus one for right now. */
export function hourlyTimeline(now: number): Timeline {
  const latest = floorTo(now, 5 * MIN), start = now - PAST, end = now + FUTURE;
  const frames: Frame[] = [];
  for (let t = floorTo(start, HOUR) + HOUR; t <= end; t += HOUR) if (Math.abs(t - latest) >= 15 * MIN) frames.push({ t, kind: t < latest ? 'obs' : 'fcst' });
  frames.push({ t: latest, kind: 'obs' });
  frames.sort((a, b) => a.t - b.t);
  return { now, start, end, latest, frames };
}

/** Loads one map layer, an hour at a time, and hands the hours to the player. Each kind of layer says how to get one hour. */
export abstract class StepLoader<T> {
  timeline = hourlyTimeline(Date.now());
  grid: Grid | null = null;
  /** True once every hour has been tried. */
  settled = false;
  /** Set when nothing at all could be loaded. */
  offline = false;
  onChange: () => void = () => {};
  protected city: City | null = null;
  private got = new Map<number, { tag: string; value: T }>();
  private missing = new Set<number>();
  private ctl = new AbortController();

  /** Changes whenever an hour needs loading again: a new area, a newer forecast, or a newer reading. */
  protected abstract tag(f: Frame): string;
  protected abstract fetchHour(f: Frame, signal: AbortSignal, partial: (v: T) => void): Promise<T>;
  /** Anything needed before the hours are asked for. */
  protected prepare(): Promise<void> { return Promise.resolve(); }
  protected drop(_v: T): void {}
  /** Hours that are known not to exist here. */
  protected never(_f: Frame): boolean { return false; }

  readyFrames(): Frame[] { return this.timeline.frames.filter((f) => this.got.has(f.t)); }
  peek(f: Frame): T | null { return this.got.get(f.t)?.value ?? null; }
  image(f: Frame): Promise<T | null> { return Promise.resolve(this.peek(f)); }
  isMissing(f: Frame): boolean { return this.missing.has(f.t); }
  values(): T[] { return [...this.got.values()].map((x) => x.value); }
  get progress(): number { return (this.got.size + this.missing.size) / this.timeline.frames.length; }

  stop(): void { this.ctl.abort(); }
  private put(t: number, tag: string, value: T): void {
    const old = this.got.get(t);
    this.got.set(t, { tag, value });
    if (old && old.value !== value) this.drop(old.value);
  }
  private forget(t: number): void { const old = this.got.get(t); this.got.delete(t); if (old) this.drop(old.value); }

  async load(city: City, grid: Grid): Promise<void> {
    this.ctl.abort();
    const { signal } = (this.ctl = new AbortController());
    if (this.city?.id !== city.id) for (const t of [...this.got.keys()]) this.forget(t);
    this.city = city;
    this.grid = grid;
    const before = this.timeline.latest;
    const tl = (this.timeline = hourlyTimeline(Date.now()));
    // The last reading stays on screen until the newer one is in.
    const last = this.got.get(before);
    if (last && before !== tl.latest) { this.got.delete(before); this.got.set(tl.latest, last); }
    const kinds = new Map(tl.frames.map((f) => [f.t, f.kind]));
    for (const [t, x] of [...this.got]) if (!kinds.has(t) || (kinds.get(t) === 'obs' && x.tag.startsWith('fcst'))) this.forget(t);
    this.missing.clear();
    this.settled = this.offline = false;
    this.onChange();
    try { await this.prepare(); } catch (e) { console.warn('Map layer', e); }
    if (signal.aborted) return;
    // Seen from far away, each hour is a lot of map, so the forecast goes in steps of three hours.
    const far = grid.z <= 5;
    const order = loadOrder(tl.frames, tl.latest, tl.latest).filter((f) => {
      if (this.never(f)) { this.missing.add(f.t); return false; }
      if (far && f.kind === 'fcst' && (f.t / HOUR) % 3) { if (this.got.get(f.t)?.tag !== this.tag(f)) this.forget(f.t); return false; }
      return this.got.get(f.t)?.tag !== this.tag(f);
    });
    let next = 0;
    const lane = async (): Promise<void> => {
      while (next < order.length) {
        const f = order[next++]!;
        try {
          const v = await this.fetchHour(f, signal, (x) => { if (!signal.aborted) { this.put(f.t, '', x); this.onChange(); } });
          if (signal.aborted) { this.drop(v); return; }
          this.put(f.t, this.tag(f), v);
        } catch (e) {
          if (signal.aborted) return;
          console.warn('Map layer hour', e);
          if (!this.got.has(f.t)) this.missing.add(f.t);
        }
        this.onChange();
      }
    };
    await Promise.all([lane(), lane(), lane()]);
    if (signal.aborted) return;
    this.settled = true;
    this.offline = !this.got.size;
    this.onChange();
  }
  protected areaTag(f: Frame): string { return `${f.kind}@${gridKey(this.grid!)}`; }
}
