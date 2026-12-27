import { tempStops } from '../colors';
import { h, svg } from '../dom';
import { UI, weatherIcon } from '../icons';
import { ahead, forecastDays, hoursAhead } from '../days';
import type { Hourly, Period, Weather } from '../nws';
import type { Outlook } from '../outlook';
import type { City } from '../store';
import { dayKey, dayName, hourLabel, longDate, sunUp, zoneName } from '../time';
import { brief } from '../summary';
import { gustIn, topSpeed } from '../wind';
import { deg, windArrow } from './common';
import { hourCurve } from './curve';
import { officeNote } from './office';

function zoneNote(city: City, t: number): HTMLElement | null {
  const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return dayKey(t, mine) + hourLabel(t, mine) === dayKey(t, city.tz) + hourLabel(t, city.tz) ? null : h('p', { cls: 'fine zone' }, `Times are local to ${city.name} (${zoneName(t, city.tz)}).`);
}

/** An hour's wind: "NW 15 mph", or "NW 15–25" where the speed is a range and needs the room. */
function breeze({ wind, dir }: Hourly): HTMLElement {
  if (!topSpeed(wind)) return h('span', { cls: 'wind' }, wind ? 'Calm' : '');
  const speed = wind.replace(' mph', '').replace(' to ', '–');
  return h('span', { cls: 'wind' }, windArrow(dir), `${dir} ${speed}`.trim(), speed.includes('–') ? null : h('small', null, ' mph'));
}

const openHours = new Set<number>();

/** Opens one hour and closes the rest, for arriving from the Today tab. */
export function openOnly(t: number): void { openHours.clear(); openHours.add(t); }

let hoursShown = 72;

export function hourlyView(city: City, wx: Weather, rerender: () => void): HTMLElement {
  const t = Date.now();
  const hours = hoursAhead(wx, t);
  const shown = hours.slice(0, hoursShown);
  const groups = new Map<string, Hourly[]>();
  for (const p of shown) { const k = dayKey(p.t, city.tz); const g = groups.get(k); if (g) g.push(p); else groups.set(k, [p]); }
  const row = (p: Hourly): HTMLElement => {
    const facts: [string, string][] = []; // only what the row itself does not already say
    const gust = gustIn(wx.gusts ?? [], p.t, p.end);
    if (gust >= topSpeed(p.wind) + 5) facts.push(['Gusts', `${Math.round(gust)} mph`]);
    if (p.hum !== null) facts.push(['Humidity', `${Math.round(p.hum)}%`]);
    if (p.dew !== null) facts.push(['Dew point', deg(p.dew)]);
    return h('details', { cls: 'row', 'data-t': p.t, open: openHours.has(p.t), ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) openHours.add(p.t); else openHours.delete(p.t); } },
      h('summary', null,
        h('span', { cls: 'when' }, p === hours[0] ? 'Now' : hourLabel(p.t, city.tz)),
        svg(weatherIcon(p.icon, p === hours[0] ? sunUp(Date.now(), city, p.day) : p.day, p.text, p.t, p.force), 'w'),
        h('b', { cls: 'num' }, deg(p.temp)),
        h('span', { cls: p.pop >= 5 ? 'chance' : 'chance low' }, h('i', { style: `width:${p.pop}%` }), h('em', null, `${p.pop}%`)),
        breeze(p),
        svg(UI.down, 'chev')),
      h('div', { cls: 'row-more' }, h('p', null, p.text), !facts.length ? null : h('dl', { cls: 'facts' }, facts.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))))));
  };
  return h('div', { cls: 'view plain' },
    h('h1', null, 'Hourly'), zoneNote(city, t),
    hourCurve(hours, wx.gusts ?? [], wx.amounts, city.tz, wx.snowSeason),
    [...groups.values()].map((g) => h('section', { cls: 'card list' }, h('h2', null, `${dayName(g[0]!.t, t, city.tz)}, ${longDate(g[0]!.t, city.tz).replace(/^\w+, /, '')}`), g.map(row))),
    hours.length > hoursShown ? h('button', { cls: 'btn wide', onclick: () => { hoursShown += 48; rerender(); } }, 'Show 48 more hours') : null,
    officeNote(city, wx));
}

