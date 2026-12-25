import { partOfDay } from './amounts';
import type { DayRow } from './days';
import type { Hourly } from './nws';
import { kind } from './summary';
import { DAY, HOUR, dayKey, hourOf } from './time';

export interface Compared { diff: number; text: string }
/** A few degrees either way feels the same, so it goes without saying. */
const NOTICEABLE = 5;
const SWING = 12;

/** "8° colder than yesterday". From 6 PM the day is done, so it looks ahead to tomorrow instead. */
export function compared(rows: DayRow[], yesterdayHigh: number | null, now: number, tz: string): Compared | null {
  const today = rows[0]?.key === dayKey(now, tz) ? rows[0].day?.temp : undefined;
  if (today === undefined) return null;
  const say = (diff: number, before: string, than: string): Compared | null =>
    Math.abs(diff) < NOTICEABLE ? null : { diff, text: `${before}${Math.abs(diff)}° ${diff > 0 ? 'warmer' : 'colder'} than ${than}` };
  if (hourOf(now, tz) >= 18) { const next = rows[1]?.day?.temp; return next === undefined ? null : say(Math.round(next) - Math.round(today), 'Tomorrow ', 'today'); }
  return yesterdayHigh === null ? null : say(Math.round(today) - Math.round(yesterdayHigh), '', 'yesterday');
}

/** The next change worth knowing about after today, from the official forecast. Empty when the days ahead are much the same. */
export function comingUp(hourly: Hourly[], rows: DayRow[], now: number, tz: string): string {
  const days = rows.slice(0, 7).filter((d) => !d.rough);
  const found: { t: number; text: string }[] = [];
  const hrs = hourly.filter((p) => p.end > now);
  const wet = hrs.findIndex((p) => p.pop >= 50);
  if (wet >= 0) {
    let end = wet + 1;
    while (end < hrs.length && hrs[end]!.pop >= 50 && end - wet < 24) end++;
    found.push({ t: hrs[wet]!.t, text: `${kind(hrs.slice(wet, end))} likely ${partOfDay(hrs[wet]!.t, now, tz)}` });
  }
  const name = (t: number): string => (dayKey(t, tz) === dayKey(now + DAY, tz) ? 'tomorrow' : new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: tz }).format(t));
  // In the evening the line above already compares tomorrow with today.
  for (let i = hourOf(now, tz) >= 18 ? 2 : 1; i < days.length; i++) {
    const a = days[i - 1]!.day, b = days[i]!.day;
    if (!a || !b || Math.abs(b.temp - a.temp) < SWING) continue;
    found.push({ t: b.t, text: `Much ${b.temp > a.temp ? 'warmer' : 'colder'} ${name(b.t)}, high ${Math.round(b.temp)}°` });
    break;
  }
  if (found.length) return found.sort((a, b) => a.t - b.t)[0]!.text;
  const today = days[0]?.day?.temp;
  const best = days.slice(1).reduce<DayRow | null>((a, d) => (d.day && (!a || d.day.temp > a.day!.temp) ? d : a), null);
  return today !== undefined && best && best.day!.temp >= today + 8 && best.day!.t > now + 12 * HOUR ? `Warmest day is ${name(best.day!.t)}, high ${Math.round(best.day!.temp)}°` : '';
}
