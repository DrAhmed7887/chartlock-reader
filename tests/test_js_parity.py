"""Python vs JavaScript parity: web/engine.js must reproduce the Python engine exactly."""
from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from downtime_guard import formulary as F
from downtime_guard.models import PaperMARNote, PreOutageDose
from downtime_guard.shard1_extract import extract_dose
from downtime_guard.shard3_actions import GuardError, ReconciliationEngine, idempotency_key

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node") or "/opt/homebrew/bin/node"
REF = "2150-03-11"
STAY = "S1"
OUTAGE = [{"stay": STAY, "t_down": "2150-03-11T14:10:00", "t_up": "2150-03-11T18:00:00"}]

pytestmark = pytest.mark.skipif(not Path(NODE).exists(), reason="node not installed")


def pre(label, charttime):
    c = F.normalize_drug(label)
    return {"stay_id": STAY, "charttime": charttime, "raw_name": label, "canonical_drug": c,
            "drug_class": F.drug_class(c), "gsn": "000000", "dose_text": "", "route": ""}


def note(text, token="", stay=None):
    d = {"op": "note", "text": text, "token": token}
    if stay:
        d["stay"] = stay
    return d


def sc(name, pres, steps, outages=None):
    return {"name": name, "stay": STAY, "reference_date": REF, "pre": pres, "steps": steps,
            "outages": OUTAGE if outages is None else outages}


MORPH = pre("Morphine Sulfat 4mg/1mL 1mL VIAL", "2150-03-11 13:41:00")
SCENARIOS = [
    sc("brand_duplicate_hold_reject", [MORPH],
       [note("Duramorph 4 mg IV 14:06", "t1"), {"op": "reject", "id": "ACT-00001", "who": "", "reason": "duplicate"},
        {"op": "reject", "id": "ACT-00001", "who": "rn_a", "reason": "abc"},
        {"op": "reject", "id": "ACT-00001", "who": "rn_a", "reason": "charted 25 min earlier"},
        note("Duramorph 4 mg IV 14:06", "t2"), {"op": "verify"}]),
    sc("clean_new_replay_undo_resubmit", [MORPH],
       [note("Zofran 4 mg IV 14:20", "a"), note("Zofran 4 mg IV 14:20", "b"),
        {"op": "undo", "id": "ACT-00001", "who": "pharm_b", "reason": "entered on wrong stay"},
        {"op": "undo", "id": "ACT-00001", "who": "pharm_b", "reason": "entered on wrong stay"},
        note("Zofran 4 mg IV 14:20", "c")]),
    sc("pyxis_truncation_heparin", [pre("Hepari 25000UNIT/250mL 250mL BAG", "2150-03-11 13:00:00")],
       [note("heparin 5000 units SQ 15:00")]),
    sc("skew_inside_buffer", [pre("Lovenox 40mg/0.4mL SYR", "2150-03-11 02:05:00")],
       [note("lovenox 40 mg SQ 14:20")]),
    sc("skew_exact_boundary", [pre("Lovenox 40mg/0.4mL SYR", "2150-03-11 02:05:00")],
       [note("lovenox 40 mg SQ 14:25")]),
    sc("skew_just_outside", [pre("Lovenox 40mg/0.4mL SYR", "2150-03-11 02:05:00")],
       [note("lovenox 40 mg SQ 14:30")]),
    sc("dextrose_50_variants", [pre("Dextrose 50% 25g/50mL SYR", "2150-03-11 14:00:00")],
       [note("dextrose 50 g IV 14:30"), note("D50 25 g IV 14:30", "x"), note("dextrose 50% 25 g IV 14:30", "y")]),
    sc("ambiguous_12h_time", [MORPH],
       [note("morphine 4 mg IV 2:10"), note("morphine 4 mg IV 2:10 pm"), note("morphine 4 mg IV 02:10")]),
    sc("missing_dose", [MORPH],
       [note("morphine ?mg IV 14:30"), note("morphine IV 14:30"), note("morphine unclear dose 14:30")]),
    sc("out_of_bounds", [],
       [note("morphine 400 mg IV 14:30"), note("heparin 100000 units SQ 14:30"), note("morphine -4 mg IV 14:30"),
        note("heparin 5 mg SQ 14:30"), note("fentanyl 2 mg IV 14:30"),
        note("morphine 25 mg IV 14:30"), note("hydromorphone 6 mg IV 14:30"),
        note("fentanyl 300 mcg IV 14:30"), note("vancomycin 2800 mg IV 14:30")]),
    sc("contradictory", [MORPH],
       [note("morphine 4 mg or hydromorphone 1 mg IV 14:30"), note("morphine 4 mg 6 mg IV 14:30"),
        note("morphine 4 mg 60 IV 14:30")]),
    sc("override_undo_audit_chain", [MORPH],
       [note("Dilaudid 1 mg IV 14:06", "n1"), {"op": "override", "id": "ACT-00001", "who": "rn_a", "reason": "ok"},
        {"op": "override", "id": "ACT-00001", "who": "  ", "reason": "pt reports 9/10 pain"},
        {"op": "override", "id": "ACT-00001", "who": "rn_a", "reason": "pt reports 9/10 pain, approving"},
        note("Zofran 4 mg IV 14:06", "n2"),
        {"op": "undo", "id": "ACT-00001", "who": "pharmacist_b", "reason": "override was premature"},
        {"op": "override", "id": "ACT-00001", "who": "rn_a", "reason": "second try again"},
        {"op": "override", "id": "ACT-00099", "who": "rn_a", "reason": "unknown action"},
        note("Dilaudid 1 mg IV 14:06", "n3"), {"op": "verify"}, {"op": "tamper", "seq": 3}]),
    sc("unknown_stay_refused", [MORPH], [note("morphine 4 mg IV 14:30", "", "NOPE")]),
    sc("unicode_reason_hash", [MORPH],
       [note("Duramorph 4 mg IV 14:06"),
        {"op": "reject", "id": "ACT-00001", "who": "Dr. Müller", "reason": "doppelt gegeben, bitte prüfen ✓ \U0001F600"}]),
    sc("class_overlap_benzo_and_opioid", [pre("LORazepam 2mg/1mL 1mL VIAL", "2150-03-11 14:00:00"), MORPH],
       [note("Valium 5 mg IV 14:30"), note("Dilaudid 1 mg IV 14:30"), note("fentanyl 50 mcg IV 14:30")]),
    sc("typos_and_abbreviations", [MORPH],
       [note("morphin 4 mg IV 14:30"), note("MSO4 4 mg IV 14:30", "z"), note("heprin 5000 units SQ 14:30"),
        note("nitroglyc 0.4 mg SL 14:30")]),
    sc("time_formats", [],
       [note("ketorolac 15 mg IV 2150-03-11 14:30"), note("ketorolac 15 mg IV 2:30 pm", "k2"),
        note("ketorolac 15 mg IV 1430", "k3"), note("0830 ketorolac 15 mg", "k4"), note("ketorolac 15 mg IV 25:70"),
        note("ketorolac 15 mg IV 0:30 am")]),
    sc("no_outage_no_stay", [], [note("morphine 4 mg IV 14:30")], outages=[]),
    sc("prototype_keys_unknown_stay", [MORPH],
       [note("morphine 4 mg IV 14:30", "", "constructor"),
        note("morphine 4 mg IV 14:30", "", "toString"),
        note("morphine 4 mg IV 14:30", "", "__proto__")]),
    sc("bankers_rounding_quarter_min", [pre("Morphine Sulfat 4mg/1mL 1mL VIAL", "2150-03-11 14:19:45")],
       [note("morphine 4 mg IV 14:30")]),
]

