# DrawAPoint

A quiet, endless sheet of paper in the browser.

![DrawAPoint: “Draw a point” written in ochre ink on dark paper](preview.png)

**[m1tyarch.github.io/DrawAPoint](https://m1tyarch.github.io/DrawAPoint/)**

- Ink that responds: stylus pressure, and with a mouse or finger, speed.
- Seven pigments that read well on dark paper and on light.
- Paste or drop a screenshot, then draw over it.
- Save the drawing as a picture; on a phone, share it straight away. The picture carries the drawing: drop it back in, on any device, and it returns as ink you can keep working on.
- Your personal page stays in this browser and works offline.
- **Draw together** makes a shared copy for up to eight people. Anyone with the link can edit it. The original stays on this device.

## Draw together

Choose the two figures beside the zoom level, then **Create link**. Send the link to a friend.
Each person has their own view, colours and undo history. Anyone can erase ink or save a PNG.
**Leave** returns to your personal page. The browser that created the link can also clear the page or **End sharing** for everyone.

When browser storage is available, unconfirmed edits stay in this browser. Reopen the same link to send them once the connection returns.

Shared drawings are stored on Cloudflare and deleted after 20 days without edits. Opening the link or moving the pointer leaves that deadline alone. Save a PNG to keep an editable copy.
A shared page holds up to 5,000 items and 6 MB of encoded drawing data.

## Hands

| | |
|---|---|
| Draw | drag · stylus |
| Move the page | two fingers · Space + drag · middle or right mouse button · Move tool |
| Zoom | pinch · Ctrl + scroll · Ctrl + / − |
| 100% · fit drawing | 0 · Shift 1 (or click / double-click the zoom) |
| Pen · Eraser · Move | P · E · V |
| Erase temporarily | Hold E, release to return to the previous tool |
| Pigments · size | 1–7 · [ ] |
| Straight line | Hold Shift while drawing |
| Make a shape true | Hold still at the end of a line, circle, oval, rectangle, triangle, pentagon or arrow; Ctrl Z gives your own back |
| Undo · redo | Ctrl Z · Ctrl Shift Z · mouse back · forward |
| Save as a picture | Ctrl S |
| Light or dark | T |
| Hide or show tools | H · move the pointer to the bottom edge or touch it with two fingers to bring them back |

Once a stylus is used, a finger moves the page instead of drawing.
Shortcuts work in any keyboard layout: Ctrl Я is Ctrl Z.

## Inside

Plain ES modules, no build, no dependencies.

```
src/ink.js       points → smooth, pressure-shaped outline
src/scene.js     the document and its undoable changes
src/view.js      camera
src/render.js    paper and ink on two canvases
src/store.js     IndexedDB; brings over drawings from older versions
src/main.js      input, tools, dock
src/room.js      shared edits, reconnects and cursors
server/worker.js Cloudflare Durable Object per shared page
```

Run locally with any static server (modules don't load from `file://`):

```sh
python3 -m http.server
node --test test/
```

Run the browser checks with `sh test/browser/run.sh` (Node.js 22.4+ and Firefox on PATH).
The script starts a loopback server and headless Firefox with a fresh, disposable profile.

For local sharing, run `npx wrangler@4 dev --local --config server/wrangler.toml --port 8787` alongside the static server.
Open the site on localhost and run `sh test/browser/run.sh rooms` to check collaboration in two isolated Firefox profiles.
