import { useCallback, useState } from 'react';
import { canFallBack, GPU_LOST } from '@/lib/studio/gl/backend';
import type { Backend } from '@/lib/studio/gl/card';

/**
 * A card layer's life: `life` keys its canvas, so a new one is made when the card is lost and another backend can
 * take over (WebGPU gone → WebGL 2). `watch(canvas, backend)` listens for the loss and gives back the undo. When
 * nothing can take over, `onLost` is called, as before.
 */
export function useCardLife(onLost: () => void) {
  const [life, setLife] = useState(0);
  const watch = useCallback(
    (canvas: HTMLCanvasElement, backend: Backend, delay = 0) => {
      let done = false;
      const lost = (e: Event) => {
        e.preventDefault();
        if (done) return;
        done = true;
        if (canFallBack(backend)) setTimeout(() => setLife((n) => n + 1), delay);
        else onLost();
      };
      canvas.addEventListener('webglcontextlost', lost);
      window.addEventListener(GPU_LOST, lost);
      return () => {
        canvas.removeEventListener('webglcontextlost', lost);
        window.removeEventListener(GPU_LOST, lost);
      };
    },
    [onLost],
  );
  return { life, watch };
}
