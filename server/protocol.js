import { isPigment } from '../src/pigments.js';

export const LIFETIME = 20 * 24 * 60 * 60 * 1000;
export const MAX_BYTES = 6_000_000;
export const MAX_ITEMS = 5000;
export const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
const coordinate = n => Number.isFinite(n) && Math.abs(n) <= 10_000_000;
const dimension = n => Number.isFinite(n) && n > 0 && n <= 100_000;

export function validStroke(s) {
  if (!isPigment(s.pigment) || !(s.size >= 0.5 && s.size <= 100) || !Number.isFinite(s.size)) return false;
  const pts = s.pts;
  if (!Array.isArray(pts) || !pts.length || pts.length % 3 || pts.length > 90000) return false;
  let length = 0;
  for (let i = 0; i < pts.length; i += 3) {
    if (!coordinate(pts[i]) || !coordinate(pts[i + 1]) || !Number.isFinite(pts[i + 2])
        || pts[i + 2] < 0 || pts[i + 2] > 1) return false;
    if (i) length += Math.hypot(pts[i] - pts[i - 3], pts[i + 1] - pts[i - 2]);
  }
  return length <= 100000;
}

function validPlacement(m) {
  return !!m && validId(m.id) && coordinate(m.x) && coordinate(m.y) && dimension(m.w) && dimension(m.h);
}

function validItem(item) {
  if (!item || !validId(item.id)) return false;
  if (item.pts) return validStroke(item) && typeof item.pen === 'boolean';
  return validPlacement(item) && dimension(item.nw) && dimension(item.nh)
    && ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(item.type)
    && typeof item.data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(item.data) && item.data.length % 4 === 0;
}

export function validEdit({ add, remove, move }) {
  if (![add, remove, move].every(Array.isArray) || add.length + remove.length + move.length > MAX_ITEMS * 2) return false;
  if (!add.every(validItem) || !remove.every(validId) || !move.every(validPlacement)) return false;
  const ids = [...remove, ...add.map(m => m.id), ...move.map(m => m.id)];
  return ids.length === new Set(ids).size;
}

export function validPreview(p) {
  return p === null || (!!p && coordinate(p.x) && coordinate(p.y) && isPigment(p.pigment)
    && (!p.stroke || (p.stroke.pts?.length <= 960 && validStroke(p.stroke))));
}
