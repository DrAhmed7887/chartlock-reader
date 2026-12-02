// Live browser reads of the 8 bundled samples (headless Chrome for Testing, Transformers.js 3.8.1, Florence-2-base-ft WASM q8, default backend order
// as shipped except WebGPU is skipped by ?backends=wasm:q8) vs the replay text bundled in web/data/reader_samples.json.
//   python3 -m http.server --directory web 8765   (other shell)   then   node run_samples_check_v4.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HERE = path.resolve(import.meta.dirname), ROOT = path.resolve(HERE, '..', '..', '..');
const CHROME = process.env.CHROME || path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const samples = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/data/reader_samples.json'), 'utf8')).samples;
const res = { started: new Date().toISOString(), method: 'headless Chrome for Testing, Transformers.js 3.8.1, Florence-2-base-ft WASM q8 (?backends=wasm:q8), live read of each bundled sample vs its saved replay read', per_sample: [] };
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:8765/index.html?backends=wasm:q8');
  await page.click('#tab-btn-reader');
  let n = 0;
  for (const s of samples) {
    n += 1;
    await page.click(`.rd-sample[data-id="${s.case_id}"]`);
    await page.click('#rd-read-btn');
    await page.waitForFunction(k => window.__readerLog.length >= k || !document.getElementById('rd-error').hidden, n, { timeout: 600000, polling: 500 });
    const e = await page.evaluate(() => window.__readerLog[window.__readerLog.length - 1] || null);
    if (!e || e.replay) { res.per_sample.push({ id: s.case_id, error: 'no live read' }); break; }
    res.per_sample.push({ id: s.case_id, label: s.label, replay_text: s.saved_florence_read, live_text: e.read_text, live_equals_replay: e.read_text === s.saved_florence_read,
      backend: e.backend, dtype: e.dtype, read_seconds: Math.round(e.seconds * 10) / 10, live_status: e.status,
      python_reference_status: s.python_reference.strict.status, status_matches_reference: e.status === s.python_reference.strict.status });
  }
  res.model = await page.evaluate(() => { const l = window.ChartLockReader.state.load; return { status: l.status, device: l.device, dtype: l.dtype, errors: l.errors }; });
  await ctx.close();
} catch (e) { res.script_error = String(e && e.stack || e).slice(0, 1200); }
finally { await browser.close(); }
const ok = res.per_sample.filter(r => r.live_text !== undefined);
res.summary = { n_samples: samples.length, live_reads: ok.length, live_equals_replay: ok.filter(r => r.live_equals_replay).length };
res.finished = new Date().toISOString();
fs.writeFileSync(path.join(HERE, 'samples_check_v4.json'), JSON.stringify(res, null, 1) + '\n');
console.log(JSON.stringify(res.summary), res.script_error || '');
