import { getBytes, getJson } from '../net';
import { HOUR, MIN } from '../time';
import { readBox, type Block, type Box, type Patch } from './grids';
import { floorTo } from './timeline';

// NOAA's eastern weather satellite photographs the lower 48 states every five minutes, always from the same spot.
const GOES = 'https://noaa-goes19.s3.amazonaws.com/';
const SIDE = 250; // the pictures are stored in squares this wide
const RAD = Math.PI / 180;

/** Where a place falls in the picture, seen from 22,000 miles above the equator. */
export function satelliteCell(lat: number, lon: number): [row: number, col: number] {
  const far = 42164160, wide = 6378137, tall = 6356752.31414, flat = (tall / wide) ** 2;
  const a = Math.atan(flat * Math.tan(lat * RAD)), b = (lon + 75) * RAD;
  const r = tall / Math.sqrt(1 - (1 - flat) * Math.cos(a) ** 2);
  const x = far - r * Math.cos(a) * Math.cos(b), y = r * Math.cos(a) * Math.sin(b), z = r * Math.sin(a);
  return [(0.128212 - Math.atan(z / x)) / 5.6e-5, (Math.asin(y / Math.hypot(x, y, z)) + 0.101332) / 5.6e-5];
}

/** Finds one named grid inside a satellite file (HDF5) and lists its pieces. Needs only the front of the file. */
export function findGrid(b: Uint8Array, name: string): Block[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text = (p: number, n: number): string => String.fromCharCode(...b.subarray(p, p + n));
  const pos = (p: number): number => Number(v.getBigUint64(p, true));
  const inside = (p: number, n: number): boolean => p > 0 && p + n <= b.length;
  let head = -1;
  // A grid's name is stored right before the address of its description.
  for (let p = 1; p + name.length + 8 < b.length && head < 0; p++) {
    if (b[p - 1] !== name.length || b[p] !== name.charCodeAt(0) || text(p, name.length) !== name) continue;
    const to = pos(p + name.length);
    if (inside(to, 16) && text(to, 4) === 'OHDR') head = to;
  }
  if (head < 0) throw new Error(`satellite file has no ${name}`);
  const flags = b[head + 5]!, wide = 1 << (flags & 3);
  let p = head + 6 + (flags & 32 ? 16 : 0) + (flags & 16 ? 4 : 0);
  const size = wide === 1 ? b[p]! : wide === 2 ? v.getUint16(p, true) : v.getUint32(p, true);
  p += wide;
  const parts: [number, number][] = [[p, p + size]];
  let tree = -1;
  for (let i = 0; i < parts.length && tree < 0; i++) {
    let [q, end] = parts[i]!;
    while (q + 4 <= end && inside(q, 24)) {
      const type = b[q]!, n = v.getUint16(q + 1, true), body = q + 4 + (flags & 4 ? 2 : 0);
      if (type === 8 && b[body] === 3 && b[body + 1] === 2) tree = pos(body + 3);
      if (type === 16) { const at = pos(body); parts.push([at + 4, at + pos(body + 8) - 4]); }
      q = body + n;
    }
  }
  const out: Block[] = [];
  const walk = (at: number): void => {
    if (!inside(at, 24) || text(at, 4) !== 'TREE') throw new Error('satellite file is laid out in a new way');
    const deeper = b[at + 5]! > 0;
    for (let i = 0, k = at + 24; i < v.getUint16(at + 6, true); i++, k += 40) {
      if (deeper) walk(pos(k + 32));
      else out.push({ size: v.getUint32(k, true), row: pos(k + 8), col: pos(k + 16), at: pos(k + 32) });
    }
  };
  walk(tree);
  return out;
}

async function inflate(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
}
/** Pieces are zipped, and two-byte numbers have all their low bytes stored first. */
const unpack = (bytes: 1 | 2) => async (b: Uint8Array): Promise<Int16Array> => {
  const raw = await inflate(b), n = SIDE * SIDE, out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = bytes === 1 ? raw[i]! : raw[i]! | (raw[n + i]! << 8);
  return out;
};

/** The moment a picture was started, from its file name: year, day of the year, then the clock. */
export function pictureTime(key: string): number {
  const m = /_s(\d{4})(\d{3})(\d\d)(\d\d)(\d\d)/.exec(key);
  return m ? Date.UTC(+m[1]!, 0, +m[2]!, +m[3]!, +m[4]!, +m[5]!) : NaN;
}
async function pictures(kind: string, name: string, hour: number, fresh: boolean): Promise<{ key: string; t: number }[]> {
  const d = new Date(hour), day = Math.floor((hour - Date.UTC(d.getUTCFullYear(), 0, 1)) / (24 * HOUR)) + 1;
  const xml = await getJson<string>(`${GOES}?list-type=2&prefix=${kind}/${d.getUTCFullYear()}/${String(day).padStart(3, '0')}/${String(d.getUTCHours()).padStart(2, '0')}/${name}`, { text: true, cache: fresh ? 'no-cache' : 'default' });
  return [...xml.matchAll(/<Key>([^<]+)</g)].map((m) => ({ key: m[1]!, t: pictureTime(m[1]!) })).filter((x) => x.t);
}
/** The picture nearest a time. When asked for the present, that is the newest one published. */
async function nearest(kind: string, name: string, t: number): Promise<{ key: string; t: number }> {
  const fresh = Date.now() - t < 30 * MIN;
  for (const hour of [floorTo(t, HOUR), floorTo(t, HOUR) - HOUR]) {
    const list = await pictures(kind, name, hour, fresh);
    if (list.length) return list.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  }
  throw new Error('no satellite picture for that time');
}

/** The satellite only says cloud or no cloud for each square mile or so. Averaging neighbors gives natural edges, from 0 to SOLID. */
export const SOLID = 16;
export function soften(p: Patch): Patch {
  const { rows, cols, data } = p, out = new Int16Array(data.length);
  const on = (r: number, c: number): number => (data[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, c))] === 1 ? 1 : 0);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let sum = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) sum += on(r + i, c + j) * (i ? 1 : 2) * (j ? 1 : 2);
    out[r * cols + c] = sum;
  }
  return { ...p, data: out };
}

/** How much cloud there was, 0 to SOLID, and how cold each spot looked, for part of the country. */
export interface Sky { t: number; mask: Patch; cold: Patch | null }
export const kelvin = (v: number): number => v * 0.06145332 + 89.62;

export async function satellite(t: number, box: Box, detail: boolean, signal: AbortSignal): Promise<Sky> {
  const [m, c] = await Promise.all([nearest('ABI-L2-ACMC', '', t), detail ? nearest('ABI-L2-CMIPC', 'OR_ABI-L2-CMIPC-M6C13', t) : null]);
  const read = async (key: string, name: string, front: number, bytes: 1 | 2): Promise<Patch> => {
    signal.throwIfAborted();
    const head = await getBytes(GOES + key, 0, front);
    return readBox(GOES + key, findGrid(head, name), SIDE, box, unpack(bytes), signal, head);
  };
  const [mask, cold] = await Promise.all([read(m.key, 'BCM', 130_000, 1), c ? read(c.key, 'CMI', 80_000, 2) : null]);
  return { t: m.t, mask: soften(mask), cold };
}
