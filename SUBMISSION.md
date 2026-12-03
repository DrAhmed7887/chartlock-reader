# ChartLock Reader: submission text (SLAY HACKS 2026)

Fields follow the rules page, section 8 and the Requirements list. Every number comes from README.md, which maps each one to a file in CLAIMS.md.

## Title
ChartLock Reader

## Tagline
The AI reads the paper note. The nurse confirms the dose, blind.

## Overview
When a hospital's electronic record goes down, nurses chart medications on paper, and someone types those notes back in when it returns. ChartLock Reader lets an AI read a photo of each handwritten note in the browser, then refuses to let that read reach the record on its own. Each read is checked against the patient's pre-outage medication record; unreadable or risky notes are held or refused; and the nurse must type the dose from the photo while the AI's dose is hidden. Research prototype, not a medical device.

## Problem and who it is for
In an analysis of EHR-downtime safety-event reports, medication ordering and administration made up 14.5% of reports (n = 11), and 46% (n = 35) said downtime procedures were not followed or not in place (PMID:28575417). An AI reader could save the re-typing, but it adds a new failure: a wrong read that looks right. In our run the reader turned `vancocin 1000 mg` into `vancocin 100 mg`.

For: hospital patient-safety and clinical IT leads who own downtime and uptime-recovery procedures, and the nurses who do the re-entry.

## Solution
1. Florence-2 reads the photo in the browser (no key, no server; the photo is not uploaded).
2. ChartLock's engine parses the read and checks it against the pre-outage record (duplicates held, ambiguous notes refused).
3. Reader rules, signed by the project physician on 1 Dec 2026: no legible route → hold (RD1); time outside the outage → hold (RD2); nothing syncs from the read alone, the nurse types the dose blind (RD5); a held note can only be approved with the nurse's own blind entry (RD5b).
4. Every step is written to a SHA-256 hash-chained audit log with the image hash, the AI read and the nurse's entry; overrides can be undone.

## Result
On 257 synthetic handwritten notes, charting the AI's read as-is gives 217 wrong entries; ChartLock syncs 0 wrong entries without a nurse, because nothing it reads reaches the record until a nurse has checked it.
Without the blind dose rule, 4 wrong doses sync on their own; with it, 0 do. On notes that belong in the record, the nurse types 3.34 fields per note instead of 5 (typed fields, not time), and still sees every note. 76 notes that should have synced still wait for a human, 25 of them only for the dose tap.

**On real handwriting (first check):** on 89 real doctor-handwritten medicine lines, the in-browser reader matched the drug name exactly on 3 and the dose on 1 of the 14 lines that carry a dose. Three hosted vision models read the same images blind (renamed files, no labels): Adaption `gemma-4-31b-it` (31B open-weight VLM via the Adaption Responses API) matched the drug name exactly on 26 of 89 and the dose on 3 of 14 (with 5 wrong doses, 1 off by 10×; and 50/59 drugs, 46/59 doses on the 62 AMR clinical documents); Claude Sonnet matched drug name exact on 28 of 89, dose right on 7 of 14, and all 7 of its wrong doses were off by a factor of 10 or 100 while only 1 of the 7 was marked as unsure; Gemini 4 Argon read better still (drug name exact on 61 of 89, dose right on 10 of 14) but also read 3 doses off by a factor of 10. Every model tier still made confident wrong dose reads — which is why blind entry hides the AI dose and makes the nurse type it from the photo. In addition, pairing local Florence-2 with Adaption `gemma-4-31b-it` as Reader B under RD3 on the 25 dose-confirm synthetic notes held 6 notes, catching all 4 wrong-dose cases plus `B122`'s 10-minute time error (`eval/results/reader_rd3_adaption_v1.json`). Small sample (14 dose lines); ChartLock's rules were not run on real handwriting. Details: `eval/realhw/`.

## AI implementation (models and APIs)
- **Model (live browser demo):** Florence-2-base-ft (`onnx-community/Florence-2-base-ft`, q8), task `<OCR>`.
- **Runtime (live browser demo):** Transformers.js 3.8.1 on onnxruntime-web WASM, in the user's browser. Model files download once (~270 MB) from jsDelivr / Hugging Face. No paid API, no key, no server-side model; verified on a 20-image parity sample (20/20 identical to live browser reads).
- **Benchmark & optional dual-reader evaluation (Adaption Labs):** `gemma-4-31b-it` via the Adaption Responses API (`adaption` Python SDK) used in the blind real-handwriting ceiling test (`eval/realhw/results/ceiling_v1.json`) and the optional RD3 dual-reader evaluation (`eval/results/reader_rd3_adaption_v1.json`). Not required for the live demo.
- **Responsible use:** the AI never writes to the record on its own; rules can only add human steps; the AI dose is hidden until the nurse types; all reads are audited.

## Demo link and access
- **Live demo:** https://drahmed7887.github.io/chartlock-reader/ → tab **Read a Paper Note**. No login. Pick a bundled sample (e.g. "Tenfold dose (2)") or upload a photo. First visit downloads the model once; if it cannot load, bundled samples show a labelled replay of a saved read.
- **Video:** https://youtu.be/5EkocjuKwAk

## Screenshots
1. Blind entry: AI dose masked, empty dose box.
2. Mismatch reveal: both values side by side, "Check the photo again".
3. Held note: the blind override form.
4. Workflow diagram: `docs/reader_workflow.png`.

## Source code and setup
Repository: https://github.com/DrAhmed7887/chartlock-reader
```bash
PYTHONPATH=src pytest -q          # offline, no keys
python3 -m http.server 8000       # open http://localhost:8000/web/
```

## Limits and external dependencies (rules section 7)
- The benchmark uses synthetic handwriting. Real handwriting was tested on the reader only (89 medicine lines, 62 clinical documents); ChartLock's rules and reconciliation were not run on real handwriting.
- Only the dose and unit are blinded; drug, route and time are shown. One measured miss: a careful nurse commits a 10-minute time misread (note B122).
- No patient-identity check on the photo; no look-alike drug-name check.
- What a nurse commits on the 93 held notes (RD5b approval) was not simulated.
- The nurse still touches every note; time per note was not measured.
- External dependencies: Transformers.js and the model files (jsDelivr, Hugging Face); MIMIC-IV-ED Demo v2.2 (PhysioNet, ODbL-1.0) for real stays and pre-outage doses.
- The ChartLock reconciliation engine underneath (typed notes) was built in this hackathon's development period (from 28 Nov 2026) and also entered in another hackathon; the reader, its rules, blind entry and the reader benchmark were built for this entry.
