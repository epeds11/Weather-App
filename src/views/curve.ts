import { tempStops } from '../colors';
import { clamp, h, svg } from '../dom';
import { COMPASS, type Hourly } from '../nws';
import { hourLabel } from '../time';
import { gustIn, topSpeed, type Gust } from '../wind';
import { card, deg } from './common';

const W = 340, TOP = 26, BASE = 104, LEFT = 14, RIGHT = 14;
const WIND_LINE = '#5fd0d8', GUST_LINE = '#ffc56b';

type Point = [number, number];
const across = (n: number) => (i: number): number => LEFT + (i / (n - 1)) * (W - LEFT - RIGHT);
/** A line that is smooth between hours without ever rising above or dipping below them. */
const smooth = (pts: Point[]): string => pts.map(([a, b], i) => {
  if (!i) return `M${a.toFixed(1)} ${b.toFixed(1)}`;
  const [c, d] = pts[i - 1]!, m = (a + c) / 2;
  return `C${m.toFixed(1)} ${d.toFixed(1)} ${m.toFixed(1)} ${b.toFixed(1)} ${a.toFixed(1)} ${b.toFixed(1)}`;
}).join('');
const times = (list: Hourly[], tz: string): string => list.map((p, i) => (i % 6 === 0 ? `<text x="${clamp(across(list.length)(i), 16, W - 18).toFixed(1)}" y="${BASE + 22}" text-anchor="middle" font-size="11.5" fill="#a9b9d3">${i ? hourLabel(p.t, tz) : 'Now'}</text>` : '')).join('');

/** A card with a drawing to slide a finger along, and a line of text above it for the hour being touched. */
function scrub(title: string, art: HTMLElement, tall: number, n: number, words: (i: number) => [string, string]): HTMLElement {
  const mark = h('i', { cls: 'curve-mark', style: `height:${(BASE / tall) * 100}%` });
  const read = h('p', { cls: 'curve-read' });
  const show = (i: number): void => {
    const [when, what] = words(i);
    mark.style.left = `${(across(n)(i) / W) * 100}%`;
    read.replaceChildren(h('b', null, when), `  ${what}`);
  };
  const slide = (e: PointerEvent): void => {
    const r = box.getBoundingClientRect();
    const at = (((e.clientX - r.left) / r.width) * W - LEFT) / (W - LEFT - RIGHT);
    show(clamp(Math.round(at * (n - 1)), 0, n - 1));
  };
  const box = h('div', { cls: 'curve-box', onpointerdown: slide, onpointermove: (e: PointerEvent) => { if (e.buttons || e.pointerType === 'mouse') slide(e); } }, art, mark);
  show(0);
  return card(title, read, box);
}

/** The next 24 hours as a temperature line, with the chance of rain or snow below when there is any. Slide a finger along it to read an hour. */
export function dayCurve(hours: Hourly[], tz: string): HTMLElement | null {
  const list = hours.slice(0, 25);
  if (list.length < 8) return null;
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
  const high = (p: Hourly): number => Math.max(1, p.pop * 0.26);
  const bars = wet ? list.map((p, i) => `<rect x="${(x(i) - 4).toFixed(1)}" y="${(168 - high(p)).toFixed(1)}" width="8" height="${high(p).toFixed(1)}" rx="2" fill="${p.pop >= 5 ? '#4db5ff' : '#2a3b5a'}"/>`).join('') : '';
  const peak = list.reduce((a, p, i) => (p.pop > list[a]!.pop ? i : a), 0);
  const label = (i: number, up: boolean): string => `<text x="${(i ? clamp(x(i), 18, W - 18) : LEFT + 7).toFixed(1)}" y="${(y(temps[i]!) + (up ? -9 : 18)).toFixed(1)}" text-anchor="${i ? 'middle' : 'start'}" font-size="14" font-weight="700" fill="#fff">${temps[i]!}°</text><circle cx="${x(i).toFixed(1)}" cy="${y(temps[i]!).toFixed(1)}" r="3.6" fill="#fff"/>`;
  const art = svg(`<svg viewBox="0 0 ${W} ${tall}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="cv" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${y(lo).toFixed(1)}" y2="${(y(hi) - 0.01).toFixed(2)}">${stops}</linearGradient><linearGradient id="cf" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".34"/><stop offset="${(BASE / tall).toFixed(2)}" stop-color="#fff" stop-opacity="0"/></linearGradient><mask id="cm"><rect width="${W}" height="${tall}" fill="url(#cf)"/></mask></defs>`
    + `<path d="${line}L${x(list.length - 1).toFixed(1)} ${BASE}L${LEFT} ${BASE}Z" fill="url(#cv)" mask="url(#cm)"/><path d="${line}" fill="none" stroke="url(#cv)" stroke-width="3" stroke-linecap="round"/>`
    + label(best, true) + (lo === hi ? '' : label(worst, false))
    + times(list, tz)
    + bars + (wet ? `<text x="${clamp(x(peak), 18, W - 18).toFixed(1)}" y="${(164 - high(list[peak]!)).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#a5d8ff">${Math.round(list[peak]!.pop)}%</text><text x="${LEFT - 4}" y="184" font-size="11" fill="#a9b9d3">Chance of rain or snow</text>` : '')
    + '</svg>', 'curve');
  const c = scrub('Next 24 hours', art, tall, list.length, (i) => {
    const p = list[i]!;
    return [i ? hourLabel(p.t, tz) : 'Now', `${deg(p.temp)}, ${p.text}${p.pop >= 5 ? `, ${p.pop}%` : ''}`];
  });
  c.setAttribute('aria-label', `Temperature over the next 24 hours, from a low of ${lo}° to a high of ${hi}°`);
  return c;
}

/** The next 24 hours of wind: the steady speed as a filled line, gusts as a dashed one above it, and arrows showing which way it blows. */
export function windCurve(hours: Hourly[], gusts: Gust[], tz: string): HTMLElement | null {
  const list = hours.slice(0, 25);
  if (list.length < 8) return null;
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
  const dot = (i: number, v: number, up: boolean, fill: string): string => `<text x="${(i ? clamp(x(i), 14, W - 14) : LEFT + 7).toFixed(1)}" y="${(y(v) + (up ? -9 : 18)).toFixed(1)}" text-anchor="${i ? 'middle' : 'start'}" font-size="14" font-weight="700" fill="${fill}">${v}</text><circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.6" fill="${fill}"/>`;
  const arrows = list.map((p, i) => {
    const from = COMPASS.indexOf(p.dir);
    return i % 3 || from < 0 || !speeds[i] ? '' : `<path transform="translate(${x(i).toFixed(1)} ${BASE + 39}) rotate(${from * 22.5 + 180})" d="M0 6V-5M-3.6-1.4 0-5.4 3.6-1.4" fill="none" stroke="#c6d9f0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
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
  const c = scrub('Wind, next 24 hours', art, tall, list.length, (i) => {
    const p = list[i]!, v = speeds[i]!, g = puffs[i]!;
    return [i ? hourLabel(p.t, tz) : 'Now', `${v ? `${p.dir} ${v} mph`.trim() : 'Calm'}${g >= v + 5 ? `, gusts to ${g}` : ''}`];
  });
  c.setAttribute('aria-label', `Wind over the next 24 hours, up to ${speeds[best]!} miles per hour${gusty ? `, with gusts to ${puffs[peak]!}` : ''}`);
  return c;
}
