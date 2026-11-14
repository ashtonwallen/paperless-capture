import * as img from './imaging.js';
import * as pl from './paperless.js';
import * as queue from './queue.js';
import * as store from './store.js';
import { buildPdf } from './pdf.js';
import { md5 } from './md5.js';
import { findAmount, findDueDate, styledTitle } from './extract.js';

// ---------- tiny DOM helper ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const $ = (s) => document.querySelector(s);
// Plain dates ("2026-11-20") are calendar days, not UTC midnights: pin them to local noon.
const fmtDate = (v) => new Date(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v + 'T12:00:00' : v)
  .toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fmtTime = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const today = () => new Date().toISOString().slice(0, 10);
const daysUntil = (iso) => Math.round((new Date(iso + 'T12:00:00') - new Date(today() + 'T12:00:00')) / 864e5);

// ---------- settings ----------
const SETTINGS_KEY = 'pc.settings';
const settings = Object.assign(
  { titlePattern: '{sender} {type} {month}', mode: 'document', remindDays: 7, split: 'one', skipBlank: true },
  (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; } })(),
);
const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ } };

// ---------- capture session (pages persisted so nothing is lost if the app closes) ----------
const session = { pages: [], files: [], details: {}, split: settings.split, skipBlank: settings.skipBlank };

async function persistPage(p) {
  await store.put('session', { id: p.id, kind: 'page', order: p.order, raw: p.rawBlob, corners: p.corners, found: p.found,
    cutOff: p.cutOff, rotation: p.rotation, mode: p.mode, ack: p.ack });
}
async function persistFile(f) {
  await store.put('session', { id: f.id, kind: 'file', order: f.order, file: f.file, name: f.name });
}

async function restoreSession() {
  const rows = (await store.all('session')).sort((a, b) => a.order - b.order);
  for (const r of rows) {
    if (r.kind === 'file') session.files.push({ id: r.id, order: r.order, file: r.file, name: r.name });
    else {
      const raw = await img.loadImage(r.raw);
      const p = { id: r.id, order: r.order, rawBlob: r.raw, raw, corners: r.corners, found: r.found, cutOff: r.cutOff,
        rotation: r.rotation, mode: r.mode, ack: r.ack };
      reprocess(p);
      session.pages.push(p);
    }
  }
}

function reprocess(p) {
  const { page, quality } = img.processPage(p.raw, p);
  p.page = page;
  p.quality = quality;
  p.thumbCanvas = img.thumb(page);
}

const nextOrder = () => Math.max(0, ...session.pages.map((p) => p.order), ...session.files.map((f) => f.order)) + 1;

async function addImage(blob, replaceId) {
  const raw = await img.loadImage(blob);
  const det = img.detectPage(raw);
  // Keep a moderately compressed copy of the photo so the session survives restarts.
  const rawBlob = await img.toJpeg(raw, 0.9);
  const old = replaceId && session.pages.find((p) => p.id === replaceId);
  const p = { id: old?.id || store.uid(), order: old?.order ?? nextOrder(), rawBlob, raw, corners: det.corners, found: det.found,
    cutOff: det.cutOff, rotation: 0, mode: settings.mode, ack: false };
  reprocess(p);
  if (old) session.pages[session.pages.indexOf(old)] = p;
  else session.pages.push(p);
  await persistPage(p);
  return p;
}

async function addFiles(fileList) {
  const busy = toast('Preparing…', { sticky: true });
  try {
    for (const f of fileList) {
      if (f.type.startsWith('image/') && !/gif|svg/.test(f.type)) await addImage(f);
      else {
        const rec = { id: store.uid(), order: nextOrder(), file: f, name: f.name || 'document' };
        session.files.push(rec);
        await persistFile(rec);
      }
    }
  } catch (e) {
    toast('Could not read that file: ' + e.message, { error: true });
  } finally {
    busy.remove();
  }
  view = 'session';
  render();
}

async function removeFromSession(id) {
  session.pages = session.pages.filter((p) => p.id !== id);
  session.files = session.files.filter((f) => f.id !== id);
  await store.del('session', id);
}

async function clearSession() {
  for (const p of session.pages) await store.del('session', p.id);
  for (const f of session.files) await store.del('session', f.id);
  session.pages = [];
  session.files = [];
  session.details = {};
}

async function reorder(id, delta) {
  const list = session.pages.sort((a, b) => a.order - b.order);
  const i = list.findIndex((p) => p.id === id), j = i + delta;
  if (j < 0 || j >= list.length) return;
  [list[i].order, list[j].order] = [list[j].order, list[i].order];
  await persistPage(list[i]);
  await persistPage(list[j]);
}

// Sheets fed through the scanner/camera fronts-first then backs (stack flipped): F1 F2 F3 B3 B2 B1.
async function interleaveDuplex() {
  const list = session.pages.sort((a, b) => a.order - b.order);
  if (list.length < 2 || list.length % 2) return toast('Needs an even number of pages: all fronts, then all backs.');
  const n = list.length / 2, fronts = list.slice(0, n), backs = list.slice(n).reverse();
  const merged = fronts.flatMap((f, i) => [f, backs[i]]);
  merged.forEach((p, i) => { p.order = i + 1; });
  for (const p of merged) await persistPage(p);
  toast('Pages interleaved: front, back, front, back…');
}

// ---------- saving ----------
function plannedDocuments() {
  const pages = session.pages.slice().sort((a, b) => a.order - b.order);
  const groups = [];
  if (session.split === 'each') {
    for (const p of pages) if (!p.quality.blank) groups.push([p]);
  } else if (session.split === 'blank') {
    let cur = [];
    for (const p of pages) {
      if (p.quality.blank) { if (cur.length) groups.push(cur); cur = []; } else cur.push(p);
    }
    if (cur.length) groups.push(cur);
  } else {
    const kept = session.skipBlank ? pages.filter((p) => !p.quality.blank) : pages;
    if (kept.length) groups.push(kept);
  }
  return groups;
}