const openDays = new Set<string>();

/** Each row is a day's high, then the low of the night that follows. */
export function dailyView(city: City, wx: Weather, outlook: Outlook | null, outlookFailed: boolean): HTMLElement {
  const t = Date.now();
  const days = forecastDays(wx, outlook, t, city.tz);
  const far = days.findIndex((d) => d.rough);
  const temps = days.flatMap((d) => [d.day?.temp, d.night?.temp]).filter((v): v is number => v !== undefined);
  const lo = Math.min(...temps), span = Math.max(1, Math.max(...temps) - lo);
  const part = (label: string, p: Period | null) => {
    if (!p) return null;
    const { words, facts } = brief(p);
    const said = facts.replace(' mph', '\u00a0mph').replace('gusts to ', 'gusts\u00a0to\u00a0'), wind = /^(.*\bWind )([NESW]{1,3})( .*)$/.exec(said);
    return h('div', { cls: 'part' }, svg(weatherIcon(p.icon, p.day, p.text, p.t, p.force), 'w'),
      h('div', null, h('h3', null, `${label} ${deg(p.temp)}`), h('p', null, words), facts ? h('p', { cls: 'fine' }, wind ? [wind[1]!, h('span', { cls: 'nowrap' }, windArrow(p.dir), wind[2]!), wind[3]!] : said) : null));
  };
  return h('div', { cls: 'view plain' },
    h('h1', null, `${far > 0 ? 14 : 7}-day forecast`), zoneNote(city, t),
    h('section', { cls: 'card list' }, days.flatMap((d, i) => {
      const { p, pop } = ahead(d, t);
      const a = d.night?.temp ?? d.day!.temp, b = d.day?.temp ?? d.night!.temp;
      const l = Math.min(a, b), r = Math.max(a, b);
      const key = `${city.id}:${dayKey(d.t, city.tz)}`;
      const row = h('details', { cls: d.rough ? 'row day rough' : 'row day', open: openDays.has(key), ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) openDays.add(key); else openDays.delete(key); } },
        h('summary', null,
          h('span', { cls: 'when' }, i === 0 && !d.day ? 'Tonight' : dayName(d.t, t, city.tz), h('small', null, longDate(Math.max(d.t, i === 0 ? t : 0), city.tz).replace(/^\w+, /, ''))),
          h('span', { cls: 'day-art' }, svg(weatherIcon(p.icon, p.day, p.text, p.t, p.force), 'w'), pop >= 5 ? h('span', { cls: 'pop' }, `${pop}%`) : null),
          h('b', { cls: 'num', 'aria-label': d.day ? `High ${deg(d.day.temp)}` : '' }, d.day ? deg(d.day.temp) : '--'),
          h('span', { cls: 'num dim', 'aria-label': d.night ? `Low that night ${deg(d.night.temp)}` : '' }, d.night ? deg(d.night.temp) : '--'),
          h('span', { cls: 'range' }, h('i', { style: `left:${((l - lo) / span) * 100}%;right:${100 - ((r - lo) / span) * 100}%;background:linear-gradient(90deg,${tempStops(l, r).map(([at, c]) => `${c} ${Math.round(at * 100)}%`).join(',')})` })),
          svg(UI.down, 'chev')),
        h('div', { cls: 'row-more' }, part('High', d.day), part('Low that night', d.night)));
      return i === far && far > 0 ? [h('p', { cls: 'rough-note' }, h('b', null, 'Looking further ahead'), 'An early outlook, less certain than the days above. Expect changes.'), row] : [row];
    })),
    far < 0 && outlookFailed ? h('p', { cls: 'fine center' }, 'Days 8 to 14 are not responding right now.') : null,
    officeNote(city, wx));
}
