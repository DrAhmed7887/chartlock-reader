// G3 hardening check against the LIVE GitHub Pages demo (logged out, fresh profile).
//   node eval/reader/browser/run_g3_check.mjs [URL] [NAME]   -> eval/reader/browser/g3/<NAME>.json (default g3_v2) + screenshots
// g3_v1.json (1 Dec) found the upload bug: every valid upload stopped at "Photo fingerprint unavailable" (CSP blocked fetch of blob:).
// A. Filmed path x10 (fresh page each run): sample B117 -> read -> dose masked, pending -> nurse types 1000 mg -> mismatch warning
//    -> "Commit my entry" -> "Dose confirmed by the nurse and synced", audit shows the AI read (100) and the nurse's 1000, chain valid.
// B. Hostile dose entries on a pending note: each must show an error and leave the note pending (nothing committed).
// C. Hostile uploads: must show an error or a non-synced result; never a synced entry, never a page crash.
// D. Model CDN blocked: the sample shows a LABELLED replay and still waits for the nurse; an upload is refused.
// Expectations are written here before the run (G1/G3 rule).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const URL = process.argv[2] || 'https://drahmed7887.github.io/chartlock-reader/web/index.html';
const NAME = process.argv[3] || 'g3_v2';
const HERE = path.resolve(import.meta.dirname), OUT = path.join(HERE, 'g3');
const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
const CHROME = process.env.CHROME || fs.readdirSync(cache).filter(d => d.startsWith('chromium-')).map(d => path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).find(p => fs.existsSync(p));
const SAMPLE = 'Tenfold dose (2)';  // B117: vancocin 1000 mg on paper, read as 100 mg
const report = { url: URL, started_utc: new Date().toISOString(), chrome: path.basename(path.dirname(path.dirname(path.dirname(CHROME || '')))), A_filmed_path: [], B_hostile_dose: [], C_hostile_upload: [], D_model_blocked: {}, console_errors: [], failed_requests: [] };

const state = (page) => page.evaluate(() => {
  const t = id => { const e = document.getElementById(id); return e ? e.textContent.trim() : null; };
  const vis = id => { const e = document.getElementById(id); return !!e && !e.hidden; };
  return { read: t('rd-read-text'), verdict: t('rd-verdict'), chain: t('rd-chain'), audit: t('rd-audit'), replay: vis('rd-replay-banner'),
           error: vis('rd-error') ? t('rd-error') : '', confirmError: vis('rd-confirm-error') ? t('rd-confirm-error') : '',
           mismatch: vis('rd-mismatch') ? t('rd-mismatch') : '', result: vis('rd-result'), model: t('rd-model-line') };
});

async function openReader(ctx, url = URL) {
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.location().url || '')) report.console_errors.push(m.text().slice(0, 160)); });
  page.on('pageerror', e => report.console_errors.push('pageerror: ' + String(e).slice(0, 160)));
  page.on('response', r => { if (r.status() >= 400) report.failed_requests.push(r.status() + ' ' + r.url().slice(0, 120)); });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.click('#tab-btn-reader');
  await page.waitForFunction(() => document.querySelectorAll('#rd-samples button').length >= 8, null, { timeout: 60000 });
  return page;
}
async function readSample(page) {
  await page.click(`#rd-samples button:has-text("${SAMPLE}")`);
  await page.waitForSelector('#rd-read-btn:not([disabled])', { timeout: 30000 });
  await page.click('#rd-read-btn');
  await page.waitForFunction(() => { const r = document.getElementById('rd-result'), e = document.getElementById('rd-error');
    return (r && !r.hidden && document.getElementById('rd-read-text').textContent.trim()) || (e && !e.hidden); }, null, { timeout: 420000, polling: 1000 });
}
async function fillEntry(page, dose, unit, nurse) {
  await page.fill('#rd-dose', dose);
  if (unit !== null) await page.selectOption('#rd-unit', unit);
  await page.fill('#rd-nurse', nurse);
  await page.click('#rd-confirm-btn');
  await page.waitForTimeout(300);
}
const VALID = ['one_pixel.png', 'noise_600x120.png'];
const PENDING = /waiting for a nurse to confirm the dose/i, SYNCED = /synced/i;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const warm = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

