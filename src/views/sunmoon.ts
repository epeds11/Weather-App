import { h, svg } from '../dom';
import { moonLit, moonName, moonPhase, nextPhase } from '../moon';
import type { City } from '../store';
import { DAY, HOUR, MIN, clock, hourOf, sunTimes } from '../time';
import { card } from './common';

const W = 320, BASE = 104, R = 128, TALL = 88;

const span = (ms: number): string => { const m = Math.round(ms / MIN), a = Math.floor(m / 60); return [a ? `${a} hr` : '', m % 60 || !a ? `${m % 60} min` : ''].filter(Boolean).join(' '); };

/** The lit shape of the moon as seen from the northern half of the world. */
function moonArt(p: number): string {
  const c = Math.cos(p * 2 * Math.PI), rx = (20 * Math.abs(c)).toFixed(2);
  const lit = `<path d="M24 4A20 20 0 0 1 24 44A${rx} 20 0 0 ${c > 0 ? 0 : 1} 24 4Z" fill="#f3efdf"/>`;
  return `<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg"><circle cx="24" cy="24" r="20" fill="#2a3b5a"/><g${p > 0.5 ? ' transform="matrix(-1 0 0 1 48 0)"' : ''}>${lit}</g><g fill="#8b8d9c" fill-opacity=".28"><circle cx="18" cy="17" r="5"/><circle cx="29" cy="22" r="3.6"/><circle cx="21" cy="31" r="5.6"/><circle cx="33" cy="32" r="2.6"/></g></svg>`;
}

/** Where the sun is on its way across the sky, how the days are changing, and the moon. */
export function sunMoonCard(city: City, t: number): HTMLElement {
  const tz = city.tz;
  const noon = t + (12 - hourOf(t, tz)) * HOUR; // the middle of today there, so late evening does not jump to tomorrow
  const sun = sunTimes(noon, city.lat, city.lon), before = sunTimes(noon - DAY, city.lat, city.lon);
  const p = moonPhase(t);
  const full = nextPhase(t, 0.5);
  const moon = h('div', { cls: 'moon-row' }, svg(moonArt(p), 'moon'), h('div', null, h('b', null, moonName(t, tz)),
    h('small', null, `${Math.round(moonLit(p) * 100)}% lit. Next full moon ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: tz }).format(full)}.`)));
  if (!sun) {
    const summer = Math.cos(((new Date(t).getUTCMonth() - 5.7) / 12) * 2 * Math.PI) * city.lat > 0;
    return card('Sun and moon', h('p', { cls: 'lead' }, summer ? 'The sun stays up all day' : 'The sun does not rise today'), moon);
  }
  const at = (t - sun.rise) / (sun.set - sun.rise), up = at >= 0 && at <= 1;
  const spot = (f: number): [number, number] => [W / 2 - R * Math.cos(f * Math.PI), BASE - TALL * Math.sin(f * Math.PI)];
  const arc = `M${W / 2 - R} ${BASE}A${R} ${TALL} 0 0 1 ${W / 2 + R} ${BASE}`;
  const [x, y] = spot(at);
  const art = svg(`<svg viewBox="0 0 ${W} 112" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="sa" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#ff9a5c"/><stop offset=".5" stop-color="#ffd76a"/><stop offset="1" stop-color="#ff8a6b"/></linearGradient><radialGradient id="sg"><stop offset="0" stop-color="#ffd76a" stop-opacity=".55"/><stop offset="1" stop-color="#ffd76a" stop-opacity="0"/></radialGradient></defs>`
    + `<path d="${arc}" fill="none" stroke="#2f4266" stroke-width="3" stroke-dasharray="1 7" stroke-linecap="round"/>`
    + (up ? `<path class="sun-path" d="${arc}" pathLength="100" stroke-dasharray="${(arcShare(at) * 100).toFixed(1)} 200" fill="none" stroke="url(#sa)" stroke-width="3.5" stroke-linecap="round"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="24" fill="url(#sg)"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="#ffe28a"/>` : '')
    + `<path d="M8 ${BASE}H${W - 8}" stroke="#3a4d70" stroke-width="1.5"/></svg>`, 'sun-arc');
  const long = sun.set - sun.rise, change = before ? Math.round((long - (before.set - before.rise)) / MIN) : 0;
  const next = up ? `Sunset in ${span(sun.set - t)}` : t < sun.rise ? `Sunrise in ${span(sun.rise - t)}` : (() => { const n = sunTimes(noon + DAY, city.lat, city.lon); return n ? `Sunrise in ${span(n.rise - t)}` : ''; })();
  return card('Sun and moon',
    h('div', { cls: 'sun-box' }, art, h('div', { cls: 'sun-mid' }, h('b', null, next), h('small', null, `${span(long)} of daylight`))),
    h('div', { cls: 'sun-ends' }, h('div', null, h('span', null, 'Sunrise'), h('b', null, clock(sun.rise, tz))), h('span', { cls: 'dim' }, change ? `${Math.abs(change)} min ${change > 0 ? 'more' : 'less'} daylight than yesterday` : 'Same daylight as yesterday'), h('div', null, h('span', null, 'Sunset'), h('b', null, clock(sun.set, tz)))),
    moon);
}

/** How far along a flattened arc a point is, since equal angles are not equal lengths there. */
function arcShare(f: number): number {
  let sum = 0, part = 0;
  for (let i = 0; i < 100; i++) { const a = ((i + 0.5) / 100) * Math.PI, d = Math.hypot(R * Math.sin(a), TALL * Math.cos(a)); sum += d; if ((i + 1) / 100 <= f) part += d; }
  return part / sum;
}
