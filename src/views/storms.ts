import { nextStorm, stormLine, type Storm } from '../amounts';
import type { UvHour } from '../air';
import { h } from '../dom';
import type { Now } from '../nws';
import { headline, type Soon } from '../nowcast';
import { RISKS, riskDayName, threatLine, type Risk, type RiskDay } from '../risk';
import { hourLabel, weekday } from '../time';
import { uvDay, uvLevel } from '../uv';
import { card } from './common';

/** Rain or snow over the next three hours, at the top of Today. Nothing when it is dry. */
export function soonBox(s: Soon, now: Now | null, tz: string): HTMLElement | null {
  const x = headline(s, now, tz);
  if (!x) return null;
  return h('section', { cls: 'soon', 'aria-label': 'Next three hours' }, h('h2', null, x.title), h('p', null, x.detail),
    x.chart ? [
      h('div', { cls: 'soon-bars', 'aria-hidden': 'true' }, s.bars.map((b) => h('i', b.dbz ? { style: `height:${Math.min(100, Math.max(14, ((b.dbz - 8) / 47) * 100)).toFixed(0)}%;background:${b.color}` } : null))),
      h('div', { cls: 'soon-ticks', 'aria-hidden': 'true' }, ['Now', '1 hr', '2 hr', '3 hr'].map((v) => h('span', null, v)))] : []);
}

const amount = (v: number, places: 1 | 2): string => (v < 0.5 / 10 ** places ? '' : v.toFixed(places));

export function stormCard(all: Parameters<typeof nextStorm>[0] | undefined, now: number, tz: string): HTMLElement | null {
  const s: Storm | null = all ? nextStorm(all, now, tz) : null;
  if (!s) return null;
  const water = s.snow >= 0.05 || s.ice >= 0.005 ? 'Rain*' : 'Rain';
  const stat = (name: string, v: number, places: 1 | 2): HTMLElement => h('div', null, h('span', null, name), h('b', null, amount(v, places) || '0', h('small', null, ' in')));
  const cell = (v: number, places: 1 | 2): HTMLElement => { const x = amount(v, places); return x ? h('td', null, h('b', null, `${x} in`)) : h('td', { cls: 'dim' }, 'None'); };
  return card('Storm totals ahead', h('p', { cls: 'lead' }, stormLine(s, now, tz)),
    h('div', { cls: 'totals' }, stat('Snow', s.snow, 1), stat('Ice', s.ice, 2), stat(water, s.water, 2)),
    s.days.length > 1 ? h('table', { cls: 'storm-days' }, h('thead', null, h('tr', null, h('th', null, h('span', { cls: 'sr' }, 'Day')), h('th', null, 'Snow'), h('th', null, 'Ice'), h('th', null, water))),
      h('tbody', null, s.days.map((d) => h('tr', null, h('th', { scope: 'row' }, weekday(d.t, tz)), cell(d.snow, 1), cell(d.ice, 2), cell(d.water, 2))))) : null,
    h('p', { cls: 'fine' }, `${water === 'Rain' ? '' : '*Includes melted snow and ice. '}National Weather Service forecast for this spot. Amounts often change as a storm gets closer.`));
}

export function riskCard(r: Risk | null, now: number, tz: string): HTMLElement | null {
  const days = r?.days.filter((d) => d.end > now) ?? [];
  const lead = days.find((d) => d.level > 0);
  if (!lead) return null;
  const x = RISKS[lead.level - 1]!;
  const row = (d: RiskDay): HTMLElement => {
    const k = RISKS[d.level - 1];
    return h('div', { cls: 'risk-row' }, h('span', null, riskDayName(d, now, tz)), k ? h('span', { cls: 'risk-chip', style: `--c:${k.color}` }, k.name) : h('span', { cls: 'dim' }, 'No severe risk'));
  };
  return card('Severe storm outlook', h('p', { cls: 'lead' }, `${riskDayName(lead, now, tz)}: ${x.name} risk, level ${lead.level} of 5`),
    h('p', { cls: 'fine' }, `${x.about} ${threatLine(lead)}`.trim()),
    h('div', { cls: 'risk-scale', 'aria-hidden': 'true' }, RISKS.map((k, i) => h('span', { cls: i + 1 === lead.level ? 'on' : '', style: `--c:${k.color}` }, h('i'), k.name))),
    h('div', null, days.filter((d) => d !== lead).map(row)),
    h('p', { cls: 'fine' }, 'From NOAA\'s Storm Prediction Center. This is an outlook for the area, not a warning.'));
}

export function uvCard(all: UvHour[] | undefined, now: number, tz: string): HTMLElement | null {
  const d = all ? uvDay(all, now, tz) : null;
  if (!d) return null;
  const peak = Math.round(d.peak.uv);
  const every = Math.max(1, Math.ceil(d.hours.length / 5));
  const top = Math.max(8, d.peak.uv);
  return card(d.today ? 'UV index' : 'UV index tomorrow',
    h('div', { cls: 'uv-head' }, h('p', { cls: 'lead' }, peak < 3 ? `${peak}, low all day` : `${peak}, ${uvLevel(d.peak.uv).name} at ${hourLabel(d.peak.t, tz)}`), d.now !== null ? h('span', { cls: 'dim' }, `Now ${Math.round(d.now)}`) : null),
    h('p', { cls: 'fine' }, d.advice),
    h('div', { cls: 'uv-bars', role: 'img', 'aria-label': `UV by hour, peaking at ${peak}` }, d.hours.map((x, i) => h('span', null, h('i', { style: `height:${Math.max(3, (x.uv / top) * 64).toFixed(0)}px;--c:${uvLevel(x.uv).color}` }), h('em', null, i % every === 0 ? hourLabel(x.t, tz) : '')))));
}
