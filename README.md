# ChartLock Reader

**Research prototype. Not a medical device. Not clinically validated.** Reader rules RD1, RD2 (strict), RD5 and RD5b were signed by the project physician on 1 Dec 2026; formulary rules are physician-reviewed prototype guardrails (`physician_reviewed_prototype`).

![ChartLock Reader: one handwritten note, read by AI in the browser, checked by reader rules, dose confirmed blind by a nurse](docs/reader_workflow.svg)

**Headline:** on 257 synthetic handwritten notes, charting the AI's read as-is gives 217 wrong entries; ChartLock syncs 0 wrong entries without a nurse, because nothing it reads reaches the record until a nurse has checked it. The blind dose check is what catches the 4 wrong AI doses that would otherwise sync.

```bash
pip install pytest fastapi httpx   # once
PYTHONPATH=src pytest -q           # 319 offline tests, no keys; pins every number on this page to eval/results/*.json
```

**Live demo:** https://drahmed7887.github.io/chartlock-reader/ → tab **Read a Paper Note** (first visit downloads the ~270 MB model once; bundled samples replay a saved read if it cannot load).

## The problem

When a hospital's electronic record goes down, nurses chart medications on paper. When it comes back, someone types those notes back in. In an analysis of EHR-downtime safety-event reports, medication ordering and administration made up 14.5% of reports (n = 11), and 46% (n = 35) said downtime procedures were not followed or not in place (PMID:28575417).

An AI that reads the handwriting could save that typing. It also creates a new failure: a wrong read that looks right. In our run, the in-browser reader turned `vancocin 1000 mg` into `vancocin 100 mg`: a plausible, in-range, tenfold under-dose that no downstream check can see.

**Buyer:** hospital patient-safety and clinical IT leads who own downtime and uptime-recovery procedures.

## What it does

1. **AI reader, in the browser.** Florence-2-base-ft (q8) runs on the judge's machine through Transformers.js (model files load from jsDelivr / Hugging Face). No key, no server; the photo is read locally and never uploaded.
2. **Engine.** The read is parsed (Shard 1) and checked against the patient's pre-outage medication record (Shard 2): duplicates are held, ambiguous notes refused.
3. **Reader rules** apply only to AI-read notes and can only add human steps, never remove one:
   - **RD1** no legible route → hold.
   - **RD2** read time outside the outage window → hold.
   - **RD5** nothing syncs from the read alone: the nurse types the dose and unit from the photo while the AI's dose is hidden; a mismatch says "check the photo again" and both values are audited.
   - **RD5b** a held AI-read note can only be approved with the nurse's own blind entry (dose and unit, plus route or time when RD1 or RD2 fired).
4. **Audit.** Every action records the image SHA-256, the AI read, the nurse's entry and the rules that fired, in a SHA-256 hash chain; overrides can be undone.

Why blind entry: in a data-checking experiment, double-entry checkers who made errors made the two sets of entries match each other, sometimes adding new errors (PMID:30859478). So ChartLock shows the nurse the photo, not the AI's dose.

## Reader result

Florence-2 reads made with the same browser backend the demo uses (Transformers.js 3.8.1, WASM, q8; identical to live browser reads on a 20-image parity sample), 257 synthetic handwritten notes on real MIMIC-IV-ED Demo v2.2 stays, seed 42. Source: `eval/results/reader_rules_v4.json`, configuration `florence_RD1_RD2strict_RD5`.

| | Chart the AI read as-is | ChartLock Reader |
|---|---|---|
| Wrong entries charted without a human | 217 of 257 | **0** |
| Notes synced by the AI alone | every parsed note, unless drug and minute match a pre-outage dose exactly | **0** (by design) |
| Dose-confirm notes where the AI dose was wrong | n/a | 4 of 25, caught by blind entry |
| Held for the nurse / refused as unreadable | none (no refusal gate) | 93 / 139 |
| Notes that should have synced but wait for a human (25 of them only need the dose tap) | n/a | 76 |

The rule that matters, measured against its own control: with RD1 and RD2 but without RD5, 4 wrong doses sync on their own (B101, B117, B122, D219); with RD5, 0 do.

Cost to the nurse (`eval/results/nurse_workload_v1.json`): on the 76 notes that belong in the record, the nurse types 254 fields, against 380 for plain re-entry (3.34 vs 5 per note). The other 181 notes (true duplicates, notes to review, unreadable notes) need a reject or escalate decision, not typing. A human still looks at every note. This counts typed fields on synthetic handwriting, not effort or time.

