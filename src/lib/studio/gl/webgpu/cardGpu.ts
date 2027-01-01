/**
 * The WebGPU backend of the card (see card.ts). WebGL's state machine becomes pipelines here: each draw picks the
 * pipeline for the state set (blend, stencil, colour write, what's drawn into), made once and kept per device. Draws
 * go into one command encoder a frame and are sent at `end()`. Uniforms are written into a ring buffer, a slot a
 * draw, bound with a dynamic offset.
 *
 * The card's conventions are WebGL's (device pixels from the bottom left, a picture's first row at the bottom);
 * WebGPU puts a picture's first row at the top, so every draw into a picture turns clip space over (`flip`), which
 * makes a picture drawn here row for row what WebGL would draw. Copies out of the canvas, which WebGPU can't turn
 * over, are drawn as quads instead (BLIT_WGSL).
 */
import type { GpuDevice } from '../backend';
import {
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
import { artWgsl, BLIT_WGSL, blurWgsl, DOT_WGSL, FX_WGSL, KEPT_WGSL, LINE_WGSL, MIP_WGSL, PAPERS_WGSL } from './wgsl';

type GpuTexture = Texture & {
  tex: GPUTexture;
  view: GPUTextureView;
  /** Bind groups made for it, by use. */
  groups: Map<string, GPUBindGroup>;
};
type GpuTarget = Target & {
  tex: GpuTexture | null;
  /** A smooth-edged picture's samples, resolved into `plain` at each pass's end. */
  ms: GPUTexture | null;
  msView: GPUTextureView | null;
  plain: GpuTexture;
  stencilTex: GPUTexture | null;
  stencilView: GPUTextureView | null;
};
type GpuMesh = Mesh & {
  bufs: GPUBuffer[];
  /** The vertex buffers by slot, as the pipeline's layout lists them. */
  slots: GPUBuffer[];
  glide: GPUBuffer | null;
  variant: string;
  grad: GpuTexture | null;
  foc: GPUBuffer | null;
  group: GPUBindGroup | null;
};

/** A program and how it's drawn: its shader, entry points, vertex layout, bind group layouts and topology. */
type Prog = {
  key: string;
  module: GPUShaderModule;
  vs: string;
  fs: string;
  buffers: GPUVertexBufferLayout[];
  layout: GPUPipelineLayout;
  topology: 'triangle-list' | 'triangle-strip';
};

const SLOT = 256;
const RING = 4 << 20;
const VRING = 1 << 20;
// (GPUShaderStage's values, so this file loads where there's no WebGPU, as in tests.)
const V = 1;
const F = 2;
const C = 4;

const BLENDS: Record<Blend, { color: GPUBlendComponent; alpha: GPUBlendComponent } | undefined> = {
  off: undefined,
  over: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } },
  under: { color: { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one' }, alpha: { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one' } },
};

function stencilFaces(s: Stencil): { front: GPUStencilFaceState; back: GPUStencilFaceState } {
  const both = (f: GPUStencilFaceState) => ({ front: f, back: f });
  switch (s) {
    case 'count':
      return {
        front: { compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'increment-wrap' },
        back: { compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'decrement-wrap' },
      };
    case 'invert':
      return both({ compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'invert' });
    case 'eq0incr':
      return both({ compare: 'equal', failOp: 'keep', depthFailOp: 'keep', passOp: 'increment-clamp' });
    case 'ne0zero':
      return both({ compare: 'not-equal', failOp: 'zero', depthFailOp: 'zero', passOp: 'zero' });
    case 'zero':
      return both({ compare: 'always', failOp: 'zero', depthFailOp: 'zero', passOp: 'zero' });
    default:
      return both({ compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' });
  }
}

/** What every card on a device shares: shaders, layouts, pipelines, samplers, blank pictures. */
class Shared {
  modules = new Map<string, GPUShaderModule>();
  pipelines = new Map<string, GPURenderPipeline>();
  progs = new Map<string, Prog>();
  layouts: Record<string, GPUBindGroupLayout>;
  samplers: { linear: GPUSampler; nearest: GPUSampler; mips: GPUSampler };
  /** A clear 1 × 1 picture, bound where a program wants a picture it isn't given. */
  blank: GpuTexture;
  /** A 16-byte zero buffer, bound where a program wants a storage buffer it isn't given. */
  zero: GPUBuffer;
  blur: GPUComputePipeline | null = null;
  mip: GPURenderPipeline | null = null;

  constructor(
    readonly device: GPUDevice,
    readonly format: GPUTextureFormat,
    readonly storage: boolean,
  ) {
    const d = device;
    const uni = (binding: number, vis: number): GPUBindGroupLayoutEntry => ({ binding, visibility: vis, buffer: { type: 'uniform', hasDynamicOffset: true } });
    const smp = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: F, sampler: { type: 'filtering' } });
    const tex = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: F, texture: { sampleType: 'float', viewDimension: '2d' } });
    const sto = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: F, buffer: { type: 'read-only-storage' } });
    this.layouts = {
      art0: d.createBindGroupLayout({ label: 'art0', entries: [uni(0, V | F), smp(1), tex(2), sto(3)] }),
      art1: d.createBindGroupLayout({ label: 'art1', entries: [smp(0), tex(1)] }),
      tex: d.createBindGroupLayout({ label: 'tex', entries: [uni(0, V | F), smp(1), tex(2)] }),
      fx: d.createBindGroupLayout({ label: 'fx', entries: [uni(0, V | F), smp(1), tex(2), tex(3), tex(4), sto(5)] }),
      u: d.createBindGroupLayout({ label: 'u', entries: [uni(0, V | F)] }),
      mip: d.createBindGroupLayout({ label: 'mip', entries: [smp(0), tex(1)] }),
      blur: d.createBindGroupLayout({
        label: 'blur',
        entries: [
          { binding: 0, visibility: C, buffer: { type: 'uniform', hasDynamicOffset: true } },
          { binding: 1, visibility: C, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 2, visibility: C, storageTexture: { access: 'write-only', format, viewDimension: '2d' } },
        ],
      }),
    };
    this.samplers = {
      linear: d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' }),
      nearest: d.createSampler({ magFilter: 'nearest', minFilter: 'nearest', lodMaxClamp: 0, addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' }),
      mips: d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' }),
    };
    const blank = d.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.blank = { w: 1, h: 1, tex: blank, view: blank.createView(), groups: new Map() };
    this.zero = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }

  module(key: string, code: string): GPUShaderModule {
    let m = this.modules.get(key);
    if (!m) {
      m = this.device.createShaderModule({ label: key, code });
      this.modules.set(key, m);
    }
    return m;
  }

  prog(key: string, make: () => Omit<Prog, 'key'>): Prog {
    let p = this.progs.get(key);
    if (!p) {
      p = { key, ...make() };
      this.progs.set(key, p);
    }
    return p;
  }

  /** The pipeline for a program in a state, drawing into a picture of `samples` samples, with or without a stencil. */
  pipeline(p: Prog, blend: Blend, stencil: Stencil, colorOn: boolean, samples: number, hasStencil: boolean): GPURenderPipeline {
    if (!hasStencil) stencil = 'off';
    const key = `${p.key}|${blend}|${stencil}|${colorOn ? 'c' : ''}|${samples}${hasStencil ? 's' : ''}`;
    let pipe = this.pipelines.get(key);
    if (pipe) return pipe;
    const faces = stencilFaces(stencil);
    pipe = this.device.createRenderPipeline({
      label: key,
      layout: p.layout,
      vertex: { module: p.module, entryPoint: p.vs, buffers: p.buffers },
      fragment: { module: p.module, entryPoint: p.fs, targets: [{ format: this.format, blend: BLENDS[blend], writeMask: colorOn ? GPUColorWrite.ALL : 0 }] },
      primitive: { topology: p.topology, frontFace: 'ccw', cullMode: 'none' },
      depthStencil: hasStencil
        ? { format: 'stencil8', stencilFront: faces.front, stencilBack: faces.back, stencilReadMask: 0xff, stencilWriteMask: 0xff }
        : undefined,
      multisample: { count: samples },
    });
    this.pipelines.set(key, pipe);
    return pipe;
  }
}

