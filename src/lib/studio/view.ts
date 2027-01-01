/**
 * The view (zoom and pan) as a store of its own, like Figma's viewport: a gesture moves it at once, the pictures
 * that follow it (the GPU layers, the canvas's containers) are told in the same frame, and React hears of it later,
 * every so often during the gesture and once it stops. So the canvas moves at the screen's rate however much UI
 * sits on it, and the rest of the UI (panels, labels, hit boxes) catches up a moment after.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type ViewState = { scale: number; pan: { x: number; y: number } };

type Tell = (v: ViewState, gesture: boolean) => void;

/** How long a gesture may go on before React hears of it, and how long after its last step React hears of it. */
export const COMMIT_EVERY_MS = 120;
export const SETTLE_MS = 90;

export class ViewStore {
  private v: ViewState;
  private subs = new Set<Tell>();
  constructor(v: ViewState) {
    this.v = v;
  }
  /** The view as of the last step, ahead of what React has drawn. */
  get(): ViewState {
    return this.v;
  }
  /**
   * Moves the view. `gesture` steps (wheel, pinch, hand drag) reach React only every so often; others at once.
   * Nothing is told when nothing changed.
   */
  set(next: Partial<ViewState>, gesture = false) {
    const v = { scale: next.scale ?? this.v.scale, pan: next.pan ?? this.v.pan };
    if (v.scale === this.v.scale && v.pan.x === this.v.pan.x && v.pan.y === this.v.pan.y) return;
    this.v = v;
    for (const s of this.subs) s(v, gesture);
  }
  /** Hears of every step, in the frame it happens. */
  subscribe(tell: Tell): () => void {
    this.subs.add(tell);
    return () => {
      this.subs.delete(tell);
    };
  }
}

/**
 * The view for a component: `live` moves at once; `scale` and `pan` are what React has, and `setScale`/`setPan`
 * move both at once (for anything that isn't a gesture: fit, the zoom menu, a frame change).
 */
export function useLiveView(initial: ViewState) {
  const live = useMemo(() => new ViewStore(initial), []);
  const [shown, setShown] = useState<ViewState>(initial);
  const timer = useRef(0);
  const since = useRef(0);
  useEffect(() => {
    const commit = () => {
      timer.current = 0;
      since.current = 0;
      setShown(live.get());
    };
    const off = live.subscribe((_v, gesture) => {
      if (!gesture) {
        if (timer.current) clearTimeout(timer.current);
        return commit();
      }
      const now = performance.now();
      if (!since.current) since.current = now;
      if (timer.current) clearTimeout(timer.current);
      // (A long gesture still shows React something every COMMIT_EVERY_MS; a short one, once it stops.)
      timer.current = window.setTimeout(commit, Math.max(0, Math.min(SETTLE_MS, since.current + COMMIT_EVERY_MS - now)));
    });
    return () => {
      off();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [live]);
  const setScale = useCallback((s: number | ((s: number) => number)) => live.set({ scale: typeof s === 'function' ? s(live.get().scale) : s }), [live]);
  const setPan = useCallback(
    (p: ViewState['pan'] | ((p: ViewState['pan']) => ViewState['pan'])) => live.set({ pan: typeof p === 'function' ? p(live.get().pan) : p }),
    [live],
  );
  return { live, scale: shown.scale, pan: shown.pan, setScale, setPan };
}
