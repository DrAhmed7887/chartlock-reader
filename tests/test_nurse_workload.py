"""Nurse typing-cost proxy (eval/reader/nurse_workload.py) stays in sync with reader_rules_v4.json."""
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("nurse_workload", ROOT / "eval/reader/nurse_workload.py")
nw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nw)


def test_committed_workload_matches_recomputation():
    committed = json.loads((ROOT / "eval/results/nurse_workload_v1.json").read_text())
    assert committed == nw.compute()


def test_field_counts_per_outcome():
    assert nw.fields_typed({"case_id": "x", "status": "PENDING_DOSE_CONFIRM", "rules_fired": ["RD5"]}) == 2
    assert nw.fields_typed({"case_id": "x", "status": "HELD_FOR_HUMAN", "rules_fired": ["RD1", "RD2"]}) == 4
    assert nw.fields_typed({"case_id": "x", "status": "REFUSED_ESCALATED", "rules_fired": []}) == 5


def test_every_note_is_touched_by_a_human():
    r = nw.compute()
    assert r["notes_touched_by_a_human"] == r["n_notes"] == 257


def test_typing_is_compared_only_on_notes_that_belong_in_the_record():
    r = nw.compute()
    assert r["notes_that_belong_in_record"] + r["notes_needing_a_decision_not_typing"] == r["n_notes"]
    assert r["fields_typed_plain_reentry"] == 5 * r["notes_that_belong_in_record"]
    assert r["fields_typed_chartlock"] < r["fields_typed_plain_reentry"]
