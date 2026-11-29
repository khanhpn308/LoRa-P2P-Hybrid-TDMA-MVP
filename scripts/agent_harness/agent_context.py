#!/usr/bin/env python3
"""Thin compatibility CLI wrapper -> core/agent_context.py."""
from __future__ import annotations

import pathlib
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from core.agent_context import main

if __name__ == "__main__":
    raise SystemExit(main())
