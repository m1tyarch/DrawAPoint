import { test } from 'node:test';
import assert from 'node:assert/strict';

import { iconPath, ICON_NAMES } from '../src/icons.js';

test('every icon the page asks for is drawn', () => {
  for (const name of ['pen', 'eraser', 'move', 'undo', 'redo', 'save', 'theme', 'trash', 'together']) {
    assert.ok(ICON_NAMES.includes(name), name);
    const d = iconPath(name);
    assert.match(d, /^M/, name);
    assert.match(d, /^[MLAZ0-9 .\-]+$/, `${name}: only M, L, A, Z and numbers`);
    assert.ok(!/NaN|Infinity/.test(d), name);
  }
});

test('icons are the same every time: no randomness in the hand', () => {
  assert.equal(iconPath('theme'), iconPath('theme'));
});
