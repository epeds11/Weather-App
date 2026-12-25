import { getBytes, getJson, isMissing } from '../net';
import { HOUR } from '../time';
import { floorTo } from './timeline';

/** A rectangle of cells cut from a larger grid of numbers. */
export interface Patch { r0: number; c0: number; rows: number; cols: number; data: Int16Array }
export interface Box { r0: number; r1: number; c0: number; c1: number }
/** One square piece of a grid, and where it sits in the file. */
export interface Block { row: number; col: number; at: number; size: number }

/** Downloads only the pieces that touch the box, one request for each run of neighbors, and joins them. */
export async function readBox(url: string, blocks: Block[], side: number, box: Box, unpack: (b: Uint8Array) => Int16Array | Promise<Int16Array>, signal: AbortSignal, head?: Uint8Array): Promise<Patch> {
  const want = blocks.filter((b) => b.row <= box.r1 && b.row + side > box.r0 && b.col <= box.c1 && b.col + side > box.c0).sort((a, b) => a.at - b.at);
  if (!want.length) throw new Error('outside the grid');
  const r0 = Math.min(...want.map((b) => b.row)), c0 = Math.min(...want.map((b) => b.col));
  const rows = Math.max(...want.map((b) => b.row)) + side - r0, cols = Math.max(...want.map((b) => b.col)) + side - c0;
  const data = new Int16Array(rows * cols);
  const runs: Block[][] = [];
  for (const b of want) {
    const run = runs[runs.length - 1], prev = run?.[run.length - 1];
    if (prev && b.at - (prev.at + prev.size) < 4096) run!.push(b); else runs.push([b]);
  }
  await Promise.all(runs.map(async (run) => {
    const last = run[run.length - 1]!, from = run[0]!.at, to = last.at + last.size;
    signal.throwIfAborted();
    const bytes = head && to <= head.length ? head.subarray(from, to) : await getBytes(url, from, to);
    for (const b of run) {
      const cells = await unpack(bytes.subarray(b.at - from, b.at - from + b.size));
      for (let r = 0; r < side; r++) data.set(cells.subarray(r * side, (r + 1) * side), (b.row - r0 + r) * cols + b.col - c0);
    }
  }));
  signal.throwIfAborted();
  return { r0, c0, rows, cols, data };
}

/** The value at a fractional row and column, blended from the four cells around it. */
export function sampleAt(p: Patch, row: number, col: number): number {
  const r = Math.min(p.rows - 1.001, Math.max(0, row - p.r0)), c = Math.min(p.cols - 1.001, Math.max(0, col - p.c0));
  const i = Math.floor(r), j = Math.floor(c), u = r - i, v = c - j, k = i * p.cols + j, d = p.data;
  return (d[k]! * (1 - v) + d[k + 1]! * v) * (1 - u) + (d[k + p.cols]! * (1 - v) + d[k + p.cols + 1]! * v) * u;
}

/** TIFF's version of LZW compression, plus the step that stores each number as the difference from its neighbor. */
export function unpackTile(src: Uint8Array, side = 256): Int16Array {
  const out = new Uint8Array(side * side * 2);
  const start = new Uint32Array(4097), len = new Uint16Array(4097); // each code is a stretch of what has been written already
  let next = 258, width = 9, bits = 0, have = 0, at = 0, prev = -1;
  for (let i = 0; i < src.length || have >= width;) {
    while (have < width && i < src.length) { bits = ((bits << 8) | src[i++]!) & 0xffffff; have += 8; }
    if (have < width) break;
    const code = (bits >> (have - width)) & ((1 << width) - 1);
    have -= width;
    if (code === 257) break;
    if (code === 256) { next = 258; width = 9; prev = -1; continue; }
    const from = at;
    if (code < 256) out[at++] = code;
    else {
      if (code > next || (code === next && prev < 0)) throw new Error('damaged tile');
      // A code can name the entry being made right now, which is the previous stretch plus its own first byte.
      const s = code === next ? prev : start[code]!, n = code === next ? from - prev + 1 : len[code]!;
      for (let k = 0; k < n; k++) out[at++] = out[s + k]!;
    }
    if (prev >= 0 && next < 4096) { start[next] = prev; len[next] = from - prev + 1; next++; }
    prev = from;
    width = next >= 2047 ? 12 : next >= 1023 ? 11 : next >= 511 ? 10 : 9;
  }
  const v = new DataView(out.buffer), cells = new Int16Array(side * side);
  for (let r = 0; r < side; r++) for (let c = 0, sum = 0; c < side; c++) { sum = (sum + v.getInt16((r * side + c) * 2, true)) << 16 >> 16; cells[r * side + c] = sum; }
  return cells;
}

const RAD = Math.PI / 180, R = 6371200;
type Flat = (lat: number, lon: number) => [x: number, y: number];
const conus: Flat = (() => {
  const n = Math.sin(25 * RAD), rho = (lat: number) => R * (Math.cos(25 * RAD) / n) * (Math.tan(Math.PI / 4 + 12.5 * RAD) / Math.tan(Math.PI / 4 + (lat / 2) * RAD)) ** n;
  return (lat, lon) => { const a = n * (lon + 95) * RAD, r = rho(lat); return [r * Math.sin(a), rho(25) - r * Math.cos(a)]; };
})();
const alaska: Flat = (lat, lon) => { const r = R * (1 + Math.sin(60 * RAD)) * Math.tan(Math.PI / 4 - (lat / 2) * RAD), a = (lon + 150) * RAD; return [r * Math.sin(a), -r * Math.cos(a)]; };
const hawaii: Flat = (lat, lon) => { const k = R * Math.cos(20 * RAD); return [k * (lon + 160) * RAD, k * Math.log(Math.tan(Math.PI / 4 + (lat / 2) * RAD))]; };
const AREAS = { conus, alaska, hawaii };
export type Area = keyof typeof AREAS;
export const areaOf = (state: string): Area => (state === 'AK' ? 'alaska' : state === 'HI' ? 'hawaii' : 'conus');

