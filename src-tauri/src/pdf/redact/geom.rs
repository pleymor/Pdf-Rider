//! Matrices, rectangles, and cutting shapes out of a rectangle, in the
//! page's default user space (where the marks are).

/// A PDF matrix [a b c d e f]: a point (x, y) maps to (a x + c y + e, b x + d y + f).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Matrix(pub [f64; 6]);

impl Matrix {
    pub const IDENTITY: Matrix = Matrix([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);

    pub fn translate(x: f64, y: f64) -> Matrix {
        Matrix([1.0, 0.0, 0.0, 1.0, x, y])
    }

    /// `self` then `then`: the matrix of applying `self` first (PDF's `self × then`).
    pub fn then(&self, then: &Matrix) -> Matrix {
        let [a, b, c, d, e, f] = self.0;
        let [a2, b2, c2, d2, e2, f2] = then.0;
        Matrix([
            a * a2 + b * c2,
            a * b2 + b * d2,
            c * a2 + d * c2,
            c * b2 + d * d2,
            e * a2 + f * c2 + e2,
            e * b2 + f * d2 + f2,
        ])
    }

    pub fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        let [a, b, c, d, e, f] = self.0;
        (a * x + c * y + e, b * x + d * y + f)
    }

    pub fn det(&self) -> f64 {
        self.0[0] * self.0[3] - self.0[1] * self.0[2]
    }

    pub fn invert(&self) -> Option<Matrix> {
        let det = self.det();
        if !det.is_finite() || det.abs() < 1e-12 {
            return None;
        }
        let [a, b, c, d, e, f] = self.0;
        Some(Matrix([d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]))
    }

    /// The largest factor by which the matrix stretches a length.
    pub fn max_scale(&self) -> f64 {
        let [a, b, c, d, _, _] = self.0;
        let s = a * a + b * b + c * c + d * d;
        let t = ((a * a + b * b - c * c - d * d).powi(2) + 4.0 * (a * c + b * d).powi(2)).sqrt();
        ((s + t) / 2.0).sqrt()
    }

    pub fn from_operands(v: &[f64]) -> Option<Matrix> {
        if v.len() == 6 && v.iter().all(|x| x.is_finite()) {
            Some(Matrix([v[0], v[1], v[2], v[3], v[4], v[5]]))
        } else {
            None
        }
    }
}

/// An axis-aligned rectangle (x0 ≤ x1, y0 ≤ y1).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

impl Rect {
    pub fn new(x0: f64, y0: f64, x1: f64, y1: f64) -> Rect {
        Rect { x0: x0.min(x1), y0: y0.min(y1), x1: x0.max(x1), y1: y0.max(y1) }
    }

    pub fn of_points(pts: &[(f64, f64)]) -> Option<Rect> {
        let first = pts.first()?;
        let mut r = Rect { x0: first.0, y0: first.1, x1: first.0, y1: first.1 };
        for &(x, y) in &pts[1..] {
            r.x0 = r.x0.min(x);
            r.y0 = r.y0.min(y);
            r.x1 = r.x1.max(x);
            r.y1 = r.y1.max(y);
        }
        if [r.x0, r.y0, r.x1, r.y1].iter().all(|v| v.is_finite()) { Some(r) } else { None }
    }

    /// The bounding box of this rectangle mapped by `m`.
    pub fn transform(&self, m: &Matrix) -> Rect {
        let pts = [m.apply(self.x0, self.y0), m.apply(self.x1, self.y0), m.apply(self.x0, self.y1), m.apply(self.x1, self.y1)];
        Rect::of_points(&pts).unwrap_or(Rect { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 })
    }

    pub fn width(&self) -> f64 {
        self.x1 - self.x0
    }

    pub fn height(&self) -> f64 {
        self.y1 - self.y0
    }

    pub fn grow(&self, by: f64) -> Rect {
        Rect { x0: self.x0 - by, y0: self.y0 - by, x1: self.x1 + by, y1: self.y1 + by }
    }

    /// The overlap, if the two share an area (touching edges do not count).
    pub fn intersection(&self, o: &Rect) -> Option<Rect> {
        let r = Rect { x0: self.x0.max(o.x0), y0: self.y0.max(o.y0), x1: self.x1.min(o.x1), y1: self.y1.min(o.y1) };
        if r.x1 > r.x0 && r.y1 > r.y0 { Some(r) } else { None }
    }