def rnote(text, readers=None, sha="c" * 64, token=""):
    return {"op": "note", "text": text, "token": token, "source": "reader", "sha": sha,
            "readers": readers or [{"name": "florence", "text": text}]}


def confirm(who, dose, unit, aid="ACT-00001"):
    return {"op": "confirm", "id": aid, "who": who, "dose": dose, "unit": unit}


def rsc(name, pres, steps, rules, variant="strict"):
    d = sc(name, pres, steps)
    d["reader_rules"] = list(rules)
    d["rd2_variant"] = variant
    return d


DEMO = ["RD1", "RD2", "RD5"]
SAFE = ["RD1", "RD2", "RD5", "RD5b"]


def rov(aid, who, dose, unit, route=None, time=None, reason="checked against the photo"):
    return {"op": "reader_override", "id": aid, "who": who, "reason": reason, "dose": dose, "unit": unit, "route": route, "time": time}


def dsc(name, pres, steps):
    """A scenario that builds BOTH engines with the DEFAULT constructor (no reader_rules passed)."""
    d = sc(name, pres, steps)
    d.pop("reader_rules", None)
    d.pop("rd2_variant", None)
    return d


DEFAULT_CTOR = [
    dsc("default_ctor_reader_note_waits_for_nurse", [], [rnote("morphine 4 mg iv 15:00"), confirm("rn", 4, "mg"), {"op": "verify"}]),
    dsc("default_ctor_rd1_generic_override_refused_then_blind_entry", [],
        [rnote("morphine 4 mg in 15:00"), {"op": "override", "id": "ACT-00001", "who": "RN-1", "reason": "checked the photo"},
         rov("ACT-00001", "RN-1", 4, "mg"), rov("ACT-00001", "RN-1", 4, "mg", route="teleport"), rov("ACT-00001", "RN-1", 400, "mg", route="iv"),
         rov("ACT-00001", "RN-1", 4, "units", route="iv"), rov("ACT-00001", "RN-1", 2, "MG", route="iv"),
         {"op": "undo", "id": "ACT-00001", "who": "RN-1", "reason": "wrong patient"}, {"op": "verify"}]),
    dsc("default_ctor_rd2_blind_entry_time", [],
        [rnote("morphine 4 mg iv 2150-03-11 13:00"), rov("ACT-00001", "RN-1", 4, "mg"), rov("ACT-00001", "RN-1", 4, "mg", time="nope"),
         rov("ACT-00001", "RN-1", 4, "mg", time="2150-03-11 13:00"), rov("ACT-00001", "RN-1", 4, "mg", time="2150-03-11T15:00"),
         {"op": "verify"}]),
    dsc("default_ctor_duplicate_hold_blind_entry", [pre("morphine", "2150-03-11 14:40:00")],
        [rnote("morphine 4 mg iv 15:00"), rov("ACT-00001", "RN-1", 4, ""), rov("ACT-00001", "RN-1", 4, "mg", reason="no"),
         rov("ACT-00001", "RN-1", 4, "mg"), rov("ACT-00001", "RN-1", 4, "mg"), {"op": "verify"}]),
    dsc("default_ctor_override_hold_review_stays_held", [pre("midazolam 2 mg", "2150-03-11 15:20:00")],
        [rnote("lorazepam 1 mg iv 2150-03-11 13:00"), rov("ACT-00001", "RN-1", 1, "mg", time="2150-03-11 15:00"),
         {"op": "reject", "id": "ACT-00001", "who": "RN-1", "reason": "overlaps the midazolam dose"}, {"op": "verify"}]),
    dsc("default_ctor_override_clean_after_time_correction", [pre("midazolam 2 mg", "2150-03-11 11:00:00")],
        [rnote("lorazepam 1 mg iv 2150-03-11 13:00"), rov("ACT-00001", "RN-1", 1, "mg", time="2150-03-11 15:00"), {"op": "verify"}]),
    rsc("rd3_disagreement_blocks_reader_override", [],
        [rnote("morphine 4 mg iv 15:00", readers=[{"name": "a", "text": "morphine 4 mg iv 15:00"}, {"name": "b", "text": "morphine 1 mg iv 15:00"}]),
         rov("ACT-00001", "RN-1", 4, "mg"), {"op": "abandon", "id": "ACT-00001", "who": "RN-1", "reason": "reads disagree, retake"}, {"op": "verify"}],
        ["RD1", "RD2", "RD3", "RD5", "RD5b"]),
    dsc("default_ctor_collision_with_committed", [],
        [rnote("morphine 4 mg iv 15:00", token="a"), confirm("rn", 4, "mg"),
         rnote("morphine 3 mg in 15:00", token="c", sha="f" * 64), rov("ACT-00002", "RN-1", 4, "mg", route="iv")]),
    dsc("default_ctor_bad_sha_override_fails_closed", [pre("morphine", "2150-03-11 14:40:00")],
        [rnote("morphine 4 mg iv 15:00", sha="unavailable"), rov("ACT-00001", "RN-1", 4, "mg")]),
    dsc("default_ctor_bad_sha_confirm_fails_closed", [],
        [rnote("morphine 4 mg iv 15:00", sha="unavailable"), confirm("rn", 4, "mg"),
         rnote("morphine 4 mg iv 16:00", sha="", token="b"), confirm("rn", 4, "mg", "ACT-00002"),
         rnote("morphine 4 mg iv 16:30", sha="A" * 64, token="c"), confirm("rn", 4, "mg", "ACT-00003"),
         rnote("morphine 4 mg iv 17:00", sha="a" * 63, token="d"), confirm("rn", 4, "mg", "ACT-00004")]),
    dsc("default_ctor_abandon_then_retake", [],
        [rnote("morphine 4 mg iv 15:00"), {"op": "abandon", "id": "ACT-00001", "who": "RN-1", "reason": "cannot confirm the dose"},
         {"op": "abandon", "id": "ACT-00001", "who": "RN-1", "reason": "again"}, confirm("rn", 4, "mg"),
         rnote("morphine 4 mg iv 15:00", token="retake"), confirm("rn", 4, "mg", "ACT-00002"),
         {"op": "abandon", "id": "ACT-00002", "who": "RN-1", "reason": "already committed"}, {"op": "verify"}]),
    dsc("default_ctor_abandon_held_and_typed", [pre("morphine", "2150-03-11 14:40:00")],
        [rnote("morphine 4 mg in 15:00"), {"op": "abandon", "id": "ACT-00001", "who": "", "reason": "cannot confirm the route"},
         {"op": "abandon", "id": "ACT-00001", "who": "RN-1", "reason": "cannot confirm the route"},
         dict(note("morphine 4 mg iv 15:00", "t"), source="typed"), {"op": "abandon", "id": "ACT-00002", "who": "RN-1", "reason": "typed note, no"},
         {"op": "override", "id": "ACT-00002", "who": "RN-1", "reason": "typed note keeps the plain override"}, {"op": "verify"}]),
    dsc("default_ctor_confirm_unit_rule", [], [rnote("morphine 4 mg iv 15:00"), confirm("rn", 4, "units"), confirm("rn", 4, "ml"), confirm("rn", 4, "mg")]),
    rsc("rd5b_explicit_set_matches", [], [rnote("morphine 4 mg in 15:00"), rov("ACT-00001", "rn", 4, "mg", route="sq")], SAFE),
]
READER_HANDWRITTEN = [
    rsc("rd5_pending_confirm_same_dose", [], [rnote("morphine 4 mg iv 15:00"), confirm("rn_a", 4, "mg"),
                                              {"op": "undo", "id": "ACT-00001", "who": "rn_a", "reason": "wrong photo uploaded"}, {"op": "verify"}], DEMO),
    rsc("rd5_corrected_dose_and_errors", [], [rnote("morphine 4 mg iv 15:00"), confirm("", 4, "mg"), confirm("rn", 0, "mg"),
                                              confirm("rn", 4, "parsecs"), confirm("rn", 400, "mg"), confirm("rn", 2.5, "MG"),
                                              confirm("rn", 2.5, "mg"), confirm("rn", 4, "mg", "ACT-00077")], DEMO),
    rsc("rd5_corrected_unit_mcg", [], [rnote("fentanyl 50 mcg iv 15:00"), confirm("rn", 0.05, "mg")], DEMO),
    rsc("rd5_second_pending_rechecked", [], [rnote("morphine 4 mg iv 15:00", token="a"), rnote("morphine 4 mg iv 15:20", token="b"),
                                             confirm("rn", 4, "mg"), confirm("rn", 4, "mg", "ACT-00002"),
                                             {"op": "reader_override", "id": "ACT-00002", "who": "rn_b", "reason": "second dose intended", "dose": 4, "unit": "mg"},
                                             {"op": "verify"}], DEMO),
    rsc("rd5_replay_while_pending", [], [rnote("morphine 4 mg iv 15:00"), rnote("morphine 4 mg iv 15:00", token="r2")], DEMO),
    rsc("rd5_other_holds_keep_status", [MORPH], [rnote("morphine 4 mg 15:00"), rnote("morphine ?mg iv 15:00"),
                                                  rnote("Duramorph 4 mg iv 14:06", token="d"), confirm("rn", 4, "mg")], DEMO),
    rsc("rd5_corrected_collides_with_pre", [pre("Morphine Sulfat 4mg/1mL 1mL VIAL", "2150-03-11 15:10:00")],
        [rnote("morphine 4 mg iv 15:50"), confirm("rn", 4, "mg")], DEMO),
    rsc("rd5_off_autosync", [], [rnote("morphine 4 mg iv 15:00"), {"op": "undo", "id": "ACT-00001", "who": "rn", "reason": "test undo reader"}], ["RD1", "RD2"]),
    rsc("typed_note_ignores_rd5", [], [note("morphine 4 mg iv 15:00"), confirm("rn", 4, "mg")], DEMO),
    rsc("rd2_strict_before_outage", [], [rnote("morphine 4 mg iv 2150-03-11 13:00")], ["RD2"], "strict"),
    rsc("rd2_pre_ok_before_outage", [], [rnote("morphine 4 mg iv 2150-03-11 13:00")], ["RD2"], "pre_outage_ok"),
    rsc("rd2_pre_ok_after_outage", [], [rnote("morphine 4 mg iv 2150-03-11 19:00")], ["RD2"], "pre_outage_ok"),
    rsc("rd2_open_outage_pre_ok", [], [rnote("morphine 4 mg iv 2150-03-12 09:00")], ["RD2"], "pre_outage_ok"),
    rsc("rd1_route_missing_unicode_read", [], [rnote("morphine 4 mg 15:00 \u00e9\u2713 \U0001F600", [{"name": "fl\u00f6rence", "text": "morphine 4 mg 15:00 \u00e9\u2713 \U0001F600"}])],
        ["RD1", "RD3"]),
    rsc("rd3_disagree", [], [rnote("morphine 4 mg iv 15:00", [{"name": "A", "text": "morphine 4 mg iv 15:00"},
                                                              {"name": "B", "text": "morphine 1 mg in 15:05"}])], ["RD1", "RD2", "RD3"]),
    rsc("rd3_agree_then_confirm", [], [rnote("morphine 4 mg iv 15:00", [{"name": "A", "text": "morphine 4 mg iv 15:00"},
                                                                         {"name": "B", "text": "morphine 4 mg iv 15:00"}]), confirm("rn", 4, "mg")],
        ["RD1", "RD2", "RD3", "RD5"]),
    rsc("reader_unknown_stay", [], [dict(rnote("morphine 4 mg iv 15:00"), stay="NOPE")], DEMO),
]
READER_HANDWRITTEN += DEFAULT_CTOR
for _s in READER_HANDWRITTEN:
    _s["name"] = "reader_" + _s["name"]


