import { clamp, h, svg } from '../dom';
import { UI } from '../icons';
import { TYPES, legendCss } from '../radar/palette';
import type { Layer, RadarMap } from '../radar/map';
import { STRENGTHS } from '../radar/storms';
import { inLower48, readSaved, save, type City } from '../store';
import { HOUR, MIN, clock, hourLabel, hourOf, weekday, zoneName } from '../time';
import { showAlerts } from './common';
import { showStorm, strengthName } from './cyclone';

const LAYERS: { id: Layer; name: string; icon: string; latest: string; note: string }[] = [
  { id: 'radar', name: 'Radar', icon: UI.radar, latest: 'Latest radar', note: '' },
  { id: 'clouds', name: 'Clouds', icon: UI.cloud, latest: 'Latest satellite picture', note: 'Past clouds are from satellite, and higher clouds look brighter. The forecast shows how much of the sky will be covered.' },
  { id: 'temp', name: 'Temperature', icon: UI.temp, latest: 'Latest readings', note: 'Zoom in to see more stations. The forecast is for the same spots.' },
  { id: 'wind', name: 'Wind', icon: UI.breeze, latest: 'Latest readings', note: 'Miles per hour. Arrows point the way the wind is blowing. The forecast is for the same spots.' },
];
const BOXES_KEY = 'the-weather.alert-boxes';
const STORMS_KEY = 'the-weather.hurricane-tracks';
const KEY_KEY = 'the-weather.color-key';
const bar = (css: string) => h('i', { style: `background:${css}` });

export class RadarView {
  readonly slot = h('div', { cls: 'radar-slot' });
  private play = h('button', { cls: 'play', 'aria-label': 'Play' }, svg(UI.play));
  private time = h('b', { cls: 'r-time' });
  private kind = h('span', { cls: 'r-kind' });
  private rel = h('span', { cls: 'r-rel' });
  private note = h('p', { cls: 'r-note', role: 'status' });
  private track = h('div', { cls: 'track', role: 'slider', tabindex: '0', 'aria-label': 'Radar time' });
  private loaded = h('canvas', { cls: 'loaded', width: '360', height: '4', 'aria-hidden': 'true' });
  private thumb = h('i', { cls: 'thumb' });
  private nowMark = h('i', { cls: 'now-mark' }, h('em', null, 'Now'));
  private ticks = h('div', { cls: 'ticks', 'aria-hidden': 'true' });
  private live = h('button', { cls: 'chip', onclick: () => this.radar.active.player.goLive() }, 'Now');
  private legend = h('div', { cls: 'legend' });
  private boxes = this.toggle('Alert areas', BOXES_KEY, true, (on) => this.radar.toggleAlerts(on));
  private storms = this.toggle('Hurricanes', STORMS_KEY, true, (on) => { this.radar.toggleStorms(on); this.stormsOn = on; this.update(); });
  private stormsOn = true;
  private stormInfo = h('div', { cls: 'storm-info' });
  private stormCard = h('div', { cls: 'storm-card', hidden: true, role: 'status' });
  private drawnStorms = '';
  private keySwitch = this.toggle('Color key on the radar', KEY_KEY, false, (on) => { this.showKey = on; });
  private showKey = false;
  private controls: HTMLElement;
  private picker = h('div', { cls: 'r-picker' });
  private picking = false;
  private drawnLegend = '';
  private drawnLoaded = '';
  private drawnTicks = '';
  readonly el: HTMLElement;

