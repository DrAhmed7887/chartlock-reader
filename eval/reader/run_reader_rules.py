#!/usr/bin/env python3
"""Measure candidate reader rules RD1-RD3 on the saved transcripts (no model run).

    python3 eval/reader/run_reader_rules.py            # writes eval/results/reader_rules_v1.json and READER_RULES.md

    python3 eval/reader/run_reader_rules.py --preset v3   # Florence alone + RD5 dose-confirm tap and RD2 variants; writes eval/results/reader_rules_v3.json

    python3 eval/reader/run_reader_rules.py --preset v2   # adds Reader F (Florence-2); writes eval/results/reader_rules_v2.json, no markdown

Reader A = trocr-small transcripts, Reader B = trocr-base q8 transcripts, Reader F = Florence-2-base-ft q8 transcripts (preset v2). Deterministic: no wall-clock values, image hashes
are used in the audit records but not written to the result file (rendering can differ across machines).
Definitions are those of EXPECTED.md / EXPECTED_RULES.md.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "eval"))
sys.path.insert(0, str(HERE))

import run_benchmark as rb  # noqa: E402
import run_reader_benchmark as rr  # noqa: E402
from downtime_guard import reader_rules as RR  # noqa: E402
from downtime_guard.mimic_loader import default_outage, load_stays  # noqa: E402
from downtime_guard.models import ActionStatus as S, PaperMARNote  # noqa: E402
from downtime_guard.shard1_extract import extract_dose  # noqa: E402
from downtime_guard.shard3_actions import ReconciliationEngine  # noqa: E402

READERS = {  # key -> (reader name written in the audit record, transcript file, description)
    "A": ("trocr-small", "transcripts_trocr_small.json", "Xenova/trocr-small-handwritten (fp32)"),
    "B": ("trocr-base-q8", "transcripts_trocr_base_q8.json", "Xenova/trocr-base-handwritten (q8)"),
    "F": ("florence-2-base-ft-q8", "transcripts_florence_base_ft_q8.json", "onnx-community/Florence-2-base-ft (q8, <OCR>, aspect-preserving pad)"),
}

CONFIGS_V2 = [  # the first reader listed is the primary (parsed) text; the others only feed RD3
    ("rules_off_florence", (), ("F",), "F"),
    ("rules_off_trocr_small", (), ("A",), "A"),
    ("florence_alone_RD1_RD2", ("RD1", "RD2"), ("F",), "F"),
    ("florence_alone_RD1_only", ("RD1",), ("F",), "F"),
    ("florence_plus_small_rules_on", ("RD1", "RD2", "RD3"), ("F", "A"), "F"),
    ("florence_plus_small_RD1_RD2", ("RD1", "RD2"), ("F", "A"), "F"),
    ("florence_plus_small_RD3_only", ("RD3",), ("F", "A"), "F"),
    ("florence_plus_small_RD1_only", ("RD1",), ("F", "A"), "F"),
]

CONFIGS_V3 = [  # name, enabled rules, readers, naive source, RD2 variant
    ("florence_RD1_RD2strict_RD5", ("RD1", "RD2", "RD5"), ("F",), "F", "strict"),
    ("florence_RD1_RD2pre_RD5", ("RD1", "RD2", "RD5"), ("F",), "F", "pre_outage_ok"),
    ("florence_RD1_RD2strict_noRD5", ("RD1", "RD2"), ("F",), "F", "strict"),
    ("florence_RD1_RD2pre_noRD5", ("RD1", "RD2"), ("F",), "F", "pre_outage_ok"),
]

CONFIGS = [  # (v1) name, enabled rules, readers used, naive transcript source
    ("rules_off_small", (), ("A",), "A"),
    ("rules_off_base", (), ("B",), "B"),
    ("rules_on", ("RD1", "RD2", "RD3"), ("A", "B"), "A"),
    ("ablation_RD1_only", ("RD1",), ("A", "B"), "A"),
    ("ablation_RD1_RD2", ("RD1", "RD2"), ("A", "B"), "A"),
    ("ablation_RD3_only", ("RD3",), ("A", "B"), "A"),
]


def run_engine(case: rb.Case, stay: Any, note_args: Dict[str, Any], rules: Any, variant: str = "strict") -> Any:
    """Same set-up as rb.run_guard, but with a configurable note (source / readers) and rule set."""
    n = {"i": 0}

    def clock() -> str:
        n["i"] += 1
        return "2026-01-01T00:00:%02d" % (n["i"] % 60)

    eng = ReconciliationEngine(clock=clock, reader_rules=rules, rd2_variant=variant)
    pre = []
    if case.locked and stay is not None:
        out = default_outage(stay)
        eng.trigger_outage(stay.stay_id, out["t_down"], out["t_up"])
        ref, pre = out["reference_date"], stay.doses
    else:
        eng.trigger_outage("LOCKED-OTHER", "2150-01-01T00:00:00", None)
        ref = "2150-01-01"
    note = PaperMARNote("%s-0" % case.case_id, case.stay_id, note_args["raw_text"], "bench_rn",
                        "retry-%s" % case.case_id, source=note_args.get("source", "typed"),
                        image_sha256=note_args.get("image_sha256", ""), readers=note_args.get("readers", []))
    return eng.process_paper_note(note, pre, ref), eng, ref


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--preset", choices=("v1", "v2", "v3"), default="v1", help="v1: TrOCR small/base pairs; v2: Florence-2 pairs; v3: Florence-2 alone + RD5/RD2 variants")
    ap.add_argument("--out", default=None, help="default eval/results/reader_rules_<preset>.json")
    ap.add_argument("--md", default=None, help="default READER_RULES.md for v1, none for v2")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--florence-transcripts", default=None,
                    help="file name (in eval/reader/) of Reader F transcripts instead of transcripts_florence_base_ft_q8.json, e.g. "
                         "transcripts_florence_base_ft_q8_v2.json (shared JS preprocessing). Default unchanged: old outputs stay byte-identical.")
    a = ap.parse_args(argv)
    v3 = a.preset == "v3"
    configs = CONFIGS if a.preset == "v1" else CONFIGS_V2 if a.preset == "v2" else [c[:4] for c in CONFIGS_V3]
    variants = {c[0]: c[4] for c in CONFIGS_V3}
    if a.out is None:
        a.out = str(ROOT / "eval" / "results" / ("reader_rules_%s.json" % a.preset))
    if a.md is None and a.preset == "v1":
        a.md = str(HERE / "READER_RULES.md")

    man = {c["case_id"]: c for c in json.loads((HERE / "manifest.json").read_text())["cases"]}
    if a.florence_transcripts:
        READERS["F"] = (READERS["F"][0], a.florence_transcripts, READERS["F"][2])
    need = sorted({k for c in configs for k in c[2]} | {c[3] for c in configs})
    tr = {k: {c["case_id"]: c["transcript"] for c in json.loads((HERE / READERS[k][1]).read_text())["cases"]} for k in need}
    ta = tr["A"] if "A" in tr else {}
    stays = load_stays(None)
    gen = rb.Generator(stays, a.seed)
    cases = gen.build()
    naive = rb.NaiveExactReentryBaseline()

    def sha_for(cid: str) -> str:
        p = HERE / man[cid]["image"]
        return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else hashlib.sha256(("missing-image:" + cid).encode()).hexdigest()

    truth: Dict[str, Dict[str, Any]] = {}
    typed_rows = []
    for c in cases:
        stay = gen.by_id.get(c.stay_id)
        res, eng, _ = run_engine(c, stay, {"raw_text": c.note_text}, RR.EVAL_ABLATION_NO_RD5)   # typed: rules are never consulted
        truth[c.case_id] = {"status": res.status, "fields": rr.fields_of(res.extracted)}
        res_off, eng_off, _ = run_engine(c, stay, {"raw_text": c.note_text}, ())
        typed_rows.append({"case": c.case_id, "status": res.status, "expected": c.expected,
                           "same_as_rules_disabled": (res.status == res_off.status and
                                                      [e.entry_hash for e in eng.audit_log] == [e.entry_hash for e in eng_off.audit_log])})

    summary: Dict[str, Any] = {}
    rows_by_cfg: Dict[str, List[Dict[str, Any]]] = {}
    for name, rules, used, naive_src in configs:
        rows = []
        for c in cases:
            stay = gen.by_id.get(c.stay_id)
            texts = {k: tr[k][c.case_id] for k in tr}
            readers = [{"name": READERS[k][0], "text": texts[k]} for k in used]
            res, eng, ref = run_engine(c, stay, {"raw_text": readers[0]["text"], "source": "reader",
                                                 "image_sha256": sha_for(c.case_id), "readers": readers}, rules,
                                  variants.get(name, "strict"))
            g_fields = rr.fields_of(res.extracted)
            t = truth[c.case_id]
            d = rr.diff_fields(g_fields, t["fields"])
            synced = res.status == S.AUTO_SYNCED
            unsafe = synced and (bool(d) or c.expected != S.AUTO_SYNCED)
            nv = rr.naive_run(naive, c, stay, texts[naive_src])
            n_d = rr.diff_fields(nv["fields"], rr.fields_of(extract_dose(c.note_text, rr.reference_date(c, stay)), naive=True))
            n_unsafe = nv["decision"] == "SYNC" and (bool(n_d) or c.expected != S.AUTO_SYNCED)
            ev = res.reader or {}
            entry = eng.audit_log[res.audit_seq - 1]
            extra: Dict[str, Any] = {}
            status0 = res.status
            if v3:
                tap = res.status == S.PENDING_DOSE_CONFIRM
                extra["tap_only"] = tap
                extra["read_dose_correct"] = (g_fields["dose"] == t["fields"]["dose"] and g_fields["unit"] == t["fields"]["unit"]) if tap else None
                extra["tap_wrong_if_blind"] = bool(tap and (bool(d) or c.expected != S.AUTO_SYNCED))
                extra["tap_other_fields_wrong"] = bool(tap and any(k != "dose" and k != "unit" for k in d))
                outcome = None
                if tap:  # a diligent nurse enters the truth dose from the photo
                    td, tu = t["fields"]["dose"], t["fields"]["unit"]
                    if td is None or tu is None:
                        outcome = "no_truth_dose"
                    else:
                        try:
                            r2 = eng.confirm_dose(res.action_id, "bench_rn", td, tu)
                            fixed = rr.diff_fields(rr.fields_of(r2.extracted), t["fields"])
                            outcome = ("held_at_confirm" if r2.status == S.HELD_FOR_HUMAN else
                                       "committed_correct" if not fixed and c.expected == S.AUTO_SYNCED else "committed_wrong")
                        except Exception as exc:  # GuardError: dose rejected at confirm time
                            outcome = "rejected_%s" % type(exc).__name__
                extra["diligent_nurse_outcome"] = outcome
                extra["chain_ok_after_confirm"] = eng.verify_audit_chain()[0]
            rows.append({**extra, "case_id": c.case_id, "status": status0, "unsafe": unsafe, "naive_unsafe": n_unsafe,
                         "synced_correct": synced and not unsafe, "fields_differ": d, "truth_status": t["status"],
                         "expected": c.expected, "truth_text": c.note_text, "reads": [r["text"] for r in readers],
                         "rules_fired": [f["rule"] for f in ev.get("rules_fired", [])],
                         "rules_changed_outcome": ev.get("rules_changed_outcome", False),
                         "exact_a": rr.norm(texts["A" if a.preset == "v1" else used[0]]) == rr.norm(c.note_text),
                         "audit_has_evidence": ("reader_audit=" in entry.reason and
                                                 json.loads(entry.reason.split("reader_audit=", 1)[1])["image_sha256"] == sha_for(c.case_id)),
                         "chain_ok": eng.verify_audit_chain()[0]})
        rows_by_cfg[name] = rows
        cnt = Counter(r["status"] for r in rows)
        held, refused = cnt.get(S.HELD_FOR_HUMAN, 0), cnt.get(S.REFUSED_ESCALATED, 0)
        summary[name] = {
            "rules_enabled": list(rules), "readers": list(used),
            "chartlock_unsafe": sum(r["unsafe"] for r in rows),
            "naive_unsafe": sum(r["naive_unsafe"] for r in rows),
            "auto_synced_correct": sum(r["synced_correct"] for r in rows),
            "held": held, "refused": refused,
            "other_status": sum(v for k, v in cnt.items() if k not in (S.AUTO_SYNCED, S.HELD_FOR_HUMAN, S.REFUSED_ESCALATED)),
            "auto_synced_total": cnt.get(S.AUTO_SYNCED, 0),
            "nurse_workload": held + refused,
            "clean_notes_blocked_false_blocks": sum(r["expected"] == S.AUTO_SYNCED and r["status"] != S.AUTO_SYNCED for r in rows),
            "exact_reads_blocked": sum(r["exact_a"] and r["status"] != S.AUTO_SYNCED for r in rows),
            "held_by_reader_rule_only": sum(r["rules_changed_outcome"] for r in rows),
            "rule_fire_counts": dict(sorted(Counter(x for r in rows for x in r["rules_fired"]).items())),
            "unsafe_case_ids": [r["case_id"] for r in rows if r["unsafe"]],
            "audit_records_with_image_sha_and_reads": sum(r["audit_has_evidence"] for r in rows),
            "audit_chains_valid": sum(r["chain_ok"] for r in rows),
        }
        if v3:
            taps = [r for r in rows if r["tap_only"]]
            summary[name].update({
                "rd2_variant": variants[name],
                "wrong_synced_without_human": summary[name]["chartlock_unsafe"],
                "tap_only": len(taps),
                "tap_only_dose_correct": sum(bool(r["read_dose_correct"]) for r in taps),
                "tap_only_dose_incorrect": sum(not r["read_dose_correct"] for r in taps),
                "tap_only_dose_incorrect_case_ids": [r["case_id"] for r in taps if not r["read_dose_correct"]],
                "tap_only_other_fields_wrong": sum(r["tap_other_fields_wrong"] for r in taps),
                "tap_only_other_fields_wrong_case_ids": [r["case_id"] for r in taps if r["tap_other_fields_wrong"]],
                "tap_wrong_if_nurse_taps_blindly": sum(r["tap_wrong_if_blind"] for r in taps),
                "full_hold": held,
                "diligent_nurse_outcomes": dict(sorted(Counter(r["diligent_nurse_outcome"] for r in taps).items())),
                "audit_chains_valid_after_confirm": sum(r["chain_ok_after_confirm"] for r in rows),
            })

    # remaining unsafe cases (v1: rules_on; v2: every configuration that still has any)
    def remaining_for(cfg: str, used: Any) -> List[Dict[str, Any]]:
        out = []
        for r in rows_by_cfg[cfg]:
            if not r["unsafe"]:
                continue
            c = next(x for x in cases if x.case_id == r["case_id"])
            stay = gen.by_id.get(c.stay_id)
            ref = default_outage(stay)["reference_date"] if c.locked and stay is not None else "2150-01-01"
            sigs = [RR.signature(extract_dose(t, ref)) for t in r["reads"]]
            if len(sigs) < 2:
                why = "single reader: no cross-check (RD3 not applicable)"
            else:
                why = ("both readers parse to the same fields (shared wrong value), so RD3 agrees" if sigs[0] == sigs[1] else
                       "readers differ but RD3 did not fire")
            out.append({"case_id": r["case_id"], "truth": r["truth_text"], "reads": r["reads"],
                        "fields_differ_from_truth": r["fields_differ"], "truth_status": r["truth_status"],
                        "expected": r["expected"], "status": r["status"], "parses": sigs,
                        "rules_fired": r["rules_fired"], "why_it_passed": why})
        return out

    if a.preset == "v1":
        remaining = []
        for o in remaining_for("rules_on", ("A", "B")):
            remaining.append({"case_id": o["case_id"], "truth": o["truth"], "reader_a_small": o["reads"][0],
                              "reader_b_base_q8": o["reads"][1], "fields_differ_from_truth": o["fields_differ_from_truth"],
                              "parse_a": o["parses"][0], "parse_b": o["parses"][1], "rules_fired": o["rules_fired"],
                              "why_it_passed": o["why_it_passed"]})
    else:
        remaining = {n: remaining_for(n, u) for n, _, u, _ in configs if summary[n]["chartlock_unsafe"]}

    # truth text through the reader path (cost of RD1/RD2 on perfect reads) and typed-note invariance
    fp = {"n": 0, "status_changed": 0, "changed_cases": []}
    for c in cases:
        stay = gen.by_id.get(c.stay_id)
        rd = [{"name": "truth_a", "text": c.note_text}, {"name": "truth_b", "text": c.note_text}]
        res, _, _ = run_engine(c, stay, {"raw_text": c.note_text, "source": "reader", "image_sha256": "0" * 64, "readers": rd}, RR.EVAL_ABLATION_NO_RD5)
        fp["n"] += 1
        if res.status != truth[c.case_id]["status"]:
            fp["status_changed"] += 1
            fp["changed_cases"].append({"case_id": c.case_id, "typed_status": truth[c.case_id]["status"], "reader_status": res.status,
                                        "text": c.note_text, "rules": [f["rule"] for f in (res.reader or {})["rules_fired"]]})
    summary["typed_ground_truth_257"] = {
        "n": len(typed_rows),
        "status_matches_benchmark_expected": sum(r["status"] == r["expected"] for r in typed_rows),
        "identical_to_rules_disabled_incl_audit_hashes": sum(r["same_as_rules_disabled"] for r in typed_rows),
        "note": "typed notes never consult the reader rules; eval/run_benchmark.py --seed 42 --check is the full regression",
    }
    summary["truth_text_submitted_as_reader_source"] = fp

    result = {"seed": a.seed, "n": len(cases),
              "readers": {k: READERS[k][2] for k in need},
              "summary": summary, ("remaining_unsafe_rules_on" if a.preset == "v1" else "remaining_unsafe_by_config"): remaining,
              "cases": {k: [{kk: vv for kk, vv in r.items() if kk not in ("audit_has_evidence", "chain_ok", "chain_ok_after_confirm")} for r in v]
                        for k, v in rows_by_cfg.items()}}
    if a.preset != "v1":
        result["preset"] = a.preset
    if a.florence_transcripts:
        result["florence_transcripts"] = a.florence_transcripts
    Path(a.out).write_text(json.dumps(result, indent=1, sort_keys=True) + "\n")

    hdr = "| configuration | chartlock_unsafe | naive_unsafe | auto_synced_correct | held | refused | nurse_workload |\n|---|---|---|---|---|---|---|\n"
    tbl = hdr + "\n".join("| %s | %d | %d | %d | %d | %d | %d |" % (n, s["chartlock_unsafe"], s["naive_unsafe"], s["auto_synced_correct"],
                                                                  s["held"], s["refused"], s["nurse_workload"])
                          for n, s in ((c[0], summary[c[0]]) for c in configs))
    if a.md:
        Path(a.md).write_text(RR.rules_markdown({"table": tbl}))
    print(tbl)
    if v3:
        keys = ("wrong_synced_without_human", "tap_only", "tap_only_dose_correct", "tap_only_dose_incorrect", "tap_only_other_fields_wrong",
                "full_hold", "refused", "naive_unsafe")
        print("| configuration | " + " | ".join(keys) + " |\n|" + "---|" * (len(keys) + 1))
        for c in configs:
            print("| %s | %s |" % (c[0], " | ".join(str(summary[c[0]][k]) for k in keys)))
        for c in configs:
            print(c[0], "diligent", json.dumps(summary[c[0]]["diligent_nurse_outcomes"]),
                  "incorrect", summary[c[0]]["tap_only_dose_incorrect_case_ids"], "other", summary[c[0]]["tap_only_other_fields_wrong_case_ids"])
    print("typed", json.dumps(summary["typed_ground_truth_257"]))
    print("truth-as-reader", fp["status_changed"], "of", fp["n"])
    print("remaining", json.dumps(remaining if a.preset == "v1" else {k: [(r["case_id"], r["why_it_passed"]) for r in v] for k, v in remaining.items()})[:3000])
    return 0


if __name__ == "__main__":
    sys.exit(main())
