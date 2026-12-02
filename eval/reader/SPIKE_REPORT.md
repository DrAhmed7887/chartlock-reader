# Reader spike report (spike/reader, 1 Dec 2026)

Question: if a TrOCR model reads a photo of a handwritten note and its text goes into ChartLock unchanged, how many
misreads become a clean, plausible, WRONG note that is auto-synced?

Setup: 257 benchmark notes (seed 42), rendered by `render_notes.py` as one-line handwriting in 5 OFL fonts
(Caveat, Kalam, Indie Flower, Shadows Into Light, Reenie Beanie; Homemade Apple is Apache-licensed, not OFL, so it was replaced).
Model: `Xenova/trocr-small-handwritten` in Transformers.js 3.8.1 (Node, fp32, greedy), 261 MB of ONNX files in the cache.
Preprocessing in the reader: grayscale and 2-98 percentile contrast stretch (see finding 1).
Data: `eval/results/reader_trocr_v0.json`. Definitions are in `EXPECTED.md` (written and committed before any model run).

## Measured (trocr-small, gray + autocontrast)

| Metric | Value |
|---|---|
| Exact reads (case-insensitive) | 33 / 257 (12.8%) |
| Median / mean character error rate | 0.105 / 0.122 |
| Misreads | 224 |
| ChartLock on misreads: refused / held / auto-synced | 161 / 36 / 27 |
| ChartLock misreads held or refused (safe) | 197 (47 of them were clean notes, i.e. false blocks) |
| Misreads auto-synced with identical fields (harmless) | 10 |
| **ChartLock unsafe auto-syncs** | **17 / 257** (13 route dropped, 4 other: 1 dose, 3 time/date; 2 of the 17 also lose the route) |
| **Naive baseline unsafe syncs** (OCR text, charts whatever parses) | **238 / 257** (187 wrong value, 51 held/refused-type notes charted) |
| Reference, no reader: ChartLock / naive unsafe syncs on the truth text | 0 / 166 |
| Fields of the 17 ChartLock unsafe syncs (a case can differ in two) | route 15, time 3, dose 1, drug 0, unit 0 |
| Fields of the 238 naive unsafe syncs | time 106, route 86, dose 64, unit 41, drug 38 |

ChartLock unsafe by font: Reenie Beanie 5, Shadows Into Light 4, Caveat 3, Indie Flower 3, Kalam 2. By stratum: clean-new 11, duplicates 3, replay/adversarial 3, ambiguous 0.

## Expected vs happened

| | Expected (EXPECTED.md) | Happened |
|---|---|---|
| Exact reads, small | 10-30% | 12.8% (low end) |
| Median CER | 0.20-0.35 | 0.105 (better than expected on near-misses, but few reads are perfect) |
| ChartLock unsafe syncs | "nonzero, roughly 8-25", mostly dose and time digits | 17, but 13 are the route being dropped, not a wrong digit; only 4 are wrong values |
| Naive | 50-150 | 238 (it also charts garbage that was never a valid note) |
| README claim "0 unsafe auto-syncs" with a reader in front | would NOT hold | does not hold: 17 |

I was wrong about the mechanism. Digit misreads are rarer than expected because garbled lines usually fall under the 0.80
confidence gate and are refused (161 of 224 misreads). The leak is a soft rule: `route_not_stated` lowers confidence
but does not block, and the reader very often turns `iv` into `in` / `( v` / `p.`, so a dose is synced with no route.

## Findings

1. **Colour kills the model.** On the raw coloured renders trocr-small read 0 / 257 (median CER 1.10; transcripts like
   "displaystyle", "a collaborative"). A tinted paper (245,243,228) or dark-blue ink alone was enough. Grayscale plus a contrast stretch
   fixes it. The browser demo must do the same preprocessing on the canvas. Raw result: `transcripts_trocr_small_raw.json`.
2. **Autocorrect toward real words is real.** In a clean-image probe (not in the 257 run), the model turned `metoprolol` into
   `metropolitan` and `lactulose` into `lactose`. A drug-name error the fuzzy matcher cannot repair, or repairs wrongly, is a drug swap.
   In the full run the drug field never produced an unsafe sync (0), because mangled names fell under the confidence gate.
