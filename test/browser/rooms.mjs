import assert from 'node:assert/strict';
import { run } from './drive.mjs';

async function until(browser, expression) {
  for (let i = 0; i < 60; i++) {
    if (await browser.eval(expression)) return;
    await browser.wait(100);
  }
  throw Error(expression + ' failed: ' + await browser.eval('document.body.innerText'));
}

const click = (browser, id) => browser.eval(`document.getElementById('${id}').click()`);
const inkAt = y => `(() => {
  const paper = document.querySelector('#paper');
  const ratio = paper.width / innerWidth;
  const row = paper.getContext('2d').getImageData(0, ${y} * ratio, paper.width, 1).data;
  return row.some((v,i) => i % 4 === 0 && v > 150);
})()`;

async function savedStrokes(browser, buttonId) {
  return browser.eval(`(async () => {
    const { drawingIn, unpackDrawing } = await import('./src/drawing.js');
    const save = document.getElementById('${buttonId}');
    const blob = await new Promise(resolve => {
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        HTMLAnchorElement.prototype.click = click;
        resolve(fetch(this.href).then(response => response.blob()));
      };
      save.click();
    });
    const drawing = await unpackDrawing(drawingIn(new Uint8Array(await blob.arrayBuffer())));
    return drawing.strokes.length;
  })()`);
}

