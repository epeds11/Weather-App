/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { airDays, levelOf } from '../src/air';
import { forceOf } from '../src/force';
import { condition, fullerIcon, weatherIcon, wetterIcon, wordForce } from '../src/icons';
import { feelsLike, mergeAlerts, milesTo, type Alert, isOvernight, pairDays, type Hourly, type Period } from '../src/nws';
import { rainSummary } from '../src/summary';
import { HOUR, MIN, ago, sunTimes } from '../src/time';
import { parseDiscussion } from '../src/discussion';
import { afterSeven, dayOfReport, inches, measuredRain, measuredSnow, nightLows, type Daily, type Report, parseAirport, parseStations, pastDays, total, type HistDay } from '../src/history';
import { classify, noaaClass, spread } from '../src/radar/observed';
import { findZip } from '../src/geocode';
import { parseSaved, placeName } from '../src/store';
import { ahead, flow, mostly, rough, shares, softened, speed, steer, steered } from '../src/radar/ahead';
import { Player } from '../src/radar/player';
import { expectedRun } from '../src/radar/run';
import { N0Q_TABLE } from '../src/radar/n0q-table';
import { readFileSync } from 'node:fs';
import { RAMP_ROWS, TYPES, dbzToIndex, noaaToIndex, rampPixels, strengthTable, typeTable } from '../src/radar/palette';
import { noaaUrl, backupUrl, scansAt, bracket, buildTimeline, covers, fcstPicture, fcstUrl, around, gridFor, loadOrder, obsUrl } from '../src/radar/timeline';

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
    expect(fcstUrl(run + 3.5 * HOUR, run, { z: 4, x: 3, y: 5 })).toContain('REFP-F0210-202612251400/4/3/5.png');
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
  it('blends scans evenly while playing, and shows only the real ones when paused or at the newest', () => {
    const f = (m: number, kind: 'obs' | 'fcst' = 'obs') => ({ t: m * MIN, kind });
    const ready = [f(0), f(5), f(10), f(15), f(20), f(30, 'fcst')];
    const at = (i: number, m: number, on: boolean): [number, number][] => scansAt(ready, i, m * MIN, 20 * MIN, on).map((s) => [s.f.t / MIN, +s.share.toFixed(2)]);
    expect(at(1, 7.5, true)).toEqual([[0, 0.13], [5, 0.38], [10, 0.38], [15, 0.13]]);
    expect(at(1, 6, false)).toEqual([[5, 0.8], [10, 0.2]]);
    expect(at(4, 20, false)).toEqual([[20, 1]]);
    for (let m = 0; m < 20; m += 0.5) expect(scansAt(ready, Math.floor(m / 5), m * MIN, 20 * MIN, true).reduce((n, s) => n + s.share, 0)).toBeCloseTo(1);
    expect(scansAt([f(0), f(15), f(20)], 0, 5 * MIN, 20 * MIN, true).map((s) => +s.share.toFixed(2))).toEqual([0.58, 0.42]); // before the pictures in between arrive
  });
  it('changes what it blends little by little, right through "now" and into the forecast', () => {
    const tl = buildTimeline(NOW), at = (t: number): Map<number, number> => new Map(scansAt(tl.frames, tl.frames.findIndex((_, i) => tl.frames[i + 1]!.t > t), t, tl.latest, true).map((s) => [s.f.t, s.share]));
    for (let m = -40, was = at(tl.latest - 40.5 * MIN); m < 600; m += 0.5) {
      const is = at(tl.latest + m * MIN), all = new Set([...was.keys(), ...is.keys()]);
      for (const t of all) expect(Math.abs((is.get(t) ?? 0) - (was.get(t) ?? 0))).toBeLessThan(0.06);
      was = is;
    }
  });
  it('asks the backup only for times it keeps', () => {
    const g = { z: 7, x0: 33, y0: 49, nx: 2, ny: 3 };
    expect(backupUrl(NOW - HOUR, NOW, g)).toMatch(/conus_bref_qcd.*width=512&height=768&time=2026-12-25T16:07:00Z$/);
    expect([backupUrl(NOW - 2 * HOUR, NOW, g), backupUrl(NOW + MIN, NOW, g)]).toEqual([null, null]);
    expect([12.5, 24.5, 44].map((d) => noaaToIndex[dbzToIndex(d)]! * 0.5 - 32.5)).toEqual([15, 35, 55]);
    expect(noaaToIndex[0]).toBe(0);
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
    const inv = strengthTable();
    let off = 0;
    for (let i = 1; i < 256; i++) {
      const n = parseInt(N0Q_TABLE.slice(i * 6, i * 6 + 6), 16);
      off = Math.max(off, Math.abs(inv.at(((n >> 18) << 12) | (((n >> 10) & 63) << 6) | ((n >> 2) & 63)) - i));
    }
    expect(off).toBeLessThanOrEqual(3); // 1.5 dBZ, too small to see
  });
  it('hides faint clutter and shows real rain', () => {
    const r = rampPixels();
    expect(r[dbzToIndex(8) * 4 + 3]).toBe(0);
    expect(r[dbzToIndex(30) * 4 + 3]).toBeGreaterThan(200);
  });
});

