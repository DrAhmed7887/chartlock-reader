"""Nurse typing cost on the reader path (proxy: fields typed, NOT time or effort).

Reads eval/results/reader_rules_v4.json (config florence_RD1_RD2strict_RD5, the signed rule set). Typing is compared
only on the notes that belong in the record (ground truth AUTO_SYNCED), because those are the only notes a nurse
should type into it under either method:

  PENDING_DOSE_CONFIRM -> dose + unit                                       (RD5 blind entry)        = 2
  HELD_FOR_HUMAN       -> dose + unit, + route if RD1 fired, + time if RD2   (RD5b approval)          = 2-4
  REFUSED_ESCALATED    -> drug + dose + unit + route + time                 (re-keyed from the photo) = 5
  plain re-entry       -> every field of every such note                                             = 5

The other notes (true duplicates, notes to review, unreadable notes) need a human decision (reject or escalate),
not typing, in both methods; they are counted as decisions. RD5b cannot approve a true duplicate or review hold
(approve_reader_override re-reconciles the nurse's values and refuses anything not CLEAN_NEW).

Not measured: time, mismatch retries, reading the photo, whether a nurse recognises a garbled duplicate.

Usage: python3 eval/reader/nurse_workload.py [--check]
"""
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "eval/results/reader_rules_v4.json"
OUT = ROOT / "eval/results/nurse_workload_v1.json"
CONFIG = "florence_RD1_RD2strict_RD5"
FULL = 5  # drug, dose, unit, route, time
BELONGS = "AUTO_SYNCED"  # ground truth: the note should go into the record


def fields_typed(case: dict) -> int:
    """Fields a nurse types to commit a note that belongs in the record."""
    status, rules = case["status"], set(case["rules_fired"])
    if status == "PENDING_DOSE_CONFIRM":
        return 2
    if status == "HELD_FOR_HUMAN":
        return 2 + ("RD1" in rules) + ("RD2" in rules)
    if status == "REFUSED_ESCALATED":
        return FULL
    if status == "AUTO_SYNCED":
        return 0
    raise ValueError("unexpected status %r in %s" % (status, case["case_id"]))


def compute() -> dict:
    cases = json.loads(SRC.read_text())["cases"][CONFIG]
    keep = [c for c in cases if c["truth_status"] == BELONGS]
    other = [c for c in cases if c["truth_status"] != BELONGS]
    per_status = Counter()
    for c in keep:
        per_status[c["status"]] += fields_typed(c)
    total, baseline = sum(per_status.values()), FULL * len(keep)
    return {
        "source": str(SRC.relative_to(ROOT)),
        "config": CONFIG,
        "n_notes": len(cases),
        "metric": "fields typed by the nurse from the photo, on notes that belong in the record (proxy, not time)",
        "notes_that_belong_in_record": len(keep),
        "belonging_notes_by_status": dict(sorted(Counter(c["status"] for c in keep).items())),
        "fields_by_status": dict(sorted(per_status.items())),
        "fields_typed_chartlock": total,
        "fields_typed_plain_reentry": baseline,
        "fields_saved": baseline - total,
        "fields_per_note_chartlock": round(total / len(keep), 2),
        "fields_per_note_plain_reentry": float(FULL),
        "notes_needing_a_decision_not_typing": len(other),
        "decision_notes_by_truth": dict(sorted(Counter(c["truth_status"] for c in other).items())),
        "notes_touched_by_a_human": sum(1 for c in cases if c["status"] != "AUTO_SYNCED"),
        "assumptions": [
            "typing is compared only on notes whose ground truth is AUTO_SYNCED; both methods type every field of those under plain re-entry",
            "held notes that belong in the record are approved via RD5b (dose + unit, + route if RD1, + time if RD2)",
            "a refused note that belongs in the record is re-keyed in full (5 fields)",
            "true duplicates, review holds and unreadable notes need a reject/escalate decision, 0 fields, in both methods",
            "typed fields only: not effort, time, mismatch retries or reading the photo; no timing study was run",
        ],
    }


def main() -> None:
    text = json.dumps(compute(), indent=1, sort_keys=True) + "\n"
    if "--check" in sys.argv:
        if OUT.read_text() != text:
            sys.exit("nurse_workload_v1.json is stale: re-run without --check")
        print("nurse_workload_v1.json matches")
        return
    OUT.write_text(text)
    print(text)


if __name__ == "__main__":
    main()
