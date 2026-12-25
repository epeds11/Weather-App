import { Map as MlMap, Marker, setWorkerUrl, type GeoJSONSource, type RasterTileSource, type LayerSpecification, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { h } from '../dom';
import { getJson } from '../net';
import type { City } from '../store';
import type { Alert } from '../nws';
import { loadAlertMap, type AlertMap } from './alerts';
import { cloudProtocol, cloudTiles, cloudTime } from './clouds';
import { RadarLayer } from './layer';
import { RadarLoader } from './loader';
import { Player } from './player';
import { drawIcon, loadReadings, shapes, type Reading } from './stations';
import { covers, gridFor } from './timeline';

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

export class RadarMap {
  readonly host = h('div', { cls: 'map-host' });
  readonly loader = new RadarLoader();
  readonly layer = new RadarLayer();
  readonly player = new Player(this.loader, this.layer);
  onAlertTap: (a: Alert[]) => void = () => {};
  onState: () => void = () => {};
  private map: MlMap | null = null;
  /** The map while its layers exist. Null before the first load and after the phone takes back graphics memory. */
  private drawn: MlMap | null = null;
  private alerts: AlertMap | null = null;
  private markers: Marker[] = [];
  private firstAbove = '';
  private city: City | null = null;
  private full = false;
  private moveTimer = 0;
  private alertsShown = true;
  private alertSeq = 0;
  /** What the Radar tab shows. The Today preview is always radar. */
  shown: Layer = 'radar';
  /** When the clouds or the newest station reading are from, for the layer on screen. */
  layerTime: number | null = null;
  layerState: 'loading' | 'ready' | 'failed' = 'ready';
  private readings: Reading[] = [];
  private layerSeq = 0;
  private loadedLayer: Layer = 'radar';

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
    this.firstAbove = firstAbove;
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
      this.toggleAlerts(this.alertsShown);
      this.applyLayer();
      this.player.draw();
    });
    this.loader.inUse = () => this.layer.shown;
    this.loader.free = (img) => this.layer.drop(img);
    this.loader.onChange = () => { if (this.player.live) this.player.t = this.loader.timeline.latest; if (!this.player.playing) this.player.draw(); this.onState(); };
    this.player.onTick = () => this.onState();
    this.applyInteractive();
    this.setCity(this.city);
    this.syncGrid();
    void this.refresh();
  }

  private syncGrid(): void {
    const map = this.map;
    if (!map || !this.host.isConnected || !this.host.clientWidth) return;
    const b = map.getBounds();
    const g = gridFor({ west: b.getWest(), east: b.getEast(), north: b.getNorth(), south: b.getSouth() }, map.getZoom());
    // Small pans inside the area already loaded cost nothing.
    if (this.loader.grid && covers(this.loader.grid, g)) return;
    this.loader.setView(g);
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
    if (changed) { this.applyLayer(); if (full) void this.loadLayer(); }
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
      this.readings = [];
      if (this.shown === 'temp' || this.shown === 'wind') void this.loadLayer();
    }
  }

  /** Switches the Radar tab between radar, clouds, temperature and wind. */
  setLayer(l: Layer): void {
    this.shown = l;
    if (l !== 'radar') this.player.pause();
    this.applyLayer();
    void this.loadLayer();
  }
  private applyLayer(): void {
    const map = this.drawn;
    if (!map) return;
    const on = this.full ? this.shown : 'radar';
    const show = (id: string, yes: boolean): void => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', yes ? 'visible' : 'none'); };
    show(this.layer.id, on === 'radar');
    show('clouds', on === 'clouds');
    show('stations', on === 'temp' || on === 'wind');
  }
  private async loadLayer(): Promise<void> {
    const map = this.drawn, city = this.city, kind = this.shown;
    const seq = ++this.layerSeq;
    if (kind === 'radar') this.loadedLayer = kind;
    if (!map || !city || kind === 'radar') return;
    const mine = (): boolean => seq === this.layerSeq && this.drawn === map;
    this.layerState = 'loading';
    if (kind !== this.loadedLayer) this.layerTime = null; // a refresh keeps the old time on screen until the new one is in
    this.loadedLayer = kind;
    this.onState();
    try {
      if (kind === 'clouds') {
        cloudProtocol();
        const tiles = [cloudTiles(Math.floor(Date.now() / 300_000))];
        const src = map.getSource<RasterTileSource>('clouds');
        if (src) src.setTiles(tiles);
        else {
          map.addSource('clouds', { type: 'raster', tiles, tileSize: 256, maxzoom: 5 }); // finer tiles only repeat the same pixels in blocks
          map.addLayer({ id: 'clouds', type: 'raster', source: 'clouds', paint: { 'raster-fade-duration': 200 } }, this.firstAbove);
        }
        this.applyLayer();
        const t = await cloudTime();
        if (!mine()) return;
        this.layerTime = t;
      } else {
        const draw = (list: Reading[]): void => {
          if (!mine()) return;
          const data = shapes(list, kind, city);
          const src = map.getSource<GeoJSONSource>('stations');
          if (src) src.setData(data);
          else {
            map.addSource('stations', { type: 'geojson', data });
            map.addLayer({ id: 'stations', type: 'symbol', source: 'stations', layout: { 'icon-image': ['get', 'icon'], 'icon-padding': 3, 'symbol-sort-key': ['get', 'far'] } });
          }
          this.applyLayer();
          this.layerTime = list.reduce((a, r) => Math.max(a, r.t), 0) || null;
          this.onState();
        };
        draw(this.readings); // whatever is in memory shows at once, for the other of the two
        const list = await loadReadings(city.state, draw);
        if (!mine()) return;
        this.readings = list;
        draw(list);
      }
      if (mine()) this.layerState = 'ready';
    } catch (e) {
      console.warn('Map layer failed', e);
      if (mine()) this.layerState = 'failed';
    }
    if (mine()) this.onState();
  }
  recenter(): void { if (this.city) this.map?.easeTo({ center: [this.city.lon, this.city.lat], zoom: 6.8 }); }

  async refresh(): Promise<void> {
    if (!this.map) return;
    await Promise.all([this.loader.refresh(), this.refreshAlerts(), this.full ? this.loadLayer() : null]);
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
