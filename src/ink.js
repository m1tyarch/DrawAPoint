// Ink: turns the points a hand left behind into the shape of a stroke.
//
// A stroke stores what was sensed: a flat list [x, y, pressure, …] in world
// units. Here that becomes samples {x, y, r} along a smooth curve, and then a
// filled outline: one polygon with round ends, plus a disc wherever the line
// turns tighter than it is thick, where the polygon would fold over itself.

const MIN_RADIUS = 0.3;

/** Radius for a pressure in [0, 1]: a light touch still leaves a mark. */
export function radiusFor(size, pressure) {
  return Math.max(MIN_RADIUS, (size / 2) * (0.2 + 0.8 * pressure));
}

/**
 * Samples along the stroke.
 * options.pen  - pressure came from a real stylus: no artificial taper.
 * options.done - the stroke is finished: its end may taper too.
 */
export function sampleStroke(pts, size, { pen = false, done = true } = {}) {
  const n = pts.length / 3;
  if (n === 0) return [];
  if (n === 1) return [{ x: pts[0], y: pts[1], r: radiusFor(size, pts[2]) }];

  const spacing = Math.max(0.5, size * 0.15);
  const out = [];
  const at = (i) => Math.min(n - 1, Math.max(0, i)) * 3;

  for (let i = 0; i < n - 1; i++) {
    const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
    const len = Math.hypot(pts[c] - pts[b], pts[c + 1] - pts[b + 1]);
    const steps = Math.max(1, Math.ceil(len / spacing));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push({
        x: catmullRom(pts[a], pts[b], pts[c], pts[d], t),
        y: catmullRom(pts[a + 1], pts[b + 1], pts[c + 1], pts[d + 1], t),
        p: pts[b + 2] + (pts[c + 2] - pts[b + 2]) * t,
      });
    }
  }
  const last = (n - 1) * 3;
  out.push({ x: pts[last], y: pts[last + 1], p: pts[last + 2] });

  // Distance travelled along the curve, for the tapers.
  let total = 0;
  out[0].d = 0;
  for (let i = 1; i < out.length; i++) {
    total += Math.hypot(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y);
    out[i].d = total;
  }

  // Readings jitter from one event to the next: positions by whole pixels,
  // pressure by a few percent. An outline that follows them looks chewed, so
  // the width breathes slowly and the path irons out the pixel steps.
  smooth(out, ['p'], pen ? size * 0.5 : size * 1.5);
  // A fast hand reports points far apart, each off by up to half a pixel; the
  // window must span at least one gap to average that error away.
  const gap = total / (n - 1);
  smooth(out, ['x', 'y'], Math.max(1.5, size * 0.25, Math.min(gap, 16)), true);

  const taper = pen ? 0 : Math.min(size * 2.5, total / 2);
  return out.map(({ x, y, p, d }) => {
    let k = 1;
    if (taper > 0) {
      k *= taperAt(d / taper);
      if (done) k *= taperAt((total - d) / taper);
    }
    return { x, y, r: Math.max(MIN_RADIUS, radiusFor(size, p) * k) };
  });
}

// Each sample takes the mean of the stretch of line around it, within `reach`
// along the curve. With `pinned`, the stretch shrinks near the ends so the
// ends stay exactly where the hand put them.
function smooth(samples, keys, reach, pinned = false) {
  if (reach <= 0) return;
  const total = samples.at(-1).d;
  const raw = keys.map((k) => samples.map((s) => s[k]));
  const sums = keys.map(() => 0);
  let lo = 0, hi = 0;
  for (let i = 0; i < samples.length; i++) {
    const d = samples[i].d;
    const r = pinned ? Math.min(reach, d, total - d) : reach;
    // A shrinking window can't use running sums; near the ends, average directly.
    if (r < reach) {
      let a = i, b = i;
      while (a > 0 && samples[a - 1].d >= d - r) a--;
      while (b < samples.length - 1 && samples[b + 1].d <= d + r) b++;
      keys.forEach((k, j) => {
        let sum = 0;
        for (let m = a; m <= b; m++) sum += raw[j][m];
        samples[i][k] = sum / (b - a + 1);
      });
      continue;
    }
    while (hi < samples.length && samples[hi].d <= d + reach) { keys.forEach((_, j) => { sums[j] += raw[j][hi]; }); hi++; }
    while (samples[lo].d < d - reach) { keys.forEach((_, j) => { sums[j] -= raw[j][lo]; }); lo++; }
    keys.forEach((k, j) => { samples[i][k] = sums[j] / (hi - lo); });
  }
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (3 * p1 - p0 - 3 * p2 + p3) * t3);
}

// 0 → thin, 1 → full; eased so the tip swells quickly, like a nib meeting paper.
function taperAt(u) {
  if (u >= 1) return 1;
  const e = 1 - (1 - u) * (1 - u);
  return 0.3 + 0.7 * e;
}

/**
 * Writes the outline of `samples` into `path` (a Path2D or a canvas context).
 * Every sub-path winds the same way, so a single nonzero fill is their union.
 */
