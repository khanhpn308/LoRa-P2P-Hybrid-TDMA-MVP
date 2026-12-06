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
    ALLOWED_GATEWAY_ENV_FILE_KEYS,
    EXIT_ERROR,
    EXIT_SUCCESS,
    MAX_ENV_FILE_BYTES,
    ProvisioningError,
    build_parser,
    extract_cert_common_name,
    fetch_gateway_certs_via_scp,
    load_gateway_env_file,
    main as provision_gateway_main,
    resolve_local_cert_dir,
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
    "PROVISION_ENV_FILE",
    "GATEWAY_ID",
    "PROVISION_PORT",
    "ESPPORT",
    "GATEWAY_BUILD_DIR",
    "GATEWAY_FIRMWARE_BIN",
    "GATEWAY_CA_CERT",
    "GATEWAY_CLIENT_CERT",
    "GATEWAY_CLIENT_KEY",
    "GATEWAY_CERT_DIR",
    "GATEWAY_SCP_HOST",
    "GATEWAY_SCP_USER",
    "GATEWAY_SCP_PORT",
    "GATEWAY_SCP_IDENTITY",
    "GATEWAY_SCP_REMOTE_DIR",
    "GATEWAY_SCP_REMOTE_SECRETS_DIR",
    "GATEWAY_SCP_REMOTE_CA_DIR",
    "GATEWAY_SCP_REMOTE_CLIENT_DIR",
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


def _create_local_cert_tree(root: Path, gateway_id: str = "gw-a", *, structured: bool = True) -> Path:
    cert_dir = root / ("certs_structured" if structured else "certs_flat")
    ca_pem = make_synthetic_pem("CERTIFICATE", 300)
    cert_pem = make_synthetic_pem("CERTIFICATE", 300)
    key_pem = make_synthetic_pem("PRIVATE " + "KEY", 350)
    if structured:
        (cert_dir / "broker").mkdir(parents=True, exist_ok=True)
        (cert_dir / "clients").mkdir(parents=True, exist_ok=True)
        (cert_dir / "broker" / "ca.crt").write_bytes(ca_pem)
        (cert_dir / "clients" / f"{gateway_id}.crt").write_bytes(cert_pem)
        (cert_dir / "clients" / f"{gateway_id}.key").write_bytes(key_pem)
    else:
        cert_dir.mkdir(parents=True, exist_ok=True)
        (cert_dir / "ca.crt").write_bytes(ca_pem)
        (cert_dir / f"{gateway_id}.crt").write_bytes(cert_pem)
        (cert_dir / f"{gateway_id}.key").write_bytes(key_pem)
    return cert_dir


