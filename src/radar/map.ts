import { Map as MlMap, Marker, setWorkerUrl, type GeoJSONSource, type LayerSpecification, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { h } from '../dom';
import { getJson } from '../net';
import type { City } from '../store';
import type { Alert } from '../nws';
import { loadAlertMap, type AlertMap } from './alerts';
import { RadarLayer } from './layer';
import { RadarLoader } from './loader';
import { Player } from './player';
import { covers, gridFor } from './timeline';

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
  alertsPartial = false;
  mapFailed = false;
  private map: MlMap | null = null;
  private alerts: AlertMap | null = null;
  private markers: Marker[] = [];
  private city: City | null = null;
  private full = false;
  private moveTimer = 0;
  private alertsShown = true;
  private alertSeq = 0;

  async init(city: City): Promise<void> {
    this.city = city;
    const el = h('div', { cls: 'map' });
    this.host.append(el);
    let raw: StyleSpecification;
    try { raw = await getJson<StyleSpecification>(STYLE); } catch { this.mapFailed = true; throw new Error('The map could not be loaded'); }
    const { style, firstAbove } = restyle(raw);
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
    map.addLayer(this.layer, firstAbove);
    map.addSource('alerts', { type: 'geojson', data: EMPTY });
    const color = ['get', 'color'] as unknown as string;
    map.addLayer({ id: 'alert-fill', type: 'fill', source: 'alerts', paint: { 'fill-color': color, 'fill-opacity': ['case', ['get', 'warning'], 0.14, 0.06] } }, firstAbove);
    // A dark edge under each outline keeps it readable over bright radar.
    map.addLayer({ id: 'alert-edge', type: 'line', source: 'alerts', filter: ['get', 'warning'], paint: { 'line-color': '#0a1323', 'line-width': 4.5, 'line-opacity': 0.6 } }, firstAbove);
    map.addLayer({ id: 'alert-line', type: 'line', source: 'alerts', paint: { 'line-color': color, 'line-width': ['case', ['get', 'warning'], 1.8, 0.8], 'line-opacity': ['case', ['get', 'warning'], 0.95, 0.5] } }, firstAbove);
    this.toggleAlerts(this.alertsShown);
    map.on('click', (e) => {
      if (!this.full || !this.alertsShown) return;
      const p = e.point;
      const ids = new Set(map.queryRenderedFeatures([[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]], { layers: ['alert-fill'] }).map((f) => String(f.properties.id)));
      const list = [...ids].flatMap((id) => this.alerts?.byId.get(id) ?? []);
      if (list.length) this.onAlertTap(list);
    });
    map.on('moveend', () => { clearTimeout(this.moveTimer); this.moveTimer = window.setTimeout(() => this.syncGrid(), 350); });
    map.getCanvas().addEventListener('webglcontextrestored', () => { this.loader.resetImages(); this.layer.clear(); setTimeout(() => this.player.draw(), 300); });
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
    }
  }
  recenter(): void { if (this.city) this.map?.easeTo({ center: [this.city.lon, this.city.lat], zoom: 6.8 }); }

  async refresh(): Promise<void> {
    if (!this.map) return;
    await Promise.all([this.loader.refresh(), this.refreshAlerts()]);
  }
  toggleAlerts(on: boolean): void {
    this.alertsShown = on;
    // The switch can be set before the map has its layers. init() applies it again once they exist.
    for (const l of ['alert-fill', 'alert-edge', 'alert-line']) if (this.map?.getLayer(l)) this.map.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none');
  }
  async refreshAlerts(): Promise<void> {
    const seq = ++this.alertSeq;
    if (!this.city) return;
    try {
      const r = await loadAlertMap(this.city.state);
      if (seq !== this.alertSeq) return;
      this.alerts = r;
      this.alertsPartial = r.partial;
      this.map?.getSource<GeoJSONSource>('alerts')?.setData(r.shapes);
    } catch { this.alertsPartial = true; }
    this.onState();
  }
}
