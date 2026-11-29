#!/usr/bin/env python3
"""Thin compatibility CLI wrapper -> observability/observability.py."""
from __future__ import annotations

import pathlib
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from observability.observability import main

if __name__ == "__main__":
    raise SystemExit(main())
