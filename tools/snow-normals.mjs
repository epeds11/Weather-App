// Builds public/normals/<lat band>_<lon band>.txt: usual snowfall by month at every station that has it, in inches, January first.
// Run: node tools/snow-normals.mjs (needs curl and tar; only when NOAA puts out new normals, about every ten years)
// Source: NOAA U.S. Climate Normals 1991-2020, https://registry.opendata.aws/noaa-climate-normals/
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const BASE = 'https://noaa-normals-pds.s3.amazonaws.com/normals-monthly/1991-2020';
const STEP = 4, NORTH = 0.65; // degrees; the overlap keeps every station within 40 miles in the same file

const dir = mkdtempSync(join(tmpdir(), 'normals-'));
const curl = (url, out) => execFileSync('curl', ['-sSf', '-o', join(dir, out), url]);
curl(`${BASE}/archive/us-climate-normals_1991-2020_v1.0.1_monthly_precipitation_by-variable_c20230404.tar.gz`, 'all.tgz');
curl(`${BASE}/doc/inventory_30yr.txt`, 'places.txt');
execFileSync('tar', ['xzf', join(dir, 'all.tgz'), '-C', dir, 'mly-snow-normal-custom-30yr.csv']);

const months = new Map();
for (const l of readFileSync(join(dir, 'mly-snow-normal-custom-30yr.csv'), 'utf8').split('\n').slice(1)) {
  const [id, month, , , text] = l.split(',');
  const v = Number(text);
  if (!id || !Number.isFinite(v) || (v < 0 && v !== -7777)) continue; // -7777 is above zero but too small to count
  if (!months.has(id)) months.set(id, []);
  months.get(id)[Number(month) - 1] = Math.max(0, v);
}
const files = new Map();
for (const l of readFileSync(join(dir, 'places.txt'), 'utf8').split('\n')) {
  const m = months.get(l.slice(0, 11)), lat = Number(l.slice(12, 20)), lon = Number(l.slice(21, 30));
  if (!m || !l.startsWith('US') || Object.keys(m).length < 12) continue;
  const east = NORTH / Math.cos((lat * Math.PI) / 180), keys = new Set();
  for (const a of [-NORTH, 0, NORTH]) for (const b of [-east, 0, east]) keys.add(`${Math.floor((lat + a) / STEP)}_${Math.floor((lon + b) / STEP)}`);
  for (const k of keys) files.set(k, [...(files.get(k) ?? []), `${lat.toFixed(2)}|${lon.toFixed(2)}|${m.join(',')}`]);
}
const out = new URL('../public/normals/', import.meta.url);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const [k, lines] of files) writeFileSync(new URL(`${k}.txt`, out), lines.join('\n'));
rmSync(dir, { recursive: true });
console.log(`${files.size} files, ${months.size} stations`);
