// Page imaging: find the sheet in a photo, flatten it, clean it up, and judge quality.
// Everything runs on-device. No network.

const MAX_OUT = 2400;      // long side of a processed page, px (~200 dpi for A4)

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export async function loadImage(blob) {
  // createImageBitmap honours EXIF orientation with this option.
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  // Cap very large photos; 3200px is plenty for a ~280 dpi A4 page and keeps phones responsive.
  const k = Math.min(1, 3200 / Math.max(bmp.width, bmp.height));
  const c = canvas(bmp.width * k, bmp.height * k);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

function scaled(src, longSide) {
  const s = Math.min(1, longSide / Math.max(src.width, src.height));
  const c = canvas(src.width * s, src.height * s);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return { c, s, data: ctx.getImageData(0, 0, c.width, c.height) };
}

function luma(img) {
  const { data, width, height } = img;
  const L = new Float32Array(width * height);
  for (let i = 0, j = 0; j < L.length; i += 4, j++) L[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  return L;
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    let acc = 0, n = 0;
    for (let x = -r; x < w; x++) {
      const add = x + r, rem = x - r - 1;
      if (add < w) { acc += src[y * w + add]; n++; }
      if (rem >= 0) { acc -= src[y * w + rem]; n--; }
      if (x >= 0) tmp[y * w + x] = acc / n;
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0, n = 0;
    for (let y = -r; y < h; y++) {
      const add = y + r, rem = y - r - 1;
      if (add < h) { acc += tmp[add * w + x]; n++; }
      if (rem >= 0) { acc -= tmp[rem * w + x]; n--; }
      if (y >= 0) out[y * w + x] = acc / n;
    }
  }
  return out;
}

function otsu(L) {
  const hist = new Uint32Array(256);
  for (const v of L) hist[Math.min(255, v | 0)]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = L.length - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; t = i; }
  }
  return t;
}

// ---------- page detection ----------
// Two kinds of guesses, scored the same way:
//  1. regions: bright, low-colour blobs (paper) at a few thresholds, outlined and fitted to four straight edges;
//  2. lines: the strongest straight edges in the photo (Hough), combined into four-sided shapes.
// Each guess is scored by how much real edge runs along its four sides. The best one wins.

const DETECT_SIDE = 480;

function sobel(L, w, h) {
  const G = new Float32Array(w * h), A = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = L[i - w + 1] + 2 * L[i + 1] + L[i + w + 1] - L[i - w - 1] - 2 * L[i - 1] - L[i + w - 1];
    const gy = L[i + w - 1] + 2 * L[i + w] + L[i + w + 1] - L[i - w - 1] - 2 * L[i - w] - L[i - w + 1];
    G[i] = Math.hypot(gx, gy);
    A[i] = Math.atan2(gy, gx);
  }
  return { G, A };
}

function percentile(arr, q, step = 3) {
  const s = [];
  for (let i = 0; i < arr.length; i += step) s.push(arr[i]);
  s.sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

// Binary opening (erode then dilate) with a square of radius r, via an integral image.
function boxCount(bin, w, h, r) {
  const I = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += bin[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  return (x, y) => {
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(w, x + r + 1), y1 = Math.min(h, y + r + 1);
    return { n: I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0], area: (x1 - x0) * (y1 - y0) };
  };
}
function openBinary(bin, w, h, r) {
  const c1 = boxCount(bin, w, h, r), er = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const { n, area } = c1(x, y); er[y * w + x] = n === area ? 1 : 0; }
  const c2 = boxCount(er, w, h, r), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = c2(x, y).n > 0 ? 1 : 0;
  return out;
}

function components(bin, w, h, keep = 2) {
  const label = new Int32Array(w * h), stack = new Int32Array(w * h), sizes = [0];
  let id = 0;
  for (let i = 0; i < bin.length; i++) {
    if (!bin[i] || label[i]) continue;
    id++;
    let sp = 0, size = 0;
    stack[sp++] = i; label[i] = id;
    while (sp) {
      const p = stack[--sp]; size++;
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && bin[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && bin[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && bin[p - w] && !label[p - w]) { label[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && bin[p + w] && !label[p + w]) { label[p + w] = id; stack[sp++] = p + w; }
    }
    sizes.push(size);
  }
  const ids = sizes.map((s, i) => [i, s]).slice(1).sort((a, b) => b[1] - a[1]).slice(0, keep);
  return ids.map(([cid, size]) => {
    const pts = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (label[i] !== cid) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || label[i - 1] !== cid || label[i + 1] !== cid || label[i - w] !== cid || label[i + w] !== cid) pts.push([x, y]);
    }
    return { size, pts };
  });
}