async function saveSession() {
  const groups = plannedDocuments();
  if (!groups.length && !session.files.length) return toast('Nothing to save yet — every page looks blank.');

  const problems = groups.flat().filter((p) => !p.ack && (p.quality.blurry || p.cutOff || p.quality.dark));
  if (problems.length) {
    const ok = await confirmDialog(`${problems.length} page${problems.length > 1 ? 's look' : ' looks'} hard to read`,
      problems.map((p) => pageWarnings(p).join(', ')).join(' · ') + '. Saving anyway may give poor search results.',
      'Save anyway', 'Go back');
    if (!ok) return;
  }

  const busy = toast('Saving…', { sticky: true });
  try {
    const history = await queue.savedHistory();
    const outbox = await queue.items();
    const now = new Date(), pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const single = groups.length + session.files.length === 1;
    const meta = single ? detailsToMeta(session.details) : {};
    let n = 0;

    for (const group of groups) {
      const phash = img.dhash(group[0].page);
      const recentCut = Date.now() - 120 * 864e5;
      const twin = [...history.filter((r) => r.savedAt > recentCut), ...outbox]
        .find((r) => r.phash && r.phash.length === phash.length && img.hammingHex(r.phash, phash) <= 12);
      if (twin) {
        const when = twin.savedAt ? `saved ${fmtDate(twin.savedAt)}` : 'already waiting to upload';
        const ok = await confirmDialog('This looks like a document you already scanned',
          `${twin.title || twin.meta?.title || 'A capture'} (${when}). Save it again?`, 'Save again', 'Skip it');
        if (!ok) continue;
      }
      const jpegs = [];
      for (const p of group) {
        const blob = await img.toJpeg(p.page, p.mode === 'document' ? 0.8 : 0.85);
        jpegs.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: p.page.width, height: p.page.height });
      }
      const pdf = buildPdf(jpegs, meta.title || '');
      const sum = md5(new Uint8Array(await pdf.arrayBuffer()));
      await queue.enqueue({ file: pdf, filename: `scan-${stamp}${groups.length > 1 ? '-' + (++n) : ''}.pdf`, md5: sum, phash,
        pages: group.length, meta, thumb: await img.toJpeg(img.thumb(group[0].page, 200), 0.7) });
    }
    for (const f of session.files) {
      const sum = md5(new Uint8Array(await f.file.arrayBuffer()));
      await queue.enqueue({ file: f.file, filename: f.name, md5: sum, pages: null, meta: single ? meta : {} });
    }
    await clearSession();
    view = 'home';
    render();
    toast(navigator.onLine ? 'In the outbox — sending to your archive' : 'Offline — kept safely, will send when you’re back online');
  } catch (e) {
    toast('Could not save: ' + e.message, { error: true });
  } finally {
    busy.remove();
  }
}

function detailsToMeta(d) {
  return {
    title: d.title?.trim() || undefined,
    note: d.note?.trim() || undefined,
    important: !!d.important,
    action: d.needsAction ? (d.actionKind || 'To do') : undefined,
    dueDate: d.needsAction && d.dueDate ? d.dueDate : undefined,
  };
}

// ---------- UI state ----------
let view = 'home';
let homeSections = null;
let findQuery = '';

function pageWarnings(p) {
  const w = [];
  if (p.quality.blank) w.push('blank');
  if (p.quality.blurry) w.push('blurry');
  if (p.quality.dark) w.push('too dark');
  if (p.cutOff) w.push('may be cut off');
  if (!p.found && !p.quality.blank) w.push('edges not found');
  return w;
}

// Hidden inputs: camera (opens the phone camera directly) and file picker.
const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true,
  onchange: async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    const replace = camInput.dataset.replace;
    delete camInput.dataset.replace;
    const busy = toast('Straightening and cleaning up…', { sticky: true });
    try {
      for (const f of files) await addImage(f, replace);
    } catch (err) {
      toast('Could not read the photo: ' + err.message, { error: true });
    } finally { busy.remove(); }
    view = 'session';
    closeSheet();
    render();
  } });
const fileInput = h('input', { type: 'file', multiple: true, hidden: true,
  accept: 'image/*,application/pdf,.pdf,.txt,.eml,.docx,.doc,.odt,.xlsx,.png,.jpg,.jpeg,.tif,.tiff,.heic,.webp',
  onchange: (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) addFiles(f); } });

const scan = () => camInput.click();
const pickFiles = () => fileInput.click();

// ---------- rendering ----------
function render() {
  const main = $('#main');
  main.replaceChildren();
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.view === view));
  if (view === 'session') renderSession(main);
  else if (view === 'find') renderFind(main);
  else renderHome(main);
  renderBar();
}

function renderBar() {
  const bar = $('#actions');
  bar.replaceChildren();
  if (view === 'session') {
    const count = plannedDocuments().length + session.files.length;
    bar.append(
      h('button', { class: 'btn secondary big', onclick: scan, 'aria-label': 'Add page' }, '+ Page'),
      h('button', { class: 'btn primary big grow', onclick: saveSession, disabled: !session.pages.length && !session.files.length },
        count > 1 ? `Save ${count} documents` : 'Save'),
    );
  } else {
    bar.append(
      h('button', { class: 'btn secondary big', onclick: pickFiles }, 'Files'),
      h('button', { class: 'btn primary big grow', onclick: scan }, 'Scan'),
    );
  }
}

async function renderHome(main) {
  const pending = session.pages.length + session.files.length;
  if (pending) {
    main.append(h('button', { class: 'resume card', onclick: () => { view = 'session'; render(); } },
      h('strong', {}, `Capture in progress — ${pending} item${pending > 1 ? 's' : ''}`), h('span', {}, 'Continue')));
  }
  const sections = {
    outbox: section('Outbox', 'Kept on this device until your archive confirms it.'),
    review: section('Needs review', 'Check the suggested details, then it’s filed.'),
    due: section('Coming up', 'Bills, renewals and anything marked as needing action.'),
    recent: section('Recently added'),
  };
  homeSections = sections;
  main.append(...Object.values(sections).map((s) => s.el));
  renderOutbox(sections.outbox);
  renderReview(sections.review);
  renderDue(sections.due);
  renderRecent(sections.recent);
}

