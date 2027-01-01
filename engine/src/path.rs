//! Moving SVG path data: `d` in, `d` out with every point shifted. A port of `parsePath` + `mapPath` + `serializePath`
//! of `pathData.ts` for a plain move (mode `keep`); the TypeScript is the reference, and the tests compare the two
//! letter for letter, so the number reading, the arithmetic (to absolute, shift, back to relative) and the number
//! writing (`fmt`: three decimals, shortest form, never "-0") all follow it.
use std::cell::RefCell;

thread_local! {
    static TXT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static TXT_LENS: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn txt_ptr() -> *const u8 {
    TXT.with(|o| o.borrow().as_ptr())
}
#[no_mangle]
pub extern "C" fn txt_len() -> usize {
    TXT.with(|o| o.borrow().len())
}
#[no_mangle]
pub extern "C" fn txt_lens_ptr() -> *const u32 {
    TXT_LENS.with(|o| o.borrow().as_ptr())
}

/// Moves `n` path strings, laid end to end in `bytes` (`lens[i]` bytes each), by dx, dy. The results lie end to end in
/// the txt buffer, their lengths in txt_lens. Gives `n`, or -1 for text that isn't ASCII (the caller does it itself).
///
/// # Safety
/// `bytes` holds the sum of `lens` bytes; `lens` holds `n` lengths.
#[no_mangle]
pub unsafe extern "C" fn move_paths(bytes: *const u8, lens: *const u32, n: usize, dx: f64, dy: f64) -> i32 {
    let lens = std::slice::from_raw_parts(lens, n);
    let total: usize = lens.iter().map(|&l| l as usize).sum();
    let all = std::slice::from_raw_parts(bytes, total);
    if !all.is_ascii() {
        return -1;
    }
    TXT.with(|t| {
        TXT_LENS.with(|tl| {
            let mut out = t.borrow_mut();
            let mut out_lens = tl.borrow_mut();
            out.clear();
            out_lens.clear();
            let mut at = 0;
            for &l in lens {
                let d = &all[at..at + l as usize];
                at += l as usize;
                let before = out.len();
                write_moved(d, dx, dy, &mut out);
                out_lens.push((out.len() - before) as u32);
            }
        })
    });
    n as i32
}

#[derive(Clone, Copy, PartialEq)]
enum Cmd {
    M,
    L,
    C,
    S,
    Q,
    T,
    A,
    Z,
}

struct Seg {
    cmd: Cmd,
    rel: bool,
    /// For L segments written as H (1) or V (2).
    hv: u8,
    end: [f64; 2],
    c1: [f64; 2],
    c2: [f64; 2],
    arc: [f64; 5],
}

fn is_space(b: u8) -> bool {
    b == b' ' || b == b',' || b == b'\t' || b == b'\n' || b == b'\r' || b == 0x0b || b == 0x0c
}

/// The number at `i` as `parseFloat` reads the regex `[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?`.
fn number(d: &[u8], i: &mut usize) -> Option<f64> {
    let s = *i;
    let mut k = s;
    if k < d.len() && (d[k] == b'+' || d[k] == b'-') {
        k += 1;
    }
    let int_start = k;
    while k < d.len() && d[k].is_ascii_digit() {
        k += 1;
    }
    let ints = k - int_start;
    let mut ok = ints > 0;
    if k < d.len() && d[k] == b'.' {
        let mut j = k + 1;
        while j < d.len() && d[j].is_ascii_digit() {
            j += 1;
        }
        if j > k + 1 {
            k = j;
            ok = true;
        } else if ints > 0 {
            k += 1; // "5."
        }
    }
    if !ok {
        return None;
    }
    if k < d.len() && (d[k] == b'e' || d[k] == b'E') {
        let mut j = k + 1;
        if j < d.len() && (d[j] == b'+' || d[j] == b'-') {
            j += 1;
        }
        let digits = j;
        while j < d.len() && d[j].is_ascii_digit() {
            j += 1;
        }
        if j > digits {
            k = j;
        }
    }
    let text = std::str::from_utf8(&d[s..k]).ok()?;
    let v: f64 = text.parse().ok()?;
    *i = k;
    Some(v)
}

fn read(d: &[u8], dx: f64, dy: f64) -> Vec<Seg> {
    let mut segs = Vec::new();
    let mut i = 0;
    let mut cur = [0.0, 0.0];
    let mut start = [0.0, 0.0];
    let mut letter = 0u8;
    let skip = |i: &mut usize| {
        while *i < d.len() && is_space(d[*i]) {
            *i += 1;
        }
    };
    loop {
        skip(&mut i);
        if i >= d.len() {
            break;
        }
        if b"MmLlHhVvCcSsQqTtAaZz".contains(&d[i]) {
            letter = d[i];
            i += 1;
        } else if letter == 0 || letter == b'Z' || letter == b'z' {
            break;
        } else if letter == b'M' {
            letter = b'L';
        } else if letter == b'm' {
            letter = b'l';
        }
        let upper = letter.to_ascii_uppercase();
        let rel = letter != upper;
        if upper == b'Z' {
            segs.push(Seg { cmd: Cmd::Z, rel, hv: 0, end: start, c1: [0.0; 2], c2: [0.0; 2], arc: [0.0; 5] });
            cur = start;
            continue;
        }
        let count = match upper {
            b'M' | b'L' | b'T' => 2,
            b'H' | b'V' => 1,
            b'C' => 6,
            b'S' | b'Q' => 4,
            b'A' => 7,
            _ => 0,
        };
        let mut args = [0.0f64; 7];
        for (k, slot) in args.iter_mut().enumerate().take(count) {
            skip(&mut i);
            let v = if upper == b'A' && (k == 3 || k == 4) {
                match d.get(i) {
                    Some(b'0') => {
                        i += 1;
                        Some(0.0)
                    }
                    Some(b'1') => {
                        i += 1;
                        Some(1.0)
                    }
                    _ => None,
                }
            } else {
                number(d, &mut i)
            };
            match v {
                Some(v) => *slot = v,
                None => return segs,
            }
        }
        let (ox, oy) = if rel { (cur[0], cur[1]) } else { (0.0, 0.0) };
        let mut seg = Seg { cmd: Cmd::L, rel, hv: 0, end: [0.0; 2], c1: [0.0; 2], c2: [0.0; 2], arc: [0.0; 5] };
        match upper {
            b'M' => {
                seg.cmd = Cmd::M;
                seg.end = [args[0] + ox, args[1] + oy];
                start = seg.end;
            }
            b'L' => seg.end = [args[0] + ox, args[1] + oy],
            b'H' => {
                seg.hv = 1;
                seg.end = [args[0] + ox, cur[1]];
            }
            b'V' => {
                seg.hv = 2;
                seg.end = [cur[0], args[0] + oy];
            }
            b'C' => {
                seg.cmd = Cmd::C;
                seg.c1 = [args[0] + ox, args[1] + oy];
                seg.c2 = [args[2] + ox, args[3] + oy];
                seg.end = [args[4] + ox, args[5] + oy];
            }
            b'S' => {
                seg.cmd = Cmd::S;
                seg.c2 = [args[0] + ox, args[1] + oy];
                seg.end = [args[2] + ox, args[3] + oy];
            }
            b'Q' => {
                seg.cmd = Cmd::Q;
                seg.c1 = [args[0] + ox, args[1] + oy];
                seg.end = [args[2] + ox, args[3] + oy];
            }
            b'T' => {
                seg.cmd = Cmd::T;
                seg.end = [args[0] + ox, args[1] + oy];
            }
            b'A' => {
                seg.cmd = Cmd::A;
                seg.arc = [args[0], args[1], args[2], args[3], args[4]];
                seg.end = [args[5] + ox, args[6] + oy];
            }
            _ => {}
        }
        cur = seg.end;
        // mapPath: every point shifted (the start too, so Z lands where the TypeScript's does).
        seg.end = [seg.end[0] + dx, seg.end[1] + dy];
        seg.c1 = [seg.c1[0] + dx, seg.c1[1] + dy];
        seg.c2 = [seg.c2[0] + dx, seg.c2[1] + dy];
        segs.push(seg);
    }
    segs
}

/// `String(r)` of JavaScript for the numbers `fmt` makes: shortest round trip, plain decimal, never "-0".
fn js_number(r: f64, out: &mut String) {
    if r == 0.0 {
        out.push('0');
        return;
    }
    let a = r.abs();
    if (1e-6..1e21).contains(&a) {
        use std::fmt::Write;
        let _ = write!(out, "{}", r);
    } else {
        // Out of JavaScript's plain range: exponent form, as String gives ("1e-7", "1e+21").
        let s = format!("{:e}", r);
        let (m, e) = s.split_once('e').unwrap_or((&s, "0"));
        out.push_str(m);
        out.push('e');
        if !e.starts_with('-') {
            out.push('+');
        }
        out.push_str(e);
    }
}

/// `fmt(n, 3)` of pathData.ts.
fn fmt(n: f64, out: &mut String) {
    if n.is_finite() {
        let k = n * 1000.0;
        if k.fract() == 0.0 && k.abs() < 1e15 {
            js_number(k / 1000.0, out);
            return;
        }
    }
    // Number(n.toFixed(3)): exact decimal rounding, a tie going up (away from zero); NaN and the infinite read as NaN.
    if !n.is_finite() {
        out.push_str("NaN");
        return;
    }
    let a = n.abs();
    let k = a * 1000.0;
    // A true tie: the product is exact and ends in .5; toFixed picks the larger digit, Rust's {:.3} the even one.
    let r = if k.fract() == 0.5 && a.mul_add(1000.0, -k) == 0.0 {
        k.ceil() / 1000.0
    } else {
        format!("{:.3}", a).parse::<f64>().unwrap_or(a)
    };
    js_number(if n < 0.0 { -r } else { r }, out);
}

fn write_moved(d: &[u8], dx: f64, dy: f64, out: &mut Vec<u8>) {
    let segs = read(d, dx, dy);
    let mut s = String::with_capacity(d.len() + 16);
    let mut cur = [0.0f64, 0.0];
    let mut start = [0.0f64, 0.0];
    let mut prev = 0u8;
    let mut nums: Vec<String> = Vec::with_capacity(7);
    let mut body = String::new();
    for seg in &segs {
        if seg.cmd == Cmd::Z {
            let letter = if seg.rel { b'z' } else { b'Z' };
            s.push(letter as char);
            prev = letter;
            cur = start;
            continue;
        }
        let (ox, oy) = if seg.rel { (cur[0], cur[1]) } else { (0.0, 0.0) };
        nums.clear();
        let p = |pt: [f64; 2], nums: &mut Vec<String>| {
            let mut a = String::new();
            fmt(pt[0] - ox, &mut a);
            let mut b = String::new();
            fmt(pt[1] - oy, &mut b);
            nums.push(a);
            nums.push(b);
        };
        let mut letter = match seg.cmd {
            Cmd::M => b'M',
            Cmd::L => b'L',
            Cmd::C => b'C',
            Cmd::S => b'S',
            Cmd::Q => b'Q',
            Cmd::T => b'T',
            Cmd::A => b'A',
            Cmd::Z => b'Z',
        };
        match seg.cmd {
            Cmd::M | Cmd::T => p(seg.end, &mut nums),
            Cmd::L => {
                if seg.hv != 0 {
                    let same = |a: f64, b: f64| {
                        let mut x = String::new();
                        let mut y = String::new();
                        fmt(a, &mut x);
                        fmt(b, &mut y);
                        x == y
                    };
                    let same_y = same(seg.end[1], cur[1]);
                    let same_x = same(seg.end[0], cur[0]);
                    let allow_h = seg.hv == 1 && same_y;
                    let allow_v = seg.hv == 2 && same_x;
                    if allow_h {
                        letter = b'H';
                        let mut a = String::new();
                        fmt(seg.end[0] - ox, &mut a);
                        nums.push(a);
                    } else if allow_v {
                        letter = b'V';
                        let mut a = String::new();
                        fmt(seg.end[1] - oy, &mut a);
                        nums.push(a);
                    } else {
                        p(seg.end, &mut nums);
                    }
                } else {
                    p(seg.end, &mut nums);
                }
            }
            Cmd::C => {
                p(seg.c1, &mut nums);
                p(seg.c2, &mut nums);
                p(seg.end, &mut nums);
            }
            Cmd::S => {
                p(seg.c2, &mut nums);
                p(seg.end, &mut nums);
            }
            Cmd::Q => {
                p(seg.c1, &mut nums);
                p(seg.end, &mut nums);
            }
            Cmd::A => {
                for v in &seg.arc[..3] {
                    let mut a = String::new();
                    fmt(*v, &mut a);
                    nums.push(a);
                }
                nums.push(if seg.arc[3] != 0.0 { "1".into() } else { "0".into() });
                nums.push(if seg.arc[4] != 0.0 { "1".into() } else { "0".into() });
                p(seg.end, &mut nums);
            }
            Cmd::Z => {}
        }
        if seg.rel {
            letter = letter.to_ascii_lowercase();
        }
        // emit
        body.clear();
        for v in &nums {
            if body.is_empty() {
                body.push_str(v);
            } else if v.starts_with('-') {
                body.push_str(v);
            } else {
                body.push(' ');
                body.push_str(v);
            }
        }
        let implicit = !nums.is_empty()
            && ((letter == prev && letter != b'M' && letter != b'm') || (prev == b'M' && letter == b'L') || (prev == b'm' && letter == b'l'));
        if implicit {
            if !body.starts_with('-') {
                s.push(' ');
            }
            s.push_str(&body);
        } else {
            s.push(letter as char);
            s.push_str(&body);
        }
        prev = letter;
        cur = seg.end;
        if seg.cmd == Cmd::M {
            start = seg.end;
        }
    }
    out.extend_from_slice(s.as_bytes());
}
