import { parseAmounts, type Amount, type RawGrid } from './amounts';
import { parseGusts, type Gust } from './wind';
import { forceOf } from './force';
import { fullerIcon, wetterIcon, type Force } from './icons';
import { getJson } from './net';
import { DAY, HOUR, dayKey, sunUp } from './time';
import { snowSeason, usualSnow } from './normals';
import { readCache, writeCache, type City } from './store';

const API = 'https://api.weather.gov';
type Q = { value: number | null } | null | undefined;

export interface Hourly { t: number; end: number; temp: number; pop: number; wind: string; dir: string; icon: string; text: string; day: boolean; hum: number | null; dew: number | null; force?: Force }
export interface Period { name: string; t: number; end: number; day: boolean; temp: number; pop: number; wind: string; dir: string; icon: string; text: string; detail: string; /** How hard it rains or snows. */ force?: Force }
export interface Now { t: number; station: string; text: string; icon: string; temp: number; feels: number; hum: number | null; dew: number | null; wind: number | null; gust: number | null; dir: string; pressure: number | null; vis: number | null; estimated: boolean }
export interface Alert { id: string; event: string; area: string; severity: string; desc: string; instruction: string; ends: number; sender: string; /** Miles from the saved place to the alert area, when the place itself is outside it. */ near?: number }
/** The local forecast office responsible for a place. */
export interface Office { id: string; name: string }
export interface Weather { updated: number; now: Now | null; hourly: Hourly[]; daily: Period[]; alerts: Alert[]; issued: number; office?: Office; /** Missing from data saved by older versions. */ amounts?: Amount[]; /** Whether snow is usual there at this time of year. */ snowSeason?: boolean; gusts?: Gust[]; /** Today's daytime forecast, kept after it drops out of the list in the evening. */ today?: Period }

const num = (q: Q): number | null => (typeof q?.value === 'number' ? q.value : null);
const c2f = (c: number | null): number | null => (c === null ? null : (c * 9) / 5 + 32);
const scale = (v: number | null, k: number): number | null => (v === null ? null : v * k);
export const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = (deg: number | null): string => (deg === null ? '' : COMPASS[Math.round(deg / 22.5) % 16]!);

interface Points { properties: { cwa: string; county?: string | null; forecastZone?: string | null; forecast: string; forecastHourly: string; observationStations: string } }
interface PointInfo { at: number; office?: Office; zones?: string[]; forecast: string; hourly: string; stations: { id: string; name: string }[] }

async function pointInfo(city: City, fresh = false): Promise<PointInfo> {
  const hit = readCache<PointInfo>(`pt.${city.id}`);
  if (!fresh && hit?.office?.name && hit.zones && Date.now() - hit.at < 3 * DAY) return hit;
  // These addresses rarely change, so old ones are far better than no forecast when the lookup is down.
  return askPoint(city).catch((e) => { if (hit && !fresh) return hit; throw e; });
}
async function askPoint(city: City): Promise<PointInfo> {
  const p = (await getJson<Points>(`${API}/points/${+city.lat.toFixed(4)},${+city.lon.toFixed(4)}`)).properties;
  const [st, name] = await Promise.all([
    getJson<{ features: { properties: { stationIdentifier: string; name: string } }[] }>(p.observationStations),
    // Only a label, so a slow answer must not hold up the forecast.
    getJson<{ name?: string }>(`${API}/offices/${p.cwa}`, { timeout: 4000, tries: 1 }).then((o) => o.name ?? '', () => ''),
  ]);
  const info: PointInfo = {
    at: Date.now(), office: { id: p.cwa, name: name.replace(/\s*\/\s*/g, '/') },
    zones: [p.county, p.forecastZone].flatMap((u) => (u ? [u.split('/').pop()!] : [])),
    forecast: p.forecast, hourly: p.forecastHourly,
    stations: st.features.slice(0, 4).map((f) => ({ id: f.properties.stationIdentifier, name: f.properties.name })),
  };
  writeCache(`pt.${city.id}`, info);
  return info;
}

