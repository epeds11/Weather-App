import { levelOf, airDays, type Air } from '../air';
import { h, svg } from '../dom';
import { UI, WIND, condition, weatherIcon } from '../icons';
import { ahead, forecastDays, hoursAhead } from '../days';
import type { Weather } from '../nws';
import type { Outlook } from '../outlook';
import { placeName, type City } from '../store';
import { goldenLight, sceneFor, type Scene } from '../sky';
import { compared, comingUp } from '../coming';
import { windNote } from '../wind';
import { brief, firstWords, rainSummary } from '../summary';
import { HOUR, ago, dayName, hourLabel, sunTimes } from '../time';
import { alertRow, card, deg, more, windArrow } from './common';
import type { Soon } from '../nowcast';
import type { Risk } from '../risk';
import { officeNote } from './office';
import { sunMoonCard } from './sunmoon';
import { riskCard, soonBox, stormCard, uvCard } from './storms';

/** How much of the sunrise and sunset color gets through each kind of sky. */
const CLEARNESS: Partial<Record<ReturnType<typeof condition>, number>> = { cloudy: 0.55, showers: 0.6, snow: 0.5, fog: 0.4, rain: 0.3, mix: 0.3, storm: 0.15 };
export interface TodayCtx { city: City; wx: Weather; /** Yesterday's high there, once History has it. */ yesterday: number | null; outlook: Outlook | null; air: Air | null; airFailed: boolean; soon: Soon | null; risk: Risk | null; go: (tab: string) => void; goHour: (t: number) => void; radarSlot: HTMLElement }

/** The weather right now, which sets the sky behind every tab. */
export function skyNow(city: City, wx: Weather): { name: string; scene: Scene; gold: number } {
  const t = Date.now();
  const at = wx.now ?? null, hour = wx.hourly.find((p) => p.end > t);
  const sun = sunTimes(t, city.lat, city.lon);
  const day = sun ? t > sun.rise && t < sun.set : (hour?.day ?? true);
  const text = at?.text || hour?.text || '';
  const kind = condition(at?.icon || hour?.icon || '', text);
  const gold = goldenLight(t, sun) * (CLEARNESS[kind] ?? 1);
  return { name: `sky-${kind}-${day ? 'day' : 'night'}`, scene: sceneFor(kind, text, day, at?.wind ?? null, at?.dir ?? '', gold), gold };
}

let fitter: ResizeObserver | null = null;
/** Lets the current weather grow to fill the space the phone, warnings and rain notes leave. */
function fit(box: HTMLElement): HTMLElement {
  fitter ??= new ResizeObserver((all) => {
    for (const { target, contentRect: { width, height } } of all) {
      const el = target as HTMLElement;
      el.classList.toggle('big', height >= 225);
      el.classList.toggle('roomy', height >= 305);
      el.style.setProperty('--hh', `${height}px`);
      el.style.setProperty('--hw', `${width}px`);
      // On a busy day the words need the room. The temperature gets a little smaller, then the forecast sentence goes.
      const row = el.firstElementChild as HTMLElement;
      const needs = (): number => {
        const all = [...row.children].map((c) => c.getBoundingClientRect()).filter((r) => r.height);
        return Math.max(...all.map((r) => r.bottom)) - Math.min(...all.map((r) => r.top)) + parseFloat(getComputedStyle(row).paddingBottom);
      };
      const fits = (size: number): boolean => { el.style.setProperty('--shrink', String(size)); return needs() <= height; };
      // With warnings and rain on screen as well, there may be no room left to give. Then the box grows instead of overlapping.
      if (height < 225) { fits(1); const tall = Math.ceil(needs()); if (tall > height + 1) el.style.minHeight = `${Math.min(tall, 200)}px`; continue; }
      if ([1, 0.92, 0.84, 0.76].some(fits)) continue;
      el.classList.remove('roomy');
      [1, 0.9, 0.8, 0.7, 0.6, 0.5].some(fits);
    }
  });
  fitter.observe(box);
  return box;
}

