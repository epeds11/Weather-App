import { partOfDay } from './amounts';
import type { Hourly, Now } from './nws';
import { HOUR, MIN, clock, hourLabel } from './time';

/** The next three hours at one spot, a quarter hour at a time. type: 0 unknown, 1 rain, 2 snow, 3 sleet, 4 ice. */
export interface Bar { t: number; dbz: number; type: number; color: string }
export interface Soon { at: number; bars: Bar[] }
export const STEPS = 12;
/** Up to here the answer comes from following the radar echoes. After it, the HRRR model does better. */
export const TRACKED = 2 * HOUR;

export interface Field { v: Float32Array; w: number; h: number }
/** Radar strength below this rarely reaches the ground as rain. Light snow shows up fainter. */
const WET = 20, WET_SNOW = 15;

/** Average echo strength in 4-by-4 blocks, with faint returns cut so ground clutter does not steer the result. */
function pool({ v, w, h }: Field): Field {
  const W = w >> 2, H = h >> 2;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H * 4; y++) for (let x = 0; x < W * 4; x++) out[(y >> 2) * W + (x >> 2)]! += (Math.min(55, Math.max(5, v[y * w + x]!)) - 5) / 16;
  return { v: out, w: W, h: H };
}

/** How far the echoes around a spot moved between two pictures, in pixels. Null when there is too little to follow. */
export function motion(before: Field, after: Field, cx: number, cy: number): { dx: number; dy: number } | null {
  const a = pool(before), b = pool(after);
  const R = 23, M = 9;
  const x = Math.min(b.w - R, Math.max(R, cx >> 2)), y = Math.min(b.h - R, Math.max(R, cy >> 2));
  let solid = 0;
  for (let j = -R; j < R; j++) for (let i = -R; i < R; i++) if (b.v[(y + j) * b.w + x + i]! > 10) solid++;
  if (solid < 12) return null;
  let best = Infinity, dx = 0, dy = 0;
  for (let sy = -M; sy <= M; sy++) for (let sx = -M; sx <= M; sx++) {
    if (x - R - sx < 0 || y - R - sy < 0 || x + R - sx > a.w || y + R - sy > a.h) continue;
    let s = (sx * sx + sy * sy) * 0.5;
    for (let j = -R; j < R && s < best; j++) for (let i = -R; i < R; i++) {
      const d = a.v[(y + j - sy) * a.w + x + i - sx]! - b.v[(y + j) * b.w + x + i]!;
      s += d * d;
    }
    if (s < best) { best = s; dx = sx * 4; dy = sy * 4; }
  }
  return { dx, dy };
}

/** Echo strength around a spot, or 0 when too little of the area has any. */
export function sample(f: Field, cx: number, cy: number, r: number, share: number, wet = WET): number {
  const got: number[] = [];
  let n = 0;
  for (let y = Math.round(cy) - r; y <= Math.round(cy) + r; y++) for (let x = Math.round(cx) - r; x <= Math.round(cx) + r; x++) {
    if (x < 0 || y < 0 || x >= f.w || y >= f.h) continue;
    n++;
    const d = f.v[y * f.w + x]!;
    if (d >= wet) got.push(d);
  }
  return n && got.length / n >= share ? got.sort((a, b) => a - b)[got.length >> 1]! : 0;
}
export const wetLevel = (type: number): number => (type === 2 ? WET_SNOW : WET);

const NAMES = ['Rain', 'Rain', 'Snow', 'Sleet', 'Freezing rain'];
const strength = (b: Bar): number => (b.type === 2 ? (b.dbz < 24 ? 0 : b.dbz < 33 ? 1 : 2) : b.dbz < 31 ? 0 : b.dbz < 42 ? 1 : 2);
const WORDS = ['Light', 'Moderate', 'Heavy'];
/** "30 min", "1 hr", "1 hr 15 min" */
export const wait = (ms: number): string => {
  const m = Math.round(ms / (15 * MIN)) * 15;
  return [m >= 60 ? `${Math.floor(m / 60)} hr` : '', m % 60 ? `${m % 60} min` : ''].filter(Boolean).join(' ');
};
const kindOf = (bars: Bar[]): string => {
  const seen = [...new Set(bars.filter((b) => b.dbz > 0).map((b) => b.type || 1))];
  if (seen.length === 1) return NAMES[seen[0]!]!;
  return seen.length === 2 && seen.includes(1) && seen.includes(2) ? 'Rain and snow' : 'Wintry mix';
};
const near = (t: number, tz: string): string => { const r = Math.round(t / (15 * MIN)) * 15 * MIN; return r % HOUR ? clock(r, tz) : hourLabel(r, tz); };

export interface Headline { title: string; detail: string; chart: boolean }

