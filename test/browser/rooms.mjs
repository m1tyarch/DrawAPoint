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
    await owner.eval('guests.forEach(ws => ws.close())');
    await until(owner, "document.querySelector('#people').textContent === '1'");
    console.log('PASS invalid link, guest permissions and eight-person limit');
    await run(async guest => {
      await guest.go(url);
      await until(owner, "document.querySelector('#people').textContent === '2'");
      assert(await guest.eval("document.querySelector('#clear').hidden"));
      assert(await guest.eval("document.querySelector('#end-room').hidden"));
      await until(guest, inkAt(384));
      await guest.hover([400, 300]);
      await until(owner, "!!document.querySelector('.peer')");
      await Promise.all([
        guest.stroke([[400, 300], [700, 300]]),
        owner.stroke([[450, 500], [800, 500]]),
      ]);
      await until(owner, inkAt(300));
      await until(guest, inkAt(500));
      await guest.keys('\uE009', 'z');
      await until(owner, '!' + inkAt(300));
      assert(await owner.eval(inkAt(500)));
      await guest.go(url);
      await until(guest, "document.querySelector('#people').textContent === '2'");
      await until(guest, inkAt(384));
      await click(owner, 'together');
      await click(owner, 'end-room');
      await click(owner, 'end-room');
      const ended = "document.querySelector('#room-label').textContent === 'Sharing has ended.'";
      await until(guest, ended);
      await guest.go(url);
      await until(guest, ended);
    });
    await click(owner, 'leave-room');
    await owner.wait(800);
    await until(owner, inkAt(200));
    assert(!await owner.eval(inkAt(500)));
    console.log('PASS shared copy, presence, concurrent drawing, personal undo, owner controls and private original');
  });
}
