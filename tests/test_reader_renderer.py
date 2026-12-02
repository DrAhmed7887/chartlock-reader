"""Offline determinism check for the spike renderer (skipped when pillow/numpy are not installed)."""
import hashlib
import random
import sys
from pathlib import Path

import pytest

pytest.importorskip("PIL")
pytest.importorskip("numpy")
import numpy as np  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "eval" / "reader"))
import render_notes as rn  # noqa: E402


def _digest(seed):
    rng, nrng = random.Random("%d:T001" % seed), np.random.default_rng(seed)
    img, params = rn.render("morphine 4mg iv 22:39", "Kalam", rng, nrng)
    return hashlib.sha256(img.tobytes()).hexdigest(), params


def test_renderer_is_deterministic():
    assert _digest(42) == _digest(42)
    assert _digest(42)[0] != _digest(43)[0]