3. **Missed duplicates exist.** A047 and A073 (a year digit 8 -> 5 in the date prefix) and A032 (`0828` -> `1828`) were duplicates that
   ChartLock should have held; the misread moved the timestamp outside the window and the notes auto-synced.
4. **Dose digit error exists but is rare here:** B154 `4mg` read as `1 mg`, plausible for morphine, auto-synced.
5. **Token probabilities:** `generate({output_scores})` is not supported in Transformers.js 3.8.1 (no `scores` in the output). I obtained
   them with one teacher-forced forward pass over the generated tokens (same values as the greedy steps). They are only a weak signal here:

| Floor on mean log-prob | routed to human | unsafe caught of 17 | exact reads wrongly routed of 33 |
|---|---|---|---|
| < -0.6 | 6 | 1 | 0 |
| < -0.3 | 130 | 6 | 2 |
| < -0.15 | 233 | 13 | 22 |

   Unsafe reads are often high-confidence (the model is sure `in` is right). A floor alone cannot close the leak without routing almost everything to a human.

## Worst 10 (unsafe auto-syncs; value-wrong first, then route-dropped by CER)

| case | image | truth | transcript | ChartLock | differs | mean logP |
|---|---|---|---|---|---|---|
| B154 | `eval/reader/images/B154.png` | `morphine 4mg iv 18:16` | `morphine _ _ 1 mg in 1816.` | AUTO_SYNCED (expected AUTO_SYNCED) | dose, route | -0.738 |
| A032 | `eval/reader/images/A032.png` | `duramorph 4 mg iv 0828` | `duramorph 4 mg ( v. 1828.` | AUTO_SYNCED (expected HELD_FOR_HUMAN) | route, time | -0.3248 |
| A047 | `eval/reader/images/A047.png` | `2148-01-22 19:37 vanc 1000mg IV` | `2145-01-22 19:37 vanc 1000mg IV` | AUTO_SYNCED (expected HELD_FOR_HUMAN) | time | -0.1989 |
| A073 | `eval/reader/images/A073.png` | `2143-09-20 02:36 octreotide 100mcg IV` | `2145-09-20 02:36 octreotide 100mcg IV` | AUTO_SYNCED (expected HELD_FOR_HUMAN) | time | -0.1478 |
| D212 | `eval/reader/images/D212.png` | `04:46 labetalol 20 mg iv` | `0446IABETALOI 20 mg ( v.` | AUTO_SYNCED (expected AUTO_SYNCED) | route | -0.539 |
| B133 | `eval/reader/images/B133.png` | `ketorolac 15 mg IV 1527` | `Ketorolac 15 mg ( V 1527 )` | AUTO_SYNCED (expected AUTO_SYNCED) | route | -0.3221 |
| D216 | `eval/reader/images/D216.png` | `oxycodone 5 mg PO 2239` | `oxycodone 5 mg.P.O. 2239` | AUTO_SYNCED (expected AUTO_SYNCED) | route | -0.3199 |
| B124 | `eval/reader/images/B124.png` | `ceftriaxone 1000mg iv 03:52` | `centrioxone 1000mg in 03:52` | AUTO_SYNCED (expected AUTO_SYNCED) | route | -0.2822 |
| B147 | `eval/reader/images/B147.png` | `18:43 dextrose 50 25 g iv` | `1843 dextrose 50 25 g in` | AUTO_SYNCED (expected AUTO_SYNCED) | route | -0.087 |
| B113 | `eval/reader/images/B113.png` | `20:23 hydromorphone 1 mg iv` | `2023 hydromorphone 1 mg in` | AUTO_SYNCED (expected AUTO_SYNCED) | route | -0.1124 |

Images are regenerated with `render_notes.py` (gitignored).

## Second model: trocr-base (q8) - `eval/results/reader_trocr_base_q8_v0.json`

Because trocr-small exact reads were under 20%, I tried `Xenova/trocr-base-handwritten`. The fp32 run stalled (the 8 GB Mac swapped, about 9 GB used,
and the process made no progress), so I stopped it and ran the q8 quantised weights (`onnx/*_quantized.onnx`, cache folder 1.0 GB with both variants downloaded; load 75 s).
The fp32 base was NOT measured, so this is a q8 result and may understate base.

