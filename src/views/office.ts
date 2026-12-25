import { loadDiscussion, parseDiscussion, savedDiscussion, type Block, type Discussion, type Section } from '../discussion';
import { h } from '../dom';
import type { Office, Weather } from '../nws';
import { openSheet } from '../sheet';
import type { City } from '../store';
import { DAY, ago } from '../time';
import { more, problem } from './common';

export const officeName = (o: Office): string => (o.name ? `NWS ${o.name}` : 'your local NWS office');

/** Who made the forecast, and a way to read what they wrote about it. */
export function officeNote(city: City, wx: Weather): (HTMLElement | null)[] {
  const when = wx.issued ? `, issued ${ago(wx.issued)}` : '';
  const o = wx.office;
  if (!o) return [wx.issued ? h('p', { cls: 'fine center' }, `National Weather Service forecast${when}.`) : null];
  return [h('p', { cls: 'fine center' }, `Forecast by ${officeName(o)}${when}.`), more("Read the forecasters' notes", () => openNotes(city, o))];
}

const block = (b: Block): HTMLElement => {
  switch (b.kind) {
    case 'head': return h('h4', null, b.text);
    case 'item': return h('p', { cls: 'item' }, b.text);
    case 'table': return h('pre', null, b.text);
    case 'issued': return h('p', { cls: 'fine' }, b.text);
    default: return h('p', null, b.text);
  }
};
const section = (s: Section, open: boolean): HTMLElement =>
  h('details', { cls: 'note-card', open }, h('summary', null, h('span', null, h('b', null, s.title), s.when ? h('small', null, s.when) : null)), h('div', { cls: 'alert-text' }, s.blocks.map(block)));

export function openNotes(city: City, office: Office): void {
  const body = openSheet("Forecasters' notes", []);
  const show = (d: Discussion | null, note = ''): void => {
    const all = d ? parseDiscussion(d.text) : [];
    const main = all.filter((s) => s.main), other = all.filter((s) => !s.main);
    if (!main.length) main.push(...other.splice(0));
    // Key messages are the plainest part, so they start open along with whatever the office put first.
    body.replaceChildren(...[
      h('p', { cls: 'fine' }, `${d ? `Written ${ago(d.t)} by ` : 'From '}${officeName(office)}. Forecasters write this for other professionals, so parts are technical.`),
      note ? h('p', { cls: 'fine warn' }, note) : null,
      ...main.map((s, i) => section(s, i === 0 || /^key message/i.test(s.title))),
      other.length ? h('h3', null, 'For pilots, boaters and others') : null,
      ...other.map((s) => section(s, false)),
    ].filter((x): x is HTMLElement => x !== null));
  };
  const saved = savedDiscussion(city);
  const mine = saved?.office === office.id ? saved : null;
  const load = (): void => {
    if (mine) show(mine); else body.replaceChildren(h('p', { cls: 'fine', role: 'status' }, 'Loading…'));
    loadDiscussion(city, office).then((d) => {
      if (mine && mine.t === d.t) return; // already on screen, and redrawing would close what was opened
      show(d, Date.now() - d.t > DAY ? 'These notes are more than a day old.' : '');
    }, () => {
      const why = navigator.onLine ? 'The National Weather Service is not responding right now.' : 'You are offline.';
      if (mine) show(mine, `${why} These are the last notes saved on this phone.`);
      else body.replaceChildren(problem(navigator.onLine ? why : `${why} No notes are saved for this place yet.`, load));
    });
  };
  load();
}
