import type { FeatureCollection, Feature } from 'geojson';
import { getJson } from '../net';
import { areaAlerts, bySeverity, parseAlert, type Alert } from '../nws';

const MAX_ZONES = 60;
export const NEIGHBORS: Record<string, string> = {
  AL: 'FL GA MS TN', AK: '', AZ: 'CA CO NM NV UT', AR: 'LA MO MS OK TN TX', CA: 'AZ NV OR', CO: 'AZ KS NE NM OK UT WY', CT: 'MA NY RI', DE: 'MD NJ PA', DC: 'MD VA', FL: 'AL GA', GA: 'AL FL NC SC TN', HI: '',
  ID: 'MT NV OR UT WA WY', IL: 'IA IN KY MO WI', IN: 'IL KY MI OH', IA: 'IL MN MO NE SD WI', KS: 'CO MO NE OK', KY: 'IL IN MO OH TN VA WV', LA: 'AR MS TX', ME: 'NH', MD: 'DC DE PA VA WV', MA: 'CT NH NY RI VT', MI: 'IN OH WI',
  MN: 'IA ND SD WI', MS: 'AL AR LA TN', MO: 'AR IA IL KS KY NE OK TN', MT: 'ID ND SD WY', NE: 'CO IA KS MO SD WY', NV: 'AZ CA ID OR UT', NH: 'MA ME VT', NJ: 'DE NY PA', NM: 'AZ CO OK TX UT', NY: 'CT MA NJ PA VT',
  NC: 'GA SC TN VA', ND: 'MN MT SD', OH: 'IN KY MI PA WV', OK: 'AR CO KS MO NM TX', OR: 'CA ID NV WA', PA: 'DE MD NJ NY OH WV', RI: 'CT MA', SC: 'GA NC', SD: 'IA MN MT ND NE WY', TN: 'AL AR GA KY MO MS NC VA',
  TX: 'AR LA NM OK', UT: 'AZ CO ID NM NV WY', VT: 'MA NH NY', VA: 'DC KY MD NC TN WV', WA: 'ID OR', WV: 'KY MD OH PA VA', WI: 'IA IL MI MN', WY: 'CO ID MT NE SD UT',
};

export function alertColor(event: string): string {
  const e = event.toLowerCase();
  if (e.includes('tornado')) return '#ff4d5e';
  if (e.includes('thunderstorm')) return '#ffb52e';
  if (e.includes('hurricane') || e.includes('tropical')) return '#e05cd6';
  if (/flood|surf|tide|rip current/.test(e)) return '#4fe0ff';
  if (/snow|winter|blizzard|ice|freez|frost|cold|chill/.test(e)) return '#c3b1ff';
  if (/heat|fire|red flag|smoke|air quality|dust/.test(e)) return '#ff8a5c';
  return '#d9c08a';
}

export interface AlertMap { shapes: FeatureCollection; byId: Map<string, Alert>; partial: boolean }

async function zone(url: string): Promise<GeoJSON.Geometry | null> {
  if (!url.startsWith('https://api.weather.gov/zones/')) return null;
  try {
    const store = 'caches' in self ? await caches.open('the-weather-zones-v1') : null;
    const hit = await store?.match(url);
    if (hit) return (await hit.json()) as GeoJSON.Geometry;
    const g = (await getJson<Feature>(url)).geometry;
    if (g) await store?.put(url, new Response(JSON.stringify(g))).catch(() => undefined);
    return g;
  } catch { return null; }
}

/** Warnings for the city's state and its neighbors. Most have no outline, so theirs is built from forecast zones. */
export async function loadAlertMap(state: string): Promise<AlertMap> {
  const near = (NEIGHBORS[state] ?? '').split(' ').filter(Boolean);
  const raw = (await areaAlerts([state, ...near])).features;
  const byId = new Map<string, Alert>();
  const shapes: Feature[] = [];
  const add = (a: Alert, geometry: GeoJSON.Geometry) =>
    shapes.push({ type: 'Feature', geometry, properties: { id: a.id, color: alertColor(a.event), warning: a.event.includes('Warning') } });
  const zones: { a: Alert; url: string; home: boolean }[] = [];
  for (const r of raw) {
    const a = parseAlert(r);
    if (a.ends < Date.now()) continue;
    byId.set(a.id, a);
    if (r.geometry) add(a, r.geometry);
    else for (const url of r.properties.affectedZones) zones.push({ a, url, home: url.split('/').pop()!.startsWith(state) });
  }
  zones.sort((x, y) => Number(y.home) - Number(x.home) || bySeverity(x.a, y.a));
  const urls = [...new Set(zones.map((z) => z.url))];
  const wanted = urls.slice(0, MAX_ZONES);
  const geo = new Map<string, GeoJSON.Geometry>();
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < wanted.length) { const u = wanted[i++]!; const g = await zone(u); if (g) geo.set(u, g); }
  }));
  for (const z of zones) { const g = geo.get(z.url); if (g) add(z.a, g); }
  return { shapes: { type: 'FeatureCollection', features: shapes }, byId, partial: geo.size < urls.length };
}