class TestGatewayOneCommandProvisioning(unittest.TestCase):
    """Tests for Issue #515: --env-file, precedence, short flags, ~/ handling, secrets-dir, and local --cert-dir."""

    def test_load_gateway_env_file_valid_quotes_comments_and_all_allowlisted_keys(self):
        self.assertNotIn("PROVISION_ENV_FILE", ALLOWED_GATEWAY_ENV_FILE_KEYS)
        with tempfile.TemporaryDirectory() as tmpdir:
            env_path = Path(tmpdir) / ".env.gateway"
            lines = [
                "# Gateway provisioning env file",
                "",
                "   # indented comment",
                "GATEWAY_ID = gw-a",
                'PROVISION_PORT="/dev/ttyUSB0"',
                "ESPPORT='/dev/ttyUSB1'",
                "GATEWAY_BUILD_DIR=firmware/gateway_master/build",
                "GATEWAY_FIRMWARE_BIN=firmware/gateway_master/build/gateway_master.bin",
                "GATEWAY_CA_CERT=/tmp/ca.crt",
                "GATEWAY_CLIENT_CERT=/tmp/gw-a.crt",
                "GATEWAY_CLIENT_KEY=/tmp/gw-a.key",
                "GATEWAY_CERT_DIR=deploy/secrets",
                "GATEWAY_SCP_HOST=broker.internal",
                "GATEWAY_SCP_USER=deploy",
                "GATEWAY_SCP_PORT=2222",
                'GATEWAY_SCP_IDENTITY="$HOME/.ssh/no_expand_literal"',
                "GATEWAY_SCP_REMOTE_DIR=~/flat/certs",
                "GATEWAY_SCP_REMOTE_SECRETS_DIR='~/deploy/secrets'",
                "GATEWAY_SCP_REMOTE_CA_DIR=~/deploy/secrets/broker",
                "GATEWAY_SCP_REMOTE_CLIENT_DIR=$(no_shell_eval)",
            ]
            env_path.write_text("\r\n".join(lines) + "\r\n", encoding="utf-8")

            parsed = load_gateway_env_file(env_path)
            self.assertEqual(set(parsed.keys()), set(ALLOWED_GATEWAY_ENV_FILE_KEYS))
            self.assertEqual(parsed["GATEWAY_ID"], "gw-a")
            self.assertEqual(parsed["PROVISION_PORT"], "/dev/ttyUSB0")
            self.assertEqual(parsed["ESPPORT"], "/dev/ttyUSB1")
            self.assertEqual(parsed["GATEWAY_SCP_PORT"], "2222")
            # Zero shell expansion or evaluation
            self.assertEqual(parsed["GATEWAY_SCP_IDENTITY"], "$HOME/.ssh/no_expand_literal")
            self.assertEqual(parsed["GATEWAY_SCP_REMOTE_SECRETS_DIR"], "~/deploy/secrets")
            self.assertEqual(parsed["GATEWAY_SCP_REMOTE_CLIENT_DIR"], "$(no_shell_eval)")

    def test_load_gateway_env_file_rejects_malformed_security_and_oversized_inputs(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            secret_marker = "SUPER_SECRET_SENTINEL_998877"

            # Non-str/PathLike, empty, whitespace, control chars, leading '-', traversal
            for bad in (
                None,
                123,
                "",
                "   ",
                Path("/tmp/bad\x00.env"),
                Path("/tmp/bad\n.env"),
                Path("/tmp/bad\x7f.env"),
                Path("-evil.env"),
                root / "-leading_dash.env",
                Path("../outside.env"),
                root / "sub" / ".." / "escape.env",
            ):
                with self.assertRaises(ProvisioningError, msg=f"Expected rejection for {bad!r}"):
                    load_gateway_env_file(bad)  # type: ignore[arg-type]

            # Directory instead of regular file
            with self.assertRaises(ProvisioningError):
                load_gateway_env_file(root)

            # Symlink rejected
            real_env = root / "real.env"
            real_env.write_text("GATEWAY_ID=gw-a\n", encoding="utf-8")
            sym_env = root / "link.env"
            sym_env.symlink_to(real_env)
            with self.assertRaises(ProvisioningError) as sym_ctx:
                load_gateway_env_file(sym_env)
            self.assertNotIn(str(root), str(sym_ctx.exception))

            # Oversized (> MAX_ENV_FILE_BYTES)
            big_env = root / "big.env"
            big_env.write_text("#" * (MAX_ENV_FILE_BYTES + 1), encoding="utf-8")
            with self.assertRaises(ProvisioningError):
                load_gateway_env_file(big_env)

            # Non-UTF-8 bytes
            bad_utf8 = root / "bad_utf8.env"
            bad_utf8.write_bytes(b"GATEWAY_ID=\xff\xfe\n")
            with self.assertRaises(ProvisioningError):
                load_gateway_env_file(bad_utf8)

            # Malformed lines, export syntax, disallowed keys, PROVISION_ENV_FILE, control chars
            bad_contents = [
                f"MISSING_EQUALS_{secret_marker}\n",
                f"export GATEWAY_ID={secret_marker}\n",
                f"gateway_id={secret_marker}\n",
                f"1BAD_KEY={secret_marker}\n",
                f"{'A' * 65}={secret_marker}\n",
                f"DISALLOWED_KEY={secret_marker}\n",
                f"PROVISION_ENV_FILE={secret_marker}\n",
                f"GATEWAY_ID={secret_marker}\x00tail\n",
                f"GATEWAY_ID={secret_marker}\x0btail\n",
                f"GATEWAY_ID={secret_marker}\rtail\n",
                f"GATEWAY_ID={secret_marker}\x7ftail\n",
            ]
            for idx, body in enumerate(bad_contents):
                f_path = root / f"case_{idx}.env"
                f_path.write_text(body, encoding="utf-8")
                with self.assertRaises(ProvisioningError, msg=f"Expected failure for case {idx}: {body!r}") as ctx:
                    load_gateway_env_file(f_path)
                err_msg = str(ctx.exception)
                self.assertNotIn(secret_marker, err_msg, "Error message must never leak env file values")
                self.assertNotIn(str(root), err_msg, "Error message must never leak full file path")
                self.assertIn(f_path.name, err_msg)

    def test_validate_scp_identity_tilde_expansion_and_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            fake_home = Path(tmpdir) / "home_ops"
            ssh_dir = fake_home / ".ssh"
            ssh_dir.mkdir(parents=True)
            real_key = ssh_dir / "id_ed25519"
            real_key.write_text("placeholder", encoding="utf-8")
            sym_key = ssh_dir / "sym_key"
            sym_key.symlink_to(real_key)

            with patch.dict(os.environ, {"HOME": str(fake_home)}, clear=False):
                self.assertEqual(validate_scp_identity(Path("~/.ssh/id_ed25519")), real_key.resolve())
                for bad in (
                    None,
                    42,
                    "",
                    "   ",
                    Path("~"),
                    Path("~/"),
                    Path("~otheruser/.ssh/id_ed25519"),
                    Path("~/../escape"),
                    Path("~/.ssh/../.ssh/id_ed25519"),
                    Path("~/.ssh/sym_key"),
                    Path("~/.ssh/missing_key"),
                    Path("-oProxyCommand=sh"),
                    Path("/tmp/bad\x00key"),
                    Path("/tmp/bad\nkey"),
                    Path("/tmp/bad\x7fkey"),
                    ssh_dir,
                ):
                    with self.assertRaises(ProvisioningError, msg=f"Expected rejection for {bad!r}"):
                        validate_scp_identity(bad)  # type: ignore[arg-type]

    def test_validate_scp_remote_dir_tilde_normalization_and_fail_closed(self):
        self.assertEqual(validate_scp_remote_dir("~/deploy/secrets/broker"), "deploy/secrets/broker")
        self.assertEqual(validate_scp_remote_dir("~/deploy/secrets/"), "deploy/secrets")
        self.assertEqual(validate_scp_remote_dir("/srv/mosquitto/secrets"), "/srv/mosquitto/secrets")
        self.assertEqual(validate_scp_remote_dir("deploy/secrets"), "deploy/secrets")

        for bad in (
            "",
            "   ",
            "~",
            "~/",
            "~otheruser/secrets",
            "~//etc",
            "~/../etc",
            "~/deploy/../../etc",
            "~/-rf",
            "~/./-rf",
            "~/.",
            "~/a/~b",
            "~/a b",
            "~/a:b",
            "~/a;id",
            "~/a\nb",
            "~/a\x00b",
            "~/a\x7fb",
        ):
            with self.assertRaises(ProvisioningError, msg=f"Expected rejection for {bad!r}"):
                validate_scp_remote_dir(bad)

    def test_precedence_cli_over_env_over_env_file_over_default(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_file = _create_gateway_build_dir(root / "from_file")
            build_env = _create_gateway_build_dir(root / "from_env")
            build_cli = _create_gateway_build_dir(root / "from_cli")

            env_file_1 = root / "one.env"
            env_file_1.write_text(
                "\n".join(
                    [
                        "GATEWAY_ID=gw-file",
                        "PROVISION_PORT=/dev/ttyFILE_PROV",
                        "ESPPORT=/dev/ttyFILE_ESP",
                        f"GATEWAY_BUILD_DIR={build_file}",
                        "GATEWAY_SCP_HOST=file.broker.internal",
                        "GATEWAY_SCP_USER=file_user",
                        "GATEWAY_SCP_PORT=2201",
                        "GATEWAY_SCP_REMOTE_SECRETS_DIR=~/file/secrets",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            env_file_2 = root / "two.env"
            env_file_2.write_text(
                "\n".join(
                    [
                        "GATEWAY_ID=gw-two",
                        "ESPPORT=/dev/ttyTWO_ESP",
                        f"GATEWAY_BUILD_DIR={build_file}",
                        "GATEWAY_SCP_HOST=two.broker.internal",
                        "GATEWAY_SCP_USER=two_user",
                        "GATEWAY_SCP_PORT=2202",
                        "GATEWAY_SCP_REMOTE_SECRETS_DIR=~/two/secrets",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            # 1) PROVISION_ENV_FILE supplies values when env/CLI omit them
            with (
                patch.dict(os.environ, _clean_scp_env({"PROVISION_ENV_FILE": str(env_file_1)}), clear=True),
                self.assertLogs("provision_gateway", level="INFO") as logs,
            ):
                rc = provision_gateway_main(["--dry-run"])
            self.assertEqual(rc, EXIT_SUCCESS)
            joined = "\n".join(logs.output)
            self.assertIn("gateway_id='gw-file'", joined)
            self.assertIn("file_user@file.broker.internal:file/secrets/broker/ca.crt", joined)
            self.assertIn("file_user@file.broker.internal:file/secrets/clients/gw-file.crt", joined)
            self.assertIn(str(build_file.resolve()), joined)

            # 2) CLI -e beats PROVISION_ENV_FILE
            with (
                patch.dict(os.environ, _clean_scp_env({"PROVISION_ENV_FILE": str(env_file_1)}), clear=True),
                self.assertLogs("provision_gateway", level="INFO") as logs,
            ):
                rc = provision_gateway_main(["-e", str(env_file_2), "--dry-run"])
            self.assertEqual(rc, EXIT_SUCCESS)
            joined = "\n".join(logs.output)
            self.assertIn("gateway_id='gw-two'", joined)
            self.assertIn("two_user@two.broker.internal:two/secrets/broker/ca.crt", joined)

            # 3) env beats --env-file; empty env "" falls through to --env-file
            with (
                patch.dict(
                    os.environ,
                    _clean_scp_env(
                        {
                            "GATEWAY_ID": "gw-env",
                            "GATEWAY_BUILD_DIR": str(build_env),
                            "GATEWAY_SCP_HOST": "env.broker.internal",
                            "GATEWAY_SCP_USER": "",  # empty -> falls back to env-file
                            "GATEWAY_SCP_PORT": "",  # empty -> falls back to env-file
                        }
                    ),
                    clear=True,
                ),
                self.assertLogs("provision_gateway", level="INFO") as logs,
            ):
                rc = provision_gateway_main(["-e", str(env_file_1), "--dry-run"])
            self.assertEqual(rc, EXIT_SUCCESS)
            joined = "\n".join(logs.output)
            self.assertIn("gateway_id='gw-env'", joined)
            self.assertIn("file_user@env.broker.internal:file/secrets/clients/gw-env.crt", joined)
            self.assertIn(str(build_env.resolve()), joined)

            # 4) Explicit CLI -g gw-a (even though "gw-a" is default!) beats env GATEWAY_ID=gw-env
            with (
                patch.dict(
                    os.environ,
                    _clean_scp_env({"GATEWAY_ID": "gw-env", "GATEWAY_BUILD_DIR": str(build_env)}),
                    clear=True,
                ),
                self.assertLogs("provision_gateway", level="INFO") as logs,
            ):
                rc = provision_gateway_main(
                    ["-e", str(env_file_1), "-g", "gw-a", "-b", str(build_cli), "--dry-run"]
                )
            self.assertEqual(rc, EXIT_SUCCESS)
            joined = "\n".join(logs.output)
            self.assertIn("gateway_id='gw-a'", joined)
            self.assertIn(str(build_cli.resolve()), joined)

            # 5) Port precedence: CLI -p > PROVISION_PORT > ESPPORT > file[PROVISION_PORT] > file[ESPPORT]
            # Verify via mocked full-flash on local cert-dir
            cert_dir = _create_local_cert_tree(root, gateway_id="gw-port", structured=True)
            port_env_file = root / "port.env"
            port_env_file.write_text(
                f"GATEWAY_ID=gw-port\nGATEWAY_CERT_DIR={cert_dir}\nPROVISION_PORT=/dev/ttyFPROV\nESPPORT=/dev/ttyFESP\n",
                encoding="utf-8",
            )
            port_env_file_esp_only = root / "port_esp.env"
            port_env_file_esp_only.write_text(
                f"GATEWAY_ID=gw-port\nGATEWAY_CERT_DIR={cert_dir}\nESPPORT=/dev/ttyFESP\n",
                encoding="utf-8",
            )

            cases = [
                (["-e", str(port_env_file), "-p", "/dev/ttyCLI", "--skip-cn-check"], {"PROVISION_PORT": "/dev/ttyEPROV", "ESPPORT": "/dev/ttyEESP"}, "/dev/ttyCLI"),
                (["-e", str(port_env_file), "--skip-cn-check"], {"PROVISION_PORT": "/dev/ttyEPROV", "ESPPORT": "/dev/ttyEESP"}, "/dev/ttyEPROV"),
                (["-e", str(port_env_file), "--skip-cn-check"], {"PROVISION_PORT": "", "ESPPORT": "/dev/ttyEESP"}, "/dev/ttyEESP"),
                (["-e", str(port_env_file), "--skip-cn-check"], {}, "/dev/ttyFPROV"),
                (["-e", str(port_env_file_esp_only), "--skip-cn-check"], {}, "/dev/ttyFESP"),
            ]
            for cli_args, env_overrides, expected_port in cases:
                with (
                    patch.dict(os.environ, _clean_scp_env(env_overrides), clear=True),
                    patch("tools.provisioning.provision_gateway.find_esptool_path", return_value="/usr/bin/esptool.py"),
                    patch("tools.provisioning.provision_gateway.flash_gateway_nvs_esptool") as mock_flash,
                ):
                    rc = provision_gateway_main(cli_args)
                self.assertEqual(rc, EXIT_SUCCESS)
                mock_flash.assert_called_once()
                self.assertEqual(mock_flash.call_args.kwargs["port"], expected_port)

            # 6) Whitespace-only port or bad port fails closed EVEN in --dry-run
            for bad_port_env in ({"PROVISION_PORT": "   "}, {"PROVISION_PORT": "-badport"}):
                with patch.dict(os.environ, _clean_scp_env(bad_port_env), clear=True):
                    rc = provision_gateway_main(["-e", str(env_file_1), "--dry-run"])
                self.assertEqual(rc, EXIT_ERROR)

            # 7) Whitespace-only or non-int GATEWAY_SCP_PORT fails closed
            for bad_scp_port in ("   ", "abc"):
                with patch.dict(os.environ, _clean_scp_env({"GATEWAY_SCP_PORT": bad_scp_port}), clear=True):
                    rc = provision_gateway_main(["-e", str(env_file_1), "--dry-run"])
                self.assertEqual(rc, EXIT_ERROR)

    def test_scp_remote_secrets_dir_override_ambiguity_and_full_flash(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            fake_home = root / "home"
            (fake_home / ".ssh").mkdir(parents=True)
            ssh_key = fake_home / ".ssh" / "id_ed25519"
            ssh_key.write_text("placeholder", encoding="utf-8")
            build_dir = _create_gateway_build_dir(root)

            env_file = root / ".env.gateway"
            env_file.write_text(
                "\n".join(
                    [
                        "GATEWAY_ID=gw-a",
                        "PROVISION_PORT=/dev/ttyUSB0",
                        f"GATEWAY_BUILD_DIR={build_dir}",
                        "GATEWAY_SCP_HOST=192.0.2.50",
                        "GATEWAY_SCP_USER=deploy",
                        "GATEWAY_SCP_PORT=2222",
                        "GATEWAY_SCP_IDENTITY=~/.ssh/id_ed25519",
                        "GATEWAY_SCP_REMOTE_SECRETS_DIR=~/deploy/secrets",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            # Ambiguity: combining --scp-remote-secrets-dir and --scp-remote-dir fails closed
            with patch.dict(os.environ, _clean_scp_env({"HOME": str(fake_home)}), clear=True):
                rc_ambig = provision_gateway_main(
                    ["-e", str(env_file), "--scp-remote-dir", "/srv/flat", "--dry-run"]
                )
            self.assertEqual(rc_ambig, EXIT_ERROR)

            # Override ca-dir / client-dir alongside --scp-remote-secrets-dir
            with (
                patch.dict(os.environ, _clean_scp_env({"HOME": str(fake_home)}), clear=True),
                self.assertLogs("provision_gateway", level="INFO") as logs,
            ):
                rc_override = provision_gateway_main(
                    [
                        "-e",
                        str(env_file),
                        "--scp-remote-ca-dir",
                        "~/custom/ca",
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc_override, EXIT_SUCCESS)
            joined = "\n".join(logs.output)
            self.assertIn("deploy@192.0.2.50:custom/ca/ca.crt", joined)
            self.assertIn("deploy@192.0.2.50:deploy/secrets/clients/gw-a.crt", joined)

            # Full-flash 1-command run from -e .env.gateway
            ca_pem = make_synthetic_pem("CERTIFICATE", 350)
            cert_pem = make_synthetic_pem("CERTIFICATE", 350)
            key_pem = make_synthetic_pem("PRIVATE " + "KEY", 450)
            scp_cmds: list[list[str]] = []
            flash_cmds: list[list[str]] = []

            def fake_run(cmd, **kwargs):
                if Path(cmd[0]).name == "scp":
                    scp_cmds.append(cmd)
                    dest = Path(cmd[-1])
                    if dest.name == "ca.crt":
                        dest.write_bytes(ca_pem)
                    elif dest.name == "gw-a.crt":
                        dest.write_bytes(cert_pem)
                    elif dest.name == "gw-a.key":
                        dest.write_bytes(key_pem)
                    return MagicMock(returncode=0, stdout="", stderr="")
                flash_cmds.append(cmd)
                return MagicMock(returncode=0, stdout="OK", stderr="")

            with (
                patch.dict(os.environ, _clean_scp_env({"HOME": str(fake_home)}), clear=True),
                patch("tools.provisioning.provision_gateway.shutil.which", return_value="/usr/bin/scp"),
                patch("tools.provisioning.provision_gateway.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_gateway.subprocess.run", side_effect=fake_run),
            ):
                rc_flash = provision_gateway_main(["-e", str(env_file), "--skip-cn-check"])

            self.assertEqual(rc_flash, EXIT_SUCCESS)
            self.assertEqual(len(scp_cmds), 3)
            self.assertEqual(scp_cmds[0][-2], "deploy@192.0.2.50:deploy/secrets/broker/ca.crt")
            self.assertEqual(scp_cmds[1][-2], "deploy@192.0.2.50:deploy/secrets/clients/gw-a.crt")
            self.assertEqual(scp_cmds[2][-2], "deploy@192.0.2.50:deploy/secrets/clients/gw-a.key")
            for cmd in scp_cmds:
                self.assertIn("-i", cmd)
                self.assertIn(str(ssh_key.resolve()), cmd)
            self.assertEqual(len(flash_cmds), 1)
            self.assertIn("/dev/ttyUSB0", flash_cmds[0])

    def test_local_cert_dir_structured_flat_ambiguity_symlinks_and_full_flash(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_dir = _create_gateway_build_dir(root)
            structured_dir = _create_local_cert_tree(root, gateway_id="gw-a", structured=True)
            flat_dir = _create_local_cert_tree(root, gateway_id="gw-a", structured=False)

            # Structured resolution
            s_ca, s_cert, s_key = resolve_local_cert_dir(structured_dir, "gw-a")
            self.assertEqual(s_ca, (structured_dir / "broker" / "ca.crt").resolve())
            self.assertEqual(s_cert, (structured_dir / "clients" / "gw-a.crt").resolve())
            self.assertEqual(s_key, (structured_dir / "clients" / "gw-a.key").resolve())

            # Flat resolution
            f_ca, f_cert, f_key = resolve_local_cert_dir(flat_dir, "gw-a")
            self.assertEqual(f_ca, (flat_dir / "ca.crt").resolve())
            self.assertEqual(f_cert, (flat_dir / "gw-a.crt").resolve())
            self.assertEqual(f_key, (flat_dir / "gw-a.key").resolve())

            # Dry-run via local --cert-dir (structured and flat)
            with patch.dict(os.environ, _clean_scp_env(), clear=True):
                rc_s = provision_gateway_main(
                    ["-g", "gw-a", "--cert-dir", str(structured_dir), "-b", str(build_dir), "--skip-cn-check", "--dry-run"]
                )
                rc_f = provision_gateway_main(
                    ["-g", "gw-a", "--cert-dir", str(flat_dir), "--skip-cn-check", "--dry-run"]
                )
            self.assertEqual(rc_s, EXIT_SUCCESS)
            self.assertEqual(rc_f, EXIT_SUCCESS)

            # Full-flash via GATEWAY_CERT_DIR from env-file
            env_file = root / "local.env"
            env_file.write_text(
                f"GATEWAY_ID=gw-a\nGATEWAY_CERT_DIR={structured_dir}\nGATEWAY_BUILD_DIR={build_dir}\nPROVISION_PORT=/dev/ttyUSB0\n",
                encoding="utf-8",
            )
            with (
                patch.dict(os.environ, _clean_scp_env(), clear=True),
                patch("tools.provisioning.provision_gateway.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_gateway.subprocess.run", return_value=MagicMock(returncode=0, stdout="OK", stderr="")) as mock_run,
            ):
                rc_flash = provision_gateway_main(["-e", str(env_file), "--skip-cn-check"])
            self.assertEqual(rc_flash, EXIT_SUCCESS)
            mock_run.assert_called_once()
            self.assertIn("write_flash", mock_run.call_args[0][0])

            # Ambiguous directory containing BOTH structured and flat bundles fails closed
            both_dir = root / "both_layouts"
            (both_dir / "broker").mkdir(parents=True)
            (both_dir / "clients").mkdir(parents=True)
            for p in (
                both_dir / "broker" / "ca.crt",
                both_dir / "clients" / "gw-a.crt",
                both_dir / "ca.crt",
                both_dir / "gw-a.crt",
            ):
                p.write_bytes(make_synthetic_pem("CERTIFICATE", 250))
            for p in (both_dir / "clients" / "gw-a.key", both_dir / "gw-a.key"):
                p.write_bytes(make_synthetic_pem("PRIVATE " + "KEY", 250))
            with self.assertRaises(ProvisioningError):
                resolve_local_cert_dir(both_dir, "gw-a")

            # Missing file or missing directory fails closed
            with self.assertRaises(ProvisioningError):
                resolve_local_cert_dir(root / "nonexistent_dir", "gw-a")
            with self.assertRaises(ProvisioningError):
                resolve_local_cert_dir(structured_dir, "gw-missing")

            # Symlink on broker/, clients/, or cert file fails closed
            sym_root = root / "sym_broker_dir"
            sym_root.mkdir()
            (sym_root / "broker").symlink_to(structured_dir / "broker")
            (sym_root / "clients").mkdir()
            (sym_root / "clients" / "gw-a.crt").write_bytes(make_synthetic_pem("CERTIFICATE", 250))
            (sym_root / "clients" / "gw-a.key").write_bytes(make_synthetic_pem("PRIVATE " + "KEY", 250))
            with self.assertRaises(ProvisioningError):
                resolve_local_cert_dir(sym_root, "gw-a")

            sym_file_dir = root / "sym_file_dir"
            sym_file_dir.mkdir()
            (sym_file_dir / "ca.crt").write_bytes(make_synthetic_pem("CERTIFICATE", 250))
            (sym_file_dir / "gw-a.crt").write_bytes(make_synthetic_pem("CERTIFICATE", 250))
            (sym_file_dir / "gw-a.key").symlink_to(flat_dir / "gw-a.key")
            with self.assertRaises(ProvisioningError):
                resolve_local_cert_dir(sym_file_dir, "gw-a")

            # Symlink on explicit --client-key fails closed
            with patch.dict(os.environ, _clean_scp_env(), clear=True):
                rc_sym = provision_gateway_main(
                    [
                        "-g",
                        "gw-a",
                        "--ca-cert",
                        str(flat_dir / "ca.crt"),
                        "--client-cert",
                        str(flat_dir / "gw-a.crt"),
                        "--client-key",
                        str(sym_file_dir / "gw-a.key"),
                        "--skip-cn-check",
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc_sym, EXIT_ERROR)

            # Ambiguity: explicit CLI --cert-dir + --ca-cert fails closed
            with patch.dict(os.environ, _clean_scp_env(), clear=True):
                rc_cli_ambig = provision_gateway_main(
                    [
                        "-g",
                        "gw-a",
                        "--cert-dir",
                        str(structured_dir),
                        "--ca-cert",
                        str(flat_dir / "ca.crt"),
                        "--client-cert",
                        str(flat_dir / "gw-a.crt"),
                        "--client-key",
                        str(flat_dir / "gw-a.key"),
                        "--skip-cn-check",
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc_cli_ambig, EXIT_ERROR)

            # Ambiguity: env GATEWAY_CERT_DIR + GATEWAY_CA_CERT fails closed
            with patch.dict(
                os.environ,
                _clean_scp_env(
                    {
                        "GATEWAY_CERT_DIR": str(structured_dir),
                        "GATEWAY_CA_CERT": str(flat_dir / "ca.crt"),
                        "GATEWAY_CLIENT_CERT": str(flat_dir / "gw-a.crt"),
                        "GATEWAY_CLIENT_KEY": str(flat_dir / "gw-a.key"),
                    }
                ),
                clear=True,
            ):
                rc_env_ambig = provision_gateway_main(["-g", "gw-a", "--skip-cn-check", "--dry-run"])
            self.assertEqual(rc_env_ambig, EXIT_ERROR)

    def test_backward_compatibility_and_env_cert_source_ambiguity(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            flat_dir = _create_local_cert_tree(root, gateway_id="gw-a", structured=False)
            fw_bin = root / "gateway_master.bin"
            fw_bin.write_bytes(b"\x55" * 1024)

            # CLI explicit local certs override env GATEWAY_SCP_HOST and GATEWAY_CERT_DIR (backward compat)
            with patch.dict(
                os.environ,
                _clean_scp_env(
                    {
                        "GATEWAY_SCP_HOST": "192.0.2.50",
                        "GATEWAY_SCP_REMOTE_DIR": "/srv/certs",
                        "GATEWAY_CERT_DIR": str(flat_dir),
                        "GATEWAY_FIRMWARE_BIN": str(fw_bin),
                    }
                ),
                clear=True,
            ):
                rc = provision_gateway_main(
                    [
                        "--gateway-id",
                        "gw-a",
                        "--ca-cert",
                        str(flat_dir / "ca.crt"),
                        "--client-cert",
                        str(flat_dir / "gw-a.crt"),
                        "--client-key",
                        str(flat_dir / "gw-a.key"),
                        "--skip-cn-check",
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc, EXIT_SUCCESS)

            # Env combining GATEWAY_SCP_HOST + GATEWAY_CA_CERT fails closed
            with patch.dict(
                os.environ,
                _clean_scp_env(
                    {
                        "GATEWAY_SCP_HOST": "192.0.2.50",
                        "GATEWAY_SCP_REMOTE_DIR": "/srv/certs",
                        "GATEWAY_CA_CERT": str(flat_dir / "ca.crt"),
                        "GATEWAY_CLIENT_CERT": str(flat_dir / "gw-a.crt"),
                        "GATEWAY_CLIENT_KEY": str(flat_dir / "gw-a.key"),
                    }
                ),
                clear=True,
            ):
                rc_ambig = provision_gateway_main(["--dry-run", "--skip-cn-check"])
            self.assertEqual(rc_ambig, EXIT_ERROR)

            # Partial explicit certs in env fail closed
            with patch.dict(
                os.environ,
                _clean_scp_env({"GATEWAY_CA_CERT": str(flat_dir / "ca.crt")}),
                clear=True,
            ):
                rc_partial = provision_gateway_main(["--dry-run", "--skip-cn-check"])
            self.assertEqual(rc_partial, EXIT_ERROR)


if __name__ == "__main__":
    unittest.main()
