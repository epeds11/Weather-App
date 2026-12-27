import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nextStorm, parseAmounts, partOfDay, stormLine, validTime, type Amount } from '../src/amounts';
import type { UvHour } from '../src/air';
import { tempStops } from '../src/colors';
import { headline, motion, sample, wait, type Bar, type Field } from '../src/nowcast';
import type { Hourly, Now, Period, Weather } from '../src/nws';
import { expectedCloud, lookup, seenCloud, edgeFade } from '../src/radar/clouds';
import { SOLID, pictureTime, satelliteCell, soften } from '../src/radar/goes';
import { newest, readBox, unpackTile } from '../src/radar/grids';
import { atHour, parsePast, parseReadings, shapes } from '../src/radar/stations';
import { ahead, forecastDays, hoursAhead } from '../src/days';
import { joinLines } from '../src/discussion';
import { readOutlook, type Outlook, type OutlookDay } from '../src/outlook';
import { hourlyTimeline } from '../src/radar/steps';
import { RADAR_AREA, clip, gridFor } from '../src/radar/timeline';
import { parseStorms, stormShapes, stormTime, strength } from '../src/radar/storms';
import { outlookStart, readOutlooks, riskDayName, threatLine, type OutlookRow, type RiskDay } from '../src/risk';
import { HOUR, MIN, dayKey } from '../src/time';
import { sceneFor } from '../src/sky';
import { falls } from '../src/amounts';
import { goldenLight, topColor } from '../src/sky';
import { weatherIcon } from '../src/icons';
import { byTheSun } from '../src/nws';
import { moonLit, moonName, moonPhase, moonShape, nextPhase } from '../src/moon';
import { compared, comingUp } from '../src/coming';
import { firstWords, rainSummary, brief } from '../src/summary';
import { uvDay, uvLevel } from '../src/uv';
import { parseGusts, windLevel, windNote, type Gust, gustIn, topSpeed } from '../src/wind';
import { snowSeason, snows, usualByMonth, usualOnDay } from '../src/normals';
import { overall, summarize, yearDays, type YearDay } from '../src/year';

const TZ = 'America/Chicago';
const NOW = Date.UTC(2026, 11, 25, 16); // Friday 10 AM
const bars = (dbz: number[], type = 1): Bar[] => Array.from({ length: 13 }, (_, i) => ({ t: NOW + i * 15 * MIN, dbz: dbz[i] ?? 0, type, color: '' }));
const say = (dbz: number[], type = 1, now: Now | null = null) => headline({ at: NOW, bars: bars(dbz, type) }, now, TZ);

describe('rain timing', () => {
  it('says when rain starts, peaks and ends', () => {
    expect(say([0, 0, 25, 28, 45, 30])).toEqual({ title: 'Rain starting in about 30 min', detail: 'Light at first, heaviest around 11 AM, ending near 11:30 AM.', chart: true });
    expect(say([0, 0, 0, 0, 0, 30, 30, 30, 30, 30, 30, 30, 30])?.title).toBe('Rain starting in about 1 hr 15 min');
  });
  it('is less sure past two hours and about single blips', () => {
    expect(say([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 30, 30])?.title).toBe('Rain possible in about 2 hr 30 min');
    expect(say([0, 25])).toMatchObject({ title: 'Rain possible in about 15 min', detail: 'Brief and light, if it holds together.' });
  });
  it('says when it stops, ignoring a short lull', () => {
    expect(say([35, 35, 0, 25])).toMatchObject({ title: 'Rain ending in about 1 hr', detail: 'Moderate rain now. Dry by about 11 AM.' });
    expect(say(Array(13).fill(28), 2)?.title).toBe('Snow for at least 3 hours');
    expect(say([30, 0, 0, 0, 30])).toMatchObject({ title: 'Rain on and off', detail: 'Light rain now. Expect breaks until about 11:15 AM.' });
    expect(say([0, 25, 0, 0, 25, 25])).toMatchObject({ title: 'Rain starting in about 15 min', detail: 'Light, on and off until about 11:30 AM.' });
  });
  it('keeps quiet when nothing is falling', () => {
    expect(say([])).toBeNull();
    expect(say([], 1, { t: NOW - 20 * MIN, text: 'Light Snow', estimated: false } as Now)?.title).toBe('Light snow reported nearby');
    expect(say([], 1, { t: NOW - 20 * MIN, text: 'Cloudy', estimated: false } as Now)).toBeNull();
  });
  it('names waiting times', () => expect([15, 60, 105].map((m) => wait(m * MIN))).toEqual(['15 min', '1 hr', '1 hr 45 min']));

  const field = (cx: number, cy: number): Field => {
    const v = new Float32Array(512 * 512).fill(-32);
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) { const d = Math.hypot((x - cx) / 30, (y - cy) / 14); if (d < 1) v[y * 512 + x] = 50 - d * 25; }
    return { v, w: 512, h: 512 };
  };
  it('follows moving echoes', () => {
    expect(motion(field(200, 240), field(220, 232), 256, 256)).toEqual({ dx: 20, dy: -8 });
    expect(motion(field(20, 20), field(30, 20), 256, 256)).toBeNull();
    expect(sample(field(220, 232), 220, 232, 1, 0.4)).toBeGreaterThan(45);
    expect(sample(field(220, 232), 400, 400, 3, 0.4)).toBe(0);
  });
});

describe('storm totals', () => {
  const block = (i: number, snow = 0, ice = 0, water = 0): Amount => ({ t: Date.UTC(2026, 11, 25, 12) + i * 6 * HOUR, end: Date.UTC(2026, 11, 25, 18) + i * 6 * HOUR, snow, ice, water });
  const plan = (set: Record<number, [number, number, number]>): Amount[] => Array.from({ length: 28 }, (_, i) => block(i, ...(set[i] ?? [0, 0, 0])));
  it('reads forecast blocks of different lengths', () => {
    expect(validTime('2026-12-25T06:00:00+00:00/P1DT6H')).toEqual([Date.UTC(2026, 11, 25, 6), Date.UTC(2026, 11, 26, 12)]);
    const a = parseAmounts({ properties: { snowfallAmount: { values: [{ validTime: '2026-12-25T10:00:00+00:00/PT8H', value: 101.6 }] }, quantitativePrecipitation: { values: [{ validTime: '2026-12-25T12:00:00+00:00/PT6H', value: 25.4 }, { validTime: '2026-12-25T18:00:00+00:00/PT6H', value: null }] } } });
    expect(a.map((x) => [x.snow, x.water])).toEqual([[1, 0], [3, 1], [0, 0]]);
  });
  it('adds up one storm and splits it by local day', () => {
    const s = nextStorm(plan({ 5: [1, 0, 0.1], 6: [2, 0, 0.2], 8: [0.5, 0.02, 0.1] }), NOW, TZ)!;
    expect(s.what).toBe('Snow and ice');
    expect(s.snow).toBeCloseTo(3.5);
    expect(s.days.map((d) => d.key)).toEqual(['2026-12-26', '2026-12-27']);
    expect(s.days.reduce((a, d) => a + d.snow, 0)).toBeCloseTo(3.5);
    expect(stormLine(s, NOW, TZ)).toBe('Snow and ice from tomorrow afternoon to Sunday morning');
  });
  it('stays quiet for showers and for storms too far off', () => {
    expect(nextStorm(plan({ 3: [0, 0, 0.2] }), NOW, TZ)).toBeNull();
    expect(nextStorm(plan({ 20: [6, 0, 0.5] }), NOW, TZ)).toBeNull();
    expect(nextStorm(plan({ 3: [0, 0, 0.1], 9: [0, 0, 1.2] }), NOW, TZ)).toMatchObject({ what: 'Rain' });
  });
  it('names parts of the day', () => {
    expect([2, 9, 13, 28].map((i) => partOfDay(NOW + i * HOUR, NOW, TZ))).toEqual(['this afternoon', 'this evening', 'tonight', 'tomorrow afternoon']);
  });
});

