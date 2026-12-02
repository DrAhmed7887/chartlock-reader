# Judge map: ChartLock Reader (SLAY HACKS 2026)

Research prototype, not a medical device, not clinically validated. Reader rules RD1, RD2 (strict), RD5 and RD5b were signed by the project physician on 1 Dec 2026.

**Fastest check (about 30 seconds):** open https://drahmed7887.github.io/chartlock-reader/ → tab **Read a Paper Note** → pick the sample **Tenfold dose (2)** (B117). The AI reads `vancocin 100 mg`; the dose box is empty and the AI's dose is hidden; type `1000` from the photo → "Check the photo again", and both values go to the audit. Offline instead: `PYTHONPATH=src pytest -q`, then `python3 -m http.server 8000` and open `/web/`.

## Official criteria, rules page section 9 (weights as published)

| Criterion | Evidence | Command or file |
|---|---|---|
| **Innovation and Originality (25%)** | The step *after* an AI read: check it against the pre-outage record, refuse what cannot be confirmed, and make the nurse confirm the dose blind (AI dose hidden until typed). Prior art is named, not hidden: machine read + hash + human correction exists (ChartOCR, dental charts; README "Reader result"). | `docs/reader_workflow.svg`, `src/downtime_guard/reader_rules.py`, `web/blind_entry.js` |
| **Technical Implementation (25%)** | Florence-2-base-ft q8 runs in the browser (Transformers.js 3.8.1, WASM). Benchmark reads use the same backend, verified on a 20-image parity sample (20/20 identical to live headless-Chrome reads). Python and JS engines held identical on all 257 reads × 5 rule configurations, hash chains included. 319 tests in CI. | `eval/reader/browser/parity_nodewasm_v4.json`, `tests/test_js_parity.py`, `.github/workflows/ci.yml`, `PYTHONPATH=src pytest -q` |
| **Real World Impact (20%)** | Post-outage re-entry of paper medication notes. Charting the AI read as-is: 217 of 257 entries wrong. ChartLock: 0 wrong entries without a nurse, because every note waits for one (76 notes that should have synced wait for a human, 25 of them only for the dose tap); the 4 wrong AI doses that would otherwise sync (with RD1+RD2 alone) wait for a blind entry. Nurse cost: 3.34 vs 5 fields per note that belongs in the record. Buyer: hospital patient-safety and clinical IT leads. | `eval/results/reader_rules_v4.json` (`summary.florence_RD1_RD2strict_RD5`, `summary.florence_RD1_RD2strict_noRD5`), `eval/results/nurse_workload_v1.json` |
| **AI Integration and Responsible Use (15%)** | The AI never writes to the record on its own (0 of 257). Rules can only add human steps, never remove one. The model runs locally; the photo is not uploaded. Every AI read is audited with the image SHA-256. Limits are stated, including the measured miss (B122, a 10-minute time error a careful nurse commits). | `tests/test_review_fixes.py::test_default_engine_does_not_autosync_a_clean_reader_note`, `tests/test_reader_rules.py::test_rd4_audit_fields_present_in_hash_chain`, README "Limits" |
| **User Experience and Presentation (15%)** | Phone-first blind-entry screen: photo, empty dose box, AI dose masked until the nurse types, then a side-by-side reveal on mismatch. Held notes use the same blind form. Screens checked at 390 px and 1280 px. | `eval/reader/browser/phone_390_B101.png`, `laptop_1280_B101.png`, `phone_390_fallback_replay.png`, `tests/test_blind_entry.py::test_dom_blind_entry_in_headless_chrome` (runs locally with Chrome; skipped in CI) |

## Judges panel scale (overview page)

| Criterion | Where to look |
|---|---|
| **Innovation & Creativity (30)** | Same as Innovation and Originality above: blind dose entry against an AI read, gated by reconciliation with the pre-outage record. |
| **Technical Execution & Complexity (30)** | In-browser vision model; deterministic three-shard engine; four signed reader rules plus one parked (RD3); SHA-256 hash-chained audit with undo; Python/JS parity; WASM-backend benchmark parity. |
| **Design & User Experience (20)** | The nurse flow above; the "Read a Paper Note" tab; fallback replay when the model cannot load. |
| **Presentation & Impact (20)** | README headline and table, `docs/reader_workflow.png`, demo video; every public number maps to a JSON key in `CLAIMS.md`. |

## Reader rules and their tests

| Rule | Test |
|---|---|
| RD1 route required | `tests/test_reader_rules.py::test_rd1_route_missing_holds_reader_note` |
| RD2 time inside the outage (strict) | `test_rd2_time_outside_outage_holds`, `test_rd2_after_t_up_holds` |
| RD5 dose confirm, blind | `tests/test_reader_rd5.py::test_reader_note_waits_for_confirmation_and_nothing_is_synced`, `test_confirm_with_corrected_dose_records_both`, `tests/test_blind_entry.py` |
| RD5b held note needs the nurse's own entry | `tests/test_review_fixes.py::test_generic_override_of_a_held_reader_note_is_refused`, `test_rd1_reader_override_needs_dose_unit_and_route_then_commits_undoable_with_both_values_audited`, `test_duplicate_hold_reader_override_fails_closed_and_the_note_stays_held` |
| Typed notes unchanged | `test_typed_note_without_route_is_not_held_by_reader_rules`, `test_typed_note_unchanged_by_rd5`; `reader_rules_v4.json` → `summary.typed_ground_truth_257` |

## The engine underneath (typed notes)

`python3 eval/run_benchmark.py --seed 42 --check`: 100/100 duplicates caught vs 15/100 naive, 49/49 ambiguous notes refused, 16/16 replays blocked (`eval/results/benchmark_v1.json`). Wrong override caught and undone on a real stay: `eval/results/recorded_wrong_decision_undo.json`.

## Open backlog (with hours)

| Item | Hours | Status |
|---|---|---|
| Blind-enter drug name too (RD6 candidate) | 2 | Not built; listed in Limits (decision 1 Dec) |
| Look-alike drug / pre-outage-list check (RD7 candidate) | 2 | Not built; listed in Limits |
| Patient-identity check on the photo | 3+ | Not built; listed in Limits |
| Timing study of nurse seconds per note | 2 | Not run; listed in Limits |
| Real handwriting | done for the reader | Reader checked on two public real-handwriting sets, plus a blind large-model ceiling test (`eval/realhw/`, README "Real handwriting"); ChartLock's rules on real nurse notes not run (needs consented samples) |
