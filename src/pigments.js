// The palette. A stroke remembers its pigment, not a colour, so a drawing
// reads well in both themes: ink is bone-white at night and soot by day.

export const PIGMENTS = [
  { id: 'ink',       name: 'Ink',       dark: '#ebe4d6', light: '#2b2621' },
  { id: 'ochre',     name: 'Ochre',     dark: '#e3b25a', light: '#b07c1c' },
  { id: 'cinnabar',  name: 'Cinnabar',  dark: '#e9785a', light: '#b5432a' },
  { id: 'moss',      name: 'Moss',      dark: '#a7bf72', light: '#5c7a2c' },
  { id: 'verdigris', name: 'Verdigris', dark: '#72bcae', light: '#2a7a6c' },
  { id: 'indigo',    name: 'Indigo',    dark: '#93a6e6', light: '#33479a' },
  { id: 'plum',      name: 'Plum',      dark: '#c991be', light: '#7b3d70' },
];

const byId = new Map(PIGMENTS.map((p) => [p.id, p]));

export function colorOf(pigmentId, theme) {
  return (byId.get(pigmentId) || PIGMENTS[0])[theme];
}

export function isPigment(id) {
  return byId.has(id);
}

/** The pigment closest to a hex colour, for drawings from older versions. */
export function nearestPigment(hex) {
  const rgb = parseHex(hex);
  if (!rgb) return PIGMENTS[0].id;
  // Near-white and near-black were the old default ink in either theme.
  const lum = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const chroma = Math.max(...rgb) - Math.min(...rgb);
  if (chroma < 40 && (lum > 200 || lum < 60)) return 'ink';
  let best = PIGMENTS[0].id, bestD = Infinity;
  for (const p of PIGMENTS) {
    for (const theme of ['dark', 'light']) {
      const c = parseHex(p[theme]);
      const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
      if (d < bestD) { bestD = d; best = p.id; }
    }
  }
  return best;
}

function parseHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