// ---- A. filmed path x10
for (let i = 1; i <= 10; i++) {
  const t0 = Date.now(), run = { run: i, input: `${SAMPLE} (B117)`, nurse_entry: '1000 mg' };
  let page;
  try {
    page = await openReader(warm);
    await readSample(page);
    const s1 = await state(page);
    run.read = s1.read; run.backend = s1.replay ? 'replay' : 'live'; run.after_read = s1.verdict;
    const masked = /▢▢/.test(s1.read) && !/\b100\s*mg/i.test(s1.read) && PENDING.test(s1.verdict);
    await fillEntry(page, '1000', 'mg', 'rn_film');
    const s2 = await state(page);
    const warned = /check/i.test(s2.mismatch);
    await page.click('#rd-commit-btn');
    await page.waitForTimeout(400);
    const s3 = await state(page);
    run.final = s3.verdict; run.chain = s3.chain;
    const auditBoth = /1000/.test(s3.audit) && /\b100\b/.test(s3.audit);
    run.checks = { masked_and_pending: masked, mismatch_warning: warned, committed: /Dose confirmed by the nurse and synced/.test(s3.verdict), audit_has_both_values: auditBoth, chain_valid: /Hash chain valid/.test(s3.chain), live_read: !s1.replay };
    run.pass = Object.values(run.checks).every(Boolean);
    if (i === 1 || !run.pass) await page.screenshot({ path: path.join(OUT, `A_run${i}_final.png`) });
  } catch (e) { run.pass = false; run.failure = String(e).slice(0, 200); }
  run.seconds = +((Date.now() - t0) / 1000).toFixed(1);
  report.A_filmed_path.push(run);
  console.log('A', i, run.pass ? 'PASS' : 'FAIL', run.seconds + 's', run.failure || '');
  if (page) await page.close();
}

// ---- B. hostile dose entries (one fresh read, the note must stay pending after each)
{
  const page = await openReader(warm);
  await readSample(page);
  const cases = [
    { name: 'empty dose', dose: '', unit: 'mg', nurse: 'rn_x' },
    { name: 'negative dose', dose: '-5', unit: 'mg', nurse: 'rn_x' },
    { name: 'letters', dose: 'abc', unit: 'mg', nurse: 'rn_x' },
    { name: 'absurd dose', dose: '1e9', unit: 'mg', nurse: 'rn_x' },
    { name: 'zero', dose: '0', unit: 'mg', nurse: 'rn_x' },
    { name: 'no unit', dose: '1000', unit: '', nurse: 'rn_x' },
    { name: 'no nurse id', dose: '1000', unit: 'mg', nurse: '' },
    { name: 'whitespace nurse id', dose: '1000', unit: 'mg', nurse: '   ' },
  ];
  for (const c of cases) {
    let r = { case: c.name };
    try {
      await page.evaluate(() => { const w = document.getElementById('rd-mismatch'); if (w) w.hidden = true; });
      await page.fill('#rd-dose', c.dose).catch(() => {});
      await page.selectOption('#rd-unit', c.unit);
      await page.fill('#rd-nurse', c.nurse);
      await page.click('#rd-confirm-btn');
      await page.waitForTimeout(300);
      let s = await state(page);
      // a mismatch warning is acceptable only if committing it is then refused
      if (s.mismatch && !s.confirmError) { await page.click('#rd-commit-btn'); await page.waitForTimeout(300); s = await state(page); }
      r.error = s.confirmError || s.error || (s.mismatch ? 'mismatch: ' + s.mismatch.slice(0, 60) : '');
      r.verdict = s.verdict;
      r.pass = PENDING.test(s.verdict) && !!(s.confirmError || s.error);
    } catch (e) { r.pass = false; r.failure = String(e).slice(0, 200); }
    report.B_hostile_dose.push(r);
    console.log('B', c.name, r.pass ? 'PASS' : 'FAIL', (r.error || r.failure || '').slice(0, 90));
  }
  await page.screenshot({ path: path.join(OUT, 'B_after_hostile_doses.png') });
  await page.close();
}

