"""Shard 3: per-stay reconciliation engine with idempotency, human gates, undo and a hash-chained audit log."""
from __future__ import annotations

import hashlib
import json
import math
import re
from dataclasses import replace
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import reader_rules as RR
from .models import (ActionStatus as S, AuditLogEntry, MARActionResult, OutageStatus, OutageWindow,
                     PaperMARNote, PreOutageDose, ReconciliationVerdict, UndoRecord, Verdict, fmt_ts, parse_ts)
from . import formulary as F
from .shard1_extract import _ROUTES, _UNITS, extract_dose
from .shard2_reconcile import DEFAULT_CLOCK_SKEW_MINUTES, reconcile

GENESIS_HASH = "0" * 64
RECONCILIATION_LOCKED = "RECONCILIATION_LOCKED"
MIN_REASON_CHARS = 5
GUARD_ACTOR = "guard_engine"
ABANDONED_BY_NURSE = S.ABANDONED_BY_NURSE
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


class GuardError(Exception):
    pass


class OverrideRejected(GuardError, ValueError):
    """Missing clinician id or too-short reason."""


class InvalidTransition(GuardError):
    pass


def _fixed_clock() -> str:
    return fmt_ts(datetime.utcnow().replace(microsecond=0))


def _fields_of(ex: Any) -> Dict[str, Optional[str]]:
    """The four fields a nurse can enter, as strings (doses as %g so the JSON text is identical in the JS port)."""
    return {"dose": "%g" % ex.dose_value if ex.dose_value is not None else None, "unit": ex.dose_unit,
            "route": ex.route, "time": ex.timestamp_iso}


