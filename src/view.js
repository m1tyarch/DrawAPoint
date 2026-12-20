// The camera: how the world maps onto the screen.
// screen = world * scale + pan

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 8;

export function createView() {
  return { x: 0, y: 0, scale: 1 };
}

export function toWorld(view, sx, sy) {
  return { x: (sx - view.x) / view.scale, y: (sy - view.y) / view.scale };
}

export function toScreen(view, wx, wy) {
  return { x: wx * view.scale + view.x, y: wy * view.scale + view.y };
}

export function clampScale(scale) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** Zoom to `scale`, keeping the world point under (sx, sy) where it is. */
export function zoomAt(view, scale, sx, sy) {
  const next = clampScale(scale);
  const k = next / view.scale;
  return { x: sx - (sx - view.x) * k, y: sy - (sy - view.y) * k, scale: next };
}

/** The view that shows `box` centred in a w×h screen, never zoomed in past 100%. */
export function fitBox(box, w, h, margin = 64) {
  const bw = Math.max(1, box.maxX - box.minX);
  const bh = Math.max(1, box.maxY - box.minY);
  const scale = clampScale(Math.min((w - margin * 2) / bw, (h - margin * 2) / bh, 1));
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  return { x: w / 2 - cx * scale, y: h / 2 - cy * scale, scale };
}

/**
 * The frame for a picture of `box`: the box plus a margin, in world units at
 * scale 1, and the pixel ratio to render it at. The ratio drops when the
 * picture would exceed what browsers can hold in one canvas.
 */
export function frameFor(box, { margin = 48, ratio = 2, maxSide = 8192, maxPixels = 16_000_000 } = {}) {
  const w = Math.ceil(box.maxX - box.minX + margin * 2);
  const h = Math.ceil(box.maxY - box.minY + margin * 2);
  const fit = Math.min(ratio, maxSide / w, maxSide / h, Math.sqrt(maxPixels / (w * h)));
  return { w, h, ratio: fit, view: { x: margin - box.minX, y: margin - box.minY, scale: 1 } };
}
