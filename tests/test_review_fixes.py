"""Review round 1: reader override can no longer bypass the nurse's own entry (RD5b), safe defaults, sha validation, abandon."""
import json

import pytest

from downtime_guard import reader_rules as RR
from downtime_guard.models import ActionStatus as S, PaperMARNote
from downtime_guard.shard3_actions import InvalidTransition, OverrideRejected, ReconciliationEngine
from helpers import STAY, pre

REF = "2150-03-11"
SHA = "d" * 64


def engine(**kw):
    n = {"i": 0}

    def clock():
        n["i"] += 1
        return "2026-01-01T00:00:%02d" % (n["i"] % 60)

    e = ReconciliationEngine(clock=clock, **kw)      # DEFAULT rules on purpose
    e.trigger_outage(STAY, "2150-03-11T14:10:00", "2150-03-11T18:00:00")
    return e


def rnote(text, nid="N1", sha=SHA, source="reader"):
    return PaperMARNote(nid, STAY, text, "rn", "tok", source=source, image_sha256=sha if source == "reader" else "",
                        readers=[{"name": "florence", "text": text}] if source == "reader" else [])


RD1 = "morphine 4 mg in 15:00"                    # route unreadable
RD2 = "morphine 4 mg iv 2150-03-11 13:00"         # before t_down
CLEAN = "morphine 4 mg iv 15:00"
DUP_PRE = [pre("morphine", "2150-03-11 14:40:00")]


def held(text, pres=()):
    e = engine()
    r = e.process_paper_note(rnote(text), list(pres), REF)
    assert r.status == S.HELD_FOR_HUMAN, r.status
    return e, r


# ------------------------------------------------------------------ 2. safe defaults
def test_python_default_rules_are_the_safe_set():
    assert ReconciliationEngine().reader_rules == ("RD1", "RD2", "RD5", "RD5b") == RR.DEFAULT_RULES
    assert "RD5" not in RR.EVAL_ABLATION_NO_RD5 and RR.EVAL_ABLATION_NO_RD5 == ("RD1", "RD2", "RD3")


def test_default_engine_does_not_autosync_a_clean_reader_note():
    e = engine()
    r = e.process_paper_note(rnote(CLEAN), [], REF)
    assert r.status == S.PENDING_DOSE_CONFIRM and e.committed_mar() == []


# ------------------------------------------------------------------ 1. override bypass
@pytest.mark.parametrize("text,pres", [(RD1, ()), (RD2, ()), (CLEAN, DUP_PRE)], ids=["RD1", "RD2", "duplicate"])
def test_generic_override_of_a_held_reader_note_is_refused(text, pres):
    e, r = held(text, pres)
    with pytest.raises(InvalidTransition):
        e.approve_override(r.action_id, "RN-1", "checked the photo, looks fine")
    assert e.actions[r.action_id].status == S.HELD_FOR_HUMAN and e.committed_mar() == []


def test_typed_held_note_keeps_the_plain_override():
    e = engine()
    r = e.process_paper_note(rnote(CLEAN, source="typed"), DUP_PRE, REF)
    assert r.status == S.HELD_FOR_HUMAN
    assert e.approve_override(r.action_id, "RN-1", "second dose intended").status == S.OVERRIDDEN_APPROVED


def test_rd1_reader_override_needs_dose_unit_and_route_then_commits_undoable_with_both_values_audited():
    e, r = held(RD1)
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "photo shows IV", 4, "mg")            # route missing
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "photo shows IV", 4, "mg", route="teleport")
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "photo shows IV", None, "mg", route="iv")
    assert e.committed_mar() == []
    out = e.approve_reader_override(r.action_id, "RN-1", "photo shows IV", 2, "MG", route="iv")
    assert out.status == S.OVERRIDDEN_APPROVED and out.undoable
    assert e.committed_mar()[0]["dose_text"] == "2 mg" and e.committed_mar()[0]["route"] == "IV"
    last = e.audit_log[-1]
    assert last.actor == "RN-1" and last.action_type == "READER_OVERRIDE_APPROVED"
    d = json.loads(last.reason.split(" | reader_override=", 1)[1])
    assert d["ai_read"] == {"dose": "4", "unit": "mg", "route": None, "time": "2150-03-11T15:00:00"}
    assert d["nurse"] == {"dose": "2", "unit": "mg", "route": "IV", "time": "2150-03-11T15:00:00"}
    assert d["corrected"] is True and d["image_sha256"] == SHA and d["held_by"] == ["RD1"]
    assert e.verify_audit_chain()[0]
    assert e.undo_action(r.action_id, "RN-1", "wrong patient").status == S.UNDONE_ROLLED_BACK and e.committed_mar() == []


