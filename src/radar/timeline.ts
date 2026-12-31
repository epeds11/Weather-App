import { IEM } from '../net';
import { HOUR, MIN } from '../time';

export const PAST = 6 * HOUR;
export const FUTURE = 12 * HOUR;
const STEP = 15 * MIN, SCAN = 5 * MIN;

/** `extra` marks the radar pictures between quarter hours. They make the movement smoother and load last, and nothing depends on them. */
export interface Frame { t: number; kind: 'obs' | 'fcst'; extra?: boolean }
export interface Timeline { now: number; start: number; end: number; latest: number; frames: Frame[] }

export const floorTo = (t: number, step: number): number => Math.floor(t / step) * step;

/** Radar every 5 minutes for the past 6 hours, then the forecast every 15 minutes for the next 12. */
export function buildTimeline(now: number): Timeline {
  const latest = floorTo(now - 3 * MIN, SCAN); // the newest scan needs a couple of minutes to be published
  const start = now - PAST;
  const end = now + FUTURE;
  const frames: Frame[] = [];
  for (let t = floorTo(start, STEP); t < latest; t += SCAN) frames.push(t % STEP ? { t, kind: 'obs', extra: true } : { t, kind: 'obs' });
  frames.push({ t: latest, kind: 'obs' });
  for (let t = floorTo(latest, STEP) + STEP; t < end + STEP; t += STEP) frames.push({ t, kind: 'fcst' });
  return { now, start, end, latest, frames };
}

export function stamp(t: number): string {
  return new Date(t).toISOString().replace(/[-T:]/g, '').slice(0, 12);
}

export interface Tile { z: number; x: number; y: number }
export const obsUrl = (t: number, k: Tile): string =>
  `${IEM}/c/tile.py/1.0.0/ridge::USCOMP-N0Q-${stamp(t)}/${k.z}/${k.x}/${k.y}.png`;

/** The model minute counts from the START of the run, not from now. Null when the run does not reach t. */
export function fcstUrl(t: number, run: number, k: Tile): string | null {
  const m = Math.round((t - run) / MIN);
  if (m < 0 || m > 18 * 60 || m % 15) return null;
  return `${IEM}/cache/tile.py/1.0.0/hrrr::REFP-F${String(m).padStart(4, '0')}-${stamp(run)}/${k.z}/${k.x}/${k.y}.png`;
}
const EDGE = 20037508.342789;
const mapBox = (g: Grid): string => {
  const x = (v: number) => ((v / 2 ** g.z) * 2 - 1) * EDGE;
  return [x(g.x0), -x(g.y0 + g.ny), x(g.x0 + g.nx), -x(g.y0)].map((v) => v.toFixed(2)).join(',');
};
/** The same forecast as fcstUrl, but as one picture of the whole view, so a frame costs one request instead of a dozen. Null seen from farther
 * out than zoom 6, where the server simplifies wide pictures. Closer in, every dot was checked to be the same as in the tiles. */
export function fcstPicture(t: number, run: number, g: Grid): string | null {
  const m = Math.round((t - run) / MIN), s = stamp(run);
  if (g.z < 6 || m < 0 || m > 18 * 60 || m % 15) return null;
  return `${IEM}/cgi-bin/wms/hrrr/refp.cgi?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=refp-t&STYLES=&SRS=EPSG:3857&FORMAT=image/png&TRANSPARENT=TRUE`
    + `&BBOX=${mapBox(g)}&WIDTH=${g.nx * 256}&HEIGHT=${g.ny * 256}&year=${s.slice(0, 4)}&month=${s.slice(4, 6)}&day=${s.slice(6, 8)}&hour=${s.slice(8, 10)}&f=${String(m).padStart(4, '0')}`;
}
/** NOAA keeps about two hours of radar and of observed precipitation type. */
const TYPE_KEPT = 110 * MIN;
const noaaMap = (layer: string, at: number, g: Grid, px: number): string =>
  `https://opengeo.ncep.noaa.gov/geoserver/conus/${layer}/ows?service=WMS&version=1.1.1&request=GetMap&layers=${layer}&styles=&format=image/png&transparent=true`
    + `&srs=EPSG:3857&bbox=${mapBox(g)}&width=${g.nx * px}&height=${g.ny * px}&time=${new Date(at).toISOString().slice(0, 19)}Z`;
/** The same national radar from NOAA's own server, in the same colors, for when Iowa State's is down. Null for times it no longer keeps. */
export const backupUrl = (t: number, now: number, g: Grid): string | null => (now - t > TYPE_KEPT || t > now ? null : noaaMap('conus_bref_qcd', t, g, 256));
/** Address of NOAA's type picture for a frame, and whether it had to settle for a later time. */
export function noaaUrl(t: number, now: number, g: Grid): { url: string; old: boolean } {
  const oldest = floorTo(now - TYPE_KEPT, 10 * MIN) + 10 * MIN;
  const at = Math.max(oldest, floorTo(t, 10 * MIN));
  return {
    old: at - t > 10 * MIN,
    url: noaaMap('conus_pcpn_typ', at, g, 128),
  };
}

/** Load order: the frame on screen, then hourly, half-hourly and quarter-hourly, nearest to now first. */
export function loadOrder(frames: Frame[], latest: number, at: number): Frame[] {
  const tier = (f: Frame) => (f.t === latest ? 0 : f.extra ? 4 : f.t % HOUR === 0 ? 1 : f.t % (30 * MIN) === 0 ? 2 : 3);
  const near = frames.filter((f) => !f.extra).reduce((a, b) => (Math.abs(b.t - at) < Math.abs(a.t - at) ? b : a));
  return [...frames].sort((a, b) => (a === near ? -1 : b === near ? 1 : tier(a) - tier(b) || Math.abs(a.t - latest) - Math.abs(b.t - latest)));
}