function section(title, hint) {
  const body = h('div', { class: 'list' }, h('div', { class: 'muted small' }, 'Loading…'));
  const count = h('span', { class: 'count' });
  const el = h('section', { class: 'section' }, h('h2', {}, title, count), hint && h('p', { class: 'hint' }, hint), body);
  return { el, body, count, set(nodes, n) {
    body.replaceChildren(...(nodes.length ? nodes : [h('div', { class: 'empty' }, 'Nothing here.')]));
    count.textContent = n ? String(n) : '';
    el.classList.toggle('quiet', !n);
  } };
}

const STATUS = { waiting: 'Waiting', sending: 'Sending…', processing: 'Reading text…', failed: 'Needs attention', duplicate: 'Possible duplicate' };

async function renderOutbox(sec) {
  const items = await queue.items();
  sec.set(items.map((it) => {
    const t = it.thumb ? URL.createObjectURL(it.thumb) : null;
    const actions = [];
    if (it.status === 'failed') actions.push(h('button', { class: 'btn small', onclick: () => queue.retry(it.id) }, 'Retry'));
    if (it.status === 'duplicate') {
      if (it.duplicateOf && pl.docLink(it.duplicateOf)) actions.push(h('a', { class: 'btn small ghost', href: pl.docLink(it.duplicateOf), target: '_blank', rel: 'noopener' }, 'View existing'));
      actions.push(h('button', { class: 'btn small', onclick: () => queue.retry(it.id, { allowDuplicate: true }) }, 'Save anyway'));
      actions.push(h('button', { class: 'btn small ghost', onclick: async () => {
        if (await confirmDialog('Discard this capture?', 'The copy already in your archive is kept. This only removes the duplicate from this device.', 'Discard', 'Keep')) queue.discard(it.id);
      } }, 'Discard'));
    }
    if (it.status === 'waiting' && it.nextTry) actions.push(h('button', { class: 'btn small ghost', onclick: () => queue.retry(it.id) }, 'Try now'));
    return h('div', { class: `row status-${it.status}` },
      t ? h('img', { class: 'thumb', src: t, alt: '' }) : h('div', { class: 'thumb file' }, 'PDF'),
      h('div', { class: 'grow' },
        h('div', { class: 'title' }, it.meta?.title || it.filename),
        h('div', { class: 'sub' }, h('span', { class: 'pill' }, STATUS[it.status] || it.status), ' ', `captured ${fmtTime(it.createdAt)}`),
        it.error && it.status !== 'processing' && h('div', { class: 'sub err' }, it.error),
        actions.length ? h('div', { class: 'row-actions' }, actions) : null),
    );
  }), items.length);
}

async function needsReview() {
  const local = (await queue.savedHistory()).filter((r) => !r.reviewed);
  const ids = new Set(local.map((r) => r.docId));
  let inbox = [];
  try {
    const inboxTags = (await pl.tags()).filter((t) => t.is_inbox_tag).map((t) => t.id);
    for (const t of inboxTags) inbox.push(...(await pl.byTag(t, 50)).results);
  } catch { /* offline: show what we know locally */ }
  inbox = inbox.filter((d) => !ids.has(d.id));
  return [...local.map((r) => ({ docId: r.docId, title: r.title, when: r.savedAt, localId: r.id })),
    ...inbox.map((d) => ({ docId: d.id, title: d.title, when: Date.parse(d.added) }))];
}

async function renderReview(sec) {
  const list = await needsReview();
  sec.set(list.map((r) => docRow(r.docId, r.title, `added ${fmtDate(r.when)}`, () => openEditor(r.docId, r.localId), 'Review')), list.length);
}

async function dueItems() {
  const tag = (await pl.tags()).find((t) => t.name === pl.TAGS.action[0]);
  if (!tag) return [];
  const fields = await pl.customFields();
  const dueF = fields.find((f) => f.name === pl.FIELDS.due[0]);
  const actF = fields.find((f) => f.name === pl.FIELDS.action[0]);
  const amtF = fields.find((f) => f.name === pl.FIELDS.amount[0]);
  const docs = (await pl.byTag(tag.id)).results;
  const val = (d, f) => f && d.custom_fields?.find((c) => c.field === f.id)?.value;
  return docs.map((d) => ({ doc: d, due: val(d, dueF), action: val(d, actF), amount: val(d, amtF) }))
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
}

async function renderDue(sec) {
  try {
    const items = await dueItems();
    sec.set(items.map(({ doc, due, action, amount }) => {
      const d = due ? daysUntil(due) : null;
      const when = due == null ? 'no date' : d < 0 ? `${-d} day${d === -1 ? '' : 's'} overdue` : d === 0 ? 'due today' : `in ${d} day${d === 1 ? '' : 's'}`;
      const row = docRow(doc.id, doc.title, [action, amount && formatMoney(amount), when].filter(Boolean).join(' · '), () => openEditor(doc.id), 'Edit');
      if (d != null && d <= settings.remindDays) row.classList.add(d < 0 ? 'overdue' : 'soon');
      row.querySelector('.row-actions')?.prepend(h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); markDone(doc); } }, 'Done'));
      return row;
    }), items.filter((i) => i.due && daysUntil(i.due) <= settings.remindDays).length);
  } catch (e) {
    sec.set([h('div', { class: 'empty' }, pl.isOffline(e) ? 'Archive not reachable right now.' : e.message)], 0);
  }
}

const formatMoney = (v) => { const m = String(v).match(/^([A-Z]{3})?(-?[\d.]+)$/); return m ? `${m[1] ? m[1] + ' ' : ''}${m[2]}` : v; };

