// The tools, drawn with the same ink as the page.
//
// Each icon is a few strokes on a 24-unit grid, the way a hand would draw it:
// points along the line, heavier in the middle, lighter where the pen lifts.
// The ink engine turns them into outlines, written out as SVG paths.

import { sampleStroke, traceSamples } from './ink.js';

const SIZE = 1.75;
const BOW = 0.3; // how far a straight line strays from the ruler, in grid units

// [points, pressure at the start, pressure at the end]
const ICONS = {
  friend: [
    [circle(9, 8, 3.2, -90, 270), 0.4, 0.4],
    [[[3, 19], [4, 15], [7, 13], [11, 13], [14, 15], [15, 19]], 0.25, 0.12],
  ],
  companion: [
    [circle(16, 8.5, 2.6, -110, 125), 0.35, 0.18],
    [[[16, 13], [19, 14], [21, 16], [21.5, 19]], 0.3, 0.12],
  ],
  pen: [
    [[[9.2, 17.3], [4.7, 19.3], [6.3, 15.1], [16.6, 4.9]], 0.5, 0.08],
    [[[15.6, 5.8], [17.3, 4.5], [18.9, 4.9], [19.4, 6.5], [18.6, 7.9], [8.4, 17.9]], 0.15, 0.08],
    [[[14.1, 7.8], [16.4, 10.1]], 0.2, 0.1],
  ],
  eraser: [
    [[[5.2, 14.8], [13.4, 6.6], [14.8, 6.0], [16.2, 6.6], [18.6, 9.0], [19.1, 10.4], [18.6, 11.8],
      [11.2, 19.2], [9.4, 19.3], [6.6, 18.0], [5.0, 16.3], [5.5, 14.4]], 0.2, 0.05],
    [[[9.3, 10.1], [15.6, 16.4]], 0.15, 0.1],
    [[[12.2, 19.7], [20.4, 19.2]], 0.6, 0.05],
  ],
  move: [
    [[[6.2, 4.3], [18.4, 9.8], [13.1, 11.6], [10.9, 17.0], [6.6, 6.0]], 0.4, 0.06],
  ],
  undo: [
    [[[9.6, 5.9], [5.0, 10.4], [9.6, 14.9]], 0.1, 0.1],
    [[[5.4, 10.4], [14, 10.4], [16.3, 11.0], [17.9, 12.6], [18.5, 14.9], [17.9, 17.2], [16.3, 18.8],
      [14, 19.4], [10.2, 19.5]], 0.5, 0.05],
  ],
  theme: [
    [circle(12, 12, 7.4, -110, 230), 0.3, 0.05],
    [[[14.0, 5.6], [13.1, 18.5]], 0.15, 0.1],
    [[[16.2, 6.5], [15.4, 17.6]], 0.15, 0.1],
    [[[18.1, 8.3], [17.6, 15.8]], 0.15, 0.1],
  ],
  arrow: [
    [[[12.1, 4.4], [11.9, 14.6]], 0.5, 0.1],
    [[[8.0, 11.0], [11.9, 15.0], [15.9, 10.9]], 0.15, 0.1],
  ],
  tray: [
    [[[4.9, 14.3], [5.0, 18.6], [5.9, 19.5], [18.1, 19.6], [19.0, 18.7], [19.1, 14.2]], 0.3, 0.05],
  ],
  trashLid: [
    [[[4.4, 7.3], [19.6, 6.8]], 0.5, 0.05],
    [[[10.0, 4.8], [14.1, 4.5]], 0.3, 0.1],
  ],
  trashBin: [
    [[[6.9, 7.6], [7.7, 18.2], [8.5, 19.3], [9.6, 19.6], [14.4, 19.6], [15.5, 19.3], [16.3, 18.2],
      [17.2, 7.0]], 0.3, 0.05],
  ],
};
// Keep the moving parts separate without changing the original strokes.
export const iconParts = {
  trash: ['trashBin', 'trashLid'],
  save: ['tray', 'arrow'],
  together: ['friend', 'companion'],
};
for (const [name, parts] of Object.entries(iconParts)) ICONS[name] = parts.flatMap(part => ICONS[part]);
ICONS.redo = ICONS.undo.map(([pts, a, b]) => [pts.map(([x, y]) => [24 - x, y]), a, b]);

function circle(cx, cy, r, fromDeg, toDeg) {
  const pts = [];
  for (let d = fromDeg; d <= toDeg; d += 15) {
    const a = (d * Math.PI) / 180;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

/** Points every half unit along the polyline, with a pressure that swells and fades. */
function handStroke(points, start, end) {
  const out = [];
  const lens = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  const total = lens.reduce((a, b) => a + b, 0);
  let run = 0;
  const pressure = (d) => {
    const t = d / total;
    if (t < 0.3) return start + (1 - start) * (t / 0.3);
    if (t > 0.7) return end + (1 - end) * ((1 - t) / 0.3);
    return 1;
  };
  points.slice(1).forEach((b, i) => {
    const a = points[i];
    const steps = Math.max(1, Math.ceil(lens[i] / 0.5));
    // Long straight runs bow a little, alternating sides, the way a hand drifts.
    const bow = lens[i] > 5 ? BOW * (i % 2 ? -1 : 1) : 0;
    const nx = -(b[1] - a[1]) / lens[i], ny = (b[0] - a[0]) / lens[i];
    for (let s = 0; s < steps; s++) {
      const t = s / steps, k = bow * Math.sin(Math.PI * t);
      out.push(a[0] + (b[0] - a[0]) * t + nx * k, a[1] + (b[1] - a[1]) * t + ny * k, pressure(run + lens[i] * t));
    }
    run += lens[i];
  });
  const last = points.at(-1);
  out.push(last[0], last[1], end);
  return out;
}

/** An SVG path that records what traceSamples draws. */
function svgPath() {
  let d = '';
  const f = (v) => +v.toFixed(2);
  return {
    moveTo(x, y) { d += `M${f(x)} ${f(y)}`; },
    lineTo(x, y) { d += `L${f(x)} ${f(y)}`; },
    arc(cx, cy, r, a0, a1) {
      const at = (a) => `${f(cx + Math.cos(a) * r)} ${f(cy + Math.sin(a) * r)}`;
      d += `L${at(a0)}`;
      // A full turn can't be one SVG arc; two halves can.
      const parts = a1 - a0 >= Math.PI * 2 - 1e-6 ? [a0 + Math.PI, a1] : [a1];
      for (const end of parts) d += `A${f(r)} ${f(r)} 0 0 1 ${at(end)}`;
    },
    closePath() { d += 'Z'; },
    get d() { return d; },
  };
}

const cache = new Map();

export function iconPath(name) {
  if (!cache.has(name)) {
    const path = svgPath();
    for (const [points, start, end] of ICONS[name]) {
      traceSamples(path, sampleStroke(handStroke(points, start, end), SIZE, { pen: true }));
    }
    cache.set(name, path.d);
  }
  return cache.get(name);
}

export const ICON_NAMES = Object.keys(ICONS);