describe('rain and snow colors', () => {
  it('reads type and strength back from every official color', () => {
    const inv = typeTable();
    TYPES.forEach(({ source }, t) => {
      expect(source).toHaveLength(22 * 6);
      for (let k = 2; k < 22; k++) { // the server never draws below 5 dBZ
        const n = parseInt(source.slice(k * 6, k * 6 + 6), 16);
        const v = inv.at(((n >> 18) << 12) | (((n >> 10) & 63) << 6) | ((n >> 2) & 63));
        expect([source.slice(k * 6, k * 6 + 6), v >> 8]).toEqual([source.slice(k * 6, k * 6 + 6), t + 1]);
        expect(Math.abs((v & 255) - dbzToIndex(k * 2.5 + 1.25))).toBeLessThanOrEqual(5);
      }
    });
  });
  it('keeps rain identical to observed radar', () => {
    const r = rampPixels();
    expect(r).toHaveLength(RAMP_ROWS * 1024);
    expect(r.slice(1024, 2048)).toEqual(r.slice(0, 1024));
  });
  it('expects a forecast run about two hours after it starts', () => {
    const at = (h: number, m: number): number => Date.UTC(2026, 11, 25, h, m);
    expect([expectedRun(at(20, 5)), expectedRun(at(20, 15)), expectedRun(at(1, 0))]).toEqual([at(17, 0), at(18, 0), at(-2, 0)]);
  });
  it('asks for a whole forecast picture of the same area, run and minute', () => {
    const run = Date.UTC(2026, 11, 25, 6), g = { z: 6, x0: 0, y0: 0, nx: 64, ny: 32 };
    const u = new URL(fcstPicture(run + 3.5 * HOUR, run, g)!).searchParams;
    expect(['year', 'month', 'day', 'hour', 'f', 'WIDTH', 'HEIGHT', 'BBOX'].map((k) => u.get(k))).toEqual(['2026', '12', '25', '06', '0210', '16384', '8192', '-20037508.34,0.00,20037508.34,20037508.34']);
    expect([fcstPicture(run - HOUR, run, g), fcstPicture(run + 18.25 * HOUR, run, g), fcstPicture(run + 7 * MIN, run, g), fcstPicture(run + HOUR, run, { ...g, z: 5 })]).toEqual([null, null, null, null]);
  });
  it('asks for forecast tiles that carry the type', () => expect(fcstUrl(HOUR * 5, 0, { z: 4, x: 3, y: 5 })).toContain('REFP-F0300'));
});

describe("forecasters' notes", () => {
  const raw = `\n000\nFXUS65 KXXX 251155\nAFDXXX\n\nArea Forecast Discussion\nNational Weather Service Somewhere\n455 AM MST Fri Dec 25 2026\n\n...New AVIATION...\n
.KEY MESSAGES... \n \n- Light snow in the\n  mountains tonight.\n\n- Windy Sunday.\n\n&&\n
.SHORT TERM /TODAY THROUGH SUNDAY/...\nIssued at 1109 PM MST Thu Dec 24 2026\n\nSnow develops\nlate, with 1-3" likely.\n\n...Winds...\nGusts near 40 mph.\n\n&&\n
.LONG TERM.../Monday through Friday/\nMild.\n\n.AVIATION...VFR through 12Z.\n\n&&\n
.PRELIMINARY POINT TEMPS/POPS...\nAAA  72  55  75 / 10  0\nBBB  70  51  74 / 10  0\n\n&&\n
.XXX WATCHES/WARNINGS/ADVISORIES...\nCO...None.\nWY...Wind Advisory until noon for\n     WYZ101.\n&&\n\n$$\n\nSMITH/JONES\n`;
  const s = parseDiscussion(raw);
  it('finds each section and separates the specialist ones', () => {
    expect(s.map((x) => [x.title, x.when, x.main])).toEqual([
      ['Key messages', '', true], ['Short term', 'Today through Sunday', true], ['Long term', 'Monday through Friday', true],
      ['Aviation', '', false], ['Preliminary point temps/pops', '', false], ['Watches, warnings and advisories', '', false]]);
  });
  it('joins wrapped lines but keeps bullets, headings, tables and coded lists', () => {
    expect(s[0]!.blocks).toEqual([{ kind: 'item', text: 'Light snow in the mountains tonight.' }, { kind: 'item', text: 'Windy Sunday.' }]);
    expect(s[1]!.blocks).toEqual([{ kind: 'issued', text: 'Issued at 11:09 PM MST Thu Dec 24 2026' }, { kind: 'p', text: 'Snow develops late, with 1-3" likely.' }, { kind: 'head', text: 'Winds' }, { kind: 'p', text: 'Gusts near 40 mph.' }]);
    expect(s[4]!.blocks[0]!.kind).toBe('table');
    expect(s[5]!.blocks.map((b) => b.text)).toEqual(['CO...None.', 'WY...Wind Advisory until noon for WYZ101.']);
  });
  it("leaves out the header codes and the forecasters' names", () => expect(JSON.stringify(s)).not.toMatch(/SMITH|FXUS|&&|\$\$/));
  it('still shows a bulletin with no sections', () => expect(parseDiscussion('000\nArea Forecast Discussion\n\nQuiet weather.')[0]!.blocks).toEqual([{ kind: 'p', text: 'Quiet weather.' }]));
});

