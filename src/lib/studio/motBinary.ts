/**
 * Studio's own binary form of a file's data (`.mot` from version 5): what JSON would hold, written as bytes. Names
 * are written once, in a table; a drawing's tree (see mot.ts) is written node by node; numbers in attribute values
 * and in path data are written as numbers, not letters, where that gives the very same text back; anything else is
 * written as text. Decoding gives back exactly the value that was encoded. Not readable as text, and gzip then
 * makes it smaller than the text did.
 */

const MAGIC = [0x4d, 0x56, 0x42, 0x31]; // "MVB1"

/* Value kinds */
const NULL = 0;
const FALSE = 1;
const TRUE = 2;
const INT = 3;
const FLOAT = 4;
const STR = 5;
const REF = 6;
const ARR = 7;
const OBJ = 8;
const NODE = 9;
const DEC = 10; // a decimal written as text: k decimals (0–3), then the scaled whole number
const PATH = 11; // path data as a token stream
const UNDEF = 12;

/* Path tokens */
const LETTERS = 'MLHVCSQTAZmlhvcsqtaz';
const T_LETTER = 1; // + index
const T_NUM = 32; // + decimals (0–3); then the scaled number
const T_SEP = 40; // an explicit separator text (where the plain rule doesn't give the text back)
const T_END = 41;

class Writer {
  private buf = new Uint8Array(1 << 16);
  private at = 0;
  private grow(n: number) {
    if (this.at + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.at + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.at));
    this.buf = next;
  }
  byte(b: number) {
    this.grow(1);
    this.buf[this.at++] = b;
  }
  bytes(b: Uint8Array) {
    this.grow(b.length);
    this.buf.set(b, this.at);
    this.at += b.length;
  }
  /** An unsigned whole number, 7 bits a byte. */
  uint(n: number) {
    while (n >= 0x80) {
      this.byte((n % 0x80) | 0x80);
      n = Math.floor(n / 0x80);
    }
    this.byte(n);
  }
  /** A signed whole number (zigzag). */
  int(n: number) {
    this.uint(n < 0 ? -2 * n - 1 : 2 * n);
  }
  f64(n: number) {
    this.grow(8);
    new DataView(this.buf.buffer).setFloat64(this.at, n, true);
    this.at += 8;
  }
  done(): Uint8Array {
    return this.buf.slice(0, this.at);
  }
}

/** Two streams: the structure, and every path number (alike bytes side by side squeeze better than mixed ones). */
class Writer2 extends Writer {
  nums = new Writer();
  finish(): Uint8Array {
    const a = this.done();
    const b = this.nums.done();
    const w = new Writer();
    w.uint(a.length);
    w.bytes(a);
    w.bytes(b);
    return w.done();
  }
}

