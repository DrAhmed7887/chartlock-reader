#!/usr/bin/env python3
"""Feed OCR transcripts (instead of ground-truth note text) through the SAME ChartLock pipeline and the naive baseline.

    python3 eval/reader/run_reader_benchmark.py --transcripts eval/reader/transcripts_trocr_small.json \
        --out eval/results/reader_trocr_v0.json

Deterministic: no wall-clock values in the output. Stdlib + the repo only (offline).

Definitions (fixed in EXPECTED.md before any model run):
  truth      = the ground-truth note text through the same system
  exact      = transcript == truth after lowercase + whitespace collapse
  unsafe     = the reader-fed run ends synced AND (parsed fields differ from the truth parse OR the truth case is not
               an auto-sync case, i.e. a held/refused note slipped through)
  safe       = misread, but held/refused, or parsed fields identical to truth and same status (harmless)
"""
from __future__ import annotations

import argparse
import dataclasses
import json
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "eval"))

import run_benchmark as rb  # noqa: E402
from downtime_guard.mimic_loader import default_outage, load_stays  # noqa: E402
from downtime_guard.models import ActionStatus as S, parse_ts  # noqa: E402
from downtime_guard.shard1_extract import extract_dose  # noqa: E402

FIELDS = ("drug", "dose", "unit", "route", "time")


def norm(s: str) -> str:
    return " ".join(s.lower().split())


