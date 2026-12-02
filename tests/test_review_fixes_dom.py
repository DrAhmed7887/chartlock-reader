"""Review round 1, UI side, in headless Chrome without the model (model hosts blocked -> labelled replay of the saved read)."""
import json
import re
import shutil
import subprocess
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node") or "/opt/homebrew/bin/node"
CHROME_GLOBS = list((Path.home() / "Library/Caches/ms-playwright").glob("chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/*"))
DOM = ROOT / "eval" / "reader" / "browser" / "dom_review_fixes_test.mjs"
pytestmark = pytest.mark.skipif(not Path(NODE).exists() or not CHROME_GLOBS or not (ROOT / "eval/reader/browser/node_modules/playwright-core").exists(),
                                reason="no node / local Chrome for Testing / playwright-core (CI skips the DOM checks)")


@pytest.fixture(scope="module")
def r():
    class Quiet(SimpleHTTPRequestHandler):
        def log_message(self, *a):  # noqa: D401
            pass
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT / "web")))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        p = subprocess.run([NODE, str(DOM), "http://127.0.0.1:%d/index.html" % srv.server_address[1]], capture_output=True, text=True,
                           timeout=420, cwd=str(DOM.parent))
    finally:
        srv.shutdown()
        srv.server_close()
    assert p.returncode == 0, p.stdout + p.stderr
    return json.loads(p.stdout.strip().splitlines()[-1])


def test_ai_dose_is_absent_from_the_dom_before_entry_and_present_after(r):
    b = r["blind"]
    dose = re.compile(r"(?<![\d.])100(?!\d)\s*(mg)?", re.I)          # B117: the AI read "vancocin 100 mg IV 2148"
    for k in ("result_text", "audit_text", "read_text", "fields_text", "reason_text", "rules_text", "verdict_text"):
        assert not dose.search(b[k]), (k, b[k])
    assert "100 mg" not in b["result_text"] and "▢▢" in b["read_text"] and b["read_text"] == "vancocin ▢▢ IV 2148"
    assert "hidden until you enter your own" in b["fields_text"] and "Dose" in b["fields_text"]
    assert b["b101_read_text"] == "mophine ▢▢ iv 22:39"
    assert b["page_errors"] == []
    # after the nurse submits
    assert "100 mg" in b["mismatch_text"] and "1000 mg" in b["mismatch_text"]
    assert b["read_text_after_commit"] == "vancocin 100 mg IV 2148" and b["read_text_after_match"] == "vancocin 100 mg IV 2148"
    assert "dose read 100 mg, confirmed 1000 mg" in b["audit_after_commit"]
    assert b["match_verdict"] == "Dose confirmed by the nurse and synced"


def test_nurse_id_is_empty_and_required(r):
    assert r["blind"]["nurse_default"] == "" and r["held"]["nurse_default"] == ""
    assert r["blind"]["empty_nurse_error"] == "Enter your nurse ID first."


def test_held_reader_note_shows_blind_entry_form_not_a_plain_approve(r):
    h = r["held"]
    assert not any("approve" in x.lower() for x in h["buttons"])
    assert h["has_route_field"] and not h["has_time_field"]               # A025: RD1 fired
    # the only "15mg" left in the card is the earlier chart entry's own label (Ketorolac 15mg/1mL), not the AI read
    assert not re.search(r"15\s*mg", h["read_text"], re.I) and "\u25a2\u25a2" in h["read_text"] and "AI read 15" not in h["result_text"]
    assert h["missing_route_error"] == "Choose the route you see on the paper."
    # A025 is ALSO a duplicate (same drug 7 min earlier): the nurse's own entry is re-reconciled and is not CLEAN_NEW, so it stays held
    # (Copilot PR1 #1/#3); the committed-override path is covered by test_review_fixes.py and the parity scenarios.
    assert "not a clean new dose" in h["after_override_error"] and h["after_override_verdict"] == "Held for a nurse or clinician"
    assert "READER_OVERRIDE_APPROVED" not in h["audit_after"]


def test_abandon_button_frees_the_note_and_the_retake_works(r):
    a = r["abandon"]
    assert "Can't confirm: discard read" in a["button_labels"]
    assert a["verdict"].startswith("Discarded by the nurse") and "READER_NOTE_ABANDONED" in a["audit_last"]
    assert a["retake_verdict"].startswith("Not synced")