class Reader {
  at = 0;
  nums: Reader | null = null;
  private view: DataView;
  private text = new TextDecoder();
  constructor(private buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  byte(): number {
    if (this.at >= this.buf.length) throw new Error('This file ends too soon.');
    return this.buf[this.at++];
  }
  uint(): number {
    let n = 0;
    let scale = 1;
    for (;;) {
      const b = this.byte();
      n += (b & 0x7f) * scale;
      if (b < 0x80) return n;
      scale *= 0x80;
    }
  }
  int(): number {
    const u = this.uint();
    return u % 2 ? -(u + 1) / 2 : u / 2;
  }
  f64(): number {
    const v = this.view.getFloat64(this.at, true);
    this.at += 8;
    return v;
  }
  str(): string {
    const n = this.uint();
    const s = this.text.decode(this.buf.subarray(this.at, this.at + n));
    this.at += n;
    return s;
  }
}

const encoder = new TextEncoder();

/** `-?\d+(\.\d{1,3})?`, written back the same: decimals and the scaled whole number, or null. */
function decimalOf(s: string): [number, number] | null {
  if (s.length > 17 || !/^-?\d+(\.\d{1,3})?$/.test(s)) return null;
  const dot = s.indexOf('.');
  const k = dot < 0 ? 0 : s.length - dot - 1;
  const n = Number(s.replace('.', ''));
  if (!Number.isSafeInteger(n) || Math.abs(n) > 2 ** 43) return null;
  return decimalText(k, n) === s ? [k, n] : null;
}
function decimalText(k: number, n: number): string {
  if (!k) return String(n);
  const neg = n < 0;
  const digits = String(Math.abs(n)).padStart(k + 1, '0');
  return `${neg ? '-' : ''}${digits.slice(0, -k)}.${digits.slice(-k)}`;
}

/** Path data as tokens, or null where the tokens wouldn't read back the same. */
function pathTokens(d: string): (number | string)[] | null {
  if (d.length > 1e6) return null;
  const out: (number | string)[] = [];
  // A whole number token at a time: one with more than three decimals, or an exponent, means the text is kept as it is.
  const re = /[MLHVCSQTAZmlhvcsqtaz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?|[^MLHVCSQTAZmlhvcsqtaz\d.+-]+|./gy;
  let last: 'start' | 'letter' | 'num' = 'start';
  let pendingSep = '';
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    const t = m[0];
    const li = LETTERS.indexOf(t);
    if (t.length === 1 && li >= 0) {
      if (pendingSep) {
        out.push(T_SEP, pendingSep);
        pendingSep = '';
      }
      out.push(T_LETTER + li);
      last = 'letter';
      continue;
    }
    const numeric = /^[-+]?[\d.]/.test(t);
    const dec = numeric ? decimalOf(t) : null;
    if (numeric && !dec) return null;
    if (dec) {
      // The plain rule: a space between two numbers unless the second starts with a minus; nothing after a letter.
      const plain = last === 'num' && dec[1] >= 0 && !t.startsWith('-') ? ' ' : '';
      if (pendingSep !== plain) {
        out.push(T_SEP, pendingSep);
      }
      pendingSep = '';
      out.push(T_NUM + dec[0], dec[1]);
      last = 'num';
      continue;
    }
    if (/^[\s,]+$/.test(t)) {
      pendingSep += t;
      continue;
    }
    return null; // anything else (a number form like ".5" or "1e3"): the text is written as it is
  }
  if (pendingSep) out.push(T_SEP, pendingSep);
  return out;
}
const SCALE = [1000, 100, 10, 1];
/**
 * Numbers go as the difference from the number two back (the same axis of the point before, mostly), in thousandths:
 * small, and alike from one point to the next, so they take a byte or two and squeeze well.
 */
function writePath(w: Writer2, tokens: (number | string)[]) {
  const prev = [0, 0];
  let k = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === T_SEP) {
      w.byte(T_SEP);
      const s = encoder.encode(tokens[++i] as string);
      w.uint(s.length);
      w.bytes(s);
    } else if ((t as number) >= T_NUM) {
      w.byte(t as number);
      const n = (tokens[++i] as number) * SCALE[(t as number) - T_NUM];
      w.nums.int(n - prev[k]);
      prev[k] = n;
      k ^= 1;
    } else w.byte(t as number);
  }
  w.byte(T_END);
}
function readPath(r: Reader): string {
  let out = '';
  let last: 'start' | 'letter' | 'num' = 'start';
  let sep: string | null = null;
  const prev = [0, 0];
  let k = 0;
  for (;;) {
    const t = r.byte();
    if (t === T_END) return out + (sep ?? '');
    if (t === T_SEP) {
      sep = r.str();
      continue;
    }
    if (t >= T_NUM) {
      const scaled = prev[k] + (r.nums ?? r).int();
      prev[k] = scaled;
      k ^= 1;
      const n = scaled / SCALE[t - T_NUM];
      const plain = last === 'num' && n >= 0 ? ' ' : '';
      out += (sep ?? plain) + decimalText(t - T_NUM, n);
      last = 'num';
    } else {
      out += (sep ?? '') + LETTERS[t - T_LETTER];
      last = 'letter';
    }
    sep = null;
  }
}

type Tree = [string, unknown[], unknown[], number, object?];
const isTree = (v: unknown): v is Tree =>
  Array.isArray(v) &&
  (v.length === 4 || v.length === 5) &&
  typeof v[0] === 'string' &&
  Array.isArray(v[1]) &&
  Array.isArray(v[2]) &&
  typeof v[3] === 'number' &&
  (v.length === 4 || (typeof v[4] === 'object' && v[4] !== null)) &&
  (v[1] as unknown[]).every(
    (a) => Array.isArray(a) && typeof a[0] === 'string' && typeof a[1] === 'string' && (a.length === 2 || (a.length === 3 && Array.isArray(a[2]))),
  );