export function traceSamples(path, samples) {
  const n = samples.length;
  if (n === 0) return;
  const disc = (s) => {
    path.moveTo(s.x + s.r, s.y);
    path.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    path.closePath();
  };
  if (n === 1) { disc(samples[0]); return; }

  // Normal at each sample, from its neighbours; and where the turn is tight.
  const nx = new Float64Array(n), ny = new Float64Array(n);
  const tight = [];
  for (let i = 0; i < n; i++) {
    const a = samples[Math.max(0, i - 1)], b = samples[Math.min(n - 1, i + 1)];
    let dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    if (len < 1e-9) { dx = 1; dy = 0; len = 1; }
    nx[i] = -dy / len; ny[i] = dx / len;
    if (i > 0 && i < n - 1) {
      const s = samples[i], p = samples[i - 1], q = samples[i + 1];
      const l1 = Math.hypot(s.x - p.x, s.y - p.y), l2 = Math.hypot(q.x - s.x, q.y - s.y);
      if (l1 < 1e-9 || l2 < 1e-9) continue;
      const cos = ((s.x - p.x) * (q.x - s.x) + (s.y - p.y) * (q.y - s.y)) / (l1 * l2);
      const turn = Math.acos(Math.max(-1, Math.min(1, cos)));
      // Radius of the bend here; tighter than the stroke's half-width, the inner edge folds.
      if (turn > 1e-6 && ((l1 + l2) / 2) / turn < s.r * 1.1) tight.push(s);
    }
  }

  // Right edge forwards, round end, left edge back, round start.
  const right = (i) => [samples[i].x - nx[i] * samples[i].r, samples[i].y - ny[i] * samples[i].r];
  const left = (i) => [samples[i].x + nx[i] * samples[i].r, samples[i].y + ny[i] * samples[i].r];
  path.moveTo(...right(0));
  for (let i = 1; i < n; i++) path.lineTo(...right(i));
  const e = samples[n - 1], ea = Math.atan2(-ny[n - 1], -nx[n - 1]);
  path.arc(e.x, e.y, e.r, ea, ea + Math.PI);
  for (let i = n - 2; i >= 0; i--) path.lineTo(...left(i));
  const s0 = samples[0], sa = Math.atan2(ny[0], nx[0]);
  path.arc(s0.x, s0.y, s0.r, sa, sa + Math.PI);
  path.closePath();

  for (const s of tight) disc(s);
}

const SNAP = (4 * Math.PI) / 180;

/**
 * The hand's path laid straight, from where it started to where it is now
 * (`pts` as stored: x, y, pressure, …). Each point keeps its pressure and
 * lands as far along the line as it was along the path, so a pen still
 * swells and thins. A line within 4° of level, upright or diagonal is set
 * exactly so.
 */
export function straighten(pts) {
  const n = pts.length / 3;
  if (n < 2) return pts;
  const x0 = pts[0], y0 = pts[1];
  let dx = pts[(n - 1) * 3] - x0, dy = pts[(n - 1) * 3 + 1] - y0;
  const angle = Math.atan2(dy, dx);
  const square = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  if (Math.abs(angle - square) < SNAP) {
    const len = Math.hypot(dx, dy);
    dx = Math.cos(square) * len;
    dy = Math.sin(square) * len;
    if (Math.abs(dx) < 1e-9) dx = 0;
    if (Math.abs(dy) < 1e-9) dy = 0;
  }
  const along = [0];
  for (let i = 1; i < n; i++) {
    along.push(along[i - 1] + Math.hypot(pts[i * 3] - pts[i * 3 - 3], pts[i * 3 + 1] - pts[i * 3 - 2]));
  }
  const total = along[n - 1] || 1;
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = along[i] / total;
    out.push(x0 + dx * t, y0 + dy * t, pts[i * 3 + 2]);
  }
  return out;
}

/** Length of the line through the samples. */
export function samplesLength(samples) {
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    total += Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y);
  }
  return total;
}

/**
 * The first `fraction` of the line, measured along it: how much of a stroke
 * shows while it is being drawn back in or wound up. The cut falls between
 * two samples, so the end moves smoothly rather than in steps.
 */
export function samplesPrefix(samples, fraction) {
  if (fraction >= 1) return samples;
  if (fraction <= 0 || samples.length === 0) return [];
  const want = samplesLength(samples) * fraction;
  const out = [samples[0]];
  let run = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (run + len >= want) {
      const t = len ? (want - run) / len : 0;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, r: a.r + (b.r - a.r) * t });
      return out;
    }
    out.push(b);
    run += len;
  }
  return out;
}

/** Bounding box of samples, including their thickness. */
export function samplesBox(samples) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of samples) {
    minX = Math.min(minX, s.x - s.r);
    minY = Math.min(minY, s.y - s.r);
    maxX = Math.max(maxX, s.x + s.r);
    maxY = Math.max(maxY, s.y + s.r);
  }
  return { minX, minY, maxX, maxY };
}

/** Does a disc at (x, y) with radius r touch the inked shape? */
export function samplesHit(samples, x, y, r) {
  for (let i = 0; i < samples.length; i++) {
    const b = samples[i];
    if (i === 0) {
      if (Math.hypot(x - b.x, y - b.y) <= b.r + r) return true;
      continue;
    }
    const a = samples[i - 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
    const px = a.x + dx * t, py = a.y + dy * t;
    if (Math.hypot(x - px, y - py) <= a.r + (b.r - a.r) * t + r) return true;
  }
  return false;
}
