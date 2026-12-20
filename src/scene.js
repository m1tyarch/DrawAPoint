// The document: strokes and pictures in world coordinates, and the changes
// that can be made to it. Every change is applied at once and returns the
// history entry that can take it back.
//
// stroke: { id, pigment, size, pen, pts: [x, y, pressure, …] }
// image:  { id, x, y, w, h, nw, nh, blob }   nw×nh is the picture's own size

import { sampleStroke, samplesBox, samplesHit } from './ink.js';

export function createDoc() {
  return { strokes: [], images: [] };
}

let counter = 0;
export function newId(prefix) {
  counter = (counter + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

// Strokes never change after they are drawn, so their shape is computed once.
const shapes = new WeakMap();

export function shapeOf(stroke) {
  let shape = shapes.get(stroke);
  if (!shape) {
    const samples = sampleStroke(stroke.pts, stroke.size, { pen: stroke.pen, done: true });
    shape = { samples, box: samplesBox(samples) };
    shapes.set(stroke, shape);
  }
  return shape;
}

export function imageBox(img) {
  return { minX: img.x, minY: img.y, maxX: img.x + img.w, maxY: img.y + img.h };
}

export function boxesTouch(a, b) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** The box around everything, or null on an empty page. */
export function contentBox(doc) {
  const boxes = [...doc.strokes.map((s) => shapeOf(s).box), ...doc.images.map(imageBox)];
  if (boxes.length === 0) return null;
  return boxes.reduce((u, b) => ({
    minX: Math.min(u.minX, b.minX), minY: Math.min(u.minY, b.minY),
    maxX: Math.max(u.maxX, b.maxX), maxY: Math.max(u.maxY, b.maxY),
  }));
}

/** Strokes touched by a disc at (x, y) of radius r. */
export function strokesAt(doc, x, y, r) {
  const probe = { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
  return doc.strokes.filter((s) => {
    const { samples, box } = shapeOf(s);
    return boxesTouch(probe, box) && samplesHit(samples, x, y, r);
  });
}

/** The topmost picture under (x, y). */
export function imageAt(doc, x, y, pad = 0) {
  for (let i = doc.images.length - 1; i >= 0; i--) {
    const m = doc.images[i];
    if (x >= m.x - pad && x <= m.x + m.w + pad && y >= m.y - pad && y <= m.y + m.h + pad) return m;
  }
  return null;
}

// --- Changes -------------------------------------------------------------

export function addStroke(doc, stroke) {
  doc.strokes.push(stroke);
  return {
    undo: () => remove(doc.strokes, stroke),
    redo: () => doc.strokes.push(stroke),
  };
}

/** Removes several strokes as one step; undo puts each back in its place. */
export function removeStrokes(doc, strokes) {
  const gone = strokes
    .map((s) => ({ s, at: doc.strokes.indexOf(s) }))
    .filter((g) => g.at !== -1)
    .sort((a, b) => a.at - b.at);
  const set = new Set(gone.map((g) => g.s));
  const cut = () => { doc.strokes = doc.strokes.filter((s) => !set.has(s)); };
  cut();
  return {
    undo: () => { for (const g of gone) doc.strokes.splice(g.at, 0, g.s); },
    redo: cut,
  };
}

export function addImage(doc, img) {
  doc.images.push(img);
  return {
    undo: () => remove(doc.images, img),
    redo: () => doc.images.push(img),
  };
}

export function removeImage(doc, img) {
  const at = doc.images.indexOf(img);
  remove(doc.images, img);
  return {
    undo: () => doc.images.splice(at, 0, img),
    redo: () => remove(doc.images, img),
  };
}

/** Records a move or resize that already happened, from `before` to where it is now. */
export function placedImage(img, before) {
  const after = { x: img.x, y: img.y, w: img.w, h: img.h };
  return {
    undo: () => Object.assign(img, before),
    redo: () => Object.assign(img, after),
  };
}

/** One stroke in place of another, where it lay. */
export function replaceStroke(doc, before, after) {
  const swap = (a, b) => { const i = doc.strokes.indexOf(a); if (i !== -1) doc.strokes[i] = b; };
  swap(before, after);
  return { undo: () => swap(after, before), redo: () => swap(before, after) };
}

/** Strokes and pictures that arrive together, as one change. */
export function addAll(doc, strokes, images) {
  const add = () => { doc.strokes.push(...strokes); doc.images.push(...images); };
  add();
  return {
    undo: () => {
      doc.strokes = doc.strokes.filter((s) => !strokes.includes(s));
      doc.images = doc.images.filter((m) => !images.includes(m));
    },
    redo: add,
  };
}

export function clearDoc(doc) {
  const { strokes, images } = doc;
  doc.strokes = [];
  doc.images = [];
  return {
    undo: () => { doc.strokes = strokes; doc.images = images; },
    redo: () => { doc.strokes = []; doc.images = []; },
  };
}

function remove(list, item) {
  const i = list.indexOf(item);
  if (i !== -1) list.splice(i, 1);
}
