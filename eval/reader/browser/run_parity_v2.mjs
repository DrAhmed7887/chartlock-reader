// Node vs browser parity for the shared preprocessing (v2): live browser reads (headless Chrome, WASM q8) of 20 fixed images
// (the 8 bundled web samples + 12 more chosen with seed 42 by parity_ids.py) against eval/reader/transcripts_florence_base_ft_q8_v2.json.
//   python3 -m http.server --directory web 8765   (other shell)   then   node run_parity_v2.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const HERE = path.resolve(import.meta.dirname), ROOT = path.resolve(HERE, '..', '..', '..');
const CHROME = process.env.CHROME || path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const ids = JSON.parse(execFileSync('python3', [path.join(HERE, 'parity_ids.py')], { encoding: 'utf8' }));
const node = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/reader/transcripts_florence_base_ft_q8_v2.json'), 'utf8')).cases.map(c => [c.case_id, c.transcript]));
const webSamples = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'web/data/reader_samples.json'), 'utf8')).samples.map(s => s.case_id));
function cer(a, b) { const m = a.length, n = b.length; let p = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return m ? p[n] / m : (n ? 1 : 0); }

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const res = { started: new Date().toISOString(), method: 'headless Chrome for Testing, Transformers.js 3.8.1, Florence-2-base-ft WASM q8 (?backends=wasm:q8), shared web/reader_preproc.mjs', ids, per_image: [] };
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:8765/index.html?backends=wasm:q8');
  await page.click('#tab-btn-reader');
  let n = 0;
  for (const id of ids) {
    n += 1;
    if (webSamples.has(id)) await page.click(`.rd-sample[data-id="${id}"]`);
    else await page.setInputFiles('#rd-file', path.join(ROOT, 'eval/reader/images', id + '.png'));
    await page.click('#rd-read-btn');
    await page.waitForFunction(k => window.__readerLog.length >= k || !document.getElementById('rd-error').hidden, n, { timeout: 600000, polling: 500 });
    const e = await page.evaluate(() => window.__readerLog[window.__readerLog.length - 1] || null);
    if (!e || e.replay) { res.per_image.push({ id, error: 'no live read' }); break; }
    res.per_image.push({ id, source: webSamples.has(id) ? 'web_sample' : 'seed42_pick', node_text: node[id], browser_text: e.read_text,
      exact_match: e.read_text === node[id], cer_between: Math.round(1000 * cer(node[id], e.read_text)) / 1000, backend: e.backend, dtype: e.dtype, read_seconds: Math.round(e.seconds * 10) / 10 });
  }
  res.model = await page.evaluate(() => { const l = window.ChartLockReader.state.load; return { status: l.status, device: l.device, dtype: l.dtype, errors: l.errors }; });
  await ctx.close();
} catch (e) { res.script_error = String(e && e.stack || e).slice(0, 1200); }
finally { await browser.close(); }
const ok = res.per_image.filter(r => r.node_text !== undefined);
res.summary = { n: ok.length, exact_matches: ok.filter(r => r.exact_match).length, match_rate: ok.length ? Math.round(1000 * ok.filter(r => r.exact_match).length / ok.length) / 1000 : null,
  mean_cer_between: ok.length ? Math.round(1000 * ok.reduce((a, r) => a + r.cer_between, 0) / ok.length) / 1000 : null,
  mismatches: ok.filter(r => !r.exact_match).map(r => ({ id: r.id, node: r.node_text, browser: r.browser_text, cer: r.cer_between })) };
res.finished = new Date().toISOString();
fs.writeFileSync(path.join(HERE, 'parity_v2.json'), JSON.stringify(res, null, 1) + '\n');
console.log(JSON.stringify(res.summary), res.script_error || '');
