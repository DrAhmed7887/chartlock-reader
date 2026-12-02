"""RD5 blind dose entry: the box starts empty, a mismatch is warned about, and the audit records both values."""
from __future__ import annotations

import json
import shutil
import subprocess
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node") or "/opt/homebrew/bin/node"
pytestmark = pytest.mark.skipif(not Path(NODE).exists(), reason="node not installed")

JS = r"""
const BE = require(process.argv[1]), E = require(process.argv[2]);
const d = JSON.parse(require('fs').readFileSync(process.argv[3], 'utf8'));
const s = d.samples.find(x => x.case_id === 'B117');
const read = { dose: 100, unit: 'mg' };
const out = { empty: BE.emptyEntry(), incomplete: BE.judge(read, BE.emptyEntry()).state,
  no_unit: BE.judge(read, { dose: '100', unit: '' }).state, zero: BE.judge(read, { dose: '0', unit: 'mg' }).state,
  match: BE.judge(read, { dose: '100', unit: 'mg' }).state, same_value_other_unit: BE.judge(read, { dose: '100', unit: 'mcg' }).state,
  mismatch: BE.judge(read, { dose: '400', unit: 'mg' }) };
function run(typed) {
  const e = new E.ReconciliationEngine(() => '2026-01-01T00:00:00', { reader_rules: d.rules, rd2_variant: 'strict' });
  e.trigger_outage(s.stay_id, s.t_down, s.t_up);
  const r = e.process_paper_note({ note_id: 'N', stay_id: s.stay_id, raw_text: s.saved_florence_read, entered_by: 'rn', source: 'reader',
    image_sha256: s.image_sha256, readers: [{ name: 'f', text: s.saved_florence_read }] }, s.pre_outage_doses, s.reference_date);
  const status0 = r.status, ex = r.extracted;
  const v = BE.judge({ dose: ex.dose_value, unit: ex.dose_unit }, typed);
  const c = e.confirm_dose(r.action_id, 'rn_demo', v.dose, v.unit);
  const last = e.audit_log[e.audit_log.length - 1];
  return { status0, verdict: v.state, status: c.status, detail: JSON.parse(last.reason.split(' | dose_confirm=')[1]), chain: e.verify_audit_chain()[0] };
}
out.tenfold_fix = run({ dose: '1000', unit: 'mg' });
out.as_read = run({ dose: '100', unit: 'mg' });
process.stdout.write(JSON.stringify(out));
"""


def test_blind_entry_logic_and_audit_records_both_values():
    p = subprocess.run([NODE, "-e", JS, str(ROOT / "web" / "blind_entry.js"), str(ROOT / "web" / "engine.js"),
                        str(ROOT / "web" / "data" / "reader_samples.json")], capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
    o = json.loads(p.stdout)
    assert o["empty"] == {"dose": "", "unit": ""}
    assert o["incomplete"] == "incomplete" and o["no_unit"] == "incomplete" and o["zero"] == "invalid"
    assert o["match"] == "match" and o["same_value_other_unit"] == "mismatch"
    assert o["mismatch"]["message"] == "Your entry (400 mg) differs from the AI read (100 mg). Check the photo again."
    t = o["tenfold_fix"]
    assert t["status0"] == "PENDING_DOSE_CONFIRM" and t["verdict"] == "mismatch" and t["status"] == "DOSE_CONFIRMED_SYNCED"
    assert t["detail"]["read"] == {"dose": "100", "unit": "mg"} and t["detail"]["confirmed"] == {"dose": "1000", "unit": "mg"}
    assert t["detail"]["corrected"] is True and t["chain"] is True
    a = o["as_read"]
    assert a["verdict"] == "match" and a["detail"]["corrected"] is False and a["detail"]["read"] == a["detail"]["confirmed"]


def test_python_confirm_dose_records_read_and_nurse_values():
    from downtime_guard import reader_rules as RR
    from downtime_guard.models import PaperMARNote
    from downtime_guard.shard3_actions import ReconciliationEngine
    e = ReconciliationEngine(reader_rules=RR.DEMO_RULES)
    e.trigger_outage("S1", "2150-03-11T14:10:00", "2150-03-11T18:00:00")
    r = e.process_paper_note(PaperMARNote("N1", "S1", "morphine 4 mg iv 15:00", "rn", "t", source="reader", image_sha256="b" * 64,
                                          readers=[{"name": "f", "text": "morphine 4 mg iv 15:00"}]), [], "2150-03-11")
    assert r.status == "PENDING_DOSE_CONFIRM"
    e.confirm_dose(r.action_id, "rn", 2, "mg")
    detail = json.loads(e.audit_log[-1].reason.split(" | dose_confirm=")[1])
    assert detail["read"]["dose"] == "4" and detail["confirmed"]["dose"] == "2" and detail["corrected"] is True


CHROME_GLOBS = list((Path.home() / "Library/Caches/ms-playwright").glob("chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/*"))
DOM = ROOT / "eval" / "reader" / "browser" / "dom_blind_entry_test.mjs"


@pytest.mark.skipif(not CHROME_GLOBS or not (ROOT / "eval/reader/browser/node_modules/playwright-core").exists(),
                    reason="no local Chrome for Testing / playwright-core (CI skips the DOM check)")
def test_dom_blind_entry_in_headless_chrome():
    class Quiet(SimpleHTTPRequestHandler):
        def log_message(self, *a):  # noqa: D401
            pass
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT / "web")))
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        p = subprocess.run([NODE, str(DOM), "http://127.0.0.1:%d/index.html" % srv.server_address[1]],
                           capture_output=True, text=True, timeout=240, cwd=str(DOM.parent))
    finally:
        srv.shutdown()
        srv.server_close()
    assert p.returncode == 0, p.stdout + p.stderr
    r = json.loads(p.stdout.strip().splitlines()[-1])
    assert r["initial_dose_value"] == "" and r["initial_unit_value"] == ""
    assert r["blind_note"].startswith("The AI dose is hidden.") and r["nurse_default"] == ""
    assert r["mismatch_text"] == "Your entry (1000 mg) differs from the AI read (100 mg). Check the photo again."
    assert r["still_pending_after_mismatch"] is True and r["recheck_keeps_pending"] is True
    assert r["audit_after_commit"].count("100 mg") >= 1 and "1000 mg" in r["audit_after_commit"]
    assert r["match_status"] == "Dose confirmed by the nurse and synced"