export async function timeZoneAt(lat: number, lon: number): Promise<string> {
  return (await getJson<{ properties: { timeZone: string } }>(`${API}/points/${+lat.toFixed(4)},${+lon.toFixed(4)}`)).properties.timeZone;
}

interface RawPeriod { name: string; startTime: string; endTime: string; isDaytime: boolean; temperature: number; probabilityOfPrecipitation?: Q; relativeHumidity?: Q; dewpoint?: Q; windSpeed: string; windDirection: string; icon: string; shortForecast: string; detailedForecast: string }
interface RawForecast { properties: { updateTime: string; periods: RawPeriod[] } }

const base = (p: RawPeriod) => ({
  t: Date.parse(p.startTime), end: Date.parse(p.endTime), temp: p.temperature, pop: num(p.probabilityOfPrecipitation) ?? 0,
  wind: p.windSpeed ?? '', dir: p.windDirection ?? '', icon: p.icon ?? '', text: p.shortForecast, day: p.isDaytime,
});
/** weather.gov calls 6 AM to 6 PM day all year. This goes by the sun halfway through each hour, and words the sky to match. */
export function byTheSun<T extends { t: number; end: number; day: boolean; text: string }>(p: T, at: { lat: number; lon: number }): T {
  const day = sunUp((p.t + p.end) / 2, at, p.day);
  if (day === p.day) return p;
  return { ...p, day, text: day ? p.text.replace(/\bClear\b/, 'Sunny') : p.text.replace('Partly Sunny', 'Partly Cloudy').replace(/\bSunny\b/, 'Clear') };
}
const parseHourly = (r: RawForecast, city: City): Hourly[] =>
  r.properties.periods.map((p) => ({ ...byTheSun(base(p), city), hum: num(p.relativeHumidity), dew: c2f(num(p.dewpoint)) }));
const parseDaily = (r: RawForecast): Period[] =>
  r.properties.periods.map((p) => ({ ...base(p), name: p.name, detail: p.detailedForecast, icon: fullerIcon(wetterIcon(p.icon ?? ''), p.shortForecast, p.detailedForecast ?? '') }));

interface RawObs { properties: { timestamp: string; textDescription: string; icon: string | null } & Record<'temperature' | 'dewpoint' | 'windDirection' | 'windSpeed' | 'windGust' | 'barometricPressure' | 'seaLevelPressure' | 'visibility' | 'relativeHumidity' | 'windChill' | 'heatIndex', Q> }

/** Nearest station with a recent temperature. Stations often report blanks, so later ones are tried too. */
async function observe(info: PointInfo): Promise<Now | null> {
  for (const s of info.stations) {
    try {
      const o = (await getJson<RawObs>(`${API}/stations/${s.id}/observations/latest`)).properties;
      const temp = c2f(num(o.temperature));
      const t = Date.parse(o.timestamp);
      if (temp === null || Date.now() - t > 2 * HOUR) continue;
      return {
        t, station: s.name, text: o.textDescription ?? '', icon: o.icon ?? '', temp,
        feels: c2f(num(o.windChill)) ?? c2f(num(o.heatIndex)) ?? feelsLike(temp, scale(num(o.windSpeed), 0.621371) ?? 0, num(o.relativeHumidity)),
        hum: num(o.relativeHumidity), dew: c2f(num(o.dewpoint)),
        wind: scale(num(o.windSpeed), 0.621371), gust: scale(num(o.windGust), 0.621371), dir: compass(num(o.windDirection)),
        pressure: scale(num(o.seaLevelPressure) ?? num(o.barometricPressure), 0.0002953), vis: scale(num(o.visibility), 0.000621371), estimated: false,
      };
    } catch { /* try the next station */ }
  }
  return null;
}

