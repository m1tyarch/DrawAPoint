import { toScreen } from './view.js';
import { colorOf } from './pigments.js';
import { toBase64, fromBase64 } from './drawing.js';

// The published Worker address is public. Only the fragment contains the invitation secret.
const production = 'https://drawapoint.raw--oint.workers.dev';
export const endpoint = ['localhost', '127.0.0.1'].includes(location.hostname)
  ? 'http://127.0.0.1:8787' : production;
const link = /^#room=([0-9a-f-]{36})\.([0-9a-f]{48})$/.exec(location.hash);
export const roomId = link?.[1];
const ownerKey = id => 'drawapoint.owner.' + id;

const placement = ({ id, x, y, w, h }) => ({ id, x, y, w, h });
const itemsOf = doc => new Map([...doc.strokes, ...doc.images.map(m => ({ ...m }))].map(item => [item.id, item]));

function changes(before, after) {
  const add = [], remove = [], move = [];
  for (const id of before.keys()) if (!after.has(id)) remove.push(id);
  for (const [id, item] of after) {
    const old = before.get(id);
    if (!old) add.push(item);
    else if (item.blob && ['x', 'y', 'w', 'h'].some(k => item[k] !== old[k])) move.push(placement(item));
  }
  return { add, remove, move };
}

function apply(items, edit) {
  for (const id of edit.remove) items.delete(id);
  for (const item of edit.add) if (!items.has(item.id)) items.set(item.id, item);
  for (const box of edit.move) {
    const item = items.get(box.id);
    if (item?.blob) {
      items.delete(box.id);
      items.set(box.id, { ...item, ...placement(box) });
    }
  }
}

async function encode(edit) {
  const add = await Promise.all(edit.add.map(async item => {
    if (!item.blob) return item;
    const { blob, ...image } = item;
    return { ...image, type: blob.type, data: toBase64(new Uint8Array(await blob.arrayBuffer())) };
  }));
  return JSON.stringify({ ...edit, add });
}

function decode(item) {
  if (item.pts) {
    const { id, pts, size, pigment, pen } = item;
    return { id, pts, size, pigment, pen };
  }
  return { ...placement(item), nw: item.nw, nh: item.nh,
    blob: new Blob([fromBase64(item.data)], { type: item.type }) };
}

export async function createRoom(doc) {
  const body = await encode(changes(new Map(), itemsOf(doc)));
  const response = await fetch(endpoint + '/rooms', { method: 'POST', body });
  if (!response.ok) throw Error(response.status === 413 ? 'This drawing is too large to share.' : 'Couldn’t create a link.');
  const { id, secret, owner } = await response.json();
  try { localStorage.setItem(ownerKey(id), owner); }
  catch { throw Error('Allow browser storage to keep ownership of this page.'); }
  const url = new URL(location.href);
  url.hash = 'room=' + id + '.' + secret;
  return url.href;
}

