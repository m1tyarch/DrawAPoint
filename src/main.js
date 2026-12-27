// DrawAPoint: wiring the page, the hand and the tools together.

import { createRoom, endpoint, joinRoom, roomId } from './room.js';
import { createView, toWorld, toScreen, zoomAt, fitBox, MIN_SCALE, MAX_SCALE } from './view.js';
import { createHistory } from './history.js';
import {
  createDoc, newId, addStroke, removeStrokes, addImage, removeImage, placedImage,
  clearDoc, strokesAt, imageAt, contentBox, shapeOf, imageBox, boxesTouch, addAll, replaceStroke,
} from './scene.js';
import { PIGMENTS, colorOf, isPigment } from './pigments.js';
import { createRenderer, PAPER } from './render.js';
import { openStore } from './store.js';
import { keyOf } from './keys.js';
import { iconPath, iconParts } from './icons.js';
import { durationFor, frameOf, morphed } from './motion.js';
import { recognize, arrow, arrowHead, lineEnds } from './shapes.js';
import { samplesLength, straighten } from './ink.js';
import { withDrawing, drawingIn, packDrawing, unpackDrawing } from './drawing.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const selectionFrame = $('selection');
const zoomButton = $('zoom');
const brushToggle = $('brush-toggle');

const SIZES = [3, 8, 18];
const ERASER_RADIUS = 10;   // screen px
const HANDLE_REACH = 14;    // screen px around a corner that grabs it
const MAX_PICTURE = 4096;   // px; larger pictures are scaled down on arrival

// --- State ----------------------------------------------------------------

const prefs = { theme: 'dark', tool: 'pen', pigment: 'ink', size: 8 };
let doc = createDoc();
let view = createView();
let history = createHistory();
let selected = null;   // the picture being arranged
let loaded = false;
let room = null;
let roomEnded = false;
const endedPanel = $('room-ended');
let locked = false;
const itemId = prefix => room ? crypto.randomUUID() : newId(prefix);
const point = $('point');
let markerAnchor = null;
let markerTimer;
let gesture = null;    // what the pointer is doing right now
let penSeen = false;   // once a stylus is used, fingers move the page instead of drawing
let spaceHeld = false;
let eraserHold = null;
let pointerAt = null;  // last pointer position over the page, for pasting
const pointers = new Map();

const renderer = createRenderer($('paper'), $('live'));

// --- Painting -------------------------------------------------------------

let pageDirty = false;
let liveDirty = false;
let frame = 0;

/** Asks for a repaint on the next frame; many requests in one frame cost one paint. */
function paint({ page = true, live = false } = {}) {
  pageDirty ||= page;
  liveDirty ||= live;
  frame ||= requestAnimationFrame(draw);
}

function draw() {
  frame = 0;
  const now = performance.now();
  if (room?.finishFrame(now)) pageDirty = true;
  if (moving.length) {
    const before = moving.length;
    moving = moving.filter((m) => now < m.start + m.duration);
    if (moving.length !== before) pageDirty = true; // what came back now belongs to the page
    liveDirty = true;
  }
  if (pageDirty) {
    updatePaperMarker();
    const hidden = new Set(moving.filter((m) => m.dir === 'in' || m.kind === 'morph').map((m) => m.item));
    renderer.drawPage({ doc: room?.paper ?? doc, view, theme: prefs.theme, fading: gesture?.kind === 'erase' ? gesture.marked : null, hidden });
    placeSelection();
    const label = `${Math.round(view.scale * 100)}%`;
    if (zoomButton.textContent !== label) zoomButton.textContent = label;
  }
  if (liveDirty || (room && pageDirty)) {
    renderer.drawLive({
      peers: room?.live(view, prefs.theme, now),
      stroke: gesture?.kind === 'draw' ? gesture.stroke : null,
      moving: moving.map((m) => frameOf(m, now)),
      view, theme: prefs.theme,
    });
  }
  pageDirty = liveDirty = false;
  if (moving.length || room?.animating) paint({ page: false, live: true });
}

// Keep the marker on the paper until the view has been at rest for a second.
function updatePaperMarker() {
  clearTimeout(markerTimer);
  markerTimer = null;
  const show = !roomEnded && loaded && !doc.strokes.length && !doc.images.length;
  if (!show) markerAnchor = null;
  point.classList.toggle('visible', show && gesture?.kind !== 'draw');
  if (!show || gesture?.kind === 'draw') return;

  const cx = innerWidth / 2, cy = innerHeight / 2;
  markerAnchor ??= toWorld(view, cx, cy);
  const { x, y } = toScreen(view, markerAnchor.x, markerAnchor.y);
  point.style.left = x + 'px';
  point.style.top = y + 'px';
  if (gesture || Math.hypot(x - cx, y - cy) < 0.5) return;

  const timer = setTimeout(async () => {
    point.classList.remove('visible');
    await Promise.allSettled(point.getAnimations().map(animation => animation.finished));
    if (markerTimer !== timer) return; // The hand moved again during the fade.
    markerAnchor = null;
    updatePaperMarker();
  }, 1000);
  markerTimer = timer;
}

function fitCanvas() {
  renderer.resize(innerWidth, innerHeight, devicePixelRatio || 1);
  // Resizing a canvas wipes it: draw now, not next frame, so it never flashes empty.
  cancelAnimationFrame(frame);
  pageDirty = liveDirty = true;
  draw();
}

addEventListener('resize', fitCanvas);

// --- Saving ---------------------------------------------------------------

let store = null;
let saveTimer = 0;
let saving = false;
let saveAgain = false;
let saveFailed = false;

function changed() {
  updateHistoryButtons();
  paint();
  if (!room) scheduleSave();
}

function scheduleSave(delay = 500) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, delay);
}

async function save() {
  clearTimeout(saveTimer);
  if (!store) return;
  if (saving) { saveAgain = true; return; }
  saving = true;
  try {
    await store.save(doc, view);
    if (saveFailed) notice('Saved again.');
    saveFailed = false;
  } catch {
    if (!saveFailed) notice('Can’t save the drawing: the browser refused storage.', { stay: true });
    saveFailed = true;
  } finally {
    saving = false;
    if (saveAgain) { saveAgain = false; save(); }
  }
}

addEventListener('visibilitychange', () => { if (document.hidden) save(); });
addEventListener('pagehide', save);

function savePrefs() {
  try { localStorage.setItem('drawapoint.prefs', JSON.stringify(prefs)); } catch { /* private mode */ }
}

// --- Motion ---------------------------------------------------------------

let moving = []; // strokes winding up or drawing back in, pictures fading

function snapshot() {
  return { strokes: new Set(doc.strokes), images: new Set(doc.images) };
}

