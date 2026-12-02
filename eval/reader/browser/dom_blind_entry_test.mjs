// DOM check of the RD5 blind dose entry in headless Chrome, WITHOUT the model (model hosts blocked -> labelled replay of the saved read).
//   node dom_blind_entry_test.mjs http://127.0.0.1:8765/index.html     (prints one JSON line; exit 1 on a script error)
import { chromium } from 'playwright-core';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const URL = process.argv[2] || 'http://127.0.0.1:8765/index.html';
const root = path.join(os.homedir(), 'Library/Caches/ms-playwright');
const found = fs.readdirSync(root).filter(d => d.startsWith('chromium-')).map(d => path.join(root, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).filter(p => fs.existsSync(p));
const CHROME = process.env.CHROME || found[0];
const out = {};
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route(/huggingface\.co|cdn\.jsdelivr\.net/, r => r.abort());
  const page = await ctx.newPage();
  await page.goto(URL);
  out.er_strip = await page.textContent('#strip');
  await page.click('#tab-btn-reader');
  out.reader_strip = await page.textContent('#strip');
  out.reader_strip_note = await page.textContent('#strip-note');
  await page.click('#tab-btn-sandbox');
  out.strip_back_on_other_tab = (await page.textContent('#strip')) === out.er_strip;
  await page.click('#tab-btn-reader');
  await page.click('.rd-sample[data-id="B117"]');
  await page.click('#rd-read-btn');
  await page.waitForSelector('#rd-dose', { timeout: 120000 });
  out.initial_dose_value = await page.inputValue('#rd-dose');
  out.initial_unit_value = await page.inputValue('#rd-unit');
  out.blind_note = await page.textContent('#rd-blind-note');
  out.nurse_default = await page.inputValue('#rd-nurse');
  await page.click('#rd-confirm-btn');
  out.empty_submit_error = await page.textContent('#rd-confirm-error');
  await page.fill('#rd-nurse', 'rn_demo');
  await page.fill('#rd-dose', '1000'); await page.selectOption('#rd-unit', 'mg');
  await page.click('#rd-confirm-btn');
  out.mismatch_text = await page.textContent('#rd-mismatch .rd-warn-text');
  out.mismatch_buttons = await page.$$eval('#rd-mismatch button', b => b.map(x => x.textContent));
  out.still_pending_after_mismatch = (await page.textContent('#rd-verdict')).startsWith('Not synced');
  await page.click('#rd-recheck-btn');
  out.recheck_keeps_pending = (await page.textContent('#rd-verdict')).startsWith('Not synced') && !(await page.isVisible('#rd-mismatch'));
  await page.click('#rd-confirm-btn');
  await page.click('#rd-commit-btn');
  out.after_commit = await page.textContent('#rd-verdict');
  out.audit_after_commit = await page.textContent('#rd-audit tr:last-child');
  // second pass: typing what the AI read is committed straight away
  await page.click('#rd-reset-btn');
  await page.click('.rd-sample[data-id="B117"]'); await page.click('#rd-read-btn');
  await page.waitForSelector('#rd-dose');
  await page.fill('#rd-nurse', 'rn_demo');
  await page.fill('#rd-dose', '100'); await page.selectOption('#rd-unit', 'mg');
  await page.click('#rd-confirm-btn');
  out.match_status = await page.textContent('#rd-verdict');
  out.match_audit = await page.textContent('#rd-audit tr:last-child');
  await ctx.close();
} catch (e) { out.script_error = String(e && e.stack || e).slice(0, 800); }
finally { await browser.close(); }
console.log(JSON.stringify(out));
process.exit(out.script_error ? 1 : 0);