export function joinRoom(doc, { render, status, count, repaint, movingImage }) {
  let owner;
  try { owner = localStorage.getItem(ownerKey(roomId)); } catch { /* guest */ }
  let socket, connected = false, closed = false, first = true, delay = 500;
  let confirmed = new Map(), visible = new Map();
  const pending = [];
  const peers = new Map();

  // Server order plus unacknowledged local edits. Undo affects only the IDs in its own edit.
  function project() {
    visible = new Map(confirmed);
    for (const edit of pending) apply(visible, edit);
    const images = new Map(doc.images.map(m => [m.id, m]));
    doc.strokes = [];
    doc.images = [];
    for (const item of visible.values()) {
      if (item.pts) doc.strokes.push(item);
      else {
        const old = images.get(item.id);
        if (old && old.blob === item.blob) {
          if (!movingImage(old)) Object.assign(old, placement(item));
          doc.images.push(old);
        } else doc.images.push({ ...item });
      }
    }
    render(first);
    first = false;
  }

  async function flush() {
    const next = pending[0];
    if (!connected || !next) return;
    const target = socket;
    try {
      const data = await encode(next);
      if (target !== socket || !connected || next !== pending[0]) return;
      if (data.length > 6001024) target.close(4009);
      else target.send(data);
    } catch {
      if (target === socket) target.close(4009);
    }
  }

  function submit(edit) {
    pending.push({ ...edit, type: 'edit', id: crypto.randomUUID() });
    project();
    if (pending.length === 1) flush();
  }

  function record(clear) {
    const after = itemsOf(doc);
    const forward = changes(visible, after);
    const backward = changes(after, visible);
    forward.clear = clear;
    submit(forward);
    return { undo: () => submit(backward), redo: () => submit(forward) };
  }

  function forget(id) {
    const peer = peers.get(id);
    if (!peer) return;
    clearTimeout(peer.timer);
    peer.cursor.remove();
    peers.delete(id);
    repaint();
  }

  function receive(message) {
    switch (message.type) {
      case 'ready':
        confirmed = new Map(message.items.map(item => [item.id, decode(item)]));
        while (pending.length && message.recent.includes(pending[0].id)) pending.shift();
        connected = true;
        delay = 500;
        project();
        status('ready', message.owner);
        flush();
        break;
      case 'ack':
        if (pending[0]?.id === message.id) {
          apply(confirmed, pending.shift());
          project();
          flush();
        }
        break;
      case 'edit':
        forget(message.user);
        apply(confirmed, { ...message, add: message.add.map(decode), move: message.move.map(placement) });
        project();
        break;
      case 'count':
        if (message.left) forget(message.left);
        count(message.count);
        break;
      case 'preview': {
        const { user, value } = message;
        if (!value) return forget(user);
        let peer = peers.get(user);
        if (!peer) {
          const cursor = document.createElement('i');
          cursor.className = 'peer';
          document.getElementById('stage').append(cursor);
          peer = { cursor };
          peers.set(user, peer);
        }
        clearTimeout(peer.timer);
        peer.value = value;
        peer.cursor.classList.remove('idle');
        peer.timer = setTimeout(() => {
          peer.cursor.classList.add('idle');
          peer.timer = setTimeout(() => forget(user), 500);
        }, 3000);
        repaint();
        break;
      }
    }
  }

  function connect() {
    if (closed) return;
    socket = new WebSocket(endpoint.replace(/^http/, 'ws') + '/rooms/' + roomId);
    socket.onopen = () => socket.send(JSON.stringify({ secret: link[2], owner }));
    socket.onmessage = event => receive(JSON.parse(event.data));
    socket.onclose = event => {
      connected = false;
      for (const id of peers.keys()) forget(id);
      if (event.code >= 4000) {
        closed = true;
        if (event.code === 4004) {
          try { localStorage.removeItem(ownerKey(roomId)); } catch { /* private mode */ }
        }
        status(event.code);
      } else {
        status('retry');
        setTimeout(connect, delay);
        delay = Math.min(delay * 2, 10000);
      }
    };
  }

  let lastSent = 0;
  function preview(position, pigment, stroke) {
    if (!connected || socket.readyState !== 1 || socket.bufferedAmount > 64000) return;
    if (position && performance.now() - lastSent < 50) return;
    lastSent = performance.now();
    const value = position ? { ...position, pigment } : null;
    if (stroke) {
      const pts = stroke.pts;
      const stride = Math.ceil(pts.length / 900) * 3;
      const samples = [];
      for (let i = 0; i < pts.length - 3; i += stride) samples.push(pts[i], pts[i + 1], pts[i + 2]);
      samples.push(...pts.slice(-3));
      value.stroke = { ...stroke, pts: samples };
    }
    socket.send(JSON.stringify({ type: 'preview', value }));
  }

  function live(view, theme) {
    const strokes = [];
    for (const { cursor, value } of peers.values()) {
      const { x, y } = toScreen(view, value.x, value.y);
      cursor.style.left = x + 'px';
      cursor.style.top = y + 'px';
      cursor.style.background = colorOf(value.pigment, theme);
      if (value.stroke) strokes.push(value.stroke);
    }
    return strokes;
  }

  connect();
  return {
    record, preview, live,
    end() {
      if (connected) socket.send('{"type":"end"}');
    },
    get unsaved() { return pending.length > 0; },
  };
}
