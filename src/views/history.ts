import { h, svg } from '../dom';
import { snows } from '../normals';
import { GAUGE_MILES, SNOW_MILES, inches, total, type HistDay, type History, type Place } from '../history';
import { tempStops } from '../colors';
import { UI, weatherIcon } from '../icons';
import type { City } from '../store';
import { ago, longDate, weekday } from '../time';
import type { Mark, Month, Temps, Year } from '../year';
import { card, deg, skeleton } from './common';

let span: 7 | 30 | 365 = 7;
const openDays = new Set<string>();
const noon = (k: string): number => Date.parse(`${k}T12:00:00Z`);
const shortDate = (k: string): string => longDate(noon(k), 'UTC').replace(/^\w+, /, '');
const away = (p: Place): string => (p.miles < 1 ? 'under a mile away' : `${Math.round(p.miles)} ${Math.round(p.miles) === 1 ? 'mile' : 'miles'} away`);
const STEPS = [0.2, 0.5, 1, 2, 3, 4, 6, 10, 20, 30, 50, 100];

/** The date and amount for the bar that was tapped. */
const picked = (when: string, amount: string, note = ''): HTMLElement => h('p', { cls: 'picked', 'aria-live': 'polite' }, `${when}: `, h('b', null, amount), note);

function chart(title: string, days: HistDay[], k: 'water' | 'snow', places: 1 | 2, guessed: (d: HistDay) => boolean = () => false): HTMLElement {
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
          h('span', { cls: 'tick' }, tick(days, i)))))),
      picked(longDate(noon(sel.key), 'UTC'), inches(sel[k], places), sel[k] !== null && guessed(sel) ? ' (estimated)' : ''));
  };
  draw(best);
  return root;
}

interface TempBar { name: string; tick: string; t: Temps | null }
/** Bars from low to high, colored by temperature, over a band that shows what is usual. Opens on the latest. */
function tempChart(bars: TempBar[]): HTMLElement {
  const all = bars.flatMap(({ t }) => (t ? [t.high, t.low, t.usualHigh ?? t.high, t.usualLow ?? t.low] : []));
  const lowest = Math.min(...all), highest = Math.max(...all);
  const step = [10, 20, 30, 40].find((s) => Math.ceil(highest / s) - Math.floor(lowest / s) <= 4) ?? 50;
  const bottom = Math.floor(lowest / step) * step, top = Math.max(bottom + step, Math.ceil(highest / step) * step);
  const at = (v: number): number => ((v - bottom) / (top - bottom)) * 100;
  const between = (low: number, high: number): string => `bottom:${at(low).toFixed(1)}%;top:${(100 - at(high)).toFixed(1)}%`;
  const both = (high: number, low: number): string => `${deg(high)} / ${deg(low)}`;
  const usual = (t: Temps): string => (t.usualHigh === null || t.usualLow === null ? '' : both(t.usualHigh, t.usualLow));
  const root = h('div');
  const draw = (sel: TempBar): void => {
    root.replaceChildren(
      bars.some(({ t }) => t && usual(t)) ? h('p', { cls: 'key fine' }, h('i', { cls: 'heat' }), 'Low to high', h('i', { cls: 'band' }), 'Usual high and low') : '',
      h('div', { cls: 'chart hist temps' },
        h('div', { cls: 'grid', 'aria-hidden': 'true' }, Array.from({ length: (top - bottom) / step + 1 }, (_, i) => bottom + i * step).map((v) => h('span', { style: `bottom:${at(v)}%` }, h('em', null, deg(v))))),
        h('div', { cls: 'cols' }, bars.map((b) => h('button', { cls: `col${b === sel ? ' on' : ''}`, disabled: !b.t, 'aria-pressed': String(b === sel), 'aria-label': b.t ? `${b.name}, high ${deg(b.t.high)}, low ${deg(b.t.low)}` : b.name, onclick: () => draw(b) },
          h('span', { cls: 'plot' }, b.t && usual(b.t) ? h('s', { style: between(b.t.usualLow!, b.t.usualHigh!) }) : null,
            b.t ? h('i', { style: `${between(b.t.low, b.t.high)};background:linear-gradient(0deg,${tempStops(b.t.low, b.t.high).map(([p, c]) => `${c} ${Math.round(p * 100)}%`).join(',')})` }) : null),
          h('span', { cls: 'tick' }, b.tick))))),
      picked(sel.name, both(sel.t!.high, sel.t!.low)),
      usual(sel.t!) ? h('p', { cls: 'usual' }, 'Usual: ', h('b', null, usual(sel.t!))) : '');
  };
  draw(bars.filter((b) => b.t).at(-1)!);
  return root;
}
const tick = (days: HistDay[], i: number): string => (days.length <= 7 ? weekday(noon(days[i]!.key), 'UTC') : (days.length - 1 - i) % 7 === 0 ? shortDate(days[i]!.key) : '');

