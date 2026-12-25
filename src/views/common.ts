import { joinLines } from '../discussion';
import { h, svg } from '../dom';
import { UI } from '../icons';
import { COMPASS, type Alert } from '../nws';
import { alertColor } from '../radar/alerts';
import { openSheet } from '../sheet';
import { clock, dayName } from '../time';

export const deg = (v: number): string => `${Math.round(v)}°`;
export const card = (title: string, ...kids: (Node | Node[] | null)[]): HTMLElement =>
  h('section', { cls: 'card' }, h('h2', null, title), kids.flat());
/** A small arrow pointing the way the wind blows, so a north wind points down. Nothing when there is no direction to show. */
export function windArrow(from: string): HTMLElement | null {
  const at = COMPASS.indexOf(from);
  return at < 0 ? null : svg(`<svg viewBox="0 0 12 12" xmlns="http://www.w3.org/2000/svg"><path transform="rotate(${at * 22.5 + 180} 6 6)" d="M6 11V1.4M2.4 5 6 1.4 9.6 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`, 'arrow');
}
export const more = (label: string, go: () => void): HTMLElement => h('button', { cls: 'more', onclick: go }, label, svg(UI.right));

export const skeleton = (): HTMLElement => h('div', { cls: 'skeleton', role: 'status', 'aria-label': 'Loading' }, h('div', { cls: 'sk tall' }), h('div', { cls: 'sk' }), h('div', { cls: 'sk' }));

export function problem(msg: string, retry: () => void): HTMLElement {
  return h('div', { cls: 'problem' }, h('p', null, msg), h('button', { cls: 'btn', onclick: retry }, 'Try again'));
}

const until = (a: Alert, tz: string): string => `Until ${clock(a.ends, tz)} ${dayName(a.ends, Date.now(), tz).replace('Today', 'today').replace('Tomorrow', 'tomorrow')}`;

/** Says so when an alert is for somewhere close by and not for the saved place itself. */
const where = (a: Alert): string => (!a.near ? '' : a.near < 1 ? 'Nearby, under a mile away' : `Nearby, about ${Math.round(a.near)} ${Math.round(a.near) === 1 ? 'mile' : 'miles'} away`);

/** One line for the most serious alert, saying how many more are behind it. */
export function alertRow(a: Alert, tz: string, list: Alert[]): HTMLElement {
  const rest = list.length - 1;
  return h('button', { cls: 'alert-row', style: `--c:${alertColor(a.event)}`, onclick: () => showAlerts(list, tz, a.id) },
    svg(UI.warn), h('span', null, h('b', null, a.event), where(a) ? h('small', null, where(a)) : null, h('small', null, until(a, tz), rest ? h('b', null, `  •  +${rest} more`) : null)), svg(UI.right));
}

/** weather.gov hard-wraps its text at 69 columns. Joining those lines lets it flow on a phone. */
const paragraphs = (s: string): HTMLElement[] =>
  s.split(/\n\s*\n|\n(?=\s*[-*] )/).map((p) => joinLines(p).replace(/^\s*\*\s*/, '').replace(/^\s*-\s+/, '• ').trim()).filter(Boolean).map((p) => {
    // "WHAT...Flooding is possible" reads better as "What: Flooding is possible".
    const m = /^([A-Z][A-Z /]{2,40})\.\.\.\s*(.*)$/s.exec(p);
    return m ? h('p', null, h('b', null, `${m[1]![0]}${m[1]!.slice(1).toLowerCase()}: `), m[2]!) : h('p', null, p);
  });

export function showAlerts(list: Alert[], tz: string, first?: string): void {
  const sorted = first ? [...list].sort((a, b) => Number(b.id === first) - Number(a.id === first)) : list;
  openSheet(sorted.length > 1 ? `${sorted.length} active alerts` : 'Active alert', sorted.map((a, i) =>
    h('details', { cls: 'alert-card', style: `--c:${alertColor(a.event)}`, open: i === 0 },
      h('summary', null, svg(UI.warn), h('span', null, h('b', null, a.event), h('small', null, until(a, tz)))),
      h('div', { cls: 'alert-text' },
        a.near ? h('p', { cls: 'fine warn' }, `${where(a)}. Your saved place is outside this alert area, but part of its county is in it.`) : null,
        paragraphs(a.desc),
        a.instruction ? h('div', { cls: 'todo' }, h('h3', null, 'What to do'), paragraphs(a.instruction)) : null,
        h('p', { cls: 'fine' }, `Areas: ${a.area}`),
        h('p', { cls: 'fine' }, `Issued by ${a.sender}`)))));
}
