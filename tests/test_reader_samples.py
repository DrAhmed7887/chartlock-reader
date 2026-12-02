"""Bundled reader samples: committed JSON is current, and the JS engine reproduces the Python reference verdicts."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node") or "/opt/homebrew/bin/node"
JS = r"""
const E = require(process.argv[1]);
const d = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
const out = {};
for (const s of d.samples) for (const v of ['strict', 'pre_outage_ok']) {
  const e = new E.ReconciliationEngine(() => '2026-01-01T00:00:00', { reader_rules: d.rules, rd2_variant: v });
  e.trigger_outage(s.stay_id, s.t_down, s.t_up);
  const r = e.process_paper_note({ note_id: 'N', stay_id: s.stay_id, raw_text: s.saved_florence_read, entered_by: 'rn', source: 'reader',
    image_sha256: s.image_sha256, readers: [{ name: 'f', text: s.saved_florence_read }] }, s.pre_outage_doses, s.reference_date);
  out[s.case_id + ':' + v] = { status: r.status, rules: (r.reader.rules_fired || []).map(f => f.rule) };
}
console.log(JSON.stringify(out));
"""


def test_samples_json_is_current_and_images_exist():
    p = ROOT / "web" / "data" / "reader_samples.json"
    before = p.read_text()
    subprocess.run(["python3", str(ROOT / "scripts" / "export_reader_samples.py")], check=True, capture_output=True)
    assert p.read_text() == before
    for s in json.loads(before)["samples"]:
        assert (ROOT / "web" / s["image"]).exists()


@pytest.mark.skipif(not Path(NODE).exists(), reason="node not installed")
def test_js_engine_matches_python_reference_on_samples():
    d = json.loads((ROOT / "web" / "data" / "reader_samples.json").read_text())
    p = subprocess.run([NODE, "-e", JS, str(ROOT / "web" / "engine.js"), str(ROOT / "web" / "data" / "reader_samples.json")],
                       capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
    got = json.loads(p.stdout)
    for s in d["samples"]:
        for v, ref in s["python_reference"].items():
            assert got["%s:%s" % (s["case_id"], v)] == {"status": ref["status"], "rules": ref["rules_fired"]}
