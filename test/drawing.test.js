import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crc32 as zlibCrc } from 'node:zlib';

import { crc32, withDrawing, drawingIn, packDrawing, unpackDrawing } from '../src/drawing.js';

const png = new Uint8Array(readFileSync(new URL('../icons/apple-touch-icon.png', import.meta.url)));
const bytes = (s) => new TextEncoder().encode(s);

function chunkTypes(p) {
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const out = [];
  for (let at = 8; at < p.length; at += 12 + v.getUint32(at)) out.push(String.fromCharCode(...p.subarray(at + 4, at + 8)));
  return out;
}

test('crc32 is the PNG one', () => {
  const b = bytes('IEND and some more bytes');
  assert.equal(crc32(b), zlibCrc(b));
});

test('a drawing tucked into a PNG comes back out; the picture is untouched', () => {
  const data = bytes('hello, ink');
  const out = withDrawing(png, data);
  assert.deepEqual(drawingIn(out), data);
  const types = chunkTypes(out);
  assert.equal(types.at(-1), 'IEND', 'the end stays last');
  assert.equal(types.at(-2), 'daPt');
  assert.deepEqual(types.filter((t) => t !== 'daPt'), chunkTypes(png), 'every other chunk kept, in order');
  const v = new DataView(out.buffer);
  const at = out.length - 12 - 12 - data.length; // daPt chunk start (IEND is 12 bytes)
  assert.equal(v.getUint32(at + 8 + data.length), zlibCrc(out.subarray(at + 4, at + 8 + data.length)), 'its CRC is right');
});

test('a plain PNG, something else, or a damaged drawing gives nothing', () => {
  assert.equal(drawingIn(png), null);
  assert.equal(drawingIn(bytes('GIF89a, not a png at all')), null);
  const out = withDrawing(png, bytes('hello, ink'));
  out[out.length - 20] ^= 0xff; // a bit flipped inside the drawing
  assert.equal(drawingIn(out), null);
});

test('strokes and pictures survive the trip, set around the middle', async () => {
  const blob = new Blob([png], { type: 'image/png' });
  const doc = {
    strokes: [
      { id: 's1', pigment: 'ochre', size: 8, pen: true, pts: [100, 200, 0.5, 300, 400, 0.75] },
      { id: 's2', pigment: 'ink', size: 3, pen: false, pts: [150, 250, 1] },
    ],
    images: [{ id: 'i1', x: 120, y: 220, w: 60, h: 40, nw: 180, nh: 120, blob }],
  };
  const box = { minX: 100, minY: 200, maxX: 300, maxY: 400 }; // centre 200, 300
  const back = await unpackDrawing(drawingIn(withDrawing(png, await packDrawing(doc, box))));
  assert.deepEqual(back.strokes, [
    { pigment: 'ochre', size: 8, pen: true, pts: [-100, -100, 0.5, 100, 100, 0.75] },
    { pigment: 'ink', size: 3, pen: false, pts: [-50, -50, 1] },
  ]);
  const [m] = back.images;
  assert.deepEqual({ x: m.x, y: m.y, w: m.w, h: m.h, nw: m.nw, nh: m.nh }, { x: -80, y: -80, w: 60, h: 40, nw: 180, nh: 120 });
  assert.equal(m.blob.type, 'image/png');
  assert.deepEqual(new Uint8Array(await m.blob.arrayBuffer()), png);
});

test('a drawing from elsewhere is read with care', async () => {
  assert.equal(await unpackDrawing(bytes('not compressed at all')), null);
  const pack = async (json) => new Uint8Array(await new Response(new Blob([JSON.stringify(json)]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  assert.equal(await unpackDrawing(await pack({ app: 'other', strokes: [], images: [] })), null);
  const back = await unpackDrawing(await pack({ app: 'drawapoint', v: 1, images: [], strokes: [
    { pigment: 'gold-leaf', size: 8, pts: [0, 0, 1] },        // unknown pigment: ink
    { pigment: 'ink', size: 8, pts: [0, 0, 1, 5] },           // broken points: left out
    { pigment: 'ink', size: 8, pts: [0, 'x', 1] },            // not numbers: left out
    { pigment: 'ink', size: -1, pts: [0, 0, 1] },             // no size: left out
  ] }));
  assert.deepEqual(back.strokes, [{ pigment: 'ink', size: 8, pen: false, pts: [0, 0, 1] }]);
});
