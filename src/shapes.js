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

// --- Arrows ---------------------------------------------------------------
//
// An arrow keeps its hand: a curved shaft stays curved, only a nearly
// straight one is laid straight. The head is what is made clear: its point
// sits on the end of the shaft, and its two barbs are made alike, as long and
// as wide as the hand drew them on average, set evenly either side of the
// shaft's direction.

const SHARP = (110 * Math.PI) / 180; // a turn this sharp is where the shaft ends

/** How far the path turns at b, coming from a and going to c: 0 straight on, π straight back. */
function turnAt(a, b, c) {
  return Math.abs(Math.atan2((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)));
}

/** Indices of the corners of an open path, finer as `fine` falls. */
function openCorners(ps, size, fine = 0.04) {
  const keep = new Set([0, ps.length - 1]);
  const simplify = (i, j) => {
    let worst = 0, k = -1;
    for (let m = i + 1; m < j; m++) {
      const d = segmentDistance(ps[m], ps[i], ps[j]);
      if (d > worst) { worst = d; k = m; }
    }
    if (worst > size * fine) { keep.add(k); simplify(i, k); simplify(k, j); }
  };
  simplify(0, ps.length - 1);
  const idx = [...keep].sort((a, b) => a - b);
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 1; i < idx.length - 1; i++) {
      if (turnAt(ps[idx[i - 1]], ps[idx[i]], ps[idx[i + 1]]) < (30 * Math.PI) / 180) { idx.splice(i, 1); changed = true; break; }
    }
  }
  return idx;
}

const unit = (x, y) => { const l = Math.hypot(x, y) || 1; return { x: x / l, y: y / l }; };
const side = (dir, t, b) => Math.sign(dir.x * (b.y - t.y) - dir.y * (b.x - t.x));

/**
 * The barbs made alike: the mean of the drawn lengths and angles, each on the
 * side it was drawn, either side of `dir` (the way the shaft points at `tip`).
 */
function barbs(tip, dir, drawn) {
  const back = { x: -dir.x, y: -dir.y };
  const angles = drawn.map((b) => Math.acos(Math.max(-1, Math.min(1, (back.x * (b.x - tip.x) + back.y * (b.y - tip.y)) / (dist(b, tip) || 1)))));
  const angle = Math.max((15 * Math.PI) / 180, Math.min((75 * Math.PI) / 180, (angles[0] + angles[1]) / 2));
  const len = (dist(drawn[0], tip) + dist(drawn[1], tip)) / 2;
  const turned = (t) => ({ x: back.x * Math.cos(t) - back.y * Math.sin(t), y: back.x * Math.sin(t) + back.y * Math.cos(t) });
  return drawn.map((b) => {
    const s = side(dir, tip, b);
    const v = [turned(angle), turned(-angle)].find((w) => side(dir, tip, { x: tip.x + w.x, y: tip.y + w.y }) === s);
    return { x: tip.x + v.x * len, y: tip.y + v.y * len };
  });
}

/** Straight from a to b, every STEP. */
function segment(a, b) {
  const n = Math.max(1, Math.ceil(dist(a, b) / STEP));
  return Array.from({ length: n + 1 }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n }));
}

/**
 * Lays new lines over the drawn path part by part: each part of the path
 * (ps from index i to j) becomes `line`, with the hand's pressure and
 * position at the same part of the way.
 */
function assemble(ps, parts) {
  const pts = [], from = [];
  parts.forEach(({ i, j, line }, n) => {
    const hand = ps.slice(i, j + 1);
    const handAlong = lengths(hand), lineAlong = lengths(line);
    line.forEach((p, k) => {
      if (n > 0 && k === 0) return; // shared with the part before
      const h = hand.length > 1 ? at(hand, handAlong, lineAlong.at(-1) ? lineAlong[k] / lineAlong.at(-1) : 0) : hand[0];
      pts.push(p.x, p.y, h.p);
      from.push(h.x, h.y, h.p);
    });
  });
  return { pts: pts.map(round), from: from.map(round) };
}

/** The shaft: laid straight if it nearly is, else left as drawn. */
function shaft(ps, iTip) {
  const s = ps.slice(0, iTip + 1);
  const chord = dist(s[0], s.at(-1));
  const off = s.reduce((m, p) => m + segmentDistance(p, s[0], s.at(-1)), 0) / s.length;
  if (chord > 0 && off / chord < TOLERANCE * 0.6) {
    const flat = straighten(s.flatMap((p) => [p.x, p.y, p.p]));
    return points(flat);
  }
  return s;
}

/**
 * Which way the line points as it reaches its end: a line fitted through its
 * last stretch, so the hand's tremor does not tip it.
 */
