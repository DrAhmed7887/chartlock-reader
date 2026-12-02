"""Candidate reader rules RD1-RD3 and the RD4 audit. All rules are pending sign-off; typed notes must be unaffected."""
import json

import pytest

from downtime_guard import reader_rules as RR
from downtime_guard.models import ActionStatus as S, PaperMARNote
from downtime_guard.shard3_actions import ReconciliationEngine
from helpers import STAY, pre

REF = "2150-03-11"
SHA = "a" * 64


def engine(rules=None):
    n = {"i": 0}

    def clock():
        n["i"] += 1
        return "2026-01-01T00:00:%02d" % (n["i"] % 60)

    e = ReconciliationEngine(clock=clock, reader_rules=RR.EVAL_ABLATION_NO_RD5 if rules is None else rules)
    e.trigger_outage(STAY, "2150-03-11T14:10:00", "2150-03-11T18:00:00")
    return e


def note(text, source="typed", readers=None, nid="N1"):
    return PaperMARNote(nid, STAY, text, "rn", "tok", source=source, image_sha256=SHA if source == "reader" else "",
                        readers=readers or [])


def reads(a, b=None):
    out = [{"name": "A", "text": a}]
    if b is not None:
        out.append({"name": "B", "text": b})
    return out


CLEAN = "morphine 4 mg iv 15:00"


def test_rule_signoff_statuses():
    assert set(RR.RULES) == {"RD1", "RD2", "RD3", "RD5", "RD5b"}
    for rid in ("RD1", "RD2", "RD5", "RD5b"):
        assert RR.RULES[rid]["status"] == "physician_signed" and RR.RULES[rid]["signed_on"] == "2026-12-01"
    assert RR.RULES["RD3"]["status"] == "pending_signoff"
    assert RR.RD2_VARIANT_STATUS == {"strict": "physician_signed", "pre_outage_ok": "pending_signoff"}


def test_typed_clean_note_still_syncs_and_has_no_reader_field():
    e = engine()
    r = e.process_paper_note(note(CLEAN), [], REF)
    assert r.status == S.AUTO_SYNCED and r.reader is None
    assert "reader" not in r.to_dict()
    assert "reader_audit" not in e.audit_log[-1].reason


def test_typed_note_without_route_is_not_held_by_reader_rules():
    typed = engine().process_paper_note(note("morphine 4 mg 15:00"), [], REF)
    assert typed.status == S.AUTO_SYNCED  # soft route flag only, as today


def test_rd1_route_missing_holds_reader_note():
    e = engine()
    r = e.process_paper_note(note("morphine 4 mg in 15:00", "reader", reads("morphine 4 mg in 15:00")), [], REF)
    assert r.status == S.HELD_FOR_HUMAN
    assert RR.REASON_ROUTE in r.reconciliation.reasons
    assert [f["rule"] for f in r.reader["rules_fired"]] == ["RD1"]


def test_rd1_reader_note_with_route_syncs():
    r = engine().process_paper_note(note(CLEAN, "reader", reads(CLEAN)), [], REF)
    assert r.status == S.AUTO_SYNCED and r.reader["rules_fired"] == []


def test_rd2_time_outside_outage_holds():
    t = "morphine 4 mg iv 2150-03-11 13:00"   # before t_down 14:10
    r = engine().process_paper_note(note(t, "reader", reads(t)), [], REF)
    assert r.status == S.HELD_FOR_HUMAN
    assert RR.REASON_TIME in r.reconciliation.reasons
    typed = engine().process_paper_note(note(t), [], REF)
    assert typed.status == S.AUTO_SYNCED   # typed behaviour unchanged


def test_rd2_after_t_up_holds():
    t = "morphine 4 mg iv 2150-03-11 19:30"
    r = engine().process_paper_note(note(t, "reader", reads(t)), [], REF)
    assert r.status == S.HELD_FOR_HUMAN and r.reader["rules_fired"][0]["rule"] == "RD2"


