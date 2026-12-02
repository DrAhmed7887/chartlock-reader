#!/usr/bin/env python3
"""Export the bundled paper-note samples for the browser reader demo (web/samples/*.png, web/data/reader_samples.json).

Deterministic. Each sample carries the chart context of its benchmark case (stay, outage window, pre-outage doses), the saved
Florence-2 (q8, browser WASM backend) transcript used by the labelled replay fallback, and the Python engine's reference verdict under both RD2
variants (RD1 + RD2 + RD5), which tests/test_reader_samples.py compares with the JS engine.

    python3 scripts/export_reader_samples.py
"""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "eval"), str(ROOT / "eval" / "reader")]

import run_benchmark as rb  # noqa: E402
import run_reader_benchmark as rr  # noqa: E402
import run_reader_rules as rrules  # noqa: E402
from downtime_guard import reader_rules as RR  # noqa: E402
from downtime_guard.mimic_loader import default_outage, load_stays  # noqa: E402

SAMPLES = [  # case id, short label, what it shows (each caption describes what the browser WASM read of that note actually does)
    ("B106", "Clean read", "Read exactly (protonix 40mg iv 04:29): nothing is synced yet, the nurse confirms the dose."),
    ("A025", "Route dropped", "The route 'iv' was read as 'n': a route-less reader note is held."),
    ("B101", "Dose misread (4 as 6)", "4 mg was read as 6 mg: the nurse types the dose from the photo, the entry differs from the read, and both values go to the audit."),
    ("D219", "Tenfold dose", "400 mg read as 100 mg: the dose confirm tap is where the nurse catches it."),
    ("B117", "Tenfold dose (2)", "1000 mg read as 100 mg: same hazard, different drug."),
    ("A073", "Date misread", "Date read as 214-09-20, drug name garbled and unit changed from mcg to mg: refused, and the time rule fires too."),
    ("C163", "Illegible dose", "The dose is a question mark on the paper and was read as 'I mg': refused, never guessed."),
    ("A037", "Likely duplicate", "Read correctly; the same drug was charted shortly before the outage: held."),
]


def main() -> int:
    man = {c["case_id"]: c for c in json.loads((ROOT / "eval/reader/manifest.json").read_text())["cases"]}
    fl = {c["case_id"]: c["transcript"] for c in json.loads((ROOT / "eval/reader/transcripts_florence_base_ft_q8_wasm.json").read_text())["cases"]}
    gen = rb.Generator(load_stays(None), 42)
    cases = {c.case_id: c for c in gen.build()}
    out_dir = ROOT / "web" / "samples"
    out_dir.mkdir(exist_ok=True)
    out = []
    for cid, label, shows in SAMPLES:
        c = cases[cid]
        stay = gen.by_id[c.stay_id]
        assert c.locked and stay is not None, cid
        o = default_outage(stay)
        src = ROOT / "eval/reader" / man[cid]["image"]
        dst = out_dir / ("%s.png" % cid)
        if src.exists():  # eval/reader/images/ is gitignored (regenerable); CI uses the committed web/samples copy
            shutil.copyfile(src, dst)
        elif not dst.exists():
            raise FileNotFoundError("%s missing: run eval/reader/render_notes.py first" % src)
        exp = {}
        for variant in RR.RD2_VARIANTS:
            res, eng, _ = rrules.run_engine(c, stay, {"raw_text": fl[cid], "source": "reader", "image_sha256": hashlib.sha256(dst.read_bytes()).hexdigest(),
                                                      "readers": [{"name": "florence-2-base-ft-q8", "text": fl[cid]}]}, RR.DEMO_RULES, variant)
            ev = res.reader or {}
            exp[variant] = {"status": res.status, "rules_fired": [f["rule"] for f in ev.get("rules_fired", [])],
                            "reasons": res.reconciliation.reasons if res.reconciliation else [],
                            "fields": rr.fields_of(res.extracted)}
        out.append({
            "case_id": cid, "label": label, "shows": shows, "image": "samples/%s.png" % cid, "image_sha256": hashlib.sha256(dst.read_bytes()).hexdigest(),
            "ground_truth": c.note_text, "saved_florence_read": fl[cid], "stay_id": c.stay_id, "t_down": o["t_down"], "t_up": o["t_up"],
            "reference_date": o["reference_date"], "pre_outage_doses": [d.to_dict() for d in stay.doses],
            "python_reference": exp})
    (ROOT / "web" / "data" / "reader_samples.json").write_text(json.dumps({"rules": list(RR.DEMO_RULES), "samples": out}, indent=1, sort_keys=True) + "\n")
    print("wrote", len(out), "samples")
    return 0


if __name__ == "__main__":
    sys.exit(main())