def idempotency_key(stay_id: str, canonical_drug: str, timestamp_iso: str, dose_value: float,
                    dose_unit: Optional[str]) -> str:
    epoch_min = int((parse_ts(timestamp_iso) - datetime(1970, 1, 1)).total_seconds() // 60)
    bucket = epoch_min // 15
    dose_key = "%g%s" % (dose_value, dose_unit or "")
    return hashlib.sha256(("%s|%s|%d|%s" % (stay_id, canonical_drug, bucket, dose_key)).encode()).hexdigest()


class ReconciliationEngine:
    def __init__(self, clock: Optional[Callable[[], str]] = None, reader_rules: Optional[Any] = None,
                 rd2_variant: str = RR.RD2_STRICT):
        self._clock = clock or _fixed_clock
        if rd2_variant not in RR.RD2_VARIANTS:
            raise ValueError("unknown RD2 variant %r" % rd2_variant)
        self.rd2_variant = rd2_variant
        # candidate rules for reader-sourced notes only (pending sign-off); typed notes never consult this
        self.reader_rules = tuple(RR.DEFAULT_RULES if reader_rules is None else reader_rules)
        self.windows: Dict[str, OutageWindow] = {}
        self.stay_state: Dict[str, str] = {}
        self.audit_log: List[AuditLogEntry] = []
        self.undo_records: List[UndoRecord] = []
        self.actions: Dict[str, MARActionResult] = {}
        self.ledger: Dict[str, str] = {}      # committed idempotency_key -> action_id (the "MAR")
        self._pending: Dict[str, str] = {}    # held idempotency_key -> action_id
        self._committed_doses: Dict[str, PreOutageDose] = {}  # action_id -> dose
        self._confirm_ctx: Dict[str, Tuple[List[PreOutageDose], int]] = {}  # RD5/RD5b: action_id -> (pre-outage doses, clock skew)
        self._ai_read: Dict[str, Dict[str, Optional[str]]] = {}  # reader action_id -> what the AI read (for the audit)

    # ------------------------------------------------------------------ audit
    def _audit(self, stay_id: str, action_type: str, verdict: str, key: str, actor: str, reason: str) -> int:
        prev = self.audit_log[-1].entry_hash if self.audit_log else GENESIS_HASH
        entry = AuditLogEntry(len(self.audit_log) + 1, self._clock(), stay_id, action_type, verdict, key,
                              actor, reason, prev, "")
        entry.entry_hash = entry.compute_hash()
        self.audit_log.append(entry)
        return entry.seq

    def verify_audit_chain(self) -> Tuple[bool, int]:
        prev = GENESIS_HASH
        for i, e in enumerate(self.audit_log, start=1):
            if e.seq != i or e.prev_hash != prev or e.compute_hash() != e.entry_hash:
                return False, e.seq if e.seq == i else i
            prev = e.entry_hash
        return True, len(self.audit_log)

    # ------------------------------------------------------------------ outage
    def trigger_outage(self, stay_id: str, t_down: str, t_up: Optional[str] = None) -> OutageWindow:
        status = OutageStatus.OFFLINE if t_up is None else OutageStatus.RECOVERING
        w = OutageWindow(stay_id, t_down, t_up, status)
        self.windows[stay_id] = w
        self.stay_state[stay_id] = RECONCILIATION_LOCKED
        self._audit(stay_id, "OUTAGE_TRIGGERED", "", "", GUARD_ACTOR,
                    "auto re-entry locked; t_down=%s t_up=%s" % (t_down, t_up))
        return w

    # ------------------------------------------------------------------ results
    def _new_action(self, stay_id: str, key: str, status: str, extracted, recon, audit_seq: int,
                    undoable: bool, message: str) -> MARActionResult:
        action_id = "ACT-%05d" % (len(self.actions) + 1)
        res = MARActionResult(action_id, stay_id, key, status, extracted, recon, audit_seq, undoable, message)
        self.actions[action_id] = res
        return res

    def _history(self, stay_id: str, pre: List[PreOutageDose]) -> List[PreOutageDose]:
        return list(pre) + [d for d in self._committed_doses.values() if d.stay_id == stay_id]

    def process_paper_note(self, note: PaperMARNote, pre_outage_doses: List[PreOutageDose], reference_date: Any,
                           clock_skew_minutes: int = DEFAULT_CLOCK_SKEW_MINUTES) -> MARActionResult:
        stay = note.stay_id
        is_reader = note.source == RR.READER_SOURCE
        if note.source not in (RR.TYPED_SOURCE, RR.READER_SOURCE):
            raise ValueError("unknown note source %r" % note.source)
        evidence: Optional[Dict[str, Any]] = None
        readers: List[Dict[str, str]] = []
        if is_reader:
            readers = RR.normalise_readers(note.raw_text, note.readers)
            evidence = {"image_sha256": note.image_sha256, "readers": readers, "rules_fired": [],
                        "rules_changed_outcome": False}

        def audit(action_type: str, verdict: str, key: str, reason: str) -> int:
            # RD4: reader-sourced actions carry image hash, every read and the rules that fired in the hashed entry
            if evidence is not None:
                reason = "%s | reader_audit=%s" % (reason, json.dumps(evidence, sort_keys=True, separators=(",", ":")))
            return self._audit(stay, action_type, verdict, key, GUARD_ACTOR, reason)

        def new_action(key: str, status: str, ex: Any, rv: Any, seq: int, undoable: bool, msg: str) -> MARActionResult:
            res = self._new_action(stay, key, status, ex, rv, seq, undoable, msg)
            res.reader = evidence
            if is_reader and ex is not None and status in (S.HELD_FOR_HUMAN, S.PENDING_DOSE_CONFIRM):
                self._ai_read[res.action_id] = _fields_of(ex)
                self._confirm_ctx[res.action_id] = (list(pre_outage_doses), clock_skew_minutes)
            return res

        if stay not in self.windows:
            key = hashlib.sha256(("NOSTAY|%s|%s" % (stay, note.raw_text)).encode()).hexdigest()
            seq = audit("REFUSE", Verdict.REFUSE_AMBIGUOUS, key, "stay has no recorded outage lock; paper note refused")
            return new_action(key, S.REFUSED_ESCALATED, None, None, seq, False,
                              "Refused: stay is not in a reconciliation lock (unknown stay).")
        ex = extract_dose(note.raw_text, reference_date)
        window = self.windows[stay]
        fired: List[Dict[str, Any]] = []
        if is_reader:
            fired = RR.evaluate(note.raw_text, readers, ex, window, reference_date, self.reader_rules,
                               self.rd2_variant)
            assert evidence is not None
            evidence["rules_fired"] = fired
        if ex.canonical_drug and ex.timestamp_iso and ex.dose_value is not None:
            key = idempotency_key(stay, ex.canonical_drug, ex.timestamp_iso, ex.dose_value, ex.dose_unit)
        else:
            key = hashlib.sha256(("UNRESOLVED|%s|%s" % (stay, note.raw_text)).encode()).hexdigest()

        if key in self.ledger or key in self._pending:
            prior = self.ledger.get(key) or self._pending[key]
            seq = audit("REPLAY_BLOCKED", "", key,
                        "retry of %s (retry_token=%s) blocked" % (prior, note.client_retry_token or "-"))
            return new_action(key, S.BLOCKED_IDEMPOTENT_REPLAY, ex, None, seq, False,
                              "Blocked: identical dose already recorded or pending as %s." % prior)

        rv = reconcile(window, self._history(stay, pre_outage_doses), ex, clock_skew_minutes)
        if fired and rv.verdict == Verdict.CLEAN_NEW:
            # candidate reader rule(s): would have auto-synced, so hold for the nurse instead
            assert evidence is not None
            evidence["rules_changed_outcome"] = True
            rv = ReconciliationVerdict(Verdict.HOLD_REVIEW, rv.matched_pre_outage, rv.interval_minutes,
                                       rv.safety_window_minutes, rv.clock_skew_applied, rv.iso14971,
                                       list(rv.reasons) + [f["reason"] for f in fired], rv.confidence)
        if rv.verdict == Verdict.CLEAN_NEW and is_reader and "RD5" in self.reader_rules:
            # RD5 (candidate): never sync a dose from the read alone; wait for the nurse's dose confirmation
            assert evidence is not None
            evidence["rules_changed_outcome"] = True
            evidence["rules_fired"].append({"rule": "RD5", "reason": RR.REASON_DOSE_CONFIRM, "read_dose": "%g" % (ex.dose_value or 0),
                                            "read_unit": ex.dose_unit})
            seq = audit("DOSE_CONFIRM_PENDING", rv.verdict, key, "; ".join(rv.reasons + [RR.REASON_DOSE_CONFIRM]))
            res = new_action(key, S.PENDING_DOSE_CONFIRM, ex, rv, seq, False,
                             "Waiting for the nurse: photo reads %g %s. Confirm the dose before anything is synced."
                             % (ex.dose_value or 0, ex.dose_unit or ""))
            self._pending[key] = res.action_id
        elif rv.verdict == Verdict.CLEAN_NEW:
            seq = audit("AUTO_SYNC", rv.verdict, key, "; ".join(rv.reasons))
            res = new_action(key, S.AUTO_SYNCED, ex, rv, seq, True, "Synced to MAR; undo available.")
            self._commit(res)
        elif rv.verdict == Verdict.REFUSE_AMBIGUOUS:
            seq = audit("REFUSE", rv.verdict, key, "; ".join(rv.reasons))
            res = new_action(key, S.REFUSED_ESCALATED, ex, rv, seq, False,
                             "Refused and escalated: note is too ambiguous to reconcile.")
        else:
            seq = audit("HOLD", rv.verdict, key, "; ".join(rv.reasons))
            msg = ("Held: reader-sourced note needs a nurse check (%s)." % ", ".join(f["reason"] for f in fired)
                   if evidence is not None and evidence["rules_changed_outcome"]
                   else "Held: possible duplicate; clinician decision required.")
            res = new_action(key, S.HELD_FOR_HUMAN, ex, rv, seq, False, msg)
            self._pending[key] = res.action_id
        return res

    def _commit(self, res: MARActionResult) -> None:
        ex = res.extracted
        assert ex is not None and ex.timestamp_iso is not None
        self.ledger[res.idempotency_key] = res.action_id
        self._committed_doses[res.action_id] = PreOutageDose(
            res.stay_id, ex.timestamp_iso, ex.raw_drug, ex.canonical_drug, ex.drug_class, "",
            "%g %s" % (ex.dose_value or 0, ex.dose_unit or ""), ex.route or "")

    # ------------------------------------------------------------------ human actions
    @staticmethod
    def _check_human(clinician_id: str, reason: str) -> None:
        if not isinstance(clinician_id, str) or not clinician_id.strip():
            raise OverrideRejected("clinician_id is required")
        if not isinstance(reason, str) or len(reason.strip()) < MIN_REASON_CHARS:
            raise OverrideRejected("reason must be at least %d characters" % MIN_REASON_CHARS)

    def _get(self, action_id: str) -> MARActionResult:
        if action_id not in self.actions:
            raise InvalidTransition("unknown action %s" % action_id)
        return self.actions[action_id]

    def approve_override(self, action_id: str, clinician_id: str, reason: str) -> MARActionResult:
        self._check_human(clinician_id, reason)
        res = self._get(action_id)
        if res.status != S.HELD_FOR_HUMAN:
            raise InvalidTransition("only HELD_FOR_HUMAN can be overridden (is %s)" % res.status)
        if res.reader is not None:
            # RD5b: a reader-sourced note is committed only from the nurse's own blind entry, never from the AI read
            raise InvalidTransition("a reader-sourced note cannot be overridden generically: use approve_reader_override "
                                    "with the nurse's own dose entry")
        if res.idempotency_key in self.ledger:
            raise InvalidTransition("identical dose already committed")
        self._pending.pop(res.idempotency_key, None)
        res.status, res.undoable = S.OVERRIDDEN_APPROVED, True
        res.audit_seq = self._audit(res.stay_id, "OVERRIDE_APPROVED", res.reconciliation.verdict if res.reconciliation else "",
                                    res.idempotency_key, clinician_id.strip(), reason.strip())
        res.message = "Override approved by clinician; synced to MAR; undo available."
        self._commit(res)
        return res

    @staticmethod
    def _require_sha(res: MARActionResult) -> str:
        sha = (res.reader or {}).get("image_sha256", "")
        if not isinstance(sha, str) or not _SHA256_RE.match(sha):
            raise OverrideRejected("photo fingerprint (image_sha256) is missing or not 64 hex characters; nothing is committed")
        return sha

    @staticmethod
    def _nurse_dose(ex: Any, dose_value: Any, dose_unit: Any) -> Tuple[float, str]:
        """Validate the nurse's own dose entry: positive finite number, a known unit, and the formulary bounds / unit-mismatch rule
        re-checked on the NURSE's value and unit (not the AI's)."""
        if (isinstance(dose_value, bool) or not isinstance(dose_value, (int, float)) or not math.isfinite(dose_value)
                or dose_value <= 0):
            raise OverrideRejected("dose_value must be a positive number")
        unit = _UNITS.get(str(dose_unit or "").strip().lower())
        if unit is None:
            raise OverrideRejected("dose_unit is not a recognised unit")
        ok, why = F.dose_in_bounds(ex.canonical_drug, float(dose_value), unit)
        if not ok:
            raise OverrideRejected("confirmed dose rejected: %s" % why)
        return float(dose_value), unit

    def approve_reader_override(self, action_id: str, nurse_id: str, reason: str, dose_value: float, dose_unit: str,
                                route: Optional[str] = None, time: Optional[str] = None) -> MARActionResult:
        """RD5b: the only way to commit a HELD reader-sourced note. The nurse types her own dose and unit from the photo (always),
        the route when RD1 fired and the time when RD2 fired. The values are validated like confirm_dose, RD1/RD2 are re-checked on
        them, and the audit records the AI read next to the nurse's values. The commit is undoable."""
        self._check_human(nurse_id, reason)
        res = self._get(action_id)
        if res.status != S.HELD_FOR_HUMAN or res.reader is None:
            raise InvalidTransition("only a HELD_FOR_HUMAN reader-sourced note can be reader-overridden (is %s)" % res.status)
        sha = self._require_sha(res)
        ex = res.extracted
        assert ex is not None and ex.canonical_drug is not None and ex.timestamp_iso is not None
        if any(f["rule"] == "RD3" for f in res.reader["rules_fired"]):
            raise OverrideRejected("the independent reads disagree (RD3): a single entry cannot resolve a disputed read; "
                                   "use Reject or Discard and retake the photo")
        held_by = sorted({f["rule"] for f in res.reader["rules_fired"] if f["rule"] in ("RD1", "RD2")})
        value, unit = self._nurse_dose(ex, dose_value, dose_unit)
        new_route, new_time = ex.route, ex.timestamp_iso
        if "RD1" in held_by:
            new_route = _ROUTES.get(route.strip().lower()) if isinstance(route, str) else None
            if new_route is None:
                raise OverrideRejected("route is required (RD1 fired) and must be a recognised route")
        if "RD2" in held_by:
            try:
                new_time = fmt_ts(parse_ts(time))  # type: ignore[arg-type]
            except (TypeError, ValueError):
                raise OverrideRejected("time is required (RD2 fired) and must look like 2150-03-11 15:00")
        new_ex = replace(ex, dose_value=value, dose_unit=unit, route=new_route, timestamp_iso=new_time)
        again = RR.evaluate("", [], new_ex, self.windows[res.stay_id], None, tuple(held_by), self.rd2_variant)
        if again:
            raise OverrideRejected("the entered %s still fails %s; use Reject or Discard" % (
                "route/time", "+".join(f["rule"] for f in again)))
        new_key = idempotency_key(res.stay_id, ex.canonical_drug, new_time, value, unit)
        if new_key in self.ledger or (new_key != res.idempotency_key and new_key in self._pending):
            raise InvalidTransition("identical dose already recorded or pending")
        pre, skew = self._confirm_ctx.get(action_id, ([], DEFAULT_CLOCK_SKEW_MINUTES))
        rv = reconcile(self.windows[res.stay_id], self._history(res.stay_id, pre), new_ex, skew)
        if rv.verdict != Verdict.CLEAN_NEW:
            raise OverrideRejected("the entered values are not a clean new dose (%s: %s); the note stays held, use Reject or Discard"
                                   % (rv.verdict, ", ".join(rv.reasons)))
        ai = self._ai_read.get(action_id) or _fields_of(ex)
        nurse = _fields_of(new_ex)
        detail = {"ai_read": ai, "nurse": nurse, "corrected": ai != nurse, "held_by": held_by, "image_sha256": sha}
        blob = json.dumps(detail, sort_keys=True, separators=(",", ":"))
        self._pending.pop(res.idempotency_key, None)
        self._confirm_ctx.pop(action_id, None)
        res.extracted, res.idempotency_key, res.reconciliation = new_ex, new_key, rv
        res.status, res.undoable = S.OVERRIDDEN_APPROVED, True
        res.audit_seq = self._audit(res.stay_id, "READER_OVERRIDE_APPROVED", rv.verdict, new_key, nurse_id.strip(),
                                    "%s | reader_override=%s" % (reason.strip(), blob))
        res.message = "Reader override approved from the nurse's own entry; synced to MAR; undo available."
        self._commit(res)
        return res

    def abandon_reader_note(self, action_id: str, nurse_id: str, reason: str) -> MARActionResult:
        """The nurse cannot confirm a pending or held reader-sourced note against the photo: discard it. Frees the idempotency key
        (so a retaken photo can be read), audits it, writes nothing to the MAR."""
        self._check_human(nurse_id, reason)
        res = self._get(action_id)
        if res.status not in (S.PENDING_DOSE_CONFIRM, S.HELD_FOR_HUMAN) or res.reader is None:
            raise InvalidTransition("only a pending or held reader-sourced note can be abandoned (is %s)" % res.status)
        self._pending.pop(res.idempotency_key, None)
        self._confirm_ctx.pop(action_id, None)
        res.status, res.undoable = S.ABANDONED_BY_NURSE, False
        res.audit_seq = self._audit(res.stay_id, "READER_NOTE_ABANDONED", res.reconciliation.verdict if res.reconciliation else "",
                                    res.idempotency_key, nurse_id.strip(), reason.strip())
        res.message = "Discarded by the nurse; nothing written to MAR. Retake the photo to read it again."
        return res

    def confirm_dose(self, action_id: str, nurse_id: str, dose_value: float, dose_unit: str) -> MARActionResult:
        """RD5: the nurse confirms (or corrects) the dose of a reader-sourced note against the photo, which commits it.

        Both the dose read from the image and the dose the nurse confirmed go into the hash-chained audit entry. The
        corrected entry is reconciled again against everything charted so far; if that is no longer a clean new dose it
        becomes a full hold instead of a sync.
        """
        if not isinstance(nurse_id, str) or not nurse_id.strip():
            raise OverrideRejected("nurse_id is required")
        res = self._get(action_id)
        if res.status != S.PENDING_DOSE_CONFIRM:
            raise InvalidTransition("only PENDING_DOSE_CONFIRM can be dose-confirmed (is %s)" % res.status)
        sha = self._require_sha(res)
        ex = res.extracted
        assert ex is not None and ex.canonical_drug is not None and ex.timestamp_iso is not None
        dose_value, unit = self._nurse_dose(ex, dose_value, dose_unit)
        corrected = float(dose_value) != ex.dose_value or unit != ex.dose_unit
        new_ex = replace(ex, dose_value=float(dose_value), dose_unit=unit) if corrected else ex
        new_key = idempotency_key(res.stay_id, ex.canonical_drug, ex.timestamp_iso, new_ex.dose_value, new_ex.dose_unit)
        if new_key != res.idempotency_key and (new_key in self.ledger or new_key in self._pending):
            raise InvalidTransition("identical dose already recorded or pending")
        pre, skew = self._confirm_ctx.pop(action_id, ([], DEFAULT_CLOCK_SKEW_MINUTES))
        rv = reconcile(self.windows[res.stay_id], self._history(res.stay_id, pre), new_ex, skew)
        # doses are written as "%g" strings so the JSON text is identical in the JS port (4 and 4.0 are one value there)
        detail = {"read": {"dose": "%g" % (ex.dose_value or 0), "unit": ex.dose_unit},
                  "confirmed": {"dose": "%g" % (new_ex.dose_value or 0), "unit": new_ex.dose_unit},
                  "corrected": corrected, "image_sha256": sha}
        blob = json.dumps(detail, sort_keys=True, separators=(",", ":"))
        self._pending.pop(res.idempotency_key, None)
        res.extracted, res.idempotency_key, res.reconciliation = new_ex, new_key, rv
        if rv.verdict != Verdict.CLEAN_NEW:
            res.status, res.undoable = S.HELD_FOR_HUMAN, False
            res.audit_seq = self._audit(res.stay_id, "DOSE_CONFIRM_HELD", rv.verdict, new_key, nurse_id.strip(),
                                        "dose confirmed but no longer a clean new dose: %s | dose_confirm=%s"
                                        % ("; ".join(rv.reasons), blob))
            res.message = "Held: after the dose check this note needs a clinician decision (%s)." % ", ".join(rv.reasons)
            self._pending[new_key] = res.action_id
            return res
        res.status, res.undoable = S.DOSE_CONFIRMED_SYNCED, True
        res.audit_seq = self._audit(res.stay_id, "DOSE_CONFIRMED", rv.verdict, new_key, nurse_id.strip(),
                                    "nurse confirmed dose against photo | dose_confirm=%s" % blob)
        res.message = ("Dose corrected by nurse (read %g %s, confirmed %g %s); synced to MAR; undo available."
                       % (ex.dose_value or 0, ex.dose_unit or "", new_ex.dose_value or 0, new_ex.dose_unit or "")
                       if corrected else "Dose confirmed by nurse; synced to MAR; undo available.")
        self._commit(res)
        return res

    def reject_duplicate(self, action_id: str, clinician_id: str, reason: str) -> MARActionResult:
        self._check_human(clinician_id, reason)
        res = self._get(action_id)
        if res.status != S.HELD_FOR_HUMAN:
            raise InvalidTransition("only HELD_FOR_HUMAN can be rejected (is %s)" % res.status)
        self._pending.pop(res.idempotency_key, None)
        res.status, res.undoable = S.REJECTED_DUPLICATE, False
        res.audit_seq = self._audit(res.stay_id, "REJECT_DUPLICATE", res.reconciliation.verdict if res.reconciliation else "",
                                    res.idempotency_key, clinician_id.strip(), reason.strip())
        res.message = "Rejected as duplicate; nothing written to MAR."
        return res

    def undo_action(self, action_id: str, actor: str, reason: str) -> MARActionResult:
        self._check_human(actor, reason)
        res = self._get(action_id)
        if res.status not in (S.AUTO_SYNCED, S.OVERRIDDEN_APPROVED, S.DOSE_CONFIRMED_SYNCED) or not res.undoable:
            raise InvalidTransition("cannot undo action in status %s" % res.status)
        prev_status, target_seq = res.status, res.audit_seq
        self.ledger.pop(res.idempotency_key, None)
        self._committed_doses.pop(res.action_id, None)
        res.status, res.undoable = S.UNDONE_ROLLED_BACK, False
        seq = self._audit(res.stay_id, "UNDO", res.reconciliation.verdict if res.reconciliation else "",
                          res.idempotency_key, actor.strip(), reason.strip())
        self.undo_records.append(UndoRecord("UNDO-%04d" % (len(self.undo_records) + 1), target_seq, prev_status,
                                            "NOT_COMMITTED_TO_MAR", actor.strip(), reason.strip(), self._clock()))
        res.audit_seq = seq
        res.message = "Rolled back from MAR; idempotency slot freed."
        return res

    # ------------------------------------------------------------------ views
    def committed_mar(self) -> List[Dict[str, Any]]:
        return [dict(self._committed_doses[a].to_dict(), action_id=a) for a in self.ledger.values()]
