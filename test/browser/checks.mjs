import assert from 'node:assert/strict';

const ctrl = '\uE009';
const circle = Array.from({ length: 50 }, (_, k) => {
  const t = k / 49 * 2 * Math.PI;
  const r = 120 + Math.sin(k * 1.7) * 6;
  return [400 + r * Math.cos(t), 300 + r * Math.sin(t)];
});

async function page(b) {
  await b.wait(800); // Let the debounced save finish.
  return JSON.parse(await b.eval(`new Promise((resolve, reject) => {
    const open = indexedDB.open('drawapoint');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction('page').objectStore('page').get('main');
      read.onsuccess = () => resolve(JSON.stringify(read.result));
      read.onerror = () => reject(read.error);
      db.close();
    };
  })`));
}

async function spread(b) {
  const { pts } = (await page(b)).strokes.at(-1);
  const mid = values => (Math.min(...values) + Math.max(...values)) / 2;
  const x = mid(pts.filter((_, i) => i % 3 === 0));
  const y = mid(pts.filter((_, i) => i % 3 === 1));
  const radii = [];
  for (let i = 0; i < pts.length; i += 3) radii.push(Math.hypot(pts[i] - x, pts[i + 1] - y));
  return Math.max(...radii) - Math.min(...radii);
}

async function png(b) {
  await b.eval(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 50;
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([blob], 'picture.png', { type: 'image/png' }));
    document.querySelector('#stage').dispatchEvent(new DragEvent('drop', { clientX: 750, clientY: 300, dataTransfer }));
  })()`);
  const before = await page(b);
  assert.equal(before.images.length, 1);
  // Capture only this download in the isolated browser.
  const data = await b.eval(`new Promise(resolve => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = async function () {
      HTMLAnchorElement.prototype.click = click;
      const blob = await (await fetch(this.href)).blob();
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    };
    document.querySelector('#save').click();
  })`);
  assert.match(data, /^data:image\/png;base64,/);
  await b.eval("document.querySelector('#clear').click()");
  await b.eval(`(async () => {
    const blob = await (await fetch('${data}')).blob();
    const bitmap = await createImageBitmap(blob);
    if (bitmap.width < 100) throw Error('empty export');
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([blob], 'drawing.png', { type: 'image/png' }));
    document.querySelector('#stage').dispatchEvent(new DragEvent('drop', { clientX: 683, clientY: 340, dataTransfer }));
  })()`);
  const after = await page(b);
  const relative = drawing => drawing.strokes.map(({ pigment, size, pen, pts }) => ({
    pigment, size, pen,
    pts: pts.map((v, i) => i % 3 === 2 ? v : Math.round((v - pts[i % 3]) * 100)),
  }));
  assert.deepEqual(relative(after), relative(before), 'PNG restores editable ink');
  assert.equal(after.images[0].w, before.images[0].w);
  await b.keys(ctrl, 'z');
  const undone = await page(b);
  assert.equal(undone.strokes.length + undone.images.length, 0);

  // Re-encoding strips the drawing data. The same pixels should now move as a picture.
  await b.eval(`(async () => {
    const bitmap = await createImageBitmap(await (await fetch('${data}')).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([blob], 'flat.png', { type: 'image/png' }));
    document.querySelector('#stage').dispatchEvent(new DragEvent('drop', { clientX: 600, clientY: 340, dataTransfer }));
  })()`);
  const flat = await page(b);
  assert.equal(flat.strokes.length, 0);
  assert.equal(flat.images.length, 1);
  await b.stroke([[600, 340], [640, 340]]);
  assert.equal((await page(b)).images[0].x, flat.images[0].x + 40);
  await b.eval("document.querySelector('#clear').click()");
}

async function checkInkBend(b) {
  assert(await b.eval(`(async () => {
    const { createRenderer } = await import('./src/render.js');
    const paper = document.createElement('canvas');
    const live = document.createElement('canvas');
    const renderer = createRenderer(paper, live);
    renderer.resize(400, 400, 1);
    const stroke = { size: 18, pen: true, pigment: 'cinnabar',
      pts: [5,25,1, 25,25,1, 27,26,1, 28,28,1, 28,45,1] };
    const scene = { theme: 'dark', view: { x: 0, y: 0, scale: 8 } };
    renderer.drawPage({ ...scene, doc: { strokes: [stroke], images: [] } });
    renderer.drawLive({ ...scene, stroke });
    return [paper, live].every(c => {
      const data = c.getContext('2d').getImageData(160, 170, 80, 100).data;
      return data.every((v, i) => v === data[i % 4]);
    });
  })()`), 'a tight bend stays solid inside at 800% on both layers');
}

async function checkPan(b) {
  const result = await b.eval(`(async () => {
    const { createRenderer } = await import('./src/render.js');
    const canvas = document.createElement('canvas');
    const renderer = createRenderer(canvas, document.createElement('canvas'));
    const ctx = canvas.getContext('2d');
    const line = (x, y) => ({ size: 8, pigment: 'ink', pts: [x, y, 1, x + 10, y, 1] });
    const doc = { strokes: [line(40, 40), line(-15, 12), line(80, -12)], images: [] };
    const view = { x: 0, y: 0, scale: 1 };
    const scene = { doc, view, theme: 'dark' };
    const red = (x, y) => ctx.getImageData(2 * x, 2 * y, 1, 1).data[0];
    renderer.resize(120, 100, 2);
    renderer.drawPage(scene);
    let fills = 0;
    const fill = ctx.fill.bind(ctx);
    ctx.fill = path => { fills++; fill(path); };
    view.x = view.y = 20;
    renderer.drawPage(scene);
    if (fills !== 2 || red(65, 60) < 200 || red(10, 32) < 200 || red(105, 8) < 200) return 'exposed edges';
    for (let i = 0; i < 100; i++) {
      view.x -= 0.2;
      renderer.drawPage(scene);
    }
    if (red(45, 60) < 200 || red(65, 60) > 80) return 'fractional pan';
    fills = 0;
    doc.strokes.push(line(70, 50));
    renderer.drawPage(scene);
    if (fills !== 1 || red(75, 70) < 200) return 'append';
    doc.strokes.pop();
    renderer.drawPage(scene);
    if (red(75, 70) > 80) return 'remove';
    scene.theme = 'light';
    renderer.drawPage(scene);
    if (red(45, 60) > 80) return 'theme';
    view.scale = 1.5;
    renderer.drawPage(scene);
    if (red(45, 60) < 200 || red(67, 80) > 80) return 'zoom';
    return 'ok';
  })()`);
  assert.equal(result, 'ok', 'reuse of settled ink');
}

export async function checks(b) {
  await b.go();
  await checkInkBend(b);
  await checkPan(b);
  assert(await b.eval("!!document.querySelector('#paper') && !!document.querySelector('.pigment')"));
  assert(await b.eval("!document.querySelector('button[title]')"));
  await b.hover(JSON.parse(await b.eval(`(() => {
    const r = document.querySelector('[data-tool="eraser"]').getBoundingClientRect();
    return JSON.stringify([r.left + 12, r.top + 12]);
  })()`)));
  await b.wait(650);
  assert.equal(await b.eval("document.querySelector('#tooltip.shown')?.textContent"), 'Eraser (E)');
  await b.hover([300, 200]);
  assert(await b.eval("!document.querySelector('#tooltip.shown')"));
  await b.keys('\uE004'); // Tab
  await b.wait(650);
  assert(await b.eval("!!document.activeElement.dataset.tip"), 'Tab reaches the tools');
  // A background headless window can update activeElement without a focus event.
  if (await b.eval('document.hasFocus()')) {
    assert(await b.eval(`document.activeElement.dataset.tip === document.querySelector('#tooltip.shown')?.textContent`),
      'keyboard focus shows the tooltip');
  }
  const pointVisible = () => b.eval("getComputedStyle(document.querySelector('#point')).opacity > 0");
  assert(await pointVisible(), 'empty page has a point');
  const pointOffset = () => b.eval(`(() => {
    const rect = document.querySelector('#point').getBoundingClientRect();
    return Math.round(rect.left + rect.width / 2 - innerWidth / 2);
  })()`);
  await b.keys('p');
  await b.stroke([[200, 200], [280, 200]], { button: 2 });
  assert.equal(await pointOffset(), 80, 'right drag pans with the pen selected');
  await b.stroke([[280, 200], [200, 200]], { button: 1 });
  assert.equal(await pointOffset(), 0, 'middle drag pans back');
  await b.keys('v');
  await b.stroke([[200, 200], [320, 200]]);
  assert.equal(await pointOffset(), 120, 'point follows the paper');
  await b.wait(550);
  await b.stroke([[320, 200], [380, 200]]);
  await b.wait(600);
  assert.equal(await pointOffset(), 180, 'moving again restarts the idle delay');
  await b.wait(1400);
  assert.equal(await pointOffset(), 0, 'idle point returns to the centre');
  assert(await pointVisible());
  await b.keys('p');
  await b.keys(ctrl, 'a');
  assert(await b.eval('getSelection().isCollapsed'));
  assert(await b.eval(`['#paper', '.dock button'].every(selector =>
    !document.querySelector(selector).dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true })))`));
  await b.eval('getSelection().selectAllChildren(document.body)');
  await b.stroke([[200, 200], [400, 200], [600, 200]]);
  assert.equal((await page(b)).strokes.length, 1);
  assert(!await pointVisible(), 'first stroke hides the point');
  const hidden = () => b.eval(`['.dock', '#zoom'].every(selector => {
    const button = document.querySelector(selector);
    return button.inert && getComputedStyle(button).opacity === '0';
  })`);
  const tool = () => b.eval("document.querySelector('.tool[aria-checked=true]').dataset.tool");
  await b.stroke([[400, 180], [400, 220]], { key: 'e', hold: 350 });
  assert.equal((await page(b)).strokes.length, 0);
  assert.equal(await tool(), 'pen', 'releasing E restores the pen');
  await b.stroke([[200, 200], [400, 200], [600, 200]]);
  assert.equal((await page(b)).strokes.length, 1);
  await b.keys('e');
  assert.equal(await tool(), 'eraser', 'tapping E keeps the eraser');
  await b.keys('h');
  await b.wait(250);
  assert(await hidden(), 'H hides the tools');
  await b.stroke([[400, 180], [400, 220]]);
  assert.equal((await page(b)).strokes.length, 0);
  assert(await pointVisible(), 'erasing the last stroke restores the point');
  await b.keys('h');
  await b.wait(250);
  assert(!await hidden(), 'H restores the tools');
  await b.keys('h');
  await b.wait(250);
  await b.hover([500, 765]);
  await b.wait(250);
  assert(!await hidden(), 'bottom edge restores the tools');
  await b.keys('p');
  console.log('PASS load, selection, pen and eraser');

  await b.stroke(circle);
  assert.equal(await b.eval("document.querySelector('#notice.shown #notice-text')?.textContent"),
    'Hold at the end to make it true');
  assert(await spread(b) > 8);
  await b.stroke(circle);
  assert(await b.eval("!document.querySelector('#notice.shown')"), 'the next stroke dismisses the hint');
  await page(b);
  await b.go();
  assert(!await pointVisible(), 'restored page has no point');
  await b.stroke(circle);
  assert(await b.eval("!document.querySelector('#notice.shown')"), 'the hint stays dismissed after reload');
  await b.stroke(circle, { hold: 750 });
  assert(await spread(b) < 3, 'held circle');
  await b.keys(ctrl, 'z');
  assert(await spread(b) > 8, 'Undo restores the original line');
  await b.keys(ctrl, 'z');
  assert.equal((await page(b)).strokes.length, 3);
  await b.keys(ctrl, '\uE008', 'z');
  await b.keys(ctrl, '\uE008', 'z');
  assert(await spread(b) < 3, 'redo restores the circle');
  const scribble = Array.from({ length: 40 }, (_, k) => [300 + k * 12, 520 + Math.sin(k * 0.9) * 40]);
  await b.stroke(scribble, { hold: 700 });
  await b.keys(ctrl, 'z');
  assert.equal((await page(b)).strokes.length, 4, 'a held scribble stays a single action');
  await b.stroke([[200, 300], [400, 340], [600, 300]], { shift: true });
  const line = (await page(b)).strokes.at(-1).pts;
  assert(line.every((v, i) => i % 3 !== 1 || Math.abs(v - line[1]) < 0.05), 'Shift line');
  console.log('PASS hold, undo and Shift');

  await checkTrash(b);
  assert(await b.eval("!!document.querySelector('#notice.shown')"));
  await b.eval("document.querySelector('#notice-action').click()");
  assert((await page(b)).strokes.length > 0, 'notice Undo restores the page');
  await b.eval("document.querySelector('#clear').click()");
  await b.stroke([[300, 200], [500, 260], [600, 200]]);
  assert(await b.eval("!document.querySelector('#notice.shown')"), 'stale Undo disappears');
  await b.keys('4');
  await b.stroke([[320, 330], [520, 380]]);
  await png(b);
  console.log('PASS notice and PNG round trip');
  await arrows(b);
  console.log('PASS arrows');
  await narrowDock(b);
  console.log('PASS narrow dock, palette focus and menu tooltip');
}

async function checkTrash(b) {
  const centre = JSON.parse(await b.eval(`(() => {
    const r = document.querySelector('#clear').getBoundingClientRect();
    return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]);
  })()`));
  const hover = await b.eval("matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches");
  const motion = await b.eval("!matchMedia('(prefers-reduced-motion: reduce)').matches");
  const open = () => b.eval(`(() => {
    const lid = getComputedStyle(document.querySelector('#clear .trashLid')).transform;
    return lid !== 'none' && new DOMMatrix(lid).b > 0;
  })()`);
  const clear = () => b.eval(`(() => {
    document.querySelector('#clear').click();
    const svg = document.querySelector('#clear svg');
    const [drop] = svg.getAnimations();
    if (!drop) return false;
    drop.currentTime = drop.effect.getTiming().duration * 0.32;
    return new DOMMatrix(getComputedStyle(svg).transform).f >= 3;
  })()`);
  await b.hover(centre);
  await b.wait(220);
  assert.equal(await open(), hover);
  await b.hover([300, 200]);
  await b.wait(220);
  assert(!await open(), 'the lid closes on pointer leave');
  await b.hover(centre);
  await b.wait(220);
  assert.equal(await clear(), motion, 'the bin dips after clearing only when motion is enabled');
  await b.wait(300);
  assert.equal(await open(), hover, 'the lid stays open while hovered after clearing');
  assert(!await clear(), 'no shake on an empty sheet');
  await b.hover([300, 200]);
  await b.wait(220);
  assert(!await open(), 'the lid closes after leaving the emptied bin');
}

async function narrowDock(b) {
  const fits = selector => b.eval(`(() => {
    const r = document.querySelector('${selector}').getBoundingClientRect();
    return r.left >= 7.9 && r.right <= innerWidth - 7.9;
  })()`);
  for (const width of [717, 701, 390, 360, 320]) {
    await b.resize(width, 720);
    await b.wait(200);
    assert(await fits('.dock'), 'dock fits at ' + width);
  }
  await b.eval("document.querySelector('#brush-toggle').focus()");
  await b.keys('\uE004');
  assert(await b.eval("!document.activeElement.closest('.brush-panel')"));
  await b.eval("document.querySelector('#brush-toggle').click()");
  await b.wait(200);
  assert(await fits('.brush-panel'));
  await b.eval("document.querySelector('.pigment').focus()");
  await b.eval("document.activeElement.click()");
  assert(await b.eval("document.activeElement.id === 'brush-toggle' && document.activeElement.ariaExpanded === 'false'"));
  await b.keys('\uE004');
  assert(await b.eval("!document.activeElement.closest('.brush-panel')"));
  await b.eval("document.querySelector('#together').click()");
  await b.hover([215, 30]);
  await b.wait(600);
  assert(await b.eval("document.querySelector('#together').ariaExpanded === 'true' && !document.querySelector('#tooltip.shown')"));
  await b.resize(1366, 768);
  await b.wait(200);
  assert(await b.eval("!document.querySelector('.brush-panel').inert"));
}

async function arrows(b) {
  function path(corners, steps = 8) {
    const points = [];
    for (let i = 1; i < corners.length; i++) {
      const [x, y] = corners[i - 1];
      const [endX, endY] = corners[i];
      for (let j = 0; j < steps; j++) {
        points.push([x + (endX - x) * j / steps, y + (endY - y) * j / steps]);
      }
    }
    points.push(corners.at(-1));
    return points.map(([x, y], i) => [x + Math.sin(i * 1.3) * 2, y + Math.cos(i * 0.7) * 2]);
  }
  const one = [[100, 120], [300, 112], [500, 120], [462, 90], [500, 121], [470, 160]];
  await b.stroke(path(one));
  await b.stroke(path(one.map(([x, y]) => [x + 650, y])), { hold: 700 });

  // two strokes: a line, then a V at its end, held
  const line = [[100, 300], [480, 420]];
  await b.stroke(path(line, 30));
  await b.stroke(path([[455, 385], [482, 421], [440, 425]], 6));

  await b.stroke(path(line.map(([x, y]) => [x + 650, y]), 30));
  await b.stroke(path([[455 + 650, 385], [482 + 650, 421], [440 + 650, 425]], 6), { hold: 700 });

  // a curved arrow
  const curve = Array.from({ length: 12 }, (_, k) => [100 + k * 36, 560 - Math.sin(k / 11 * Math.PI) * 70]);
  const tip = curve.at(-1);
  const pre = curve.at(-2);
  const dl = Math.hypot(tip[0] - pre[0], tip[1] - pre[1]);
  const bx = (pre[0] - tip[0]) / dl;
  const by = (pre[1] - tip[1]) / dl;
  const barb = (t, l) => [tip[0] + l * (bx * Math.cos(t) - by * Math.sin(t)), tip[1] + l * (bx * Math.sin(t) + by * Math.cos(t))];
  const cv = [...curve, barb(0.45, 42), tip, barb(-0.8, 30)]; // uneven: narrow and long, wide and short
  await b.stroke(path(cv, 4));
  await b.stroke(path(cv.map(([x, y]) => [x + 650, y]), 4), { hold: 700 });

  const { strokes } = await page(b);
  assert.equal(strokes.length, 8);
  assert.notDeepEqual(strokes[1].pts, strokes[0].pts.map((v, i) => i % 3 === 0 ? v + 650 : v));
  await b.keys(ctrl, 'z');
  const raw = await page(b);
  assert.equal(raw.strokes.length, 8);
  assert.notDeepEqual(raw.strokes[7].pts, strokes[7].pts);
  await b.keys(ctrl, 'z');
  assert.equal((await page(b)).strokes.length, 7);
}
