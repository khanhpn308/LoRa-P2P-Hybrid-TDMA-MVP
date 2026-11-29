#!/usr/bin/env python3
"""Thin compatibility CLI wrapper -> experiments/overhead.py."""
from __future__ import annotations

import pathlib
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from experiments.overhead import main

if __name__ == "__main__":
    raise SystemExit(main())
