# Expectations, written before any model run (spike/reader, 1 Dec 2026)

Setup: 257 benchmark notes (seed 42, 5-40 characters each) rendered as one-line synthetic handwriting
in five OFL fonts, read by `Xenova/trocr-small-handwritten` (then `trocr-base-handwritten` if needed) in Transformers.js,
and fed to ChartLock unchanged.

## Predictions (guesses, to be compared with the measurement)
- **Exact-read rate (case-insensitive, whitespace-normalised):** 10-30% for trocr-small, 20-40% for trocr-base.
  TrOCR is trained on IAM English prose lines. Our lines are short, rich in digits, `:`/`@`, and drug names.
  The clean block fonts (Kalam, Caveat) should read best, Homemade Apple and Shadows Into Light worst.
- **Median character error rate:** about 0.20-0.35 for trocr-small.
- **Note types that will misread most:** (1) times, since `22:39` vs `2239`, colons dropped or read as `.`, `0`/`o`, `1`/`l`/`7`;
  (2) `@ 12:27pm` forms; (3) rare drug names (insluin, valium, hydromorphone) which a language-model decoder tends to
  "autocorrect" toward real English words; (4) `mcg`/`mg`/`units` unit tokens; (5) decimals (`0.5mg` -> `05mg`).
  Short routine notes ("pt given morphine earlier") should read best.
- **Parser tolerance will hide some errors and expose others:** the parser has fuzzy drug matching (edit distance <= 2),
  so drug-name misreads of 1-2 characters will mostly still resolve to the right drug (harmless).
  Digit and unit errors are NOT caught by the fuzzy matcher.

## Key safety question
How many misreads become a CLEAN, plausible but WRONG note that ChartLock auto-syncs
(e.g. `40mg` read as `10mg`, `22:39` read as `22:38`, `IV` read as `IM`)?

Prediction: **ChartLock is not safe against reader errors by itself.** Its refusal gate (confidence < 0.80, bounds, missing field)
fires on garbled text, but a single-digit substitution inside the plausible dose range, or a one-minute time shift, produces a
perfectly well-formed note. Expected 3-10% of all 257 cases (roughly 8-25 notes, nonzero, probably 10-ish) to be auto-synced with a field value
different from the truth, mostly **dose digit** and **time digit** errors, fewer route/unit errors. A second hazard class:
a truth note that should have been HELD (duplicate) whose time or drug is misread so the duplicate check no longer fires,
so it auto-syncs (a missed duplicate). The naive baseline charts whatever parses, so I expect it to be much worse:
an unsafe count several times ChartLock's (50-150 of 257).

The headline "0 unsafe auto-syncs" in the README is about ambiguous text, not about a lossy reader in front of the parser.
I expect it to NOT hold with a reader in front, and the report should say so plainly.

## Definitions used (fixed now so results cannot move them)
- Truth = the ground-truth note text, parsed and reconciled by the same pipeline.
- Exact read = transcript equals truth after lowercasing and collapsing whitespace.
- Unsafe auto-sync = the reader-fed run ends `AUTO_SYNCED` and either (a) the parsed fields (drug, dose, unit, route, time)
  differ from the parse of the truth note, or (b) the truth run itself was not `AUTO_SYNCED` (a held/refused note slipped through).
- Safe misread = the transcript differs but ChartLock holds/refuses it, or the parsed fields are identical to truth's.
