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

  function resize(w, h, ratio) {
    width = w; height = h; dpr = ratio;
    for (const c of [paperCanvas, liveCanvas]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
  }

  // A faint deposit along the existing outline. Skip subpixel edges at low zoom.
  function ink(ctx, stroke, theme, scale, path) {
    ctx.fillStyle = colorOf(stroke.pigment, theme);
    if (path) ctx.fill(path);
    else ctx.fill();
    if (stroke.size * scale < 4) return;
    ctx.strokeStyle = 'rgba(24, 12, 4, 0.045)';
    ctx.lineWidth = Math.min(stroke.size * 0.15, 1.6 / scale);
    ctx.lineJoin = 'round';
    if (path) ctx.stroke(path);
    else ctx.stroke();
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

  function paintPaper(ctx, w, h, ratio, view, theme) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = PAPER[theme];
    ctx.fillRect(0, 0, w * ratio, h * ratio);

    // The grain moves with the page but keeps its own scale, so it stays fine at any zoom.
    const grain = grainOf(ctx, theme);
    const ox = ((view.x % GRAIN) + GRAIN) % GRAIN, oy = ((view.y % GRAIN) + GRAIN) % GRAIN;
    grain.setTransform(new DOMMatrix([ratio, 0, 0, ratio, ox * ratio, oy * ratio]));
    ctx.fillStyle = grain;
    ctx.fillRect(0, 0, w * ratio, h * ratio);
  }

  /** The page into any context `w`×`h` css px at `ratio`: paper, grain that travels with it, pictures, then ink. */
  function paintPage(ctx, w, h, ratio, { doc, view, theme, fading, hidden }) {
    paintPaper(ctx, w, h, ratio, view, theme);
    ctx.setTransform(view.scale * ratio, 0, 0, view.scale * ratio, view.x * ratio, view.y * ratio);
    const seen = {
      minX: -view.x / view.scale, minY: -view.y / view.scale,
      maxX: (w - view.x) / view.scale, maxY: (h - view.y) / view.scale,
    };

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

    for (const s of doc.strokes) {
      if (hidden?.has(s) || !boxesTouch(seen, shapeOf(s).box)) continue;
      ctx.globalAlpha = fading && fading.has(s) ? 0.22 : 1;
      ink(ctx, s, theme, view.scale, pathOf(s));
    }
    ctx.globalAlpha = 1;
  }

  function drawPage(scene) {
    paintPage(paper, width, height, dpr, scene);
  }

  // Match the sheet's grain where the message sits so only the drawing fades.
  function drawPaperPatch(canvas, view, theme) {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const x = Math.round(left * dpr) / dpr;
    const y = Math.round(top * dpr) / dpr;
    const w = Math.ceil(width * dpr);
    const h = Math.ceil(height * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    paintPaper(canvas.getContext('2d'), w / dpr, h / dpr, dpr, { x: view.x - x, y: view.y - y }, theme);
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
      onReady();
    } catch {
      // A picture that cannot be decoded stays a quiet placeholder.
    }
  }

  return { resize, drawPage, drawPaperPatch, drawLive, decode, picture };
}
