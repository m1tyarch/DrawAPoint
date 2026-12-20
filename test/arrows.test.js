import { test } from 'node:test';
import assert from 'node:assert/strict';

import { arrow, arrowHead, lineEnds } from '../src/shapes.js';

let seed = 11;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
const along = (a, b, n) => Array.from({ length: n }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
// A path through the given corners, with a little wobble, as a stroke's pts.
function hand(corners, { wobble = 1.5, n = 12 } = {}) {
  const ps = corners.slice(1).flatMap((c, i) => along(corners[i], c, n)).concat([corners.at(-1)]);
  return ps.flatMap(([x, y], i) => [x + rand() * wobble * 2, y + rand() * wobble * 2, 0.4 + 0.3 * Math.sin(i / 7) ** 2]);
}
const xy = (pts) => Array.from({ length: pts.length / 3 }, (_, i) => ({ x: pts[i * 3], y: pts[i * 3 + 1], p: pts[i * 3 + 2] }));
const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
// The barbs of a result: the points of the head furthest from the tip, one either side.
function head(pts, tip) {
  const ps = xy(pts).filter((p) => d(p, tip) < 80);
  const up = ps.filter((p) => p.y < tip.y).reduce((a, p) => (d(p, tip) > d(a, tip) ? p : a));
  const down = ps.filter((p) => p.y > tip.y).reduce((a, p) => (d(p, tip) > d(a, tip) ? p : a));
  return [up, down];
}

test('one stroke, out to a barb and back: the barbs are made alike and the shaft straight', () => {
  // shaft to (300, 100); barbs drawn uneven: one long and steep, one short and wide
  const a = arrow(hand([[0, 103], [150, 97], [300, 100], [262, 70], [300, 101], [275, 140]]));
  assert.equal(a?.kind, 'arrow');
  const tip = { x: 300, y: 100 };
  const ps = xy(a.pts);
  const shaft = ps.filter((p) => p.x < 240);
  for (const p of shaft) near(p.y, shaft[0].y + ((shaft.at(-1).y - shaft[0].y) * (p.x - shaft[0].x)) / (shaft.at(-1).x - shaft[0].x || 1), 0.05, 'shaft straight');
  const [up, down] = head(a.pts, ps.find((p) => p.x === Math.max(...ps.map((q) => q.x))));
  const t = ps.reduce((m, p) => (p.x > m.x ? p : m));
  near(d(up, t), d(down, t), 0.5, 'barbs as long as each other');
  near(Math.abs(up.y - t.y), Math.abs(down.y - t.y), 0.5, 'and as wide');
  near(up.x, down.x, 0.5, 'set evenly about the shaft');
  near(d(t, tip), 0, 4, 'the point where the shaft ends');
  assert.ok(up.x < t.x && down.x < t.x, 'the barbs point back along the shaft');
  // drawn: (262, 70) and (275, 140) from (300, 100): lengths 48.4 and 47.2, angles 38.3° and 58.0°
  near((d(up, t) + d(down, t)) / 2, (Math.hypot(38, 30) + Math.hypot(25, 40)) / 2, 3, 'as long as the hand drew them, on average');
  const spread = (Math.atan2(Math.abs(up.y - t.y), t.x - up.x) + Math.atan2(Math.abs(down.y - t.y), t.x - down.x)) / 2;
  near(spread * 180 / Math.PI, (Math.atan2(30, 38) + Math.atan2(40, 25)) / 2 * 180 / Math.PI, 4, 'as wide, on average');
  assert.equal(a.from.length, a.pts.length);
  const pr = ps.map((p) => p.p);
  assert.ok(Math.max(...pr) - Math.min(...pr) > 0.1, 'the hand\'s pressure is kept');
});

test('an arrow pointing left has its barbs behind it too', () => {
  const a = arrow(hand([[300, 103], [150, 97], [0, 100], [38, 70], [0, 101], [25, 140]]));
  assert.equal(a?.kind, 'arrow');
  const ps = xy(a.pts);
  const t = ps.reduce((m, p) => (p.x < m.x ? p : m));
  const [up, down] = head(a.pts, t);
  assert.ok(up.x > t.x && down.x > t.x, 'the barbs point back along the shaft');
});

test('a curved shaft stays as drawn; only the head is made clear', () => {
  const curve = Array.from({ length: 30 }, (_, k) => [k * 10, 100 - Math.sin((k / 29) * Math.PI) * 60]);
  const tip = curve.at(-1);
  const raw = hand([...curve, [tip[0] - 30, tip[1] - 30], tip, [tip[0] - 35, tip[1] + 25]], { n: 4, wobble: 0.5 });
  const a = arrow(raw);
  assert.equal(a?.kind, 'arrow');
  const n = 29 * 4; // points along the shaft
  for (let i = 0; i < n * 3; i++) near(a.pts[i], raw[i], 0.01, `shaft untouched at ${i}`);
});

test('a triangle head is made even too', () => {
  const a = arrow(hand([[0, 100], [300, 100], [265, 75], [268, 130], [300, 100]]));
  assert.equal(a?.kind, 'arrow');
  const ps = xy(a.pts), t = { x: 300, y: 100 };
  const [up, down] = head(a.pts, ps.reduce((m, p) => (p.x > m.x ? p : m)));
  near(Math.abs(up.y - t.y), Math.abs(down.y - t.y), 1, 'even about the shaft');
});

test('a head drawn on its own lands on the end of the line before it', () => {
  const line = hand([[0, 0], [200, 200]], { n: 30 });
  const v = hand([[160, 185], [204, 197], [180, 150]], { n: 10 });
  const h = arrowHead(v, lineEnds(line));
  assert.equal(h?.kind, 'arrowhead');
  const ps = xy(h.pts);
  const tip = ps.reduce((m, p) => (p.x + p.y > m.x + m.y ? p : m));
  const end = lineEnds(line)[0];
  near(d(tip, end), 0, 0.5, 'point on the line\'s end');
  assert.ok(ps[0].x + ps[0].y < tip.x + tip.y && ps.at(-1).x + ps.at(-1).y < tip.x + tip.y, 'barbs point back along the line');
  const [a, b] = [ps[0], ps.at(-1)];
  near(d(a, tip), d(b, tip), 0.5, 'barbs alike');
  // The line's direction is read from a trembling hand: within about 3°, 2 units at this size.
  near(a.x - tip.x - (a.y - tip.y), -(b.x - tip.x - (b.y - tip.y)), 2, 'mirror images about the line');
  assert.equal(arrowHead(v, lineEnds(hand([[0, 0], [120, 120]], { n: 30 }))), null, 'in line with a line but far from its end: left alone');
});

test('what only looks a little like an arrow is left alone', () => {
  assert.equal(arrow(hand([[0, 0], [200, 0], [40, 60], [240, 60]])), null, 'a Z');
  assert.equal(arrow(hand([[0, 0], [200, 0], [40, -60], [180, 80]])), null, 'a loop back, longer than the line it left');
  assert.equal(arrow(hand([[0, 0], [100, 0], [100, 100]])), null, 'a corner');
  assert.equal(arrow(hand([[0, 0], [200, 0], [170, -30]])), null, 'one barb only');
  assert.equal(arrow(hand([[0, 0], [200, 0], [170, -30], [200, 0], [170, -28]])), null, 'both barbs on one side');
  assert.equal(arrowHead(hand([[0, 0], [50, 50], [100, 0]]), []), null, 'a V with no line');
});
