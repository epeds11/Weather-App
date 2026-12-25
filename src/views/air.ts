import { LEVELS, airDays, levelOf, type Air, type AirDay } from '../air';
import { h, svg } from '../dom';
import { UI } from '../icons';
import type { City } from '../store';
import { HOUR, ago, dayKey, dayName, hourLabel, weekday } from '../time';
import { card } from './common';

let picked: string | null = null;

/** Column chart. Columns carry the category color; the wording beside the chart always names the category too. */
function columns<T>(items: T[], o: { value: (x: T) => number; label: (x: T, i: number) => string; aria: (x: T) => string; future: (x: T) => boolean; now?: (x: T) => boolean; selected: (x: T) => boolean; showValue: (x: T) => boolean; pick: (x: T) => void; cls: string }): HTMLElement {
  const top = Math.max(100, Math.ceil(Math.max(...items.map(o.value)) / 50) * 50);
  return h('div', { cls: `chart ${o.cls}` },
    h('div', { cls: 'grid', 'aria-hidden': 'true' }, [top, top / 2, 0].map((v) => h('span', { style: `bottom:${(v / top) * 100}%` }, h('em', null, String(v))))),
    h('div', { cls: 'cols' }, items.map((x, i) => {
      const v = o.value(x);
      return h('button', { cls: `col${o.future(x) ? ' future' : ''}${o.selected(x) ? ' on' : ''}${o.now?.(x) ? ' now' : ''}`, 'aria-label': o.aria(x), 'aria-pressed': String(o.selected(x)), onclick: () => o.pick(x) },
        h('span', { cls: 'plot' }, h('i', { style: `height:${Math.max(2, (v / top) * 100)}%;--c:${levelOf(v).color}` }, o.showValue(x) ? h('b', null, String(Math.round(v))) : null)),
        h('span', { cls: 'tick' }, o.label(x, i)));
    })));
}

export function airView(city: City, air: Air): HTMLElement {
  const root = h('div', { cls: 'view plain' });
  let hour: number | null = null;
  const draw = (): void => {
    const t = Date.now();
    const tz = city.tz;
    const days = airDays(air.hours, tz);
    const todayKey = dayKey(t, tz);
    const sel = days.find((d) => d.key === picked) ?? days.find((d) => d.key === todayKey) ?? days[days.length - 1];
    const lv = air.aqi !== null ? levelOf(air.aqi) : null;
    const name = (d: AirDay) => dayName(d.t, t, tz);
    const kind = (d: AirDay) => (d.key < todayKey ? 'Past' : d.key === todayKey ? 'Today' : 'Forecast');
    const hr = sel?.hours.find((x) => x.t === hour);

    const table = h('details', { cls: 'as-table' }, h('summary', null, 'View as a table'), h('table', null,
      h('thead', null, h('tr', null, ['Day', 'Peak AQI', 'Low', 'Category'].map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', null, days.map((d) => h('tr', null, h('th', { scope: 'row' }, `${name(d)} (${kind(d).toLowerCase()})`), h('td', null, String(Math.round(d.peak.aqi))), h('td', null, String(Math.round(d.low))), h('td', null, levelOf(d.peak.aqi).name))))));

    root.replaceChildren(...[
      h('h1', null, 'Air quality'),
      card('Now', lv && air.aqi !== null
        ? h('div', { cls: 'air-now' }, h('span', { cls: 'aqi big', style: `--c:${lv.color}` }, String(Math.round(air.aqi))), h('div', null, h('h3', null, lv.name), h('p', null, lv.advice)))
        : h('p', null, 'No current reading.'),
        h('div', { cls: 'scale', 'aria-hidden': 'true' }, LEVELS.map((l) => h('i', { cls: l === lv ? 'on' : '', style: `--c:${l.color}` }))),
        h('p', { cls: 'fine' }, `US Air Quality Index, updated ${ago(air.updated)}. Lower is better.`)),
      days.length && sel ? card('Past week and days ahead',
        h('p', { cls: 'fine' }, 'Highest AQI each day. Faded columns are the forecast. Tap a day for its hours.'),
        columns(days, {
          cls: 'days', value: (d) => d.peak.aqi, future: (d) => d.key > todayKey, selected: (d) => d === sel, showValue: (d) => d === sel,
          now: (d) => d.key === todayKey, label: (d) => weekday(d.t, tz), aria: (d) => `${name(d)}, ${kind(d)}, peak ${Math.round(d.peak.aqi)}, ${levelOf(d.peak.aqi).name}`,
          pick: (d) => { picked = d.key; hour = null; draw(); },
        }),
        h('div', { cls: 'detail', 'aria-live': 'polite' }, h('h3', null, `${name(sel)}  •  ${levelOf(sel.peak.aqi).name}`),
          h('p', null, hr ? `${hourLabel(hr.t, tz)}: AQI ${Math.round(hr.aqi)}, ${levelOf(hr.aqi).name.toLowerCase()}${hr.t > t ? ' (forecast)' : ''}` : `${sel.peak.t + HOUR < t ? 'Peaked' : 'Peaks'} at ${Math.round(sel.peak.aqi)} around ${hourLabel(sel.peak.t, tz)}. Low of ${Math.round(sel.low)}.`)),
        columns(sel.hours, {
          cls: 'hours', value: (x) => x.aqi, future: (x) => x.t > t, selected: (x) => x.t === hour, showValue: (x) => x.t === (hour ?? sel.peak.t),
          label: (x, i) => (i % 6 === 0 ? hourLabel(x.t, tz) : ''), aria: (x) => `${hourLabel(x.t, tz)}, AQI ${Math.round(x.aqi)}`, pick: (x) => { hour = x.t; draw(); },
        }), table) : null,
      card('Pollutants now', h('div', { cls: 'totals' }, air.parts.filter((p) => p.value !== null).map((p) => h('div', null, h('span', null, p.label), h('b', null, p.value!.toFixed(p.value! < 10 ? 1 : 0))))),
        h('p', { cls: 'fine' }, 'In µg/m³, or micrograms in each cubic meter of air.')),
      card('Official readings', h('p', null, 'These numbers are computer estimates for a wide area, past days included. They can miss local wildfire smoke. On smoky days, check the monitors near you.'),
        h('a', { cls: 'btn wide', href: `https://www.airnow.gov/?${new URLSearchParams({ city: city.name, state: city.state, country: 'USA' })}`, target: '_blank', rel: 'noopener' }, `Open AirNow for ${city.name}`, svg(UI.out))),
      h('p', { cls: 'fine center' }, 'Air data: Open-Meteo, from the Copernicus Atmosphere Monitoring Service (CAMS).'),
    ].filter((x): x is HTMLElement => x !== null));
  };
  draw();
  return root;
}
