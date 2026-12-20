import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createView, toWorld, toScreen, zoomAt, fitBox, frameFor, MIN_SCALE, MAX_SCALE } from '../src/view.js';
import { sampleStroke, traceSamples, samplesHit, radiusFor, samplesPrefix, samplesLength, straighten } from '../src/ink.js';
import { createHistory } from '../src/history.js';
import {
  createDoc, addStroke, removeStrokes, addImage, removeImage, placedImage,
  clearDoc, strokesAt, imageAt, contentBox,
} from '../src/scene.js';
import { nearestPigment, colorOf } from '../src/pigments.js';
import { fromLegacy } from '../src/legacy.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

// --- view ----------------------------------------------------------------

test('screen and world are inverse', () => {
  const v = { x: 120, y: -40, scale: 2.5 };
  const w = toWorld(v, 300, 200);
  const s = toScreen(v, w.x, w.y);
  near(s.x, 300); near(s.y, 200);
});

test('zoom keeps the point under the cursor still', () => {
  const v = { x: 50, y: 80, scale: 1 };
  const before = toWorld(v, 400, 300);
  const z = zoomAt(v, 3, 400, 300);
  const after = toWorld(z, 400, 300);
  near(before.x, after.x); near(before.y, after.y);
});

test('zoom is clamped', () => {
  assert.equal(zoomAt(createView(), 1000, 0, 0).scale, MAX_SCALE);
  assert.equal(zoomAt(createView(), 0.0001, 0, 0).scale, MIN_SCALE);
});