function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// Drop hull points one at a time (the one whose removal loses the least area) until four remain.
function hullToQuad(hull) {
  const p = hull.slice();
  if (p.length < 4) return null;
  const tri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  while (p.length > 4) {
    let best = 0, bestA = Infinity;
    for (let i = 0; i < p.length; i++) {
      const a = tri(p[(i - 1 + p.length) % p.length], p[i], p[(i + 1) % p.length]);
      if (a < bestA) { bestA = a; best = i; }
    }
    p.splice(best, 1);
  }
  return p;
}

// Least-squares line through points: returns { px, py, dx, dy } (point + unit direction).
function fitLine(pts) {
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= pts.length; my /= pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) { const dx = x - mx, dy = y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { px: mx, py: my, dx: Math.cos(th), dy: Math.sin(th) };
}
function intersect(a, b) {
  const det = a.dx * b.dy - a.dy * b.dx;
  if (Math.abs(det) < 1e-6) return null;
  const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / det;
  return [a.px + t * a.dx, a.py + t * a.dy];
}

// Snap each side of a rough quad to the outline points near it, then re-intersect the sides.
function refineQuad(quad, pts, tol) {
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const a = quad[i], b = quad[(i + 1) % 4];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    const near = pts.filter(([x, y]) => {
      const t = ((x - a[0]) * ux + (y - a[1]) * uy) / L;
      const d = Math.abs((x - a[0]) * uy - (y - a[1]) * ux);
      return t > 0.12 && t < 0.88 && d < tol;
    });
    lines.push(near.length >= 8 ? fitLine(near) : { px: a[0], py: a[1], dx: ux, dy: uy });
  }
  const out = [];
  for (let i = 0; i < 4; i++) { const c = intersect(lines[(i + 3) % 4], lines[i]); if (!c) return quad; out.push(c); }
  return out;
}

// Put four points in order: top-left, top-right, bottom-right, bottom-left.
function orderQuad(q) {
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const s = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let k = 0;
  s.forEach((p, i) => { if (p[0] + p[1] < s[k][0] + s[k][1]) k = i; });
  return [0, 1, 2, 3].map((i) => s[(k + i) % 4]);
}

function isConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (!sign) sign = Math.sign(z); else if (Math.sign(z) !== sign) return false;
  }
  return true;
}

function houghLines(G, A, w, h, gT) {
  const NT = 180, diag = Math.ceil(Math.hypot(w, h)), NR = 2 * diag + 1;
  const acc = new Float32Array(NT * NR);
  const cos = new Float32Array(NT), sin = new Float32Array(NT);
  for (let t = 0; t < NT; t++) { cos[t] = Math.cos((t * Math.PI) / NT); sin[t] = Math.sin((t * Math.PI) / NT); }
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    if (G[i] < gT) continue;
    // A line's normal is the gradient direction: only vote near it.
    let t0 = Math.round(((A[i] + Math.PI) % Math.PI) / Math.PI * NT);
    for (let dt = -6; dt <= 6; dt++) {
      const t = (t0 + dt + NT) % NT;
      const r = Math.round(x * cos[t] + y * sin[t]) + diag;
      acc[t * NR + r] += 1;
    }
  }
  const lines = [];
  const used = new Uint8Array(NT * NR);
  for (let k = 0; k < 24; k++) {
    let best = -1, bv = 0;
    for (let j = 0; j < acc.length; j++) if (!used[j] && acc[j] > bv) { bv = acc[j]; best = j; }
    if (best < 0 || bv < Math.min(w, h) * 0.18) break;
    const t = (best / NR) | 0, r = (best % NR) - diag;
    lines.push({ t, r, theta: (t * Math.PI) / NT });
    for (let dt = -8; dt <= 8; dt++) for (let dr = -10; dr <= 10; dr++) {
      let tt = t + dt, rr = r + dr;
      if (tt < 0) { tt += NT; rr = -rr; } else if (tt >= NT) { tt -= NT; rr = -rr; }
      const j = tt * NR + rr + diag;
      if (rr + diag >= 0 && rr + diag < NR) used[j] = 1;
    }
  }
  // As point + direction, for intersect().
  return lines.map(({ theta, r }) => ({ theta, px: r * Math.cos(theta), py: r * Math.sin(theta), dx: -Math.sin(theta), dy: Math.cos(theta) }));
}

