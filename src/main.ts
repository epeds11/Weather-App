import './styles.css';
import { cachedAir, loadAir, type Air } from './air';
import { h, svg } from './dom';
import { cachedHistory, isCurrent, loadHistory, type History } from './history';
import { holdTiles } from './gate';
import { UI } from './icons';
import { cachedWeather, loadWeather, type Weather } from './nws';
import type { RadarMap } from './radar/map';
import type { Soon } from './nowcast';
import { cachedOutlook, loadOutlook, outlookIsFresh, type Outlook } from './outlook';
import { cachedRisk, loadRisk, riskIsFresh, type Risk } from './risk';
import { Store, inLower48, placeName, type City } from './store';
import { DAY, MIN, ago, dayKey } from './time';
import { openAbout } from './views/about';
import { airView } from './views/air';
import { watchKeyboard } from './keyboard';
import { openCities, searchBox } from './views/cities';
import { problem, skeleton } from './views/common';
import { startOnTemp } from './views/curve';
import { dailyView, hourlyView, openOnly } from './views/forecast';
import { historyView } from './views/history';
import { installSteps, isInstalled, type Platform } from './views/install';
import type { RadarView } from './views/radar';
import { showSky, skyChanges, topColor } from './sky';
import { showToday, skyNow, todayView } from './views/today';
import { cachedYear, loadYear, yearIsCurrent, type Year } from './year';

const TABS = ['today', 'daily', 'hourly', 'radar', 'air', 'history'] as const;
type Tab = (typeof TABS)[number];
const NAMES: Record<Tab, string> = { today: 'Today', daily: 'Daily', hourly: 'Hourly', radar: 'Radar', air: 'Air Quality', history: 'History' };

const platform = (document.documentElement.dataset.platform ?? 'android') as Platform;
const store = new Store();
const app = document.getElementById('app')!;
const fromHash = (): Tab => TABS.find((t) => t === location.hash.slice(1)) ?? 'today';

let tab: Tab = fromHash();
let wx: Weather | null = null;
let air: Air | null = null;
let wxError = '';
let airError = false;
let hist: History | null = null;
let histError = false;
let histLoading = '';
let histTried = 0;
let soon: Soon | null = null;
let soonTried = 0;
let risk: Risk | null = null;
let riskTried = 0;
let outlook: Outlook | null = null;
let outlookTried = 0;
let outlookError = false;
let year: Year | null = null;
let yearError = false;
let yearLoading = '';
let yearTried = 0;
let failed: string[] = [];
let radar: RadarMap | null = null;
let radarView: RadarView | null = null;
let radarError = false;
let radarStarting = false;
let radarAt = 0;
let shownCity = '';
let drawn = ''; // the place Today is showing right now
const radarSlot = h('div', { cls: 'radar-slot mini' }, h('p', { cls: 'slot-note' }, 'Loading radar…'));