describe('past weather', () => {
  it('lists complete days only, in the place\'s own time zone', () => {
    const t = Date.UTC(2026, 11, 25, 6); // still Dec 24 in Denver
    expect(pastDays(t, 'America/Denver', 2)).toEqual(['2026-12-22', '2026-12-23']);
    expect(pastDays(t, 'America/New_York', 2)).toEqual(['2026-12-23', '2026-12-24']);
    expect(new Set(pastDays(Date.UTC(2026, 10, 10), 'America/New_York')).size).toBe(30); // across a clock change
  });
  it('adds up ice and names what fell', () => {
    const d = parseAirport('station,valid,wxcodes,ice_accretion_1hr\nAAA,2026-12-20 01:54,-FZRA BR,0.05\nAAA,2026-12-20 02:54,-FZRA PL,0.10\nAAA,2026-12-20 03:54,-RA,T\nAAA,2026-12-21 03:54,,\n').get('AAA')!;
    expect(d.get('2026-12-20')!.ice).toBeCloseTo(0.15);
    expect([...d.get('2026-12-20')!.seen]).toEqual(['Freezing rain', 'Sleet', 'Rain']);
    expect(d.get('2026-12-21')).toMatchObject({ ice: 0, seen: new Set(), snow: [0, 0], wet: [0, 0] });
    expect(() => parseAirport('Too many requests')).toThrow();
  });
  it('ignores the ice sensor on days without freezing rain', () =>
    expect(parseAirport('station,valid,wxcodes,ice_accretion_1hr\nA,2026-12-20 03:00,,6.32\nA,2026-12-20 04:00,-SN,0.02').get('A')!.get('2026-12-20')!.ice).toBe(0));
  it('matches a morning report to the day most of it fell', () => {
    const a = parseAirport('station,valid,wxcodes,ice_accretion_1hr\nA,2026-12-22 01:00,-SN,\nA,2026-12-22 02:00,SN,\nA,2026-12-21 23:00,-SN,').get('A');
    expect(dayOfReport('2026-12-22', 'snow', a)).toBe('2026-12-22');
    expect(dayOfReport('2026-12-23', 'snow', a)).toBe('2026-12-22');
    expect(dayOfReport('2026-12-22', 'snow', undefined)).toBe('2026-12-21');
  });
  it('gives each day the low of the night that followed', () => {
    const head = 'station,valid,wxcodes,ice_accretion_1hr,tmpf\n';
    // Friday evening 40, Saturday 5 AM 30, then a cold front takes Saturday 11 PM down to 10 and Sunday 6 AM to 4.
    const h = parseAirport(`${head}A,2026-12-18 14:00,,,55\nA,2026-12-18 21:00,,,40\nA,2026-12-19 05:00,,,30\nA,2026-12-19 23:00,,,10\nA,2026-12-20 06:00,,,4\nA,2026-12-20 12:00,,,20`).get('A')!;
    expect([h.get('2026-12-18')!.night, h.get('2026-12-19')!.low, h.get('2026-12-19')!.night]).toEqual([30, 10, 4]);
    const keys = ['2026-12-18', '2026-12-19'];
    // This spot runs 2 degrees colder than the airport, and Sunday's record is not in yet.
    const n = nightLows(keys, new Map([['2026-12-18', 38], ['2026-12-19', 8]]), h);
    expect(n.get('2026-12-18')).toBe(28);
    expect(n.get('2026-12-19')).toBe(2);
    expect(nightLows(keys, new Map([['2026-12-19', 8]]), undefined)).toEqual(new Map([['2026-12-18', 8]]));
  });
  it('does not call freezing rain plain rain', () => expect([...parseAirport('station,valid,wxcodes,ice_accretion_1hr\nA,2026-01-01 01:00,-FZRA,').get('A')!.get('2026-01-01')!.seen]).toEqual(['Freezing rain']));
  it('totals amounts, traces and gaps', () => {
    const day = (snow: number | null) => ({ snow }) as HistDay;
    expect(total([day(1.2), day(null), day(0.0001), day(2)], 'snow')).toEqual({ sum: 3.2, missing: 1, trace: false });
    expect(total([day(0), day(0.0001)], 'snow').trace).toBe(true);
    expect([inches(null, 1), inches(0, 1), inches(0.0001, 2), inches(0.81, 2), inches(5.7, 1)]).toEqual(['No report', 'None', 'Trace', '0.81 in', '5.7 in']);
  });
  const KEYS = Array.from({ length: 10 }, (_, i) => `2026-12-${String(i + 10)}`);
  const NEXT = [...KEYS, '2026-12-20'];
  const gauge = (name: string, miles: number, flags: string, rain: Record<string, number | null>, dates = NEXT): Report => ({
    s: { name, miles, flags, net: 'X', id: name }, m: new Map(dates.map((date) => [date, { date, precip: date in rain ? rain[date] : 0 } as Daily])),
  });
  const est = (v: Record<string, number> = {}) => new Map(KEYS.map((k) => [k, v[k] ?? 0]));
  const calm = new Map(KEYS.map((k) => [k, { ice: 0, seen: new Set<string>(), snow: [0, 0], wet: [0, 0] } as never]));
  it('leads with the nearest steady gauge and fills its gaps from others', () => {
    const patchy = gauge('patchy', 1, 'n', { '2026-12-12': 0.1 }, KEYS.slice(0, 5));
    const steady = gauge('steady', 2, 'n', { '2026-12-12': 0.5, '2026-12-15': null });
    const far = gauge('far', 4, 'n', { '2026-12-15': 9 }), third = gauge('third', 3, 'n', { '2026-12-15': 0.3 });
    const r = measuredRain([patchy, steady, third, far], KEYS, undefined, est());
    expect([r.get('2026-12-12'), r.get('2026-12-15')]).toEqual([{ v: 0.5, from: { name: 'steady', miles: 2 } }, { v: 0.3, from: { name: 'third', miles: 3 } }]);
  });
  it('leaves days to radar when the only gauge is too far away, unless there is no radar', () => {
    const g = [gauge('far', 6, 'n', { '2026-12-12': 0.5 })];
    expect([measuredRain(g, KEYS, undefined, est()).size, measuredRain(g, KEYS, undefined, est(), 10).get('2026-12-12')?.v]).toEqual([0, 0.5]);
  });
  it('keeps only the rain after 7 AM when the morning report has the rest', () => expect([afterSeven(0.4, [3, 1]), afterSeven(0.4, [5, 0]), afterSeven(0.4)]).toEqual([0.1, 0, 0.4]));
  it('ignores a gauge that caught almost nothing', () => {
    const r = measuredRain([gauge('stuck', 1, 'n', {}), gauge('good', 2, 'n', { '2026-12-12': 0.9 })], KEYS, undefined, est({ '2026-12-12': 1 }));
    expect(r.get('2026-12-12')).toEqual({ v: 0.9, from: { name: 'good', miles: 2 } });
  });
  it('drops a reading that cannot be right', () => {
    const r = measuredRain([gauge('typo', 1, 'n', { '2026-12-12': 25, '2026-12-14': 0.6 }), gauge('good', 2, 'n', { '2026-12-12': 2.4 })], KEYS, undefined, est({ '2026-12-12': 2, '2026-12-14': 0.5 }));
    expect([r.get('2026-12-12')?.v, r.get('2026-12-14')?.v]).toEqual([2.4, 0.6]);
  });
  it('moves morning reports to the day before, and leaves out a day whose report is not in', () => {
    const r = measuredRain([gauge('dawn', 1, 'm', { '2026-12-13': 0.4 }, KEYS)], KEYS, calm, est());
    expect([r.get('2026-12-12')?.v, r.get('2026-12-13')?.v, r.has('2026-12-19')]).toEqual([0.4, 0, false]);
  });
  const snow = (name: string, miles: number, fell: Record<string, number | null>): Report => ({
    s: { name, miles, flags: 'm', net: 'X', id: name }, m: new Map(NEXT.map((date) => [date, { date, precip: null, snow: date in fell ? fell[date] : 0 } as Daily])),
  });
  it('takes snow from observers within 10 miles only', () => {
    const r = measuredSnow([snow('near', 6, { '2026-12-13': 4 })], KEYS, calm), far = measuredSnow([snow('far', 14, { '2026-12-13': 4 })], KEYS, calm);
    expect([r.get('2026-12-12'), far.size]).toEqual([{ v: 4, from: { name: 'near', miles: 6 } }, 0]);
  });
  it('ignores snow observers and readings that do not fit the neighbors', () => {
    const b = snow('b', 3, { '2026-12-13': 5 }), c = snow('c', 5, { '2026-12-13': 6 });
    expect(measuredSnow([snow('zeros', 1, {}), b, c], KEYS, calm).get('2026-12-12')).toEqual({ v: 5, from: { name: 'b', miles: 3 } });
    expect(measuredSnow([snow('typo', 1, { '2026-12-13': 55 }), b, c], KEYS, calm).get('2026-12-12')?.v).toBe(5);
    expect(measuredSnow([snow('zeros', 1, {}), b], KEYS, calm).get('2026-12-12')?.v).toBe(0); // one neighbor is not enough to overrule it
  });
  it('sorts stations by distance', () => {
    const s = parseStations('CCO|CO-X-1|40.50|-105.00|Far|m\nACO|DEN|40.01|-105.00|Near|na', { lat: 40, lon: -105 });
    expect(s.map((x) => [x.id, x.net, Math.round(x.miles)])).toEqual([['DEN', 'CO_ASOS', 1], ['CO-X-1', 'CO_COCORAHS', 35]]);
  });
});