export interface Sheet { side: number; blocks: Block[]; cell: (lat: number, lon: number) => [row: number, col: number] }
/** Reads the front of a NOAA forecast map file: how it is cut up and where it sits on Earth. */
export function readFront(b: Uint8Array, area: Area): Sheet {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint32(0, true) !== 0x002a4949) throw new Error('not a map file');
  const at = v.getUint32(4, true);
  const tags = new Map<number, number[]>();
  for (let i = 0; i < v.getUint16(at, true); i++) {
    const p = at + 2 + i * 12, type = v.getUint16(p + 2, true), n = v.getUint32(p + 4, true);
    const size = ({ 3: 2, 4: 4, 12: 8 } as Record<number, number>)[type];
    if (!size) continue;
    const from = size * n <= 4 ? p + 8 : v.getUint32(p + 8, true);
    tags.set(v.getUint16(p, true), Array.from({ length: n }, (_, k) => (size === 2 ? v.getUint16(from + k * 2, true) : size === 4 ? v.getUint32(from + k * 4, true) : v.getFloat64(from + k * 8, true))));
  }
  const get = (id: number): number[] => { const t = tags.get(id); if (!t) throw new Error(`map file has no ${id}`); return t; };
  const side = get(322)[0]!, wide = Math.ceil(get(256)[0]! / side), step = get(33550)[0]!, [, , , west, north] = get(33922);
  if (get(259)[0] !== 5 || get(317)[0] !== 2 || get(258)[0] !== 16) throw new Error('map file is packed in a new way');
  const sizes = get(325);
  return {
    side, blocks: get(324).map((p, i) => ({ row: Math.floor(i / wide) * side, col: (i % wide) * side, at: p, size: sizes[i]! })),
    cell: (lat, lon) => { const [x, y] = AREAS[area](lat, lon); return [(north! - y) / step - 0.5, (x - west!) / step - 0.5]; },
  };
}

const NBM = 'https://noaa-nbm-pds.s3.amazonaws.com/';
export type Field = 'temp' | 'windspd' | 'winddir' | 'sky';
const folders = async (prefix: string): Promise<string[]> =>
  [...(await getJson<string>(`${NBM}?list-type=2&delimiter=/&prefix=${prefix}`, { text: true, cache: 'no-cache' })).matchAll(/<CommonPrefixes><Prefix>([^<]+)</g)].map((m) => m[1]!);

/** The newest forecasts for an area, best first. NOAA puts each version of its blend in its own folder, so the folder is looked up. */
export interface Runs { area: Area; version: string; times: number[] }
export const newest = (list: string[]): string[] => list.filter((x) => /^blendv[\d.]+\/$/.test(x)).map((x) => x.slice(0, -1))
  .sort((a, b) => { const [p, q] = [a, b].map((x) => x.slice(6).split('.').map(Number)); return q![0]! - p![0]! || (q![1] ?? 0) - (p![1] ?? 0); });
const known = new Map<Area, { at: number; runs: Promise<Runs> }>();
export function findRuns(area: Area): Promise<Runs> {
  const have = known.get(area);
  if (have && Date.now() - have.at < 4 * 60_000) return have.runs;
  const runs = (async (): Promise<Runs> => {
    for (const version of newest(await folders('')).slice(0, 2)) {
      const days = [0, 1].map((d) => new Date(Date.now() - d * 24 * HOUR).toISOString().slice(0, 10));
      const found = (await Promise.all(days.map((d) => folders(`${version}/${area}/${d.replaceAll('-', '/')}/`)))).flatMap((list, i) => list.map((x) => Date.parse(`${days[i]}T${x.slice(-5, -3)}:00Z`)));
      if (found.length) return { area, version, times: found.sort((a, b) => b - a).slice(0, 4) };
    }
    throw new Error('no forecast maps');
  })();
  known.set(area, { at: Date.now(), runs });
  runs.catch(() => known.delete(area));
  return runs;
}

/** One forecast map for one hour, from the newest run that has it. The box is worked out once the file says how it is laid out. */
export async function forecastMap(runs: Runs, field: Field, t: number, boxOf: (s: Sheet) => Box, signal: AbortSignal): Promise<{ sheet: Sheet; patch: Patch }> {
  const hour = (x: number) => new Date(x).toISOString().slice(0, 16);
  for (const run of [...runs.times]) {
    if (run >= t) continue;
    const day = hour(run);
    const url = `${NBM}${runs.version}/${runs.area}/${day.slice(0, 10).replaceAll('-', '/')}/${day.slice(11, 13)}00/${field}/${runs.version}_${runs.area}_${field}_${day}_${hour(floorTo(t, HOUR))}.tif`;
    try {
      signal.throwIfAborted();
      const sheet = readFront(await getBytes(url, 0, 4096), runs.area);
      return { sheet, patch: await readBox(url, sheet.blocks, sheet.side, boxOf(sheet), (b) => unpackTile(b, sheet.side), signal) };
    } catch (e) {
      if (!isMissing(e)) throw e;
      runs.times = runs.times.filter((x) => x !== run); // still arriving, so the other hours go straight to the one before
    }
  }
  throw new Error('no forecast map for that hour');
}