    pub fn intersects(&self, o: &Rect) -> bool {
        self.intersection(o).is_some()
    }

    pub fn contains(&self, o: &Rect) -> bool {
        o.x0 >= self.x0 && o.y0 >= self.y0 && o.x1 <= self.x1 && o.y1 <= self.y1
    }

    #[cfg(test)]
    pub fn contains_point(&self, x: f64, y: f64) -> bool {
        x > self.x0 && x < self.x1 && y > self.y0 && y < self.y1
    }
}

/// A half-plane: the points where `a x + b y + c ≥ 0`.
#[derive(Clone, Copy)]
struct Half {
    a: f64,
    b: f64,
    c: f64,
}

impl Half {
    fn side(&self, p: (f64, f64)) -> f64 {
        self.a * p.0 + self.b * p.1 + self.c
    }
}

/// Sutherland–Hodgman: the part of the polygon `poly` on the inner side of `h`.
fn clip_half(poly: &[(f64, f64)], h: Half) -> Vec<(f64, f64)> {
    let mut out = Vec::with_capacity(poly.len() + 4);
    if poly.is_empty() {
        return out;
    }
    let mut prev = *poly.last().unwrap();
    let mut prev_in = h.side(prev) >= 0.0;
    for &p in poly {
        let inside = h.side(p) >= 0.0;
        if inside != prev_in {
            let (sp, sc) = (h.side(prev), h.side(p));
            let t = sp / (sp - sc);
            out.push((prev.0 + (p.0 - prev.0) * t, prev.1 + (p.1 - prev.1) * t));
        }
        if inside {
            out.push(p);
        }
        prev = p;
        prev_in = inside;
    }
    out
}

fn area(poly: &[(f64, f64)]) -> f64 {
    let n = poly.len();
    if n < 3 {
        return 0.0;
    }
    let mut s = 0.0;
    for i in 0..n {
        let (x0, y0) = poly[i];
        let (x1, y1) = poly[(i + 1) % n];
        s += x0 * y1 - x1 * y0;
    }
    s / 2.0
}

/// A closed polygon (one subpath) without what lies inside `r`, as pieces
/// that together cover the same area outside `r`, each with the polygon's
/// own orientation (so that filling them all in one path, with either rule,
/// paints what the polygon painted outside `r`). Pieces: left of `r`, right
/// of it, then below and above it between its sides.
pub fn polygon_minus_rect(poly: &[(f64, f64)], r: &Rect) -> Vec<Vec<(f64, f64)>> {
    let left = [Half { a: -1.0, b: 0.0, c: r.x0 }];
    let right = [Half { a: 1.0, b: 0.0, c: -r.x1 }];
    let between = [Half { a: 1.0, b: 0.0, c: -r.x0 }, Half { a: -1.0, b: 0.0, c: r.x1 }];
    let below = [between[0], between[1], Half { a: 0.0, b: -1.0, c: r.y0 }];
    let above = [between[0], between[1], Half { a: 0.0, b: 1.0, c: -r.y1 }];
    let mut out = Vec::new();
    for region in [&left[..], &right[..], &below[..], &above[..]] {
        let mut p = poly.to_vec();
        for h in region {
            p = clip_half(&p, *h);
            if p.is_empty() {
                break;
            }
        }
        if area(&p).abs() > 1e-6 {
            out.push(p);
        }
    }
    out
}

/// The parts of the segment `p`–`q` outside `r`.
pub fn segment_minus_rect(p: (f64, f64), q: (f64, f64), r: &Rect) -> Vec<((f64, f64), (f64, f64))> {
    // Liang–Barsky: the parameter interval [t0, t1] of the segment inside r.
    let (dx, dy) = (q.0 - p.0, q.1 - p.1);
    let mut t0: f64 = 0.0;
    let mut t1: f64 = 1.0;
    let checks = [(-dx, p.0 - r.x0), (dx, r.x1 - p.0), (-dy, p.1 - r.y0), (dy, r.y1 - p.1)];
    let mut inside = true;
    for (pp, qq) in checks {
        if pp.abs() < 1e-12 {
            if qq <= 0.0 {
                inside = false;
                break;
            }
        } else {
            let t = qq / pp;
            if pp < 0.0 {
                t0 = t0.max(t);
            } else {
                t1 = t1.min(t);
            }
        }
    }
    if !inside || t0 >= t1 {
        return vec![(p, q)];
    }
    let at = |t: f64| (p.0 + dx * t, p.1 + dy * t);
    let mut out = Vec::new();
    if t0 > 1e-9 {
        out.push((p, at(t0)));
    }
    if t1 < 1.0 - 1e-9 {
        out.push((at(t1), q));
    }
    out
}