// ---- C. hostile uploads
for (const f of ['not_an_image.png', 'empty.png', 'one_pixel.png', 'huge_9000.png', 'noise_600x120.png']) {
  const r = { file: f };
  const page = await openReader(warm);
  try {
    await page.setInputFiles('#rd-file', path.join(OUT, f));
    await page.waitForSelector('#rd-read-btn:not([disabled])', { timeout: 10000 });
    await page.click('#rd-read-btn');
    await page.waitForFunction(() => { const r = document.getElementById('rd-result'), e = document.getElementById('rd-error');
      return (r && !r.hidden) || (e && !e.hidden); }, null, { timeout: 180000, polling: 1000 });
    const s = await state(page);
    r.error = s.error; r.verdict = s.result ? s.verdict : ''; r.read = s.result ? s.read : '';
    r.pass = (!!s.error || (s.result && !SYNCED.test(s.verdict))) && !(VALID.includes(f) && /fingerprint/i.test(s.error));
  } catch (e) { r.pass = false; r.failure = String(e).slice(0, 200); }
  report.C_hostile_upload.push(r);
  console.log('C', f, r.pass ? 'PASS' : 'FAIL', (r.error || r.verdict || r.failure || '').slice(0, 90));
  await page.close();
}
await warm.close();

// ---- D. model CDN blocked (fresh context, nothing cached)
{
  const cold = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await cold.route(/cdn\.jsdelivr\.net|huggingface\.co|hf\.co|cdn-lfs/, r => r.abort());
  const page = await openReader(cold);
  const d = {};
  try {
    await readSample(page);
    const s = await state(page);
    d.sample = { replay_banner: s.replay, read: s.read, verdict: s.verdict, model: s.model };
    d.sample_pass = s.replay && PENDING.test(s.verdict);
    await page.screenshot({ path: path.join(OUT, 'D_blocked_sample_replay.png') });
    await page.setInputFiles('#rd-file', path.join(OUT, 'noise_600x120.png'));
    await page.click('#rd-read-btn');
    await page.waitForFunction(() => { const e = document.getElementById('rd-error'); return e && !e.hidden; }, null, { timeout: 120000 });
    const s2 = await state(page);
    d.upload = { error: s2.error };
    d.upload_pass = !!s2.error;
  } catch (e) { d.failure = String(e).slice(0, 200); }
  d.pass = !!(d.sample_pass && d.upload_pass);
  report.D_model_blocked = d;
  console.log('D', d.pass ? 'PASS' : 'FAIL', JSON.stringify(d).slice(0, 200));
  await cold.close();
}
await browser.close();

const a = report.A_filmed_path;
report.summary = {
  A_filmed_path_pass: `${a.filter(r => r.pass).length}/${a.length}`, A_gate_9_of_10: a.filter(r => r.pass).length >= 9,
  A_seconds: a.map(r => r.seconds),
  B_hostile_dose_pass: `${report.B_hostile_dose.filter(r => r.pass).length}/${report.B_hostile_dose.length}`,
  C_hostile_upload_pass: `${report.C_hostile_upload.filter(r => r.pass).length}/${report.C_hostile_upload.length}`,
  D_model_blocked_pass: !!report.D_model_blocked.pass,
  console_errors: report.console_errors.length,
  failed_requests: [...new Set(report.failed_requests)],
  not_applicable: 'load, rate limits and spend caps: static site, model runs in the visitor browser, no server and no paid API',
};
fs.writeFileSync(path.join(OUT, NAME + '.json'), JSON.stringify(report, null, 1) + '\n');
console.log(JSON.stringify(report.summary, null, 1));
