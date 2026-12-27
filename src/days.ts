import { LIKELY, isWet } from './icons';
import { isOvernight, pairDays, type Hourly, type Period, type Weather } from './nws';
import type { Outlook, OutlookDay } from './outlook';
import { dayKey } from './time';

/** One day as people think of it: the daytime, then the night that follows, even though its low usually comes after midnight. */
export interface DayRow { key: string; t: number; day: Period | null; night: Period | null; /** From the longer outlook, past the end of the official forecast. */ rough: boolean }

export const LENGTH = 14;
/** How much of the gap between the official forecast and the longer outlook, on days 4 to 7, carries over to the days after. Checked against past forecasts, three quarters did best. */
const CARRY = 0.75;

/** The outlook runs a little warm or cold for a given spot, so it is lined up with the forecasters' numbers for the days both cover. */
function gap(rows: DayRow[], far: Map<string, OutlookDay>, part: 'day' | 'night'): number {
  const d = rows.slice(3).flatMap((r) => { const a = r[part], b = far.get(r.key)?.[part]; return a && b ? [a.temp - b.temp] : []; });
  return d.length >= 2 ? (d.reduce((a, x) => a + x, 0) / d.length) * CARRY : 0;
}

/** The official forecast day by day, with today's high kept into the evening, then the longer outlook up to 14 days. */
export function forecastDays(wx: Weather, outlook: Outlook | null, now: number, tz: string): DayRow[] {
  const far = new Map(outlook?.days.map((d) => [d.key, d]));
  const pairs = pairDays(wx.daily.filter((p) => p.end > now));
  // After midnight, what is left of last night belongs to yesterday.
  const rows: DayRow[] = (isOvernight(pairs, now, tz) ? pairs.slice(1) : pairs).map((d) => ({ ...d, key: dayKey(d.t, tz), rough: false }));
  const today = dayKey(now, tz), first = rows[0];
  // The daytime forecast drops away in the evening, but "today's high was 70" is still worth knowing.
  if (first && first.key === today && !first.day) first.day = wx.today && dayKey(wx.today.t, tz) === today ? wx.today : far.get(today)?.day ?? null;
  const last = rows[rows.length - 1];
  if (!last || !outlook) return rows;
  const high = gap(rows, far, 'day'), low = gap(rows, far, 'night');
  const nudge = (p: Period, by: number): Period => ({ ...p, temp: Math.round(p.temp + by) });
  const end = far.get(last.key)?.night;
  if (!last.night && end) last.night = nudge(end, low);
  for (const d of outlook.days) if (d.key > last.key && rows.length < LENGTH) rows.push({ key: d.key, t: d.t, day: nudge(d.day, high), night: nudge(d.night, low), rough: true });
  return rows;
}

/** The hours still to come. The one under way shows what was measured, so every tab agrees on the weather right now. */
export function hoursAhead({ hourly, now }: Weather, t: number): Hourly[] {
  const [first, ...rest] = hourly.filter((p) => p.end > t);
  if (!first) return [];
  if (!now) return [first, ...rest];
  const wind = now.wind === null ? {} : { wind: `${now.wind < 1 ? 0 : Math.round(now.wind)} mph`, dir: now.dir };
  return [{ ...first, temp: now.temp, text: now.text || first.text, force: now.text && !now.estimated ? undefined : first.force, icon: now.icon || first.icon, ...wind }, ...rest];
}

/** What a day still has in store: its picture, and the best chance of rain or snow. By evening that is the night's. */
export function ahead(d: DayRow, now: number): { p: Period; pop: number } {
  const day = d.day && d.day.end > now ? d.day : null;
  const pop = Math.max(day?.pop ?? 0, d.night?.pop ?? 0);
  // When the night is the likelier half to be wet, its picture goes with its chance.
  const wetNight = day && d.night && d.night.pop > day.pop && pop >= LIKELY && isWet(d.night.icon, d.night.text);
  return { p: (wetNight ? d.night : day ?? d.night) ?? d.day!, pop };
}
