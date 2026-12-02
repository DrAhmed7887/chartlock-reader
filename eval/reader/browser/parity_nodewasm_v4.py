#!/usr/bin/env python3
"""Node-WASM reader vs the live browser reads: compares eval/reader/transcripts_florence_base_ft_q8_wasm.json with the 20 live
headless-Chrome reads in parity_v2.json and writes parity_nodewasm_v4.json (also merged into the transcript file's metadata).

    python3 eval/reader/browser/parity_nodewasm_v4.py
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
T = HERE.parent / "transcripts_florence_base_ft_q8_wasm.json"


def main() -> int:
    t = json.loads(T.read_text())
    wasm = {c["case_id"]: c["transcript"] for c in t["cases"]}
    live = json.loads((HERE / "parity_v2.json").read_text())["per_image"]
    rows = [{"id": r["id"], "browser_text": r["browser_text"], "node_wasm_text": wasm[r["id"]], "exact_match": r["browser_text"] == wasm[r["id"]]} for r in live]
    res = {"method": "eval/reader/node/read_florence_wasm.mjs (Transformers.js 3.8.1 web build + onnxruntime-web WASM, q8, 1 thread) vs live headless Chrome reads in parity_v2.json",
           "n": len(rows), "exact_matches": sum(r["exact_match"] for r in rows), "per_image": rows,
           "previous_onnxruntime_node_exact_matches": json.loads((HERE / "parity_v2.json").read_text())["summary"]["exact_matches"]}
    (HERE / "parity_nodewasm_v4.json").write_text(json.dumps(res, indent=1) + "\n")
    for c in t["cases"]:
        c.pop("seconds", None)
    t.update({"model": "onnx-community/Florence-2-base-ft", "dtype": "q8", "preproc": "shared", "task": "<OCR>", "n": len(t["cases"]),
              "backend": "onnxruntime-web WASM (Transformers.js 3.8.1 web build, single thread), the backend the browser demo uses",
              "reader_script": "eval/reader/node/read_florence_wasm.mjs"})
    t["parity_vs_live_browser"] = {"n": res["n"], "exact_matches": res["exact_matches"], "file": "browser/parity_nodewasm_v4.json"}
    T.write_text(json.dumps(t, indent=1) + "\n")
    print(res["exact_matches"], "of", res["n"])
    return 0 if res["exact_matches"] >= 19 else 1


if __name__ == "__main__":
    raise SystemExit(main())
