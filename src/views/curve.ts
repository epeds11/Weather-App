import { falls, type Amount, type Fall } from '../amounts';
import { tempStops } from '../colors';
import { clamp, h, svg } from '../dom';
import { COMPASS, type Hourly } from '../nws';
import { HOUR, dayKey, hourLabel, hourOf, weekday } from '../time';
import { gustIn, topSpeed, type Gust } from '../wind';
import { deg } from './common';

const W = 340, TOP = 26, BASE = 104, LEFT = 14, RIGHT = 14;
/** A dark edge around a number keeps it readable where a line runs behind it. */
const HALO = 'stroke="#14233c" stroke-width="4" stroke-linejoin="round" paint-order="stroke"';
/** 48 hours, with both ends. */
const HOURS = 49;
const WIND_LINE = '#5fd0d8', GUST_LINE = '#ffc56b';

type Point = [number, number];
const across = (n: number) => (i: number): number => LEFT + (i / (n - 1)) * (W - LEFT - RIGHT);
/** A line that is smooth between hours without ever rising above or dipping below them. */
const smooth = (pts: Point[]): string => pts.map(([a, b], i) => {
  if (!i) return `M${a.toFixed(1)} ${b.toFixed(1)}`;
  const [c, d] = pts[i - 1]!, m = (a + c) / 2;
  return `C${m.toFixed(1)} ${d.toFixed(1)} ${m.toFixed(1)} ${b.toFixed(1)} ${a.toFixed(1)} ${b.toFixed(1)}`;
}).join('');
/** The hours along the bottom: noon and midnight, with each new day marked by a faint line and its name. */
const times = (list: Hourly[], tz: string): string => {
  const x = across(list.length), size = 'font-size="11.5"';
  return `<text x="${LEFT + 2}" y="${BASE + 22}" text-anchor="middle" ${size} fill="#a9b9d3">Now</text>` + list.map((p, i) => {
    const at = hourOf(p.t, tz), a = x(i);
    if (!i || (at !== 0 && at !== 12)) return '';
    const room = a > LEFT + 34 && a < W - 26;
    return at === 12 ? (room ? `<text x="${a.toFixed(1)}" y="${BASE + 22}" text-anchor="middle" ${size} fill="#a9b9d3">${hourLabel(p.t, tz)}</text>` : '')
      : `<path d="M${a.toFixed(1)} ${TOP - 8}V${BASE + 6}" stroke="#fff" stroke-opacity=".16"/>${room ? `<text x="${a.toFixed(1)}" y="${BASE + 22}" text-anchor="middle" ${size} font-weight="700" fill="#dfe8f5">${weekday(p.t, tz)}</text>` : ''}`;
  }).join('');
};

interface Chart { art: HTMLElement; tall: number; about: string; words: (i: number) => string; /** A stretch of time to name instead of the hour. */ when?: (i: number) => string; /** Left and right edges to light up, in place of a line at the hour. */ band?: (i: number) => [number, number] | null }
type Kind = 'temp' | 'wind' | 'rain' | 'snow';
let kind: Kind = 'temp';
/** Hourly always opens on temperature. */
export function startOnTemp(): void { kind = 'temp'; }

/** One card for the next 48 hours, switching between temperature, wind, rain and snow. Slide a finger along it to read an hour.
 * Snow is left out where and when it never falls, unless some is on the way. */
