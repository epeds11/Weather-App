import { DAY, dayKey } from './time';

const MONTH = 29.530588853;
const J2000 = Date.UTC(2000, 0, 1, 12);

/** Where the moon is in its month: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. Good to within an hour or two. */
export function moonPhase(t: number): number {
  const c = (t - J2000) / DAY / 36525, r = Math.PI / 180;
  const D = 297.8501921 + 445267.1114034 * c, M = (357.5291092 + 35999.0502909 * c) * r, N = (134.9633964 + 477198.8675055 * c) * r, d = D * r;
  const at = D + 6.289 * Math.sin(N) - 2.1 * Math.sin(M) + 1.274 * Math.sin(2 * d - N) + 0.658 * Math.sin(2 * d) + 0.214 * Math.sin(2 * N) + 0.11 * Math.sin(d);
  return (((at / 360) % 1) + 1) % 1;
}

/** The next time after t that the moon reaches a point in its month. */
export function nextPhase(t: number, target: number): number {
  let x = t + ((((target - moonPhase(t)) % 1) + 1) % 1) * MONTH * DAY;
  for (let i = 0; i < 5; i++) x += ((((target - moonPhase(x) + 0.5) % 1) + 1) % 1 - 0.5) * MONTH * DAY;
  return x > t ? x : nextPhase(t + 2 * DAY, target);
}

/** How much of the face is lit, 0 to 1. */
export const moonLit = (p: number): number => (1 - Math.cos(p * 2 * Math.PI)) / 2;

const POINTS: [number, string][] = [[0, 'New moon'], [0.25, 'First quarter'], [0.5, 'Full moon'], [0.75, 'Last quarter']];
/** "Full moon" on the day it happens, and names such as "Waxing gibbous" in between. */
export function moonName(t: number, tz: string): string {
  const today = dayKey(t, tz);
  for (const [p, name] of POINTS) if (dayKey(nextPhase(t - 1.2 * DAY, p), tz) === today) return name;
  const p = moonPhase(t);
  return p < 0.25 ? 'Waxing crescent' : p < 0.5 ? 'Waxing gibbous' : p < 0.75 ? 'Waning gibbous' : 'Waning crescent';
}
