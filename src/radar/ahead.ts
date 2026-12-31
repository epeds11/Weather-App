import { clamp } from '../dom';
import { MIN } from '../time';
import { spread } from './observed';
import type { Grid } from './timeline';

/*
 * The first hours of the forecast. A model never has every storm in the right place, so going straight from radar to model makes rain
 * jump and pop up. Instead the newest radar keeps moving the way it was going, and fades out while the model fades in. Scored against
 * what radar then showed on past storms, this was clearly closer than the model for about three hours, and the model was better after four.
 */
const RADAR_FADES = [120, 270] as const, MODEL_GROWS = [0, 240] as const; // minutes ahead
/** How far ahead the radar still has a say. */
export const LEAD = RADAR_FADES[1] * MIN;
const ease = (a: number, b: number, x: number): number => { const q = clamp((x - a) / (b - a), 0, 1); return q * q * (3 - 2 * q); };
export const shares = (minutes: number): { radar: number; model: number } => ({ radar: 1 - ease(...RADAR_FADES, minutes), model: ease(...MODEL_GROWS, minutes) });

/** How echoes move across a picture: dots per minute at points `step` dots apart. `minutes` is the time between the two pictures. */
export interface Flow { nx: number; ny: number; step: number; minutes: number; vx: Float32Array; vy: Float32Array }

const REACH = 9, HALF = 16; // cells a storm may move between the two pictures, and half the width of the patch compared

/** A rough copy of a radar picture, for telling which way things move. `size` is how many dots a cell is across. */
export interface Rough { v: Float32Array; w: number; h: number; size: number }
/** Average strength in cells about 7 km wide at every zoom. Faint returns are cut, so ground clutter does not steer the result. */
export function rough(v: Uint8Array, w: number, h: number, z: number, bytes = 1): Rough {
  const p = z >= 5 ? 2 ** (z - 4) : 1;
  const W = Math.floor(w / p), H = Math.floor(h / p), out = new Float32Array(W * H);
  for (let y = 0; y < H * p; y++) for (let x = 0, o = Math.floor(y / p) * W; x < W * p; x++) {
    const s = v[(y * w + x) * bytes]!;
    if (s > 75) out[o + Math.floor(x / p)]! += Math.min(100, s - 75) / (2 * p * p); // dBZ above 5, up to 55
  }
  return { v: out, w: W, h: H, size: p };
}
const SHIFTS = Array.from({ length: (REACH * 2 + 1) ** 2 }, (_, i) => [(i % (REACH * 2 + 1)) - REACH, Math.floor(i / (REACH * 2 + 1)) - REACH] as const)
  .sort((a, b) => a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2);

/** Compares two radar pictures patch by patch to find which way everything is moving. */
export function flow({ v: A }: Rough, { v: B, w: W, h: H, size: p }: Rough, minutes: number): Flow {
  const gap = Math.max(12, Math.ceil(Math.sqrt((W * H) / 400)));
  const nx = Math.ceil(W / gap) + 1, ny = Math.ceil(H / gap) + 1;
  const found: { i: number; j: number; x: number; y: number; n: number }[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const cx = i * gap, cy = j * gap;
    const x0 = Math.max(0, cx - HALF), x1 = Math.min(W, cx + HALF), y0 = Math.max(0, cy - HALF), y1 = Math.min(H, cy + HALF);
    let solid = 0, all = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const b = B[y * W + x]!; if (b > 10) solid++; all += b * b + A[y * W + x]! ** 2; }
    if (solid < 12) continue;
    /** Mean difference when the first picture is moved by this much. */
    const miss = (sx: number, sy: number, stop: number): number => {
      const xa = Math.max(x0, sx), xb = Math.min(x1, W + sx), ya = Math.max(y0, sy), yb = Math.min(y1, H + sy);
      const n = (xb - xa) * (yb - ya);
      if (n < (x1 - x0) * (y1 - y0) * 0.6) return Infinity;
      const limit = stop * n;
      let s = 0;
      for (let y = ya; y < yb && s < limit; y++) for (let x = xa, a = (y - sy) * W + xa - sx, b = y * W + xa; x < xb; x++, a++, b++) { const d = A[a]! - B[b]!; s += d * d; }
      return s / n + (sx * sx + sy * sy) * 0.0003;
    };
    let best = Infinity, bx = 0, by = 0;
    for (const [sx, sy] of SHIFTS) { const s = miss(sx, sy, best); if (s < best) { best = s; bx = sx; by = sy; } }
    // Between whole cells, the bottom of the curve through the neighbors.
    const fine = (l: number, r: number): number => (l < Infinity && r < Infinity && l + r - 2 * best > 1e-6 ? clamp((l - r) / (2 * (l + r - 2 * best)), -0.5, 0.5) : 0);
    const like = 1 - (best * (x1 - x0) * (y1 - y0)) / (all || 1); // 1 when the patch only moved
    if (like > 0.2) found.push({ i, j, x: bx + fine(miss(bx - 1, by, Infinity), miss(bx + 1, by, Infinity)), y: by + fine(miss(bx, by - 1, Infinity), miss(bx, by + 1, Infinity)), n: solid * like });
  }
  const mean = (i: number, j: number, wide: number, narrow: number, from: typeof found): [number, number] => {
    let n = 0, x = 0, y = 0;
    for (const f of from) { const d = (f.i - i) ** 2 + (f.j - j) ** 2, k = f.n * (Math.exp(-d / (2 * narrow * narrow)) + 0.01 * Math.exp(-d / (2 * wide * wide)) + 1e-6); n += k; x += f.x * k; y += f.y * k; }
    return n ? [x / n, y / n] : [0, 0];
  };
  // A patch that disagrees with everything around it matched the wrong storm.
  const good = found.filter((f) => { const [x, y] = mean(f.i, f.j, 6, 2.5, found.filter((o) => o !== f)); return found.length < 4 || Math.hypot(f.x - x, f.y - y) < 3.5; });
  const vx = new Float32Array(nx * ny), vy = new Float32Array(nx * ny);
  for (let j = 0, k = 0; j < ny; j++) for (let i = 0; i < nx; i++, k++) { const [x, y] = mean(i, j, 6, 1.2, good.length ? good : found); vx[k] = (x * p) / minutes; vy[k] = (y * p) / minutes; }
  return { nx, ny, step: gap * p, minutes, vx, vy };
}