function heading(s) {
  const along = lengths(s);
  const total = along.at(-1);
  const from = total - Math.min(total * 0.3, 60);
  const tail = s.filter((_, i) => along[i] >= from);
  if (tail.length < 2) return unit(s.at(-1).x - s[0].x, s.at(-1).y - s[0].y);
  const cx = tail.reduce((m, p) => m + p.x, 0) / tail.length, cy = tail.reduce((m, p) => m + p.y, 0) / tail.length;
  let xx = 0, yy = 0, xy = 0;
  for (const p of tail) { xx += (p.x - cx) ** 2; yy += (p.y - cy) ** 2; xy += (p.x - cx) * (p.y - cy); }
  const t = 0.5 * Math.atan2(2 * xy, xx - yy);
  const d = { x: Math.cos(t), y: Math.sin(t) };
  const way = (s.at(-1).x - tail[0].x) * d.x + (s.at(-1).y - tail[0].y) * d.y;
  return way < 0 ? { x: -d.x, y: -d.y } : d;
}

/**
 * An arrow drawn in one stroke: the shaft, then the head, either out to one
 * barb, back to the point and out to the other, or round a triangle.
 */
export function arrow(pts) {
  const ps = points(pts);
  if (ps.length < 4) return null;
  const b = box(ps);
  const size = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  if (size < 8) return null;
  // A small head on a long shaft is lost at a coarse look: look closer until it shows.
  for (const fine of [0.04, 0.02, 0.01]) {
    const found = arrowAt(ps, size, openCorners(ps, size, fine));
    if (found) return found;
  }
  return null;
}

function arrowAt(ps, size, idx) {
  const j = idx.findIndex((k, n) => n > 0 && n < idx.length - 1 && turnAt(ps[idx[n - 1]], ps[k], ps[idx[n + 1]]) > SHARP);
  if (j < 1) return null;
  const iTip = idx[j], tip = ps[iTip];
  const rest = idx.slice(j + 1);
  const along = lengths(ps);
  const shaftLen = along[iTip];
  const headLen = Math.max(...rest.map((k) => dist(ps[k], tip)));
  if (headLen > shaftLen * 0.6 || headLen < shaftLen * 0.04) return null;

  const body = shaft(ps, iTip);
  const dir = heading(body);
  const end = body.at(-1);
  const near = (k) => dist(ps[k], tip) < headLen * 0.4;

  // Out to a barb, back to the point, out to the other.
  if (rest.length === 3 && near(rest[1])) {
    const drawn = [ps[rest[0]], ps[rest[2]]];
    if (side(dir, tip, drawn[0]) === side(dir, tip, drawn[1])) return null;
    const [b1, b2] = barbs(end, dir, drawn);
    return { kind: 'arrow', ...assemble(ps, [
      { i: 0, j: iTip, line: body },
      { i: iTip, j: rest[0], line: segment(end, b1) },
      { i: rest[0], j: rest[1], line: segment(b1, end) },
      { i: rest[1], j: rest[2], line: segment(end, b2) },
    ]) };
  }
  // Round a triangle: to one barb, across to the other, and back to the point if the hand went there.
  if (rest.length === 2 || (rest.length === 3 && near(rest[2]))) {
    const drawn = [ps[rest[0]], ps[rest[1]]];
    if (side(dir, tip, drawn[0]) === side(dir, tip, drawn[1])) return null;
    const [b1, b2] = barbs(end, dir, drawn);
    const parts = [
      { i: 0, j: iTip, line: body },
      { i: iTip, j: rest[0], line: segment(end, b1) },
      { i: rest[0], j: rest[1], line: segment(b1, b2) },
    ];
    if (rest.length === 3) parts.push({ i: rest[1], j: rest[2], line: segment(b2, end) });
    return { kind: 'arrow', ...assemble(ps, parts) };
  }
  return null;
}

/**
 * A head drawn on its own, as a V whose point is at the end of a line drawn
 * before. `ends`: the ends of lines already on the page, each { x, y, dir }
 * with dir the way the line points as it reaches that end.
 */
export function arrowHead(pts, ends) {
  const ps = points(pts);
  if (ps.length < 3 || !ends.length) return null;
  const b = box(ps);
  const size = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  if (size < 8) return null;
  const idx = openCorners(ps, size);
  // A V: one corner, open up to 120°, as wide heads are drawn.
  if (idx.length !== 3 || turnAt(ps[idx[0]], ps[idx[1]], ps[idx[2]]) < (60 * Math.PI) / 180) return null;
  const tip = ps[idx[1]];
  const headLen = Math.max(dist(ps[idx[0]], tip), dist(ps[idx[2]], tip));
  const end = ends.reduce((best, e) => (dist(e, tip) < dist(best, tip) ? e : best));
  if (dist(end, tip) > Math.max(12, headLen * 0.5)) return null;
  const drawn = [ps[idx[0]], ps[idx[2]]];
  if (side(end.dir, end, drawn[0]) === side(end.dir, end, drawn[1])) return null;
  const [b1, b2] = barbs(end, end.dir, drawn);
  return { kind: 'arrowhead', ...assemble(ps, [
    { i: 0, j: idx[1], line: segment(b1, end) },
    { i: idx[1], j: idx[2], line: segment(end, b2) },
  ]) };
}

/** The ends of a stroke's line, as arrowHead wants them. */
export function lineEnds(pts) {
  const ps = points(pts);
  if (ps.length < 2) return [];
  return [
    { x: ps.at(-1).x, y: ps.at(-1).y, dir: heading(ps) },
    { x: ps[0].x, y: ps[0].y, dir: heading([...ps].reverse()) },
  ];
}
