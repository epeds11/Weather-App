import { h, svg } from '../dom';
import { inches, total, type HistDay, type History, type Place } from '../history';
import { UI, weatherIcon } from '../icons';
import type { City } from '../store';
import { ago, longDate, weekday } from '../time';
import { card, deg } from './common';

let span: 7 | 30 = 7;
const openDays = new Set<string>();
const noon = (k: string): number => Date.parse(`${k}T12:00:00Z`);
const shortDate = (k: string): string => longDate(noon(k), 'UTC').replace(/^\w+, /, '');
const away = (p: Place): string => (p.miles < 1 ? 'under a mile away' : `${Math.round(p.miles)} ${Math.round(p.miles) === 1 ? 'mile' : 'miles'} away`);
const STEPS = [0.2, 0.5, 1, 2, 3, 4, 6, 10, 20, 30, 50, 100];

function chart(title: string, days: HistDay[], k: 'water' | 'snow', places: 1 | 2): HTMLElement {
  const top = STEPS.find((s) => s >= Math.max(...days.map((d) => d[k] ?? 0)))!;
  const best = days.reduce((a, d) => ((d[k] ?? 0) > (a[k] ?? 0) ? d : a));
  const root = h('div');
  const draw = (sel: HistDay): void => {
    root.replaceChildren(
      h('h3', { cls: 'chart-title' }, title),
      h('div', { cls: 'chart hist' },
        h('div', { cls: 'grid', 'aria-hidden': 'true' }, [top, top / 2, 0].map((v) => h('span', { style: `bottom:${(v / top) * 100}%` }, h('em', null, String(v))))),
        h('div', { cls: 'cols' }, days.map((d, i) => h('button', { cls: `col${d === sel ? ' on' : ''}`, 'aria-pressed': String(d === sel), 'aria-label': `${longDate(noon(d.key), 'UTC')}, ${inches(d[k], places)}`, onclick: () => draw(d) },
          h('span', { cls: 'plot' }, d[k] ? h('i', { style: `height:${Math.max(1.5, (d[k]! / top) * 100)}%;--c:var(--blue)` }) : null),
          h('span', { cls: 'tick' }, days.length <= 7 ? weekday(noon(d.key), 'UTC') : (days.length - 1 - i) % 7 === 0 ? shortDate(d.key) : ''))))),
      h('p', { cls: 'fine center', 'aria-live': 'polite' }, `${longDate(noon(sel.key), 'UTC')}: ${inches(sel[k], places)}`));
  };
  draw(best);
  return root;
}