  constructor(private radar: RadarMap, private tz: () => string, private retry: () => void) {
    this.play.addEventListener('click', () => radar.active.player.toggle());
    radar.onAlertTap = (a) => showAlerts(a, this.tz());
    this.track.append(h('i', { cls: 'bar past' }), h('i', { cls: 'bar next' }), this.loaded, this.nowMark, this.thumb);
    let down = false;
    let resume = false;
    const to = (e: PointerEvent) => {
      const r = this.track.getBoundingClientRect();
      const { start, end } = radar.active.loader.timeline;
      radar.active.player.seek(start + clamp((e.clientX - r.left) / r.width, 0, 1) * (end - start));
    };
    this.track.addEventListener('pointerdown', (e) => { down = true; resume = radar.active.player.playing; radar.active.player.pause(); this.track.setPointerCapture(e.pointerId); to(e); });
    this.track.addEventListener('pointermove', (e) => { if (down) to(e); });
    const up = () => { if (down && resume) radar.active.player.play(); down = false; };
    this.track.addEventListener('pointerup', up);
    this.track.addEventListener('pointercancel', up);
    this.track.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: -15, ArrowDown: -15, ArrowRight: 15, ArrowUp: 15, PageDown: -60, PageUp: 60 }[e.key];
      const p = radar.active.player;
      if (d) { e.preventDefault(); p.pause(); p.seek(p.t + d * MIN * (radar.shown === 'temp' || radar.shown === 'wind' ? 4 : 1)); } // whole hours, where that is all there is
      if (e.key === 'Home') p.goLive();
    });
    this.controls = h('div', null, this.note,
      h('div', { cls: 'r-head' }, this.play, h('div', { cls: 'r-when' }, h('div', null, this.time, this.kind), this.rel), this.live),
      h('div', { cls: 'track-wrap' }, this.track, this.ticks),
      this.legend);
    this.el = h('div', { cls: 'view radar' }, this.slot, this.stormCard,
      h('div', { cls: 'r-side' }, h('button', { cls: 'icon-btn float', 'aria-label': 'Map layers', onclick: () => this.pick(!this.picking) }, svg(UI.layers)), h('button', { cls: 'icon-btn float', 'aria-label': 'Center on city', onclick: () => radar.recenter() }, svg(UI.target))),
      h('div', { cls: 'r-panel' }, this.controls, this.picker));
    this.panels();
  }

  /** One on/off setting, remembered on this phone. */
  private toggle(name: string, key: string, first: boolean, set: (on: boolean) => void): HTMLElement {
    const el = h('button', { cls: 'switch', role: 'switch' }, h('span', null, name), h('i'));
    const put = (on: boolean): void => { el.setAttribute('aria-checked', String(on)); set(on); };
    el.addEventListener('click', () => { const on = el.getAttribute('aria-checked') !== 'true'; put(on); save(key, on ? '1' : '0'); });
    queueMicrotask(() => put((readSaved(key) ?? (first ? '1' : '0')) === '1'));
    return el;
  }

  /** The panel shows either the timeline or the list of layers. */
  private panels(): void {
    const l = LAYERS.find((x) => x.id === this.radar.shown)!;
    this.controls.hidden = this.picking;
    this.picker.hidden = !this.picking;
    if (!this.picking) return;
    this.picker.replaceChildren(
      h('div', { cls: 'r-title' }, h('h2', null, 'Map layers'), h('button', { cls: 'icon-btn', 'aria-label': 'Close', onclick: () => this.pick(false) }, svg(UI.close))),
      h('div', { cls: 'r-layers' }, LAYERS.map((x) => h('button', { cls: x === l ? 'on' : '', 'aria-pressed': String(x === l), onclick: () => { this.radar.setLayer(x.id); this.pick(false); } }, svg(x.icon), x.name))),
      ...(l.note ? [h('p', { cls: 'fine' }, l.note)] : []), this.boxes, this.storms, this.stormInfo, this.keySwitch);
  }
  private pick(open: boolean): void { this.picking = open; this.panels(); this.update(); }
  /** The Radar tab button always means the radar itself. */
  showRadar(): void { this.radar.setLayer('radar'); this.pick(false); }

  /** Height of the controls, so the map can center the city in the space above them. */
  get covered(): number { return this.el.querySelector<HTMLElement>('.r-panel')?.offsetHeight ?? 0; }

  setCity(city: City): void { this.uncovered = !inLower48(city); }

  update(): void {
    if (!this.el.isConnected) return;
    this.listStorms();
    const { loader: L, player: P } = this.radar.active;
    const radar = L === this.radar.loader ? this.radar.loader : null;
    const layer = LAYERS.find((x) => x.id === this.radar.shown)!;
    const tl = L.timeline;
    const span = tl.end - tl.start;
    const pct = (t: number) => clamp((t - tl.start) / span, 0, 1) * 100;
    const at = P.at;
    const past = at <= tl.latest;
    const shown = past ? Math.min(tl.latest, Math.round(at / (5 * MIN)) * 5 * MIN) : Math.max(tl.latest + 5 * MIN, Math.round(at / (5 * MIN)) * 5 * MIN);
    const tz = this.tz(), other = weekday(shown, tz) !== weekday(tl.now, tz) ? `${weekday(shown, tz)} ` : '';
    set(this.time, other + clock(shown, tz));
    set(this.kind, past ? 'Observed' : 'Forecast');
    this.kind.classList.toggle('fc', !past);
    const m = Math.round((shown - tl.now) / (5 * MIN)) * 5; // relative to the clock, not to the newest scan
    const a = Math.abs(m), hrs = Math.floor(a / 60);
    const when = shown === tl.latest ? layer.latest : m === 0 ? 'About now' : `${[hrs ? `${hrs} hr` : '', a % 60 ? `${a % 60} min` : ''].filter(Boolean).join(' ')} ${m < 0 ? 'ago' : 'ahead'}`;
    const name = [radar || shown === tl.latest ? when : `${layer.name}, ${when}`, clock(shown) === clock(shown, tz) ? '' : `(${zoneName(shown, tz)})`].filter(Boolean).join(' ');
    set(this.rel, !L.settled && !(radar && this.uncovered) ? `${name}, loading…` : name);
    const unknown = !!radar && past && radar.typeUnknown(at);
    const look = !radar || !this.showKey ? 'none' : unknown ? 'unknown' : 'types';
    if (look !== this.drawnLegend) {
      this.drawnLegend = look;
      this.legend.hidden = look === 'none';
      this.legend.replaceChildren(...(look === 'none' ? [] : look === 'types'
        ? TYPES.map((k) => h('div', null, bar(legendCss(k.scale)), h('span', null, k.name)))
        : [h('div', null, bar(legendCss()), h('span', { cls: 'ends' }, h('span', null, 'Light'), h('span', null, 'Type unavailable'), h('span', null, 'Heavy')))]));
    }
    this.thumb.style.left = `${pct(P.t)}%`;
    this.nowMark.style.left = `${pct(tl.now)}%`;
    this.track.style.setProperty('--now', `${pct(tl.now)}%`);
    this.track.setAttribute('aria-valuemin', '-360'); this.track.setAttribute('aria-valuemax', '720'); this.track.setAttribute('aria-valuenow', String(m));
    this.track.setAttribute('aria-valuetext', `${clock(shown, tz)}, ${past ? 'observed' : 'forecast'}`);
    if (this.play.dataset.on !== String(P.playing)) {
      this.play.dataset.on = String(P.playing);
      this.play.replaceChildren(svg(P.playing ? UI.pause : UI.play));
      this.play.setAttribute('aria-label', P.playing ? 'Pause' : 'Play');
    }
    this.live.classList.toggle('hidden', P.live);

    const ready = new Set(L.readyFrames());
    const n = ready.size;
    // Once loading stops, anything not loaded counts, whether the server lacked it or the connection dropped.
    const due = tl.frames.filter((f) => !f.extra), miss = due.filter((f) => (radar && L.settled ? !ready.has(f) : L.isMissing(f))).length;
    const what = layer.name.toLowerCase();
    if (this.uncovered && radar) this.say('Radar here covers the lower 48 states only.');
    else if (this.uncovered && layer.id === 'clouds' && past) this.say('Satellite covers the lower 48 states only. Slide ahead for the forecast.');
    else if (!navigator.onLine) this.say(n ? `You are offline. Showing ${what} that already loaded.` : `You are offline. The ${what} map needs a connection.`);
    else if (L.offline) this.say(`The ${what} map is not responding.`, true);
    else if (!n || (P.waiting && !L.settled)) this.say(`Loading ${what}…`);
    else if (radar?.backup) this.say('Main radar source is down. Showing NOAA’s backup, 2 hours each way.', true);
    else if (L.settled && !this.uncovered && miss > due.length / 3) this.say('Some hours could not be loaded.', true);
    else if (unknown && !this.showKey) this.say('Rain or snow could not be told apart for this time.');
    else this.say('');

    const key = `${layer.id}|${tl.now}|${n}|${miss}`;
    if (key !== this.drawnLoaded) {
      this.drawnLoaded = key;
      const c = this.loaded.getContext('2d')!;
      c.clearRect(0, 0, 360, 4);
      c.fillStyle = 'rgba(255,255,255,.85)';
      for (const f of ready) c.fillRect((pct(f.t) / 100) * 360 - 1, 0, 2, 4);
    }
    if (this.drawnTicks !== tl.now + tz) {
      this.drawnTicks = tl.now + tz;
      const marks: HTMLElement[] = [];
      for (let t = Math.ceil(tl.start / HOUR) * HOUR; t <= tl.end; t += HOUR) {
        if (hourOf(t, tz) % 3) continue;
        const x = pct(t);
        if (x > 3 && x < 97) marks.push(h('span', { style: `left:${x}%` }, hourLabel(t, tz)));
      }
      this.ticks.replaceChildren(...marks);
    }
  }
  /** Active storms, listed under their switch, and a card for the one that was tapped. Until then the map only has their symbols. */
  private listStorms(): void {
    const { tropics, stormsFailed: failed } = this.radar, all = this.radar.storms, picked = this.radar.picked;
    const look = JSON.stringify([this.stormsOn, this.picking, picked, failed, !!tropics, all.map((s) => [s.name, s.spots[0]])]);
    if (look === this.drawnStorms) return;
    this.drawnStorms = look;
    this.stormCard.hidden = !picked || this.picking;
    if (picked) {
      const at = picked.spots[0]!;
      this.stormCard.replaceChildren(
        h('button', { cls: 'storm-open', onclick: () => showStorm(picked) }, h('b', null, picked.name), h('span', null, strengthName(at)), h('span', null, `Winds ${at.mph} mph`), picked.moving ? h('span', null, picked.moving) : null, h('span', { cls: 'go' }, 'Full forecast', svg(UI.right))),
        h('button', { cls: 'icon-btn', 'aria-label': 'Clear this storm', onclick: () => this.radar.pickStorm(null) }, svg(UI.close)));
    }
    this.stormInfo.hidden = !this.stormsOn;
    this.stormInfo.replaceChildren(...(all.length
      ? all.map((s) => h('button', { onclick: () => { this.pick(false); this.radar.pickStorm(s); } }, h('i', { style: `background:${STRENGTHS[s.spots[0]!.level].color}` }), h('span', null, h('b', null, s.name), h('small', null, `${strengthName(s.spots[0]!)}, winds ${s.spots[0]!.mph} mph`)), svg(UI.right)))
      : [h('p', { cls: 'fine' }, failed && !tropics ? 'Storm tracks are not responding right now.' : tropics ? 'No active hurricanes or tropical storms right now.' : 'Checking for active storms…')]));
  }
  private said = '';
  private uncovered = false;
  private say(msg: string, retry = false): void {
    if (msg === this.said) return;
    this.said = msg;
    this.note.replaceChildren(...(msg ? [h('span', null, msg), ...(retry ? [h('button', { cls: 'chip', onclick: this.retry }, 'Try again')] : [])] : []));
  }
}
function set(el: HTMLElement, s: string): void { if (el.textContent !== s) el.textContent = s; }
