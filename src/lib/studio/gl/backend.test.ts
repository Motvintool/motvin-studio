import { afterEach, describe, expect, it, vi } from 'vitest';
import { backendName, canFallBack, GPU_LOST, gpuDevice, gpuLost, hasCard, hasWebgl2, preferred, resetGpuForTests, warmGpu } from './backend';
import { artWgsl, blurWgsl, FX_WGSL } from './webgpu/wgsl';
import { FX, KIND } from './card';

afterEach(() => {
  resetGpuForTests();
  vi.unstubAllGlobals();
});

describe('backend', () => {
  it('has no card in Node: neither WebGPU nor WebGL 2', async () => {
    expect(await warmGpu()).toBeNull();
    expect(gpuDevice()).toBeNull();
    expect(hasWebgl2()).toBe(false);
    expect(hasCard()).toBe(false);
    expect(backendName()).toBe('none');
    expect(preferred()).toBeNull();
  });

  it('losing the device tells the window once, and WebGPU can only fall back where WebGL 2 is', () => {
    const told = vi.fn();
    vi.stubGlobal('window', { dispatchEvent: told });
    gpuLost();
    gpuLost();
    expect(told).toHaveBeenCalledTimes(1);
    expect((told.mock.calls[0][0] as Event).type).toBe(GPU_LOST);
    expect(canFallBack('webgpu')).toBe(false);
    expect(canFallBack('webgl2')).toBe(false);
  });

  it('reads the forced backend from the page', () => {
    vi.stubGlobal('location', { search: '?gpu=webgl2' });
    vi.stubGlobal('localStorage', { setItem: vi.fn(), getItem: () => null });
    expect(preferred()).toBe('webgl2');
    vi.stubGlobal('location', { search: '?gpu=nonsense' });
    expect(preferred()).toBeNull();
  });
});

describe('wgsl', () => {
  it('carries the shared paint kinds and effect modes', () => {
    const art = artWgsl(true, true);
    expect(art).toContain(`k < ${KIND.color}.5`);
    expect(art).toContain('@location(3) paint');
    expect(art).toContain('@location(2) glide');
    const guest = artWgsl(false, false);
    expect(guest).not.toContain('@location(2)');
    expect(guest).not.toContain('@location(3)');
    for (const n of Object.values(FX)) if (n !== FX.inner) expect(FX_WGSL).toContain(`u.mode == ${n})`);
    expect(blurWgsl('rgba8unorm')).toContain('texture_storage_2d<rgba8unorm, write>');
  });
});
