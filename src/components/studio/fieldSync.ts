import { useEffect, useRef } from 'react';

/**
 * An uncontrolled field that shows `shown`, kept in step without remounting it: the field keeps the focus while ↑/↓
 * step the value (like Figma's), and keeps what's being typed when the value changes elsewhere meanwhile. Set
 * `stepped` before a change made from the keyboard: the new value then shows, picked, in the focused field.
 */
export function useShownValue(shown: string) {
  const el = useRef<HTMLInputElement>(null);
  const steppedRef = useRef(false);
  const was = useRef(shown);
  useEffect(() => {
    const i = el.current;
    if (!i) return;
    const focused = document.activeElement === i;
    // (Nothing typed in it since the last value: an undo shows in it too.)
    if (!focused || steppedRef.current || i.value === was.current) {
      i.value = shown;
      if (focused) i.select();
    }
    was.current = shown;
    steppedRef.current = false;
  }, [shown]);
  return { el, steppedRef };
}