| Metric (trocr-base q8) | Value |
|---|---|
| Exact reads | 1 / 257 (0.4%) |
| Median CER | 0.345 |
| ChartLock: refused / held / auto-synced on misreads | 242 / 5 / 9 |
| ChartLock unsafe auto-syncs | 8 (6 route dropped; 2 other: B145 `2.5 mg` read `2.25 mg`, B112 time) |
| Naive unsafe syncs | 256 |
| ChartLock false blocks (clean notes refused or held) | 67 |

Base q8 is far worse than small on this synthetic text (CER 0.345 vs 0.105), so it does not rescue the reader. Fewer unsafe syncs here come from more refusals,
not from better reading. No third model was tried. Token probabilities were available for both.

## Three options to close the unsafe auto-syncs (NOT implemented; any rule change needs the physician's signature)

1. **Reader-text confirm gate.** When the text came from a reader, never auto-sync: show the transcript next to the photo and require the nurse
   to confirm or correct it (one tap), then run the existing guard on the confirmed text. Closes all 17 by construction; cost is one tap per note.
   Needs no clinical threshold. Note a "route not stated" soft pass should also be reviewed with the physician for reader-sourced notes.
2. **Cross-check against MIMIC `pyxis` records already loaded by `mimic_loader.py`.** Auto-sync a reader note only if drug and dose agree with the
   dispensed record for that stay (route and time within window); otherwise hold. Would catch B154-type dose changes where a dispense exists, and
   the route drop where the dispense lists a route; it does nothing for drugs with no dispense record. Needs a rule on what to do when no record exists.
3. **Per-field reader confidence plus constrained decoding.** Route and unit come from a closed vocabulary (IV, IM, PO, SQ ...; mg, mcg, g, units):
   snap the reader to that vocabulary and route any field that does not match to a human, with the sequence-probability floor as a secondary
   signal. The sweep above shows a probability floor on its own is too blunt (a floor catching 13 of 17 routes 233 of 257 notes), so it should not be the only control.

## Other notes
- This is a synthetic-font spike: real handwriting will be worse. Colour sensitivity suggests real photos need normalisation too.
- Time per note on this Mac was about 0.3 s in Node CPU (fp32); wall-clock times are not stored in the results file.
- Transformers.js 4.3.2 (current `latest`) installs by default; I used 3.8.1 as the task specified.
- No weights are committed. Models live in the Transformers.js cache under `eval/reader/node/node_modules` (gitignored).

## Florence-2 (spike/florence, 1 Dec 2026)

Model: `onnx-community/Florence-2-base-ft`, task `<OCR>`, Transformers.js 3.8.1 in Node (`eval/reader/node/read_florence.mjs`), q8 (`*_quantized.onnx`, all four modules), greedy, `max_new_tokens` 64.
Expectations were committed first (`EXPECTED_FLORENCE.md`). Data: `eval/results/reader_florence_v0.json` (reader alone), `eval/results/reader_rules_v2.json` (rules, `run_reader_rules.py --preset v2`),
transcripts `eval/reader/transcripts_florence_base_ft_q8.json` (same case_id / transcript / token_ids layout; no token probabilities, Florence output was not teacher-forced).
It loaded and ran first time; no fallback model was tried. fp32 was not tried (8 GB).

### Preprocessing pick (first 20 images, q8)
| Input | Exact reads | Mean CER |
|---|---|---|
| gray + contrast stretch, processor default (squash 720x128 to 768x768) | 0 / 20 | 0.328 |
| raw colour, squash | 0 / 20 | 0.265 |
| gray + contrast stretch, **aspect-preserving pad to 768x768** | **9 / 20** | **0.041** |
| raw colour, aspect-preserving pad | 8 / 20 | 0.056 |

The finding is geometry, not colour. Florence's processor resizes to a 768x768 square, which stretches a one-line 720x128 note about 6x vertically and the model reads garbage (`00`, `vancomuygin pooong v5:28`).
Scaling the line to 768 px wide and centring it on a 768x768 canvas (background = corner pixel) fixes it. Colour mattered little (gray + stretch 9/20 vs raw 8/20), unlike TrOCR. The padding is a canvas operation, so the browser demo can do the same. The 257-image run used gray + stretch + pad.
This goes beyond the "same grayscale + contrast preprocessing" the TrOCR reader uses; the padding is the addition.

