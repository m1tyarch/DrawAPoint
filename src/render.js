// Painting. Two layers: `paper` holds the page and everything settled on it,
// `live` holds only the stroke under the hand, so drawing never repaints the page.

import { traceSamples, sampleStroke, samplesPrefix } from './ink.js';
import { shapeOf, imageBox, boxesTouch, contentBox } from './scene.js';
import { frameFor } from './view.js';
import { colorOf } from './pigments.js';

export const PAPER = { dark: '#1b1916', light: '#f1ebe0' };
const GRAIN = 160; // css px, the size of the repeating paper texture

export function createRenderer(paperCanvas, liveCanvas) {
  const paper = paperCanvas.getContext('2d');
  const live = liveCanvas.getContext('2d');
  const paths = new WeakMap();   // stroke → Path2D in world units
  const bitmaps = new WeakMap(); // image → ImageBitmap once decoded
  const grains = {};
  let dpr = 1, width = 0, height = 0;
  let painted = null;

  function resize(w, h, ratio) {
    painted = null;
    width = w; height = h; dpr = ratio;
    for (const c of [paperCanvas, liveCanvas]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
  }

  function ink(ctx, stroke, theme, scale, path) {
    // Tight bends include overlapping discs. Paint the rim underneath so the
    // solid fill covers all internal seams. Fading ink cannot mask them.
    if (stroke.size * scale >= 4 && ctx.globalAlpha === 1) {
      ctx.strokeStyle = 'rgba(24, 12, 4, 0.045)';
      ctx.lineWidth = Math.min(stroke.size * 0.15, 1.6 / scale);
      ctx.lineJoin = 'round';
      if (path) ctx.stroke(path);
      else ctx.stroke();
    }
    ctx.fillStyle = colorOf(stroke.pigment, theme);
    if (path) ctx.fill(path);
    else ctx.fill();
  }

  function pathOf(stroke) {
    let p = paths.get(stroke);
    if (!p) {
      p = new Path2D();
      traceSamples(p, shapeOf(stroke).samples);
      paths.set(stroke, p);
    }
    return p;
  }

  // A square of noise per theme, drawn once; patterns are made per context.
  function grainOf(ctx, theme) {
    if (!grains[theme]) {
      const c = document.createElement('canvas');
      c.width = c.height = GRAIN;
      const g = c.getContext('2d');
      const img = g.createImageData(GRAIN, GRAIN);
      const tone = theme === 'dark' ? 255 : 60;
      const depth = theme === 'dark' ? 10 : 14;
      for (let i = 0; i < img.data.length; i += 4) {
        img.data[i] = img.data[i + 1] = img.data[i + 2] = tone;
        img.data[i + 3] = Math.random() * depth;
      }
      g.putImageData(img, 0, 0);
      grains[theme] = { noise: c, patterns: new WeakMap() };
    }
    const { noise, patterns } = grains[theme];
    if (!patterns.has(ctx)) patterns.set(ctx, ctx.createPattern(noise, 'repeat'));
    return patterns.get(ctx);
  }

  /** The page into any context `w`×`h` css px at `ratio`: paper, grain that travels with it, pictures, then ink. */
  function paintPage(ctx, w, h, ratio, { doc, view, theme, fading, hidden }, region) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = PAPER[theme];
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    // The grain moves with the page but keeps its own scale, so it stays fine at any zoom.
    const grain = grainOf(ctx, theme);
    const ox = ((view.x % GRAIN) + GRAIN) % GRAIN, oy = ((view.y % GRAIN) + GRAIN) % GRAIN;
    grain.setTransform(new DOMMatrix([ratio, 0, 0, ratio, ox * ratio, oy * ratio]));
    ctx.fillStyle = grain;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    ctx.setTransform(view.scale * ratio, 0, 0, view.scale * ratio, view.x * ratio, view.y * ratio);
    const seen = region || bounds(view, 0, 0, w, h);

    ctx.imageSmoothingQuality = 'high';
    for (const img of doc.images) {
      if (hidden?.has(img) || !boxesTouch(seen, imageBox(img))) continue;
      const bmp = bitmaps.get(img);
      if (bmp) {
        ctx.drawImage(bmp, img.x, img.y, img.w, img.h);
      } else {
        ctx.fillStyle = theme === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)';
        ctx.fillRect(img.x, img.y, img.w, img.h);
      }
    }

    drawStrokes(ctx, doc.strokes, 0, seen, view, theme, fading, hidden);
  }

  function bounds(view, x, y, w, h) {
    return {
      minX: (x - view.x) / view.scale, minY: (y - view.y) / view.scale,
      maxX: (x + w - view.x) / view.scale, maxY: (y + h - view.y) / view.scale,
    };
  }

  function drawStrokes(ctx, strokes, start, seen, view, theme, fading, hidden) {
    for (let i = start; i < strokes.length; i++) {
      const s = strokes[i];
      if (hidden?.has(s) || !boxesTouch(seen, shapeOf(s).box)) continue;
      ctx.globalAlpha = fading && fading.has(s) ? 0.22 : 1;
      ink(ctx, s, theme, view.scale, pathOf(s));
    }
    ctx.globalAlpha = 1;
  }

  // Reuse only settled ink. Strokes are immutable, but pictures can move in place.
  function unchangedBase({ doc, view, theme }) {
    return painted && painted.theme === theme && painted.view.scale === view.scale
      && painted.images.length === doc.images.length
      && painted.images.every(({ item, x, y, w, h }, i) =>
        item === doc.images[i] && item.x === x && item.y === y && item.w === w && item.h === h)
      && painted.strokes.length <= doc.strokes.length
      && painted.strokes.every((s, i) => s === doc.strokes[i]);
  }

  function repaintStrip(scene, x, y, w, h) {
    if (!w || !h) return;
    paper.save();
    paper.beginPath();
    paper.rect(x, y, w, h);
    paper.clip();
    // Include the thin ink edge outside the stroke's geometric bounds.
    const seen = bounds(scene.view, x / dpr - 1, y / dpr - 1, w / dpr + 2, h / dpr + 2);
    paintPage(paper, width, height, dpr, scene, seen);
    paper.restore();
  }

  function reusePage(scene) {
    const { view, doc, theme } = scene;
    // Copy whole pixels so repeated fractional shifts never blur the ink.
    // Keep the actual painted origin; subpixel movements then accumulate.
    const dx = Math.round((view.x - painted.view.x) * dpr);
    const dy = Math.round((view.y - painted.view.y) * dpr);
    if (!dx && !dy) {
      const origin = painted.view;
      drawStrokes(paper, doc.strokes, painted.strokes.length, bounds(origin, 0, 0, width, height), origin, theme);
      for (let i = painted.strokes.length; i < doc.strokes.length; i++) painted.strokes.push(doc.strokes[i]);
      return true;
    }
    const w = paperCanvas.width, h = paperCanvas.height;
    if (doc.strokes.length !== painted.strokes.length || Math.abs(dx) >= w || Math.abs(dy) >= h) return false;
    const origin = { x: painted.view.x + dx / dpr, y: painted.view.y + dy / dpr, scale: view.scale };
    const shifted = { ...scene, view: origin };
    paper.save();
    paper.resetTransform();
    paper.drawImage(paperCanvas, dx, dy);
    repaintStrip(shifted, dx > 0 ? 0 : w + dx, 0, Math.abs(dx), h);
    repaintStrip(shifted, Math.max(0, dx), dy > 0 ? 0 : h + dy, w - Math.abs(dx), Math.abs(dy));
    paper.restore();
    paper.setTransform(origin.scale * dpr, 0, 0, origin.scale * dpr, origin.x * dpr, origin.y * dpr);
    painted.view = origin;
    return true;
  }

  function drawPage(scene) {
    const { doc, view, theme, fading, hidden } = scene;
    const settled = !fading && !hidden?.size && (doc.strokes.length || doc.images.length);
    if (settled && unchangedBase(scene) && reusePage(scene)) return;
    paintPage(paper, width, height, dpr, scene);
    painted = settled ? {
      view: { ...view }, theme, strokes: doc.strokes.slice(),
      images: doc.images.map(item => ({ item, x: item.x, y: item.y, w: item.w, h: item.h })),
    } : null;
  }

  /** The whole drawing as a PNG, on its paper, with a margin; null on an empty page. */
  function picture({ doc, theme }) {
    const box = contentBox(doc);
    if (!box) return Promise.resolve(null);
    const f = frameFor(box, { margin: 48, ratio: Math.max(2, dpr) });
    const c = document.createElement('canvas');
    c.width = Math.round(f.w * f.ratio);
    c.height = Math.round(f.h * f.ratio);
    paintPage(c.getContext('2d'), f.w, f.h, f.ratio, { doc, view: f.view, theme });
    return new Promise((resolve) => c.toBlob(resolve, 'image/png'));
  }

  /**
   * The live layer: things in motion. `moving` are strokes being drawn back in
   * or wound up ({ stroke, fraction, alpha }) and pictures fading ({ image, alpha });
   * `stroke` is the one under the hand, its end not tapered yet.
   */
  function drawLive({ stroke, peers = [], moving = [], view, theme }) {
    const ctx = live;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
    if (!stroke && moving.length === 0 && !peers.length) return;
    ctx.setTransform(view.scale * dpr, 0, 0, view.scale * dpr, view.x * dpr, view.y * dpr);

    for (const m of moving) {
      ctx.globalAlpha = m.alpha;
      if (m.image) {
        const bmp = bitmaps.get(m.image);
        if (bmp) ctx.drawImage(bmp, m.image.x, m.image.y, m.image.w, m.image.h);
        continue;
      }
      ctx.beginPath();
      traceSamples(ctx, m.pts
        ? sampleStroke(m.pts, m.stroke.size, { pen: m.stroke.pen })
        : samplesPrefix(shapeOf(m.stroke).samples, m.fraction));
      ink(ctx, m.stroke, theme, view.scale);
    }
    ctx.globalAlpha = 1;

    for (const peer of peers) {
      ctx.beginPath();
      traceSamples(ctx, peer.samples);
      ink(ctx, peer.stroke, theme, view.scale);
    }
    if (stroke) {
      ctx.beginPath();
      traceSamples(ctx, sampleStroke(stroke.pts, stroke.size, { pen: stroke.pen, done: false }));
      ink(ctx, stroke, theme, view.scale);
    }
  }

  /** Decodes a picture once; `onReady` is called when it can be drawn. */
  async function decode(img, onReady) {
    if (bitmaps.has(img) || !img.blob) return;
    bitmaps.set(img, null); // decoding: don't start twice
    try {
      bitmaps.set(img, await createImageBitmap(img.blob));
      painted = null;
      onReady();
    } catch {
      // A picture that cannot be decoded stays a quiet placeholder.
    }
  }

  return { resize, drawPage, drawLive, decode, picture };
}