/** Speed at one spot, read between the points of the flow. */
export function speed(f: Flow, x: number, y: number): [number, number] {
  const gx = clamp(x / f.step, 0, f.nx - 1.001), gy = clamp(y / f.step, 0, f.ny - 1.001);
  const i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j, k = j * f.nx + i;
  const at = (v: Float32Array): number => (v[k]! * (1 - a) + v[k + 1]! * a) * (1 - b) + (v[k + f.nx]! * (1 - a) + v[k + f.nx + 1]! * a) * b;
  return [at(f.vx), at(f.vy)];
}

/** How much the newest radar's own movement counts for a pair of pictures: more and more toward "now", fully while that radar leads the forecast. */
export const steer = (minutes: number): number => (minutes < 0 ? ease(-60, 0, minutes) : shares(minutes).radar);
/**
 * The movement of the newest radar over the view, mixed with what was `found` between two pictures. One movement on both sides of "now" keeps storms from swerving there.
 * `part` is how much the radar counts: one number, or one for every point 32 dots apart, since radar and model storms side by side each go their own way.
 */
export function steered(s: Start, minutes: number, part: number | Float32Array, found: Flow | null): Flow {
  const { grid: g, around: r } = s, step = 32, nx = g.nx * 8 + 1, ny = g.ny * 8 + 1, k = 2 ** (g.z - r.z);
  const ox = (g.x0 * 256) / k - r.x0 * 256, oy = (g.y0 * 256) / k - r.y0 * 256;
  const vx = new Float32Array(nx * ny), vy = new Float32Array(nx * ny);
  for (let j = 0, n = 0; j < ny; j++) for (let i = 0; i < nx; i++, n++) {
    const x = i * step, y = j * step, a = speed(s.flow, ox + x / k, oy + y / k), b = found && speed(found, x, y), q = b ? (typeof part === 'number' ? part : part[n]!) : 1;
    vx[n] = a[0] * k * q + (b ? b[0] * (1 - q) : 0); vy[n] = a[1] * k * q + (b ? b[1] * (1 - q) : 0);
  }
  return { nx, ny, step, minutes, vx, vy };
}

/**
 * A scan with its speckle evened out, each dot averaged with those touching it. Playing the past averages several scans, and a single raw one
 * right after that looks suddenly rough. Seen from far away each dot covers more ground and averaging changes less, so there it takes less of this (`much`).
 */
export function softened(d: Uint8Array, w: number, h: number, bytes: number, much = 1): Uint8Array {
  const out = d.slice(), row = new Float32Array(w * h), at = (p: number): number => Math.max(0, d[p * bytes]! - NONE);
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) row[p] = at(p) * 2 + at(x ? p - 1 : p) + at(x < w - 1 ? p + 1 : p);
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
    const v = Math.round(((row[p]! * 2 + row[y ? p - w : p]! + row[y < h - 1 ? p + w : p]!) / 16) * much + at(p) * (1 - much));
    out[p * bytes] = v ? NONE + v : 0;
    if (!v || bytes < 2 || d[p * 2 + 1]) continue;
    // A dot that had nothing takes the type of the strongest one it touches.
    let best = 0;
    for (let j = y ? -1 : 0; j <= (y < h - 1 ? 1 : 0); j++) for (let i = x ? -1 : 0; i <= (x < w - 1 ? 1 : 0); i++) { const q = p + j * w + i, e = d[q * 2]!; if (e > best) { best = e; out[p * 2 + 1] = d[q * 2 + 1]!; } }
  }
  return out;
}