test('fit centres content and never magnifies past 100%', () => {
  const v = fitBox({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 1000, 800);
  assert.equal(v.scale, 1);
  const c = toScreen(v, 5, 5);
  near(c.x, 500); near(c.y, 400);
  const big = fitBox({ minX: 0, minY: 0, maxX: 4000, maxY: 1000 }, 1000, 800, 50);
  near(big.scale, 900 / 4000);
});

test('a saved picture frames the drawing with a margin', () => {
  const f = frameFor({ minX: 100, minY: -50, maxX: 300, maxY: 50 }, { margin: 40, ratio: 2 });
  assert.deepEqual([f.w, f.h, f.ratio], [280, 180, 2]);
  const corner = toScreen(f.view, 100, -50);
  assert.deepEqual([corner.x, corner.y], [40, 40]);
});

test('a huge drawing is saved at a lower ratio, never past canvas limits', () => {
  const f = frameFor({ minX: 0, minY: 0, maxX: 20000, maxY: 3000 }, { margin: 0, ratio: 2 });
  assert.ok(f.w * f.ratio <= 8192 + 1e-6);
  assert.ok(f.w * f.h * f.ratio ** 2 <= 16e6 + 1);
});

// --- ink -----------------------------------------------------------------

const line = (n, step = 4, p = 1) => Array.from({ length: n }, (_, i) => [i * step, 0, p]).flat();

test('a single point is a dot of the pressure radius', () => {
  const s = sampleStroke([5, 6, 1], 10);
  assert.deepEqual(s, [{ x: 5, y: 6, r: 5 }]);
});

test('samples start and end exactly at the drawn ends', () => {
  const s = sampleStroke(line(10), 6);
  near(s[0].x, 0); near(s.at(-1).x, 36);
});

test('a long straight segment stays solid', () => {
  // Neighbouring discs must overlap, or the line would show beads.
  const s = sampleStroke([0, 0, 1, 100, 0, 1], 10, { pen: true });
  for (let i = 1; i < s.length; i++) {
    assert.ok(s[i].x - s[i - 1].x < s[i].r, `gap at ${i}`);
    near(s[i].y, 0);
  }
});

test('mouse strokes taper at both ends once finished, not while drawn', () => {
  const pts = line(40);
  const done = sampleStroke(pts, 8, { done: true });
  const live = sampleStroke(pts, 8, { done: false });
  const mid = done[done.length >> 1].r;
  assert.ok(done[0].r < mid * 0.5, 'start tapers');
  assert.ok(done.at(-1).r < mid * 0.5, 'end tapers when done');
  assert.ok(live.at(-1).r === mid, 'end stays full while drawing');
});

test('pen strokes follow pressure without artificial taper', () => {
  const s = sampleStroke(line(20, 4, 1), 8, { pen: true });
  assert.ok(s.every((p) => p.r === radiusFor(8, 1)));
  assert.ok(radiusFor(8, 0.1) < radiusFor(8, 1));
});

test('jittery pressure becomes a calm width', () => {
  const pts = Array.from({ length: 40 }, (_, i) => [i * 3, 0, i % 2 ? 1 : 0.2]).flat();
  const s = sampleStroke(pts, 10, { pen: true });
  // Raw input jumps 80% of the radius at every point; smoothed, under 10%.
  for (let i = 1; i < s.length; i++) assert.ok(Math.abs(s[i].r - s[i - 1].r) < 0.5, `jump at ${i}`);
});

test('pixel steps of a mouse are ironed out', () => {
  // A gentle slope as a mouse reports it: whole pixels, so a staircase.
  const pts = Array.from({ length: 80 }, (_, i) => [i, Math.round(i * 0.3), 1]).flat();
  const s = sampleStroke(pts, 8);
  const off = (p) => Math.abs(p.y - p.x * 0.3);
  const inner = s.filter((p) => p.x > 8 && p.x < 71);
  assert.ok(Math.max(...inner.map(off)) < 0.2, 'stays close to the true line');
});

test('a fast circle in whole pixels: less wobble, same size', () => {
  // A quick mouse: points 8px apart, each rounded to the pixel.
  const pts = [], wobble = [];
  for (let i = 0; i < 70; i++) {
    const a = (i / 69) * Math.PI * 2.1 - 1;
    const x = Math.round(Math.cos(a) * 90), y = Math.round(Math.sin(a) * 90);
    pts.push(x, y, 1);
    wobble.push(Math.hypot(x, y) - 90);
  }
  const off = sampleStroke(pts, 18).slice(15, -15).map((p) => Math.hypot(p.x, p.y) - 90);
  const mean = (a) => a.reduce((x, y) => x + y) / a.length;
  const spread = (a) => Math.sqrt(mean(a.map((v) => (v - mean(a)) ** 2)));
  assert.ok(spread(off) < spread(wobble) * 0.75, `wobble ${spread(off)} vs ${spread(wobble)}`);
  assert.ok(Math.abs(mean(off)) < 0.25, `shrank by ${mean(off)}`);
});

// Records an outline as polygons, arcs flattened, like a canvas would fill it.
function record(samples) {
  const polys = [];
  const rec = {
    moveTo(x, y) { polys.push([[x, y]]); },
    lineTo(x, y) { polys.at(-1).push([x, y]); },
    arc(cx, cy, r, a0, a1) {
      for (let k = 0; k <= 24; k++) {
        const a = a0 + ((a1 - a0) * k) / 24;
        polys.at(-1).push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
    },
    closePath() {},
  };
  traceSamples(rec, samples);
  return polys;
}

const area = (q) => q.reduce((sum, [x1, y1], i) => {
  const [x2, y2] = q[(i + 1) % q.length];
  return sum + x1 * y2 - x2 * y1;
}, 0) / 2;

function winding(polys, x, y) {
  let w = 0;
  for (const q of polys) {
    for (let i = 0; i < q.length; i++) {
      const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % q.length];
      if (y1 <= y) { if (y2 > y && (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1) > 0) w++; }
      else if (y2 <= y && (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1) < 0) w--;
    }
  }
  return w;
}

test('outline sub-paths all wind the same way, so one fill is their union', () => {
  const samples = sampleStroke([0, 0, 1, 30, 20, 1, 0, 40, 1, 40, 40, 0.3], 12);
  for (const q of record(samples)) assert.ok(area(q) > 0, `sub-path winds backwards: ${area(q)}`);
});

test('no holes: a thick hairpin and a tight spiral are solid along their spine', () => {
  const hairpin = [0, 0, 1, 60, 0, 1, 61, 3, 1, 0, 6, 1];
  const spiral = [];
  for (let i = 0; i < 80; i++) { const a = i * 0.35, r = 4 + i * 0.25; spiral.push(Math.cos(a) * r, Math.sin(a) * r, 1); }
  for (const pts of [hairpin, spiral]) {
    const samples = sampleStroke(pts, 18);
    const polys = record(samples);
    for (const s of samples) {
      assert.notEqual(winding(polys, s.x + 0.01, s.y + 0.013), 0, `hole at ${s.x.toFixed(1)},${s.y.toFixed(1)}`);
    }
  }
});

test('the outline stays light: a long stroke is one polygon, not a disc per sample', () => {
  const pts = Array.from({ length: 60 }, (_, i) => [i * 2, Math.sin(i / 5) * 6, 0.8]).flat();
  const polys = record(sampleStroke(pts, 4));
  assert.ok(polys.length <= 3, `${polys.length} sub-paths`);
});

test('hit testing respects thickness', () => {
  const s = sampleStroke(line(10), 10, { pen: true });
  assert.ok(samplesHit(s, 20, 4.9, 0));
  assert.ok(!samplesHit(s, 20, 6, 0));
  assert.ok(samplesHit(s, 20, 6, 1.5));
});

test('a stroke can be shown in part, cut smoothly along its length', () => {
  const s = sampleStroke(line(26), 6, { pen: true }); // 100 units long
  near(samplesLength(s), 100, 1e-6);
  assert.equal(samplesPrefix(s, 1), s);
  assert.deepEqual(samplesPrefix(s, 0), []);
  const half = samplesPrefix(s, 0.5);
  near(half.at(-1).x, 50, 1e-6);
  near(samplesLength(half), 50, 1e-6);
  near(samplesPrefix(s, 0.123).at(-1).x, 12.3, 1e-6);
});

test('a wobbly path laid straight keeps its ends and its pressures', () => {
  const pts = [0, 0, 0.2, 30, 9, 0.9, 60, -7, 0.5, 100, 40, 0.3];
  const out = straighten(pts);
  assert.equal(out.length, pts.length);
  assert.deepEqual(out.slice(0, 2), [0, 0]);
  assert.deepEqual(out.slice(-3, -1), [100, 40]);
  assert.deepEqual([out[2], out[5], out[8], out[11]], [0.2, 0.9, 0.5, 0.3]);
  for (let i = 1; i < 4; i++) {
    near(out[i * 3 + 1] / out[i * 3], 0.4, 1e-9); // on the line y = 0.4x
    assert.ok(out[i * 3] > out[i * 3 - 3], 'in order along the line');
  }
});

test('a nearly level, upright or diagonal line is set exactly so', () => {
  const level = straighten([0, 0, 1, 50, 3, 1, 100, 5, 1]); // under 3°
  assert.equal(level.at(-2), 0);
  near(level.at(-3), Math.hypot(100, 5), 1e-9);
  const upright = straighten([0, 0, 1, -4, 100, 1]);
  assert.equal(upright.at(-3), 0);
  const diag = straighten([0, 0, 1, 100, 106, 1]);
  near(diag.at(-3), diag.at(-2), 1e-9);
  const free = straighten([0, 0, 1, 100, 20, 1]); // 11°: left as drawn
  assert.deepEqual(free.slice(-3, -1), [100, 20]);
});

// --- history and document -------------------------------------------------

const stroke = (x, pigment = 'ink') => ({ id: `s${x}`, pigment, size: 4, pen: true, pts: [x, 0, 1, x + 10, 0, 1] });

test('undo and redo walk the document back and forth', () => {
  const doc = createDoc();
  const h = createHistory();
  const a = stroke(0), b = stroke(100);
  h.push(addStroke(doc, a));
  h.push(addStroke(doc, b));
  h.undo();
  assert.deepEqual(doc.strokes, [a]);
  h.redo();
  assert.deepEqual(doc.strokes, [a, b]);
  assert.equal(h.canRedo, false);
});

test('a new change clears redo', () => {
  const doc = createDoc();
  const h = createHistory();
  h.push(addStroke(doc, stroke(0)));
  h.undo();
  h.push(addStroke(doc, stroke(5)));
  assert.equal(h.canRedo, false);
});

test('one erase gesture is one undo step, restoring original order', () => {
  const doc = createDoc();
  const h = createHistory();
  const s = [0, 100, 200, 300].map((x) => stroke(x));
  s.forEach((x) => h.push(addStroke(doc, x)));
  h.push(removeStrokes(doc, [s[2], s[0]]));
  assert.deepEqual(doc.strokes, [s[1], s[3]]);
  h.undo();
  assert.deepEqual(doc.strokes, s);
  h.redo();
  assert.deepEqual(doc.strokes, [s[1], s[3]]);
});

test('eraser finds only strokes it touches', () => {
  const doc = createDoc();
  const a = stroke(0), b = stroke(100);
  addStroke(doc, a); addStroke(doc, b);
  assert.deepEqual(strokesAt(doc, 5, 1, 2), [a]);
  assert.deepEqual(strokesAt(doc, 50, 0, 2), []);
});

test('pictures: add, move, remove and clear are all undoable', () => {
  const doc = createDoc();
  const h = createHistory();
  const img = { id: 'i', x: 0, y: 0, w: 100, h: 50, nw: 100, nh: 50 };
  h.push(addImage(doc, img));
  assert.equal(imageAt(doc, 50, 25), img);
  const before = { x: 0, y: 0, w: 100, h: 50 };
  Object.assign(img, { x: 10, y: 20, w: 200, h: 100 });
  h.push(placedImage(img, before));
  h.undo();
  assert.deepEqual({ x: img.x, y: img.y, w: img.w, h: img.h }, before);
  h.redo();
  assert.equal(img.w, 200);
  h.push(removeImage(doc, img));
  assert.equal(doc.images.length, 0);
  h.undo();
  assert.deepEqual(doc.images, [img]);
  addStroke(doc, stroke(0));
  h.push(clearDoc(doc));
  assert.equal(contentBox(doc), null);
  h.undo();
  assert.equal(doc.strokes.length, 1);
  assert.equal(doc.images.length, 1);
});

// --- palette and old drawings ----------------------------------------------

test('every pigment has a colour in both themes', () => {
  assert.notEqual(colorOf('ink', 'dark'), colorOf('ink', 'light'));
  assert.equal(colorOf('nonsense', 'dark'), colorOf('ink', 'dark'));
});

test('old colours map to the nearest pigment', () => {
  assert.equal(nearestPigment('#ffffff'), 'ink');
  assert.equal(nearestPigment('#0f172a'), 'ink');
  assert.equal(nearestPigment('#ef4444'), 'cinnabar');
  assert.equal(nearestPigment('#3b82f6'), 'indigo');
  assert.equal(nearestPigment('garbage'), 'ink');
});

test('old saves are converted, junk is skipped', () => {
  const out = fromLegacy({
    camera: { panX: 10, panY: 20, scale: 1.5 },
    strokes: [
      { color: '#ffffff', size: 5, points: [{ x: 1, y: 2, p: 0.5 }, { x: 3, y: 4, p: 1 }] },
      { color: '#fff', size: 5, points: [] },
    ],
    images: [
      { x: 0, y: 0, width: 10, height: 20, src: 'data:image/png;base64,AAAA' },
      { src: 'javascript:alert(1)' },
    ],
  });
  assert.equal(out.strokes.length, 1);
  assert.deepEqual(out.strokes[0].pts, [1, 2, 1, 3, 4, 1]);
  assert.equal(out.images.length, 1);
  assert.equal(out.images[0].nw, 10);
  assert.deepEqual(out.view, { x: 10, y: 20, scale: 1.5 });
  assert.deepEqual(fromLegacy(null), { strokes: [], images: [], view: null });
});