@pytest.mark.parametrize("b", ["morphine 1 mg iv 15:00", "morphine 4 mg im 15:00", "morphine 4 mg iv 15:01",
                               "morphine 4 mcg iv 15:00", "hydromorphone 4 mg iv 15:00"])
def test_rd3_disagreement_holds_and_keeps_both_reads(b):
    e = engine()
    r = e.process_paper_note(note(CLEAN, "reader", reads(CLEAN, b)), [], REF)
    assert r.status == S.HELD_FOR_HUMAN
    assert RR.REASON_DISAGREE in r.reconciliation.reasons
    assert [x["text"] for x in r.reader["readers"]] == [CLEAN, b]
    assert [x["name"] for x in r.reader["readers"]] == ["A", "B"]


def test_rd3_agreement_after_normalisation_passes_through():
    b = "MORPHINE 4mg IV 1500"      # different text, same parse
    r = engine().process_paper_note(note(CLEAN, "reader", reads(CLEAN, b)), [], REF)
    assert r.status == S.AUTO_SYNCED and r.reader["rules_fired"] == []


def test_rd3_agreement_still_goes_through_chartlock_duplicate_hold():
    e = engine()
    r = e.process_paper_note(note(CLEAN, "reader", reads(CLEAN, CLEAN)), [pre("morphine", "2150-03-11 14:40:00")], REF)
    assert r.status == S.HELD_FOR_HUMAN and r.reconciliation.verdict == "DUPLICATE_HARD_HOLD"
    assert r.reader["rules_changed_outcome"] is False


def test_disabled_rules_behave_like_typed():
    t = "morphine 4 mg in 15:00"
    r = engine(rules=()).process_paper_note(note(t, "reader", reads(t)), [], REF)
    assert r.status == S.AUTO_SYNCED


def test_rd4_audit_fields_present_in_hash_chain():
    e = engine()
    t = "morphine 4 mg in 15:00"
    r = e.process_paper_note(note(t, "reader", reads(t, "morphine 4 mg iv 15:00")), [], REF)
    entry = e.audit_log[r.audit_seq - 1]
    assert "reader_audit=" in entry.reason
    ev = json.loads(entry.reason.split("reader_audit=", 1)[1])
    assert ev["image_sha256"] == SHA
    assert [x["name"] for x in ev["readers"]] == ["A", "B"]
    assert {f["rule"] for f in ev["rules_fired"]} == {"RD1", "RD3"}
    assert e.verify_audit_chain() == (True, len(e.audit_log))
    e.audit_log[r.audit_seq - 1].reason = entry.reason.replace(SHA, "b" * 64)
    assert not e.verify_audit_chain()[0]       # tampering with the evidence breaks the chain


def test_rd4_audit_on_synced_refused_and_unknown_stay():
    e = engine()
    ok = e.process_paper_note(note(CLEAN, "reader", reads(CLEAN)), [], REF)
    bad = e.process_paper_note(note("xqzvtl ???", "reader", reads("xqzvtl ???"), nid="N2"), [], REF)
    other = PaperMARNote("N3", "NOPE", CLEAN, "rn", "t", source="reader", image_sha256=SHA, readers=reads(CLEAN))
    unk = e.process_paper_note(other, [], REF)
    assert (ok.status, bad.status, unk.status) == (S.AUTO_SYNCED, S.REFUSED_ESCALATED, S.REFUSED_ESCALATED)
    for r in (ok, bad, unk):
        assert "reader_audit=" in e.audit_log[r.audit_seq - 1].reason and r.reader["image_sha256"] == SHA


def test_primary_read_must_equal_raw_text():
    with pytest.raises(ValueError):
        engine().process_paper_note(note(CLEAN, "reader", reads("something else")), [], REF)


def test_unknown_source_rejected():
    with pytest.raises(ValueError):
        engine().process_paper_note(note(CLEAN, source="ocr"), [], REF)