What is not new: reading handwritten clinical forms with TrOCR, hashing them and letting a human correct the result has been done before (ChartOCR, dental charts, PMID:42317837). What ChartLock adds is the step after the read: checking it against the pre-outage record, refusing what it cannot confirm, and making the nurse confirm the dose blind.

## Real handwriting (first check)

The 257-note benchmark uses synthetic handwriting. As a first check on real handwriting, the same in-browser reader read 89 real handwritten medicine-line images written by 30 doctors (Doctor Handwriting Recognition Dataset, Kaggle, CC0-1.0; the set has 61 distinct labels because it includes duplicate copies, so the intervals below are approximate). It matched the drug name exactly on 3 of 89 images (3.4%, 95% CI 1.2-9.5%; two of the three are the same label) and the dose number on 1 of the 14 images that carry a dose; 11 of those 14 doses were not read at all and 2 were read as a different number. Source: `eval/realhw/results/realhw_florence_v1.json`. Other small in-browser models were not clearly better: across Florence-2 and TrOCR variants, fuzzy drug matches ranged from 0 to 10 of 89, all within noise, with the best variants picked after the fact (`eval/realhw/results/bakeoff_v1.json`).

What this means: on real handwriting the AI read cannot be trusted, which is the situation ChartLock's design assumes: nothing syncs from the read alone, and the nurse types the dose from the photo. This check measures the reader only; ChartLock's rules and reconciliation were not run on real handwriting. It also means the typing saving above (3.34 vs 5 fields) is measured on synthetic handwriting only.

On 62 real handwritten clinical documents (African Medical Records, CC-BY-4.0) the reader found the drug name on only 2 of 59 medication lines and read neither dose; on the other 57 lines the dose could not be assessed because the drug was not found. The reader stops after 64 tokens because it is built for one-line notes, and its output averaged about 36% of the page text, so this test likely measures that mismatch more than handwriting (`eval/realhw/results/amr_florence_v1.json`). Reproduce: `eval/realhw/README.md`.

**With stronger readers (ceiling test).** To see whether the problem is the small reader or the handwriting itself, three hosted vision models transcribed the same images blind: each saw only renamed files (`line_001.jpg`, `page_001.png`), never the labels or the typed text. Scored with the same code:
- **Adaption `gemma-4-31b-it` (31B open-weight VLM via Adaption Responses API, blind):** matched the whole line exactly on 16 of 89 images, the drug name exactly on 26 of 89, and the dose on 3 of 14 (with 5 wrong doses — 1 off by a factor of 10, only 1 marked as unsure — and 6 missing). On the 62 AMR clinical documents it found the drug name on 50 of 59 medication lines and the exact dose on 46 (the 4 counted as wrong are the same scoring artefacts below).
- **Claude Sonnet (closed frontier):** matched the whole line exactly on 21 of 89 images and the drug name exactly on 28 of 89. On the 14 images that carry a dose it read 7 dose numbers correctly and 7 as a different number. All 7 wrong numbers were off by a factor of 10 or 100 (for example 40 mg read as 4 mg, 200 mg as 20 mg), and only 1 of the 7 was marked as unsure. On the same documents it found the drug name on 54 of 59 medication lines and the exact dose number on 50. The 4 doses counted as wrong are scoring artefacts: ranges or combination doses (such as 2-4 mg/kg or 20/120 mg), or a drug named twice on the page where the rule checks the first mention.
- **Gemini 4 Argon (closed frontier):** read the lines better still: whole line exact on 47 of 89, drug name exact on 61 of 89, dose right on 10 of 14. Its 3 wrong doses were also off by a factor of 10 (40 mg read as 400 mg or 4 mg; one of the three marked as unsure), and it left 1 dose as unreadable. On the clinical documents it scored the same as Claude: drug name found on 54 of 59 medication lines and the exact dose on 50, with the same 4 scoring artefacts. On the 5 lines neither read matched, the handwriting uses a different name from the typed text (PCM for paracetamol, Piriton for chlorpheniramine, D/W for dextrose water), so the scorer cannot match them; both models read those names as written (checked by hand). The dose sample is small (14 images, some of them copies). Source: `eval/realhw/results/ceiling_v1.json`.

