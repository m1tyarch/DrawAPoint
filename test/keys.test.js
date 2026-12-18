import { test } from 'node:test';
import assert from 'node:assert/strict';

import { keyOf } from '../src/keys.js';

const ev = (key, code) => ({ key, code });

test('Latin layouts keep their own letters (Dvorak, Colemak)', () => {
  assert.equal(keyOf(ev('z', 'KeyZ')), 'z');
  assert.equal(keyOf(ev('Z', 'KeyZ')), 'z');
  assert.equal(keyOf(ev(';', 'KeyZ')), ';'); // Dvorak: the Z position types ';'
  assert.equal(keyOf(ev('z', 'Slash')), 'z'); // Dvorak: Z lives elsewhere
});

test('Cyrillic and other non-Latin layouts use the physical key', () => {
  assert.equal(keyOf(ev('я', 'KeyZ')), 'z');
  assert.equal(keyOf(ev('Я', 'KeyZ')), 'z');
  assert.equal(keyOf(ev('н', 'KeyY')), 'y');
  assert.equal(keyOf(ev('у', 'KeyE')), 'e');
  assert.equal(keyOf(ev('х', 'BracketLeft')), '[');
  assert.equal(keyOf(ev('ъ', 'BracketRight')), ']');
  assert.equal(keyOf(ev('ζ', 'KeyZ')), 'z'); // Greek
});

test('named keys pass through', () => {
  assert.equal(keyOf(ev('Escape', 'Escape')), 'escape');
  assert.equal(keyOf(ev('Delete', 'Delete')), 'delete');
  assert.equal(keyOf(ev('0', 'Digit0')), '0');
});