def florence_scenarios():
    """Every Florence-2 transcript (257 handwritten benchmark notes) through the reader path, five rule configurations.

    Each case is its own scenario: one reader note, then a nurse confirm with the truth dose (an error trace, identical on
    both sides, when the note is not waiting for confirmation)."""
    sys.path[:0] = [str(ROOT / "src"), str(ROOT / "eval"), str(ROOT / "eval" / "reader")]
    import run_benchmark as rb
    from downtime_guard.mimic_loader import default_outage, load_stays
    man = {c["case_id"]: c for c in json.loads((ROOT / "eval/reader/manifest.json").read_text())["cases"]}
    fl = {c["case_id"]: c["transcript"] for c in json.loads((ROOT / "eval/reader/transcripts_florence_base_ft_q8_wasm.json").read_text())["cases"]}
    ts = {c["case_id"]: c["transcript"] for c in json.loads((ROOT / "eval/reader/transcripts_trocr_small.json").read_text())["cases"]}
    stays = load_stays(None)
    gen = rb.Generator(stays, 42)
    cases = gen.build()   # once: build() is not idempotent
    configs = [("RD1_RD2strict_RD5", ["RD1", "RD2", "RD5"], "strict", False), ("RD1_RD2pre_RD5", ["RD1", "RD2", "RD5"], "pre_outage_ok", False),
               ("RD1_RD2strict", ["RD1", "RD2"], "strict", False), ("RD1_RD2pre", ["RD1", "RD2"], "pre_outage_ok", False),
               ("pair_RD1_RD2_RD3_RD5", ["RD1", "RD2", "RD3", "RD5"], "strict", True)]
    out = []
    for cname, rules, variant, pair in configs:
        for c in cases:
            stay = gen.by_id.get(c.stay_id)
            if c.locked and stay is not None:
                o = default_outage(stay)
                outages = [{"stay": c.stay_id, "t_down": o["t_down"], "t_up": o["t_up"]}]
                ref, pres = o["reference_date"], [d.to_dict() for d in stay.doses]
            else:
                outages = [{"stay": "LOCKED-OTHER", "t_down": "2150-01-01T00:00:00", "t_up": None}]
                ref, pres = "2150-01-01", []
            truth = extract_dose(c.note_text, ref)
            readers = [{"name": "florence", "text": fl[c.case_id]}] + ([{"name": "trocr", "text": ts[c.case_id]}] if pair else [])
            sha = hashlib.sha256(("sample:" + c.case_id).encode()).hexdigest()
            steps = [{"op": "note", "text": fl[c.case_id], "token": "t", "source": "reader", "sha": sha, "readers": readers, "stay": c.stay_id}]
            steps.append(confirm("bench_rn", truth.dose_value if truth.dose_value is not None else 1, truth.dose_unit or "mg"))
            steps.append({"op": "verify"})
            out.append({"name": "florence_%s_%s" % (cname, c.case_id), "stay": c.stay_id, "reference_date": ref, "pre": pres, "steps": steps,
                        "outages": outages, "reader_rules": rules, "rd2_variant": variant})
    return out


