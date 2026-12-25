import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl';
import { RAMP_ROWS, rampPixels } from './palette';
import type { Grid } from './timeline';

/** px is how many dots a map tile is across, 256 unless given. With keep, the numbers stay in memory so the picture can be drawn again after the phone clears its graphics. */
export interface Image { grid: Grid; typed: boolean; px?: number; keep?: boolean; data: Uint8Array | null; tex: WebGLTexture | null }

const VERT = `#version 300 es
uniform mat4 u_m; in vec2 a; out highp vec2 p;
void main() { p = a; gl_Position = u_m * vec4(a, 0.0, 1.0); }`;
// Both frames are sampled in one pass, so rain that is in both keeps its full strength through the fade.
const FRAG = `#version 300 es
precision highp float;
#define ROWS ${RAMP_ROWS}.0
in highp vec2 p; out vec4 o;
uniform sampler2D u_a, u_b, u_ramp; uniform vec4 u_ra, u_rb; uniform float u_mix, u_opacity;
vec4 look(sampler2D s, vec4 r) {
  vec2 q = p * r.zw + r.xy;
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(0.0);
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
void main() { o = mix(look(u_a, u_ra), look(u_b, u_rb), u_mix) * u_opacity; }`;

interface Box { x: number; y: number; w: number; h: number }
const box = (g: Grid): Box => { const n = 2 ** g.z; return { x: g.x0 / n, y: g.y0 / n, w: g.nx / n, h: g.ny / n }; };

/** Draws two frames of radar or cloud blended together, beneath the map labels. */
export class RadarLayer implements CustomLayerInterface {
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;
  private a: Image | null = null;
  private b: Image | null = null;
  private mix = 0;
  private map: MlMap | null = null;
  private prog: WebGLProgram | null = null;
  private quad: WebGLBuffer | null = null;
  private ramp: WebGLTexture | null = null;
  private trash: WebGLTexture[] = [];
  private u: Record<string, WebGLUniformLocation | null> = {};

  constructor(readonly id = 'radar', private colors: () => Uint8Array = rampPixels, private opacity = 0.86) {}

  show(a: Image, b: Image, mix: number): void { this.a = a; this.b = b; this.mix = mix; this.map?.triggerRepaint(); }
  clear(): void { this.a = this.b = null; this.map?.triggerRepaint(); }
  get shown(): (Image | null)[] { return [this.a, this.b]; }
  drop(img: Image): void { if (img.tex) this.trash.push(img.tex); img.tex = null; img.data = null; }

  onAdd(map: MlMap, gl0: WebGLRenderingContext | WebGL2RenderingContext): void {
    const gl = gl0 as WebGL2RenderingContext;
    this.map = map;
    this.trash = []; // anything left belongs to a graphics context that is gone
    const prog = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(prog, s);
    }
    gl.bindAttribLocation(prog, 0, 'a');
    gl.linkProgram(prog);
    this.prog = prog;
    for (const n of ['u_m', 'u_a', 'u_b', 'u_ramp', 'u_ra', 'u_rb', 'u_mix', 'u_opacity']) this.u[n] = gl.getUniformLocation(prog, n);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.ramp = this.texture(gl, gl.RGBA8, gl.RGBA, 256, RAMP_ROWS, this.colors());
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
    gl.useProgram(prog);
    gl.uniformMatrix4fv(this.u.u_m!, false, mm);
    gl.uniform4f(this.u.u_ra!, (x - A.x) / A.w, (y - A.y) / A.h, w / A.w, hh / A.h);
    gl.uniform4f(this.u.u_rb!, (x - B.x) / B.w, (y - B.y) / B.h, w / B.w, hh / B.h);
    gl.uniform1f(this.u.u_mix!, this.mix);
    gl.uniform1f(this.u.u_opacity!, this.opacity);
    [a.tex, b.tex, this.ramp].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
    gl.uniform1i(this.u.u_a!, 0); gl.uniform1i(this.u.u_b!, 1); gl.uniform1i(this.u.u_ramp!, 2);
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