describe('severe storm outlook', () => {
  it('uses outlook days, moving on once the next one is out', () => {
    expect(outlookStart(Date.UTC(2026, 11, 25, 16))).toBe(Date.UTC(2026, 11, 25, 12));
    expect(outlookStart(Date.UTC(2026, 11, 26, 5))).toBe(Date.UTC(2026, 11, 25, 12));
    expect(outlookStart(Date.UTC(2026, 11, 26, 10))).toBe(Date.UTC(2026, 11, 26, 12));
  });
  it('names days and threats', () => {
    const d = (n: number, threats: RiskDay['threats'] = []): RiskDay => ({ start: Date.UTC(2026, 11, 25 + n, 12), end: Date.UTC(2026, 11, 26 + n, 12), level: 2, threats });
    expect([0, 1, 2].map((n) => riskDayName(d(n), NOW, TZ))).toEqual(['Today', 'Tomorrow', 'Sun']);
    expect(riskDayName(d(0), Date.UTC(2026, 11, 26, 7), TZ)).toBe('Overnight');
    expect(threatLine(d(0, [{ kind: 'hail', p: 0.05 }, { kind: 'wind', p: 0.15 }, { kind: 'tornado', p: 0.02 }]))).toBe('Main threats: damaging wind, large hail and an isolated tornado.');
    expect(threatLine(d(0))).toBe('');
  });
});

describe('UV', () => {
  const at = (i: number): number => Date.UTC(2026, 6, 1, 5) + i * HOUR; // midnight in Chicago
  const sun = (peak: number): UvHour[] => Array.from({ length: 48 }, (_, i) => ({ t: at(i), uv: Math.max(0, peak * Math.sin(((i % 24) - 6) / 14 * Math.PI)) * ((i % 24) >= 6 && (i % 24) <= 20 ? 1 : 0) }));
  it('finds the peak and when to cover up', () => {
    const d = uvDay(sun(9), at(8), TZ)!;
    expect(d).toMatchObject({ today: true, advice: 'Cover up or use sunscreen from 8 AM to 6 PM.' });
    expect(d.peak.t).toBe(at(13));
    expect(uvDay(sun(9), at(12), TZ)!.advice).toBe('Cover up or use sunscreen until 6 PM.');
    expect(uvDay(sun(9), at(22), TZ)!.today).toBe(false);
    expect(uvDay(sun(2), at(8), TZ)!.advice).toContain('No sun protection');
    expect(uvDay([], at(8), TZ)).toBeNull();
  });
  it('names levels on whole numbers', () => expect([2.4, 2.6, 6, 8, 11].map((v) => uvLevel(v).name)).toEqual(['low', 'moderate', 'high', 'very high', 'extreme']));
});

describe('usual snow', () => {
  const months = [20, 18, 16, 4, 0, 0, 0, 0, 0, 0.3, 6, 19];
  it('counts the nearest stations most and leaves out far ones', () => {
    const near = `40.00|-90.00|${months.join(',')}`, far = `40.40|-90.00|${months.map((v) => v * 2).join(',')}`, gone = '43.00|-90.00|90,90,90,90,90,90,90,90,90,90,90,90';
    const v = usualByMonth([near, far, gone].join('\n'), { lat: 40.01, lon: -90 })!;
    expect(v[0]).toBeGreaterThan(20);
    expect(v[0]).toBeLessThan(20.2);
    expect(usualByMonth(gone, { lat: 40, lon: -90 })).toBeNull();
  });
  it('knows when snow is in season', () => {
    const n = { year: 83, on: (k: string) => usualOnDay(months, k) };
    expect([snowSeason(n, '2026-01-10'), snowSeason(n, '2026-07-10'), snowSeason({ year: 0, on: () => 0 }, '2026-01-10'), snowSeason(null, '2026-07-10')]).toEqual([true, false, false, true]);
  });
  it('leaves snow out only where it never falls, until it does', () => {
    expect([snows(0, 0), snows(0.02, 0), snows(0, 3), snows(1.2, 0), snows(null, 0)]).toEqual([false, false, true, true, true]);
  });
  it('spreads each month over its days without changing its total', () => {
    const sum = (m: string, days: number): number => Array.from({ length: days }, (_, i) => usualOnDay(months, `2026-${m}-${String(i + 1).padStart(2, '0')}`)).reduce((a, v) => a + v, 0);
    expect([sum('01', 31), sum('04', 30), sum('07', 31), sum('11', 30)].map((v) => Math.round(v * 100) / 100)).toEqual([20, 4, 0, 6]);
    expect(usualOnDay(months, '2026-11-30')).toBeGreaterThan(usualOnDay(months, '2026-11-01'));
  });
});

