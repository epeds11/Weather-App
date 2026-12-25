import { getJson } from './net';
import type { Period } from './nws';
import { readCache, writeCache, type City } from './store';
import { DAY, HOUR, dayKey, hourOf } from './time';

/** Days past the end of the official forecast, averaged from many runs of the models that did best in a year of checks. See the README. */
export interface OutlookDay { key: string; t: number; day: Period; night: Period }
export interface Outlook { v: number; at: number; days: OutlookDay[] }

const API = 'https://ensemble-api.open-meteo.com/v1/ensemble';
const MODELS = ['ecmwf_ifs025', 'ecmwf_aifs025'];
const FORM = 1;
/**
 * Inches of rain or melted snow in 12 hours that count as wet, and a trim for overconfidence. Models drizzle far too often: checked
 * against a year of airport records, counting every trace said 84% when it rained 56% of the time. These come out about even.
 */
const WET = 0.04;
const TRIM = 0.9;

type Series = Record<string, (number | null)[]> & { time: number[] };
export interface RawOutlook { hourly: Series }

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const mean = (v: number[]): number => v.reduce((a, x) => a + x, 0) / v.length;

/** The usual words for how much sky is covered. */
const sky = (cloud: number, day: boolean): string =>
  cloud >= 88 ? 'Cloudy' : cloud >= 70 ? 'Mostly Cloudy' : cloud >= 50 ? (day ? 'Partly Sunny' : 'Partly Cloudy') : cloud >= 25 ? (day ? 'Mostly Sunny' : 'Mostly Clear') : day ? 'Sunny' : 'Clear';
const code = (cloud: number): string => (cloud >= 88 ? 'ovc' : cloud >= 70 ? 'bkn' : cloud >= 25 ? 'sct' : 'skc');

function period(day: boolean, t: number, temps: number[], cloud: number, pop: number, wind: number, from: number): Period {
  const temp = Math.round(day ? Math.max(...temps) : Math.min(...temps));
  const around = mean(temps), what = around <= 31 ? 'snow' : around <= 36 ? 'rain or snow' : 'rain';
  const wet = pop >= 60 ? `${what} likely` : pop >= 30 ? `a chance of ${what}` : '';
  const text = sky(cloud, day);
  return {
    name: '', t, end: t + 12 * HOUR, day, temp, pop, wind: `${Math.max(5, Math.round(wind / 5) * 5)} mph`, dir: COMPASS[Math.round(from / 45) % 8]!,
    icon: `/${day ? 'day' : 'night'}/${pop >= 30 ? (what === 'snow' ? 'snow' : what === 'rain' ? 'rain' : 'rain_snow') : code(cloud)}`,
    text: wet ? `${wet[0]!.toUpperCase()}${wet.slice(1)}` : text, detail: `${text[0]}${text.slice(1).toLowerCase()}${wet ? `, with ${wet}` : ''}.`,
  };
}

/** Averages the models hour by hour, then picks out each day's high and the low of the night after it. */
export function readOutlook(avg: RawOutlook, members: RawOutlook, tz: string): OutlookDay[] {
  const pick = (r: RawOutlook, name: string): (number | null)[][] => Object.keys(r.hourly).filter((k) => k === name || k.startsWith(`${name}_`)).map((k) => r.hourly[k]!);
  const time = avg.hourly.time.map((t) => t * 1000);
  const both = (name: string): (number | null)[] => { const s = pick(avg, name); return time.map((_, i) => { const v = s.flatMap((x) => (typeof x[i] === 'number' ? [x[i]] : [])); return v.length === s.length && v.length ? mean(v) : null; }); };
  const temp = both('temperature_2m'), cloud = both('cloud_cover'), wind = both('wind_speed_10m');
  // Directions cannot be averaged as plain numbers, since 350 and 10 meet at north.
  const dirs = pick(avg, 'wind_direction_10m');
  const rain = pick(members, 'precipitation'), steps = members.hourly.time.map((t) => t * 1000);
  /** The share of all runs with enough rain or snow between two times. Each figure covers the six hours before it. */
  const chance = (a: number, b: number): number => {
    const at = steps.flatMap((t, i) => (t > a && t <= b ? [i] : []));
    const sums = rain.flatMap((r) => (at.length && at.every((i) => typeof r[i] === 'number') ? [at.reduce((x, i) => x + r[i]!, 0)] : []));
    return sums.length ? Math.round((sums.filter((x) => x >= WET).length / sums.length) * TRIM * 20) * 5 : 0;
  };
  const span = (day: boolean, a: number, b: number): Period | null => {
    const at = time.flatMap((t, i) => (t >= a && t <= b ? [i] : [])), temps = at.flatMap((i) => temp[i] ?? []);
    // The last night may end at 6 AM, just short of the usual 9, right after midnight.
    if (!at.length || at.some((i) => temp[i] === null && time[i]! <= a + 12 * HOUR)) return null;
    let x = 0, y = 0;
    for (const d of dirs) for (const i of at) if (typeof d[i] === 'number') { x += Math.cos(d[i] * Math.PI / 180); y += Math.sin(d[i] * Math.PI / 180); }
    return period(day, a, temps, mean(at.map((i) => cloud[i] ?? 50)), chance(a, b), mean(at.map((i) => wind[i] ?? 0)), (Math.atan2(y, x) * 180 / Math.PI + 360) % 360);
  };
  const out: OutlookDay[] = [];
  for (const t of time) {
    if (hourOf(t, tz) !== 6) continue;
    const day = span(true, t, t + 12 * HOUR), night = span(false, t + 12 * HOUR, t + 27 * HOUR);
    if (day && night) out.push({ key: dayKey(t, tz), t, day, night });
  }
  return out;
}

export const cachedOutlook = (city: City): Outlook | null => { const x = readCache<Outlook>(`far.${city.id}`); return x?.v === FORM && Date.now() - x.at < 2 * DAY ? x : null; };
export const outlookIsFresh = (x: Outlook | null): boolean => !!x && Date.now() - x.at < 3 * HOUR;

export async function loadOutlook(city: City): Promise<Outlook> {
  const url = (models: string[], rest: string): string => `${API}?latitude=${city.lat.toFixed(3)}&longitude=${city.lon.toFixed(3)}&models=${models.join(',')}&${rest}`
    + `&forecast_days=16&timeformat=unixtime&timezone=${encodeURIComponent(city.tz)}&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch`;
  const [avg, members] = await Promise.all([
    getJson<RawOutlook>(url(MODELS.map((m) => `${m}_ensemble_mean`), 'hourly=temperature_2m,cloud_cover,wind_speed_10m,wind_direction_10m')),
    getJson<RawOutlook>(url(MODELS, 'hourly=precipitation&temporal_resolution=hourly_6'))]);
  const days = readOutlook(avg, members, city.tz);
  if (days.length < 8) throw new Error('the longer outlook is incomplete');
  const x: Outlook = { v: FORM, at: Date.now(), days };
  writeCache(`far.${city.id}`, x);
  return x;
}
