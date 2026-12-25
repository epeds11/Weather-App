import type { Hourly } from './nws';
import { DAY, HOUR, dayKey, hourLabel } from './time';

const LIKELY = 50;
const POSSIBLE = 25;

function kind(block: Hourly[]): string {
  const text = block.map((p) => p.text.toLowerCase()).join('|');
  const snow = /snow|flurr|blizzard/.test(text);
  const rain = /rain|shower(?!s? ?snow)|drizzle/.test(text.replace(/snow showers?/g, 'snow'));
  if (/freezing|sleet|ice pellets|wintry/.test(text)) return 'Wintry mix';
  if (snow && rain) return 'Rain and snow';
  if (snow) return 'Snow';
  if (/thunder/.test(text)) return 'Thunderstorms';
  if (!rain && block.every((p) => p.temp <= 32)) return 'Snow';
  return 'Rain';
}

function when(t: number, now: number, tz: string): string {
  const k = dayKey(t, tz);
  if (k === dayKey(now, tz)) return hourLabel(t, tz);
  // 2 AM is still "tonight" to most people, so say so instead of "tomorrow".
  const hr = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(t));
  const nowHr = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(now));
  if (hr < 5 && nowHr >= 5) return `${hourLabel(t, tz)} tonight`;
  return `${hourLabel(t, tz)} tomorrow`;
}

/** One plain sentence about precipitation over the next 24 hours, from the hourly forecast. */
export function rainSummary(hourly: Hourly[], now: number, tz: string): string {
  const hrs = hourly.filter((p) => p.end > now && p.t < now + DAY);
  if (hrs.length < 6) return '';
  const max = Math.max(...hrs.map((p) => p.pop));
  if (max < POSSIBLE) return 'No rain or snow expected in the next 24 hours.';
  const likely = max >= LIKELY;
  const min = likely ? LIKELY : POSSIBLE;
  const start = hrs.findIndex((p) => p.pop >= min);
  // It ends at the first hour that begins two drier hours in a row. A single dry hour is just a lull.
  let end = start + 1;
  while (end < hrs.length && !(hrs[end]!.pop < min && (hrs[end + 1]?.pop ?? 0) < min)) end++;
  const block = hrs.slice(start, end);
  const what = `${kind(block)} ${likely ? 'likely' : 'possible'}`;
  const open = end >= hrs.length;
  const endT = open ? 0 : hrs[end]!.t;
  const from = hrs[start]!.t;
  if (start === 0) return open ? `${what} now and through the next 24 hours.` : `${what} now, ending by ${when(endT, now, tz)}.`;
  if (open) return `${what} around ${when(from, now, tz)}, continuing after that.`;
  if (endT - from <= HOUR) return `${what} around ${when(from, now, tz)}, but not for long.`;
  let a = when(from, now, tz);
  const b = when(endT, now, tz);
  // "around 4 AM tomorrow, ending by 8 AM tomorrow" repeats itself.
  const same = / (tomorrow|tonight)$/.exec(a)?.[0];
  if (same && b.endsWith(same)) a = a.slice(0, -same.length);
  return `${what} around ${a}, ending by ${b}.`;
}
