import { STEPS, TRACKED, motion, sample, wetLevel, type Bar, type Field, type Soon } from '../nowcast';
import { limiter } from '../gate';
import { getJson } from '../net';
import type { City } from '../store';
import { HOUR, MIN } from '../time';
import { TYPES, dbzToIndex, legendColor } from './palette';
import { RUN_URL, fcstUrl, floorTo, obsUrl, type Tile } from './timeline';
import type { Done, Job } from './worker';
import DecodeWorker from './worker?worker';

const Z = 6;
let worker: Worker | null = null;
let seq = 0;
const jobs = new Map<number, (d: Done) => void>();
function decode(tiles: (Blob | null)[], nx: number, ny: number, typed: boolean): Promise<Uint8Array> {
  if (!worker) {
    worker = new DecodeWorker();
    worker.onmessage = (e: MessageEvent<Done>) => { jobs.get(e.data.id)?.(e.data); jobs.delete(e.data.id); };
  }
  const id = ++seq;
  return new Promise((res, rej) => {
    jobs.set(id, (d) => (d.data ? res(d.data) : rej(new Error(d.error))));
    worker!.postMessage({ id, tiles, nx, ny, typed, source: null } satisfies Job);
  });
}

const slot = limiter(5); // the radar map is usually loading from the same server
const tile = (url: string): Promise<Blob> => slot(() => fetchTile(url));
async function fetchTile(url: string): Promise<Blob> {
  const get = (cache?: RequestCache) => fetch(url, { signal: AbortSignal.timeout(20_000), cache });
  let r: Response;
  try { r = await get(); } catch { await new Promise((ok) => setTimeout(ok, 700)); r = await get(); } // one dropped tile should not cost the whole answer
  if (!r.ok) r = await get('reload'); // "not ready" answers are marked as good for days
  if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) throw new Error(`no radar tile, ${r.status}`);
  return r.blob();
}

const DBZ = Float32Array.from({ length: 256 }, (_, i) => (i ? i / 2 - 32.5 : -32));

/** Works out the next three hours at a place: radar echoes followed for two hours, then the HRRR model. */
export async function loadSoon(city: City): Promise<Soon> {
  const n = 2 ** Z;
  const s = Math.sin((city.lat * Math.PI) / 180);
  const px = ((city.lon + 180) / 360) * n * 256, py = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n * 256;
  // The four tiles that leave the most room on every side of the place.
  const x0 = Math.round(px / 256) - 1, y0 = Math.round(py / 256) - 1;
  const cx = px - x0 * 256, cy = py - y0 * 256;
  const four: Tile[] = [0, 1, 2, 3].map((i) => ({ z: Z, x: x0 + (i % 2), y: y0 + (i >> 1) }));
  const now = Date.now();
  const latest = floorTo(now - 3 * MIN, 5 * MIN);
  const scan = async (t: number): Promise<Field> => {
    const d = await decode(await Promise.all(four.map((k) => tile(obsUrl(t, k)))), 2, 2, false);
    return { v: Float32Array.from(d, (i) => DBZ[i]!), w: 512, h: 512 };
  };
  const newest = async (): Promise<{ t: number; f: Field }> => {
    try { return { t: latest, f: await scan(latest) }; } catch { return { t: latest - 5 * MIN, f: await scan(latest - 5 * MIN) }; }
  };

  const at: Tile = { z: Z, x: Math.floor(px / 256), y: Math.floor(py / 256) };
  const mx = px - at.x * 256, my = py - at.y * 256;
  const run = await getJson<{ model_init_utc: string }>(RUN_URL, { cache: 'no-cache' }).then((j) => Date.parse(j.model_init_utc) || NaN).catch(() => floorTo(now, HOUR) - 2 * HOUR);
  /** One model picture: strength and type. Null when no recent run has it. */
  const model = async (t: number): Promise<{ f: Field; type: Uint8Array } | null> => {
    for (const r of [run, run - HOUR, run - 2 * HOUR]) {
      const url = fcstUrl(t, r, at);
      if (!url) continue;
      try {
        const d = await decode([await tile(url)], 1, 1, true);
        return { f: { v: Float32Array.from({ length: 65536 }, (_, i) => DBZ[d[i * 2]!]!), w: 256, h: 256 }, type: Uint8Array.from({ length: 65536 }, (_, i) => d[i * 2 + 1]!) };
      } catch { /* try the run before */ }
    }
    return null;
  };
  const q0 = floorTo(now, 15 * MIN);
  const quarters = Array.from({ length: STEPS + 2 }, (_, i) => q0 + i * 15 * MIN);
  const [last, before, ...guess] = await Promise.all([newest(), scan(latest - 30 * MIN), ...quarters.map(model)]);
  const step = (last.t - (latest - 30 * MIN)) / MIN;
  const move = motion(before, last.f, Math.round(cx), Math.round(cy));

  /** What the model says is falling at the nearest spot where it has anything, within about 60 miles. */
  const typeNear = (i: number): number => {
    for (const g of [guess[i], guess[i + 1], guess[i - 1]]) {
      if (!g) continue;
      let best = 50, type = 0;
      for (let y = Math.max(0, Math.round(my) - 50); y < Math.min(256, my + 50); y++) for (let x = Math.max(0, Math.round(mx) - 50); x < Math.min(256, mx + 50); x++) {
        const k = g.type[y * 256 + x]!;
        if (k) { const d = Math.hypot(x - mx, y - my); if (d < best) { best = d; type = k; } }
      }
      if (type) return type;
    }
    return 0;
  };

  const bars: Bar[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const t = now + i * 15 * MIN;
    const q = Math.min(quarters.length - 2, Math.floor((t - q0) / (15 * MIN)));
    const type = typeNear(q);
    const wet = wetLevel(type);
    let dbz = 0;
    if (i === 0 || (move && t - now <= TRACKED)) {
      const mins = i ? (t - last.t) / MIN : 0;
      const k = mins / step;
      dbz = sample(last.f, cx - (move?.dx ?? 0) * k, cy - (move?.dy ?? 0) * k, 1 + Math.floor(mins / 45), i ? 0.4 : 0.5, wet);
    } else {
      dbz = Math.max(...[guess[q], guess[q + 1]].map((g) => (g ? sample(g.f, mx, my, 1, 0.5, wet) : 0)));
    }
    bars.push({ t, dbz, type, color: dbz ? legendColor(TYPES[(type || 1) - 1]!.scale, dbzToIndex(dbz)) : '' });
  }
  return { at: now, bars };
}
