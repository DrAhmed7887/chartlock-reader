# Expectations for reader rules v3 (RD5 dose-confirm tap, RD2 variants), written before `run_reader_rules.py --preset v3` was run
(feat/reader-demo, 1 Dec 2026). Input: the saved Florence-2-base-ft q8 transcripts only (257 notes, seed 42). No model run. All rules `pending_signoff`.

## What is new
- RD5: a reader-sourced note that would otherwise AUTO_SYNC becomes `PENDING_DOSE_CONFIRM` (reason `reader_dose_confirm`). Nothing is synced from the read alone.
  A nurse commits it with `confirm_dose(action_id, nurse_id, dose_value, dose_unit)`.
- RD2 `strict` (any time outside the outage window is held) vs `pre_outage_ok` (times before the outage start pass, as for typed notes; only times after the outage end are held).
  Open outages have no end, so `pre_outage_ok` has no upper bound there. Impossible dates already produce no timestamp in the parser and are refused/held by shard 1/2.

## Definitions
- wrong_synced_without_human: status AUTO_SYNCED and (parsed fields differ from the truth parse, or the truth note was not an auto-sync case). Same as `chartlock_unsafe` before.
- tap_only: status PENDING_DOSE_CONFIRM, i.e. the note needs only the dose tap. Split by whether the read dose (value and unit) equals the truth dose:
  `tap_only_dose_correct` and `tap_only_dose_incorrect` (the nurse must correct the dose; a blind tap would sync a wrong dose).
  `tap_only_other_fields_wrong` = tap_only notes whose drug, route or time differ from truth (RD5 asks only about the dose; these fields are shown but not forced).
- full_hold = HELD_FOR_HUMAN, refused = REFUSED_ESCALATED, naive_unsafe unchanged.

## Predictions
| Configuration | wrong_synced_without_human | tap_only | tap_only dose incorrect | full_hold | refused | naive_unsafe |
|---|---|---|---|---|---|---|
| RD1+RD2strict+RD5 | 0 (by construction: no reader note auto-syncs) | 28-34 | 4 (B108, B117, B122, D219) | 93-100 | 134 | 210 |
| RD1+RD2pre+RD5 | 0 | 36-44 | 4-6 | 80-90 | 134 | 210 |
| RD1+RD2strict (no RD5, reference) | 4 (must reproduce v2: florence_alone_RD1_RD2) | 0 | 0 | 93 | 134 | 210 |
| RD1+RD2pre (no RD5, reference) | 4-6 | 0 | 0 | 80-90 | 134 | 210 |

Reasoning:
- With RD5 on, every note that previously auto-synced (26 correct + 4 unsafe under strict) becomes a tap, so tap_only is about 30. The 4 known tenfold/dose cases are exactly the ones where the read dose is wrong.
- `pre_outage_ok` should recover most of the 12 notes strict held on time (10 correct, 2 unsafe date-digit cases A047/A073 if Florence misread them). If the misread date lands before the outage start it now passes, so
  the pre variant can add 1-2 notes with a wrong TIME. Those are not dose errors, so with RD5 they show up as `tap_only_other_fields_wrong` (my guess 1-3), a cost of relaxing RD2.
- Without RD5, the pre variant is probably worse than strict on unsafe (4-6 vs 4).
- Diligent-nurse simulation (extra): confirming the truth dose in every tap_only note commits most notes; notes whose read was a duplicate/parse error with a dose that changes the reconcile result go to a full hold at correction.
  I expect 0-2 such conversions.
- Honest limit: RD5 turns "wrong dose auto-synced" into "wrong dose offered for confirmation"; it only helps if the nurse compares the photo to the dose. It does not guard the other parsed fields.
