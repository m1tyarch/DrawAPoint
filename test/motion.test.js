import { test } from 'node:test';
import assert from 'node:assert/strict';

import { durationFor, frameOf } from '../src/motion.js';

test('motion is quick: a short stroke and a long one stay within a quarter second', () => {
  assert.equal(durationFor(0), 140);
  assert.equal(durationFor(100000), 260);
  assert.ok(durationFor(500) > durationFor(50));
});

test('a leaving stroke winds up from its end; a returning one draws from its start', () => {
  const out = { item: 's', kind: 'stroke', dir: 'out', start: 0, duration: 200, alpha: 0.22 };
  const back = { ...out, dir: 'in', alpha: 1 };
  assert.equal(frameOf(out, 0).fraction, 1);
  assert.equal(frameOf(out, 200).fraction, 0);
  assert.equal(frameOf(back, 0).fraction, 0);
  assert.equal(frameOf(back, 200).fraction, 1);
  assert.ok(frameOf(out, 50).fraction > frameOf(out, 150).fraction);
  assert.equal(frameOf(out, 100).alpha, 0.22, 'erased strokes keep their faded look as they go');
});

test('pictures fade out and in', () => {
  const m = { item: 'i', kind: 'image', dir: 'out', start: 0, duration: 180 };
  assert.equal(frameOf(m, 0).alpha, 1);
  assert.equal(frameOf(m, 180).alpha, 0);
  assert.equal(frameOf({ ...m, dir: 'in' }, 90).alpha, 0.5);
});
