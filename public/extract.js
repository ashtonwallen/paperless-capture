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

const DUE_WORDS = /(due|pay(?:ment)?\s+by|payable\s+by|deadline|expir\w*|valid\s+until|renew\w*|f[äa]llig|zahlbar\s+bis|[ée]ch[ée]ance)/gi;

export function findDueDate(text) {
  const dates = findDates(text);
  let best = null;
  for (const m of text.matchAll(DUE_WORDS)) {
    const near = dates.find((d) => d.idx >= m.index && d.idx - m.index < 80);
    if (near) { best = { value: near.value, kind: /expir|valid|renew/i.test(m[0]) ? 'Renewal' : 'Pay' }; break; }
  }
  return best;
}

function parseNumber(s) {
  s = s.replace(/\s/g, '');
  // 1.234,56 or 1,234.56 or 1234,56
  if (/,\d{2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

const CUR = { '€': 'EUR', '$': 'USD', '£': 'GBP', EUR: 'EUR', USD: 'USD', GBP: 'GBP', CHF: 'CHF' };
const TOTAL_WORDS = /(amount\s+due|total\s+due|balance\s+due|total|amount|summe|gesamt|betrag|montant|to\s+pay)/i;

/** The most likely "amount to pay": a currency amount near a total-ish word, else the largest. */
export function findAmount(text) {
  const re = /(€|\$|£|EUR|USD|GBP|CHF)\s?(\d{1,3}(?:[.,\s]\d{3})*(?:[.,]\d{2})|\d+(?:[.,]\d{2}))|(\d{1,3}(?:[.,\s]\d{3})*(?:[.,]\d{2})|\d+(?:[.,]\d{2}))\s?(€|EUR|USD|GBP|CHF)/g;
  const found = [];
  for (const m of text.matchAll(re)) {
    const cur = CUR[m[1] || m[4]];
    const val = parseNumber(m[2] || m[3]);
    if (val == null || val <= 0 || val > 1e7) continue;
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    found.push({ cur, val, total: TOTAL_WORDS.test(before) });
  }
  if (!found.length) return null;
  const totals = found.filter((f) => f.total);
  const pick = (totals.length ? totals : found).reduce((a, b) => (b.val > a.val ? b : a));
  return { currency: pick.cur, value: pick.val.toFixed(2), paperless: `${pick.cur}${pick.val.toFixed(2)}` };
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
