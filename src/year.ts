import { turn } from './gate';
import { GAUGE_MILES, GAUGE_MILES_NO_RADAR, afterSeven, measuredRain, parseStations, shift, stationFile, type Daily, type Grid, type Place, type Report, type Station } from './history';
import { IEM, getJson } from './net';
import { readCache, writeCache, type City } from './store';
import { HOUR, dayKey } from './time';

/** Rain and melted snow for one month. `usual` covers the same days as `water`. */
export interface Month { month: number; water: number; usual: number | null; missing: number }
export interface Mark { key: string; v: number }
export interface Year {
  v: number; at: number; year: number; end: string; months: Month[]; water: number; usual: number | null; missing: number;
  wettest: Mark | null; hottest: Mark | null; coldest: Mark | null;
  /** How many days came from a rain gauge, the main one, and whether an estimate filled the others. */
  gaugeDays: number; gauge: Place | null; gridded: boolean;
}
export interface YearDay { key: string; high: number | null; low: number | null; water: number | null; usual: number | null }

/** January 1 through yesterday. On January 1 that is still all of last year. */
export function yearDays(now: number, tz: string): string[] {
  const last = shift(dayKey(now, tz), -1);
  const out: string[] = [];
  for (let k = `${last.slice(0, 4)}-01-01`; k <= last; k = shift(k, 1)) out.push(k);
  return out;
}

export function summarize(days: YearDay[]): Pick<Year, 'months' | 'water' | 'usual' | 'missing' | 'wettest' | 'hottest' | 'coldest'> {
  const months: Month[] = [];
  for (const d of days) {
    const n = Number(d.key.slice(5, 7));
    let m = months[months.length - 1];
    if (m?.month !== n) months.push((m = { month: n, water: 0, usual: 0, missing: 0 }));
    if (d.water === null) m.missing++; else m.water += d.water;
    // Days without a figure are left out of the usual amount as well, so the two stay comparable.
    if (d.usual === null) m.usual = null; else if (m.usual !== null && d.water !== null) m.usual += d.usual;
  }
  const best = (k: 'high' | 'low' | 'water', sign: 1 | -1): Mark | null => days.reduce<Mark | null>((a, d) => { const v = d[k]; return v !== null && (!a || v * sign > a.v * sign) ? { key: d.key, v } : a; }, null);
  const wettest = best('water', 1);
  return {
    months, water: months.reduce((a, m) => a + m.water, 0), usual: months.some((m) => m.usual === null) ? null : months.reduce((a, m) => a + m.usual!, 0),
    missing: months.reduce((a, m) => a + m.missing, 0), wettest: wettest && wettest.v >= 0.01 ? wettest : null, hottest: best('high', 1), coldest: best('low', -1),
  };
}

const FORM = 1;
export const cachedYear = (city: City): Year | null => { const y = readCache<Year>(`year.${city.id}`); return y?.v === FORM ? y : null; };
export const yearIsCurrent = (y: Year, city: City, now = Date.now()): boolean => y.end === shift(dayKey(now, city.tz), -1) && now - y.at < 6 * HOUR;

/** This year so far, using the same rule as the past month: a reliable gauge within 3 miles, otherwise the radar estimate. */
export async function loadYear(city: City): Promise<Year> {
  const keys = yearDays(Date.now(), city.tz);
  const first = keys[0]!, last = keys[keys.length - 1]!;
  const gridded = city.state !== 'AK' && city.state !== 'HI';
  const near = parseStations(await getJson<string>(`../stations/${stationFile(city.lat, city.lon)}`, { text: true }).catch((e) => { if (gridded) return ''; throw e; }), city);
  const whole = (s: Station): Promise<Map<string, Daily>> =>
    turn(() => getJson<{ data: Daily[] }>(`${IEM}/api/1/daily.json?station=${encodeURIComponent(s.id)}&network=${s.net}&year=${first.slice(0, 4)}`, { timeout: 25_000 })).then((j) => new Map(j.data.map((d) => [d.date, d])));

  const days = new Map<string, YearDay>(keys.map((key) => [key, { key, high: null, low: null, water: null, usual: null }]));
  const estimate = new Map<string, number | null>();
  const gauges = near.filter((s) => /[mn]/.test(s.flags) && s.miles <= (gridded ? GAUGE_MILES : GAUGE_MILES_NO_RADAR)).slice(0, 4);
  const [reports] = await Promise.all([
    Promise.all(gauges.map((s) => whole(s).then((m): Report => ({ s, m }), () => null))).then((r) => r.filter((x): x is Report => x !== null)),
    (async () => {
      if (gridded) {
        const j = await turn(() => getJson<{ data: Grid[] }>(`${IEM}/iemre/multiday/${first}/${last}/${city.lat.toFixed(3)}/${city.lon.toFixed(3)}/json`, { timeout: 30_000 }));
        for (const g of j.data) {
          const d = days.get(g.date);
          if (!d) continue;
          Object.assign(d, { high: g.daily_high_f, low: g.daily_low_f, usual: g.climate_daily_precip_in });
          estimate.set(g.date, g.mrms_precip_in ?? g.daily_precip_in);
        }
      } else {
        const s = near.find((x) => x.flags.includes('a'));
        if (!s) throw new Error('no airport nearby');
        for (const [k, x] of await whole(s)) { const d = days.get(k); if (d) { d.high = x.max_tmpf; d.low = x.min_tmpf; } estimate.set(k, x.precip); }
      }
      if (![...days.values()].some((d) => d.high !== null)) throw new Error('no daily records');
    })(),
  ]);

  const got = measuredRain(reports, keys, undefined, estimate, gridded ? GAUGE_MILES : GAUGE_MILES_NO_RADAR);
  const count = new Map<string, { n: number; from: Place }>();
  for (const [k, d] of days) {
    const g = got.get(k);
    if (g) {
      d.water = g.v < 0.005 ? 0 : g.v; // a trace adds nothing
      const c = count.get(g.from.name);
      if (c) c.n++; else count.set(g.from.name, { n: 1, from: g.from });
      continue;
    }
    const e = estimate.get(k) ?? null;
    // Yesterday's gauge reading ran until 7 this morning, so only the rest of today's estimate is new.
    const before = got.get(shift(k, -1))?.from;
    const r = before && reports.find((x) => x.s.name === before.name && x.s.miles === before.miles);
    d.water = e && r && !r.s.flags.includes('n') && r.m.get(k)?.precip ? afterSeven(e, [7, 17]) : e;
  }
  const main = [...count.values()].sort((a, b) => b.n - a.n)[0]?.from ?? null;
  const out: Year = { v: FORM, at: Date.now(), year: Number(first.slice(0, 4)), end: last, ...summarize([...days.values()]), gaugeDays: got.size, gauge: main, gridded };
  writeCache(`year.${city.id}`, out);
  return out;
}