/** Animates what a change took away or brought back, compared with `before`. */
function animate(before, { alpha = 1, removalsOnly = false } = {}) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const now = performance.now();
  const after = snapshot();
  const seen = {
    minX: -view.x / view.scale, minY: -view.y / view.scale,
    maxX: (innerWidth - view.x) / view.scale, maxY: (innerHeight - view.y) / view.scale,
  };
  const next = [];
  const stroke = (s, dir) => {
    if (!boxesTouch(seen, shapeOf(s).box)) return; // nothing to see off screen
    const duration = durationFor(samplesLength(shapeOf(s).samples) * view.scale);
    next.push({ item: s, kind: 'stroke', dir, start: now, duration, alpha: dir === 'out' ? alpha : 1 });
  };
  const image = (m, dir) => {
    if (boxesTouch(seen, imageBox(m))) next.push({ item: m, kind: 'image', dir, start: now, duration: 180 });
  };
  for (const s of before.strokes) if (!after.strokes.has(s)) stroke(s, 'out');
  if (!removalsOnly) for (const s of after.strokes) if (!before.strokes.has(s)) stroke(s, 'in');
  for (const m of before.images) if (!after.images.has(m)) image(m, 'out');
  if (!removalsOnly) for (const m of after.images) if (!before.images.has(m)) image(m, 'in');
  // A page of thousands of strokes would only stutter; let it change at once.
  if (next.length > 400) return;
  if (removalsOnly) {
    if (!next.length) return;
    moving = [...moving, ...next].slice(-400);
  } else moving = next;
  paint({ live: true });
}

/** Ends every motion at once: a new change never waits for the last one. */
function settle() {
  if (!moving.length) return;
  moving = [];
  paint({ live: true });
}

// --- History --------------------------------------------------------------

function commit(entry, { clear = false, localStep = false } = {}) {
  history.push(room ? room.record(clear, localStep) : entry);
  staleUndo();
  changed();
}

// A notice's Undo means the change it names; once anything else changes, it
// would undo the wrong thing, so it goes.
function staleUndo() {
  if (!$('notice-action').hidden) $('notice').classList.remove('shown');
}

function undo() {
  if (roomEnded) return;
  cancelGesture();
  settle();
  const before = snapshot();
  const entry = history.undo();
  if (!entry) return;
  keepSelectionValid();
  staleUndo();
  if (entry.morph) morph(entry.morph.raw, entry.morph.to, entry.morph.from);
  else animate(before);
  changed();
}

function redo() {
  if (roomEnded) return;
  cancelGesture();
  settle();
  const before = snapshot();
  const entry = history.redo();
  if (!entry) return;
  keepSelectionValid();
  staleUndo();
  if (entry.morph) morph(entry.morph.shaped, entry.morph.from, entry.morph.to);
  else animate(before);
  changed();
}

function updateHistoryButtons() {
  $('undo').disabled = !history.canUndo;
  $('redo').disabled = !history.canRedo;
}

// --- Tools and brush --------------------------------------------------------

function buildPalette() {
  const wells = $('pigments');
  PIGMENTS.forEach((p, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pigment';
    b.dataset.pigment = p.id;
    b.setAttribute('role', 'radio');
    b.dataset.tip = `${p.name} (${i + 1})`;
    b.setAttribute('aria-label', p.name);
    b.addEventListener('click', () => { setPigment(p.id); closeBrush(); });
    wells.append(b);
  });
}

function activeTool() {
  return eraserHold ? 'eraser' : prefs.tool;
}

function showTool() {
  const tool = activeTool();
  for (const b of document.querySelectorAll('.tool')) b.setAttribute('aria-checked', b.dataset.tool === tool);
  updateCursor();
}

function setTool(tool) {
  eraserHold = null;
  prefs.tool = tool;
  showTool();
  savePrefs();
}

// Choosing a pigment or a size means the person wants to draw: hand them the pen.
function setPigment(id, { takePen = true } = {}) {
  prefs.pigment = isPigment(id) ? id : 'ink';
  for (const b of document.querySelectorAll('.pigment')) b.setAttribute('aria-checked', b.dataset.pigment === prefs.pigment);
  if (takePen && activeTool() !== 'pen') setTool('pen');
  paintSwatches();
  updateCursor();
  savePrefs();
}

function setSize(size, { takePen = true } = {}) {
  prefs.size = SIZES.includes(size) ? size : 8;
  for (const b of document.querySelectorAll('.size')) b.setAttribute('aria-checked', +b.dataset.size === prefs.size);
  if (takePen && activeTool() !== 'pen') setTool('pen');
  updateCursor();
  savePrefs();
}

function stepSize(dir) {
  const i = SIZES.indexOf(prefs.size);
  setSize(SIZES[Math.max(0, Math.min(SIZES.length - 1, i + dir))]);
}

function paintSwatches() {
  for (const b of document.querySelectorAll('.pigment')) b.style.setProperty('--c', colorOf(b.dataset.pigment, prefs.theme));
  brushToggle.style.setProperty('--c', colorOf(prefs.pigment, prefs.theme));
}

function setTheme(theme) {
  prefs.theme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = prefs.theme;
  document.querySelector('meta[name="theme-color"]').content = PAPER[prefs.theme];
  paintSwatches();
  updateCursor();
  paint({ live: true });
  savePrefs();
}

// The cursor is the brush itself: a drop of the pigment, as wide as the line it makes.
let cursorKey = '';
function updateCursor() {
  let css;
  if (gesture?.kind === 'pan' || gesture?.kind === 'pinch') css = 'grabbing';
  else if (spaceHeld || roomEnded) css = 'grab';
  else if (gesture?.kind === 'drag') css = 'move';
  else if (activeTool() === 'eraser') css = ringCursor(ERASER_RADIUS * 2, null);
  else if (activeTool() === 'pen') css = ringCursor(prefs.size * view.scale, colorOf(prefs.pigment, prefs.theme));
  else css = 'default';
  if (css !== cursorKey) {
    cursorKey = css;
    stage.style.cursor = css;
  }
}

function ringCursor(diameter, fill) {
  const d = Math.max(4, Math.min(64, diameter));
  const box = Math.ceil(d + 6);
  const c = box / 2;
  const edge = prefs.theme === 'dark' ? 'rgba(0,0,0,.55)' : 'rgba(255,255,255,.8)';
  const line = prefs.theme === 'dark' ? 'rgba(236,229,216,.85)' : 'rgba(43,38,33,.8)';
  const shape = fill
    ? `<circle cx="${c}" cy="${c}" r="${d / 2}" fill="${fill}" stroke="${edge}" stroke-width="1"/>`
    : `<circle cx="${c}" cy="${c}" r="${d / 2}" fill="none" stroke="${edge}" stroke-width="3"/><circle cx="${c}" cy="${c}" r="${d / 2}" fill="none" stroke="${line}" stroke-width="1.2"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${box}" height="${box}">${shape}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${c} ${c}, crosshair`;
}

// --- Camera ---------------------------------------------------------------

let glide = 0;

function setView(next) {
  view = next;
  updateCursor();
  paint({ live: gesture?.kind === 'draw' });
  scheduleSave(800);
}

