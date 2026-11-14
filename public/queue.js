// The outbox. A capture stays on this device until Paperless has finished processing it
// and returned a document id. Only then is the local copy removed.
//
// Item status: waiting -> sending -> processing -> (saved: moved to 'saved' store)
//              any step can end in 'failed' (kept, retry) or 'duplicate' (kept, ask the user)

import * as store from './store.js';
import * as pl from './paperless.js';

const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (evt) => listeners.forEach((fn) => fn(evt));

let running = false;
let timer = null;

export async function enqueue(item) {
  const rec = {
    id: store.uid(),
    createdAt: Date.now(),
    status: 'waiting',
    attempts: 0,
    ...item, // file, filename, md5, phash, pages, meta, allowDuplicate
  };
  await store.put('queue', rec);
  emit({ type: 'queued', item: rec });
  kick();
  return rec;
}

export const items = async () => (await store.all('queue')).sort((a, b) => a.createdAt - b.createdAt);

export async function retry(id, patch = {}) {
  await store.update('queue', id, { status: 'waiting', error: null, nextTry: 0, ...patch });
  emit({ type: 'changed' });
  kick();
}

/** Remove a capture the user chose not to keep (e.g. it was a duplicate). */
export async function discard(id) {
  await store.del('queue', id);
  emit({ type: 'changed' });
}

export function kick() {
  clearTimeout(timer);
  timer = setTimeout(run, 50);
}

async function run() {
  if (running) return;
  running = true;
  let soonest = Infinity;
  try {
    for (const it of await items()) {
      if (it.status === 'failed' || it.status === 'duplicate') continue;
      if (it.nextTry && it.nextTry > Date.now()) { soonest = Math.min(soonest, it.nextTry); continue; }
      const wait = await step(it);
      if (wait) soonest = Math.min(soonest, Date.now() + wait);
    }
  } finally {
    running = false;
  }
  if (soonest < Infinity) timer = setTimeout(run, Math.max(500, soonest - Date.now()));
}

// Advances one item; returns ms until it should be looked at again (or 0 if done/parked).
async function step(it) {
  try {
    if (it.status === 'waiting' || it.status === 'sending') {
      if (!it.allowDuplicate && it.md5) {
        const dup = await pl.findByChecksum(it.md5);
        if (dup) return park(it, 'duplicate', `Already in your archive as “${dup.title}”`, { duplicateOf: dup.id });
      }
      await store.update('queue', it.id, { status: 'sending' });
      emit({ type: 'changed' });
      const uuid = await pl.upload(it.file, it.filename, await uploadMeta(it.meta));
      await store.update('queue', it.id, { status: 'processing', taskId: String(uuid).replace(/"/g, ''), sentAt: Date.now() });
      emit({ type: 'changed' });
      return 2000;
    }
    if (it.status === 'processing') {
      const t = await pl.task(it.taskId);
      if (!t || t.status === 'PENDING' || t.status === 'STARTED') return Date.now() - (it.sentAt || 0) > 60000 ? 8000 : 2500;
      if (t.status === 'FAILURE') {
        const msg = String(t.result || 'Paperless could not process this document');
        if (/duplicate/i.test(msg)) {
          const m = msg.match(/#?(\d+)\)?\s*$/) || msg.match(/\(#(\d+)\)/);
          return park(it, 'duplicate', 'Paperless says this file is already in your archive', { duplicateOf: m ? +m[1] : null });
        }
        return park(it, 'failed', msg);
      }
      const docId = t.related_document ? Number(t.related_document) : Number(String(t.result).match(/id (\d+)/)?.[1]);
      if (!docId) return park(it, 'failed', 'Paperless finished but returned no document id');
      await finish(it, docId);
      return 0;
    }
  } catch (e) {
    if (pl.isOffline(e)) {
      // Archive unreachable: keep it, back off (max 5 min), try again automatically.
      const attempts = (it.attempts || 0) + 1;
      const wait = Math.min(300000, 5000 * 2 ** Math.min(6, attempts));
      await store.update('queue', it.id, {
        status: it.status === 'sending' ? 'waiting' : it.status, attempts, nextTry: Date.now() + wait, error: 'Waiting for your archive to be reachable',
      });
      emit({ type: 'changed' });
      return wait;
    }
    if (e.status === 401 || e.status === 403) return park(it, 'failed', 'Paperless rejected the API token. Check Settings.');
    return park(it, 'failed', e.message);
  }
  return 0;
}

async function park(it, status, error, extra = {}) {
  await store.update('queue', it.id, { status, error, ...extra });
  emit({ type: 'changed' });
  return 0;
}

async function uploadMeta(meta = {}) {
  const out = { title: meta.title, created: meta.created, correspondent: meta.correspondent, document_type: meta.document_type, tags: [...(meta.tags || [])] };
  if (meta.important) out.tags.push((await pl.ensureTag(...pl.TAGS.important)).id);
  if (meta.action) out.tags.push((await pl.ensureTag(...pl.TAGS.action)).id);
  return out;
}

// Paperless confirmed the document. Attach the extras, then (and only then) drop the local copy.
async function finish(it, docId) {
  const meta = it.meta || {};
  const fields = [];
  if (meta.dueDate) fields.push({ field: (await pl.ensureField(...pl.FIELDS.due)).id, value: meta.dueDate });
  if (meta.amount) fields.push({ field: (await pl.ensureField(...pl.FIELDS.amount)).id, value: meta.amount });
  if (meta.action) fields.push({ field: (await pl.ensureField(...pl.FIELDS.action)).id, value: meta.action });
  if (fields.length) {
    // Keep any fields Paperless workflows already set; ours replace same-named ones.
    const current = (await pl.doc(docId)).custom_fields || [];
    const mine = new Set(fields.map((f) => f.field));
    await pl.patchDoc(docId, { custom_fields: [...current.filter((c) => !mine.has(c.field)), ...fields] });
  }
  if (meta.note) await pl.addNote(docId, meta.note);

  const doc = await pl.doc(docId);
  await store.put('saved', {
    id: it.id, docId, title: doc.title, savedAt: Date.now(), capturedAt: it.createdAt,
    phash: it.phash || null, md5: it.md5 || null, reviewed: !!meta.reviewed, pages: it.pages || null,
  });
  await store.del('queue', it.id);
  emit({ type: 'saved', item: it, docId, doc });
}

export async function savedHistory() {
  return (await store.all('saved')).sort((a, b) => b.savedAt - a.savedAt);
}

// Keep the light history bounded (it holds no files, just ids, titles and page fingerprints).
export async function pruneHistory(keep = 500) {
  const h = await savedHistory();
  for (const r of h.slice(keep)) await store.del('saved', r.id);
}

addEventListener('online', kick);
document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
setInterval(kick, 30000);