export function todayView({ city, wx, yesterday, outlook, air, airFailed, soon, risk, go, goHour, radarSlot }: TodayCtx): HTMLElement {
  const t = Date.now();
  const tz = city.tz;
  const now = wx.now;
  const hours = hoursAhead(wx, t);
  const alerts = wx.alerts.filter((a) => a.ends > t); // saved ones may have run out since
  const days = forecastDays(wx, outlook, t, tz);
  const today = days[0];
  const sun = sunTimes(t, city.lat, city.lon);
  const isDay = sun ? t > sun.rise && t < sun.set : (hours[0]?.day ?? true);
  const text = now?.text || hours[0]?.text || '';
  const icon = now?.icon || hours[0]?.icon || '';
  const hi = today?.day?.temp;
  const lo = today?.night?.temp;
  const falling = soon ? soonBox(soon, now, tz) : null;
  const summary = falling ? '' : rainSummary(wx.hourly, t, tz, !!soon);
  // What to expect next, from the forecasters. It shows where there is room, and leaves out the high, low and wind given just above.
  const next = wx.daily.find((p) => p.end > t + HOUR);
  const given = next && next.temp === (next.day ? hi : lo); // after midnight, the night still under way has its own low
  const expect = next ? firstWords(`${given ? '' : `${next.day ? 'High' : 'Low'} ${deg(next.temp)}. `}${brief(next).words}`) : '';

  const versus = compared(days, yesterday, t, tz);
  const coming = falling || summary ? '' : comingUp(wx.hourly, days, t, tz);

  const wind = windNote(wx.hourly, wx.gusts ?? [], now, t, tz);

  const hero = h('header', { cls: 'hero' },
    fit(h('div', { cls: 'hero-box' }, h('div', { cls: 'hero-row' },
      h('div', { cls: now && deg(now.temp).length > 3 ? 'temp long' : 'temp' }, now ? deg(now.temp) : '--'),
      h('div', { cls: 'hero-art' }, svg(weatherIcon(icon, isDay, text))),
      h('div', { cls: 'hero-text' },
        h('div', { cls: /\S{12}/.test(text) ? 'phrase tight' : 'phrase' }, text || 'Conditions unavailable'),
        h('div', { cls: 'hilo' }, [hi !== undefined ? `Day ${deg(hi)}` : null, lo !== undefined ? `Night ${deg(lo)}` : null].filter(Boolean).join('  •  ')),
        now ? h('div', { cls: 'feels' }, `Feels like ${deg(now.feels)}`) : null,
      ),
      versus || wind ? h('div', { cls: 'extras' }, versus ? h('div', { cls: `versus ${versus.diff > 0 ? 'warm' : 'cool'}` }, versus.text) : null, wind ? h('button', { cls: `windy w${wind.level}`, onclick: () => go('hourly') }, svg(WIND, 'w'),
        h('span', null, wind.title ? h('b', null, wind.title) : null, h('span', { cls: 'wind-now' }, windArrow(wind.dir), wind.dir ? h('span', { cls: 'sr' }, `From ${wind.dir}, `) : null, [wind.now, wind.gust].filter(Boolean).join(', ')))) : null) : null,
      next ? h('button', { cls: 'next', onclick: () => go('daily') }, h('b', null, `${next.name}: `), expect) : null,
    ))),
    falling ?? (summary ? h('p', { cls: 'summary' }, summary) : coming ? h('button', { cls: 'summary coming', onclick: () => go('daily') }, h('span', null, 'Next up: '), coming) : null));

  const strip = h('div', { cls: 'strip hours' }, hours.slice(0, 24).map((p, i) =>
    h('button', { cls: 'slot', onclick: () => goHour(p.t) },
      h('span', { cls: 'dim' }, i === 0 ? 'Now' : hourLabel(p.t, tz)), svg(weatherIcon(p.icon, p.day, p.text), 'w'),
      h('b', null, deg(p.temp)), h('span', { cls: p.pop >= 5 ? 'pop' : 'pop low', 'aria-label': `${p.pop}% chance of rain or snow` }, `${p.pop}%`))));

  const week = h('div', { cls: 'strip', role: 'list' }, days.slice(0, 6).map((d) => {
    const { p, pop } = ahead(d, t);
    return h('div', { cls: 'slot', role: 'listitem' },
      h('span', { cls: 'dim' }, d.day ? dayName(d.day.t, t, tz).replace('Tomorrow', 'Tmrw') : 'Tonight'), svg(weatherIcon(p.icon, p.day, p.text), 'w'),
      h('b', null, d.day ? deg(d.day.temp) : '--'), h('span', { cls: 'dim' }, d.night ? deg(d.night.temp) : '--'), h('span', { cls: 'pop' }, pop >= 5 ? `${pop}%` : '\u00a0'));
  }));

  const facts: [string, string | Node][] = [];
  if (now) {
    if (now.wind !== null) facts.push(['Wind', now.wind < 1 ? 'Calm' : h('span', null, windArrow(now.dir), `${now.dir} ${Math.round(now.wind)} mph`.trim())]);
    if (now.gust !== null) facts.push(['Gusts', `${Math.round(now.gust)} mph`]);
    if (now.hum !== null) facts.push(['Humidity', `${Math.round(now.hum)}%`]);
    if (now.dew !== null) facts.push(['Dew point', deg(now.dew)]);
    if (now.pressure !== null) facts.push(['Pressure', `${now.pressure.toFixed(2)} in`]);
    if (now.vis !== null) facts.push(['Visibility', `${now.vis >= 9.9 ? '10+' : now.vis.toFixed(1)} mi`]);
  }

  const lv = air?.aqi != null ? levelOf(air.aqi) : null;
  const tomorrow = air ? airDays(air.hours, tz).find((d) => dayName(d.t, t, tz) === 'Tomorrow') : undefined;

  const preview = card('Radar', h('div', { cls: 'preview-box' }, radarSlot, h('button', { cls: 'cover', 'aria-label': 'Open radar', onclick: () => go('radar') }, h('span', { cls: 'pill' }, 'Open radar', svg(UI.right)))));

  const place = facts.length ? card(`Right now in ${placeName(city)}`, h('dl', { cls: 'facts' }, facts.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v)))),
    now ? h('p', { cls: 'fine' }, now.estimated ? 'No nearby station has reported lately, so these come from the forecast.' : `Measured at ${now.station}, ${ago(now.t)}${t - now.t > 1.5 * HOUR ? ' (older than usual)' : ''}.`) : null) : null;

  return h('div', { cls: 'view today' },
    // Fills the first screen, with the coming hours along the bottom and open sky around the current weather.
    h('div', { cls: 'first' },
      hero,
      // One line for warnings keeps the coming hours on the first screen. Tapping it lists them all.
      alerts.length ? h('div', { cls: 'alerts' }, alertRow(alerts[0]!, tz, alerts)) : null,
      hours.length ? card('Next 24 hours', strip) : null),
    place,
    preview,
    stormCard(wx.amounts, t, tz),
    riskCard(risk, t, tz),
    days.length ? card('Coming days', week, more('Full daily forecast', () => go('daily'))) : null,
    uvCard(air?.uv, t, tz),
    sunMoonCard(city, t),
    wx.office ? card('Your local forecasters', ...officeNote(city, wx)) : null,
    lv && air
      ? card('Air quality', h('div', { cls: 'air-mini' }, h('span', { cls: 'aqi', style: `--c:${lv.color}` }, String(Math.round(air.aqi!))), h('div', null, h('b', null, lv.name), h('small', null, tomorrow ? `Tomorrow peaks near ${Math.round(tomorrow.peak.aqi)} (${levelOf(tomorrow.peak.aqi).name.toLowerCase()})` : 'Estimated for your area'))), more('Past week and forecast', () => go('air')))
      : airFailed ? card('Air quality', h('p', { cls: 'fine' }, 'Air quality is unavailable right now.')) : null);
}
