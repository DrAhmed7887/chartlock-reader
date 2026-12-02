"""Candidate guard rules for notes whose text came from an AI handwriting reader (source == "reader").

Rules RD1, RD2 (strict variant only), RD5 and RD5b were signed by the project physician on 2026-12-01
(status = "physician_signed"). RD3 and the RD2 `pre_outage_ok` variant stay "pending_signoff". This is a research
prototype: not clinically validated, not a medical device. None of these rules applies to typed notes. Thresholds of the formulary and the shard-1/2 rules are not touched; these rules can only turn a
would-be AUTO_SYNC into a hold for the nurse, never the other way round.

Reader interface: a note carries `readers = [{"name": ..., "text": ...}, ...]`, the independent reads of the same image.
The first entry (Reader A) is the primary read and equals `PaperMARNote.raw_text`. Any further entry (Reader B, for
example a hosted vision model) is only used for the dual-read agreement check, so adding or swapping a reader needs no
code change.
"""
from __future__ import annotations

from typing import Any, Dict, Iterable, List, Optional, Tuple

from .models import ExtractedDose, OutageWindow, parse_ts
from .shard1_extract import extract_dose

READER_SOURCE = "reader"
TYPED_SOURCE = "typed"
PENDING = "pending_signoff"
SIGNED = "physician_signed"
SIGNED_ON = "2026-12-01"

REASON_ROUTE = "reader_route_missing"
REASON_TIME = "reader_time_outside_outage"
REASON_DISAGREE = "reader_dual_read_disagree"
REASON_DOSE_CONFIRM = "reader_dose_confirm"
REASON_READER_OVERRIDE = "reader_override_blind_entry"

RD2_STRICT = "strict"
RD2_PRE_OUTAGE_OK = "pre_outage_ok"
RD2_VARIANTS = (RD2_STRICT, RD2_PRE_OUTAGE_OK)
# Sign-off status per RD2 variant: strict is signed, pre_outage_ok is pending (not signed).
RD2_VARIANT_STATUS = {RD2_STRICT: SIGNED, RD2_PRE_OUTAGE_OK: PENDING}

RULES: Dict[str, Dict[str, Any]] = {
    "RD1": {
        "status": SIGNED, "signed_on": SIGNED_ON,
        "reason": REASON_ROUTE,
        "title": "Route required",
        "rule": "A reader-sourced note with no recognised route is held for the nurse, never auto-synced.",
        "why": "For typed notes a missing route is a soft flag (route_not_stated lowers confidence). A reader often turns "
               "'iv' into 'in', '( v' or 'p.', which silently drops the route from a note that is otherwise clean.",
        "addresses": ["B124", "B147", "B113", "B133", "D212", "D216", "B154", "A032"],
    },
    "RD2": {
        "status": SIGNED, "signed_on": SIGNED_ON,
        "reason": REASON_TIME,
        "title": "Time inside the outage",
        "rule": "A reader-sourced timestamp outside the outage window of that stay (before t_down, or after t_up when "
                "the outage has ended) is held. Two variants, default `strict`: `strict` holds both; `pre_outage_ok` accepts times "
                "before t_down (as typed notes do) and holds only times after t_up. Open outages have no upper bound.",
        "why": "A misread date or time digit can move a duplicate outside the duplicate-check window so it is no longer "
               "held. For typed notes an out-of-window time is only a reason string.",
        "addresses": ["A047", "A073", "A032"],
    },
    "RD3": {
        "status": PENDING, "signed_on": None,
        "reason": REASON_DISAGREE,
        "title": "Dual-read agreement",
        "rule": "Two independent reads of the same image are parsed with the existing shard-1 parser. If drug, dose value, "
                "unit, route or time differ, the note is held and both reads are kept in the action record. If they agree "
                "the note continues through the normal ChartLock path.",
        "why": "A single reader that is wrong in a plausible way (4 mg read as 1 mg, 2.5 mg as 2.25 mg, a time digit) produces a "
               "clean note. Two different readers rarely make the same wrong read.",
        "addresses": ["B154", "B145", "B112", "A032", "A047", "A073"],
    },
    "RD5": {
        "status": SIGNED, "signed_on": SIGNED_ON,
        "reason": REASON_DOSE_CONFIRM,
        "title": "Dose confirm tap",
        "rule": "A reader-sourced note that would otherwise auto-sync is NOT synced from the read alone: it waits as "
                "PENDING_DOSE_CONFIRM, showing the photo hash, the read dose and unit and the parsed entry. A nurse commits it with "
                "confirm_dose(action_id, nurse_id, dose_value, dose_unit); if the entered dose differs from the read, both the read and "
                "the confirmed dose are recorded in the audit. Notes held or refused for other reasons keep their status.",
        "why": "A reader can be wrong in a plausible way on the dose (1000 mg read as 100 mg) and nothing downstream can tell. A one-tap "
               "confirmation against the photo puts the dose, the highest-harm field, under a human eye. It only helps if the nurse compares "
               "the photo with the dose; it does not force a check of drug, route or time.",
        "addresses": ["B108", "B117", "B122", "D219"],
    },
    "RD5b": {
        "status": SIGNED, "signed_on": SIGNED_ON,
        "reason": REASON_READER_OVERRIDE,
        "title": "Reader override needs the nurse's own entry",
        "rule": "A generic override can never commit a held reader-sourced note (InvalidTransition). The only way to commit one "
                "is approve_reader_override(action_id, nurse_id, reason, dose_value, dose_unit, route=None, time=None): the nurse "
                "types the dose and unit from the photo (always), plus the route when RD1 fired and the time when RD2 fired. The values "
                "are validated like confirm_dose (dose bounds and the unit rule on the nurse's own unit, plus a re-check that RD1/RD2 no "
                "longer fire), the audit records the AI read next to the nurse's values, and the commit stays undoable. Typed notes keep "
                "the plain override.",
        "why": "A plain Approve button on a held reader note commits the AI's dose, route and time with no human look at the photo: the "
               "bypass RD5 exists to close. Held notes are the ones the rules already distrust, so the nurse's own blind entry must be "
               "what gets committed.",
        "addresses": ["B124", "B147", "B113", "A047", "A073", "A032"],
    },
}
# The SAFE default set, used by both engines when no set is passed: RD1 + RD2 + RD5 + RD5b (RD3 needs a second reader, off).
DEFAULT_RULES: Tuple[str, ...] = ("RD1", "RD2", "RD5", "RD5b")
DEMO_RULES: Tuple[str, ...] = DEFAULT_RULES
# Evaluation-only ablation: the rules that were on before RD5 existed. Any run WITHOUT RD5 (reader notes auto-sync from the read alone)
# must pass this or another explicit tuple; it is never the default.
EVAL_ABLATION_NO_RD5: Tuple[str, ...] = ("RD1", "RD2", "RD3")


