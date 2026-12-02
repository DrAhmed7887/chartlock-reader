// One bounded WebGPU attempt (timebox 20 min): Florence-2 q8 then fp16 through ?backends=webgpu:<dtype> (no WASM fallback), headless Chrome
// with --enable-unsafe-webgpu. Records adapter info, load success/failure, per-read time and whether the read equals the WASM/Node text.
//   (http.server on 8765)   node run_webgpu_try.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HERE = path.resolve(import.meta.dirname), ROOT = path.resolve(HERE, '..', '..', '..');
const CHROME = process.env.CHROME || path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const node = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/reader/transcripts_florence_base_ft_q8_v2.json'), 'utf8')).cases.map(c => [c.case_id, c.transcript]));
const out = { started: new Date().toISOString(), flags: ['--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU'], attempts: {} };
const t0 = Date.now();
for (const dtype of ['q8', 'fp16']) {
  if ((Date.now() - t0) / 60000 > 15) { out.attempts[dtype] = { skipped: 'time box' }; continue; }
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: out.flags });
  const a = { reads: [] };
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:8765/index.html?backends=webgpu:${dtype}`);
    a.adapter = await page.evaluate(async () => { try { const ad = navigator.gpu && await navigator.gpu.requestAdapter(); if (!ad) return null; const i = ad.info || {}; return { vendor: i.vendor, architecture: i.architecture, description: i.description, fp16: ad.features.has('shader-f16') }; } catch (e) { return 'error: ' + e.message; } });
    await page.click('#tab-btn-reader');
    for (const id of ['B101', 'B108']) {
      await page.click(`.rd-sample[data-id="${id}"]`);
      const n = a.reads.length + 1, t1 = Date.now();
      await page.click('#rd-read-btn');
      await page.waitForFunction(k => window.__readerLog.length >= k || !document.getElementById('rd-error').hidden, n, { timeout: 420000, polling: 500 });
      const e = await page.evaluate(() => window.__readerLog[window.__readerLog.length - 1] || null);
      const err = await page.evaluate(() => document.getElementById('rd-error').hidden ? null : document.getElementById('rd-error').textContent);
      if (!e || e.replay) { a.result = 'FAILED'; a.error = err; break; }
      a.reads.push({ id, backend: e.backend, dtype: e.dtype, read_seconds: Math.round(e.seconds * 10) / 10, wall_seconds_incl_load: Math.round((Date.now() - t1) / 1000), text: e.read_text, node_text: node[id], equals_node: e.read_text === node[id] });
      a.result = 'OK';
    }
    a.load = await page.evaluate(() => { const l = window.ChartLockReader.state.load; return { status: l.status, device: l.device, dtype: l.dtype, load_seconds: l.loadSeconds && Math.round(l.loadSeconds), errors: l.errors }; });
    await ctx.close();
  } catch (e) { a.result = 'SCRIPT_ERROR'; a.error = String(e && e.message || e).slice(0, 500); }
  finally { await browser.close(); }
  out.attempts[dtype] = a;
}
out.minutes = Math.round((Date.now() - t0) / 600) / 100;
fs.writeFileSync(path.join(HERE, 'webgpu_try.json'), JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify(Object.fromEntries(Object.entries(out.attempts).map(([k, v]) => [k, { result: v.result, error: v.error, reads: v.reads && v.reads.map(r => r.read_seconds), load: v.load }]))));
