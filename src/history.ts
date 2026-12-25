import { recordTurn, turn } from './gate';
import { IEM, getJson } from './net';
import { usualSnow } from './normals';
import { readCache, writeCache, type City } from './store';
import { DAY, HOUR, dayKey } from './time';

const SPAN = 30;
/** Weather services write a trace, too little to measure, as this tiny amount. */
const TRACE = 0.0001;

export interface HistDay {
  key: string; high: number | null; low: number | null; usualHigh: number | null; usualLow: number | null;
  /** Rain plus melted snow and ice, in inches: from a rain gauge when one nearby reported, otherwise the estimate. */
  water: number | null; usualWater: number | null;
  /** The gauge behind `water`. Null when it is the estimate, or nothing at all. */
  gauge: Place | null;
  /** Worked out for the exact spot from radar and gauges. */
  estimate: number | null;
  snow: number | null; usualSnow: number | null;
  /** Who measured `snow`. Null when it is NOAA's estimate, or nothing at all. */
  snowBy: Place | null;
  ice: number | null; iceAt: Place | null;
  seen: string[];
}
export interface Place { name: string; miles: number }
export interface History { v: number; at: number; end: string; days: HistDay[]; gridded: boolean; waterFrom: Place | null; rainFrom: Place[]; snowFrom: Place[]; airport: Place | null; failed: string[]; /** Usual snow in a whole year. */ snowYear: number | null; /** Rain, snow and ice are still on their way. */ partial?: boolean }
export interface Station extends Place { net: string; id: string; flags: string }

export const miles = (a: { lat: number; lon: number }, lat: number, lon: number): number => {
  const r = Math.PI / 180;
  return 3959 * Math.hypot((lon - a.lon) * r * Math.cos(((a.lat + lat) / 2) * r), (lat - a.lat) * r);
};
const NETS: Record<string, string> = { C: 'COCORAHS', O: 'COOP', A: 'ASOS' };
export function parseStations(text: string, at: { lat: number; lon: number }): Station[] {
  return text.split('\n').filter(Boolean).map((l) => {
    const [n, id, lat, lon, name, flags] = l.split('|') as [string, string, string, string, string, string];
    return { net: `${n.slice(1)}_${NETS[n[0]!]}`, id, name, flags, miles: miles(at, Number(lat), Number(lon)) };
  }).sort((a, b) => a.miles - b.miles);
}
export const stationFile = (lat: number, lon: number): string => `${Math.floor(lat / 4)}_${Math.floor(lon / 4)}.txt`;