function lineQuads(lines, w, h) {
  const out = [];
  const angDiff = (a, b) => { const d = Math.abs(a - b) % Math.PI; return Math.min(d, Math.PI - d); };
  const pairs = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i], b = lines[j];
    if (angDiff(a.theta, b.theta) > 0.35) continue;
    const sep = Math.abs((b.px - a.px) * -a.dy + (b.py - a.py) * a.dx);
    if (sep < Math.min(w, h) * 0.2) continue;
    pairs.push([a, b]);
  }
  for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
    const [a, b] = pairs[i], [c, d] = pairs[j];
    const ad = angDiff(a.theta, c.theta);
    if (ad < 1.0 || ad > Math.PI - 1.0) continue;
    const pts = [intersect(a, c), intersect(c, b), intersect(b, d), intersect(d, a)];
    if (pts.some((p) => !p || p[0] < -0.08 * w || p[0] > 1.08 * w || p[1] < -0.08 * h || p[1] > 1.08 * h)) continue;
    out.push(pts);
  }
  return out;
}

// How well a quad (detect-scale coords) matches the photo. Each side earns credit for running along a strong
// edge, scaled by how clearly it separates two different surfaces: plain paper inside, something else outside.
// A line of text or a pattern on a tablecloth has edges too, but no steady surface on either side.
function scoreQuad(q, G, w, h, gT, Lum) {
  q = orderQuad(q);
  if (!isConvex(q)) return null;
  const area = quadArea(q) / (w * h);
  if (area < 0.08 || area > 1.02) return null;
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
    const ang = Math.acos((v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9));
    if (ang < 0.9 || ang > 2.25) return null; // ~50°..130°
  }
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const lum = (x, y) => { const xi = Math.round(x), yi = Math.round(y); return xi >= 0 && yi >= 0 && xi < w && yi < h ? Lum[yi * w + xi] : null; };
  const stats = (v) => { const m = v.reduce((s, x) => s + x, 0) / v.length; return { m, sd: Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length) }; };
  const sides = [];
  let onBorder = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; } // point the normal inwards
    const N = 48;
    let hit = 0, n = 0, border = 0;
    const inside = [], outside = [];
    for (let k = 1; k < N; k++) {
      const t = 0.06 + 0.88 * (k / N);
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      if (x < 2.5 || y < 2.5 || x > w - 3.5 || y > h - 3.5) { border++; continue; }
      n++;
      let m = 0;
      for (let o = -2; o <= 2; o++) {
        const xi = Math.round(x + nx * o), yi = Math.round(y + ny * o);
        if (xi > 0 && yi > 0 && xi < w - 1 && yi < h - 1) m = Math.max(m, G[yi * w + xi]);
      }
      if (m > gT) hit++;
      const vi = lum(x + nx * 5, y + ny * 5), vo = lum(x - nx * 5, y - ny * 5);
      if (vi != null) inside.push(vi);
      if (vo != null) outside.push(vo);
    }
    let sep = 0.6;
    if (inside.length > 5 && outside.length > 5) {
      const I = stats(inside), O = stats(outside);
      sep = Math.min(1, Math.abs(I.m - O.m) / (I.sd + O.sd + 6));
    }
    // Where a side leaves the photo, the page runs off the frame. Those stretches get partial credit.
    if (border > N * 0.3) onBorder++;
    sides.push(((hit + 0.6 * border) / (n + border)) * (0.25 + 0.75 * sep));
  }
  if (onBorder > 2) return null;
  const mean = sides.reduce((s, v) => s + v, 0) / 4, min = Math.min(...sides);
  const score = (0.6 * mean + 0.4 * min) * Math.pow(Math.min(1, area / 0.3), 0.35);
  return { q, score, onBorder, area };
}

/**
 * Find the four corners of the sheet. Returns corners in source-pixel coordinates
 * plus flags: found (a clear sheet was seen) and cutOff (the sheet runs off the frame).
 */
