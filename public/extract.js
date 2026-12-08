// Pull key facts out of the OCR text Paperless produced: amounts, dates, due dates.
// Pure text parsing, on-device.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const iso = (y, m, d) => {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/** Dates in the text with their character position. dayFirst follows the browser locale. */
export function findDates(text) {
  const dayFirst = !/^en-US/i.test(navigator.language || '');
  const out = [];
  const add = (idx, v) => v && out.push({ idx, value: v });
  for (const m of text.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) add(m.index, iso(+m[1], +m[2], +m[3]));
  for (const m of text.matchAll(/\b(\d{1,2})[./](\d{1,2})[./](\d{2,4})\b/g)) {
    const a = +m[1], b = +m[2];
    const [d, mo] = dayFirst ? (b > 12 ? [b, a] : [a, b]) : (a > 12 ? [a, b] : [b, a]);
    add(m.index, iso(+m[3], mo, d));
  }
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\.?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g)) {
    const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    if (mo) add(m.index, iso(+m[3], mo, +m[1]));
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g)) {
    const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
    if (mo) add(m.index, iso(+m[3], mo, +m[2]));
  }
  return out.sort((a, b) => a.idx - b.idx);
}

/** Title in the house style: "<Sender> <Type> <YYYY-MM>", skipping parts we don't know. */
export function styledTitle({ sender, type, date }, pattern = '{sender} {type} {month}') {
  const month = date ? date.slice(0, 7) : '';
  return pattern
    .replace('{sender}', sender || '')
    .replace('{type}', type || '')
    .replace('{month}', month)
    .replace('{date}', date || '')
    .replace(/\s+/g, ' ')
    .trim();
}