/** The loaded frames on either side of t, how far between them t sits (0 to 1), and how much of the second to show there. */
export function bracket(ready: Frame[], t: number): { a: Frame; b: Frame; x: number; mix: number } | null {
  if (!ready.length) return null;
  let i = 0;
  while (i < ready.length - 1 && ready[i + 1]!.t <= t) i++;
  const a = ready[i]!;
  const b = ready[i + 1] ?? a;
  const x = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
  return { a, b, x, mix: x * x * (3 - 2 * x) };
}

/** How many minutes before and after its own time a picture still counts while playing. In the forecast they are farther apart, so there it is longer. */
const reachAt = (m: number): number => (10 + 12 * Math.min(1, Math.max(0, m / 15))) * MIN;
/**
 * Shares of the pictures around t, where `i` is the one just before it. Radar sites finish their scans at different moments, so going from one
 * scan straight to the next looks jumpy. While playing, a few are averaged, right through "now" and into the forecast. With fewer than two or
 * three at a time, each new one would show up sharp and then blur into the next, over and over. That goes for pictures still missing as well:
 * the wider the gap, the longer those beside it count. None counts beyond the second one from it. When paused, only the two beside t count.
 */
export function scansAt(ready: Frame[], i: number, t: number, latest: number, playing: boolean): { f: Frame; share: number }[] {
  const share = (n: number): number => {
    const own = ready[n]!.t, way = t < own ? -1 : 1, gap = Math.abs((ready[n + way]?.t ?? t) - own);
    const reach = playing ? Math.min(Math.max(reachAt((own - latest) / MIN), gap * 1.47), Math.abs((ready[n + way * 2]?.t ?? Infinity) - own)) : gap;
    return t === own ? 1 : Math.max(0, 1 - Math.abs(t - own) / reach);
  };
  const near = (playing ? [i - 1, i, i + 1, i + 2] : [i, i + 1]).filter((n) => ready[n]).map((n) => ({ f: ready[n]!, share: share(n) })).filter((s) => s.share > 0);
  const all = near.reduce((n, s) => n + s.share, 0);
  return near.map((s) => ({ f: s.f, share: s.share / all }));
}

export interface Grid { z: number; x0: number; y0: number; nx: number; ny: number }
export const gridKey = (g: Grid): string => `${g.z}/${g.x0}/${g.y0}/${g.nx}x${g.ny}`;
const mercY = (lat: number): number => {
  const s = Math.sin((Math.min(85, Math.max(-85, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
/** Tiles covering a view. Radar detail tops out near zoom 8, and the tile count is capped to spare data and memory. */
export function gridFor(b: View, mapZoom: number, maxTiles = 20): Grid {
  for (let z = Math.min(8, Math.max(3, Math.floor(mapZoom + 1))); ; z--) {
    const n = 2 ** z;
    const lim = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v * n)));
    const x0 = lim((b.west + 180) / 360), x1 = lim((b.east + 180) / 360);
    const y0 = lim(mercY(b.north)), y1 = lim(mercY(b.south));
    const g = { z, x0, y0, nx: x1 - x0 + 1, ny: y1 - y0 + 1 };
    if (g.nx * g.ny <= maxTiles || z <= 2) return g;
  }
}
interface View { west: number; east: number; north: number; south: number }
/** Where the pictures exist. Seen from far away, the rest of the view would only be empty tiles. */
export const RADAR_AREA: View = { west: -126, east: -65, north: 50, south: 23 };
export const CLOUD_AREA: View = { west: -135, east: -60, north: 57, south: 17 };
export function clip(v: View, to: View): View {
  const x = (n: number): number => Math.min(to.east, Math.max(to.west, n)), y = (n: number): number => Math.min(to.north, Math.max(to.south, n));
  return { west: x(v.west), east: x(v.east), north: y(v.north), south: y(v.south) };
}
export function covers(outer: Grid, inner: Grid): boolean {
  return outer.z === inner.z && outer.x0 <= inner.x0 && outer.y0 <= inner.y0
    && outer.x0 + outer.nx >= inner.x0 + inner.nx && outer.y0 + outer.ny >= inner.y0 + inner.ny;
}
/** The tiles around a view, wide enough that storms can move in from outside it. Seen from farther out, the view itself is enough. */
export function around(g: Grid): Grid {
  if (g.z < 7) return g;
  const k = 2 ** (g.z - 6), n = 2 ** 6, out = 0.45; // tiles beyond the view, about 200 km
  const lo = (v: number, from: number): number => Math.max(Math.floor(from * n), Math.floor(v / k - out)), hi = (v: number, to: number): number => Math.min(Math.floor(to * n), Math.ceil(v / k + out) - 1);
  const x0 = lo(g.x0, (RADAR_AREA.west + 180) / 360), x1 = hi(g.x0 + g.nx, (RADAR_AREA.east + 180) / 360);
  const y0 = lo(g.y0, mercY(RADAR_AREA.north)), y1 = hi(g.y0 + g.ny, mercY(RADAR_AREA.south));
  return { z: 6, x0, y0, nx: Math.max(1, x1 - x0 + 1), ny: Math.max(1, y1 - y0 + 1) };
}
export const tilesOf = (g: Grid): Tile[] =>
  Array.from({ length: g.nx * g.ny }, (_, i) => ({ z: g.z, x: g.x0 + (i % g.nx), y: g.y0 + Math.floor(i / g.nx) }));
