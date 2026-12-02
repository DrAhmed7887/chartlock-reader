// Real-handwriting run of ChartLock Reader's exact Florence-2 q8 WASM pipeline. Imports the repo reader files by relative path; modifies nothing.
//   node read_amr.mjs   -> results/transcripts_amr.json (+ .partial.jsonl for resume)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const REPO = path.resolve(import.meta.dirname, '..', '..');
const NODE = path.join(REPO, 'eval/reader/node');
const HERE = import.meta.dirname;
const sharp = createRequire(path.join(NODE, 'x.js'))('sharp');
const realRelease = process.release;
Object.defineProperty(process, 'release', { value: { name: 'browser-harness' }, configurable: true });
const T = await import(pathToFileURL(path.join(NODE, 'node_modules/@huggingface/transformers/dist/transformers.web.js')).href);
const P = await import(pathToFileURL(path.join(REPO, 'web/reader_preproc.mjs')).href);
Object.defineProperty(process, 'release', { value: realRelease, configurable: true });
const dist = path.join(NODE, 'node_modules/@huggingface/transformers/dist/');
const base = path.join(NODE, 'node_modules/@huggingface/transformers');
const srv = http.createServer((q, r) => {
  const f = path.join(base, decodeURIComponent(q.url.split('?')[0]).replace(/^\/m\//, '.cache/'));
  if (!f.startsWith(base) || !fs.existsSync(f)) { r.statusCode = 404; return r.end(); }
  r.setHeader('content-type', f.endsWith('.wasm') ? 'application/wasm' : f.endsWith('.mjs') ? 'text/javascript' : f.endsWith('.json') ? 'application/json' : 'application/octet-stream');
  fs.createReadStream(f).pipe(r);
});
await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${srv.address().port}`;
T.env.allowLocalModels = false; T.env.allowRemoteModels = true; T.env.useBrowserCache = false; T.env.useFSCache = false;
T.env.remoteHost = origin + '/m/'; T.env.remotePathTemplate = '{model}/';
const ortUrl = pathToFileURL(path.join(NODE, 'node_modules/onnxruntime-web/dist/ort.node.min.mjs')).href;
const ort = (await import(ortUrl)).env;
ort.wasm.wasmPaths = { mjs: pathToFileURL(path.join(dist, 'ort-wasm-simd-threaded.jsep.mjs')).href, wasm: pathToFileURL(path.join(dist, 'ort-wasm-simd-threaded.jsep.wasm')).href };
ort.wasm.wasmBinary = fs.readFileSync(path.join(dist, 'ort-wasm-simd-threaded.jsep.wasm'));
ort.wasm.numThreads = 1; ort.wasm.proxy = false;
const id = 'onnx-community/Florence-2-base-ft';
const REVISION = 'e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f';
// dataset: AMR pages (one row per page image, in metadata order)
const meta = fs.readFileSync(path.join(HERE, 'amr/metadata.csv'), 'utf8').trim().split('\n').slice(1);
const rows = [];
for (const l of meta) { const [pair, htr] = l.split(','); htr.split(';').forEach((f, i) => rows.push({ pair_id: pair, page: i + 1, filename: f })); }
const outFile = path.join(HERE, 'results/transcripts_amr.json');
const partial = outFile + '.partial.jsonl';
const done = new Map();
if (fs.existsSync(partial)) for (const l of fs.readFileSync(partial, 'utf8').split('\n')) if (l.trim()) { const r = JSON.parse(l); done.set(r.filename, r); }
const tok = await T.AutoTokenizer.from_pretrained(id, { revision: REVISION });
const proc = await T.AutoProcessor.from_pretrained(id, { revision: REVISION });
const model = await T.Florence2ForConditionalGeneration.from_pretrained(id, { revision: REVISION, device: 'wasm', dtype: 'q8' });
const textInputs = tok(proc.construct_prompts('<OCR>'));
for (const c of rows) {
  if (done.has(c.filename)) continue;
  const t1 = Date.now();
  // .rotate() = apply EXIF orientation, as the browser's <img> decode does; everything after is the shared preprocessing.
  const { data, info } = await sharp(path.join(HERE, 'amr', c.filename)).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw = new T.RawImage(P.preprocessRGBA(data, info.width, info.height), P.SIDE, P.SIDE, 3);
  const vis = await proc(raw);
  const out = await model.generate({ ...textInputs, ...vis, max_new_tokens: 64, num_beams: 1, do_sample: false });
  const rawText = tok.batch_decode(out, { skip_special_tokens: false })[0];
  const res = proc.post_process_generation(rawText, '<OCR>', raw.size);
  const text = String(res['<OCR>'] ?? '').replace(/\s+/g, ' ').trim();
  const rec = { pair_id: c.pair_id, page: c.page, filename: c.filename, read: text, width: info.width, height: info.height, seconds: (Date.now() - t1) / 1000 };
  done.set(c.filename, rec); fs.appendFileSync(partial, JSON.stringify(rec) + '\n');
  console.error(`${done.size}/${rows.length} ${c.filename} -> [${text}]`);
}
fs.writeFileSync(outFile, JSON.stringify({ n: rows.length, model: id, revision: REVISION, dtype: 'q8', backend: 'transformers.js 3.8.1 web build, onnxruntime-web WASM, 1 thread', task: '<OCR>', exif_autorotate: true, cases: rows.map(c => done.get(c.filename)) }, null, 1) + '\n');
console.error('done'); srv.close(); process.exit(0);
