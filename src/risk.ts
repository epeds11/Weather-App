import { turn } from './gate';
import { IEM, getJson } from './net';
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

export interface OutlookRow { outlook_type: string; product_issue: string; expire: string; threshold: string; category: string }
/** Picks each day's level and threats out of the outlooks in force. Every outlook ends when its day does, at 12:00 UTC. */
export function readOutlooks(rows: OutlookRow[], first: number): RiskDay[] {
  return [1, 2, 3].map((n) => {
    const end = first + n * DAY;
    // "C" is the severe storm outlook. Others in the list are for fire weather and heavy rain.
    const mine = rows.filter((r) => r.outlook_type === 'C' && Date.parse(r.expire) === end);
    const newest = Math.max(...mine.map((r) => Date.parse(r.product_issue)));
    const now = mine.filter((r) => Date.parse(r.product_issue) === newest);
    const level = Math.max(0, ...now.filter((r) => r.category === 'CATEGORICAL').map((r) => RISKS.findIndex((x) => x.code === r.threshold) + 1));
    // Separate wind, hail and tornado chances are only issued for the first two days.
    const threats = level && n < 3 ? (['wind', 'hail', 'tornado'] as const).map((kind) => ({ kind, p: Math.max(0, ...now.filter((r) => r.category === kind.toUpperCase()).map((r) => Number(r.threshold) || 0)) })) : [];
    return { start: end - DAY, end, level, threats: threats.filter((x) => x.p > 0) };
  });
}

/** Severe storm outlook for the next three days at one place. */
export async function loadRisk(city: City): Promise<Risk> {
  const now = Date.now();
  const j = await turn(() => getJson<{ data: OutlookRow[] }>(`${IEM}/api/1/nws/outlook_by_point.json?lat=${city.lat.toFixed(2)}&lon=${city.lon.toFixed(2)}`, { tries: 2 }));
  if (!Array.isArray(j.data)) throw new Error('unexpected outlook');
  const out = { at: now, days: readOutlooks(j.data, outlookStart(now)) };
  writeCache(`risk.${city.id}`, out);
  return out;
}
