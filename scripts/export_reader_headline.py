#!/usr/bin/env python3
"""Export the reader headline numbers for the "Read a paper note" tab (web/data/reader_headline.json).

Source: eval/results/reader_rules_v4.json, strict RD2 configuration (florence_RD1_RD2strict_RD5). No number is typed by hand:
the web page reads this file, and tests/test_reader_headline.py fails if the file is not what this script writes.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "eval" / "results" / "reader_rules_v4.json"
OUT = ROOT / "web" / "data" / "reader_headline.json"
CONFIG = "florence_RD1_RD2strict_RD5"


def build() -> dict:
    raw = SRC.read_bytes()
    d = json.loads(raw)
    s = d["summary"][CONFIG]
    rows = d["cases"][CONFIG]
    exact = sum(bool(r["exact_a"]) for r in rows)
    synced_alone = sum(r["status"] == "AUTO_SYNCED" for r in rows)   # no nurse involved at all
    return {
        "source": "eval/results/reader_rules_v4.json",
        "source_sha256": hashlib.sha256(raw).hexdigest(),
        "config": CONFIG,
        "rd2_variant": s["rd2_variant"],
        "n_notes": d["n"],
        "naive_wrong_entries": s["naive_unsafe"],
        "chartlock_wrong_entries_without_human": s["wrong_synced_without_human"],
        "synced_by_ai_alone": synced_alone,
        "dose_tap_only_notes": s["tap_only"],
        "dose_tap_only_dose_correct": s["tap_only_dose_correct"],
        "dose_tap_only_dose_incorrect": s["tap_only_dose_incorrect"],
        "dose_tap_only_dose_incorrect_case_ids": s["tap_only_dose_incorrect_case_ids"],
        "dose_tap_only_other_fields_wrong": s["tap_only_other_fields_wrong"],
        "dose_tap_only_other_fields_wrong_case_ids": s["tap_only_other_fields_wrong_case_ids"],
        "held": s["held"],
        "refused": s["refused"],
        "read_backend": "Transformers.js 3.8.1 on the browser WASM backend (q8), the backend this page uses",
        "read_exact_matches": exact,
        "read_exact_match_rate": exact / len(rows),
        "dataset": "synthetic handwritten notes on real MIMIC-IV-ED Demo stays",
    }


def main() -> int:
    OUT.write_text(json.dumps(build(), indent=1, sort_keys=True) + "\n")
    print(OUT)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
