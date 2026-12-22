import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIFETIME, validEdit, validPreview } from '../server/protocol.js';

const stroke = { id: 'one', pts: [0, 1, 0.4, 2, 3, 0.7], size: 8, pigment: 'ink', pen: true };
const edit = { add: [stroke], remove: [], move: [] };

test('shared pages expire after 20 days', () => {
  assert.equal(LIFETIME, 1728000000);
});

test('reject invalid or excessively long shared strokes before rendering', () => {
  assert.ok(validEdit(edit));
  for (const pts of [[], [1], [NaN, 1, 1], [1, 2, 5], [0, 0, 1, 9999999, 1, 1]]) {
    assert.ok(!validEdit({ ...edit, add: [{ ...stroke, pts }] }));
  }
  assert.ok(!validEdit({ ...edit, add: [{ ...stroke, pigment: 'unknown' }] }));
  assert.ok(!validEdit({ ...edit, remove: [{}] }));
  assert.ok(validPreview({ x: 0, y: -20, pigment: 'ink', stroke }));
  assert.ok(!validPreview({ x: Infinity, y: 4, pigment: 'ink' }));
});

test('image placement and type are checked before distribution', () => {
  const image = { id: 'img', x: 9, y: 12, w: 80, h: 50, nw: 80, nh: 50, type: 'image/png', data: 'YWJj' };
  assert.ok(validEdit({ ...edit, add: [image] }));
  assert.ok(!validEdit({ ...edit, add: [{ ...image, type: 'text/html' }] }));
  assert.ok(!validEdit({ ...edit, move: [{ ...image, w: -5 }] }));
});
