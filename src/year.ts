import { recordTurn, turn } from './gate';
import { GAUGE_MILES, GAUGE_MILES_NO_RADAR, SNOW_MILES, afterSeven, dayTotals, measuredRain, measuredSnow, noaaMorning, parseStations, shift, stationFile, type Daily, type Grid, type HistDay, type Place, type Report, type Station } from './history';
import { IEM, getJson } from './net';
import { usualSnow } from './normals';
import { readCache, writeCache, type City } from './store';
import { HOUR, dayKey } from './time';

/** One month. `water` is rain and melted snow, and `usual` covers the same days. `temps` are daily highs and lows, averaged. */
export interface Month { month: number; water: number; usual: number | null; missing: number; /** New snow, before melting. */ snow: number; usualSnow: number | null; temps: Temps | null }
export interface Temps { high: number; low: number; usualHigh: number | null; usualLow: number | null }
export interface Mark { key: string; v: number }
export interface Year {
  v: number; at: number; year: number; end: string; months: Month[]; water: number; usual: number | null; missing: number;
  wettest: Mark | null; hottest: Mark | null; coldest: Mark | null;
  /** How many days came from a rain gauge, the main one, and whether an estimate filled the others. */
  gaugeDays: number; gauge: Place | null; gridded: boolean;
  snow: number; usualSnow: number | null; snowiest: Mark | null; snowMissing: number;
  /** Usual snow in a whole year. */
  snowYear: number | null;
  average: Average | null;
  /** Snow takes longer, so it arrives after the rest. */
  snowState: 'loading' | 'ready' | 'failed';
  /** The nearest snow observer used, how many there were, and how many snowy days came from NOAA's estimate. */
  snowFrom: Place | null; snowObservers: number; snowEstimated: number;
  /** NOAA's estimates by morning. Old ones no longer change, so they are asked for only once. */
  noaa: Record<string, number>;
}
/** Every day's high and low averaged: this year so far, what is usual, and the same dates last year. */
export interface Average { now: number; usual: number | null; before: number | null }
export interface YearDay { key: string; high: number | null; low: number | null; water: number | null; usual: number | null; snow: number | null; usualHigh?: number | null; usualLow?: number | null; usualSnow?: number | null }

/** January 1 through yesterday. On January 1 that is still all of last year. */
export function yearDays(now: number, tz: string): string[] {
  const last = shift(dayKey(now, tz), -1);
  const out: string[] = [];
  for (let k = `${last.slice(0, 4)}-01-01`; k <= last; k = shift(k, 1)) out.push(k);
  return out;
}

/** `before` holds last year's average for each of the same dates. Only days known in both years are compared. */
export function overall(days: YearDay[], before: Map<string, number> | null): Average | null {
  const mean = (v: number[]): number => v.reduce((a, x) => a + x, 0) / v.length;
  const known = days.filter((d) => d.high !== null && d.low !== null);
  if (!known.length) return null;
  const usual = known.filter((d) => d.usualHigh != null && d.usualLow != null);
  const last = known.flatMap((d) => before?.get(d.key.slice(5)) ?? []);
  return {
    now: mean(known.map((d) => (d.high! + d.low!) / 2)),
    usual: usual.length === known.length ? mean(usual.map((d) => (d.usualHigh! + d.usualLow!) / 2)) : null,
    before: last.length > known.length * 0.95 ? mean(last) : null,
  };
}

function averages(days: YearDay[]): Temps | null {
  const known = days.filter((d) => d.high !== null && d.low !== null);
  if (!known.length) return null;
  const mean = (f: (d: YearDay) => number): number => known.reduce((a, d) => a + f(d), 0) / known.length;
  const usual = known.every((d) => d.usualHigh != null && d.usualLow != null);
  return { high: mean((d) => d.high!), low: mean((d) => d.low!), usualHigh: usual ? mean((d) => d.usualHigh!) : null, usualLow: usual ? mean((d) => d.usualLow!) : null };
}

