import { ahead, flow, rough, type Flow, type Rough, type Start } from './ahead';
import { classify, noaaClass, type TypeSource } from './observed';
import { dbzToIndex, strengthTable, typeTable, type ColorTable } from './palette';
import type { Grid } from './timeline';

let strengths: ColorTable | null = null;
let types: ColorTable | null = null;
let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

/** Stitches PNG tiles, or a single picture of the whole area, into one image of radar intensity. Typed tiles give two bytes per pixel: intensity, then type. */
async function assemble(tiles: (Blob | null)[], nx: number, ny: number, typed: boolean): Promise<Uint8Array> {
  const table = typed ? (types ??= typeTable()) : (strengths ??= strengthTable());
  const bitmaps = await Promise.all(tiles.map((b) => (b ? createImageBitmap(b) : null)));
  const w = nx * 256;
  const whole = tiles.length === 1, pw = whole ? w : 256, ph = whole ? ny * 256 : 256;
  if (whole && bitmaps[0] && (bitmaps[0].width !== pw || bitmaps[0].height !== ph)) throw new Error('wrong picture size');
  if (!ctx) {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(pw, ph) : Object.assign(document.createElement('canvas'), { width: pw, height: ph });
    ctx = c.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('no 2d canvas');
  }
  // A canvas is only made larger, because changing its size is slow.
  if (ctx.canvas.width < pw) ctx.canvas.width = pw;
  if (ctx.canvas.height < ph) ctx.canvas.height = ph;
  const out = new Uint8Array(w * ny * 256 * (typed ? 2 : 1));
  bitmaps.forEach((bmp, i) => {
    if (!bmp) return;
    ctx!.clearRect(0, 0, pw, ph);
    ctx!.drawImage(bmp, 0, 0);
    bmp.close();
    const px = new Uint32Array(ctx!.getImageData(0, 0, pw, ph).data.buffer);
    const ox = (i % nx) * 256, oy = Math.floor(i / nx) * 256;
    for (let y = 0, p = 0; y < ph; y++) {
      let o = (oy + y) * w + ox;
      for (let x = 0; x < pw; x++, p++, o++) {
        const v = px[p]!; // little-endian ABGR
        if (v >>> 24 <= 127) continue;
        const k = (((v & 255) >> 2) << 12) | ((((v >> 8) & 255) >> 2) << 6) | (((v >> 16) & 255) >> 2);
        const e = table.at(k);
        if (typed) { out[o * 2] = e & 255; out[o * 2 + 1] = e >> 8; } else out[o] = e;
      }
    }
  });
  return out;
}

async function readNoaa(b: Blob, w: number, h: number): Promise<Uint8Array | null> {
  const bmp = await createImageBitmap(b);
  if (bmp.width !== w || bmp.height !== h) { bmp.close(); return null; }
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = c.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | null;
  if (!g) return null;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  const px = g.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) if (px[p + 3]! > 127) out[i] = noaaClass(px[p]!, px[p + 1]!, px[p + 2]!);
  return out;
}

/** Observed radar strength combined with the type of precipitation, in the same two-byte form as typed forecast tiles. */
async function assembleObserved(tiles: (Blob | null)[], nx: number, ny: number, src: TypeSource): Promise<Uint8Array> {
  const power = await assemble(tiles, nx, ny, false);
  const W = nx * 256, w = nx * 128, h = ny * 128;
  let model: Uint8Array | null = null;
  if (src.model) {
    const full = await assemble(src.model, nx, ny, true);
    model = new Uint8Array(w * h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) model[i] = full[(y * 2 * W + x * 2) * 2 + 1]!;
  }
  const { type, sure } = classify(src.noaa && (await readNoaa(src.noaa, w, h).catch(() => null)), model, w, h, src.z, src.old);
  const out = new Uint8Array(power.length * 2);
  const faint = dbzToIndex(15);
  for (let i = 0; i < power.length; i++) {
    const v = power[i]!;
    if (!v) continue;
    const j = ((Math.floor(i / W) >> 1) * w) + ((i % W) >> 1);
    // Faint echoes are often birds or ground clutter, so they need NOAA to confirm that something was falling.
    if (v < faint && !sure[j]) continue;
    out[i * 2] = v;
    out[i * 2 + 1] = type[j]!;
  }
  return out;
}

type Tiles = (Blob | null)[];
/** Everything needed to move the newest radar ahead. `key` names it, so it is worked out once for all the forecast frames. */
export interface Lead { key: string; t: number; grid: Grid; now: Tiles; source: TypeSource | null; around: Grid; wide: Tiles; before: Tiles; gap: number }
let start: { key: string; made: Promise<Start> } | null = null;
async function prepare(l: Lead): Promise<Start> {
  const { grid, around: r } = l;
  const [data, wide, before] = [await (l.source ? assembleObserved(l.now, grid.nx, grid.ny, l.source) : assemble(l.now, grid.nx, grid.ny, false)), await assemble(l.wide, r.nx, r.ny, false), await assemble(l.before, r.nx, r.ny, false)];
  return { typed: !!l.source, data, grid, wide, around: r, flow: flow(rough(before, r.nx * 256, r.ny * 256, r.z), rough(wide, r.nx * 256, r.ny * 256, r.z), l.gap) };
}
/** A forecast frame that starts from the real radar. Without that, it is the model alone. */
async function assembleAhead(tiles: Tiles, l: Lead, minutes: number): Promise<Uint8Array> {
  if (start?.key !== l.key) start = { key: l.key, made: prepare(l) };
  const [model, from] = await Promise.all([assemble(tiles, l.grid.nx, l.grid.ny, true), start.made.catch(() => null)]);
  return from ? ahead(from, model, minutes) : model;
}

/** A picture to decode. `source` goes with observed radar, `lead` with a forecast that starts from it. */
export interface Task { tiles: Tiles; nx: number; ny: number; typed: boolean; source?: TypeSource | null; lead?: { from: Lead; minutes: number } | null; /** Remembers a rough copy under this name, for `between`. */ name?: string; z?: number }
export async function run({ tiles, nx, ny, typed, source, lead, name, z = 0 }: Task): Promise<Uint8Array> {
  const d = await (source ? assembleObserved(tiles, nx, ny, source) : lead ? assembleAhead(tiles, lead.from, lead.minutes) : assemble(tiles, nx, ny, typed));
  if (name) {
    copies.delete(name);
    copies.set(name, rough(d, nx * 256, ny * 256, z, d.length / (nx * ny * 65536)));
    for (const k of copies.keys()) { if (copies.size <= 40) break; copies.delete(k); }
  }
  return d;
}
const copies = new Map<string, Rough>();
/** How things moved from one picture to the next, or null when either is not at hand. */
export function between(a: string, b: string, minutes: number): Flow | null {
  const A = copies.get(a), B = copies.get(b);
  return A && B && A.w === B.w && A.h === B.h ? flow(A, B, minutes) : null;
}