describe('this year', () => {
  it('compares the average temperature with the same dates last year and with usual', () => {
    const d = (key: string, high: number | null): YearDay => ({ key, high, low: high === null ? null : high - 20, water: 0, usual: 0, snow: 0, usualHigh: 50, usualLow: 30 });
    const days = [d('2026-01-01', 50), d('2026-01-02', 60), d('2026-01-03', null)];
    expect(overall(days, new Map([['01-01', 38], ['01-02', 40], ['01-03', 99]]))).toEqual({ now: 45, usual: 40, before: 39 });
    expect(overall(days, null)).toEqual({ now: 45, usual: 40, before: null });
    expect(overall(days, new Map([['01-01', 38]]))!.before).toBeNull(); // too few days to be fair
  });
  it('averages highs and lows by month, next to what is usual', () => {
    const d = (key: string, high: number | null, usualHigh: number | null = 40): YearDay => ({ key, high, low: high === null ? null : high - 20, water: 0, usual: 0, snow: 0, usualHigh, usualLow: usualHigh === null ? null : 20 });
    const { months } = summarize([d('2026-01-01', 30), d('2026-01-02', 50), d('2026-01-03', null), d('2026-02-01', 60, null), d('2026-03-01', null)]);
    expect(months.map((m) => m.temps)).toEqual([{ high: 40, low: 20, usualHigh: 40, usualLow: 20 }, { high: 60, low: 40, usualHigh: null, usualLow: null }, null]);
  });
  it('runs from January 1 through yesterday', () => {
    expect(yearDays(NOW, TZ).length).toBe(358);
    const newYear = yearDays(Date.UTC(2027, 0, 1, 18), TZ);
    expect([newYear[0], newYear.length]).toEqual(['2026-01-01', 365]);
  });
  it('compares only days that have a figure', () => {
    const d = (key: string, water: number | null, high = 50): YearDay => ({ key, high, low: high - 20, water, usual: 0.1, snow: null });
    const y = summarize([d('2026-01-30', 1), d('2026-01-31', null), d('2026-02-01', 0.5, 70), d('2026-02-02', 0, 20)]);
    expect(y.months.map((m) => [m.month, m.water, m.missing])).toEqual([[1, 1, 1], [2, 0.5, 0]]);
    expect(y.usual).toBeCloseTo(0.3);
    expect(y).toMatchObject({ wettest: { key: '2026-01-30' }, hottest: { v: 70 }, coldest: { v: 0 } });
  });
  it('adds up new snow by month and finds the snowiest day', () => {
    const d = (key: string, snow: number | null): YearDay => ({ key, high: 30, low: 10, water: 0.1, usual: 0.1, snow });
    const y = summarize([d('2026-01-30', 4.2), d('2026-01-31', null), d('2026-02-01', 6.5), d('2026-02-02', 0)]);
    expect(y.months.map((m) => m.snow)).toEqual([4.2, 6.5]);
    expect(y).toMatchObject({ snowiest: { key: '2026-02-01', v: 6.5 }, snowMissing: 1 });
    expect(y.snow).toBeCloseTo(10.7);
  });
});

