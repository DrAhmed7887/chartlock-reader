"""The "Read a paper note" headline numbers come from reader_rules_v4.json, never typed by hand."""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_headline_json_is_current_and_matches_v4():
    out = ROOT / "web" / "data" / "reader_headline.json"
    before = out.read_text()
    subprocess.run([sys.executable, str(ROOT / "scripts" / "export_reader_headline.py")], check=True, capture_output=True)
    assert out.read_text() == before
    h = json.loads(before)
    v4 = json.loads((ROOT / "eval" / "results" / "reader_rules_v4.json").read_text())
    s = v4["summary"]["florence_RD1_RD2strict_RD5"]
    assert h["naive_wrong_entries"] == s["naive_unsafe"] and h["dose_tap_only_notes"] == s["tap_only"]
    assert h["chartlock_wrong_entries_without_human"] == s["chartlock_unsafe"] and h["n_notes"] == 257
    rows = v4["cases"]["florence_RD1_RD2strict_RD5"]
    assert h["synced_by_ai_alone"] == sum(r["status"] == "AUTO_SYNCED" for r in rows) == 0
    assert h["dose_tap_only_dose_incorrect"] == s["tap_only_dose_incorrect"] == len(h["dose_tap_only_dose_incorrect_case_ids"])
    assert h["refused"] == s["refused"]
    assert "B122" in h["dose_tap_only_other_fields_wrong_case_ids"] and h["dose_tap_only_other_fields_wrong"] == 1


def test_reader_js_has_no_hardcoded_headline_numbers():
    js = (ROOT / "web" / "reader.js").read_text()
    seg = js[js.index("headline strip"):js.index("async function init")]
    assert not re.search(r'"\d{2,}', seg)
