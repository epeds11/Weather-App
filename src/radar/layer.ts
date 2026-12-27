import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl';
import type { Flow } from './ahead';
import { RAMP_ROWS, rampPixels } from './palette';
import type { Scan } from './player';
import { gridKey, type Grid } from './timeline';

/** px is how many dots a map tile is across, 256 unless given. With keep, the numbers stay in memory so the picture can be drawn again after the phone clears its graphics. */
export interface Image { grid: Grid; typed: boolean; px?: number; keep?: boolean; data: Uint8Array | null; tex: WebGLTexture | null }

const VERT = `#version 300 es
uniform mat4 u_m; in vec2 a; out highp vec2 p;
void main() { p = a; gl_Position = u_m * vec4(a, 0.0, 1.0); }`;
// Both frames are sampled in one pass, so rain that is in both keeps its full strength through the fade. With a flow, the first is
// moved on and the second moved back to where everything would be at this moment, so storms slide instead of fading out and in.
const FRAG = `#version 300 es
precision highp float;
#define ROWS ${RAMP_ROWS}.0
in highp vec2 p; out vec4 o;
uniform sampler2D u_a, u_b, u_ramp; uniform vec4 u_ra, u_rb; uniform float u_mix, u_opacity;
uniform highp sampler2D u_flow; uniform vec4 u_to; uniform vec2 u_move;
bool outside(vec2 q) { return q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0; }
vec4 look(sampler2D s, vec4 r, float move) {
  vec2 q = p * r.zw + r.xy;
  if (outside(q)) return vec4(0.0);
  if (move != 0.0) {
    vec2 from = q - texture(u_flow, q * u_to.xy + u_to.zw).rg * move;
    if (!outside(from)) q = from;
  }
  float v = texture(s, q).r;
  if (v == 0.0) return vec4(0.0);
  float i = v * (255.0 / 256.0) + 0.5 / 256.0;
  // Types cannot be averaged as numbers, so color by each neighbor's type and blend the colors instead.
  ivec2 top = textureSize(s, 0) - 1;
  vec2 c = q * vec2(top + 1) - 0.5, f = fract(c);
  ivec2 b = ivec2(floor(c));
  vec4 sum = vec4(0.0); float n = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 d = ivec2(k & 1, k >> 1);
    float t = floor(texelFetch(s, clamp(b + d, ivec2(0), top), 0).g * 255.0 + 0.5);
    float w = (d.x == 1 ? f.x : 1.0 - f.x) * (d.y == 1 ? f.y : 1.0 - f.y);
    if (t > 0.0) { sum += w * texture(u_ramp, vec2(i, (t + 0.5) / ROWS)); n += w; }
  }
  return n > 0.001 ? sum / n : texture(u_ramp, vec2(i, 0.5 / ROWS));
}
void main() { o = mix(look(u_a, u_ra, u_move.x), look(u_b, u_rb, u_move.y), u_mix) * u_opacity; }`;

// Several radar scans at once, each moved to where its storms would be at this moment. Their strengths are averaged and colored
// afterward, so the edge of a storm travels instead of fading. With a single scan this gives the same picture as the shader above.
const SCANS = 4;
const FRAG_SCANS = `#version 300 es
precision highp float;
#define ROWS ${RAMP_ROWS}.0
#define NONE 75.0
in highp vec2 p; out vec4 o;
uniform sampler2D u_s0, u_s1, u_s2, u_s3, u_ramp; uniform vec4 u_share, u_go; uniform float u_opacity;
uniform highp sampler2D u_flow; uniform vec4 u_to;
bool outside(vec2 q) { return q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0; }
float sum = 0.0; vec4 kinds = vec4(0.0);
void add(sampler2D s, float share, vec2 move) {
  if (share <= 0.0) return;
  vec2 q = p - move;
  if (outside(q)) q = p;
  ivec2 top = textureSize(s, 0) - 1;
  vec2 c = q * vec2(top + 1) - 0.5, f = fract(c);
  ivec2 b = ivec2(floor(c));
  float v = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 d = ivec2(k & 1, k >> 1);
    vec2 x = texelFetch(s, clamp(b + d, ivec2(0), top), 0).rg * 255.0;
    float w = (d.x == 1 ? f.x : 1.0 - f.x) * (d.y == 1 ? f.y : 1.0 - f.y);
    v += w * x.r;
    kinds += w * share * vec4(equal(ivec4(x.g + 0.5), ivec4(1, 2, 3, 4)));
  }
  sum += share * max(0.0, v - NONE);
}
void main() {
  vec2 v = texture(u_flow, p * u_to.xy + u_to.zw).rg;
  add(u_s0, u_share.x, v * u_go.x); add(u_s1, u_share.y, v * u_go.y); add(u_s2, u_share.z, v * u_go.z); add(u_s3, u_share.w, v * u_go.w);
  if (sum <= 0.0) { o = vec4(0.0); return; }
  float i = (sum + NONE + 0.5) / 256.0, n = dot(kinds, vec4(1.0));
  vec4 c = vec4(0.0);
  if (n > 0.001) { for (int k = 0; k < 4; k++) if (kinds[k] > 0.0) c += kinds[k] / n * texture(u_ramp, vec2(i, (float(k) + 1.5) / ROWS)); }
  else c = texture(u_ramp, vec2(i, 0.5 / ROWS));
  o = c * u_opacity;
}`;
const NAMES = ['u_m', 'u_a', 'u_b', 'u_ramp', 'u_ra', 'u_rb', 'u_mix', 'u_opacity', 'u_flow', 'u_to', 'u_move'], SCAN_NAMES = ['u_m', 'u_s0', 'u_s1', 'u_s2', 'u_s3', 'u_ramp', 'u_opacity', 'u_flow', 'u_to', 'u_share', 'u_go'];
type Places = Record<string, WebGLUniformLocation | null>;

