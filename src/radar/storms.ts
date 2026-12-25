import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { getJson } from '../net';
import { DAY, hourLabel, weekday } from '../time';

/** The National Hurricane Center's map service, covering every active storm in the Atlantic and the eastern and central Pacific. */
const NHC = 'https://mapservices.weather.noaa.gov/tropical/rest/services/tropical/NHC_tropical_weather_summary/MapServer';
const KNOT = 1.15078;

/** D depression, S tropical storm, 1 to 5 hurricane category. */
export type Strength = 'D' | 'S' | '1' | '2' | '3' | '4' | '5';
export const STRENGTHS: Record<Strength, { name: string; color: string }> = {
  D: { name: 'Tropical depression', color: '#7cc4ff' }, S: { name: 'Tropical storm', color: '#4fe0b0' },
  1: { name: 'Category 1 hurricane', color: '#ffe680' }, 2: { name: 'Category 2 hurricane', color: '#ffc04d' }, 3: { name: 'Category 3 hurricane', color: '#ff9447' },
  4: { name: 'Category 4 hurricane', color: '#ff6b6b' }, 5: { name: 'Category 5 hurricane', color: '#f07be8' },
};
export const strength = (knots: number): Strength => (knots >= 137 ? '5' : knots >= 113 ? '4' : knots >= 96 ? '3' : knots >= 83 ? '2' : knots >= 64 ? '1' : knots >= 34 ? 'S' : 'D');

export interface StormSpot { t: number; lat: number; lon: number; mph: number; gust: number; level: Strength; /** No longer a tropical system, though its wind can still be strong. */ post: boolean; now: boolean }
export interface TrackedStorm { id: string; /** The hurricane center's own slot for the storm, such as AT1. Past tracks are labeled only with this. */ bin: string; name: string; short: string; moving: string; advisory: string; spots: StormSpot[] }
export interface Tropics { at: number; storms: TrackedStorm[]; shapes: FeatureCollection }

export interface RawSpot { stormname: string; stormnum: number; basin: string; tau: number; validtime: string; maxwind: number; gust: number; stormsrc: string; tcdir: number; tcspd: number; advdate: string; binnumber?: string | null }
type Raw = Feature<Geometry, Record<string, unknown>>;

/** "09/1200" is the 9th at 12:00 UTC, in whichever month puts it closest to now. */
export function stormTime(s: string, now: number): number {
  const m = /^(\d{1,2})\/(\d{2})(\d{2})$/.exec(s.trim());
  if (!m) return NaN;
  const d = new Date(now);
  const all = [-1, 0, 1].map((k) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, Number(m[1]), Number(m[2]), Number(m[3]))).filter((t) => new Date(t).getUTCDate() === Number(m[1]));
  return all.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a), Infinity);
}
const fives = (knots: number): number => Math.round((knots * KNOT) / 5) * 5; // the way the hurricane center rounds
const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
/** "500 PM AST Thu Oct 22 2026" with the time made readable. */
const advisoryTime = (s: string): string => s.replace(/^(\d{1,2})(\d{2}) /, '$1:$2 ').replace(/ \d{4}$/, '');

export function parseStorms(rows: Raw[], now: number): TrackedStorm[] {
  const by = new Map<string, { p: RawSpot; spot: StormSpot }[]>();
  for (const f of rows) {
    if (f.geometry?.type !== 'Point') continue;
    const p = f.properties as unknown as RawSpot, t = stormTime(String(p.validtime), now), knots = Number(p.maxwind);
    if (!Number.isFinite(t) || !Number.isFinite(knots) || !p.stormname) throw new Error('storm data has changed');
    const [lon, lat] = f.geometry.coordinates as [number, number]; // the lat and lon columns are rounded to whole degrees
    const id = `${p.basin}${p.stormnum}`;
    by.set(id, [...(by.get(id) ?? []), { p, spot: { t, lat, lon, mph: fives(knots), gust: fives(Number(p.gust)), level: strength(knots), post: /post-?tropical/i.test(p.stormsrc), now: Number(p.tau) === 0 } }]);
  }
  return [...by].flatMap(([id, list]) => {
    list.sort((a, b) => Number(a.p.tau) - Number(b.p.tau));
    const first = list[0]!;
    if (!first.spot.now || now - first.spot.t > DAY) return []; // an old advisory left behind
    const name = first.p.stormname.trim(), dir = Number(first.p.tcdir), speed = Number(first.p.tcspd);
    const moving = !(speed < 200) ? '' : speed < 1 ? 'Not moving much' : dir <= 360 ? `Moving ${COMPASS[Math.round(dir / 45) % 8]} at ${Math.round(speed * KNOT)} mph` : '';
    return [{ id, bin: first.p.binnumber ?? '', name, short: name.split(' ').pop()!, moving, advisory: advisoryTime(first.p.advdate), spots: list.map((x) => x.spot).filter((s) => s.now || s.t > now) }];
  }).sort((a, b) => b.spots[0]!.mph - a.spots[0]!.mph);
}

export const WATCHES: Record<string, { name: string; color: string }> = {
  HWR: { name: 'Hurricane warning', color: '#ff4040' }, HWA: { name: 'Hurricane watch', color: '#ff9ec4' }, TWR: { name: 'Tropical storm warning', color: '#5b8cff' }, TWA: { name: 'Tropical storm watch', color: '#ffe14d' },
};

