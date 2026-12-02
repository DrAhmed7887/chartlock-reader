"""RD5 dose-confirm tap and the RD2 variants (RD2 strict signed, pre_outage_ok pending; typed notes unchanged)."""
import json

import pytest

from downtime_guard import reader_rules as RR
from downtime_guard.models import ActionStatus as S, PaperMARNote
from downtime_guard.shard3_actions import InvalidTransition, OverrideRejected, ReconciliationEngine
from helpers import STAY, pre

REF = "2150-03-11"
SHA = "b" * 64
RULES = ("RD1", "RD2", "RD5")   # the v3/v4 eval configuration, passed explicitly


def engine(rules=RULES, variant="strict"):
    n = {"i": 0}

    def clock():
        n["i"] += 1
        return "2026-01-01T00:00:%02d" % (n["i"] % 60)

    e = ReconciliationEngine(clock=clock, reader_rules=rules, rd2_variant=variant)
    e.trigger_outage(STAY, "2150-03-11T14:10:00", "2150-03-11T18:00:00")
    return e


def rnote(text, nid="N1", source="reader"):
    return PaperMARNote(nid, STAY, text, "rn", "tok", source=source, image_sha256=SHA if source == "reader" else "",
                        readers=[{"name": "florence", "text": text}] if source == "reader" else [])


def test_demo_rules_include_rd5_and_ablation_constant_unchanged():
    assert RR.DEMO_RULES == ("RD1", "RD2", "RD5", "RD5b") and RR.EVAL_ABLATION_NO_RD5 == ("RD1", "RD2", "RD3")
    assert RR.RULES["RD5"]["status"] == "physician_signed"
    assert RR.RULES["RD3"]["status"] == "pending_signoff" and RR.RD2_VARIANT_STATUS["pre_outage_ok"] == "pending_signoff"


def test_reader_note_waits_for_confirmation_and_nothing_is_synced():
    e = engine()
    r = e.process_paper_note(rnote("morphine 4 mg iv 15:00"), [], REF)
    assert r.status == S.PENDING_DOSE_CONFIRM and not r.undoable
    assert e.committed_mar() == []
    ev = r.reader
    assert ev["image_sha256"] == SHA and ev["rules_changed_outcome"]
    assert {"rule": "RD5", "reason": "reader_dose_confirm", "read_dose": "4", "read_unit": "mg"} in ev["rules_fired"]
    assert e.audit_log[-1].action_type == "DOSE_CONFIRM_PENDING" and "reader_audit=" in e.audit_log[-1].reason


def test_typed_note_unchanged_by_rd5():
    e = engine()
    r = e.process_paper_note(rnote("morphine 4 mg iv 15:00", source="typed"), [], REF)
    assert r.status == S.AUTO_SYNCED


def test_other_hold_reasons_keep_their_status():
    e = engine()
    assert e.process_paper_note(rnote("morphine 4 mg 15:00", "a"), [], REF).status == S.HELD_FOR_HUMAN  # RD1
    assert e.process_paper_note(rnote("morphine ?mg iv 15:00", "b"), [], REF).status == S.REFUSED_ESCALATED
    dup = engine().process_paper_note(rnote("morphine 4 mg iv 14:06"), [pre("Morphine Sulfat 4mg/1mL 1mL VIAL", "2150-03-11 13:41:00")], REF)
    assert dup.status == S.HELD_FOR_HUMAN


def test_confirm_same_dose_commits_audited_and_undoable():
    e = engine()
    r = e.process_paper_note(rnote("morphine 4 mg iv 15:00"), [], REF)
    out = e.confirm_dose(r.action_id, "rn_a", 4, "mg")
    assert out.status == S.DOSE_CONFIRMED_SYNCED and out.undoable
    assert len(e.committed_mar()) == 1
    last = e.audit_log[-1]
    assert last.action_type == "DOSE_CONFIRMED" and last.actor == "rn_a"
    d = json.loads(last.reason.split("dose_confirm=", 1)[1])
    assert d == {"read": {"dose": "4", "unit": "mg"}, "confirmed": {"dose": "4", "unit": "mg"}, "corrected": False, "image_sha256": SHA}
    assert e.verify_audit_chain()[0]
    u = e.undo_action(r.action_id, "rn_a", "wrong patient photo")
    assert u.status == S.UNDONE_ROLLED_BACK and e.committed_mar() == []
    with pytest.raises(InvalidTransition):
        e.confirm_dose(r.action_id, "rn_a", 4, "mg")


