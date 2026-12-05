"""Unit tests for Gateway mTLS NVS provisioning tool (tools/provisioning/provision_gateway.py)."""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.provisioning.nvs_generator import (  # noqa: E402
    DEFAULT_PARTITION_SIZE,
    NVSV2PartitionWriter,
    PAGE_SIZE,
    PAGE_STATE_ACTIVE,
    PAGE_STATE_FULL,
    find_esp_idf_nvs_gen_tool,
    generate_gateway_tls_csv,
    synthesize_gateway_tls_partition,
    validate_gateway_id,
    validate_pem_bytes,
)
from tools.provisioning.provision_gateway import (  # noqa: E402
    EXIT_ERROR,
    EXIT_SUCCESS,
    ProvisioningError,
    build_parser,
    extract_cert_common_name,
    fetch_gateway_certs_via_scp,
    main as provision_gateway_main,
    validate_scp_cert_dir,
    validate_scp_host,
    validate_scp_identity,
    validate_scp_port,
    validate_scp_remote_dir,
    validate_scp_user,
    verify_cert_and_key_pair,
    verify_cert_signed_by_ca,
)


def make_synthetic_pem(label: str, body_chars: int = 1200) -> bytes:
    """Create a deterministic synthetic PEM fixture without triggering secret regexes."""
    begin_hdr = "-----BEGIN " + label + "-----\n"
    end_hdr = "-----END " + label + "-----\n"
    chunk = ("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5YWJjZGVm\n") * ((body_chars // 56) + 1)
    body = chunk[:body_chars]
    if not body.endswith("\n"):
        body += "\n"
    return (begin_hdr + body + end_hdr).encode("utf-8")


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


def _clean_scp_env(overrides: dict[str, str] | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in _GATEWAY_SCP_ENV_KEYS}
    if overrides:
        env.update(overrides)
    return env


class TestGatewayProvisioningValidation(unittest.TestCase):
    def test_validate_gateway_id(self):
        self.assertEqual(validate_gateway_id("gw-a"), "gw-a")
        self.assertEqual(validate_gateway_id(" gw_01 "), "gw_01")
        for bad in ("", "-bad", "gw a", "gw/a", "a" * 32):
            with self.assertRaises(ValueError):
                validate_gateway_id(bad)

    def test_validate_pem_bytes(self):
        cert_pem = make_synthetic_pem("CERTIFICATE", 256)
        key_pem = make_synthetic_pem("PRIVATE " + "KEY", 256)

        self.assertTrue(validate_pem_bytes(cert_pem, "ca_cert", is_private_key=False).endswith(b"\n"))
        self.assertTrue(validate_pem_bytes(key_pem, "client_key", is_private_key=True).endswith(b"\n"))

        with self.assertRaises(ValueError):
            validate_pem_bytes(b"", "ca_cert", is_private_key=False)
        with self.assertRaises(ValueError):
            validate_pem_bytes(cert_pem, "client_key", is_private_key=True)
        with self.assertRaises(ValueError):
            validate_pem_bytes(key_pem, "client_cert", is_private_key=False)
        with self.assertRaises(ValueError):
            validate_pem_bytes(make_synthetic_pem("CERTIFICATE", 4200), "ca_cert", is_private_key=False)


class TestGatewayMultipageNVSSynthesis(unittest.TestCase):
    def test_multipage_nvs_layout_and_spare_page(self):
        ca_pem = make_synthetic_pem("CERTIFICATE", 1300)
        cert_pem = make_synthetic_pem("CERTIFICATE", 1350)
        key_pem = make_synthetic_pem("PRIVATE " + "KEY", 1750)

        image = synthesize_gateway_tls_partition(
            gateway_id="gw-a",
            ca_cert_pem=ca_pem,
            client_cert_pem=cert_pem,
            client_key_pem=key_pem,
            partition_size=DEFAULT_PARTITION_SIZE,
        )

        self.assertEqual(len(image), DEFAULT_PARTITION_SIZE)
        # Page 0 is FULL and Page 1 is ACTIVE (multipage spill > 4032 bytes)
        page0_state, page0_seq = struct.unpack_from("<II", image, 0)
        page1_state, page1_seq = struct.unpack_from("<II", image, PAGE_SIZE)
        self.assertEqual(page0_state, PAGE_STATE_FULL)
        self.assertEqual(page0_seq, 0)
        self.assertEqual(page1_state, PAGE_STATE_ACTIVE)
        self.assertEqual(page1_seq, 1)

        # Last page must remain empty/erased (0xFF) for NVS wear-leveling
        last_page = image[-PAGE_SIZE:]
        self.assertEqual(last_page, b"\xff" * PAGE_SIZE)

    def test_partition_too_small_fails_closed(self):
        ca_pem = make_synthetic_pem("CERTIFICATE", 3000)
        cert_pem = make_synthetic_pem("CERTIFICATE", 3000)
        key_pem = make_synthetic_pem("PRIVATE " + "KEY", 3000)
        writer = NVSV2PartitionWriter(partition_size=3 * PAGE_SIZE)
        with self.assertRaises(RuntimeError):
            writer.synthesize_gateway_tls_partition("gw-a", ca_pem, cert_pem, key_pem)

    def test_byte_parity_with_espressif_nvs_partition_gen_if_installed(self):
        tool_cmd = find_esp_idf_nvs_gen_tool()
        if not tool_cmd:
            self.skipTest("esp_idf_nvs_partition_gen not installed in this environment")

        ca_pem = make_synthetic_pem("CERTIFICATE", 1300)
        cert_pem = make_synthetic_pem("CERTIFICATE", 1350)
        key_pem = make_synthetic_pem("PRIVATE " + "KEY", 1750)

        builtin_img = synthesize_gateway_tls_partition(
            gateway_id="gw-a",
            ca_cert_pem=ca_pem,
            client_cert_pem=cert_pem,
            client_key_pem=key_pem,
            partition_size=DEFAULT_PARTITION_SIZE,
            use_external_tool=False,
        )
        idf_img = synthesize_gateway_tls_partition(
            gateway_id="gw-a",
            ca_cert_pem=ca_pem,
            client_cert_pem=cert_pem,
            client_key_pem=key_pem,
            partition_size=DEFAULT_PARTITION_SIZE,
            use_external_tool=True,
            nvs_tool_path=tool_cmd,
        )
        self.assertEqual(builtin_img, idf_img)

    def test_generate_gateway_tls_csv(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            ca_p = tmp / "ca.crt"
            cert_p = tmp / "gw-a.crt"
            key_p = tmp / "gw-a.key"
            ca_p.write_bytes(make_synthetic_pem("CERTIFICATE", 200))
            cert_p.write_bytes(make_synthetic_pem("CERTIFICATE", 200))
            key_p.write_bytes(make_synthetic_pem("PRIVATE " + "KEY", 200))
            csv_txt = generate_gateway_tls_csv("gw-a", ca_p, cert_p, key_p)
            self.assertIn("nvs_tls,namespace,,", csv_txt)
            self.assertIn("ca_cert,data,hex2bin,", csv_txt)
            self.assertIn("client_cert,data,hex2bin,", csv_txt)
            self.assertIn("client_key,data,hex2bin,", csv_txt)


class TestProvisionGatewayCLI(unittest.TestCase):
    def test_parser_defaults(self):
        parser = build_parser()
        args = parser.parse_args(
            ["--ca-cert", "ca.crt", "--client-cert", "gw-a.crt", "--client-key", "gw-a.key", "--dry-run"]
        )
        self.assertEqual(args.gateway_id, "gw-a")
        self.assertEqual(args.nvs_offset, 0x9000)
        self.assertEqual(args.partition_size, DEFAULT_PARTITION_SIZE)
        self.assertTrue(args.dry_run)

    def test_dry_run_synthetic_and_output_bin_permissions(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            ca_p = tmp / "ca.crt"
            cert_p = tmp / "gw-a.crt"
            key_p = tmp / "gw-a.key"
            out_bin = tmp / "out" / "nvs_tls_gw-a.bin"
            ca_p.write_bytes(make_synthetic_pem("CERTIFICATE", 1200))
            cert_p.write_bytes(make_synthetic_pem("CERTIFICATE", 1200))
            key_p.write_bytes(make_synthetic_pem("PRIVATE " + "KEY", 1600))

            with self.assertLogs("provision_gateway", level=logging.INFO) as logs:
                rc = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--ca-cert",
                        str(ca_p),
                        "--client-cert",
                        str(cert_p),
                        "--client-key",
                        str(key_p),
                        "--output-bin",
                        str(out_bin),
                        "--skip-cn-check",
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc, EXIT_SUCCESS)
            self.assertTrue(out_bin.is_file())
            self.assertEqual(out_bin.stat().st_size, DEFAULT_PARTITION_SIZE)
            mode = stat.S_IMODE(out_bin.stat().st_mode)
            self.assertEqual(mode, 0o600)

            joined_logs = "\n".join(logs.output)
            self.assertNotIn("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVow", joined_logs)
            self.assertIn("[REDACTED]", joined_logs)

    @unittest.skipUnless(shutil.which("openssl"), "openssl binary required for X.509 CN validation test")
    def test_openssl_cn_match_and_mismatch_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            ca_key = tmp / "ca.key"
            ca_crt = tmp / "ca.crt"
            gw_key = tmp / "gw-a.key"
            gw_csr = tmp / "gw-a.csr"
            gw_crt = tmp / "gw-a.crt"
            other_key = tmp / "other.key"

            subprocess.run(
                [
                    "openssl",
                    "req",
                    "-x509",
                    "-newkey",
                    "rsa:2048",
                    "-nodes",
                    "-days",
                    "1",
                    "-subj",
                    "/CN=test-ca",
                    "-keyout",
                    str(ca_key),
                    "-out",
                    str(ca_crt),
                ],
                check=True,
                capture_output=True,
            )
            subprocess.run(
                [
                    "openssl",
                    "req",
                    "-new",
                    "-newkey",
                    "rsa:2048",
                    "-nodes",
                    "-subj",
                    "/CN=gw-a",
                    "-keyout",
                    str(gw_key),
                    "-out",
                    str(gw_csr),
                ],
                check=True,
                capture_output=True,
            )
            subprocess.run(
                [
                    "openssl",
                    "x509",
                    "-req",
                    "-in",
                    str(gw_csr),
                    "-days",
                    "1",
                    "-CA",
                    str(ca_crt),
                    "-CAkey",
                    str(ca_key),
                    "-CAcreateserial",
                    "-out",
                    str(gw_crt),
                ],
                check=True,
                capture_output=True,
            )
            subprocess.run(
                ["openssl", "genrsa", "-out", str(other_key), "2048"],
                check=True,
                capture_output=True,
            )

            # Matching CN=gw-a succeeds
            rc_ok = provision_gateway_main(
                [
                    "--gateway-id",
                    "gw-a",
                    "--ca-cert",
                    str(ca_crt),
                    "--client-cert",
                    str(gw_crt),
                    "--client-key",
                    str(gw_key),
                    "--dry-run",
                ]
            )
            self.assertEqual(rc_ok, EXIT_SUCCESS)

            # Mismatched gateway-id (gw-b vs CN=gw-a) fails closed
            rc_cn_mismatch = provision_gateway_main(
                [
                    "--gateway-id",
                    "gw-b",
                    "--ca-cert",
                    str(ca_crt),
                    "--client-cert",
                    str(gw_crt),
                    "--client-key",
                    str(gw_key),
                    "--dry-run",
                ]
            )
            self.assertEqual(rc_cn_mismatch, EXIT_ERROR)

            # Mismatched private key fails closed
            rc_key_mismatch = provision_gateway_main(
                [
                    "--gateway-id",
                    "gw-a",
                    "--ca-cert",
                    str(ca_crt),
                    "--client-cert",
                    str(gw_crt),
                    "--client-key",
                    str(other_key),
                    "--dry-run",
                ]
            )
            self.assertEqual(rc_key_mismatch, EXIT_ERROR)


def _create_gateway_build_dir(root: Path) -> Path:
    build_dir = root / "build"
    (build_dir / "bootloader").mkdir(parents=True, exist_ok=True)
    (build_dir / "partition_table").mkdir(parents=True, exist_ok=True)
    (build_dir / "bootloader" / "bootloader.bin").write_bytes(b"\xe9" * 512)
    (build_dir / "partition_table" / "partition-table.bin").write_bytes(b"\xaa\x50" * 128)
    (build_dir / "gateway_master.bin").write_bytes(b"\x44" * 1024)
    manifest = {
        "write_flash_args": ["--flash_mode", "dio", "--flash_size", "4MB", "--flash_freq", "40m"],
        "flash_files": {
            "0x1000": "bootloader/bootloader.bin",
            "0x8000": "partition_table/partition-table.bin",
            "0x10000": "gateway_master.bin",
        },
        "bootloader": {"offset": "0x1000", "file": "bootloader/bootloader.bin"},
        "partition-table": {"offset": "0x8000", "file": "partition_table/partition-table.bin"},
        "app": {"offset": "0x10000", "file": "gateway_master.bin"},
        "extra_esptool_args": {"after": "hard_reset", "before": "default_reset", "stub": True, "chip": "esp32"},
    }
    (build_dir / "flasher_args.json").write_text(json.dumps(manifest), encoding="utf-8")
    return build_dir


class TestGatewayDECSec01AndSCPFullFlash(unittest.TestCase):
    """Test DEC-SEC-01 isolation, parameterized SCP validation/fetching, and full-flash."""

    def test_dec_sec_01_gateway_module_has_zero_k_join_or_nvs_sec_references(self):
        gw_src = (REPO_ROOT / "tools" / "provisioning" / "provision_gateway.py").read_text(encoding="utf-8").lower()
        for forbidden in ("k_join", "nvs_sec", "k_beacon"):
            self.assertNotIn(forbidden, gw_src, f"DEC-SEC-01 violation: '{forbidden}' found in provision_gateway.py")

    def test_scp_validators_accept_valid_and_reject_injection(self):
        self.assertEqual(validate_scp_host("broker.internal"), "broker.internal")
        self.assertEqual(validate_scp_host("192.0.2.10"), "192.0.2.10")
        self.assertEqual(validate_scp_host("2001:db8::1"), "2001:db8::1")
        self.assertEqual(validate_scp_host("[2001:db8::1]"), "2001:db8::1")
        for bad_host in ("", "-oProxyCommand=sh", "host;id", "host|cat", "host name", "user@host", "a/b", "host:22"):
            with self.assertRaises(ProvisioningError):
                validate_scp_host(bad_host)

        self.assertEqual(validate_scp_user("ops_user-1"), "ops_user-1")
        for bad_user in ("", "-root", "user;id", "user name", "a/b"):
            with self.assertRaises(ProvisioningError):
                validate_scp_user(bad_user)

        self.assertEqual(validate_scp_port(22), 22)
        self.assertEqual(validate_scp_port(2222), 2222)
        for bad_port in (0, -1, 65536, True):
            with self.assertRaises(ProvisioningError):
                validate_scp_port(bad_port)  # type: ignore[arg-type]

        self.assertEqual(validate_scp_remote_dir("/srv/mosquitto/certs"), "/srv/mosquitto/certs")
        self.assertEqual(validate_scp_remote_dir("deploy/certs"), "deploy/certs")
        for bad_dir in ("", "-rf", "/etc/../shadow", "/tmp;id", "/tmp:bad", "/tmp dir", "$(id)"):
            with self.assertRaises(ProvisioningError):
                validate_scp_remote_dir(bad_dir)

        with tempfile.TemporaryDirectory() as tmpdir:
            key_file = Path(tmpdir) / "id_ed25519"
            key_file.write_text("placeholder", encoding="utf-8")
            self.assertEqual(validate_scp_identity(key_file), key_file.resolve())
            with self.assertRaises(ProvisioningError):
                validate_scp_identity(Path(tmpdir) / "missing_key")
            with self.assertRaises(ProvisioningError):
                validate_scp_identity(Path("-oProxyCommand=sh"))
            with self.assertRaises(ProvisioningError):
                validate_scp_identity(Path("../id_ed25519"))

    def test_fetch_gateway_certs_via_scp_enforces_explicit_files_and_permissions(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            dest_dir = root / "fetched"
            identity = root / "ssh_id"
            identity.write_text("placeholder", encoding="utf-8")
            ca_pem = make_synthetic_pem("CERTIFICATE", 300)
            cert_pem = make_synthetic_pem("CERTIFICATE", 300)
            key_pem = make_synthetic_pem("PRIVATE " + "KEY", 300)
            scp_calls: list[list[str]] = []

            def fake_scp(cmd, **kwargs):
                self.assertFalse(kwargs.get("shell", False))
                scp_calls.append(cmd)
                dest = Path(cmd[-1])
                if dest.name == "ca.crt":
                    dest.write_bytes(ca_pem)
                elif dest.name == "gw-a.crt":
                    dest.write_bytes(cert_pem)
                elif dest.name == "gw-a.key":
                    dest.write_bytes(key_pem)
                return MagicMock(returncode=0, stdout="", stderr="")

            with (
                patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                patch("tools.provisioning.provision_gateway.subprocess.run", side_effect=fake_scp),
            ):
                ca_p, cert_p, key_p = fetch_gateway_certs_via_scp(
                    gateway_id="gw-a",
                    scp_host="192.0.2.50",
                    remote_ca_dir="/srv/pki/broker",
                    remote_client_dir="/srv/pki/clients",
                    dest_dir=dest_dir,
                    scp_user="deploy",
                    scp_port=2222,
                    scp_identity=identity,
                )

            self.assertEqual(len(scp_calls), 3)
            self.assertIn("--", scp_calls[0])
            self.assertEqual(scp_calls[0][-2], "deploy@192.0.2.50:/srv/pki/broker/ca.crt")
            self.assertEqual(scp_calls[1][-2], "deploy@192.0.2.50:/srv/pki/clients/gw-a.crt")
            self.assertEqual(scp_calls[2][-2], "deploy@192.0.2.50:/srv/pki/clients/gw-a.key")
            for cmd in scp_calls:
                self.assertNotIn("*", " ".join(cmd))
                self.assertIn("-P", cmd)
                self.assertIn("2222", cmd)
                self.assertIn("-i", cmd)

            self.assertEqual(stat.S_IMODE(dest_dir.stat().st_mode), 0o700)
            self.assertEqual(stat.S_IMODE(key_p.stat().st_mode), 0o600)
            self.assertTrue(ca_p.is_file() and cert_p.is_file() and key_p.is_file())

    def test_scp_dry_run_and_env_fallbacks_do_not_invoke_network(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_gateway_build_dir(Path(tmpdir))
            env = _clean_scp_env(
                {
                    "GATEWAY_SCP_HOST": "broker.lab.local",
                    "GATEWAY_SCP_USER": "ops",
                    "GATEWAY_SCP_PORT": "2200",
                    "GATEWAY_SCP_REMOTE_DIR": "/srv/certs",
                }
            )
            with (
                patch.dict(os.environ, env, clear=True),
                patch("tools.provisioning.provision_gateway.fetch_gateway_certs_via_scp") as mock_scp,
                self.assertLogs("provision_gateway", level="INFO") as logs,
            ):
                rc = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--build-dir",
                        str(build_dir),
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc, EXIT_SUCCESS)
            mock_scp.assert_not_called()
            joined = "\n".join(logs.output)
            self.assertIn("ops@broker.lab.local:/srv/certs/ca.crt", joined)
            self.assertIn("0x1000", joined)
            self.assertIn("0x8000", joined)
            self.assertIn("0x10000", joined)

    def test_gateway_full_flash_via_scp_flashes_all_segments_sorted(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_dir = _create_gateway_build_dir(root)
            ca_pem = make_synthetic_pem("CERTIFICATE", 400)
            cert_pem = make_synthetic_pem("CERTIFICATE", 400)
            key_pem = make_synthetic_pem("PRIVATE " + "KEY", 500)
            captured_cmds: list[list[str]] = []

            def fake_scp_run(cmd, **kwargs):
                dest = Path(cmd[-1])
                if dest.name == "ca.crt":
                    dest.write_bytes(ca_pem)
                elif dest.name == "gw-a.crt":
                    dest.write_bytes(cert_pem)
                elif dest.name == "gw-a.key":
                    dest.write_bytes(key_pem)
                return MagicMock(returncode=0, stdout="", stderr="")

            def fake_esptool_run(cmd, **kwargs):
                captured_cmds.append(cmd)
                return MagicMock(returncode=0, stdout="Wrote OK", stderr="")

            def dispatch_run(cmd, **kwargs):
                if Path(cmd[0]).name == "scp":
                    return fake_scp_run(cmd, **kwargs)
                return fake_esptool_run(cmd, **kwargs)

            with (
                patch.dict(os.environ, _clean_scp_env(), clear=True),
                patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                patch("tools.provisioning.provision_gateway.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_gateway.subprocess.run", side_effect=dispatch_run),
            ):
                rc = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--scp-host",
                        "192.0.2.50",
                        "--scp-remote-dir",
                        "/srv/certs",
                        "--build-dir",
                        str(build_dir),
                        "--port",
                        "/dev/ttyUSB0",
                        "--skip-cn-check",
                    ]
                )

            self.assertEqual(rc, EXIT_SUCCESS)
            self.assertEqual(len(captured_cmds), 1)
            flash_cmd = captured_cmds[0]
            self.assertIn("write_flash", flash_cmd)
            idx_bl = flash_cmd.index("0x1000")
            idx_pt = flash_cmd.index("0x8000")
            idx_nvs = flash_cmd.index("0x9000")
            idx_app = flash_cmd.index("0x10000")
            self.assertTrue(idx_bl < idx_pt < idx_nvs < idx_app)

    @unittest.skipUnless(shutil.which("openssl"), "openssl binary required for post-SCP CN verification test")
    def test_post_scp_openssl_cn_mismatch_fails_closed_before_flash(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            ca_key = root / "ca.key"
            ca_crt = root / "ca.crt"
            gw_key = root / "gw-a.key"
            gw_csr = root / "gw-a.csr"
            gw_crt = root / "gw-a.crt"

            subprocess.run(
                [
                    "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                    "-days", "1", "-subj", "/CN=test-ca",
                    "-keyout", str(ca_key), "-out", str(ca_crt),
                ],
                check=True,
                capture_output=True,
            )
            subprocess.run(
                [
                    "openssl", "req", "-new", "-newkey", "rsa:2048", "-nodes",
                    "-subj", "/CN=gw-a", "-keyout", str(gw_key), "-out", str(gw_csr),
                ],
                check=True,
                capture_output=True,
            )
            subprocess.run(
                [
                    "openssl", "x509", "-req", "-in", str(gw_csr), "-days", "1",
                    "-CA", str(ca_crt), "-CAkey", str(ca_key), "-CAcreateserial",
                    "-out", str(gw_crt),
                ],
                check=True,
                capture_output=True,
            )

            real_run = subprocess.run
            real_which = shutil.which

            def fake_run(cmd, **kwargs):
                if Path(cmd[0]).name == "scp":
                    dest = Path(cmd[-1])
                    if dest.name == "ca.crt":
                        dest.write_bytes(ca_crt.read_bytes())
                    elif dest.name.endswith(".crt"):
                        dest.write_bytes(gw_crt.read_bytes())
                    elif dest.name.endswith(".key"):
                        dest.write_bytes(gw_key.read_bytes())
                    return MagicMock(returncode=0, stdout="", stderr="")
                return real_run(cmd, **kwargs)

            with (
                patch.dict(os.environ, _clean_scp_env(), clear=True),
                patch(
                    "tools.provisioning.provision_gateway.shutil.which",
                    side_effect=lambda name: "/usr/bin/scp" if name == "scp" else real_which(name),
                ),
                patch("tools.provisioning.provision_gateway.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_gateway.flash_gateway_nvs_esptool") as mock_flash,
            ):
                # Request gateway_id=gw-b while fetched cert has CN=gw-a
                rc = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-b",
                        "--scp-host",
                        "192.0.2.50",
                        "--scp-remote-dir",
                        "/srv/certs",
                        "--port",
                        "/dev/ttyUSB0",
                    ]
                )
            self.assertEqual(rc, EXIT_ERROR)
            mock_flash.assert_not_called()

    def test_missing_or_ambiguous_cert_source_fails_closed(self):
        with patch.dict(os.environ, _clean_scp_env(), clear=True):
            self.assertEqual(provision_gateway_main(["--gateway-id", "gw-a", "--dry-run"]), EXIT_ERROR)

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            ca_p = tmp / "ca.crt"
            cert_p = tmp / "gw-a.crt"
            key_p = tmp / "gw-a.key"
            ca_p.write_bytes(make_synthetic_pem("CERTIFICATE", 200))
            cert_p.write_bytes(make_synthetic_pem("CERTIFICATE", 200))
            key_p.write_bytes(make_synthetic_pem("PRIVATE " + "KEY", 200))

            # Both local certs and explicit --scp-host -> fail closed
            rc = provision_gateway_main(
                [
                    "--gateway-id",
                    "gw-a",
                    "--ca-cert",
                    str(ca_p),
                    "--client-cert",
                    str(cert_p),
                    "--client-key",
                    str(key_p),
                    "--scp-host",
                    "192.0.2.50",
                    "--scp-remote-dir",
                    "/srv/certs",
                    "--dry-run",
                ]
            )
            self.assertEqual(rc, EXIT_ERROR)

    def test_validate_scp_cert_dir_rejects_bad_paths_and_resolves_valid_relative(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            regular_file = root / "not_a_dir"
            regular_file.write_text("file", encoding="utf-8")

            for bad in (
                "",
                Path("   "),
                Path("evil:dir"),
                Path("host:sub/dir"),
                Path("../escape"),
                Path("sub/../escape"),
                Path("-oProxyCommand=sh"),
                Path("/tmp/bad\ndir"),
                Path("/tmp/bad\rdir"),
                Path("/tmp/bad\x00dir"),
                regular_file,
            ):
                with self.assertRaises(ProvisioningError, msg=f"Expected failure for {bad!r}"):
                    validate_scp_cert_dir(bad)  # type: ignore[arg-type]

            prev_cwd = Path.cwd()
            try:
                os.chdir(root)
                resolved = validate_scp_cert_dir(Path("rel_certs/gw"))
            finally:
                os.chdir(prev_cwd)

            self.assertTrue(resolved.is_absolute())
            self.assertTrue(str(resolved).startswith("/"))
            self.assertEqual(resolved, (root / "rel_certs" / "gw").resolve())

    def test_fetch_gateway_certs_via_scp_resolves_relative_dest_and_rejects_colon_or_traversal(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            ca_pem = make_synthetic_pem("CERTIFICATE", 250)
            cert_pem = make_synthetic_pem("CERTIFICATE", 250)
            key_pem = make_synthetic_pem("PRIVATE " + "KEY", 250)
            scp_calls: list[list[str]] = []

            def fake_scp(cmd, **kwargs):
                scp_calls.append(cmd)
                dest = Path(cmd[-1])
                if dest.name == "ca.crt":
                    dest.write_bytes(ca_pem)
                elif dest.name == "gw-a.crt":
                    dest.write_bytes(cert_pem)
                elif dest.name == "gw-a.key":
                    dest.write_bytes(key_pem)
                return MagicMock(returncode=0, stdout="", stderr="")

            prev_cwd = Path.cwd()
            try:
                os.chdir(root)
                with (
                    patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                    patch("tools.provisioning.provision_gateway.subprocess.run", side_effect=fake_scp),
                ):
                    fetch_gateway_certs_via_scp(
                        gateway_id="gw-a",
                        scp_host="192.0.2.50",
                        remote_ca_dir="/srv/certs",
                        remote_client_dir="/srv/certs",
                        dest_dir=Path("rel_certs"),
                    )
            finally:
                os.chdir(prev_cwd)

            self.assertEqual(len(scp_calls), 3)
            expected_dest_dir = (root / "rel_certs").resolve()
            for cmd in scp_calls:
                self.assertTrue(cmd[-1].startswith("/"), f"Expected absolute local path in scp cmd, got {cmd[-1]}")
                self.assertEqual(Path(cmd[-1]).parent.parent, expected_dest_dir)
                self.assertTrue(Path(cmd[-1]).parent.name.startswith(".scp_stage_"))
            self.assertTrue((expected_dest_dir / "ca.crt").is_file())
            self.assertTrue((expected_dest_dir / "gw-a.crt").is_file())
            self.assertTrue((expected_dest_dir / "gw-a.key").is_file())

            with (
                patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                patch("tools.provisioning.provision_gateway.subprocess.run") as mock_run,
            ):
                for bad_dest in (Path("evil:dir"), Path("../escape"), Path("-bad")):
                    with self.assertRaises(ProvisioningError):
                        fetch_gateway_certs_via_scp(
                            gateway_id="gw-a",
                            scp_host="192.0.2.50",
                            remote_ca_dir="/srv/certs",
                            remote_client_dir="/srv/certs",
                            dest_dir=bad_dest,
                        )
                mock_run.assert_not_called()

    def test_cli_and_env_cert_dir_validation_fails_closed_in_dry_run(self):
        for bad_cert_dir in ("evil:dir", "../escape", "-bad", "/tmp/bad\ndir"):
            with patch.dict(os.environ, _clean_scp_env(), clear=True):
                rc_cli = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--scp-host",
                        "192.0.2.50",
                        "--scp-remote-dir",
                        "/srv/certs",
                        f"--cert-dir={bad_cert_dir}",
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc_cli, EXIT_ERROR, f"Expected EXIT_ERROR for --cert-dir {bad_cert_dir!r}")

            with patch.dict(os.environ, _clean_scp_env({"GATEWAY_CERT_DIR": bad_cert_dir}), clear=True):
                rc_env = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--scp-host",
                        "192.0.2.50",
                        "--scp-remote-dir",
                        "/srv/certs",
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc_env, EXIT_ERROR, f"Expected EXIT_ERROR for GATEWAY_CERT_DIR={bad_cert_dir!r}")

    def test_missing_openssl_fails_closed_for_local_and_scp_certs(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            ca_p = root / "ca.crt"
            cert_p = root / "gw-a.crt"
            key_p = root / "gw-a.key"
            ca_pem = make_synthetic_pem("CERTIFICATE", 300)
            cert_pem = make_synthetic_pem("CERTIFICATE", 300)
            key_pem = make_synthetic_pem("PRIVATE " + "KEY", 300)
            ca_p.write_bytes(ca_pem)
            cert_p.write_bytes(cert_pem)
            key_p.write_bytes(key_pem)

            # Direct verification helpers must fail closed when openssl is missing
            with patch("tools.provisioning.provision_gateway.shutil.which", return_value=None):
                with self.assertRaises(ProvisioningError):
                    extract_cert_common_name(cert_p)
                with self.assertRaises(ProvisioningError):
                    verify_cert_and_key_pair(cert_p, key_p)
                with self.assertRaises(ProvisioningError):
                    verify_cert_signed_by_ca(ca_p, cert_p)

                # Local cert flow without --skip-cn-check fails closed
                rc_local = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--ca-cert",
                        str(ca_p),
                        "--client-cert",
                        str(cert_p),
                        "--client-key",
                        str(key_p),
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc_local, EXIT_ERROR)

            # SCP-fetched cert flow without --skip-cn-check fails closed before flashing
            def fake_scp(cmd, **kwargs):
                dest = Path(cmd[-1])
                if dest.name == "ca.crt":
                    dest.write_bytes(ca_pem)
                elif dest.name == "gw-a.crt":
                    dest.write_bytes(cert_pem)
                elif dest.name == "gw-a.key":
                    dest.write_bytes(key_pem)
                return MagicMock(returncode=0, stdout="", stderr="")

            with (
                patch.dict(os.environ, _clean_scp_env(), clear=True),
                patch(
                    "tools.provisioning.provision_gateway.shutil.which",
                    side_effect=lambda name: "/usr/bin/scp" if name == "scp" else None,
                ),
                patch("tools.provisioning.provision_gateway.subprocess.run", side_effect=fake_scp),
                patch("tools.provisioning.provision_gateway.flash_gateway_nvs_esptool") as mock_flash,
            ):
                rc_scp = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--scp-host",
                        "192.0.2.50",
                        "--scp-remote-dir",
                        "/srv/certs",
                        "--port",
                        "/dev/ttyUSB0",
                    ]
                )
            self.assertEqual(rc_scp, EXIT_ERROR)
            mock_flash.assert_not_called()

    def test_scp_host_rejects_ipv6_scope_id_and_remote_dir_rejects_normalized_leading_dash(self):
        for bad_host in (
            "fe80::1%eth0",
            "[fe80::1%eth0]",
            "fe80::1%x]:*.key",
            "[fe80::1%x]:..]",
            "2001:db8::1*",
            "broker.internal~",
        ):
            with self.assertRaises(ProvisioningError, msg=f"Expected rejection for host {bad_host!r}"):
                validate_scp_host(bad_host)

        for bad_remote_dir in ("./-f", "./-r/certs", "-flag", "././-opt"):
            with self.assertRaises(ProvisioningError, msg=f"Expected rejection for remote dir {bad_remote_dir!r}"):
                validate_scp_remote_dir(bad_remote_dir)

    def test_scp_rejects_symlink_cert_dir_and_destination_files_without_touching_target(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            victim_dir = root / "victim_dir"
            victim_dir.mkdir()
            victim_file = victim_dir / "precious.txt"
            victim_file.write_text("DO_NOT_OVERWRITE", encoding="utf-8")

            symlink_dir = root / "symlink_certs"
            symlink_dir.symlink_to(victim_dir)
            with self.assertRaises(ProvisioningError):
                validate_scp_cert_dir(symlink_dir)

            real_cert_dir = root / "real_certs"
            real_cert_dir.mkdir()
            key_symlink = real_cert_dir / "gw-a.key"
            key_symlink.symlink_to(victim_file)

            with (
                patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                patch("tools.provisioning.provision_gateway.subprocess.run") as mock_run,
            ):
                with self.assertRaises(ProvisioningError):
                    fetch_gateway_certs_via_scp(
                        gateway_id="gw-a",
                        scp_host="192.0.2.50",
                        remote_ca_dir="/srv/certs",
                        remote_client_dir="/srv/certs",
                        dest_dir=real_cert_dir,
                    )
                mock_run.assert_not_called()

            self.assertEqual(victim_file.read_text(encoding="utf-8"), "DO_NOT_OVERWRITE")

    def test_scp_keyboard_interrupt_wipes_staged_key_and_timeout_returns_exit_error(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            dest_dir = root / "certs"
            wiped_paths: list[Path] = []
            real_wipe = __import__("tools.provisioning.provision_gateway", fromlist=["secure_wipe_file"]).secure_wipe_file

            def spy_wipe(path: Path) -> None:
                wiped_paths.append(path)
                real_wipe(path)

            def fake_interrupt_scp(cmd, **kwargs):
                self.assertEqual(kwargs.get("umask"), 0o077)
                self.assertIn("BatchMode=yes", cmd)
                dest = Path(cmd[-1])
                dest.write_bytes(b"PARTIAL_SECRET_KEY")
                if dest.name.endswith(".key"):
                    raise KeyboardInterrupt("simulated ctrl-c")
                return MagicMock(returncode=0, stdout="", stderr="")

            with (
                patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                patch("tools.provisioning.provision_gateway.subprocess.run", side_effect=fake_interrupt_scp),
                patch("tools.provisioning.provision_gateway.secure_wipe_file", side_effect=spy_wipe),
            ):
                with self.assertRaises(KeyboardInterrupt):
                    fetch_gateway_certs_via_scp(
                        gateway_id="gw-a",
                        scp_host="192.0.2.50",
                        remote_ca_dir="/srv/certs",
                        remote_client_dir="/srv/certs",
                        dest_dir=dest_dir,
                    )

            self.assertTrue(any(p.name == "gw-a.key" for p in wiped_paths))
            self.assertFalse((dest_dir / "gw-a.key").exists())

            # TimeoutExpired must be caught cleanly and return EXIT_ERROR
            with (
                patch.dict(os.environ, _clean_scp_env(), clear=True),
                patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                patch(
                    "tools.provisioning.provision_gateway.subprocess.run",
                    side_effect=subprocess.TimeoutExpired(cmd=["scp"], timeout=30),
                ),
            ):
                rc = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--scp-host",
                        "192.0.2.50",
                        "--scp-remote-dir",
                        "/srv/certs",
                        "--port",
                        "/dev/ttyUSB0",
                    ]
                )
            self.assertEqual(rc, EXIT_ERROR)

    def test_scp_chmod_failure_after_promote_wipes_promoted_key(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir).resolve()
            dest_dir = root / "certs"
            expected_final_key = dest_dir / "gw-a.key"
            ca_pem = make_synthetic_pem("CERTIFICATE", 250)
            cert_pem = make_synthetic_pem("CERTIFICATE", 250)
            key_pem = make_synthetic_pem("PRIVATE " + "KEY", 250)
            wiped_paths: list[Path] = []
            real_wipe = __import__("tools.provisioning.provision_gateway", fromlist=["secure_wipe_file"]).secure_wipe_file
            real_chmod = os.chmod

            def spy_wipe(path: Path) -> None:
                wiped_paths.append(Path(path).resolve())
                real_wipe(path)

            def fake_scp(cmd, **kwargs):
                dest = Path(cmd[-1])
                if dest.name == "ca.crt":
                    dest.write_bytes(ca_pem)
                elif dest.name == "gw-a.crt":
                    dest.write_bytes(cert_pem)
                elif dest.name == "gw-a.key":
                    dest.write_bytes(key_pem)
                return MagicMock(returncode=0, stdout="", stderr="")

            def fail_on_promoted_key_chmod(path, mode, *args, **kwargs):
                if Path(path).resolve() == expected_final_key:
                    self.assertTrue(expected_final_key.is_file())
                    raise OSError("simulated chmod failure after promote")
                return real_chmod(path, mode, *args, **kwargs)

            with (
                patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                patch("tools.provisioning.provision_gateway.subprocess.run", side_effect=fake_scp),
                patch("tools.provisioning.provision_gateway.os.chmod", side_effect=fail_on_promoted_key_chmod),
                patch("tools.provisioning.provision_gateway.secure_wipe_file", side_effect=spy_wipe),
            ):
                with self.assertRaises(OSError):
                    fetch_gateway_certs_via_scp(
                        gateway_id="gw-a",
                        scp_host="192.0.2.50",
                        remote_ca_dir="/srv/certs",
                        remote_client_dir="/srv/certs",
                        dest_dir=dest_dir,
                    )

            self.assertIn(expected_final_key, wiped_paths)
            self.assertFalse(expected_final_key.exists())
            self.assertEqual(list(dest_dir.glob("**/*.key")), [])

    def test_external_tool_gateway_nvs_and_secure_overwrite_enforce_0600_and_reject_symlinks(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            ca_pem = make_synthetic_pem("CERTIFICATE", 300)
            cert_pem = make_synthetic_pem("CERTIFICATE", 300)
            key_pem = make_synthetic_pem("PRIVATE " + "KEY", 300)

            # Case A: Pre-existing 0644 output_bin must be tightened to 0600 on overwrite
            out_bin = root / "existing_nvs_tls.bin"
            out_bin.write_bytes(b"OLD")
            os.chmod(out_bin, 0o644)
            observed_umask: list[int | None] = []

            def fake_ext_nvs_gen(cmd, **kwargs):
                observed_umask.append(kwargs.get("umask"))
                tmp_bin = Path(cmd[-2])
                tmp_bin.write_bytes(b"\xaa" * DEFAULT_PARTITION_SIZE)
                return MagicMock(returncode=0, stdout="OK", stderr="")

            with patch("tools.provisioning.nvs_generator.subprocess.run", side_effect=fake_ext_nvs_gen):
                data = synthesize_gateway_tls_partition(
                    gateway_id="gw-a",
                    ca_cert_pem=ca_pem,
                    client_cert_pem=cert_pem,
                    client_key_pem=key_pem,
                    output_bin=out_bin,
                    use_external_tool=True,
                    nvs_tool_path="/usr/bin/fake_nvs_gen.py",
                )

            self.assertEqual(len(data), DEFAULT_PARTITION_SIZE)
            self.assertEqual(observed_umask, [0o077])
            self.assertEqual(stat.S_IMODE(out_bin.stat().st_mode), 0o600)

            # Case B: Symlink output_bin must be rejected without touching victim file
            victim = root / "victim.txt"
            victim.write_text("KEEP_ME", encoding="utf-8")
            sym_out = root / "sym_nvs_tls.bin"
            sym_out.symlink_to(victim)

            with patch("tools.provisioning.nvs_generator.subprocess.run", side_effect=fake_ext_nvs_gen):
                with self.assertRaises(ValueError):
                    synthesize_gateway_tls_partition(
                        gateway_id="gw-a",
                        ca_cert_pem=ca_pem,
                        client_cert_pem=cert_pem,
                        client_key_pem=key_pem,
                        output_bin=sym_out,
                        use_external_tool=True,
                        nvs_tool_path="/usr/bin/fake_nvs_gen.py",
                    )

            self.assertEqual(victim.read_text(encoding="utf-8"), "KEEP_ME")

    def test_external_tool_gateway_nvs_wipes_temp_secret_files_before_return(self):
        ca_pem = make_synthetic_pem("CERTIFICATE", 300)
        cert_pem = make_synthetic_pem("CERTIFICATE", 300)
        key_pem = make_synthetic_pem("PRIVATE " + "KEY", 300)
        wiped_names: list[str] = []
        real_wipe = __import__("tools.provisioning.nvs_generator", fromlist=["_secure_wipe_temp_file"])._secure_wipe_temp_file

        def spy_wipe(path: Path) -> None:
            wiped_names.append(path.name)
            real_wipe(path)

        def fake_ext_nvs_gen(cmd, **kwargs):
            tmp_bin = Path(cmd[-2])
            tmp_bin.write_bytes(b"\xaa" * DEFAULT_PARTITION_SIZE)
            return MagicMock(returncode=0, stdout="OK", stderr="")

        with (
            patch("tools.provisioning.nvs_generator.subprocess.run", side_effect=fake_ext_nvs_gen),
            patch("tools.provisioning.nvs_generator._secure_wipe_temp_file", side_effect=spy_wipe),
        ):
            data = synthesize_gateway_tls_partition(
                gateway_id="gw-a",
                ca_cert_pem=ca_pem,
                client_cert_pem=cert_pem,
                client_key_pem=key_pem,
                use_external_tool=True,
                nvs_tool_path="/usr/bin/fake_nvs_gen.py",
            )

        self.assertEqual(len(data), DEFAULT_PARTITION_SIZE)
        for expected_name in ("key.bin", "nvs_tls.bin", "nvs_tls.csv", "gw.bin", "ca.bin", "cert.bin"):
            self.assertIn(expected_name, wiped_names)


if __name__ == "__main__":
    unittest.main()
