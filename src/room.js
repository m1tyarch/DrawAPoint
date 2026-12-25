import { sampleStroke, samplesLength, samplesPrefix } from './ink.js';
import { shapeOf } from './scene.js';
import { morphed } from './motion.js';
import { toScreen } from './view.js';
import { colorOf } from './pigments.js';
import { openOutbox } from './store.js';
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

export function joinRoom(doc, { render, status, count, repaint, movingImage, remoteRemoval, storageError }) {
  let owner;
  try { owner = localStorage.getItem(ownerKey(roomId)); } catch { /* guest */ }
  let socket, connected = false, closed = false, first = true, delay = 500;
  let confirmed = new Map(), visible = new Map();
  const peers = new Map();
  const finishing = new Map();
  let outbox, pending = [];
  let nextSend = 0;

  function warnIfUnstored(event) {
    if (pending.some(entry => entry.key == null)) {
      event.preventDefault();
      event.returnValue = true;
    }
  }

  async function removeStored(entries) {
    if (!entries.length || !outbox) return;
    await Promise.all(entries.map(entry => entry.saving));
    await outbox.remove(entries);
  }

  async function discard() {
    // Stop replay immediately when the participant explicitly abandons edits.
    const entries = pending.splice(0);
    try { await removeStored(entries); }
    catch (error) {
      pending = entries.concat(pending);
      throw error;
    }
  }

  function acknowledge() {
    const entry = pending.shift();
    removeStored([entry]).catch(storageError);
    return entry.edit;
  }

  // Server order plus unacknowledged local edits. Undo affects only the IDs in its own edit.
  function project() {
    visible = new Map(confirmed);
    for (const { edit } of pending) apply(visible, edit);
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
      // Leave room for live previews under the Worker's 100 messages/s limit.
      const wait = nextSend - performance.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      const data = await encode(next.edit);
      if (target !== socket || !connected || next !== pending[0]) return;
      if (data.length > 6001024) target.close(4009);
      else {
        target.send(data);
        nextSend = performance.now() + 20;
      }
    } catch {
      if (target === socket) target.close(4009);
    }
  }

  function submit(edit) {
    const entry = { edit: { ...edit, type: 'edit', id: crypto.randomUUID() } };
    pending.push(entry);
    if (outbox) entry.saving = outbox.save(entry).catch(storageError);
    else if (!connected) storageError();
    project();
    if (pending.length === 1) flush();
  }

  function record(clear, localStep) {
    const after = itemsOf(doc);
    const forward = changes(visible, after);
    const backward = changes(after, visible);
    forward.clear = clear;
    // A held shape has two undo steps, but only the finished shape goes on the wire.
    if (localStep) visible = after;
    else submit(forward);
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
        while (pending.length && message.recent.includes(pending[0].edit.id)) acknowledge();
        connected = true;
        delay = 500;
        project();
        status('ready', message.owner);
        flush();
        break;
      case 'ack':
        if (pending[0]?.edit.id === message.id) {
          // The same edit was already projected locally. Only its confirmation changes.
          apply(confirmed, acknowledge());
          flush();
        }
        break;
      case 'edit': {
        const animateRemoval = message.remove.length ? remoteRemoval() : null;
        const add = message.add.map(decode);
        const peer = peers.get(message.user);
        if (peer) {
          const stroke = add.find(item => item.pts && item.id === peer.value.stroke?.id);
          if (stroke) finishStroke(message.user, peer, stroke);
          // A delayed edit may arrive while the next stroke is already under way.
          if (stroke || !peer.value.stroke || message.remove.includes(peer.value.stroke.id)) forget(message.user);
        }
        apply(confirmed, { ...message, add, move: message.move.map(placement) });
        project();
        animateRemoval?.();
        break;
      }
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
        const now = performance.now();
        const previous = peer.value?.stroke;
        const stroke = value.stroke;
        const same = stroke && previous && stroke.id === previous.id;
        peer.from = peer.position || value;
        peer.morph = same && value.shaped && previous.pts.length === stroke.pts.length ? previous.pts : null;
        peer.duration = peer.morph ? 180 : Math.min(75, Math.max(32, now - (peer.start ?? now)));
        peer.start = now;
        peer.value = value;
        if (stroke) {
          peer.samples = sampleStroke(stroke.pts, stroke.size, { pen: stroke.pen, done: false });
          peer.length = samplesLength(peer.samples);
          peer.begin = same ? Math.min(peer.shown ?? 0, peer.length) : peer.length;
          peer.shown = peer.begin;
        }
        peer.cursor.classList.remove('idle');
        peer.timer = setTimeout(() => {
          peer.cursor.classList.add('idle');
          if (!value.stroke) peer.timer = setTimeout(() => forget(user), 500);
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
      clearTimeout(previewTimer);
      connected = false;
      for (const id of peers.keys()) forget(id);
      if (event.code >= 4000) {
        closed = true;
        if (event.code === 4004) {
          if (first && pending.length) project();
          discard().catch(storageError);
          try { localStorage.removeItem(ownerKey(roomId)); } catch { /* private mode */ }
        }
        status(event.code);
      } else {
        status('retry');
        if (!outbox && pending.length) storageError();
        setTimeout(connect, delay);
        delay = Math.min(delay * 2, 10000);
      }
    };
  }

  const interval = 1000 / 30;
  let lastSent = 0, previewTimer;
  function preview(position, pigment, stroke, shaped = false) {
    clearTimeout(previewTimer);
    if (!connected || socket.readyState !== 1) return;
    const remaining = interval - (performance.now() - lastSent);
    // Keep the final position even when movement stops between two packets.
    if (position && !shaped && remaining > 1) {
      previewTimer = setTimeout(() => preview(position, pigment, stroke), remaining);
      return;
    }
    if (socket.bufferedAmount > 64000 && position && !shaped) return;
    lastSent = performance.now();
    const value = position ? { ...position, pigment, shaped } : null;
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

  function snap(position, stroke, shape) {
    // Send the two matching outlines once. Each observer can run the same morph locally.
    lastSent = -Infinity;
    preview(position, stroke.pigment, { ...stroke, pts: shape.from });
    preview(position, stroke.pigment, { ...stroke, pts: shape.pts }, true);
  }

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  // The document already includes the whole stroke for editing and export.
  // Keep drawing its last segment on the live layer until the cursor catches up.
  function finishStroke(user, peer, stroke) {
    if (reduced.matches || peer.value.shaped || !peer.position) return;
    const { samples } = shapeOf(stroke);
    const length = samplesLength(samples);
    if (length - peer.shown <= 1) return;
    clearTimeout(peer.timer);
    peers.delete(user);
    finishing.set(stroke, {
      ...peer, user, value: { ...peer.value, stroke }, samples, length,
      begin: peer.shown, start: performance.now(),
    });
  }

  function finishFrame(now) {
    let changed = false;
    for (const [stroke, tip] of finishing) {
      if (reduced.matches || now >= tip.start + tip.duration || visible.get(stroke.id) !== stroke) {
        tip.cursor.remove();
        finishing.delete(stroke);
        changed = true;
      }
    }
    return changed;
  }

  let animating = false;
  function live(view, theme, now) {
    const strokes = [];
    animating = false;
    for (const peer of [...peers.values(), ...finishing.values()]) {
      const { cursor, value, from } = peer;
      const t = reduced.matches ? 1 : Math.min(1, (now - peer.start) / peer.duration);
      if (t < 1) animating = true;
      let position = { x: from.x + (value.x - from.x) * t, y: from.y + (value.y - from.y) * t };
      const stroke = value.stroke;
      if (stroke) {
        let samples = peer.samples;
        if (peer.morph && t < 1) {
          const pts = morphed(peer.morph, stroke.pts, 1 - (1 - t) ** 3);
          samples = sampleStroke(pts, stroke.size, { pen: stroke.pen, done: false });
        } else if (!value.shaped && peer.length) {
          peer.shown = peer.begin + (peer.length - peer.begin) * t;
          samples = samplesPrefix(peer.samples, peer.shown / peer.length);
          position = samples.at(-1) || peer.samples[0];
        }
        strokes.push({ stroke, samples });
      }
      // The next stroke can start before the previous tip has settled.
      if (peer.user && peers.has(peer.user)) {
        cursor.remove();
        continue;
      }
      peer.position = position;
      const { x, y } = toScreen(view, position.x, position.y);
      cursor.style.left = x + 'px';
      cursor.style.top = y + 'px';
      cursor.style.background = colorOf(value.pigment, theme);
    }
    return strokes;
  }

  openOutbox(roomId).then(store => {
    outbox = store;
    pending = store.pending;
  }, () => { /* Still draw online if browser storage is unavailable. */ }).then(connect);
  addEventListener('beforeunload', warnIfUnstored);
  return {
    discard,
    record, preview, snap, live, finishFrame,
    get paper() {
      if (!finishing.size) return doc;
      return { images: doc.images, strokes: doc.strokes.filter(s => !finishing.has(s)) };
    },
    finishPreview() { clearTimeout(previewTimer); },
    get animating() { return animating; },
    end() {
      if (!connected || socket.readyState !== WebSocket.OPEN) return false;
      socket.send('{"type":"end"}');
      return true;
    },
    get unsaved() { return !first && pending.length > 0; },
  };
}
