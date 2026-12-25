// Builds public/stations/<lat band>_<lon band>.txt: places that measure snow by hand, and airports with rain gauges.
// Run: node tools/stations.mjs (takes several minutes; the server allows only a few requests at once)
// Source: Iowa Environmental Mesonet, https://mesonet.agron.iastate.edu/api/
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
const API = 'https://mesonet.agron.iastate.edu';
const STATES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
const DATES = (process.argv[2] ?? '2026-12-09,2026-12-16,2026-12-22').split(',');
const STEP = 4, PAD = 0.7; // degrees; the overlap keeps the nearest station in the same file

async function get(path) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(API + path, { signal: AbortSignal.timeout(60_000) });
      if (r.ok) return await r.json();
      if (r.status === 404 || r.status === 422) return null;
      throw new Error(`${r.status}`);
    } catch (e) { if (i > 7) throw new Error(`${path}: ${e.message}`); await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
}
const rows = [];
async function network(st, kind) {
  const net = `${st}_${kind}`;
  const geo = await get(`/geojson/network/${net}.geojson`);
  const seen = new Map();
  for (const d of DATES) for (const x of (await get(`/api/1/daily.json?date=${d}&network=${net}`))?.data ?? []) {
    const s = seen.get(x.station) ?? { snow: 0, rain: 0, hour: null };
    if (x.snow !== null) s.snow++;
    if (x.precip !== null) s.rain++;
    if (x.temp_hour !== null) s.hour = Number(x.temp_hour);
    seen.set(x.station, s);
  }
  for (const f of geo?.features ?? []) {
    const p = f.properties, s = seen.get(p.sid), [lon, lat] = f.geometry.coordinates;
    if (!s) continue;
    const need = Math.min(2, DATES.length);
    // m: snow measured in the morning. n: snow for the calendar day. a: airport with a rain gauge.
    let flags = '';
    if (s.snow >= need) flags += kind === 'ASOS' ? 'n' : s.hour === null ? '' : s.hour >= 4 && s.hour <= 11 ? 'm' : s.hour >= 22 || s.hour === 0 ? 'n' : '';
    if (kind === 'ASOS' && s.rain >= need) flags += 'a';
    if (flags) rows.push({ lat, lon, line: [{ COCORAHS: 'C', COOP: 'O', ASOS: 'A' }[kind] + st, p.sid, lat.toFixed(2), lon.toFixed(2), p.sname.replace(/\|/g, ' ').trim(), flags].join('|') });
  }
}
const jobs = STATES.flatMap((s) => ['COCORAHS', 'COOP', 'ASOS'].map((k) => [s, k]));
await Promise.all([0, 1, 2].map(async () => { for (let j; (j = jobs.shift()); ) await network(...j); }));

const files = new Map();
for (const { lat, lon, line } of rows) {
  const keys = new Set();
  for (const a of [-PAD, 0, PAD]) for (const b of [-PAD, 0, PAD]) keys.add(`${Math.floor((lat + a) / STEP)}_${Math.floor((lon + b) / STEP)}`);
  for (const k of keys) files.set(k, [...(files.get(k) ?? []), line]);
}
const dir = new URL('../public/stations/', import.meta.url);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
for (const [k, v] of files) writeFileSync(new URL(`${k}.txt`, dir), v.sort().join('\n'));
console.log(`${rows.length} stations in ${files.size} files`);
