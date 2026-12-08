// A tiny fake Paperless-ngx for trying the app without a real archive.
//   node dev/mock-paperless.js         (listens on :8999, token "test-token")
// POST /__down and /__up simulate the archive going offline.
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

const TOKEN = 'test-token';
let down = false;
let nextId = 4;
const tasks = new Map();
const lists = {
  correspondents: [{ id: 1, name: 'City Power', document_count: 3 }, { id: 2, name: 'Dr. Patel', document_count: 1 }],
  document_types: [{ id: 1, name: 'Bill', document_count: 3 }, { id: 2, name: 'Letter', document_count: 1 }],
  tags: [{ id: 1, name: 'Inbox', is_inbox_tag: true, document_count: 0 }, { id: 2, name: 'Utilities', document_count: 3 },
    { id: 3, name: 'Medical', document_count: 1 }, { id: 4, name: 'Home', document_count: 2 }],
  custom_fields: [],
};
const docs = [
  { id: 1, title: 'City Power Bill 2026-08', correspondent: 1, document_type: 1, tags: [2, 4], created: '2026-08-03', added: '2026-08-05T10:00:00Z', content: 'City Power ... Total due EUR 81.20', checksum: 'a', custom_fields: [] },
  { id: 2, title: 'City Power Bill 2026-09', correspondent: 1, document_type: 1, tags: [2, 4], created: '2026-09-03', added: '2026-09-04T10:00:00Z', content: 'City Power', checksum: 'b', custom_fields: [] },
  { id: 3, title: 'Dr. Patel Letter 2026-10', correspondent: 2, document_type: 2, tags: [3], created: '2026-10-11', added: '2026-10-12T10:00:00Z', content: 'Appointment', checksum: 'c', custom_fields: [] },
];

