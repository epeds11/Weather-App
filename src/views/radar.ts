import { clamp, h, svg } from '../dom';
import { UI, weatherIcon } from '../icons';
import type { Weather } from '../nws';
import { TYPES, legendCss } from '../radar/palette';
import type { RadarMap } from '../radar/map';
import type { City } from '../store';
import { HOUR, MIN, clock, hourLabel, weekday } from '../time';
import { deg, showAlerts } from './common';

const TYPE_KEY = 'the-weather.types';
const bar = (css: string) => h('i', { style: `background:${css}` });

/** Forecast radar covers the lower 48 states only. */
export const inCoverage = (c: City): boolean => c.lat > 24 && c.lat < 50 && c.lon > -125.500 && c.lon < -66;

export class RadarView {
  readonly slot = h('div', { cls: 'radar-slot' });
  private play = h('button', { cls: 'play', 'aria-label': 'Play' }, svg(UI.play));
  private time = h('b', { cls: 'r-time' });
  private kind = h('span', { cls: 'r-kind' });
  private rel = h('span', { cls: 'r-rel' });
  private note = h('p', { cls: 'r-note', role: 'status' });
  private info = h('p', { cls: 'r-info' });
  private strip = h('div', { cls: 'r-strip' });
  private track = h('div', { cls: 'track', role: 'slider', tabindex: '0', 'aria-label': 'Radar time' });
  private loaded = h('canvas', { cls: 'loaded', width: '360', height: '4', 'aria-hidden': 'true' });
  private thumb = h('i', { cls: 'thumb' });
  private nowMark = h('i', { cls: 'now-mark' }, h('em', null, 'Now'));
  private ticks = h('div', { cls: 'ticks', 'aria-hidden': 'true' });
  private live = h('button', { cls: 'chip', onclick: () => this.radar.player.goLive() }, 'Now');
  private warn = h('button', { cls: 'icon-btn float on', 'aria-label': 'Show warnings', 'aria-pressed': 'true' }, svg(UI.warn));
  private legend = h('div', { cls: 'legend' });
  private types = h('button', { cls: 'switch', role: 'switch' }, h('span', null, 'Rain / snow'), h('i'));
  private typed = localStorage.getItem(TYPE_KEY) !== '0';
  private drawnLegend = '';
  private drawnLoaded = '';
  private drawnTicks = 0;
  readonly el: HTMLElement;

