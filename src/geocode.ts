import { getJson } from './net';
import type { City } from './store';

interface Hit { id: number; name: string; latitude: number; longitude: number; admin1?: string; admin2?: string; timezone?: string; country_code?: string }
export interface Match extends City { county?: string }

export async function searchCities(q: string): Promise<Match[]> {
  // "Portland, ME" searches for Portland, then prefers the state typed after the comma.
  const [name = '', st = ''] = q.split(',').map((s) => s.trim());
  if (name.length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=20&language=en&format=json&countryCode=US`;
  const j = await getJson<{ results?: Hit[] }>(url);
  const hits = (j.results ?? []).filter((r) => r.country_code === 'US' && r.admin1);
  const want = st.toUpperCase();
  const inState = want ? hits.filter((r) => stateCode(r.admin1!) === want || r.admin1!.toUpperCase().startsWith(want)) : hits;
  return (inState.length ? inState : hits).slice(0, 10).map((r) => ({
    id: String(r.id), name: r.name, state: stateCode(r.admin1!), county: r.admin2,
    lat: r.latitude, lon: r.longitude, tz: r.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));
}

const STATES = 'Alabama:AL,Alaska:AK,Arizona:AZ,Arkansas:AR,California:CA,Colorado:CO,Connecticut:CT,Delaware:DE,District of Columbia:DC,Washington, D.C.:DC,Florida:FL,Georgia:GA,Hawaii:HI,Idaho:ID,Illinois:IL,Indiana:IN,Iowa:IA,Kansas:KS,Kentucky:KY,Louisiana:LA,Maine:ME,Maryland:MD,Massachusetts:MA,Michigan:MI,Minnesota:MN,Mississippi:MS,Missouri:MO,Montana:MT,Nebraska:NE,Nevada:NV,New Hampshire:NH,New Jersey:NJ,New Mexico:NM,New York:NY,North Carolina:NC,North Dakota:ND,Ohio:OH,Oklahoma:OK,Oregon:OR,Pennsylvania:PA,Rhode Island:RI,South Carolina:SC,South Dakota:SD,Tennessee:TN,Texas:TX,Utah:UT,Vermont:VT,Virginia:VA,Washington:WA,West Virginia:WV,Wisconsin:WI,Wyoming:WY';
const CODES = new Map([...STATES.matchAll(/(?:^|,)(.+?):([A-Z]{2})/g)].map((m) => [m[1]!, m[2]!]));
export const stateCode = (name: string): string => CODES.get(name) ?? name;