/// Points along a cubic Bézier curve (without its start point).
pub fn flatten_cubic(p0: (f64, f64), p1: (f64, f64), p2: (f64, f64), p3: (f64, f64), steps: usize) -> Vec<(f64, f64)> {
    (1..=steps)
        .map(|i| {
            let t = i as f64 / steps as f64;
            let u = 1.0 - t;
            let (a, b, c, d) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
            (a * p0.0 + b * p1.0 + c * p2.0 + d * p3.0, a * p0.1 + b * p1.1 + c * p2.1 + d * p3.1)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matrices_compose_and_invert() {
        let m = Matrix([2.0, 0.0, 0.0, 3.0, 10.0, 20.0]).then(&Matrix([0.0, 1.0, -1.0, 0.0, 5.0, 0.0]));
        let (x, y) = m.apply(1.0, 1.0); // (12, 23) then rotated: (-23 + 5, 12)
        assert!((x + 18.0).abs() < 1e-9 && (y - 12.0).abs() < 1e-9);
        let (u, v) = m.invert().unwrap().apply(x, y);
        assert!((u - 1.0).abs() < 1e-9 && (v - 1.0).abs() < 1e-9);
        assert!((Matrix([0.0, 2.0, -2.0, 0.0, 0.0, 0.0]).max_scale() - 2.0).abs() < 1e-9);
    }

    #[test]
    fn a_rectangle_cut_out_of_a_square_leaves_its_area_and_none_inside() {
        let square = vec![(0.0, 0.0), (100.0, 0.0), (100.0, 100.0), (0.0, 100.0)];
        let hole = Rect::new(20.0, 30.0, 60.0, 70.0);
        let pieces = polygon_minus_rect(&square, &hole);
        let total: f64 = pieces.iter().map(|p| area(p)).sum();
        assert!((total - (10000.0 - 1600.0)).abs() < 1e-6, "{total}");
        for p in &pieces {
            assert!(area(p) > 0.0, "orientation kept");
            for &(x, y) in p {
                assert!(!hole.contains_point(x, y), "no vertex inside the hole: {x},{y}");
            }
        }
        // A triangle crossing the hole: same, and nothing of it is left inside.
        let tri = vec![(0.0, 50.0), (100.0, 40.0), (50.0, 100.0)];
        let pieces = polygon_minus_rect(&tri, &hole);
        let total: f64 = pieces.iter().map(|p| area(p).abs()).sum();
        let inside: f64 = {
            let mut p = tri.clone();
            for h in [Half { a: 1.0, b: 0.0, c: -20.0 }, Half { a: -1.0, b: 0.0, c: 60.0 }, Half { a: 0.0, b: 1.0, c: -30.0 }, Half { a: 0.0, b: -1.0, c: 70.0 }] {
                p = clip_half(&p, h);
            }
            area(&p).abs()
        };
        assert!((total + inside - area(&tri).abs()).abs() < 1e-6);
    }

    #[test]
    fn segments_lose_their_part_inside() {
        let r = Rect::new(10.0, -5.0, 20.0, 5.0);
        let parts = segment_minus_rect((0.0, 0.0), (30.0, 0.0), &r);
        assert_eq!(parts, vec![((0.0, 0.0), (10.0, 0.0)), ((20.0, 0.0), (30.0, 0.0))]);
        assert!(segment_minus_rect((12.0, 0.0), (18.0, 0.0), &r).is_empty());
        assert_eq!(segment_minus_rect((0.0, 10.0), (30.0, 10.0), &r).len(), 1);
    }
}
