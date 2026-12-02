"""The shared preprocessing module (used by the Node reader and the browser reader) is pure and deterministic."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node") or "/opt/homebrew/bin/node"
JS = r"""
const M = await import(process.argv[1]);
function img(w, h, f) { const a = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) { const v = f(i % w, Math.floor(i / w)); a[4*i]=v[0]; a[4*i+1]=v[1]; a[4*i+2]=v[2]; a[4*i+3]=v[3] ?? 255; } return a; }
const small = img(600, 128, (x, y) => (x > 100 && x < 140 && y > 20 && y < 100) ? [20, 20, 90] : [245, 243, 228]);
const wide = img(900, 128, (x, y) => (x % 50 < 5) ? [0, 0, 0] : [250, 250, 250]);
const a = M.preprocessRGBA(small, 600, 128), b = M.preprocessRGBA(small, 600, 128), c = M.preprocessRGBA(wide, 900, 128);
const row = (o, y) => Array.from(o.slice(3 * (y * 768), 3 * (y * 768) + 3));
console.log(JSON.stringify({ len: a.length, same: Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0, top: row(a, 0), mid_has_ink: Math.min(...Array.from(a.slice(3 * (384 * 768), 3 * (385 * 768)))) < 100,
  grey: Array.from(a).every((v, i) => i % 3 === 0 || v === a[i - (i % 3)]), wide_len: c.length, flat: Array.from(M.preprocessRGBA(img(10, 10, () => [7, 7, 7]), 10, 10)).every(v => v === 255 || v === 0) }));
"""


@pytest.mark.skipif(not Path(NODE).exists(), reason="node not installed")
def test_preprocess_is_deterministic_padded_and_grey():
    p = subprocess.run([NODE, "--input-type=module", "-e", JS, (ROOT / "web" / "reader_preproc.mjs").as_uri()], capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
    o = json.loads(p.stdout)
    assert o["len"] == 768 * 768 * 3 and o["wide_len"] == 768 * 768 * 3 and o["same"] and o["grey"]
    assert o["top"] == [255, 255, 255] and o["mid_has_ink"]
