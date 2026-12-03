# Data Card

## Primary Source: PhysioNet MIMIC-IV-ED Demo v2.2
- **Source:** https://physionet.org/content/mimic-iv-ed-demo/2.2/
- **License:** Open Data Commons Open Database License v1.0 (**ODbL-1.0**, `data/mimic_iv_ed_demo/LICENSE.txt`)
- **Access:** Open-access, de-identified emergency department sample (`100` patients, `222` stays, `1,082` `pyxis` medication dispensing events, `2,764` `medrecon` reconciliation records, `222` `triage` rows). Zero PHI; zero restricted DUA data.
- **Files included (`data/mimic_iv_ed_demo/`):**
  - `edstays.csv.gz` (`222` rows)
  - `pyxis.csv.gz` (`1,082` rows)
  - `medrecon.csv.gz` (`2,764` rows)
  - `triage.csv.gz` (`222` rows)
  - `LICENSE.txt` and `manifest.json` (SHA-256 checksums)

## How the Benchmark Uses This Data (Disclosure)
- **Real medication timelines:** Every patient stay, timestamp, GSN, and Pyxis drug record in the benchmark and web sandbox is extracted from `MIMIC-IV-ED Demo v2.2`.
- **Seeded outage & paper-MAR benchmark (`eval/run_benchmark.py --seed 42`):** Because public de-identified EHR datasets do not label unplanned IT outages or handwritten paper MAR notes, the benchmark deterministically injects 45–90 minute EHR outage windows onto multi-medication ED stays (`n = 150` stays with >= 2 Pyxis rows) and generates 4 strata of realistic downtime paper MAR notes (exact/brand-generic/abbreviation/OCR-perturbed duplicates, clean new orders, ambiguous/illegible notes, and replay/adversarial inputs).
- **Clinical rules status:** Minimum safe re-dosing intervals, single-dose caps, and ISMP high-alert tiers in ChartLock are tagged `physician_reviewed_prototype` in code and UI (physician-reviewed prototype guardrails, not clinically validated).

## Reader benchmark (handwritten notes)

- **What:** the same 257 benchmark notes (`note_text`, synthetic) rendered as one-line handwriting-style PNGs by `eval/reader/render_notes.py` (seed 42, OFL handwriting fonts in `eval/reader/fonts/`). Images are gitignored and rebuilt deterministically; `eval/reader/manifest.json` (committed) lists each case and its ground-truth text.
- **Reads:** Florence-2-base-ft q8 on the Transformers.js WASM backend (`eval/reader/transcripts_florence_base_ft_q8_wasm.json`), the backend the browser demo uses.
- **Real vs synthetic:** stays and pre-outage doses are real MIMIC-IV-ED Demo v2.2 (ODbL-1.0); the notes and their handwriting are synthetic. No real nurse handwriting, no real patient-identifying data.
- **Not measured:** ChartLock's rules and reconciliation on real handwritten notes (reader-only accuracy was measured on public sets below), time per note.

## Real-handwriting evaluation datasets (reader only, git-ignored)

These two public datasets are fetched locally by `eval/realhw/fetch_data.sh` for reader-only accuracy and ceiling checks (`eval/realhw/README.md`); raw images are not committed.

- **Doctor Handwriting Recognition Dataset (Kaggle `mrdude20/doctor-handwriting-recognition-dataset`):**
  - **License:** CC0-1.0.
  - **Content:** 89 handwritten medicine-line images (61 distinct labels; includes duplicate copies), written by 30 doctors (Nawabshah, Pakistan); 14 lines carry a dose.
  - **Committed outputs:** `eval/realhw/results/realhw_florence_v1.json`, `bakeoff_v1.json`, `ceiling_v1.json`.
- **African Medical Records (Hugging Face `Nigeria-Health-data-OCR-pipeline/African-Medical-Records`):**
  - **License:** CC-BY-4.0. Attribution: African Medical Records (AMR): Nigerian Handwritten Clinical Records Dataset (`amr_2026`), `Nigeria-Health-data-OCR-pipeline`.
  - **Content:** 62 volunteer-written clinical documents (74 page images) with exact transcriptions, containing 59 medication lines with doses.
  - **Committed outputs:** `eval/realhw/results/amr_florence_v1.json`, `ceiling_v1.json`. Large-model full-page transcripts are omitted to avoid copying full synthetic patient headers; Florence-2's 64-token truncated reads are kept in `transcripts_amr.json` for byte-for-byte `analyze.py` reproducibility.
