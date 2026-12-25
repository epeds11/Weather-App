import { buildInverse } from './palette';

let lut: Uint8Array | null = null;
let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

/** Stitches PNG tiles into one single-channel image of radar intensity. */
export async function assemble(tiles: (Blob | null)[], nx: number, ny: number): Promise<Uint8Array> {
  lut ??= buildInverse();
  if (!ctx) {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    ctx = c.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('no 2d canvas');
  }
  const bitmaps = await Promise.all(tiles.map((b) => (b ? createImageBitmap(b) : null)));
  const w = nx * 256;
  const out = new Uint8Array(w * ny * 256);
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
        if (v >>> 24 > 127) out[o] = lut![(((v & 255) >> 2) << 12) | ((((v >> 8) & 255) >> 2) << 6) | (((v >> 16) & 255) >> 2)]!;
      }
    }
  });
  return out;
}
