// Builds public/zips/<first digit>.txt, one small file per region. Run: node tools/zips.mjs
// Places come from GeoNames (via @bluehive/zipcodes), with a few corrected from US Census zip areas (via us-zips).
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { codes } = require('@bluehive/zipcodes');
const census = new Map(require('us-zips/array').map((z) => [z.zipCode, z]));
const STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));

// GeoNames puts these 30 to 100 miles from the real town. Elsewhere it is the better source: the Census gives the middle of
// a zip's land, which for a big rural zip can be empty mountains. Checked by hand wherever the two were over 30 miles apart.
const USE_CENSUS = new Set(['37362', '66040', '80840', '83648', '86443', '86544', '87375', '87539', '95923', '96103']);

const out = Array.from({ length: 10 }, () => []);
let fixed = 0;
for (const z of Object.values(codes)) {
  if (!STATES.has(z.state)) continue;
  const c = USE_CENSUS.has(z.zip) && census.get(z.zip);
  if (c) fixed++;
  const p = c || z;
  out[z.zip[0]].push([z.zip, p.latitude.toFixed(3), p.longitude.toFixed(3), z.city, z.state].join('|'));
}
const dir = new URL('../public/zips/', import.meta.url);
mkdirSync(dir, { recursive: true });
out.forEach((rows, i) => writeFileSync(new URL(`${i}.txt`, dir), rows.sort().join('\n')));
console.log(`${out.flat().length} zip codes, ${fixed} moved to their Census location`);