export async function rooms(site) {
  await run(async owner => {
    await owner.go(site);
    await owner.stroke([[300, 200], [600, 200]]);
    await click(owner, 'together');
    await click(owner, 'create-room');
    await owner.wait(1000);
    await until(owner, "document.querySelector('#people').textContent === '1'");
    const url = await owner.eval('location.href');
    assert.match(url, /#room=/);
    await owner.eval(`window.guests = []`);
    const endpoint = await owner.eval("import('./src/room.js').then(m => m.endpoint)");
    const openSocket = (secret, request) => owner.eval(`new Promise(resolve => {
      const [id, key] = location.hash.slice(6).split('.');
      const ws = new WebSocket('${endpoint.replace(/^http/, 'ws')}/rooms/' + id);
      ws.onopen = () => ws.send(JSON.stringify({ secret: ${secret} }));
      ws.onclose = e => resolve(e.code);
      ws.onmessage = e => {
        if (JSON.parse(e.data).type === 'ready') {
          window.guests.push(ws);
          ${request}
        }
      };
    })`);
    assert.equal(await openSocket("'invalid'", "resolve(0)"), 4003);
    assert.equal(await openSocket('key', `ws.send('{"type":"end"}')`), 4003);
    for (let i = 0; i < 7; i++) assert.equal(await openSocket('key', 'resolve(1)'), 1);
    assert.equal(await openSocket('key', 'resolve(0)'), 4008);
    // Send only two samples. Intermediate cursor and ink positions must be rendered locally.
    const smooth = await owner.eval(`(async () => {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const live = document.querySelector('#live');
      const scale = live.width / innerWidth;
      const ctx = live.getContext('2d');
      const send = x => guests.at(-1).send(JSON.stringify({ type: 'preview', value: {
        x, y: -300, pigment: 'ink',
        stroke: { id: 'sample', size: 8, pigment: 'ink', pen: true, pts: [-650, -300, 1, x, -300, 1] },
      }}));
      send(-600);
      await new Promise(resolve => setTimeout(resolve, 350));
      const cursor = document.querySelector('.peer');
      const start = parseFloat(cursor.style.left);
      const y = parseFloat(cursor.style.top);
      send(-200);
      const end = performance.now() + 1500;
      let between = false;
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame);
        const x = parseFloat(cursor.style.left);
        if (x > start && x < start + 400) {
          const alpha = dx => ctx.getImageData((x + dx) * scale, y * scale, 1, 1).data[3];
          if (alpha(-3) && !alpha(8)) between = true;
        }
        if (Math.abs(x - start - 400) < 0.1) return reduced || between;
      }
      return false;
    })()`);
    assert(smooth, 'cursor and ink move together between packets');
    await owner.eval('guests.forEach(ws => ws.close())');
    await until(owner, "document.querySelector('#people').textContent === '1'");
    console.log('PASS invalid link, guest permissions and eight-person limit');
    await run(async guest => {
      await guest.go(url);
      await until(owner, "document.querySelector('#people').textContent === '2'");
      assert(await guest.eval("document.querySelector('#clear').hidden"));
      assert(await guest.eval("document.querySelector('#end-room').hidden"));
      await until(guest, inkAt(384));
      assert(await owner.eval(`getComputedStyle(document.querySelector('#end-room')).color === 'rgb(233, 120, 90)'`));

      // Observe the live layer while the other person is still holding the pen.
      const tipAt = y => `(() => {
        const live = document.querySelector('#live');
        const scale = live.width / innerWidth;
        return live.getContext('2d').getImageData(600 * scale, ${y} * scale, 1, 1).data[3] > 0;
      })()`;
      const line = Array.from({ length: 41 }, (_, i) => [300 + i * 15, 240 + 14 * Math.sin(i * Math.PI / 40)]);
      await Promise.all([
        guest.stroke(line, { hold: 1800 }),
        (async () => {
          await until(owner, tipAt(254));
          await until(owner, tipAt(240));
          assert(!await owner.eval(inkAt(240)), 'straightens before release');
        })(),
      ]);
      await until(owner, inkAt(240));
      await guest.keys('\uE009', 'z');
      await until(owner, inkAt(254));
      await guest.keys('\uE009', 'z');
      await until(owner, '!' + inkAt(254));
      console.log('PASS live shape correction, two-step undo and destructive button colour');
      await guest.hover([400, 300]);
      await until(owner, "!!document.querySelector('.peer')");
      await Promise.all([
        guest.stroke([[400, 300], [700, 300]]),
        owner.stroke([[450, 500], [800, 500]]),
      ]);
      await until(owner, inkAt(300));
      await until(guest, inkAt(500));
      const [rewound] = await Promise.all([
        owner.eval(`(async () => {
          if (matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
          const live = document.querySelector('#live');
          const ratio = live.width / innerWidth;
          const ctx = live.getContext('2d');
          const end = performance.now() + 2000;
          let rightmost = 0;
          while (performance.now() < end) {
            await new Promise(requestAnimationFrame);
            const row = ctx.getImageData(0, 300 * ratio, live.width, 1).data;
            let x = live.width - 1;
            while (x >= 0 && !row[x * 4 + 3]) x--;
            if (x >= 0 && rightmost - x > 10 * ratio) return true;
            rightmost = Math.max(rightmost, x);
          }
          return false;
        })()`),
        guest.wait(100).then(() => guest.keys('\uE009', 'z')),
      ]);
      assert(rewound, 'a deleted stroke winds backwards on the observer’s live layer');
      await until(owner, '!' + inkAt(300));
      assert(await owner.eval(inkAt(500)));
      await guest.go(url);
      await until(guest, "document.querySelector('#people').textContent === '2'");
      await until(guest, inkAt(384));
      await click(owner, 'together');
      assert(await owner.eval("document.querySelector('#room-end-confirmation').hidden"));
      await click(owner, 'end-room');
      assert(await owner.eval(`(() => {
        return !document.querySelector('#end-room').getClientRects().length
          && ['#save-before-end', '#delete-room'].every(selector => document.querySelector(selector).getClientRects().length);
      })()`), 'the two confirmation choices appear together and replace the sharing controls');
      const saved = await savedStrokes(owner, 'save-before-end');
      assert.equal(saved, 2, 'the PNG contains both strokes from the shared sheet');
      assert(await guest.eval("document.querySelector('#people').textContent === '2'"), 'saving keeps sharing active');
      const dockWidth = await owner.eval("document.querySelector('.dock').getBoundingClientRect().width");
      await click(owner, 'delete-room');
      const ended = "document.querySelector('#room-ended.visible') !== null";
      await until(owner, ended);
      await until(guest, ended);
      const offset = `(() => {
        const box = document.querySelector('#room-ended').getBoundingClientRect();
        return Math.round(box.x + box.width / 2 - innerWidth / 2);
      })()`;
      assert.equal(await owner.eval(offset), 0);
      assert.equal(await guest.eval(offset), 0);
      assert(await guest.eval(`(() => {
        const panel = document.querySelector('#room-ended');
        const patch = document.querySelector('#room-ended-paper');
        const style = getComputedStyle(panel);
        const pixel = patch.getContext('2d').getImageData(patch.width / 2, patch.height / 2, 1, 1).data;
        return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderTopWidth === '0px'
          && getComputedStyle(patch).maskImage.startsWith('radial-gradient')
          && pixel[0] < 50 && pixel[3] === 255;
      })()`), 'the message has no frame and fades the drawing with a soft patch of paper');
      assert(await guest.eval(inkAt(384)), 'the ink under the message remains on the sheet');
      await until(owner, "document.querySelector('#clear').hidden");
      assert(await owner.eval("JSON.stringify([...document.querySelectorAll('.dock button')].filter(b => b.getClientRects().length).map(b => b.id || b.dataset.tool))") ===
        JSON.stringify(['move', 'save', 'theme']));
      await until(owner, `document.querySelector('.dock').getBoundingClientRect().width < ${dockWidth / 2}`);
      await guest.keys('p');
      await guest.stroke([[250, 300], [370, 300]]);
      assert.equal(await guest.eval(offset), 120, 'the ended panel follows a pan');
      await until(guest, offset + ' === 0');
      assert.equal(await savedStrokes(guest, 'save-ended-room'), 2, 'the ended sheet can still be exported');
      await click(owner, 'leave-ended-room');
      await until(owner, "location.hash === '' && document.querySelector('#room-ended').hidden");
      await until(owner, inkAt(200));
      await guest.go('about:blank');
      await guest.go(url);
      await until(guest, ended);
      assert(await guest.eval("document.querySelector('#save-ended-room').hidden"));
    });
    assert(!await owner.eval(inkAt(500)));
    console.log('PASS shared copy, presence, concurrent drawing, personal undo, owner controls and private original');
  });
}