interface Box { x: number; y: number; w: number; h: number }
const box = (g: Grid): Box => { const n = 2 ** g.z; return { x: g.x0 / n, y: g.y0 / n, w: g.nx / n, h: g.ny / n }; };

/** Draws two frames of radar or cloud blended together, beneath the map labels. */
export class RadarLayer implements CustomLayerInterface {
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;
  private a: Image | null = null;
  private b: Image | null = null;
  private mix = 0;
  private x = 0;
  private flow: Flow | null = null;
  private flowTex: WebGLTexture | null = null;
  private flowIn: Flow | null = null;
  private map: MlMap | null = null;
  private prog: WebGLProgram | null = null;
  private many: WebGLProgram | null = null;
  private scans: Scan<Image>[] = [];
  private quad: WebGLBuffer | null = null;
  private ramp: WebGLTexture | null = null;
  private trash: WebGLTexture[] = [];
  private u: Places = {};
  private us: Places = {};

  constructor(readonly id = 'radar', private colors: () => Uint8Array = rampPixels, private opacity = 0.86) {}

  show(a: Image, b: Image, mix: number, x = mix, flow: Flow | null = null, scans: Scan<Image>[] = []): void {
    this.scans = flow && scans.length <= SCANS && scans.every((s) => gridKey(s.img.grid) === gridKey(a.grid)) ? scans : [];
    this.a = a; this.b = b; this.mix = mix; this.x = x; this.flow = flow; this.map?.triggerRepaint();
  }
  clear(): void { this.a = this.b = null; this.scans = []; this.map?.triggerRepaint(); }
  get shown(): (Image | null)[] { return [this.a, this.b, ...this.scans.map((s) => s.img)]; }
  drop(img: Image): void { if (img.tex) this.trash.push(img.tex); img.tex = null; img.data = null; }