export function historyView(city: City, x: History): HTMLElement {
  const root = h('div', { cls: 'view plain' });
  const draw = (): void => {
    const days = x.days.slice(-span);
    const water = total(days, 'water'), snow = total(days, 'snow'), ice = total(days, 'ice');
    const temps = days.filter((d) => d.high !== null && d.low !== null);
    const counted = days.filter((d) => d.water !== null && d.usualWater !== null);
    const usual = counted.length > span * 0.8 ? counted.reduce((a, d) => a + d.usualWater!, 0) : null;
    const all = (n: number): boolean => n === days.length;
    const stat = (name: string, t: { sum: number; missing: number; trace: boolean }, places: 1 | 2, none: string): HTMLElement =>
      h('div', null, h('span', null, name), h('b', null, all(t.missing) ? none : t.trace ? 'Trace' : t.sum ? t.sum.toFixed(places) : '0', all(t.missing) || t.trace ? null : h('small', null, ' in')));
    const gaps = x.partial ? 'Loading snow and ice…' : x.failed.length ? `Could not load the ${x.failed.join(' or ')} records. Tap Updated at the top to try again.` : snow.missing && !all(snow.missing) ? `Snow is missing for ${snow.missing} ${snow.missing === 1 ? 'day' : 'days'}.` : '';

    const row = (d: HistDay): HTMLElement => {
      const snowy = (d.snow ?? 0) >= 0.1;
      const wet = d.water !== null && d.water >= 0.01;
      const melted = snowy || (d.high !== null && d.high <= 34) || (d.seen.includes('Snow') && !d.seen.includes('Rain'));
      const icon = d.seen.find((s) => s === 'Thunder') ?? d.seen.find((s) => s === 'Snow') ?? d.seen.find((s) => s === 'Rain');
      const facts: [string, string][] = [
        ['Rain and melted snow', inches(d.water, 2)], ['Snow', inches(d.snow, 1)], ['Ice buildup', x.airport ? inches(d.ice, 2) : x.partial ? 'Loading…' : 'No sensor nearby'],
        ...(d.gauge !== null ? [['Nearest rain gauge', inches(d.gauge, 2)] as [string, string]] : []),
        ...(d.usualHigh !== null && d.usualLow !== null ? [['Usual high / low', `${deg(d.usualHigh)} / ${deg(d.usualLow)}`] as [string, string]] : [])];
      return h('details', { cls: 'row past', open: openDays.has(d.key), ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) openDays.add(d.key); else openDays.delete(d.key); } },
        h('summary', null,
          h('span', { cls: 'when' }, weekday(noon(d.key), 'UTC'), h('small', null, shortDate(d.key))),
          snowy || (wet && melted) ? svg(weatherIcon('', true, 'snow'), 'w') : wet && icon ? svg(weatherIcon('', true, icon), 'w') : wet ? svg(weatherIcon('', true, 'rain'), 'w') : h('span'),
          h('span', { cls: 'amounts' },
            wet ? h('span', null, h('b', null, d.water!.toFixed(2)), melted ? ' in melted' : ' in rain') : null,
            snowy ? h('span', null, h('b', null, d.snow!.toFixed(1)), ' in snow') : null,
            d.ice ? h('span', null, h('b', null, d.ice.toFixed(2)), ' in ice') : null,
            !wet && !snowy && !d.ice ? h('span', { cls: 'dim' }, d.water === null ? 'Not in yet' : 'Dry') : null),
          h('span', { cls: 'num' }, h('b', null, d.high === null ? '--' : deg(d.high)), h('small', null, d.low === null ? '' : ` ${deg(d.low)}`)),
          svg(UI.down, 'chev')),
        h('div', { cls: 'row-more' }, d.seen.length ? h('p', null, `Reported at the airport: ${d.seen.join(', ').toLowerCase()}`) : null,
          h('dl', { cls: 'facts one' }, facts.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))))));
    };

    root.replaceChildren(...[
      h('h1', null, 'Past weather'),
      h('div', { cls: 'seg', role: 'group', 'aria-label': 'How far back' }, ([7, 30] as const).map((n) => h('button', { cls: n === span ? 'on' : '', 'aria-pressed': String(n === span), onclick: () => { span = n; draw(); } }, n === 7 ? 'Past week' : 'Past month'))),
      card(`${shortDate(days[0]!.key)} to ${shortDate(days[days.length - 1]!.key)}`,
        h('div', { cls: 'totals' }, stat('Rain*', water, 2, '--'), stat('Snow', snow, 1, '--'), stat('Ice', ice, 2, '--')),
        h('p', { cls: 'fine' }, `*Includes melted snow.${usual !== null ? ` Usual for these dates: ${usual.toFixed(2)} in.` : ''} ${gaps}`),
        temps.length ? h('dl', { cls: 'facts' }, [['Warmest', temps.reduce((a, d) => (d.high! > a.high! ? d : a)), 'high'], ['Coldest', temps.reduce((a, d) => (d.low! < a.low! ? d : a)), 'low']].map(([k, d, f]) => h('div', null, h('dt', null, k as string), h('dd', null, deg((d as HistDay)[f as 'high' | 'low']!), h('small', null, ` ${shortDate((d as HistDay).key)}`))))) : null),
      water.sum || snow.sum ? card('Day by day', water.sum ? chart('Rain and melted snow, inches', days, 'water', 2) : null, snow.sum ? chart('Snow, inches', days, 'snow', 1) : null) : null,
      h('section', { cls: 'card list' }, [...days].reverse().map(row)),
      x.partial ? null : card('Where these numbers come from', h('ul', { cls: 'credits' },
        h('li', null, x.gridded ? `Rain and temperature: estimated for ${city.zip ? 'your zip code' : 'the city center'} from radar and nearby gauges. Radar can miss some rain or snow in high mountains.` : x.waterFrom ? `Rain and temperature: measured at ${x.waterFrom.name}, ${away(x.waterFrom)}, with rain from a nearby observer when there is one.` : 'Rain and temperature: unavailable.'),
        h('li', null, x.snowFrom.length ? `Snow: measured by hand by ${x.snowFrom.length === 1 ? 'an observer' : `${x.snowFrom.length} observers`}, the nearest ${away(x.snowFrom[0]!)}${x.snowFrom.length > 1 ? ` and the farthest ${away(x.snowFrom[x.snowFrom.length - 1]!)}` : ''}. Most measure around 7 AM, so amounts are matched to the day most of it fell, which can be off by one. Sleet counts as snow.` : 'Snow: no observer nearby is reporting.'),
        h('li', null, x.airport ? `Ice: freezing rain buildup from airport sensors, the nearest ${away(x.airport)}. Not every airport has one, so light icing can be missed. It counts only on days with freezing rain.` : 'Ice: no airport nearby is reporting.')),
        h('p', { cls: 'fine' }, `Early figures that can be corrected later. Collected by the Iowa Environmental Mesonet, with snow from CoCoRaHS and National Weather Service observers. Updated ${ago(x.at)}.`)),
    ].filter((e): e is HTMLElement => e !== null));
  };
  draw();
  return root;
}
