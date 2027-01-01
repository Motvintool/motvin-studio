/**
 * The WebGL 2 backend of the card (see card.ts): the fallback, and the reference the WebGPU backend is compared
 * against. The card's conventions are WebGL's own, so this is mostly one call each.
 */
import {
  NOISE_W,
  type ArtProgram,
  type ArtUniforms,
  type Blend,
  type Card,
  type CardOptions,
  type FxProgram,
  type FxUniforms,
  type HandlesProgram,
  type KeptProgram,
  type Mesh,
  type PapersProgram,
  type Stencil,
  type Target,
  type Texture,
} from '../card';
import type { Rect } from '../fxPass';
import { ART_FS, ART_VS, DOT_FS, DOT_VS, FX_FS, FX_VS, KEPT_FS, KEPT_VS, LINE_FS, LINE_VS, PAPERS_FS, PAPERS_VS } from './glsl';

type GlTexture = Texture & { tex: WebGLTexture };
type GlTarget = Target & { fbo: WebGLFramebuffer; rbs: WebGLRenderbuffer[]; tex: GlTexture | null };
type GlMesh = Mesh & {
  vao: WebGLVertexArrayObject;
  bufs: WebGLBuffer[];
  glide: WebGLBuffer | null;
  grad: WebGLTexture;
  foc: WebGLTexture;
  guest: boolean;
};

// Texture units: 0 gradients, 1 picture, 2 focal points / kept picture, 3–5 the effects' sources, 6 noise, 7 scratch.
const U_GRAD = 0;
const U_IMG = 1;
const U_FOC = 2;
const U_KEPT = 2;
const U_A = 3;
const U_B = 4;
const U_S = 5;
const U_NOISE = 6;
const U_SCRATCH = 7;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string, attribs: string[]): WebGLProgram | null {
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn('[motvin gl]', gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  };
  const v = sh(gl.VERTEX_SHADER, vs);
  const f = sh(gl.FRAGMENT_SHADER, fs);
  if (!v || !f) return null;
  const p = gl.createProgram()!;
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  attribs.forEach((n, i) => gl.bindAttribLocation(p, i, n));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.warn('[motvin gl]', gl.getProgramInfoLog(p));
    return null;
  }
  return p;
}

export class CardGl implements Card {
  readonly backend = 'webgl2' as const;
  readonly max: number;
  readonly samples: number;
  readonly art: ArtProgram;
  private keptP: KeptProgram | null = null;
  private fxP: FxProgram | null = null;
  private papersP: PapersProgram | null = null;
  private handlesP: HandlesProgram | null = null;
  private pw = 1;
  private ph = 1;
  private progs: WebGLProgram[] = [];
  private vaos: WebGLVertexArrayObject[] = [];
  private bufs: WebGLBuffer[] = [];