/** The gauge behind most of these days. */
function commonest(days: HistDay[]): Place | null {
  const n = new Map<string, number>();
  for (const d of days) if (d.gauge) n.set(d.gauge.name, (n.get(d.gauge.name) ?? 0) + 1);
  return days.reduce<Place | null>((a, d) => (d.gauge && (!a || n.get(d.gauge.name)! > n.get(a.name)!) ? d.gauge : a), null);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function monthChart(y: Year, k: 'water' | 'snow'): HTMLElement {
  const places = k === 'snow' ? 1 : 2;
  const usual = (m: Month): number | null => (k === 'water' ? m.usual : m.usualSnow);
  const most = Math.max(...y.months.map((m) => Math.max(m[k], usual(m) ?? 0)));
  const top = STEPS.find((s) => s >= most) ?? Math.ceil(most / 50) * 50;
  const root = h('div', { cls: 'months' });
  const draw = (n: number): void => {
    const sel = y.months.find((m) => m.month === n);
    root.replaceChildren(
      y.months.every((m) => usual(m) === null) ? '' : h('p', { cls: 'key fine' }, h('i'), 'This year', h('i', { cls: 'line' }), 'Usual'),
      h('div', { cls: 'chart hist' },
        h('div', { cls: 'grid', 'aria-hidden': 'true' }, [top, top / 2, 0].map((v) => h('span', { style: `bottom:${(v / top) * 100}%` }, h('em', null, String(v))))),
        h('div', { cls: 'cols' }, MONTHS.map((name, i) => {
          const m = y.months.find((q) => q.month === i + 1);
          return h('button', { cls: `col${m && m === sel ? ' on' : ''}`, disabled: !m, 'aria-pressed': String(!!m && m === sel), 'aria-label': m ? `${name}, ${m[k].toFixed(places)} inches` : name, onclick: () => draw(i + 1) },
            h('span', { cls: 'plot' }, m && m[k] >= 0.01 ? h('i', { style: `height:${Math.max(1.5, (m[k] / top) * 100)}%;--c:var(--blue)` }) : null, m && usual(m) !== null ? h('u', { style: `bottom:${(usual(m)! / top) * 100}%` }) : null),
            h('span', { cls: 'tick' }, name[0]!));
        }))),
      sel ? picked(MONTHS[n - 1]!, `${sel[k].toFixed(places)} in`, usual(sel) === null ? '' : `, usual ${usual(sel)!.toFixed(places)} in`) : '');
  };
  // Snow opens on its biggest month, since the latest is often bare.
  draw((k === 'snow' ? y.months.reduce((a, m) => (m.snow > a.snow ? m : a)) : y.months[y.months.length - 1]!).month);
  return root;
}

function yearSnowCard(y: Year): HTMLElement | null {
  if (!snows(y.snowYear, y.snow)) return null;
  if (y.snowState === 'loading') return card('Snowfall', h('p', { cls: 'fine', role: 'status' }, 'Adding up snow for the year. This can take a little while the first time.'));
  if (y.snowState === 'failed') return card('Snowfall', h('p', { cls: 'fine' }, 'Snow records are not responding right now. Tap Updated at the top to try again.'));
  const source = y.snowFrom
    ? `Measured by hand by ${y.snowObservers === 1 ? 'an observer' : `${y.snowObservers} observers, the nearest`} ${away(y.snowFrom)}.${y.snowEstimated ? ` ${y.snowEstimated} snowy ${y.snowEstimated === 1 ? 'day comes' : 'days come'} from NOAA's estimate.` : ''}`
    : y.snowEstimated ? `From NOAA's estimate for this spot, since no reliable observer within ${SNOW_MILES} miles reported snow.` : '';
  const usual = y.usualSnow !== null && y.snowMissing <= 10 ? y.usualSnow : null;
  const off = usual === null ? 0 : y.snow - usual;
  return card('Snowfall',
    h('div', { cls: 'totals two' }, h('div', null, h('span', null, 'Snow this year'), h('b', null, y.snow.toFixed(1), h('small', null, ' in'))),
      usual === null ? null : h('div', null, h('span', null, 'Usual by now'), h('b', null, usual.toFixed(1), h('small', null, ' in')))),
    usual === null ? null : h('p', { cls: 'lead' }, Math.abs(off) < Math.max(0.5, usual * 0.05) ? 'About as snowy as usual' : `${Math.abs(off).toFixed(1)} in ${off < 0 ? 'less' : 'more'} than usual`),
    y.snow >= 0.05 || usual !== null ? [h('h3', { cls: 'chart-title' }, 'Snowfall by month, inches'), monthChart(y, 'snow')] : null,
    h('p', { cls: 'fine' }, `New snow as it fell, not melted. ${source}${usual === null ? '' : ' Usual is NOAA\'s 1991 to 2020 average at the nearest stations, and can be off in the mountains.'}${y.snowMissing ? ` ${y.snowMissing} ${y.snowMissing === 1 ? 'day is' : 'days are'} missing.` : ''}`));
}

/** How warm the year has been, next to last year and what is usual, then month by month. */
function yearTempCard(y: Year): HTMLElement | null {
  const a = y.average;
  if (!a) return null;
  const tile = (name: string, v: number | null): HTMLElement | null => (v === null ? null : h('div', null, h('span', null, name), h('b', null, `${v.toFixed(1)}°`)));
  const parts = ([[a.before, 'last year'], [a.usual, 'usual']] as const).flatMap(([v, what]) => {
    if (v === null) return [];
    const off = Number(a.now.toFixed(1)) - Number(v.toFixed(1)); // so it agrees with the numbers shown
    return [{ what, says: Math.abs(off) < 0.25 ? 'about the same as' : `${Math.abs(off).toFixed(1)}° ${off > 0 ? 'warmer' : 'cooler'} than` }];
  });
  const text = parts.map((p, i) => (i && p.says === parts[0]!.says ? p.what : `${p.says} ${p.what}`)).join(' and ');
  return card('Average temperature',
    h('div', { cls: `totals${a.before === null || a.usual === null ? ' two' : ''}` }, tile('This year', a.now), tile('Last year*', a.before), tile('Usual', a.usual)),
    text ? h('p', { cls: 'lead' }, text[0]!.toUpperCase() + text.slice(1)) : null,
    h('p', { cls: 'fine' }, `Every day's high and low averaged, Jan 1 to ${shortDate(y.end)}.${a.before === null ? '' : ' *Same dates last year.'}`),
    h('h3', { cls: 'chart-title' }, 'Average high and low by month'),
    tempChart(MONTHS.map((name, i) => ({ name, tick: name[0]!, t: y.months.find((m) => m.month === i + 1)?.temps ?? null }))));
}

function yearCards(y: Year): (HTMLElement | null)[] {
  const snowy = snows(y.snowYear, y.snow);
  const off = y.usual === null ? 0 : y.water - y.usual;
  const about = y.usual !== null && Math.abs(off) < Math.max(0.25, y.usual * 0.03);
  const mark = (name: string, m: Mark | null, text: (v: number) => string): HTMLElement | null => m && h('div', null, h('dt', null, name), h('dd', null, text(m.v), h('small', null, ` ${shortDate(m.key)}`)));
  const days = y.months.length ? y.gaugeDays : 0;
  const source = !y.gridded ? 'Measured at the nearest airport and rain gauge.' : y.gauge ? `Measured at rain gauges on ${days} ${days === 1 ? 'day' : 'days'}, mostly one ${away(y.gauge)}. Other days are estimated from radar.` : `Estimated from radar, since no reliable rain gauge within ${GAUGE_MILES} miles is reporting.`;
  return [
    card(`Jan 1 to ${shortDate(y.end)}, ${y.year}`,
      h('div', { cls: 'totals two' }, h('div', null, h('span', null, snowy ? 'Rain*' : 'Rain'), h('b', null, y.water.toFixed(1), h('small', null, ' in'))), y.usual === null ? null : h('div', null, h('span', null, 'Usual by now'), h('b', null, y.usual.toFixed(1), h('small', null, ' in')))),
      y.usual === null ? null : h('p', { cls: 'lead' }, about ? 'About as wet as usual' : `${Math.abs(off).toFixed(1)} in ${off < 0 ? 'drier' : 'wetter'} than usual`),
      h('p', { cls: 'fine' }, `${snowy ? '*Includes melted snow. ' : ''}${source}${y.missing ? ` ${y.missing} ${y.missing === 1 ? 'day is' : 'days are'} missing.` : ''}`)),
    card(`${snowy ? 'Rain and melted snow' : 'Rain'} by month, inches`, monthChart(y, 'water')),
    yearSnowCard(y),
    yearTempCard(y),
    y.hottest || y.coldest ? card('Standouts', h('dl', { cls: 'facts one' }, mark('Wettest day', y.wettest, (v) => `${v.toFixed(2)} in`), y.snowState === 'ready' ? mark('Snowiest day', y.snowiest, (v) => `${v.toFixed(1)} in`) : null, mark('Hottest', y.hottest, deg), mark('Coldest', y.coldest, deg))) : null,
  ];
}

export interface YearState { data: Year | null; failed: boolean; ask: () => void }

export function historyView(city: City, x: History, year: YearState): HTMLElement {
  const root = h('div', { cls: 'view plain' });
  const draw = (): void => {
    const seg = h('div', { cls: 'seg three', role: 'group', 'aria-label': 'How far back' }, ([7, 30, 365] as const).map((n) => h('button', { cls: n === span ? 'on' : '', 'aria-pressed': String(n === span), onclick: () => { span = n; draw(); } }, n === 7 ? 'Week' : n === 30 ? 'Month' : 'This year')));
    if (span === 365) {
      year.ask(); // does nothing when this year is already loaded and current
      root.replaceChildren(h('h1', null, 'Past weather'), seg, ...(year.data ? yearCards(year.data).filter((e): e is HTMLElement => e !== null) : year.failed ? [card('This year', h('p', { cls: 'fine' }, 'This year\'s records are not responding right now. Tap Updated at the top to try again.'))] : [skeleton()]));
      return;
    }
    const days = x.days.slice(-span);
    const water = total(days, 'water'), snow = total(days, 'snow'), ice = total(days, 'ice');
    const snowHere = snows(x.snowYear, snow.sum), iceHere = snowHere || ice.sum > 0, rainName = snowHere ? 'Rain and melted snow' : 'Rain';
    const temps = days.filter((d) => d.high !== null && d.low !== null);
    const counted = days.filter((d) => d.water !== null && d.usualWater !== null);
    const usual = counted.length > span * 0.8 ? counted.reduce((a, d) => a + d.usualWater!, 0) : null;
    const snowKnown = days.filter((d) => d.snow !== null && d.usualSnow !== null);
    const usualSnow = snowKnown.length > span * 0.8 ? snowKnown.reduce((a, d) => a + d.usualSnow!, 0) : null;
    const norms = [usual === null ? '' : `${usual.toFixed(2)} in${(usualSnow ?? 0) >= 0.05 ? ' of rain' : ''}`, usualSnow !== null && usualSnow >= 0.05 ? `${usualSnow.toFixed(1)} in of snow` : ''].filter(Boolean).join(' and ');
    const guessed = days.filter((d) => d.water !== null && !d.gauge).length;
    const main = x.rainFrom[0] && commonest(days);
    const how = x.partial || !x.gridded ? '' : main ? `Measured at rain gauges, mostly one ${away(main)}.${guessed ? ` ${guessed} ${guessed === 1 ? 'day has' : 'days have'} no gauge report and ${guessed === 1 ? 'is' : 'are'} estimated.` : ''}` : guessed ? (x.failed.includes('rain gauge and snow') ? 'Estimated from radar.' : `Estimated from radar, since no reliable rain gauge within ${GAUGE_MILES} miles is reporting.`) : '';
    const all = (n: number): boolean => n === days.length;
    const stat = (art: string, name: string, t: { sum: number; missing: number; trace: boolean }, places: 1 | 2, none: string): HTMLElement =>
      h('div', null, svg(weatherIcon(`/day/${art}`, true), 'w'), h('span', null, name), h('b', null, all(t.missing) ? none : t.trace ? 'Trace' : t.sum ? t.sum.toFixed(places) : '0', all(t.missing) || t.trace ? null : h('small', null, ' in')));
    const failed = x.failed.filter((f) => iceHere || f !== 'ice').map((f) => (snowHere ? f : f.replace(' and snow', '')));
    const gaps = x.partial ? `Loading rain${snowHere ? ', snow and ice' : ''}…` : failed.length ? `Could not load the ${failed.join(' or ')} records. Tap Updated at the top to try again.` : snowHere && snow.missing && !all(snow.missing) ? `Snow is missing for ${snow.missing} ${snow.missing === 1 ? 'day' : 'days'}.` : '';

    const row = (d: HistDay): HTMLElement => {
      const snowy = (d.snow ?? 0) >= 0.1;
      const wet = d.water !== null && d.water >= 0.01;
      // Snow fell, or nobody has said yet and it was cold enough.
      const melted = d.snow === null ? (d.high !== null && d.high <= 34) || (d.seen.includes('Snow') && !d.seen.includes('Rain')) : d.snow > 0;
      const facts: [string, string][] = [
        [rainName, x.partial ? 'Loading…' : inches(d.water, 2)], ...(d.water !== null && x.gridded ? [['Rain source', d.gauge ? `Rain gauge ${away(d.gauge)}` : 'Radar estimate'] as [string, string]] : []), ...(d.gauge && d.estimate !== null ? [['Radar estimate here', inches(d.estimate, 2)] as [string, string]] : []),
        ...(snowHere ? [['Snowfall', x.partial ? 'Loading…' : inches(d.snow, 1)] as [string, string]] : []), ...(d.snow ? [['Snow source', d.snowBy ? `Observer ${away(d.snowBy)}` : 'NOAA estimate'] as [string, string]] : []),
        ...(iceHere ? [[d.iceAt ? `Ice buildup, at an airport ${away(d.iceAt)}` : 'Ice buildup', x.airport ? inches(d.ice, 2) : x.partial ? 'Loading…' : 'No sensor nearby'] as [string, string]] : []),
        ...(d.usualHigh !== null && d.usualLow !== null ? [['Usual high / low', `${deg(d.usualHigh)} / ${deg(d.usualLow)}`] as [string, string]] : [])];
      // On a day with only snow, the melted amount goes under the snow it came from.
      const rainy = d.seen.includes('Rain');
      const fell = snowy ? h('span', null, h('b', null, d.snow!.toFixed(1)), ' in snow', x.gridded && !d.snowBy ? ' (est.)' : '')
        : wet && melted && !x.partial ? h('span', null, d.snow === null ? 'Snow not reported' : 'Trace of snow') : null;
      const rain = wet ? h('span', { cls: melted && !rainy ? 'dim' : '' }, melted && !rainy ? `${d.water!.toFixed(2)} in melted` : [h('b', null, d.water!.toFixed(2)), melted ? ' in rain*' : ' in rain'], x.gridded && !d.gauge ? ' (est.)' : '') : null;
      return h('details', { cls: 'row past', open: openDays.has(d.key), ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) openDays.add(d.key); else openDays.delete(d.key); } },
        h('summary', null,
          h('span', { cls: 'when' }, weekday(noon(d.key), 'UTC'), h('small', null, shortDate(d.key))),
          snowy || (wet && melted) ? svg(weatherIcon('', true, 'snow'), 'w') : wet ? svg(weatherIcon('', true, d.seen.includes('Thunder') ? 'thunder' : 'rain'), 'w') : h('span'),
          h('span', { cls: 'amounts' },
            ...(rainy ? [rain, fell] : [fell, rain]),
            d.ice ? h('span', null, h('b', null, d.ice.toFixed(2)), ' in ice') : null,
            !wet && !snowy && !d.ice ? h('span', { cls: 'dim' }, x.partial ? 'Loading…' : d.water === null ? 'Not in yet' : 'Dry') : null),
          h('span', { cls: 'num' }, h('b', null, d.high === null ? '--' : deg(d.high)), h('small', null, d.low === null ? '' : ` ${deg(d.low)}`)),
          svg(UI.down, 'chev')),
        h('div', { cls: 'row-more' }, d.seen.length ? h('p', null, `Reported at the airport: ${d.seen.join(', ').toLowerCase()}`) : null,
          h('dl', { cls: 'facts one' }, facts.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))))));
    };

    root.replaceChildren(...[
      h('h1', null, 'Past weather'),
      seg,
      card(`${shortDate(days[0]!.key)} to ${shortDate(days[days.length - 1]!.key)}`,
        h('div', { cls: `totals${snowHere ? '' : ' two'}` }, stat('rain', snowHere ? 'Rain*' : 'Rain', water, 2, '--'), snowHere ? stat('snow', 'Snowfall', snow, 1, '--') : null, iceHere ? stat('fzra', 'Ice', ice, 2, '--') : usual === null ? null : h('div', null, h('span', null, 'Usual for these dates'), h('b', null, usual.toFixed(2), h('small', null, ' in')))),
        norms && iceHere ? h('p', { cls: 'usual left' }, 'Usual for these dates: ', h('b', null, norms)) : null,
        h('p', { cls: 'fine' }, `${snowHere ? '*Rain includes melted snow. Snowfall is new snow as it fell. ' : ''}${how} ${gaps}`),
        temps.length ? h('dl', { cls: 'facts' }, [['Warmest', temps.reduce((a, d) => (d.high! > a.high! ? d : a)), 'high'], ['Coldest', temps.reduce((a, d) => (d.low! < a.low! ? d : a)), 'low']].map(([k, d, f]) => h('div', null, h('dt', null, k as string), h('dd', null, deg((d as HistDay)[f as 'high' | 'low']!), h('small', null, ` ${shortDate((d as HistDay).key)}${f === 'low' ? ' night' : ''}`))))) : null),
      water.sum || snow.sum ? card('Day by day', water.sum ? chart(`${rainName}, inches`, days, 'water', 2, (d) => x.gridded && !d.gauge) : null, snow.sum ? chart('Snowfall, inches', days, 'snow', 1, (d) => x.gridded && !d.snowBy) : null) : null,
      temps.length ? card('High and low temperatures', tempChart(days.map((d, i) => ({ name: longDate(noon(d.key), 'UTC'), tick: tick(days, i), t: d.high === null || d.low === null ? null : { high: d.high, low: d.low, usualHigh: d.usualHigh, usualLow: d.usualLow } })))) : null,
      h('section', { cls: 'card list' }, [...days].reverse().map(row)),
      x.partial ? null : card('Where these numbers come from', h('ul', { cls: 'credits' },
        h('li', null, x.gridded ? `Temperature: worked out for ${city.zip ? 'your zip code' : 'the city center'} from nearby weather stations. Each day's low is from the night that followed.` : x.waterFrom ? `Rain and temperature: measured at ${x.waterFrom.name}, ${away(x.waterFrom)}, with rain from a nearby observer when there is one. Each day's low is from the night that followed.` : 'Rain and temperature: unavailable.'),
        x.gridded ? h('li', null, x.rainFrom.length ? `Rain: measured at ${x.rainFrom.length === 1 ? 'a rain gauge' : `${x.rainFrom.length} rain gauges, the nearest`} ${away(x.rainFrom[0]!)}. Days with no report from a reliable gauge within ${GAUGE_MILES} miles use an estimate for this spot from radar and gauges, marked "est."` : `Rain: estimated for this spot from radar and gauges. No reliable gauge within ${GAUGE_MILES} miles is reporting, and radar is usually closer to the truth than a gauge farther away.`) : null,
        !snowHere ? null : h('li', null, x.gridded && !x.snowFrom.length ? `Snow: NOAA's snowfall estimate for this spot, since no reliable observer within ${SNOW_MILES} miles is reporting. Sleet counts as snow.` : x.snowFrom.length ? `Snow: measured by hand by ${x.snowFrom.length === 1 ? 'an observer' : `${x.snowFrom.length} observers, the nearest`} ${away(x.snowFrom[0]!)}${x.snowFrom.length > 1 ? ` and the farthest ${away(x.snowFrom[x.snowFrom.length - 1]!)}` : ''}. Most measure around 7 AM, so amounts are matched to the day most of it fell, which can be off by one. ${x.gridded ? `Days with no report from a reliable observer within ${SNOW_MILES} miles use NOAA's snowfall estimate for this spot, marked "est." ` : ''}Sleet counts as snow.` : 'Snow: no observer nearby is reporting.'),
        !iceHere ? null : h('li', null, x.airport ? `Ice: freezing rain buildup from airport sensors, the nearest ${away(x.airport)}. Not every airport has one, so light icing can be missed. It counts only on days with freezing rain.` : 'Ice: no airport nearby is reporting.')),
        h('p', { cls: 'fine' }, `Early figures that can be corrected later. Collected by the Iowa Environmental Mesonet, with ${snowHere ? 'rain and snow' : 'rain'} from CoCoRaHS volunteers, National Weather Service observers${snowHere ? ', airports and NOAA\'s National Snowfall Analysis' : ' and airports'}. Updated ${ago(x.at)}.`)),
    ].filter((e): e is HTMLElement => e !== null));
  };
  draw();
  return root;
}
