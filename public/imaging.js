// Page imaging: find the sheet in a photo, flatten it, clean it up, and judge quality.
// Everything runs on-device. No network.

const MAX_OUT = 2400;      // long side of a processed page, px (~200 dpi for A4)
const DETECT = 420;        // long side used for edge detection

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

/**
 * Find the four corners of the sheet. Returns corners in source-pixel coordinates
 * plus flags: found (a clear sheet was seen) and cutOff (the sheet runs off the frame).
 */
export function detectPage(src) {
  const { s, data } = scaled(src, DETECT);
  const w = data.width, h = data.height;
  const L = boxBlur(luma(data), w, h, 2);
  const t = otsu(L);
  const fg = new Uint8Array(w * h);
  for (let i = 0; i < fg.length; i++) fg[i] = L[i] > t ? 1 : 0;

  // Largest bright connected region = the paper.
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let bestId = 0, bestSize = 0, id = 0;
  for (let i = 0; i < fg.length; i++) {
    if (!fg[i] || label[i]) continue;
    id++;
    let sp = 0, size = 0;
    stack[sp++] = i; label[i] = id;
    while (sp) {
      const p = stack[--sp]; size++;
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && fg[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && fg[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && fg[p - w] && !label[p - w]) { label[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && fg[p + w] && !label[p + w]) { label[p + w] = id; stack[sp++] = p + w; }
    }
    if (size > bestSize) { bestSize = size; bestId = id; }
  }

  const full = fullFrame(src);
  const frac = bestSize / (w * h);
  if (frac < 0.12 || frac > 0.97) return { corners: full, found: false, cutOff: false };

  let tl, tr, br, bl;
  let sMin = Infinity, sMax = -Infinity, dMin = Infinity, dMax = -Infinity, border = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (label[y * w + x] !== bestId) continue;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border++;
    const sm = x + y, df = x - y;
    if (sm < sMin) { sMin = sm; tl = [x, y]; }
    if (sm > sMax) { sMax = sm; br = [x, y]; }
    if (df > dMax) { dMax = df; tr = [x, y]; }
    if (df < dMin) { dMin = df; bl = [x, y]; }
  }
  const corners = [tl, tr, br, bl].map(([x, y]) => [(x + 0.5) / s, (y + 0.5) / s]);
  // Region hugging a large share of the frame edge = page extends beyond the photo.
  const cutOff = border > 0.08 * 2 * (w + h);
  // Reject shapes that are not plausibly a sheet (very skewed quad area vs region size).
  const area = quadArea(corners) * s * s;
  if (area < bestSize * 0.8) return { corners: full, found: false, cutOff };
  return { corners, found: true, cutOff };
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

/** Process a raw photo end-to-end with the given (or detected) corners. */
export function processPage(raw, { corners, mode = 'document', rotation = 0 }) {
  const flat = warp(raw, corners);
  const clean = rotate(enhance(flat, mode), rotation);
  return { page: clean, quality: assess(clean, rotate(flat, rotation)) };
}
