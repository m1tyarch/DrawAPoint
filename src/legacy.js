// Reads drawings saved by earlier versions (localStorage, colours as hex).

import { nearestPigment } from './pigments.js';
import { newId } from './scene.js';

export const LEGACY_KEYS = ['drawapoint_state_v1', 'infinite_canvas_state_v1'];

/** Converts old saved state into strokes and pictures; pictures keep their data URL in `src`. */
export function fromLegacy(data) {
  const strokes = [];
  for (const s of data?.strokes ?? []) {
    if (!Array.isArray(s.points) || s.points.length === 0) continue;
    const pts = [];
    // Old pens had constant width, so pressure was meaningless: draw them at full.
    for (const p of s.points) pts.push(+p.x || 0, +p.y || 0, 1);
    strokes.push({ id: newId('s'), pigment: nearestPigment(s.color), size: +s.size || 5, pen: true, pts });
  }

  const images = [];
  for (const m of data?.images ?? []) {
    if (typeof m.src !== 'string' || !m.src.startsWith('data:image/')) continue;
    const w = +m.width || 100, h = +m.height || 100;
    images.push({
      id: newId('i'), x: +m.x || 0, y: +m.y || 0, w, h,
      nw: +m.naturalWidth || w, nh: +m.naturalHeight || h, src: m.src,
    });
  }

  const cam = data?.camera;
  const view = cam && Number.isFinite(cam.scale)
    ? { x: +cam.panX || 0, y: +cam.panY || 0, scale: cam.scale }
    : null;

  return { strokes, images, view };
}
