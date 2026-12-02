// DOM checks for review round 1 in headless Chrome, WITHOUT the model (model hosts blocked -> labelled replay of the saved read).
//   node dom_review_fixes_test.mjs http://127.0.0.1:8765/index.html     (prints one JSON line; exit 1 on a script error)
import { chromium } from 'playwright-core';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const BASE = process.argv[2] || 'http://127.0.0.1:8765/index.html';
const SAMPLE_PNG = path.resolve(import.meta.dirname, '../../../web/samples/B101.png');
const root = path.join(os.homedir(), 'Library/Caches/ms-playwright');
const found = fs.readdirSync(root).filter(d => d.startsWith('chromium-')).map(d => path.join(root, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).filter(p => fs.existsSync(p));
const CHROME = process.env.CHROME || found[0];
const out = {};
const text = (page, sel) => page.evaluate(s => document.querySelector(s) ? document.querySelector(s).innerText : null, sel);
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
async function fresh(query = '', init = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route(/huggingface\.co|cdn\.jsdelivr\.net/, r => r.abort());
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e)));
  await page.goto(BASE + query);
  await page.click('#tab-btn-reader');
  return { ctx, page, errs };
}
try {
  // ---- 3. blind entry really is blind (B117: AI read "vancocin 100 mg IV 2148")
  {
    const { ctx, page, errs } = await fresh();
    out.strip = { text: await text(page, '#strip'), note: await text(page, '#strip-note') };
    await page.click('.rd-sample[data-id="B117"]'); await page.click('#rd-read-btn');
    await page.waitForSelector('#rd-dose', { timeout: 120000 });
    out.blind = {
      result_text: await text(page, '#rd-result'), audit_text: await text(page, '#rd-audit'), read_text: await text(page, '#rd-read-text'),
      fields_text: await text(page, '#rd-fields'), reason_text: await text(page, '#rd-reason'), rules_text: await text(page, '#rd-rules'),
      verdict_text: await text(page, '#rd-verdict'), nurse_default: await page.inputValue('#rd-nurse'),
      buttons: await page.$$eval('#rd-action button', b => b.map(x => x.textContent)), page_errors: errs.slice() };
    await page.click('#rd-confirm-btn');   // empty entry
    out.blind.empty_entry_error = await text(page, '#rd-confirm-error');
    await page.fill('#rd-dose', '1000'); await page.selectOption('#rd-unit', 'mg');
    await page.click('#rd-confirm-btn');   // nurse id still empty
    out.blind.empty_nurse_error = await text(page, '#rd-confirm-error');
    await page.fill('#rd-nurse', 'RN-7');
    await page.click('#rd-confirm-btn');
    out.blind.mismatch_text = await text(page, '#rd-mismatch');
    out.blind.read_text_after_mismatch_submit = await text(page, '#rd-read-text');
    await page.click('#rd-commit-btn');
    out.blind.after_commit_verdict = await text(page, '#rd-verdict');
    out.blind.read_text_after_commit = await text(page, '#rd-read-text');
    out.blind.audit_after_commit = await text(page, '#rd-audit');
    // match path on a second pass
    await page.click('#rd-reset-btn'); await page.click('.rd-sample[data-id="B117"]'); await page.click('#rd-read-btn');
    await page.waitForSelector('#rd-dose');
    await page.fill('#rd-dose', '100'); await page.selectOption('#rd-unit', 'mg'); await page.fill('#rd-nurse', 'RN-7');
    await page.click('#rd-confirm-btn');
    out.blind.match_verdict = await text(page, '#rd-verdict');
    out.blind.read_text_after_match = await text(page, '#rd-read-text');
    // masking when the read has a different shape
    await page.click('#rd-reset-btn'); await page.click('.rd-sample[data-id="B101"]'); await page.click('#rd-read-btn');
    await page.waitForSelector('#rd-dose');
    out.blind.b101_read_text = await text(page, '#rd-read-text');
    await ctx.close();
  }
  // ---- 1 + 3 + 8. held reader note: no plain Approve, blind override form, abandon, retake
  {
    const { ctx, page } = await fresh();
    await page.click('.rd-sample[data-id="A025"]'); await page.click('#rd-read-btn');
    await page.waitForSelector('#rd-dose', { timeout: 120000 });
    out.held = { verdict: await text(page, '#rd-verdict'), buttons: await page.$$eval('#rd-action button', b => b.map(x => x.textContent)),
      result_text: await text(page, '#rd-result'), read_text: await text(page, '#rd-read-text'),
      has_route_field: !!(await page.$('#rd-route')), has_time_field: !!(await page.$('#rd-time')),
      nurse_default: await page.inputValue('#rd-nurse') };
    await page.fill('#rd-dose', '15'); await page.selectOption('#rd-unit', 'mg'); await page.fill('#rd-nurse', 'RN-7'); await page.fill('#rd-why', 'photo shows IV');
    await page.click('#rd-confirm-btn');
    out.held.missing_route_error = await text(page, '#rd-confirm-error');
    await page.selectOption('#rd-route', 'IV');
    await page.click('#rd-confirm-btn');
    out.held.after_override_error = await text(page, '#rd-confirm-error');
    out.held.after_override_verdict = await text(page, '#rd-verdict');
    out.held.audit_after = await text(page, '#rd-audit tr:last-child');
    out.held.read_text_after = await text(page, '#rd-read-text');
    // abandon + retake
    await page.click('#rd-reset-btn');
    await page.click('.rd-sample[data-id="B106"]'); await page.click('#rd-read-btn');
    await page.waitForSelector('#rd-dose');
    out.abandon = { button_labels: await page.$$eval('#rd-action button', b => b.map(x => x.textContent)) };
    await page.fill('#rd-nurse', 'RN-7');
    await page.click('#rd-abandon-btn');
    out.abandon.verdict = await text(page, '#rd-verdict');
    out.abandon.audit_last = await text(page, '#rd-audit tr:last-child');
    await page.click('.rd-sample[data-id="B106"]'); await page.click('#rd-read-btn');
    await page.waitForSelector('#rd-dose');
    out.abandon.retake_verdict = await text(page, '#rd-verdict');
    await ctx.close();
  }
  // ---- 5. backend order + debug flag, 6. CSP, 9. helpers
  {
    const { ctx, page } = await fresh();
    out.csp = await page.evaluate(() => { const m = document.querySelector('meta[http-equiv="Content-Security-Policy"]'); return m ? m.content : null; });
    out.no_debug = await page.evaluate(() => ({ log: typeof window.__readerLog, api: typeof window.ChartLockReader }));
    await ctx.close();
  }
  {
    const { ctx, page } = await fresh('?debug=1');
    out.debug = await page.evaluate(() => ({ log: typeof window.__readerLog, backends: window.ChartLockReader.backends, dims: [[0, 10], [NaN, 10], [5000, 3000], [3000, 3000], [-1, 5]].map(d => window.ChartLockReader.imageProblem(d[0], d[1])),
      fail_loaded: window.ChartLockReader.failureText(true, false), fail_not_loaded: window.ChartLockReader.failureText(false, false), replay_loaded: window.ChartLockReader.replayText(true), replay_not_loaded: window.ChartLockReader.replayText(false),
      backend_note_wasm: window.ChartLockReader.backendNote('wasm', 'q8'), backend_note_gpu: window.ChartLockReader.backendNote('webgpu', 'q4f16') }));
    await ctx.close();
  }
  {
    const { ctx, page } = await fresh('?debug=1&backends=webgpu:q8,wasm:q8');
    out.optin_backends = await page.evaluate(() => window.ChartLockReader.backends);
    await ctx.close();
  }
  // ---- 7. photo fingerprint fails closed (WebCrypto removed)
  {
    const { ctx, page } = await fresh('', () => { try { Object.defineProperty(window.crypto, 'subtle', { value: undefined, configurable: true }); } catch (e) { /* ignore */ } });
    await page.setInputFiles('#rd-file', SAMPLE_PNG);
    await page.click('#rd-read-btn');
    await page.waitForFunction(() => !document.getElementById('rd-error').hidden, null, { timeout: 60000 });
    out.nohash = { error: await text(page, '#rd-error'), has_form: !!(await page.$('#rd-dose')), result_hidden: await page.evaluate(() => document.getElementById('rd-result').hidden) };
    await ctx.close();
  }
  // ---- Copilot PR1 #3: "Commit my entry" re-judges the CURRENT fields (B117 reads 100 mg)
  {
    const { ctx, page } = await fresh();
    await page.click('.rd-sample[data-id="B117"]'); await page.click('#rd-read-btn');
    await page.waitForSelector('#rd-dose', { timeout: 120000 });
    await page.fill('#rd-dose', '1000'); await page.selectOption('#rd-unit', 'mg'); await page.fill('#rd-nurse', 'RN-7');
    await page.click('#rd-confirm-btn'); await page.waitForSelector('#rd-commit-btn');
    await page.fill('#rd-dose', '');                       // incomplete edit after the warning
    await page.click('#rd-commit-btn');
    out.stale = { incomplete_error: await text(page, '#rd-confirm-error'), form_still_there: !!(await page.$('#rd-dose')), audit_after_incomplete: await text(page, '#rd-audit') };
    await page.fill('#rd-dose', '1000'); await page.click('#rd-confirm-btn'); await page.waitForSelector('#rd-commit-btn');
    await page.fill('#rd-dose', '50');                     // edited to a different value after the warning
    await page.click('#rd-commit-btn');
    out.stale.audit_after_edit = await text(page, '#rd-audit');
    await ctx.close();
  }
  // ---- Copilot PR1 #5: sample bytes that differ from reader_samples.json fail closed
  {
    const { ctx, page } = await fresh();
    const other = fs.readFileSync(path.resolve(import.meta.dirname, '../../../web/samples/B101.png'));
    await page.route(/samples\/B117\.png/, r => r.fulfill({ status: 200, contentType: 'image/png', body: other }));
    await page.click('.rd-sample[data-id="B117"]'); await page.click('#rd-read-btn');
    await page.waitForFunction(() => !document.getElementById('rd-error').hidden, null, { timeout: 60000 });
    out.sample_drift = { error: await text(page, '#rd-error'), has_form: !!(await page.$('#rd-dose')), result_hidden: await page.evaluate(() => document.getElementById('rd-result').hidden) };
    await ctx.close();
  }
  // ---- G3 (1 Dec): an uploaded photo must be fingerprinted under the page CSP (connect-src has no blob:). Before the fix every
  //      upload stopped at "Photo fingerprint unavailable". Model hosts are blocked here, so the expected stop is the model, not the hash.
  {
    const { ctx, page } = await fresh();
    const blocked = []; page.on('console', m => { if (/Content Security Policy/.test(m.text())) blocked.push(m.text().slice(0, 120)); });
    await page.setInputFiles('#rd-file', path.resolve(import.meta.dirname, '../../../web/samples/B106.png'));
    await page.click('#rd-read-btn');
    await page.waitForFunction(() => !document.getElementById('rd-error').hidden, null, { timeout: 120000 });
    out.upload = { error: await text(page, '#rd-error'), csp_blocks: blocked, has_form: !!(await page.$('#rd-dose')) };
    await ctx.close();
  }
  // ---- Copilot PR1 #6: visible focus on the upload control
  {
    const { ctx, page } = await fresh();
    for (let i = 0; i < 80 && !(await page.evaluate(() => document.activeElement && document.activeElement.id === 'rd-file')); i++) await page.keyboard.press('Tab');
    out.focus = await page.evaluate(() => { const l = document.getElementById('rd-file-label'), cs = getComputedStyle(l); return { outline_style: cs.outlineStyle, outline_width: cs.outlineWidth, input_before_label: document.getElementById('rd-file').nextElementSibling === l }; });
    await ctx.close();
  }
} catch (e) { out.script_error = String(e && e.stack || e).slice(0, 1200); }
finally { await browser.close(); }
console.log(JSON.stringify(out));
process.exit(out.script_error ? 1 : 0);