  constructor(private radar: RadarMap, private tz: () => string, private retry: () => void) {
    const L = radar.loader;
    this.play.addEventListener('click', () => radar.player.toggle());
    this.warn.addEventListener('click', () => {
      const on = !this.warn.classList.contains('on');
      this.warn.classList.toggle('on', on);
      this.warn.setAttribute('aria-pressed', String(on));
      radar.toggleAlerts(on);
    });
    const setTyped = (on: boolean): void => {
      this.typed = on;
      this.types.setAttribute('aria-checked', String(on));
      this.types.setAttribute('aria-label', 'Show rain, snow, sleet and ice in different colors');
      L.setTyped(on);
      this.update();
    };
    this.types.addEventListener('click', () => {
      setTyped(!this.typed);
      try { localStorage.setItem(TYPE_KEY, this.typed ? '1' : '0'); } catch { /* the choice just will not be remembered */ }
    });
    radar.onAlertTap = (a) => showAlerts(a, this.tz());
    this.track.append(h('i', { cls: 'bar past' }), h('i', { cls: 'bar next' }), this.loaded, this.nowMark, this.thumb);
    let down = false;
    let resume = false;
    const to = (e: PointerEvent) => {
      const r = this.track.getBoundingClientRect();
      const { start, end } = L.timeline;
      radar.player.seek(start + clamp((e.clientX - r.left) / r.width, 0, 1) * (end - start));
    };
    this.track.addEventListener('pointerdown', (e) => { down = true; resume = radar.player.playing; radar.player.pause(); this.track.setPointerCapture(e.pointerId); to(e); });
    this.track.addEventListener('pointermove', (e) => { if (down) to(e); });
    const up = () => { if (down && resume) radar.player.play(); down = false; };
    this.track.addEventListener('pointerup', up);
    this.track.addEventListener('pointercancel', up);
    this.track.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: -15, ArrowDown: -15, ArrowRight: 15, ArrowUp: 15, PageDown: -60, PageUp: 60 }[e.key];
      if (d) { e.preventDefault(); radar.player.pause(); radar.player.seek(radar.player.t + d * MIN); }
      if (e.key === 'Home') radar.player.goLive();
    });
    this.el = h('div', { cls: 'view radar' }, this.slot,
      h('div', { cls: 'r-side' }, this.warn, h('button', { cls: 'icon-btn float', 'aria-label': 'Center on city', onclick: () => radar.recenter() }, svg(UI.target))),
      h('div', { cls: 'r-panel' }, this.strip, this.note,
        h('div', { cls: 'r-head' }, this.play, h('div', { cls: 'r-when' }, h('div', null, this.time, this.kind), this.rel), this.live),
        h('div', { cls: 'track-wrap' }, this.track, this.ticks),
        h('div', { cls: 'legend-row' }, this.legend, this.types),
        this.info));
    setTyped(this.typed);
  }

  /** Height of the controls, so the map can center the city in the space above them. */
  get covered(): number { return this.el.querySelector<HTMLElement>('.r-panel')?.offsetHeight ?? 0; }

  conditions(city: City, wx: Weather | null): void {
    const t = Date.now();
    const p = wx?.hourly.find((x) => x.end > t);
    const temp = wx?.now?.temp ?? p?.temp;
    this.strip.replaceChildren(...(temp === undefined ? [] : [
      svg(weatherIcon(wx?.now?.icon || p?.icon || '', p?.day ?? true, wx?.now?.text || p?.text), 'w'),
      h('b', null, deg(temp)), h('span', null, wx?.now?.text || p?.text || ''),
      h('span', { cls: 'dim' }, p ? `${p.pop}% chance of rain or snow this hour` : '')]));
    this.el.classList.toggle('uncovered', !inCoverage(city));
  }

  update(): void {
    if (!this.el.isConnected) return;
    const { loader: L, player: P } = this.radar;
    const tl = L.timeline;
    const span = tl.end - tl.start;
    const pct = (t: number) => clamp((t - tl.start) / span, 0, 1) * 100;
    const past = P.t <= tl.latest;
    const shown = past ? Math.min(tl.latest, Math.round(P.t / (5 * MIN)) * 5 * MIN) : Math.max(tl.latest + 5 * MIN, Math.round(P.t / (5 * MIN)) * 5 * MIN);
    const other = weekday(shown) !== weekday(tl.now) ? `${weekday(shown)} ` : '';
    set(this.time, other + clock(shown));
    set(this.kind, past ? 'Observed' : 'Forecast');
    this.kind.classList.toggle('fc', !past);
    const m = Math.round((shown - tl.now) / (5 * MIN)) * 5; // relative to the clock, not to the newest scan
    const a = Math.abs(m), hrs = Math.floor(a / 60);
    set(this.rel, shown === tl.latest ? 'Latest radar' : m === 0 ? 'About now' : `${[hrs ? `${hrs} hr` : '', a % 60 ? `${a % 60} min` : ''].filter(Boolean).join(' ')} ${m < 0 ? 'ago' : 'ahead'}`);
    const look = !this.typed ? 'plain' : past && L.typeUnknown(P.t) ? 'unknown' : 'types';
    if (look !== this.drawnLegend) {
      this.drawnLegend = look;
      this.legend.replaceChildren(...(look === 'types'
        ? TYPES.map((k) => h('div', null, bar(legendCss(k.scale)), h('span', null, k.name)))
        : [h('div', null, bar(legendCss()), h('span', { cls: 'ends' }, h('span', null, 'Light'), look === 'unknown' ? h('span', null, 'Type unavailable') : null, h('span', null, 'Heavy')))]));
    }
    this.thumb.style.left = `${pct(P.t)}%`;
    this.nowMark.style.left = `${pct(tl.now)}%`;
    this.track.style.setProperty('--now', `${pct(tl.now)}%`);
    this.track.setAttribute('aria-valuemin', '-360'); this.track.setAttribute('aria-valuemax', '720'); this.track.setAttribute('aria-valuenow', String(m));
    this.track.setAttribute('aria-valuetext', `${clock(shown)}, ${past ? 'observed' : 'forecast'}`);
    if (this.play.dataset.on !== String(P.playing)) {
      this.play.dataset.on = String(P.playing);
      this.play.replaceChildren(svg(P.playing ? UI.pause : UI.play));
      this.play.setAttribute('aria-label', P.playing ? 'Pause' : 'Play');
    }
    this.live.classList.toggle('hidden', P.live);

    const n = L.readyFrames().length;
    // Once loading stops, anything not loaded counts, whether the server lacked it or the connection dropped.
    const miss = tl.frames.filter((f) => (L.settled ? !L.readyFrames().includes(f) : L.isMissing(f))).length;
    if (this.el.classList.contains('uncovered')) this.say('Radar here covers the lower 48 states only.');
    else if (!navigator.onLine) this.say(n ? 'You are offline. Showing radar that already loaded.' : 'You are offline. Radar needs a connection.');
    else if (L.offline) this.say('The radar server is not responding.', true);
    else if (!n || P.waiting) this.say('Loading radar…');
    else this.say('');
    const state = [`Radar ${clock(tl.latest)}`, L.run ? `Forecast run ${hourLabel(L.run)}` : '', !L.settled ? (L.busy ? `Loading ${Math.round(L.progress * 100)}%` : '') : miss ? `${miss} missing ${miss === 1 ? 'frame' : 'frames'} skipped` : 'All frames loaded'];
    set(this.info, state.filter(Boolean).join('  •  '));

    const key = `${tl.now}|${n}|${miss}|${L.run}`;
    if (key !== this.drawnLoaded) {
      this.drawnLoaded = key;
      const c = this.loaded.getContext('2d')!;
      c.clearRect(0, 0, 360, 4);
      c.fillStyle = 'rgba(255,255,255,.85)';
      for (const f of L.readyFrames()) c.fillRect((pct(f.t) / 100) * 360 - 1, 0, 2, 4);
    }
    if (this.drawnTicks !== tl.now) {
      this.drawnTicks = tl.now;
      const marks: HTMLElement[] = [];
      for (let t = Math.ceil(tl.start / HOUR) * HOUR; t <= tl.end; t += HOUR) {
        if (new Date(t).getHours() % 3) continue;
        const x = pct(t);
        if (x > 3 && x < 97) marks.push(h('span', { style: `left:${x}%` }, hourLabel(t)));
      }
      this.ticks.replaceChildren(...marks);
    }
  }
  private said = '';
  private say(msg: string, retry = false): void {
    if (msg === this.said) return;
    this.said = msg;
    this.note.replaceChildren(...(msg ? [h('span', null, msg), ...(retry ? [h('button', { cls: 'chip', onclick: this.retry }, 'Try again')] : [])] : []));
  }
}
function set(el: HTMLElement, s: string): void { if (el.textContent !== s) el.textContent = s; }
