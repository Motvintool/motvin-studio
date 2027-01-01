/**
 * A card for a canvas: WebGPU when its device is ready (see backend.ts), else WebGL 2; null when the browser has
 * neither (the editor then steps aside with a note).
 */
import { gpuDevice } from './backend';
import type { Card, CardOptions } from './card';
import { CardGl } from './webgl2/cardGl';
import { CardGpu } from './webgpu/cardGpu';

export function createCard(canvas: HTMLCanvasElement, opts: CardOptions): Card | null {
  const gpu = gpuDevice();
  if (gpu) {
    const card = CardGpu.create(canvas, gpu, opts);
    if (card) return card;
  }
  return CardGl.create(canvas, opts);
}