/** How much of what shows around each point, 32 dots apart, is moved radar and not model. `m` holds the two strengths for every block of 32 dots. */
export function mostly(ms: Float32Array[], nx: number, ny: number, otherwise: number): Float32Array {
  const W = nx * 8, H = ny * 8, out = new Float32Array((W + 1) * (H + 1));
  for (let j = 0, n = 0; j <= H; j++) for (let i = 0; i <= W; i++, n++) {
    let e = otherwise * 20, all = 20;
    for (let y = Math.max(0, j - 3); y < Math.min(H, j + 3); y++) for (let x = Math.max(0, i - 3); x < Math.min(W, i + 3); x++) {
      const near = 1 / (1 + (x + 0.5 - i) ** 2 + (y + 0.5 - j) ** 2), k = (y * W + x) * 2;
      for (const m of ms) { e += m[k]! * near; all += (m[k]! + m[k + 1]!) * near; }
    }
    out[n] = e / all;
  }
  return out;
}

/** The newest radar, ready to be moved: in full detail for the view, and coarser for a wider area so that storms can move in from outside. */
export interface Start { typed: boolean; data: Uint8Array; grid: Grid; wide: Uint8Array; around: Grid; flow: Flow }
const NONE = 75; // strength index of 5 dBZ, counted as nothing
const EDGE = 40; // dots over which the radar gives way to the model at the edge of the known area
const CELL = 8;

/** One forecast picture: the radar moved ahead by some minutes, together with the model. Two bytes a dot: strength, then type. */
export function ahead(s: Start, model: Uint8Array, minutes: number, blocks?: Float32Array): Uint8Array {
  const { grid: g, around: r } = s;
  const W = g.nx * 256, H = g.ny * 256, w = r.nx * 256, h = r.ny * 256, k = 2 ** (g.z - r.z);
  const ox = (g.x0 * 256) / k - r.x0 * 256, oy = (g.y0 * 256) / k - r.y0 * 256;
  const { radar, model: grown } = shares(minutes);
  const bytes = s.typed ? 2 : 1;
  const out = new Uint8Array(W * H * 2);

  // Where each spot's echo was, worked out every 16 dots.
  const G = 16, cx = W / G + 1, cy = H / G + 1, bx = new Float32Array(cx * cy), by = new Float32Array(cx * cy);
  for (let j = 0, n = 0; j < cy; j++) for (let i = 0; i < cx; i++, n++) {
    const x = ox + (i * G) / k, y = oy + (j * G) / k;
    // Followed back in short steps. One long step puts a storm slightly off where the movement between pictures takes it, and it would hop at each new one.
    let qx = x, qy = y;
    for (let left = minutes; left > 0; left -= 15) { const m = Math.min(15, left), [ax, ay] = speed(s.flow, qx, qy), [vx, vy] = speed(s.flow, qx - (ax * m) / 2, qy - (ay * m) / 2); qx -= vx * m; qy -= vy * m; }
    bx[n] = (x - qx) * k; by[n] = (y - qy) * k;
  }

  // The type nearest each spot, for echoes that come without one.
  const tw = W / CELL, near = (d: Uint8Array): Uint8Array => { const t = new Uint8Array(tw * (H / CELL)); for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) { const v = d[(y * W + x) * 2 + 1]!; if (v) t[(y >> 3) * tw + (x >> 3)] = v; } return spread(t, tw, H / CELL).v; };
  let types: Uint8Array | null = null;
  const typeAt = (x: number, y: number): number => {
    if (!types) { types = near(model); if (!types[0] && s.typed) types = near(s.data); }
    return types[(y >> 3) * tw + (x >> 3)]!;
  };

  for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) {
    const i = x >> 4, j = y >> 4, a = (x & 15) / G, b = (y & 15) / G, n = j * cx + i;
    const sx = Math.round(x - ((bx[n]! * (1 - a) + bx[n + 1]! * a) * (1 - b) + (bx[n + cx]! * (1 - a) + bx[n + cx + 1]! * a) * b));
    const sy = Math.round(y - ((by[n]! * (1 - a) + by[n + 1]! * a) * (1 - b) + (by[n + cx]! * (1 - a) + by[n + cx + 1]! * a) * b));
    const m = Math.max(0, model[p * 2]! - NONE);
    let e = 0, type = 0;
    const qx = ox + sx / k, qy = oy + sy / k;
    if (sx >= 0 && sy >= 0 && sx < W && sy < H) {
      const q = (sy * W + sx) * bytes;
      e = s.data[q]!;
      if (s.typed) type = s.data[q + 1]!;
    } else if (qx >= 0 && qy >= 0 && qx < w && qy < h) e = s.wide[Math.floor(qy) * w + Math.floor(qx)]!;
    const known = clamp(Math.min(qx, w - qx, qy, h - qy) / EDGE, 0, 1);
    e = Math.max(0, e - NONE) * radar;
    const f = known === 1 ? m * grown : m * (grown * known + 1 - known);
    e *= known;
    const v = Math.max(e, f);
    if (v < 1) continue;
    if (blocks) blocks[((y >> 5) * (W >> 5) + (x >> 5)) * 2 + (e >= f ? 0 : 1)]! += v / 64;
    out[p * 2] = NONE + v;
    out[p * 2 + 1] = (e >= f ? type : model[p * 2 + 1]!) || typeAt(x, y);
  }
  return out;
}
