/**
 * A fact about an artboard, worked out once per artboard object. Artboards are never changed in place (a changed one is
 * a new object), so the answer for an object holds as long as the object does, and a 300 MB file's other artboards
 * aren't read through again at every edit of one of them.
 */
export function perFrame<F extends object, T>(fn: (f: F) => T): (f: F) => T {
  const known = new WeakMap<F, T>();
  return (f) => {
    let v = known.get(f);
    if (v === undefined) {
      v = fn(f);
      known.set(f, v);
    }
    return v;
  };
}
