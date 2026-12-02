// Shared, pure-JS image preprocessing for the Florence-2 reader. Imported by BOTH web/reader.js (browser) and
// eval/reader/node/read_florence.mjs (Node), so the two paths feed the model identical pixels.
// No canvas drawing, no library resize: the canvas / decoder is only used to get raw RGBA in.
//   1. composite on white by alpha, 2. grayscale (BT.601, rounded), 3. 2-98 percentile stretch,
//   4. deterministic resize to 768 px wide (area average when shrinking, bilinear with half-pixel centres when enlarging),
//      limited to 768 px tall, 5. centre on a 768x768 white canvas. Output: 768*768*3 RGB bytes (grey).
export const SIDE = 768;

export function toGray(rgba, w, h) {
  const n = w * h, gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = rgba[4 * i + 3] / 255;
    const r = rgba[4 * i] * a + 255 * (1 - a), g = rgba[4 * i + 1] * a + 255 * (1 - a), b = rgba[4 * i + 2] * a + 255 * (1 - a);
    gray[i] = Math.max(0, Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
  }
  return gray;
}

export function stretch(gray) {
  const n = gray.length, hist = new Array(256).fill(0);
  for (let i = 0; i < n; i++) hist[gray[i]]++;
  const pct = (q) => { let c = 0; for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= q * n) return v; } return 255; };
  const lo = pct(0.02), hi = Math.max(pct(0.98), lo + 1), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(255, Math.round(((gray[i] - lo) * 255) / (hi - lo))));
  return out;
}

// One axis: for each output index, a list of [source index, weight] (weights sum to 1).
function axisWeights(srcN, dstN) {
  const scale = srcN / dstN, rows = [];
  for (let o = 0; o < dstN; o++) {
    if (scale > 1) {            // shrinking: exact area coverage
      const a = o * scale, b = (o + 1) * scale, row = [];
      for (let s = Math.floor(a); s < Math.min(srcN, Math.ceil(b)); s++) {
        const w = Math.min(b, s + 1) - Math.max(a, s);
        if (w > 0) row.push([s, w / scale]);
      }
      rows.push(row);
    } else {                    // enlarging or same size: bilinear, half-pixel centres, edge clamp
      const c = (o + 0.5) * scale - 0.5, s0 = Math.floor(c), f = c - s0;
      const i0 = Math.max(0, Math.min(srcN - 1, s0)), i1 = Math.max(0, Math.min(srcN - 1, s0 + 1));
      rows.push(f === 0 || i0 === i1 ? [[i0, 1]] : [[i0, 1 - f], [i1, f]]);
    }
  }
  return rows;
}

export function resizeGray(gray, w, h, w2, h2) {
  const wx = axisWeights(w, w2), wy = axisWeights(h, h2);
  const tmp = new Float64Array(w2 * h);       // horizontal pass
  for (let y = 0; y < h; y++) for (let x = 0; x < w2; x++) {
    let acc = 0; const row = wx[x];
    for (let k = 0; k < row.length; k++) acc += gray[y * w + row[k][0]] * row[k][1];
    tmp[y * w2 + x] = acc;
  }
  const out = new Uint8Array(w2 * h2);        // vertical pass
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    let acc = 0; const row = wy[y];
    for (let k = 0; k < row.length; k++) acc += tmp[row[k][0] * w2 + x] * row[k][1];
    out[y * w2 + x] = Math.max(0, Math.min(255, Math.round(acc)));
  }
  return out;
}

// rgba: Uint8Array|Uint8ClampedArray of w*h*4. Returns Uint8ClampedArray(SIDE*SIDE*3), grey values repeated on R,G,B.
export function preprocessRGBA(rgba, w, h) {
  const g = stretch(toGray(rgba, w, h));
  let scale = SIDE / w;
  if (h * scale > SIDE) scale = SIDE / h;
  const w2 = Math.max(1, Math.min(SIDE, Math.round(w * scale))), h2 = Math.max(1, Math.min(SIDE, Math.round(h * scale)));
  const r = resizeGray(g, w, h, w2, h2);
  const out = new Uint8ClampedArray(SIDE * SIDE * 3).fill(255);
  const x0 = Math.floor((SIDE - w2) / 2), y0 = Math.floor((SIDE - h2) / 2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const v = r[y * w2 + x], o = 3 * ((y0 + y) * SIDE + x0 + x);
    out[o] = out[o + 1] = out[o + 2] = v;
  }
  return out;
}
