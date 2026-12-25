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

/** The moon's real shape as seen from the northern half of the world, as SVG shapes. `dim` is the part in shadow. */
export function moonShape(p: number, x: number, y: number, r: number, lit: string, dim: string): string {
  const c = Math.cos(p * 2 * Math.PI), n = (v: number): string => v.toFixed(2);
  const face = `<path d="M0 ${-r}A${r} ${r} 0 0 1 0 ${r}A${n(r * Math.abs(c))} ${r} 0 0 ${c > 0 ? 0 : 1} 0 ${-r}Z" fill="${lit}"${p > 0.5 ? ' transform="scale(-1 1)"' : ''}/>`; // a shrinking moon is lit on the left
  const marks = [[-6, -7, 5], [5, -2, 3.6], [-3, 7, 5.6], [9, 8, 2.6]].map(([a, b, q]) => `<circle cx="${n(a! * r / 20)}" cy="${n(b! * r / 20)}" r="${n(q! * r / 20)}"/>`).join('');
  return `<g transform="translate(${x} ${y})"><circle r="${r}" ${dim}/>${face}<g fill="#8b8d9c" fill-opacity=".28">${marks}</g></g>`;
}

const POINTS: [number, string][] = [[0, 'New moon'], [0.25, 'First quarter'], [0.5, 'Full moon'], [0.75, 'Last quarter']];
/** "Full moon" on the day it happens, and names such as "Waxing gibbous" in between. */
export function moonName(t: number, tz: string): string {
  const today = dayKey(t, tz);
  for (const [p, name] of POINTS) if (dayKey(nextPhase(t - 1.2 * DAY, p), tz) === today) return name;
  const p = moonPhase(t);
  return p < 0.25 ? 'Waxing crescent' : p < 0.5 ? 'Waxing gibbous' : p < 0.75 ? 'Waning gibbous' : 'Waning crescent';
}
