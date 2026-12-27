import { FIRST_INDEX, LAST_INDEX, N0Q_TABLE } from './n0q-table';

export const dbzToIndex = (dbz: number): number => Math.round((dbz + 32.5) * 2);

type Row = [r: number, g: number, b: number, value: number];
const key6 = (r: number, g: number, b: number): number => ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
const UNSEEN = 0xffff;

/**
 * Finds what a tile color (6 bits per channel) stands for: the exact table color, or else the nearest one. Each color is worked
 * out the first time it shows up. A picture has a few hundred, and doing all 262,144 up front held up the first radar for seconds.
 */
export class ColorTable {
  private seen = new Uint16Array(1 << 18).fill(UNSEEN);
  constructor(private rows: Row[]) { for (const [r, g, b, v] of rows) this.seen[key6(r, g, b)] = v; }
  at(k: number): number {
    const v = this.seen[k]!;
    return v === UNSEEN ? (this.seen[k] = this.nearest(k)) : v;
  }
  private nearest(k: number): number {
    const r = ((k >> 12) & 63) * 4 + 2, g = ((k >> 6) & 63) * 4 + 2, b = (k & 63) * 4 + 2;
    let best = Infinity, value = 0;
    for (const [R, G, B, v] of this.rows) {
      const d = (R - r) ** 2 + (G - g) ** 2 + (B - b) ** 2;
      if (d < best) { best = d; value = v; }
    }
    return value;
  }
}

/** Observed tile colors to radar intensity index. 0 means no data. */
export const strengthTable = (): ColorTable => new ColorTable(Array.from({ length: LAST_INDEX - FIRST_INDEX + 1 }, (_, n): Row => {
  const i = FIRST_INDEX + n, c = parseInt(N0Q_TABLE.slice(i * 6, i * 6 + 6), 16);
  return [c >> 16, (c >> 8) & 255, c & 255, i];
}));

/** NOAA's pictures use the same colors for other strengths. Pairs of dBZ, ours and theirs, so that each strength covers as much area in both. Measured on 27 pairs of pictures. */
const NOAA_DBZ = [[-32.5, -20], [0, -5], [10.5, 10], [12.5, 15], [14.5, 20], [19, 25], [21, 30], [24.5, 35], [30.5, 40], [35, 45], [39.5, 50], [44, 55], [52, 62], [95, 95]] as const;
export const noaaToIndex: Uint8Array = Uint8Array.from({ length: 256 }, (_, i) => {
  const d = i * 0.5 - 32.5, k = NOAA_DBZ.findIndex((p) => p[0] >= d);
  if (i === 0 || k < 1) return 0;
  const [a, A] = NOAA_DBZ[k - 1]!, [b, B] = NOAA_DBZ[k]!;
  return Math.min(255, dbzToIndex(A + ((d - a) / (b - a)) * (B - A)));
});

/** Our own color scale, used for observed AND forecast radar. [dBZ, r, g, b, alpha] */
export const SCALE: [number, number, number, number, number][] = [
  [12, 90, 205, 170, 0], [18, 84, 204, 150, 0.6], [25, 52, 190, 92, 0.82], [33, 24, 146, 60, 0.9], [39, 14, 104, 46, 0.92],
  [41, 246, 226, 84, 0.94], [46, 252, 182, 48, 0.95], [51, 246, 116, 40, 0.96], [56, 224, 44, 48, 0.97], [62, 172, 22, 92, 0.98], [68, 214, 92, 230, 0.98], [75, 244, 206, 255, 1],
];

type Scale = typeof SCALE;
/** Rain, snow, sleet and ice follow the usual TV scheme: green to red, blues, purples, pinks. Darker means heavier. */
const SNOW: Scale = [[8, 190, 228, 255, 0], [12, 176, 220, 255, 0.6], [20, 120, 190, 255, 0.82], [28, 69, 150, 245, 0.9], [36, 38, 104, 225, 0.95], [44, 28, 66, 190, 0.98], [55, 40, 40, 150, 1]];
const SLEET: Scale = [[8, 214, 180, 250, 0], [12, 205, 165, 248, 0.6], [20, 175, 110, 240, 0.82], [30, 147, 51, 214, 0.92], [42, 110, 24, 170, 0.98], [55, 78, 10, 130, 1]];
const ICE: Scale = [[8, 255, 196, 226, 0], [12, 255, 184, 220, 0.6], [20, 250, 140, 200, 0.82], [30, 240, 96, 180, 0.92], [42, 214, 40, 140, 0.98], [55, 160, 10, 100, 1]];
/** Position in this list + 1 is the type number stored with each pixel. 0 means the type is unknown. */
export const TYPES: { name: string; scale: Scale; source: string }[] = [
  { name: 'Rain', scale: SCALE, source: 'eef8eae5f5e0d6efd0c7e9c0b4e1ada0d99b8ace8873c4765ab76940aa5d319a50228a44117b38006c2c00572300441bffe81affd710ffc505ffb700ffab00ffa000' },
  { name: 'Snow', scale: SNOW, source: 'b4dae699ccdd81c0d566b3cc4ea6c43399bb1b8db30080aa0073a2006699005a91004d88003f7f00337700266e001a668d003bb80b4ed81b6ae53592df66b0cd8bc2' },
  { name: 'Sleet', scale: SLEET, source: 'f8f6faf3f1f7eeecf4e6e5f1dededdd5d5e9cacae3bebfddb4b4d7a9a7cf9e9ac89390c38885be7e79b87669af6e58a766499f5e3a98552a904e1c8a460d833f007d' },
  { name: 'Ice', scale: ICE, source: 'ffeee6fee6dafedecffdd0bcfcc2aafcb499fca588fc9576fc8767fb7858fb694af7593ff24734ec382bde2b25d11e1fc4161cb61319a81016940b137c051067000d' },
];

/**
 * Maps a precipitation-type tile color to (type << 8 | intensity index). Each type has 22 colors, one per 2.5 dBZ from 0.
 * Source: radar_ptype() in https://github.com/akrherz/pyIEM (src/pyiem/plot/colormaps.py)
 */
export const typeTable = (): ColorTable => new ColorTable(TYPES.flatMap(({ source }, t) => Array.from({ length: 22 }, (_, k): Row => {
  const n = parseInt(source.slice(k * 6, k * 6 + 6), 16);
  return [n >> 16, (n >> 8) & 255, n & 255, ((t + 1) << 8) | dbzToIndex(k * 2.5 + 1.25)];
})));

export const RAMP_ROWS = TYPES.length + 1;
/** One row of colors per type. Row 0, for unknown type, matches rain and all observed radar. */
export function rampPixels(): Uint8Array {
  const out = new Uint8Array(256 * 4 * RAMP_ROWS);
  [SCALE, ...TYPES.map((t) => t.scale)].forEach((s, row) => out.set(ramp(s), row * 1024));
  return out;
}

function ramp(SCALE: Scale): Uint8Array {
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

/** The map color for one strength, as CSS. */
export function legendColor(scale: Scale, index: number): string {
  const d = index * 0.5 - 32.5;
  const s = [...scale].reverse().find((x) => x[0] <= d) ?? scale[0]!;
  return `rgb(${s[1]} ${s[2]} ${s[3]})`;
}

export function legendCss(scale: Scale = SCALE): string {
  const [lo, hi] = scale === SCALE ? [15, 70] : [12, 55];
  const stops = scale.filter((s) => s[0] >= lo && s[0] <= hi).map((s) => `rgb(${s[1]} ${s[2]} ${s[3]}) ${(((s[0] - lo) / (hi - lo)) * 100).toFixed(0)}%`);
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}