/** Moves the camera smoothly, so the eye can follow where it went. */
function glideTo(target) {
  cancelAnimationFrame(glide);
  const from = view;
  const start = performance.now();
  const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260;
  // Glide the world point at the centre of the screen, and the scale geometrically,
  // so a zoom feels even and a pan travels in a straight line.
  const cx = innerWidth / 2, cy = innerHeight / 2;
  const a = toWorld(from, cx, cy), b = toWorld(target, cx, cy);
  const step = (now) => {
    const t = duration ? Math.min(1, (now - start) / duration) : 1;
    const e = 1 - (1 - t) ** 3;
    const scale = from.scale * (target.scale / from.scale) ** e;
    const wx = a.x + (b.x - a.x) * e, wy = a.y + (b.y - a.y) * e;
    setView({ x: cx - wx * scale, y: cy - wy * scale, scale });
    if (t < 1) glide = requestAnimationFrame(step);
  };
  glide = requestAnimationFrame(step);
}

function zoomBy(factor) {
  glideTo(zoomAt(view, view.scale * factor, innerWidth / 2, innerHeight / 2));
}

function resetZoom() {
  glideTo(zoomAt(view, 1, innerWidth / 2, innerHeight / 2));
}

function fitDrawing() {
  const box = contentBox(doc);
  glideTo(box ? fitBox(box, innerWidth, innerHeight) : { x: innerWidth / 2, y: innerHeight / 2, scale: 1 });
}

// --- Pictures -------------------------------------------------------------

function select(img) {
  if (selected === img) return;
  selected = img;
  paint();
}

function keepSelectionValid() {
  if (selected && !doc.images.includes(selected)) selected = null;
}

function placeSelection() {
  if (!selected) { selectionFrame.hidden = true; return; }
  const a = toScreen(view, selected.x, selected.y);
  selectionFrame.hidden = false;
  selectionFrame.style.transform = `translate(${a.x}px, ${a.y}px)`;
  selectionFrame.style.width = `${selected.w * view.scale}px`;
  selectionFrame.style.height = `${selected.h * view.scale}px`;
  selectionFrame.classList.toggle('below', a.y < 56);
}

function removeSelected() {
  if (!selected) return;
  const img = selected;
  selected = null;
  settle();
  const before = snapshot();
  commit(removeImage(doc, img));
  animate(before);
}

/** Which corner of the selected picture is under the screen point, if any. */
function cornerAt(sx, sy) {
  if (!selected) return null;
  const a = toScreen(view, selected.x, selected.y);
  const w = selected.w * view.scale, h = selected.h * view.scale;
  const corners = { nw: [a.x, a.y], ne: [a.x + w, a.y], se: [a.x + w, a.y + h], sw: [a.x, a.y + h] };
  for (const [name, [cx, cy]] of Object.entries(corners)) {
    if (Math.hypot(sx - cx, sy - cy) <= HANDLE_REACH) return name;
  }
  return null;
}

async function receivePicture(file, at) {
  if (locked || roomEnded) return;
  if (await receiveDrawing(file, at)) return;
  let blob = file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    notice('That picture couldn’t be opened.');
    return;
  }
  let nw = bitmap.width, nh = bitmap.height;
  if (Math.max(nw, nh) > MAX_PICTURE) {
    const k = MAX_PICTURE / Math.max(nw, nh);
    nw = Math.round(nw * k); nh = Math.round(nh * k);
    const c = document.createElement('canvas');
    c.width = nw; c.height = nh;
    c.getContext('2d').drawImage(bitmap, 0, 0, nw, nh);
    blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.92)) || blob;
  }
  bitmap.close?.();
  if (roomEnded) return;

  // Arrive at the pointer, at most 60% of the visible page, never larger than itself.
  const centre = toWorld(view, ...(at || [innerWidth / 2, innerHeight / 2]));
  const room = Math.min((innerWidth * 0.6) / view.scale / nw, (innerHeight * 0.6) / view.scale / nh, 1);
  const w = Math.max(24, Math.round(nw * room)), h = Math.max(24, Math.round(nh * room));
  const img = { id: itemId('i'), x: Math.round(centre.x - w / 2), y: Math.round(centre.y - h / 2), w, h, nw, nh, blob };

  renderer.decode(img, () => paint());
  selected = img;
  commit(addImage(doc, img));
}

// A picture saved here carries its drawing: given back, it returns as ink,
// set down where it was dropped, and drawn in before the eye.
async function receiveDrawing(file, at) {
  let drawing;
  try {
    const data = drawingIn(new Uint8Array(await file.arrayBuffer()));
    drawing = data && await unpackDrawing(data);
  } catch {
    return false;
  }
  if (roomEnded || !drawing || (!drawing.strokes.length && !drawing.images.length)) return false;

  const c = toWorld(view, ...(at || [innerWidth / 2, innerHeight / 2]));
  const strokes = drawing.strokes.map((st) => ({
    id: itemId('s'), ...st,
    pts: st.pts.map((v, i) => (i % 3 === 0 ? v + c.x : i % 3 === 1 ? v + c.y : v)),
  }));
  const images = drawing.images.map((m) => ({ id: itemId('i'), ...m, x: Math.round(m.x + c.x), y: Math.round(m.y + c.y) }));
  for (const img of images) renderer.decode(img, () => paint());

  select(null);
  settle();
  const before = snapshot();
  commit(addAll(doc, strokes, images));
  // Too big for the screen: step back to see all of it; otherwise watch it draw in.
  const box = contentBox({ strokes, images });
  const tl = toScreen(view, box.minX, box.minY), br = toScreen(view, box.maxX, box.maxY);
  if (tl.x < 0 || tl.y < 0 || br.x > innerWidth || br.y > innerHeight) glideTo(fitBox(box, innerWidth, innerHeight));
  else animate(before);
  return true;
}

