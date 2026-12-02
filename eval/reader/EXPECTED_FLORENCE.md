# Expectations, written before any Florence-2 run (spike/florence, 1 Dec 2026)

Question: does `onnx-community/Florence-2-base-ft` (task `<OCR>`, Transformers.js v3, Node on an 8 GB M1) read the 257 handwritten
benchmark notes better than TrOCR-small (33/257 exact, median CER 0.105) and can it run in a judge's browser?
Definitions (exact read, unsafe, naive, auto_synced_correct, nurse_workload) are those of EXPECTED.md / EXPECTED_RULES.md. No rule thresholds change.

## Predictions (guesses, to be compared with the measurement)
- **Loads and runs in Node:** probably yes with q8/q4 dtypes (Florence2ForConditionalGeneration + AutoProcessor are in Transformers.js 3.x);
  about 60% chance of a snag (dtype per-module names, memory) that costs more than one attempt. fp32 (~1.1 GB of ONNX) is not tried first on 8 GB.
- **Exact reads (case-insensitive, whitespace-normalised):** 20-45% (point guess 30%). Florence-2 was trained on OCR at scale incl. some handwriting,
  has a byte-level BPE tokenizer with weaker "autocorrect toward English words" than TrOCR, but it is image-resolution limited (768x768 square input,
  our lines are very wide and thin, so they are squashed and padded: small letters may blur).
- **Median CER:** 0.05-0.12 (TrOCR-small 0.105). Likely better on digits and colons, worse on thin fonts (Reenie Beanie, Shadows Into Light).
- **Preprocessing:** grayscale + contrast stretch helps (as for TrOCR); Florence is less colour-fragile, so the gap may be small (<5 points of exact reads).
- **Failure modes:** hallucinated extra tokens or repeated text on blank-heavy squashed images; `<OCR>` drops the `:` or spaces in `12:27pm`;
  digits `1/7`, `0/o`, and route `iv` read as `IV`/`in` (route drop was the main ChartLock leak with TrOCR; Florence may keep `IV` more often).
- **ChartLock unsafe (reader alone, no rules):** 5-15 of 257, with the leak again dominated by route drops and a few time-digit slips.
- **Rules:** (Florence + TrOCR-small) as Reader A/B with RD1-RD3 on: 0-3 unsafe; auto_synced_correct 20-60 (more than the 0 of v1,
  because Florence agrees with TrOCR-small on enough lines). Florence alone with RD1+RD2: 0-5 unsafe, auto_synced_correct 10-50.
  Caveat: two readers that both misread the same way still pass RD3.
- **Speed on this Mac (CPU, WASM-like onnxruntime-node, q8):** 2-8 s per image (vision encoder at 768x768 dominates), load 10-40 s.
- **Size:** q8/int8 modules about 270 MB total (vision 94 + encoder 44 + embed 39 + merged decoder 98); q4 about 230 MB total (embed stays large). fp32 about 1.1 GB.
- **Browser realism:** ~270 MB one-time download is acceptable for a judge on broadband if cached and shown with a progress bar;
  WebGPU (fp16/q4f16, ~200 MB) is a few seconds per note, WASM-only is likely 5-20 s per note. Verdict expected: realistic with WebGPU, borderline with WASM.

## Protocol (fixed now)
1. Pick preprocessing on the first 20 images (gray_autocontrast vs none), by exact reads then mean CER; use the winner for all 257.
2. Pick dtype by what loads within the effort budget: q8 first, then q4; fp32 only if it fits in memory and is needed.
3. At most one fallback model, then stop. Kill any run that stalls more than 10 minutes.
4. Timings go to a gitignored file (`eval/reader/raw/`); committed JSON carries rounded bands only.
