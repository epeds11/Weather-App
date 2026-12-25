import { turn } from './gate';
import { getJson } from './net';
import { readCache, writeCache, type City } from './store';
import { DAY, HOUR, MIN, dayKey, dayName } from './time';

/** The Storm Prediction Center's five levels, in order. Its colors are kept, since people know them from other maps. */
export const RISKS = [
  { code: 'MRGL', name: 'Marginal', color: '#66c266', about: 'An isolated severe storm is possible.' },
  { code: 'SLGT', name: 'Slight', color: '#f3e04b', about: 'A few severe storms are possible.' },
  { code: 'ENH', name: 'Enhanced', color: '#f0a03c', about: 'Several severe storms are possible.' },
  { code: 'MDT', name: 'Moderate', color: '#e65050', about: 'Widespread severe storms are likely.' },
  { code: 'HIGH', name: 'High', color: '#e85ae8', about: 'A severe storm outbreak is expected.' },
];
/** level: 0 for no severe risk, 1 to 5 as above. */
export interface RiskDay { start: number; end: number; level: number; threats: { kind: 'wind' | 'hail' | 'tornado'; p: number }[] }
export interface Risk { at: number; days: RiskDay[] }

/** Outlook days run from 12:00 to 12:00 UTC. From 09:00 the next one is out, and the last few quiet hours are skipped. */
export function outlookStart(now: number): number {
  const start = Math.floor((now - 12 * HOUR) / DAY) * DAY + 12 * HOUR;
  return start + DAY - now <= 3 * HOUR ? start + DAY : start;
}
export function riskDayName(d: RiskDay, now: number, tz: string): string {
  const t = d.start + 6 * HOUR; // midday in the US, so on the right calendar day everywhere
  return dayKey(t, tz) < dayKey(now, tz) ? 'Overnight' : dayName(t, now, tz);
}

/** "damaging wind and hail" */
export function threatLine(d: RiskDay): string {
  const words = [...d.threats].sort((a, b) => b.p - a.p).map((x) => (x.kind === 'wind' ? 'damaging wind' : x.kind === 'hail' ? 'large hail' : x.p >= 0.05 ? 'tornadoes' : 'an isolated tornado'));
  if (!words.length) return '';
  const list = words.length > 2 ? `${words[0]}, ${words[1]} and ${words[2]}` : words.join(' and ');
  return `${words.length > 1 ? 'Main threats' : 'Main threat'}: ${list}.`;
}

export const cachedRisk = (city: City): Risk | null => {
  const r = readCache<Risk>(`risk.${city.id}`);
  return r && Date.now() - r.at < 12 * HOUR ? { ...r, days: r.days.filter((d) => d.end > Date.now()) } : null;
};
export const riskIsFresh = (r: Risk | null): boolean => !!r && Date.now() - r.at < 60 * MIN && r.days[0]?.start === outlookStart(Date.now());

/** Severe storm outlook for the next three days at one place. */
export async function loadRisk(city: City): Promise<Risk> {
  const now = Date.now();
  const first = outlookStart(now);
  const ask = (day: number, cat: string): Promise<string | undefined> => {
    // Asking for the middle of the day gives the newest outlook covering it. Today's is asked about as of now, since it is updated.
    const at = day === 1 ? Math.max(now, first + 6 * HOUR) : first + (day - 1) * DAY + 6 * HOUR;
    const t = new Date(Math.floor(at / (30 * MIN)) * 30 * MIN).toISOString().slice(0, 19);
    return turn(() => getJson<{ outlook?: { threshold?: string } | null }>(`https://mesonet.agron.iastate.edu/json/spcoutlook.py?lat=${city.lat.toFixed(2)}&lon=${city.lon.toFixed(2)}&time=${t}Z&day=${day}&cat=${cat}`, { timeout: 30_000, tries: 2 })).then((j) => j.outlook?.threshold);
  };
  const days = await Promise.all([1, 2, 3].map(async (n): Promise<RiskDay> => {
    const code = await ask(n, 'categorical');
    const level = RISKS.findIndex((r) => r.code === code) + 1;
    // Separate wind, hail and tornado chances are only issued for the first two days.
    const threats = level && n < 3 ? await Promise.all((['wind', 'hail', 'tornado'] as const).map(async (kind) => ({ kind, p: Number(await ask(n, kind).catch(() => 0)) || 0 }))) : [];
    return { start: first + (n - 1) * DAY, end: first + n * DAY, level, threats: threats.filter((x) => x.p > 0) };
  }));
  const out = { at: now, days };
  writeCache(`risk.${city.id}`, out);
  return out;
}