export function summarize(days: YearDay[]): Pick<Year, 'months' | 'water' | 'usual' | 'missing' | 'wettest' | 'hottest' | 'coldest' | 'snow' | 'usualSnow' | 'snowiest' | 'snowMissing'> {
  const months: Month[] = [];
  for (const d of days) {
    const n = Number(d.key.slice(5, 7));
    let m = months[months.length - 1];
    if (m?.month !== n) months.push((m = { month: n, water: 0, usual: 0, missing: 0, snow: 0, usualSnow: 0, temps: averages(days.filter((x) => x.key.slice(0, 7) === d.key.slice(0, 7))) }));
    if (d.water === null) m.missing++; else m.water += d.water;
    m.snow += d.snow ?? 0;
    if (d.usualSnow == null) m.usualSnow = null; else if (m.usualSnow !== null && d.snow !== null) m.usualSnow += d.usualSnow;
    // Days without a figure are left out of the usual amount as well, so the two stay comparable.
    if (d.usual === null) m.usual = null; else if (m.usual !== null && d.water !== null) m.usual += d.usual;
  }
  const best = (k: 'high' | 'low' | 'water' | 'snow', sign: 1 | -1): Mark | null => days.reduce<Mark | null>((a, d) => { const v = d[k]; return v !== null && (!a || v * sign > a.v * sign) ? { key: d.key, v } : a; }, null);
  const wettest = best('water', 1), snowiest = best('snow', 1);
  return {
    months, water: months.reduce((a, m) => a + m.water, 0), usual: months.some((m) => m.usual === null) ? null : months.reduce((a, m) => a + m.usual!, 0),
    missing: months.reduce((a, m) => a + m.missing, 0), wettest: wettest && wettest.v >= 0.01 ? wettest : null, hottest: best('high', 1), coldest: best('low', -1),
    snow: months.reduce((a, m) => a + m.snow, 0), usualSnow: months.some((m) => m.usualSnow === null) ? null : months.reduce((a, m) => a + m.usualSnow!, 0), snowiest: snowiest && snowiest.v >= 0.1 ? snowiest : null, snowMissing: days.filter((d) => d.snow === null).length,
  };
}

const FORM = 5;
export const cachedYear = (city: City): Year | null => { const y = readCache<Year>(`year.${city.id}`); return y?.v === FORM ? y : null; };
export const yearIsCurrent = (y: Year, city: City, now = Date.now()): boolean => y.end === shift(dayKey(now, city.tz), -1) && y.snowState === 'ready' && now - y.at < 6 * HOUR;

/**
 * This year so far. The past month's days are handed in, so both views agree on them.
 * Earlier days follow the same rules: rain from a reliable gauge within 3 miles or else radar, snow from an observer or else NOAA.
 */
