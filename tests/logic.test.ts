import { describe, expect, it } from 'vitest';
import { airDays, levelOf } from '../src/air';
import { condition } from '../src/icons';
import { isOvernight, pairDays, type Hourly, type Period } from '../src/nws';
import { rainSummary } from '../src/summary';
import { HOUR, MIN, ago, sunTimes } from '../src/time';
import { N0Q_TABLE } from '../src/radar/n0q-table';
import { buildInverse, dbzToIndex, rampPixels } from '../src/radar/palette';
import { bracket, buildTimeline, covers, fcstUrl, gridFor, loadOrder, obsUrl } from '../src/radar/timeline';

const NOW = Date.UTC(2026, 11, 25, 17, 7); // 12:07 PM in New York
const TZ = 'America/New_York';
const hours = (pops: number[], text = 'Rain Likely', temp = 50): Hourly[] => pops.map((pop, i) => ({
  t: Date.UTC(2026, 11, 25, 17 + i), end: Date.UTC(2026, 11, 25, 18 + i), temp, pop, wind: '5 mph', dir: 'N', icon: '', text, day: true, hum: null, dew: null,
}));
const pops = (n: number, set: Record<number, number>): number[] => Array.from({ length: n }, (_, i) => set[i] ?? 0);

describe('radar timeline', () => {
  const tl = buildTimeline(NOW);
  it('covers 6 hours back to 12 hours ahead', () => {
    expect(tl.frames[0]!.t).toBeLessThanOrEqual(NOW - 6 * HOUR);
    expect(tl.frames.at(-1)!.t).toBeGreaterThanOrEqual(NOW + 12 * HOUR);
  });
  it('is in order, without repeats, and turns from observed to forecast once', () => {
    for (let i = 1; i < tl.frames.length; i++) expect(tl.frames[i]!.t).toBeGreaterThan(tl.frames[i - 1]!.t);
    expect(tl.frames.map((f) => f.kind).join(',')).toMatch(/^(obs,)+(fcst,?)+$/);
  });
  it('holds for every minute of an hour', () => {
    for (let m = 0; m < 60; m++) {
      const x = buildTimeline(NOW + m * MIN);
      const obs = x.frames.filter((f) => f.kind === 'obs');
      expect(obs.at(-1)!.t).toBe(x.latest);
      expect(x.latest % (5 * MIN)).toBe(0);
      expect(x.frames.every((f) => f.kind === 'obs' || f.t % (15 * MIN) === 0)).toBe(true);
      expect(new Set(x.frames.map((f) => f.t)).size).toBe(x.frames.length);
    }
  });
  it('counts forecast minutes from the start of the run', () => {
    const run = Date.UTC(2026, 11, 25, 14);
    expect(fcstUrl(run + 3.5 * HOUR, run, { z: 4, x: 3, y: 5 })).toContain('REFD-F0210-202612251400/4/3/5.png');
    expect(fcstUrl(run - HOUR, run, { z: 4, x: 3, y: 5 })).toBeNull();
    expect(fcstUrl(run + 18.25 * HOUR, run, { z: 4, x: 3, y: 5 })).toBeNull();
  });
  it('writes radar times in UTC', () => expect(obsUrl(Date.UTC(2026, 0, 2, 3, 5), { z: 1, x: 0, y: 0 })).toContain('N0Q-202601020305/'));
  it('loads the visible frame first, then hourly ones', () => {
    const o = loadOrder(tl.frames, tl.latest, tl.latest);
    expect(o[0]!.t).toBe(tl.latest);
    expect(o.slice(1, 19).every((f) => f.t % HOUR === 0)).toBe(true);
    expect(o).toHaveLength(tl.frames.length);
  });
  it('fades across gaps left by missing frames', () => {
    const f = (t: number) => ({ t, kind: 'obs' as const });
    expect(bracket([f(0), f(40)], 20)).toMatchObject({ a: { t: 0 }, b: { t: 40 }, mix: 0.5 });
    expect(bracket([f(0), f(40)], 90)).toMatchObject({ a: { t: 40 }, mix: 0 });
    expect(bracket([], 5)).toBeNull();
  });
  it('limits tiles per frame', () => {
    const g = gridFor({ west: -125, east: -66, north: 50, south: 24 }, 9);
    expect(g.nx * g.ny).toBeLessThanOrEqual(20);
    expect(covers(g, { ...g, nx: 1 })).toBe(true);
    expect(covers(g, { ...g, x0: g.x0 - 1 })).toBe(false);
  });
});

describe('radar colors', () => {
  it('turns every table color back into its own intensity', () => {
    const inv = buildInverse();
    let off = 0;
    for (let i = 1; i < 256; i++) {
      const n = parseInt(N0Q_TABLE.slice(i * 6, i * 6 + 6), 16);
      off = Math.max(off, Math.abs(inv[((n >> 18) << 12) | (((n >> 10) & 63) << 6) | ((n >> 2) & 63)]! - i));
    }
    expect(off).toBeLessThanOrEqual(3); // 1.5 dBZ, too small to see
  });
  it('hides faint clutter and shows real rain', () => {
    const r = rampPixels();
    expect(r[dbzToIndex(8) * 4 + 3]).toBe(0);
    expect(r[dbzToIndex(30) * 4 + 3]).toBeGreaterThan(200);
  });
});