**Optional RD3 dual-reader check (Adaption as Reader B):** on the 25 synthetic notes that pass RD1 and RD2 under Florence-2 alone (`PENDING_DOSE_CONFIRM`), adding Adaption `gemma-4-31b-it` as Reader B under RD3 held 6 notes (`B101`, `B115`, `B117`, `B122`, `B128`, `D219`) — catching all 4 wrong-dose notes plus `B122`'s 10-minute time error (`22:24` vs `22:34`), the single remaining measured miss under RD5 alone (`eval/results/reader_rd3_adaption_v1.json`). RD3 remains parked by default so the live browser demo stays 100% local and zero-key.

What this adds: stronger readers do much better, but on hard handwriting both still gave confident tenfold dose errors. That is why ChartLock hides the AI's dose and has the nurse type it from the photo (blind entry): a wrong read shows up as a mismatch to check, never as a silent sync. A cloud model would also send the photo off the device, which the in-browser reader avoids. The demo reader is unchanged.

## Try it

```bash
PYTHONPATH=src pytest -q                                   # all tests, offline, no keys
python3 eval/run_benchmark.py --seed 42 --check            # typed-note benchmark invariants
python3 eval/reader/nurse_workload.py --check              # nurse typing-cost proxy
python3 scripts/export_reader_headline.py                  # rewrites web/data/reader_headline.json from v4
```

Browser workspace: `python3 -m http.server 8000` and open `http://localhost:8000/web/` (or `PYTHONPATH=src uvicorn api.app:app --port 8000` for the FastAPI backend at `/`). The typed-note tabs also open from `web/index.html` directly; the Read a Paper Note tab needs http (it fetches its sample data).

Rebuild the reader numbers from scratch (needs Pillow, Node and the model download): `eval/reader/render_notes.py --seed 42` (note images, gitignored), `node eval/reader/node/read_florence_wasm.mjs` (transcripts), then `PYTHONPATH=src python3 eval/reader/run_reader_rules.py --preset v3 --florence-transcripts transcripts_florence_base_ft_q8_wasm.json --out eval/results/reader_rules_v4.json`. From the committed transcripts, that last command reproduces `reader_rules_v4.json` byte for byte (checked 1 Dec). Details: `docs/READER.md`, rule table: `eval/reader/READER_RULES.md`.

## The engine underneath: typed notes

The reader sits on the same engine. Typed notes skip the reader rules and are unchanged (257/257 identical, audit hashes included: `reader_rules_v4.json` → `summary.typed_ground_truth_257`). Seed 42, 257 cases on 165 real MIMIC-IV-ED Demo v2.2 stays (ODbL-1.0). Pre-outage doses are real Pyxis records;
paper notes are synthetic (see Limits). Source: `eval/results/benchmark_v1.json`.

| Metric | ChartLock | Naive Exact Re-entry |
|---|---|---|
| True duplicates caught (n=100) | **100/100** | 15/100 |
| High-alert duplicates caught (n=50) | **50/50** | 10% |
| False blocks on clean new orders (n=60) | **0/60** | 0% |
| Honest refusal on ambiguous notes (n=49) | **49/49** | 0/49 |
| Unsafe auto-syncs on ambiguous notes | **0** | 49 |
| Replay blocked (n=16) | **16/16** | 0/16 (16 double writes) |
| Unsafe auto-syncs on adversarial notes (n=32) | **0** | 32 |

"Naive Exact Re-entry" re-keys every note unless the drug name and the exact minute both match a pre-outage dose. It has no brand mapping, skew tolerance, refusal gate or idempotency.
It is given the structured entry, the most favourable form for it.

## Decision Map

| Shard | File | Decision |
|---|---|---|
| 1 Extract | `src/downtime_guard/shard1_extract.py` | Reads drug, dose, route and time from messy text. Names every failed field and lowers confidence. Below 0.80 the note is refused. |
| Optional SERV advisory | `src/downtime_guard/serv_adapter.py` | Fail-closed. Can only confirm what the parser already read; never fills a missing dose or time. Off by default. |
| 2 Reconcile | `src/downtime_guard/shard2_reconcile.py`, `formulary.py` | Compares with pre-outage doses inside the safety window plus a 20 minute clock-skew buffer. Scores severity × P1 × P2 (ISO 14971 style). Verdict: `CLEAN_NEW`, `DUPLICATE_HARD_HOLD`, `HOLD_REVIEW` or `REFUSE_AMBIGUOUS`. |
| 3 Action | `src/downtime_guard/shard3_actions.py` | Auto-sync, hold, refuse or block replay (idempotency key). Override and reject need a clinician ID and a reason of at least 5 characters. Undo frees the idempotency slot. SHA-256 audit chain. |