def test_confirm_with_corrected_dose_records_both():
    e = engine()
    r = e.process_paper_note(rnote("morphine 4 mg iv 15:00"), [], REF)
    out = e.confirm_dose(r.action_id, "rn_a", 2, "mg")
    assert out.status == S.DOSE_CONFIRMED_SYNCED and out.extracted.dose_value == 2.0
    d = json.loads(e.audit_log[-1].reason.split("dose_confirm=", 1)[1])
    assert d["corrected"] and d["read"]["dose"] == "4" and d["confirmed"]["dose"] == "2"
    assert e.committed_mar()[0]["dose_text"] == "2 mg"
    assert e.verify_audit_chain()[0]


def test_confirm_input_validation_and_state():
    e = engine()
    r = e.process_paper_note(rnote("morphine 4 mg iv 15:00"), [], REF)
    for bad in [("", 4, "mg"), ("rn", 0, "mg"), ("rn", -1, "mg"), ("rn", True, "mg"), ("rn", float("nan"), "mg"),
                ("rn", 4, "furlongs"), ("rn", 400, "mg")]:
        with pytest.raises(OverrideRejected):
            e.confirm_dose(r.action_id, *bad)
    assert e.actions[r.action_id].status == S.PENDING_DOSE_CONFIRM
    with pytest.raises(InvalidTransition):
        e.confirm_dose("ACT-99999", "rn", 4, "mg")


def test_replay_blocked_while_pending():
    e = engine()
    e.process_paper_note(rnote("morphine 4 mg iv 15:00"), [], REF)
    assert e.process_paper_note(rnote("morphine 4 mg iv 15:00", "N2"), [], REF).status == S.BLOCKED_IDEMPOTENT_REPLAY


def test_second_pending_dose_is_rechecked_at_confirm_time():
    e = engine()
    a = e.process_paper_note(rnote("morphine 4 mg iv 15:00", "a"), [], REF)
    b = e.process_paper_note(rnote("morphine 4 mg iv 15:20", "b"), [], REF)
    assert a.status == b.status == S.PENDING_DOSE_CONFIRM
    assert e.confirm_dose(a.action_id, "rn", 4, "mg").status == S.DOSE_CONFIRMED_SYNCED
    assert e.confirm_dose(b.action_id, "rn", 4, "mg").status == S.HELD_FOR_HUMAN  # now a duplicate of the first
    assert len(e.committed_mar()) == 1


def test_rd5_off_auto_syncs_as_before():
    e = engine(rules=("RD1", "RD2"))
    assert e.process_paper_note(rnote("morphine 4 mg iv 15:00"), [], REF).status == S.AUTO_SYNCED


def test_rd2_variants():
    before = "morphine 4 mg iv 2150-03-11 13:00"
    after = "morphine 4 mg iv 2150-03-11 19:00"
    assert engine(("RD2",), "strict").process_paper_note(rnote(before), [], REF).status == S.HELD_FOR_HUMAN
    assert engine(("RD2",), "pre_outage_ok").process_paper_note(rnote(before), [], REF).status == S.AUTO_SYNCED
    assert engine(("RD2",), "strict").process_paper_note(rnote(after), [], REF).status == S.HELD_FOR_HUMAN
    assert engine(("RD2",), "pre_outage_ok").process_paper_note(rnote(after), [], REF).status == S.HELD_FOR_HUMAN
    with pytest.raises(ValueError):
        engine(("RD2",), "loose")


def test_rd2_pre_outage_ok_has_no_upper_bound_on_open_outage():
    e = ReconciliationEngine(reader_rules=("RD2",), rd2_variant="pre_outage_ok", clock=lambda: "2026-01-01T00:00:00")
    e.trigger_outage(STAY, "2150-03-11T14:10:00", None)
    assert e.process_paper_note(rnote("morphine 4 mg iv 2150-03-12 09:00"), [], REF).status == S.AUTO_SYNCED
