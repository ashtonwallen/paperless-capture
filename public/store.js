// Local, on-device storage (IndexedDB). Captures live here until Paperless confirms them.

const DB = 'paperless-capture';
let dbp;

function open() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('queue', { keyPath: 'id' });   // captures not yet confirmed in Paperless
      db.createObjectStore('saved', { keyPath: 'id' });   // light history of confirmed saves (no files)
      db.createObjectStore('shared', { keyPath: 'id' });  // files handed over by the OS share sheet
      db.createObjectStore('session', { keyPath: 'id' }); // pages of the capture in progress (survive app restarts)
    };
    r.onsuccess = () => {
      // Ask the browser not to evict our data under storage pressure.
      navigator.storage?.persist?.();
      res(r.result);
    };
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Storage transaction aborted'));
  });
}

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const put = (store, value) => tx(store, 'readwrite', (s) => { s.put(value); return value; });
export const get = (store, id) => tx(store, 'readonly', (s) => req(s.get(id)));
export const all = (store) => tx(store, 'readonly', (s) => req(s.getAll()));
export const del = (store, id) => tx(store, 'readwrite', (s) => { s.delete(id); });

export async function update(store, id, patch) {
  const cur = await get(store, id);
  if (!cur) return null;
  const next = { ...cur, ...patch };
  await put(store, next);
  return next;
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
