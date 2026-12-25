// Headless Firefox over WebDriver BiDi, with an isolated origin and profile.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { checks } from './checks.mjs';

const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
  '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

async function serve(req, res) {
  const file = req.url === '/' ? 'index.html' : req.url.slice(1);
  if (/^[\w/-]+\.\w+$/.test(file) && types[extname(file)]) {
    const data = await readFile(file).catch(() => null);
    if (data) {
      res.setHeader('Content-Type', types[extname(file)]);
      res.end(data);
      return;
    }
  }
  res.writeHead(404).end();
}

async function connect(browser) {
  const endpoint = await new Promise((resolve, reject) => {
    browser.once('error', reject);
    browser.once('exit', () => reject(new Error('Firefox exited before WebDriver started')));
    browser.stderr.on('data', data => {
      const match = String(data).match(/WebDriver BiDi listening on (ws:\/\/[^/\s]+)/);
      if (match) resolve(match[1]);
    });
  });
  const socket = new WebSocket(endpoint + '/session');
  await once(socket, 'open');
  return socket;
}

async function drive(socket, url, suite) {
  let id = 0;
  async function send(method, params = {}) {
    socket.send(JSON.stringify({ id: ++id, method, params }));
    for (;;) {
      const [event] = await once(socket, 'message', { signal: AbortSignal.timeout(15000) });
      const reply = JSON.parse(event.data);
      if (reply.id !== id) continue;
      if (reply.type === 'error') throw new Error(method + ' ' + reply.message);
      return reply.result;
    }
  }
  await send('session.new', { capabilities: {} });
  const { contexts } = await send('browsingContext.getTree');
  const context = contexts[0].context;
  await send('browsingContext.setViewport', { context, viewport: { width: 1366, height: 768 } });
  async function evaluate(expression) {
    const result = await send('script.evaluate', { expression, target: { context }, awaitPromise: true, userActivation: true });
    if (result.type === 'exception') throw new Error(result.exceptionDetails.text);
    return result.result.value;
  }
  async function actions(...sources) {
    await send('input.performActions', { context, actions: sources });
    await send('input.releaseActions', { context });
    await wait(60);
  }
  const mouse = steps => ({ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: steps });
  const keyboard = steps => ({ type: 'key', id: 'keyboard', actions: steps });
  const move = ([x, y]) => ({ type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 16 });
  await suite({
    eval: evaluate, wait,
    resize: (width, height) => send('browsingContext.setViewport', { context, viewport: { width, height } }),
    async go(target = url) {
      await send('browsingContext.navigate', { context, url: target, wait: 'complete' });
      await wait(400);
    },
    hover: point => actions(mouse([move(point)])),
    keys: (...keys) => actions(keyboard(keys.map(value => ({ type: 'keyDown', value })))),
    async stroke(points, { hold = 0, shift = false, button = 0, key = null } = {}) {
      const steps = [move(points[0]), { type: 'pointerDown', button }, ...points.slice(1).map(move)];
      if (hold) steps.push({ type: 'pause', duration: hold });
      steps.push({ type: 'pointerUp', button });
      const modifiers = shift ? [keyboard([{ type: 'keyDown', value: '\uE008' }])] : [];
      if (key) modifiers.push(keyboard([{ type: 'keyDown', value: key }]));
      await actions(...modifiers, mouse(steps));
    },
  });
  await send('session.end');
}

export async function run(suite = checks) {
  const server = createServer(serve);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = await mkdtemp(join(tmpdir(), 'drawapoint-'));
  const browser = spawn('firefox', ['--headless', '--no-remote', '--profile', profile,
    '--remote-debugging-port', '0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let socket;
  const timeout = setTimeout(() => browser.kill(), 90000);
  try {
    socket = await connect(browser);
    await drive(socket, 'http://127.0.0.1:' + server.address().port + '/', suite);
  } finally {
    clearTimeout(timeout);
    socket?.close();
    server.close();
    if (browser.kill()) await once(browser, 'exit');
    await rm(profile, { recursive: true, force: true });
  }
}
