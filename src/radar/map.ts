import { Map as MlMap, Marker, setWorkerUrl, type FilterSpecification, type GeoJSONSource, type LayerSpecification, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { h } from '../dom';
import { getJson } from '../net';
import { inLower48, type City } from '../store';
import type { Alert } from '../nws';
import { MIN } from '../time';
import { loadAlertMap, type AlertMap } from './alerts';
import { CloudLoader, cloudRamp } from './clouds';
import { RadarLayer, type Image } from './layer';
import { RadarLoader } from './loader';
import { Player, type Screen } from './player';
import { StationLoader, drawIcon, shapes, type Hour } from './stations';
import type { StepLoader } from './steps';
import { drawCyclone, loadTropics, stormView, type TrackedStorm, type Tropics } from './storms';
import { CLOUD_AREA, RADAR_AREA, clip, covers, gridFor, type Grid } from './timeline';

export type Layer = 'radar' | 'clouds' | 'temp' | 'wind';

setWorkerUrl(workerUrl);
const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const EMPTY = { type: 'FeatureCollection' as const, features: [] };

/** The parts of a storm that stay hidden until it is tapped. */
const STORM_PARTS = [['storm-cone', 'cone'], ['storm-cone-edge', 'cone'], ['storm-watch-edge', 'watch'], ['storm-watch', 'watch'], ['storm-past', 'past'], ['storm-track-edge', 'track'], ['storm-track', 'track'], ['storm-spots', 'spot']] as const;
const only = (kind: string, storm?: string | null): FilterSpecification => (storm === undefined ? ['==', ['get', 'kind'], kind] : ['all', ['==', ['get', 'kind'], kind], ['==', ['get', 'storm'], storm ?? '']]);

/** Recolors the free dark map to match the app, and puts state lines and labels above the radar. */
function restyle(s: StyleSpecification): { style: StyleSpecification; firstAbove: string } {
  const drop = /^(building|aeroway|road_|railway|highway_path|highway_minor|highway_name|landuse|landcover|place_other|place_suburb)/;
  const under: LayerSpecification[] = [], lines: LayerSpecification[] = [], labels: LayerSpecification[] = [];
  for (const l of s.layers) {
    if (drop.test(l.id)) continue;
    const paint: Record<string, unknown> = { ...(l.paint ?? {}) };
    if (l.id === 'background') paint['background-color'] = '#16233a';
    if (l.id === 'water') paint['fill-color'] = '#0a1323';
    if (l.id === 'waterway') paint['line-color'] = '#0f1b30';
    if (l.id.startsWith('highway')) paint['line-color'] = l.id.includes('casing') ? '#16233a' : '#2c3f5e';
    if (l.id.startsWith('boundary')) { paint['line-color'] = l.id === 'boundary_state' ? '#8ea3c4' : '#b4c4dd'; paint['line-opacity'] = 0.55; delete paint['line-dasharray']; }
    if (l.type === 'symbol') { paint['text-color'] = l.id === 'place_state' ? '#8fa5c6' : l.id === 'water_name' ? '#4b6488' : '#e6eefa'; paint['text-halo-color'] = 'rgba(8,15,28,0.85)'; paint['text-halo-width'] = 1.4; paint['text-halo-blur'] = 0.4; }
    const out = { ...l, paint } as LayerSpecification;
    if (out.type === 'symbol' && out.layout) { delete out.layout['text-transform']; delete out.layout['icon-image']; if (/place_(city|town)/.test(l.id)) {
      out.layout['text-size'] = l.id === 'place_city_large' ? 14 : 12;
      // A name steps aside when something is in its way, such as the saved place's own pin.
      delete out.layout['text-anchor']; delete out.layout['text-offset'];
      Object.assign(out.layout, { 'text-variable-anchor': ['center', 'top', 'bottom', 'left', 'right'], 'text-radial-offset': 1, 'text-justify': 'auto' });
    } }
    (l.type === 'symbol' ? labels : l.id.startsWith('boundary') ? lines : under).push(out);
  }
  const used = new Set([...under, ...lines, ...labels].map((l) => ('source' in l ? l.source : '')));
  const sources = Object.fromEntries(Object.entries(s.sources).filter(([k]) => used.has(k)));
  return { style: { ...s, sources, layers: [...under, ...lines, ...labels] }, firstAbove: (lines[0] ?? labels[0])!.id };
}

/** Puts one hour of numbers on the map. */
class Numbers implements Screen<Hour> {
  shown: (Hour | null)[] = [null, null];
  private on: Hour | null = null;
  constructor(private draw: (x: Hour) => void) {}
  show(a: Hour, b: Hour, mix: number): void {
    this.shown = [a, b];
    const x = mix < 0.5 ? a : b;
    if (x !== this.on) { this.on = x; this.draw(x); }
  }
  clear(): void { this.shown = [null, null]; this.on = null; }
}

export class RadarMap {
  readonly host = h('div', { cls: 'map-host' });
  readonly loader = new RadarLoader();
  readonly layer = new RadarLayer();
  readonly player = new Player<Image>(this.loader, this.layer);
  private clouds = new RadarLayer('clouds', cloudRamp, 1);
  private screen = new Numbers((x) => this.drawNumbers(x));
  private cloudLoader = new CloudLoader();
  private tempLoader = new StationLoader('temp');
  private windLoader = new StationLoader('wind');
  private steps = {
    clouds: { loader: this.cloudLoader, player: new Player<Image>(this.cloudLoader, this.clouds) },
    temp: { loader: this.tempLoader, player: new Player<Hour>(this.tempLoader, this.screen, true) },
    wind: { loader: this.windLoader, player: new Player<Hour>(this.windLoader, this.screen, true) },
  };
  /** The temperature on the Today tab (null for now) or the Hourly tab at a given hour. */
  homeTemp: (t: number | null) => number | null = () => null;
  onAlertTap: (a: Alert[]) => void = () => {};
  onState: () => void = () => {};
  private map: MlMap | null = null;
  /** The map while its layers exist. Null before the first load and after the phone takes back graphics memory. */
  private drawn: MlMap | null = null;
  private alerts: AlertMap | null = null;
  private markers: Marker[] = [];
  private city: City | null = null;
  private full = false;
  private moveTimer = 0;
  private alertsShown = true;
  private alertSeq = 0;
  private stormsShown = true;
  private stormsLoading = false;
  /** The storm someone tapped. Only this one shows its name, cone and track. */
  picked: TrackedStorm | null = null;
  /** Active hurricanes and tropical storms. Null until asked for. */
  tropics: Tropics | null = null;
  stormsFailed = false;
  /** What the Radar tab shows. The Today preview is always radar. */
  shown: Layer = 'radar';
  private grid: Grid | null = null;

  async init(city: City): Promise<void> {
    this.city = city;
    const el = h('div', { cls: 'map' });
    this.host.append(el);
    const { style, firstAbove } = restyle(await getJson<StyleSpecification>(STYLE));
    const map = new MlMap({
      container: el, style, center: [this.city.lon, this.city.lat], zoom: 6.2, minZoom: 1.5, maxZoom: 11,
      attributionControl: { compact: true, customAttribution: '<a href="https://mesonet.agron.iastate.edu/" target="_blank" rel="noopener">Iowa Environmental Mesonet</a> · NOAA/NWS' },
      dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false, fadeDuration: 150,
      pixelRatio: Math.min(devicePixelRatio, 2),
    });
    this.map = map;
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    // The radar starts downloading while the map is still being drawn.
    this.syncGrid();
    const radar = this.loader.refresh();
    await new Promise<void>((r) => map.once('style.load', () => r()));
    this.drawn = map;
    map.addLayer(this.layer, firstAbove);
    map.addLayer(this.clouds, firstAbove);
    map.addSource('alerts', { type: 'geojson', data: EMPTY });
    const color = ['get', 'color'] as unknown as string;
    map.addLayer({ id: 'alert-fill', type: 'fill', source: 'alerts', paint: { 'fill-color': color, 'fill-opacity': ['case', ['get', 'warning'], 0.14, 0.06] } }, firstAbove);
    // A dark edge under each outline keeps it readable over bright radar.
    map.addLayer({ id: 'alert-edge', type: 'line', source: 'alerts', filter: ['get', 'warning'], paint: { 'line-color': '#0a1323', 'line-width': 4.5, 'line-opacity': 0.6 } }, firstAbove);
    map.addLayer({ id: 'alert-line', type: 'line', source: 'alerts', paint: { 'line-color': color, 'line-width': ['case', ['get', 'warning'], 1.8, 0.8], 'line-opacity': ['case', ['get', 'warning'], 0.95, 0.5] } }, firstAbove);
    this.addStorms(map, firstAbove);
    map.addSource('home', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'home-room', type: 'symbol', source: 'home', layout: { 'icon-image': 'room', 'icon-allow-overlap': true, 'icon-padding': 0 } }); // unseen, it keeps names out from under the pin
    this.toggleAlerts(this.alertsShown);
    map.setMissingStyleImageResolver((id) => {
      const ratio = Math.min(3, Math.ceil(devicePixelRatio));
      const img = map.hasImage(id) ? null : id === 'room' ? new ImageData(20 * ratio, 20 * ratio) : id.startsWith('cyclone:') ? drawCyclone(id, ratio) : drawIcon(id, ratio);
      if (img) map.addImage(id, img, { pixelRatio: ratio });
    });
    map.on('click', (e) => {
      if (!this.full) return;
      const { x, y } = e.point;
      const at = (layers: string[], reach: number) => map.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers: layers.filter((l) => map.getLayer(l)) }).map((f) => f.properties);
      const storm = (hits: Record<string, unknown>[]): boolean => {
        const s = this.stormsShown && this.tropics?.storms.find((v) => hits.some((h) => h.storm === v.id));
        if (s) this.pickStorm(s);
        return !!s;
      };
      // A storm marker is small and exact, so it comes first. The wide cone comes after any warning under the finger.
      if (storm(at(['storm-now'], 12)) || storm(at(['storm-spots'], 8))) return;
      const list = this.alertsShown ? [...new Set(at(['alert-fill'], 6).map((f) => String(f.id)))].flatMap((id) => this.alerts?.byId.get(id) ?? []) : [];
      if (list.length) this.onAlertTap(list); else storm(at(['storm-cone'], 0));
    });
    map.on('moveend', () => { clearTimeout(this.moveTimer); this.moveTimer = window.setTimeout(() => this.syncGrid(), 350); });
    // Phones take back graphics memory from apps in the background. The map rebuilds itself afterward, except for the radar.
    map.on('webglcontextlost', () => { this.drawn = null; });
    map.on('style.load', () => {
      if (map.getLayer(this.layer.id)) return;
      this.drawn = map;
      this.loader.resetImages();
      this.layer.clear();
      map.addLayer(this.layer, 'alert-fill');
      for (const img of this.cloudLoader.values()) img.tex = null;
      map.addLayer(this.clouds, 'alert-fill');
      this.toggleAlerts(this.alertsShown);
      this.applyLayer();
      this.active.player.draw();
    });
    this.loader.inUse = () => this.layer.shown;
    this.loader.free = (img) => this.layer.drop(img);
    this.loader.onChange = () => { if (this.player.live) this.player.t = this.loader.timeline.latest; if (!this.player.playing) this.player.draw(); this.onState(); };
    this.player.onTick = () => this.onState();
    this.cloudLoader.free = (img) => this.clouds.drop(img);
    for (const { loader, player } of Object.values(this.steps)) {
      loader.onChange = () => { if (player.live) player.t = loader.timeline.latest; if (!player.playing && this.active.player === player) player.draw(); this.onState(); };
      player.onTick = () => this.onState();
    }
    this.applyLayer();
    this.applyInteractive();
    this.setCity(this.city);
    this.loader.onChange(); // anything that arrived early
    void Promise.all([radar, this.refreshAlerts(), this.refreshStorms()]);
  }

  private syncGrid(force = false): void {
    const map = this.map;
    if (!map || !this.host.isConnected || !this.host.clientWidth) return;
    const b = map.getBounds();
    const { loader } = this.active;
    const area = loader === this.loader ? RADAR_AREA : this.city && inLower48(this.city) ? CLOUD_AREA : null;
    const view = { west: b.getWest(), east: b.getEast(), north: b.getNorth(), south: b.getSouth() };
    const g = gridFor(area ? clip(view, area) : view, map.getZoom());
    // Small pans inside the area already loaded cost nothing.
    const have = loader.grid && covers(loader.grid, g);
    if (loader === this.loader) { if (!have) this.loader.setView(g); return; }
    if (!have) this.grid = g; else this.grid = loader.grid;
    if (!have || force) this.loadSteps();
  }

  /** Moves the one map between the Today preview and the full Radar tab, since phones struggle with two. */
  mount(parent: HTMLElement, full: boolean, covered = 0): void {
    const changed = full !== this.full;
    this.full = full;
    parent.append(this.host);
    this.host.classList.toggle('preview', !full);
    this.applyInteractive();
    this.map?.resize();
    if (changed) this.map?.setPadding({ top: 0, left: 0, right: 0, bottom: full ? covered : 0 });
    if (changed && full) this.collapseCredits();
    if (changed) { this.applyLayer(); if (full) { this.active.player.draw(); this.syncGrid(true); void this.refreshStorms(); } }
    if (!full) this.pickStorm(null);
    if (!full && this.map) {
      this.player.goLive();
      if (this.city) this.map.jumpTo({ center: [this.city.lon, this.city.lat], zoom: 6.2 });
    }
    if (changed || !full) this.loader.setMode(!full, this.player.t);
    this.syncGrid();
  }
  /** Credits open in full, then fold into the (i) button. */
  private collapseCredits(): void {
    setTimeout(() => this.host.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'), 6000);
  }
  private applyInteractive(): void {
    const m = this.map;
    if (!m) return;
    for (const c of [m.dragPan, m.scrollZoom, m.doubleClickZoom, m.touchZoomRotate, m.keyboard]) if (this.full) c.enable(); else c.disable();
    m.touchZoomRotate.disableRotation();
  }

  setCity(city: City): void {
    const moved = this.city?.id !== city.id;
    this.city = city;
    if (!this.map) return;
    this.markers.forEach((m) => m.remove());
    this.markers = [new Marker({ element: h('div', { cls: 'pin' }) }).setLngLat([city.lon, city.lat]).addTo(this.map)];
    this.map.getSource<GeoJSONSource>('home')?.setData({ type: 'Feature', geometry: { type: 'Point', coordinates: [city.lon, city.lat] }, properties: {} });
    if (moved) {
      this.map.jumpTo({ center: [city.lon, city.lat], zoom: Math.max(5.5, Math.min(7.5, this.map.getZoom())) });
      void this.refreshAlerts();
      this.applyLayer();
      if (this.shown !== 'radar') this.syncGrid(true);
    }
  }

  /** Switches the Radar tab between radar, clouds, temperature and wind. */
  setLayer(l: Layer): void {
    if (l === this.shown) return;
    this.pause();
    if (this.shown !== 'radar') this.steps[this.shown].loader.stop();
    this.shown = l;
    this.applyLayer();
    if (l === 'radar' && Date.now() - this.loader.timeline.now > 5 * MIN) void this.loader.refresh();
    this.active.player.goLive();
    this.syncGrid(true);
    this.onState();
  }
  /** Stops playback on every layer. */
  pause(): void { for (const p of [this.player, ...Object.values(this.steps).map((x) => x.player)]) if (p.playing) p.pause(); }
  /** What is on screen, and its timeline. */
  get active(): { loader: RadarLoader | StepLoader<Image> | StepLoader<Hour>; player: Player<Image> | Player<Hour> } {
    return this.full && this.shown !== 'radar' ? this.steps[this.shown] : { loader: this.loader, player: this.player };
  }
  private applyLayer(): void {
    const map = this.drawn;
    if (!map) return;
    const on = this.full ? this.shown : 'radar';
    const numbers = on === 'temp' || on === 'wind';
    const show = (id: string, yes: boolean): void => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', yes ? 'visible' : 'none'); };
    show(this.layer.id, on === 'radar');
    show(this.clouds.id, on === 'clouds');
    show('stations', numbers);
    this.showStorms();
    this.host.classList.toggle('numbers', numbers); // the numbers bring their own dot for the saved place
    this.screen.clear();
    map.getSource<GeoJSONSource>('stations')?.setData(EMPTY); // old numbers must never pass for the new layer's
  }
  /** Loads the layer on screen for the area in view. */
  private loadSteps(): void {
    if (!this.full || this.shown === 'radar' || !this.city || !this.grid) return;
    const { loader } = this.steps[this.shown];
    if (loader instanceof StationLoader) loader.homeTemp = this.homeTemp;
    void loader.load(this.city, this.grid);
  }
  private drawNumbers(x: Hour): void {
    const map = this.drawn, kind = this.shown;
    if (!map || !this.city || (kind !== 'temp' && kind !== 'wind')) return;
    const data = shapes(x, kind, this.city);
    const src = map.getSource<GeoJSONSource>('stations');
    if (src) { src.setData(data); return; }
    const get = (name: string) => ['get', name] as unknown as string;
    map.addSource('stations', { type: 'geojson', data });
    map.addLayer({ id: 'stations', type: 'symbol', source: 'stations', layout: { 'icon-image': get('icon'), 'icon-padding': 3, 'symbol-sort-key': ['get', 'far'], 'icon-anchor': get('anchor') as 'center', 'icon-offset': ['get', 'shift'] as unknown as [number, number] } });
  }
  recenter(): void { if (this.city) this.map?.easeTo({ center: [this.city.lon, this.city.lat], zoom: 6.8 }); }

  async refresh(): Promise<void> {
    if (!this.map) return;
    if (this.active.loader !== this.loader) this.loadSteps();
    await Promise.all([this.active.loader === this.loader ? this.loader.refresh() : null, this.refreshAlerts(), this.refreshStorms()]);
  }

  private addStorms(map: MlMap, under: string): void {
    map.addSource('storms', { type: 'geojson', data: this.tropics?.shapes ?? EMPTY });
    const get = (name: string) => ['get', name] as unknown as string;
    const line = (id: string, kind: string, color: string, width: number, dash?: number[]): void => {
      map.addLayer({ id, type: 'line', source: 'storms', filter: only(kind, null), layout: { 'line-cap': dash ? 'butt' : 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': width, ...(dash ? { 'line-dasharray': dash } : {}) } }, under);
    };
    map.addLayer({ id: 'storm-cone', type: 'fill', source: 'storms', filter: only('cone', null), paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.13 } }, under);
    line('storm-cone-edge', 'cone', 'rgba(255,255,255,0.75)', 1.4);
    line('storm-watch-edge', 'watch', '#0a1323', 7);
    line('storm-watch', 'watch', get('color'), 4);
    line('storm-past', 'past', 'rgba(255,255,255,0.55)', 1.6);
    line('storm-track-edge', 'track', 'rgba(10,19,35,0.75)', 4.5);
    line('storm-track', 'track', '#ffffff', 2, [2.2, 1.6]);
    const text = { 'text-field': get('label'), 'text-font': ['Noto Sans Regular'], 'text-optional': true, 'text-anchor': 'left' as const };
    const paint = { 'text-color': '#ffffff', 'text-halo-color': 'rgba(8,15,28,0.95)', 'text-halo-width': 1.8 };
    map.addLayer({ id: 'storm-spots', type: 'symbol', source: 'storms', filter: only('spot', null), layout: { ...text, 'icon-image': get('icon'), 'icon-padding': 1, 'text-size': 12, 'text-offset': [1.1, 0], 'symbol-sort-key': ['get', 'order'] }, paint });
    map.addLayer({ id: 'storm-now', type: 'symbol', source: 'storms', filter: only('now'), layout: { ...text, 'text-field': '', 'icon-image': get('icon'), 'icon-allow-overlap': true, 'text-size': 16, 'text-offset': [1.3, 0] }, paint });
    this.drawPicked();
  }
  toggleStorms(on: boolean): void {
    this.stormsShown = on;
    if (!on) this.pickStorm(null);
    this.showStorms();
    if (on) void this.refreshStorms();
    this.onState();
  }
  /** Storms belong to the full map. The small preview on Today stays simple. */
  private showStorms(): void {
    for (const l of [...STORM_PARTS.map((x) => x[0]), 'storm-now'])
      if (this.drawn?.getLayer(l)) this.drawn.setLayoutProperty(l, 'visibility', this.stormsShown && this.full ? 'visible' : 'none');
  }
  get storms(): TrackedStorm[] { return this.stormsShown ? this.tropics?.storms ?? [] : []; }
  /** Brings up one storm's cone, track and coastal warnings, and moves the map to show where it is headed. Null clears it. */
  pickStorm(s: TrackedStorm | null): void {
    if (!s && !this.picked) return;
    this.picked = s;
    this.drawPicked();
    if (s) this.host.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); // its corner is needed
    this.onState();
    if (!s || !this.city || !this.map) return;
    const room = this.host.clientHeight - (this.map.getPadding().bottom ?? 0); // the storm's card takes the top of it
    this.map.fitBounds(stormView(s, this.city), { padding: { top: Math.min(165, room * 0.55), bottom: 24, left: 36, right: 60 }, maxZoom: 6 });
  }
  private drawPicked(): void {
    const map = this.drawn, id = this.picked?.id ?? null;
    if (!map?.getLayer('storm-now')) return;
    for (const [layer, kind] of STORM_PARTS) map.setFilter(layer, only(kind, id));
    map.setLayoutProperty('storm-now', 'text-field', ['case', ['==', ['get', 'storm'], id ?? ''], ['get', 'label'], '']);
  }
  /** Forecasts for storms come out every three to six hours, so asking every 10 minutes is plenty. */
  private async refreshStorms(): Promise<void> {
    if (!this.map || !this.full || !this.stormsShown || this.stormsLoading || (this.tropics && !this.stormsFailed && Date.now() - this.tropics.at < 10 * MIN)) return;
    this.stormsLoading = true;
    try {
      this.tropics = await loadTropics();
      this.stormsFailed = false;
      this.drawn?.getSource<GeoJSONSource>('storms')?.setData(this.tropics.shapes);
      this.picked = this.tropics.storms.find((s) => s.id === this.picked?.id) ?? null; // it may have ended
      this.drawPicked();
    } catch (e) { this.stormsFailed = true; console.warn('Hurricane tracks failed to load', e); }
    this.stormsLoading = false;
    this.onState();
  }
  toggleAlerts(on: boolean): void {
    this.alertsShown = on;
    // The switch can be set before the map has its layers. init() applies it again once they exist.
    for (const l of ['alert-fill', 'alert-edge', 'alert-line']) if (this.drawn?.getLayer(l)) this.drawn.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none');
  }
  async refreshAlerts(): Promise<void> {
    const seq = ++this.alertSeq;
    if (!this.city) return;
    try {
      const r = await loadAlertMap(this.city.state);
      if (seq !== this.alertSeq) return;
      this.alerts = r;
      this.drawn?.getSource<GeoJSONSource>('alerts')?.setData(r.shapes);
    } catch (e) { console.warn('Alert areas failed to load', e); }
    this.onState();
  }
}
