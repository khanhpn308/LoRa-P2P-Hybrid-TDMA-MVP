#!/usr/bin/env python3
"""Unified CLI Entrypoint for ESP32 Gateway & Sensor Node Flashing and Provisioning.

Dispatches cleanly to role-isolated provisioning workflows without invoking `idf.py build`:
  - `gateway`: Prebuilt full-flash + mTLS NVS (`nvs_tls`) provisioning via `--env-file`/`-e`,
               local `--cert-dir`, or parameterized `scp` fetch (strictly DEC-SEC-01 isolated).
  - `node`:    Prebuilt full-flash + `nvs_sec` (`K_JOIN`) provisioning with `esptool read_flash`
               protection against overwriting existing credentials/JOIN_COUNTER (DEC-SEC-06).
"""

from __future__ import annotations

import argparse
import logging
from pathlib import Path
import subprocess
import sys
from typing import Optional

try:
    from tools.provisioning import provision_gateway, provision_node
    from tools.provisioning.provision_node import EXIT_ERROR, ProvisioningError
except ImportError:
    script_dir = Path(__file__).resolve().parent
    repo_root = script_dir.parent.parent
    if str(repo_root) not in sys.path:
        sys.path.insert(0, str(repo_root))
    from tools.provisioning import provision_gateway, provision_node
    from tools.provisioning.provision_node import EXIT_ERROR, ProvisioningError


logger = logging.getLogger("flash_provision")


def build_parser() -> argparse.ArgumentParser:
    """Build unified CLI argument parser with `gateway` and `node` subcommands."""
    parser = argparse.ArgumentParser(
        prog="flash_provision.py",
        description=(
            "Unified ESP32 prebuilt full-flash and NVS credential provisioning CLI "
            "(never invokes 'idf.py build')."
        ),
    )
    subparsers = parser.add_subparsers(dest="role", required=True, metavar="{gateway,node}")

    gw_parser = subparsers.add_parser(
        "gateway",
        help="Flash prebuilt Gateway Master firmware and provision mTLS credentials into nvs_tls (supports --env-file/-e, local --cert-dir, or scp).",
        description="Gateway Master prebuilt full-flash & mTLS NVS (nvs_tls) provisioning with --env-file/-e, local --cert-dir, and scp support.",
    )
    provision_gateway.add_gateway_arguments(gw_parser)

    node_parser = subparsers.add_parser(
        "node",
        help="Flash prebuilt Sensor Node firmware and provision K_JOIN credentials into nvs_sec.",
        description="Sensor Node prebuilt full-flash & K_JOIN NVS (nvs_sec) provisioning.",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    provision_node.add_node_arguments(node_parser)

    return parser


def main(argv: Optional[list[str]] = None) -> int:
    """Parse CLI arguments and dispatch to the selected device provisioning workflow."""
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.role == "gateway":
        try:
            return provision_gateway.run_provisioning(args)
        except (ProvisioningError, ValueError, OSError, RuntimeError, subprocess.SubprocessError) as exc:
            logger.error("Gateway flash & provisioning failed: %s", exc)
            return EXIT_ERROR

    if args.role == "node":
        try:
            config = provision_node.config_from_args(args)
        except (ProvisioningError, ValueError, OSError) as exc:
            logger.error("Node flash & provisioning configuration failed: %s", exc)
            return EXIT_ERROR
        return provision_node.run_provisioning(config)

    logger.error("Unsupported provisioning role: %s", args.role)
    return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
