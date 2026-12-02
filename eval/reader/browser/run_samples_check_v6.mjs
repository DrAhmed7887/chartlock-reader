// Review round 1 live check: the 8 bundled samples read LIVE in headless Chrome for Testing on the DEFAULT backend (Transformers.js 3.8.1,
// Florence-2-base-ft pinned revision, WASM q8, no ?backends=) vs the replay text bundled in web/data/reader_samples.json, plus 3 screenshots in v6/.
//   python3 -m http.server --directory web 8765   (other shell)   then   node run_samples_check_v6.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HERE = path.resolve(import.meta.dirname), ROOT = path.resolve(HERE, '..', '..', '..');
const found = fs.readdirSync(path.join(os.homedir(), 'Library/Caches/ms-playwright')).filter(d => d.startsWith('chromium-')).map(d => path.join(os.homedir(), 'Library/Caches/ms-playwright', d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).filter(p => fs.existsSync(p));
const CHROME = process.env.CHROME || found[0];
const samples = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/data/reader_samples.json'), 'utf8')).samples;
const res = { started: new Date().toISOString(), method: 'headless Chrome for Testing, Transformers.js 3.8.1, Florence-2-base-ft pinned revision, DEFAULT backend order (wasm q8, no ?backends=), live read of each bundled sample vs its saved replay read, CSP meta active', per_sample: [], csp_violations: [] };
fs.mkdirSync(path.join(HERE, 'v6'), { recursive: true });
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('console', m => { if (/Content Security Policy|Refused to/i.test(m.text())) res.csp_violations.push(m.text().slice(0, 300)); });
  await page.goto('http://127.0.0.1:8765/index.html?debug=1');
  await page.click('#tab-btn-reader');
  let n = 0;
  for (const s of samples) {
    n += 1; console.error(new Date().toISOString(), 'sample', s.case_id);
    await page.click(`.rd-sample[data-id="${s.case_id}"]`);
    await page.click('#rd-read-btn');
    await page.waitForFunction(k => window.__readerLog.length >= k || !document.getElementById('rd-error').hidden, n, { timeout: 180000, polling: 500 });
    const e = await page.evaluate(() => window.__readerLog[window.__readerLog.length - 1] || null);
    if (!e || e.replay) { res.per_sample.push({ id: s.case_id, error: 'no live read' }); break; }
    res.per_sample.push({ id: s.case_id, label: s.label, replay_text: s.saved_florence_read, live_text: e.read_text, live_equals_replay: e.read_text === s.saved_florence_read,
      backend: e.backend, dtype: e.dtype, read_seconds: Math.round(e.seconds * 10) / 10, live_status: e.status,
      python_reference_status: s.python_reference.strict.status, status_matches_reference: e.status === s.python_reference.strict.status });
  }
  res.model = await page.evaluate(() => { const l = window.ChartLockReader.state.load; return { status: l.status, device: l.device, dtype: l.dtype, errors: l.errors, revision: window.ChartLockReader.modelRevision }; });
  // screenshots (live model already loaded)
  await page.click('#rd-reset-btn');
  const shot = async (name) => { const el = page.locator('#rd-result'); await el.scrollIntoViewIfNeeded(); await el.screenshot({ path: path.join(HERE, 'v6', name) }); };
  await page.click('.rd-sample[data-id="B101"]'); await page.click('#rd-read-btn'); await page.waitForSelector('#rd-dose', { timeout: 120000 });
  res.shot1 = { read_text: await page.textContent('#rd-read-text'), dose_row: await page.textContent('#rd-fields') };
  await shot('1_blind_entry_before_submit_dose_masked.png');
  await page.fill('#rd-nurse', 'RN-7'); await page.fill('#rd-dose', '4'); await page.selectOption('#rd-unit', 'mg'); await page.click('#rd-confirm-btn');
  await page.waitForSelector('#rd-mismatch .rd-warn-text');
  res.shot2 = { warning: await page.textContent('#rd-mismatch .rd-warn-text') };
  await shot('2_mismatch_reveal_both_values.png');
  await page.click('#rd-reset-btn');
  await page.click('.rd-sample[data-id="A025"]'); await page.click('#rd-read-btn'); await page.waitForSelector('#rd-route', { timeout: 120000 });
  res.shot3 = { read_text: await page.textContent('#rd-read-text'), buttons: await page.$$eval('#rd-action button', b => b.map(x => x.textContent)) };
  await shot('3_held_reader_override_blind_form.png');
  await ctx.close();
} catch (e) { res.script_error = String(e && e.stack || e).slice(0, 1200); }
finally { await browser.close(); }
const ok = res.per_sample.filter(r => r.live_text !== undefined);
res.summary = { n_samples: samples.length, live_reads: ok.length, live_equals_replay: ok.filter(r => r.live_equals_replay).length, status_matches_reference: ok.filter(r => r.status_matches_reference).length, csp_violations: res.csp_violations.length };
res.finished = new Date().toISOString();
fs.writeFileSync(path.join(HERE, 'samples_check_v6.json'), JSON.stringify(res, null, 1) + '\n');
console.log(JSON.stringify(res.summary), res.script_error || '');