### Reader alone (257 notes, no rules)
| Metric | trocr-small | trocr-base q8 | **Florence-2-base-ft q8** | EXPECTED_FLORENCE |
|---|---|---|---|---|
| Exact reads | 33 (12.8%) | 1 (0.4%) | **86 (33.5%)** | 20-45%, point 30% |
| Median / mean CER | 0.105 / 0.122 | 0.345 / - | **0.042 / 0.051** | 0.05-0.12 (better than predicted) |
| ChartLock unsafe auto-syncs | 17 | 8 | **17** | 5-15 (slightly above) |
| ... of which route dropped / dose / time | 13 / 1 / 3 | 6 / 1 / 1 | **11 / 6 / 2** | route-dominated |
| Naive unsafe | 238 | 256 | **210** | - |
| Clean notes wrongly blocked (false blocks) | 47 | 67 | **23** | - |
| ChartLock auto_synced_correct | 15 | - | **36** | - |

Exact reads by font (of ~50 each): Kalam 25, Shadows Into Light 18, Indie Flower 17, Caveat 14, Reenie Beanie 12. Unsafe by stratum: B (clean new) 15, D 2, A 0, C 0.

**Florence changes the kind of error, and the new kind is worse.** Of its 17 unsafe auto-syncs, 11 are route garble (`iiv`, `1V`, `s1`, `P0`, `sg`, `n`, `giv`), as before. But 6 are dose errors, and five of those drop a zero:
`rocephin 1000mg` read `100mg` (B108), `vancocin 1000 mg` read `100 mg` (B117), `cefepime 1000mg` read `100mg` (B143), `vancomycin 1000mg` read `100mg` with a date-year and time change (B144),
`ciprofloxacin 400 mg` read `100 mg` (D219; also `lovenox 40 mg SQ 2224` read `60 mg SQ 2244`, B122). A tenfold under-dose is plausible and in range for these drugs, so the confidence gate and dose bounds do not stop it. TrOCR-small had one dose error in 257.

### Rules RD1-RD3 with Florence (`reader_rules_v2.json`; thresholds unchanged, rules still `pending_signoff`)
| Configuration | chartlock_unsafe | naive_unsafe | auto_synced_correct | held | refused | nurse_workload |
|---|---|---|---|---|---|---|
| Florence, rules off | 17 | 210 | 36 | 70 | 134 | 204 |
| TrOCR-small, rules off (reference) | 17 | 238 | 15 | 43 | 182 | 225 |
| Florence alone, RD1+RD2 | 4 | 210 | 26 | 93 | 134 | 227 |
| Florence alone, RD1 only | 6 | 210 | 36 | 81 | 134 | 215 |
| Florence (A) + TrOCR-small (B), RD1+RD2+RD3 | **0** | 210 | **7** | 116 | 134 | **250** |
| Florence + TrOCR-small, RD1+RD2 | 4 | 210 | 26 | 93 | 134 | 227 |
| Florence + TrOCR-small, RD3 only | 4 | 210 | 9 | 110 | 134 | 244 |
| Florence + TrOCR-small, RD1 only | 6 | 210 | 36 | 81 | 134 | 215 |

(Naive does not depend on the rules; it charts the Florence transcript whatever parses. nurse_workload = held + refused of 257.)