/** The last complete days before today, oldest first. Works on calendar dates, so clock changes cannot skip or repeat one. */
export function pastDays(now: number, tz: string, n = SPAN): string[] {
  const today = Date.parse(`${dayKey(now, tz)}T12:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(today - (n - i) * DAY).toISOString().slice(0, 10));
}
export const shift = (key: string, d: number): string => new Date(Date.parse(`${key}T12:00:00Z`) + d * DAY).toISOString().slice(0, 10);

const WORDS: [RegExp, string][] = [[/TS/, 'Thunder'], [/FZ(RA|DZ)/, 'Freezing rain'], [/PL/, 'Sleet'], [/SN|SG/, 'Snow'], [/GR/, 'Hail'], [/(?<!FZ)(RA|DZ)/, 'Rain'], [/(^|[ +-])(FZ)?FG/, 'Fog']];
export interface AirportDay { ice: number; seen: Set<string>; /** Hours with snow, and with anything falling, before 7 AM and after. */ snow: [number, number]; wet: [number, number]; /** Lowest temperature on the calendar day, and from 7 PM until 10 AM the next morning. */ low: number | null; night: number | null }
/** Adds up hourly airport reports: what fell, when, how much ice built up, and how cold it got. */
export function parseAirport(csv: string): Map<string, Map<string, AirportDay>> {
  const out = new Map<string, Map<string, AirportDay>>();
  const [head = '', ...rows] = csv.split('\n');
  if (!head.startsWith('station,valid')) throw new Error('unexpected airport reports');
  for (const r of rows) {
    const [id, valid, wx = '', ice = '', temp = ''] = r.trim().split(',');
    if (!id || !valid) continue;
    let days = out.get(id);
    if (!days) out.set(id, (days = new Map()));
    const key = valid.slice(0, 10);
    const at = (k: string): AirportDay => { let x = days!.get(k); if (!x) days!.set(k, (x = { ice: 0, seen: new Set(), snow: [0, 0], wet: [0, 0], low: null, night: null })); return x; };
    const d = at(key), hour = Number(valid.slice(11, 13));
    if (temp) {
      const f = Number(temp);
      d.low = Math.min(d.low ?? f, f);
      if (hour >= 19 || hour < 10) { const n = hour >= 19 ? d : at(shift(key, -1)); n.night = Math.min(n.night ?? f, f); }
    }
    d.ice += Number(ice) || 0; // "T" is a trace and adds nothing
    for (const [re, word] of WORDS) if (re.test(wx)) d.seen.add(word);
    const half = hour < 7 ? 0 : 1;
    if (/SN|SG|PL/.test(wx)) d.snow[half]++;
    if (/RA|DZ|SN|SG|PL|UP|GR/.test(wx)) d.wet[half]++;
  }
  // Frost, wet snow and faults also trip the ice sensor, so it counts only on days the airport reported freezing rain.
  for (const days of out.values()) for (const d of days.values()) if (!d.seen.has('Freezing rain')) d.ice = 0;
  return out;
}

/** A 7 AM report covers the previous 24 hours. This picks the calendar day when most of it fell, using airport reports. */
export function dayOfReport(date: string, kind: 'snow' | 'wet', airport: Map<string, AirportDay> | undefined): string {
  const before = shift(date, -1);
  return (airport?.get(date)?.[kind][0] ?? 0) > (airport?.get(before)?.[kind][1] ?? 0) ? date : before;
}

export interface Daily { date: string; max_tmpf: number | null; min_tmpf: number | null; precip: number | null; snow: number | null }
export interface Report { s: Station; m: Map<string, Daily> }
/**
 * How far away a rain gauge can be and still beat the radar estimate. Checked against a year of volunteer gauges around 15 US
 * cities: a gauge within 3 miles was usually closer to the truth, about even at 3 to 4, and radar was clearly better beyond.
 */
export const GAUGE_MILES = 3;
/** Alaska and Hawaii have no estimate to fall back on, only the nearest airport. */
export const GAUGE_MILES_NO_RADAR = 10;

type Kind = 'wet' | 'snow';
/** One observer's rain or snow by calendar day. Days the reports do not fully cover are left out. */
export function dayTotals({ s, m }: Report, kind: Kind, keys: string[], hours: Map<string, AirportDay> | undefined): Map<string, number> {
  const out = new Map<string, number>();
  const read = (k: string): number | null => m.get(k)?.[kind === 'wet' ? 'precip' : 'snow'] ?? null;
  if (s.flags.includes('n')) { // counts midnight to midnight, like the calendar
    for (const k of keys) { const v = read(k); if (v !== null) out.set(k, v); }
    return out;
  }
  const sum = new Map<string, number>();
  for (const k of [...keys, shift(keys[keys.length - 1]!, 1)]) {
    const v = read(k);
    if (v) { const day = dayOfReport(k, kind, hours); sum.set(day, (sum.get(day) ?? 0) + v); }
  }
  for (const k of keys) {
    const early = !hours || (hours.get(k)?.[kind][0] ?? 0) > 0; // what fell before 7 AM is in that same morning's report
    if (read(shift(k, 1)) !== null && (!early || read(k) !== null)) out.set(k, Math.round((sum.get(k) ?? 0) * 10000) / 10000);
  }
  return out;
}

/**
 * Measured rain for each day. Volunteers skip days, often the wet ones, so the nearest gauge with a nearly complete month
 * leads and the others only fill its gaps. A gauge that caught next to nothing while the estimate shows real rain is ignored.
 */
export function measuredRain(reports: Report[], keys: string[], hours: Map<string, AirportDay> | undefined, estimate: Map<string, number | null>, reach = GAUGE_MILES): Map<string, { v: number; from: Place }> {
  // A slipped decimal point shows up as far more rain than the estimate has for that day and the days beside it.
  const believable = (k: string, v: number): boolean => {
    const around = [-1, 0, 1].map((n) => estimate.get(shift(k, n)) ?? null);
    return around[1] === null || v <= around.reduce<number>((a, e) => a + (e ?? 0), 0) * 5 + 2;
  };
  const near = reports.filter((r) => r.s.miles <= reach).sort((a, b) => a.s.miles - b.s.miles)
    .map((r) => ({ from: { name: r.s.name, miles: r.s.miles }, days: new Map([...dayTotals(r, 'wet', keys, hours)].filter(([k, v]) => believable(k, v))) }))
    .filter(({ days }) => {
      let caught = 0, expected = 0;
      for (const [k, v] of days) { const e = estimate.get(k); if (e != null) { caught += v; expected += e; } }
      return expected < 0.25 || caught >= expected / 4;
    });
  const steady = (g: { days: Map<string, number> }): boolean => g.days.size >= keys.length * 0.9;
  const order = [...near.filter(steady), ...near.filter((g) => !steady(g))];
  const out = new Map<string, { v: number; from: Place }>();
  for (const k of keys) {
    const g = order.find((x) => x.days.has(k));
    if (g) out.set(k, { v: Math.round(g.days.get(k)! * 10000) / 10000, from: g.from });
  }
  return out;
}

/**
 * How far away a snow observer can be and still beat NOAA's estimate. Checked against last winter's volunteer reports in snowy
 * parts of the US: observers held up well to about 10 miles, and past that even a rough estimate came closer to the truth.
 */
export const SNOW_MILES = 10;

/**
 * Measured snow for each day, from the nearest observer who reports steadily, with others filling the gaps. An observer whose
 * total is far below several neighbors is ignored, and so is a single reading far above all of them.
 */
export function measuredSnow(reports: Report[], keys: string[], hours: Map<string, AirportDay> | undefined, reach = SNOW_MILES): Map<string, { v: number; from: Place }> {
  const all = reports.map((r) => ({ from: { name: r.s.name, miles: r.s.miles }, days: dayTotals(r, 'snow', keys, hours) })).sort((a, b) => a.from.miles - b.from.miles);
  const around = (g: typeof all[number], k: string): number[] => all.filter((o) => o !== g && o.from.miles <= 25).flatMap((o) => { const v = [-1, 0, 1].flatMap((n) => o.days.get(shift(k, n)) ?? []); return v.length ? [v.reduce((a, x) => a + x, 0)] : []; });
  const near = all.filter((g) => g.from.miles <= reach).map((g) => ({ from: g.from, days: new Map([...g.days].filter(([k, v]) => { const o = around(g, k); return o.length < 2 || v <= Math.max(...o) * 4 + 6; })) }))
    .filter((g) => {
      const ratios = all.filter((o) => o.from.name !== g.from.name && o.from.miles <= 15).flatMap((o) => {
        let mine = 0, theirs = 0;
        for (const [k, v] of g.days) { const t = o.days.get(k); if (t !== undefined) { mine += v; theirs += t; } }
        return theirs >= 2 ? [mine / theirs] : [];
      });
      return ratios.length < 2 || ratios.some((r) => r >= 0.25);
    });
  const steady = (g: { days: Map<string, number> }): boolean => g.days.size >= keys.length * 0.9;
  const order = [...near.filter(steady), ...near.filter((g) => !steady(g))];
  const out = new Map<string, { v: number; from: Place }>();
  for (const k of keys) { const g = order.find((x) => x.days.has(k)); if (g) out.set(k, { v: g.days.get(k)!, from: g.from }); }
  return out;
}

/**
 * The low of the night after each day, which is what people mean by "50 tonight". Daily records run midnight to midnight, so
 * each night takes the next day's record, corrected when the nearby airport shows that day was coldest at some other hour.
 */
export function nightLows(keys: string[], lows: Map<string, number>, hours: Map<string, AirportDay> | undefined): Map<string, number> {
  const apart = [...lows].flatMap(([k, v]) => { const a = hours?.get(k)?.low; return a != null ? [v - a] : []; }).sort((a, b) => a - b);
  const usual = apart.length ? apart[apart.length >> 1]! : 0; // how much colder this spot usually is than the airport
  const out = new Map<string, number>();
  for (const k of keys) {
    const next = shift(k, 1), record = lows.get(next), night = hours?.get(k)?.night, whole = hours?.get(next)?.low;
    if (record !== undefined) out.set(k, night != null && whole != null ? record + (night - whole) : record);
    else if (night != null) out.set(k, night + usual); // last night, before its record is in
  }
  return out;
}

/** The share of a day's rain that fell after 7 AM, going by how many hours the airport had rain before and after. */
export function afterSeven(amount: number, wet: [number, number] = [0, 0]): number {
  const all = wet[0] + wet[1];
  return all ? Math.round((amount * wet[1] * 1000) / all) / 1000 : amount;
}

async function stationDays(s: Station, dates: string[]): Promise<Map<string, Daily>> {
  const months = [...new Set(dates.map((k) => k.slice(0, 7)))];
  const got = await Promise.all(months.map((m) => recordTurn(() => getJson<{ data: Daily[] }>(`${IEM}/api/1/daily.json?station=${encodeURIComponent(s.id)}&network=${s.net}&year=${m.slice(0, 4)}&month=${Number(m.slice(5))}`))));
  return new Map(got.flatMap((j) => j.data.map((d) => [d.date, d] as const)));
}

export interface Grid { date: string; mrms_precip_in: number | null; daily_precip_in: number | null; daily_high_f: number | null; daily_low_f: number | null; climate_daily_high_f: number | null; climate_daily_low_f: number | null; climate_daily_precip_in: number | null }

/** NOAA's estimate of the new snow in the 24 hours before 7 AM or so on one date, in inches. */
export const noaaMorning = async (city: City, date: string): Promise<number | null> =>
  (await recordTurn(() => getJson<{ data: { snow_12z_in: number | null }[] }>(`${IEM}/iemre/daily/${date}/${city.lat.toFixed(3)}/${city.lon.toFixed(3)}/json`))).data[0]?.snow_12z_in ?? null;

/** Goes up when the saved form changes, so a phone does not show figures worked out the old way. */
const FORM = 6;
export const cachedHistory = (city: City): History | null => {
  const x = readCache<History>(`hist.${city.id}`);
  return x?.v === FORM ? x : null;
};
export const isCurrent = (x: History, city: City, now = Date.now()): boolean =>
  !x.partial && x.end === pastDays(now, city.tz, 1)[0] && !x.failed.length && now - x.at < 3 * HOUR;

/** The past month for one place: rain from a close gauge or radar, snow from observers or NOAA, ice from airport sensors. */
export async function loadHistory(city: City, onPartial: (x: History) => void = () => {}): Promise<History> {
  const keys = pastDays(Date.now(), city.tz);
  const first = keys[0]!, last = keys[keys.length - 1]!;
  const failed: string[] = [];
  const blank = (key: string): HistDay => ({ key, high: null, low: null, usualHigh: null, usualLow: null, water: null, usualWater: null, snow: null, usualSnow: null, snowBy: null, ice: null, iceAt: null, gauge: null, estimate: null, seen: [] });
  const days = new Map(keys.map((k) => [k, blank(k)]));

  // Morning reports run one day past the end, since today's covers most of yesterday.
  const mornings = [...keys, shift(last, 1)];
  const near = getJson<string>(`../stations/${stationFile(city.lat, city.lon)}`, { text: true }).then((t) => parseStations(t, city));
  // Alaska and Hawaii are outside the grid, so the nearest airport stands in for it there.
  const gridded = city.state !== 'AK' && city.state !== 'HI';
  const reach = gridded ? GAUGE_MILES : GAUGE_MILES_NO_RADAR;
  let waterFrom: Place | null = null;
  /** Midnight-to-midnight lows from the daily records. */
  const lows = new Map<string, number>();
  const setLows = (hours?: Map<string, AirportDay>): void => { const n = nightLows(keys, lows, hours); for (const [k, d] of days) d.low = n.get(k) ?? null; };
  const water = async (): Promise<void> => {
    if (gridded) {
      const j = await turn(() => getJson<{ data: Grid[] }>(`${IEM}/iemre/multiday/${first}/${last}/${city.lat.toFixed(3)}/${city.lon.toFixed(3)}/json`));
      for (const g of j.data) {
        if (g.daily_low_f !== null) lows.set(g.date, g.daily_low_f);
        const d = days.get(g.date);
        if (d) Object.assign(d, { high: g.daily_high_f, usualHigh: g.climate_daily_high_f, usualLow: g.climate_daily_low_f, estimate: g.mrms_precip_in ?? g.daily_precip_in, usualWater: g.climate_daily_precip_in });
      }
    } else {
      const s = (await near).find((x) => x.flags.includes('a'));
      if (!s) throw new Error('no airport nearby');
      for (const [k, x] of await stationDays(s, mornings)) { if (x.min_tmpf !== null) lows.set(k, x.min_tmpf); const d = days.get(k); if (d) { d.high = x.max_tmpf; d.water = x.precip; } }
      waterFrom = { name: s.name, miles: s.miles };
    }
    if (![...days.values()].some((d) => d.water !== null || d.estimate !== null || d.high !== null)) throw new Error('no daily records');
    setLows();
  };

  const used = new Map<string, Place>();
  const reports: Report[] = [];
  const observers = async (): Promise<void> => {
    const obs = (await near).filter((s) => /[mn]/.test(s.flags) && s.miles <= 40);
    const covered = (n: number): boolean => n >= mornings.length - 1;
    // Three at a time, nearest first, until nearly every day has snow and every gauge close enough has been asked.
    for (let i = 0; i < Math.min(obs.length, 9); i += 3) {
      const got = await Promise.all(obs.slice(i, i + 3).map((s) => stationDays(s, mornings).then((m) => ({ s, m }), () => null)));
      reports.push(...got.filter((r): r is Report => r !== null));
      if (covered(mornings.filter((k) => reports.some((r) => r.m.get(k)?.snow != null)).length) && (obs[i + 3]?.miles ?? Infinity) > reach) break;
    }
    if (obs.length && !reports.length) throw new Error('no observer reports');
  };
  /** Fills in snow from the nearest observers at any distance, for places without an estimate. */
  const assignAnySnow = (hours: Map<string, AirportDay> | undefined): void => {
    const pick = (flag: string, k: string): { s: Station; v: number } | null => {
      for (const { s, m } of reports) { const v = m.get(k)?.snow; if (s.flags.includes(flag) && v != null) return { s, v }; }
      return null;
    };
    const dawn = new Map<string, { s: Station; v: number }>();
    for (const k of mornings) {
      const r = pick('m', k);
      if (!r) continue;
      const day = r.v > 0 ? dayOfReport(k, 'snow', hours) : shift(k, -1);
      for (const t of new Set([shift(k, -1), day])) dawn.set(t, { s: r.s, v: (dawn.get(t)?.v ?? 0) + (t === day ? r.v : 0) });
    }
    for (const k of keys) {
      const a = pick('n', k), b = dawn.get(k) ?? null;
      const best = a && b ? (a.s.miles <= b.s.miles ? a : b) : a ?? b;
      if (!best) continue;
      const d = days.get(k)!;
      if (d.snow !== null) continue;
      d.snow = Math.round(best.v * 10000) / 10000;
      d.snowBy = { name: best.s.name, miles: best.s.miles };
      used.set(best.s.id, { name: best.s.name, miles: best.s.miles });
    }
  };

  /** NOAA's snowfall analysis comes one morning at a time, so only mornings when snow was possible are requested. */
  const noaaSnow = async (hours: Map<string, AirportDay> | undefined, need: string[]): Promise<Report> => {
    const m = new Map<string, Daily>();
    const possible = (k: string): boolean => {
      if (reports.some((r) => (r.m.get(k)?.snow ?? 0) > 0)) return true;
      return [shift(k, -1), k].some((x) => { const h = hours?.get(x), low = lows.get(x); return h ? h.snow[0] + h.snow[1] > 0 : low === undefined || (low <= 38 && (days.get(x)?.estimate ?? 1) > 0); });
    };
    await Promise.all([...new Set(need.flatMap((k) => [k, shift(k, 1)]))].map(async (k) => {
      const v = possible(k) ? await noaaMorning(city, k) : 0;
      m.set(k, { date: k, max_tmpf: null, min_tmpf: null, precip: null, snow: v });
    }));
    return { s: { name: 'NOAA', miles: 0, net: '', id: '', flags: 'm' }, m };
  };
  const assignSnow = async (hours: Map<string, AirportDay> | undefined): Promise<void> => {
    if (!gridded) return assignAnySnow(hours);
    for (const [k, g] of measuredSnow(reports, keys, hours)) { const d = days.get(k)!; d.snow = g.v; d.snowBy = g.from; used.set(g.from.name, g.from); }
    const need = keys.filter((k) => days.get(k)!.snow === null);
    if (!need.length) return;
    try {
      const est = dayTotals(await noaaSnow(hours, need), 'snow', keys, hours);
      for (const k of need) days.get(k)!.snow = est.get(k) ?? null;
    } catch (e) { console.warn('snow estimate', e); failed.push('snow estimate'); } // a distant observer would be a worse answer than none
  };

  /** The part of a day's estimate that the gauge used for the day before has not already counted in its 7 AM report. */
  const uncounted = (k: string, estimate: number | null, dayBefore: Place | null | undefined, hours: Map<string, AirportDay> | undefined): number | null => {
    const r = dayBefore && reports.find((x) => x.s.name === dayBefore.name && x.s.miles === dayBefore.miles);
    if (!estimate || !r || r.s.flags.includes('n') || !r.m.get(k)?.precip || dayOfReport(k, 'wet', hours) === k) return estimate;
    return afterSeven(estimate, hours?.get(k)?.wet);
  };
  const rainUsed = new Map<string, Place>();
  const assignRain = (hours: Map<string, AirportDay> | undefined): void => {
    const got = measuredRain(reports, keys, hours, new Map([...days].map(([k, d]) => [k, d.estimate ?? d.water])), reach);
    for (const [k, d] of days) {
      const g = got.get(k);
      if (g) { d.water = g.v; d.gauge = g.from; rainUsed.set(g.from.name, g.from); } else d.water ??= uncounted(k, d.estimate, got.get(shift(k, -1))?.from, hours);
    }
  };

  let airport: Place | null = null;
  let hours: Map<string, AirportDay> | undefined;
  const ice = async (): Promise<void> => {
    const ap = (await near).filter((s) => s.flags.includes('a') && s.miles <= 50).slice(0, 3);
    if (!ap.length) return;
    const [y1, m1, d1] = first.split('-'), [y2, m2, d2] = shift(last, 2).split('-');
    const byStation = parseAirport(await turn(() => getJson<string>(`${IEM}/cgi-bin/request/asos.py?${ap.map((s) => `station=${s.id}`).join('&')}&data=wxcodes&data=ice_accretion_1hr&data=tmpf`
      + `&year1=${y1}&month1=${m1}&day1=${d1}&year2=${y2}&month2=${m2}&day2=${d2}&tz=${encodeURIComponent(city.tz)}&format=onlycomma&latlon=no&missing=empty&trace=T&report_type=3`, { text: true, timeout: 30_000 })));
    for (const s of ap) {
      const m = byStation.get(s.id);
      if (!m) continue;
      hours ??= m;
      airport ??= { name: s.name, miles: s.miles };
      for (const [k, r] of m) {
        const d = days.get(k);
        if (!d) continue;
        if (!d.seen.length) d.seen = [...r.seen];
        // Not every airport has an ice sensor, so a farther one can fill in.
        if (!d.ice) { d.ice = Math.round(r.ice * 100) / 100; if (d.ice || !d.iceAt) d.iceAt = { name: s.name, miles: s.miles }; }
      }
    }
  };

  let snowYear: number | null = null;
  const snowNormals = usualSnow(city).then((n) => { snowYear = n?.year ?? null; return n; });
  const part = (label: string, p: Promise<void>): Promise<void> => p.catch((e) => { console.warn(label, e); failed.push(label); });
  const byDistance = (m: Map<string, Place>): Place[] => [...m.values()].sort((a, b) => a.miles - b.miles);
  const result = (partial?: boolean): History => ({ v: FORM, at: Date.now(), end: last, days: [...days.values()], gridded, waterFrom, rainFrom: byDistance(rainUsed), snowFrom: byDistance(used), airport, failed, snowYear, partial });
  await Promise.all([part('temperatures and rain', water().then(async () => { await snowNormals; if (gridded) onPartial(structuredClone(result(true))); })), part('ice', ice()), part('rain gauge and snow', observers())]);
  if (failed.length === 3) throw new Error('weather history is not responding');
  setLows(hours);
  await assignSnow(hours);
  assignRain(hours);
  const usual = await snowNormals;
  if (usual) for (const [k, d] of days) d.usualSnow = usual.on(k);
  const out = result();
  // A partial answer must not replace a complete one saved earlier the same day.
  const old = cachedHistory(city);
  if (failed.length && old?.end === last && old.failed.length < failed.length) return old;
  writeCache(`hist.${city.id}`, out);
  return out;
}

export interface Total { sum: number; missing: number; trace: boolean }
export function total(days: HistDay[], k: 'water' | 'snow' | 'ice'): Total {
  const v = days.map((d) => d[k]);
  const sum = v.reduce<number>((a, x) => a + (x !== null && x > TRACE * 2 ? x : 0), 0);
  return { sum, missing: v.filter((x) => x === null).length, trace: sum === 0 && v.some((x) => x !== null && x > 0) };
}
/** "0.81 in", "Trace" or "None". Snow is measured to the tenth of an inch, the rest to the hundredth. */
export function inches(v: number | null, places: 1 | 2): string {
  if (v === null) return 'No report';
  if (v === 0) return 'None';
  return v < 0.5 / 10 ** places ? 'Trace' : `${v.toFixed(places)} in`;
}
