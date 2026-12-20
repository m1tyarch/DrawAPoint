// Motion for undo, redo and the eraser: a stroke that leaves winds back up
// from its end to its start, one that returns is drawn again from its start.
// Pictures fade. A shape made true flows between the hand's line and its own. Quick, so holding Ctrl Z never waits on it.

const MIN_MS = 140;
const MAX_MS = 260;

/** How long a stroke of this many screen pixels takes to wind up or draw in. */
export function durationFor(screenLength) {
  return Math.min(MAX_MS, Math.max(MIN_MS, MIN_MS + screenLength * 0.12));
}

const easeOut = (t) => 1 - (1 - t) ** 3;

/** A stroke part way from one shape to another; both have as many points. */
export function morphed(from, to, t) {
  return from.map((v, i) => v + (to[i] - v) * t);
}
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * What a moving thing looks like at `now`.
 * m: { item, kind: 'stroke' | 'image', dir: 'in' | 'out', start, duration, alpha }
 */
export function frameOf(m, now) {
  const t = Math.min(1, Math.max(0, (now - m.start) / m.duration));
  if (m.kind === 'morph') return { stroke: m.item, pts: morphed(m.from, m.to, easeInOut(t)), alpha: 1 };
  if (m.kind === 'image') return { image: m.item, alpha: m.dir === 'in' ? t : 1 - t };
  const fraction = m.dir === 'in' ? easeOut(t) : 1 - easeInOut(t);
  return { stroke: m.item, fraction, alpha: m.alpha };
}
