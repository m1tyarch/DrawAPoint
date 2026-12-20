// Shapes drawn by hand, made true: a line, a circle or an ellipse, a
// rectangle or a square, a triangle, a pentagon. Only what is clearly one of them is
// changed; anything else is left as drawn. The result is still ink: it
// starts where the hand started, goes the way it went, and keeps the
// pressure the hand gave each part of it.
//
// pts: x, y, pressure, … as stored in a stroke.

import { straighten } from './ink.js';

// Mean distance from the ideal shape, as a part of its size. Measured on
// shapes drawn with a wobbling hand: true ellipses stay under 0.024, a heart
// does not come below 0.047, so curves must fit to 0.032. Corners are
// counted, so straight-sided shapes can be allowed more.
const CURVE_TOLERANCE = 0.032;
const TOLERANCE = 0.055;
const SQUARE_UP = (8 * Math.PI) / 180;
const STEP = 3;               // spacing of the points of the ideal outline

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function points(pts) {
  const out = [];
  for (let i = 0; i < pts.length; i += 3) out.push({ x: pts[i], y: pts[i + 1], p: pts[i + 2] });
  return out;
}

/** Arc length at each point. */
function lengths(ps) {
  const out = [0];
  for (let i = 1; i < ps.length; i++) out.push(out[i - 1] + dist(ps[i], ps[i - 1]));
  return out;
}

/** The point (with pressure) at arc fraction `f` along a path. */
function at(ps, along, f) {
  const want = f * along.at(-1);
  let i = 1;
  while (i < ps.length - 1 && along[i] < want) i++;
  const a = ps[i - 1], b = ps[i];
  const span = along[i] - along[i - 1];
  const t = span ? Math.min(1, Math.max(0, (want - along[i - 1]) / span)) : 0;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, p: a.p + (b.p - a.p) * t };
}

function resample(ps, n) {
  const along = lengths(ps);
  return Array.from({ length: n }, (_, k) => at(ps, along, k / (n - 1)));
}

