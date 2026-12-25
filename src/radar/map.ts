import { Map as MlMap, Marker, setWorkerUrl, type GeoJSONSource, type LayerSpecification, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { h } from '../dom';
import { getJson } from '../net';
import type { City } from '../store';
import type { Alert } from '../nws';
import { MIN } from '../time';
import { loadAlertMap, type AlertMap } from './alerts';
import { CloudLoader, cloudRamp } from './clouds';
import { RadarLayer, type Image } from './layer';
import { RadarLoader } from './loader';
import { Player, type Screen } from './player';
import { StationLoader, drawIcon, shapes, type Hour } from './stations';
import type { StepLoader } from './steps';
import { covers, gridFor, type Grid } from './timeline';

export type Layer = 'radar' | 'clouds' | 'temp' | 'wind';

setWorkerUrl(workerUrl);
const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const EMPTY = { type: 'FeatureCollection' as const, features: [] };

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
    if (out.type === 'symbol' && out.layout) { delete out.layout['text-transform']; delete out.layout['icon-image']; if (/place_(city|town)/.test(l.id)) out.layout['text-size'] = l.id === 'place_city_large' ? 14 : 12; }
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
  /** What the Radar tab shows. The Today preview is always radar. */
  shown: Layer = 'radar';
  private grid: Grid | null = null;

  async init(city: City): Promise<void> {
    this.city = city;
    const el = h('div', { cls: 'map' });
    this.host.append(el);
    const { style, firstAbove } = restyle(await getJson<StyleSpecification>(STYLE));
    const map = new MlMap({
      container: el, style, center: [this.city.lon, this.city.lat], zoom: 6.2, minZoom: 3, maxZoom: 11,
      attributionControl: { compact: true, customAttribution: '<a href="https://mesonet.agron.iastate.edu/" target="_blank" rel="noopener">Iowa Environmental Mesonet</a> · NOAA/NWS' },
      dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false, fadeDuration: 150,
      pixelRatio: Math.min(devicePixelRatio, 2),
    });
    this.map = map;
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    await new Promise<void>((r) => map.once('load', () => r()));
    this.drawn = map;
    map.addLayer(this.layer, firstAbove);
    map.addLayer(this.clouds, firstAbove);
    map.addSource('alerts', { type: 'geojson', data: EMPTY });
    const color = ['get', 'color'] as unknown as string;
    map.addLayer({ id: 'alert-fill', type: 'fill', source: 'alerts', paint: { 'fill-color': color, 'fill-opacity': ['case', ['get', 'warning'], 0.14, 0.06] } }, firstAbove);
    // A dark edge under each outline keeps it readable over bright radar.
    map.addLayer({ id: 'alert-edge', type: 'line', source: 'alerts', filter: ['get', 'warning'], paint: { 'line-color': '#0a1323', 'line-width': 4.5, 'line-opacity': 0.6 } }, firstAbove);
    map.addLayer({ id: 'alert-line', type: 'line', source: 'alerts', paint: { 'line-color': color, 'line-width': ['case', ['get', 'warning'], 1.8, 0.8], 'line-opacity': ['case', ['get', 'warning'], 0.95, 0.5] } }, firstAbove);
    this.toggleAlerts(this.alertsShown);
    map.setMissingStyleImageResolver((id) => {
      const ratio = Math.min(3, Math.ceil(devicePixelRatio));
      const img = map.hasImage(id) ? null : drawIcon(id, ratio);
      if (img) map.addImage(id, img, { pixelRatio: ratio });
    });
    map.on('click', (e) => {
      if (!this.full || !this.alertsShown) return;
      const p = e.point;
      const ids = new Set(map.queryRenderedFeatures([[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]], { layers: ['alert-fill'] }).map((f) => String(f.properties.id)));
      const list = [...ids].flatMap((id) => this.alerts?.byId.get(id) ?? []);
      if (list.length) this.onAlertTap(list);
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
    this.syncGrid();
    void this.refresh();
  }

  private syncGrid(force = false): void {
    const map = this.map;
    if (!map || !this.host.isConnected || !this.host.clientWidth) return;
    const b = map.getBounds();
    const g = gridFor({ west: b.getWest(), east: b.getEast(), north: b.getNorth(), south: b.getSouth() }, map.getZoom());
    // Small pans inside the area already loaded cost nothing.
    const { loader } = this.active;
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
    if (changed) { this.applyLayer(); if (full) { this.active.player.draw(); this.syncGrid(true); } }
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
    await Promise.all([this.active.loader === this.loader ? this.loader.refresh() : null, this.refreshAlerts()]);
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
