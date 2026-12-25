// Keeping the drawing between visits, in IndexedDB: room for pictures, and a
// failed save is reported instead of swallowed.
//
// 'page'     one record: strokes, picture placements, the view
// 'pictures' one Blob per picture, written once, removed when no longer on the page

import { fromLegacy, LEGACY_KEYS } from './legacy.js';

const DB = 'drawapoint';
const PAGE = 'page';
const PICTURES = 'pictures';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(PAGE);
      req.result.createObjectStore(PICTURES);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

function get(store, key) {
  return new Promise((resolve, reject) => {
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function openStore() {
  const db = await open();
  const stored = new Set(); // picture ids already written

  async function load() {
    const tx = db.transaction([PAGE, PICTURES], 'readonly');
    const page = await get(tx.objectStore(PAGE), 'main');
    if (!page) return migrate();
    const pictures = tx.objectStore(PICTURES);
    // All reads issued at once, so the transaction stays alive for them.
    const blobs = await Promise.all(page.images.map((m) => get(pictures, m.id)));
    const images = [];
    page.images.forEach((m, i) => {
      if (!blobs[i]) return;
      stored.add(m.id);
      images.push({ ...m, blob: blobs[i] });
    });
    return { strokes: page.strokes, images, view: page.view };
  }

  async function save(doc, view) {
    const tx = db.transaction([PAGE, PICTURES], 'readwrite');
    const pictures = tx.objectStore(PICTURES);
    const onPage = new Set(doc.images.map((m) => m.id));
    for (const m of doc.images) {
      if (!stored.has(m.id)) pictures.put(m.blob, m.id);
    }
    for (const id of stored) {
      if (!onPage.has(id)) pictures.delete(id);
    }
    tx.objectStore(PAGE).put({
      strokes: doc.strokes.map(({ id, pigment, size, pen, pts }) => ({ id, pigment, size, pen, pts })),
      images: doc.images.map(({ id, x, y, w, h, nw, nh }) => ({ id, x, y, w, h, nw, nh })),
      view: { x: view.x, y: view.y, scale: view.scale },
    }, 'main');
    await done(tx);
    stored.clear();
    for (const id of onPage) stored.add(id);
  }

  /** First visit after the update: bring the old drawing over, then forget the old copy. */
  async function migrate() {
    const key = LEGACY_KEYS.find((k) => localStorage.getItem(k));
    if (!key) return null;
    let data;
    try { data = JSON.parse(localStorage.getItem(key)); } catch { return null; }
    const old = fromLegacy(data);
    const images = [];
    for (const { src, ...m } of old.images) {
      try { images.push({ ...m, blob: await (await fetch(src)).blob() }); } catch { /* unreadable picture */ }
    }
    const page = { strokes: old.strokes, images, view: old.view };
    await save(page, old.view || { x: 0, y: 0, scale: 1 });
    for (const k of LEGACY_KEYS) localStorage.removeItem(k);
    return page;
  }

  return { load, save };
}

// Separate from the personal page. Auto-increment keys keep edits in submission
// order, even across reloads. IndexedDB can keep picture Blobs without encoding.
export async function openOutbox(room) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('drawapoint-pending', 1);
    req.onupgradeneeded = () => {
      const edits = req.result.createObjectStore('edits', { keyPath: 'key', autoIncrement: true });
      edits.createIndex('room', 'room');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const pending = await new Promise((resolve, reject) => {
    const req = db.transaction('edits').objectStore('edits').index('room').getAll(room);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  async function save(entry) {
    const tx = db.transaction('edits', 'readwrite');
    const req = tx.objectStore('edits').add({ room, edit: entry.edit });
    await done(tx);
    entry.key = req.result;
  }

  async function remove(entries) {
    const tx = db.transaction('edits', 'readwrite');
    const store = tx.objectStore('edits');
    for (const entry of entries) if (entry.key != null) store.delete(entry.key);
    await done(tx);
  }

  return { pending, save, remove };
}
