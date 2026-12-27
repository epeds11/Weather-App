import { clamp } from './dom';
import { wordForce, type Force, type condition } from './icons';
import { moonLit, moonPhase } from './moon';
import { MIN } from './time';

// The moving sky behind the current weather on Today. Everything is drawn here with simple shapes, so it needs no downloads and works offline.

export interface Scene {
  sun: boolean; moon: boolean; stars: number;
  clouds: number; tone: 'light' | 'grey' | 'dark' | 'night';
  rain: number; snow: number; fog: boolean; gusts: boolean; bolts: boolean; hot: boolean;
  /** How hard the wind pushes things across the screen, in mph. Positive is to the right, which is a wind from the west. */
  wind: number;
  /** Sunrise and sunset light: 0 none, 1 at its strongest. */
  gold: number;
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

export function sceneFor(kind: ReturnType<typeof condition>, text: string, day: boolean, mph: number | null, dir: string, gold = 0, force: Force = wordForce(text) ?? 2): Scene {
  const at = POINTS.indexOf(dir);
  const wind = clamp(mph ?? 0, 0, 45) * (at < 0 ? 0.5 : -Math.sin((at * Math.PI) / 8));
  const much = [0.55, 1, 1.7][force - 1]!;
  const s: Scene = { sun: false, moon: false, stars: 0, clouds: 0, tone: day ? 'light' : 'night', rain: 0, snow: 0, fog: false, gusts: false, bolts: false, hot: false, wind, gold: Math.round(gold * 2) / 2 };
  const open = (stars: number) => { s.sun = day; s.moon = !day; s.stars = day ? 0 : stars * (1 - 0.7 * s.gold); };
  switch (kind) {
    case 'clear': open(60); break;
    case 'hot': open(60); s.hot = day; break;
    case 'few': open(36); s.clouds = 4; break;
    case 'wind': s.clouds = 5; s.gusts = true; break;
    case 'cloudy': s.clouds = 9; break;
    case 'fog': s.clouds = 3; s.fog = true; break;
    case 'showers': open(14); s.clouds = 6; s.rain = 0.7 * much; break;
    case 'rain': s.clouds = 8; s.rain = much; break;
    case 'storm': s.clouds = 9; s.rain = [0.8, 1.5, 2.1][force - 1]!; s.bolts = true; break;
    case 'snow': s.clouds = 6; s.snow = much; break;
    case 'mix': s.clouds = 8; s.rain = s.snow = 0.5 * much; break;
  }
  if (day && (['rain', 'mix', 'snow', 'cloudy', 'fog'].includes(kind))) s.tone = 'grey';
  if (kind === 'storm') s.tone = 'dark';
  return s;
}

/** Sunrise and sunset color, 0 to 1: it builds over the half hour of twilight and fades about 50 minutes into the day. */
export function goldenLight(t: number, sun: { rise: number; set: number } | null): number {
  if (!sun) return 0;
  const up = Math.min(t - sun.rise, sun.set - t) / MIN; // minutes of sun, or of dark when below zero
  const x = clamp(up >= 0 ? 1 - up / 50 : 1 + up / 32, 0, 1);
  return x * x * (3 - 2 * x);
}

/** The exact color along the top edge of the page. Android paints the strip behind its clock with it, so the two run together. Same layers as .backdrop in the styles: the sky, the sunset tint, then the shade behind the header. */
export function topColor(sky: string, gold: number, shaded: boolean): string {
  const n = (sky.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  const base = sky.startsWith('color(') ? n.map((v) => v * 255) : n;
  const over = (from: number[], to: number[], by: number): number[] => from.map((v, i) => v + (to[i]! - v) * by);
  const c = over(over(base, [56, 64, 124], gold), [8, 18, 36], shaded ? 0.5 : 0);
  return `rgb(${c.map(Math.round).join(', ')})`;
}

const TINT = { light: '255,255,255', grey: '214,226,242', dark: '150,150,190', night: '150,172,214' };
const THICK = { light: 0.085, grey: 0.062, dark: 0.09, night: 0.075 };
const rnd = (a: number, b: number): number => a + Math.random() * (b - a);

interface Bit { x: number; y: number; z: number; at: number }
interface Puff { x: number; y: number; z: number; k: number; art: number }
interface Bolt { path: [number, number][]; age: number }

function sprite(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (g) draw(g);
  return c;
}
function glow(g: CanvasRenderingContext2D, x: number, y: number, r: number, stops: [number, string][]): void {
  const f = g.createRadialGradient(x, y, 0, x, y, r);
  for (const [at, c] of stops) f.addColorStop(at, c);
  g.fillStyle = f;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}

class Sky {
  readonly canvas = document.createElement('canvas');
  private readonly back = document.createElement('canvas');
  private g = this.canvas.getContext('2d');
  private scene: Scene | null = null;
  private key = '';
  private w = 0;
  private h = 300;
  /** Where the page starts below the header. The sky itself runs to the top edge of the phone. */
  private top = 0;
  /** How much bigger to draw the sun when there is more sky to fill. */
  private big = 1;
  private stale = true;
  private last = 0;
  private t = 0;
  private running = false;
  private still = matchMedia('(prefers-reduced-motion: reduce)');
  private puffs: Puff[] = [];
  private cloudArt: HTMLCanvasElement[] = [];
  private bandArt: HTMLCanvasElement | null = null;
  private rayArt: HTMLCanvasElement | null = null;
  private drops: Bit[] = [];
  private flakes: Bit[] = [];
  private stars: Bit[] = [];
  private bolt: Bolt | null = null;
  private nextBolt = 0;

  constructor() {
    this.canvas.className = 'sky';
    this.canvas.setAttribute('aria-hidden', 'true');
    new ResizeObserver(() => { if (this.canvas.isConnected) this.draw(0); }).observe(this.canvas);
    this.still.addEventListener('change', () => this.start());
    // Phones can throw away finished pictures while the app is in the background, so they are painted again on the way back.
    this.canvas.addEventListener('contextrestored', () => this.paint());
    let left = 0;
    document.addEventListener('visibilitychange', () => { if (document.hidden) left = Date.now(); else if (Date.now() - left > 60_000) this.paint(); });
  }

  /** Keeps going smoothly when the same weather is shown again after an update. */
  show(scene: Scene): HTMLCanvasElement {
    const key = keyOf(scene);
    this.scene = scene;
    if (key !== this.key) { this.key = key; this.stale = true; }
    this.start();
    return this.canvas;
  }

  /** Whether showing this would redraw the sky rather than carry on with it. */
  changes(scene: Scene): boolean { return !!this.key && keyOf(scene) !== this.key; }

  private start(): void {
    if (this.running) return;
    this.running = true;
    this.last = 0;
    requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    if (!this.canvas.isConnected) { this.running = false; return; } // another tab is open
    if (this.still.matches) { this.running = false; this.draw(0); return; }
    requestAnimationFrame(this.tick);
    if (now - this.last < 31) return; // 30 pictures a second is smooth enough and easy on the battery
    const dt = this.last ? Math.min(0.06, (now - this.last) / 1000) : 0;
    this.last = now;
    if (this.canvas.style.opacity !== '0') this.draw(dt); // nothing to draw once it has scrolled out of view
  };

  private build(): void {
    const s = this.scene!, more = this.big;
    this.stale = false;
    const bits = (n: number): Bit[] => Array.from({ length: Math.round(n) }, () => ({ x: Math.random(), y: Math.random(), z: Math.random(), at: rnd(0, 6.28) }));
    this.drops = bits(100 * s.rain * more);
    this.flakes = bits(110 * s.snow * more);
    this.stars = bits(s.stars * more);
    this.puffs = Array.from({ length: s.clouds }, (_, i) => ({ x: (i + rnd(0, 0.7)) / s.clouds, y: rnd(-0.12, 0.42), z: rnd(0.4, 1), k: rnd(0.75, 1.35) * Math.min(1.35, more), art: i % 3 }));
    this.bolt = null;
    this.nextBolt = this.t + rnd(2, 4);
    this.paint();
  }

  /** The clouds, fog and sunbeams, painted once and then moved about. */
  private paint(): void {
    const s = this.scene;
    if (!s) return;
    const tint = s.gold && s.tone !== 'dark' ? '255,205,190' : TINT[s.tone], thick = THICK[s.tone];
    this.cloudArt = s.clouds ? [0, 1, 2].map(() => sprite(480, 200, (g) => {
      // Many faint puffs, piled high in the middle and thin at the ends, over a flatter base.
      for (let i = 0; i < 46; i++) {
        const u = (i / 45) * 2 - 1, tall = 1 - u * u, r = 26 + rnd(10, 40) * tall;
        glow(g, 240 + u * 190 + rnd(-14, 14), 138 - r * 0.5 - rnd(0, 46) * tall, r, [[0, `rgba(${tint},${thick * 1.5})`], [0.6, `rgba(${tint},${thick})`], [1, `rgba(${tint},0)`]]);
      }
    })) : [];
    this.bandArt = s.fog ? sprite(600, 90, (g) => { g.scale(1, 0.15); glow(g, 300, 300, 300, [[0, 'rgba(222,232,244,.34)'], [0.6, 'rgba(222,232,244,.16)'], [1, 'rgba(222,232,244,0)']]); }) : null;
    const warm = s.hot || s.gold ? '255,190,120' : '255,236,170';
    this.rayArt = s.sun ? sprite(640, 640, (g) => {
      g.translate(320, 320);
      const f = g.createRadialGradient(0, 0, 40, 0, 0, 320);
      f.addColorStop(0, `rgba(${warm},.045)`); f.addColorStop(1, `rgba(${warm},0)`);
      g.fillStyle = f;
      for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283 + rnd(-0.08, 0.08), b = rnd(0.09, 0.2); for (let j = 1; j <= 7; j++) { g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, 320, a - (b * j) / 7, a + (b * j) / 7); g.fill(); } }
    }) : null;
  }