async function markDone(doc) {
  const tag = (await pl.tags()).find((t) => t.name === pl.TAGS.action[0]);
  await pl.patchDoc(doc.id, { tags: doc.tags.filter((t) => t !== tag?.id) });
  toast(`“${doc.title}” marked done`);
  render();
}

async function renderRecent(sec) {
  try {
    const r = await pl.recent(12);
    sec.set(r.results.map((d) => docRow(d.id, d.title, `added ${fmtDate(Date.parse(d.added))}`, () => openEditor(d.id), 'Edit')), 0);
  } catch (e) {
    sec.set([h('div', { class: 'empty' }, pl.isOffline(e) ? 'Archive not reachable right now. New captures are kept in the outbox.' : e.message)], 0);
  }
}

function docRow(id, title, sub, onOpen, label) {
  const thumb = h('img', { class: 'thumb', alt: '', loading: 'lazy' });
  pl.thumbUrl(id).then((u) => { thumb.src = u; }).catch(() => thumb.classList.add('file'));
  return h('div', { class: 'row tappable', onclick: onOpen, role: 'button', tabindex: 0, onkeydown: (e) => e.key === 'Enter' && onOpen() },
    thumb,
    h('div', { class: 'grow' }, h('div', { class: 'title' }, title), h('div', { class: 'sub' }, sub)),
    h('div', { class: 'row-actions' }, h('span', { class: 'btn small ghost' }, label)));
}

// ---------- capture session view ----------
function renderSession(main) {
  const pages = session.pages.slice().sort((a, b) => a.order - b.order);
  const groups = plannedDocuments();
  const docOf = new Map();
  groups.forEach((g, i) => g.forEach((p) => docOf.set(p.id, i + 1)));

  const splitSel = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'How to split pages' },
    [['one', 'One document'], ['blank', 'Split at blank sheets'], ['each', 'Each page separate']].map(([v, label]) =>
      h('button', { class: session.split === v ? 'on' : '', role: 'radio', 'aria-checked': session.split === v,
        onclick: () => { session.split = settings.split = v; saveSettings(); render(); } }, label)));

  main.append(
    h('div', { class: 'session-head' },
      h('h1', {}, pages.length ? `${pages.length} page${pages.length > 1 ? 's' : ''}` : 'New capture'),
      h('div', { class: 'head-actions' },
        h('button', { class: 'btn ghost small', onclick: async () => { await interleaveDuplex(); render(); } }, 'Interleave backs'),
        h('button', { class: 'btn ghost small', onclick: async () => {
          if (await confirmDialog('Discard this capture?', 'Pages that haven’t been saved will be removed from this device.', 'Discard', 'Keep')) {
            await clearSession(); view = 'home'; render();
          } } }, 'Discard'))),
    pages.length > 1 ? splitSel : null,
    session.split === 'one' && pages.length ? h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: session.skipBlank, onchange: (e) => { session.skipBlank = settings.skipBlank = e.target.checked; saveSettings(); render(); } }),
      ' Leave out blank pages (e.g. empty backs)') : null,
  );

  const grid = h('div', { class: 'pages' });
  pages.forEach((p, i) => {
    const warn = pageWarnings(p);
    const c = p.thumbCanvas;
    const tile = h('div', { class: 'page' + (p.quality.blank ? ' blank' : '') + (warn.some((w) => w !== 'blank') && !p.ack ? ' warn' : ''),
      draggable: true,
      ondragstart: (e) => e.dataTransfer.setData('text/plain', p.id),
      ondragover: (e) => e.preventDefault(),
      ondrop: async (e) => {
        e.preventDefault();
        const from = session.pages.find((x) => x.id === e.dataTransfer.getData('text/plain'));
        if (!from || from === p) return;
        const t = from.order; from.order = p.order + (t < p.order ? 0.5 : -0.5);
        session.pages.sort((a, b) => a.order - b.order).forEach((x, k) => { x.order = k + 1; });
        for (const x of session.pages) await persistPage(x);
        render();
      } },
      h('button', { class: 'page-img', onclick: () => openPageEditor(p), 'aria-label': `Edit page ${i + 1}` }, c),
      h('div', { class: 'page-meta' },
        h('span', { class: 'num' }, `${i + 1}`),
        groups.length > 1 && docOf.get(p.id) ? h('span', { class: 'pill' }, `Doc ${docOf.get(p.id)}`) : null,
        warn.length ? h('span', { class: 'pill ' + (p.quality.blank ? '' : 'warnpill') }, warn.join(', ')) : h('span', { class: 'pill ok' }, 'Looks good')),
      h('div', { class: 'page-tools' },
        h('button', { class: 'icon', title: 'Move earlier', 'aria-label': 'Move earlier', disabled: i === 0, onclick: async () => { await reorder(p.id, -1); render(); } }, '←'),
        h('button', { class: 'icon', title: 'Rotate', 'aria-label': 'Rotate', onclick: async () => { p.rotation = (p.rotation + 1) % 4; reprocess(p); await persistPage(p); render(); } }, '↻'),
        h('button', { class: 'icon', title: 'Move later', 'aria-label': 'Move later', disabled: i === pages.length - 1, onclick: async () => { await reorder(p.id, 1); render(); } }, '→')));
    grid.append(tile);
  });
  for (const f of session.files) {
    grid.append(h('div', { class: 'page file-tile' },
      h('div', { class: 'page-img file' }, (f.name.split('.').pop() || 'file').toUpperCase()),
      h('div', { class: 'page-meta' }, h('span', { class: 'fname' }, f.name)),
      h('div', { class: 'page-tools' }, h('button', { class: 'icon', 'aria-label': 'Remove', onclick: async () => { await removeFromSession(f.id); render(); } }, '✕'))));
  }
  grid.append(h('button', { class: 'page add', onclick: scan }, h('span', {}, '+'), 'Add page'));
  main.append(grid);

  if (groups.length + session.files.length <= 1) main.append(detailsForm());
  else main.append(h('p', { class: 'hint' }, `These will be saved as ${groups.length + session.files.length} separate documents. You can review each one after it’s read.`));
}