/** The headline and the line under it. The hourly forecast has the last word on whether "dry" is safe to say. */
export function headline(s: Soon, hourly: Hourly[], now: Now | null, tz: string): Headline {
  const b = s.bars, t0 = s.at;
  const wet = (i: number): boolean => (b[i]?.dbz ?? 0) > 0;
  const first = b.findIndex((_, i) => wet(i));
  if (first < 0) return dry(s, hourly, now, tz);
  // It is over at the first dry stretch of half an hour. A single dry quarter hour is just a lull.
  let end = first + 1;
  while (end < b.length && (wet(end) || wet(end + 1))) end++;
  const spell = b.slice(first, end);
  const kind = kindOf(spell);
  const open = end >= b.length;
  const levels = spell.filter((x) => x.dbz > 0).map(strength);
  const top = Math.max(...levels);
  // Separate showers read better as one on-and-off spell than as a string of starts and stops.
  let last = b.length - 1;
  while (!wet(last)) last--;
  const again = !open && last > end;
  const until = last >= b.length - 1 ? 'for the next 3 hours' : `until about ${near(b[Math.min(b.length - 1, last + 1)]!.t, tz)}`;
  const most = Math.max(...b.filter((x) => x.dbz > 0).map(strength));
  if (first === 0) {
    const nowIs = `${WORDS[levels[0]!]} ${kind.toLowerCase()} now.`;
    if (again) return { title: `${kindOf(b)} on and off`, detail: `${nowIs} Expect breaks ${until}.`, chart: true };
    if (open) return { title: `${kind} for at least 3 hours`, detail: `${nowIs}${top > levels[0]! ? ` Heaviest around ${near(peak(spell).t, tz)}.` : ''}`, chart: true };
    return { title: `${kind} ending in about ${wait(Math.max(15 * MIN, b[end]!.t - t0))}`, detail: `${nowIs} Dry by about ${near(b[end]!.t, tz)}.`, chart: true };
  }
  const late = b[first]!.t - t0 > TRACKED;
  const title = `${kind} ${late ? 'possible' : 'starting'} in about ${wait(b[first]!.t - t0)}`;
  if (again) return { title, detail: `${WORDS[most]}, on and off ${until}.`, chart: true };
  if (spell.length === 1) return { title: title.replace(' starting', ' possible'), detail: `Brief and ${WORDS[top]!.toLowerCase()}, if it holds together.`, chart: true };
  const over = open ? `lasting past ${near(b[b.length - 1]!.t, tz)}` : `ending near ${near(b[end]!.t, tz)}`;
  const p = peak(spell);
  const detail = top > levels[0]! ? `${WORDS[levels[0]!]} at first, heaviest around ${near(p.t, tz)}, ${over}.` : `${WORDS[top]}, ${over}.`;
  return { title, detail, chart: true };
}
const peak = (bars: Bar[]): Bar => bars.reduce((a, x) => (x.dbz > a.dbz ? x : a));

function dry(s: Soon, hourly: Hourly[], now: Now | null, tz: string): Headline {
  const t = s.at, end = t + 3 * HOUR;
  const soon = hourly.filter((p) => p.end > t && p.t < end);
  const best = soon.reduce<Hourly | null>((a, p) => (!a || p.pop > a.pop ? p : a), null);
  // Drizzle and light snow can fall from clouds too low or thin for radar to see.
  const said = now && !now.estimated && t - now.t < 75 * MIN && /rain|snow|drizzle|sleet|ice pellets|shower/i.test(now.text) && !/vicinity/i.test(now.text) ? now.text : '';
  const chance = best && best.pop >= 25 ? `The forecast still gives a ${best.pop}% chance${best.t <= t ? ' this hour' : ` around ${hourLabel(best.t, tz)}`}.` : '';
  if (said) return { title: `${said[0]!.toUpperCase()}${said.slice(1).toLowerCase()} reported nearby`, detail: `Too light for radar to show here. ${chance || 'Little more expected in the next 3 hours.'}`, chart: false };
  if (chance) return { title: 'Dry on radar for now', detail: `${chance} Pop-up showers can form with little notice.`, chart: false };
  const next = hourly.find((p) => p.t >= end && p.pop >= 30);
  if (!next) return { title: 'Dry for the next 3 hours', detail: 'No good chance of rain or snow in the hourly forecast.', chart: false };
  const part = partOfDay(next.t, t, tz);
  const pop = Math.max(...hourly.filter((p) => p.t >= next.t && p.t < next.t + 6 * HOUR && partOfDay(p.t, t, tz) === part).map((p) => p.pop));
  return { title: 'Dry for the next 3 hours', detail: `Next chance: ${part}, ${pop}%.`, chart: false };
}