/** Everything the map draws, in one collection. */
export function stormShapes(storms: TrackedStorm[], cones: Raw[], tracks: Raw[], past: Raw[], watches: Raw[]): FeatureCollection {
  const of = (list: Raw[], kind: string, more: (p: Record<string, unknown>) => Record<string, unknown> = () => ({})): Feature[] => {
    // Some storms come with both a 3-day and a 5-day shape. The longer one covers the shorter.
    const longest = new Map<string, number>();
    const id = (p: Record<string, unknown>): string => `${String(p.basin)}${String(p.stormnum)}`;
    for (const f of list) longest.set(id(f.properties), Math.max(longest.get(id(f.properties)) ?? 0, Number(f.properties.fcstprd ?? 0)));
    return list.filter((f) => f.geometry && Number(f.properties.fcstprd ?? 0) === longest.get(id(f.properties))).map((f) => ({ type: 'Feature', geometry: f.geometry, properties: { kind, storm: id(f.properties), ...more(f.properties) } }));
  };
  return { type: 'FeatureCollection', features: [
    ...of(cones, 'cone'),
    ...past.flatMap((f): Feature[] => {
      const { binnumber: bin, stormnum } = f.properties, same = storms.filter((s) => (bin && s.bin ? s.bin === bin : s.id.replace(/^\D+/, '') === String(stormnum)));
      return f.geometry && same.length === 1 ? [{ type: 'Feature', geometry: f.geometry, properties: { kind: 'past', storm: same[0]!.id } }] : [];
    }),
    ...of(tracks, 'track'),
    ...of(watches.filter((f) => WATCHES[String(f.properties.tcww)]), 'watch', (p) => ({ color: WATCHES[String(p.tcww)]!.color })),
    ...storms.flatMap((s) => s.spots.map((x, i): Feature => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [x.lon, x.lat] }, properties: { kind: x.now ? 'now' : 'spot', storm: s.id, order: i, icon: `cyclone:${x.level}:${x.now ? 'now' : ''}`, label: x.now ? s.short : `${weekday(x.t)} ${hourLabel(x.t)}` } }))),
  ] };
}

/** Most of the year there is nothing to show, and one small request says so. */
export async function loadTropics(now = Date.now()): Promise<Tropics> {
  const get = async (layer: number, fields: string): Promise<Raw[]> => {
    const j = await getJson<{ features?: Raw[] }>(`${NHC}/${layer}/query?where=1%3D1&outFields=${fields}&outSR=4326&geometryPrecision=3&maxAllowableOffset=0.01&f=geojson`, { timeout: 20_000 });
    if (!Array.isArray(j.features)) throw new Error('the hurricane map is not responding'); // it reports problems with a normal status
    return j.features;
  };
  const storms = parseStorms(await get(5, 'stormname,stormnum,basin,tau,validtime,maxwind,gust,stormsrc,tcdir,tcspd,advdate,binnumber'), now);
  if (!storms.length) return { at: now, storms, shapes: { type: 'FeatureCollection', features: [] } };
  const shape = 'stormnum,basin,fcstprd';
  const [cones, tracks, watches, past] = await Promise.all([get(7, shape), get(6, shape), get(8, `${shape},tcww`), get(11, 'stormnum,binnumber').catch((): Raw[] => [])]);
  return { at: now, storms, shapes: stormShapes(storms, cones, tracks, past, watches) };
}

/** The marker for a storm: a spinning-storm sign where it is now, and a plain dot where it is headed. */
export function drawCyclone(name: string, ratio: number): ImageData | null {
  const [kind, level = '', now] = name.split(':');
  const x = STRENGTHS[level as Strength];
  const c = document.createElement('canvas'), g = c.getContext('2d');
  if (kind !== 'cyclone' || !x || !g) return null;
  const size = Math.ceil((now ? 50 : 22) * ratio), mid = size / 2, r = (now ? 11.5 : 8.5) * ratio;
  c.width = c.height = size;
  // Two arms sweep counterclockwise off the middle, the way storms turn north of the equator.
  const arms = [0, Math.PI].map((turn) => {
    const p = new Path2D(), at = (a: number, d: number): [number, number] => [mid + Math.cos(a + turn) * d * r, mid + Math.sin(a + turn) * d * r];
    p.moveTo(...at(0.35, 0.95));
    p.bezierCurveTo(...at(-0.15, 1.5), ...at(-0.75, 1.75), ...at(-1.35, 1.95));
    p.bezierCurveTo(...at(-1.2, 1.45), ...at(-1.2, 1.15), ...at(-1.45, 0.95));
    p.closePath();
    return p;
  });
  const middle = new Path2D();
  middle.arc(mid, mid, r, 0, 7);
  const parts = now ? [...arms, middle] : [middle];
  g.lineWidth = 3.6 * ratio; g.lineJoin = 'round'; g.strokeStyle = '#0a1323';
  for (const p of parts) g.stroke(p);
  g.fillStyle = x.color;
  for (const p of parts) g.fill(p);
  g.fillStyle = '#0a1323';
  g.font = `800 ${(now ? 14 : 11.5) * ratio}px -apple-system, BlinkMacSystemFont, Roboto, "Segoe UI", system-ui, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(level, mid, mid + 0.7 * ratio);
  return g.getImageData(0, 0, size, size);
}

/** The corners of a view holding a storm's next three days, and the saved place when it is close enough to matter. */
export function stormView(s: TrackedStorm, home: { lat: number; lon: number }): [[number, number], [number, number]] {
  const soon = s.spots.filter((p) => p.t < s.spots[0]!.t + 3.2 * DAY);
  const near = soon.some((p) => Math.hypot(p.lat - home.lat, (p.lon - home.lon) * 0.85) < 18);
  const all = [...soon, ...(near ? [home] : [])];
  return [[Math.min(...all.map((p) => p.lon)), Math.min(...all.map((p) => p.lat))], [Math.max(...all.map((p) => p.lon)), Math.max(...all.map((p) => p.lat))]];
}