function detailsForm() {
  const d = session.details;
  const set = (k) => (e) => { d[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; if (k === 'needsAction') render(); };
  return h('details', { class: 'card details', open: Object.values(d).some(Boolean) },
    h('summary', {}, 'Add details now (optional)'),
    h('p', { class: 'hint' }, 'Title, sender, type and tags are suggested after your archive reads the text.'),
    field('Title', h('input', { value: d.title || '', placeholder: 'Leave blank for a suggestion', oninput: set('title') })),
    field('Note', h('textarea', { rows: 2, value: d.note || '', oninput: set('note') })),
    h('div', { class: 'toggles' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!d.important, onchange: set('important') }), ' Important'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!d.needsAction, onchange: set('needsAction') }), ' Needs action')),
    d.needsAction && h('div', { class: 'two' },
      field('What', actionSelect(d.actionKind, set('actionKind'))),
      field('By', h('input', { type: 'date', value: d.dueDate || '', oninput: set('dueDate') }))));
}

const ACTIONS = ['Pay', 'Reply', 'Renewal', 'Warranty', 'Tax', 'To do'];
const actionSelect = (v, onchange) => h('select', { onchange }, ACTIONS.map((a) => h('option', { value: a, selected: a === (v || 'Pay') }, a)));
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);

// ---------- page editor (corners, rotate, look, retake) ----------
function openPageEditor(p) {
  const cv = h('canvas', { class: 'editor-canvas' });
  const fit = Math.min(1, (Math.min(innerWidth, 900) - 32) / p.raw.width, (innerHeight * 0.55) / p.raw.height);
  cv.width = Math.round(p.raw.width * fit);
  cv.height = Math.round(p.raw.height * fit);
  let corners = p.corners.map((c) => c.slice());
  const ctx = cv.getContext('2d');
  const draw = () => {
    ctx.drawImage(p.raw, 0, 0, cv.width, cv.height);
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.beginPath(); ctx.rect(0, 0, cv.width, cv.height);
    corners.forEach(([x, y], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, x * fit, y * fit));
    ctx.closePath(); ctx.fill('evenodd');
    ctx.strokeStyle = '#4da3ff'; ctx.lineWidth = 2;
    ctx.beginPath(); corners.forEach(([x, y], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, x * fit, y * fit)); ctx.closePath(); ctx.stroke();
    for (const [x, y] of corners) { ctx.beginPath(); ctx.arc(x * fit, y * fit, 11, 0, 7); ctx.fillStyle = 'rgba(77,163,255,.9)'; ctx.fill(); }
  };
  let drag = -1;
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * (cv.width / r.width) / fit, (e.clientY - r.top) * (cv.height / r.height) / fit]; };
  cv.addEventListener('pointerdown', (e) => {
    const [x, y] = pos(e);
    let best = 1e9;
    corners.forEach(([cx, cy], i) => { const d = Math.hypot(cx - x, cy - y); if (d < best) { best = d; drag = i; } });
    if (best * fit > 44) drag = -1; else cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    if (drag < 0) return;
    const [x, y] = pos(e);
    corners[drag] = [Math.max(0, Math.min(p.raw.width, x)), Math.max(0, Math.min(p.raw.height, y))];
    draw();
  });
  cv.addEventListener('pointerup', () => { drag = -1; });
  draw();

  let mode = p.mode;
  const modeSeg = h('div', { class: 'seg' }, [['document', 'Clean scan'], ['color', 'Colour'], ['original', 'Original']].map(([v, l]) =>
    h('button', { class: mode === v ? 'on' : '', onclick: (e) => { mode = v; [...modeSeg.children].forEach((b) => b.classList.toggle('on', b === e.target)); } }, l)));

  const apply = async () => {
    p.corners = corners; p.mode = mode; p.ack = true;
    p.found = true; p.cutOff = false;
    reprocess(p);
    await persistPage(p);
    closeSheet(); render();
  };
  openSheet('Adjust page', [
    h('p', { class: 'hint' }, 'Drag the corners to the edges of the paper.'),
    cv,
    h('div', { class: 'row-actions wrap' },
      h('button', { class: 'btn small', onclick: () => { corners = img.detectPage(p.raw).corners; draw(); } }, 'Auto-detect'),
      h('button', { class: 'btn small', onclick: () => { corners = img.fullFrame(p.raw); draw(); } }, 'Whole photo'),
      h('button', { class: 'btn small', onclick: () => { camInput.dataset.replace = p.id; scan(); } }, 'Retake'),
      h('button', { class: 'btn small danger', onclick: async () => { await removeFromSession(p.id); closeSheet(); render(); } }, 'Remove page')),
    field('Look', modeSeg),
    pageWarnings(p).length ? h('p', { class: 'hint' }, 'Flagged: ' + pageWarnings(p).join(', ') + '. Applying your changes marks this page as checked.') : null,
  ], [h('button', { class: 'btn primary big grow', onclick: apply }, 'Apply')]);
}