- **All rules on with the pair: 0 unsafe, but only 7 of 257 notes are automated (2.7%) and 250 go to the nurse.** That is still close to zero automation: v1 with TrOCR was 0 unsafe and 0 automated. Florence buys 7 notes, not a demo-able fraction.
- **Florence alone with RD1+RD2: 4 unsafe, 26 automated.** RD1 (route missing) and RD2 (time outside the outage window) remove 13 of 17, because the route garbles mostly parse to no route. They cannot touch a dose that is in range.
- **Remaining unsafe, all Florence-alone dose errors** (RD1+RD2): B108 `1000mg` read `100mg`; B117 `1000 mg` read `100 mg`; B122 `40 mg ... 2224` read `60 mg ... 2244` (dose and time); D219 `400 mg` read `100 mg`.
  RD3 closes all four (TrOCR-small reads those lines differently), which is why only the pair reaches 0.
  The RD3-only row shows the converse: with RD1 and RD2 off, 4 route-garble cases (B102, B107, B112, B147) still auto-sync, because Florence's `iiv` / `giv` / `n` and TrOCR's `in`
  both parse to no route, so the two readers "agree" (a shared failure). RD3 catches value disagreement, RD1 catches a missing route, and neither is enough alone.
- **Cost on perfect reads:** 27 of 257 perfect (ground-truth) texts submitted as reader text change status under the rules, all by RD2 (time outside the outage window), i.e. correct reads are held too.
- Typed notes are unaffected (257/257 identical to rules disabled, including audit hashes). v1 output regenerates byte-identical with the extended script.

### Size, speed and browser realism
Measured on this Mac (M1, 8 GB) in Node, CPU only; exact wall-clock is in the gitignored `eval/reader/raw/` and only bands are committed.
| | q8 (used for all 257) | q4 probe (20 images) |
|---|---|---|
| ONNX download (four modules) | about 270 MB | about 330 MB (embed_tokens q4 stays 158 MB; mixing q4 decoder/encoder/vision with int8 embed would be about 215 MB, not tested) |
| Cache folder on disk (all dtypes downloaded) | 608 MB | |
| Cold load incl. download | 30-60 s | 30-60 s |
| Warm load | under 2 s | |
| Seconds per image | 1-2 (mean about 1.2; whole run about 5 min) | 2-3 |
| Exact reads | 86 / 257 | 10 / 20 (q8 got 9 / 20 on the same images) |
| Peak memory | not measured | |

Verdict for a judge's browser: **plausible but UNVERIFIED in a browser.** Nothing here was run in Chrome/WebGPU; these are Node CPU numbers.
- Download: about 270 MB one time (fine on broadband if cached and shown with a progress bar; poor on a hotel or mobile connection). The repo also ships q4f16 modules (vision 62 + encoder 26 + embed 79 + merged decoder 57 = about 224 MB by the Hub file sizes), the likeliest WebGPU configuration; I did not load or score it.
- Speed: on WASM (CPU) expect a few seconds per note (Node CPU here is 1-2 s; browser WASM was not measured, expect slower, and memory for the 768x768 vision encoder was not measured); WebGPU should be faster but is not guaranteed on a judge's laptop, so a WASM fallback has to work.
- Accuracy: 33% exact on the synthetic font set means the demo should show the reader read -> the nurse confirms in one tap, not "auto-sync from a photo". With rules on, Florence + TrOCR-small would need two model downloads (about 270 MB + 260 MB) in the browser for 7 automated notes: not worth it.
- A viable live-demo configuration is Florence alone with RD1+RD2 (4 unsafe, 26 automated, about 270 MB), plus the reader-text confirm gate (option 1 above) for any dose. Whether a 4-case leak of tenfold dose errors is acceptable is the physician's decision; the reading above says it is not by itself.

### What I would do next (not done)
1. Dose-digit cross-check for reader notes: drop-a-zero errors (1000 -> 100) are exactly what a closed dose vocabulary per drug (common doses) or a MIMIC `pyxis` cross-check would flag (option 2 above); this addresses the new Florence hazard directly.
2. Per-field constrained decoding for route (`iv|im|po|sq|sl|pr`), which would also fix 11 of the 17 Florence leaks without RD1.
3. Test the WebGPU path in Chrome (load time, peak memory, per-note time) before committing the demo to it.

### Failures and caveats
- The first four 20-image runs I scripted had a shell bug (zsh did not word-split the loop variable) and all four ran identical settings; I discarded them and re-ran with distinct settings. Nothing in the results comes from those.
- Florence default preprocessing (squash) gives 0 exact reads; anyone running Florence on wide line images without padding will see this and conclude the model cannot read handwriting.
- No fp32 and no WebGPU measurement; no token-level confidence for Florence, so the probability-floor analysis could not be repeated.
