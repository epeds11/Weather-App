/** What fell, for observed radar. Radar alone measures only strength, so the type comes from two other sources. */
export interface TypeSource {
  /** NOAA's observed precipitation type (MRMS), one picture for the whole view at half resolution. */
  noaa: Blob | null;
  /** The HRRR model's short-range type for the same time, as tiles. */
  model: (Blob | null)[] | null;
  /** The NOAA picture is from a later time than the frame, since NOAA keeps only two hours. The model then goes first. */
  old: boolean;
  z: number;
  /** The same for pictures that share both sources, so the types are worked out once for them. */
  key: string;
}

const RAIN = 1, SNOW = 2, SLEET = 3, COOL = 3;

/** NOAA's colors, matched against airport reports: gray is snow, blue and green are rain, cyan is rain or snow near freezing. */
export function noaaClass(r: number, g: number, b: number): number {
  if (Math.abs(r - g) < 24 && Math.abs(g - b) < 24) return SNOW;
  return g > 190 && b > 190 ? COOL : RAIN;
}

/** Spreads each known value to the empty cells nearest it. Distances are in thirds of a cell. */
export function spread(src: Uint8Array, w: number, h: number): { v: Uint8Array; d: Uint16Array } {
  const v = src.slice();
  const d = new Uint16Array(w * h).fill(65000);
  for (let i = 0; i < v.length; i++) if (v[i]) d[i] = 0;
  const look = (i: number, j: number, c: number): void => { const n = d[j]! + c; if (n < d[i]!) { d[i] = n; v[i] = v[j]!; } };
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (x) look(i, i - 1, 3);
    if (y) { look(i, i - w, 3); if (x) look(i, i - w - 1, 4); if (x < w - 1) look(i, i - w + 1, 4); }
  }
  for (let y = h - 1, i = w * h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--, i--) {
    if (x < w - 1) look(i, i + 1, 3);
    if (y < h - 1) { look(i, i + w, 3); if (x < w - 1) look(i, i + w + 1, 4); if (x) look(i, i + w - 1, 4); }
  }
  return { v, d };
}

/**
 * Picks a type for every cell: 1 rain, 2 snow, 3 sleet, 4 ice, 0 unknown. NOAA separates rain from snow well but has no sleet
 * or ice and leaves a band near freezing undecided, so the model settles those. `sure` marks cells where NOAA saw something.
 */
export function classify(noaa: Uint8Array | null, model: Uint8Array | null, w: number, h: number, z: number, old: boolean): { type: Uint8Array; sure: Uint8Array } {
  const cells = (km: number): number => (km / (156.5 / 2 ** z * 0.75 * 2)) * 3; // kilometers to thirds of a half-resolution cell, at mid-latitudes
  const near = cells(12), far = cells(110);
  const n = noaa && spread(noaa, w, h), m = model && spread(model, w, h);
  const type = new Uint8Array(w * h), sure = new Uint8Array(w * h);
  for (let i = 0; i < type.length; i++) {
    const c = n ? n.v[i]! : 0, mt = m ? m.v[i]! : 0, md = m ? m.d[i]! : 65000;
    if (n && !old && n.d[i]! <= 6) sure[i] = 1;
    if (!c || (old && mt && md <= far)) type[i] = mt;
    else if (c === COOL) type[i] = mt && md <= far ? mt : RAIN;
    else if (c === SNOW) type[i] = mt >= SLEET && md <= near ? mt : SNOW;
    else type[i] = RAIN;
  }
  return { type, sure };
}