const cityBtn = h('button', { cls: 'city-btn', onclick: () => openCities(store) });
const status = h('button', { cls: 'status', onclick: () => void refresh(true) });
const banner = h('div', { cls: 'banner', role: 'status' });
const main = h('main', { id: 'main' });
// Lets Today fill exactly one screen, whatever the phone or browser bars leave free.
const measure = (): void => main.style.setProperty('--view-h', `${main.clientHeight}px`);
new ResizeObserver(measure).observe(main);
const backdrop = h('div', { cls: 'backdrop', 'aria-hidden': 'true' });
main.addEventListener('scroll', () => fadeSky(), { passive: true });
// Phones flash a scroll line when a screen opens. The styles hide it until that screen has been scrolled.
document.addEventListener('scroll', (e) => { scrolledAt = Date.now(); if (e.target instanceof HTMLElement) e.target.classList.toggle('moved', e.target.scrollTop > 0); }, { capture: true, passive: true });
let scrolledAt = 0, touching = false, queued = 0;
for (const [on, yes] of [['pointerdown', true], ['pointerup', false], ['pointercancel', false]] as const) document.addEventListener(on, () => { touching = yes; }, { capture: true, passive: true });
/** Shows newly loaded data on these tabs. Several arrive in the first seconds, so they are drawn together, and never under a moving finger or while a tab is still easing in. */
function redraw(...on: Tab[]): void {
  if (!on.includes(tab)) return;
  const busy = (): boolean => touching || Date.now() - scrolledAt < 250 || main.classList.contains('enter');
  const draw = (): void => { if (busy()) queued = window.setTimeout(draw, 120); else render(); };
  clearTimeout(queued);
  queued = window.setTimeout(draw, 150);
}
/** The moving sky fades as Today scrolls, and rests once it is gone. */
function fadeSky(): void {
  const c = backdrop.querySelector('canvas');
  if (c) c.style.opacity = String(Math.max(0, Math.round((1 - main.scrollTop / Math.max(200, main.clientHeight * 0.7)) * 50) / 50));
}
/** Leaves a picture of the sky as it was, fading away over the new one. */
function blendSky(): void {
  const c = backdrop.querySelector('canvas');
  if (!c?.width || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const old = backdrop.cloneNode(false) as HTMLElement, copy = c.cloneNode() as HTMLCanvasElement;
  copy.getContext('2d')?.drawImage(c, 0, 0);
  old.append(copy);
  old.classList.add('leaving');
  setTimeout(() => old.remove(), 800);
  app.querySelector('.leaving')?.remove();
  backdrop.after(old);
}
/** The sky fills the screen behind Today, and leaves a quiet tint behind the other tabs. */
function paintSky(city: City): void {
  const sky = wx ? skyNow(city, wx) : null;
  if (sky && tab === 'today' && (!backdrop.classList.contains(sky.name) || Math.abs(Number(backdrop.style.getPropertyValue('--gold')) - sky.gold) > 0.1 || skyChanges(sky.scene))) blendSky();
  backdrop.className = `backdrop ${sky && tab !== 'radar' ? sky.name : 'none'}${tab === 'today' ? '' : ' calm'}`;
  backdrop.style.setProperty('--gold', sky ? sky.gold.toFixed(2) : '0');
  if (sky && tab === 'today') { const c = showSky(sky.scene); if (!c.isConnected) backdrop.append(c); } else backdrop.replaceChildren();
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', topColor(getComputedStyle(backdrop).backgroundColor, tab === 'radar' || !sky ? 0 : sky.gold * (tab === 'today' ? 1 : 0.4), tab === 'today' && !!sky));
}
const tabs = h('nav', { cls: 'tabs', 'aria-label': 'Sections' }, TABS.map((t) =>
  h('button', { 'data-tab': t, onclick: () => go(t) }, svg(UI[t]), h('span', null, NAMES[t]))));

function go(t: string): void {
  const same = tab === t, from = tab;
  tab = t as Tab;
  if (!same) app.querySelector('.leaving')?.remove();
  if (t === 'radar') radarView?.showRadar(); // tapping Radar always leaves whatever layer was open
  history.replaceState(history.state, '', `#${t}`);
  if (!same) startOnTemp();
  if (same && t !== 'radar') { main.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  const way = TABS.indexOf(t as Tab) > TABS.indexOf(from) ? 1 : -1;
  render();
  main.scrollTop = 0;
  enter(way);
}

/** Eases a newly opened tab into place. Updates to a tab that is already open just appear. */
let entering = 0;
function enter(way: number): void {
  main.style.setProperty('--way', `${way * 18}px`);
  main.classList.add('enter');
  clearTimeout(entering);
  entering = window.setTimeout(() => main.classList.remove('enter'), 800);
}

function goHour(t: number): void {
  openOnly(t);
  go('hourly');
  main.querySelector(`[data-t="${t}"]`)?.scrollIntoView({ block: 'start' });
}

watchKeyboard();
function welcome(): void {
  const inst = isInstalled();
  const find = h('section', { cls: 'install' }, h('h3', null, inst ? 'Add your first city or zip code' : 'Or try it in the browser'), searchBox(store, () => {}));
  app.className = 'welcome';
  app.replaceChildren(h('div', { cls: 'welcome-in' },
    h('img', { src: '../icons/icon-192.png', alt: '', width: '84', height: '84' }),
    h('h1', null, 'The Weather'), h('p', null, 'Radar, forecasts, warnings and air quality for the cities you choose.'),
    inst ? null : installSteps(platform), find,
    h('p', { cls: 'fine' }, 'This app cannot send alerts when it is closed. Keep emergency alerts turned on in your phone settings.')));
}

const ahead = (p: { end: number }): boolean => p.end > Date.now();

function render(): void {
  clearTimeout(queued);
  const city = store.active;
  if (!city) { shownCity = ''; radar?.pause(); welcome(); return; }
  if (!tabs.isConnected) {
    app.className = '';
    app.replaceChildren(backdrop, h('header', { cls: 'top' }, cityBtn, h('div', { cls: 'top-right' }, status, h('button', { cls: 'icon-btn', 'aria-label': 'About this app', onclick: () => openAbout(platform, isInstalled()) }, svg(UI.info)))), banner, main, tabs);
  }
  cityBtn.replaceChildren(svg(UI.pin), h('span', null, placeName(city)), svg(UI.down));
  cityBtn.setAttribute('aria-label', `${placeName(city)}, ${city.state}. Change place`);
  for (const b of tabs.children) { const on = (b as HTMLElement).dataset.tab === tab; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  app.dataset.tab = tab;

  main.classList.remove('enter');
  const y = main.scrollTop;
  const x = main.querySelector('.strip.hours')?.scrollLeft ?? 0;
  if (tab !== 'radar') radar?.pause();
  if (tab !== 'today') drawn = '';
  const wait = () => (wxError ? problem(wxError, () => void refresh(true)) : skeleton());
  switch (tab) {
    case 'today':
      if (!wx) { main.replaceChildren(wait()); break; }
      measure();
      showToday(main, todayView({ city, wx, yesterday: hist?.days.find((d) => d.key === dayKey(Date.now() - DAY, city.tz))?.high ?? null, outlook, air, airFailed: airError, soon: soon && Date.now() - soon.at < 15 * MIN ? soon : null, risk, go, goHour, radarSlot }), drawn === city.id);
      drawn = city.id;
      if (x) main.querySelector('.strip.hours')?.scrollTo(x, 0); // an update must not lose the hour being looked at
      placeRadar(radarSlot, false);
      break;
    case 'hourly': main.replaceChildren(wx?.hourly.some(ahead) ? hourlyView(city, wx, render) : wx ? problem('The hourly forecast is unavailable right now.', () => void refresh(true)) : wait()); break;
    case 'daily': main.replaceChildren(wx?.daily.some(ahead) ? dailyView(city, wx, outlook, outlookError) : wx ? problem('The daily forecast is unavailable right now.', () => void refresh(true)) : wait()); break;
    case 'air': main.replaceChildren(air ? airView(city, air) : airError ? problem(navigator.onLine ? 'Air quality is not responding right now.' : 'You are offline, and no air quality is saved for this city yet.', () => void refresh(true)) : skeleton()); break;
    case 'history':
      loadPast(city);
      main.replaceChildren(hist ? historyView(city, hist, { data: year, failed: yearError, ask: () => void loadThisYear(city) }) : histError ? problem(navigator.onLine ? 'Past weather is not responding right now.' : 'You are offline, and no past weather is saved for this place yet.', () => { histError = false; histTried = 0; render(); }) : skeleton());
      break;
    case 'radar':
      if (radarView) {
        if (main.firstElementChild !== radarView.el) main.replaceChildren(radarView.el);
        radarView.setCity(city);
        radar!.homeTemp = (t) => (t === null ? wx?.now?.temp : wx?.hourly.find((p) => p.t === t)?.temp) ?? null;
        placeRadar(radarView.slot, true);
      } else main.replaceChildren(radarError ? problem(navigator.onLine ? 'The map could not be loaded.' : 'You are offline. Radar needs a connection.', () => { radarError = false; render(); }) : skeleton());
      void startRadar();
      break;
  }
  main.scrollTop = y;
  paintSky(city);
  fadeSky();
  chrome();
}

/** Extras for the Today tab. They come after the forecast, and nothing waits for them. */
async function loadExtras(city: City, force: boolean): Promise<void> {
  if (!navigator.onLine) return;
  const now = Date.now();
  const mine = () => store.active?.id === city.id;
  const jobs: Promise<void>[] = [];
  if (!outlookIsFresh(outlook) && (force || now - outlookTried > 10 * MIN)) {
    outlookTried = now;
    jobs.push(loadOutlook(city).then((x) => { if (mine()) { outlook = x; outlookError = false; redraw('today', 'daily'); } },
      (e) => { if (mine()) { outlookError = true; redraw('daily'); } throw e; }));
  }
  const near = inLower48(city); // the radar and storm outlooks only cover these states
  if (near && (force || now - soonTried > 4.5 * MIN)) {
    soonTried = now;
    jobs.push(import('./radar/soon').then((m) => m.loadSoon(city)).then((s) => { if (mine()) { soon = s; redraw('today'); } }));
  }
  if (near && !riskIsFresh(risk) && (force || now - riskTried > 10 * MIN)) {
    riskTried = now;
    jobs.push(loadRisk(city).then((r) => { if (mine()) { risk = r; redraw('today'); } }));
  }
  for (const r of await Promise.allSettled(jobs)) if (r.status === 'rejected') console.warn('Extra failed to load', r.reason);
}

/** Loads only when "This year" is opened. */
async function loadThisYear(city: City): Promise<void> {
  if (yearLoading === city.id || Date.now() - yearTried < 10 * MIN || (year && yearIsCurrent(year, city))) return;
  yearTried = Date.now(); // as with the past month, a failed try counts
  yearLoading = city.id;
  const mine = () => store.active?.id === city.id;
  try {
    const recent = async () => { await past; return mine() && hist && !hist.partial ? hist.days : []; };
    const work = loadYear(city, recent, (y) => { if (mine() && year?.end !== y.end) { year = y; redraw('history'); } });
    holdTiles(work);
    const y = await work;
    if (mine()) year = y;
  } catch (e) {
    console.warn('This year failed to load', e);
    if (mine() && !year) yearError = true;
  }
  if (yearLoading === city.id) yearLoading = '';
  if (mine()) redraw('history');
}

/** History changes once a day, so it loads only when its tab is open. */
let past: Promise<void> = Promise.resolve();
function loadPast(city: City, quiet = false): void {
  if (histLoading === city.id || Date.now() - histTried < 10 * MIN || (hist && isCurrent(hist, city))) return;
  histTried = Date.now(); // even a failed try counts, so a struggling server is not asked over and over
  histLoading = city.id;
  past = fetchPast(city, quiet);
}
/** Once Today has settled, gets History ready in the background, so its tab opens right away. Only once a day for each place. */
let warmed = '';
function warmPast(city: City): void {
  const key = `${city.id} ${dayKey(Date.now(), city.tz)}`;
  if (warmed === key || !navigator.onLine || document.hidden || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  warmed = key;
  let waits = 15;
  const start = (): void => {
    if (store.active?.id !== city.id) return;
    // Both use the same server, and someone looking at the radar should not wait for History.
    if (tab === 'radar' && !radarError && !radar?.active.loader.settled && waits-- > 0) setTimeout(start, 2000); else loadPast(city, true);
  };
  setTimeout(start, 2500);
}
async function fetchPast(city: City, quiet: boolean): Promise<void> {
  const mine = () => store.active?.id === city.id;
  try {
    const work = loadHistory(city, (x) => { if (mine() && !hist) { hist = x; redraw('history'); } });
    if (!quiet) holdTiles(work);
    const x = await work;
    if (mine()) hist = x;
  } catch (e) {
    console.warn('History failed to load', e);
    if (mine()) { if (hist?.partial) hist = null; if (quiet) histTried = 0; else histError = true; } // opening the tab tries again
  }
  if (histLoading === city.id) histLoading = '';
  if (mine()) redraw('history', ...(hist ? ['today' as const] : [])); // Today compares with yesterday
}

function placeRadar(slot: HTMLElement, full: boolean): void {
  if (radar && slot.isConnected) {
    radar.mount(slot, full, radarView?.covered);
    radarView?.update();
  } else if (!full) {
    slot.firstElementChild!.textContent = radarError ? 'Radar is unavailable right now.' : 'Loading radar…';
    void startRadar();
  }
}

/** The map code is large, so it loads after the forecast is already on screen. */
async function startRadar(): Promise<void> {
  const city = store.active;
  if (radar || radarStarting || radarError || !city) return;
  radarStarting = true;
  try {
    const [{ RadarMap }, { RadarView }] = await Promise.all([import('./radar/map'), import('./views/radar')]);
    const r = new RadarMap();
    // The map needs a sized element on the page before it can start.
    const hold = h('div', { cls: 'radar-hold' }, r.host);
    document.body.append(hold);
    try { await r.init(city); } finally { hold.remove(); }
    radar = r;
    radarView = new RadarView(r, () => store.active?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone, () => void r.refresh());
    r.onState = () => radarView!.update();
    radarAt = Date.now();
    if (store.active) r.setCity(store.active);
  } catch (e) {
    console.warn('Radar failed to start', e);
    radarError = true;
  }
  radarStarting = false;
  if (tab === 'radar') render(); else redraw('today');
}

function chrome(): void {
  const t = wx?.updated;
  status.textContent = loading ? 'Updating…' : t ? `Updated ${ago(t)}` : '';
  status.setAttribute('aria-label', `${status.textContent}. Refresh now`);
  const stale = t ? Date.now() - t > 45 * MIN : false;
  let msg = '';
  if (!navigator.onLine) msg = wx ? `You are offline. Showing what was saved ${ago(wx.updated)}.` : 'You are offline.';
  else if (wx && wxError) msg = `Weather updates are failing. Showing what was saved ${ago(wx.updated)}.`;
  else if (failed.includes('warnings')) msg = 'Warnings could not be checked. They may be out of date.';
  else if (failed.length) msg = `Could not update the ${failed.join(' or ')}.`;
  else if (store.saveFailed) msg = 'This browser is blocking storage, so your cities will not be saved.';
  else if (stale && !loading) msg = `This forecast is from ${ago(t!)}.`;
  if (banner.textContent !== msg) banner.textContent = msg;
  banner.classList.toggle('show', !!msg);
}

let loading = false;
let seq = 0;
async function refresh(force = false): Promise<void> {
  const city = store.active;
  if (!city) return;
  if (loading && !force) return; // the one under way will finish; starting over each minute would never end on a slow connection
  const now = Date.now();
  if (radar && (force || now - radarAt > 4.5 * MIN)) { radarAt = now; void radar.refresh(); }
  if (force) { radarError = false; histError = false; histTried = 0; yearError = false; yearTried = 0; }
  const needWx = force || !wx || !!wxError || failed.length > 0 || now - wx.updated > 9.5 * MIN;
  const needAir = force || !air || now - air.updated > 55 * MIN;
  if (!needWx && !needAir) { chrome(); void loadExtras(city, force).then(() => warmPast(city)); return; }
  const n = ++seq, first = !wx || !!wxError; // nothing is on screen yet, so show it the moment it arrives
  loading = true;
  chrome();
  const mine = () => n === seq && store.active?.id === city.id;
  await Promise.all([
    needWx ? loadWeather(city).then((r) => { if (mine()) { wx = r.data; failed = r.failed; wxError = ''; } }, () => { if (mine()) { failed = []; wxError = navigator.onLine ? 'The National Weather Service is not responding right now.' : 'You are offline, and nothing is saved for this city yet.'; } }) : null,
    needAir ? loadAir(city).then((a) => { if (mine()) { air = a; airError = false; } }, () => { if (mine()) airError = true; }) : null,
  ]);
  if (!mine()) return;
  loading = false;
  chrome();
  if (first) render(); else redraw(...TABS);
  void loadExtras(city, force).then(() => warmPast(city));
}

function cityChanged(): void {
  const city: City | null = store.active;
  if (city && city.id !== shownCity) {
    shownCity = city.id;
    seq++; loading = false; // whatever is still loading was for the last place
    wx = cachedWeather(city); air = cachedAir(city); hist = cachedHistory(city); year = cachedYear(city); risk = cachedRisk(city); outlook = cachedOutlook(city); soon = null;
    wxError = ''; airError = false; histError = false; histTried = 0; yearError = false; yearTried = 0; soonTried = 0; riskTried = 0; outlookTried = 0; outlookError = false; failed = [];
    radar?.setCity(city);
    render();
    enter(0);
    void refresh();
  } else render();
}
store.subscribe(cityChanged);

// Stay current while open, and catch up right away when the phone wakes or reconnects.
setInterval(() => { if (!document.hidden) { if (store.active && main.isConnected) paintSky(store.active); chrome(); void refresh(); } }, MIN);
document.addEventListener('visibilitychange', () => { if (document.hidden) radar?.pause(); else { chrome(); void refresh(); } });
addEventListener('online', () => void refresh(true));
addEventListener('offline', () => { chrome(); radarView?.update(); });
addEventListener('hashchange', () => { if (fromHash() !== tab) { tab = fromHash(); render(); } });

if ('serviceWorker' in navigator && import.meta.env.PROD) void navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => undefined);
cityChanged();