/** The value as bytes. */
export function encodeValue(value: unknown): Uint8Array {
  // Names (object keys, tags, attribute names) and short repeated strings go in a table, written once.
  const seen = new Map<string, number>();
  const note = (s: string) => {
    if (s.length <= 48) seen.set(s, (seen.get(s) ?? 0) + 1);
  };
  const scan = (v: unknown) => {
    if (typeof v === 'string') note(v);
    else if (isTree(v)) {
      note(v[0]);
      for (const a of v[1] as [string, string][]) {
        note(a[0]);
        if (a[0] !== 'd') note(a[1]);
      }
      for (const c of v[2]) scan(c);
    } else if (Array.isArray(v)) for (const x of v) scan(x);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (note(k), scan(x));
  };
  scan(value);
  const table = [...seen].filter(([s, n]) => n > 1 || s.length <= 24).map(([s]) => s);
  const index = new Map(table.map((s, i) => [s, i]));
  const w = new Writer2();
  for (const b of MAGIC) w.byte(b);
  w.uint(table.length);
  for (const s of table) {
    const b = encoder.encode(s);
    w.uint(b.length);
    w.bytes(b);
  }
  const str = (s: string) => {
    const i = index.get(s);
    if (i !== undefined) {
      w.byte(REF);
      w.uint(i);
      return;
    }
    const dec = decimalOf(s);
    if (dec) {
      w.byte(DEC);
      w.byte(dec[0]);
      w.int(dec[1]);
      return;
    }
    const b = encoder.encode(s);
    w.byte(STR);
    w.uint(b.length);
    w.bytes(b);
  };
  const write = (v: unknown): void => {
    if (v === null) return w.byte(NULL);
    if (v === undefined) return w.byte(UNDEF);
    if (v === false) return w.byte(FALSE);
    if (v === true) return w.byte(TRUE);
    if (typeof v === 'number') {
      if (Number.isSafeInteger(v) && !Object.is(v, -0)) {
        w.byte(INT);
        return w.int(v);
      }
      w.byte(FLOAT);
      return w.f64(v);
    }
    if (typeof v === 'string') return str(v);
    if (isTree(v)) {
      w.byte(NODE);
      str(v[0]);
      const attrs = v[1] as [string, string, [string, string]?][];
      w.uint(attrs.length);
      for (const a of attrs) {
        str(a[0]);
        const tokens = a[0] === 'd' ? pathTokens(a[1]) : null;
        if (tokens) {
          w.byte(PATH);
          writePath(w, tokens);
        } else str(a[1]);
        if (a[2]) {
          w.byte(1);
          str(a[2][0]);
          str(a[2][1]);
        } else w.byte(0);
      }
      w.uint(v[3]);
      write(v[4] ?? null);
      w.uint(v[2].length);
      for (const c of v[2]) write(c);
      return;
    }
    if (Array.isArray(v)) {
      w.byte(ARR);
      w.uint(v.length);
      for (const x of v) write(x);
      return;
    }
    if (typeof v === 'object') {
      const entries = Object.entries(v).filter(([, x]) => x !== undefined);
      w.byte(OBJ);
      w.uint(entries.length);
      for (const [k, x] of entries) {
        str(k);
        write(x);
      }
      return;
    }
    throw new Error(`Can't write a ${typeof v}`);
  };
  write(value);
  return w.finish();
}

/** Whether these bytes are Studio's binary form. */
export const isBinary = (bytes: Uint8Array) => bytes.length >= 4 && MAGIC.every((b, i) => bytes[i] === b);
/** Whether a whole encoded value starts here (its length, then the magic). */
export function looksBinary(bytes: Uint8Array): boolean {
  try {
    const r = new Reader(bytes.subarray(0, 12));
    r.uint();
    return isBinary(bytes.subarray(r.at, r.at + 4));
  } catch {
    return false;
  }
}

/** The value the bytes hold. */
export function decodeValue(bytes: Uint8Array): unknown {
  const whole = new Reader(bytes);
  const mainLength = whole.uint();
  const r = new Reader(bytes.subarray(whole.at, whole.at + mainLength));
  r.nums = new Reader(bytes.subarray(whole.at + mainLength));
  if (!isBinary(bytes.subarray(whole.at))) throw new Error('This is not a Motvin Studio file.');
  r.at = 4;
  const table: string[] = [];
  const count = r.uint();
  for (let i = 0; i < count; i++) table.push(r.str());
  const str = (): string => {
    const t = r.byte();
    if (t === REF) return table[r.uint()];
    if (t === STR) return r.str();
    if (t === DEC) {
      const k = r.byte();
      return decimalText(k, r.int());
    }
    if (t === PATH) return readPath(r);
    throw new Error('This file is damaged.');
  };
  const read = (): unknown => {
    const t = r.byte();
    switch (t) {
      case NULL:
        return null;
      case UNDEF:
        return undefined;
      case FALSE:
        return false;
      case TRUE:
        return true;
      case INT:
        return r.int();
      case FLOAT:
        return r.f64();
      case REF:
        return table[r.uint()];
      case STR:
        return r.str();
      case DEC: {
        const k = r.byte();
        return decimalText(k, r.int());
      }
      case PATH:
        return readPath(r);
      case ARR: {
        const n = r.uint();
        const out: unknown[] = new Array(n);
        for (let i = 0; i < n; i++) out[i] = read();
        return out;
      }
      case OBJ: {
        const n = r.uint();
        const out: Record<string, unknown> = {};
        for (let i = 0; i < n; i++) {
          const k = str();
          out[k] = read();
        }
        return out;
      }
      case NODE: {
        const tag = str();
        const na = r.uint();
        const attrs: unknown[] = [];
        for (let i = 0; i < na; i++) {
          const name = str();
          const value = str();
          attrs.push(r.byte() ? [name, value, [str(), str()]] : [name, value]);
        }
        const flags = r.uint();
        const lay = read();
        const nc = r.uint();
        const kids: unknown[] = new Array(nc);
        for (let i = 0; i < nc; i++) kids[i] = read();
        return lay === null ? [tag, attrs, kids, flags] : [tag, attrs, kids, flags, lay];
      }
      default:
        throw new Error('This file is damaged.');
    }
  };
  return read();
}