// Browsers expose a pasted picture either as a file or only as a clipboard item.
function pictureIn(data) {
  const file = [...(data?.files || [])].find((f) => f.type.startsWith('image/'));
  if (file) return file;
  const item = [...(data?.items || [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'));
  return item?.getAsFile() || null;
}

addEventListener('paste', (e) => {
  const file = pictureIn(e.clipboardData);
  if (!file) return;
  e.preventDefault();
  receivePicture(file, pointerAt);
});

stage.addEventListener('dragover', (e) => {
  if (![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  stage.classList.add('dropping');
});

stage.addEventListener('dragleave', (e) => {
  if (e.target === stage || !stage.contains(e.relatedTarget)) stage.classList.remove('dropping');
});

stage.addEventListener('drop', (e) => {
  stage.classList.remove('dropping');
  const file = pictureIn(e.dataTransfer);
  if (!file) return;
  e.preventDefault();
  receivePicture(file, [e.clientX, e.clientY]);
});

$('remove-picture').addEventListener('pointerdown', (e) => e.stopPropagation());
$('remove-picture').addEventListener('click', removeSelected);

// --- The hand -------------------------------------------------------------

// Mice and fingers carry no pressure, so speed stands in for it: a quick
// movement leaves a thinner line, as a real pen would.
function pressureOf(e, prev) {
  if (e.pointerType === 'pen') return e.pressure > 0 ? e.pressure : (prev?.p ?? 0.5);
  if (!prev) return 1;
  const dt = Math.max(1, e.timeStamp - prev.t);
  const speed = Math.hypot(e.clientX - prev.sx, e.clientY - prev.sy) / dt; // px per ms
  const target = 1 - 0.5 * Math.min(1, speed / 3);
  return prev.p + (target - prev.p) * 0.3;
}

function addPoint(g, e) {
  const p = pressureOf(e, g.last);
  const w = toWorld(view, e.clientX, e.clientY);
  holdWatch(g, e);
  if (g.last) {
    // Ignore jitter smaller than a screen pixel; it only adds noise.
    if (Math.hypot(e.clientX - g.last.sx, e.clientY - g.last.sy) < 1) return;
  }
  g.path.push(round(w.x, 100), round(w.y, 100), round(p, 1000));
  g.last = { sx: e.clientX, sy: e.clientY, t: e.timeStamp, p };
  g.straight = e.shiftKey;
  shapeLine(g);
}

// Holding Shift lays the line straight, from where it began to the hand; let
// go of Shift and it follows the hand again. The path is kept either way.
function shapeLine(g) {
  if (g.snap) return; // made true already: it stays so
  g.stroke.pts = g.straight ? straighten(g.path).map((v, i) => round(v, i % 3 === 2 ? 1000 : 100)) : g.path;
}

function round(v, k) {
  return Math.round(v * k) / k;
}

function oneTimeHint(name, text) {
  const key = 'drawapoint.hint.' + name;
  let seen = false;
  try { seen = localStorage.getItem(key) === '1'; } catch { /* session only */ }
  function remember() {
    if (seen) return;
    seen = true;
    try { localStorage.setItem(key, '1'); } catch { /* session only */ }
  }
  return {
    remember,
    showWhen(matches) {
      if (seen || dock.inert || !matches() || $('notice').classList.contains('shown')) return;
      remember();
      notice(text, { hint: true });
    },
  };
}

// Like Apple Notes: draw a shape and hold still at the end, and it is made
// true; it flows from the hand's line into its own. Undo gives the hand's
// line back.
const holdHint = oneTimeHint('hold', 'Hold at the end to make it true');
const HOLD_MS = 500;
const HOLD_SLOP = 4; // screen px the hand may drift and still be holding

function holdWatch(g, e) {
  if (g.anchor && Math.hypot(e.clientX - g.anchor[0], e.clientY - g.anchor[1]) <= HOLD_SLOP) return;
  g.anchor = [e.clientX, e.clientY];
  clearTimeout(g.hold);
  g.hold = setTimeout(() => makeTrue(g), HOLD_MS);
}

function makeTrue(g) {
  if (gesture !== g || g.snap || g.straight) return;
  // A closed shape runs past its start by twice the ink's taper, to hide the join.
  const shape = recognize(g.path, { overlap: g.stroke.size * 5 })
    || arrow(g.path)
    || arrowHead(g.path, doc.strokes.slice(-50).flatMap((s) => lineEnds(s.pts))); // a head for a line drawn before
  if (!shape) return;
  const b = contentBox({ strokes: [{ ...g.stroke, pts: shape.pts }], images: [] });
  if (Math.hypot(b.maxX - b.minX, b.maxY - b.minY) * view.scale < 24) return; // a dot is a dot
  holdHint.remember();
  g.snap = { raw: g.path.slice(), from: shape.from, pts: shape.pts };
  room?.snap(toWorld(view, g.last.sx, g.last.sy), g.stroke, shape);
  const start = performance.now();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const step = (now) => {
    const t = reduce ? 1 : Math.min(1, (now - start) / 180);
    g.stroke.pts = t < 1 ? morphed(shape.from, shape.pts, 1 - (1 - t) ** 3) : shape.pts;
    paint({ page: false, live: true });
    if (t < 1 && gesture === g) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** The flow between a shape made true and the hand's line, for undo and redo. */
function morph(item, from, to) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  moving = [{ item, kind: 'morph', from, to, start: performance.now(), duration: 180 }];
  paint({ live: true });
}

// Sweep the whole way from the last position: a quick flick can travel far
// between two events, and every stroke it crossed should go.
function eraseAt(e) {
  const [x0, y0] = gesture.last || [e.clientX, e.clientY];
  const steps = Math.max(1, Math.ceil(Math.hypot(e.clientX - x0, e.clientY - y0) / (ERASER_RADIUS / 2)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const w = toWorld(view, x0 + (e.clientX - x0) * t, y0 + (e.clientY - y0) * t);
    for (const s of strokesAt(doc, w.x, w.y, ERASER_RADIUS / view.scale)) gesture.marked.add(s);
  }
  gesture.last = [e.clientX, e.clientY];
  paint();
}

function begin(e) {
  const at = [e.clientX, e.clientY];
  if (e.button === 1 || (e.button === 2 && e.pointerType === 'mouse')) return { kind: 'pan', last: at };
  if (roomEnded) return e.button === 0 ? { kind: 'pan', last: at } : null;
  const w = toWorld(view, ...at);

  // A picture that is already selected can be moved or resized with any tool.
  const corner = cornerAt(...at);
  if (corner && e.button === 0) {
    return { kind: 'resize', corner, before: box(selected), start: w };
  }
  if (selected && e.button === 0 && imageAt(doc, w.x, w.y) === selected && !spaceHeld) {
    return { kind: 'drag', before: box(selected), start: w };
  }

  const fingerAfterPen = e.pointerType === 'touch' && penSeen;
  if (spaceHeld || fingerAfterPen) return { kind: 'pan', last: at };
  if (e.button !== 0) return null;

  if (activeTool() === 'move') {
    const img = imageAt(doc, w.x, w.y);
    if (img) { select(img); return { kind: 'drag', before: box(img), start: w }; }
    select(null);
    return { kind: 'pan', last: at };
  }

  select(null);
  if (activeTool() === 'eraser') return { kind: 'erase', marked: new Set() };
  return {
    kind: 'draw',
    stroke: { id: itemId('s'), pigment: prefs.pigment, size: prefs.size, pen: e.pointerType === 'pen', pts: [] },
    path: [],
    straight: false,
    last: null,
  };
}

function box(img) {
  return { x: img.x, y: img.y, w: img.w, h: img.h };
}

stage.addEventListener('contextmenu', (e) => {
  if (e.button === 2 && (!e.pointerType || e.pointerType === 'mouse')) e.preventDefault();
});

stage.addEventListener('pointerdown', (e) => {
  if (locked) return;
  getSelection()?.removeAllRanges();
  pointerAt = [e.clientX, e.clientY];
  if (e.pointerType === 'pen') penSeen = true;
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  stage.setPointerCapture(e.pointerId);
  closeBrush();
  cancelAnimationFrame(glide);

  // A second finger means the page is being moved, not drawn on.
  if (e.pointerType === 'touch' && pointers.size === 2) {
    if (dock.inert && [...pointers.values()].every(([, y]) => y >= innerHeight - 64)) {
      setPaperOnly(false);
    }
    cancelGesture();
    gesture = startPinch();
    updatePaperMarker();
    updateCursor();
    return;
  }
  if (gesture) return;

  gesture = begin(e);
  if (!gesture) return;
  if (markerAnchor) updatePaperMarker();
  if (gesture.kind === 'draw') {
    if ($('notice').classList.contains('hint')) $('notice').classList.remove('shown');
    addPoint(gesture, e);
    room?.preview(toWorld(view, ...pointerAt), prefs.pigment, gesture.stroke);
    paint({ page: false, live: true });
  }
  if (gesture.kind === 'erase') {
    if (eraserHold) eraserHold.used = true;
    eraseAt(e);
  }
  updateCursor();
});

stage.addEventListener('pointermove', (e) => {
  pointerAt = [e.clientX, e.clientY];
  if (!pointers.has(e.pointerId)) {
    if (!gesture && !locked) room?.preview(toWorld(view, ...pointerAt), prefs.pigment);
    if (dock.inert && !gesture && !e.buttons && e.pointerType === 'mouse' && e.clientY >= innerHeight - 12) {
      setPaperOnly(false);
    }
    if (!roomEnded && (activeTool() === 'move' || selected)) hoverCursor(e);
    return;
  }
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (!gesture) return;

  switch (gesture.kind) {
    case 'draw':
      for (const ev of coalesced(e)) addPoint(gesture, ev);
      if (!gesture.snap) room?.preview(toWorld(view, ...pointerAt), prefs.pigment, gesture.stroke);
      paint({ page: false, live: true });
      break;
    case 'erase':
      for (const ev of coalesced(e)) eraseAt(ev);
      break;
    case 'pan': {
      const [lx, ly] = gesture.last;
      gesture.last = [e.clientX, e.clientY];
      setView({ ...view, x: view.x + e.clientX - lx, y: view.y + e.clientY - ly });
      break;
    }
    case 'pinch':
      movePinch();
      break;
    case 'drag': {
      const w = toWorld(view, e.clientX, e.clientY);
      selected.x = Math.round(gesture.before.x + w.x - gesture.start.x);
      selected.y = Math.round(gesture.before.y + w.y - gesture.start.y);
      paint();
      break;
    }
    case 'resize':
      resizeTo(toWorld(view, e.clientX, e.clientY));
      paint();
      break;
  }
});

// Every position the hardware reported since the last frame, not just the latest.
function coalesced(e) {
  const list = e.getCoalescedEvents?.();
  return list?.length ? list : [e];
}

function hoverCursor(e) {
  if (gesture || spaceHeld) return;
  const corner = cornerAt(e.clientX, e.clientY);
  const w = toWorld(view, e.clientX, e.clientY);
  let css = null;
  if (corner) css = corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize';
  else if (selected && imageAt(doc, w.x, w.y) === selected) css = 'move';
  else if (activeTool() === 'move' && imageAt(doc, w.x, w.y)) css = 'pointer';
  if (css) { cursorKey = css; stage.style.cursor = css; } else updateCursor();
}

/** Resizes from a corner along the picture's diagonal: proportions kept, opposite corner fixed. */
function resizeTo(w) {
  const b = gesture.before;
  const right = gesture.corner.includes('e'), bottom = gesture.corner.includes('s');
  const anchorX = right ? b.x : b.x + b.w;
  const anchorY = bottom ? b.y : b.y + b.h;
  // How far along the diagonal the pointer is, measured from the fixed corner.
  const px = (w.x - anchorX) * (right ? 1 : -1);
  const py = (w.y - anchorY) * (bottom ? 1 : -1);
  const t = (px * b.w + py * b.h) / (b.w * b.w + b.h * b.h);
  const width = Math.max(24, b.w * t);
  const height = width * (b.h / b.w);
  selected.w = Math.round(width);
  selected.h = Math.round(height);
  selected.x = Math.round(right ? anchorX : anchorX - width);
  selected.y = Math.round(bottom ? anchorY : anchorY - height);
}

function startPinch() {
  const [a, b] = [...pointers.values()];
  const centre = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return { kind: 'pinch', dist: Math.hypot(a[0] - b[0], a[1] - b[1]), anchor: toWorld(view, ...centre), scale: view.scale };
}

function movePinch() {
  if (pointers.size < 2) return;
  const [a, b] = [...pointers.values()];
  const centre = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, gesture.scale * dist / (gesture.dist || 1)));
  // The world point that started between the fingers stays between them.
  setView({ x: centre[0] - gesture.anchor.x * scale, y: centre[1] - gesture.anchor.y * scale, scale });
}

function finish(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (!gesture) return;

  // Lifting one finger of a pinch: wait for the other, don't start drawing.
  if (gesture.kind === 'pinch') {
    if (pointers.size === 0) {
      gesture = null;
      if (markerAnchor) updatePaperMarker();
    }
    updateCursor();
    return;
  }
  if (pointers.size > 0) return;

  const g = gesture;
  gesture = null;
  if (markerAnchor && g.kind !== 'draw') updatePaperMarker();
  switch (g.kind) {
    case 'draw':
      paint({ page: false, live: true });
      clearTimeout(g.hold);
      room?.finishPreview();
      if (g.snap) {
        // Two steps: the hand's line, then the shape made true; undo walks back through both.
        const raw = { ...g.stroke, id: itemId('s'), pts: g.snap.raw };
        const shaped = { ...g.stroke, pts: g.snap.pts };
        commit(addStroke(doc, raw), { localStep: true });
        const entry = replaceStroke(doc, raw, shaped);
        entry.morph = { raw, shaped, from: g.snap.from, to: g.snap.pts };
        commit(entry);
      } else if (g.stroke.pts.length) {
        commit(addStroke(doc, g.stroke));
        if (!g.straight) holdHint.showWhen(() => recognize(g.path)?.kind === 'circle');
      }
      break;
    case 'erase':
      if (g.marked.size) {
        // What was marked keeps its faded look, then winds up and is gone.
        settle();
        const before = snapshot();
        commit(removeStrokes(doc, [...g.marked]));
        animate(before, { alpha: 0.22 });
      } else {
        paint();
      }
      break;
    case 'drag':
    case 'resize': {
      const b = g.before;
      if (b.x !== selected.x || b.y !== selected.y || b.w !== selected.w) commit(placedImage(selected, b));
      break;
    }
  }
  updateCursor();
}

/** Abandons the current gesture without leaving anything behind. */
function cancelGesture() {
  if (!gesture) return;
  const g = gesture;
  gesture = null;
  if (g.kind === 'draw') room?.preview(null);
  if ((g.kind === 'drag' || g.kind === 'resize') && selected) Object.assign(selected, g.before);
  paint({ live: true });
  updateCursor();
}

stage.addEventListener('pointerup', finish);
stage.addEventListener('pointercancel', (e) => {
  if (gesture?.kind === 'draw' || gesture?.kind === 'erase') cancelGesture();
  finish(e);
});
stage.addEventListener('pointerleave', () => {
  if (!gesture) {
    pointerAt = null;
    room?.preview(null);
  }
});

addEventListener('blur', () => {
  spaceHeld = false;
  eraserHold = null;
  if (!roomEnded) showTool();
});

// Trackpad: two fingers move the page, a pinch zooms (it arrives as ctrl + wheel).
// A mouse wheel moves the page too; hold Ctrl to zoom with it.
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  cancelAnimationFrame(glide);
  const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? innerHeight : 1;
  let dx = e.deltaX * unit, dy = e.deltaY * unit;
  if (e.ctrlKey || e.metaKey) {
    // Trackpads send many small steps, mouse wheels a few big ones: cap each step.
    const step = Math.max(-30, Math.min(30, dy));
    setView(zoomAt(view, view.scale * Math.exp(-step * 0.01), e.clientX, e.clientY));
    return;
  }
  if (e.shiftKey && dx === 0) [dx, dy] = [dy, 0];
  setView({ ...view, x: view.x - dx, y: view.y - dy });
}, { passive: false });

// Safari reports trackpad pinches as gesture events instead.
let gestureScale = 1;
stage.addEventListener('gesturestart', (e) => { e.preventDefault(); gestureScale = 1; });
stage.addEventListener('gesturechange', (e) => {
  e.preventDefault();
  setView(zoomAt(view, view.scale * (e.scale / gestureScale), e.clientX, e.clientY));
  gestureScale = e.scale;
});

// --- Keyboard -------------------------------------------------------------

function shiftChanged(e) {
  if (gesture?.kind !== 'draw' || gesture.snap || gesture.straight === e.shiftKey) return;
  gesture.straight = e.shiftKey;
  shapeLine(gesture);
  room?.preview(toWorld(view, gesture.last.sx, gesture.last.sy), prefs.pigment, gesture.stroke);
  paint({ page: false, live: true });
}

addEventListener('keydown', (e) => {
  if (e.key === 'Escape') menu(false);
  if (locked) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = keyOf(e);
  if (e.key === 'Shift') { shiftChanged(e); return; }

  if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && key === 'y') { e.preventDefault(); redo(); return; }
  if (mod && key === 's') { e.preventDefault(); savePicture(); return; }
  if (mod && key === 'a') { e.preventDefault(); return; } // nothing here to select
  if (mod && (key === '=' || key === '+')) { e.preventDefault(); zoomBy(1.25); return; }
  if (mod && key === '-') { e.preventDefault(); zoomBy(0.8); return; }
  if (mod || e.altKey) return;

  if (e.code === 'Space') {
    if (roomEnded && e.target.closest?.('#sharing button')) return;
    e.preventDefault();
    if (!spaceHeld) { spaceHeld = true; updateCursor(); }
    return;
  }
  if (e.repeat) return;

  if ((key === 'delete' || key === 'backspace') && selected) { e.preventDefault(); removeSelected(); return; }
  if (key === 'escape') { cancelGesture(); select(null); closeBrush(); return; }
  if (e.shiftKey && e.code === 'Digit1') { fitDrawing(); return; }
  if (key === '0') { resetZoom(); return; }
  if (roomEnded && key !== 't') return;

  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit && !e.shiftKey && PIGMENTS[digit[1] - 1]) { setPigment(PIGMENTS[digit[1] - 1].id); return; }

  switch (key) {
    case 'p': case 'b': setTool('pen'); break;
    case 'e':
      eraserHold = { start: e.timeStamp, used: false };
      showTool();
      break;
    case 'v': setTool('move'); break;
    case '[': stepSize(-1); break;
    case ']': stepSize(1); break;
    case 'h': setPaperOnly(!dock.inert); break;
    case 't': setTheme(prefs.theme === 'dark' ? 'light' : 'dark'); break;
  }
});

// The page is paper, not a document: nothing on it is selected or dragged
// away. A selection left from Cmd A would otherwise make the next stroke drag
// the whole page out as a picture. Pictures dropped in still land.
addEventListener('selectstart', (e) => e.preventDefault());
addEventListener('dragstart', (e) => e.preventDefault());

// The mouse's back and forward buttons undo and redo, instead of leaving the
// page. Browsers navigate on release, so every event of the click is held back.
const BACK = 3, FORWARD = 4;
addEventListener('mousedown', (e) => {
  if (e.button !== BACK && e.button !== FORWARD) return;
  e.preventDefault();
  if (e.button === BACK) undo(); else redo();
});
for (const type of ['mouseup', 'auxclick']) {
  addEventListener(type, (e) => { if (e.button === BACK || e.button === FORWARD) e.preventDefault(); });
}

addEventListener('keyup', (e) => {
  if (eraserHold && keyOf(e) === 'e') {
    // Even a quick swipe counts as temporary use.
    const tap = !eraserHold.used && e.timeStamp - eraserHold.start < 250;
    eraserHold = null;
    if (tap) setTool('eraser');
    else showTool();
  }
  if (e.key === 'Shift') shiftChanged(e);
  if (e.code === 'Space' && !(roomEnded && e.target.closest?.('#sharing button'))) {
    e.preventDefault();
    spaceHeld = false;
    updateCursor();
  }
});

// --- Saving a picture -----------------------------------------------------

// On a phone the picture goes to the share sheet (Photos, messengers);
// elsewhere it is downloaded.
async function savePicture() {
  // Remote edits can arrive while the browser encodes the PNG.
  const drawing = { strokes: [...doc.strokes], images: doc.images.map(image => ({ ...image })) };
  let blob = await renderer.picture({ doc: drawing, theme: prefs.theme });
  if (!blob) { notice('Nothing to save yet.'); return; }
  try {
    const png = new Uint8Array(await blob.arrayBuffer());
    blob = new Blob([withDrawing(png, await packDrawing(drawing, contentBox(drawing)))], { type: 'image/png' });
  } catch { /* the picture alone still goes */ }
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const name = `drawapoint-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return; // the person closed the sheet
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

// --- Notice ---------------------------------------------------------------

let noticeTimer = 0;
function notice(text, { action, onAction, stay = false, hint = false } = {}) {
  const box = $('notice');
  const button = $('notice-action');
  $('notice-text').textContent = text;
  button.hidden = !action;
  button.textContent = action || '';
  const hide = () => box.classList.remove('shown');
  button.onclick = () => { hide(); onAction?.(); };
  box.classList.remove('writing');
  void box.offsetWidth; // restart the writing, also when one notice replaces another
  box.classList.toggle('hint', hint);
  box.classList.add('shown');
  if (!hint) box.classList.add('writing');
  clearTimeout(noticeTimer);
  if (!stay) noticeTimer = setTimeout(hide, action ? 5000 : 3000);
}

// --- Tooltips -------------------------------------------------------------

const tooltip = $('tooltip');
let tipTimer;
function hideTip() {
  clearTimeout(tipTimer);
  tooltip.classList.remove('shown');
}

function showTip(button) {
  hideTip();
  tipTimer = setTimeout(() => {
    if (!button.getClientRects().length || button.getAttribute('aria-expanded') === 'true') return;
    tooltip.style.left = '8px';
    tooltip.textContent = button.dataset.tip;
    const rect = button.getBoundingClientRect();
    const x = rect.left + (rect.width - tooltip.offsetWidth) / 2;
    const above = rect.top - tooltip.offsetHeight - 16;
    const y = above >= 8 ? above : rect.bottom + 12;
    tooltip.style.left = Math.max(8, Math.min(x, innerWidth - tooltip.offsetWidth - 8)) + 'px';
    tooltip.style.top = Math.max(8, Math.min(y, innerHeight - tooltip.offsetHeight - 8)) + 'px';
    tooltip.classList.add('shown');
  }, 400);
}

function bindTips() {
  if (!matchMedia('(any-hover: hover)').matches && navigator.maxTouchPoints > 0) return;
  for (const button of document.querySelectorAll('[data-tip]')) {
    button.addEventListener('pointerenter', e => {
      if (e.pointerType === 'mouse' && !e.buttons) showTip(button);
    });
    button.addEventListener('focus', () => {
      if (button.matches(':focus-visible')) showTip(button);
    });
    button.addEventListener('pointerleave', hideTip);
    button.addEventListener('blur', hideTip);
  }
  addEventListener('pointerdown', hideTip, true);
  addEventListener('keydown', hideTip, true);
  addEventListener('resize', hideTip);
  addEventListener('blur', hideTip);
}

// --- Dock -----------------------------------------------------------------

const dock = document.querySelector('.dock');

function setPaperOnly(hidden) {
  hideTip();
  closeBrush();
  dock.inert = hidden;
  menu(false);
  $('sharing').inert = hidden;
  zoomButton.inert = hidden;
  $('notice').inert = hidden;
  document.body.classList.toggle('paper-only', hidden);
}

// Like a toolbar on the Mac, the controls don't take focus from a click: a
// focused button would be pressed again by the Space held to move the page.
for (const el of [dock, zoomButton, $('notice'), selectionFrame]) {
  el.addEventListener('mousedown', (e) => e.preventDefault());
}

for (const b of document.querySelectorAll('.tool')) {
  b.addEventListener('click', () => { if (!roomEnded) setTool(b.dataset.tool); });
}
for (const b of document.querySelectorAll('.size')) b.addEventListener('click', () => { setSize(+b.dataset.size); closeBrush(); });

const brushPanel = document.querySelector('.brush-panel');
function setBrushOpen(open) {
  const compact = !!brushToggle.offsetWidth;
  if (!open && compact && brushPanel.contains(document.activeElement)) brushToggle.focus();
  brushToggle.setAttribute('aria-expanded', open);
  brushPanel.inert = compact && !open;
}

function closeBrush() {
  if (brushToggle.getAttribute('aria-expanded') === 'true') setBrushOpen(false);
}

brushToggle.addEventListener('click', () => setBrushOpen(brushToggle.getAttribute('aria-expanded') !== 'true'));
addEventListener('resize', () => setBrushOpen(false));
setBrushOpen(false);
$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
$('save').addEventListener('click', savePicture);
$('theme').addEventListener('click', () => setTheme(prefs.theme === 'dark' ? 'light' : 'dark'));
// Move the drawing inside the button, keeping its hit area still.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function nudge(selector, translate) {
  if (reducedMotion.matches) return;
  document.querySelector(selector).animate({ translate }, { duration: 210, easing: 'ease-in-out' });
}

document.querySelector('[data-tool="pen"]').addEventListener('click', () =>
  nudge('.dock .pen', ['0 0', '-1px 1px', '1px 0', '0 0']));
document.querySelector('[data-tool="eraser"]').addEventListener('click', () =>
  nudge('.dock .eraser', ['0 0', '-2px 0', '2px 0', '0 0']));
$('save').addEventListener('click', () => nudge('#save .arrow', ['0 0', '0 2px', '0 0']));

const clearButton = $('clear');
clearButton.addEventListener('click', () => {
  if (!doc.strokes.length && !doc.images.length) return;
  select(null);
  settle();
  const before = snapshot();
  commit(clearDoc(doc), { clear: true });
  if (!reducedMotion.matches) {
    clearButton.querySelector('svg').animate([
      { transform: 'none', easing: 'ease-in' },
      { transform: 'translateY(4px) scaleY(0.94)', offset: 0.32, easing: 'ease-out' },
      { transform: 'translateY(-0.8px)', offset: 0.74, easing: 'ease-in-out' },
      { transform: 'none' },
    ], { duration: 280 });
  }
  animate(before);
  notice('Page cleared.', { action: 'Undo', onAction: undo });
});
zoomButton.addEventListener('click', resetZoom);
zoomButton.addEventListener('dblclick', fitDrawing);

// --- Draw together --------------------------------------------------------

let copied = false;
try {
  copied = roomId && sessionStorage.getItem('drawapoint.copied') === roomId;
  sessionStorage.removeItem('drawapoint.copied');
} catch { /* clipboard feedback is optional */ }

function menu(open) {
  const panel = $('room-menu');
  const button = $('together');
  if (!open && panel.contains(document.activeElement)) button.focus();
  panel.inert = !open;
  button.setAttribute('aria-expanded', open);
  confirmEndSharing(false);
}

function confirmEndSharing(confirming) {
  $('room-actions').hidden = roomEnded || confirming;
  $('room-end-confirmation').hidden = !confirming;
}

function lock(value) {
  locked = value;
  dock.inert = value || document.body.classList.contains('paper-only');
  stage.inert = value;
  zoomButton.inert = dock.inert;
}

function renderRoom(first) {
  if (selected && !doc.images.includes(selected)) {
    if (gesture?.kind === 'drag' || gesture?.kind === 'resize') cancelGesture();
    select(null);
  }
  for (const image of doc.images) renderer.decode(image, () => paint());
  if (first) {
    loaded = true;
    const bounds = contentBox(doc);
    if (bounds) view = fitBox(bounds, innerWidth, innerHeight);
  }
  paint({ live: true });
}

async function shrinkEndedDock() {
  const retiring = [...dock.querySelectorAll(
    '[data-tool="pen"], [data-tool="eraser"], .sep, #brush, #undo, #redo, #clear',
  )].filter(item => item.getClientRects().length);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const item of retiring) item.inert = true;
  if (!reduce) {
    await Promise.allSettled(retiring.map(item => item.animate({ opacity: [1, 0] },
      { duration: 100, fill: 'forwards' }).finished));
  }
  const width = dock.getBoundingClientRect().width;
  for (const item of retiring) item.hidden = true;
  $('undo').parentElement.hidden = true;
  if (!reduce) {
    const target = dock.getBoundingClientRect().width;
    dock.animate({ width: [width + 'px', target + 'px'] },
      { duration: 180, easing: 'ease-out' });
  }
}

function showEndedRoom() {
  eraserHold = null;
  roomEnded = true;
  cancelGesture();
  select(null);
  lock(false);
  setPaperOnly(false);
  $('people').textContent = '';
  $('together').disabled = false;
  $('together').dataset.tip = $('room-ended-title').textContent;
  $('together').setAttribute('aria-label', $('room-ended-title').textContent);
  $('notice').classList.remove('shown');
  const canSave = doc.strokes.length > 0 || doc.images.length > 0;
  $('save-ended-room').hidden = !canSave;
  $('save').disabled = !canSave;
  if (!canSave) $('room-ended-help').textContent = 'Return to your own page.';
  point.classList.remove('visible');
  markerAnchor = null;
  endedPanel.hidden = false;
  menu(true);
  for (const button of dock.querySelectorAll('.tool')) {
    button.setAttribute('aria-checked', button.dataset.tool === 'move');
  }
  updatePaperMarker();
  updateCursor();
  shrinkEndedDock();
}

let deletingRoom = false;

function roomStatus(state, owner) {
  if (state === 4004) {
    showEndedRoom();
    return;
  }
  if (state === 'ready') {
    deletingRoom = false;
    $('together').disabled = false;
    lock(false);
    $('clear').hidden = !owner;
    $('end-room').hidden = !owner;
    $('copy-room').hidden = false;
    $('notice').classList.remove('shown');
    if (copied) {
      notice('Link copied.');
      copied = false;
    }
    return;
  }
  $('together').disabled = false;
  setPaperOnly(false);
  $('people').textContent = '…';
  if (state === 'retry') {
    confirmEndSharing(false);
    $('end-room').hidden = true;
    $('room-label').textContent = 'Reconnecting…';
    notice('Reconnecting…', { stay: true });
    return;
  }
  cancelGesture();
  lock(true);
  $('people').textContent = '';
  $('end-room').hidden = $('copy-room').hidden = true;
  $('room-label').textContent = state === 4008 ? 'This page is full.' :
    state === 4009 ? 'Sharing limit reached.' : 'Sharing has ended.';
  $('room-help').textContent = loaded ? 'Save a copy before leaving.' : 'Return to your own page.';
  $('notice').classList.remove('shown');
  if (loaded) {
    $('copy-room').hidden = false;
    $('copy-room').textContent = 'Save a copy';
    $('copy-room').onclick = savePicture;
  }
  menu(true);
}

$('together').onclick = () => menu($('room-menu').inert);
addEventListener('pointerdown', e => {
  if (!roomEnded && !$('room-menu').inert && !$('sharing').contains(e.target)) menu(false);
}, true);
$('create-room').onclick = async () => {
  lock(true);
  $('create-room').disabled = true;
  $('create-room').textContent = 'Creating…';
  try {
    await save();
    if (saveFailed) throw Error('Save the local drawing first.');
    const url = await createRoom(doc);
    try {
      await navigator.clipboard.writeText(url);
      sessionStorage.setItem('drawapoint.copied', new URL(url).hash.slice(6, 42));
    } catch { /* Copy link is also available. */ }
    location.assign(url);
  } catch (error) {
    lock(false);
    $('create-room').disabled = false;
    $('create-room').textContent = 'Create link';
    notice(error.message || 'Couldn’t create a link.');
  }
};
$('copy-room').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    menu(false);
    notice('Link copied.');
  } catch { notice('Copy the link from the address bar.'); }
};
$('leave-room').onclick = async () => {
  if (room?.unsaved) {
    if (!confirm('Leave without saving the latest changes?')) return;
    try { await room.discard(); }
    catch { notice('Couldn’t remove the local changes.'); return; }
  }
  location.hash = '';
};
$('save-ended-room').onclick = savePicture;
$('leave-ended-room').onclick = () => { location.hash = ''; };
$('save-before-end').onclick = savePicture;
$('end-room').onclick = () => {
  confirmEndSharing(true);
  $('save-before-end').focus();
};
$('delete-room').onclick = () => {
  if (deletingRoom || !room.end()) return;
  deletingRoom = true;
  menu(false);
  $('together').disabled = true;
};
addEventListener('hashchange', () => location.reload());

// --- Start ----------------------------------------------------------------

async function start() {
  try {
    Object.assign(prefs, JSON.parse(localStorage.getItem('drawapoint.prefs') || '{}'));
  } catch { /* keep defaults */ }

  buildPalette();
  bindTips();
  // The markup carries plain line icons; replace them with ones drawn in ink.
  for (const svg of document.querySelectorAll('svg[data-icon]')) {
    const name = svg.dataset.icon;
    svg.innerHTML = (iconParts[name] || [name]).map(part =>
      `<path class="${part}" d="${iconPath(part)}"/>`).join('');
    svg.classList.add('ink');
  }
  setTheme(prefs.theme);
  setTool(['pen', 'eraser', 'move'].includes(prefs.tool) ? prefs.tool : 'pen');
  setPigment(prefs.pigment, { takePen: false });
  setSize(prefs.size, { takePen: false });

  view = { x: innerWidth / 2, y: innerHeight / 2, scale: 1 };
  fitCanvas();

  $('sharing').hidden = !endpoint && !roomId;
  if (roomId) {
    lock(true);
    $('create-room').hidden = true;
    $('leave-room').hidden = false;
    $('clear').hidden = true;
    $('room-help').textContent = 'This page disappears after 20 days without edits.';
    $('room-label').textContent = 'Connecting…';
    if (!endpoint) return roomStatus(4004);
    room = joinRoom(doc, {
      render: renderRoom, status: roomStatus,
      storageError: () => notice('Can’t save locally. Keep this tab open.'),
      remoteRemoval: () => {
        const before = snapshot();
        return () => animate(before, { removalsOnly: true });
      },
      movingImage: img => img === selected && (gesture?.kind === 'drag' || gesture?.kind === 'resize'),
      count(n) {
        $('people').textContent = n;
        $('room-label').textContent = n === 1 ? 'Just you' : n + ' people here';
      },
      repaint: () => paint({ page: false, live: true }),
    });
    return;
  }

  try {
    store = await openStore();
    const page = await store.load();
    if (page) {
      // Anything drawn while the page was loading goes on top of it.
      doc = { strokes: [...page.strokes, ...doc.strokes], images: [...page.images, ...doc.images] };
      if (page.view) view = page.view;
      for (const img of doc.images) renderer.decode(img, () => paint());
    }
  } catch {
    store = null;
    notice('This browser won’t keep the drawing between visits.', { stay: true });
  }
  loaded = true;
  $('create-room').disabled = !store;
  history = createHistory();
  updateHistoryButtons();
  updateCursor();
  paint({ live: true });
}

start();

// Works offline and can be installed; only where service workers are allowed.
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* the page works without it */ });
}