describe('nearby alerts', () => {
  const box = { type: 'Polygon' as const, coordinates: [[[-105, 40], [-104, 40], [-104, 41], [-105, 41], [-105, 40]]] };
  it('measures the distance to an alert area', () => {
    expect(milesTo(40.5, -104.5, box)).toBe(0);
    expect(milesTo(39.95, -104.5, box)).toBeCloseTo(3.45, 1);
    expect(milesTo(41.1, -103.9, box)).toBeGreaterThan(8);
  });
  it('lists alerts for the spot first, without repeats or expired ones', () => {
    const a = (id: string, severity: string, ends = 100) => ({ id, severity, ends }) as Alert;
    expect(mergeAlerts([a('x', 'Minor')], [a('x', 'Minor'), a('old', 'Extreme', 1), a('m', 'Minor'), a('s', 'Severe')], 50).map((v) => v.id)).toEqual(['x', 's', 'm']);
  });
});

describe('feels like', () => it('matches the official tables', () => {
  expect(Math.round(feelsLike(20, 15, 50))).toBe(6);
  expect(Math.round(feelsLike(90, 5, 70))).toBe(106);
  expect(feelsLike(65, 20, 50)).toBe(65);
}));

describe('observed rain and snow', () => {
  it('reads the NOAA colors', () => expect([[200, 200, 200], [4, 80, 164], [0, 249, 0], [110, 255, 255]].map(([r, g, b]) => noaaClass(r!, g!, b!))).toEqual([2, 1, 1, 3]));
  it('spreads each type to the nearest empty cells', () => expect([...spread(new Uint8Array([1, 0, 0, 0, 0, 2]), 6, 1).v]).toEqual([1, 1, 1, 2, 2, 2]));
  const one = (noaa: number | null, model: number | null, old = false) => classify(noaa === null ? null : new Uint8Array([noaa]), model === null ? null : new Uint8Array([model]), 1, 1, 6, old).type[0];
  it('trusts NOAA for rain and snow, and the model for sleet, ice and the band near freezing', () => {
    expect([one(1, 2), one(2, 1), one(2, 3), one(2, 4), one(3, 2), one(3, 0), one(1, null)]).toEqual([1, 2, 3, 4, 2, 1, 1]);
  });
  it('goes by the model for older frames, then by the oldest NOAA picture', () => expect([one(1, 2, true), one(2, 0, true), one(null, 4, true), one(null, null)]).toEqual([2, 2, 4, 0]));
  it('asks NOAA only for times it still has', () => {
    const now = Date.UTC(2026, 11, 25, 12, 7), g = { z: 1, x0: 0, y0: 0, nx: 1, ny: 1 };
    const a = noaaUrl(now - 30 * MIN, now, g), b = noaaUrl(now - 5 * HOUR, now, g);
    expect([a.old, a.url.includes('time=2026-12-25T11:30:00Z'), a.url.includes('bbox=-20037508.34,0.00,0.00,20037508.34')]).toEqual([false, true, true]);
    expect([b.old, b.url.includes('time=2026-12-25T10:20:00Z')]).toEqual([true, true]);
  });
});

