#!/usr/bin/env python3
"""Render every benchmark case's note_text as a one-line handwritten-style PNG. Deterministic (seed 42).

    uv venv --python 3.12 .venv-reader && uv pip install --python .venv-reader pillow numpy
    .venv-reader/bin/python eval/reader/render_notes.py --seed 42

Outputs eval/reader/images/<case_id>.png (gitignored, reproducible) and eval/reader/manifest.json (committed).
Fonts: OFL handwriting TTFs in eval/reader/fonts/ (google/fonts). The ground truth text is the benchmark note_text.
"""
from __future__ import annotations

import argparse
import json
import math
import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
FONTS = {"Caveat": "Caveat.ttf", "Kalam": "Kalam-Regular.ttf", "IndieFlower": "IndieFlower-Regular.ttf",
         "ShadowsIntoLight": "ShadowsIntoLight.ttf", "ReenieBeanie": "ReenieBeanie.ttf"}
INKS = [(20, 24, 70), (10, 10, 10), (30, 40, 110), (40, 20, 20), (15, 60, 60)]
H = 128
MIN_W, MAX_W = 384, 1024


def render(text: str, font_name: str, rng: random.Random, nrng: np.random.Generator):
    size = rng.randint(54, 66)
    ink = rng.choice(INKS)
    rot = round(rng.uniform(-2.5, 2.5), 2)
    wob_amp = round(rng.uniform(1.0, 4.0), 2)
    wob_freq = round(rng.uniform(0.15, 0.45), 3)
    wob_phase = round(rng.uniform(0, 2 * math.pi), 3)
    paper = tuple(int(v) for v in (rng.randint(238, 252), rng.randint(236, 250), rng.randint(220, 240)))
    noise_sd = round(rng.uniform(2.0, 6.0), 2)
    path = str(HERE / "fonts" / FONTS[font_name])
    font = ImageFont.truetype(path, size)
    while font.getlength(text) > MAX_W - 48 and size > 20:
        size -= 2
        font = ImageFont.truetype(path, size)
    tw = int(font.getlength(text))
    W = max(MIN_W, min(MAX_W, tw + 48))
    layer = Image.new("RGBA", (W + 80, H + 80), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    x, base = 64.0, 40 + H * 0.62
    for i, ch in enumerate(text):
        y = base + wob_amp * math.sin(wob_freq * i * 3 + wob_phase) + rng.uniform(-0.6, 0.6)
        d.text((x, y), ch, font=font, fill=ink + (255,), anchor="ls")
        x += font.getlength(ch) * rng.uniform(0.97, 1.03)
    layer = layer.rotate(rot, resample=Image.BICUBIC, center=(layer.width / 2, layer.height / 2))
    layer = layer.crop((40, 40, 40 + W, 40 + H))
    bg = Image.new("RGB", (W, H), paper)
    bg.paste(layer, (0, 0), layer)
    arr = np.asarray(bg).astype(np.float32)
    arr += nrng.normal(0, noise_sd, arr.shape[:2])[..., None]
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    params = {"size": size, "ink": list(ink), "rotation_deg": rot, "wobble_amp": wob_amp, "wobble_freq": wob_freq,
              "wobble_phase": wob_phase, "paper": list(paper), "noise_sd": noise_sd, "width": W, "height": H}
    return img, params


def cases(seed: int):
    sys.path.insert(0, str(ROOT / "eval"))
    sys.path.insert(0, str(ROOT / "src"))
    import run_benchmark as rb
    from downtime_guard.mimic_loader import load_stays
    return rb.Generator(load_stays(None), seed).build()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out", default=str(HERE / "images"))
    ap.add_argument("--manifest", default=str(HERE / "manifest.json"))
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    names = sorted(FONTS)
    man = []
    for i, c in enumerate(cases(a.seed)):
        rng = random.Random("%d:%s" % (a.seed, c.case_id))
        nrng = np.random.default_rng(a.seed * 1000 + i)
        font = names[i % len(names)] if False else rng.choice(names)
        img, params = render(c.note_text, font, rng, nrng)
        img.save(out / (c.case_id + ".png"), optimize=False)
        man.append({"case_id": c.case_id, "stratum": c.stratum, "subtype": c.subtype, "font": font, "seed": a.seed,
                    "params": params, "image": "images/%s.png" % c.case_id, "ground_truth": c.note_text})
    Path(a.manifest).write_text(json.dumps({"seed": a.seed, "n": len(man), "cases": man}, indent=1, sort_keys=True) + "\n")
    print("rendered %d images" % len(man))
    return 0


if __name__ == "__main__":
    sys.exit(main())