export function detectPage(src) {
  const { s, data } = scaled(src, DETECT_SIDE);
  const w = data.width, h = data.height, d = data.data;
  const L = boxBlur(luma(data), w, h, 1);
  // "Paperness": bright and grey. Wood, carpet and coloured desks score low even when they are light.
  const P = new Float32Array(w * h);
  for (let i = 0, j = 0; j < P.length; i += 4, j++) {
    const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
    P[j] = L[j] - 1.3 * (mx - mn);
  }
  const Pb = boxBlur(P, w, h, 1);
  const { G, A } = sobel(L, w, h);
  // Edge threshold: low enough that a faint page edge on a pale table still counts, but above sensor noise.
  const gT = Math.min(55, Math.max(24, percentile(G, 0.75)));
  const tol = Math.max(4, Math.hypot(w, h) * 0.02);

  const guesses = [];
  for (const F of [L, Pb]) {
    const t0 = otsu(F);
    // Second split among the bright pixels: separates white paper from a pale table.
    const t1 = otsu(F.filter((v) => v > t0));
    for (const t of [t0, t0 - 15, t0 + 15, t1]) {
      const bin = new Uint8Array(w * h);
      for (let i = 0; i < bin.length; i++) bin[i] = F[i] > t ? 1 : 0;
      for (const comp of components(openBinary(bin, w, h, 2), w, h, 2)) {
        if (comp.size < w * h * 0.08) continue;
        const quad = hullToQuad(convexHull(comp.pts));
        if (quad) guesses.push({ q: refineQuad(orderQuad(quad), comp.pts, tol), from: 'region' });
      }
    }
  }
  for (const q of lineQuads(houghLines(G, A, w, h, gT), w, h)) guesses.push({ q, from: 'lines' });

  const scored = [];
  for (const g of guesses) {
    const r = scoreQuad(g.q, G, w, h, gT, L);
    if (r) scored.push({ ...r, from: g.from });
  }
  // A box printed on the page (a table, a form field) can outline as well as the page itself.
  // Among the guesses that score nearly as well as the best, take the biggest.
  const top = Math.max(0, ...scored.map((r) => r.score));
  const best = scored.filter((r) => r.score >= top * 0.85).sort((a, b) => b.area - a.area)[0];
  const full = fullFrame(src);
  if (!best || best.score < 0.42) return { corners: full, found: false, cutOff: false };
  const clamp = (v, max) => Math.max(0, Math.min(max, v));
  const rough = best.q.map(([x, y]) => [(x + 0.5) / s, (y + 0.5) / s]);
  const corners = sharpenCorners(src, rough).map(([x, y]) => [clamp(x, src.width), clamp(y, src.height)]);
  return { corners, found: true, cutOff: best.onBorder > 0 };
}

// Second pass at higher resolution: slide each side onto the strongest nearby edge and refit it as a line.
function sharpenCorners(src, quad) {
  const { s, data } = scaled(src, 1400);
  const w = data.width, h = data.height;
  const { G, A } = sobel(boxBlur(luma(data), w, h, 1), w, h);
  const q = quad.map(([x, y]) => [x * s, y * s]);
  const cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4;
  const R = Math.max(6, Math.hypot(w, h) * 0.012);
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    let nx = -uy, ny = ux;
    if ((cx - (a[0] + b[0]) / 2) * nx + (cy - (a[1] + b[1]) / 2) * ny < 0) { nx = -nx; ny = -ny; }
    const pts = [];
    for (let k = 0; k <= 60; k++) {
      const t = 0.08 + 0.84 * (k / 60);
      const x0 = a[0] + (b[0] - a[0]) * t, y0 = a[1] + (b[1] - a[1]) * t;
      let best = 0, bo = null;
      for (let o = -R; o <= R; o += 0.5) {
        const xi = Math.round(x0 + nx * o), yi = Math.round(y0 + ny * o);
        if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) continue;
        const j = yi * w + xi;
        // Only edges that run along this side (gradient roughly along the normal).
        if (Math.abs(Math.cos(A[j]) * nx + Math.sin(A[j]) * ny) < 0.85) continue;
        if (G[j] > best) { best = G[j]; bo = o; }
      }
      if (bo != null && best > 30) pts.push([x0 + nx * bo, y0 + ny * bo]);
    }
    if (pts.length < 12) { lines.push({ px: a[0], py: a[1], dx: ux, dy: uy }); continue; }
    // Fit, drop the quarter of points furthest from the line, fit again.
    let ln = fitLine(pts);
    const res = pts.map((p) => Math.abs((p[0] - ln.px) * ln.dy - (p[1] - ln.py) * ln.dx));
    const cut = res.slice().sort((x, y) => x - y)[Math.floor(res.length * 0.75)];
    ln = fitLine(pts.filter((_, j) => res[j] <= cut));
    lines.push(ln);
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const c = intersect(lines[(i + 3) % 4], lines[i]);
    // Keep the rough corner if refining moved it implausibly far.
    out.push(c && Math.hypot(c[0] - q[i][0], c[1] - q[i][1]) < R * 3 ? c : q[i]);
  }
  return out.map(([x, y]) => [x / s, y / s]);
}