describe('plain-English summary', () => {
  const s = (p: number[], text?: string, temp?: number) => rainSummary(hours(p, text, temp), NOW, TZ);
  it('dry', () => expect(s(pops(30, { 3: 20 }))).toBe('No rain or snow expected in the next 24 hours.'));
  it('rain later today', () => expect(s(pops(30, { 4: 60, 5: 80, 6: 80, 7: 55 }))).toBe('Rain likely around 4 PM, ending by 8 PM.'));
  it('rain now', () => expect(s(pops(30, { 0: 90, 1: 80 }))).toBe('Rain likely now, ending by 2 PM.'));
  it('ignores a one-hour lull', () => expect(s(pops(30, { 4: 60, 6: 80 }))).toBe('Rain likely around 4 PM, ending by 7 PM.'));
  it('a single hour', () => expect(s(pops(30, { 4: 60 }))).toBe('Rain likely around 4 PM, but not for long.'));
  it('only possible', () => expect(s(pops(30, { 4: 30, 5: 35 }))).toBe('Rain possible around 4 PM, ending by 6 PM.'));
  it('overnight', () => expect(s(pops(30, { 14: 60, 15: 60 }))).toBe('Rain likely around 2 AM, ending by 4 AM tonight.'));
  it('tomorrow morning', () => expect(s(pops(30, { 19: 60, 20: 60 }))).toBe('Rain likely around 7 AM, ending by 9 AM tomorrow.'));
  it('no end in sight', () => expect(s(Array(30).fill(90))).toBe('Rain likely now and through the next 24 hours.'));
  it('names snow, mixes and storms', () => {
    expect(s(pops(30, { 4: 90, 5: 90 }), 'Snow Showers Likely')).toMatch(/^Snow likely/);
    expect(s(pops(30, { 4: 90, 5: 90 }), 'Rain And Snow')).toMatch(/^Rain and snow likely/);
    expect(s(pops(30, { 4: 90, 5: 90 }), 'Chance Freezing Rain')).toMatch(/^Wintry mix likely/);
    expect(s(pops(30, { 4: 90, 5: 90 }), 'Showers And Thunderstorms')).toMatch(/^Thunderstorms likely/);
    expect(s(pops(30, { 4: 90, 5: 90 }), 'Cloudy', 20)).toMatch(/^Snow likely/);
  });
  it('says nothing without data', () => expect(s([90])).toBe(''));
});

describe('other logic', () => {
  it('pairs days with nights', () => {
    const p = (day: boolean, t: number) => ({ day, t }) as Period;
    const r = pairDays([p(false, 0), p(true, 1), p(false, 2), p(true, 3)]);
    expect(r.map((d) => [d.day?.t, d.night?.t])).toEqual([[undefined, 0], [1, 2], [3, undefined]]);
  });
  it('tells a leftover overnight period from a normal evening', () => {
    const p = (day: boolean, h: number) => ({ day, t: Date.UTC(2026, 11, 25, h) }) as Period;
    expect(isOvernight(pairDays([p(false, 7), p(true, 11), p(false, 23)]), Date.UTC(2026, 11, 25, 8), TZ)).toBe(true); // it is 3 AM
    expect(isOvernight(pairDays([p(false, -1), p(true, 11)]), Date.UTC(2026, 11, 25, 8), TZ)).toBe(true); // 3 AM, and the night period began before midnight
    expect(isOvernight(pairDays([p(false, 23), p(true, 35)]), Date.UTC(2026, 11, 26, 1), TZ)).toBe(false); // it is 8 PM
  });
  it('matches the published sunrise and sunset for Denver', () => {
    // weather.gov: sunrise 7:18:50 AM, sunset 4:40:28 PM MST on Dec 24 2026
    const s = sunTimes(Date.UTC(2026, 11, 24, 19), 39.74, -104.99)!;
    expect(Math.abs(s.rise - Date.UTC(2026, 11, 24, 14, 18, 50))).toBeLessThan(3 * MIN);
    expect(Math.abs(s.set - Date.UTC(2026, 11, 24, 23, 40, 28))).toBeLessThan(3 * MIN);
  });
  it('uses the same sun times all day long', () => {
    for (let h = 8; h < 30; h++) expect(new Date(sunTimes(Date.UTC(2026, 11, 24, h), 39.74, -104.99)!.rise).getUTCDate()).toBe(24);
  });
  it('names air quality levels', () => { expect(levelOf(50.4).name).toBe('Good'); expect(levelOf(51).name).toBe('Moderate'); expect(levelOf(420).name).toBe('Hazardous'); });
  it('drops half-empty days', () => expect(airDays(Array.from({ length: 30 }, (_, i) => ({ t: Date.UTC(2026, 11, 25, 5 + i), aqi: i })), TZ)).toHaveLength(1));
  it('reads weather.gov icons', () => {
    expect(condition('https://api.weather.gov/icons/land/day/tsra_sct,40/rain,60?size=medium')).toBe('storm');
    expect(condition('https://api.weather.gov/icons/land/night/bkn?size=small')).toBe('cloudy');
    expect(condition('', 'Partly Cloudy')).toBe('few');
  });
  it('writes ages', () => expect(ago(0, 90 * MIN)).toBe('2 hr ago'));
});
