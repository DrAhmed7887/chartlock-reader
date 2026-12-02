// Logs every host the page talks to during one live read (no CSP involved): used to write the Content-Security-Policy.
import { chromium } from 'playwright-core';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
const root = path.join(os.homedir(), 'Library/Caches/ms-playwright');
const found = fs.readdirSync(root).filter(d => d.startsWith('chromium-')).map(d => path.join(root, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).filter(p => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: process.env.CHROME || found[0], headless: true });
const hosts = {}; const out = { console: [] };
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('request', r => { const u = new URL(r.url()); const k = u.protocol + '//' + u.host + ' [' + r.resourceType() + ']'; hosts[k] = (hosts[k] || 0) + 1; });
  page.on('console', m => { if (/Content Security|CSP|Refused/i.test(m.text())) out.console.push(m.text().slice(0, 300)); });
  page.on('worker', w => { out.worker = (out.worker || []).concat(w.url().slice(0, 120)); });
  await page.goto(process.argv[2]);
  await page.click('#tab-btn-reader');
  await page.click('.rd-sample[data-id="B101"]'); await page.click('#rd-read-btn');
  await page.waitForFunction(() => window.__readerLog && window.__readerLog.length >= 1 || !document.getElementById('rd-error').hidden, null, { timeout: 900000, polling: 1000 });
  out.log = await page.evaluate(() => window.__readerLog); out.error = await page.evaluate(() => document.getElementById('rd-error').textContent);
  out.model_line = await page.evaluate(() => document.getElementById('rd-model-line').textContent);
  await ctx.close();
} catch (e) { out.script_error = String(e).slice(0, 500); }
finally { await browser.close(); }
out.hosts = hosts;
console.log(JSON.stringify(out, null, 1));