export function fullFrame(src) {
  return [[0, 0], [src.width, 0], [src.width, src.height], [0, src.height]];
}

function quadArea(q) {
  let a = 0;
  for (let i = 0; i < 4; i++) { const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % 4]; a += x1 * y2 - x2 * y1; }
  return Math.abs(a) / 2;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Homography mapping unit-square-ish dst rect corners -> src quad (solve 8x8).
function homography(from, to) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return b.map((v, i) => v / A[i][i]).concat(1);
}

/** Straighten and crop the quad from src into a flat page canvas. */
export function warp(src, corners) {
  const [tl, tr, br, bl] = corners;
  let W = Math.max(dist(tl, tr), dist(bl, br));
  let H = Math.max(dist(tl, bl), dist(tr, br));
  const k = Math.min(1, MAX_OUT / Math.max(W, H));
  W = Math.round(W * k); H = Math.round(H * k);
  const isFull = corners.every((c, i) => dist(c, fullFrame(src)[i]) < 1);
  if (isFull) {
    const c = canvas(W, H);
    c.getContext('2d').drawImage(src, 0, 0, W, H);
    return c;
  }
  const m = homography([[0, 0], [W, 0], [W, H], [0, H]], corners);
  const sctx = src.getContext('2d', { willReadFrequently: true });
  const S = sctx.getImageData(0, 0, src.width, src.height);
  const sw = S.width, sh = S.height, sd = S.data;
  const out = canvas(W, H);
  const octx = out.getContext('2d');
  const O = octx.createImageData(W, H), od = O.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const z = m[6] * x + m[7] * y + 1;
      const u = (m[0] * x + m[1] * y + m[2]) / z, v = (m[3] * x + m[4] * y + m[5]) / z;
      const x0 = Math.max(0, Math.min(sw - 2, u | 0)), y0 = Math.max(0, Math.min(sh - 2, v | 0));
      const fx = Math.min(1, Math.max(0, u - x0)), fy = Math.min(1, Math.max(0, v - y0));
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      const o = (y * W + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const top = sd[i00 + ch] + (sd[i10 + ch] - sd[i00 + ch]) * fx;
        const bot = sd[i01 + ch] + (sd[i11 + ch] - sd[i01 + ch]) * fx;
        od[o + ch] = top + (bot - top) * fy;
      }
      od[o + 3] = 255;
    }
  }
  octx.putImageData(O, 0, 0);
  return out;
}

/**
 * Even out lighting and remove shadows so the page reads like a flatbed scan.
 * mode: 'document' (clean greyscale), 'color' (keeps colour, evens lighting), 'original'.
 */
