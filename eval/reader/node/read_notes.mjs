// Read every rendered note image with a Transformers.js image-to-text model (greedy, deterministic).
//   node read_notes.mjs <model-id> <out.json> [dtype]
// Writes transcripts + per-token probabilities. Wall-clock time goes to ../raw/timing_<slug>.json (gitignored).
// Transformers.js v3.8 generate() has no output_scores, so probabilities come from one teacher-forced forward pass
// over the generated tokens (identical to the greedy step distributions).
import { AutoTokenizer, AutoProcessor, VisionEncoderDecoderModel, RawImage, Tensor } from '@huggingface/transformers';
import fs from 'node:fs';
import path from 'node:path';

const [id, outFile, dtype] = process.argv.slice(2);
// PREPROC=none (raw colour image) | gray_autocontrast (grayscale, 2-98 percentile stretch, back to RGB). Browser-side canvas can do the same.
const PREPROC = process.env.PREPROC || 'gray_autocontrast';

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
const here = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const opts = dtype ? { dtype } : {};
const t0 = Date.now();
const tok = await AutoTokenizer.from_pretrained(id);
const proc = await AutoProcessor.from_pretrained(id);
const model = await VisionEncoderDecoderModel.from_pretrained(id, opts);
const loadMs = Date.now() - t0;

function softmaxAt(data, off, V, tokenId) {
  let mx = -Infinity;
  for (let i = 0; i < V; i++) if (data[off + i] > mx) mx = data[off + i];
  let s = 0;
  for (let i = 0; i < V; i++) s += Math.exp(data[off + i] - mx);
  return Math.exp(data[off + tokenId] - mx) / s;
}

const cases = [];
const times = {};
for (const c of manifest.cases) {
  const t1 = Date.now();
  const img = preprocess(await RawImage.read(path.join(here, c.image)));
  const { pixel_values } = await proc(img);
  const out = await model.generate({ pixel_values, max_new_tokens: 48, num_beams: 1, do_sample: false });
  const seq = out.sequences ?? out;
  const ids = Array.from(seq.data, Number);
  const text = tok.decode(ids, { skip_special_tokens: true }).trim();
  let probs = [];
  try {
    const dec = new Tensor('int64', BigInt64Array.from(ids.slice(0, -1).map(BigInt)), [1, ids.length - 1]);
    const fw = await model({ pixel_values, decoder_input_ids: dec });
    const [, T, V] = fw.logits.dims;
    for (let t = 0; t < T; t++) probs.push(softmaxAt(fw.logits.data, t * V, V, ids[t + 1]));
  } catch (e) { probs = null; }
  const o = { case_id: c.case_id, transcript: text, token_ids: ids };
  if (probs) {
    o.token_probs = probs.map((p) => Math.round(p * 1e4) / 1e4);
    o.min_token_prob = Math.min(...o.token_probs);
    o.seq_prob = Math.round(probs.reduce((a, b) => a * b, 1) * 1e6) / 1e6;
    o.mean_logprob = Math.round((probs.reduce((a, b) => a + Math.log(b), 0) / probs.length) * 1e4) / 1e4;
  }
  cases.push(o);
  times[c.case_id] = Date.now() - t1;
  if (cases.length % 25 === 0) console.error(`${cases.length}/${manifest.cases.length}`);
}
fs.writeFileSync(outFile, JSON.stringify({ model: id, dtype: dtype || 'default(fp32)', preproc: PREPROC, n: cases.length, cases }, null, 1) + '\n');
const slug = id.replace(/[^\w]+/g, '_');
fs.mkdirSync(path.join(here, 'raw'), { recursive: true });
fs.writeFileSync(path.join(here, 'raw', `timing_${slug}_${PREPROC}.json`), JSON.stringify({ loadMs, totalMs: Date.now() - t0, times }));
console.error('done', cases.length, 'load ms', loadMs);