## Accountability layer

- Held items wait for a named human. An empty clinician ID or a short reason is refused, and the refusal is shown.
- Only `HELD_FOR_HUMAN` items can be overridden or rejected. Only synced or overridden items can be undone.
- `eval/results/recorded_wrong_decision_undo.json` records a premature override on a real stay, a second reviewer's undo,
  and the retry being held again. The browser replay regenerates the same six entry hashes.
- Editing any audit entry breaks the chain at that entry (`tamper_detection` in the same file).

## Layout

```
src/downtime_guard/   formulary, three shards, SERV adapter, CLI
web/                  workspace (engine.js is the JS port, app.js the UI, data/bundle.js the data)
api/app.py            FastAPI wrapper serving web/ plus /api/*
eval/                 run_benchmark.py and results/*.json
tests/                pytest suite incl. Python vs JavaScript parity and API tests
scripts/              export_web_bundle.py, make_workflow.py
docs/                 reader_workflow.* and workflow.* (svg, 1600x900, 1080x1350), READER.md
eval/reader/           reader benchmark: run_reader_rules.py, nurse_workload.py, transcripts, browser parity proofs
```

Regenerate the web assets: `python3 scripts/export_web_bundle.py && python3 scripts/make_workflow.py`.
Judge map: `JUDGES.md`. Every claim mapped to a file and key: `CLAIMS.md`. Data: `DATA_CARD.md`.

## Limits

Reader path (read these first):
- **Synthetic handwriting.** The 257 notes are rendered from synthetic text in handwriting fonts, not photos of real nurse notes. On a first check with real handwriting (89 real medicine-line images) the reader was far weaker: 3 of 89 drug names and 1 of 14 doses exactly right (see Real handwriting). The typing-cost figure is measured on synthetic notes only.
- **Only the dose and unit are blinded.** Drug, route and time are shown to the nurse, not hidden. Measured cost: in 1 of 25 dose-tap notes (B122) a careful nurse fixes the dose (60 → 40 mg) but the time the AI misread by 10 minutes (22:24 → 22:34) is committed (`reader_rules_v4.json` → `diligent_nurse_outcomes`).
- **No patient check.** The nurse picks the patient stay by hand; nothing checks the photo belongs to that patient.
- **No look-alike drug-name check.** A plausible wrong drug name that parses is not caught by a reader rule.
- **Held notes approved through RD5b have no measured outcome.** The measured "careful nurse" result covers the 25 dose-confirm notes only; on the 93 held notes, drug, route and time are shown, not blinded, and what a nurse commits there was not simulated.
- **The nurse still touches every note.** 257 of 257; the AI saves typing (3.34 vs 5 fields per note that belongs in the record), not review. No timing study was run, so seconds per note are unknown.
- **RD2 is design reasoning**, with only weak, indirect published support; RD3 (two readers must agree) is built but parked.
- **The model is a one-time ~270 MB download** and reads on the browser WASM backend (WebGPU does not work for this model). If it cannot load, bundled samples show a labelled replay of a saved read; uploads cannot be read.

Typed-note engine:
- Paper notes are synthetic and generated from the same formulary ChartLock uses. The benchmark shows engineering consistency and regression safety, not clinical validity.
- Pyxis dispenses stand in for pre-outage administrations; MIMIC-IV-ED Demo contains no outage and no paper charting.
- All intervals, dose bounds and ISMP tiers are physician-reviewed prototype guardrails (`physician_reviewed_prototype`). This is not validated for clinical use.
- The parser covers the formulary in `formulary.py`. Unmapped Pyxis items (`canonical_drug` None) are skipped during interval comparison, and unknown drugs are refused or escalated.
- Outage window checks flag out-of-window paper timestamps as reasons without changing the hold/clean verdict; web fonts load from Google Fonts when online with system fallbacks offline.
- The naive baseline is one simple strategy, not a vendor product, so the comparison is an engineering reference only.
- State is in memory with no authentication, persistence or EHR integration. The audit log proves tampering is detectable, not that a deployment is secure.