  private draw(dt: number): void {
    const g = this.g, s = this.scene;
    const w = this.canvas.clientWidth, H = this.canvas.clientHeight;
    if (!g || !s || !w || !H) return;
    const k = Math.min(2, devicePixelRatio || 1);
    if (w !== this.w || H !== this.h || this.canvas.width !== Math.round(w * k)) {
      if (Math.abs(H - this.h) > 40) this.stale = true;
      this.w = w; this.h = H; this.top = document.getElementById('main')?.offsetTop ?? 0; this.big = clamp((H - this.top) / 300, 1, 1.7);
      this.canvas.width = Math.round(w * k); this.canvas.height = Math.round(H * k);
    }
    if (this.stale) this.build();
    this.t += dt;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, w, H);
    this.drawClouds(g, w, s, dt);
    if (s.clouds) this.thinBehindWords(g);
    // Sunlight, moonlight and stars go in underneath the clouds already drawn.
    if (s.sun || s.moon) {
      const back = this.back;
      if (back.width !== this.canvas.width || back.height !== this.canvas.height) { back.width = this.canvas.width; back.height = this.canvas.height; }
      const b = back.getContext('2d');
      if (b) {
        b.setTransform(k, 0, 0, k, 0, 0);
        b.clearRect(0, 0, w, H);
        if (s.stars) this.drawStars(b, w);
        if (s.sun) this.drawSunlight(b, s.hot || s.gold > 0); else this.drawMoonlight(b);
        g.globalCompositeOperation = 'destination-over';
        g.drawImage(back, 0, 0, w, H);
        g.globalCompositeOperation = 'source-over';
      }
    }
    if (s.bolts) this.drawBolt(g, w, dt);
    if (s.fog) this.drawFog(g, w);
    if (s.gusts) this.drawGusts(g, w, s.wind);
    if (s.rain) this.drawRain(g, w, s, dt);
    if (s.snow) this.drawSnow(g, w, s, dt);
  }

  /** White words on a white cloud are hard to read, so clouds fade as they pass behind them. */
  private thinBehindWords(g: CanvasRenderingContext2D): void {
    const words = document.querySelector<HTMLElement>('.hero-text');
    if (!words) return;
    const a = words.getBoundingClientRect(), c = this.canvas.getBoundingClientRect();
    g.save();
    g.globalCompositeOperation = 'destination-out';
    const half = Math.min(a.width, 300) / 2;
    g.translate(a.left - c.left + half, a.top - c.top + a.height / 2);
    g.scale((half + 50) / 150, (a.height / 2 + 26) / 150);
    glow(g, 0, 0, 150, [[0, 'rgba(0,0,0,.8)'], [0.65, 'rgba(0,0,0,.72)'], [1, 'rgba(0,0,0,0)']]);
    g.restore();
  }

  /** The middle and size of the sun or moon in the weather picture. The sky only adds light around it, so there is never a second one. */
  private orb(): { x: number; y: number; r: number } | null {
    const a = document.querySelector('.hero-art .orb')?.getBoundingClientRect();
    if (!a?.width) return null;
    const c = this.canvas.getBoundingClientRect();
    return { x: a.left - c.left + a.width / 2, y: a.top - c.top + a.height / 2, r: a.width / 2 };
  }

  private drawSunlight(g: CanvasRenderingContext2D, hot: boolean): void {
    const o = this.orb();
    if (!o) return;
    const c = hot ? '255,176,96' : '255,226,140', wide = 150 * Math.min(1.25, this.big), breath = 1 + 0.1 * Math.sin(this.t * 0.8);
    glow(g, o.x, o.y, wide * breath, [[0, `rgba(${c},.5)`], [0.35, `rgba(${c},.2)`], [1, `rgba(${c},0)`]]);
    if (this.rayArt) { g.save(); g.translate(o.x, o.y); g.rotate(this.t * 0.05); g.drawImage(this.rayArt, -wide * 1.5, -wide * 1.5, wide * 3, wide * 3); g.restore(); }
  }

  private drawMoonlight(g: CanvasRenderingContext2D): void {
    const o = this.orb(), lit = moonLit(moonPhase(Date.now()));
    if (!o) return;
    const swell = 0.5 + 0.5 * Math.sin(this.t * 0.85), bright = (0.06 + 0.94 * lit) * (0.6 + 0.4 * swell);
    glow(g, o.x, o.y, o.r * (3.3 + 0.7 * swell), [[0, `rgba(226,234,255,${0.6 * bright})`], [0.27, `rgba(220,230,255,${0.5 * bright})`], [0.5, `rgba(200,215,255,${0.17 * bright})`], [1, 'rgba(190,208,255,0)']]);
  }

  private drawStars(g: CanvasRenderingContext2D, w: number): void {
    for (const b of this.stars) {
      g.fillStyle = `rgba(226,234,255,${(0.3 + 0.5 * b.z) * (0.62 + 0.38 * Math.sin(this.t * (0.6 + b.z) + b.at))})`;
      g.beginPath(); g.arc(b.x * w, b.y * this.h * 0.9, 0.5 + b.z * 0.9, 0, 6.2832); g.fill();
    }
  }

  private drawClouds(g: CanvasRenderingContext2D, w: number, s: Scene, dt: number): void {
    const push = (s.wind < 0 ? -1 : 1) * (5 + Math.abs(s.wind) * 0.8);
    for (const c of this.puffs) {
      const cw = 240 * c.k, span = w + cw;
      c.x = (((c.x + (push * c.z * dt) / span) % 1) + 1) % 1;
      const art = this.cloudArt[c.art];
      if (art) { g.globalAlpha = 0.55 + 0.45 * c.z; g.drawImage(art, c.x * span - cw, c.y * this.h, cw, 100 * c.k); }
    }
    g.globalAlpha = 1;
  }

  private drawRain(g: CanvasRenderingContext2D, w: number, s: Scene, dt: number): void {
    const H = this.h;
    const lean = clamp(s.wind / 55, -0.6, 0.6), wide = w + 200;
    g.lineCap = 'round';
    for (const d of this.drops) {
      const v = 430 + 420 * d.z;
      d.y += (v * dt) / (H + 30);
      d.x += (v * lean * dt) / wide;
      if (d.y > 1) { d.y -= 1; d.x = Math.random(); }
      d.x = ((d.x % 1) + 1) % 1;
      const x = d.x * wide - 100, y = d.y * (H + 30) - 30, len = 9 + 13 * d.z;
      g.strokeStyle = `rgba(196,222,255,${0.16 + 0.34 * d.z})`;
      g.lineWidth = 0.8 + 0.8 * d.z;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + len * lean, y + len); g.stroke();
    }
  }

  private drawSnow(g: CanvasRenderingContext2D, w: number, s: Scene, dt: number): void {
    const H = this.h;
    const wide = w + 60;
    for (const f of this.flakes) {
      f.y += ((24 + 46 * f.z) * dt) / (H + 12);
      f.x += (clamp(s.wind * 2.4, -80, 80) * (0.5 + 0.5 * f.z) * dt) / wide;
      if (f.y > 1) { f.y -= 1; f.x = Math.random(); }
      f.x = ((f.x % 1) + 1) % 1;
      g.fillStyle = `rgba(255,255,255,${0.35 + 0.5 * f.z})`;
      g.beginPath(); g.arc(f.x * wide - 30 + Math.sin(this.t * (0.6 + f.z) + f.at) * 9, f.y * (H + 12) - 6, 0.9 + 2 * f.z * f.z, 0, 6.2832); g.fill();
    }
  }

  private drawFog(g: CanvasRenderingContext2D, w: number): void {
    if (!this.bandArt) return;
    for (let i = 0; i < 6; i++) g.drawImage(this.bandArt, w / 2 - 330 + Math.sin(this.t * (0.07 + i * 0.013) + i * 1.9) * w * 0.45, (i / 6) * this.h - 30, 660, 100 * this.big);
  }

  private drawGusts(g: CanvasRenderingContext2D, w: number, wind: number): void {
    const way = wind < 0 ? -1 : 1;
    g.lineWidth = 1.6; g.lineCap = 'round';
    for (let i = 0; i < 5; i++) {
      const pass = (this.t * (0.16 + i * 0.022) + i * 0.37) % 1.4;
      if (pass > 1) continue; // a pause between gusts
      const head = pass * (w + 260) - 60, y = (0.06 + i * 0.13) * this.h;
      for (let j = 0; j < 16; j++) {
        const at = (n: number): [number, number] => { const x = head - n * 11; return [way > 0 ? x : w - x, y + Math.sin(x * 0.022 + i) * 7]; };
        g.strokeStyle = `rgba(232,242,255,${0.4 * Math.sin((Math.PI * (j + 0.5)) / 16)})`;
        g.beginPath(); g.moveTo(...at(j)); g.lineTo(...at(j + 1)); g.stroke();
      }
    }
  }

  /** One soft flash at a time, many seconds apart, never a strobe. */
  private drawBolt(g: CanvasRenderingContext2D, w: number, dt: number): void {
    if (!this.bolt && this.t > this.nextBolt && dt) {
      let x = rnd(w * 0.55, w * 0.92);
      this.bolt = { age: 0, path: Array.from({ length: 11 }, (_, i): [number, number] => [(x += i ? rnd(-13, 11) : 0), i * this.h * 0.055 - 6]) };
    }
    const b = this.bolt;
    if (!b) return;
    b.age += dt;
    const a = b.age < 0.08 ? b.age / 0.08 : 1 - (b.age - 0.08) / 0.75;
    if (a <= 0) { this.bolt = null; this.nextBolt = this.t + rnd(7, 14); return; }
    glow(g, b.path[4]![0], 40, 260, [[0, `rgba(206,204,255,${0.34 * a})`], [1, 'rgba(206,204,255,0)']]);
    g.lineJoin = 'round';
    for (const [width, alpha] of [[6, 0.16], [1.8, 0.9]] as const) {
      g.strokeStyle = `rgba(240,238,255,${alpha * a})`; g.lineWidth = width;
      g.beginPath(); for (const [x, y] of b.path) g.lineTo(x, y); g.stroke();
    }
  }
}

let sky: Sky | null = null;
/** What a sky is made of. A little more wind, or a sun a little lower, carries on with the same one. */
const keyOf = (s: Scene): string => JSON.stringify({ ...s, wind: Math.round(s.wind / 5), gold: s.gold > 0 });
export const skyChanges = (scene: Scene): boolean => !!sky?.changes(scene);

/** The one moving sky, reused each time Today is drawn so it never jumps back to the start. */
export const showSky = (scene: Scene): HTMLCanvasElement => (sky ??= new Sky()).show(scene);
