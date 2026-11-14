// Minimal PDF writer: one JPEG per page, no dependencies. Paperless OCRs the result.

const enc = new TextEncoder();

/** pages: [{ jpeg: Uint8Array, width, height }] -> Blob (application/pdf) */
export function buildPdf(pages, title = '') {
  const parts = [];
  const offsets = [];
  let pos = 0;
  const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); pos += b.length; };
  const obj = (n, body) => { offsets[n] = pos; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const pageIds = pages.map((_, i) => 4 + i * 3);
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map((n) => `${n} 0 R`).join(' ')}] >>`));
  obj(3, () => push(`<< /Producer (Paperless Capture) /Title (${pdfString(title)}) >>`));

  pages.forEach((p, i) => {
    const pageId = pageIds[i], contentId = pageId + 1, imgId = pageId + 2;
    // Size pages so the long side matches A4 (842pt); keeps aspect ratio.
    const scale = 842 / Math.max(p.width, p.height);
    const pw = +(p.width * scale).toFixed(2), ph = +(p.height * scale).toFixed(2);
    obj(pageId, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] ` +
      `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`));
    const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    obj(contentId, () => { push(`<< /Length ${content.length} >>\nstream\n`); push(content); push('\nendstream'); });
    obj(imgId, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
      push(p.jpeg);
      push('\nendstream');
    });
  });

  const count = 4 + pages.length * 3;
  const xref = pos;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(String(offsets[n]).padStart(10, '0') + ' 00000 n \n');
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

function pdfString(s) {
  return String(s).replace(/[^\x20-\x7E]/g, '').replace(/([()\\])/g, '\\$1');
}
