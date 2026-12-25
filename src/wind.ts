import { validTime, type RawGrid } from './amounts';
import type { Hourly, Now } from './nws';
import { DAY, HOUR, dayKey, hourLabel, hourOf } from './time';

/** The strongest gust expected in a block of time, in miles per hour. */
export interface Gust { t: number; end: number; mph: number }

export function parseGusts(r: RawGrid): Gust[] {
  const g = r.properties.windGust;
  const k = /km_h/.test(g?.uom ?? '') ? 0.621371 : /m_s/.test(g?.uom ?? '') ? 2.23694 : 0;
  if (!k) return [];
  return (g?.values ?? []).flatMap(({ validTime: v, value }) => {
    const [t, end] = validTime(v);
    return value !== null && end > t ? [{ t, end, mph: Math.round(value * k) }] : [];
  });
}

/** The strongest gust between two times, or 0 when none is forecast. */
export const gustIn = (gusts: Gust[], from: number, to: number): number => Math.max(0, ...gusts.filter((g) => g.end > from && g.t < to).map((g) => g.mph));

const NAMES = ['', 'Breezy', 'Windy', 'Very windy'];
/** 0 calm to 3 very windy. The top step matches when the National Weather Service issues wind advisories. */
export const windLevel = (mph: number, gust = 0): number => (mph >= 31 || gust >= 46 ? 3 : mph >= 20 || gust >= 30 ? 2 : mph >= 15 || gust >= 25 ? 1 : 0);

/** "10 to 20 mph" as its higher number. */
export const topSpeed = (s: string): number => Math.max(0, ...(s.match(/\d+/g) ?? []).map(Number));

export interface WindNote { level: number; title: string; now: string; gust: string; /** Where the wind named here comes from, such as NW. Empty when calm or shifting around. */ dir: string }

/** Says so when it is a windy day or night, with the speed now and the strongest gust still to come. Otherwise gives only the speed. */
export function windNote(hourly: Hourly[], gusts: Gust[], now: Now | null, t: number, tz: string): WindNote | null {
  const h = hourOf(t, tz), night = h >= 18 || h < 4;
  // A day runs to midnight and a night to 6 AM.
  const hours = hourly.filter((p) => p.end > t && p.t < t + DAY && (night ? p.t < t + 12 * HOUR && (hourOf(p.t, tz) >= 18 || hourOf(p.t, tz) < 6) : dayKey(p.t, tz) === dayKey(t, tz)));
  if (!hours.length) return null;
  const mph = now?.wind ?? topSpeed(hours[0]!.wind);
  const gustAt = (p: Hourly): number => gustIn(gusts, p.t, p.end);
  const each = hours.map((p, i) => (i ? windLevel(topSpeed(p.wind), gustAt(p)) : Math.max(windLevel(mph, now?.gust ?? 0), windLevel(topSpeed(p.wind), gustAt(p)))));
  const dir = now && now.wind !== null ? now.dir : hours[0]!.dir;
  const level = Math.max(...each), from = each.indexOf(level), part = night ? 'night' : 'day';
  // Wind that is still a while off gets a time instead of describing the whole day.
  const later = level > 0 && from >= 2 && each[0]! < level;
  // Nothing to point out, so just the speed.
  if (!level) return { level, title: '', dir: mph <= 6 ? '' : dir, now: mph <= 6 ? 'Winds light and variable' : `Wind ${Math.round(mph)} mph`, gust: '' };
  const title = later ? `${NAMES[level]!} around ${hourLabel(hours[from]!.t, tz)}` : `${NAMES[level]!} ${part}`;
  const gust = Math.max(now?.gust ?? 0, ...hours.map(gustAt));
  const speed = later ? topSpeed(hours[from]!.wind) : mph; // the speed at the time it names
  return {
    level, title, dir: later ? hours[from]!.dir : speed < 1 ? '' : dir,
    now: speed < 1 ? 'Calm now' : `${Math.round(speed)} mph`,
    gust: gust >= speed + 5 ? `gusts to ${Math.round(gust)}` : '',
  };
}