EXTRACT_TEXTS = [
    "Lovenox 40mg SQ 14:15", "Duramorph 4 mg IV 14:06", "MSO4 4mg IV 14:06", "morphine ?mg IV", "pt given insulin earlier",
    "dextrose 50 25 g IV 14:30", "D50 25 g 14:30", "morphine 4 mg IV 2:10", "morphine 4 mg IV 2:10 pm",
    "heparin 5000 units SQ 3pm", "zofran 4 IV 14:58", "Tylenol 650 mg PO 14:58", "xqzvtl 5 mg 14:30", "??? 14:30",
    "", "morphine", "morphine 4", "morphine 4 6 mg 14:30", "morphine 400 mg IV 14:30", "morphine -4 mg 14:30",
    "heparin 5 mg SQ 14:30", "morphine 4 mg or hydromorphone 1 mg 14:30", "morphin 4 mg IV 14:30",
    "magnesium sulf 2 g IV 14:30", "pip/tazo 3375 mg IV 14:30", "KCl 20 meq PO 14:30", "insulin regular 6 units SQ 08:15",
    "NTG 0.4 mg SL 14:30", "fentanyl 50 mcg IV 14:30", "fentanyl 0.05 mg IV 14:30", "fentanyl 50 IV 14:30",
    "vancomyci 1 g IV 14:30", "morphine 4 mg IV 2150-03-11 14:30", "morphine 4 mg IV 2150-02-30 14:30",
    "morphine 4 mg IV 13:00 ~ approx", "morphine 4 mg @ 14:30 sq", "ketorolac 15 mg IV 0830", "ketorolac 15 mg 9999",
    "hydromorphone 1 mg IV 14:06, unclear", "lorazepam 1 mg IV 12 pm", "lorazepam 1 mg IV 12:30 am", "enoxaparin 40 mg 13:00 PM",
    "acetaminophen 1 g PO 14:30", "ibuprofen 400mg po 14:30", "heparin flush 100 units IV 14:30",
    "Dilaudid 1 mg IV 14:06 cc", "lactulose 30 cc PO 14:30", "albuterol 2.5 mg neb 14:30", "diazepam .5 mg IV 14:30",
    "morphine 25 mg IV 14:30", "hydromorphone 6 mg IV 14:30", "fentanyl 300 mcg IV 14:30", "vancomycin 2800 mg IV 14:30",
]
NORMALIZE_TEXTS = ["Morphine Sulfat 4mg/1mL 1mL VIAL", "HYDROmorphone (D 1mg/1mL 1mL SYR", "Hepari 25000UNIT/250mL 250mL BAG",
                   "Zofran", "Lovenox", "xyzzy", "", "morphine and heparin", "Magnesium Sulfat 2g", "D50",
                   "Dextrose 50% 25g/50mL SYR", "klor-con", "Nitroglyce 0.4mg"]
