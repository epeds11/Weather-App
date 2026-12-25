import type { FeatureCollection } from 'geojson';
import { turn } from '../gate';
import { getJson } from '../net';
import type { City } from '../store';
import { HOUR } from '../time';
import { NEIGHBORS } from './alerts';

export interface Reading { lat: number; lon: number; temp: number | null; wind: number | null; dir: number | null; t: number }
export interface RawReading { lat: number; lon: number; tmpf: number | null; sknt: number | null; drct: number | null; utc_valid: string }

/** Airport weather stations that reported in the past 90 minutes. */
export const parseReadings = (rows: RawReading[], now: number): Reading[] => rows.flatMap((r) => {
  const t = Date.parse(r.utc_valid);
  if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon) || !(now - t < 1.5 * HOUR)) return [];
  const temp = r.tmpf !== null && r.tmpf > -80 && r.tmpf < 135 ? r.tmpf : null;
  return [{ lat: r.lat, lon: r.lon, temp, wind: r.sknt === null ? null : r.sknt * 1.15078, dir: r.drct, t }];
});

/** Loads the home state first, then its neighbors, handing over the growing list each time. */
export async function loadReadings(state: string, onMore: (r: Reading[]) => void): Promise<Reading[]> {
  const all: Reading[] = [];
  let failed = 0;
  const states = [state, ...(NEIGHBORS[state] ?? '').split(' ').filter(Boolean)];
  await Promise.all(states.map(async (s) => {
    try {
      const j = await turn(() => getJson<{ data: RawReading[] }>(`https://mesonet.agron.iastate.edu/api/1/currents.json?network=${s}_ASOS`));
      all.push(...parseReadings(j.data, Date.now()));
      onMore(all);
    } catch { failed++; }
  }));
  if (!all.length && failed) throw new Error('station readings are not responding');
  return all;
}

const TEMPS: [number, string][] = [[0, '#d3b8ff'], [15, '#b9b4ff'], [32, '#86bdff'], [45, '#8be0e6'], [58, '#94e2a8'], [70, '#e0e56c'], [82, '#ffcf57'], [92, '#ff9f55'], [Infinity, '#ff7a6b']];
const WINDS: [number, string][] = [[10, '#a9c4e8'], [20, '#8be0e6'], [30, '#e0e56c'], [40, '#ff9f55'], [Infinity, '#ff7a6b']];
const pick = (list: [number, string][], v: number): string => list.find(([max]) => v < max)![1];

/** The picture name says everything needed to draw it: "temp:21", "wind:14:225" (speed, then the direction it blows toward). */
export function shapes(list: Reading[], kind: 'temp' | 'wind', home: City): FeatureCollection {
  return {
    type: 'FeatureCollection', features: list.flatMap((r) => {
      const icon = kind === 'temp' ? (r.temp === null ? '' : `temp:${Math.round(r.temp)}`)
        : r.wind === null || (r.dir === null && r.wind >= 3) ? '' : r.wind < 1 ? 'wind:0:' : `wind:${Math.round(r.wind)}:${r.dir === null ? '' : (Math.round(r.dir / 22.5) * 22.5 + 180) % 360}`;
      // Nearest to the saved place goes first, so crowding hides farther stations.
      return icon ? [{ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [r.lon, r.lat] }, properties: { icon, far: Math.hypot(r.lat - home.lat, (r.lon - home.lon) * 0.75) } }] : [];
    }),
  };
}

/** Draws one label as a picture for the map. */
export function drawIcon(name: string, ratio: number): ImageData | null {
  const [kind, value = '', dir = ''] = name.split(':');
  const v = Number(value);
  if ((kind !== 'temp' && kind !== 'wind') || !Number.isFinite(v)) return null;
  const text = kind === 'temp' ? `${v}°`.replace('-', '−') : v ? String(v) : 'Calm';
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  if (!g) return null;
  const font = `700 ${14 * ratio}px -apple-system, BlinkMacSystemFont, Roboto, "Segoe UI", system-ui, sans-serif`;
  g.font = font;
  const arrow = dir ? 17 * ratio : 0;
  c.width = Math.ceil(g.measureText(text).width + 14 * ratio + arrow);
  c.height = Math.ceil(26 * ratio);
  g.fillStyle = pick(kind === 'temp' ? TEMPS : WINDS, v);
  g.beginPath(); g.roundRect(ratio, ratio, c.width - 2 * ratio, c.height - 2 * ratio, 9 * ratio); g.fill();
  g.fillStyle = g.strokeStyle = '#0b1424';
  g.font = font; // sizing the canvas resets it
  g.textBaseline = 'middle';
  g.fillText(text, 7 * ratio + arrow, c.height / 2 + ratio * 0.5);
  if (dir) {
    g.translate(14 * ratio, c.height / 2);
    g.rotate((Number(dir) * Math.PI) / 180);
    g.beginPath(); g.moveTo(0, -7 * ratio); g.lineTo(4.5 * ratio, 6 * ratio); g.lineTo(0, 3 * ratio); g.lineTo(-4.5 * ratio, 6 * ratio); g.closePath(); g.fill();
  }
  return g.getImageData(0, 0, c.width, c.height);
}
