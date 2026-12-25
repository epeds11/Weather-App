export interface City { id: string; name: string; state: string; lat: number; lon: number; tz: string; zip?: string }
interface Saved { cities: City[]; defaultId: string | null }

const KEY = 'the-weather.v1';
const CACHE = 'the-weather.cache.';

function isCity(c: unknown): c is City {
  const x = c as City;
  return !!x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.state === 'string'
    && Number.isFinite(x.lat) && Number.isFinite(x.lon) && typeof x.tz === 'string' && (x.zip === undefined || typeof x.zip === 'string');
}

/** "Denver 80210" for a zip code, "Denver, CO" for a city. */
export const placeName = (c: City): string => (c.zip ? `${c.name} ${c.zip}` : `${c.name}, ${c.state}`);

/** Radar and the storm outlook cover the lower 48 states only. */
export const inLower48 = (c: City): boolean => c.lat > 24 && c.lat < 50 && c.lon > -125.5 && c.lon < -66;

export function parseSaved(raw: string | null): Saved {
  try {
    const j = JSON.parse(raw ?? '') as Partial<Saved>;
    const cities = Array.isArray(j.cities) ? j.cities.filter(isCity) : [];
    const defaultId = cities.some((c) => c.id === j.defaultId) ? (j.defaultId as string) : (cities[0]?.id ?? null);
    return { cities, defaultId };
  } catch {
    return { cities: [], defaultId: null };
  }
}

/** The city list lives only in this browser's storage. It is never uploaded anywhere. */
export class Store {
  private s: Saved = parseSaved(localStorage.getItem(KEY));
  private activeId: string | null = this.s.defaultId;
  private subs = new Set<() => void>();
  saveFailed = false;

  get cities(): readonly City[] { return this.s.cities; }
  get defaultId(): string | null { return this.s.defaultId; }
  get active(): City | null { return this.s.cities.find((c) => c.id === this.activeId) ?? this.s.cities[0] ?? null; }

  subscribe(fn: () => void): void { this.subs.add(fn); }
  private commit(): void {
    try { localStorage.setItem(KEY, JSON.stringify(this.s)); this.saveFailed = false; } catch { this.saveFailed = true; }
    for (const f of this.subs) f();
  }
  add(c: City): void {
    if (!this.s.cities.some((x) => x.id === c.id)) this.s.cities.push(c);
    this.s.defaultId ??= c.id;
    this.activeId = c.id;
    this.commit();
  }
  remove(id: string): void {
    this.s.cities = this.s.cities.filter((c) => c.id !== id);
    if (this.s.defaultId === id) this.s.defaultId = this.s.cities[0]?.id ?? null;
    if (this.activeId === id) this.activeId = this.s.defaultId;
    for (const k of ['pt', 'wx', 'air', 'afd', 'hist', 'risk', 'year']) localStorage.removeItem(`${CACHE}${k}.${id}`);
    this.commit();
  }
  move(from: number, to: number): void {
    const [c] = this.s.cities.splice(from, 1);
    if (c) this.s.cities.splice(to, 0, c);
    this.commit();
  }
  setDefault(id: string): void { this.s.defaultId = id; this.commit(); }
  setActive(id: string): void { this.activeId = id; this.commit(); }
}

export function readCache<T>(id: string): T | null {
  try { return JSON.parse(localStorage.getItem(CACHE + id) ?? 'null') as T | null; } catch { return null; }
}
export function writeCache(id: string, v: unknown): void {
  try { localStorage.setItem(CACHE + id, JSON.stringify(v)); } catch { /* storage full: the app still works, just without offline data */ }
}