const SAMPLE_PDF = (() => {
  const NL = '\n';
  const text = 'BT /F1 24 Tf 72 700 Td (Sample document) Tj ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>${NL}stream${NL}${text}${NL}endstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4' + NL; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj${NL}${o}${NL}endobj${NL}`; });
  const x = out.length;
  out += `xref${NL}0 ${objs.length + 1}${NL}0000000000 65535 f ${NL}` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n ' + NL).join('');
  return out + `trailer${NL}<< /Size ${objs.length + 1} /Root 1 0 R >>${NL}startxref${NL}${x}${NL}%%EOF${NL}`;
})();

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const page = (results) => ({ count: results.length, next: null, previous: null, results });
const readBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
const view = (d) => ({ ...d, created_date: d.created, original_file_name: d.original_file_name || 'x.pdf', notes: d.notes || [] });

function multipart(buf, type) {
  const boundary = '--' + type.match(/boundary=(.+)$/)[1];
  const parts = {}; const files = {};
  let start = buf.indexOf(boundary) + boundary.length + 2;
  while (start > boundary.length) {
    const end = buf.indexOf(boundary, start);
    if (end < 0) break;
    const part = buf.subarray(start, end - 2);
    const sep = part.indexOf('\r\n\r\n');
    const head = part.subarray(0, sep).toString();
    const body = part.subarray(sep + 4);
    const name = head.match(/name="([^"]+)"/)[1];
    if (/filename="/.test(head)) files[name] = { filename: head.match(/filename="([^"]*)"/)[1], data: body };
    else (parts[name] ||= []).push(body.toString());
    start = end + boundary.length + 2;
    if (buf.subarray(end + boundary.length, end + boundary.length + 2).toString() === '--') break;
  }
  return { parts, files };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (p === '/__down') { down = true; return json(res, 200, { down }); }
  if (p === '/__up') { down = false; return json(res, 200, { down }); }
  if (down) { req.socket.destroy(); return; }
  if (req.headers.authorization !== `Token ${TOKEN}`) return json(res, 401, { detail: 'Invalid token.' });
  const q = url.searchParams;
  let m;

  if (p === '/api/documents/' && req.method === 'GET') {
    let r = docs.slice();
    if (q.get('query')) r = r.filter((d) => (d.title + ' ' + d.content).toLowerCase().includes(q.get('query').toLowerCase()));
    if (q.get('tags__id__all')) r = r.filter((d) => d.tags.includes(+q.get('tags__id__all')));
    if (q.get('correspondent__id')) r = r.filter((d) => d.correspondent === +q.get('correspondent__id'));
    if (q.get('checksum__iexact')) r = r.filter((d) => d.checksum === q.get('checksum__iexact'));
    if (q.get('ordering') === '-added') r.sort((a, b) => b.added.localeCompare(a.added));
    return json(res, 200, page(r.slice(0, +q.get('page_size') || 25).map(view)));
  }
  if ((m = p.match(/^\/api\/documents\/(\d+)\/(suggestions|thumb|metadata|notes|download|preview)?\/?$/))) {
    const d = docs.find((x) => x.id === +m[1]);
    if (!d) return json(res, 404, { detail: 'Not found.' });
    if (m[2] === 'suggestions') return json(res, 200, { correspondents: [1], document_types: [1], tags: [2], storage_paths: [], dates: ['2026-10-28', '2026-11-20'] });
    if (m[2] === 'metadata') return json(res, 200, { original_checksum: d.checksum });
    if (m[2] === 'notes') { const b = JSON.parse(await readBody(req)); (d.notes ||= []).push({ note: b.note }); return json(res, 200, d.notes); }
    if (m[2] === 'thumb') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="60" height="80"><rect width="60" height="80" fill="#fff"/><text x="8" y="20" font-size="10">#${d.id}</text><rect x="8" y="30" width="44" height="3" fill="#999"/><rect x="8" y="38" width="36" height="3" fill="#999"/></svg>`);
    }
    if (m[2] === 'download' || m[2] === 'preview') {
      // Uploaded files are served back as-is; the sample documents get a one-page PDF.
      const data = d.file || Buffer.from(SAMPLE_PDF, 'latin1');
      res.writeHead(200, { 'content-type': d.fileType || 'application/pdf' });
      return res.end(data);
    }
    if (req.method === 'PATCH') { Object.assign(d, JSON.parse(await readBody(req))); return json(res, 200, view(d)); }
    return json(res, 200, view(d));
  }
  if (p === '/api/documents/post_document/' && req.method === 'POST') {
    const { parts, files } = multipart(await readBody(req), req.headers['content-type']);
    const sum = crypto.createHash('md5').update(files.document.data).digest('hex');
    const uuid = crypto.randomUUID();
    const dup = docs.find((d) => d.checksum === sum);
    tasks.set(uuid, { at: Date.now(), dup, create: () => {
      const id = nextId++;
      docs.push({ id, title: parts.title?.[0] || files.document.filename.replace(/\.[^.]+$/, ''), correspondent: null, document_type: null,
        tags: [1, ...(parts.tags || []).map(Number)], created: '2026-11-04', added: new Date().toISOString(), checksum: sum, custom_fields: [],
        original_file_name: files.document.filename, file: files.document.data,
        fileType: /\.pdf$/i.test(files.document.filename) ? 'application/pdf' : /\.png$/i.test(files.document.filename) ? 'image/png' : 'image/jpeg',
        content: 'CITY POWER\nInvoice date 28.10.2026\nAmount due: EUR 94.37\nPlease pay by 20 November 2026.' });
      return id;
    } });
    return json(res, 200, uuid);
  }
  if (p === '/api/tasks/') {
    // API v10 shape (Paperless-ngx 3.x): paginated, lowercase status, result_data.
    const t = tasks.get(q.get('task_id'));
    const one = (r) => json(res, 200, page([{ task_id: q.get('task_id'), task_type: 'consume_file', related_document_ids: [], ...r }]));
    if (!t) return json(res, 200, page([]));
    if (Date.now() - t.at < 3000) return one({ status: 'started', result_data: null });
    if (t.dup) return one({ status: 'failure', result_data: { duplicate_of: t.dup.id, reason: 'Duplicate' }, related_document_ids: [t.dup.id] });
    t.docId ??= t.create();
    return one({ status: 'success', result_data: { document_id: t.docId }, related_document_ids: [t.docId] });
  }
  if ((m = p.match(/^\/api\/(correspondents|document_types|tags|custom_fields)\/$/))) {
    if (req.method === 'POST') {
      const b = JSON.parse(await readBody(req));
      const item = { id: 100 + lists[m[1]].length, document_count: 0, ...b };
      lists[m[1]].push(item);
      return json(res, 201, item);
    }
    return json(res, 200, page(lists[m[1]]));
  }
  json(res, 404, { detail: 'Not found.' });
}).listen(8999, () => console.log('Mock Paperless on http://localhost:8999 (token: test-token)'));
