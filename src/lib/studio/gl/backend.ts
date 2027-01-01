/**
 * Which card backend draws: WebGPU when the browser has it (asked for once, early, so it's ready by the time the
 * editor opens), else WebGL 2. If the WebGPU device is lost mid-session, every canvas is told (GPU_LOST on window)
 * and starts again on WebGL 2. `?gpu=webgl2` (or localStorage `mvs-gpu`) forces a backend, for comparing the two.
 */
import type { Backend } from './card';

/** The event on `window` when the WebGPU device is lost: canvases start again on WebGL 2. */
export const GPU_LOST = 'mvs-gpu-lost';

export type GpuDevice = { device: GPUDevice; format: GPUTextureFormat; storage: boolean; adapter: string };

let asked: Promise<GpuDevice | null> | null = null;
let ready: GpuDevice | null = null;
let lost = false;

/** The backend forced by the page's URL or localStorage, if any. */
export function preferred(): Backend | null {
  if (typeof location === 'undefined') return null;
  const q = new URLSearchParams(location.search).get('gpu');
  let v: string | null = q;
  try {
    if (q) localStorage.setItem('mvs-gpu', q);
    else v = localStorage.getItem('mvs-gpu');
  } catch {
    /* no storage */
  }
  return v === 'webgl2' || v === 'webgpu' ? v : null;
}

/** Asks the browser for a WebGPU device (once); resolves to null where there's none or WebGL 2 is forced. */
export function warmGpu(): Promise<GpuDevice | null> {
  if (asked) return asked;
  asked = (async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.gpu || preferred() === 'webgl2') return null;
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      // bgra8unorm can be written by a compute shader only with this; without it everything is rgba8unorm.
      const storage = adapter.features.has('bgra8unorm-storage');
      const device = await adapter.requestDevice({ requiredFeatures: storage ? ['bgra8unorm-storage'] : [] });
      const preferredFormat = navigator.gpu.getPreferredCanvasFormat();
      const format: GPUTextureFormat = preferredFormat === 'bgra8unorm' && !storage ? 'rgba8unorm' : preferredFormat;
      device.label = 'motvin studio';
      device.onuncapturederror = (e) => console.warn('[motvin gpu]', e.error.message);
      void device.lost.then((info) => {
        if (info.reason === 'destroyed') return;
        console.warn('[motvin gpu] device lost:', info.message);
        gpuLost();
      });
      ready = { device, format, storage, adapter: `${adapter.info?.vendor ?? ''} ${adapter.info?.architecture ?? ''}`.trim() };
      return ready;
    } catch (e) {
      console.warn('[motvin gpu] not available:', e);
      return null;
    }
  })();
  return asked;
}

/** The WebGPU device, when it's ready and still there. */
export function gpuDevice(): GpuDevice | null {
  if (lost || !ready) return null;
  return ready;
}

/** Marks the WebGPU device lost: from now on the canvases draw with WebGL 2. */
export function gpuLost() {
  if (lost) return;
  lost = true;
  ready = null;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(GPU_LOST));
}

let webgl2: boolean | null = null;
/** Whether the browser can draw with WebGL 2 (asked once; the context is given back at once). */
export function hasWebgl2(): boolean {
  if (webgl2 === null) {
    if (typeof document === 'undefined') return false;
    const gl = document.createElement('canvas').getContext('webgl2');
    webgl2 = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return webgl2;
}

/** Whether the browser has a card to draw with at all (either backend). */
export function hasCard(): boolean {
  return hasWebgl2() || (!lost && typeof navigator !== 'undefined' && !!navigator.gpu && preferred() !== 'webgl2');
}

/** The backend a new canvas would draw with now. */
export function backendName(): Backend | 'none' {
  if (gpuDevice()) return 'webgpu';
  return hasWebgl2() ? 'webgl2' : 'none';
}

/** After a canvas lost its card: whether another backend can take over (WebGPU gone → WebGL 2 is there). */
export function canFallBack(from: Backend): boolean {
  if (from === 'webgpu') {
    gpuLost();
    return hasWebgl2();
  }
  return false;
}

/** For tests: forgets the device, as if the page were fresh. */
export function resetGpuForTests() {
  asked = null;
  ready = null;
  lost = false;
  webgl2 = null;
}