function box(ps) {
  const xs = ps.map((p) => p.x), ys = ps.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function segmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

/** Signed area: its sign is the way round the hand went. */
function area(ps) {
  let s = 0;
  for (let i = 0; i < ps.length; i++) {
    const a = ps[i], b = ps[(i + 1) % ps.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

// --- Candidates -----------------------------------------------------------

function ellipseFit(ring, size) {
  const n = ring.length;
  const cx = ring.reduce((s, p) => s + p.x, 0) / n;
  const cy = ring.reduce((s, p) => s + p.y, 0) / n;
  let xx = 0, yy = 0, xy = 0;
  for (const p of ring) { xx += (p.x - cx) ** 2; yy += (p.y - cy) ** 2; xy += (p.x - cx) * (p.y - cy); }
  let angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  const project = (p) => {
    const dx = p.x - cx, dy = p.y - cy;
    return [dx * Math.cos(angle) + dy * Math.sin(angle), -dx * Math.sin(angle) + dy * Math.cos(angle)];
  };
  // Radii by least squares: u²/a² + v²/b² = 1 as nearly as can be.
  let uu = 0, vv = 0, uv = 0, u2 = 0, v2 = 0;
  for (const p of ring) {
    const [u, v] = project(p);
    uu += u ** 4; vv += v ** 4; uv += u * u * v * v; u2 += u * u; v2 += v * v;
  }
  const det = uu * vv - uv * uv;
  const A = (u2 * vv - v2 * uv) / det, B = (v2 * uu - u2 * uv) / det;
  if (!(A > 0 && B > 0)) return null;
  let a = 1 / Math.sqrt(A), b = 1 / Math.sqrt(B);
  let error = 0;
  for (const p of ring) {
    const [u, v] = project(p);
    const r = Math.hypot(u / a, v / b);
    error += Math.abs(r - 1) * Math.hypot(u, v) / (r || 1);
  }
  // Nearly round is round; nearly level is level.
  let kind = 'ellipse';
  if (Math.min(a, b) / Math.max(a, b) > 0.85) { a = b = (a + b) / 2; angle = 0; kind = 'circle'; }
  const right = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
  if (Math.abs(angle - right) < SQUARE_UP) angle = right;
  return { kind, error: error / n / size, cx, cy, a, b, angle };
}

/** Corners of a closed path: Douglas–Peucker, then only real turns. */
function corners(ring, size) {
  // Start from the point furthest from the middle: surely a corner, if there are any.
  const c = { x: ring.reduce((s, p) => s + p.x, 0) / ring.length, y: ring.reduce((s, p) => s + p.y, 0) / ring.length };
  const far = ring.reduce((best, p, i) => (dist(p, c) > dist(ring[best], c) ? i : best), 0);
  const loop = [...ring.slice(far), ...ring.slice(0, far), ring[far]];
  const keep = new Set([0, loop.length - 1]);
  const simplify = (i, j) => {
    let worst = 0, at = -1;
    for (let k = i + 1; k < j; k++) {
      const d = segmentDistance(loop[k], loop[i], loop[j]);
      if (d > worst) { worst = d; at = k; }
    }
    if (worst > size * 0.07) { keep.add(at); simplify(i, at); simplify(at, j); }
  };
  simplify(0, loop.length - 1);
  let vs = [...keep].sort((a, b) => a - b).map((i) => loop[i]).slice(0, -1);
  // Drop points where the path hardly turns, and points too close together.
  for (let changed = true; changed && vs.length > 2;) {
    changed = false;
    for (let i = 0; i < vs.length; i++) {
      const a = vs[(i + vs.length - 1) % vs.length], b = vs[i], d = vs[(i + 1) % vs.length];
      const turn = Math.abs(Math.atan2((b.x - a.x) * (d.y - b.y) - (b.y - a.y) * (d.x - b.x), (b.x - a.x) * (d.x - b.x) + (b.y - a.y) * (d.y - b.y)));
      if (turn < (25 * Math.PI) / 180 || dist(a, b) < size * 0.12) { vs.splice(i, 1); changed = true; break; }
    }
  }
  return vs;
}

function polygonError(ring, vs, size) {
  let error = 0;
  for (const p of ring) {
    let d = Infinity;
    for (let i = 0; i < vs.length; i++) d = Math.min(d, segmentDistance(p, vs[i], vs[(i + 1) % vs.length]));
    error += d;
  }
  return error / ring.length / size;
}

function polygonFit(ring, size) {
  const vs = corners(ring, size);
  if (vs.length === 3) return { kind: 'triangle', vs, error: polygonError(ring, vs, size) };
  if (vs.length === 5) {
    // Five corners can also be an ellipse with a bump; a pentagon turns
    // evenly, 72° at each corner.
    for (let i = 0; i < 5; i++) {
      const a = vs[(i + 4) % 5], b = vs[i], c = vs[(i + 1) % 5];
      const turn = Math.abs(Math.atan2((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)));
      if (turn < (45 * Math.PI) / 180 || turn > (100 * Math.PI) / 180) return null;
    }
    return { kind: 'pentagon', vs, error: polygonError(ring, vs, size) };
  }
  if (vs.length !== 4) return null;
  // Four corners near right angles: a rectangle, set level if nearly so.
  const edge = (i) => Math.atan2(vs[(i + 1) % 4].y - vs[i].y, vs[(i + 1) % 4].x - vs[i].x);
  for (let i = 0; i < 4; i++) {
    let turn = Math.abs(edge((i + 1) % 4) - edge(i)) % Math.PI;
    if (Math.abs(turn - Math.PI / 2) > (20 * Math.PI) / 180) return null;
  }
  // The rectangle's lean: the mean of its edges' directions, folded into a quarter turn.
  let sx = 0, sy = 0;
  for (let i = 0; i < 4; i++) { const t = edge(i) * 4; sx += Math.cos(t); sy += Math.sin(t); }
  let angle = Math.atan2(sy, sx) / 4;
  if (Math.abs(angle) < SQUARE_UP) angle = 0;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const local = vs.map((v) => ({ u: v.x * cos + v.y * sin, v: -v.x * sin + v.y * cos }));
  const us = local.map((p) => p.u).sort((a, b) => a - b), ws = local.map((p) => p.v).sort((a, b) => a - b);
  let u0 = (us[0] + us[1]) / 2, u1 = (us[2] + us[3]) / 2, v0 = (ws[0] + ws[1]) / 2, v1 = (ws[2] + ws[3]) / 2;
  let kind = 'rectangle';
  if (Math.min(u1 - u0, v1 - v0) / Math.max(u1 - u0, v1 - v0) > 0.9) {
    const side = (u1 - u0 + v1 - v0) / 2, mu = (u0 + u1) / 2, mv = (v0 + v1) / 2;
    [u0, u1, v0, v1] = [mu - side / 2, mu + side / 2, mv - side / 2, mv + side / 2];
    kind = 'square';
  }
  const back = (u, v) => ({ x: u * cos - v * sin, y: u * sin + v * cos });
  const rect = [back(u0, v0), back(u1, v0), back(u1, v1), back(u0, v1)];
  return { kind, vs: rect, error: polygonError(ring, rect, size) };
}

// --- Outlines -------------------------------------------------------------

function polygonOutline(vs) {
  const out = [];
  for (let i = 0; i < vs.length; i++) {
    const a = vs[i], b = vs[(i + 1) % vs.length];
    const n = Math.max(1, Math.ceil(dist(a, b) / STEP));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

function ellipseOutline({ cx, cy, a, b, angle }) {
  const n = Math.max(24, Math.ceil((2 * Math.PI * Math.max(a, b)) / STEP));
  return Array.from({ length: n }, (_, k) => {
    const t = (2 * Math.PI * k) / n;
    const u = a * Math.cos(t), v = b * Math.sin(t);
    return { x: cx + u * Math.cos(angle) - v * Math.sin(angle), y: cy + u * Math.sin(angle) + v * Math.cos(angle) };
  });
}

/**
 * A closed outline begun where the hand began and run the way it ran, round
 * to the start again and `overlap` beyond it; pressure and the hand's own
 * position (`from`, for the change to be shown) at the same part of the way.
 */
function follow(outline, ps, along, overlap) {
  const start = outline.reduce((best, p, i) => (dist(p, ps[0]) < dist(outline[best], ps[0]) ? i : best), 0);
  let ring = [...outline.slice(start), ...outline.slice(0, start)];
  if (Math.sign(area(ring)) !== Math.sign(area(ps))) ring = [ring[0], ...ring.slice(1).reverse()];
  ring.push(ring[0]);
  // Past the start, so that the ends' tapers lie over full ink, not each other.
  for (let i = 1, run = 0; i < ring.length && run < overlap; i++) {
    run += dist(ring[i], ring[i - 1]);
    ring.push(ring[i]);
  }
  const ringAlong = lengths(ring);
  const pts = [], from = [];
  ring.forEach((p, k) => {
    const hand = at(ps, along, ringAlong[k] / ringAlong.at(-1));
    pts.push(p.x, p.y, hand.p);
    from.push(hand.x, hand.y, hand.p);
  });
  return { pts, from };
}

const round = (v, i) => Math.round(v * (i % 3 === 2 ? 1000 : 100)) / (i % 3 === 2 ? 1000 : 100);

/**
 * The shape the hand meant, or null when it is not clearly one. A closed
 * shape runs on past its start by `overlap`, to hide the join.
 */
export function recognize(pts, { overlap = 0 } = {}) {
  const ps = points(pts);
  if (ps.length < 3) return null;
  const b = box(ps);
  const size = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  if (size < 8) return null;
  const along = lengths(ps);

  // Open: a line, if it is nearly one.
  if (dist(ps[0], ps.at(-1)) > size * 0.2) {
    const chord = dist(ps[0], ps.at(-1));
    const off = ps.reduce((s, p) => s + segmentDistance(p, ps[0], ps.at(-1)), 0) / ps.length;
    // Going back past an end is far off the chord, so the offset catches that too.
    if (off / chord > TOLERANCE * 0.6) return null;
    const line = straighten(pts);
    return { kind: 'line', pts: line.map(round), from: pts.slice() };
  }

  // Closed: whichever ideal shape lies closest, if one lies close enough.
  const ring = resample(ps, 96);
  const curve = ellipseFit(ring, size), sides = polygonFit(ring, size);
  const fits = [curve?.error < CURVE_TOLERANCE && curve, sides?.error < TOLERANCE && sides].filter(Boolean);
  if (!fits.length) return null;
  const best = fits.reduce((a, c) => (c.error < a.error ? c : a));
  const outline = best.vs ? polygonOutline(best.vs) : ellipseOutline(best);
  const { pts: out, from } = follow(outline, ps, along, overlap);
  return { kind: best.kind, pts: out.map(round), from: from.map(round) };
}
