import { test } from 'node:test';
import assert from 'node:assert/strict';

import { recognize } from '../src/shapes.js';

// A shape as a hand draws it: wobble, uneven pace, a start and end that do not quite meet.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
function hand(points, { wobble = 2, gap = 6, close = true } = {}) {
  const out = [];
  points.forEach(([x, y], i) => out.push(x + rand() * wobble * 2, y + rand() * wobble * 2, 0.4 + 0.4 * Math.sin(i / 9) ** 2));
  if (close) out.push(out[0] + gap, out[1] + gap * 0.5, 0.3);
  return out;
}
const along = (a, b, n) => Array.from({ length: n }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
const polygon = (vs, n = 25) => vs.flatMap((v, i) => along(v, vs[(i + 1) % vs.length], n));
const ellipse = (cx, cy, a, b, n = 90, tilt = 0) => Array.from({ length: n }, (_, k) => {
  const t = (2 * Math.PI * k) / n, u = a * Math.cos(t), v = b * Math.sin(t);
  return [cx + u * Math.cos(tilt) - v * Math.sin(tilt), cy + u * Math.sin(tilt) + v * Math.cos(tilt)];
});
const xy = (pts) => Array.from({ length: pts.length / 3 }, (_, i) => ({ x: pts[i * 3], y: pts[i * 3 + 1], p: pts[i * 3 + 2] }));
const extent = (pts) => { const ps = xy(pts); return { minX: Math.min(...ps.map((p) => p.x)), maxX: Math.max(...ps.map((p) => p.x)), minY: Math.min(...ps.map((p) => p.y)), maxY: Math.max(...ps.map((p) => p.y)) }; };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

test('a wobbly circle becomes a true one, round its centre', () => {
  const s = recognize(hand(ellipse(200, 150, 80, 76)));
  assert.equal(s?.kind, 'circle');
  for (const p of xy(s.pts)) near(Math.hypot(p.x - 200, p.y - 150), 78, 4, 'radius');
});

test('a long oval stays an ellipse, not a rectangle or a circle', () => {
  const s = recognize(hand(ellipse(300, 200, 140, 60)));
  assert.equal(s?.kind, 'ellipse');
  const e = extent(s.pts);
  near(e.maxX - e.minX, 280, 14, 'width'); near(e.maxY - e.minY, 120, 10, 'height');
  near(e.minY + e.maxY, 400, 2, 'set level, not tilted');
});

test('a slightly leaning rectangle is set level, with straight sides', () => {
  const lean = (3 * Math.PI) / 180;
  const r = [[0, 0], [240, 0], [240, 120], [0, 120]].map(([x, y]) => [100 + x * Math.cos(lean) - y * Math.sin(lean), 100 + x * Math.sin(lean) + y * Math.cos(lean)]);
  const s = recognize(hand(polygon(r)));
  assert.equal(s?.kind, 'rectangle');
  const xs = new Set(xy(s.pts).map((p) => Math.round(p.x))), ys = new Set(xy(s.pts).map((p) => Math.round(p.y)));
  const e = extent(s.pts);
  const onSide = xy(s.pts).every((p) => [e.minX, e.maxX].some((v) => Math.abs(p.x - v) < 0.05) || [e.minY, e.maxY].some((v) => Math.abs(p.y - v) < 0.05));
  assert.ok(onSide, 'every point lies on a level or upright side');
  near(e.maxX - e.minX, 240, 12, 'width'); near(e.maxY - e.minY, 120, 12, 'height');
  assert.ok(xs.size > 10 && ys.size > 10);
});

test('a nearly square rectangle becomes a square; a triangle keeps its corners', () => {
  const sq = recognize(hand(polygon([[0, 0], [150, 0], [150, 142], [0, 142]])));
  assert.equal(sq?.kind, 'square');
  const e = extent(sq.pts);
  near(e.maxX - e.minX, e.maxY - e.minY, 0.1, 'equal sides');
  const tri = recognize(hand(polygon([[100, 0], [200, 170], [0, 170]], 30)));
  assert.equal(tri?.kind, 'triangle');
  const corner = (x, y) => xy(tri.pts).some((p) => Math.hypot(p.x - x, p.y - y) < 8);
  assert.ok(corner(100, 0) && corner(200, 170) && corner(0, 170), 'corners where they were drawn');
});

test('a wobbly line becomes straight; the result keeps the hand\'s start, way round and pressure', () => {
  const pts = []; along([0, 0], [300, 160], 60).forEach(([x, y], i) => pts.push(x + rand() * 3, y + rand() * 3, 0.3 + i / 100));
  pts.push(300, 160, 0.9);
  const line = recognize(pts);
  assert.equal(line?.kind, 'line');
  const c = recognize(hand(ellipse(200, 150, 80, 78)));
  const ps = xy(c.pts);
  near(ps[0].x, ps.at(-1).x, 1e-9, 'closed'); near(ps[0].y, ps.at(-1).y, 1e-9, 'closed');
  assert.ok(Math.hypot(ps[0].x - 280, ps[0].y - 150) < 8, 'starts where the hand started');
  assert.ok(ps[5].y > ps[0].y, 'goes the way the hand went');
  const backwards = hand(ellipse(200, 150, 80, 78).reverse());
  const bs = xy(recognize(backwards).pts);
  assert.ok(bs[5].y < bs[0].y, 'drawn the other way round, it goes the other way');
  const pressures = ps.map((p) => p.p);
  assert.ok(Math.max(...pressures) - Math.min(...pressures) > 0.3, 'pressure still varies');
  assert.equal(c.from.length, c.pts.length, 'the hand\'s own path, point for point, for showing the change');
  const lapped = xy(recognize(hand(ellipse(200, 150, 80, 78)), { overlap: 40 }).pts);
  let run = 0; for (let i = 1; i < lapped.length; i++) run += Math.hypot(lapped[i].x - lapped[i - 1].x, lapped[i].y - lapped[i - 1].y);
  near(run, 2 * Math.PI * 79 + 40, 6, 'runs on past its start by the overlap');
  near(Math.hypot(lapped.at(-1).x - 200, lapped.at(-1).y - 150), 79, 3, 'still on the circle');
});

test('what is not clearly a shape is left alone', () => {
  assert.equal(recognize(hand(ellipse(0, 0, 80, 80, 90).slice(0, 60), { close: false })), null, 'an open arc');
  const scribble = []; for (let i = 0; i < 80; i++) scribble.push(Math.sin(i * 0.7) * 60 + i * 2, Math.cos(i * 1.3) * 50, 0.5);
  assert.equal(recognize(scribble), null, 'a scribble');
  const star = Array.from({ length: 10 }, (_, k) => { const r = k % 2 ? 40 : 100, t = (Math.PI * 2 * k) / 10; return [r * Math.cos(t), r * Math.sin(t)]; });
  assert.equal(recognize(hand(polygon(star, 10))), null, 'a star');
  assert.equal(recognize([0, 0, 1, 2, 1, 1, 3, 0, 1]), null, 'a dot');
});

test('a heart is left a heart; a pentagon is made a pentagon; a line drawn back over itself is left', () => {
  const heart = Array.from({ length: 100 }, (_, k) => { const t = (k / 100) * 2 * Math.PI; return [16 * Math.sin(t) ** 3 * 5, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * 5]; });
  assert.equal(recognize(hand(heart)), null, 'a heart');
  const penta = Array.from({ length: 5 }, (_, k) => [100 * Math.cos((2 * Math.PI * k) / 5), 100 * Math.sin((2 * Math.PI * k) / 5)]);
  assert.equal(recognize(hand(polygon(penta)))?.kind, 'pentagon');
  const back = []; for (let i = 0; i <= 40; i++) back.push(i * 5, 0, 0.5); for (let i = 40; i >= 20; i--) back.push(i * 5, 2, 0.5);
  assert.equal(recognize(back), null, 'back over itself');
});