describe('map layers', () => {
  it('keeps recent, believable readings', () => {
    const r = (tmpf: number | null, minutes: number, sknt: number | null = 10) => ({ lat: 40, lon: -90, tmpf, sknt, drct: 270, utc_valid: new Date(NOW - minutes * MIN).toISOString() });
    const list = parseReadings([r(31.6, 10), r(50, 200), r(900, 5), r(null, 5, 0)], NOW);
    expect(list.map((x) => x.temp)).toEqual([31.6, null, null]);
    const home = { id: 'a', name: 'A', state: 'IL', lat: 40, lon: -90, tz: TZ };
    expect(shapes({ list, home: null }, 'temp', home).features.map((f) => f.properties!.icon)).toEqual(['home:', 'temp:32']);
    expect(shapes({ list, home: list[0]! }, 'wind', home).features.map((f) => f.properties!.icon)).toEqual(['home:wind:12:90', 'wind:12:90', 'wind:12:90', 'wind:0:']);
  });
  it('shows any cloud, and high cold cloud brightest', () => {
    expect(seenCloud(0, 200)).toBe(0);
    expect(seenCloud(1, 290)).toBeCloseTo(0.35);
    expect(seenCloud(1, 210)).toBeCloseTo(0.9);
    expect([expectedCloud(0), expectedCloud(100)]).toEqual([0, 0.78]);
  });
  it('covers 6 past hours, now, and 12 hours ahead', () => {
    const at = Date.UTC(2026, 11, 25, 17, 33), f = hourlyTimeline(at).frames;
    expect(f.filter((x) => x.kind === 'obs').map((x) => new Date(x.t).toISOString().slice(11, 16))).toEqual(['12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '17:30']);
    expect(f.filter((x) => x.kind === 'fcst').length).toBe(12);
    // Right on the hour there is no near-duplicate next to now.
    expect(hourlyTimeline(Date.UTC(2026, 11, 25, 17, 4)).frames.filter((x) => x.kind === 'obs').length).toBe(6);
  });
  it('picks each past hour from the closest report', () => {
    const list = parsePast('station,valid,lon,lat,tmpf,drct,sknt\nAAA,2026-12-25 12:53,-90,40,30.0,180.00,10.00\nAAA,2026-12-25 13:20,-90,40,33.0,190.00,12.00\nBBB,2026-12-25 09:53,-91,41,20.0,,0.00\nCCC,2026-12-25 12:55,-92,41,,,\n');
    expect(list.length).toBe(2);
    expect(atHour(list, Date.UTC(2026, 11, 25, 13)).map((r) => [r.temp, r.dir])).toEqual([[30, 180]]);
  });
  it('finds the newest forecast folder by number, not by spelling', () => expect(newest(['blendv4.3/', 'blendv5.10/', 'blendv5.9/', 'readme/'])).toEqual(['blendv5.10', 'blendv5.9', 'blendv4.3']));
  it('reads satellite names and positions', () => {
    expect(pictureTime('ABI-L2-ACMC/2026/359/13/OR_ABI-L2-ACMC-M6_G19_s20263591301174_e1_c1.nc')).toBe(Date.UTC(2026, 11, 25, 13, 1, 17));
    const [r, c] = satelliteCell(44.98, -93.27);
    expect(r).toBeCloseTo(184.25, 1);
    expect(c).toBeCloseTo(1146.45, 1);
    const g = gridFor({ west: -96, east: -91, south: 42, north: 48 }, 6.2), { box } = lookup(g, satelliteCell);
    expect(box.r0 < r && box.r1 > r && box.c0 < c && box.c1 > c).toBe(true);
  });
  it('softens cloud edges but keeps the middle solid', () => {
    const { data } = soften({ r0: 0, c0: 0, rows: 4, cols: 4, data: new Int16Array([1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 255]) });
    expect([...data.slice(4, 8)]).toEqual([SOLID, SOLID, SOLID * 0.75, SOLID * 0.25]);
  });
  it('unpacks a compressed tile', () => {
    // Start, the two bytes of 3, the two bytes of "1 more", then code 258 repeats the first pair, "1 more" again, and the end.
    const codes = [256, 3, 0, 1, 0, 258, 1, 0, 257], bytes: number[] = [];
    let bits = 0, n = 0;
    for (const c of codes) { bits = (bits << 9) | c; n += 9; while (n >= 8) { bytes.push((bits >> (n - 8)) & 255); n -= 8; } bits &= (1 << n) - 1; }
    bytes.push((bits << (8 - n)) & 255);
    expect([...unpackTile(new Uint8Array(bytes), 2)]).toEqual([3, 4, 3, 4]);
  });
  it('joins neighboring pieces and leaves out the rest', async () => {
    const blocks = [0, 1, 2, 3].map((i) => ({ row: i >> 1 << 1, col: (i & 1) * 2, at: i, size: 1 }));
    const p = await readBox('', blocks, 2, { r0: 0, r1: 1, c0: 1, c1: 3 }, (b) => new Int16Array(4).fill(b[0]!), new AbortController().signal, new Uint8Array([7, 8, 9, 10]));
    expect([p.rows, p.cols, ...p.data]).toEqual([2, 4, 7, 7, 8, 8, 7, 7, 8, 8]);
  });
});

describe('wording at the edges', () => {
  it('does not call rain after freezing fog a wintry mix', () => {
    const hour = (i: number, text: string, pop: number): Hourly => ({ t: NOW + i * HOUR, end: NOW + (i + 1) * HOUR, temp: 40, pop, wind: '5 mph', dir: 'N', icon: '', text, day: true, hum: null, dew: null });
    const list = (text: string) => Array.from({ length: 12 }, (_, i) => hour(i, i === 3 ? text : 'Rain', 80));
    expect(rainSummary(list('Areas Of Freezing Fog'), NOW, TZ)).toMatch(/^Rain likely/);
    expect(rainSummary(list('Freezing Rain'), NOW, TZ)).toMatch(/^Wintry mix likely/);
  });
});

describe('moving sky', () => {
  const sky = (kind: Parameters<typeof sceneFor>[0], text = '', day = true, mph: number | null = 10, dir = 'W') => sceneFor(kind, text, day, mph, dir);
  it('shows the sun by day and the moon and stars by night', () => {
    expect(sky('clear')).toMatchObject({ sun: true, moon: false, stars: 0, clouds: 0, rain: 0, snow: 0 });
    expect(sky('few', 'Partly Cloudy', false)).toMatchObject({ sun: false, moon: true });
    expect(sky('few', 'Partly Cloudy', false).clouds).toBeGreaterThan(0);
    expect(sky('cloudy')).toMatchObject({ sun: false, moon: false });
  });
  it('matches how hard it is raining or snowing', () => {
    expect(sky('rain', 'Heavy Rain').rain).toBeGreaterThan(sky('rain', 'Rain').rain);
    expect(sky('rain', 'Rain').rain).toBeGreaterThan(sky('rain', 'Light Rain').rain);
    expect(sky('snow', 'Light Snow')).toMatchObject({ rain: 0, bolts: false });
    expect(sky('storm', 'Thunderstorms')).toMatchObject({ bolts: true });
  });
  it('blows the way the wind blows', () => {
    expect(sky('rain', '', true, 20, 'W').wind).toBeCloseTo(20);
    expect(sky('rain', '', true, 20, 'E').wind).toBeCloseTo(-20);
    expect(Math.abs(sky('rain', '', true, 20, 'N').wind)).toBeLessThan(0.01);
    expect(sky('rain', '', true, null, '').wind).toBe(0);
  });
  it('knows the phase of the moon', () => {
    expect(moonLit(moonPhase(Date.UTC(2024, 3, 8, 18, 21)))).toBeLessThan(0.001); // solar eclipse, so a new moon
    expect(moonPhase(Date.UTC(2025, 2, 14, 6, 59))).toBeCloseTo(0.5, 1); // lunar eclipse, so a full moon
  });
});

describe('reading storm outlooks', () => {
  const first = Date.UTC(2025, 6, 28, 12);
  const row = (day: number, category: string, threshold: string, issued = '2025-07-28T16:30:00Z', outlook_type = 'C'): OutlookRow => ({ outlook_type, product_issue: issued, expire: new Date(first + day * 24 * HOUR).toISOString(), threshold, category });
  it('sorts levels and threats into days', () => {
    const d = readOutlooks([row(1, 'CATEGORICAL', 'SLGT'), row(1, 'WIND', '0.15'), row(1, 'HAIL', '0.45'), row(1, 'HAIL', 'SIGN'), row(2, 'CATEGORICAL', 'TSTM'), row(3, 'CATEGORICAL', 'MRGL'), row(3, 'ANY SEVERE', '0.05')], first);
    expect(d.map((x) => x.level)).toEqual([2, 0, 1]);
    expect(d[0]!.threats).toEqual([{ kind: 'wind', p: 0.15 }, { kind: 'hail', p: 0.45 }]);
    expect(d[2]!.threats).toEqual([]);
  });
  it('goes by the newest severe storm outlook only', () => {
    expect(readOutlooks([row(1, 'CATEGORICAL', 'MDT', '2025-07-28T12:57:00Z'), row(1, 'CATEGORICAL', 'SLGT'), row(1, 'CATEGORICAL', 'HIGH', '2025-07-28T18:00:00Z', 'E')], first)[0]!.level).toBe(2);
    expect(readOutlooks([], first).map((x) => x.level)).toEqual([0, 0, 0]);
  });
});

describe('look of the forecast', () => {
  it('keeps whole sentences of a forecast without breaking at decimals', () => {
    expect(firstWords('Mostly clear, with a low around 19. South wind 5 mph.')).toBe('Mostly clear, with a low around 19. South wind 5 mph.');
    expect(firstWords('Rain. New rainfall between 0.25 and 0.5 inches possible, with locally higher amounts in thunderstorms. Windy.')).toBe('Rain.');
    expect(firstWords('One very long sentence that runs well past the usual room but still has to be shown because it is the only one there is')).toMatch(/there is$/);
    expect(firstWords('')).toBe('');
  });
  it('colors a temperature range from its low to its high', () => {
    const s = tempStops(20, 60);
    expect(s[0]![0]).toBe(0);
    expect(s[s.length - 1]![0]).toBe(1);
    expect(s.every(([at, c], i) => /^#[0-9a-f]{6}$/.test(c) && (!i || at > s[i - 1]![0]))).toBe(true);
    expect(tempStops(30, 30)).toHaveLength(2);
    expect(tempStops(-40, -30)[0]![1]).toBe('#d3b8ff');
    expect(tempStops(105, 115)[1]![1]).toBe('#ff7a6b');
  });
});

describe('windy day line', () => {
  const start = Date.UTC(2026, 5, 10, 15); // 10 AM in Chicago
  const hrs = (speeds: string[], from = start): Hourly[] => speeds.map((wind, i) => ({ t: from + i * HOUR, end: from + (i + 1) * HOUR, temp: 70, pop: 0, wind, dir: 'W', icon: '', text: 'Sunny', day: true, hum: null, dew: null }));
  const seen = (wind: number, gust: number | null = null): Now => ({ wind, gust, dir: 'NW' }) as Now;
  const say = (h: Hourly[], g: Gust[], n: Now | null, t = start): string => { const w = windNote(h, g, n, t, 'America/Chicago')!; return [w.title, w.now, w.gust].filter(Boolean).join(' | '); };
  it('finds the strongest gust in an hour, and none when none is forecast', () => {
    const g = [{ t: 0, end: 2 * HOUR, mph: 20 }, { t: 2 * HOUR, end: 3 * HOUR, mph: 31 }];
    expect([gustIn(g, 0, HOUR), gustIn(g, HOUR, 3 * HOUR), gustIn(g, 3 * HOUR, 4 * HOUR), gustIn([], 0, HOUR)]).toEqual([20, 31, 0, 0]);
    expect([topSpeed('10 to 15 mph'), topSpeed('5 mph')]).toEqual([15, 5]);
  });
  it('gives just the speed when there is little wind', () => {
    expect(say(hrs(['10 mph', '10 mph']), [], seen(11))).toBe('Wind 11 mph');
    expect(say(hrs(['5 mph', '5 mph'], start + 10 * HOUR), [], seen(3), start + 10 * HOUR)).toBe('Winds light and variable');
  });
  it('says plainly whether it is a windy day', () => {
    expect(say(hrs(['5 mph', '8 mph', '10 mph']), [], seen(6))).toBe('Winds light and variable');
    expect(say(hrs(['20 mph', '20 to 25 mph']), [{ t: start, end: start + 2 * HOUR, mph: 38 }], seen(22))).toBe('Windy day | 22 mph | gusts to 38');
    expect(say(hrs(['5 mph', '5 mph']), [], seen(34, 50))).toBe('Very windy day | 34 mph | gusts to 50');
    expect(say(hrs(['5 mph']), [], seen(0))).toBe('Winds light and variable');
  });
  it('gives a time when the wind comes later, and speaks of the night after 6 PM', () => {
    expect(say(hrs(['5 mph', '8 mph', '10 mph', '10 mph', '22 mph']), [], seen(4))).toBe('Windy around 2 PM | 22 mph');
    const eve = start + 10 * HOUR; // 8 PM
    expect(say(hrs(['20 mph', '20 mph'], eve), [], null, eve)).toBe('Windy night | 20 mph');
    expect(say(hrs([...Array<string>(12).fill('5 mph'), '30 mph'], eve), [], null, eve)).toBe('Winds light and variable');
  });
  it('knows where the wind comes from, but not when it is calm or shifting around', () => {
    const from = (h: Hourly[], n: Now | null): string => windNote(h, [], n, start, 'America/Chicago')!.dir;
    expect(from(hrs(['10 mph']), seen(11))).toBe('NW');
    expect(from(hrs(['10 mph']), null)).toBe('W');
    expect(from(hrs(['5 mph']), seen(3))).toBe('');
    expect(from(hrs(['5 mph', '8 mph', '10 mph', '10 mph', '22 mph']), seen(4))).toBe('W');
  });
  it('leaves tomorrow out of today, and says nothing without a forecast', () => {
    expect(say(hrs([...Array<string>(14).fill('5 mph'), '40 mph']), [], seen(5))).toBe('Winds light and variable');
    expect(windNote([], [], null, start, 'America/Chicago')).toBeNull();
  });
  it('reads gusts in the units given', () => {
    const v = [{ validTime: '2026-06-10T15:00:00+00:00/PT2H', value: 50 }, { validTime: '2026-06-10T17:00:00+00:00/PT1H', value: null }];
    expect(parseGusts({ properties: { windGust: { uom: 'wmoUnit:km_h-1', values: v } } })).toEqual([{ t: start, end: start + 2 * HOUR, mph: 31 }]);
    expect(parseGusts({ properties: { windGust: { uom: 'mystery', values: v } } })).toEqual([]);
    expect(parseGusts({ properties: {} })).toEqual([]);
    expect([windLevel(10), windLevel(15), windLevel(12, 30), windLevel(20, 46)]).toEqual([0, 1, 2, 3]);
  });
});

describe('14-day forecast', () => {
  const tz = 'America/Chicago', at = (d: number, h: number): number => Date.UTC(2026, 5, 10 + d, h + 5); // local time in June
  const per = (day: boolean, d: number, temp: number): Period => ({ name: '', t: at(d, day ? 6 : 18), end: at(day ? d : d + 1, day ? 18 : 6), day, temp, pop: day ? 10 : 40, wind: '5 mph', dir: 'N', icon: '', text: '', detail: '' });
  const official = (from: number, to: number): Period[] => Array.from({ length: to - from }, (_, i) => [per(true, from + i, 70 + from + i), per(false, from + i, 50 + from + i)]).flat();
  const far: Outlook = { v: 1, at: 0, days: Array.from({ length: 15 }, (_, d): OutlookDay => ({ key: `2026-06-${10 + d}`, t: at(d, 6), day: per(true, d, 70 + d), night: per(false, d, 50 + d) })) };
  const wx = (daily: Period[], today?: Period): Weather => ({ daily, today }) as Weather;
  const temps = (rows: ReturnType<typeof forecastDays>): string[] => rows.map((r) => `${r.day?.temp ?? '-'}/${r.night?.temp ?? '-'}${r.rough ? '*' : ''}`);
  it('pairs each high with the low of the coming night, for 14 days', () => {
    const r = forecastDays(wx(official(0, 7)), far, at(0, 10), tz);
    expect(r).toHaveLength(14);
    expect(temps(r).slice(0, 2)).toEqual(['70/50', '71/51']);
    expect(temps(r)[7]).toBe('77/57*');
    expect(r[0]!.night!.end).toBe(at(1, 6)); // 6 AM tomorrow, not this morning
  });
  it('lines the later days up with the official numbers', () => {
    const cold = official(0, 7).map((p) => ({ ...p, temp: p.temp - (p.day ? 2 : 6) }));
    expect(temps(forecastDays(wx(cold), far, at(0, 10), tz)).slice(6, 9)).toEqual(['74/50', '76/53*', '77/54*']);
  });
  it('keeps today\'s high in the evening', () => {
    const r = forecastDays(wx(official(0, 7).slice(1), per(true, 0, 88)), far, at(0, 20), tz);
    expect(temps(r)[0]).toBe('88/50');
    expect(ahead(r[0]!, at(0, 20)).pop).toBe(40); // the picture and chance are for tonight
    expect(temps(forecastDays(wx(official(0, 7).slice(1), per(true, -1, 99)), far, at(0, 20), tz))[0]).toBe('70/50'); // yesterday's is not reused
  });
  it('shows the picture that goes with the chance', () => {
    const icon = (code: string, day: boolean): string => `/land/${day ? 'day' : 'night'}/${code}`;
    const row = (a: [string, number], b: [string, number]) => ({ key: '', t: at(0, 6), rough: false, day: { ...per(true, 0, 70), icon: icon(a[0], true), pop: a[1] }, night: { ...per(false, 0, 50), icon: icon(b[0], false), pop: b[1] } });
    const pick = (a: [string, number], b: [string, number]): string => { const r = ahead(row(a, b), at(0, 10)); return `${r.p.day ? 'day' : 'night'} ${r.pop}`; };
    expect(pick(['bkn', 10], ['snow,70', 70])).toBe('night 70');
    expect(pick(['rain,60', 60], ['snow,30', 30])).toBe('day 60');
    expect(pick(['few', 0], ['rain,20', 20])).toBe('day 20'); // a slight chance overnight leaves a sunny day sunny
    expect(pick(['few', 5], ['fog', 40])).toBe('day 40');
  });
  it('moves on to the new day after midnight', () =>
    expect(temps(forecastDays(wx([per(false, -1, 49), ...official(0, 7)]), far, at(0, 2), tz))[0]).toBe('70/50'));
  it('completes a last day without a night, and still works with no outlook', () => {
    const r = forecastDays(wx(official(0, 7).slice(0, -1)), far, at(0, 10), tz);
    expect(temps(r).slice(6, 8)).toEqual(['76/56', '77/57*']);
    expect(forecastDays(wx(official(0, 7)), null, at(0, 10), tz)).toHaveLength(7);
  });
  it('reads highs, overnight lows and the chance of rain from many runs', () => {
    const time = Array.from({ length: 60 }, (_, i) => at(0, i) / 1000), steps = Array.from({ length: 10 }, (_, i) => at(0, i * 6) / 1000);
    const curve = (shift: number) => time.map((_, i) => 60 + shift - 10 * Math.cos(((i - 4) / 12) * Math.PI)); // coldest at 4 AM, warmest at 4 PM
    const flat = (v: number) => time.map(() => v), wet = steps.map((_, i) => (i === 3 ? 0.3 : 0));
    const d = readOutlook({ hourly: { time, temperature_2m_a: curve(2), temperature_2m_b: curve(-2), cloud_cover_a: flat(10), cloud_cover_b: flat(20), wind_speed_10m_a: flat(12), wind_speed_10m_b: flat(8), wind_direction_10m_a: flat(350), wind_direction_10m_b: flat(10) } },
      { hourly: { time: steps, precipitation_a: wet, precipitation_member01_a: wet, precipitation_member02_a: steps.map(() => 0), precipitation_member03_a: steps.map(() => 0) } }, tz);
    expect(d[0]).toMatchObject({ key: '2026-06-10', day: { temp: 70, pop: 45, wind: '10 mph', dir: 'N', text: 'A chance of rain' }, night: { temp: 50, pop: 0, text: 'Clear' } });
    expect(d[0]!.day.detail).toBe('Sunny, with a chance of rain.');
    expect(d).toHaveLength(2); // the third day's night is cut off
    const upTo = (n: number) => readOutlook({ hourly: { time, temperature_2m: curve(0).map((v, i) => (i <= n ? v : null)), cloud_cover: flat(10), wind_speed_10m: flat(5), wind_direction_10m: flat(90) } }, { hourly: { time: steps, precipitation: wet } }, tz).length;
    expect([upTo(54), upTo(53)]).toEqual([2, 1]); // 6 AM is far enough, 5 AM is not
  });
});

describe('Daily wording', () => {
  const say = (detail: string, pop = 0, wind = '5 to 10 mph', dir = 'NW') => { const b = brief({ detail, text: 'Cloudy', pop, wind, dir }); return `${b.words} | ${b.facts}`; };
  it('says the temperature, chance and wind only once', () => {
    expect(say('Partly sunny, with a high near 76. Northeast wind 14 to 18 mph, with gusts as high as 24 mph.', 0, '14 to 18 mph', 'NE')).toBe('Partly sunny. | Wind NE 14 to 18 mph, gusts to 24');
    expect(say('A chance of rain before 4pm. Mostly cloudy, with a low around -5. Chance of precipitation is 40%.', 40)).toBe('40% chance of rain before 4pm. Mostly cloudy. | Wind NW 5 to 10 mph');
    expect(say('Cloudy, with a chance of rain or snow.', 85, '5 mph')).toBe('Cloudy, with an 85% chance of rain or snow. | Light wind');
    expect(say('Rain likely. Cloudy, with a high near 50.', 67)).toBe('Rain likely. Cloudy. | 67% chance  •  Wind NW 5 to 10 mph');
    expect(say('Mostly sunny, with a high near 50.', 11)).toBe('Mostly sunny. | 11% chance of rain or snow  •  Wind NW 5 to 10 mph');
  });
  it('keeps what is not a repeat', () => {
    expect(say('Sunny. High near 31, with temperatures falling to around 28 in the afternoon.')).toBe('Sunny. Falling to around 28° in the afternoon. | Wind NW 5 to 10 mph');
    expect(say('A chance of snow before 2pm, then rain likely. Cloudy.', 60)).toBe('A chance of snow before 2pm, then rain likely. Cloudy. | 60% chance  •  Wind NW 5 to 10 mph');
    expect(say('Clear. South wind 5 to 10 mph becoming west after midnight.')).toBe('Clear. South wind 5 to 10 mph becoming west after midnight. | ');
    expect(say('')).toBe('Cloudy. | Wind NW 5 to 10 mph');
  });
  it('shortens amounts', () => {
    const amt = (x: string) => say(`Rain. ${x}.`).split('. ')[1]!.split('. |')[0]!.replace(/\. \|.*/, '');
    expect(amt('New rainfall amounts between a tenth and quarter of an inch possible')).toMatch(/^0\.1 to 0\.25 in of rain possible/);
    expect(amt('New rainfall amounts between a quarter and half of an inch possible')).toMatch(/^0\.25 to 0\.5 in of rain possible/);
    expect(amt('New rainfall amounts between three quarters and one inch possible')).toMatch(/^0\.75 to 1 in of rain possible/);
    expect(amt('New rainfall amounts less than a tenth of an inch possible')).toMatch(/^Under 0\.1 in of rain possible/);
    expect(amt('New snow accumulation of 4 to 8 inches possible')).toMatch(/^4 to 8 in of new snow possible/);
    expect(amt('New snow accumulation of less than one inch possible')).toMatch(/^Under 1 in of new snow possible/);
    expect(amt('Little or no snow accumulation expected')).toMatch(/^Little or no snow accumulation expected/);
  });
});

describe('what is changing', () => {
  const tz = 'America/Chicago', base = Date.parse('2026-12-25T12:00:00-06:00');
  const day = (i: number, hi: number, rough = false) => { const t = base - 6 * HOUR + i * 24 * HOUR; const p = (d: boolean) => ({ name: '', t: d ? t : t + 12 * HOUR, end: t + (d ? 12 : 24) * HOUR, day: d, temp: d ? hi : hi - 15, pop: 0, wind: '', dir: '', icon: '', text: '', detail: '' }); return { key: dayKey(t + 6 * HOUR, tz), t, day: p(true), night: p(false), rough }; };
  const rows = (...h: number[]) => h.map((v, i) => day(i, v));
  const hourly = (wetFrom: number, text = 'Rain') => Array.from({ length: 140 }, (_, i) => ({ t: base + i * HOUR, end: base + (i + 1) * HOUR, day: true, temp: 45, pop: i >= wetFrom && i < wetFrom + 6 ? 70 : 5, wind: '5 mph', dir: 'N', icon: '', text: i >= wetFrom && i < wetFrom + 6 ? text : 'Clear', hum: null, dew: null }));
  it('compares today with yesterday, and tomorrow with today by evening', () => {
    expect(compared(rows(34, 26), 42, base, tz)).toEqual({ diff: -8, text: '8° colder than yesterday' });
    expect(compared(rows(34, 26), 31, base, tz)).toBeNull();
    expect(compared(rows(34, 26), null, base, tz)).toBeNull();
    expect(compared(rows(34, 26), 42, base + 7 * HOUR, tz)?.text).toBe('Tomorrow 8° colder than today');
  });
  it('names the next real change', () => {
    expect(comingUp(hourly(51), rows(40, 41, 42, 40), base, tz)).toBe('Rain likely Sunday afternoon');
    expect(comingUp(hourly(75, 'Snow'), rows(40, 41, 25, 24), base, tz)).toBe('Much colder Sunday, high 25°');
    expect(comingUp(hourly(999), rows(40, 26, 25), base, tz)).toBe('Much colder tomorrow, high 26°');
    expect(comingUp(hourly(999), rows(40, 26, 25), base + 7 * HOUR, tz)).toBe('');
    expect(comingUp(hourly(999), rows(40, 44, 49, 47), base, tz)).toBe('Warmest day is Sunday, high 49°');
    expect(comingUp(hourly(999), rows(40, 41, 42), base, tz)).toBe('');
  });
  it('adds up rain and snow by block, counting only the part still to come', () => {
    const at = (i: number, x: object) => ({ t: i * 6 * HOUR, end: (i + 1) * 6 * HOUR, snow: 0, ice: 0, water: 0, ...x });
    const f = falls([at(0, { water: 0.6 }), at(1, { snow: 3, water: 0.3 }), at(2, { snow: 1, water: 0.5 }), at(3, { water: 0.2 })], 3 * HOUR, 21 * HOUR);
    expect(f.map((x) => [+x.rain.toFixed(3), +x.snow.toFixed(2)])).toEqual([[0.3, 0], [0, 3], [0.375, 1], [0.1, 0]]);
  });
  it('colors the sky only around sunrise and sunset', () => {
    const M = 60_000, sun = { rise: 0, set: 600 * M };
    expect([goldenLight(300 * M, sun), goldenLight(-60 * M, sun), goldenLight(0, sun), goldenLight(600 * M, sun), goldenLight(0, null)]).toEqual([0, 0, 1, 1, 0]);
    expect(goldenLight(575 * M, sun)).toBeCloseTo(0.5, 1);
  });
  it('gives the phone the exact color of the top edge', () => {
    expect(topColor('rgb(37, 133, 216)', 0, true)).toBe('rgb(23, 76, 126)');
    expect(topColor('color(srgb 0.2 0.4 0.6)', 0, false)).toBe('rgb(51, 102, 153)');
    expect(topColor('rgb(37, 133, 216)', 1, false)).toBe('rgb(56, 64, 124)');
  });
  it('draws the moon in its real shape for the night in question', () => {
    const at = (p: number): string => moonShape(p, 0, 0, 10, 'gold', '');
    expect(at(0.1)).not.toContain('scale(-1 1)'); // growing: lit on the right
    expect(at(0.9)).toContain('scale(-1 1)');
    expect(at(0.5)).toContain('A10.00 10 0 0 1 0 -10Z'); // full
    expect(at(0)).toContain('A10.00 10 0 0 0 0 -10Z'); // new: both edges are the same, so nothing is lit
    const url = 'https://api.weather.gov/icons/land/night/skc', full = nextPhase(Date.UTC(2026, 0, 1), 0.5);
    expect(weatherIcon(url, false, '', full)).not.toBe(weatherIcon(url, false, '', full + 7 * 864e5));
    expect(weatherIcon(url, true, '', full)).toBe(weatherIcon(url, true, '', full + 7 * 864e5));
  });
  it('goes by the real sunset for each hour, not by 6 PM', () => {
    const at = { lat: 41.88, lon: -87.63 }, hour = (z: string, day: boolean, text: string) => byTheSun({ t: Date.parse(z), end: Date.parse(z) + 36e5, day, text }, at);
    expect(hour('2026-12-25T23:00Z', true, 'Mostly Sunny')).toMatchObject({ day: false, text: 'Mostly Clear' }); // 5 PM in Chicago, after a 4:24 sunset
    expect(hour('2026-12-25T23:00Z', true, 'Partly Sunny')).toMatchObject({ day: false, text: 'Partly Cloudy' });
    expect(hour('2026-06-25T00:00Z', false, 'Clear')).toMatchObject({ day: true, text: 'Sunny' }); // 7 PM in June
    expect(hour('2026-12-25T18:00Z', true, 'Sunny')).toMatchObject({ day: true, text: 'Sunny' });
  });
  it('knows the moon to within an hour', () => {
    const near = (from: string, p: number, real: string) => expect(Math.abs(nextPhase(Date.parse(from), p) - Date.parse(real))).toBeLessThan(HOUR);
    near('2027-01-01T00:00Z', 0.5, '2027-01-22T12:17Z');
    near('2024-04-01T00:00Z', 0, '2024-04-08T18:21Z');
    expect(moonName(Date.parse('2027-01-22T20:00Z'), tz)).toBe('Full moon');
    expect(moonName(Date.parse('2027-01-18T20:00Z'), tz)).toBe('Waxing gibbous');
    expect(moonLit(0.5)).toBe(1);
  });
});

describe('hurricane tracks', () => {
  const now = Date.UTC(2024, 9, 9, 3);
  // From the National Hurricane Center's advisory 16 for Milton, October 8, 2024
  const spot = (tau: number, validtime: string, maxwind: number, at: [number, number], more: object = {}) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: at }, properties: { stormname: 'Hurricane Milton', stormnum: 14, basin: 'AL', tau, validtime, maxwind, gust: maxwind + 30, stormsrc: 'Tropical Cyclone', tcdir: 9999, tcspd: 9999, advdate: '1000 PM CDT Tue Oct 08 2024', ...more } });
  const rows = [spot(24, '10/0000', 115, [-83.3, 26.8]), spot(0, '09/0000', 140, [-86.5, 23.4], { tcdir: 55, tcspd: 10 }), spot(12, '09/1200', 135, [-85.2, 24.7]), spot(72, '12/0000', 55, [-72, 29], { stormsrc: 'Post-Tropical Cyclone' })];
  it('reads a storm and its forecast in order', () => {
    const [s] = parseStorms(rows, now);
    expect(s).toMatchObject({ id: 'AL14', name: 'Hurricane Milton', short: 'Milton', moving: 'Moving northeast at 12 mph', advisory: '10:00 PM CDT Tue Oct 08' });
    expect(s!.spots.map((x) => [x.level, x.mph, x.now, x.post])).toEqual([['5', 160, true, false], ['4', 155, false, false], ['4', 130, false, false], ['S', 65, false, true]]);
    expect(s!.spots[0]!.lat).toBe(23.4);
  });
  it('ignores an advisory left behind, and refuses data it cannot read', () => {
    expect(parseStorms(rows, now + 3 * 24 * HOUR)).toEqual([]);
    expect(parseStorms([], now)).toEqual([]);
    expect(() => parseStorms([spot(0, 'soon', 100, [0, 0])], now)).toThrow();
  });
  it('places days in the right month', () => {
    expect(stormTime('01/0600', Date.UTC(2026, 7, 31, 20))).toBe(Date.UTC(2026, 8, 1, 6));
    expect(stormTime('31/1800', Date.UTC(2026, 8, 1, 2))).toBe(Date.UTC(2026, 7, 31, 18));
    expect(stormTime('01/0000', Date.UTC(2026, 11, 31, 20))).toBe(Date.UTC(2027, 0, 1));
  });
  it('knows the hurricane categories', () => {
    expect([33, 34, 63, 64, 82, 83, 95, 96, 112, 113, 136, 137].map(strength).join('')).toBe('DSS112233445');
  });
  it('draws the longest cone only, with colored coasts', () => {
    const cone = (fcstprd: number) => ({ type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [] }, properties: { stormnum: 14, basin: 'AL', fcstprd } });
    const coast = { type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: [] }, properties: { stormnum: 14, basin: 'AL', fcstprd: 120, tcww: 'HWR' } };
    const kinds = stormShapes(parseStorms(rows, now), [cone(72), cone(120)], [], [], [coast]).features.map((f) => f.properties!.kind);
    expect(kinds).toEqual(['cone', 'watch', 'now', 'spot', 'spot', 'spot']);
  });
  it('gives a past track to its own storm, even when two oceans share a number', () => {
    const two = parseStorms([spot(0, '09/0000', 140, [-86.5, 23.4], { binnumber: 'AT1' }), spot(0, '09/0000', 60, [-120, 15], { basin: 'EP', binnumber: 'EP2', stormname: 'Tropical Storm Test' })], now);
    const track = (p: object) => ({ type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: [] }, properties: { stormnum: 14, ...p } });
    const owners = stormShapes(two, [], [], [track({ binnumber: 'EP2' }), track({ binnumber: 'AT1' }), track({})], []).features.filter((f) => f.properties!.kind === 'past').map((f) => f.properties!.storm);
    expect(owners).toEqual(['EP14', 'AL14']);
  });
  it('fades the satellite picture only past the lower 48', () => {
    for (const [lat, lon] of [[48.4, -124.7], [24.5, -81.8], [32.5, -117.1], [25.9, -97.4], [49.4, -95.2], [47.4, -68.3], [44.8, -66.9], [40.4, -124.4]] as const) expect(edgeFade(...satelliteCell(lat, lon))).toBe(1);
    expect(edgeFade(0, 1200)).toBe(0);
  });
  it('loads radar only where radar exists when zoomed out', () => {
    const g = gridFor(clip({ west: -170, east: -20, north: 75, south: -40 }, RADAR_AREA), 1.5);
    expect(g.z).toBe(3);
    expect(g.nx * g.ny).toBeLessThanOrEqual(4);
  });
});

