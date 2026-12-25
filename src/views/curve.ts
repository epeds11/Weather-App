import { tempStops } from '../colors';
import { clamp, h, svg } from '../dom';
import type { Hourly } from '../nws';
import { hourLabel } from '../time';
import { card, deg } from './common';

const W = 340, TOP = 26, BASE = 104, LEFT = 14, RIGHT = 14;

/** The next 24 hours as a temperature line, with the chance of rain or snow below when there is any. Slide a finger along it to read an hour. */
export function dayCurve(hours: Hourly[], tz: string): HTMLElement | null {
  const list = hours.slice(0, 25);
  if (list.length < 8) return null;
  const temps = list.map((p) => Math.round(p.temp));
  const lo = Math.min(...temps), hi = Math.max(...temps), span = Math.max(8, hi - lo);
  const mid = (hi + lo) / 2, x = (i: number): number => LEFT + (i / (list.length - 1)) * (W - LEFT - RIGHT);
  const y = (v: number): number => (TOP + BASE - 12) / 2 - ((v - mid) / span) * (BASE - 12 - TOP);
  const pts = temps.map((v, i): [number, number] => [x(i), y(v)]);
  // Smooth between hours without ever rising above or dipping below them.
  const line = pts.map(([a, b], i) => { if (!i) return `M${a.toFixed(1)} ${b.toFixed(1)}`; const [c, d] = pts[i - 1]!, m = (a + c) / 2; return `C${m.toFixed(1)} ${d.toFixed(1)} ${m.toFixed(1)} ${b.toFixed(1)} ${a.toFixed(1)} ${b.toFixed(1)}`; }).join('');
  const wet = list.some((p) => p.pop >= 10);
  const tall = wet ? 188 : 132;
  const stops = tempStops(lo, hi).map(([at, c]) => `<stop offset="${at.toFixed(3)}" stop-color="${c}"/>`).join('');
  const best = temps.indexOf(hi), worst = temps.indexOf(lo);
  const high = (p: Hourly): number => Math.max(1, p.pop * 0.26);
  const bars = wet ? list.map((p, i) => `<rect x="${(x(i) - 4).toFixed(1)}" y="${(168 - high(p)).toFixed(1)}" width="8" height="${high(p).toFixed(1)}" rx="2" fill="${p.pop >= 5 ? '#4db5ff' : '#2a3b5a'}"/>`).join('') : '';
  const peak = list.reduce((a, p, i) => (p.pop > list[a]!.pop ? i : a), 0);
  const label = (i: number, up: boolean): string => `<text x="${clamp(x(i), 18, W - 18).toFixed(1)}" y="${(y(temps[i]!) + (up ? -9 : 18)).toFixed(1)}" text-anchor="middle" font-size="14" font-weight="700" fill="#fff">${temps[i]!}°</text><circle cx="${x(i).toFixed(1)}" cy="${y(temps[i]!).toFixed(1)}" r="3.6" fill="#fff"/>`;
  const art = svg(`<svg viewBox="0 0 ${W} ${tall}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="cv" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${y(lo).toFixed(1)}" y2="${(y(hi) - 0.01).toFixed(2)}">${stops}</linearGradient><linearGradient id="cf" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".34"/><stop offset="${(BASE / tall).toFixed(2)}" stop-color="#fff" stop-opacity="0"/></linearGradient><mask id="cm"><rect width="${W}" height="${tall}" fill="url(#cf)"/></mask></defs>`
    + `<path d="${line}L${x(list.length - 1).toFixed(1)} ${BASE}L${LEFT} ${BASE}Z" fill="url(#cv)" mask="url(#cm)"/><path d="${line}" fill="none" stroke="url(#cv)" stroke-width="3" stroke-linecap="round"/>`
    + label(best, true) + (lo === hi ? '' : label(worst, false))
    + list.map((p, i) => (i % 6 === 0 ? `<text x="${clamp(x(i), 16, W - 18).toFixed(1)}" y="${BASE + 22}" text-anchor="middle" font-size="11.5" fill="#a9b9d3">${i ? hourLabel(p.t, tz) : 'Now'}</text>` : '')).join('')
    + bars + (wet ? `<text x="${clamp(x(peak), 18, W - 18).toFixed(1)}" y="${(164 - high(list[peak]!)).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#a5d8ff">${Math.round(list[peak]!.pop)}%</text><text x="${LEFT - 4}" y="184" font-size="11" fill="#a9b9d3">Chance of rain or snow</text>` : '')
    + '</svg>', 'curve');
  const mark = h('i', { cls: 'curve-mark' });
  const read = h('p', { cls: 'curve-read' });
  const show = (i: number): void => {
    const p = list[i]!;
    mark.style.left = `${(x(i) / W) * 100}%`;
    mark.style.height = `${(BASE / tall) * 100}%`;
    read.replaceChildren(h('b', null, i ? hourLabel(p.t, tz) : 'Now'), `  ${deg(p.temp)}, ${p.text}${p.pop >= 5 ? `, ${p.pop}%` : ''}`);
  };
  const slide = (e: PointerEvent): void => {
    const r = box.getBoundingClientRect();
    const at = (((e.clientX - r.left) / r.width) * W - LEFT) / (W - LEFT - RIGHT);
    show(clamp(Math.round(at * (list.length - 1)), 0, list.length - 1));
  };
  const box = h('div', { cls: 'curve-box', onpointerdown: slide, onpointermove: (e: PointerEvent) => { if (e.buttons || e.pointerType === 'mouse') slide(e); } }, art, mark);
  show(0);
  const c = card('Next 24 hours', read, box);
  c.setAttribute('aria-label', `Temperature over the next 24 hours, from a low of ${lo}° to a high of ${hi}°`);
  return c;
}
