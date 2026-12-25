import { limiter } from './gate';
import { getJson } from './net';
import { readCache, writeCache, type City } from './store';
import { DAY, HOUR, dayKey } from './time';

const IEM = 'https://mesonet.agron.iastate.edu';
export const SPAN = 30;
/** Weather services write a trace, too little to measure, as this tiny amount. */
const TRACE = 0.0001;

export interface HistDay {
  key: string; high: number | null; low: number | null; usualHigh: number | null; usualLow: number | null;
  /** Rain plus melted snow and ice, in inches. */
  water: number | null; usualWater: number | null;
  snow: number | null; ice: number | null;
  /** The nearest observer's own rain gauge, for comparison. */
  gauge: number | null;
  seen: string[];
}
export interface Place { name: string; miles: number }
export interface History { at: number; end: string; days: HistDay[]; gridded: boolean; waterFrom: Place | null; snowFrom: Place[]; airport: Place | null; failed: string[]; /** Snow and ice are still on their way. */ partial?: boolean }
export interface Station extends Place { net: string; id: string; flags: string }

const miles = (a: { lat: number; lon: number }, lat: number, lon: number): number => {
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
const shift = (key: string, d: number): string => new Date(Date.parse(`${key}T12:00:00Z`) + d * DAY).toISOString().slice(0, 10);

const WORDS: [RegExp, string][] = [[/TS/, 'Thunder'], [/FZ(RA|DZ)/, 'Freezing rain'], [/PL/, 'Sleet'], [/SN|SG/, 'Snow'], [/GR/, 'Hail'], [/(?<!FZ)(RA|DZ)/, 'Rain'], [/(^|[ +-])(FZ)?FG/, 'Fog']];
export interface AirportDay { ice: number; seen: Set<string>; /** Hours with snow, and with anything falling, before 7 AM and after. */ snow: [number, number]; wet: [number, number] }
/** Adds up hourly airport reports: what fell, when, and how much ice built up. */
export function parseAirport(csv: string): Map<string, Map<string, AirportDay>> {
  const out = new Map<string, Map<string, AirportDay>>();
  const [head = '', ...rows] = csv.split('\n');
  if (!head.startsWith('station,valid')) throw new Error('unexpected airport reports');
  for (const r of rows) {
    const [id, valid, wx = '', ice = ''] = r.trim().split(',');
    if (!id || !valid) continue;
    let days = out.get(id);
    if (!days) out.set(id, (days = new Map()));
    const key = valid.slice(0, 10);
    let d = days.get(key);
    if (!d) days.set(key, (d = { ice: 0, seen: new Set(), snow: [0, 0], wet: [0, 0] }));
    d.ice += Number(ice) || 0; // "T" is a trace and adds nothing
    for (const [re, word] of WORDS) if (re.test(wx)) d.seen.add(word);
    const half = Number(valid.slice(11, 13)) < 7 ? 0 : 1;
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

// The server turns away visitors who ask for more than a few things at once.
const turn = limiter(2);

interface Daily { date: string; max_tmpf: number | null; min_tmpf: number | null; precip: number | null; snow: number | null }
async function stationDays(s: Station, dates: string[]): Promise<Map<string, Daily>> {
  const out = new Map<string, Daily>();
  for (const m of new Set(dates.map((k) => k.slice(0, 7)))) {
    const j = await turn(() => getJson<{ data: Daily[] }>(`${IEM}/api/1/daily.json?station=${encodeURIComponent(s.id)}&network=${s.net}&year=${m.slice(0, 4)}&month=${Number(m.slice(5))}`));
    for (const d of j.data) out.set(d.date, d);
  }
  return out;
}

interface Grid { date: string; mrms_precip_in: number | null; daily_precip_in: number | null; daily_high_f: number | null; daily_low_f: number | null; climate_daily_high_f: number | null; climate_daily_low_f: number | null; climate_daily_precip_in: number | null }

export const cachedHistory = (city: City): History | null => readCache<History>(`hist.${city.id}`);
export const isCurrent = (x: History, city: City, now = Date.now()): boolean =>
  !x.partial && x.end === pastDays(now, city.tz, 1)[0] && !x.failed.length && now - x.at < 3 * HOUR;

/** The past month for one place: rain from radar and gauges, snow from observers, ice from airport sensors. */
export async function loadHistory(city: City, onPartial: (x: History) => void = () => {}): Promise<History> {
  const keys = pastDays(Date.now(), city.tz);
  const first = keys[0]!, last = keys[keys.length - 1]!;
  const failed: string[] = [];
  const blank = (key: string): HistDay => ({ key, high: null, low: null, usualHigh: null, usualLow: null, water: null, usualWater: null, snow: null, ice: null, gauge: null, seen: [] });
  const days = new Map(keys.map((k) => [k, blank(k)]));

  const near = getJson<string>(`../stations/${stationFile(city.lat, city.lon)}`, { text: true }).then((t) => parseStations(t, city));
  // Alaska and Hawaii are outside the grid, so the nearest airport stands in for it there.
  const gridded = city.state !== 'AK' && city.state !== 'HI';
  let waterFrom: Place | null = null;
  const water = async (): Promise<void> => {
    if (gridded) {
      const j = await turn(() => getJson<{ data: Grid[] }>(`${IEM}/iemre/multiday/${first}/${last}/${city.lat.toFixed(3)}/${city.lon.toFixed(3)}/json`));
      for (const g of j.data) {
        const d = days.get(g.date);
        if (d) Object.assign(d, { high: g.daily_high_f, low: g.daily_low_f, usualHigh: g.climate_daily_high_f, usualLow: g.climate_daily_low_f, water: g.mrms_precip_in ?? g.daily_precip_in, usualWater: g.climate_daily_precip_in });
      }
    } else {
      const s = (await near).find((x) => x.flags.includes('a'));
      if (!s) throw new Error('no airport nearby');
      for (const [k, x] of await stationDays(s, keys)) { const d = days.get(k); if (d) { d.high = x.max_tmpf; d.low = x.min_tmpf; d.water = x.precip; } }
      waterFrom = { name: s.name, miles: s.miles };
    }
    if (![...days.values()].some((d) => d.water !== null || d.high !== null)) throw new Error('no daily records');
  };

  const used = new Map<string, Place>();
  // Morning reports run one day past the end, since today's covers most of yesterday.
  const mornings = [...keys, shift(last, 1)];
  type Report = { s: Station; m: Map<string, Daily> };
  const reports: Report[] = [];
  const observers = async (): Promise<void> => {
    const obs = (await near).filter((s) => /[mn]/.test(s.flags) && s.miles <= 40);
    // Three at a time, nearest first, until nearly every day is covered.
    for (let i = 0; i < Math.min(obs.length, 9); i += 3) {
      const got = await Promise.all(obs.slice(i, i + 3).map((s) => stationDays(s, mornings).then((m) => ({ s, m }), () => null)));
      reports.push(...got.filter((r): r is Report => r !== null));
      if (mornings.filter((k) => reports.some((r) => r.m.get(k)?.snow != null)).length >= mornings.length - 1) break;
    }
    if (obs.length && !reports.length) throw new Error('no observer reports');
  };
  /** Fills in one measurement from the nearest observers, once the airport reports can say when it fell. */
  const assign = (from: 'snow' | 'precip', to: 'snow' | 'gauge', hours: Map<string, AirportDay> | undefined, reach: number): void => {
    const pick = (flag: string, k: string): { s: Station; v: number } | null => {
      for (const { s, m } of reports) { const v = m.get(k)?.[from]; if (s.flags.includes(flag) && s.miles <= reach && v != null) return { s, v }; }
      return null;
    };
    const dawn = new Map<string, { s: Station; v: number }>();
    for (const k of mornings) {
      const r = pick('m', k);
      if (!r) continue;
      const day = r.v > 0 ? dayOfReport(k, from === 'snow' ? 'snow' : 'wet', hours) : shift(k, -1);
      for (const t of new Set([shift(k, -1), day])) dawn.set(t, { s: r.s, v: (dawn.get(t)?.v ?? 0) + (t === day ? r.v : 0) });
    }
    for (const k of keys) {
      const a = pick('n', k), b = dawn.get(k) ?? null;
      const best = a && b ? (a.s.miles <= b.s.miles ? a : b) : a ?? b;
      if (!best) continue;
      days.get(k)![to] = Math.round(best.v * 10000) / 10000;
      if (to === 'snow') used.set(best.s.id, { name: best.s.name, miles: best.s.miles });
    }
  };

  let airport: Place | null = null;
  let hours: Map<string, AirportDay> | undefined;
  const ice = async (): Promise<void> => {
    const ap = (await near).filter((s) => s.flags.includes('a') && s.miles <= 50).slice(0, 3);
    if (!ap.length) return;
    const [y1, m1, d1] = first.split('-'), [y2, m2, d2] = shift(last, 2).split('-');
    const byStation = parseAirport(await turn(() => getJson<string>(`${IEM}/cgi-bin/request/asos.py?${ap.map((s) => `station=${s.id}`).join('&')}&data=wxcodes&data=ice_accretion_1hr`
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
        if (!d.ice) d.ice = Math.round(r.ice * 100) / 100;
      }
    }
  };

  const part = (label: string, p: Promise<void>): Promise<void> => p.catch((e) => { console.warn(label, e); failed.push(label); });
  const result = (partial?: boolean): History => ({ at: Date.now(), end: last, days: [...days.values()], gridded, waterFrom, snowFrom: [...used.values()].sort((a, b) => a.miles - b.miles), airport, failed, partial });
  await Promise.all([part('temperatures and rain', water().then(() => { if (gridded) onPartial(structuredClone(result(true))); })), part('ice', ice()), part('snow', observers())]);
  assign('snow', 'snow', hours, 40);
  assign('precip', 'gauge', hours, 10);
  // Airport gauges in Alaska often miss snow, so a nearby observer's gauge is the better figure outside the grid.
  if (!gridded) for (const d of days.values()) d.water = d.gauge ?? d.water;
  if (failed.length === 3) throw new Error('weather history is not responding');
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
