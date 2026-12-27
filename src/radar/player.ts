import { MIN } from '../time';
import type { Flow } from './ahead';
import { bracket, scansAt, type Frame, type Timeline } from './timeline';

/** Where the player gets its frames, and where it shows them. */
export interface Source<T> { timeline: Timeline; readyFrames(): Frame[]; peek(f: Frame): T | null; image(f: Frame): Promise<T | null>; between?(a: T, b: T): Flow | null | undefined }
/** One of several scans drawn together: its share, and how many minutes it has to be moved on. */
export interface Scan<T> { img: T; share: number; minutes: number }
export interface Screen<T> { readonly shown: (T | null)[]; show(a: T, b: T, mix: number, x: number, flow: Flow | null, scans?: Scan<T>[]): void }

const SPEED = (56 * MIN) / 1000; // forecast time per real millisecond: the whole loop takes about 20 seconds
const END_PAUSE = 1300;

/** Moves the playhead and keeps the right pair of frames on screen. */
export class Player<T> {
  t: number;
  playing = false;
  /** True while the playhead should stay at the newest radar as time passes. */
  live = true;
  onTick: () => void = () => {};
  private raf = 0;
  private last = 0;
  private hold = 0;
  private drawn = '';

  /** Numbers cannot be blended, so with `whole` the nearest hour shows until the next one takes over. */
  constructor(private loader: Source<T>, private layer: Screen<T>, private whole = false) { this.t = loader.timeline.latest; }

  toggle(): void { if (this.playing) this.pause(); else this.play(); }
  play(): void {
    if (this.playing) return;
    this.playing = true; this.live = false; this.last = this.hold = 0;
    if (this.t >= this.range()[1] - MIN) this.t = this.range()[0];
    this.raf = requestAnimationFrame(this.step);
    this.onTick();
  }
  pause(): void { this.playing = false; cancelAnimationFrame(this.raf); this.draw(); this.onTick(); }
  seek(t: number): void {
    const { start, end } = this.loader.timeline;
    this.t = Math.min(end, Math.max(start, t));
    this.live = false;
    this.hold = 0;
    this.draw();
    this.onTick();
  }
  goLive(): void { this.live = true; this.t = this.loader.timeline.latest; this.pause(); }

  /** Playback stays inside what has loaded, so it never runs on over a frozen picture. */
  private range(): [number, number] {
    const r = this.loader.readyFrames();
    const { start, end } = this.loader.timeline;
    return r.length ? [Math.max(start, r[0]!.t), Math.min(end, r[r.length - 1]!.t)] : [start, end];
  }

  private step = (ms: number): void => {
    if (!this.playing) return;
    const dt = this.last ? Math.min(60, ms - this.last) : 0;
    this.last = ms;
    if (this.hold > 0) {
      this.hold -= dt;
      if (this.hold <= 0) this.t = this.range()[0];
    }
    if (this.hold <= 0 && this.draw()) {
      // Ease through "now", where radar hands over to the model, so the change reads as a slow fade.
      const d = this.t - this.loader.timeline.latest;
      const slow = d > -10 * MIN && d < 25 * MIN ? 0.4 : 1;
      this.t += dt * SPEED * slow;
      const end = this.range()[1];
      if (this.t >= end) { this.t = end; this.hold = END_PAUSE; }
    }
    this.onTick();
    this.raf = requestAnimationFrame(this.step);
  };

  /** Shows the frames around the playhead. Returns false while they are still being decoded. */
  draw(): boolean {
    const ready = this.loader.readyFrames();
    const br = bracket(ready, this.t);
    if (!br) return false;
    if (this.whole) br.mix = br.mix < 0.5 ? 0 : 1;
    // Exactly on a frame, that frame is all there is to show, so it never waits for its neighbor.
    const past = !!this.loader.between && br.a !== br.b && br.b.kind === 'obs';
    if (!past || !this.playing) { if (br.mix === 0) br.b = br.a; else if (br.mix === 1) br.a = br.b; }
    const a = this.loader.peek(br.a), b = this.loader.peek(br.b);
    const i = ready.indexOf(br.b);
    if (this.playing) this.prepare(ready.slice(i, i + 6));
    // Storms slide from one picture to the next. Working out how takes a moment, and the finished answer draws again.
    const flow = a && b && a !== b && this.loader.between ? this.loader.between(a, b) : null;
    if (a && b && flow !== undefined) {
      const scans = past && a !== b ? scansAt(ready, i - 1, this.t, this.playing).flatMap(({ f, share }) => { const img = this.loader.peek(f); return img ? [{ img, share, minutes: (this.t - f.t) / MIN }] : []; }) : undefined;
      const key = `${br.a.t}|${br.b.t}|${br.x.toFixed(3)}|${scans?.length}|${this.playing}`;
      const shown = this.layer.shown;
      if (key !== this.drawn || shown[0] !== a || shown[1] !== b) this.layer.show(a, b, br.mix, br.x, flow, scans);
      this.drawn = key;
      return true;
    }
    if (a && b) return false;
    void Promise.all([this.loader.image(br.a), this.loader.image(br.b)]).then(([x, y]) => { if (x && y && !this.playing) this.draw(); });
    return false;
  }

  /** Gets the next pictures, and the movement between them, ready before the playhead arrives. */
  private prepare(next: Frame[]): void {
    next.forEach((f, i) => {
      const img = this.loader.peek(f), then = next[i + 1] && this.loader.peek(next[i + 1]!);
      if (!img) void this.loader.image(f); else if (then) this.loader.between?.(img, then);
    });
  }

  /** The time being shown, which for whole hours is the hour and not the playhead. */
  get at(): number {
    const br = this.whole ? bracket(this.loader.readyFrames(), this.t) : null;
    return br ? (br.mix < 0.5 ? br.a : br.b).t : this.t;
  }

  /** True when no loaded frame is near the playhead. */
  get waiting(): boolean {
    const br = bracket(this.loader.readyFrames(), this.t);
    return !br || Math.min(Math.abs(br.a.t - this.t), Math.abs(br.b.t - this.t)) > 60 * MIN;
  }
}
