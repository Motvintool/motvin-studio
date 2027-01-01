//! Shapes as triangles for the graphics card: the fill of a polygon with holes (ear clipping, holes bridged to the
//! outline), and a stroke widened with SVG's joins and caps. A port of `tessellate.ts`; the TypeScript is the
//! reference, so every rule here matches it, down to its tolerances.
#![allow(clippy::many_single_char_names, clippy::too_many_arguments)]
mod path;
use std::cell::RefCell;

type P = [f64; 2];

thread_local! {
    static OUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static ANC: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

/// Room for `n` bytes the caller fills (points, ring lengths); given back with `free`.
#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(n.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `p` came from `alloc(n)` with the same `n`, and is used no more.
#[no_mangle]
pub unsafe extern "C" fn free(p: *mut u8, n: usize) {
    drop(Vec::from_raw_parts(p, 0, n.max(1)));
}

#[no_mangle]
pub extern "C" fn out_ptr() -> *const f64 {
    OUT.with(|o| o.borrow().as_ptr())
}
#[no_mangle]
pub extern "C" fn out_len() -> usize {
    OUT.with(|o| o.borrow().len())
}
#[no_mangle]
pub extern "C" fn anc_ptr() -> *const f64 {
    ANC.with(|o| o.borrow().as_ptr())
}
#[no_mangle]
pub extern "C" fn anc_len() -> usize {
    ANC.with(|o| o.borrow().len())
}

/// The rings as slices of the flat point list: `lens[i]` points each, in order.
unsafe fn rings<'a>(pts: *const f64, lens: *const u32, n_rings: usize) -> Vec<&'a [P]> {
    let lens = std::slice::from_raw_parts(lens, n_rings);
    let total: usize = lens.iter().map(|&n| n as usize).sum();
    let all = std::slice::from_raw_parts(pts as *const P, total);
    let mut out = Vec::with_capacity(n_rings);
    let mut at = 0;
    for &n in lens {
        out.push(&all[at..at + n as usize]);
        at += n as usize;
    }
    out
}

/// The fill of the contours (`rule` 0 nonzero, 1 evenodd) as triangles in the out buffer: how many numbers, or -1
/// when the outline is too tangled to cut cleanly (the caller draws that shape another way).
///
/// # Safety
/// `pts` holds the sum of `lens` points (x, y pairs); `lens` holds `n_rings` counts.
#[no_mangle]
pub unsafe extern "C" fn fill(pts: *const f64, lens: *const u32, n_rings: usize, rule: u32) -> i32 {
    let rings = rings(pts, lens, n_rings);
    OUT.with(|o| {
        let mut out = o.borrow_mut();
        out.clear();
        match fill_triangles(&rings, rule == 1, &mut out) {
            Some(()) => out.len() as i32,
            None => -1,
        }
    })
}

/// The contours' stroke as triangles in the out buffer (`closed[i]` 1 when ring i closes; `join` 0 miter, 1 round,
/// 2 bevel; `cap` 0 butt, 1 round, 2 square); with `anchors` 1, each point's place on the line's middle in the anchor
/// buffer. Gives how many numbers the out buffer holds.
///
/// # Safety
/// As `fill`; `closed` holds `n_rings` flags.
#[no_mangle]
pub unsafe extern "C" fn stroke(
    pts: *const f64,
    lens: *const u32,
    closed: *const u8,
    n_rings: usize,
    width: f64,
    join: u32,
    cap: u32,
    miter_limit: f64,
    tol: f64,
    anchors: u32,
) -> i32 {
    let rings = rings(pts, lens, n_rings);
    let closed = std::slice::from_raw_parts(closed, n_rings);
    OUT.with(|o| {
        ANC.with(|a| {
            let mut out = o.borrow_mut();
            let mut anc = a.borrow_mut();
            out.clear();
            anc.clear();
            let style = Stroke { hw: width / 2.0, join, cap, miter_limit };
            for (i, r) in rings.iter().enumerate() {
                stroke_one(r, closed[i] != 0, &style, tol, &mut out, if anchors != 0 { Some(&mut anc) } else { None });
            }
            out.len() as i32
        })
    })
}

/* ------------------------------------------------------------------ fill */

/// Twice the signed area (positive when the points turn clockwise on screen, y pointing down).
fn area2(pts: &[P]) -> f64 {
    let mut a = 0.0;
    let mut j = pts.len().wrapping_sub(1);
    for i in 0..pts.len() {
        a += (pts[j][0] - pts[i][0]) * (pts[j][1] + pts[i][1]);
        j = i;
    }
    a
}

fn inside(p: P, pts: &[P]) -> bool {
    let mut hit = false;
    let mut j = pts.len().wrapping_sub(1);
    for i in 0..pts.len() {
        let [xi, yi] = pts[i];
        let [xj, yj] = pts[j];
        if (yi > p[1]) != (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi {
            hit = !hit;
        }
        j = i;
    }
    hit
}

#[inline]
fn cross(a: P, b: P, c: P) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/// Drops repeated and in-line points (they'd make zero-size triangles and stall the cutting).
fn clean(pts: &[P]) -> Vec<P> {
    let n = pts.len();
    let mut out: Vec<P> = (0..n)
        .filter(|&i| {
            let q = pts[(i + n - 1) % n];
            let p = pts[i];
            (p[0] - q[0]).abs() > 1e-9 || (p[1] - q[1]).abs() > 1e-9
        })
        .map(|i| pts[i])
        .collect();
    let mut changed = true;
    while changed && out.len() > 3 {
        changed = false;
        let m = out.len();
        let mut next = Vec::with_capacity(m);
        for i in 0..m {
            let a = out[(i + m - 1) % m];
            let c = out[(i + 1) % m];
            let mut scale = ((c[0] - a[0]).powi(2) + (c[1] - a[1]).powi(2)).sqrt();
            if scale == 0.0 {
                scale = 1.0;
            }
            if cross(a, out[i], c).abs() / scale < 1e-9 * scale.max(1.0) {
                changed = true;
            } else {
                next.push(out[i]);
            }
        }
        out = next;
    }
    out
}

/// Ear clipping of a polygon with holes (bridged to the outline first); false if too tangled.
fn triangulate(outer: &[P], holes: &[&[P]], out: &mut Vec<f64>) -> bool {
    let mut poly = clean(outer);
    if poly.len() < 3 {
        return true;
    }
    if area2(&poly) < 0.0 {
        poly.reverse();
    }
    let mut hs: Vec<Vec<P>> = holes
        .iter()
        .map(|h| clean(h))
        .filter(|h| h.len() >= 3)
        .map(|mut h| {
            if area2(&h) > 0.0 {
                h.reverse();
            }
            h
        })
        .collect();
    let right = |h: &[P]| h.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
    hs.sort_by(|a, b| right(b).partial_cmp(&right(a)).unwrap_or(std::cmp::Ordering::Equal));
    for h in &hs {
        let mut hi = 0;
        for k in 1..h.len() {
            if h[k][0] > h[hi][0] {
                hi = k;
            }
        }
        let hp = h[hi];
        let mut best_x = f64::INFINITY;
        let mut edge: isize = -1;
        let n = poly.len();
        for k in 0..n {
            let a = poly[k];
            let b = poly[(k + 1) % n];
            if (a[1] > hp[1]) == (b[1] > hp[1]) {
                continue;
            }
            let x = a[0] + ((hp[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
            if x >= hp[0] && x < best_x {
                best_x = x;
                edge = k as isize;
            }
        }
        if edge < 0 {
            return false;
        }
        let e = edge as usize;
        let i_pt: P = [best_x, hp[1]];
        let mut next = Vec::with_capacity(n + h.len() + 3);
        next.extend_from_slice(&poly[..=e]);
        next.push(i_pt);
        next.extend_from_slice(&h[hi..]);
        next.extend_from_slice(&h[..hi]);
        next.push(hp);
        next.push(i_pt);
        next.extend_from_slice(&poly[e + 1..]);
        poly = next;
    }

    let n = poly.len();
    let mut prev: Vec<usize> = (0..n).map(|i| (i + n - 1) % n).collect();
    let mut next: Vec<usize> = (0..n).map(|i| (i + 1) % n).collect();
    let mut left = n;
    let mut i = 0;
    let mut stall = 0;
    let same = |p: P, q: P| p[0] == q[0] && p[1] == q[1];
    while left > 3 {
        let a = poly[prev[i]];
        let b = poly[i];
        let c = poly[next[i]];
        let mut ear = cross(a, b, c) > 0.0;
        if ear {
            let mut k = next[next[i]];
            while k != prev[i] {
                let p = poly[k];
                if !(same(p, a) || same(p, b) || same(p, c)) && cross(a, b, p) >= 0.0 && cross(b, c, p) >= 0.0 && cross(c, a, p) >= 0.0 {
                    ear = false;
                    break;
                }
                k = next[k];
            }
        }
        if ear {
            out.extend_from_slice(&[a[0], a[1], b[0], b[1], c[0], c[1]]);
            next[prev[i]] = next[i];
            prev[next[i]] = prev[i];
            left -= 1;
            i = next[i];
            stall = 0;
        } else {
            if cross(a, b, c).abs() < 1e-12 {
                next[prev[i]] = next[i];
                prev[next[i]] = prev[i];
                left -= 1;
                i = next[i];
                stall = 0;
                continue;
            }
            i = next[i];
            stall += 1;
            if stall > left {
                return false;
            }
        }
    }
    if left == 3 {
        let a = poly[prev[i]];
        let b = poly[i];
        let c = poly[next[i]];
        if cross(a, b, c).abs() > 0.0 {
            out.extend_from_slice(&[a[0], a[1], b[0], b[1], c[0], c[1]]);
        }
    }
    true
}

fn tri_area(t: &[f64]) -> f64 {
    let mut s = 0.0;
    let mut i = 0;
    while i + 5 < t.len() {
        s += cross([t[i], t[i + 1]], [t[i + 2], t[i + 3]], [t[i + 4], t[i + 5]]).abs();
        i += 6;
    }
    s / 2.0
}

/// Whether any two edges of the rings cross (touching doesn't count); edges bucketed on a grid.
fn edges_cross(rings: &[&[P]]) -> bool {
    let mut segs: Vec<(P, P)> = Vec::new();
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for r in rings {
        for k in 0..r.len() {
            let a = r[k];
            segs.push((a, r[(k + 1) % r.len()]));
            x0 = x0.min(a[0]);
            y0 = y0.min(a[1]);
            x1 = x1.max(a[0]);
            y1 = y1.max(a[1]);
        }
    }
    if segs.len() < 4 {
        return false;
    }
    let side = ((segs.len() as f64).sqrt().ceil() as usize).max(1);
    let mut cw = (x1 - x0) / side as f64;
    if cw == 0.0 {
        cw = 1.0;
    }
    let mut ch = (y1 - y0) / side as f64;
    if ch == 0.0 {
        ch = 1.0;
    }
    let cell = |v: f64, o: f64, c: f64| -> usize { (((v - o) / c).floor().max(0.0) as usize).min(side - 1) };
    // The grid as cells of segment lists, laid out as one list with per-cell offsets (counting sort).
    let mut counts = vec![0u32; side * side + 1];
    let spans: Vec<(usize, usize, usize, usize)> = segs
        .iter()
        .map(|(a, b)| (cell(a[0].min(b[0]), x0, cw), cell(a[0].max(b[0]), x0, cw), cell(a[1].min(b[1]), y0, ch), cell(a[1].max(b[1]), y0, ch)))
        .collect();
    for &(gx0, gx1, gy0, gy1) in &spans {
        for gx in gx0..=gx1 {
            for gy in gy0..=gy1 {
                counts[gy * side + gx + 1] += 1;
            }
        }
    }
    for i in 1..counts.len() {
        counts[i] += counts[i - 1];
    }
    let mut fill_at = counts.clone();
    let mut list = vec![0u32; *counts.last().unwrap() as usize];
    for (si, &(gx0, gx1, gy0, gy1)) in spans.iter().enumerate() {
        for gx in gx0..=gx1 {
            for gy in gy0..=gy1 {
                let c = gy * side + gx;
                list[fill_at[c] as usize] = si as u32;
                fill_at[c] += 1;
            }
        }
    }
    let crossing = |p: P, q: P, r: P, t: P| {
        let d1 = cross(p, q, r);
        let d2 = cross(p, q, t);
        let d3 = cross(r, t, p);
        let d4 = cross(r, t, q);
        ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0)) && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
    };
    for c in 0..side * side {
        let cell_list = &list[counts[c] as usize..counts[c + 1] as usize];
        for u in 0..cell_list.len() {
            for v in u + 1..cell_list.len() {
                let a = segs[cell_list[u] as usize];
                let b = segs[cell_list[v] as usize];
                if crossing(a.0, a.1, b.0, b.1) {
                    return true;
                }
            }
        }
    }
    false
}

/// A shape's fill as triangles (see tessellate.ts fillTriangles); None when the outline is too tangled.
fn fill_triangles(contours: &[&[P]], evenodd: bool, out: &mut Vec<f64>) -> Option<()> {
    let rings: Vec<&[P]> = contours.iter().copied().filter(|p| p.len() >= 3).collect();
    if rings.is_empty() {
        return Some(());
    }
    if edges_cross(&rings) {
        return None;
    }
    let areas: Vec<f64> = rings.iter().map(|r| area2(r)).collect();
    let parents: Vec<Vec<usize>> = (0..rings.len())
        .map(|i| (0..rings.len()).filter(|&j| j != i && areas[j].abs() > areas[i].abs() && inside(rings[i][0], rings[j])).collect())
        .collect();
    let mut outers: Vec<usize> = Vec::new();
    let mut hole_of: Vec<Vec<usize>> = vec![Vec::new(); rings.len()];
    let sign = |a: f64| if a > 0.0 { 1.0 } else if a < 0.0 { -1.0 } else { 0.0 };
    for i in 0..rings.len() {
        if areas[i] == 0.0 {
            continue;
        }
        let depth = parents[i].len();
        let (is_outer, is_hole) = if evenodd {
            (depth % 2 == 0, depth % 2 != 0)
        } else {
            let outside: f64 = parents[i].iter().map(|&j| sign(areas[j])).sum();
            let within = outside + sign(areas[i]);
            (outside == 0.0 && within != 0.0, outside != 0.0 && within == 0.0)
        };
        if is_outer {
            outers.push(i);
        } else if is_hole {
            let mut ps = parents[i].clone();
            ps.sort_by(|&a, &b| areas[a].abs().partial_cmp(&areas[b].abs()).unwrap_or(std::cmp::Ordering::Equal));
            if let Some(&owner) = ps.first() {
                hole_of[owner].push(i);
            }
        }
    }
    for &o in &outers {
        let holes: Vec<&[P]> = hole_of[o]
            .iter()
            .filter(|&&h| parents[h].iter().all(|&p| p == o || !outers.contains(&p) || areas[p].abs() >= areas[o].abs()))
            .map(|&h| rings[h])
            .collect();
        let start = out.len();
        if !triangulate(rings[o], &holes, out) {
            return None;
        }
        let want = (areas[o].abs() - holes.iter().map(|h| area2(h).abs()).sum::<f64>()) / 2.0;
        let got = tri_area(&out[start..]);
        if (got - want).abs() > (want * 0.002).max(1e-6) {
            return None;
        }
    }
    Some(())
}

/* ---------------------------------------------------------------- stroke */

struct Stroke {
    hw: f64,
    join: u32,
    cap: u32,
    miter_limit: f64,
}

fn stroke_one(pts_in: &[P], closed: bool, s: &Stroke, tol: f64, out: &mut Vec<f64>, mut anchors: Option<&mut Vec<f64>>) {
    let hw = s.hw;
    if !(hw > 0.0) {
        return;
    }
    let cleaned;
    let pts: &[P] = if closed {
        cleaned = clean(pts_in);
        &cleaned
    } else {
        pts_in
    };
    let n = pts.len();
    if n < 2 {
        return;
    }
    let segs = if closed { n } else { n - 1 };
    let mut dirs: Vec<P> = Vec::with_capacity(segs);
    for i in 0..segs {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        let mut len = ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt();
        if len == 0.0 {
            len = 1.0;
        }
        dirs.push([(b[0] - a[0]) / len, (b[1] - a[1]) / len]);
    }
    let round_steps = |angle: f64| -> usize {
        let c = (1.0 - tol / hw.max(1e-9)).clamp(-1.0, 1.0);
        ((angle.abs() / (2.0 * c.acos())).ceil() as usize).clamp(2, 48)
    };
    let fan = |c: P, a0: f64, a1: f64, out: &mut Vec<f64>, anchors: &mut Option<&mut Vec<f64>>| {
        let k = round_steps(a1 - a0);
        for j in 0..k {
            let t0 = a0 + ((a1 - a0) * j as f64) / k as f64;
            let t1 = a0 + ((a1 - a0) * (j + 1) as f64) / k as f64;
            out.extend_from_slice(&[c[0], c[1], c[0] + t0.cos() * hw, c[1] + t0.sin() * hw, c[0] + t1.cos() * hw, c[1] + t1.sin() * hw]);
            if let Some(a) = anchors {
                a.extend_from_slice(&[c[0], c[1], c[0], c[1], c[0], c[1]]);
            }
        }
    };
    for i in 0..segs {
        let mut a = pts[i];
        let mut b = pts[(i + 1) % n];
        let [dx, dy] = dirs[i];
        if !closed && s.cap == 2 {
            if i == 0 {
                a = [a[0] - dx * hw, a[1] - dy * hw];
            }
            if i == segs - 1 {
                b = [b[0] + dx * hw, b[1] + dy * hw];
            }
        }
        let nx = -dy * hw;
        let ny = dx * hw;
        out.extend_from_slice(&[a[0] + nx, a[1] + ny, b[0] + nx, b[1] + ny, b[0] - nx, b[1] - ny]);
        out.extend_from_slice(&[a[0] + nx, a[1] + ny, b[0] - nx, b[1] - ny, a[0] - nx, a[1] - ny]);
        if let Some(an) = anchors.as_deref_mut() {
            an.extend_from_slice(&[a[0], a[1], b[0], b[1], b[0], b[1], a[0], a[1], b[0], b[1], a[0], a[1]]);
        }
    }
    let joins = if closed { segs } else { segs - 1 };
    for k in 0..joins {
        let i = if closed { k } else { k + 1 };
        let p = pts[i % n];
        let d0 = dirs[(i + segs - 1) % segs];
        let d1 = dirs[i % segs];
        let turn = d0[0] * d1[1] - d0[1] * d1[0];
        if turn.abs() < 1e-9 && d0[0] * d1[0] + d0[1] * d1[1] > 0.0 {
            continue;
        }
        let sg = if turn > 0.0 { -1.0 } else { 1.0 };
        let o0: P = [p[0] - d0[1] * hw * sg, p[1] + d0[0] * hw * sg];
        let o1: P = [p[0] - d1[1] * hw * sg, p[1] + d1[0] * hw * sg];
        if s.join == 1 {
            let a0 = (o0[1] - p[1]).atan2(o0[0] - p[0]);
            let (v0x, v0y, v1x, v1y) = (o0[0] - p[0], o0[1] - p[1], o1[0] - p[0], o1[1] - p[1]);
            fan(p, a0, a0 + (v0x * v1y - v0y * v1x).atan2(v0x * v1x + v0y * v1y), out, &mut anchors);
            continue;
        }
        out.extend_from_slice(&[p[0], p[1], o0[0], o0[1], o1[0], o1[1]]);
        if let Some(an) = anchors.as_deref_mut() {
            an.extend_from_slice(&[p[0], p[1], p[0], p[1], p[0], p[1]]);
        }
        if s.join == 0 {
            let cos_half = ((1.0 + (d0[0] * d1[0] + d0[1] * d1[1])) / 2.0).max(0.0).sqrt();
            let ratio = if cos_half > 1e-9 { 1.0 / cos_half } else { f64::INFINITY };
            if ratio <= s.miter_limit {
                let t = hw * ratio;
                let bis: P = [o0[0] + o1[0] - 2.0 * p[0], o0[1] + o1[1] - 2.0 * p[1]];
                let mut bl = (bis[0] * bis[0] + bis[1] * bis[1]).sqrt();
                if bl == 0.0 {
                    bl = 1.0;
                }
                let tip: P = [p[0] + (bis[0] / bl) * t, p[1] + (bis[1] / bl) * t];
                out.extend_from_slice(&[o0[0], o0[1], tip[0], tip[1], o1[0], o1[1]]);
                if let Some(an) = anchors.as_deref_mut() {
                    an.extend_from_slice(&[p[0], p[1], p[0], p[1], p[0], p[1]]);
                }
            }
        }
    }
    if !closed && s.cap == 1 {
        let [dx0, dy0] = dirs[0];
        let [dx1, dy1] = dirs[segs - 1];
        let a = dy0.atan2(dx0);
        fan(pts[0], a + std::f64::consts::FRAC_PI_2, a + 3.0 * std::f64::consts::FRAC_PI_2, out, &mut anchors);
        let b = dy1.atan2(dx1);
        fan(pts[n - 1], b - std::f64::consts::FRAC_PI_2, b + std::f64::consts::FRAC_PI_2, out, &mut anchors);
    }
}
