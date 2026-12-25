export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(opts: Intl.DateTimeFormatOptions, tz?: string): Intl.DateTimeFormat {
  const key = JSON.stringify(opts) + (tz ?? '');
  let f = cache.get(key);
  if (!f) cache.set(key, (f = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: tz })));
  return f;
}
const clean = (s: string): string => s.replace(/\u202f/g, ' ');

/** "4:35 PM" */
export const clock = (t: number, tz?: string): string => clean(fmt({ hour: 'numeric', minute: '2-digit' }, tz).format(t));
/** "4 PM" */
export const hourLabel = (t: number, tz?: string): string => clean(fmt({ hour: 'numeric' }, tz).format(t));
/** The hour of the day there, 0 to 23. */
export const hourOf = (t: number, tz?: string): number => Number(fmt({ hour: 'numeric', hourCycle: 'h23' }, tz).format(t));
export const weekday = (t: number, tz?: string): string => fmt({ weekday: 'short' }, tz).format(t);
export const longDate = (t: number, tz?: string): string => fmt({ weekday: 'long', month: 'short', day: 'numeric' }, tz).format(t);
export const zoneName = (t: number, tz?: string): string =>
  fmt({ hour: 'numeric', timeZoneName: 'short' }, tz).formatToParts(t).find((p) => p.type === 'timeZoneName')?.value ?? '';

/** "2026-12-25" in the given zone */
export function dayKey(t: number, tz?: string): string {
  const p = Object.fromEntries(fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }, tz).formatToParts(t).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export function dayName(t: number, now: number, tz?: string): string {
  const k = dayKey(t, tz);
  if (k === dayKey(now, tz)) return 'Today';
  if (k === dayKey(now + DAY, tz)) return 'Tomorrow';
  return weekday(t, tz);
}

export function ago(t: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - t) / MIN));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  return hr < 24 ? `${hr} hr ago` : `${Math.round(hr / 24)} d ago`;
}

/** Sunrise and sunset (UTC ms) for the local solar day nearest t. Null in polar day or night. */
export function sunTimes(t: number, lat: number, lon: number): { rise: number; set: number } | null {
  const rad = Math.PI / 180;
  const J2000 = Date.UTC(2000, 0, 1, 12);
  const n = Math.round((t - J2000) / DAY - 0.0009 + lon / 360);
  const noon = n + 0.0009 - lon / 360;
  const M = (357.5291 + 0.98560028 * noon) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 282.9372) % 360;
  const transit = noon + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const dec = Math.asin(Math.sin(L * rad) * Math.sin(23.4397 * rad));
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
  if (Math.abs(cosH) > 1) return null;
  const H = Math.acos(cosH) / rad / 360;
  return { rise: J2000 + (transit - H) * DAY, set: J2000 + (transit + H) * DAY };
}
/** Whether the sun is up. Where it does not rise or set that day, `otherwise` decides. */
export function sunUp(t: number, at: { lat: number; lon: number }, otherwise: boolean): boolean {
  const s = sunTimes(t, at.lat, at.lon);
  return s ? t > s.rise && t < s.set : otherwise;
}