describe('zip codes', () => {
  const file = (d: number) => readFileSync(`public/zips/${d}.txt`, 'utf8');
  it('finds a zip with its own location', () => {
    const z = findZip(file(8), '80210')!;
    expect(z).toMatchObject({ id: 'zip-80210', name: 'Denver', state: 'CO' });
    expect(z.lat).toBeCloseTo(39.68, 1); // south Denver, not the city center at 39.74
    expect(placeName({ ...z, tz: 'America/Denver' })).toBe('Denver 80210');
  });
  it('keeps leading zeros and rejects unknown zips', () => {
    expect(findZip(file(0), '02134')).toMatchObject({ name: 'Allston', state: 'MA' });
    expect(findZip(file(0), '00000')).toBeNull();
  });
  it('puts big rural zips where people live', () => {
    expect(findZip(file(8), '83716')!.lon).toBeCloseTo(-116, 0); // Boise, not the mountains to the east
    expect(findZip(file(6), '66040')!.lat).toBeCloseTo(38.35, 1); // La Cygne, KS, wrong in GeoNames
  });
  it('ships only well-formed rows', () => {
    for (let d = 0; d < 10; d++) for (const r of file(d).split('\n')) if (!/^\d{5}\|\d\d\.\d{3}\|-?\d{2,3}\.\d{3}\|[^|]+\|[A-Z]{2}$/.test(r)) throw new Error(r);
  });
  it('still reads lists saved before zip codes existed', () => {
    const c = { id: '1', name: 'Denver', state: 'CO', lat: 1, lon: 2, tz: 'America/Denver' };
    expect(parseSaved(JSON.stringify({ cities: [c, { ...c, id: 'zip-1', zip: '80210' }], defaultId: '1' })).cities).toHaveLength(2);
  });
});