const shared = new WeakMap<GPUDevice, Shared>();

/** Where in a program's uniform slot its values go (floats), as the WGSL struct lays them out. */
const ART_U = { view: 0, glide: 12, tile: 24, fit: 28, rows: 32, flip: 33, size: 136 };
const FX_U = {
  am: 0,
  bm: 4,
  sm: 8,
  rect: 12,
  color: 16,
  fwd: 20,
  k4: 24,
  m4: 28,
  ux: 44,
  mode: 47,
  uy: 48,
  taps: 51,
  dir: 52,
  off: 54,
  oct: 56,
  blend: 57,
  sigma: 58,
  alpha: 59,
  freq: 60,
  clip: 61,
  flip: 62,
  size: 256,
};

/** A 3 × 3 matrix by columns → three padded columns, as WGSL stores mat3x3f. */
function mat3(into: Float32Array, at: number, m: ArrayLike<number>) {
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) into[at + c * 4 + r] = m[c * 3 + r];
}

/** What two boxes share (null: everywhere). */
const within = (a: Rect | null, b: Rect | null): Rect | null =>
  a && b ? [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])] : (a ?? b);

export class CardGpu implements Card {
  readonly backend = 'webgpu' as const;
  readonly max: number;
  readonly samples: number;
  readonly art: ArtProgram;
  private keptP: KeptProgram | null = null;
  private fxP: FxProgram | null = null;
  private papersP: PapersProgram | null = null;
  private handlesP: HandlesProgram | null = null;

  private device: GPUDevice;
  private sh: Shared;
  private format: GPUTextureFormat;
  private pw = 1;
  private ph = 1;
  private msColor: GPUTexture | null = null;
  private msColorView: GPUTextureView | null = null;
  private canvasStencil: GPUTexture | null = null;
  private canvasStencilView: GPUTextureView | null = null;
  private canvasTex: GPUTexture | null = null;
  private canvasView: GPUTextureView | null = null;

  private enc: GPUCommandEncoder | null = null;
  private disposed = false;
  private pass: GPURenderPassEncoder | null = null;
  /** What the open pass draws into: a target, the canvas (null), or something else (a copy's picture). */
  private passOn: GpuTarget | null | 'other' = 'other';
  private passPipeline: GPURenderPipeline | null = null;
  private bound: GpuTarget | null = null;
  private scissorRect: Rect | null = null;
  private limitRect: Rect | null = null;
  /** The canvas is drawn in one pass this frame: its samples and stencil aren't kept after it (see Card.begin). */
  private once = false;
  private blendMode: Blend = 'off';
  private stencilMode: Stencil = 'off';
  private colorOn = true;

  private ring: GPUBuffer;
  private ringAt = 0;
  /** Counts the frames sent (a uniform slot is only good within one). */
  private gen = 0;
  private vring: GPUBuffer;
  private vringAt = 0;
  /** What goes once the card has finished with the frame it's in. */
  private trash: (() => void)[] = [];
  private own: (GPUBuffer | GPUTexture)[] = [];

  static create(canvas: HTMLCanvasElement, gpu: GpuDevice, opts: CardOptions): CardGpu | null {
    const ctx = canvas.getContext('webgpu');
    if (!ctx) return null;
    try {
      ctx.configure({
        device: gpu.device,
        format: gpu.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
        alphaMode: 'premultiplied',
      });
    } catch (e) {
      console.warn('[motvin gpu] canvas:', e);
      return null;
    }
    return new CardGpu(ctx, canvas, gpu, opts);
  }

