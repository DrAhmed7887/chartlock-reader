#!/usr/bin/env python3
"""The 20 fixed parity images: the 8 bundled web samples + 12 more chosen with random.Random(42) from the other manifest cases."""
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
web = [s["case_id"] for s in json.loads((ROOT / "web/data/reader_samples.json").read_text())["samples"]]
rest = sorted(c["case_id"] for c in json.loads((ROOT / "eval/reader/manifest.json").read_text())["cases"] if c["case_id"] not in web)
print(json.dumps(web + random.Random(42).sample(rest, 12)))
