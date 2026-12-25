import { getJson } from './net';
import { DAY, HOUR, dayKey } from './time';
import { readCache, writeCache, type City } from './store';

const API = 'https://api.weather.gov';
type Q = { value: number | null } | null | undefined;

export interface Hourly { t: number; end: number; temp: number; pop: number; wind: string; dir: string; icon: string; text: string; day: boolean; hum: number | null; dew: number | null }
export interface Period { name: string; t: number; end: number; day: boolean; temp: number; pop: number; wind: string; dir: string; icon: string; text: string; detail: string }
export interface Now { t: number; station: string; text: string; icon: string; temp: number; feels: number; hum: number | null; dew: number | null; wind: number | null; gust: number | null; dir: string; pressure: number | null; vis: number | null; estimated: boolean }
export interface Alert { id: string; event: string; headline: string; area: string; severity: string; desc: string; instruction: string; onset: number; ends: number; sender: string }
/** The local forecast office responsible for a place. */
export interface Office { id: string; name: string }
export interface Weather { updated: number; alertsUpdated: number; now: Now | null; hourly: Hourly[]; daily: Period[]; alerts: Alert[]; issued: number; office?: Office }

const num = (q: Q): number | null => (typeof q?.value === 'number' ? q.value : null);
const c2f = (c: number | null): number | null => (c === null ? null : (c * 9) / 5 + 32);
const scale = (v: number | null, k: number): number | null => (v === null ? null : v * k);
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg: number | null): string => (deg === null ? '' : COMPASS[Math.round(deg / 22.5) % 16]!);

interface Points { properties: { cwa: string; forecast: string; forecastHourly: string; observationStations: string } }
interface PointInfo { at: number; office?: Office; forecast: string; hourly: string; stations: { id: string; name: string }[] }

async function pointInfo(city: City, fresh = false): Promise<PointInfo> {
  const key = `pt.${city.id}`;
  const hit = readCache<PointInfo>(key);
  if (!fresh && hit?.office?.name && Date.now() - hit.at < 3 * DAY) return hit;
  const p = (await getJson<Points>(`${API}/points/${+city.lat.toFixed(4)},${+city.lon.toFixed(4)}`)).properties;
  const [st, name] = await Promise.all([
    getJson<{ features: { properties: { stationIdentifier: string; name: string } }[] }>(p.observationStations),
    // Only a label, so a slow answer must not hold up the forecast.
    getJson<{ name?: string }>(`${API}/offices/${p.cwa}`, { timeout: 4000, tries: 1 }).then((o) => o.name ?? '', () => ''),
  ]);
  const info: PointInfo = {
    at: Date.now(), office: { id: p.cwa, name: name.replace(/\s*\/\s*/g, '/') }, forecast: p.forecast, hourly: p.forecastHourly,
    stations: st.features.slice(0, 4).map((f) => ({ id: f.properties.stationIdentifier, name: f.properties.name })),
  };
  writeCache(key, info);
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
export const parseHourly = (r: RawForecast): Hourly[] =>
  r.properties.periods.map((p) => ({ ...base(p), hum: num(p.relativeHumidity), dew: c2f(num(p.dewpoint)) }));
const parseDaily = (r: RawForecast): Period[] =>
  r.properties.periods.map((p) => ({ ...base(p), name: p.name, detail: p.detailedForecast }));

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
        feels: c2f(num(o.windChill)) ?? c2f(num(o.heatIndex)) ?? temp,
        hum: num(o.relativeHumidity), dew: c2f(num(o.dewpoint)),
        wind: scale(num(o.windSpeed), 0.621371), gust: scale(num(o.windGust), 0.621371), dir: compass(num(o.windDirection)),
        pressure: scale(num(o.seaLevelPressure) ?? num(o.barometricPressure), 0.0002953), vis: scale(num(o.visibility), 0.000621371), estimated: false,
      };
    } catch { /* try the next station */ }
  }
  return null;
}

function fromHourly(p: Hourly | undefined): Now | null {
  if (!p) return null;
  return { t: p.t, station: '', text: p.text, icon: p.icon, temp: p.temp, feels: p.temp, hum: p.hum, dew: p.dew, wind: parseInt(p.wind, 10) || 0, gust: null, dir: p.dir, pressure: null, vis: null, estimated: true };
}

export interface RawAlert { properties: { id: string; event: string; headline: string | null; areaDesc: string; severity: string; description: string | null; instruction: string | null; onset: string | null; effective: string; ends: string | null; expires: string; senderName: string; affectedZones: string[] }; geometry: GeoJSON.Geometry | null }
export const parseAlert = ({ properties: p }: RawAlert): Alert => ({
  id: p.id, event: p.event, headline: p.headline ?? '', area: p.areaDesc, severity: p.severity, desc: p.description ?? '', instruction: p.instruction ?? '',
  onset: Date.parse(p.onset ?? p.effective), ends: Date.parse(p.ends ?? p.expires), sender: p.senderName,
});
const RANK: Record<string, number> = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3 };
export const bySeverity = (a: { severity: string }, b: { severity: string }): number => (RANK[a.severity] ?? 4) - (RANK[b.severity] ?? 4);

export async function cityAlerts(city: City): Promise<Alert[]> {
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
  const [first, obs, al] = await Promise.all([both(info), observe(info), cityAlerts(city).catch(() => null)]);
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
  const hourly = got(hr, parseHourly, old?.hourly ?? [], 'hourly forecast');
  const daily = got(dy, parseDaily, old?.daily ?? [], '7-day forecast');
  if (!al) failed.push('warnings');
  if (failed.length === 3) throw new Error('weather.gov is not responding');
  const t = Date.now();
  const data: Weather = {
    office: info.office, updated: t, alertsUpdated: al ? t : (old?.alertsUpdated ?? 0), hourly, daily,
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
