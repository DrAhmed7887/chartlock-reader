// Live GitHub Pages check (logged out, fresh profile): reader tab, 8 samples, real in-browser read of B117, phone screenshot.
//   node eval/reader/browser/live_pages_check.mjs [URL] [OUTDIR]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const URL = process.argv[2] || 'https://drahmed7887.github.io/chartlock-reader/';
const OUT = process.argv[3] || '.';
const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
const CHROME = process.env.CHROME || fs.readdirSync(cache).filter(d => d.startsWith('chromium-')).map(d => path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).find(p => fs.existsSync(p));
const t0 = Date.now(), s = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
page.on('pageerror', e => errors.push('pageerror: ' + String(e).slice(0, 200)));
const res = await page.goto(URL, { waitUntil: 'networkidle' });
console.log('landing', res.status(), page.url(), s());
await page.click('#tab-btn-reader');
await page.waitForFunction(() => document.querySelectorAll('#rd-samples button').length >= 8, null, { timeout: 30000 });
console.log('samples', await page.$$eval('#rd-samples button', b => b.map(x => x.textContent.trim()).join(' | ')), s());
await page.click('#rd-samples button:has-text("Tenfold dose (2)")');
await page.waitForSelector('#rd-read-btn:not([disabled])', { timeout: 30000 });
await page.click('#rd-read-btn');
await page.waitForFunction(() => {
  const r = document.getElementById('rd-result'), e = document.getElementById('rd-error');
  return (r && !r.hidden && document.getElementById('rd-read-text').textContent.trim().length > 0) || (e && !e.hidden);
}, null, { timeout: 420000, polling: 2000 });
const out = await page.evaluate(() => ({
  model: document.getElementById('rd-model-line').textContent.trim(),
  replay: !document.getElementById('rd-replay-banner').hidden,
  read: document.getElementById('rd-read-text').textContent.trim(),
  verdict: document.getElementById('rd-verdict').textContent.trim(),
  error: document.getElementById('rd-error').hidden ? '' : document.getElementById('rd-error').textContent.trim(),
}));
console.log(JSON.stringify(out), s());
await page.screenshot({ path: path.join(OUT, 'live_pages_390_B117.png'), fullPage: false });
console.log('console errors:', errors.length ? errors : 'none');
await browser.close();
