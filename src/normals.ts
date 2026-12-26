import { miles, stationFile } from './history';
import { getJson } from './net';

const REACH = 40, MOST = 8; // miles, and stations

/** Usual snow by month at a place, in inches, January first. The nearest stations count the most. Null when none is close enough. */
export function usualByMonth(text: string, at: { lat: number; lon: number }): number[] | null {
  const near = text.split('\n').filter(Boolean).map((l) => {
    const [lat, lon, months] = l.split('|') as [string, string, string];
    return { away: miles(at, Number(lat), Number(lon)), months };
  }).filter((s) => s.away <= REACH).sort((a, b) => a.away - b.away).slice(0, MOST).map((s) => ({ part: 1 / (s.away + 1) ** 2, months: s.months.split(',').map(Number) }));
  if (!near.length) return null;
  const all = near.reduce((a, s) => a + s.part, 0);
  return Array.from({ length: 12 }, (_, i) => near.reduce((a, s) => a + s.months[i]! * s.part, 0) / all);
}

/** Spreads monthly amounts over the days, rising or falling toward the months on either side. Each month still adds up to its own amount. */
export function usualOnDay(months: number[], key: string): number {
  const [y, m, day] = key.split('-').map(Number) as [number, number, number];
  const long = (n: number): number => new Date(Date.UTC(y, n + 1, 0)).getUTCDate();
  const rate = (n: number): number => months[(n + 12) % 12]! / long((n + 12) % 12);
  const n = m - 1, days = long(n), slope = (rate(n + 1) - rate(n - 1)) / 61;
  const on = (d: number): number => Math.max(0, rate(n) + slope * (d - (days + 1) / 2));
  const sum = Array.from({ length: days }, (_, i) => on(i + 1)).reduce((a, v) => a + v, 0);
  return sum ? (on(day) * months[n]!) / sum : 0;
}

/** False where snow is unheard of and none fell, so there is nothing to say about it. When the usual amount is unknown, snow is assumed possible. */
export const snows = (usualYear: number | null, fell: number): boolean => usualYear === null || usualYear >= 0.05 || fell >= 0.05;

/** Whether snow is usual around this time of year. Assumed so when nothing is known. */
export const snowSeason = (n: SnowNormals | null, key: string): boolean => !n || n.on(key) * 30 >= 0.05;

export interface SnowNormals { year: number; on: (key: string) => number }
/** NOAA's 1991 to 2020 snowfall averages around a place, for a whole year and by day. Null when they are not at hand, since nothing else depends on them. */
export async function usualSnow(at: { lat: number; lon: number }): Promise<SnowNormals | null> {
  const months = await getJson<string>(`../normals/${stationFile(at.lat, at.lon)}`, { text: true, tries: 2 }).then((t) => usualByMonth(t, at), () => null);
  return months && { year: months.reduce((a, v) => a + v, 0), on: (key) => usualOnDay(months, key) };
}
