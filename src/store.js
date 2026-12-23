// store.js — IndexedDB for the upload page <-> AR viewer hand-off and for the
// 24-hour history of pictures the user has made.
//
// Why not sessionStorage: a .mind file is a few hundred KB to several MB and
// sessionStorage tops out around 5 MB *per origin* shared with everything else.
// Blob URLs are worse — they are revoked when the originating document unloads,
// which is exactly when the viewer tries to read them.
const DB_NAME = 'ar-generator';
const DB_VERSION = 2;
const ASSETS = 'assets';
const HISTORY = 'history';
const HISTORY_TTL = 24 * 60 * 60 * 1000;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ASSETS)) db.createObjectStore(ASSETS);
      if (!db.objectStoreNames.contains(HISTORY)) db.createObjectStore(HISTORY);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function withStore(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let out;
    try {
      out = fn(store);
    } catch (err) {
      reject(err);
      return;
    }
    tx.oncomplete = () => resolve(out?.result ?? out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function put(key, value) {
  return withStore(ASSETS, 'readwrite', (store) => store.put(value, key));
}

export function get(key) {
  return withStore(ASSETS, 'readonly', (store) => store.get(key));
}

export function remove(key) {
  return withStore(ASSETS, 'readwrite', (store) => store.delete(key));
}

/** Both halves of the viewer's payload, written together. */
export function saveSession({ mind, card, name }) {
  return withStore(ASSETS, 'readwrite', (store) => {
    if (mind) store.put(mind, 'mind');
    if (card) store.put(card, 'card');
    if (name !== undefined) store.put(name, 'name');
  });
}

export function loadSession() {
  return withStore(ASSETS, 'readonly', (store) => {
    const out = {};
    store.get('mind').onsuccess = (e) => { out.mind = e.target.result; };
    store.get('card').onsuccess = (e) => { out.card = e.target.result; };
    store.get('name').onsuccess = (e) => { out.name = e.target.result; };
    const req = store.count();
    req.onsuccess = () => { out.ok = req.result > 0; };
    return out;
  });
}

// --- history (last 24 hours) ------------------------------------------------

export function saveHistoryEntry(entry) {
  return withStore(HISTORY, 'readwrite', (store) => store.put(entry, entry.id));
}

/**
 * Newest first. Anything older than 24 h is deleted on read, so storage cleans
 * itself up whenever the page is opened.
 */
export async function getHistory() {
  const all = (await withStore(HISTORY, 'readonly', (store) => store.getAll())) || [];
  const now = Date.now();
  const fresh = all.filter((e) => now - e.createdAt < HISTORY_TTL)
    .sort((a, b) => b.createdAt - a.createdAt);

  const stale = all.filter((e) => now - e.createdAt >= HISTORY_TTL).map((e) => e.id);
  if (stale.length) {
    withStore(HISTORY, 'readwrite', (store) => {
      for (const id of stale) store.delete(id);
      return null;
    }).catch(() => {});
  }
  return fresh;
}

export function deleteHistoryEntry(id) {
  return withStore(HISTORY, 'readwrite', (store) => store.delete(id));
}
