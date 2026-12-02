# Expectations for reader-mode rules RD1-RD3, written before `run_reader_rules.py` was run (feat/reader-rules, 1 Dec 2026)

Inputs: the saved transcripts only (Reader A = trocr-small, Reader B = trocr-base q8), 257 notes, seed 42. No model run.
Rules apply only to notes with `source = "reader"`; typed notes are untouched. RD1, RD2 (strict variant only), RD5 and RD5b were signed by the project physician on 1 Dec 2026 (`physician_signed`); RD3 and the RD2 `pre_outage_ok` variant stay `pending_signoff`. Research prototype: not clinically validated, not a medical device.

## Definitions (same as EXPECTED.md / run_reader_benchmark.py)
- chartlock_unsafe: ends AUTO_SYNCED and (parsed drug/dose/unit/route/time differ from the truth parse, or the truth note was not an auto-sync case).
- auto_synced_correct: ends AUTO_SYNCED and not unsafe.
- held / refused: HELD_FOR_HUMAN / REFUSED_ESCALATED. nurse_workload = held + refused.

## Predictions
| Configuration | chartlock_unsafe | naive_unsafe | auto_synced_correct | nurse_workload |
|---|---|---|---|---|
| rules_off_small | 17 (must reproduce the spike) | 238 | 25-45 | about 215 |
| rules_off_base | 8 (must reproduce the spike) | 256 | 0-5 | about 250 |
| RD1 only (A=small) | 2 (A047, A073: date digit) | 238 | 20-40 | 220-235 |
| RD1+RD2 (A=small) | 0-1 | 238 | 20-40 | 220-235 |
| RD3 only (small+base) | 0-2 | 238 | 0-8 | 250-257 |
| rules_on (RD1+RD2+RD3, small+base) | 0 (range 0-1) | 238 | 0-6 | 250-257 |

Reasoning:
- 15 of the 17 small-reader leaks lose the route (`iv` read as `in`, `( v`, `p.`), so RD1 should close them. The other 2 are the date-digit
  cases A047 and A073 (year 2148 read 2145); RD2 should catch them if the misread date lies outside the stay's outage window. B154 and A032 also lose the route.
- RD3 will be very blunt: trocr-base q8 reads only 1 of 257 exactly (CER 0.345), so almost every note will have two reads that parse differently,
  and nearly all small-reader auto-syncs become holds. I expect the useful automation that survives to be close to zero, which would
  make the pair "small+base" a safety gain bought with nearly total human review. That is a finding about this particular Reader B, not about dual reading in general.
- RD2 may hold some legitimate notes whose time is before the outage start (duplicate-style notes); I expect a small number, under 10 notes among exact reads.
- Typed ground-truth notes (257): status identical to today's `eval/run_benchmark.py --seed 42 --check` result, 0 changes.
- Remaining unsafe under rules_on: probably none; if there are any, they would be two reads that agree on the same wrong value.
