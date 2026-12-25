import { addProtocol } from 'maplibre-gl';
import { getJson } from '../net';

const IEM = 'https://mesonet.agron.iastate.edu';
/** Infrared works day and night. It shows how cold cloud tops are, so high clouds come out brightest. */
export const cloudTiles = (stamp: number): string => `clouds://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/goes_east_conus_ch13/{z}/{x}/{y}.png?v=${stamp}`;

/** When the newest satellite picture was taken. */
export async function cloudTime(): Promise<number | null> {
  const j = await getJson<{ meta?: { valid?: string } }>(`${IEM}/data/gis/images/GOES/conus/channel13/GOES-19_C13.json`, { cache: 'no-cache', tries: 2 });
  const t = Date.parse(j.meta?.valid ?? '');
  return Number.isFinite(t) ? t : null;
}

/** Turns one pixel of the gray infrared picture into how solid the cloud is, 0 to 1. The coldest tops come tinted, so any strong color is solid cloud. */
export function cloudiness(r: number, g: number, b: number): number {
  if (Math.max(r, g, b) - Math.min(r, g, b) > 40) return 1;
  const x = Math.min(1, Math.max(0, ((r + g + b) / 3 - 150) / 95));
  return x * x * (3 - 2 * x);
}

let ready = false;
/** Redraws satellite tiles as white clouds on a clear background, so the dark map shows through. */
export function cloudProtocol(): void {
  if (ready) return;
  ready = true;
  addProtocol('clouds', async ({ url }, ctl) => {
    const r = await fetch(url.replace('clouds://', 'https://'), { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const bmp = await createImageBitmap(await r.blob());
    const c = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0);
    bmp.close();
    const img = g.getImageData(0, 0, c.width, c.height);
    const px = img.data;
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3]! > 127 ? cloudiness(px[i]!, px[i + 1]!, px[i + 2]!) : 0;
      px[i] = 233; px[i + 1] = 240; px[i + 2] = 250; px[i + 3] = a * 205;
    }
    return { data: await createImageBitmap(img) };
  });
}
