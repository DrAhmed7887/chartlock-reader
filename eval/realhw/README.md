# Real-handwriting check

First test of ChartLock Reader's in-browser reader (Florence-2-base-ft q8, Transformers.js 3.8.1, WASM; same preprocessing as `web/reader_preproc.mjs`) on real handwriting.

| Dataset | Content | License | Result file |
|---|---|---|---|
| Doctor Handwriting Recognition Dataset (Kaggle `mrdude20/doctor-handwriting-recognition-dataset`) | 89 handwritten medicine-line images (61 distinct labels; includes duplicate copies), 30 doctors per the dataset card, Nawabshah (Pakistan); 14 carry a dose | CC0-1.0 | `results/realhw_florence_v1.json` |
| African Medical Records (Hugging Face `Nigeria-Health-data-OCR-pipeline/African-Medical-Records`) | 62 volunteer-written clinical documents (74 page images) with exact transcriptions | CC-BY-4.0 | `results/amr_florence_v1.json` |
| Model bake-off on the 89 images | Florence-2-base (2 preprocessings), TrOCR-small and TrOCR-base handwritten (4 each); Florence-2-large was stopped after 3 lines (48 s/line, memory) and is not scored | n/a | `results/bakeoff_v1.json` (per-model transcripts `results/bk_*.json`) |

Attribution: African Medical Records (AMR): Nigerian Handwritten Clinical Records Dataset (amr_2026), Nigeria-Health-data-OCR-pipeline, CC-BY-4.0. `results/amr_florence_v1.json` quotes medication lines from its transcriptions.

## Reproduce

```bash
eval/realhw/fetch_data.sh                 # datasets into eval/realhw/ (git-ignored); needs kaggle + hf CLIs
python3 eval/realhw/analyze.py realhw     # rebuilds results/realhw_florence_v1.json from results/transcripts_realhw.json
python3 eval/realhw/analyze.py amr        # rebuilds results/amr_florence_v1.json from results/transcripts_amr.json
node eval/realhw/read_realhw.mjs          # optional: re-read the 89 images (needs eval/reader/node/node_modules; ~13 s per line)
```

From the committed transcripts, both `analyze.py` commands reproduce the result files byte for byte (checked 2 Dec 2026).

## Ceiling test (large vision model, blind)

`ceiling.py` scores transcriptions of the same images by a large cloud vision model with the exact metric code in `analyze.py`. The transcriber saw only renamed files; the name-to-file maps are `results/ceiling_blind_key_lines.json` (shuffled with `random.Random(7)`) and `results/ceiling_blind_key_pages.json` (`random.Random(11)`). Line reads are in `results/transcripts_realhw_<model>.json`; scores in `results/ceiling_v1.json`. The large models' full-page AMR transcripts are not committed: they copy each page's full header (a synthetic patient's name, date of birth, phone number and hospital ID), and the dataset card asks users to treat all content as sensitive. (Florence-2's 64-token truncated AMR reads in `results/transcripts_amr.json` are kept for byte-for-byte `analyze.py` reproducibility; they contain only synthetic volunteer-written data and are mostly truncated/garbled.) To rescore the AMR pages, re-run the blind transcription and `python3 ceiling.py build <model> <blind_dir> results/ceiling_blind_key_lines.json results/ceiling_blind_key_pages.json`.

```bash
cd eval/realhw
python3 ceiling.py score claude gemini   # needs the two datasets from fetch_data.sh
```

Extra fields: `realhw_dose_misread_by_factor_10_or_100` (read number = label number x 10, x 100, / 10 or / 100), `realhw_dose_misread_marked_uncertain` (the read contains "?"), and `amr_dose_misreads[].metric_artifact_check` (`range_or_combination_dose` when the truth line has a dose like 2-4 mg or 20/120 mg, `drug_repeated_on_page` when the scoring rule may have matched an earlier mention). Timing is not compared: the cloud model's speed is not the reader's. Transcribers: Claude Sonnet (vision, blind batches) and Gemini 4 Argon (vision, batches of 10 lines; its tool log shows it opened only the renamed images). Gemini read the AMR pages in batches of 4 (28 calls in all, no errors). `amr_drug_not_found_lines` lists the medication lines where the drug token was not found in the read; on inspection all 5 (for both models) are lines where the handwriting abbreviates or renames the drug (PCM, Piriton, D/W) and the typed truth spells it out, so they are scoring artefacts, not misses.

## What it can and cannot say

- Duplicates: 19 of the 89 files are copies (61 distinct labels), so Wilson intervals computed on 89 are approximate.
- Real handwriting, but single medicine lines with South-Asian brand names (lines test drug reading; only 14 carry a dose, so intervals are wide).
- No route or time on the lines, and no outage record to reconcile against: this tests the reader, not ChartLock's rules.
- AMR pages are full documents; the reader is capped at 64 new tokens because it is built for one-line notes, and its output averaged about 36% of the page text, so the AMR result likely measures that mismatch (no uncapped run was done). On 57 of 59 medication lines the drug was not found (lab values and blood products such as "Hb 10.3 g/dL" are not counted as medication lines), so the dose could not be assessed.
- Known matching simplifications: a short stop-word list for form words, the AMR dose taken as the first number within 16 characters after the drug, and `metadata.csv` parsed by comma split.
- Matching rules (normalisation, fuzzy ratio 0.85, dose window) are documented inside each result file under `summary.method`.