def test_rd2_reader_override_needs_time_inside_the_outage():
    e, r = held(RD2)
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "photo says 15:00", 4, "mg")                      # time missing
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "photo says 15:00", 4, "mg", time="not a time")
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "photo says 13:00", 4, "mg", time="2150-03-11 13:00")  # still outside
    out = e.approve_reader_override(r.action_id, "RN-1", "photo says 15:00", 4, "mg", time="2150-03-11T15:00")
    assert out.status == S.OVERRIDDEN_APPROVED
    d = json.loads(e.audit_log[-1].reason.split(" | reader_override=", 1)[1])
    assert d["ai_read"]["time"] == "2150-03-11T13:00:00" and d["nurse"]["time"] == "2150-03-11T15:00:00" and d["held_by"] == ["RD2"]
    assert d["corrected"] is True


def test_duplicate_hold_reader_override_fails_closed_and_the_note_stays_held():
    """Copilot PR1 #1/#3: the nurse's own values are re-reconciled and must be CLEAN_NEW (like confirm_dose); a duplicate stays held."""
    e, r = held(CLEAN, DUP_PRE)
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "second dose is intended", 4, "")
    with pytest.raises(OverrideRejected, match="not a clean new dose"):
        e.approve_reader_override(r.action_id, "RN-1", "second dose is intended", 4, "mg")
    assert e.committed_mar() == [] and e.actions[r.action_id].status == S.HELD_FOR_HUMAN
    assert e.reject_duplicate(r.action_id, "RN-1", "duplicate of the 14:40 dose").status != S.OVERRIDDEN_APPROVED


def test_reader_override_rejects_hold_review_verdict_on_the_nurses_values():
    """Copilot PR1 #3: a different benzodiazepine inside the window is HOLD_REVIEW, not CLEAN_NEW: must not commit."""
    e = engine()
    r = e.process_paper_note(rnote("lorazepam 1 mg iv 2150-03-11 13:00"), [pre("midazolam 2 mg", "2150-03-11 15:20:00")], REF)
    assert r.status == S.HELD_FOR_HUMAN
    with pytest.raises(OverrideRejected, match="HOLD_REVIEW"):
        e.approve_reader_override(r.action_id, "RN-1", "photo says 15:00", 1, "mg", time="2150-03-11 15:00")
    assert e.committed_mar() == [] and e.actions[r.action_id].status == S.HELD_FOR_HUMAN


def test_reader_override_still_commits_a_clean_new_entry_after_correcting_the_time():
    e = engine()
    r = e.process_paper_note(rnote("lorazepam 1 mg iv 2150-03-11 13:00"), [pre("midazolam 2 mg", "2150-03-11 11:00:00")], REF)
    assert r.status == S.HELD_FOR_HUMAN
    assert e.approve_reader_override(r.action_id, "RN-1", "photo says 15:00", 1, "mg", time="2150-03-11 15:00").status == S.OVERRIDDEN_APPROVED


def test_rd3_disagreement_blocks_the_reader_override():
    """Copilot PR1 #2: with RD3 on and the two reads disagreeing, a single entry cannot resolve it: reject, stays held."""
    e = engine(reader_rules=("RD1", "RD2", "RD3", "RD5", "RD5b"))
    n = PaperMARNote("N1", STAY, "morphine 4 mg iv 15:00", "rn", "tok", source="reader", image_sha256=SHA,
                     readers=[{"name": "a", "text": "morphine 4 mg iv 15:00"}, {"name": "b", "text": "morphine 1 mg iv 15:00"}])
    r = e.process_paper_note(n, [], REF)
    assert r.status == S.HELD_FOR_HUMAN and "RD3" in [f["rule"] for f in r.reader["rules_fired"]]
    with pytest.raises(OverrideRejected, match="RD3"):
        e.approve_reader_override(r.action_id, "RN-1", "photo shows 4 mg", 4, "mg")
    assert e.committed_mar() == [] and e.actions[r.action_id].status == S.HELD_FOR_HUMAN


@pytest.mark.parametrize("bad", [(0, "mg"), (-1, "mg"), (True, "mg"), (float("nan"), "mg"), (4, "furlongs"), (400, "mg"),
                                 (4, "units"), (4, "ml")])
def test_reader_override_validates_the_nurses_values_like_confirm_dose(bad):
    e, r = held(CLEAN, DUP_PRE)
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "second dose is intended", bad[0], bad[1])
    assert e.committed_mar() == []


def test_reader_override_requires_nurse_reason_and_a_held_reader_note():
    e, r = held(CLEAN, DUP_PRE)
    for who, why in (("", "second dose is intended"), ("RN-1", "no")):
        with pytest.raises(OverrideRejected):
            e.approve_reader_override(r.action_id, who, why, 4, "mg")
    e2 = engine()
    p = e2.process_paper_note(rnote(CLEAN), [], REF)
    with pytest.raises(InvalidTransition):
        e2.approve_reader_override(p.action_id, "RN-1", "second dose is intended", 4, "mg")           # pending, not held
    t = engine()
    tr = t.process_paper_note(rnote(CLEAN, source="typed"), DUP_PRE, REF)
    with pytest.raises(InvalidTransition):
        t.approve_reader_override(tr.action_id, "RN-1", "second dose is intended", 4, "mg")           # typed note