// ---------- review / edit a document in the archive ----------
async function openEditor(docId, localId) {
  const sheet = openSheet('Loading…', [h('div', { class: 'muted' }, 'Fetching details from your archive…')]);
  let doc, sug, corrs, types, allTags, fields;
  try {
    [doc, sug, corrs, types, allTags, fields] = await Promise.all([pl.doc(docId), pl.suggestions(docId), pl.correspondents(), pl.documentTypes(), pl.tags(), pl.customFields()]);
  } catch (e) {
    sheet.setBody([h('p', { class: 'err' }, pl.isOffline(e) ? 'Your archive isn’t reachable right now. Try again when you’re back online.' : e.message)]);
    return;
  }
  const inboxIds = new Set(allTags.filter((t) => t.is_inbox_tag).map((t) => t.id));
  const fieldId = (key) => fields.find((f) => f.name === pl.FIELDS[key][0])?.id;
  const cf = (key) => doc.custom_fields?.find((c) => c.field === fieldId(key))?.value ?? '';
  const text = doc.content || '';

  // Suggestions: what Paperless matched/learned, plus how you filed this sender before.
  const corrId = doc.correspondent ?? sug.correspondents?.[0] ?? null;
  const habits = await pl.filingHabits(corrId).catch(() => null);
  const due = findDueDate(text), amount = findAmount(text);
  const firstTime = !doc.correspondent && !doc.document_type;

  const f = {
    correspondent: corrId,
    document_type: doc.document_type ?? sug.document_types?.[0] ?? habits?.document_type ?? null,
    tags: new Set([...doc.tags, ...(firstTime ? [...(sug.tags || []), ...(habits?.tags || [])] : [])].filter((t) => !inboxIds.has(t))),
    created: doc.created_date || String(doc.created).slice(0, 10),
    amount: cf('amount') || (firstTime && amount ? amount.paperless : ''),
    dueDate: cf('due') || (firstTime && due ? due.value : ''),
    action: cf('action') || '',
    note: '',
  };
  const actionTag = allTags.find((t) => t.name === pl.TAGS.action[0]);
  const importantTag = allTags.find((t) => t.name === pl.TAGS.important[0]);
  f.important = importantTag ? f.tags.has(importantTag.id) : false;
  f.needsAction = (actionTag && f.tags.has(actionTag.id)) || (firstTime && !!due);
  if (f.needsAction && !f.action) f.action = due?.kind || 'Pay';
  if (actionTag) f.tags.delete(actionTag.id);
  if (importantTag) f.tags.delete(importantTag.id);

  const nameOf = (list, id) => list.find((x) => x.id === id)?.name || '';
  const looksAuto = /^(scan-\d|img_|image|document|scan\b|\d{8})/i.test(doc.title) || doc.title === doc.original_file_name?.replace(/\.[^.]+$/, '');
  const suggestTitle = () => styledTitle({ sender: nameOf(corrs, f.correspondent), type: nameOf(types, f.document_type), date: f.created }, settings.titlePattern);
  f.title = looksAuto ? (suggestTitle() || doc.title) : doc.title;
  let titleTouched = !looksAuto;

  const title = h('input', { value: f.title, oninput: (e) => { f.title = e.target.value; titleTouched = true; } });
  const retitle = () => { if (!titleTouched) { f.title = suggestTitle() || f.title; title.value = f.title; } };

  const pickRow = (list, key, suggested, onNew) => {
    const sel = h('select', { onchange: async (e) => {
      if (e.target.value === '__new') {
        const name = prompt('Name');
        if (!name) { e.target.value = f[key] ?? ''; return; }
        const made = await onNew(name.trim());
        list.push(made); f[key] = made.id;
        sel.append(h('option', { value: made.id, selected: true }, made.name));
      } else f[key] = e.target.value ? +e.target.value : null;
      if (key === 'correspondent') applyHabits();
      retitle();
    } },
    h('option', { value: '' }, '—'),
    list.slice().sort((a, b) => a.name.localeCompare(b.name)).map((x) => h('option', { value: x.id, selected: x.id === f[key] }, x.name)),
    h('option', { value: '__new' }, '+ New…'));
    const chips = (suggested || []).filter((id) => id !== f[key]).slice(0, 3).map((id) =>
      h('button', { class: 'chip sug', onclick: () => { f[key] = id; sel.value = id; if (key === 'correspondent') applyHabits(); retitle(); } }, nameOf(list, id)));
    return [sel, chips.length ? h('div', { class: 'chips' }, h('span', { class: 'muted small' }, 'Suggested:'), chips) : null];
  };

  const tagBox = h('div', { class: 'chips' });
  const drawTags = () => {
    const suggested = new Set([...(sug.tags || []), ...(habits?.tags || [])]);
    const shown = allTags.filter((t) => !inboxIds.has(t.id) && t.name !== pl.TAGS.action[0] && t.name !== pl.TAGS.important[0])
      .sort((a, b) => (f.tags.has(b.id) - f.tags.has(a.id)) || (suggested.has(b.id) - suggested.has(a.id)) || (b.document_count || 0) - (a.document_count || 0));
    tagBox.replaceChildren(...shown.slice(0, 18).map((t) => h('button', { class: 'chip' + (f.tags.has(t.id) ? ' on' : suggested.has(t.id) ? ' sug' : ''),
      'aria-pressed': f.tags.has(t.id), onclick: () => { f.tags.has(t.id) ? f.tags.delete(t.id) : f.tags.add(t.id); drawTags(); } }, t.name)),
    h('button', { class: 'chip', onclick: async () => {
      const name = prompt('New tag');
      if (!name) return;
      const t = await pl.ensureTag(name.trim());
      if (!allTags.includes(t)) allTags.push(t);
      f.tags.add(t.id); drawTags();
    } }, '+ Tag'));
  };
  drawTags();

  async function applyHabits() {
    const hb = await pl.filingHabits(f.correspondent).catch(() => null);
    if (!hb) return;
    if (hb.document_type && !f.document_type) { f.document_type = hb.document_type; typeRow[0].value = hb.document_type; }
    hb.tags.forEach((t) => f.tags.add(t));
    drawTags(); retitle();
  }

  const corrRow = pickRow(corrs, 'correspondent', sug.correspondents, pl.ensureCorrespondent);
  const typeRow = pickRow(types, 'document_type', [...new Set([...(sug.document_types || []), habits?.document_type].filter(Boolean))], pl.ensureDocumentType);
  const dateChips = (sug.dates || []).filter((d) => d !== f.created).slice(0, 3);
  const created = h('input', { type: 'date', value: f.created, oninput: (e) => { f.created = e.target.value; retitle(); } });

  const actionBox = h('div');
  const drawAction = () => actionBox.replaceChildren(f.needsAction ? h('div', { class: 'two' },
    field('What', actionSelect(f.action, (e) => { f.action = e.target.value; })),
    field('By', h('input', { type: 'date', value: f.dueDate, oninput: (e) => { f.dueDate = e.target.value; } }))) : '');
  drawAction();

  const preview = h('img', { class: 'preview', alt: 'Document preview' });
  pl.thumbUrl(docId).then((u) => { preview.src = u; }).catch(() => {});
  const hints = [];
  if (amount && firstTime) hints.push(`Amount found: ${amount.currency || ''} ${amount.value}`);
  if (due && firstTime) hints.push(`Date to act by found: ${fmtDate(due.value)}`);
  if (habits && corrId) hints.push(`Filed like your last ${habits.sample} from ${nameOf(corrs, corrId)}`);

  const save = async () => {
    const tagIds = new Set(f.tags);
    const ensureTag = async ([name, color]) => (await pl.ensureTag(name, color)).id;
    if (f.important) tagIds.add(await ensureTag(pl.TAGS.important));
    if (f.needsAction) tagIds.add(await ensureTag(pl.TAGS.action));
    const custom = (doc.custom_fields || []).filter((c) => ![fieldId('due'), fieldId('amount'), fieldId('action')].includes(c.field));
    if (f.needsAction && f.dueDate) custom.push({ field: (await pl.ensureField(...pl.FIELDS.due)).id, value: f.dueDate });
    if (f.needsAction && f.action) custom.push({ field: (await pl.ensureField(...pl.FIELDS.action)).id, value: f.action });
    if (f.amount) custom.push({ field: (await pl.ensureField(...pl.FIELDS.amount)).id, value: normaliseMoney(f.amount) });
    await pl.patchDoc(docId, {
      title: f.title.trim() || doc.title, correspondent: f.correspondent, document_type: f.document_type,
      created: f.created, tags: [...tagIds], custom_fields: custom,
    });
    if (f.note.trim()) await pl.addNote(docId, f.note.trim());
    const rec = localId ? await store.get('saved', localId) : (await queue.savedHistory()).find((r) => r.docId === docId);
    if (rec) await store.put('saved', { ...rec, reviewed: true, title: f.title });
  };

  sheet.setTitle(doc.title);
  sheet.setBody([
    h('div', { class: 'review-top' }, preview, h('div', { class: 'grow' },
      field('Title', title),
      h('div', { class: 'two' }, field('Date', created), field('Amount', h('input', { value: f.amount, placeholder: 'e.g. 42.50', inputmode: 'decimal', oninput: (e) => { f.amount = e.target.value; } }))),
      dateChips.length ? h('div', { class: 'chips' }, h('span', { class: 'muted small' }, 'Dates found:'), dateChips.map((d) => h('button', { class: 'chip sug', onclick: () => { f.created = d; created.value = d; retitle(); } }, fmtDate(d)))) : null)),
    hints.length ? h('ul', { class: 'found' }, hints.map((x) => h('li', {}, x))) : null,
    field('Sender', corrRow),
    field('Type', typeRow),
    h('div', { class: 'field' }, h('span', {}, 'Tags'), tagBox),
    h('div', { class: 'toggles' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.important, onchange: (e) => { f.important = e.target.checked; } }), ' Important'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.needsAction, onchange: (e) => { f.needsAction = e.target.checked; drawAction(); } }), ' Needs action')),
    actionBox,
    field('Add a note', h('textarea', { rows: 2, oninput: (e) => { f.note = e.target.value; } })),
    pl.docLink(docId) ? h('a', { class: 'small', href: pl.docLink(docId), target: '_blank', rel: 'noopener' }, 'Open in Paperless ↗') : null,
  ]);
  sheet.setActions([
    h('button', { class: 'btn primary big grow', onclick: async (e) => {
      e.target.disabled = true;
      try { await save(); closeSheet(); toast('Filed ✓'); render(); }
      catch (err) { e.target.disabled = false; toast('Could not update: ' + err.message, { error: true }); }
    } }, 'Looks right — file it'),
  ]);
}

