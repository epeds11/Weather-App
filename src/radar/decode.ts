import { classify, noaaClass, type TypeSource } from './observed';
import { buildInverse, buildTypeInverse, dbzToIndex } from './palette';

let lut: Uint8Array | null = null;
let typeLut: Uint16Array | null = null;
let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

/** Stitches PNG tiles into one image of radar intensity. Typed tiles give two bytes per pixel: intensity, then type. */
export async function assemble(tiles: (Blob | null)[], nx: number, ny: number, typed: boolean): Promise<Uint8Array> {
  if (typed) typeLut ??= buildTypeInverse(); else lut ??= buildInverse();
  if (!ctx) {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    ctx = c.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('no 2d canvas');
  }
  const bitmaps = await Promise.all(tiles.map((b) => (b ? createImageBitmap(b) : null)));
  const w = nx * 256;
  const out = new Uint8Array(w * ny * 256 * (typed ? 2 : 1));
  bitmaps.forEach((bmp, i) => {
    if (!bmp) return;
    ctx!.clearRect(0, 0, 256, 256);
    ctx!.drawImage(bmp, 0, 0);
    bmp.close();
    const px = new Uint32Array(ctx!.getImageData(0, 0, 256, 256).data.buffer);
    const ox = (i % nx) * 256, oy = Math.floor(i / nx) * 256;
    for (let y = 0, p = 0; y < 256; y++) {
      let o = (oy + y) * w + ox;
      for (let x = 0; x < 256; x++, p++, o++) {
        const v = px[p]!; // little-endian ABGR
        if (v >>> 24 <= 127) continue;
        const k = (((v & 255) >> 2) << 12) | ((((v >> 8) & 255) >> 2) << 6) | (((v >> 16) & 255) >> 2);
        if (typed) { const e = typeLut![k]!; out[o * 2] = e & 255; out[o * 2 + 1] = e >> 8; } else out[o] = lut![k]!;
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
export async function assembleObserved(tiles: (Blob | null)[], nx: number, ny: number, src: TypeSource): Promise<Uint8Array> {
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
