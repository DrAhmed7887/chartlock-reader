// Are the pixels the model sees identical in Node and in the browser? SHA-256 of the 768x768x3 output of web/reader_preproc.mjs, per parity image:
// Node path = sharp decode (transformers.js RawImage.read) -> rgba(); browser path = <img> decode -> canvas getImageData. No model is loaded.
//   (http.server on 8765)   node check_pixels_v2.mjs
import { chromium } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HERE = path.resolve(import.meta.dirname), ROOT = path.resolve(HERE, '..', '..', '..');
const CHROME = process.env.CHROME || path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const ids = JSON.parse(execFileSync('python3', [path.join(HERE, 'parity_ids.py')], { encoding: 'utf8' }));
const M = await import(pathToFileURL(path.join(ROOT, 'web/reader_preproc.mjs')).href);
const { RawImage } = await import(pathToFileURL(path.join(ROOT, 'eval/reader/node/node_modules/@huggingface/transformers/src/transformers.js')).href);
const sha = b => crypto.createHash('sha256').update(Buffer.from(b)).digest('hex');
const nodeHash = {};
for (const id of ids) { const r = (await RawImage.read(path.join(ROOT, 'eval/reader/images', id + '.png'))).rgba(); nodeHash[id] = sha(M.preprocessRGBA(r.data, r.width, r.height)); }
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await (await browser.newContext()).newPage();
await page.goto('http://127.0.0.1:8765/index.html');
const browserHash = {};
for (const id of ids) {
  const b64 = fs.readFileSync(path.join(ROOT, 'eval/reader/images', id + '.png')).toString('base64');
  browserHash[id] = await page.evaluate(async (b64) => {
    const M = await import('./reader_preproc.mjs');
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    const rgb = M.preprocessRGBA(d, c.width, c.height);
    const h = await crypto.subtle.digest('SHA-256', rgb);
    return Array.from(new Uint8Array(h)).map(v => v.toString(16).padStart(2, '0')).join('');
  }, b64);
}
await browser.close();
const same = ids.filter(id => nodeHash[id] === browserHash[id]);
const res = { n: ids.length, identical_pixels: same.length, differing_ids: ids.filter(id => !same.includes(id)) };
fs.writeFileSync(path.join(HERE, 'pixel_check_v2.json'), JSON.stringify({ ...res, node_sha256: nodeHash, browser_sha256: browserHash }, null, 1) + '\n');
console.log(JSON.stringify(res));
