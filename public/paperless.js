// Paperless-ngx REST client. Talks only to this app's own server, which forwards to your archive.

const TOKEN_KEY = 'pc.token';

export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
export const setToken = (t) => { try { localStorage.setItem(TOKEN_KEY, t.trim()); } catch { /* private mode */ } };

export class ApiError extends Error {
  constructor(status, detail) { super(detail || `HTTP ${status}`); this.status = status; }
}

export async function api(path, { method = 'GET', body, form, raw, signal } = {}) {
  // Paperless-ngx 3.x accepts API versions 9 and 10 only.
  const headers = { Accept: 'application/json; version=10', Authorization: `Token ${getToken()}` };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch('/api/' + path.replace(/^\//, ''), { method, headers, body: payload, signal, cache: 'no-store' });
  } catch (e) {
    throw new ApiError(0, 'Offline or server unreachable');
  }
  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); detail = j.detail || JSON.stringify(j); } catch { /* not json */ }
    throw new ApiError(res.status, detail || res.statusText);
  }
  if (raw) return res;
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export const isOffline = (e) => e instanceof ApiError && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504);

// ---- Lookups (cached for the session) ----
const cache = {};
async function listAll(kind) {
  if (cache[kind]) return cache[kind];
  const out = [];
  let url = `${kind}/?page_size=1000`;
  while (url) {
    const page = await api(url);
    out.push(...page.results);
    url = page.next ? page.next.replace(/^.*?\/api\//, '') : null;
  }
  return (cache[kind] = out);
}
export const correspondents = () => listAll('correspondents');
export const documentTypes = () => listAll('document_types');
export const tags = () => listAll('tags');
export const invalidate = (kind) => { delete cache[kind]; };

async function ensure(kind, name, extra) {
  const items = await listAll(kind);
  const hit = items.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (hit) return hit;
  const made = await api(`${kind}/`, { method: 'POST', body: { name, ...extra } });
  items.push(made);
  return made;
}
export const ensureTag = (name, color = '#6b7c93') => ensure('tags', name, { color });
export const ensureCorrespondent = (name) => ensure('correspondents', name, { matching_algorithm: 6 });
export const ensureDocumentType = (name) => ensure('document_types', name, { matching_algorithm: 6 });


// ---- Documents ----
export async function upload(file, filename, meta = {}) {
  const form = new FormData();
  form.append('document', file, filename);
  if (meta.title) form.append('title', meta.title);
  if (meta.created) form.append('created', meta.created);
  if (meta.correspondent) form.append('correspondent', meta.correspondent);
  if (meta.document_type) form.append('document_type', meta.document_type);
  for (const t of meta.tags || []) form.append('tags', t);
  return api('documents/post_document/', { method: 'POST', form }); // -> task uuid
}

// Returns { status: PENDING|STARTED|SUCCESS|FAILURE, result, related_document }.
// API v10 reports lowercase statuses and a result_data object; older servers send that shape directly.
export async function task(uuid) {
  const r = await api(`tasks/?task_id=${encodeURIComponent(uuid)}`);
  const t = Array.isArray(r) ? r[0] : r?.results?.[0];
  if (!t || !('result_data' in t)) return t;
  const d = t.result_data || {};
  let status = String(t.status || '').toUpperCase();
  if (status === 'REVOKED') status = 'FAILURE';
  if (d.duplicate_of && !d.document_id) {
    return { status: 'FAILURE', result: `It is a duplicate of document #${d.duplicate_of}`, related_document: null };
  }
  return { status, result: d.error_message || d.reason || (d.document_id ? `New document id ${d.document_id} created` : ''),
    related_document: d.document_id ?? t.related_document_ids?.[0] ?? null };
}

export const doc = (id) => api(`documents/${id}/`);
export const suggestions = (id) => api(`documents/${id}/suggestions/`).catch(() => ({}));
export const patchDoc = (id, body) => api(`documents/${id}/`, { method: 'PATCH', body });
export const addNote = (id, note) => api(`documents/${id}/notes/`, { method: 'POST', body: { note } });

export async function findByChecksum(md5) {
  const r = await api(`documents/?checksum__iexact=${md5}&page_size=1&fields=id,title`);
  const hit = r.results?.[0];
  if (!hit) return null;
  // Confirm against the stored checksum, in case this Paperless version ignores the filter.
  const m = await api(`documents/${hit.id}/metadata/`).catch(() => null);
  return m?.original_checksum?.toLowerCase() === md5 ? hit : null;
}

export function search(q, extra = '') {
  return api(`documents/?query=${encodeURIComponent(q)}&page_size=25&truncate_content=true${extra}`);
}

export const recent = (n = 20) => api(`documents/?ordering=-added&page_size=${n}&truncate_content=true`);

export async function byTag(tagId, n = 100) {
  return api(`documents/?tags__id__all=${tagId}&page_size=${n}&truncate_content=true`);
}

/** How you've filed earlier documents from this correspondent: most common type and tags. */
export async function filingHabits(correspondentId) {
  if (!correspondentId) return null;
  const r = await api(`documents/?correspondent__id=${correspondentId}&ordering=-added&page_size=15&truncate_content=true`);
  const docs = r.results || [];
  if (!docs.length) return null;
  const count = (arr) => arr.reduce((m, k) => (k == null ? m : m.set(k, (m.get(k) || 0) + 1)), new Map());
  const types = count(docs.map((d) => d.document_type));
  const tagCounts = count(docs.flatMap((d) => d.tags));
  const topType = [...types].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // Tags you used on at least half of this sender's documents.
  const usualTags = [...tagCounts].filter(([, c]) => c >= Math.max(2, docs.length / 2)).map(([t]) => t);
  return { document_type: topType, tags: usualTags, sample: docs.length, lastTitle: docs[0].title };
}

/** The document file as an ArrayBuffer. original: the file as uploaded; otherwise Paperless's archived PDF. */
export async function file(id, { original = false } = {}) {
  const res = await api(`documents/${id}/${original ? 'download/?original=true' : 'preview/'}`, { raw: true });
  return { data: await res.arrayBuffer(), type: res.headers.get('content-type') || '' };
}

export async function thumbUrl(id) {
  const res = await api(`documents/${id}/thumb/`, { raw: true });
  return URL.createObjectURL(await res.blob());
}

let webBase = '';
export async function loadConfig() {
  try { webBase = (await (await fetch('/app-config.json', { cache: 'no-store' })).json()).paperlessWebUrl || ''; } catch { /* offline */ }
}
export const docLink = (id) => (webBase ? `${webBase}/documents/${id}/details` : null);