function normaliseMoney(v) {
  const m = String(v).trim().match(/^([A-Z]{3})?\s*(-?\d+(?:[.,]\d{1,2})?)$/i);
  if (!m) return String(v);
  return `${m[1] ? m[1].toUpperCase() : ''}${(+m[2].replace(',', '.')).toFixed(2)}`;
}

// ---------- find ----------
function renderFind(main) {
  const results = h('div', { class: 'list' });
  const input = h('input', { type: 'search', class: 'search', placeholder: 'Search any word in your documents', value: findQuery, enterkeyhint: 'search',
    oninput: debounce((e) => { findQuery = e.target.value; run(); }, 300) });
  main.append(h('h1', {}, 'Find'), input, results);
  async function run() {
    results.replaceChildren(h('div', { class: 'muted small' }, 'Searching…'));
    try {
      const r = findQuery.trim() ? await pl.search(findQuery.trim()) : await pl.recent(25);
      results.replaceChildren(...(r.results.length ? r.results.map((d) =>
        docRow(d.id, d.title, [fmtDate(String(d.created).slice(0, 10)), stripTags(d.__search_hit__?.highlights || '')].filter(Boolean).join(' · '), () => openEditor(d.id), 'Edit'))
        : [h('div', { class: 'empty' }, 'No matches.')]));
    } catch (e) {
      results.replaceChildren(h('div', { class: 'empty' }, pl.isOffline(e) ? 'Your archive isn’t reachable right now.' : e.message));
    }
  }
  run();
  setTimeout(() => input.focus(), 50);
}

