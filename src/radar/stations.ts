import type { FeatureCollection } from 'geojson';
import { turn } from '../gate';
import { IEM, getJson } from '../net';
import type { City } from '../store';
import { HOUR, MIN } from '../time';
import { NEIGHBORS } from './alerts';
import { areaOf, findRuns, forecastMap, sampleAt, type Runs, type Sheet } from './grids';
import { StepLoader } from './steps';
import { floorTo, type Frame } from './timeline';

const KNOT = 1.15078; // in miles per hour
export interface Reading { lat: number; lon: number; temp: number | null; wind: number | null; dir: number | null; t: number }
export interface RawReading { lat: number; lon: number; tmpf: number | null; sknt: number | null; drct: number | null; utc_valid: string }
/** One hour of numbers for the map. The saved place's own is kept apart, so it can be drawn with its dot. */
export interface Hour { list: Reading[]; home: Reading | null }
export type Kind = 'temp' | 'wind';

/** Airport weather stations that reported in the past 90 minutes. */
export const parseReadings = (rows: RawReading[], now: number): Reading[] => rows.flatMap((r) => {
  const t = Date.parse(r.utc_valid);
  if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon) || !(now - t < 1.5 * HOUR)) return [];
  const temp = r.tmpf !== null && r.tmpf > -80 && r.tmpf < 135 ? r.tmpf : null;
  return [{ lat: r.lat, lon: r.lon, temp, wind: r.sknt === null ? null : r.sknt * KNOT, dir: r.drct, t }];
});

/** Loads the home state first, then its neighbors, handing over the growing list each time. */
export async function loadReadings(state: string, onMore: (r: Reading[]) => void): Promise<Reading[]> {
  const all: Reading[] = [];
  let failed = 0;
  await Promise.all(statesNear(state).map(async (s) => {
    try {
      const j = await turn(() => getJson<{ data: RawReading[] }>(`${IEM}/api/1/currents.json?network=${s}_ASOS`));
      all.push(...parseReadings(j.data, Date.now()));
      onMore(all);
    } catch { failed++; }
  }));
  if (!all.length && failed) throw new Error('station readings are not responding');
  return all;
}
const statesNear = (state: string): string[] => [state, ...(NEIGHBORS[state] ?? '').split(' ').filter(Boolean)];

/** Turns station rows (id, time, longitude, latitude, temperature, wind direction, speed) into readings, one list per station. */
export function parsePast(csv: string): Reading[][] {
  const by = new Map<string, Reading[]>();
  const num = (s: string | undefined): number | null => (s ? Number(s) : null);
  for (const line of csv.split('\n').slice(1)) {
    const [id, valid, lon, lat, tmpf, drct, sknt] = line.trim().split(',');
    if (!id || !valid || (!tmpf && !sknt)) continue;
    const utc = `${valid.replace(' ', 'T')}:00Z`;
    const r = parseReadings([{ lat: Number(lat), lon: Number(lon), tmpf: num(tmpf), drct: num(drct), sknt: num(sknt), utc_valid: utc }], Date.parse(utc))[0];
    if (r) by.set(id, [...(by.get(id) ?? []), r]);
  }
  return [...by.values()];
}
/** Each station's reading closest to an hour. Most report a few minutes before it. */
export const atHour = (stations: Reading[][], t: number): Reading[] => stations.flatMap((list) => {
  const r = list.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  return Math.abs(r.t - t) <= 35 * MIN ? [r] : [];
});

const kept = new Map<string, { at: number; work: Promise<unknown> }>();
/** Temperature and wind come in the same answers, so each answer is asked for once and shared. */
function once<T>(key: string, minutes: number, get: () => Promise<T>): Promise<T> {
  const have = kept.get(key);
  if (have && Date.now() - have.at < minutes * MIN) return have.work as Promise<T>;
  for (const [k, x] of kept) if (Date.now() - x.at > HOUR) kept.delete(k);
  const work = get();
  kept.set(key, { at: Date.now(), work });
  work.catch(() => kept.delete(key));
  return work;
}
const readingsNow = (state: string, onMore: (r: Reading[]) => void = () => {}): Promise<Reading[]> => once(`now ${state}`, 4, () => loadReadings(state, onMore));
/** All past hours come in one request, because the server turns away visitors who ask for several. */
function readingsPast(state: string): Promise<Reading[][]> {
  const hour = floorTo(Date.now(), HOUR);
  return once(`past ${state} ${hour}`, 60, async () => {
    const at = (t: number): string => `${new Date(t).toISOString().slice(0, 16)}Z`;
    const csv = await turn(() => getJson<string>(`${IEM}/cgi-bin/request/asos.py?data=tmpf&data=drct&data=sknt&sts=${at(hour - 6.6 * HOUR)}&ets=${at(hour + 20 * MIN)}&tz=UTC&format=onlycomma&latlon=yes&missing=empty&trace=empty&report_type=3${statesNear(state).map((s) => `&network=${s}_ASOS`).join('')}`, { text: true, timeout: 30_000 }));
    if (!csv.startsWith('station,')) throw new Error('past readings are not responding');
    return parsePast(csv);
  });
}

