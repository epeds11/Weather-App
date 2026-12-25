/** Temperature colors shared by the map and the forecasts, each used below its limit in °F. */
export const TEMPS: [number, string][] = [[0, '#d3b8ff'], [15, '#b9b4ff'], [32, '#86bdff'], [45, '#8be0e6'], [58, '#94e2a8'], [70, '#e0e56c'], [82, '#ffcf57'], [92, '#ff9f55'], [Infinity, '#ff7a6b']];

const MIDDLES: [number, string][] = [[-8, '#d3b8ff'], [8, '#b9b4ff'], [24, '#86bdff'], [39, '#8be0e6'], [52, '#94e2a8'], [64, '#e0e56c'], [76, '#ffcf57'], [87, '#ff9f55'], [97, '#ff7a6b']];
/** The same colors as a smooth blend from one temperature to another, as gradient stops from 0 to 1. */
export function tempStops(lo: number, hi: number): [number, string][] {
  const span = Math.max(1, hi - lo);
  const mix = (v: number): string => {
    const i = MIDDLES.findIndex(([t]) => v < t);
    if (i <= 0) return i ? MIDDLES[MIDDLES.length - 1]![1] : MIDDLES[0]![1];
    const [t0, a] = MIDDLES[i - 1]!, [t1, b] = MIDDLES[i]!, f = (v - t0) / (t1 - t0);
    const part = (n: number): string => Math.round(parseInt(a.slice(n, n + 2), 16) * (1 - f) + parseInt(b.slice(n, n + 2), 16) * f).toString(16).padStart(2, '0');
    return `#${part(1)}${part(3)}${part(5)}`;
  };
  return [lo, ...MIDDLES.map(([t]) => t).filter((t) => t > lo && t < hi), Math.max(hi, lo + 1)].map((t) => [(t - lo) / span, mix(t)]);
}