const stripTags = (s) => { const t = document.createElement('div'); t.innerHTML = s; return t.textContent.trim().slice(0, 120); };
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------- settings ----------
function openSettings(firstRun = false) {
  const token = h('input', { type: 'password', value: pl.getToken(), autocomplete: 'off', placeholder: 'Paste your Paperless API token' });
  const status = h('p', { class: 'small muted' });
  const pattern = h('input', { value: settings.titlePattern });
  const remind = h('input', { type: 'number', min: 0, max: 60, value: settings.remindDays });
  const mode = h('select', {}, [['document', 'Clean scan (black & white)'], ['color', 'Colour'], ['original', 'Original photo']].map(([v, l]) => h('option', { value: v, selected: settings.mode === v }, l)));
  const test = async () => {
    pl.setToken(token.value);
    status.textContent = 'Checking…';
    try { const r = await pl.api('documents/?page_size=1'); status.textContent = `Connected ✓ — ${r.count} documents in your archive.`; return true; }
    catch (e) { status.textContent = e.status === 401 || e.status === 403 ? 'That token was rejected.' : 'Could not reach your archive: ' + e.message; return false; }
  };
  openSheet(firstRun ? 'Connect your archive' : 'Settings', [
    firstRun && h('p', {}, 'In Paperless, open your profile (top right) → “API Auth Token”, copy it, and paste it here. It’s stored only on this device.'),
    field('Paperless API token', token),
    h('button', { class: 'btn small', onclick: test }, 'Test connection'), status,
    field('Title style', pattern),
    h('p', { class: 'hint' }, 'Use {sender}, {type}, {month} (2026-11) or {date} (2026-11-04).'),
    field('Default look for camera pages', mode),
    field('Remind me this many days before something is due', remind),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: window.Notification?.permission === 'granted', onchange: async (e) => {
      if (e.target.checked) e.target.checked = (await Notification.requestPermission()) === 'granted';
    } }), ' Show a notification for due items when I open the app'),
  ], [h('button', { class: 'btn primary big grow', onclick: async () => {
    settings.titlePattern = pattern.value || settings.titlePattern;
    settings.mode = mode.value;
    settings.remindDays = +remind.value || 0;
    saveSettings();
    if (await test()) { closeSheet(); render(); queue.kick(); }
  } }, 'Save')]);
}

// ---------- sheet / dialogs / toasts ----------
let sheetEl = null;
function openSheet(title, body, actions = []) {
  closeSheet();
  const t = h('h2', {}, title), b = h('div', { class: 'sheet-body' }, body), a = h('div', { class: 'sheet-actions' }, actions);
  sheetEl = h('div', { class: 'sheet-wrap', onclick: (e) => { if (e.target === sheetEl) closeSheet(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'sheet-head' }, t, h('button', { class: 'icon', 'aria-label': 'Close', onclick: closeSheet }, '✕')), b, a));
  document.body.append(sheetEl);
  document.body.classList.add('locked');
  return {
    setTitle: (x) => { t.textContent = x; },
    setBody: (nodes) => b.replaceChildren(...nodes.filter(Boolean)),
    setActions: (nodes) => a.replaceChildren(...nodes),
  };
}
function closeSheet() { sheetEl?.remove(); sheetEl = null; document.body.classList.remove('locked'); }

function confirmDialog(title, text, yes = 'OK', no = 'Cancel') {
  return new Promise((resolve) => {
    const done = (v) => { d.remove(); resolve(v); };
    const d = h('div', { class: 'sheet-wrap center' }, h('div', { class: 'dialog', role: 'alertdialog' },
      h('h2', {}, title), h('p', {}, text),
      h('div', { class: 'row-actions end' }, h('button', { class: 'btn ghost', onclick: () => done(false) }, no), h('button', { class: 'btn primary', onclick: () => done(true) }, yes))));
    document.body.append(d);
    d.querySelector('.btn.primary').focus();
  });
}

function toast(text, { sticky = false, error = false } = {}) {
  const t = h('div', { class: 'toast' + (error ? ' error' : ''), role: 'status' }, text);
  $('#toasts').append(t);
  if (!sticky) setTimeout(() => t.remove(), error ? 7000 : 3500);
  return t;
}

// ---------- reminders ----------
async function remindIfDue() {
  try {
    const soon = (await dueItems()).filter((i) => i.due && daysUntil(i.due) <= settings.remindDays);
    const badge = $('#due-badge');
    badge.textContent = soon.length || '';
    badge.hidden = !soon.length;
    const key = 'pc.notified.' + today();
    if (soon.length && 'Notification' in window && Notification.permission === 'granted' && !localStorage.getItem(key)) {
      localStorage.setItem(key, '1');
      new Notification('Documents need attention', { body: soon.slice(0, 3).map((i) => `${i.doc.title} — ${i.due}`).join('\n'), tag: 'pc-due' });
    }
  } catch { /* offline */ }
}

// ---------- boot ----------
async function consumeShared() {
  const shared = await store.all('shared');
  if (!shared.length) return;
  for (const s of shared) await store.del('shared', s.id);
  await addFiles(shared.map((s) => s.file));
}

async function boot() {
  document.body.append(camInput, fileInput);
  $('#settings-btn').onclick = () => openSettings();
  document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => { view = t.dataset.view; render(); }; });
  // Drop files anywhere on desktop.
  addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
  // Paste a screenshot or file.
  addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) addFiles(f); });

  if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
  await pl.loadConfig();
  await restoreSession().catch(() => {});

  const updateOnline = () => $('#offline').hidden = navigator.onLine;
  addEventListener('online', updateOnline); addEventListener('offline', updateOnline); updateOnline();

  queue.onChange((evt) => {
    if (evt.type === 'saved') {
      toast(`Saved ✓ “${evt.doc.title}” is in your archive and searchable. Safe to toss the paper.`);
      queue.pruneHistory();
    }
    if (view === 'home' && homeSections) {
      renderOutbox(homeSections.outbox);
      if (evt.type === 'saved') { renderReview(homeSections.review); renderRecent(homeSections.recent); }
    }
    updateOutboxBadge();
  });

  if (session.pages.length || session.files.length) view = 'session';
  render();
  updateOutboxBadge();
  if (!pl.getToken()) openSettings(true);
  else { queue.kick(); remindIfDue(); }
  if (new URLSearchParams(location.search).has('shared')) { history.replaceState(null, '', '/'); consumeShared(); }
}

async function updateOutboxBadge() {
  const n = (await queue.items()).length;
  const b = $('#outbox-badge');
  b.textContent = n ? `${n} in outbox` : '';
  b.hidden = !n;
}

boot();
