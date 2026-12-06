"""Unit tests for the unified ESP32 flash & provisioning CLI (`tools/provisioning/flash_provision.py`)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.provisioning.flash_provision import build_parser, main as flash_provision_main  # noqa: E402
from tools.provisioning.provision_node import EXIT_ERROR, EXIT_SUCCESS  # noqa: E402


SCRIPT_PATH = REPO_ROOT / "tools" / "provisioning" / "flash_provision.py"

_GATEWAY_SCP_ENV_KEYS = (
    "GATEWAY_SCP_HOST",
    "GATEWAY_SCP_USER",
    "GATEWAY_SCP_PORT",
    "GATEWAY_SCP_IDENTITY",
    "GATEWAY_SCP_REMOTE_DIR",
    "GATEWAY_SCP_REMOTE_CA_DIR",
    "GATEWAY_SCP_REMOTE_CLIENT_DIR",
    "GATEWAY_CERT_DIR",
)

_NODE_PROVISION_ENV_KEYS = (
    "PROVISION_BACKEND_URL",
    "PROVISION_TOKEN",
    "PROVISION_USERNAME",
    "PROVISION_PASSWORD",
    "PROVISION_NETWORK_ID",
    "PROVISION_PORT",
    "ESPPORT",
    "PROVISION_BUILD_DIR",
    "PROVISION_FIRMWARE_BIN",
    "PROVISION_ENV_FILE",
)


def _clean_env() -> dict[str, str]:
    blocked = set(_GATEWAY_SCP_ENV_KEYS) | set(_NODE_PROVISION_ENV_KEYS)
    return {k: v for k, v in os.environ.items() if k not in blocked}


def _make_prebuilt_build(root: Path, app_name: str) -> Path:
    build_dir = root / f"build_{app_name}"
    (build_dir / "bootloader").mkdir(parents=True, exist_ok=True)
    (build_dir / "partition_table").mkdir(parents=True, exist_ok=True)
    (build_dir / "bootloader" / "bootloader.bin").write_bytes(b"\xe9" * 256)
    (build_dir / "partition_table" / "partition-table.bin").write_bytes(b"\xaa\x50" * 64)
    (build_dir / app_name).write_bytes(b"\x33" * 512)
    manifest = {
        "write_flash_args": ["--flash_mode", "dio", "--flash_size", "4MB", "--flash_freq", "40m"],
        "flash_files": {
            "0x1000": "bootloader/bootloader.bin",
            "0x8000": "partition_table/partition-table.bin",
            "0x10000": app_name,
        },
        "bootloader": {"offset": "0x1000", "file": "bootloader/bootloader.bin"},
        "partition-table": {"offset": "0x8000", "file": "partition_table/partition-table.bin"},
        "app": {"offset": "0x10000", "file": app_name},
        "extra_esptool_args": {"after": "hard_reset", "before": "default_reset", "stub": True, "chip": "esp32"},
    }
    (build_dir / "flasher_args.json").write_text(json.dumps(manifest), encoding="utf-8")
    return build_dir


def _make_synthetic_pem(label: str) -> bytes:
    begin_hdr = "-----BEGIN " + label + "-----\n"
    end_hdr = "-----END " + label + "-----\n"
    return (begin_hdr + "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n" + end_hdr).encode("utf-8")


class TestUnifiedFlashProvisionCLI(unittest.TestCase):
    """Verify unified `flash_provision.py` subcommands, dry-run, fail-closed, and script execution."""

    def test_parser_supports_gateway_and_node_subcommands(self):
        parser = build_parser()
        gw_args = parser.parse_args(
            ["gateway", "--gateway-id", "gw-a", "--scp-host", "broker.internal", "--scp-remote-dir", "/srv/certs", "--dry-run"]
        )
        self.assertEqual(gw_args.role, "gateway")
        self.assertEqual(gw_args.gateway_id, "gw-a")
        self.assertTrue(gw_args.dry_run)

        node_args = parser.parse_args(
            ["node", "--mac", "001122334455", "--mock-backend", "--dry-run", "--force-reprovision"]
        )
        self.assertEqual(node_args.role, "node")
        self.assertEqual(node_args.mac, "001122334455")
        self.assertTrue(node_args.force_reprovision)
        self.assertTrue(node_args.dry_run)

    def test_node_subcommand_dry_run_with_prebuilt_build_dir(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _make_prebuilt_build(Path(tmpdir), "sensor_node.bin")
            with (
                patch.dict(os.environ, _clean_env(), clear=True),
                patch("tools.provisioning.provision_node.subprocess.run") as mock_node_run,
                patch("tools.provisioning.provision_gateway.subprocess.run") as mock_gw_run,
            ):
                rc = flash_provision_main(
                    [
                        "node",
                        "--dry-run",
                        "--mock-backend",
                        "--mac",
                        "001122334455",
                        "--build-dir",
                        str(build_dir),
                    ]
                )
            self.assertEqual(rc, EXIT_SUCCESS)
            mock_node_run.assert_not_called()
            mock_gw_run.assert_not_called()

    def test_gateway_subcommand_dry_run_scp_and_local(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_dir = _make_prebuilt_build(root, "gateway_master.bin")

            with (
                patch.dict(os.environ, _clean_env(), clear=True),
                patch("tools.provisioning.provision_gateway.subprocess.run") as mock_gw_run,
                patch("tools.provisioning.provision_node.subprocess.run") as mock_node_run,
            ):
                rc_scp = flash_provision_main(
                    [
                        "gateway",
                        "--gateway-id",
                        "gw-a",
                        "--scp-host",
                        "broker.internal",
                        "--scp-remote-dir",
                        "/srv/certs",
                        "--build-dir",
                        str(build_dir),
                        "--dry-run",
                    ]
                )
                self.assertEqual(rc_scp, EXIT_SUCCESS)

                ca_p = root / "ca.crt"
                cert_p = root / "gw-a.crt"
                key_p = root / "gw-a.key"
                ca_p.write_bytes(_make_synthetic_pem("CERTIFICATE"))
                cert_p.write_bytes(_make_synthetic_pem("CERTIFICATE"))
                key_p.write_bytes(_make_synthetic_pem("PRIVATE " + "KEY"))

                rc_local = flash_provision_main(
                    [
                        "gateway",
                        "--gateway-id",
                        "gw-a",
                        "--ca-cert",
                        str(ca_p),
                        "--client-cert",
                        str(cert_p),
                        "--client-key",
                        str(key_p),
                        "--build-dir",
                        str(build_dir),
                        "--skip-cn-check",
                        "--dry-run",
                    ]
                )
                self.assertEqual(rc_local, EXIT_SUCCESS)
            mock_gw_run.assert_not_called()
            mock_node_run.assert_not_called()

    def test_gateway_subcommand_catches_runtime_and_subprocess_errors_cleanly(self):
        with (
            patch.dict(os.environ, _clean_env(), clear=True),
            patch(
                "tools.provisioning.provision_gateway.run_provisioning",
                side_effect=RuntimeError("NVS partition too small"),
            ),
        ):
            rc_rt = flash_provision_main(["gateway", "--gateway-id", "gw-a", "--dry-run"])
        self.assertEqual(rc_rt, EXIT_ERROR)

        with (
            patch.dict(os.environ, _clean_env(), clear=True),
            patch(
                "tools.provisioning.provision_gateway.run_provisioning",
                side_effect=subprocess.TimeoutExpired(cmd=["scp"], timeout=30),
            ),
        ):
            rc_to = flash_provision_main(["gateway", "--gateway-id", "gw-a", "--dry-run"])
        self.assertEqual(rc_to, EXIT_ERROR)

    def test_fail_closed_on_missing_build_dir_and_bad_scp_host(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            missing_dir = Path(tmpdir) / "nonexistent_build"
            rc_node = flash_provision_main(
                ["node", "--dry-run", "--skip-backend", "--build-dir", str(missing_dir)]
            )
            self.assertEqual(rc_node, EXIT_ERROR)

            rc_gw = flash_provision_main(
                [
                    "gateway",
                    "--gateway-id",
                    "gw-a",
                    "--scp-host=-oProxyCommand=sh",
                    "--scp-remote-dir",
                    "/srv/certs",
                    "--dry-run",
                ]
            )
            self.assertEqual(rc_gw, EXIT_ERROR)

            rc_gw_shell = flash_provision_main(
                [
                    "gateway",
                    "--gateway-id",
                    "gw-a",
                    "--scp-host",
                    "broker.internal;id",
                    "--scp-remote-dir",
                    "/srv/certs",
                    "--dry-run",
                ]
            )
            self.assertEqual(rc_gw_shell, EXIT_ERROR)

    def test_direct_subprocess_execution(self):
        for args in (
            ["--help"],
            ["gateway", "--help"],
            ["node", "--help"],
            ["node", "--dry-run", "--skip-backend", "--mac", "001122334455"],
        ):
            proc = subprocess.run(
                [sys.executable, str(SCRIPT_PATH), *args],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
                env=_clean_env(),
            )
            self.assertEqual(proc.returncode, 0, f"Subprocess failed for {args}: {proc.stderr}\n{proc.stdout}")

    def test_executable_shebang_invocation_and_short_flags(self):
        self.assertTrue(os.access(SCRIPT_PATH, os.X_OK), f"{SCRIPT_PATH} must have executable permission (+x)")

        proc_help = subprocess.run(
            [str(SCRIPT_PATH), "node", "--help"],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
            env=_clean_env(),
        )
        self.assertEqual(proc_help.returncode, 0, proc_help.stderr)
        for flag in ("-p", "-b", "-u", "-n", "-e", "--password-stdin", "--allow-insecure-http"):
            self.assertIn(flag, proc_help.stdout)
        self.assertNotIn("--password ", proc_help.stdout)

        parser = build_parser()
        parsed = parser.parse_args(
            [
                "node",
                "-p",
                "/dev/ttyUSB0",
                "-b",
                "firmware/sensor_node/build",
                "-u",
                "admin_user",
                "-n",
                "2",
                "-e",
                ".env.provision",
                "--dry-run",
            ]
        )
        self.assertEqual(parsed.port, "/dev/ttyUSB0")
        self.assertEqual(parsed.build_dir, Path("firmware/sensor_node/build"))
        self.assertEqual(parsed.username, "admin_user")
        self.assertEqual(parsed.network_id, 2)
        self.assertEqual(parsed.env_file, Path(".env.provision"))

    def test_node_dry_run_with_env_file_and_direct_executable_no_secret_leak(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_dir = _make_prebuilt_build(root, "sensor_node.bin")
            env_file = root / ".env.provision"
            env_file.write_text(
                "\n".join(
                    [
                        "PROVISION_BACKEND_URL=https://backend.example.invalid",
                        "PROVISION_USERNAME=admin_user",
                        "PROVISION_PASSWORD=REPLACE_SUBPROC_SECRET_PASS",
                        "PROVISION_NETWORK_ID=3",
                        f"PROVISION_BUILD_DIR={build_dir}",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            os.chmod(env_file, 0o600)

            # In-process test ensuring subprocess.run (idf.py/esptool) is never called
            with (
                patch.dict(os.environ, _clean_env(), clear=True),
                patch("tools.provisioning.provision_node.subprocess.run") as mock_node_run,
            ):
                rc = flash_provision_main(
                    ["node", "-e", str(env_file), "--dry-run", "--mock-backend", "--mac", "001122334455"]
                )
            self.assertEqual(rc, EXIT_SUCCESS)
            mock_node_run.assert_not_called()

            # Direct executable subprocess test confirming zero secret disclosure
            proc = subprocess.run(
                [
                    str(SCRIPT_PATH),
                    "node",
                    "-e",
                    str(env_file),
                    "--dry-run",
                    "--mock-backend",
                    "--mac",
                    "001122334455",
                ],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
                env=_clean_env(),
            )
            self.assertEqual(proc.returncode, 0, f"stderr={proc.stderr}\nstdout={proc.stdout}")
            combined = proc.stdout + proc.stderr
            self.assertNotIn("REPLACE_SUBPROC_SECRET_PASS", combined)
            self.assertNotIn("idf.py", combined)

    def test_node_invalid_env_file_fails_closed_cleanly(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            bad_env = root / "bad.env"
            bad_env.write_text("UNALLOWED_KEY=123\n", encoding="utf-8")

            real_env = root / "real.env"
            real_env.write_text("PROVISION_USERNAME=admin\n", encoding="utf-8")
            sym_env = root / "sym.env"
            sym_env.symlink_to(real_env)

            with patch.dict(os.environ, _clean_env(), clear=True):
                self.assertEqual(
                    flash_provision_main(["node", "-e", str(bad_env), "--dry-run", "--mock-backend"]),
                    EXIT_ERROR,
                )
                self.assertEqual(
                    flash_provision_main(["node", "-e", str(sym_env), "--dry-run", "--mock-backend"]),
                    EXIT_ERROR,
                )


if __name__ == "__main__":
    unittest.main()