/** Temperature or wind, an hour at a time: station readings up to now, then NOAA's forecast for the same spots. */
export class StationLoader extends StepLoader<Hour> {
  /** The temperature the other tabs show for a time, so the map never disagrees with them about the saved place. */
  homeTemp: (t: number | null) => number | null = () => null;
  private runs: Runs | null = null;
  constructor(private kind: Kind) { super(); }

  protected override async prepare(): Promise<void> { this.runs = await findRuns(areaOf(this.city!.state)); }
  protected tag(f: Frame): string { return f.kind === 'fcst' ? `${this.areaTag(f)}|${this.runs?.times[0]}` : `obs|${f.t}`; }

  /** The saved place shows the nearest station within 25 miles. */
  private hour(list: Reading[], now: boolean): Hour {
    const { lat, lon } = this.city!;
    const miles = (r: Reading): number => 69 * Math.hypot(r.lat - lat, (r.lon - lon) * Math.cos((lat * Math.PI) / 180));
    const near = list.filter((r) => r[this.kind] !== null).map((r) => ({ r, d: miles(r) })).filter((x) => x.d <= 25).sort((a, b) => a.d - b.d)[0]?.r;
    const home = near ? { ...near, lat, lon } : null;
    const temp = now ? this.homeTemp(null) : null;
    if (temp !== null) return { list, home: { ...(home ?? { lat, lon, wind: null, dir: null, t: Date.now() }), temp } };
    return { list, home };
  }

  protected async fetchHour(f: Frame, signal: AbortSignal, partial: (v: Hour) => void): Promise<Hour> {
    const { state, lat, lon } = this.city!;
    if (f.t === this.timeline.latest) return this.hour(await readingsNow(state, (list) => partial(this.hour([...list], true))), true);
    if (f.kind === 'obs') return this.hour(atHour(await readingsPast(state), f.t), false);
    if (!this.runs) throw new Error('no forecast maps');
    const g = this.grid!, n = 2 ** g.z;
    const inView = (r: Reading): boolean => {
      const x = ((r.lon + 180) / 360) * n - g.x0, y = (0.5 - Math.asinh(Math.tan((r.lat * Math.PI) / 180)) / (2 * Math.PI)) * n - g.y0;
      return x >= 0 && x <= g.nx && y >= 0 && y <= g.ny;
    };
    const spots = [{ lat, lon }, ...(await readingsNow(state).catch((): Reading[] => [])).filter(inView)];
    const boxOf = (s: Sheet) => {
      const cells = spots.map((p) => s.cell(p.lat, p.lon)), r = cells.map((x) => x[0]), c = cells.map((x) => x[1]);
      return { r0: Math.floor(Math.min(...r)), r1: Math.ceil(Math.max(...r)), c0: Math.floor(Math.min(...c)), c1: Math.ceil(Math.max(...c)) };
    };
    const get = async (field: 'temp' | 'windspd' | 'winddir'): Promise<(number | null)[]> => {
      const { sheet, patch } = await forecastMap(this.runs!, field, f.t, boxOf, signal);
      return spots.map((p) => {
        const [r, c] = sheet.cell(p.lat, p.lon);
        // Directions wrap around at north, so they are read from the nearest square and never averaged.
        const v = field === 'winddir' ? sampleAt(patch, Math.round(r), Math.round(c)) : sampleAt(patch, r, c);
        return v > -200 && v < 400 ? v : null;
      });
    };
    const none = spots.map(() => null);
    const [temp, speed, dir] = this.kind === 'temp' ? [await get('temp'), none, none] : [none, ...(await Promise.all([get('windspd'), get('winddir')]))];
    const [home, ...list] = spots.map((p, i): Reading => { const s = speed![i] ?? null; return { lat: p.lat, lon: p.lon, temp: temp![i] ?? null, wind: s === null ? null : s * KNOT, dir: dir![i] ?? null, t: f.t }; });
    return { list, home: { ...home!, temp: this.homeTemp(f.t) ?? home!.temp } };
  }
}