describe('plain-English summary', () => {
  const s = (p: number[], text?: string, temp?: number) => rainSummary(hours(p, text, temp), NOW, TZ);
  it('says nothing when it will be dry', () => expect(s(pops(30, { 3: 20 }))).toBe(''));
  it('never says now when radar is clear', () => {
    expect(rainSummary(hours(pops(30, { 0: 90, 1: 80 })), NOW, TZ, true)).toBe('Rain likely at times, ending by 2 PM.');
    expect(rainSummary(hours(Array(30).fill(90)), NOW, TZ, true)).toBe('Rain likely at times through the next 24 hours.');
  });
  it('rain later today', () => expect(s(pops(30, { 4: 60, 5: 80, 6: 80, 7: 55 }))).toBe('Rain likely around 4 PM, ending by 8 PM.'));
  it('rain now', () => expect(s(pops(30, { 0: 90, 1: 80 }))).toBe('Rain likely now, ending by 2 PM.'));
  it('ignores a one-hour lull', () => expect(s(pops(30, { 4: 60, 6: 80 }))).toBe('Rain likely around 4 PM, ending by 7 PM.'));
  it('a single hour', () => expect(s(pops(30, { 4: 60 }))).toBe('Rain likely around 4 PM, but not for long.'));
  it('carries on through a lower chance', () => {
    expect(s(pops(40, { 14: 24, 15: 43, 16: 55, 17: 49, 18: 37, 19: 47, 20: 54, 21: 75, 22: 90, 23: 100, 24: 100, 25: 100 }))).toBe('Rain likely around 4 AM tonight, continuing after that.');
    expect(s(pops(30, { 0: 90, 1: 60, 2: 40, 3: 31, 4: 28 }))).toBe('Rain likely now, ending by 3 PM.');
  });
  it('mentions another round', () => {
    expect(s(pops(40, { 4: 60, 8: 70, 9: 80 }))).toBe('Rain likely around 4 PM, then more around 8 PM.');
    expect(s(pops(40, { 0: 90, 1: 80, 8: 70 }))).toBe('Rain likely now, ending by 2 PM, then more around 8 PM.');
    expect(s(pops(40, { 19: 60, 20: 60, 26: 70 }))).toBe('Rain likely around 7 AM, ending by 9 AM, then more around 2 PM tomorrow.');
    expect(s(pops(40, { 4: 60, 9: 30 }))).toBe('Rain likely around 4 PM, but not for long.'); // a slim chance later is not another round
    const p = hours(pops(40, { 0: 90, 1: 80, 8: 70 })); p[8]!.text = 'Snow Likely';
    expect(rainSummary(p, NOW, TZ)).toBe('Rain likely now, ending by 2 PM, then snow around 8 PM.');
  });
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
    const snow = 'https://api.weather.gov/icons/land/day/snow,60?size=medium';
    expect(['Rain And Snow Likely', 'Chance Rain And Snow Showers', 'Light Snow', 'Snow Showers', 'Heavy Snow then Slight Chance T-storms'].map((t) => condition(snow, t))).toEqual(['mix', 'mix', 'snow', 'snow', 'snow']);
    expect(condition('https://api.weather.gov/icons/land/day/rain,30/snow,20', 'Chance Light Rain then Slight Chance Light Snow')).toBe('mix');
    expect(condition('https://api.weather.gov/icons/land/day/rain,60', 'Rain Showers Likely')).toBe('rain');
    const full = (short: string, long: string): string => condition(fullerIcon('https://api.weather.gov/icons/land/night/snow,40/bkn?size=medium', short, long), short);
    expect(full('Patchy Fog then Mostly Cloudy', 'Patchy fog and a chance of rain and snow before midnight.')).toBe('mix');
    expect(full('Patchy Fog', 'A chance of snow. New rainfall amounts less than a tenth of an inch possible.')).toBe('snow');
    expect(full('Heavy Snow', 'Heavy snow, then a slight chance of rain.')).toBe('snow');
    const wet = (parts: string): string => wetterIcon(`https://api.weather.gov/icons/land/day/${parts}?size=medium`).replace(/^.*day\/|\?.*$/g, '');
    expect(['bkn/snow,70', 'rain,20/rain,60', 'bkn/rain,20', 'rain,60/snow,40', 'snow,50', 'tsra,40/rain,80', 'rain,80/tsra,40', 'sct/bkn'].map(wet)).toEqual(['snow,70/bkn', 'rain,60/rain,20', 'bkn/rain,20', 'rain,60/snow,40', 'snow,50', 'tsra,40/rain,80', 'tsra,40/rain,80', 'sct/bkn']);
    expect(wetterIcon('')).toBe('');
  });
  it('tells light, moderate and heavy rain and snow apart', () => {
    expect(['Chance Light Snow', 'Flurries', 'Heavy Snow then Slight Chance T-storms', 'Light Rain then Rain', 'Light Snow then Partly Cloudy', 'Rain Showers Likely', 'Light Wind', 'Sunny'].map(wordForce)).toEqual([1, 1, 3, null, 1, null, null, null]);
    const at = Date.UTC(2026, 11, 26, 12), H = 36e5, half = (water: number, snow = 0) => [0, 6].map((h) => ({ t: at + h * H, end: at + (h + 6) * H, water: water / 2, snow: snow / 2, ice: 0 }));
    const f = (code: string, text: string, amounts = half(0), hours = 12) => forceOf({ t: at, end: at + hours * H, icon: `/land/day/${code}`, text }, amounts);
    expect([0.05, 0.4, 1.2].map((w) => f('rain,80', 'Rain', half(w)))).toEqual([1, 2, 3]);
    expect([0.05, 0.4, 1.2].map((w) => f('rain,80', 'Light Rain', half(w)))).toEqual([1, 1, 1]); // the forecasters' own word comes first
    expect([[0.04, 0.5], [0.2, 2], [0.6, 6]].map(([w, s]) => f('snow,80', 'Snow', half(w!, s)))).toEqual([1, 2, 3]);
    expect(f('snow,80', 'Snow', half(0.5))).toBe(3); // snowfall not forecast yet, so judged from its water
    expect(f('snow,80', 'Rain And Snow', half(0.4, 0.1))).toBe(2);
    expect([0.12, 0.9, 3.6].map((w) => f('rain,80', 'Rain', half(w), 1))).toEqual([1, 2, 3]);
    expect(f('rain,80', 'Rain', [])).toBe(2);
    const marks = (code: string, force: 1 | 2 | 3): number => (weatherIcon(`/land/day/${code}`, true, '', 0, force).match(/l-1\.6 5|M0-3\.2v6\.4/g) ?? []).length;
    expect(['rain', 'rain_showers', 'snow', 'rain_snow', 'tsra'].map((c) => [marks(c, 1), marks(c, 2), marks(c, 3)])).toEqual([[2, 3, 5], [2, 3, 5], [2, 3, 5], [2, 4, 6], [2, 4, 6]]);
  });
  it('writes ages', () => expect(ago(0, 90 * MIN)).toBe('2 hr ago'));
});

