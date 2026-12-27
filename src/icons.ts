import { moonPhase, moonShape } from './moon';

const S = (body: string, box = '0 0 48 48'): string => `<svg viewBox="${box}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;

// Weather art. All original, drawn from simple shapes.
const cloud = (x = 0, y = 0, k = 1, fill = '#dfe9f7') =>
  `<g class="puff"><path transform="translate(${x} ${y}) scale(${k})" fill="${fill}" d="M13 34a8 8 0 0 1-.6-16A11 11 0 0 1 33.5 15.5 9.3 9.3 0 0 1 34.5 34Z"/></g>`;
const rays = Array.from({ length: 8 }, (_, i) => `<path d="M24 5.5v4.5" transform="rotate(${i * 45} 24 24)"/>`).join('');
const sun = (t = '') => `<g class="orb" transform="${t}"><circle cx="24" cy="24" r="9.5" fill="#ffc93f"/><g class="rays" stroke="#ffc93f" stroke-width="3" stroke-linecap="round">${rays}</g></g>`;
const moon = (t: number, x = 24, y = 24, r = 16): string => `<g class="orb lunar">${moonShape(moonPhase(t), x, y, r, '#f6e8b4', 'fill="#9db4dd" fill-opacity=".2" stroke="#b9cbea" stroke-opacity=".55" stroke-width="1"')}</g>`;
type Spot = [x: number, y: number];
const drops = (at: Spot[]): string => `<g stroke="#4db5ff" stroke-width="3" stroke-linecap="round">${at.map(([x, y]) => `<path d="M${x} ${y}l-1.6 5"/>`).join('')}</g>`;
const flakes = (at: Spot[]): string => at.map(([x, y]) => `<g transform="translate(${x} ${y})" stroke="#e8f4ff" stroke-width="1.7" stroke-linecap="round"><path d="M0-3.2v6.4M-2.8-1.6l5.6 3.2M2.8-1.6l-5.6 3.2"/></g>`).join('');
const bolt = (y = 0): string => `<path fill="#ffc93f" transform="translate(0 ${y})" d="m25.5 30-6 9h4.2l-1.7 7 7.5-10h-4.5l2.5-6Z"/>`;
const grey = '#c6d5ea', dark = '#a9bbd6';
const lines = (c: string) => `<g stroke="${c}" stroke-width="3" stroke-linecap="round" fill="none"><path d="M9 37h30M14 43h20"/></g>`;

const peekSun = sun('translate(9 -5) scale(.72)');
const peekMoon = (t: number): string => moon(t, 32.5, 12.5, 9.5);
/** How hard it rains or snows: light, moderate or heavy. */
export type Force = 1 | 2 | 3;
/** Rain and snow in light, moderate and heavy. More falls when it is heavier, from a higher, darker cloud that makes room for it. */
const FALLING: Record<string, (sky: string) => [string, string, string]> = {
  rain: () => [cloud(0, 0, 1, grey) + drops([[19.5, 36], [29.5, 38]]), cloud(0, 0, 1, grey) + drops([[15, 36], [24, 38], [33, 36]]), cloud(0, -6, 1, dark) + drops([[14, 30], [24, 30], [34, 30], [18.4, 39], [28.4, 39]])],
  showers: (sky) => [cloud(0, 1) + drops([[19.5, 37], [29.5, 39]]), cloud(0, 1) + drops([[15, 37], [24, 39], [33, 37]]), cloud(0, -1.5, 1, grey) + drops([[14, 34], [24, 34], [34, 34], [18.4, 41.5], [28.4, 41.5]])].map((x) => sky + x) as [string, string, string],
  snow: () => [cloud() + flakes([[18.5, 39], [29.5, 41]]), cloud() + flakes([[14, 39], [24, 42], [34, 39]]), cloud(0, -6, 1, grey) + flakes([[13.5, 33], [24, 33], [34.5, 33], [18.7, 41.5], [29.3, 41.5]])],
  mix: () => [cloud(0, 0, 1, grey) + drops([[19.5, 36]]) + flakes([[30, 40]]), cloud(0, 0, 1, grey) + drops([[12, 36], [28, 36]]) + flakes([[19.5, 40], [35.5, 40]]), cloud(0, -6, 1, dark) + drops([[14, 30], [34.5, 30], [24.5, 39]]) + flakes([[24, 33], [16, 42], [32.5, 42]])],
  storm: () => [cloud(0, 0, 1, grey) + bolt() + drops([[14.5, 36], [35, 38]]), cloud(0, 0, 1, dark) + bolt() + drops([[10.5, 36], [17.5, 38], [33, 38], [39, 36]]), cloud(0, -6, 1, '#8ea2c4') + bolt(-5) + drops([[10.5, 30], [17.5, 32], [33, 32], [39.5, 30], [13, 40], [35.5, 40]])],
};
/** By day, and at night when that looks different. The moon is drawn as it is at that time. */
const ART: Record<string, [string, ((t: number) => string)?]> = {
  clear: [S(sun()), (t) => S(moon(t))],
  few: [S(peekSun + cloud(0, 6)), (t) => S(peekMoon(t) + cloud(0, 6))],
  cloudy: [S(cloud(9, -2, .8, dark) + cloud(0, 6))],
  fog: [S(cloud(0, -3, 1, dark) + lines('#c6d5ea'))],
  wind: [S('<g fill="none" stroke="#c6d9f0" stroke-width="3.2" stroke-linecap="round"><path d="M6 19h22a5.5 5.5 0 1 0-5.3-7"/><path d="M6 27h30a5.5 5.5 0 1 1-5.3 7"/><path d="M6 35h13a4 4 0 1 1-3.8 5.3"/></g>')],
  hot: [S(sun().replaceAll('#ffc93f', '#ff9340'))],
};

const RAIN = /rain|drizzle/i, SNOW = /snow|flurr/i;
export const rainAndSnow = (words: string): boolean => RAIN.test(words) && SNOW.test(words);
/** The short wording can stop at "Patchy Fog" under a snow picture. Then the full description says whether rain is falling as well. */
export const fullerIcon = (icon: string, short: string, full: string): string =>
  !RAIN.test(short) && !SNOW.test(short) && rainAndSnow(full.replace(/\bNew [^.]*possible\./g, '')) ? icon.replace(/\/(day|night)\/snow(?=[,?/]|$)/, '/$1/rain_snow') : icon;

/** A chance smaller than this leaves the picture to the sky. */
export const LIKELY = 30;
/** A day that starts dry and turns wet comes as two pictures, like day/bkn/snow,70. This puts the wet one first, as its chance is the one shown. Thunder always wins. */
export function wetterIcon(icon: string): string {
  const m = /^(.*\/(?:day|night)\/)([^?/]+)\/([^?/]+)(.*)$/.exec(icon);
  if (!m) return icon;
  const [, start, one, two, rest] = m as unknown as string[], chance = (x: string): number => Number(/,(\d+)/.exec(x)?.[1] ?? 0), storm = (x: string): boolean => x.startsWith('tsra');
  const swap = chance(two!) >= LIKELY && !storm(one!) && (storm(two!) || chance(two!) > chance(one!));
  return swap ? `${start}${two}/${one}${rest}` : icon;
}

/** Reads the condition code out of a weather.gov icon address, e.g. .../day/tsra_sct,40/rain,60?size=medium */
export function condition(iconUrl: string, text = ''): keyof typeof ART {
  const code = /\/(?:day|night)\/([a-z_]+)/.exec(iconUrl)?.[1] ?? '';
  const t = text.toLowerCase();
  if (/tsra|tornado|hurricane|tropical/.test(code) || (!code && t.includes('thunder'))) return 'storm';
  if (/rain_snow|rain_sleet|snow_sleet|fzra|sleet|rain_fzra|snow_fzra/.test(code)) return 'mix';
  // The Weather Service sends its snow picture for rain and snow together, so only the words tell them apart.
  if (/^(?:rain|snow)|^$/.test(code) && rainAndSnow(t)) return 'mix';
  if (/snow|blizzard/.test(code) || (!code && t.includes('snow'))) return 'snow';
  if (code.startsWith('rain_showers')) return 'showers';
  if (code === 'rain' || (!code && /rain|drizzle/.test(t))) return 'rain';
  if (/fog|haze|smoke|dust/.test(code) || (!code && /fog|haze|smoke/.test(t))) return 'fog';
  if (code.startsWith('wind_bkn') || code.startsWith('wind_ovc')) return 'wind';
  if (code === 'hot') return 'hot';
  if (/ovc|bkn/.test(code) || (!code && /^(cloudy|overcast|mostly cloudy)/.test(t))) return 'cloudy';
  if (/few|sct/.test(code) || (!code && t.includes('part'))) return 'few';
  return 'clear';
}
export const isWet = (iconUrl: string, text = ''): boolean => ['rain', 'showers', 'storm', 'snow', 'mix'].includes(condition(iconUrl, text));
export const WIND = ART['wind']![0];
/** What the words say about how hard it falls, or null when they do not say. */
export function wordForce(text: string): Force | null {
  const wet = text.split(/ then /i).filter((x) => /rain|snow|shower|storm|sleet|drizzle|flurr|freezing|blizzard|wintry/i.test(x));
  if (wet.some((x) => /heavy|blizzard/i.test(x))) return 3;
  return wet.length && wet.every((x) => /light|drizzle|flurr/i.test(x)) ? 1 : null;
}
export function weatherIcon(iconUrl: string, day: boolean, text = '', t = Date.now(), force: Force = wordForce(text) ?? 2): string {
  const kind = condition(iconUrl, text), falling = FALLING[kind];
  if (falling) return S(falling(day ? peekSun : peekMoon(t))[force - 1]!);
  const a = ART[kind]!;
  return day || !a[1] ? a[0] : a[1](t);
}

const L = (d: string) => S(`<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</g>`, '0 0 24 24');
export const UI = {
  today: L('<circle cx="12" cy="12" r="4.2"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>'),
  daily: L('<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
  hourly: L('<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.3 2"/>'),
  radar: L('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.8"/><path d="M12 12 18 6"/>'),
  breeze: L('<path d="M3 9h10.5a2.8 2.8 0 1 0-2.7-3.6M3 13h15a2.8 2.8 0 1 1-2.7 3.6M3 17h7a2 2 0 1 1-1.9 2.6"/>'),
  air: L('<path d="M12 3v7.5M12 10.5 9.3 13M12 10.5l2.7 2.5M8.4 6.6C5.6 7.6 3 12.6 3 17c0 1.9 1 2.8 2.5 2.8 2.2 0 3.8-1.1 3.8-3.4V7.8c0-.9-.2-1.4-.9-1.2zM15.6 6.6c2.8 1 5.4 6 5.4 10.4 0 1.9-1 2.8-2.5 2.8-2.2 0-3.8-1.1-3.8-3.4V7.8c0-.9.2-1.4.9-1.2z"/>'),
  history: L('<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5M12 8v4.3l3 1.8"/>'),
  play: S('<path fill="currentColor" d="M8 5.2v13.6a1 1 0 0 0 1.5.9l11-6.8a1 1 0 0 0 0-1.8l-11-6.8A1 1 0 0 0 8 5.2Z"/>', '0 0 24 24'),
  pause: S('<path fill="currentColor" d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>', '0 0 24 24'),
  pin: L('<path d="M12 21s7-6.1 7-11.3A7 7 0 0 0 5 9.7C5 14.9 12 21 12 21Z"/><circle cx="12" cy="9.8" r="2.4"/>'),
  layers: L('<path d="m12 4 9 5-9 5-9-5 9-5ZM4 13.5l8 4.5 8-4.5"/>'),
  cloud: L('<path d="M7 18.5a4 4 0 0 1-.4-8A5.8 5.8 0 0 1 17.8 10a4.3 4.3 0 0 1-.3 8.5H7Z"/>'),
  temp: L('<path d="M10 14.3V5.5a2 2 0 0 1 4 0v8.8a4 4 0 1 1-4 0ZM12 9v8"/>'),
  target: L('<circle cx="12" cy="12" r="6"/><path d="M12 2.5V6M12 18v3.5M2.5 12H6M18 12h3.5"/>'),
  warn: L('<path d="M12 4 2.8 19.5h18.4L12 4ZM12 10v4.5M12 17.2v.1"/>'),
  down: L('<path d="m6 9 6 6 6-6"/>'),
  right: L('<path d="m9 6 6 6-6 6"/>'),
  close: L('<path d="M6 6l12 12M18 6 6 18"/>'),
  info: L('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.8v.1"/>'),
  star: L('<path d="m12 3.8 2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8L12 3.8Z"/>'),
  trash: L('<path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.5 11v5M13.5 11v5"/>'),
  grip: L('<path d="M5 9h14M5 15h14"/>'),
  search: L('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  share: L('<path d="M12 15V3.5M8 7l4-3.5L16 7M7 11H5.5v9.5h13V11H17"/>'),
  out: L('<path d="M14 4h6v6M20 4l-9 9M18 14v5.5H4.5V6H10"/>'),
};
