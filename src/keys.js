// Which key was pressed, for shortcuts.
//
// A Latin layout keeps its own letters, so Ctrl Z on Dvorak is where Z is
// printed. A layout without Latin letters (Russian, Greek, …) would make every
// shortcut silent, so there the key's position on a QWERTY board counts:
// Ctrl Я is Ctrl Z, as people expect.

const PUNCTUATION = {
  BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=',
  Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", Backquote: '`',
};

export function keyOf(e) {
  const key = e.key.toLowerCase();
  if (key.length > 1 || key.charCodeAt(0) < 128) return key;
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit(\d)$/.exec(e.code);
  if (digit) return digit[1];
  return PUNCTUATION[e.code] || key;
}
