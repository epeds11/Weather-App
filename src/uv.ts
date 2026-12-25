import type { UvHour } from './air';
import { DAY, HOUR, dayKey, hourLabel } from './time';

/** The World Health Organization's scale, on whole numbers. */
const UV_LEVELS = [
  { max: 2, name: 'low', color: '#4fb86a' }, { max: 5, name: 'moderate', color: '#f0cf3a' }, { max: 7, name: 'high', color: '#f0922b' },
  { max: 10, name: 'very high', color: '#e5484d' }, { max: Infinity, name: 'extreme', color: '#b46be0' },
];
export const uvLevel = (v: number) => UV_LEVELS.find((l) => Math.round(v) <= l.max)!;

export interface UvDay { today: boolean; hours: UvHour[]; peak: UvHour; now: number | null; advice: string }

/** Today's sun strength, or tomorrow's once today's is over. Null when there is no data for either. */
export function uvDay(all: UvHour[], now: number, tz: string): UvDay | null {
  for (const today of [true, false]) {
    const key = dayKey(today ? now : now + DAY, tz);
    const day = all.filter((x) => dayKey(x.t, tz) === key);
    const up = day.filter((x) => x.uv >= 0.05);
    const last = up[up.length - 1];
    if (day.length < 20 || !last || (today && now > last.t + HOUR / 2)) continue;
    const hours = day.filter((x) => x.t >= up[0]!.t && x.t <= last.t);
    const peak = hours.reduce((a, x) => (x.uv > a.uv ? x : a));
    const strong = hours.filter((x) => Math.round(x.uv) >= 3);
    const near = day.reduce((a, x) => (Math.abs(x.t - now) < Math.abs(a.t - now) ? x : a));
    const from = strong[0]?.t, to = strong[strong.length - 1]?.t;
    const advice = from === undefined || to === undefined ? 'No sun protection needed for most people.'
      : today && now > to + HOUR ? 'The strongest sun is over for today.'
        : from === to ? `Cover up or use sunscreen around ${hourLabel(from, tz)}.`
          : today && now > to ? 'Cover up or use sunscreen for a little longer.'
          : today && now > from ? `Cover up or use sunscreen until ${hourLabel(to, tz)}.` : `Cover up or use sunscreen from ${hourLabel(from, tz)} to ${hourLabel(to, tz)}.`;
    return { today, hours, peak, now: today ? near.uv : null, advice };
  }
  return null;
}
