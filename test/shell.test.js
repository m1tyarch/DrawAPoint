import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const shell = [...readFileSync(new URL('sw.js', root), 'utf8').matchAll(/^\s+'([^']+)',$/gm)].map((m) => m[1]);
const dir = (d) => readdirSync(new URL(d, root)).map((f) => `${d}/${f}`);

test('the offline copy holds every file the page loads', () => {
  const needed = [
    'index.html', 'style.css', 'favicon.svg', 'manifest.webmanifest',
    ...dir('src'), ...dir('icons'), ...dir('fonts').filter((f) => f.endsWith('.woff2')),
  ];
  for (const f of needed) assert.ok(shell.includes(f), `sw.js is missing ${f}`);
});

test('the offline copy names nothing that does not exist', () => {
  for (const f of shell.filter((f) => f !== './')) readFileSync(new URL(f, root));
});

test('the manifest icons exist', () => {
  const m = JSON.parse(readFileSync(new URL('manifest.webmanifest', root), 'utf8'));
  for (const i of m.icons) readFileSync(new URL(i.src, root));
});