describe('small things that must agree', () => {
  const hour = (t: number, temp: number): Hourly => ({ t, end: t + HOUR, temp, pop: 0, wind: '5 mph', dir: 'N', icon: '/day/few', text: 'Sunny', day: true, hum: 50, dew: 30 });
  const wx = (now: Partial<Now> | null): Weather => ({ hourly: [hour(0, 40), hour(HOUR, 46), hour(2 * HOUR, 47)], now } as unknown as Weather);
  it('shows the measured weather for the hour under way, and the forecast after it', () => {
    const h = hoursAhead(wx({ temp: 48.2, text: 'Light Rain', icon: '/day/rain' }), 1.5 * HOUR);
    expect(h.map((p) => [p.temp, p.text])).toEqual([[48.2, 'Light Rain'], [47, 'Sunny']]);
    expect(hoursAhead(wx({ temp: 48, text: '', icon: '' }), 1.5 * HOUR)[0]).toMatchObject({ temp: 48, text: 'Sunny', icon: '/day/few' });
    expect(hoursAhead(wx({ temp: 48, wind: 12.4, dir: 'WNW' }), 1.5 * HOUR).map((p) => `${p.dir} ${p.wind}`)).toEqual(['WNW 12 mph', 'N 5 mph']);
    expect(hoursAhead(wx({ temp: 48, wind: 0.6, dir: '' }), 1.5 * HOUR)[0]).toMatchObject({ wind: '0 mph', dir: '' });
    expect(hoursAhead(wx({ temp: 48, wind: null, dir: '' }), 1.5 * HOUR)[0]).toMatchObject({ wind: '5 mph', dir: 'N' });
    expect(hoursAhead(wx(null), 1.5 * HOUR)[0]!.temp).toBe(46);
    expect(hoursAhead(wx({ temp: 48 }), 9 * HOUR)).toEqual([]);
  });
  it('mends words split at the end of a line', () => {
    expect(joinLines('flooding of low-\nlying areas\nand mid- \nlevel or upper-\n  level clouds')).toBe('flooding of low-lying areas and mid- level or upper-level clouds');
    expect(joinLines('mid-\nand upper levels')).toBe('mid- and upper levels');
  });
});

describe('Android app pictures', () => {
  // Chrome takes the smallest one at least as big as it wants, or else the biggest: 83 dp for the Home Screen, 128 dp while opening.
  const sizes = [335, 1024], pick = (want: number): number => sizes.find((s) => s >= want) ?? 1024;
  it('puts the real picture on the Home Screen and the plain one on the opening screen', () => {
    const icons = (JSON.parse(readFileSync('public/android/manifest.webmanifest', 'utf8')) as { icons: { src: string; sizes: string; purpose?: string }[] }).icons.filter((i) => i.purpose === 'maskable');
    expect(icons.map((i) => i.sizes)).toEqual(sizes.map((s) => `${s}x${s}`));
    expect(icons.map((i) => /launch/.test(i.src))).toEqual([false, true]);
    for (const density of [2.625, 2.8125, 3, 3.5, 4]) expect([pick(83 * density), pick(128 * density)]).toEqual(sizes);
  });
});