export function hourCurve(hours: Hourly[], gusts: Gust[], amounts: Amount[] | undefined, tz: string, snowSeason = true): HTMLElement | null {
  const list = hours.slice(0, HOURS), n = list.length;
  if (n < 8) return null;
  const snowy = snowSeason || list.some((p) => WORDS.snow.test(p.text)) || total(falls(amounts ?? [], list[0]!.t, list[n - 1]!.end), 'snow') >= 0.05;
  const charts: Record<Kind, Chart> = { temp: tempChart(list, tz), wind: windChart(list, gusts, tz), rain: fallChart(list, amounts, tz, 'rain'), snow: fallChart(list, amounts, tz, 'snow') };
  if (!snowy && kind === 'snow') kind = 'temp';
  const mark = h('i', { cls: 'curve-mark' }), read = h('p', { cls: 'curve-read' });
  const box = h('div', { cls: 'curve-box' });
  let hour = 0;
  const show = (i: number): void => {
    hour = i;
    const t = list[i]!.t, day = dayKey(t, tz) === dayKey(list[0]!.t, tz) ? '' : `${weekday(t, tz)} `;
    const band = charts[kind].band, edges = band?.(i);
    mark.className = band ? 'curve-mark band' : 'curve-mark';
    mark.hidden = !!band && !edges;
    mark.style.left = `${((edges ? edges[0] : across(n)(i)) / W) * 100}%`;
    mark.style.width = edges ? `${((edges[1] - edges[0]) / W) * 100}%` : '';
    read.replaceChildren(h('b', null, charts[kind].when?.(i) ?? (i ? day + hourLabel(t, tz) : 'Now')), `  ${charts[kind].words(i)}`);
  };
  const slide = (e: PointerEvent): void => {
    const r = box.getBoundingClientRect();
    const at = (((e.clientX - r.left) / r.width) * W - LEFT) / (W - LEFT - RIGHT);
    show(clamp(Math.round(at * (n - 1)), 0, n - 1));
  };
  box.onpointerdown = slide;
  box.onpointermove = (e) => { if (e.buttons || e.pointerType === 'mouse') slide(e); };
  const pick = (k: Kind, tapped = false): void => {
    kind = k;
    const c = charts[k];
    c.art.classList.toggle('draw', tapped);
    mark.style.height = `${(BASE / c.tall) * 100}%`;
    box.replaceChildren(c.art, mark);
    el.setAttribute('aria-label', c.about);
    for (const b of buttons) { const on = b.dataset.kind === k; b.className = on ? 'on' : ''; b.setAttribute('aria-pressed', String(on)); }
    show(hour); // the hour being read stays put
  };
  const buttons = ([['temp', 'Temp'], ['wind', 'Wind'], ['rain', 'Rain'], ['snow', 'Snow']] as const).filter(([k]) => snowy || k !== 'snow').map(([k, name]) => h('button', { 'data-kind': k, onclick: () => pick(k, true) }, name));
  const el = h('section', { cls: 'card' }, h('div', { cls: 'curve-head' }, h('h2', null, h('span', null, 'Next '), '48 hours'), h('div', { cls: 'seg small', role: 'group', 'aria-label': 'Show' }, buttons)), read, box);
  pick(kind);
  return el;
}