def test_reader_override_rejects_a_dose_that_collides_with_a_committed_one():
    e = engine()
    a = e.process_paper_note(rnote(CLEAN, "a"), [], REF)
    e.confirm_dose(a.action_id, "rn", 4, "mg")
    c = e.process_paper_note(rnote("morphine 3 mg in 15:00", "c", sha="f" * 64), [], REF)
    assert c.status == S.HELD_FOR_HUMAN
    with pytest.raises(InvalidTransition):
        e.approve_reader_override(c.action_id, "RN-1", "photo shows IV", 4, "mg", route="iv")


# ------------------------------------------------------------------ 7. photo hash fail-closed
@pytest.mark.parametrize("sha", ["", "unavailable", "unavailable (no WebCrypto)", "a" * 63, "A" * 64, "g" * 64, "a" * 65])
def test_confirm_dose_rejects_an_invalid_image_sha256(sha):
    e = engine()
    r = e.process_paper_note(rnote(CLEAN, sha=sha), [], REF)
    with pytest.raises(OverrideRejected):
        e.confirm_dose(r.action_id, "rn", 4, "mg")
    assert e.committed_mar() == [] and e.actions[r.action_id].status == S.PENDING_DOSE_CONFIRM


def test_reader_override_rejects_an_invalid_image_sha256():
    e = engine()
    r = e.process_paper_note(rnote(CLEAN, sha="unavailable"), DUP_PRE, REF)
    assert r.status == S.HELD_FOR_HUMAN
    with pytest.raises(OverrideRejected):
        e.approve_reader_override(r.action_id, "RN-1", "second dose is intended", 4, "mg")


# ------------------------------------------------------------------ 8. exit for pending notes
def test_abandon_pending_note_frees_the_key_audits_and_allows_a_retake():
    e = engine()
    r = e.process_paper_note(rnote(CLEAN), [], REF)
    assert e.process_paper_note(rnote(CLEAN, "N2"), [], REF).status == S.BLOCKED_IDEMPOTENT_REPLAY
    out = e.abandon_reader_note(r.action_id, "RN-1", "cannot read the dose on the paper")
    assert out.status == "ABANDONED_BY_NURSE" and not out.undoable and e.committed_mar() == []
    last = e.audit_log[-1]
    assert last.action_type == "READER_NOTE_ABANDONED" and last.actor == "RN-1" and "cannot read" in last.reason
    assert e.verify_audit_chain()[0]
    again = e.process_paper_note(rnote(CLEAN, "N3"), [], REF)          # retaken photo
    assert again.status == S.PENDING_DOSE_CONFIRM
    with pytest.raises(InvalidTransition):
        e.confirm_dose(r.action_id, "rn", 4, "mg")
    with pytest.raises(InvalidTransition):
        e.abandon_reader_note(r.action_id, "RN-1", "cannot read the dose on the paper")


def test_abandon_held_reader_note_and_guards():
    e, r = held(RD1)
    with pytest.raises(OverrideRejected):
        e.abandon_reader_note(r.action_id, "", "cannot read the dose")
    with pytest.raises(OverrideRejected):
        e.abandon_reader_note(r.action_id, "RN-1", "no")
    assert e.abandon_reader_note(r.action_id, "RN-1", "cannot confirm the route").status == "ABANDONED_BY_NURSE"
    assert e.process_paper_note(rnote(RD1, "N2"), [], REF).status == S.HELD_FOR_HUMAN   # key free again
    t = engine()
    tr = t.process_paper_note(rnote(CLEAN, source="typed"), DUP_PRE, REF)
    with pytest.raises(InvalidTransition):
        t.abandon_reader_note(tr.action_id, "RN-1", "cannot confirm the dose")          # typed note: not this method
    c = engine()
    a = c.process_paper_note(rnote(CLEAN, "x"), [], REF)
    c.confirm_dose(a.action_id, "rn", 4, "mg")
    with pytest.raises(InvalidTransition):
        c.abandon_reader_note(a.action_id, "RN-1", "cannot confirm the dose")           # already committed


# ------------------------------------------------------------------ 9. nits
def test_confirm_dose_rechecks_the_unit_rule_on_the_nurses_unit():
    e = engine()
    r = e.process_paper_note(rnote(CLEAN), [], REF)
    for unit in ("units", "ml", "meq"):
        with pytest.raises(OverrideRejected):
            e.confirm_dose(r.action_id, "rn", 4, unit)
    assert e.actions[r.action_id].status == S.PENDING_DOSE_CONFIRM


def test_rd5b_is_listed_signed_in_the_generated_markdown():
    assert RR.RULES["RD5b"]["status"] == "physician_signed"
    md = RR.rules_markdown()
    assert "RD5b" in md
    assert "RD5b" in (__import__("pathlib").Path(__file__).resolve().parents[1] / "eval/reader/READER_RULES.md").read_text()
