const S = (body: string, box = '0 0 48 48'): string => `<svg viewBox="${box}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;

// Weather art. All original, drawn from simple shapes.
const cloud = (x = 0, y = 0, k = 1, fill = '#dfe9f7') =>
  `<path transform="translate(${x} ${y}) scale(${k})" fill="${fill}" d="M13 34a8 8 0 0 1-.6-16A11 11 0 0 1 33.500 15.500 9.300 9.300 0 0 1 34.500 34Z"/>`;
const rays = Array.from({ length: 8 }, (_, i) => `<path d="M24 5.500v4.500" transform="rotate(${i * 45} 24 24)"/>`).join('');
const sun = (t = '') => `<g transform="${t}"><circle cx="24" cy="24" r="9.500" fill="#ffc93f"/><g stroke="#ffc93f" stroke-width="3" stroke-linecap="round">${rays}</g></g>`;
const moon = (t = '') => `<path transform="${t}" fill="#f4e3a6" d="M31.500 29.800A13 13 0 0 1 19.300 11.200a13.500 13.500 0 1 0 17.400 16.700 13 13 0 0 1-5.200 1.900Z"/>`;
const drops = (xs: number[], c = '#4db5ff', y = 36) => `<g stroke="${c}" stroke-width="3" stroke-linecap="round">${xs.map((x, i) => `<path d="M${x} ${y + (i % 2) * 2}l-1.600 5"/>`).join('')}</g>`;
const flakes = (xs: number[], y = 39) => xs.map((x, i) => `<g transform="translate(${x} ${y + (i % 2) * 3})" stroke="#e8f4ff" stroke-width="1.700" stroke-linecap="round"><path d="M0-3.200v6.400M-2.800-1.600l5.600 3.200M2.800-1.600l-5.600 3.200"/></g>`).join('');
const bolt = '<path fill="#ffc93f" d="m25.500 30-6 9h4.200l-1.700 7 7.500-10h-4.500l2.500-6Z"/>';
const dark = '#a9bbd6';
const lines = (c: string) => `<g stroke="${c}" stroke-width="3" stroke-linecap="round" fill="none"><path d="M9 37h30M14 43h20"/></g>`;

const peekSun = sun('translate(9 -5) scale(.72)');
const peekMoon = moon('translate(12 -3) scale(.66)');
const ART: Record<string, [string, string]> = {
  clear: [S(sun()), S(moon())],
  few: [S(peekSun + cloud(0, 6)), S(peekMoon + cloud(0, 6))],
  cloudy: [S(cloud(9, -2, .8, dark) + cloud(0, 6)), ''],
  rain: [S(cloud(0, 0, 1, '#c6d5ea') + drops([15, 24, 33])), ''],
  showers: [S(peekSun + cloud(0, 1) + drops([17, 27])), S(peekMoon + cloud(0, 1) + drops([17, 27]))],
  storm: [S(cloud(0, 0, 1, dark) + bolt + drops([13, 36])), ''],
  snow: [S(cloud(0, 0) + flakes([14, 24, 34])), ''],
  mix: [S(cloud(0, 0, 1, '#c6d5ea') + drops([15, 32]) + flakes([24])), ''],
  fog: [S(cloud(0, -3, 1, dark) + lines('#c6d5ea')), ''],
  wind: [S('<g fill="none" stroke="#c6d9f0" stroke-width="3.200" stroke-linecap="round"><path d="M6 19h22a5.500 5.500 0 1 0-5.300-7"/><path d="M6 27h30a5.500 5.500 0 1 1-5.300 7"/><path d="M6 35h13a4 4 0 1 1-3.800 5.300"/></g>'), ''],
  hot: [S(sun().replaceAll('#ffc93f', '#ff9340')), ''],
};

/** Reads the condition code out of a weather.gov icon address, e.g. .../day/tsra_sct,40/rain,60?size=medium */
export function condition(iconUrl: string, text = ''): keyof typeof ART {
  const code = /\/(?:day|night)\/([a-z_]+)/.exec(iconUrl)?.[1] ?? '';
  const t = text.toLowerCase();
  if (/tsra|tornado|hurricane|tropical/.test(code) || (!code && t.includes('thunder'))) return 'storm';
  if (/rain_snow|rain_sleet|snow_sleet|fzra|sleet|rain_fzra|snow_fzra/.test(code)) return 'mix';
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
export function weatherIcon(iconUrl: string, day: boolean, text = ''): string {
  const a = ART[condition(iconUrl, text)]!;
  return day ? a[0] : a[1] || a[0];
}

const L = (d: string) => S(`<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</g>`, '0 0 24 24');
export const UI = {
  today: L('<circle cx="12" cy="12" r="4.200"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M5.600 18.400 7 17M17 7l1.400-1.400"/>'),
  daily: L('<rect x="3.500" y="5" width="17" height="15.500" rx="3"/><path d="M3.500 10h17M8 3v4M16 3v4"/>'),
  hourly: L('<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3.300 2"/>'),
  radar: L('<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="3.800"/><path d="M12 12 18 6"/>'),
  air: L('<path d="M3 9h10.500a2.800 2.800 0 1 0-2.700-3.600M3 13h15a2.800 2.800 0 1 1-2.700 3.600M3 17h7a2 2 0 1 1-1.900 2.600"/>'),
  history: L('<path d="M4 12a8 8 0 1 0 2.500-5.800L4 8.500M4 4v4.500h4.500M12 8v4.300l3 1.800"/>'),
  play: S('<path fill="currentColor" d="M8 5.200v13.600a1 1 0 0 0 1.500.9l11-6.800a1 1 0 0 0 0-1.800l-11-6.800A1 1 0 0 0 8 5.200Z"/>', '0 0 24 24'),
  pause: S('<path fill="currentColor" d="M7 5h3.500v14H7zM13.500 5H17v14h-3.500z"/>', '0 0 24 24'),
  pin: L('<path d="M12 21s7-6.100 7-11.300A7 7 0 0 0 5 9.700C5 14.900 12 21 12 21Z"/><circle cx="12" cy="9.800" r="2.400"/>'),
  layers: L('<path d="m12 4 9 5-9 5-9-5 9-5ZM4 13.5l8 4.500 8-4.500"/>'),
  cloud: L('<path d="M7 18.500a4 4 0 0 1-.4-8A5.800 5.800 0 0 1 17.800 10a4.300 4.300 0 0 1-.3 8.500H7Z"/>'),
  temp: L('<path d="M10 14.300V5.500a2 2 0 0 1 4 0v8.800a4 4 0 1 1-4 0ZM12 9v8"/>'),
  target: L('<circle cx="12" cy="12" r="6"/><path d="M12 2.500V6M12 18v3.500M2.500 12H6M18 12h3.500"/>'),
  warn: L('<path d="M12 4 2.800 19.500h18.400L12 4ZM12 10v4.500M12 17.200v.1"/>'),
  down: L('<path d="m6 9 6 6 6-6"/>'),
  right: L('<path d="m9 6 6 6-6 6"/>'),
  close: L('<path d="M6 6l12 12M18 6 6 18"/>'),
  info: L('<circle cx="12" cy="12" r="8.500"/><path d="M12 11v5M12 7.800v.1"/>'),
  star: L('<path d="m12 3.800 2.500 5.200 5.700.8-4.100 4 1 5.700-5.100-2.700-5.100 2.700 1-5.700-4.100-4 5.700-.8L12 3.800Z"/>'),
  trash: L('<path d="M5 7h14M10 7V4.500h4V7M7 7l.8 12.500h8.400L17 7M10.500 11v5M13.500 11v5"/>'),
  grip: L('<path d="M5 9h14M5 15h14"/>'),
  search: L('<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4.500 4.500"/>'),
  share: L('<path d="M12 15V3.500M8 7l4-3.500L16 7M7 11H5.500v9.500h13V11H17"/>'),
  out: L('<path d="M14 4h6v6M20 4l-9 9M18 14v5.500H4.500V6H10"/>'),
};