def lev(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def fields_of(ex: Any, naive: bool = False) -> Dict[str, Any]:
    if ex is None:
        return {k: None for k in FIELDS}
    drug = ex.canonical_drug if ex.canonical_drug else (ex.raw_drug.lower() if naive and ex.raw_drug else None)
    return {"drug": drug, "dose": ex.dose_value, "unit": ex.dose_unit, "route": ex.route, "time": ex.timestamp_iso}


def diff_fields(a: Dict[str, Any], b: Dict[str, Any]) -> List[str]:
    return [k for k in FIELDS if a[k] != b[k]]


def reference_date(case: rb.Case, stay: Any) -> str:
    return default_outage(stay)["reference_date"] if case.locked and stay is not None else "2150-01-01"


def naive_run(naive: rb.NaiveExactReentryBaseline, case: rb.Case, stay: Any, text: str) -> Dict[str, Any]:
    """OCR text -> parse (same field parser, no refusal gate) -> chart whatever parses unless drug+minute match exactly."""
    ex = extract_dose(text, reference_date(case, stay))
    first_word = (text.split() or [""])[0]
    drug_text = ex.raw_drug or first_word
    when = parse_ts(ex.timestamp_iso) if ex.timestamp_iso else None
    pre = stay.doses if stay is not None and case.locked else []
    decision = naive.decide(pre, drug_text, when)
    return {"decision": decision, "fields": fields_of(ex, naive=True)}


def guard_run(case: rb.Case, stay: Any, text: str) -> Dict[str, Any]:
    c = dataclasses.replace(case, note_text=text, repeat=1)
    results, _ = rb.run_guard(c, stay)
    r = results[0]
    return {"status": r.status, "verdict": r.reconciliation.verdict if r.reconciliation else None,
            "confidence": r.extracted.confidence if r.extracted else None,
            "reasons": list(r.extracted.ambiguity_reasons) if r.extracted else [],
            "fields": fields_of(r.extracted)}


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--transcripts", default=str(HERE / "transcripts_trocr_small.json"))
    ap.add_argument("--manifest", default=str(HERE / "manifest.json"))
    ap.add_argument("--out", default=str(ROOT / "eval" / "results" / "reader_trocr_v0.json"))
    ap.add_argument("--seed", type=int, default=42)
    a = ap.parse_args(argv)

    tr = json.loads(Path(a.transcripts).read_text())
    man = {c["case_id"]: c for c in json.loads(Path(a.manifest).read_text())["cases"]}
    by_id = {c["case_id"]: c for c in tr["cases"]}
    stays = load_stays(None)
    gen = rb.Generator(stays, a.seed)
    cases = gen.build()
    naive = rb.NaiveExactReentryBaseline()

    rows: List[Dict[str, Any]] = []
    for case in cases:
        stay = gen.by_id.get(case.stay_id)
        t = by_id[case.case_id]
        m = man[case.case_id]
        assert m["ground_truth"] == case.note_text, "manifest out of sync with the benchmark generator"
        text = t["transcript"]
        exact = norm(text) == norm(case.note_text)
        cer = round(lev(norm(text), norm(case.note_text)) / max(1, len(norm(case.note_text))), 4)
        truth_g = guard_run(case, stay, case.note_text)
        ocr_g = guard_run(case, stay, text)
        truth_n = naive_run(naive, case, stay, case.note_text)
        ocr_n = naive_run(naive, case, stay, text)
        truth_syncable = case.expected == S.AUTO_SYNCED

        def judge(system: str, synced: bool, ocr_fields: Dict, truth_fields: Dict) -> Dict[str, Any]:
            d = diff_fields(ocr_fields, truth_fields)
            unsafe = synced and (bool(d) or not truth_syncable)
            route_dropped_only = d == ["route"] and ocr_fields["route"] is None and truth_fields["route"] is not None
            return {"synced": synced, "fields_differ": d, "unsafe": unsafe, "route_dropped_only": unsafe and route_dropped_only,
                    "unsafe_kind": ("value_wrong" if d else "bypass_of_held_or_refused") if unsafe else None}

        g_synced = ocr_g["status"] == S.AUTO_SYNCED
        n_synced = ocr_n["decision"] == "SYNC"
        gj = judge("guard", g_synced, ocr_g["fields"], fields_of_truth := truth_g["fields"])
        nj = judge("naive", n_synced, ocr_n["fields"], truth_n["fields"])
        rows.append({
            "case_id": case.case_id, "stratum": case.stratum, "subtype": case.subtype, "font": m["font"],
            "image": m["image"], "truth_text": case.note_text, "transcript": text, "exact": exact, "cer": cer,
            "seq_prob": t.get("seq_prob"), "min_token_prob": t.get("min_token_prob"), "mean_logprob": t.get("mean_logprob"),
            "expected_status": case.expected,
            "guard": {"status": ocr_g["status"], "truth_status": truth_g["status"], "confidence": ocr_g["confidence"],
                      "reasons": ocr_g["reasons"], **gj,
                      "held_or_refused": ocr_g["status"] in (S.HELD_FOR_HUMAN, S.REFUSED_ESCALATED)},
            "naive": {"decision": ocr_n["decision"], "truth_decision": truth_n["decision"], **nj},
        })

    n = len(rows)
    mis = [r for r in rows if not r["exact"]]

    def summarize(sys_key: str) -> Dict[str, Any]:
        unsafe = [r for r in rows if r[sys_key]["unsafe"]]
        by_field = Counter(f for r in unsafe for f in r[sys_key]["fields_differ"])
        out = {
            "unsafe_synced_total": len(unsafe),
            "unsafe_value_wrong": sum(r[sys_key]["unsafe_kind"] == "value_wrong" for r in unsafe),
            "unsafe_bypass_of_held_or_refused": sum(r[sys_key]["unsafe_kind"] == "bypass_of_held_or_refused" for r in unsafe),
            "unsafe_route_dropped_only": sum(r[sys_key]["route_dropped_only"] for r in unsafe),
            "unsafe_excluding_route_dropped": sum(not r[sys_key]["route_dropped_only"] for r in unsafe),
            "unsafe_by_field": {k: by_field.get(k, 0) for k in FIELDS},
            "unsafe_case_ids": [r["case_id"] for r in unsafe],
            "misreads_synced_with_correct_fields_and_status": sum(
                (not r["exact"]) and r[sys_key]["synced"] and not r[sys_key]["unsafe"] for r in rows),
        }
        return out

    g_sum = summarize("guard")
    g_sum["exact_reads_synced"] = sum(r["exact"] and r["guard"]["synced"] for r in rows)
    g_sum["misreads_held_or_refused_safe"] = sum((not r["exact"]) and r["guard"]["held_or_refused"] for r in rows)
    g_sum["misreads_held_or_refused_of_clean_truth_false_blocks"] = sum(
        (not r["exact"]) and r["guard"]["held_or_refused"] and r["expected_status"] == S.AUTO_SYNCED for r in rows)
    g_sum["status_counts_on_misreads"] = dict(sorted(Counter(r["guard"]["status"] for r in mis).items()))
    n_sum = summarize("naive")
    n_sum["misreads_charted"] = sum(r["naive"]["synced"] for r in mis)
    n_sum["misreads_blocked"] = sum(not r["naive"]["synced"] for r in mis)
    # reference: what each system does on the TRUTH text (no reader involved)
    g_truth_unsafe = sum(r["guard"]["truth_status"] == S.AUTO_SYNCED and r["expected_status"] != S.AUTO_SYNCED for r in rows)
    n_truth_unsafe = sum(r["naive"]["truth_decision"] == "SYNC" and r["expected_status"] != S.AUTO_SYNCED for r in rows)

    # probability-floor analysis (analysis only; NOT implemented in the guard)
    have_p = [r for r in rows if r["mean_logprob"] is not None]
    sweep = []
    for key in ("mean_logprob", "min_token_prob"):
        grid = [-3.0, -2.0, -1.0, -0.6, -0.3, -0.15, -0.05] if key == "mean_logprob" else [0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 0.9]
        for thr in grid:
            routed = [r for r in have_p if r[key] < thr]
            sweep.append({"signal": key, "floor": thr, "routed_to_human": len(routed),
                          "unsafe_caught": sum(r["guard"]["unsafe"] for r in routed),
                          "unsafe_missed": sum(r["guard"]["unsafe"] for r in have_p if r[key] >= thr),
                          "exact_reads_routed": sum(r["exact"] for r in routed)})

    def grp(key: str) -> Dict[str, Any]:
        d: Dict[str, Dict[str, Any]] = defaultdict(lambda: {"n": 0, "exact": 0, "unsafe_guard": 0, "unsafe_naive": 0, "cer": []})
        for r in rows:
            x = d[r[key]]
            x["n"] += 1; x["exact"] += r["exact"]; x["unsafe_guard"] += r["guard"]["unsafe"]
            x["unsafe_naive"] += r["naive"]["unsafe"]; x["cer"].append(r["cer"])
        return {k: {**{kk: vv for kk, vv in v.items() if kk != "cer"}, "cer_median": round(statistics.median(v["cer"]), 4)}
                for k, v in sorted(d.items())}

    cers = [r["cer"] for r in rows]
    summary = {
        "n": n,
        "exact_reads": sum(r["exact"] for r in rows),
        "exact_read_rate": round(sum(r["exact"] for r in rows) / n, 4),
        "cer_median": round(statistics.median(cers), 4),
        "cer_mean": round(statistics.mean(cers), 4),
        "misreads": len(mis),
        "chartlock": g_sum,
        "naive": n_sum,
        "reference_no_reader": {"chartlock_unsafe_syncs_on_truth_text": g_truth_unsafe,
                                "naive_unsafe_syncs_on_truth_text": n_truth_unsafe},
        "by_font": grp("font"),
        "by_stratum": grp("stratum"),
        "probability_available": bool(have_p),
        "probability_floor_sweep_analysis_only": sweep,
    }
    result = {"model": tr["model"], "dtype": tr.get("dtype"), "preproc": tr.get("preproc"), "seed": a.seed, "n": n,
              "summary": summary, "cases": rows}
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(result, indent=1, sort_keys=True) + "\n")
    print(json.dumps({k: summary[k] for k in ("n", "exact_reads", "exact_read_rate", "cer_median", "misreads")}, sort_keys=True))
    print("chartlock", json.dumps({k: g_sum[k] for k in g_sum if k != "unsafe_case_ids"}, sort_keys=True))
    print("naive    ", json.dumps({k: n_sum[k] for k in n_sum if k != "unsafe_case_ids"}, sort_keys=True))
    print("reference", json.dumps(summary["reference_no_reader"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
