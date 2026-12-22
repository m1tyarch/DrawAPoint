// The drawing travels inside its own picture. A saved PNG carries the strokes
// and pictures in a private chunk of its own; any program shows it as an
// ordinary image, and DrawAPoint, given it back, gets ink rather than pixels.
//
// PNG: an 8-byte signature, then chunks of length, type, data and CRC-32. A
// chunk type in lowercase first and last letters ("daPt") is ancillary and
// safe to copy, so other programs keep it or drop it, never fail on it.

import { isPigment } from './pigments.js';

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const TYPE = 'daPt';
const APP = 'drawapoint';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function isPng(png) {
  return png.length > 8 && SIGNATURE.every((b, i) => png[i] === b);
}

/** Every chunk of a PNG: { type, start, end, data } (start/end span the whole chunk). */
function chunks(png) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out = [];
  for (let at = 8; at + 12 <= png.length;) {
    const len = view.getUint32(at);
    const end = at + 12 + len;
    if (end > png.length) break;
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    out.push({ type, start: at, end, data: png.subarray(at + 8, at + 8 + len), crc: view.getUint32(at + 8 + len) });
    at = end;
  }
  return out;
}

/** The PNG with `data` in a chunk of its own, just before the end. */
export function withDrawing(png, data) {
  if (!isPng(png)) throw new Error('not a PNG');
  const iend = chunks(png).find((c) => c.type === 'IEND');
  if (!iend) throw new Error('PNG has no end');
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set([...TYPE].map((c) => c.charCodeAt(0)), 4);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, iend.start));
  out.set(chunk, iend.start);
  out.set(png.subarray(iend.start), iend.start + chunk.length);
  return out;
}

/** The drawing's bytes inside a PNG, or null when there are none or they were damaged. */
export function drawingIn(png) {
  if (!isPng(png)) return null;
  for (const c of chunks(png)) {
    if (c.type !== TYPE) continue;
    const crc = crc32(png.subarray(c.start + 4, c.end - 4));
    return crc === c.crc ? c.data : null;
  }
  return null;
}

// --- The drawing itself ---------------------------------------------------

async function squeeze(bytes, how) {
  const stream = new Blob([bytes]).stream().pipeThrough(how);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const round = (v) => Math.round(v * 100) / 100;

/**
 * Strokes and pictures, compressed, placed around the centre of `box` so
 * they can be set down anywhere.
 */
export async function packDrawing({ strokes, images }, box) {
  const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
  const json = {
    app: APP,
    v: 1,
    strokes: strokes.map((s) => ({
      pigment: s.pigment, size: s.size, pen: s.pen,
      pts: s.pts.map((v, i) => (i % 3 === 0 ? round(v - cx) : i % 3 === 1 ? round(v - cy) : v)),
    })),
    images: await Promise.all(images.map(async (m) => ({
      x: round(m.x - cx), y: round(m.y - cy), w: m.w, h: m.h, nw: m.nw, nh: m.nh,
      type: m.blob.type, data: toBase64(new Uint8Array(await m.blob.arrayBuffer())),
    }))),
  };
  return squeeze(new TextEncoder().encode(JSON.stringify(json)), new CompressionStream('deflate'));
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * What packDrawing made, back: { strokes, images } around (0, 0), without ids.
 * Null for anything else; whatever does not hold together is left out.
 */
export async function unpackDrawing(bytes) {
  let json;
  try {
    json = JSON.parse(new TextDecoder().decode(await squeeze(bytes, new DecompressionStream('deflate'))));
  } catch {
    return null;
  }
  if (json?.app !== APP || !Array.isArray(json.strokes) || !Array.isArray(json.images)) return null;
  const strokes = json.strokes
    .filter((s) => Array.isArray(s?.pts) && s.pts.length >= 3 && s.pts.length % 3 === 0 && s.pts.every(finite) && finite(s.size) && s.size > 0)
    .map((s) => ({ pigment: isPigment(s.pigment) ? s.pigment : 'ink', size: s.size, pen: s.pen === true, pts: s.pts }));
  const images = json.images
    .filter((m) => [m?.x, m?.y, m?.w, m?.h, m?.nw, m?.nh].every(finite) && m.w > 0 && m.h > 0 && typeof m.data === 'string' && /^image\//.test(m.type))
    .flatMap((m) => {
      try {
        return [{ x: m.x, y: m.y, w: m.w, h: m.h, nw: m.nw, nh: m.nh, blob: new Blob([fromBase64(m.data)], { type: m.type }) }];
      } catch {
        return [];
      }
    });
  return { strokes, images };
}
