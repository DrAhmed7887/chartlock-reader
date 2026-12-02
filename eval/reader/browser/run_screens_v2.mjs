// Re-shoot (v2): B117 (tenfold sample) through the blind dose entry: empty box, mismatch warning, audit; live read (headless Chrome, WASM q8)
// and the labelled replay fallback (model hosts blocked). Phone 390 and laptop 1280. Output: v2/*.png + v2/screens_log.json.
//   (http.server on 8765)   node run_screens_v2.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HERE = path.resolve(import.meta.dirname), OUT = path.join(HERE, 'v2');
const CHROME = process.env.CHROME || path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const LIVE_ID = process.env.LIVE_ID || 'B117', TYPED = process.env.TYPED || '1000', FALLBACK = process.env.FALLBACK !== '0';
const URL = 'http://127.0.0.1:8765/index.html?backends=wasm:q8';
const log = { started: new Date().toISOString(), live: {}, fallback: {} };
const SIZES = { phone_390: { width: 390, height: 844 }, laptop_1280: { width: 1280, height: 900 } };
let CUR = 'B117';
async function shoot(page, name) {
  for (const [k, v] of Object.entries(SIZES)) {
    await page.setViewportSize(v);
    await page.evaluate(() => { const e = document.querySelector('#rd-action'); if (e) e.scrollIntoView({ block: 'center' }); });
    await page.screenshot({ path: path.join(OUT, `${k}_${CUR}_${name}.png`), fullPage: true });
  }
}
async function flow(page, tag, typed) {
  const L = log[tag];
  L.status_before = await page.textContent('#rd-verdict');
  L.ai_read_text = await page.textContent('#rd-read-text');
  L.read_meta = await page.textContent('#rd-read-meta');
  L.dose_box_initial = await page.inputValue('#rd-dose');
  L.unit_initial = await page.inputValue('#rd-unit');
  L.ai_read_label = await page.textContent('#rd-ai-read');
  await shoot(page, '1_blind_empty');
  await page.fill('#rd-dose', typed.dose); await page.selectOption('#rd-unit', typed.unit);
  await page.click('#rd-confirm-btn');
  L.mismatch_text = await page.textContent('#rd-mismatch .rd-warn-text');
  await shoot(page, '2_mismatch_warning');
  await page.click('#rd-commit-btn');
  L.verdict_after = await page.textContent('#rd-verdict');
  L.audit_last = await page.textContent('#rd-audit tr:last-child');
  L.chain = await page.textContent('#rd-chain');
  await page.evaluate(() => document.querySelector('#rd-audit').scrollIntoView({ block: 'center' }));
  await shoot(page, '3_audit_both_values');
}
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  let ctx = await browser.newContext({ viewport: SIZES.laptop_1280 });
  let page = await ctx.newPage();
  await page.goto(URL); await page.click('#tab-btn-reader');
  CUR = LIVE_ID;
  await page.click(`.rd-sample[data-id="${LIVE_ID}"]`); await page.click('#rd-read-btn');
  await page.waitForFunction(() => window.__readerLog.length >= 1 || !document.getElementById('rd-error').hidden, null, { timeout: 600000, polling: 500 });
  const entry = await page.evaluate(() => window.__readerLog[0] || null);
  log.live.entry = entry;
  if (entry && !entry.replay && entry.status === 'PENDING_DOSE_CONFIRM') await flow(page, 'live', { dose: TYPED, unit: 'mg' });
  else { log.live.note = 'live read did not end in PENDING_DOSE_CONFIRM'; await shoot(page, 'live_not_pending'); }
  await ctx.close();
  if (FALLBACK) {
  CUR = 'B117';
  // fallback: model hosts blocked -> labelled replay of the saved read (100 mg for B117)
  ctx = await browser.newContext({ viewport: SIZES.phone_390 });
  await ctx.route(/huggingface\.co|cdn\.jsdelivr\.net/, r => r.abort());
  page = await ctx.newPage();
  await page.goto(URL); await page.click('#tab-btn-reader');
  await page.click('.rd-sample[data-id="B117"]'); await page.click('#rd-read-btn');
  await page.waitForSelector('#rd-dose', { timeout: 120000 });
  log.fallback.banner = await page.textContent('#rd-replay-banner');
  log.fallback.banner_visible = await page.isVisible('#rd-replay-banner');
  await flow(page, 'fallback', { dose: '1000', unit: 'mg' });
  await ctx.close();
  }
} catch (e) { log.script_error = String(e && e.stack || e).slice(0, 1200); }
finally { await browser.close(); }
log.finished = new Date().toISOString();
fs.writeFileSync(path.join(OUT, FALLBACK ? 'screens_log.json' : `screens_log_live_${LIVE_ID}.json`), JSON.stringify(log, null, 1) + '\n');
console.log(JSON.stringify({ live: log.live, fallback: log.fallback, err: log.script_error }).slice(0, 2500));
