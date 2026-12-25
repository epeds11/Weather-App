import { inLower48 } from '../store';
import { SOLID, kelvin, satellite, satelliteCell, type Sky } from './goes';
import { areaOf, findRuns, forecastMap, sampleAt, type Box, type Patch, type Runs } from './grids';
import type { Image } from './layer';
import { RAMP_ROWS } from './palette';
import { StepLoader } from './steps';
import { gridKey, type Frame, type Grid } from './timeline';

const PX = 128; // dots across one map tile, about as fine as the satellite sees
type Cell = (lat: number, lon: number) => [number, number];

/** Which row and column of a source picture lies under every dot of the view. */
export function lookup(g: Grid, cell: Cell): { at: Float32Array; box: Box } {
  const w = g.nx * PX, h = g.ny * PX, n = 2 ** g.z, at = new Float32Array(w * h * 2);
  const box: Box = { r0: Infinity, r1: -Infinity, c0: Infinity, c1: -Infinity };
  for (let y = 0, i = 0; y < h; y++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (g.y0 + (y + 0.5) / PX)) / n))) * 180) / Math.PI;
    for (let x = 0; x < w; x++, i += 2) {
      const [r, c] = cell(lat, ((g.x0 + (x + 0.5) / PX) / n) * 360 - 180);
      at[i] = r; at[i + 1] = c;
      if (r < box.r0) box.r0 = r; if (r > box.r1) box.r1 = r; if (c < box.c0) box.c0 = c; if (c > box.c1) box.c1 = c;
    }
  }
  return { at, box: { r0: Math.floor(box.r0), r1: Math.ceil(box.r1), c0: Math.floor(box.c0), c1: Math.ceil(box.c1) } };
}
const inside = (p: Patch, r: number, c: number): boolean => r >= p.r0 && c >= p.c0 && r <= p.r0 + p.rows - 1 && c <= p.c0 + p.cols - 1;

/** How solid a cloud looks, 0 to 1. Any cloud shows, and colder, higher tops come out brighter. */
export const seenCloud = (mask: number, k: number): number => mask * (0.35 + 0.55 * Math.min(1, Math.max(0, (285 - k) / 60)));
/** The satellite picture is 1,500 by 2,500 squares. Its last few fade out, so it does not end in a hard line when seen from far away. */
export const edgeFade = (r: number, c: number): number => Math.min(1, Math.max(0, Math.min(r, 1499 - r, c, 2499 - c) / 45));
/** The same for a forecast, from the percent of sky that will be covered. */
export const expectedCloud = (percent: number): number => 0.78 * (Math.min(100, Math.max(0, percent)) / 100) ** 1.2;

/** White, more solid as the number rises. */
export function cloudRamp(): Uint8Array {
  const out = new Uint8Array(256 * 4 * RAMP_ROWS);
  for (let i = 0; i < 256 * RAMP_ROWS; i++) { const a = (i % 256) / 255; out.set([233 * a, 240 * a, 250 * a, 255 * a], i * 4); }
  return out;
}

export class CloudLoader extends StepLoader<Image> {
  free: (img: Image) => void = () => {};
  private runs: Runs | null = null;
  private maps = new Map<string, ReturnType<typeof lookup>>();

  protected override drop(img: Image): void { this.free(img); }
  protected override async prepare(): Promise<void> { this.runs = await findRuns(areaOf(this.city!.state)); }
  protected override never(f: Frame): boolean { return f.kind === 'obs' && !inLower48(this.city!); }
  protected tag(f: Frame): string { return `${this.areaTag(f)}|${f.kind === 'fcst' ? this.runs?.times[0] : f.t}`; }
  private under(name: string, grid: Grid, cell: Cell): ReturnType<typeof lookup> {
    const key = `${name}|${gridKey(grid)}`;
    let m = this.maps.get(key);
    if (!m) { if (this.maps.size > 1) this.maps.clear(); this.maps.set(key, (m = lookup(grid, cell))); }
    return m;
  }

  protected async fetchHour(f: Frame, signal: AbortSignal): Promise<Image> {
    const grid = this.grid!, data = new Uint8Array(grid.nx * PX * grid.ny * PX);
    if (f.kind === 'fcst') {
      if (!this.runs) throw new Error('no forecast maps');
      let m: ReturnType<typeof lookup> | null = null;
      const { patch } = await forecastMap(this.runs, 'sky', f.t, (s) => (m = this.under('sky', grid, s.cell)).box, signal);
      const at = m!.at;
      for (let i = 0; i < data.length; i++) { const r = at[i * 2]!, c = at[i * 2 + 1]!; if (inside(patch, r, c)) data[i] = expectedCloud(sampleAt(patch, r, c)) * 255; }
    } else {
      const { at, box } = this.under('sat', grid, satelliteCell);
      const { mask, cold }: Sky = await satellite(f.t, box, grid.z > 5, signal);
      for (let i = 0; i < data.length; i++) {
        const r = at[i * 2]!, c = at[i * 2 + 1]!;
        if (!inside(mask, r, c)) continue;
        const m = sampleAt(mask, r, c) / SOLID;
        if (m > 0) data[i] = seenCloud(m, cold ? kelvin(sampleAt(cold, r, c)) : 250) * edgeFade(r, c) * 255;
      }
    }
    return { grid, typed: false, px: PX, keep: true, data, tex: null };
  }
}