describe('drawing the radar', () => {
  const frame = (t: number) => ({ t, kind: 'obs' as const });
  const setup = (have: number[]) => {
    const shown: [number, number, number][] = [];
    const source = { timeline: { now: 0, start: -10, end: 10, latest: 0, frames: [] }, readyFrames: () => [frame(0), frame(10)], peek: (f: { t: number }) => (have.includes(f.t) ? f.t + 1 : null), image: () => new Promise<number | null>(() => {}) };
    const player = new Player<number>(source, { shown: [null, null], show: (a, b, mix) => shown.push([a, b, mix]) });
    return { player, shown };
  };
  it('shows a frame as soon as it is ready, without waiting for the next one', () => {
    const { player, shown } = setup([0]);
    expect(player.draw()).toBe(true);
    expect(shown).toEqual([[1, 1, 0]]);
  });
  it('waits for both frames when it stands between them', () => {
    const { player, shown } = setup([0]);
    player.t = 5;
    expect(player.draw()).toBe(false);
    expect(shown).toEqual([]);
  });
});

describe('radar moved ahead', () => {
  const W = 256, grid = { z: 6, x0: 15, y0: 23, nx: 1, ny: 1 };
  /** Round storms at these spots, strongest in the middle. */
  const storms = (...at: [number, number][]): Uint8Array => Uint8Array.from({ length: W * W }, (_, i) => Math.max(0, ...at.map(([x, y]) => { const d = Math.hypot((i % W) - x, Math.floor(i / W) - y); return d < 24 ? 160 - d * 2 : 0; })));
  const typed = (v: Uint8Array, type: number): Uint8Array => Uint8Array.from({ length: v.length * 2 }, (_, i) => (i & 1 ? (v[i >> 1] ? type : 0) : v[i >> 1]!));
  const now = storms([120, 120], [70, 160]), before = storms([100, 128], [50, 168]);
  const start = { typed: true, data: typed(now, 2), grid, wide: now, around: grid, flow: flow(rough(before, W, W, 6), rough(now, W, W, 6), 30) };
  const at = (d: Uint8Array, x: number, y: number): [number, number] => [d[(y * W + x) * 2]!, d[(y * W + x) * 2 + 1]!];
  it('finds which way storms are going', () => {
    const [x, y] = speed(start.flow, 120, 120);
    expect(x * 30).toBeCloseTo(20, 0);
    expect(y * 30).toBeCloseTo(-8, 0);
  });
  it('stays still when there is nothing to follow', () => {
    const none = new Uint8Array(W * W);
    expect(speed(flow(rough(none, W, W, 6), rough(none, W, W, 6), 30), 100, 100)).toEqual([0, 0]);
  });
  it('carries a storm on, with its type, and brings the model in slowly', () => {
    const model = typed(storms([200, 60]), 1);
    const soon = ahead(start, model, 30), late = ahead(start, model, 300);
    expect(at(soon, 140, 112)[0]).toBeGreaterThan(150);
    expect(at(soon, 140, 112)[1]).toBe(2);
    expect(at(soon, 200, 60)[0]).toBeLessThan(90); // still too faint to see
    expect(at(late, 200, 60)).toEqual([160, 1]);
    expect(late).toEqual(model);
  });
  it('hands over from radar to model without a gap or a jump', () => {
    expect(shares(0)).toEqual({ radar: 1, model: 0 });
    expect(shares(300)).toEqual({ radar: 0, model: 1 });
    for (let m = 0; m < 300; m += 15) {
      const a = shares(m), b = shares(m + 15);
      expect(Math.max(b.radar, b.model)).toBeGreaterThan(0.6);
      expect(Math.max(Math.abs(b.radar - a.radar), Math.abs(b.model - a.model))).toBeLessThan(0.16);
    }
  });
  it('keeps storms on one course through "now", at every zoom', () => {
    expect([steer(-60), steer(0), steer(100), steer(270)]).toEqual([0, 1, 1, 0]);
    const own = steered(start, 15, 1, null), [x, y] = speed(own, 120, 120), [sx, sy] = speed(start.flow, 120, 120);
    expect([x, y]).toEqual([expect.closeTo(sx, 1), expect.closeTo(sy, 1)]);
    // Seen from twice as close, the same movement covers twice as many dots.
    const near = steered({ ...start, grid: { z: 7, x0: 30, y0: 46, nx: 2, ny: 2 } }, 15, 1, null);
    expect(speed(near, 240, 240)[0]).toBeCloseTo(2 * sx, 1);
    const still = { nx: 2, ny: 2, step: 256, minutes: 15, vx: new Float32Array(4), vy: new Float32Array(4) };
    expect(speed(steered(start, 15, 0.5, still), 120, 120)[0]).toBeCloseTo(sx / 2, 1);
  });
  it('never shows a forecast picture on its own while playing, so none stands out sharper than the rest', () => {
    const tl = buildTimeline(NOW);
    for (let m = 30; m < 600; m += 1) {
      const t = tl.latest + m * MIN, i = tl.frames.findIndex((_, n) => tl.frames[n + 1]!.t > t);
      expect(Math.max(...scansAt(tl.frames, i, t, tl.latest, true).map((x) => x.share))).toBeLessThan(0.7);
    }
  });
  it('stays as even when forecast pictures are missing or have yet to load', () => {
    const tl = buildTimeline(NOW), every = (n: number): typeof tl.frames => tl.frames.filter((f) => f.kind === 'obs' || f.t % (n * MIN) === 0);
    const holes = tl.frames.filter((f, i) => f.kind === 'obs' || i % 5);
    for (const [frames, most] of [[every(30), 0.62], [every(60), 0.62], [holes, 0.75]] as const) {
      let was: Map<number, number> | null = null;
      for (let m = 70; m < 480; m += 0.5) {
        const t = tl.latest + m * MIN, i = frames.findIndex((_, n) => frames[n + 1]!.t > t), is = new Map(scansAt(frames, i, t, tl.latest, true).map((s) => [s.f.t, s.share]));
        expect([...is.values()].reduce((a, b) => a + b)).toBeCloseTo(1);
        expect(Math.max(...is.values())).toBeLessThan(most);
        if (was) for (const k of new Set([...was.keys(), ...is.keys()])) expect(Math.abs((is.get(k) ?? 0) - (was.get(k) ?? 0))).toBeLessThan(0.06);
        was = is;
      }
    }
  });
  it('lets radar and model storms side by side each go their own way', () => {
    const blocks = new Float32Array(128); // radar on the left half, model on the right
    for (let k = 0; k < 64; k++) blocks[k * 2 + (k % 8 < 4 ? 0 : 1)] = 100;
    const part = mostly([blocks], 1, 1, 0.5), still = { nx: 2, ny: 2, step: 256, minutes: 15, vx: new Float32Array(4), vy: new Float32Array(4) };
    expect(part[4 * 9]).toBeGreaterThan(0.9);
    expect(part[4 * 9 + 8]).toBeLessThan(0.1);
    expect([...mostly([new Float32Array(128)], 1, 1, 0.5)].every((v) => v === 0.5)).toBe(true);
    const both = steered(start, 15, part, still);
    expect(both.vx[4 * 9 + 8]!).toBeLessThan(both.vx[4 * 9]! * 0.3);
  });
  it('says where a forecast picture shows radar and where the model', () => {
    const blocks = new Float32Array(128), k = (x: number, y: number): number => ((y >> 5) * 8 + (x >> 5)) * 2;
    ahead(start, typed(storms([200, 60]), 1), 60, blocks);
    expect(blocks[k(155, 105)]).toBeGreaterThan(0);
    expect(blocks[k(155, 105) + 1]).toBe(0);
    expect(blocks[k(200, 60) + 1]).toBeGreaterThan(0);
    expect(blocks[k(200, 60)]).toBe(0);
  });
  it('evens out speckle without moving or fading a storm', () => {
    const one = softened(start.data, W, W, 2);
    expect(Math.abs(at(one, 120, 120)[0] - at(start.data, 120, 120)[0])).toBeLessThan(4);
    expect(at(one, 120, 120)[1]).toBe(2);
    expect(at(one, 10, 10)).toEqual([0, 0]);
    const hole = start.data.slice(); hole[(110 * W + 120) * 2] = hole[(110 * W + 120) * 2 + 1] = 0;
    const [v, type] = at(softened(hole, W, W, 2), 120, 110);
    expect(v).toBeGreaterThan(110);
    expect(type).toBe(2); // snow stays snow
  });
  it('looks beyond a close-up view for storms on their way in', () => {
    expect(around({ z: 7, x0: 33, y0: 48, nx: 3, ny: 3 })).toEqual({ z: 6, x0: 16, y0: 23, nx: 3, ny: 3 });
    expect(around(grid)).toBe(grid);
  });
});
