import { getJson } from './net';
import { readCache, writeCache, type City } from './store';
import { DAY, dayKey } from './time';

export interface AirHour { t: number; aqi: number }
export interface UvHour { t: number; uv: number }
export interface AirDay { key: string; t: number; hours: AirHour[]; peak: AirHour; low: number }
export interface Air { updated: number; aqi: number | null; parts: { label: string; value: number | null; unit: string }[]; hours: AirHour[]; /** Missing from data saved by older versions. */ uv?: UvHour[] }

interface Raw { current: Record<string, number | null>; hourly: { time: number[]; us_aqi: (number | null)[]; uv_index?: (number | null)[] } }

export interface Level { max: number; name: string; color: string; advice: string }
export const LEVELS: Level[] = [
  { max: 50, name: 'Good', color: '#3ecf7a', advice: 'Air quality is good. A great day to be active outside.' },
  { max: 100, name: 'Moderate', color: '#f3d250', advice: 'Fine for most people. If you are unusually sensitive, consider shorter outdoor workouts.' },
  { max: 150, name: 'Unhealthy for sensitive groups', color: '#ff9f45', advice: 'Children, older adults, and people with asthma or heart or lung disease should cut back on long outdoor activity.' },
  { max: 200, name: 'Unhealthy', color: '#f2555a', advice: 'Everyone should cut back on long or heavy outdoor activity.' },
  { max: 300, name: 'Very unhealthy', color: '#b07be0', advice: 'Avoid long or heavy outdoor activity. Sensitive groups should stay indoors.' },
  { max: Infinity, name: 'Hazardous', color: '#c4537c', advice: 'Everyone should avoid being active outdoors.' },
];
export const levelOf = (aqi: number): Level => LEVELS.find((l) => Math.round(aqi) <= l.max)!;

export const cachedAir = (city: City): Air | null => readCache<Air>(`air.${city.id}`);

export async function loadAir(city: City): Promise<Air> {
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${city.lat.toFixed(3)}&longitude=${city.lon.toFixed(3)}`
    + '&current=us_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide&hourly=us_aqi,uv_index'
    + `&past_days=7&forecast_days=7&timeformat=unixtime&timezone=${encodeURIComponent(city.tz)}`;
  const j = await getJson<Raw>(url);
  const c = j.current;
  const part = (label: string, k: string) => ({ label, value: c[k] ?? null, unit: 'µg/m³' });
  const air: Air = {
    updated: Date.now(), aqi: c.us_aqi ?? null,
    parts: [part('Fine particles (PM2.5)', 'pm2_5'), part('Coarse particles (PM10)', 'pm10'), part('Ozone', 'ozone'), part('Nitrogen dioxide', 'nitrogen_dioxide'), part('Sulfur dioxide', 'sulphur_dioxide'), part('Carbon monoxide', 'carbon_monoxide')],
    hours: j.hourly.time.flatMap((t, i) => { const v = j.hourly.us_aqi[i]; return typeof v === 'number' ? [{ t: t * 1000, aqi: v }] : []; }),
    uv: j.hourly.time.flatMap((t, i) => { const v = j.hourly.uv_index?.[i]; return typeof v === 'number' && t * 1000 > Date.now() - DAY ? [{ t: t * 1000, uv: v }] : []; }),
  };
  writeCache(`air.${city.id}`, air);
  return air;
}

/** Groups hours by the city's calendar day, dropping days with under half their hours. */
export function airDays(hours: AirHour[], tz: string): AirDay[] {
  const m = new Map<string, AirHour[]>();
  for (const x of hours) { const k = dayKey(x.t, tz); const a = m.get(k); if (a) a.push(x); else m.set(k, [x]); }
  return [...m].filter(([, a]) => a.length >= 12).map(([key, a]) => ({
    key, t: a[0]!.t, hours: a, peak: a.reduce((p, x) => (x.aqi > p.aqi ? x : p)), low: Math.min(...a.map((x) => x.aqi)),
  }));
}
