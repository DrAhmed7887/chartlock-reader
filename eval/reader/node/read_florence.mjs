// Florence-2 OCR reader (task <OCR>), greedy, deterministic. Same preprocessing options as read_notes.mjs.
//   node read_florence.mjs <model-id> <out.json> [dtype]    env: PREPROC=none|gray_autocontrast  LIMIT=<n first cases>
// Writes transcripts + per-token probabilities. Wall-clock time goes to ../raw/timing_<slug>.json (gitignored).
// Transformers.js v3.8 generate() has no output_scores, so probabilities come from one teacher-forced forward pass
// over the generated tokens (identical to the greedy step distributions).
import { AutoTokenizer, AutoProcessor, Florence2ForConditionalGeneration, RawImage } from '@huggingface/transformers';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const [id, outFile, dtype] = process.argv.slice(2);
// PREPROC=none (raw colour image) | gray_autocontrast (grayscale, 2-98 percentile stretch, back to RGB) | shared (v2: the pure-JS module
// web/reader_preproc.mjs, the SAME code the browser reader runs; grayscale, stretch, deterministic resize to 768 wide, white 768x768 pad; ignores PAD).
const PREPROC = process.env.PREPROC || 'gray_autocontrast';
const SHARED = PREPROC === 'shared' ? await import(pathToFileURL(path.resolve(import.meta.dirname, '..', '..', '..', 'web', 'reader_preproc.mjs')).href) : null;

function preprocess(img) {
  if (PREPROC === 'none') return img;
  const g = img.grayscale();
  const d = g.data, n = d.length, hist = new Array(256).fill(0);
  for (let i = 0; i < n; i++) hist[d[i]]++;
  const pct = (q) => { let c = 0; for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= q * n) return v; } return 255; };
  const lo = pct(0.02), hi = Math.max(pct(0.98), lo + 1);
  const out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(255, Math.round(((d[i] - lo) * 255) / (hi - lo))));
  return new RawImage(out, g.width, g.height, 1).rgb();
}
const PAD = process.env.PAD === '1';
const here = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const limit = process.env.LIMIT ? Number(process.env.LIMIT) : manifest.cases.length;
// Pinned: the exact commit of onnx-community/Florence-2-base-ft the benchmark was measured on (HF API, 2026-12-01). Other models: REVISION env or main.
const REVISION = id === 'onnx-community/Florence-2-base-ft' ? 'e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f' : (process.env.REVISION || 'main');
const opts = dtype ? { dtype, revision: REVISION } : { revision: REVISION };
const t0 = Date.now();
const tok = await AutoTokenizer.from_pretrained(id, { revision: REVISION });
const proc = await AutoProcessor.from_pretrained(id, { revision: REVISION });
const model = await Florence2ForConditionalGeneration.from_pretrained(id, opts);
const loadMs = Date.now() - t0;
async function padImage(img) {
  const S = 768, ch = 3;
  const rgb = img.channels === 3 ? img : img.rgb();
  const scale = S / rgb.width;
  const w = S, h = Math.max(1, Math.round(rgb.height * scale));
  const r = await rgb.resize(w, h);
  const out = new Uint8ClampedArray(S * S * ch);
  const bg = [r.data[0], r.data[1], r.data[2]];
  for (let i = 0; i < S * S; i++) { out[i * 3] = bg[0]; out[i * 3 + 1] = bg[1]; out[i * 3 + 2] = bg[2]; }
  const y0 = Math.floor((S - h) / 2);
  out.set(r.data, y0 * S * ch);
  return new RawImage(out, S, S, 3);
}
const prompts = proc.construct_prompts('<OCR>');
const textInputs = tok(prompts);

const cases = [];
const times = {};
for (const c of manifest.cases.slice(0, limit)) {
  const t1 = Date.now();
  const src = await RawImage.read(path.join(here, c.image));
  let img, vis;
  if (SHARED) {
    const rgba = src.rgba();
    img = new RawImage(SHARED.preprocessRGBA(rgba.data, rgba.width, rgba.height), SHARED.SIDE, SHARED.SIDE, 3);
    vis = await proc(img);
  } else {
    img = preprocess(src);
    vis = await proc(PAD ? await padImage(img) : img);
  }
  const out = await model.generate({ ...textInputs, ...vis, max_new_tokens: 64, num_beams: 1, do_sample: false });
  const ids = Array.from(out.data ?? out.sequences.data, Number);
  const raw = tok.batch_decode(out, { skip_special_tokens: false })[0];
  const res = proc.post_process_generation(raw, '<OCR>', img.size);
  const text = String(res['<OCR>'] ?? '').replace(/\s+/g, ' ').trim();
  cases.push({ case_id: c.case_id, transcript: text, token_ids: ids });
  times[c.case_id] = Date.now() - t1;
  if (cases.length % 25 === 0) console.error(`${cases.length}/${limit}`);
}
fs.writeFileSync(outFile, JSON.stringify({ model: id, dtype: dtype || 'default(fp32)', preproc: PREPROC, task: '<OCR>', n: cases.length, cases }, null, 1) + '\n');
const slug = id.replace(/[^\w]+/g, '_');
fs.mkdirSync(path.join(here, 'raw'), { recursive: true });
fs.writeFileSync(path.join(here, 'raw', `timing_${slug}_${PREPROC}_${dtype || 'fp32'}_n${cases.length}.json`), JSON.stringify({ loadMs, totalMs: Date.now() - t0, times }));
console.error('done', cases.length, 'load ms', loadMs);