export async function loadYear(city: City, recent: () => Promise<HistDay[]>, onPartial: (y: Year) => void = () => {}): Promise<Year> {
  const keys = yearDays(Date.now(), city.tz);
  const first = keys[0]!, last = keys[keys.length - 1]!;
  const gridded = city.state !== 'AK' && city.state !== 'HI';
  const near = parseStations(await getJson<string>(`../stations/${stationFile(city.lat, city.lon)}`, { text: true }).catch((e) => { if (gridded) return ''; throw e; }), city);
  const whole = (s: Station, year = Number(first.slice(0, 4))): Promise<Map<string, Daily>> =>
    recordTurn(() => getJson<{ data: Daily[] }>(`${IEM}/api/1/daily.json?station=${encodeURIComponent(s.id)}&network=${s.net}&year=${year}`, { timeout: 25_000 })).then((j) => new Map(j.data.map((d) => [d.date, d])));

  const days = new Map<string, YearDay>(keys.map((key) => [key, { key, high: null, low: null, water: null, usual: null, snow: null }]));
  const estimate = new Map<string, number | null>();
  const gauges = near.filter((s) => /[mn]/.test(s.flags) && s.miles <= (gridded ? GAUGE_MILES : GAUGE_MILES_NO_RADAR)).slice(0, 4);
  const lastYear = (k: string): string => `${Number(k.slice(0, 4)) - 1}${k.slice(4)}`;
  /** Only for the comparison, so the rest goes on without it. */
  const before = async (): Promise<Map<string, number> | null> => {
    const both = (k: string, high: number | null, low: number | null): [string, number][] => (high === null || low === null ? [] : [[k.slice(5), (high + low) / 2]]);
    if (gridded) return new Map((await turn(() => getJson<{ data: Grid[] }>(`${IEM}/iemre/multiday/${lastYear(first)}/${lastYear(last)}/${city.lat.toFixed(3)}/${city.lon.toFixed(3)}/json`, { timeout: 30_000 }))).data.flatMap((g) => both(g.date, g.daily_high_f, g.daily_low_f)));
    const s = near.find((x) => x.flags.includes('a'));
    return s ? new Map([...await whole(s, Number(first.slice(0, 4)) - 1)].flatMap(([k, x]) => both(k, x.max_tmpf, x.min_tmpf))) : null;
  };
  const [reports, , normal, then] = await Promise.all([
    Promise.all(gauges.map((s) => whole(s).then((m): Report => ({ s, m }), () => null))).then((r) => r.filter((x): x is Report => x !== null)),
    (async () => {
      if (gridded) {
        const j = await turn(() => getJson<{ data: Grid[] }>(`${IEM}/iemre/multiday/${first}/${last}/${city.lat.toFixed(3)}/${city.lon.toFixed(3)}/json`, { timeout: 30_000 }));
        for (const g of j.data) {
          const d = days.get(g.date);
          if (!d) continue;
          Object.assign(d, { high: g.daily_high_f, low: g.daily_low_f, usual: g.climate_daily_precip_in, usualHigh: g.climate_daily_high_f, usualLow: g.climate_daily_low_f });
          estimate.set(g.date, g.mrms_precip_in ?? g.daily_precip_in);
        }
      } else {
        const s = near.find((x) => x.flags.includes('a'));
        if (!s) throw new Error('no airport nearby');
        for (const [k, x] of await whole(s)) { const d = days.get(k); if (d) { d.high = x.max_tmpf; d.low = x.min_tmpf; } estimate.set(k, x.precip); }
      }
      if (![...days.values()].some((d) => d.high !== null)) throw new Error('no daily records');
    })(),
    usualSnow(city),
    before().catch((e) => { console.warn('last year', e); return null; }),
  ]);
  if (normal) for (const [k, d] of days) d.usualSnow = normal.on(k);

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
    const prior = got.get(shift(k, -1))?.from;
    const r = prior && reports.find((x) => x.s.name === prior.name && x.s.miles === prior.miles);
    d.water = e && r && !r.s.flags.includes('n') && r.m.get(k)?.precip ? afterSeven(e, [7, 17]) : e;
  }
  const main = [...count.values()].sort((a, b) => b.n - a.n)[0]?.from ?? null;
  const result = (snow: Pick<Year, 'snowState' | 'snowFrom' | 'snowObservers' | 'snowEstimated' | 'noaa'>): Year =>
    ({ v: FORM, at: Date.now(), year: Number(first.slice(0, 4)), end: last, ...summarize([...days.values()]), snowYear: normal?.year ?? null, average: overall([...days.values()], then), gaugeDays: got.size, gauge: main, gridded, ...snow });
  const none = { snowFrom: null, snowObservers: 0, snowEstimated: 0, noaa: readCache<Year>(`year.${city.id}`)?.noaa ?? {} }; // still good when the rest of what is saved is from an older version
  onPartial(result({ ...none, snowState: 'loading' }));
  const month = await recent();
  for (const x of month) { const d = days.get(x.key); if (d && x.water !== null) d.water = x.water < 0.005 ? 0 : x.water; }
  const out = result(await yearSnow(city, keys, days, estimate, reports, near, whole, none.noaa, month).then((x) => ({ ...x, snowState: 'ready' as const }), (e) => { console.warn('snow for the year', e); return { ...none, snowState: 'failed' as const }; }));
  writeCache(`year.${city.id}`, out);
  return out;
}