  private constructor(
    private ctx: GPUCanvasContext,
    readonly canvas: HTMLCanvasElement,
    gpu: GpuDevice,
    private opts: CardOptions,
  ) {
    this.device = gpu.device;
    this.format = gpu.format;
    let sh = shared.get(this.device);
    if (!sh) {
      sh = new Shared(this.device, this.format, gpu.storage);
      shared.set(this.device, sh);
    }
    this.sh = sh;
    this.samples = 4;
    this.max = Math.min(8192, this.device.limits.maxTextureDimension2D);
    this.ring = this.device.createBuffer({ label: 'uniforms', size: RING, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.vring = this.device.createBuffer({ label: 'quads', size: VRING, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.own.push(this.ring, this.vring);
    this.art = this.makeArt();
  }

  // ---- the frame: encoder, passes, rings ----

  private encoder(): GPUCommandEncoder {
    if (!this.enc) this.enc = this.device.createCommandEncoder();
    return this.enc;
  }

  private endPass() {
    if (this.pass) {
      this.pass.end();
      this.pass = null;
    }
    this.passOn = 'other';
    this.passPipeline = null;
  }

  /** Sends the frame so far to the card; the rings start over, and what was let go goes. */
  private flush() {
    this.endPass();
    if (this.enc) {
      // (A draw asked for after dispose, from a frame already on its way: nothing to send, its buffers are gone.
      // Sending it logged "used in submit while destroyed".)
      const cb = this.enc.finish();
      if (!this.disposed) this.device.queue.submit([cb]);
      this.enc = null;
    }
    this.ringAt = 0;
    this.vringAt = 0;
    this.gen++;
    this.canvasTex = null;
    this.canvasView = null;
    for (const f of this.trash) f();
    this.trash = [];
  }

  private later(f: () => void) {
    this.trash.push(f);
  }

  /** A slot of the uniform ring holding `data`, as its byte offset. */
  private slot(data: ArrayBufferView): number {
    const size = Math.ceil(data.byteLength / SLOT) * SLOT;
    // (A bind group may cover two slots: see uGroup.)
    if (this.ringAt + Math.max(size, 2 * SLOT) > RING) this.flush();
    const at = this.ringAt;
    this.ringAt += size;
    this.device.queue.writeBuffer(this.ring, at, data);
    return at;
  }

  /** A stretch of the quad ring holding `data` (vertices), as its byte offset. */
  private vslot(data: Float32Array): number {
    const size = Math.ceil(data.byteLength / 16) * 16;
    if (this.vringAt + size > VRING) this.flush();
    const at = this.vringAt;
    this.vringAt += size;
    this.device.queue.writeBuffer(this.vring, at, data);
    return at;
  }

  private canvasTexture(): { tex: GPUTexture; view: GPUTextureView } {
    if (!this.canvasTex || !this.canvasView) {
      this.canvasTex = this.ctx.getCurrentTexture();
      this.canvasView = this.canvasTex.createView();
    }
    return { tex: this.canvasTex, view: this.canvasView };
  }

  /** Whether what's bound has a stencil, and how many samples a pixel it has. */
  private kind(t: GpuTarget | null): { stencil: boolean; samples: number; w: number; h: number } {
    if (t) return { stencil: t.stencil, samples: t.msaa ? 4 : 1, w: t.tw, h: t.th };
    return { stencil: this.opts.stencil, samples: this.opts.msaa ? 4 : 1, w: this.pw, h: this.ph };
  }

  /** The pass drawing into what's bound, started if it isn't open (loading what's there). */
  private ensurePass(): GPURenderPassEncoder {
    if (this.pass && this.passOn === this.bound) return this.pass;
    return this.beginPass(false, false);
  }

  private beginPass(clearColor: boolean, clearStencil: boolean): GPURenderPassEncoder {
    this.endPass();
    const enc = this.encoder();
    const t = this.bound;
    const k = this.kind(t);
    let color: GPURenderPassColorAttachment;
    let stencilView: GPUTextureView | null = null;
    if (t) {
      color = t.ms
        ? { view: t.msView!, resolveTarget: t.plain.view, loadOp: clearColor ? 'clear' : 'load', storeOp: 'store' }
        : { view: t.plain.view, loadOp: clearColor ? 'clear' : 'load', storeOp: 'store' };
      stencilView = t.stencilView;
    } else {
      const c = this.canvasTexture();
      color = this.opts.msaa
        ? { view: this.msColorView!, resolveTarget: c.view, loadOp: clearColor ? 'clear' : 'load', storeOp: this.once ? 'discard' : 'store' }
        : { view: c.view, loadOp: clearColor ? 'clear' : 'load', storeOp: 'store' };
      stencilView = this.canvasStencilView;
    }
    color.clearValue = { r: 0, g: 0, b: 0, a: 0 };
    const pass = enc.beginRenderPass({
      colorAttachments: [color],
      depthStencilAttachment:
        k.stencil && stencilView
          ? { view: stencilView, stencilClearValue: 0, stencilLoadOp: clearStencil ? 'clear' : 'load', stencilStoreOp: this.once && !t ? 'discard' : 'store' }
          : undefined,
    });
    if (t) pass.setViewport(0, 0, Math.min(k.w, Math.round(t.vw * t.s)), Math.min(k.h, Math.round(t.vh * t.s)), 0, 1);
    else pass.setViewport(0, 0, this.pw, this.ph, 0, 1);
    pass.setStencilReference(0);
    this.pass = pass;
    this.passOn = t;
    this.passPipeline = null;
    this.applyScissor();
    return pass;
  }

  private applyScissor() {
    const pass = this.pass;
    if (!pass) return;
    const k = this.kind(this.bound);
    const r = this.bound ? this.scissorRect : within(this.scissorRect, this.limitRect);
    if (!r) {
      pass.setScissorRect(0, 0, k.w, k.h);
      return;
    }
    // A target's rows count from the bottom like the card's pixels (it's drawn turned over); the canvas's from the top.
    const x0 = Math.max(0, Math.min(k.w, r[0]));
    const x1 = Math.max(x0, Math.min(k.w, r[2]));
    let y0: number;
    let y1: number;
    if (this.bound) {
      y0 = Math.max(0, Math.min(k.h, r[1]));
      y1 = Math.max(y0, Math.min(k.h, r[3]));
    } else {
      y0 = Math.max(0, Math.min(k.h, k.h - r[3]));
      y1 = Math.max(y0, Math.min(k.h, k.h - r[1]));
    }
    pass.setScissorRect(x0, y0, x1 - x0, y1 - y0);
  }

  /** The flip for what's bound: pictures are drawn turned over, the canvas isn't. */
  private get flip() {
    return this.bound ? -1 : 1;
  }

  /** Draws `count` vertices (from `first`, `instances` times) with a program in the state set. */
  private drawWith(
    p: Prog,
    groups: [number, GPUBindGroup, number[] | undefined][],
    buffers: [number, GPUBuffer, number?][],
    count: number,
    instances: number,
    first: number,
  ) {
    const pass = this.ensurePass();
    const k = this.kind(this.bound);
    const pipe = this.sh.pipeline(p, this.blendMode, this.stencilMode, this.colorOn, k.samples, k.stencil);
    if (pipe !== this.passPipeline) {
      pass.setPipeline(pipe);
      this.passPipeline = pipe;
    }
    for (const [i, g, offs] of groups)
      if (offs) pass.setBindGroup(i, g, offs);
      else pass.setBindGroup(i, g);
    for (const [i, b, off] of buffers) pass.setVertexBuffer(i, b, off ?? 0);
    pass.draw(count, instances, first);
  }

  // ---- frame and state ----

  begin(pw: number, ph: number, once = false) {
    this.once = once;
    // (A frame that never ended, say for an error: what it drew is dropped, as its canvas picture has gone.)
    if (this.canvasTex) {
      this.endPass();
      this.enc?.finish();
      this.enc = null;
      this.flush();
    }
    const canvas = this.canvas;
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    if (pw !== this.pw || ph !== this.ph || (this.opts.msaa && !this.msColor) || (this.opts.stencil && !this.canvasStencil)) {
      this.pw = pw;
      this.ph = ph;
      const old = [this.msColor, this.canvasStencil];
      this.later(() => old.forEach((t) => t?.destroy()));
      const samples = this.opts.msaa ? 4 : 1;
      if (this.opts.msaa) {
        this.msColor = this.device.createTexture({
          label: 'canvas samples',
          size: [pw, ph],
          format: this.format,
          sampleCount: 4,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        this.msColorView = this.msColor.createView();
      }
      if (this.opts.stencil) {
        this.canvasStencil = this.device.createTexture({
          label: 'canvas stencil',
          size: [pw, ph],
          format: 'stencil8',
          sampleCount: samples,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        this.canvasStencilView = this.canvasStencil.createView();
      }
    }
    this.endPass();
    this.bound = null;
  }

  end() {
    this.flush();
  }

  bind(t: Target | null) {
    this.bound = t as GpuTarget | null;
  }

  clear(color: boolean, stencil: boolean) {
    const k = this.kind(this.bound);
    if (!this.scissorRect) {
      this.beginPass(color, stencil && k.stencil);
      return;
    }
    // Within a box: a quad writing nothing, with the stencil zeroed where it lands.
    const was = { blend: this.blendMode, stencil: this.stencilMode, color: this.colorOn };
    this.blendMode = 'off';
    this.stencilMode = stencil && k.stencil ? 'zero' : 'off';
    this.colorOn = color;
    this.blit(null, [0, 0, k.w, k.h], k.w, k.h);
    this.blendMode = was.blend;
    this.stencilMode = was.stencil;
    this.colorOn = was.color;
  }

  limit(r: Rect | null) {
    this.limitRect = r;
    if (this.pass && this.passOn === this.bound) this.applyScissor();
  }

  scissor(r: Rect | null) {
    this.scissorRect = r ? [r[0], r[1], r[2], r[3]] : null;
    if (this.pass && this.passOn === this.bound) this.applyScissor();
  }

  blend(b: Blend) {
    this.blendMode = b;
  }

  stencil(s: Stencil) {
    this.stencilMode = s;
  }

  colorWrite(on: boolean) {
    this.colorOn = on;
  }

  // ---- pictures ----

  private makeTexture(w: number, h: number, format: GPUTextureFormat, mips = 1, storage = false): GpuTexture {
    const tex = this.device.createTexture({
      size: [w, h],
      format,
      mipLevelCount: mips,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.RENDER_ATTACHMENT |
        (storage ? GPUTextureUsage.STORAGE_BINDING : 0),
    });
    return { w, h, tex, view: tex.createView(), groups: new Map() };
  }

  texture(w: number, h: number, _filter: 'linear' | 'nearest', data?: Uint8Array): Texture {
    // (Filled from bytes: RGBA as given, read only. Empty: in the canvas's format, to be drawn or copied into.)
    const t = this.makeTexture(w, h, data ? 'rgba8unorm' : this.format);
    if (data) this.device.queue.writeTexture({ texture: t.tex }, data, { bytesPerRow: w * 4 }, [w, h]);
    return t;
  }

  image(src: TexImageSource, w: number, h: number): Texture {
    const mips = Math.floor(Math.log2(Math.max(w, h))) + 1;
    const t = this.makeTexture(w, h, this.format, mips);
    this.device.queue.copyExternalImageToTexture({ source: src as ImageBitmap }, { texture: t.tex, premultipliedAlpha: true }, [w, h]);
    // Each level drawn from the one above it.
    this.endPass();
    const enc = this.encoder();
    const prog = this.mipProg();
    for (let level = 1; level < mips; level++) {
      const from = t.tex.createView({ baseMipLevel: level - 1, mipLevelCount: 1 });
      const to = t.tex.createView({ baseMipLevel: level, mipLevelCount: 1 });
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: to, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      pass.setPipeline(prog);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: this.sh.layouts.mip,
          entries: [
            { binding: 0, resource: this.sh.samplers.linear },
            { binding: 1, resource: from },
          ],
        }),
      );
      pass.draw(3);
      pass.end();
    }
    return t;
  }

  private mipProg(): GPURenderPipeline {
    const sh = this.sh;
    if (sh.mip) return sh.mip;
    const module = sh.module('mip', MIP_WGSL);
    sh.mip = this.device.createRenderPipeline({
      label: 'mip',
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [sh.layouts.mip] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    return sh.mip;
  }

  deleteTexture(t: Texture) {
    const g = t as GpuTexture;
    this.later(() => g.tex.destroy());
  }

  target(tw: number, th: number, msaa: boolean, stencil: boolean): Target {
    const plain = this.makeTexture(tw, th, this.format, 1, this.sh.storage);
    let ms: GPUTexture | null = null;
    let stencilTex: GPUTexture | null = null;
    if (msaa) ms = this.device.createTexture({ size: [tw, th], format: this.format, sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    if (msaa || stencil)
      stencilTex = this.device.createTexture({ size: [tw, th], format: 'stencil8', sampleCount: msaa ? 4 : 1, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const t: GpuTarget = {
      tex: msaa ? null : plain,
      plain,
      ms,
      msView: ms?.createView() ?? null,
      stencilTex,
      stencilView: stencilTex?.createView() ?? null,
      tw,
      th,
      msaa,
      stencil: msaa || stencil,
      ox: 0,
      oy: 0,
      s: 1,
      vw: 0,
      vh: 0,
      busy: false,
    };
    return t;
  }

  deleteTarget(t: Target) {
    const g = t as GpuTarget;
    if (this.bound === g) this.bound = null;
    this.later(() => {
      g.plain.tex.destroy();
      g.ms?.destroy();
      g.stencilTex?.destroy();
    });
  }

  resolve(src: Target, dst: Target, w: number, h: number) {
    this.copy(src, 0, 0, w, h, dst, 0, 0);
  }

  copy(from: Target, sx: number, sy: number, w: number, h: number, into: Target, dx: number, dy: number) {
    const f = from as GpuTarget;
    const i = into as GpuTarget;
    // Within both pictures (what lies outside is nothing in either).
    if (sx < 0) {
      w += sx;
      dx -= sx;
      sx = 0;
    }
    if (sy < 0) {
      h += sy;
      dy -= sy;
      sy = 0;
    }
    if (dx < 0) {
      w += dx;
      sx -= dx;
      dx = 0;
    }
    if (dy < 0) {
      h += dy;
      sy -= dy;
      dy = 0;
    }
    w = Math.min(w, f.tw - sx, i.tw - dx);
    h = Math.min(h, f.th - sy, i.th - dy);
    if (w <= 0 || h <= 0) return;
    // (A smooth-edged picture's samples resolve into its plain picture as its pass ends.)
    this.endPass();
    this.encoder().copyTextureToTexture({ texture: f.plain.tex, origin: { x: sx, y: sy } }, { texture: i.plain.tex, origin: { x: dx, y: dy } }, [w, h]);
  }

  copyCanvas(into: Texture, dx: number, dy: number, sx: number, sy: number, w: number, h: number) {
    const t = into as GpuTexture;
    const was = { blend: this.blendMode, stencil: this.stencilMode, color: this.colorOn, scissor: this.scissorRect };
    this.blendMode = 'off';
    this.stencilMode = 'off';
    this.colorOn = true;
    this.scissorRect = null;
    this.blit(t, [dx, dy, dx + w, dy + h], sx - dx, this.ph - sy + dy);
    this.blendMode = was.blend;
    this.stencilMode = was.stencil;
    this.colorOn = was.color;
    this.scissorRect = was.scissor;
  }

  /**
   * A quad over `box` (texels, rows from the bottom) into `into` (null: what's bound), copying the canvas (`ax`, `by`:
   * how the canvas's pixels line up with the texels) or writing nothing (when `into` is null).
   */
  private blit(into: GpuTexture | null, box: Rect, ax: number, by: number) {
    const sh = this.sh;
    const copy = !!into;
    const prog = sh.prog(copy ? 'blit:copy' : 'blit:zero', () => ({
      module: sh.module('blit', BLIT_WGSL),
      vs: 'vs',
      fs: copy ? 'copy' : 'zero',
      buffers: [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }],
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [sh.layouts.tex] }),
      topology: 'triangle-list',
    }));
    let src: GPUTextureView = sh.blank.view;
    let w: number;
    let h: number;
    let flip: number;
    if (into) {
      // Into a picture of its own: a pass on it (the canvas's picture, resolved, is what's read).
      this.endPass();
      const c = this.canvasTexture();
      src = c.view;
      w = into.w;
      h = into.h;
      flip = -1;
      const pass = this.encoder().beginRenderPass({ colorAttachments: [{ view: into.view, loadOp: 'load', storeOp: 'store' }] });
      pass.setViewport(0, 0, w, h, 0, 1);
      this.pass = pass;
      this.passOn = 'other';
      this.passPipeline = null;
    } else {
      const k = this.kind(this.bound);
      w = k.w;
      h = k.h;
      flip = this.flip;
      this.ensurePass();
    }
    const u = new Float32Array(8);
    u.set([ax, by, 1 / Math.max(1, this.pw), 1 / Math.max(1, this.ph)], 0);
    u[4] = w;
    u[5] = h;
    u[6] = flip;
    const at = this.slot(u);
    const group = this.device.createBindGroup({
      layout: sh.layouts.tex,
      entries: [
        { binding: 0, resource: { buffer: this.ring, offset: 0, size: SLOT } },
        { binding: 1, resource: sh.samplers.nearest },
        { binding: 2, resource: src },
      ],
    });
    const [x0, y0, x1, y1] = box;
    const v = this.vslot(new Float32Array([x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1]));
    if (into) {
      const pipe = sh.pipeline(prog, 'off', 'off', true, 1, false);
      const pass = this.pass!;
      pass.setPipeline(pipe);
      pass.setBindGroup(0, group, [at]);
      pass.setVertexBuffer(0, this.vring, v);
      pass.draw(6);
      this.endPass();
    } else this.drawWith(prog, [[0, group, [at]]], [[0, this.vring, v]], 6, 1, 0);
  }

  // ---- the shapes' program ----

  private artProg(variant: string): Prog {
    const sh = this.sh;
    return sh.prog(`art:${variant}`, () => {
      const paint = variant.includes('p');
      const full = variant.includes('f');
      const buffers: GPUVertexBufferLayout[] = [
        { arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] },
        { arrayStride: 4, attributes: [{ format: 'unorm8x4', offset: 0, shaderLocation: 1 }] },
      ];
      if (full) {
        buffers.push({ arrayStride: 4, attributes: [{ format: 'uint8x4', offset: 0, shaderLocation: 2 }] });
        buffers.push({ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 4 }] });
      }
      if (paint) buffers.push({ arrayStride: 16, attributes: [{ format: 'float32x4', offset: 0, shaderLocation: 3 }] });
      return {
        module: sh.module(`art:${variant}`, artWgsl(paint, full)),
        vs: 'vs',
        fs: 'fs',
        buffers,
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [sh.layouts.art0, sh.layouts.art1] }),
        topology: 'triangle-list' as const,
      };
    });
  }

  private makeArt(): ArtProgram {
    const d = this.device;
    const sh = this.sh;
    const u = new Float32Array(ART_U.size / 4);
    let dirty = true;
    // The slot the uniforms were last written to, and in which frame (written again when they change or the frame has gone).
    let artAt = 0;
    let artGen = -1;
    let mesh: GpuMesh | null = null;
    let image: GPUBindGroup | null = null;
    const blankImage = () => this.imageGroup(sh.blank, false);
    const vbuf = (data: ArrayBufferView, usage = GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST) => {
      const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
      const b = d.createBuffer({ size, usage, mappedAtCreation: true });
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      b.unmap();
      return b;
    };
    return {
      mesh: ({ n, pos, col, pnt, anc }, guest) => {
        const full = !guest;
        const paint = pnt.length > 0;
        const posB = vbuf(pos);
        const colB = vbuf(col);
        const bufs = [posB, colB];
        const slots = [posB, colB];
        let glide: GPUBuffer | null = null;
        if (full) {
          // Four bytes a point (only the first is used), zero till something slides.
          glide = d.createBuffer({ size: Math.max(4, n * 4), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
          bufs.push(glide);
          slots.push(glide);
          // The anchors: their own buffer when any point has one; else the points themselves.
          if (anc.length) {
            const a = vbuf(anc);
            bufs.push(a);
            slots.push(a);
          } else slots.push(posB);
        }
        if (paint) {
          const p = vbuf(pnt);
          bufs.push(p);
          slots.push(p);
        }
        const m: GpuMesh = { n, bufs, slots, glide, variant: `${paint ? 'p' : ''}${full ? 'f' : ''}`, grad: null, foc: null, group: null };
        return m;
      },
      glide: (m0, flags) => {
        const m = m0 as GpuMesh;
        if (!m.glide) return;
        d.queue.writeBuffer(m.glide, 0, flags ?? new Uint8Array(m.n * 4));
      },
      gradients: (m0, strips, rows, focals) => {
        const m = m0 as GpuMesh;
        if (m.grad) this.deleteTexture(m.grad);
        if (m.foc) {
          const f = m.foc;
          this.later(() => f.destroy());
        }
        m.grad = this.texture(256, rows, 'linear', strips) as GpuTexture;
        m.foc = d.createBuffer({ size: Math.max(16, focals.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
        d.queue.writeBuffer(m.foc, 0, focals);
        m.group = d.createBindGroup({
          layout: sh.layouts.art0,
          entries: [
            { binding: 0, resource: { buffer: this.ring, offset: 0, size: SLOT } },
            { binding: 1, resource: sh.samplers.linear },
            { binding: 2, resource: m.grad.view },
            { binding: 3, resource: { buffer: m.foc } },
          ],
        });
      },
      deleteMesh: (m0) => {
        const m = m0 as GpuMesh;
        if (mesh === m) mesh = null;
        this.later(() => {
          for (const b of m.bufs) b.destroy();
          m.foc?.destroy();
        });
        if (m.grad) this.deleteTexture(m.grad);
      },
      use: (m0) => {
        mesh = m0 as GpuMesh;
        image = null;
      },
      set: (v: ArtUniforms) => {
        if (v.view) mat3(u, ART_U.view, v.view);
        if (v.glide) mat3(u, ART_U.glide, v.glide);
        if (v.tile) u.set(v.tile, ART_U.tile);
        if (v.rows !== undefined) u[ART_U.rows] = v.rows;
        if (v.fit) u.set(v.fit, ART_U.fit);
        dirty = true;
      },
      image: (tex, sharp) => {
        image = tex ? this.imageGroup(tex as GpuTexture, sharp) : null;
      },
      draw: (first, count) => {
        if (!mesh?.group || !count) return;
        if (u[ART_U.flip] !== this.flip) {
          u[ART_U.flip] = this.flip;
          dirty = true;
        }
        if (dirty || artGen !== this.gen) {
          artAt = this.slot(u);
          artGen = this.gen;
          dirty = false;
        }
        const prog = this.artProg(mesh.variant);
        this.drawWith(
          prog,
          [
            [0, mesh.group, [artAt]],
            [1, image ?? blankImage(), undefined],
          ],
          mesh.slots.map((b, i) => [i, b] as [number, GPUBuffer]),
          count,
          1,
          first,
        );
      },
    };
  }

  /** The bind group for a picture as a paint (smoothed with mipmaps, or pixel for pixel). */
  private imageGroup(t: GpuTexture, sharp: boolean): GPUBindGroup {
    const key = sharp ? 'img:sharp' : 'img:smooth';
    let g = t.groups.get(key);
    if (!g) {
      g = this.device.createBindGroup({
        layout: this.sh.layouts.art1,
        entries: [
          { binding: 0, resource: sharp ? this.sh.samplers.nearest : this.sh.samplers.mips },
          { binding: 1, resource: t.view },
        ],
      });
      t.groups.set(key, g);
    }
    return g;
  }

  /** The bind group for a picture read by the kept-picture program. */
  private texGroup(t: GpuTexture): GPUBindGroup {
    let g = t.groups.get('kept');
    if (!g) {
      g = this.device.createBindGroup({
        layout: this.sh.layouts.tex,
        entries: [
          { binding: 0, resource: { buffer: this.ring, offset: 0, size: SLOT } },
          { binding: 1, resource: this.sh.samplers.linear },
          { binding: 2, resource: t.view },
        ],
      });
      t.groups.set('kept', g);
    }
    return g;
  }

  // ---- the kept-picture program ----

  get kept(): KeptProgram {
    if (this.keptP) return this.keptP;
    const sh = this.sh;
    const prog = sh.prog('kept', () => ({
      module: sh.module('kept', KEPT_WGSL),
      vs: 'vs',
      fs: 'fs',
      buffers: [
        {
          arrayStride: 16,
          attributes: [
            { format: 'float32x2', offset: 0, shaderLocation: 0 },
            { format: 'float32x2', offset: 8, shaderLocation: 1 },
          ],
        },
      ],
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [sh.layouts.tex] }),
      topology: 'triangle-list' as const,
    }));
    const u = new Float32Array(16);
    let group: GPUBindGroup | null = null;
    return (this.keptP = {
      use: () => {},
      set: (view) => mat3(u, 0, view),
      texture: (tex) => {
        group = this.texGroup(tex as GpuTexture);
      },
      quad: (points) => {
        if (!group) return;
        u[12] = this.flip;
        const at = this.slot(u);
        const v = this.vslot(points);
        this.drawWith(prog, [[0, group, [at]]], [[0, this.vring, v]], 6, 1, 0);
      },
    });
  }

  // ---- the effects program ----

  get fx(): FxProgram {
    if (this.fxP) return this.fxP;
    const d = this.device;
    const sh = this.sh;
    const prog = sh.prog('fx', () => ({
      module: sh.module('fx', FX_WGSL),
      vs: 'vs',
      fs: 'fs',
      buffers: [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }],
      layout: d.createPipelineLayout({ bindGroupLayouts: [sh.layouts.fx] }),
      topology: 'triangle-list' as const,
    }));
    const buf = new ArrayBuffer(FX_U.size);
    const f = new Float32Array(buf);
    const i32 = new Int32Array(buf);
    const views: Record<'a' | 'b' | 's', GPUTextureView> = { a: sh.blank.view, b: sh.blank.view, s: sh.blank.view };
    const noises = new Map<number, GPUBuffer>();
    let noise: GPUBuffer = sh.zero;
    const blur = sh.storage ? this.makeBlur() : null;
    return (this.fxP = {
      use: (rect) => {
        f.set(rect, FX_U.rect);
        // Nothing left bound (a picture being drawn into can't also be read).
        views.a = views.b = views.s = sh.blank.view;
        noise = sh.zero;
      },
      set: (v: FxUniforms) => {
        if (v.mode !== undefined) i32[FX_U.mode] = v.mode;
        if (v.dir) f.set(v.dir, FX_U.dir);
        if (v.taps !== undefined) i32[FX_U.taps] = v.taps;
        if (v.sigma !== undefined) f[FX_U.sigma] = v.sigma;
        if (v.color) f.set(v.color, FX_U.color);
        if (v.off) f.set(v.off, FX_U.off);
        if (v.alpha !== undefined) f[FX_U.alpha] = v.alpha;
        if (v.ux) f.set(v.ux, FX_U.ux);
        if (v.uy) f.set(v.uy, FX_U.uy);
        if (v.fwd) f.set(v.fwd, FX_U.fwd);
        if (v.freq !== undefined) f[FX_U.freq] = v.freq;
        if (v.oct !== undefined) i32[FX_U.oct] = v.oct;
        if (v.clip !== undefined) f[FX_U.clip] = v.clip;
        if (v.blend !== undefined) i32[FX_U.blend] = v.blend;
        if (v.m4) f.set(v.m4, FX_U.m4);
        if (v.k4) f.set(v.k4, FX_U.k4);
      },
      source: (name, t) => {
        const g = t as GpuTarget;
        views[name] = g.plain.view;
        f.set([t.ox, t.oy, t.s / t.tw, t.s / t.th], FX_U[`${name}m`]);
      },
      noise: (seed, table) => {
        let b = noises.get(seed);
        if (!b) {
          const data = table();
          b = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
          d.queue.writeBuffer(b, 0, data);
          noises.set(seed, b);
          this.own.push(b);
        }
        noise = b;
      },
      quad: ([x0, y0, x1, y1]) => {
        f[FX_U.flip] = this.flip;
        const at = this.slot(f);
        const group = d.createBindGroup({
          layout: sh.layouts.fx,
          entries: [
            { binding: 0, resource: { buffer: this.ring, offset: 0, size: SLOT } },
            { binding: 1, resource: sh.samplers.linear },
            { binding: 2, resource: views.a },
            { binding: 3, resource: views.b },
            { binding: 4, resource: views.s },
            { binding: 5, resource: { buffer: noise } },
          ],
        });
        const v = this.vslot(new Float32Array([x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1]));
        this.drawWith(prog, [[0, group, [at]]], [[0, this.vring, v]], 6, 1, 0);
      },
      blur,
    });
  }

  /** The compute blur (see blurWgsl), where the card can write pictures from a compute shader. */
  private makeBlur(): FxProgram['blur'] {
    const d = this.device;
    const sh = this.sh;
    if (!sh.blur)
      sh.blur = d.createComputePipeline({
        label: 'blur',
        layout: d.createPipelineLayout({ bindGroupLayouts: [sh.layouts.blur] }),
        compute: { module: sh.module('blur', blurWgsl(this.format)), entryPoint: 'main' },
      });
    const pipe = sh.blur;
    const buf = new ArrayBuffer(32);
    const i32 = new Int32Array(buf);
    const f32 = new Float32Array(buf);
    return (src, out, dir, taps, sigma, w, h) => {
      const s = src as GpuTarget;
      const o = out as GpuTarget;
      i32[0] = dir[0];
      i32[1] = dir[1];
      i32[2] = taps;
      f32[3] = sigma;
      i32[4] = Math.min(w, o.tw);
      i32[5] = Math.min(h, o.th);
      const at = this.slot(new Uint8Array(buf));
      this.endPass();
      const pass = this.encoder().beginComputePass();
      pass.setPipeline(pipe);
      pass.setBindGroup(
        0,
        d.createBindGroup({
          layout: sh.layouts.blur,
          entries: [
            { binding: 0, resource: { buffer: this.ring, offset: 0, size: SLOT } },
            { binding: 1, resource: s.plain.view },
            { binding: 2, resource: o.plain.view },
          ],
        }),
        [at],
      );
      pass.dispatchWorkgroups(Math.ceil(i32[4] / 8), Math.ceil(i32[5] / 8));
      pass.end();
    };
  }

  // ---- the artboards' backgrounds ----

  /** A buffer for instance data, grown as needed. */
  private grow(cur: GPUBuffer | null, bytes: number, usage: number): GPUBuffer {
    if (cur && cur.size >= bytes) return cur;
    if (cur) this.later(() => cur.destroy());
    const b = this.device.createBuffer({ size: Math.max(256, Math.ceil(bytes / 256) * 256 * 2), usage: usage | GPUBufferUsage.COPY_DST });
    return b;
  }

  /**
   * The bind group of the programs that take only numbers. This card's own, as its ring is: kept with what the cards
   * share, every canvas read the first one's numbers (no points, no outlines), and once that one was closed the card
   * turned down every frame that used it (the artboards went blank).
   */
  private uGroup(): GPUBindGroup {
    return (this.uniforms ??= this.device.createBindGroup({
      layout: this.sh.layouts.u,
      entries: [{ binding: 0, resource: { buffer: this.ring, offset: 0, size: 2 * SLOT } }],
    }));
  }
  private uniforms: GPUBindGroup | null = null;

  get papers(): PapersProgram {
    if (this.papersP) return this.papersP;
    const d = this.device;
    const sh = this.sh;
    const prog = sh.prog('papers', () => ({
      module: sh.module('papers', PAPERS_WGSL),
      vs: 'vs',
      fs: 'fs',
      buffers: [
        { arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] },
        {
          arrayStride: 32,
          stepMode: 'instance',
          attributes: [
            { format: 'float32x4', offset: 0, shaderLocation: 1 },
            { format: 'float32x4', offset: 16, shaderLocation: 2 },
          ],
        },
      ],
      layout: d.createPipelineLayout({ bindGroupLayouts: [sh.layouts.u] }),
      topology: 'triangle-strip' as const,
    }));
    const corners = d.createBuffer({ size: 32, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(corners, 0, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]));
    this.own.push(corners);
    let data: GPUBuffer | null = null;
    const u = new Float32Array(12);
    return (this.papersP = {
      draw: (boxes, count, v) => {
        data = this.grow(data, count * 32, GPUBufferUsage.VERTEX);
        d.queue.writeBuffer(data, 0, boxes, 0, count * 8);
        u.set(v.size, 0);
        u[2] = v.line;
        u.set(v.grid, 4);
        u.set(v.strong, 8);
        const at = this.slot(u);
        this.drawWith(
          prog,
          [[0, this.uGroup(), [at]]],
          [
            [0, corners],
            [1, data],
          ],
          4,
          count,
          0,
        );
      },
    });
  }

  // ---- dots and handle lines ----

  get handles(): HandlesProgram {
    if (this.handlesP) return this.handlesP;
    const d = this.device;
    const sh = this.sh;
    const layout = d.createPipelineLayout({ bindGroupLayouts: [sh.layouts.u] });
    const dots = sh.prog('dots', () => ({
      module: sh.module('dots', DOT_WGSL),
      vs: 'vs',
      fs: 'fs',
      buffers: [
        { arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] },
        {
          arrayStride: 16,
          stepMode: 'instance',
          attributes: [
            { format: 'float32x2', offset: 0, shaderLocation: 1 },
            { format: 'float32', offset: 8, shaderLocation: 2 },
            { format: 'float32', offset: 12, shaderLocation: 3 },
          ],
        },
      ],
      layout,
      topology: 'triangle-strip' as const,
    }));
    const lines = sh.prog('lines', () => ({
      module: sh.module('lines', LINE_WGSL),
      vs: 'vs',
      fs: 'fs',
      buffers: [
        { arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] },
        {
          arrayStride: 20,
          stepMode: 'instance',
          attributes: [
            { format: 'float32x2', offset: 0, shaderLocation: 1 },
            { format: 'float32x2', offset: 8, shaderLocation: 2 },
            { format: 'float32', offset: 16, shaderLocation: 3 },
          ],
        },
      ],
      layout,
      topology: 'triangle-strip' as const,
    }));
    const quad = d.createBuffer({ size: 32, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(quad, 0, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    const strip = d.createBuffer({ size: 32, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(strip, 0, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]));
    this.own.push(quad, strip);
    let dotBuf: GPUBuffer | null = null;
    let lineBuf: GPUBuffer | null = null;
    const du = new Float32Array(100);
    const lu = new Float32Array(20);
    return (this.handlesP = {
      data: (dotData, lineData) => {
        dotBuf = this.grow(dotBuf, dotData.byteLength, GPUBufferUsage.VERTEX);
        lineBuf = this.grow(lineBuf, lineData.byteLength, GPUBufferUsage.VERTEX);
        if (dotData.length) d.queue.writeBuffer(dotBuf, 0, dotData);
        if (lineData.length) d.queue.writeBuffer(lineBuf, 0, lineData);
      },
      lines: (count, v) => {
        if (!count || !lineBuf) return;
        mat3(lu, 0, v.m);
        lu.set(v.view, 12);
        lu[14] = v.dpr;
        lu.set(v.color, 16);
        const at = this.slot(lu);
        this.drawWith(
          lines,
          [[0, this.uGroup(), [at]]],
          [
            [0, strip],
            [1, lineBuf],
          ],
          4,
          count,
          0,
        );
      },
      dots: (count, v) => {
        if (!count || !dotBuf) return;
        mat3(du, 0, v.m);
        du.set(v.view, 12);
        du[14] = v.scale;
        du.set(v.fill, 16);
        du.set(v.stroke, 44);
        for (let i = 0; i < 7; i++) du[72 + i * 4] = v.sw[i];
        const at = this.slot(du);
        this.drawWith(
          dots,
          [[0, this.uGroup(), [at]]],
          [
            [0, quad],
            [1, dotBuf],
          ],
          4,
          count,
          0,
        );
      },
    });
  }

  dispose() {
    this.flush();
    this.disposed = true;
    for (const b of this.own) b.destroy();
    this.own = [];
    this.msColor?.destroy();
    this.canvasStencil?.destroy();
    this.msColor = this.canvasStencil = null;
    this.ctx.unconfigure();
  }
}