const TEMPS: [number, string][] = [[0, '#d3b8ff'], [15, '#b9b4ff'], [32, '#86bdff'], [45, '#8be0e6'], [58, '#94e2a8'], [70, '#e0e56c'], [82, '#ffcf57'], [92, '#ff9f55'], [Infinity, '#ff7a6b']];
const WINDS: [number, string][] = [[10, '#a9c4e8'], [20, '#8be0e6'], [30, '#e0e56c'], [40, '#ff9f55'], [Infinity, '#ff7a6b']];
const pick = (list: [number, string][], v: number): string => list.find(([max]) => v < max)![1];
const DOT = 7; // radius of the saved place's dot

/** The picture name says everything needed to draw it: "temp:21", "wind:14:225" (speed, then the direction it blows toward). "home:" in front means the saved place, which gets its dot underneath. */
export function shapes({ list, home: mine }: Hour, kind: Kind, home: City): FeatureCollection {
  const label = (r: Reading): string => (kind === 'temp' ? (r.temp === null ? '' : `temp:${Math.round(r.temp) || 0}`)
    : r.wind === null || (r.dir === null && r.wind >= 3) ? '' : r.wind < 1 ? 'wind:0:' : `wind:${Math.round(r.wind)}:${r.dir === null ? '' : (Math.round(r.dir / 22.5) * 22.5 + 180) % 360}`);
  const at = (lat: number, lon: number, properties: Record<string, unknown>) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [lon, lat] }, properties });
  return {
    type: 'FeatureCollection', features: [
      at(home.lat, home.lon, { icon: `home:${mine ? label(mine) : ''}`, far: -1, anchor: 'bottom', shift: [0, DOT + 1] }),
      // Nearest to the saved place goes first, so crowding hides farther stations.
      ...list.flatMap((r) => { const icon = label(r); return icon ? [at(r.lat, r.lon, { icon, far: Math.hypot(r.lat - home.lat, (r.lon - home.lon) * 0.75), anchor: 'center', shift: [0, 0] })] : []; }),
    ],
  };
}

/** Draws one label as a picture for the map. The saved place's number stands above its dot, so the dot never hides it. */
export function drawIcon(name: string, ratio: number): ImageData | null {
  const home = name.startsWith('home:');
  const [kind, value = '', dir = ''] = name.replace('home:', '').split(':');
  const v = Number(value);
  const bare = home && !kind;
  if (!bare && ((kind !== 'temp' && kind !== 'wind') || !Number.isFinite(v))) return null;
  const text = bare ? '' : kind === 'temp' ? `${v}°`.replace('-', '−') : v ? String(v) : 'Calm';
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  if (!g) return null;
  const font = `700 ${(home ? 17 : 14) * ratio}px -apple-system, BlinkMacSystemFont, Roboto, "Segoe UI", system-ui, sans-serif`;
  g.font = font;
  const arrow = dir ? 17 * ratio : 0, edge = (home ? 2.5 : 1) * ratio;
  const tall = bare ? 0 : Math.ceil((home ? 32 : 26) * ratio), foot = home ? (DOT * 2 + (bare ? 2 : 7)) * ratio : 0;
  c.width = bare ? foot : Math.ceil(g.measureText(text).width + 14 * ratio + arrow);
  c.height = Math.ceil(tall + foot);
  if (home) {
    const x = c.width / 2, y = c.height - (DOT + 1) * ratio;
    g.fillStyle = '#fff';
    if (!bare) {
      g.beginPath(); g.roundRect(0, 0, c.width, tall, 11 * ratio); g.fill(); // a white edge marks the saved place
      g.beginPath(); g.moveTo(x - 6 * ratio, tall - ratio); g.lineTo(x + 6 * ratio, tall - ratio); g.lineTo(x, y); g.fill();
    }
    g.beginPath(); g.arc(x, y, DOT * ratio, 0, 7); g.fill();
    g.fillStyle = '#1769c9';
    g.beginPath(); g.arc(x, y, (DOT - 2.5) * ratio, 0, 7); g.fill();
    if (bare) return g.getImageData(0, 0, c.width, c.height);
  }
  g.fillStyle = pick(kind === 'temp' ? TEMPS : WINDS, v);
  g.beginPath(); g.roundRect(edge, edge, c.width - 2 * edge, tall - 2 * edge, 9 * ratio); g.fill();
  g.fillStyle = g.strokeStyle = '#0b1424';
  g.font = font; // sizing the canvas resets it
  g.textBaseline = 'middle';
  g.fillText(text, 7 * ratio + arrow, tall / 2 + ratio * 0.5);
  if (dir) {
    g.translate(14 * ratio, tall / 2);
    g.rotate((Number(dir) * Math.PI) / 180);
    g.beginPath(); g.moveTo(0, -7 * ratio); g.lineTo(4.5 * ratio, 6 * ratio); g.lineTo(0, 3 * ratio); g.lineTo(-4.5 * ratio, 6 * ratio); g.closePath(); g.fill();
  }
  return g.getImageData(0, 0, c.width, c.height);
}