/** How warm it feels, from the National Weather Service wind chill and heat index formulas. */
export function feelsLike(f: number, mph: number, hum: number | null): number {
  if (f <= 50 && mph >= 3) { const w = mph ** 0.16; return Math.min(f, 35.74 + 0.6215 * f - 35.75 * w + 0.4275 * f * w); }
  if (f >= 80 && hum !== null && hum >= 40) {
    const h = -42.379 + 2.04901523 * f + 10.14333127 * hum - 0.22475541 * f * hum - 0.00683783 * f * f - 0.05481717 * hum * hum + 0.00122874 * f * f * hum + 0.00085282 * f * hum * hum - 0.00000199 * f * f * hum * hum;
    return Math.max(f, h);
  }
  return f;
}

function fromHourly(p: Hourly | undefined): Now | null {
  if (!p) return null;
  return { t: p.t, station: '', text: p.text, icon: p.icon, temp: p.temp, feels: feelsLike(p.temp, parseInt(p.wind, 10) || 0, p.hum), hum: p.hum, dew: p.dew, wind: parseInt(p.wind, 10) || 0, gust: null, dir: p.dir, pressure: null, vis: null, estimated: true };
}

export interface RawAlert { properties: { id: string; event: string; areaDesc: string; severity: string; description: string | null; instruction: string | null; ends: string | null; expires: string; senderName: string; affectedZones: string[] }; geometry: GeoJSON.Geometry | null }
export const parseAlert = ({ properties: p }: RawAlert): Alert => ({
  id: p.id, event: p.event, area: p.areaDesc, severity: p.severity, desc: p.description ?? '', instruction: p.instruction ?? '',
  ends: Date.parse(p.ends ?? p.expires), sender: p.senderName,
});
const RANK: Record<string, number> = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3 };
export const bySeverity = (a: { severity: string }, b: { severity: string }): number => (RANK[a.severity] ?? 4) - (RANK[b.severity] ?? 4);

/** Miles from a spot to the edge of an alert area, or 0 inside it. */
export function milesTo(lat: number, lon: number, g: GeoJSON.Geometry): number {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const kx = 69.17 * Math.cos((lat * Math.PI) / 180), ky = 69.05;
  let best = Infinity;
  for (const [outer = []] of polys) {
    let inside = false;
    for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
      const ax = (outer[i]![0]! - lon) * kx, ay = (outer[i]![1]! - lat) * ky, bx = (outer[j]![0]! - lon) * kx, by = (outer[j]![1]! - lat) * ky;
      if (ay > 0 !== by > 0 && 0 < ((bx - ax) * -ay) / (by - ay) + ax) inside = !inside;
      const dx = bx - ax, dy = by - ay;
      const k = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax + k * dx, ay + k * dy));
    }
    if (inside) return 0;
  }
  return best;
}

/** Alerts elsewhere in the same county. Flood areas often follow a river and can miss a saved spot by a mile or two. */
async function nearbyAlerts(city: City, zones: string[]): Promise<Alert[]> {
  if (!zones.length) return [];
  const j = await getJson<{ features: RawAlert[] }>(`${API}/alerts/active?status=actual&zone=${zones.join(',')}`);
  return j.features.flatMap((f) => {
    const near = f.geometry ? milesTo(city.lat, city.lon, f.geometry) : Infinity;
    return Number.isFinite(near) ? [{ ...parseAlert(f), near }] : [parseAlert(f)];
  });
}
/** Alerts for the spot itself come first, then the rest of its county. */
export function mergeAlerts(here: Alert[], county: Alert[], now = Date.now()): Alert[] {
  const ids = new Set(here.map((a) => a.id));
  return [...here, ...county.filter((a) => !ids.has(a.id) && a.ends > now).sort(bySeverity)];
}

async function cityAlerts(city: City): Promise<Alert[]> {
  const j = await getJson<{ features: RawAlert[] }>(`${API}/alerts/active?status=actual&point=${+city.lat.toFixed(4)},${+city.lon.toFixed(4)}`);
  return j.features.map(parseAlert).filter((a) => a.ends > Date.now()).sort(bySeverity);
}
export const areaAlerts = (states: string[]): Promise<{ features: RawAlert[] }> =>
  getJson(`${API}/alerts/active?status=actual&area=${states.join(',')}`, { timeout: 25_000 });

