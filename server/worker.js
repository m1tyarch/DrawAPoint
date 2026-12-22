import { DurableObject } from 'cloudflare:workers';
import { LIFETIME, MAX_BYTES, MAX_ITEMS, validEdit, validPreview } from './protocol.js';

const token = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
const send = (socket, data) => socket.send(JSON.stringify(data));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const local = ['localhost', '127.0.0.1'].includes(url.hostname)
      && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
    if (!local && origin !== env.SITE) return new Response(null, { status: 403 });
    if (url.pathname === '/rooms' && request.method === 'POST') {
      const headers = { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store' };
      const key = request.headers.get('CF-Connecting-IP') || 'local';
      if (!(await env.CREATIONS.limit({ key })).success) return new Response(null, { status: 429, headers });
      if (!request.headers.has('Content-Length') || Number(request.headers.get('Content-Length')) > MAX_BYTES) {
        return new Response(null, { status: 413, headers });
      }
      const id = crypto.randomUUID();
      const room = env.ROOMS.getByName(id);
      const response = await room.fetch(request);
      return Response.json({ id, ...await response.json() }, { status: response.status, headers });
    }
    const match = /^\/rooms\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (match && request.headers.get('Upgrade') === 'websocket') return env.ROOMS.getByName(match[1]).fetch(request);
    return new Response(null, { status: 404 });
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.meta = this.storage.kv.get('room');
    this.rates = new WeakMap();
  }

  async fetch(request) {
    if (request.method === 'POST') {
      const edit = await request.json().catch(() => null);
      if (!edit || this.meta) return Response.json({}, { status: 400 });
      this.sql.exec('CREATE TABLE parts (id TEXT, data TEXT)');
      this.sql.exec('CREATE INDEX by_item ON parts(id)');
      this.meta = { secret: token(), owner: token(), recent: [], bytes: 0, count: 0 };
      try {
        this.commit(edit, true);
      } catch {
        await this.storage.deleteAll();
        return Response.json({}, { status: 413 });
      }
      return Response.json({ secret: this.meta.secret, owner: this.meta.owner });
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    if (!this.meta || this.meta.expires <= Date.now()) server.close(4004, 'Closed');
    else if (this.ctx.getWebSockets().length > 16) server.close(4008, 'Busy');
    else setTimeout(() => {
      if (!server.deserializeAttachment() && server.readyState === 1) server.close(4003, 'Timed out');
    }, 8000);
    return new Response(null, { status: 101, webSocket: client });
  }

  members() {
    return this.ctx.getWebSockets().filter(ws => ws.readyState === 1 && ws.deserializeAttachment());
  }

  broadcast(message, except) {
    const data = JSON.stringify(message);
    for (const ws of this.members()) {
      if (ws === except) continue;
      try { ws.send(data); } catch { ws.close(1011, 'Reconnect'); }
    }
  }

  snapshot() {
    const rows = this.sql.exec('SELECT id, data FROM parts ORDER BY rowid');
    const records = new Map();
    for (const { id, data } of rows) records.set(id, (records.get(id) || '') + data);
    return Array.from(records.values(), data => JSON.parse(data));
  }

  // One immutable item per record. Large images span SQLite rows.
  commit(edit, owner) {
    if (!validEdit(edit) || (edit.clear && !owner)) throw Error('Invalid edit');
    let changed = !this.meta.expires;
    const next = { ...this.meta };
    const sql = this.sql;
    const drop = id => {
      const { size } = sql.exec('SELECT sum(length(data)) AS size FROM parts WHERE id=?', id).one();
      if (!size) return;
      sql.exec('DELETE FROM parts WHERE id=?', id);
      changed = true;
      next.bytes -= size;
      next.count--;
    };
    const put = item => {
      const data = JSON.stringify(item);
      if (/[^ -~]/.test(data)) throw Error('Invalid item');
      changed = true;
      next.bytes += data.length;
      next.count++;
      if (next.bytes > MAX_BYTES || next.count > MAX_ITEMS) throw Error('Full');
      for (let i = 0; i < data.length; i += 1500000) {
        sql.exec('INSERT INTO parts VALUES (?, ?)', item.id, data.slice(i, i + 1500000));
      }
    };
    this.storage.transactionSync(() => {
      for (const id of edit.remove) drop(id);
      for (const item of edit.add) {
        if (!sql.exec('SELECT 1 FROM parts WHERE id=? LIMIT 1', item.id).toArray().length) put(item);
      }
      for (const { id, x, y, w, h } of edit.move) {
        const data = sql.exec('SELECT data FROM parts WHERE id=? ORDER BY rowid', id).toArray().map(r => r.data).join('');
        if (!data) continue;
        const image = JSON.parse(data);
        if (image.pts || (image.x === x && image.y === y && image.w === w && image.h === h)) continue;
        drop(id);
        put({ ...image, x, y, w, h });
      }
      if (edit.id) next.recent = [...next.recent.slice(-127), edit.id];
      if (changed) next.expires = Date.now() + LIFETIME;
      this.storage.kv.put('room', next);
    });
    this.meta = next;
    if (changed) this.storage.setAlarm(next.expires);
  }

  webSocketMessage(ws, raw) {
    if (!this.meta || this.meta.expires <= Date.now()) return ws.close(4004, 'Closed');
    const user = ws.deserializeAttachment();
    const second = Math.floor(Date.now() / 1000);
    let rate = this.rates.get(ws);
    if (rate?.second !== second) {
      rate = { second, messages: 0, bytes: 0 };
      this.rates.set(ws, rate);
    }
    if (typeof raw !== 'string' || raw.length > (user ? MAX_BYTES + 1024 : 512)
        || ++rate.messages > 100 || (rate.bytes += raw.length) > 2 * MAX_BYTES) return ws.close(4009, 'Limit');
    try {
      const message = JSON.parse(raw);
      if (!user) {
        if (message.secret !== this.meta.secret) return ws.close(4003, 'Invalid link');
        if (this.members().length >= 8) return ws.close(4008, 'Full');
        const member = { id: crypto.randomUUID(), owner: message.owner === this.meta.owner };
        ws.serializeAttachment(member);
        send(ws, { type: 'ready', owner: member.owner, items: this.snapshot(), recent: this.meta.recent });
        this.broadcast({ type: 'count', count: this.members().length });
      } else if (message.type === 'preview') {
        if (raw.length > 32000 || !validPreview(message.value)) return ws.close(4009, 'Invalid preview');
        this.broadcast({ type: 'preview', user: user.id, value: message.value }, ws);
      } else if (message.type === 'edit' && typeof message.id === 'string' && /^[0-9a-f-]{36}$/.test(message.id)) {
        if (!this.meta.recent.includes(message.id)) {
          this.commit(message, user.owner);
          this.broadcast({ ...message, user: user.id }, ws);
        }
        send(ws, { type: 'ack', id: message.id });
      } else if (message.type === 'end' && user.owner) {
        return this.erase();
      } else ws.close(4003, 'Denied');
    } catch {
      ws.close(4009, 'Invalid or oversized edit');
    }
  }

  webSocketClose(ws) {
    const user = ws.deserializeAttachment();
    if (user) this.broadcast({ type: 'count', count: this.members().length, left: user.id }, ws);
  }

  async erase() {
    this.meta = null;
    for (const ws of this.ctx.getWebSockets()) ws.close(4004, 'Closed');
    await this.storage.deleteAll();
    await this.storage.deleteAlarm();
  }

  alarm() {
    if (this.meta && this.meta.expires > Date.now()) return this.storage.setAlarm(this.meta.expires);
    return this.erase();
  }
}
