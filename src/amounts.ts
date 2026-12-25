import { DAY, HOUR, dayKey, hourOf } from './time';

/** Forecast snow, ice and water (rain plus melted snow) for one block of time, in inches. */
export interface Amount { t: number; end: number; snow: number; ice: number; water: number }

interface Layer { uom?: string; values?: { validTime: string; value: number | null }[] }
export interface RawGrid { properties: { snowfallAmount?: Layer; iceAccumulation?: Layer; quantitativePrecipitation?: Layer; windGust?: Layer } }

/** "2026-12-25T06:00:00+00:00/PT6H" as start and end times. */
export function validTime(s: string): [number, number] {
  const [from = '', span = ''] = s.split('/');
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?)?$/.exec(span);
  const t = Date.parse(from);
  return [t, t + (Number(m?.[1] ?? 0) * 24 + Number(m?.[2] ?? 0)) * HOUR];
}

/** The three amounts come in blocks that do not always line up, so each is spread over its hours and gathered into 6-hour blocks. */
export function parseAmounts(r: RawGrid): Amount[] {
  const out = new Map<number, Amount>();
  const add = (layer: Layer | undefined, k: 'snow' | 'ice' | 'water'): void => {
    for (const { validTime: v, value } of layer?.values ?? []) {
      const [a, b] = validTime(v);
      const n = Math.round((b - a) / HOUR);
      if (!Number.isFinite(a) || n < 1) continue;
      for (let i = 0; i < n; i++) {
        const t = Math.floor((a + i * HOUR) / (6 * HOUR)) * 6 * HOUR;
        let x = out.get(t);
        if (!x) out.set(t, (x = { t, end: t + 6 * HOUR, snow: 0, ice: 0, water: 0 }));
        x[k] += (value ?? 0) / 25.4 / n;
      }
    }
  };
  add(r.properties.snowfallAmount, 'snow');
  add(r.properties.iceAccumulation, 'ice');
  add(r.properties.quantitativePrecipitation, 'water');
  const round = (v: number): number => Math.round(v * 1000) / 1000;
  return [...out.values()].sort((a, b) => a.t - b.t).map((x) => ({ ...x, snow: round(x.snow), ice: round(x.ice), water: round(x.water) }));
}

export interface Fall { from: number; to: number; rain: number; snow: number; ice: number }
/** Forecast amounts between two times, in inches. The first and last blocks count only in part. */
export function falls(amounts: Amount[], from: number, to: number): Fall[] {
  return amounts.filter((x) => x.end > from && x.t < to).map((x) => {
    const a = Math.max(x.t, from), b = Math.min(x.end, to), part = (b - a) / (x.end - x.t);
    // Water that falls with snow is mostly the snow itself. Only what is left over is rain.
    const rain = x.snow < 0.05 ? x.water : x.water > x.snow / 5 ? x.water - x.snow / 8 : 0;
    return { from: a, to: b, rain: rain * part, snow: x.snow * part, ice: x.ice * part };
  });
}

export interface StormDay { key: string; t: number; snow: number; ice: number; water: number }
export interface Storm { what: string; from: number; to: number; open: boolean; snow: number; ice: number; water: number; days: StormDay[] }

/** Amounts worth a card of their own. Ordinary showers stay in the daily forecast. */
const BIG = { snow: 0.5, ice: 0.01, water: 0.5 };
const AHEAD = 4 * DAY;

/** The next storm that starts within four days, or null. Dry breaks of up to 12 hours count as the same storm. */
export function nextStorm(all: Amount[], now: number, tz: string): Storm | null {
  const list = all.filter((x) => x.end > now);
  const wet = (x: Amount): boolean => x.snow >= 0.05 || x.ice >= 0.005 || x.water >= 0.02;
  for (let i = 0; i < list.length; i++) {
    if (!wet(list[i]!)) continue;
    let last = i;
    for (let j = i + 1; j < list.length && list[j]!.t - list[last]!.end <= 12 * HOUR; j++) if (wet(list[j]!)) last = j;
    const part = list.slice(i, last + 1);
    i = last;
    if (part[0]!.t > now + AHEAD) return null;
    const sum = (k: 'snow' | 'ice' | 'water'): number => part.reduce((a, x) => a + x[k], 0);
    const snow = sum('snow'), ice = sum('ice'), water = sum('water');
    if (snow < BIG.snow && ice < BIG.ice && water < BIG.water) continue;
    // Water that falls while it snows is mostly the snow itself, so it does not make the storm rainy too.
    const rain = part.reduce((a, x) => a + (x.snow >= 0.05 ? 0 : x.water), 0);
    const kinds = [snow >= 0.1 ? 'snow' : '', ice >= 0.01 ? 'ice' : '', rain >= 0.1 ? 'rain' : ''].filter(Boolean);
    const days = new Map<string, StormDay>();
    for (const x of part) for (let t = x.t; t < x.end; t += HOUR) {
      if (t + HOUR <= now) continue;
      const key = dayKey(t, tz);
      let d = days.get(key);
      if (!d) days.set(key, (d = { key, t, snow: 0, ice: 0, water: 0 }));
      for (const k of ['snow', 'ice', 'water'] as const) d[k] += x[k] / 6;
    }
    const what = (kinds.length > 2 ? 'snow, ice and rain' : kinds.join(' and ')) || 'rain';
    const total = (k: 'snow' | 'ice' | 'water'): number => [...days.values()].reduce((a, d) => a + d[k], 0);
    return {
      what: what[0]!.toUpperCase() + what.slice(1), from: part[0]!.t, to: part[part.length - 1]!.end, open: last === list.length - 1,
      snow: total('snow'), ice: total('ice'), water: total('water'),
      days: [...days.values()].filter((d) => d.snow >= 0.05 || d.ice >= 0.005 || d.water >= 0.005),
    };
  }
  return null;
}

/** "Saturday evening", "tonight", "early Monday" */
export function partOfDay(t: number, now: number, tz: string): string {
  const hr = hourOf(t, tz);
  const k = dayKey(t, tz);
  const day = k === dayKey(now, tz) ? 'today' : k === dayKey(now + DAY, tz) ? 'tomorrow' : new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: tz }).format(t);
  if (hr < 5) return day === 'today' ? 'early today' : `early ${day}`;
  const part = hr < 12 ? 'morning' : hr < 17 ? 'afternoon' : hr < 21 ? 'evening' : 'night';
  return day === 'today' ? (part === 'night' ? 'tonight' : `this ${part}`) : `${day} ${part}`;
}

export function stormLine(s: Storm, now: number, tz: string): string {
  const b = partOfDay(s.to - 1, now, tz);
  if (s.from <= now) return s.open ? `${s.what}, with no end in sight yet` : `${s.what} through ${b}`;
  const a = partOfDay(s.from, now, tz);
  return a === b ? `${s.what} ${a}` : s.open ? `${s.what} starting ${a}` : `${s.what} from ${a} to ${b}`;
}
