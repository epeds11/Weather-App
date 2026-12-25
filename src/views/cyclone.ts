import { h } from '../dom';
import { STRENGTHS, WATCHES, type StormSpot, type TrackedStorm } from '../radar/storms';
import { openSheet } from '../sheet';
import { hourLabel, weekday } from '../time';

export const strengthName = (s: StormSpot): string => (s.post ? 'Post-tropical storm' : STRENGTHS[s.level].name);
const chip = (s: StormSpot): HTMLElement => h('i', { cls: 'cat', style: `background:${STRENGTHS[s.level].color}` }, s.level);

/** What the hurricane center says about one storm, and where it is headed. */
export function showStorm(s: TrackedStorm): void {
  const now = s.spots[0]!, next = s.spots.slice(1);
  const body: (HTMLElement | null)[] = [
    h('div', { cls: 'cyc-now' }, chip(now), h('div', null, h('b', null, strengthName(now)), h('span', null, `Winds ${now.mph} mph, gusts ${now.gust}`), s.moving ? h('span', null, s.moving) : null)),
    next.length ? h('h3', null, 'Forecast') : null,
    next.length ? h('div', { cls: 'cyc-list' }, next.map((x) => h('div', null, chip(x), h('b', null, `${weekday(x.t)} ${hourLabel(x.t)}`), h('span', null, strengthName(x)), h('span', null, `${x.mph} mph`)))) : null,
    h('h3', null, 'Reading the map'),
    h('p', null, 'The white cone shows where the center of the storm will probably go. It does not show the size of the storm. Wind, rain and flooding often reach far outside it.'),
    h('div', { cls: 'cyc-key' }, Object.values(WATCHES).map((w) => h('span', null, h('i', { style: `background:${w.color}` }), w.name))),
    h('p', { cls: 'fine' }, `National Hurricane Center, ${s.advisory}. `, h('a', { href: 'https://www.nhc.noaa.gov/', target: '_blank', rel: 'noopener' }, 'Official advisories')),
  ];
  openSheet(s.name, body.filter((x) => x !== null));
}
