// Florence-2 OCR reader on the BROWSER backend, run from Node: the Transformers.js *web* build (dist/transformers.web.js, same build jsDelivr serves)
// + onnxruntime-web WASM, q8, same generation settings and shared preprocessing as web/reader.js.
//   node read_florence_wasm.mjs <out.json> [ids.json|all]     env: THREADS=1 (default, browser without cross-origin isolation)
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
const sharp = createRequire(import.meta.url)('sharp');
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const here = path.resolve(import.meta.dirname, '..');
const root = path.resolve(here, '..', '..');
// Transformers.js picks onnxruntime-node whenever process.release.name === 'node' (and the web build then has no runtime at all).
// Hide that one flag so it takes its browser path: onnxruntime-web, WASM execution provider. No library file is modified.
const realRelease = process.release;
Object.defineProperty(process, 'release', { value: { name: 'browser-harness' }, configurable: true });
const T = await import(pathToFileURL(path.join(import.meta.dirname, 'node_modules/@huggingface/transformers/dist/transformers.web.js')).href);
const P = await import(pathToFileURL(path.join(root, 'web/reader_preproc.mjs')).href);
Object.defineProperty(process, 'release', { value: realRelease, configurable: true });
const [outFile, idsArg] = process.argv.slice(2);
const dist = path.join(import.meta.dirname, 'node_modules/@huggingface/transformers/dist/');
// The web build only knows fetch(): serve the already-downloaded model files and the ORT wasm from a loopback static server (same bytes the browser downloads).
const base = path.join(import.meta.dirname, 'node_modules/@huggingface/transformers');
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
const ort = (await import('onnxruntime-web')).env;
ort.wasm.wasmPaths = { mjs: pathToFileURL(path.join(dist, 'ort-wasm-simd-threaded.jsep.mjs')).href, wasm: pathToFileURL(path.join(dist, 'ort-wasm-simd-threaded.jsep.wasm')).href };
ort.wasm.wasmBinary = fs.readFileSync(path.join(dist, 'ort-wasm-simd-threaded.jsep.wasm'));
ort.wasm.numThreads = Number(process.env.THREADS || 1); ort.wasm.proxy = false;
const id = 'onnx-community/Florence-2-base-ft';
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
let cases = manifest.cases;
if (idsArg && idsArg !== 'all') { const ids = JSON.parse(fs.readFileSync(idsArg, 'utf8')); cases = ids.map(i => cases.find(c => c.case_id === i)); }
const partial = outFile + '.partial.jsonl';
const done = new Map();
if (fs.existsSync(partial)) for (const l of fs.readFileSync(partial, 'utf8').split('\n')) if (l.trim()) { const r = JSON.parse(l); done.set(r.case_id, r); }
// Pinned: the exact commit of onnx-community/Florence-2-base-ft the benchmark was measured on (HF API, 2026-12-01).
const REVISION = id === 'onnx-community/Florence-2-base-ft' ? 'e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f' : (process.env.REVISION || 'main');
const tok = await T.AutoTokenizer.from_pretrained(id, { revision: REVISION });
const proc = await T.AutoProcessor.from_pretrained(id, { revision: REVISION });
const model = await T.Florence2ForConditionalGeneration.from_pretrained(id, { revision: REVISION, device: 'wasm', dtype: 'q8' });
const textInputs = tok(proc.construct_prompts('<OCR>'));
for (const c of cases) {
  if (done.has(c.case_id)) continue;
  const t1 = Date.now();
  // PNG decode only (sharp, raw RGBA); every pixel operation after this is the shared web/reader_preproc.mjs
  const { data, info } = await sharp(path.join(here, c.image)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw = new T.RawImage(P.preprocessRGBA(data, info.width, info.height), P.SIDE, P.SIDE, 3);
  const vis = await proc(raw);
  const out = await model.generate({ ...textInputs, ...vis, max_new_tokens: 64, num_beams: 1, do_sample: false });
  const ids = Array.from(out.data ?? out.sequences.data, Number);
  const rawText = tok.batch_decode(out, { skip_special_tokens: false })[0];
  const res = proc.post_process_generation(rawText, '<OCR>', raw.size);
  const text = String(res['<OCR>'] ?? '').replace(/\s+/g, ' ').trim();
  const rec = { case_id: c.case_id, transcript: text, token_ids: ids, seconds: (Date.now() - t1) / 1000 };
  done.set(c.case_id, rec); fs.appendFileSync(partial, JSON.stringify(rec) + '\n');
  console.error(`${done.size}/${cases.length} ${c.case_id} ${text}`);
}
fs.writeFileSync(outFile, JSON.stringify({ n: cases.length, cases: cases.map(c => done.get(c.case_id)) }, null, 1) + '\n');
console.error('done'); srv.close(); process.exit(0);