export function enhance(page, mode = 'document') {
  if (mode === 'original') return page;
  const W = page.width, H = page.height;
  const ctx = page.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, W, H), d = img.data;

  // Background (paper brightness) estimate on a coarse grid: local max removes ink, blur smooths.
  const cell = Math.max(8, Math.round(Math.max(W, H) / 120));
  const gw = Math.ceil(W / cell), gh = Math.ceil(H / cell);
  const g = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    // 90th percentile-ish: take the max of a sparse sample, robust enough for paper.
    let mx = 0;
    for (let y = gy * cell; y < Math.min(H, (gy + 1) * cell); y += 2)
      for (let x = gx * cell; x < Math.min(W, (gx + 1) * cell); x += 2) {
        const i = (y * W + x) * 4;
        const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        if (l > mx) mx = l;
      }
    g[gy * gw + gx] = mx;
  }
  const dil = new Float32Array(g.length);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let mx = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < gh && xx >= 0 && xx < gw) mx = Math.max(mx, g[yy * gw + xx]);
    }
    dil[y * gw + x] = mx;
  }
  const bg = boxBlur(dil, gw, gh, 3);

  const bgAt = (x, y) => {
    const fx = Math.min(gw - 1.001, Math.max(0, x / cell - 0.5)), fy = Math.min(gh - 1.001, Math.max(0, y / cell - 0.5));
    const x0 = fx | 0, y0 = fy | 0, ax = fx - x0, ay = fy - y0;
    const x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1);
    const a = bg[y0 * gw + x0] + (bg[y0 * gw + x1] - bg[y0 * gw + x0]) * ax;
    const b = bg[y1 * gw + x0] + (bg[y1 * gw + x1] - bg[y1 * gw + x0]) * ax;
    return Math.max(24, a + (b - a) * ay);
  };

  const out = canvas(W, H), octx = out.getContext('2d');
  const O = octx.createImageData(W, H), od = O.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const k = 255 / bgAt(x, y);
    if (mode === 'document') {
      let l = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * k;
      // Push near-white to white, deepen ink, gentle curve keeps thin strokes.
      l = (l - 60) / (235 - 60);
      l = l <= 0 ? 0 : l >= 1 ? 255 : 255 * Math.pow(l, 1.6);
      od[i] = od[i + 1] = od[i + 2] = l;
    } else {
      for (let c = 0; c < 3; c++) {
        let v = d[i + c] * k;
        v = (v - 25) * (255 / 225);
        od[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
    od[i + 3] = 255;
  }
  octx.putImageData(O, 0, 0);
  return out;
}

export function rotate(page, quarterTurns) {
  const q = ((quarterTurns % 4) + 4) % 4;
  if (!q) return page;
  const c = q % 2 ? canvas(page.height, page.width) : canvas(page.width, page.height);
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((q * Math.PI) / 2);
  ctx.drawImage(page, -page.width / 2, -page.height / 2);
  return c;
}

/**
 * Judge a processed page. Returns { blank, blurry, dark, sharpness, ink }.
 * blurry: variance of the Laplacian on a normalised-size copy is low.
 * blank:  almost no ink once margins are ignored.
 */
export function assess(page, raw = page) {
  const { data } = scaled(page, 900);
  const w = data.width, h = data.height, L = luma(data);
  const mx = Math.round(w * 0.05), my = Math.round(h * 0.05);
  let ink = 0, n = 0;
  for (let y = my; y < h - my; y++) for (let x = mx; x < w - mx; x++) { n++; if (L[y * w + x] < 140) ink++; }
  const inkFrac = ink / Math.max(1, n);

  const r = scaled(raw, 900).data, RL = luma(r), rw = r.width, rh = r.height;
  let sum = 0, sum2 = 0, cnt = 0, bright = 0;
  for (let y = 1; y < rh - 1; y++) for (let x = 1; x < rw - 1; x++) {
    const i = y * rw + x;
    const lap = RL[i - 1] + RL[i + 1] + RL[i - rw] + RL[i + rw] - 4 * RL[i];
    sum += lap; sum2 += lap * lap; cnt++; bright += RL[i];
  }
  const mean = sum / cnt, sharpness = sum2 / cnt - mean * mean;
  const blank = inkFrac < 0.0025;
  return {
    blank,
    // Blank pages have no edges to be sharp; don't call them blurry.
    blurry: !blank && sharpness < 45,
    dark: bright / cnt < 70,
    sharpness: Math.round(sharpness),
    ink: inkFrac,
  };
}

/** 256-bit difference hash (hex) of a page, for spotting a re-scan of the same sheet.
 *  Fine enough that two different letters on the same letterhead still differ. */
export function dhash(page) {
  const N = 16;
  const c = canvas(N + 1, N), ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(page, 0, 0, N + 1, N);
  const L = luma(ctx.getImageData(0, 0, N + 1, N));
  let hex = '';
  for (let i = 0; i < N * N; i += 4) {
    let nib = 0;
    for (let b = 0; b < 4; b++) {
      const k = i + b, y = (k / N) | 0, x = k % N;
      nib = (nib << 1) | (L[y * (N + 1) + x] > L[y * (N + 1) + x + 1] ? 1 : 0);
    }
    hex += nib.toString(16);
  }
  return hex;
}

export function hammingHex(a, b) {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

export function toJpeg(page, quality = 0.85) {
  return new Promise((res) => page.toBlob(res, 'image/jpeg', quality));
}

export function thumb(page, longSide = 360) {
  return scaled(page, longSide).c;
}

/** The page cropped and straightened, with the photo's own colours (no clean-up). */
export function colourPage(raw, { corners, rotation = 0 }) {
  return rotate(warp(raw, corners), rotation);
}

/** Process a raw photo end-to-end with the given (or detected) corners. */
export function processPage(raw, { corners, mode = 'document', rotation = 0 }) {
  const flat = warp(raw, corners);
  const clean = rotate(enhance(flat, mode), rotation);
  return { page: clean, quality: assess(clean, rotate(flat, rotation)) };
}