/** Temperature as a line, with the chance of rain or snow below when there is any. */
function tempChart(list: Hourly[], tz: string): Chart {
  const temps = list.map((p) => Math.round(p.temp));
  const lo = Math.min(...temps), hi = Math.max(...temps), span = Math.max(8, hi - lo);
  const mid = (hi + lo) / 2, x = across(list.length);
  const y = (v: number): number => (TOP + BASE - 12) / 2 - ((v - mid) / span) * (BASE - 12 - TOP);
  const pts = temps.map((v, i): [number, number] => [x(i), y(v)]);
  const line = smooth(pts);
  const wet = list.some((p) => p.pop >= 10);
  const tall = wet ? 188 : 132;
  const stops = tempStops(lo, hi).map(([at, c]) => `<stop offset="${at.toFixed(3)}" stop-color="${c}"/>`).join('');
  const best = temps.indexOf(hi), worst = temps.indexOf(lo);
  const high = (p: Hourly): number => Math.max(1, p.pop * 0.21);
  const wide = list.length > 30 ? 4.5 : 8;
  const bars = wet ? list.map((p, i) => `<rect x="${(x(i) - wide / 2).toFixed(1)}" y="${(168 - high(p)).toFixed(1)}" width="${wide}" height="${high(p).toFixed(1)}" rx="2" fill="${p.pop >= 5 ? '#4db5ff' : '#2a3b5a'}"/>`).join('') : '';
  const peak = list.reduce((a, p, i) => (p.pop > list[a]!.pop ? i : a), 0);
  const label = (i: number, up: boolean): string => `<text x="${(i ? clamp(x(i), 18, W - 18) : LEFT + 7).toFixed(1)}" y="${(y(temps[i]!) + (up ? -9 : 18)).toFixed(1)}" text-anchor="${i ? 'middle' : 'start'}" font-size="14" font-weight="700" ${HALO} fill="#fff">${temps[i]!}°</text><circle cx="${x(i).toFixed(1)}" cy="${y(temps[i]!).toFixed(1)}" r="3.6" fill="#fff"/>`;
  const art = svg(`<svg viewBox="0 0 ${W} ${tall}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="cv" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${y(lo).toFixed(1)}" y2="${(y(hi) - 0.01).toFixed(2)}">${stops}</linearGradient><linearGradient id="cf" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".34"/><stop offset="${(BASE / tall).toFixed(2)}" stop-color="#fff" stop-opacity="0"/></linearGradient><mask id="cm"><rect width="${W}" height="${tall}" fill="url(#cf)"/></mask></defs>`
    + `<path d="${line}L${x(list.length - 1).toFixed(1)} ${BASE}L${LEFT} ${BASE}Z" fill="url(#cv)" mask="url(#cm)"/><path d="${line}" fill="none" stroke="url(#cv)" stroke-width="3" stroke-linecap="round"/>`
    + label(best, true) + (lo === hi ? '' : label(worst, false))
    + times(list, tz)
    + bars + (wet ? `<text x="${clamp(x(peak), 18, W - 18).toFixed(1)}" y="${(164 - high(list[peak]!)).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#a5d8ff">${Math.round(list[peak]!.pop)}%</text><text x="${LEFT - 4}" y="184" font-size="11" fill="#a9b9d3">Chance of rain or snow</text>` : '')
    + '</svg>', 'curve');
  return { art, tall, about: `Temperature over the next 48 hours, from a low of ${lo}° to a high of ${hi}°`, words: (i) => {
    const p = list[i]!;
    return `${deg(p.temp)}, ${p.text}${p.pop >= 5 ? `, ${p.pop}%` : ''}`;
  } };
}