  onAdd(map: MlMap, gl0: WebGLRenderingContext | WebGL2RenderingContext): void {
    const gl = gl0 as WebGL2RenderingContext;
    this.map = map;
    this.flowTex = this.flowIn = null;
    this.trash = []; // anything left belongs to a graphics context that is gone
    [this.prog, this.u] = this.program(gl, FRAG, NAMES);
    [this.many, this.us] = this.program(gl, FRAG_SCANS, SCAN_NAMES);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.ramp = this.texture(gl, gl.RGBA8, gl.RGBA, 256, RAMP_ROWS, this.colors());
  }
  private program(gl: WebGL2RenderingContext, frag: string, names: string[]): [WebGLProgram, Places] {
    const prog = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(prog, s);
    }
    gl.bindAttribLocation(prog, 0, 'a');
    gl.linkProgram(prog);
    return [prog, Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(prog, n)]))];
  }

  onRemove(): void { this.map = null; }

  private texture(gl: WebGL2RenderingContext, internal: number, format: number, w: number, h: number, data: Uint8Array): WebGLTexture {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  /** Puts the flow on the graphics chip, as the share of the picture everything moves between the two frames. */
  private uploadFlow(gl: WebGL2RenderingContext, f: Flow, w: number, h: number): void {
    gl.activeTexture(gl.TEXTURE3);
    if (!this.flowTex) {
      gl.bindTexture(gl.TEXTURE_2D, (this.flowTex = gl.createTexture()));
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    } else gl.bindTexture(gl.TEXTURE_2D, this.flowTex);
    if (this.flowIn === f) return;
    this.flowIn = f;
    const d = new Float32Array(f.nx * f.ny * 2);
    for (let i = 0; i < f.vx.length; i++) { d[i * 2] = (f.vx[i]! * f.minutes) / w; d[i * 2 + 1] = (f.vy[i]! * f.minutes) / h; }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, f.nx, f.ny, 0, gl.RG, gl.FLOAT, d);
  }
  private upload(gl: WebGL2RenderingContext, img: Image): boolean {
    if (!img.tex && img.data) {
      img.tex = this.texture(gl, img.typed ? gl.RG8 : gl.R8, img.typed ? gl.RG : gl.RED, img.grid.nx * (img.px ?? 256), img.grid.ny * (img.px ?? 256), img.data);
      if (!img.keep) img.data = null; // the graphics chip holds it now
    }
    return !!img.tex;
  }

  render(gl0: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput): void {
    const gl = gl0 as WebGL2RenderingContext;
    for (const t of this.trash.splice(0)) gl.deleteTexture(t);
    const { a, b, prog } = this;
    if (!a || !b || !prog || !this.upload(gl, a) || !this.upload(gl, b)) return;
    const A = box(a.grid), B = box(b.grid);
    const x = Math.min(A.x, B.x), y = Math.min(A.y, B.y);
    const w = Math.max(A.x + A.w, B.x + B.w) - x, hh = Math.max(A.y + A.h, B.y + B.h) - y;
    // Fold the quad's position into the matrix at full precision, so the radar does not jitter when zoomed in.
    const m = Array.from(args.defaultProjectionData.mainMatrix as unknown as ArrayLike<number>);
    const mm = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      mm[i] = m[i]! * w; mm[4 + i] = m[4 + i]! * hh; mm[8 + i] = m[8 + i]!;
      mm[12 + i] = m[i]! * x + m[4 + i]! * y + m[12 + i]!;
    }
    const f = this.flow, pw = a.grid.nx * 256, ph = a.grid.ny * 256;
    const { many, us } = this, scans = this.scans.filter((s) => this.upload(gl, s.img));
    if (f && many && scans.length) {
      const all = scans.reduce((n, s) => n + s.share, 0);
      const four = (v: (s: Scan<Image>) => number): number[] => Array.from({ length: SCANS }, (_, i) => (scans[i] ? v(scans[i]) : 0));
      gl.useProgram(many);
      gl.uniformMatrix4fv(us.u_m!, false, mm);
      gl.uniform1f(us.u_opacity!, this.opacity);
      this.uploadFlow(gl, f, pw, ph);
      gl.uniform4f(us.u_to!, pw / f.step / f.nx, ph / f.step / f.ny, 0.5 / f.nx, 0.5 / f.ny);
      gl.uniform4fv(us.u_share!, four((s) => s.share / all));
      gl.uniform4fv(us.u_go!, four((s) => s.minutes / f.minutes));
      gl.uniform1i(us.u_flow!, 3); gl.uniform1i(us.u_ramp!, 2);
      [0, 1, 4, 5].forEach((unit, i) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, (scans[i] ?? scans[0]!).img.tex); gl.uniform1i(us[`u_s${i}`]!, unit); });
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.ramp);
      this.paint(gl);
      return;
    }
    gl.useProgram(prog);
    gl.uniformMatrix4fv(this.u.u_m!, false, mm);
    gl.uniform4f(this.u.u_ra!, (x - A.x) / A.w, (y - A.y) / A.h, w / A.w, hh / A.h);
    gl.uniform4f(this.u.u_rb!, (x - B.x) / B.w, (y - B.y) / B.h, w / B.w, hh / B.h);
    gl.uniform1f(this.u.u_mix!, this.mix);
    gl.uniform1f(this.u.u_opacity!, this.opacity);
    if (f) {
      this.uploadFlow(gl, f, pw, ph);
      gl.uniform4f(this.u.u_to!, pw / f.step / f.nx, ph / f.step / f.ny, 0.5 / f.nx, 0.5 / f.ny);
    }
    gl.uniform2f(this.u.u_move!, f ? this.x : 0, f ? this.x - 1 : 0);
    gl.uniform1i(this.u.u_flow!, 3);
    [a.tex, b.tex, this.ramp].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
    gl.uniform1i(this.u.u_a!, 0); gl.uniform1i(this.u.u_b!, 1); gl.uniform1i(this.u.u_ramp!, 2);
    this.paint(gl);
  }
  private paint(gl: WebGL2RenderingContext): void {
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
