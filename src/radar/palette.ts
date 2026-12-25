import { FIRST_INDEX, LAST_INDEX, N0Q_TABLE } from './n0q-table';

export const dbzToIndex = (dbz: number): number => Math.round((dbz + 32.5) * 2);

/** Maps a tile color (6 bits per channel) back to its radar intensity index. 0 means no data. */
export function buildInverse(): Uint8Array {
  const rgb: [number, number, number, number][] = [];
  for (let i = FIRST_INDEX; i <= LAST_INDEX; i++) {
    const n = parseInt(N0Q_TABLE.slice(i * 6, i * 6 + 6), 16);
    rgb.push([n >> 16, (n >> 8) & 255, n & 255, i]);
  }
  const lut = new Uint8Array(1 << 18);
  for (let k = 0; k < lut.length; k++) {
    const r = ((k >> 12) & 63) * 4 + 2, g = ((k >> 6) & 63) * 4 + 2, b = (k & 63) * 4 + 2;
    let best = Infinity;
    for (const [R, G, B, i] of rgb) {
      const d = (R - r) ** 2 + (G - g) ** 2 + (B - b) ** 2;
      if (d < best) { best = d; lut[k] = i; }
    }
  }
  // Exact table colors win over the nearest match.
  for (const [R, G, B, i] of rgb) lut[((R >> 2) << 12) | ((G >> 2) << 6) | (B >> 2)] = i;
  return lut;
}

/** Our own color scale, used for observed AND forecast radar. [dBZ, r, g, b, alpha] */
export const SCALE: [number, number, number, number, number][] = [
  [12, 90, 205, 170, 0], [18, 84, 204, 150, 0.6], [25, 52, 190, 92, 0.82], [33, 24, 146, 60, 0.9], [39, 14, 104, 46, 0.92],
  [41, 246, 226, 84, 0.94], [46, 252, 182, 48, 0.95], [51, 246, 116, 40, 0.96], [56, 224, 44, 48, 0.97], [62, 172, 22, 92, 0.98], [68, 214, 92, 230, 0.98], [75, 244, 206, 255, 1],
];

export function rampPixels(): Uint8Array {
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const d = i * 0.5 - 32.5;
    if (d <= SCALE[0]![0]) continue;
    let j = SCALE.findIndex((s) => s[0] >= d);
    if (j < 0) j = SCALE.length - 1;
    const a = SCALE[Math.max(0, j - 1)]!, b = SCALE[j]!;
    const f = b[0] === a[0] ? 1 : Math.min(1, (d - a[0]) / (b[0] - a[0]));
    const c = a.map((v, n) => v + (b[n]! - v) * f);
    const al = c[4]!;
    out.set([c[1]! * al, c[2]! * al, c[3]! * al, al * 255], i * 4); // premultiplied
  }
  return out;
}

export function legendCss(): string {
  const [lo, hi] = [15, 70];
  const stops = SCALE.filter((s) => s[0] >= lo && s[0] <= hi).map((s) => `rgb(${s[1]} ${s[2]} ${s[3]}) ${(((s[0] - lo) / (hi - lo)) * 100).toFixed(0)}%`);
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}
