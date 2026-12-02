// Drives headless Chrome against `python3 -m http.server --directory web 8765`: live Florence-2 reads of 3 bundled samples,
// screenshots (laptop 1280 and phone 390), JSON log, comparison with the Node transcripts, and the no-model fallback path.
//   node run_browser_proof.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HERE = path.resolve(import.meta.dirname);
const ROOT = path.resolve(HERE, '..', '..', '..');
const URL = 'http://127.0.0.1:8765/index.html';
const CHROME = process.env.CHROME || path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const SAMPLES = (process.env.SAMPLES || 'B101,B108,D219').split(',');
const node = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/reader/transcripts_florence_base_ft_q8.json'), 'utf8')).cases.map(c => [c.case_id, c.transcript]));
const log = { started: new Date().toISOString(), chrome: CHROME.replace(os.homedir(), "~"), live: {}, fallback: {} };
const band = s => s < 10 ? '<10 s' : s < 30 ? '10-30 s' : s < 60 ? '30-60 s' : s < 180 ? '1-3 min' : s < 600 ? '3-10 min' : '>10 min';

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + String(e.message).slice(0, 300)));
  await page.goto(URL);
  log.live.webgpu_api_present = await page.evaluate(() => !!navigator.gpu);
  log.live.webgpu_adapter = await page.evaluate(async () => { try { return navigator.gpu ? !!(await navigator.gpu.requestAdapter()) : false; } catch (e) { return 'error: ' + e.message; } });
  log.live.cross_origin_isolated = await page.evaluate(() => crossOriginIsolated);
  await page.click('#tab-btn-reader');
  const reads = [];
  for (const id of SAMPLES) {
    await page.click(`.rd-sample[data-id="${id}"]`);
    const t0 = Date.now();
    await page.click('#rd-read-btn');
    await page.waitForFunction(n => window.__readerLog.length >= n || !document.getElementById('rd-error').hidden, reads.length + 1, { timeout: 900000, polling: 1000 });
    const wall = (Date.now() - t0) / 1000;
    const entry = await page.evaluate(() => window.__readerLog[window.__readerLog.length - 1] || null);
    const err = await page.evaluate(() => document.getElementById('rd-error').hidden ? null : document.getElementById('rd-error').textContent);
    if (!entry || entry.replay) { reads.push({ id, error: err || 'no live read', entry }); log.live.error = err; break; }
    const rec = { id, backend: entry.backend, dtype: entry.dtype, read_seconds_band: band(entry.seconds), read_seconds: Math.round(entry.seconds * 10) / 10,
      wall_seconds_incl_load: Math.round(wall), browser_read: entry.read_text, node_read: node[id], exact_match: entry.read_text === node[id],
      status: entry.status, rules: entry.rules };
    rec.verdict_text = await page.textContent('#rd-verdict');
    rec.reason_text = await page.textContent('#rd-reason');
    reads.push(rec);
    await page.screenshot({ path: path.join(HERE, `laptop_1280_${id}.png`), fullPage: true });
    if (id === SAMPLES[0]) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(HERE, `phone_390_${id}.png`), fullPage: true });
      log.live.phone_horizontal_overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      log.live.min_font_px_in_reader = await page.evaluate(() => {
        let min = 99; const bad = []; for (const n of document.querySelectorAll('#panel-reader *')) { if (!n.childNodes.length || ![...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim())) continue; const cs = getComputedStyle(n); if (cs.display === 'none') continue; const f = parseFloat(cs.fontSize); if (f < 16) bad.push(n.tagName + '.' + n.className + ':' + f); min = Math.min(min, f); } return { min, below16: bad.slice(0, 8) }; });
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  }
  // nurse action on the last tenfold read: correct the dose, confirm, show audit
  // the latest result (last sample read) is still on screen: act on it
  const pend = await page.evaluate(() => { const a = window.ChartLockReader.state.active; return a ? a.res.status : null; });
  if (pend === 'PENDING_DOSE_CONFIRM') {
    await page.fill('#rd-dose', '400');  // D219 truth: 400 mg (read as 100 mg)
    log.live.confirm_button_label = await page.textContent('#rd-confirm-btn');
    await page.click('#rd-confirm-btn');
    log.live.after_confirm_status = await page.textContent('#rd-verdict');
    log.live.chain_badge = await page.textContent('#rd-chain');
    log.live.audit_last_row = await page.textContent('#rd-audit tr:last-child');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(HERE, 'phone_390_after_confirm.png'), fullPage: true });
    await page.screenshot({ path: path.join(HERE, 'laptop_1280_after_confirm.png'), fullPage: true });
  }
  log.live.model = await page.evaluate(() => { const l = window.ChartLockReader.state.load; return { status: l.status, device: l.device, dtype: l.dtype, load_seconds: l.loadSeconds && Math.round(l.loadSeconds), errors: l.errors }; });
  log.live.load_time_band = log.live.model.load_seconds !== undefined ? band(log.live.model.load_seconds) : null;
  log.live.reads = reads;
  log.live.console_errors = consoleErrors.slice(0, 10);
  await ctx.close();

  // fallback: block the model host and the CDN so the model cannot load
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx2.route(/huggingface\.co|cdn\.jsdelivr\.net/, r => r.abort());
  const p2 = await ctx2.newPage();
  await p2.goto(URL); await p2.click('#tab-btn-reader');
  await p2.click('.rd-sample[data-id="B101"]'); await p2.click('#rd-read-btn');
  await p2.waitForFunction(() => window.__readerLog.length >= 1, null, { timeout: 120000 });
  log.fallback.sample = { banner: await p2.textContent('#rd-replay-banner'), banner_visible: await p2.isVisible('#rd-replay-banner'),
    read_meta: await p2.textContent('#rd-read-meta'), read_text: await p2.textContent('#rd-read-text'), verdict: await p2.textContent('#rd-verdict'),
    error: await p2.textContent('#rd-error'), model_line: await p2.textContent('#rd-model-line') };
  await p2.screenshot({ path: path.join(HERE, 'phone_390_fallback_replay.png'), fullPage: true });
  await p2.setInputFiles('#rd-file', path.join(ROOT, 'web/samples/A025.png'));
  await p2.click('#rd-read-btn');
  await p2.waitForTimeout(1500);
  log.fallback.upload = { error: await p2.textContent('#rd-error'), logged_reads: await p2.evaluate(() => window.__readerLog.length) };
  await ctx2.close();
} catch (e) {
  log.script_error = String(e && e.stack || e).slice(0, 1500);
} finally {
  await browser.close();
  const ok = log.live.reads || [];
  log.summary = { live_reads: ok.filter(r => r.browser_read !== undefined).length, exact_matches_with_node: ok.filter(r => r.exact_match).length,
    mismatches: ok.filter(r => r.browser_read !== undefined && !r.exact_match).map(r => ({ id: r.id, browser: r.browser_read, node: r.node_read })) };
  log.finished = new Date().toISOString();
  fs.writeFileSync(path.join(HERE, 'browser_proof.json'), JSON.stringify(log, null, 1) + '\n');
  console.log(JSON.stringify(log.summary), log.script_error || '', log.live.error || '', JSON.stringify(log.live.model || {}));
}
