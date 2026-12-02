// Bake-off reader. Usage: node read_bakeoff.mjs <key> [subset30]
// keys: trocr_small_a|b|c|d, trocr_base_a|b|c|d, flo_base_crop, flo_large_crop
// Same WASM path as read_realhw.mjs (transformers.web.js + onnxruntime-web WASM, 1 thread). Repo files imported by path only.
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
import { createRequire } from 'node:module'; import { pathToFileURL } from 'node:url';
const REPO = path.resolve(import.meta.dirname, '..', '..');
const NODE = path.join(REPO, 'eval/reader/node'); const HERE = import.meta.dirname;
const [key, subsetArg] = process.argv.slice(2);
const WEB_BACKEND = () => process.env.BACKEND !== 'node'; // default: browser-equivalent WASM path for every model
const SPEC = {
  trocr_small_a: { id: 'Xenova/trocr-small-handwritten', kind: 'trocr', dtype: 'fp32', pre: 'a' },
  trocr_small_b: { id: 'Xenova/trocr-small-handwritten', kind: 'trocr', dtype: 'fp32', pre: 'b' },
  trocr_small_c: { id: 'Xenova/trocr-small-handwritten', kind: 'trocr', dtype: 'fp32', pre: 'c' },
  trocr_small_d: { id: 'Xenova/trocr-small-handwritten', kind: 'trocr', dtype: 'fp32', pre: 'd' },
  trocr_base_d: { id: 'Xenova/trocr-base-handwritten', kind: 'trocr', dtype: 'q8', pre: 'd' },
  trocr_base_a: { id: 'Xenova/trocr-base-handwritten', kind: 'trocr', dtype: 'q8', pre: 'a' },
  trocr_base_b: { id: 'Xenova/trocr-base-handwritten', kind: 'trocr', dtype: 'q8', pre: 'b' },
  trocr_base_c: { id: 'Xenova/trocr-base-handwritten', kind: 'trocr', dtype: 'q8', pre: 'c' },
  flo_base_crop: { id: 'onnx-community/Florence-2-base-ft', kind: 'flo', dtype: 'q8', pre: 'crop', rev: 'e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f' },
  flo_large_crop: { id: 'onnx-community/Florence-2-large-ft', kind: 'flo', dtype: 'q8', pre: 'crop' },
}[key];
if (!SPEC) throw new Error('bad key');
const sharp = createRequire(path.join(NODE, 'x.js'))('sharp');
const realRelease = process.release;
if (WEB_BACKEND()) Object.defineProperty(process, 'release', { value: { name: 'browser-harness' }, configurable: true });
const T = await import(pathToFileURL(path.join(NODE, 'node_modules/@huggingface/transformers/dist/' + (WEB_BACKEND() ? 'transformers.web.js' : 'transformers.node.mjs'))).href); // trocr: onnxruntime-node (the web/WASM path returned garbage for TrOCR, see BAKEOFF.md)
const P = await import(pathToFileURL(path.join(REPO, 'web/reader_preproc.mjs')).href);
Object.defineProperty(process, 'release', { value: realRelease, configurable: true });
const dist = path.join(NODE, 'node_modules/@huggingface/transformers/dist/');
const bases = [path.join(HERE, 'cache'), path.join(NODE, 'node_modules/@huggingface/transformers/.cache')];
if (WEB_BACKEND()) {
const srv = http.createServer((q, r) => {
  const rel = decodeURIComponent(q.url.split('?')[0]).replace(/^\/m\//, '');
  const f = bases.map(b => path.join(b, rel)).find(f => fs.existsSync(f) && fs.statSync(f).isFile());
  if (!f) { r.statusCode = 404; return r.end(); }
  r.setHeader('content-type', f.endsWith('.json') ? 'application/json' : 'application/octet-stream');
  fs.createReadStream(f).pipe(r);
});
await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
T.env.allowLocalModels = false; T.env.allowRemoteModels = true; T.env.useBrowserCache = false; T.env.useFSCache = false;
T.env.remoteHost = `http://127.0.0.1:${srv.address().port}/m/`; T.env.remotePathTemplate = '{model}/';
const ort = (await import(pathToFileURL(path.join(NODE, 'node_modules/onnxruntime-web/dist/ort.node.min.mjs')).href)).env;
ort.wasm.wasmPaths = { mjs: pathToFileURL(path.join(dist, 'ort-wasm-simd-threaded.jsep.mjs')).href, wasm: pathToFileURL(path.join(dist, 'ort-wasm-simd-threaded.jsep.wasm')).href };
ort.wasm.wasmBinary = fs.readFileSync(path.join(dist, 'ort-wasm-simd-threaded.jsep.wasm'));
ort.wasm.numThreads = 1; ort.wasm.proxy = false;

}
// ---- preprocessing helpers (pure JS, grayscale arrays) ----
function otsu(g) {
  const h = new Array(256).fill(0); for (const v of g) h[v]++;
  const n = g.length; let sum = 0; for (let i = 0; i < 256; i++) sum += i * h[i];
  let wB = 0, sB = 0, best = -1, thr = 128;
  for (let t = 0; t < 256; t++) { wB += h[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += t * h[t];
    const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; thr = t; } }
  return thr;
}
function inkBox(g, w, h, thr) {
  const cs = new Float64Array(w), rs = new Float64Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (g[y * w + x] <= thr) { cs[x]++; rs[y]++; }
  const cm = Math.max(...cs), rm = Math.max(...rs);
  const first = (a, m) => { const t = Math.max(1, 0.02 * m); let i = 0; while (i < a.length && a[i] < t) i++; return i; };
  const last = (a, m) => { const t = Math.max(1, 0.02 * m); let i = a.length - 1; while (i > 0 && a[i] < t) i--; return i; };
  let x0 = first(cs, cm), x1 = last(cs, cm), y0 = first(rs, rm), y1 = last(rs, rm);
  if (x1 <= x0 || y1 <= y0) return [0, 0, w, h];
  const pad = Math.max(8, Math.round(0.15 * (y1 - y0)));
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  return [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
}
function crop(g, w, h, [x0, y0, cw, ch]) { const o = new Uint8Array(cw * ch); for (let y = 0; y < ch; y++) o.set(g.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + cw), y * cw); return o; }
function grayRGBImage(g, w, h) { const o = new Uint8ClampedArray(w * h * 3); for (let i = 0; i < g.length; i++) o[3 * i] = o[3 * i + 1] = o[3 * i + 2] = g[i]; return new T.RawImage(o, w, h, 3); }
function floPre(rgba, w, h, mode) { // mode 'crop' = tight ink bbox + pad then repo letterbox; 'pad' = repo preprocessRGBA as is
  if (mode === 'pad') return P.preprocessRGBA(rgba, w, h);
  const g = P.stretch(P.toGray(rgba, w, h)); const box = inkBox(g, w, h, otsu(g)); const cg = crop(g, w, h, box);
  const rgbaC = new Uint8Array(cg.length * 4); for (let i = 0; i < cg.length; i++) { rgbaC[4 * i] = rgbaC[4 * i + 1] = rgbaC[4 * i + 2] = cg[i]; rgbaC[4 * i + 3] = 255; }
  return P.preprocessRGBA(rgbaC, box[2], box[3]);
}
function trocrPre(rgba, w, h, mode) {
  // a: gray + 2-98 autocontrast (full frame, as the repo spike). b: ink-bbox crop (Otsu on gray) THEN autocontrast on the crop.
  // c: b + Otsu binarise. d (diagnostic): ink-bbox crop of raw gray, no autocontrast.
  let g = P.toGray(rgba, w, h); let W = w, H = h;
  if (mode === 'a') return { g: P.stretch(g), W, H };
  const box = inkBox(g, w, h, otsu(g)); g = crop(g, w, h, box); W = box[2]; H = box[3];
  if (mode === 'd') return { g, W, H };
  g = P.stretch(g);
  if (mode === 'c') { const t = otsu(g); g = g.map(v => (v <= t ? 0 : 255)); }
  return { g, W, H };
}
// The web build's RawImage.resize needs sharp-in-bundle (absent), so resize with node sharp (same kernel as the model's preprocessor_config) and normalise by hand: (x/255-0.5)/0.5.
async function trocrTensor(p, kernel) {
  if (process.env.DUMP) await sharp(Buffer.from(p.g), { raw: { width: p.W, height: p.H, channels: 1 } }).png().toFile(process.env.DUMP);
  const r = await sharp(Buffer.from(p.g), { raw: { width: p.W, height: p.H, channels: 1 } }).resize(384, 384, { fit: 'fill', kernel }).toColourspace('b-w').raw().toBuffer();
  if (r.length !== 384 * 384) throw new Error('unexpected channels ' + r.length);
  const f = new Float32Array(3 * 384 * 384);
  for (let i = 0; i < 384 * 384; i++) { const v = (r[i] / 255 - 0.5) / 0.5; f[i] = v; f[384 * 384 + i] = v; f[2 * 384 * 384 + i] = v; }
  return new T.Tensor('float32', f, [1, 3, 384, 384]);
}

const csv = fs.readFileSync(path.join(HERE, 'doctor-handwriting-mrdude20/doctor_handwriting_labels.csv'), 'utf8').trim().split('\n').slice(1);
let rows = csv.map(l => { const i = l.lastIndexOf(','); return { filename: l.slice(0, i), label: l.slice(i + 1).trim() }; });
if (subsetArg === 'subset30') { // first 30 by filename incl. all dose lines
  const sorted = [...rows].sort((a, b) => a.filename < b.filename ? -1 : 1); const dose = new Set(sorted.filter(r => /\d/.test(r.label)).map(r => r.filename));
  const pick = new Set(dose); for (const r of sorted) { if (pick.size >= 30) break; pick.add(r.filename); }
  rows = sorted.filter(r => pick.has(r.filename));
}
if (process.env.TESTIMG) rows = process.env.TESTIMG.split(',').map(f => ({ filename: f, label: '' }));
const tag = (process.env.TESTIMG ? 'TEST_' : '') + key + (process.env.BACKEND === 'node' ? '_node' : '') + (subsetArg === 'subset30' ? '_s30' : '');
const outFile = path.join(HERE, `results/bk_${tag}.json`); const partial = outFile + '.partial.jsonl';
const done = new Map(); if (fs.existsSync(partial)) for (const l of fs.readFileSync(partial, 'utf8').split('\n')) if (l.trim()) { const r = JSON.parse(l); done.set(r.filename, r); }
const ropt = SPEC.rev ? { revision: SPEC.rev } : {};
const tok = await T.AutoTokenizer.from_pretrained(SPEC.id, ropt);
const proc = SPEC.kind === 'flo' ? await T.AutoProcessor.from_pretrained(SPEC.id, ropt) : null;
const model = SPEC.kind === 'flo'
  ? await T.Florence2ForConditionalGeneration.from_pretrained(SPEC.id, { ...ropt, device: 'wasm', dtype: SPEC.dtype })
  : await T.VisionEncoderDecoderModel.from_pretrained(SPEC.id, { ...ropt, ...(WEB_BACKEND() ? { device: 'wasm' } : {}), dtype: SPEC.dtype });
const textInputs = SPEC.kind === 'flo' ? tok(proc.construct_prompts('<OCR>')) : null;
const MAXSEC = Number(process.env.MAXSEC || 0); let total = 0;
for (const c of rows) {
  if (done.has(c.filename)) continue;
  const t1 = Date.now();
  const { data, info } = await sharp(path.resolve(HERE, 'doctor-handwriting-mrdude20/img/img', c.filename)).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let text;
  if (SPEC.kind === 'flo') {
    const raw = new T.RawImage(floPre(data, info.width, info.height, SPEC.pre), P.SIDE, P.SIDE, 3);
    const vis = await proc(raw);
    const out = await model.generate({ ...textInputs, ...vis, max_new_tokens: 64, num_beams: 1, do_sample: false });
    const rawText = tok.batch_decode(out, { skip_special_tokens: false })[0];
    text = String(proc.post_process_generation(rawText, '<OCR>', raw.size)['<OCR>'] ?? '');
  } else {
    const pixel_values = await trocrTensor(trocrPre(data, info.width, info.height, SPEC.pre), SPEC.id.includes('small') ? 'cubic' : 'linear');
    if (process.env.DBG) console.error('tensor', pixel_values.dims, pixel_values.data.slice(0,5), pixel_values.data.reduce((a,b)=>a+b,0));
    const out = await model.generate({ pixel_values, max_new_tokens: 48, num_beams: 1, do_sample: false });
    text = tok.decode(Array.from((out.sequences ?? out).data, Number), { skip_special_tokens: true });
  }
  text = text.replace(/\s+/g, ' ').trim();
  const rec = { filename: c.filename, label: c.label, read: text, width: info.width, height: info.height, seconds: (Date.now() - t1) / 1000 };
  done.set(c.filename, rec); fs.appendFileSync(partial, JSON.stringify(rec) + '\n'); total += rec.seconds;
  console.error(`${done.size}/${rows.length} ${rec.seconds}s rss=${Math.round(process.memoryUsage().rss / 1e6)}MB [${c.label}] -> [${text}]`);
}
fs.writeFileSync(outFile, JSON.stringify({ n: rows.length, key, ...SPEC, backend: WEB_BACKEND() ? 'transformers.js 3.8.1 web build, onnxruntime-web WASM, 1 thread' : 'transformers.js 3.8.1 node build, onnxruntime-node (CPU)', subset: subsetArg || 'all', cases: rows.map(c => done.get(c.filename)) }, null, 1) + '\n');
console.error('done'); process.exit(0);