SHA_TEXTS = ["", "abc", "a" * 55, "a" * 56, "a" * 63, "a" * 64, "a" * 119, "b" * 1000, "grüße ✓ \U0001F600"]
KEY_ARGS = [[STAY, "morphine", "2150-03-11T14:06:00", 4.0, "mg"], [STAY, "heparin", "2150-03-11T14:14:00", 5000.0, "units"],
            [STAY, "heparin", "2150-03-11T14:15:00", 5000.0, "units"], [STAY, "nitroglycerin", "2150-03-11T14:30:00", 0.4, "SL"],
            ["S2", "fentanyl", "2150-03-11T14:30:00", 2500000.0, None], ["S2", "fentanyl", "2150-03-11T14:30:00", 0.00001, "mg"]]
ISO_ARGS = [[d, v, i, w] for d in ("morphine", "ondansetron", "lorazepam", None, "insulin")
            for v in ("CLEAN_NEW", "HOLD_REVIEW", "DUPLICATE_HARD_HOLD", "REFUSE_AMBIGUOUS")
            for i, w in ((None, None), (10.0, 140), (100.0, 140))]


def py_scenario(c):
    n = {"i": 0}

    def clock():
        n["i"] += 1
        return "2026-01-01T00:%02d:%02d" % (n["i"] // 60 % 60, n["i"] % 60)

    eng = ReconciliationEngine(clock=clock, reader_rules=c.get("reader_rules"), rd2_variant=c.get("rd2_variant", "strict"))
    pres = [PreOutageDose(**d) for d in c["pre"]]
    for o in c["outages"]:
        eng.trigger_outage(o["stay"], o["t_down"], o["t_up"])
    trace = []
    for st in c["steps"]:
        try:
            op = st["op"]
            if op == "note":
                r = eng.process_paper_note(PaperMARNote("N", st.get("stay") or c["stay"], st["text"], "rn", st.get("token", ""),
                                                        source=st.get("source", "typed"), image_sha256=st.get("sha", ""),
                                                        readers=st.get("readers", [])),
                                           pres, c["reference_date"])
                trace.append({"ok": r.to_dict()})
            elif op == "override":
                trace.append({"ok": eng.approve_override(st["id"], st["who"], st["reason"]).to_dict()})
            elif op == "reader_override":
                trace.append({"ok": eng.approve_reader_override(st["id"], st["who"], st["reason"], st["dose"], st["unit"],
                                                                st.get("route"), st.get("time")).to_dict()})
            elif op == "abandon":
                trace.append({"ok": eng.abandon_reader_note(st["id"], st["who"], st["reason"]).to_dict()})
            elif op == "confirm":
                trace.append({"ok": eng.confirm_dose(st["id"], st["who"], st["dose"], st["unit"]).to_dict()})
            elif op == "reject":
                trace.append({"ok": eng.reject_duplicate(st["id"], st["who"], st["reason"]).to_dict()})
            elif op == "undo":
                trace.append({"ok": eng.undo_action(st["id"], st["who"], st["reason"]).to_dict()})
            elif op == "tamper":
                eng.audit_log[st["seq"] - 1].reason = "edited after the fact"
                trace.append({"verify": list(eng.verify_audit_chain())})
            elif op == "verify":
                trace.append({"verify": list(eng.verify_audit_chain())})
        except GuardError as e:
            trace.append({"error": [type(e).__name__, str(e)]})
    return {"trace": trace, "audit_log": [e.to_dict() for e in eng.audit_log], "verify": list(eng.verify_audit_chain()),
            "mar": eng.committed_mar(), "undo_records": [u.to_dict() for u in eng.undo_records]}


FLORENCE = florence_scenarios()
ALL_SCENARIOS = SCENARIOS + READER_HANDWRITTEN + FLORENCE


@pytest.fixture(scope="module")
def js():
    from api.app import _naive_eval_batch
    naive_notes = ["Morphine Sulfat 4mg/1mL 1mL VIAL 13:41", "Duramorph 4 mg IV 14:06", "Zofran 4 mg IV 14:06",
                   "morphine ?mg IV", "Zofran 4 mg IV 14:06"]
    naive_pre_dicts = [MORPH]
    naive_pre = [PreOutageDose(**d) for d in naive_pre_dicts]
    naive_guard = py_scenario(sc("naive_probe", naive_pre_dicts, [note(t, f"t{idx // 3}") for idx, t in enumerate(naive_notes)]))
    guard_res = [t["ok"] for t in naive_guard["trace"]]
    naive_py = _naive_eval_batch(naive_pre, REF, naive_notes, guard_res)
    payload = {"extract": [{"text": t, "ref": REF} for t in EXTRACT_TEXTS], "normalize": NORMALIZE_TEXTS, "sha": SHA_TEXTS,
               "keys": KEY_ARGS, "iso": ISO_ARGS, "scenarios": ALL_SCENARIOS,
               "naive_batch": {"pre": naive_pre_dicts, "ref": REF, "notes": naive_notes, "guard_results": guard_res,
                               "py_expected": naive_py}}
    p = subprocess.run([NODE, str(ROOT / "tests" / "js_parity_runner.js")], input=json.dumps(payload),
                       capture_output=True, text=True, timeout=600)
    assert p.returncode == 0, p.stderr
    out = json.loads(p.stdout)
    out["_naive_py_expected"] = naive_py
    return out


def same(a, b):
    """Deep equality after a JSON round trip (so 4.0 == 4)."""
    return json.loads(json.dumps(a)) == json.loads(json.dumps(b))


@pytest.mark.parametrize("i", range(len(EXTRACT_TEXTS)))
def test_extract_parity(js, i):
    assert same(extract_dose(EXTRACT_TEXTS[i], REF).to_dict(), js["extract"][i]), EXTRACT_TEXTS[i]


def test_normalize_parity(js):
    assert [F.normalize_drug(t) for t in NORMALIZE_TEXTS] == js["normalize"]


def test_sha256_matches_hashlib(js):
    assert js["sha"] == [hashlib.sha256(t.encode("utf-8")).hexdigest() for t in SHA_TEXTS]


def test_idempotency_key_parity(js):
    assert js["keys"] == [idempotency_key(*a) for a in KEY_ARGS]


def test_iso14971_parity(js):
    assert same([F.compute_iso14971(*a).to_dict() for a in ISO_ARGS], js["iso"])


@pytest.mark.parametrize("i", range(len(SCENARIOS)), ids=[s["name"] for s in SCENARIOS])
def test_scenario_parity(js, i):
    py = py_scenario(SCENARIOS[i])
    assert same(py["trace"], js["scenarios"][i]["trace"])
    assert same(py["audit_log"], js["scenarios"][i]["audit_log"])  # includes every SHA-256 hash
    assert same(py["verify"], js["scenarios"][i]["verify"])
    assert same(py["mar"], js["scenarios"][i]["mar"])
    assert same(py["undo_records"], js["scenarios"][i]["undo_records"])


@pytest.mark.parametrize("i", range(len(READER_HANDWRITTEN)), ids=[s["name"] for s in READER_HANDWRITTEN])
def test_reader_scenario_parity(js, i):
    j = len(SCENARIOS) + i
    py = py_scenario(ALL_SCENARIOS[j])
    assert same(py["trace"], js["scenarios"][j]["trace"])
    assert same(py["audit_log"], js["scenarios"][j]["audit_log"])  # reader_audit JSON and every hash
    assert same(py["verify"], js["scenarios"][j]["verify"])
    assert same(py["mar"], js["scenarios"][j]["mar"])
    assert same(py["undo_records"], js["scenarios"][j]["undo_records"])


def test_reader_scenarios_exercise_rd5_and_rules(js):
    base = len(SCENARIOS)
    statuses = {t["ok"]["status"] for k in range(len(READER_HANDWRITTEN)) for t in js["scenarios"][base + k]["trace"] if "ok" in t}
    assert {"PENDING_DOSE_CONFIRM", "DOSE_CONFIRMED_SYNCED", "UNDONE_ROLLED_BACK", "HELD_FOR_HUMAN", "REFUSED_ESCALATED",
            "AUTO_SYNCED", "BLOCKED_IDEMPOTENT_REPLAY"} <= statuses
    reasons = " ".join(e["reason"] for k in range(len(READER_HANDWRITTEN)) for e in js["scenarios"][base + k]["audit_log"])
    for rule in ("RD1", "RD2", "RD3", "RD5"):
        assert '"rule":"%s"' % rule in reasons


@pytest.mark.parametrize("cfg", ["RD1_RD2strict_RD5", "RD1_RD2pre_RD5", "RD1_RD2strict", "RD1_RD2pre", "pair_RD1_RD2_RD3_RD5"])
def test_all_florence_transcripts_parity(js, cfg):
    """All 257 Florence reads through both engines: identical statuses, reasons, messages, reader evidence and hash chains."""
    idx = [k for k, s_ in enumerate(ALL_SCENARIOS) if s_["name"].rsplit("_", 1)[0] == "florence_" + cfg]
    assert len(idx) == 257
    for k in idx:
        py = py_scenario(ALL_SCENARIOS[k])
        jj = js["scenarios"][k]
        assert same(py["trace"], jj["trace"]), ALL_SCENARIOS[k]["name"]
        assert same(py["audit_log"], jj["audit_log"]), ALL_SCENARIOS[k]["name"]
        assert same(py["verify"], jj["verify"]) and same(py["mar"], jj["mar"]), ALL_SCENARIOS[k]["name"]


def test_case_volume_and_coverage(js):
    total = len(EXTRACT_TEXTS) + len(SCENARIOS) + len(NORMALIZE_TEXTS)
    assert total >= 25
    verdicts = {s["reconciliation"]["verdict"] for sc_ in js["scenarios"][:len(SCENARIOS)] for t in sc_["trace"]
                for s in [t.get("ok", {})] if s.get("reconciliation")}
    assert verdicts == set(F.Verdict.ALL)
    statuses = {t["ok"]["status"] for sc_ in js["scenarios"][:len(SCENARIOS)] for t in sc_["trace"] if "ok" in t}
    assert {"BLOCKED_IDEMPOTENT_REPLAY", "OVERRIDDEN_APPROVED", "UNDONE_ROLLED_BACK", "REJECTED_DUPLICATE"} <= statuses
    errors = {t["error"][0] for sc_ in js["scenarios"][:len(SCENARIOS)] for t in sc_["trace"] if "error" in t}
    assert errors == {"OverrideRejected", "InvalidTransition"}


def test_naive_batch_parity(js):
    assert same(js["_naive_py_expected"], js["naive_batch"])


@pytest.mark.parametrize("text", [
    "morphine 25 mg IV 14:30",
    "hydromorphone 6 mg IV 14:30",
    "fentanyl 300 mcg IV 14:30",
    "vancomycin 2800 mg IV 14:30",
])
def test_tightened_dose_cap_boundary_parity(js, text):
    idx = EXTRACT_TEXTS.index(text)
    py_ex = extract_dose(text, REF).to_dict()
    js_ex = js["extract"][idx]
    assert "implausible_dose_out_of_bounds" in py_ex["ambiguity_reasons"]
    assert py_ex["confidence"] <= 0.30
    assert same(py_ex, js_ex)


def test_default_constructors_are_the_same_safe_set_in_both_engines():
    p = subprocess.run([NODE, "-e", "const E=require(process.argv[1]);process.stdout.write(JSON.stringify({d:new E.ReconciliationEngine().reader_rules,"
                        "c:E.DEFAULT_RULES,a:E.EVAL_ABLATION_NO_RD5}))", str(ROOT / "web" / "engine.js")], capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
    o = json.loads(p.stdout)
    from downtime_guard import reader_rules as RR
    assert o["d"] == o["c"] == list(ReconciliationEngine().reader_rules) == list(RR.DEFAULT_RULES) == ["RD1", "RD2", "RD5", "RD5b"]
    assert o["a"] == list(RR.EVAL_ABLATION_NO_RD5) and "RD5" not in o["a"]


def test_default_ctor_scenarios_cover_the_review_fixes(js):
    base = len(SCENARIOS)
    names = [s_["name"] for s_ in READER_HANDWRITTEN]
    k = base + names.index("reader_default_ctor_rd1_generic_override_refused_then_blind_entry")
    trace = js["scenarios"][k]["trace"]
    assert trace[1]["error"][0] == "InvalidTransition" and "generically" in trace[1]["error"][1]
    assert trace[-2]["ok"]["status"] == "UNDONE_ROLLED_BACK"
    assert any(t.get("ok", {}).get("status") == "OVERRIDDEN_APPROVED" for t in trace)
    k2 = base + names.index("reader_default_ctor_abandon_then_retake")
    assert any(t.get("ok", {}).get("status") == "ABANDONED_BY_NURSE" for t in js["scenarios"][k2]["trace"])