def test_backend_default_is_the_measured_path_and_debug_surface_is_opt_in(r):
    assert r["no_debug"] == {"log": "undefined", "api": "undefined"} and r["debug"]["log"] == "object"
    assert r["debug"]["backends"] == [{"device": "wasm", "dtype": "q8"}]
    assert r["optin_backends"] == [{"device": "webgpu", "dtype": "q8"}, {"device": "wasm", "dtype": "q8"}]
    assert r["debug"]["backend_note_wasm"] == ""
    assert r["debug"]["backend_note_gpu"] == "Live read uses webgpu q4f16; benchmark measured wasm q8: reads may differ."


def test_error_banners_and_image_limits(r):
    d = r["debug"]
    assert d["fail_loaded"].startswith("The AI read failed") and "could not load" not in d["fail_loaded"]
    assert d["fail_not_loaded"].startswith("The reader model could not load")
    assert "the AI read failed" in d["replay_loaded"] and "could not load" not in d["replay_loaded"]
    assert "could not load" in d["replay_not_loaded"]
    zero, nan, big, ok, neg = d["dims"]
    assert zero and nan and neg and big.startswith("The image is too large") and ok == ""


def test_photo_fingerprint_fails_closed_without_webcrypto(r):
    n = r["nohash"]
    assert n["error"].startswith("Photo fingerprint unavailable: open over https") and not n["has_form"] and n["result_hidden"]


def test_headline_cards_are_honest_and_come_from_the_json(r):
    h = json.loads((ROOT / "web/data/reader_headline.json").read_text())
    t = r["strip"]["text"]
    assert "Synced by the AI alone, no nurse" in t and "%d of %d" % (h["synced_by_ai_alone"], h["n_notes"]) in t and "by design: every AI read needs a nurse" in t
    assert "Dose taps where the AI dose was wrong" in t and "%d of %d" % (h["dose_tap_only_dose_incorrect"], h["dose_tap_only_notes"]) in t
    assert "the nurse's blind entry must catch these" in t
    assert "Refused as unreadable or unsafe" in t and "%d of %d" % (h["refused"], h["n_notes"]) in t
    assert "wrong entries without a human" not in t
    assert "B122" in r["strip"]["note"] and "another field" in r["strip"]["note"]


def test_csp_meta_is_present_and_restrictive(r):
    c = r["csp"]
    assert c and "default-src 'self'" in c and "cdn.jsdelivr.net" in c and "huggingface.co" in c
    assert "unsafe-eval" not in c.replace("wasm-unsafe-eval", "") and "script-src 'self'" in c


def test_commit_my_entry_rejudges_the_current_fields_not_the_stale_warning(r):
    """Copilot PR1 #3."""
    st = r["stale"]
    assert "Type the dose" in st["incomplete_error"] and st["form_still_there"]
    assert "READER" not in st["audit_after_incomplete"] and "confirmed 1000" not in st["audit_after_incomplete"]
    assert "confirmed 50 mg" in st["audit_after_edit"] and "confirmed 1000" not in st["audit_after_edit"]


def test_sample_photo_whose_bytes_drift_from_reader_samples_json_fails_closed(r):
    """Copilot PR1 #5."""
    d = r["sample_drift"]
    assert "does not match its recorded fingerprint" in d["error"] and not d["has_form"] and d["result_hidden"]


def test_upload_control_has_a_visible_keyboard_focus_ring(r):
    """Copilot PR1 #6: the input must precede the label so the adjacent-sibling focus rule can match."""
    f = r["focus"]
    assert f["input_before_label"] and f["outline_style"] == "solid" and f["outline_width"] == "3px"


def test_reader_dev_dependencies_are_pinned_exactly():
    """Copilot PR1 #4: the benchmark claims Transformers.js 3.8.1 exactly."""
    for sub, name, ver in (("node", "@huggingface/transformers", "3.8.1"), ("browser", "playwright-core", "1.57.0")):
        pkg = json.loads((ROOT / "eval/reader" / sub / "package.json").read_text())
        assert pkg["dependencies"][name] == ver
        lock = json.loads((ROOT / "eval/reader" / sub / "package-lock.json").read_text())
        assert lock["packages"][""]["dependencies"][name] == ver
        assert lock["packages"]["node_modules/" + name]["version"] == ver


def test_upload_is_fingerprinted_under_the_page_csp(r):
    u = r["upload"]
    assert "fingerprint" not in u["error"].lower(), u["error"]   # before the fix: "Photo fingerprint unavailable"
    assert u["csp_blocks"] == [], u["csp_blocks"]
    assert not u["has_form"]                                   # no model -> an upload is refused, never charted