/** The steady wind as a filled line, gusts as a dotted one above it, and arrows showing which way it blows. */
function windChart(list: Hourly[], gusts: Gust[], tz: string): Chart {
  const speeds = list.map((p) => topSpeed(p.wind));
  // A gust forecast below the steady wind is no gust at all.
  const puffs = list.map((p, i) => Math.max(speeds[i]!, gustIn(gusts, p.t, p.end)));
  const gusty = puffs.some((g, i) => g > speeds[i]!);
  const x = across(list.length), most = Math.max(15, ...puffs), y = (v: number): number => BASE - (v / most) * (BASE - TOP);
  const line = smooth(speeds.map((v, i) => [x(i), y(v)])), over = smooth(puffs.map((v, i) => [x(i), y(v)]));
  const tall = gusty ? 176 : 156;
  // Mark the middle of the windiest stretch, where its number has room below the line.
  const top = Math.max(...speeds), first = speeds.indexOf(top), after = speeds.findIndex((v, i) => i > first && v < top);
  const best = Math.floor((first + (after < 0 ? list.length : after)) / 2), peak = puffs.indexOf(Math.max(...puffs));
  // At the first hour the number moves aside, clear of the marker line.
  const dot = (i: number, v: number, up: boolean, fill: string): string => `<text x="${(i ? clamp(x(i), 14, W - 14) : LEFT + 7).toFixed(1)}" y="${(y(v) + (up ? -9 : 18)).toFixed(1)}" text-anchor="${i ? 'middle' : 'start'}" font-size="14" font-weight="700" ${HALO} fill="${fill}">${v}</text><circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.6" fill="${fill}"/>`;
  const arrows = list.map((p, i) => {
    const from = COMPASS.indexOf(p.dir);
    return i % 4 || from < 0 || !speeds[i] ? '' : `<path transform="translate(${x(i).toFixed(1)} ${BASE + 39}) rotate(${from * 22.5 + 180})" d="M0 6V-5M-3.6-1.4 0-5.4 3.6-1.4" fill="none" stroke="#c6d9f0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  // The steady wind's number goes below its line unless that would run into the hours.
  const low = y(speeds[best]!) + 20 > BASE;
  const art = svg(`<svg viewBox="0 0 ${W} ${tall}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="wf" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${WIND_LINE}" stop-opacity=".36"/><stop offset="1" stop-color="${WIND_LINE}" stop-opacity=".04"/></linearGradient></defs>`
    + `<path d="M${LEFT} ${BASE}H${W - RIGHT}" stroke="#2a3b5a"/><path d="${line}L${x(list.length - 1).toFixed(1)} ${BASE}L${LEFT} ${BASE}Z" fill="url(#wf)"/>`
    + (gusty ? `<path d="${over}" fill="none" stroke="${GUST_LINE}" stroke-width="2" stroke-dasharray="1 5" stroke-linecap="round"/>` : '')
    + `<path d="${line}" fill="none" stroke="${WIND_LINE}" stroke-width="3" stroke-linecap="round"/>`
    + (gusty ? dot(peak, puffs[peak]!, true, GUST_LINE) : '') + (gusty && low && Math.abs(best - peak) < 3 ? '' : dot(best, speeds[best]!, !gusty || low, '#fff'))
    + times(list, tz) + arrows
    + (gusty ? `<g font-size="11.5" fill="#a9b9d3"><path d="M10 168h16" stroke="${WIND_LINE}" stroke-width="3" stroke-linecap="round"/><text x="32" y="172">Wind, mph</text><path d="M104 168h16" stroke="${GUST_LINE}" stroke-width="2" stroke-dasharray="1 5" stroke-linecap="round"/><text x="126" y="172">Gusts</text></g>` : '')
    + '</svg>', 'curve');
  return { art, tall, about: `Wind over the next 48 hours, up to ${speeds[best]!} miles per hour${gusty ? `, with gusts to ${puffs[peak]!}` : ''}`, words: (i) => {
    const p = list[i]!, v = speeds[i]!, g = puffs[i]!;
    return `${v ? `${p.dir} ${v} mph`.trim() : 'Calm'}${g >= v + 5 ? `, gusts to ${g}` : ''}`;
  } };
}

const RAIN_BAR = '#4db5ff', SNOW_BAR = '#dfe6ff', ICE_BAR = '#ff9ecb';
const WORDS = { snow: /snow|flurr/i, rain: /rain|drizzle|storm|(?<!snow )shower/i };
/** The least worth showing, in inches. */
const LEAST = { rain: 0.002, snow: 0.05, ice: 0.005 };
type Wet = keyof typeof LEAST;
const total = (f: Fall[], k: Wet): number => f.reduce((a, x) => a + x[k], 0);
const inches = (v: number, places: number): string => (v < 0.5 / 10 ** places ? `under ${(1 / 10 ** places).toFixed(places)}` : v.toFixed(places));
const said = (x: Record<Wet, number>, k: Wet): string => (x[k] < LEAST[k] ? '' : k === 'snow' ? `Snow ${inches(x.snow, 1)} in` : k === 'ice' ? `Ice ${inches(x.ice, 2)} in` : `Rain ${inches(x.rain, 2)} in`);

/** How much is expected in each 6-hour block: snow by itself, or rain along with any ice it leaves by freezing. */
function fallChart(list: Hourly[], amounts: Amount[] | undefined, tz: string, what: 'rain' | 'snow'): Chart {
  const from = list[0]!.t, to = list[list.length - 1]!.end, snow = what === 'snow';
  const mine: Wet[] = snow ? ['snow'] : ['ice', 'rain'], other = snow ? 'rain' : 'snow';
  const parts = (v: Record<Wet, number>): string[] => mine.map((k) => said(v, k)).filter(Boolean);
  const all = falls(amounts ?? [], from, to);
  const x = (t: number): number => Math.min(W - RIGHT, LEFT + ((t - from) / HOUR / (list.length - 1)) * (W - LEFT - RIGHT));
  const sum = { rain: total(all, 'rain'), snow: total(all, 'snow'), ice: total(all, 'ice') };
  const any = parts(sum).length > 0;
  const most = Math.max(snow ? 1 : 0.12, ...all.map((f) => mine.reduce((a, k) => a + f[k], 0))), k = (BASE - TOP - 14) / most;
  const bars = !any ? '' : all.map((f) => {
    const a = x(f.from) + 1.5, wide = x(f.to) - 1.5 - a;
    if (wide < 3 || !parts(f).length) return '';
    let y = BASE;
    const bar = (kind: Wet, fill: string): string => { if (!mine.includes(kind) || f[kind] < LEAST[kind]) return ''; const tall = Math.max(2, f[kind] * k); y -= tall; return `<rect x="${a.toFixed(1)}" y="${y.toFixed(1)}" width="${wide.toFixed(1)}" height="${tall.toFixed(1)}" rx="3" fill="${fill}"/>`; };
    const drawn = bar('rain', RAIN_BAR) + bar('ice', ICE_BAR) + bar('snow', SNOW_BAR);
    const label = snow ? f.snow.toFixed(1) : f.rain >= 0.005 ? f.rain.toFixed(2).replace(/^0/, '') : '';
    return drawn + (wide < 20 ? '' : `<text x="${clamp((a * 2 + wide) / 2, 16, W - 16).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${snow ? SNOW_BAR : '#a5d8ff'}">${label}</text>`);
  }).join('');
  const key = [['rain', RAIN_BAR], ['snow', SNOW_BAR], ['ice', ICE_BAR]].filter(([kind]) => mine.includes(kind as Wet) && said(sum, kind as Wet)).map(([kind, fill]) => [`Total ${said(sum, kind as Wet).toLowerCase()}`, fill!]);
  const tall = any ? 156 : 132;
  // The chance is for rain and snow together, so it counts here only when the words mention this one.
  const slim = list.some((p) => p.pop >= 15 && WORDS[what].test(p.text));
  const none = !amounts?.length ? 'Amounts are not available right now' : said(sum, other) && !slim ? `${snow ? 'Rain' : 'Snow'} is expected, but no ${what}` : `${slim ? 'Little or no' : 'No'} ${what} expected`;
  const art = svg(`<svg viewBox="0 0 ${W} ${tall}" xmlns="http://www.w3.org/2000/svg"><path d="M${LEFT} ${BASE}H${W - RIGHT}" stroke="#2a3b5a"/>${times(list, tz)}${bars}`
    + (any ? key.map(([name, fill], i) => `<rect x="${10 + i * 130}" y="143" width="10" height="10" rx="2.5" fill="${fill}"/><text x="${26 + i * 130}" y="152" font-size="11.5" fill="#a9b9d3">${name}</text>`).join('')
      : `<text x="${W / 2}" y="68" text-anchor="middle" font-size="14" fill="#a9b9d3" stroke="#121f36" stroke-width="8" paint-order="stroke">${none}</text>`)
    + '</svg>', 'curve');
  const block = (i: number): Fall | undefined => all.find((f) => list[i]!.t < f.to && list[i]!.end > f.from);
  return { art, tall, about: `${snow ? 'Snow' : 'Rain'} over the next 48 hours: ${parts(sum).join(', ') || 'none expected'}`,
    when: (i) => {
      const f = block(i), t = list[i]!.t;
      const day = (v: number): string => (dayKey(v, tz) === dayKey(from, tz) ? '' : `${weekday(v, tz)} `);
      return f ? `${f.from === from ? 'Now' : day(f.from) + hourLabel(f.from, tz)} to ${hourLabel(f.to, tz)}` : i ? day(t) + hourLabel(t, tz) : 'Now';
    },
    words: (i) => {
      const f = block(i), here = list.filter((p) => (f ? p.t < f.to && p.end > f.from : p === list[i])), pop = Math.max(0, ...here.map((p) => p.pop));
      const got = f ? parts(f).join(', ') : '';
      if (got) return `${got}${pop >= 5 ? `, ${pop}%` : ''}`;
      if (f && said(f, other)) return snow ? 'Rain, not snow' : 'Snow, not rain';
      return here.some((p) => p.pop >= 15 && WORDS[what].test(p.text)) ? `Little or none, ${pop}%` : 'None expected';
    },
    band: (i) => { const f = any ? block(i) : undefined; return f ? [x(f.from), x(f.to)] : null; } };
}
