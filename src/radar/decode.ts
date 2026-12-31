import { ahead, flow, mostly, rough, softened, steered, type Flow, type Rough, type Start } from './ahead';
import { classify, noaaClass, type TypeSource } from './observed';
import { dbzToIndex, noaaToIndex, strengthTable, typeTable, type ColorTable } from './palette';
import type { Grid } from './timeline';

let powers: ColorTable | null = null;
let types: ColorTable | null = null;
type Tiles = (Blob | null)[];
let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

/** Stitches PNG tiles, or a single picture of the whole area, into one image of radar intensity. Typed tiles give two bytes per pixel: intensity, then type. */
async function assemble(tiles: (Blob | null)[], nx: number, ny: number, typed: boolean): Promise<Uint8Array> {
  const table = typed ? (types ??= typeTable()) : (powers ??= strengthTable());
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

/** One radar scan: tiles from Iowa State, or a single picture from NOAA. */
export interface Scanned { tiles: Tiles; noaa: boolean }
async function strengths(s: Scanned, nx: number, ny: number): Promise<Uint8Array> {
  const d = await assemble(s.tiles, nx, ny, false);
  if (s.noaa) for (let i = 0; i < d.length; i++) d[i] = noaaToIndex[d[i]!]!;
  return d;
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

type Types = ReturnType<typeof classify>;
const known = new Map<string, Types>();
async function typesOf(src: TypeSource, nx: number, ny: number): Promise<Types> {
  const had = known.get(src.key);
  if (had) return had;
  const W = nx * 256, w = nx * 128, h = ny * 128;
  let model: Uint8Array | null = null;
  if (src.model) {
    const full = await assemble(src.model, nx, ny, true);
    model = new Uint8Array(w * h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) model[i] = full[(y * 2 * W + x * 2) * 2 + 1]!;
  }
  const made = classify(src.noaa && (await readNoaa(src.noaa, w, h).catch(() => null)), model, w, h, src.z, src.old);
  known.set(src.key, made);
  for (const k of known.keys()) { if (known.size <= 6) break; known.delete(k); }
  return made;
}

/** Observed radar strength combined with the type of precipitation, in the same two-byte form as typed forecast tiles. */
async function assembleObserved(scan: Scanned, nx: number, ny: number, src: TypeSource): Promise<Uint8Array> {
  const power = await strengths(scan, nx, ny);
  const W = nx * 256, w = nx * 128;
  const { type, sure } = await typesOf(src, nx, ny);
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

/** Everything needed to move the newest radar ahead. `key` names it, so it is worked out once for all the forecast frames. */
export interface Lead { key: string; t: number; grid: Grid; now: Scanned; source: TypeSource | null; around: Grid; wide: Scanned; before: Scanned; gap: number }
/** How much the newest scan is evened out, by zoom. */
const SOFTER: Record<number, number> = { 2: 0.3, 3: 0.3, 4: 0.3, 5: 0.45, 6: 0.7 };
let start: { key: string; made: Promise<Start> } | null = null;
async function prepare(l: Lead): Promise<Start> {
  const { grid, around: r } = l;
  const [data, wide, before] = [await (l.source ? assembleObserved(l.now, grid.nx, grid.ny, l.source) : strengths(l.now, grid.nx, grid.ny)), await strengths(l.wide, r.nx, r.ny), await strengths(l.before, r.nx, r.ny)];
  const typed = !!l.source;
  return { typed, data: softened(data, grid.nx * 256, grid.ny * 256, typed ? 2 : 1, SOFTER[grid.z] ?? 1), grid, wide: softened(wide, r.nx * 256, r.ny * 256, 1), around: r, flow: flow(rough(before, r.nx * 256, r.ny * 256, r.z), rough(wide, r.nx * 256, r.ny * 256, r.z), l.gap) };
}
function startOf(l: Lead): Promise<Start | null> {
  if (start?.key !== l.key) start = { key: l.key, made: prepare(l) };
  return start.made.catch(() => null);
}
/** A forecast frame that starts from the real radar. Without that, it is the model alone. */
async function assembleAhead(tiles: Tiles, l: Lead, minutes: number, name?: string): Promise<Uint8Array> {
  const [model, from] = await Promise.all([assemble(tiles, l.grid.nx, l.grid.ny, true), startOf(l)]);
  if (!from) return model;
  const { nx, ny, z } = l.grid, blocks = new Float32Array(nx * ny * 128), made = ahead(from, model, minutes, blocks);
  if (name) keep(parts, name, { model: rough(model, nx * 256, ny * 256, z, 2), blocks });
  return made;
}

/** A picture to decode. `source` goes with observed radar, `lead` with a forecast that starts from it. */
export interface Task { tiles: Tiles; noaa?: boolean; nx: number; ny: number; typed: boolean; source?: TypeSource | null; lead?: { from: Lead; minutes: number } | null; /** Remembers a rough copy under this name, for `between`. */ name?: string; z?: number }
export async function run({ tiles, noaa = false, nx, ny, typed, source, lead, name, z = 0 }: Task): Promise<Uint8Array> {
  const d = await (source ? assembleObserved({ tiles, noaa }, nx, ny, source) : lead ? assembleAhead(tiles, lead.from, lead.minutes, name) : typed ? assemble(tiles, nx, ny, true) : strengths({ tiles, noaa }, nx, ny));
  if (name) keep(copies, name, rough(d, nx * 256, ny * 256, z, d.length / (nx * ny * 65536)));
  return d;
}
function keep<T>(m: Map<string, T>, name: string, v: T): void {
  m.delete(name); m.set(name, v);
  for (const k of m.keys()) { if (m.size <= 40) break; m.delete(k); }
}
const copies = new Map<string, Rough>();
/** For forecast pictures that start from the radar: the model on its own, and where each of the two shows. */
const parts = new Map<string, { model: Rough; blocks: Float32Array }>();
/** Two pictures to compare. `far` is one some more minutes before the second. `steer` says how much the newest radar's own movement counts instead. */
export interface Pair { a: string; b: string; minutes: number; far?: { name: string; minutes: number }; steer?: { by: Lead; part: number } }
/** How things moved from one picture to the next, or null when either is not at hand. */
export async function between({ a, b, minutes, far, steer }: Pair): Promise<Flow | null> {
  const lead = steer && (await startOf(steer.by));
  const pa = parts.get(a), pb = parts.get(b), of = (k: string): Rough | undefined => parts.get(k)?.model ?? copies.get(k);
  const A = of(a), B = of(b), F = far && of(far.name);
  const like = (x?: Rough): Rough | null => (x && B && x.w === B.w && x.h === B.h ? x : null), near = like(A), old = like(F);
  // Before "now" the radar's own movement takes over bit by bit. After it, that goes by what shows at each spot.
  const ahead = !!lead && !!pa, part = !lead ? 0 : ahead ? mostly([pa.blocks, ...(pb ? [pb.blocks] : [])], lead.grid.nx, lead.grid.ny, steer.part) : steer.part;
  const found = !B || (lead && minutes > 30) || (!ahead && part as number > 0.99) ? null : old ? { ...flow(old, B, far!.minutes), minutes } : near ? flow(near, B, minutes) : null;
  return lead ? steered(lead, minutes, part, found) : found;
}