/** Fills in each day's new snow, using the same rule as the past month: a reliable observer within 10 miles, otherwise NOAA. */
async function yearSnow(city: City, keys: string[], days: Map<string, YearDay>, estimate: Map<string, number | null>, have: Report[], near: Station[], whole: (s: Station) => Promise<Map<string, Daily>>, saved: Record<string, number>, recent: HistDay[]): Promise<Pick<Year, 'snowFrom' | 'snowObservers' | 'snowEstimated' | 'noaa'>> {
  const gridded = city.state !== 'AK' && city.state !== 'HI';
  const reach = gridded ? SNOW_MILES : 40;
  const last = keys[keys.length - 1]!;
  const mornings = [...keys, shift(last, 1)];
  /** Whether a morning's report could hold any snow. Warm or dry days need no one to say there was none. */
  const possible = (k: string): boolean => [shift(k, -1), k].some((x) => { const d = days.get(x); return !!d && (d.low === null || (d.low <= 38 && (!gridded || (estimate.get(x) ?? 1) > 0))); });
  const cold = mornings.filter(possible);

  const reports = have.map((r) => ({ s: r.s, m: new Map(r.m) }));
  const others = near.filter((s) => /[mn]/.test(s.flags) && s.miles <= reach && !reports.some((r) => r.s.id === s.id));
  for (let i = 0; i < Math.min(others.length, 9); i += 3) {
    // Several observers are needed to tell when one of them is wrong.
    if (reports.length >= 3 && cold.filter((k) => reports.some((r) => r.m.get(k)?.snow != null)).length >= cold.length - 1) break;
    const more = await Promise.all(others.slice(i, i + 3).map((s) => whole(s).then((m) => ({ s, m }), () => null)));
    reports.push(...more.filter((r) => r !== null));
  }
  // Many observers leave snow blank from spring to fall, which must not make them look unreliable.
  for (const { m } of reports) for (const k of mornings) {
    const d = m.get(k);
    if (d && d.snow === null && !possible(k)) m.set(k, { ...d, snow: 0 });
  }
  const got = measuredSnow(reports, keys, undefined, reach);
  const used = new Map<string, Place>();
  const done = new Set<string>();
  let estimated = 0;
  for (const x of recent) {
    const d = days.get(x.key);
    if (!d || x.snow === null) continue;
    done.add(x.key);
    d.snow = x.snow < 0.05 ? 0 : x.snow;
    if (d.snow) { if (x.snowBy) used.set(x.snowBy.name, x.snowBy); else estimated++; }
  }
  for (const [k, g] of got) {
    if (done.has(k)) continue;
    days.get(k)!.snow = g.v < 0.05 ? 0 : g.v;
    if (g.v >= 0.05) used.set(g.from.name, g.from);
  }

  const noaa: Record<string, number> = {};
  if (gridded) {
    const need = keys.filter((k) => !got.has(k) && !done.has(k));
    const settled = shift(last, -5);
    const m = new Map<string, Daily>();
    await Promise.all([...new Set(need.flatMap((k) => [k, shift(k, 1)]))].map(async (k) => {
      const snow = !possible(k) ? 0 : saved[k] ?? await noaaMorning(city, k);
      if (snow !== null && k <= settled && possible(k)) noaa[k] = snow;
      m.set(k, { date: k, max_tmpf: null, min_tmpf: null, precip: null, snow });
    }));
    const est = dayTotals({ s: { name: 'NOAA', miles: 0, net: '', id: '', flags: 'm' }, m }, 'snow', keys, undefined);
    for (const k of need) { const v = est.get(k) ?? null; days.get(k)!.snow = v !== null && v < 0.05 ? 0 : v; if (v !== null && v >= 0.05) estimated++; }
  } else for (const [k, d] of days) if (d.snow === null && !possible(k) && !possible(shift(k, 1))) d.snow = 0;
  const from = [...used.values()].sort((a, b) => a.miles - b.miles);
  return { snowFrom: from[0] ?? null, snowObservers: from.length, snowEstimated: estimated, noaa };
}
