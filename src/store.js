// store.js — IndexedDB hand-off between the upload page and the AR viewer.
//
// Why not sessionStorage: a .mind file is a few hundred KB to several MB and
// sessionStorage tops out around 5 MB *per origin* shared with everything else.
// Blob URLs are worse — they are revoked when the originating document unloads,
// which is exactly when the viewer tries to read them.
const DB_NAME = 'ar-generator';
const DB_VERSION = 1;
const STORE = 'assets';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function withStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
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
  return withStore('readwrite', (store) => store.put(value, key));
}

export function get(key) {
  return withStore('readonly', (store) => store.get(key));
}

export function remove(key) {
  return withStore('readwrite', (store) => store.delete(key));
}

/** Both halves of the viewer's payload, written together. */
export function saveSession({ mind, card, name }) {
  return withStore('readwrite', (store) => {
    if (mind) store.put(mind, 'mind');
    if (card) store.put(card, 'card');
    if (name !== undefined) store.put(name, 'name');
  });
}

export function loadSession() {
  return withStore('readonly', (store) => {
    const out = {};
    store.get('mind').onsuccess = (e) => { out.mind = e.target.result; };
    store.get('card').onsuccess = (e) => { out.card = e.target.result; };
    store.get('name').onsuccess = (e) => { out.name = e.target.result; };
    const req = store.count();
    req.onsuccess = () => { out.ok = req.result > 0; };
    return out;
  });
}