export const cachedWeather = (city: City): Weather | null => readCache<Weather>(`wx.${city.id}`);

/** Loads everything for a city. Parts that fail keep their previous values; if every part fails this throws. */
export async function loadWeather(city: City): Promise<{ data: Weather; failed: string[] }> {
  const old = cachedWeather(city);
  let info = await pointInfo(city);
  const both = (i: PointInfo) => Promise.allSettled([getJson<RawForecast>(i.hourly), getJson<RawForecast>(i.forecast)]);
  const [first, obs, here, county, normal, grid] = await Promise.all([both(info), observe(info), cityAlerts(city).catch(() => null), nearbyAlerts(city, info.zones ?? []).catch(() => null), usualSnow(city),
    // Only the storm totals need this larger file, so a failure keeps the last ones.
    getJson<RawGrid>(info.hourly.replace(/\/forecast\/hourly.*$/, ''), { tries: 2 }).then((r) => ({ amounts: parseAmounts(r), gusts: parseGusts(r) })).catch(() => null)]);
  const al = here && mergeAlerts(here, county ?? (old?.alerts ?? []).filter((a) => a.near !== undefined));
  let [hr, dy] = first;
  if (hr.status === 'rejected' && dy.status === 'rejected' && navigator.onLine) {
    // Forecast grids are occasionally redrawn, which leaves the saved addresses pointing nowhere.
    info = await pointInfo(city, true);
    [hr, dy] = await both(info);
  }
  const failed: string[] = [];
  const got = <T,>(r: PromiseSettledResult<RawForecast>, parse: (x: RawForecast) => T, prev: T, label: string): T => {
    if (r.status === 'fulfilled') return parse(r.value);
    failed.push(label);
    return prev;
  };
  const amounts = grid?.amounts ?? old?.amounts;
  const daily = got(dy, parseDaily, old?.daily ?? [], 'daily forecast').map((p) => ({ ...p, force: forceOf(p, amounts) }));
  const hourly = got(hr, (x) => parseHourly(x, city), old?.hourly ?? [], 'hourly forecast')
    .map((p) => { const q = { ...p, icon: fullerIcon(p.icon, p.text, daily.find((d) => d.t <= p.t && d.end > p.t)?.detail ?? '') }; return { ...q, force: forceOf(q, amounts) }; });
  if (!al) failed.push('warnings');
  if (failed.length === 3) throw new Error('weather.gov is not responding');
  if (al && !county) failed.push('nearby warnings');
  const t = Date.now();
  const data: Weather = {
    office: info.office, amounts, gusts: grid?.gusts ?? old?.gusts, updated: t, hourly, daily,
    snowSeason: normal ? snowSeason(normal, dayKey(t, city.tz)) : old?.snowSeason,
    today: daily.find((p) => p.day && dayKey(p.t, city.tz) === dayKey(t, city.tz)) ?? old?.today,
    now: obs ?? fromHourly(hourly.find((p) => p.end > t)),
    alerts: al ?? (old?.alerts ?? []).filter((a) => a.ends > t),
    issued: hr.status === 'fulfilled' ? Date.parse(hr.value.properties.updateTime) : (old?.issued ?? 0),
  };
  writeCache(`wx.${city.id}`, data);
  return { data, failed };
}

/** Between midnight and dawn the first entry is last night's remainder, and today's daytime comes second. */
export const isOvernight = (days: DayPair[], now: number, tz: string): boolean =>
  !!days[0] && !days[0].day && !!days[1] && dayKey(days[1].t, tz) === dayKey(now, tz);

export interface DayPair { t: number; day: Period | null; night: Period | null }
/** Pairs each daytime period with the night that follows it. */
export function pairDays(periods: Period[]): DayPair[] {
  const out: DayPair[] = [];
  for (const p of periods) {
    const last = out[out.length - 1];
    if (p.day) out.push({ t: p.t, day: p, night: null });
    else if (last && !last.night) last.night = p;
    else out.push({ t: p.t, day: null, night: p });
  }
  return out;
}