def signature(ex: ExtractedDose) -> Dict[str, Any]:
    """Fields compared by RD3, as normalised by the shard-1 parser."""
    return {"drug": ex.canonical_drug, "dose": ex.dose_value, "unit": ex.dose_unit, "route": ex.route,
            "time": ex.timestamp_iso}


def normalise_readers(raw_text: str, readers: Optional[List[Dict[str, str]]]) -> List[Dict[str, str]]:
    """Reader list as stored: the primary read is always raw_text; an empty list means a single unnamed reader."""
    out = [{"name": str(r.get("name", "")), "text": str(r.get("text", ""))} for r in (readers or [])]
    if not out:
        return [{"name": "reader_a", "text": raw_text}]
    if out[0]["text"] != raw_text:
        raise ValueError("readers[0].text must equal raw_text (Reader A is the primary read)")
    return out


def evaluate(raw_text: str, readers: List[Dict[str, str]], primary: ExtractedDose, window: Optional[OutageWindow],
             reference_date: Any, enabled: Iterable[str] = DEFAULT_RULES,
             rd2_variant: str = RD2_STRICT) -> List[Dict[str, Any]]:
    """Return the list of gating rules that fire (empty = the note passes every enabled reader rule).

    RD5 is not evaluated here: it is not a hold-for-review gate but the dose-confirm step the engine applies to notes that pass.
    """
    if rd2_variant not in RD2_VARIANTS:
        raise ValueError("unknown RD2 variant %r" % rd2_variant)
    on = set(enabled)
    fired: List[Dict[str, Any]] = []
    if "RD1" in on and primary.route is None:
        fired.append({"rule": "RD1", "reason": REASON_ROUTE})
    if "RD2" in on and window is not None and primary.timestamp_iso is not None:
        t = parse_ts(primary.timestamp_iso)
        before = t < parse_ts(window.t_down)
        after = window.t_up is not None and t > parse_ts(window.t_up)
        if after or (before and rd2_variant == RD2_STRICT):
            fired.append({"rule": "RD2", "reason": REASON_TIME, "time": primary.timestamp_iso,
                          "t_down": window.t_down, "t_up": window.t_up})
    if "RD3" in on and len(readers) >= 2:
        sigs = [signature(primary)] + [signature(extract_dose(r["text"], reference_date)) for r in readers[1:]]
        diff = sorted({k for s in sigs[1:] for k in s if s[k] != sigs[0][k]})
        if diff:
            fired.append({"rule": "RD3", "reason": REASON_DISAGREE, "fields_differ": diff})
    return fired


def rules_markdown(measured: Optional[Dict[str, Any]] = None) -> str:
    lines = ["# Reader rules and sign-off status", "",
             "Generated by `eval/reader/run_reader_rules.py` from `downtime_guard.reader_rules.RULES`. Do not edit by hand.",
             "Rules signed by the project physician on %s: RD1, RD2 (strict variant only), RD5, RD5b. RD3 and the RD2 `pre_outage_ok` "
             "variant are pending (not signed). RD4 is technical (audit). Research prototype: not clinically validated, not a medical "
             "device. All rules apply ONLY to notes whose source is the AI reader; typed notes are unchanged. A rule can only turn an "
             "auto-sync into a hold." % SIGNED_ON, "",
             "| id | status | rule in plain words | why | spike cases it addresses | reason code |", "|---|---|---|---|---|---|"]
    for rid, r in RULES.items():
        st = r["status"] if r["status"] == PENDING else "%s (%s)" % (r["status"], r["signed_on"])
        if rid == "RD2":
            st = "strict: %s (%s); pre_outage_ok: %s" % (SIGNED, SIGNED_ON, PENDING)
        lines.append("| %s (%s) | %s | %s | %s | %s | `%s` |" % (rid, r["title"], st, r["rule"], r["why"], ", ".join(r["addresses"]), r["reason"]))
    lines += ["", "RD4 (audit) is not a gate: every reader-sourced action records the image SHA-256, each reader's name and text, "
              "and the rules that fired in the hash-chained audit log and in the action record.", ""]
    if measured:
        lines += ["## Measured (eval/results/reader_rules_v1.json)", "", measured["table"], ""]
    return "\n".join(lines)


# Backwards-compatible alias
rules_pending_markdown = rules_markdown