  static create(canvas: HTMLCanvasElement, opts: CardOptions): CardGl | null {
    const gl = canvas.getContext('webgl2', {
      antialias: opts.msaa,
      alpha: true,
      premultipliedAlpha: true,
      stencil: opts.stencil,
      depth: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) return null;
    const prog = compile(gl, ART_VS, ART_FS, ['a_pos', 'a_col', 'a_glide', 'a_paint', 'a_anchor']);
    if (!prog) return null;
    return new CardGl(gl, prog);
  }

  private constructor(
    private gl: WebGL2RenderingContext,
    artProg: WebGLProgram,
  ) {
    this.samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
    this.max = Math.min(8192, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    this.progs.push(artProg);
    this.art = this.makeArt(artProg);
  }

  get canvas() {
    return this.gl.canvas as HTMLCanvasElement;
  }

  // ---- frame and state ----

  begin(pw: number, ph: number) {
    const gl = this.gl;
    const canvas = this.canvas;
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    this.pw = pw;
    this.ph = ph;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.onCanvas = true;
    gl.viewport(0, 0, pw, ph);
  }

  end() {
    // (WebGL has sent every call already.)
  }

  bind(t: Target | null) {
    const gl = this.gl;
    const g = t as GlTarget | null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, g?.fbo ?? null);
    this.onCanvas = !g;
    if (this.limitRect) this.cut();
    if (g) gl.viewport(0, 0, Math.round(g.vw * g.s), Math.round(g.vh * g.s));
    else gl.viewport(0, 0, this.pw, this.ph);
  }

  clear(color: boolean, stencil: boolean) {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear((color ? gl.COLOR_BUFFER_BIT : 0) | (stencil ? gl.STENCIL_BUFFER_BIT : 0));
  }

  private onCanvas = true;
  private scissorRect: Rect | null = null;
  private limitRect: Rect | null = null;

  limit(r: Rect | null) {
    this.limitRect = r;
    this.cut();
  }

  scissor(r: Rect | null) {
    this.scissorRect = r;
    this.cut();
  }

  /** The scissor box, and on the canvas the limit too. */
  private cut() {
    const gl = this.gl;
    const [s, l] = [this.scissorRect, this.onCanvas ? this.limitRect : null];
    const r: Rect | null = s && l ? [Math.max(s[0], l[0]), Math.max(s[1], l[1]), Math.min(s[2], l[2]), Math.min(s[3], l[3])] : (s ?? l);
    if (!r) {
      gl.disable(gl.SCISSOR_TEST);
      return;
    }
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(r[0], r[1], Math.max(0, r[2] - r[0]), Math.max(0, r[3] - r[1]));
  }

  blend(b: Blend) {
    const gl = this.gl;
    if (b === 'off') {
      gl.disable(gl.BLEND);
      return;
    }
    gl.enable(gl.BLEND);
    if (b === 'over') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
  }

  stencil(s: Stencil) {
    const gl = this.gl;
    if (s === 'off') {
      gl.disable(gl.STENCIL_TEST);
      return;
    }
    gl.enable(gl.STENCIL_TEST);
    switch (s) {
      case 'count':
        gl.stencilFunc(gl.ALWAYS, 0, 0xff);
        gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
        gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP);
        break;
      case 'invert':
        gl.stencilFunc(gl.ALWAYS, 0, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
        break;
      case 'eq0incr':
        gl.stencilFunc(gl.EQUAL, 0, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
        break;
      case 'ne0zero':
        gl.stencilFunc(gl.NOTEQUAL, 0, 0xff);
        gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
        break;
      case 'zero':
        gl.stencilFunc(gl.ALWAYS, 0, 0xff);
        gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
        break;
    }
  }

  colorWrite(on: boolean) {
    this.gl.colorMask(on, on, on, on);
  }

  // ---- pictures ----

  texture(w: number, h: number, filter: 'linear' | 'nearest', data?: Uint8Array): Texture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + U_SCRATCH);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data ?? null);
    const f = filter === 'linear' ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    return { w, h, tex } as GlTexture;
  }

  image(src: TexImageSource, w: number, h: number): Texture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + U_SCRATCH);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    return { w, h, tex } as GlTexture;
  }

  deleteTexture(t: Texture) {
    this.gl.deleteTexture((t as GlTexture).tex);
  }

  target(tw: number, th: number, msaa: boolean, stencil: boolean): Target {
    const gl = this.gl;
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const rbs: WebGLRenderbuffer[] = [];
    let tex: GlTexture | null = null;
    if (msaa) {
      const color = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, color);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.RGBA8, tw, th);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      const ds = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, ds);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH24_STENCIL8, tw, th);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, ds);
      rbs.push(color, ds);
    } else {
      tex = this.texture(tw, th, 'linear') as GlTexture;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.tex, 0);
      if (stencil) {
        const ds = gl.createRenderbuffer()!;
        gl.bindRenderbuffer(gl.RENDERBUFFER, ds);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, tw, th);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, ds);
        rbs.push(ds);
      }
    }
    const t: GlTarget = { fbo, tex, rbs, tw, th, msaa, stencil: msaa || stencil, ox: 0, oy: 0, s: 1, vw: 0, vh: 0, busy: false };
    return t;
  }

  deleteTarget(t: Target) {
    const gl = this.gl;
    const g = t as GlTarget;
    gl.deleteFramebuffer(g.fbo);
    if (g.tex) gl.deleteTexture(g.tex.tex);
    for (const rb of g.rbs) gl.deleteRenderbuffer(rb);
  }

  resolve(src: Target, dst: Target, w: number, h: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, (src as GlTarget).fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, (dst as GlTarget).fbo);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  copy(from: Target, sx: number, sy: number, w: number, h: number, into: Target, dx: number, dy: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, (from as GlTarget).fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, (into as GlTarget).fbo);
    gl.blitFramebuffer(sx, sy, sx + w, sy + h, dx, dy, dx + w, dy + h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  copyCanvas(into: Texture, dx: number, dy: number, sx: number, sy: number, w: number, h: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0 + U_SCRATCH);
    gl.bindTexture(gl.TEXTURE_2D, (into as GlTexture).tex);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, dx, dy, sx, sy, w, h);
    gl.activeTexture(gl.TEXTURE0);
  }

  // ---- the shapes' program ----

  private makeArt(prog: WebGLProgram): ArtProgram {
    const gl = this.gl;
    const u = (name: string) => gl.getUniformLocation(prog, name);
    const uView = u('u_view');
    const uGlide = u('u_glide');
    const uRows = u('u_rows');
    const uFit = u('u_fit');
    const uTile = u('u_tile');
    gl.useProgram(prog);
    gl.uniform1i(u('u_grad'), U_GRAD);
    gl.uniform1i(u('u_img'), U_IMG);
    gl.uniform1i(u('u_foc'), U_FOC);
    return {
      mesh: ({ n, pos, col, pnt, anc }, guest) => {
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        const bufs: WebGLBuffer[] = [];
        const attr = (loc: number, data: ArrayBufferView | number, size: number, type: number, norm: boolean, usage: number) => {
          const b = gl.createBuffer()!;
          gl.bindBuffer(gl.ARRAY_BUFFER, b);
          gl.bufferData(gl.ARRAY_BUFFER, data as ArrayBufferView, usage);
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, size, type, norm, 0, 0);
          bufs.push(b);
          return b;
        };
        const posB = attr(0, pos, 2, gl.FLOAT, false, gl.STATIC_DRAW);
        attr(1, col, 4, gl.UNSIGNED_BYTE, true, gl.STATIC_DRAW);
        let glide: WebGLBuffer | null = null;
        if (!guest) {
          // Four bytes a point (only the first is used): Metal (Macs) wants every point's data 4-byte aligned, or it
          // converts the whole buffer on each draw. (Nothing slid yet: the card zeroes the buffer itself.)
          glide = attr(2, n * 4, 4, gl.UNSIGNED_BYTE, false, gl.DYNAMIC_DRAW);
          // The anchors: their own buffer when any point has one; else the points themselves, read from their buffer.
          if (anc.length) attr(4, anc, 2, gl.FLOAT, false, gl.STATIC_DRAW);
          else {
            gl.bindBuffer(gl.ARRAY_BUFFER, posB);
            gl.enableVertexAttribArray(4);
            gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 0, 0);
          }
        } else {
          // (What it hasn't got reads as nothing: no slide, no anchors.)
          gl.disableVertexAttribArray(2);
          gl.disableVertexAttribArray(4);
        }
        // The paint (gradient, picture) only when something has one; without, the attribute reads as plain.
        if (pnt.length) attr(3, pnt, 4, gl.FLOAT, false, gl.STATIC_DRAW);
        else gl.disableVertexAttribArray(3);
        gl.bindVertexArray(null);
        const m: GlMesh = { n, vao, bufs, glide, grad: gl.createTexture()!, foc: gl.createTexture()!, guest };
        return m;
      },
      glide: (mesh, flags) => {
        const m = mesh as GlMesh;
        if (!m.glide) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, m.glide);
        gl.bufferData(gl.ARRAY_BUFFER, flags ?? new Uint8Array(m.n * 4), gl.DYNAMIC_DRAW);
      },
      gradients: (mesh, strips, rows, focals) => {
        const m = mesh as GlMesh;
        // The gradient strips: one row each, smooth between colours, held at the ends.
        gl.activeTexture(gl.TEXTURE0 + U_GRAD);
        gl.bindTexture(gl.TEXTURE_2D, m.grad);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, strips);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        // The focal points, a row each (read by texel, so any filter will do).
        gl.activeTexture(gl.TEXTURE0 + U_FOC);
        gl.bindTexture(gl.TEXTURE_2D, m.foc);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, rows, 0, gl.RGBA, gl.FLOAT, focals);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.activeTexture(gl.TEXTURE0);
      },
      deleteMesh: (mesh) => {
        const m = mesh as GlMesh;
        for (const b of m.bufs) gl.deleteBuffer(b);
        gl.deleteVertexArray(m.vao);
        gl.deleteTexture(m.grad);
        gl.deleteTexture(m.foc);
      },
      use: (mesh) => {
        const m = mesh as GlMesh;
        gl.useProgram(prog);
        gl.bindVertexArray(m.vao);
        gl.activeTexture(gl.TEXTURE0 + U_FOC);
        gl.bindTexture(gl.TEXTURE_2D, m.foc);
        gl.activeTexture(gl.TEXTURE0 + U_GRAD);
        gl.bindTexture(gl.TEXTURE_2D, m.grad);
      },
      set: (v: ArtUniforms) => {
        if (v.view) gl.uniformMatrix3fv(uView, false, v.view);
        if (v.glide) gl.uniformMatrix3fv(uGlide, false, v.glide);
        if (v.tile) gl.uniform4f(uTile, v.tile[0], v.tile[1], v.tile[2], v.tile[3]);
        if (v.rows !== undefined) gl.uniform1f(uRows, v.rows);
        if (v.fit) gl.uniform4fv(uFit, v.fit);
      },
      image: (tex, sharp) => {
        if (!tex) return;
        gl.activeTexture(gl.TEXTURE0 + U_IMG);
        gl.bindTexture(gl.TEXTURE_2D, (tex as GlTexture).tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, sharp ? gl.NEAREST : gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, sharp ? gl.NEAREST : gl.LINEAR_MIPMAP_LINEAR);
        gl.activeTexture(gl.TEXTURE0);
      },
      draw: (first, count) => gl.drawArrays(gl.TRIANGLES, first, count),
    };
  }

  // ---- the kept-picture program ----

  get kept(): KeptProgram {
    if (this.keptP) return this.keptP;
    const gl = this.gl;
    const prog = compile(gl, KEPT_VS, KEPT_FS, ['a_pos', 'a_uv']);
    if (!prog) throw new Error('kept shaders');
    const vao = gl.createVertexArray()!;
    const buf = gl.createBuffer()!;
    this.progs.push(prog);
    this.vaos.push(vao);
    this.bufs.push(buf);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);
    gl.useProgram(prog);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_tex'), U_KEPT);
    const uView = gl.getUniformLocation(prog, 'u_view');
    return (this.keptP = {
      use: () => {
        gl.useProgram(prog);
        gl.bindVertexArray(vao);
      },
      set: (view) => gl.uniformMatrix3fv(uView, false, view),
      texture: (tex) => {
        gl.activeTexture(gl.TEXTURE0 + U_KEPT);
        gl.bindTexture(gl.TEXTURE_2D, (tex as GlTexture).tex);
        gl.activeTexture(gl.TEXTURE0);
      },
      quad: (points) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STREAM_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      },
    });
  }

  // ---- the effects program ----

  get fx(): FxProgram {
    if (this.fxP) return this.fxP;
    const gl = this.gl;
    const prog = compile(gl, FX_VS, FX_FS, ['a_pos']);
    if (!prog) throw new Error('effects shaders');
    const vao = gl.createVertexArray()!;
    const buf = gl.createBuffer()!;
    this.progs.push(prog);
    this.vaos.push(vao);
    this.bufs.push(buf);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    const u: Record<string, WebGLUniformLocation | null> = {};
    for (const n of [
      'noise',
      'ux',
      'uy',
      'fwd',
      'freq',
      'oct',
      'clip',
      'rect',
      'a',
      'am',
      'b',
      'bm',
      's',
      'sm',
      'mode',
      'dir',
      'taps',
      'sigma',
      'color',
      'off',
      'alpha',
      'blend',
      'm4',
      'k4',
    ])
      u[n] = gl.getUniformLocation(prog, `u_${n}`);
    gl.useProgram(prog);
    gl.uniform1i(u.a, U_A);
    gl.uniform1i(u.b, U_B);
    gl.uniform1i(u.s, U_S);
    gl.uniform1i(u.noise, U_NOISE);
    const units = { a: U_A, b: U_B, s: U_S } as const;
    const noises = new Map<number, WebGLTexture>();
    return (this.fxP = {
      use: (rect) => {
        gl.useProgram(prog);
        gl.bindVertexArray(vao);
        gl.uniform4f(u.rect, rect[0], rect[1], rect[2], rect[3]);
        // Nothing left on the picture units (a picture being drawn into can't also be read).
        for (const unit of [U_A, U_B, U_S, U_NOISE]) {
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, null);
        }
        gl.activeTexture(gl.TEXTURE0);
      },
      set: (v: FxUniforms) => {
        if (v.mode !== undefined) gl.uniform1i(u.mode, v.mode);
        if (v.dir) gl.uniform2f(u.dir, v.dir[0], v.dir[1]);
        if (v.taps !== undefined) gl.uniform1i(u.taps, v.taps);
        if (v.sigma !== undefined) gl.uniform1f(u.sigma, v.sigma);
        if (v.color) gl.uniform4f(u.color, v.color[0], v.color[1], v.color[2], v.color[3]);
        if (v.off) gl.uniform2f(u.off, v.off[0], v.off[1]);
        if (v.alpha !== undefined) gl.uniform1f(u.alpha, v.alpha);
        if (v.ux) gl.uniform3f(u.ux, v.ux[0], v.ux[1], v.ux[2]);
        if (v.uy) gl.uniform3f(u.uy, v.uy[0], v.uy[1], v.uy[2]);
        if (v.fwd) gl.uniform4f(u.fwd, v.fwd[0], v.fwd[1], v.fwd[2], v.fwd[3]);
        if (v.freq !== undefined) gl.uniform1f(u.freq, v.freq);
        if (v.oct !== undefined) gl.uniform1i(u.oct, v.oct);
        if (v.clip !== undefined) gl.uniform1f(u.clip, v.clip);
        if (v.blend !== undefined) gl.uniform1i(u.blend, v.blend);
        if (v.m4) gl.uniformMatrix4fv(u.m4, false, v.m4);
        if (v.k4) gl.uniform4f(u.k4, v.k4[0], v.k4[1], v.k4[2], v.k4[3]);
      },
      source: (name, t) => {
        gl.activeTexture(gl.TEXTURE0 + units[name]);
        gl.bindTexture(gl.TEXTURE_2D, (t.tex as GlTexture).tex);
        gl.uniform4f(u[`${name}m`], t.ox, t.oy, t.s / t.tw, t.s / t.th);
        gl.activeTexture(gl.TEXTURE0);
      },
      noise: (seed, table) => {
        let t = noises.get(seed);
        gl.activeTexture(gl.TEXTURE0 + U_NOISE);
        if (!t) {
          t = gl.createTexture()!;
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, NOISE_W, 3, 0, gl.RGBA, gl.FLOAT, table());
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          noises.set(seed, t);
        } else gl.bindTexture(gl.TEXTURE_2D, t);
        gl.activeTexture(gl.TEXTURE0);
      },
      quad: ([x0, y0, x1, y1]) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1]), gl.STREAM_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      },
      blur: null,
    });
  }

  // ---- the artboards' backgrounds ----

  get papers(): PapersProgram {
    if (this.papersP) return this.papersP;
    const gl = this.gl;
    const prog = compile(gl, PAPERS_VS, PAPERS_FS, ['a_at', 'a_box', 'a_look']);
    if (!prog) throw new Error('papers shaders');
    const vao = gl.createVertexArray()!;
    this.progs.push(prog);
    this.vaos.push(vao);
    gl.bindVertexArray(vao);
    const corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const buf = gl.createBuffer()!;
    this.bufs.push(corners, buf);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    for (const i of [1, 2]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, (i - 1) * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    const at = (n: string) => gl.getUniformLocation(prog, n);
    const uSize = at('u_size');
    const uLine = at('u_line');
    const uGrid = at('u_grid');
    const uStrong = at('u_strong');
    return (this.papersP = {
      draw: (data, count, u) => {
        gl.useProgram(prog);
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * 8), gl.STREAM_DRAW);
        gl.uniform2f(uSize, u.size[0], u.size[1]);
        gl.uniform1f(uLine, u.line);
        gl.uniform4fv(uGrid, u.grid);
        gl.uniform4fv(uStrong, u.strong);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      },
    });
  }

  // ---- dots and handle lines ----

  get handles(): HandlesProgram {
    if (this.handlesP) return this.handlesP;
    const gl = this.gl;
    const dotProg = compile(gl, DOT_VS, DOT_FS, ['a_corner', 'a_at', 'a_r', 'a_style']);
    const lineProg = compile(gl, LINE_VS, LINE_FS, ['a_corner', 'a_p1', 'a_p2', 'a_style']);
    if (!dotProg || !lineProg) throw new Error('handle shaders');
    this.progs.push(dotProg, lineProg);
    const attrib = (loc: number, buf: WebGLBuffer, size: number, stride: number, offset: number, divisor: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(loc, divisor);
    };
    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const strip = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, strip);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const dotBuf = gl.createBuffer()!;
    const dotVao = gl.createVertexArray()!;
    gl.bindVertexArray(dotVao);
    attrib(0, quad, 2, 8, 0, 0);
    attrib(1, dotBuf, 2, 16, 0, 1);
    attrib(2, dotBuf, 1, 16, 8, 1);
    attrib(3, dotBuf, 1, 16, 12, 1);
    const lineBuf = gl.createBuffer()!;
    const lineVao = gl.createVertexArray()!;
    this.vaos.push(dotVao, lineVao);
    this.bufs.push(quad, strip, dotBuf, lineBuf);
    gl.bindVertexArray(lineVao);
    attrib(0, strip, 2, 8, 0, 0);
    attrib(1, lineBuf, 2, 20, 0, 1);
    attrib(2, lineBuf, 2, 20, 8, 1);
    attrib(3, lineBuf, 1, 20, 16, 1);
    gl.bindVertexArray(null);
    const loc = (p: WebGLProgram, n: string) => gl.getUniformLocation(p, n);
    return (this.handlesP = {
      data: (dots, lines) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf);
        gl.bufferData(gl.ARRAY_BUFFER, dots, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
        gl.bufferData(gl.ARRAY_BUFFER, lines, gl.DYNAMIC_DRAW);
      },
      lines: (count, u) => {
        if (!count) return;
        gl.useProgram(lineProg);
        gl.uniformMatrix3fv(loc(lineProg, 'u_m'), false, u.m);
        gl.uniform2f(loc(lineProg, 'u_view'), u.view[0], u.view[1]);
        gl.uniform4fv(loc(lineProg, 'u_color'), u.color);
        gl.uniform1f(loc(lineProg, 'u_dpr'), u.dpr);
        gl.bindVertexArray(lineVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        gl.bindVertexArray(null);
      },
      dots: (count, u) => {
        if (!count) return;
        gl.useProgram(dotProg);
        gl.uniformMatrix3fv(loc(dotProg, 'u_m'), false, u.m);
        gl.uniform2f(loc(dotProg, 'u_view'), u.view[0], u.view[1]);
        gl.uniform1f(loc(dotProg, 'u_scale'), u.scale);
        gl.uniform4fv(loc(dotProg, 'u_fill'), u.fill);
        gl.uniform4fv(loc(dotProg, 'u_stroke'), u.stroke);
        gl.uniform1fv(loc(dotProg, 'u_sw'), u.sw);
        gl.bindVertexArray(dotVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        gl.bindVertexArray(null);
      },
    });
  }

  dispose() {
    const gl = this.gl;
    for (const p of this.progs) gl.deleteProgram(p);
    for (const v of this.vaos) gl.deleteVertexArray(v);
    for (const b of this.bufs) gl.deleteBuffer(b);
    this.progs = [];
    this.vaos = [];
    this.bufs = [];
    // The context isn't thrown away: the same canvas may start a card again (React runs effects twice in dev), and
    // a thrown-away context can't draw again. The browser frees it with its canvas.
  }
}
