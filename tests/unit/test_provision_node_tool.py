"""Unit Test Suite for Sensor Node Provisioning & Flashing CLI Tool.

Verifies:
  1. Cryptographic CSPRNG 256-bit key generation, validation, and in-memory zeroization.
  2. ESP-IDF v6.1 NVS partition CSV descriptor and binary synthesis (pure-Python vs IDF tool).
  3. Backend REST API registration, payload serialization, headers, retry backoff, and 409 Conflict abort.
  4. esptool output parsing and flashing command synthesis.
  5. End-to-end CLI workflows in --dry-run mode, return codes, and artifact cleanup.
  6. Masked logging and zero plaintext secret disclosure.
"""

from __future__ import annotations

import http.server
import io
import json
import logging
import math
from pathlib import Path
import os
import re
import shutil
import stat
import struct
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, patch
import urllib.error
import urllib.request
import zlib
import sys

# Ensure repo root is in sys.path
_repo_root = Path(__file__).resolve().parent.parent.parent
if str(_repo_root) not in sys.path:
    sys.path.insert(0, str(_repo_root))

from tools.provisioning.nvs_generator import (
    BITMAP_SIZE,
    CHUNK_ANY,
    DEFAULT_PARTITION_SIZE,
    ENTRY_SIZE,
    ENTRY_STATE_ERASED,
    HEADER_SIZE,
    ITEM_TYPE_BLOB,
    ITEM_TYPE_BLOB_DATA,
    ITEM_TYPE_BLOB_IDX,
    ITEM_TYPE_U8,
    ITEM_TYPE_U32,
    NVS_VERSION_V2,
    PAGE_SIZE,
    PAGE_STATE_ACTIVE,
    PAGE_STATE_CORRUPT,
    PAGE_STATE_FULL,
    NVSSecInspectionResult,
    NVSV2PartitionWriter,
    generate_nvs_csv,
    inspect_nvs_sec_partition,
    synthesize_gateway_tls_partition,
    synthesize_nvs_partition,
    validate_key,
    validate_mac,
)
from tools.provisioning.provision_node import (
    ALLOWED_ENV_FILE_KEYS,
    DEFAULT_BACKEND_URL,
    DEFAULT_NETWORK_ID,
    EXIT_CONFLICT,
    EXIT_ERROR,
    EXIT_SUCCESS,
    MAX_BACKEND_RESPONSE_BYTES,
    MAX_BEARER_TOKEN_LEN,
    DeviceAlreadyProvisionedError,
    FlashImageSpec,
    ProvisioningConfig,
    ProvisioningError,
    _parse_bool_flag,
    _scrub_secret,
    _validate_bearer_token,
    build_parser,
    config_from_args,
    find_esptool_path,
    flash_device,
    generate_csprng_key_bytes,
    generate_synthetic_mac,
    inspect_device_nvs_sec,
    load_provision_env_file,
    login_with_backend,
    mask_secret,
    parse_flasher_args,
    parse_mac_from_esptool_output,
    read_chip_mac,
    read_nvs_partition,
    register_device_with_backend,
    resolve_full_flash_images,
    resolve_login_password,
    run_provisioning,
    secure_wipe_file,
    validate_backend_url,
    validate_no_segment_overlaps,
    validate_safe_binary_path,
    zeroize_memory,
)


class TestKeyGenerationAndValidation(unittest.TestCase):
    """Test CSPRNG key generation, entropy, and memory zeroization."""

    def test_key_length_and_mutability(self):
        key = generate_csprng_key_bytes()
        self.assertIsInstance(key, bytearray)
        self.assertEqual(len(key), 32)
        # Verify not all zeros
        self.assertNotEqual(bytes(key), b"\x00" * 32)

    def test_key_entropy_and_uniqueness(self):
        keys = [bytes(generate_csprng_key_bytes()) for _ in range(50)]
        # Uniqueness
        self.assertEqual(len(set(keys)), 50)

        # Shannon entropy check on aggregated key material
        sample = b"".join(keys)
        counts = [sample.count(bytes([b])) for b in range(256)]
        entropy = -sum((c / len(sample)) * math.log2(c / len(sample)) for c in counts if c > 0)
        # For ideal random bytes, entropy ~ 8.0 bits/byte; require > 7.5
        self.assertGreater(entropy, 7.5)

    def test_zeroize_memory(self):
        buf = bytearray(b"\xaa" * 32)
        zeroize_memory(buf)
        self.assertEqual(bytes(buf), b"\x00" * 32)

    def test_validate_mac(self):
        # Normal 12-hex
        self.assertEqual(validate_mac("001122334455"), "001122334455")
        # Colons and dashes
        self.assertEqual(validate_mac("00:11:22:33:44:55"), "001122334455")
        self.assertEqual(validate_mac("AA-BB-CC-DD-EE-FF"), "aabbccddeeff")
        # Invalid lengths
        with self.assertRaises(ValueError):
            validate_mac("00112233445")
        with self.assertRaises(ValueError):
            validate_mac("00112233445566")
        # Invalid hex
        with self.assertRaises(ValueError):
            validate_mac("0011223344ZZ")

    def test_validate_key(self):
        valid = "a" * 64
        self.assertEqual(validate_key(valid), valid)
        # Uppercase converted to lower
        self.assertEqual(validate_key("A" * 64), valid)
        # Invalid length
        with self.assertRaises(ValueError):
            validate_key("a" * 63)
        with self.assertRaises(ValueError):
            validate_key("a" * 65)
        # Invalid hex
        with self.assertRaises(ValueError):
            validate_key("g" * 64)

    def test_generate_synthetic_mac(self):
        mac = generate_synthetic_mac()
        self.assertEqual(len(mac), 12)
        self.assertTrue(mac.startswith("02"))
        # Validate hex
        int(mac, 16)


class TestNVSDescriptorAndBinaryGeneration(unittest.TestCase):
    """Test NVS CSV formatting and byte-exact binary synthesis."""

    def setUp(self):
        self.mac = "001122334455"
        self.k_join = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
        self.k_beacon = "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f"

    def test_generate_nvs_csv(self):
        csv_text = generate_nvs_csv(
            device_mac=self.mac,
            k_join_hex=self.k_join,
            join_counter=0,
            k_beacon_hex=self.k_beacon,
        )
        lines = [line.strip() for line in csv_text.splitlines() if line.strip()]
        self.assertEqual(lines[0], "key,type,encoding,value")
        self.assertEqual(lines[1], "nvs_sec,namespace,,")
        self.assertIn(f"device_mac,data,hex2bin,{self.mac}", lines)
        self.assertIn(f"k_join,data,hex2bin,{self.k_join}", lines)
        self.assertIn("join_counter,data,u32,0", lines)
        self.assertIn(f"k_beacon,data,hex2bin,{self.k_beacon}", lines)

    def test_nvs_partition_size_validation(self):
        # Not a multiple of 4096
        with self.assertRaises(ValueError):
            NVSV2PartitionWriter(partition_size=4000)
        # Too small (< 3 pages = 12288 bytes)
        with self.assertRaises(ValueError):
            NVSV2PartitionWriter(partition_size=8192)

    def test_nvs_binary_layout(self):
        writer = NVSV2PartitionWriter(partition_size=0x6000)
        bin_data = writer.synthesize_credentials_partition(
            device_mac=self.mac,
            k_join_hex=self.k_join,
            join_counter=42,
            k_beacon_hex=self.k_beacon,
        )
        self.assertEqual(len(bin_data), 0x6000)

        # Page 0 Header validation
        state, seq_num = struct.unpack_from("<II", bin_data, 0)
        self.assertEqual(state, PAGE_STATE_ACTIVE)
        self.assertEqual(seq_num, 0)
        version = bin_data[8]
        self.assertEqual(version, NVS_VERSION_V2)

        # Header CRC32 check
        header_crc = struct.unpack_from("<I", bin_data, 28)[0]
        expected_header_crc = zlib.crc32(bin_data[4:28], 0xFFFFFFFF) & 0xFFFFFFFF
        self.assertEqual(header_crc, expected_header_crc)

        # Bitmap array at offset 32: 32 bytes
        bitmap = bin_data[32:64]
        # First 2 bytes should be 0xAA (slots 0..7 active)
        self.assertEqual(bitmap[0], 0xAA)
        self.assertEqual(bitmap[1], 0xAA)
        # Third byte should be 0xEA (slots 8..10 active, slot 11 empty)
        self.assertEqual(bitmap[2], 0xEA)
        # Remaining bitmap bytes should be 0xFF
        self.assertEqual(bitmap[3:], b"\xff" * 29)

        # Entry 0: Namespace 'nvs_sec' at offset 64
        e0 = bin_data[64:96]
        self.assertEqual(e0[0], 0)  # ns_index
        self.assertEqual(e0[1], ITEM_TYPE_U8)  # type
        self.assertEqual(e0[2], 1)  # span
        self.assertEqual(e0[3], 0xFF)  # chunk_index
        self.assertTrue(e0[8:24].startswith(b"nvs_sec\x00"))
        self.assertEqual(e0[24], 1)  # assigned ns_index = 1

        # Entry 7: Primitive join_counter at offset 64 + 7*32 = 288
        e7 = bin_data[288:320]
        self.assertEqual(e7[0], 1)  # ns_index = 1
        self.assertEqual(e7[1], ITEM_TYPE_U32)
        self.assertEqual(e7[2], 1)
        self.assertTrue(e7[8:24].startswith(b"join_counter\x00"))
        jc_val = struct.unpack_from("<I", e7, 24)[0]
        self.assertEqual(jc_val, 42)

        # Empty pages check (pages 1 to 5)
        for p in range(1, 6):
            page_bytes = bin_data[p * PAGE_SIZE : (p + 1) * PAGE_SIZE]
            self.assertEqual(page_bytes, b"\xff" * PAGE_SIZE)

    def test_synthesize_nvs_partition_file_writing(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            csv_path = Path(tmpdir) / "test.csv"
            bin_path = Path(tmpdir) / "test.bin"
            data = synthesize_nvs_partition(
                device_mac=self.mac,
                k_join_hex=self.k_join,
                join_counter=0,
                k_beacon_hex=self.k_beacon,
                output_bin=bin_path,
                output_csv=csv_path,
            )
            self.assertTrue(csv_path.is_file())
            self.assertTrue(bin_path.is_file())
            self.assertEqual(len(data), 0x6000)
            self.assertEqual(bin_path.stat().st_size, 0x6000)


class TestBackendRegistration(unittest.TestCase):
    """Test Backend REST API registration, payload formatting, retries, and error handling."""

    def setUp(self):
        self.backend_url = "http://backend.internal:8080"
        self.mac = "001122334455"
        self.k_join = "00" * 32

    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_successful_registration_201(self, mock_urlopen):
        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps(
            {
                "device_mac": self.mac,
                "network_id": 1,
                "generation": 1,
                "status": "ACTIVE",
                "created_at": "2026-11-08T00:00:00Z",
            }
        ).encode("utf-8")
        mock_urlopen.return_value.__enter__.return_value = mock_response

        res = register_device_with_backend(
            backend_url=self.backend_url,
            network_id=1,
            device_mac=self.mac,
            k_join_hex=self.k_join,
            generation=1,
            initial_join_counter=0,
            token="admin-token-secret",
        )
        self.assertEqual(res["status"], "ACTIVE")
        self.assertEqual(res["device_mac"], self.mac)

        # Inspect request
        req = mock_urlopen.call_args[0][0]
        self.assertEqual(req.get_method(), "POST")
        self.assertEqual(req.full_url, "http://backend.internal:8080/api/v1/devices/provision")
        self.assertEqual(req.get_header("Authorization"), "Bearer admin-token-secret")
        payload = json.loads(req.data.decode("utf-8"))
        self.assertEqual(payload["device_mac"], self.mac)
        self.assertEqual(payload["k_join"], self.k_join)
        self.assertEqual(payload["network_id"], 1)

    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_conflict_409_aborts_immediately(self, mock_urlopen):
        http_error = urllib.error.HTTPError(
            url="http://backend/api/v1/devices/provision",
            code=409,
            msg="Conflict",
            hdrs={},
            fp=io.BytesIO(b'{"code": "CONFLICT", "message": "device already provisioned"}'),
        )
        mock_urlopen.side_effect = http_error

        with self.assertRaises(DeviceAlreadyProvisionedError) as ctx:
            register_device_with_backend(
                backend_url=self.backend_url,
                network_id=1,
                device_mac=self.mac,
                k_join_hex=self.k_join,
            )
        self.assertIn("already provisioned", str(ctx.exception))
        # 409 must not be retried: call count must be 1
        self.assertEqual(mock_urlopen.call_count, 1)

    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_bad_request_400_aborts_immediately(self, mock_urlopen):
        http_error = urllib.error.HTTPError(
            url="http://backend/api/v1/devices/provision",
            code=400,
            msg="Bad Request",
            hdrs={},
            fp=io.BytesIO(b'{"code": "INVALID_INPUT", "message": "invalid mac"}'),
        )
        mock_urlopen.side_effect = http_error

        with self.assertRaises(ProvisioningError) as ctx:
            register_device_with_backend(
                backend_url=self.backend_url,
                network_id=1,
                device_mac=self.mac,
                k_join_hex=self.k_join,
            )
        self.assertIn("status 400", str(ctx.exception))
        self.assertEqual(mock_urlopen.call_count, 1)

    @patch("time.sleep")
    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_retry_on_transient_failure_then_success(self, mock_urlopen, mock_sleep):
        # Attempt 1: 500 Internal Error, Attempt 2: 201 Success
        http_error = urllib.error.HTTPError(
            url="http://backend/api/v1/devices/provision",
            code=500,
            msg="Internal Error",
            hdrs={},
            fp=io.BytesIO(b'{"code": "INTERNAL_ERROR"}'),
        )
        mock_ok = MagicMock()
        mock_ok.__enter__.return_value.read.return_value = json.dumps({"status": "ACTIVE"}).encode("utf-8")

        mock_urlopen.side_effect = [http_error, mock_ok]

        res = register_device_with_backend(
            backend_url=self.backend_url,
            network_id=1,
            device_mac=self.mac,
            k_join_hex=self.k_join,
            max_retries=3,
        )
        self.assertEqual(res["status"], "ACTIVE")
        self.assertEqual(mock_urlopen.call_count, 2)
        mock_sleep.assert_called_once_with(0.5)

    def test_mock_backend_mode(self):
        res = register_device_with_backend(
            backend_url="",
            network_id=1,
            device_mac=self.mac,
            k_join_hex=self.k_join,
            mock_mode=True,
            mock_status=201,
        )
        self.assertEqual(res["status"], "ACTIVE")

        with self.assertRaises(DeviceAlreadyProvisionedError):
            register_device_with_backend(
                backend_url="",
                network_id=1,
                device_mac=self.mac,
                k_join_hex=self.k_join,
                mock_mode=True,
                mock_status=409,
            )


class TestEsptoolIntegration(unittest.TestCase):
    """Test parsing MAC addresses from esptool output and command validation."""

    def test_parse_mac_various_formats(self):
        output_colon = "Connecting.....\nDetecting chip type... ESP32\nMAC: 24:0a:c4:01:02:03\nUploading stub..."
        self.assertEqual(parse_mac_from_esptool_output(output_colon), "240ac4010203")

        output_dash = "Chip is ESP32-D0WD-V3\nMAC: A0-B7-65-12-34-56\nFeatures: WiFi, BT"
        self.assertEqual(parse_mac_from_esptool_output(output_dash), "a0b765123456")

        output_spaces = "MAC: 00 11 22 33 44 55\n"
        self.assertEqual(parse_mac_from_esptool_output(output_spaces), "001122334455")

    def test_parse_mac_invalid_raises(self):
        with self.assertRaises(ProvisioningError):
            parse_mac_from_esptool_output("Connecting... No MAC found in output.")


class TestCLIWorkflowAndArtifacts(unittest.TestCase):
    """Test CLI argument parsing, dry-run execution, and secure artifact handling."""

    def test_argument_parser_help(self):
        parser = build_parser()
        with io.StringIO() as buf, patch("sys.stdout", buf):
            try:
                parser.parse_args(["--help"])
            except SystemExit as exc:
                self.assertEqual(exc.code, 0)
            self.assertIn("Factory Flashing & NVS K_JOIN Provisioning", buf.getvalue())

    def test_dry_run_mock_backend_success(self):
        parser = build_parser()
        args = parser.parse_args(["--dry-run", "--mock-backend", "--mac", "001122334455"])
        config = ProvisioningConfig(
            port=args.port,
            baud=args.baud,
            backend_url=args.backend_url,
            token=args.token,
            network_id=args.network_id,
            mac=args.mac,
            dry_run=args.dry_run,
            mock_backend=args.mock_backend,
            mock_backend_status=args.mock_backend_status,
        )
        code = run_provisioning(config)
        self.assertEqual(code, EXIT_SUCCESS)

    def test_dry_run_mock_backend_conflict_exit_code(self):
        parser = build_parser()
        args = parser.parse_args(
            [
                "--dry-run",
                "--mock-backend",
                "--mock-backend-status",
                "409",
                "--mac",
                "001122334455",
            ]
        )
        config = ProvisioningConfig(
            port=args.port,
            baud=args.baud,
            backend_url=args.backend_url,
            token=args.token,
            network_id=args.network_id,
            mac=args.mac,
            dry_run=args.dry_run,
            mock_backend=args.mock_backend,
            mock_backend_status=args.mock_backend_status,
        )
        code = run_provisioning(config)
        self.assertEqual(code, EXIT_CONFLICT)

    def test_secure_wipe_file(self):
        with tempfile.NamedTemporaryFile(delete=False) as f:
            f.write(b"secret_key_material_bytes")
            tmp_path = Path(f.name)

        self.assertTrue(tmp_path.is_file())
        secure_wipe_file(tmp_path)
        self.assertFalse(tmp_path.exists())

    def test_secure_wipe_file_refuses_symlink_and_preserves_target(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            victim = root / "victim.txt"
            victim.write_bytes(b"DO_NOT_WIPE_VICTIM")
            link = root / "secret_link.bin"
            link.symlink_to(victim)

            with self.assertLogs("provision_node", level="WARNING") as logs:
                secure_wipe_file(link)

            self.assertTrue(link.is_symlink())
            self.assertTrue(victim.is_file())
            self.assertEqual(victim.read_bytes(), b"DO_NOT_WIPE_VICTIM")
            self.assertTrue(any("symlink" in msg.lower() for msg in logs.output))

    def test_run_provisioning_rejects_preexisting_symlink_artifact_without_touching_victim(self):
        for artifact_name in ("nvs_credentials_001122334455.bin", "nvs_sec_001122334455.csv"):
            with tempfile.TemporaryDirectory() as tmpdir:
                root = Path(tmpdir)
                outdir = root / "out"
                outdir.mkdir()
                victim = root / "victim.dat"
                victim.write_bytes(b"PRECIOUS_VICTIM_CONTENT")
                sym_artifact = outdir / artifact_name
                sym_artifact.symlink_to(victim)

                config = ProvisioningConfig(
                    port=None,
                    dry_run=True,
                    mock_backend=True,
                    mac="001122334455",
                    outdir=outdir,
                    keep_artifacts=False,
                )
                code = run_provisioning(config)

                self.assertEqual(code, EXIT_ERROR)
                self.assertTrue(sym_artifact.is_symlink())
                self.assertEqual(victim.read_bytes(), b"PRECIOUS_VICTIM_CONTENT")

    def test_artifacts_retained_with_flag(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            outdir = Path(tmpdir) / "artifacts"
            config = ProvisioningConfig(
                port=None,
                dry_run=True,
                mock_backend=True,
                mac="001122334455",
                outdir=outdir,
                keep_artifacts=True,
            )
            code = run_provisioning(config)
            self.assertEqual(code, EXIT_SUCCESS)

            csv_file = outdir / "nvs_sec_001122334455.csv"
            bin_file = outdir / "nvs_credentials_001122334455.bin"
            self.assertTrue(csv_file.is_file())
            self.assertTrue(bin_file.is_file())


class TestSecurityAndMasking(unittest.TestCase):
    """Test masking secrets in logs and preventing leakage."""

    def test_mask_secret(self):
        key = "0123456789abcdef" * 4
        masked = mask_secret(key)
        self.assertNotIn(key, masked)
        self.assertTrue(masked.startswith("0123...cdef"))
        self.assertIn("[REDACTED", masked)

    def test_log_output_contains_no_raw_keys(self):
        k_join_pattern = re.compile(r"[0-9a-f]{64}")
        with self.assertLogs("provision_node", level="INFO") as log_ctx:
            config = ProvisioningConfig(
                port=None,
                dry_run=True,
                mock_backend=True,
                mac="001122334455",
            )
            run_provisioning(config)

            # Check all log records
            for msg in log_ctx.output:
                # Any 64-hex string in log is a leak violation
                matches = k_join_pattern.findall(msg)
                self.assertEqual(matches, [], f"Raw 256-bit key leaked in log: {msg}")


def _create_prebuilt_build_dir(
    root: Path,
    app_name: str = "sensor_node.bin",
    app_size: int = 1024,
    write_flash_args: list[str] | None = None,
    extra_esptool_args: dict | None = None,
    include_core_sections: bool = True,
) -> Path:
    build_dir = root / "build"
    (build_dir / "bootloader").mkdir(parents=True, exist_ok=True)
    (build_dir / "partition_table").mkdir(parents=True, exist_ok=True)
    (build_dir / "bootloader" / "bootloader.bin").write_bytes(b"\xe9" * 512)
    (build_dir / "partition_table" / "partition-table.bin").write_bytes(b"\xaa\x50" * 128)
    (build_dir / app_name).write_bytes(b"\x55" * app_size)

    manifest: dict = {
        "write_flash_args": (
            write_flash_args
            if write_flash_args is not None
            else ["--flash_mode", "dio", "--flash_size", "4MB", "--flash_freq", "40m"]
        ),
        "flash_files": {
            "0x1000": "bootloader/bootloader.bin",
            "0x8000": "partition_table/partition-table.bin",
            "0x10000": app_name,
        },
        "extra_esptool_args": (
            extra_esptool_args
            if extra_esptool_args is not None
            else {"after": "hard_reset", "before": "default_reset", "stub": True, "chip": "esp32"}
        ),
    }
    if include_core_sections:
        manifest["bootloader"] = {"offset": "0x1000", "file": "bootloader/bootloader.bin"}
        manifest["partition-table"] = {"offset": "0x8000", "file": "partition_table/partition-table.bin"}
        manifest["app"] = {"offset": "0x10000", "file": app_name}

    (build_dir / "flasher_args.json").write_text(json.dumps(manifest), encoding="utf-8")
    return build_dir


class TestNVSSecPartitionInspector(unittest.TestCase):
    """Test NVS v2 partition reader/inspector for DEC-SEC-06 protection."""

    def setUp(self):
        self.mac = "aabbccddeeff"
        self.k_join = "11" * 32
        self.k_beacon = "22" * 32

    def test_erased_partition_detected(self):
        img = b"\xff" * DEFAULT_PARTITION_SIZE
        res = inspect_nvs_sec_partition(img)
        self.assertTrue(res.is_erased)
        self.assertEqual(res.valid_nvs_pages, 0)
        self.assertFalse(res.is_provisioned)
        self.assertFalse(res.corrupt_or_unrecognized)

    def test_synthesized_nvs_sec_detected_without_exposing_keys(self):
        img = synthesize_nvs_partition(
            device_mac=self.mac,
            k_join_hex=self.k_join,
            join_counter=42,
            k_beacon_hex=self.k_beacon,
        )
        res = inspect_nvs_sec_partition(img)
        self.assertFalse(res.is_erased)
        self.assertEqual(res.valid_nvs_pages, 1)
        self.assertTrue(res.has_nvs_sec_namespace)
        self.assertTrue(res.has_valid_k_join)
        self.assertTrue(res.is_provisioned)
        self.assertEqual(res.device_mac, self.mac)
        self.assertEqual(res.join_counter, 42)
        self.assertTrue(res.has_k_beacon)
        self.assertFalse(res.corrupt_or_unrecognized)
        # Ensure raw keys are never stored or represented
        self.assertNotIn(self.k_join, repr(res))
        self.assertNotIn(self.k_beacon, repr(res))

    def test_all_zero_k_join_not_considered_provisioned(self):
        img = synthesize_nvs_partition(
            device_mac=self.mac,
            k_join_hex="00" * 32,
            join_counter=0,
            k_beacon_hex="00" * 32,
        )
        res = inspect_nvs_sec_partition(img)
        self.assertTrue(res.has_nvs_sec_namespace)
        self.assertFalse(res.has_valid_k_join)
        self.assertFalse(res.is_provisioned)
        self.assertFalse(res.has_k_beacon)

    def test_non_nvs_sec_partition_not_marked_corrupt_or_provisioned(self):
        cert_pem = ("-----BEGIN " + "CERTIFICATE-----\nQUJDREVGRw==\n-----END " + "CERTIFICATE-----\n").encode()
        key_pem = (
            "-----BEGIN " + "PRIVATE " + "KEY-----\nQUJDREVGRw==\n-----END " + "PRIVATE " + "KEY-----\n"
        ).encode()
        img = synthesize_gateway_tls_partition("gw-a", cert_pem, cert_pem, key_pem)
        res = inspect_nvs_sec_partition(img)
        self.assertFalse(res.is_erased)
        self.assertGreaterEqual(res.valid_nvs_pages, 1)
        self.assertFalse(res.has_nvs_sec_namespace)
        self.assertFalse(res.is_provisioned)
        self.assertFalse(res.corrupt_or_unrecognized)

    def test_corrupt_non_erased_partition_flagged(self):
        img = b"\xde\xad\xbe\xef" * (DEFAULT_PARTITION_SIZE // 4)
        res = inspect_nvs_sec_partition(img)
        self.assertFalse(res.is_erased)
        self.assertEqual(res.valid_nvs_pages, 0)
        self.assertTrue(res.corrupt_or_unrecognized)
        self.assertFalse(res.is_provisioned)

    def test_mixed_valid_non_nvs_sec_page_and_corrupt_page_flagged(self):
        cert_pem = ("-----BEGIN " + "CERTIFICATE-----\nQUJDREVGRw==\n-----END " + "CERTIFICATE-----\n").encode()
        key_pem = (
            "-----BEGIN " + "PRIVATE " + "KEY-----\nQUJDREVGRw==\n-----END " + "PRIVATE " + "KEY-----\n"
        ).encode()
        base_img = synthesize_gateway_tls_partition("gw-a", cert_pem, cert_pem, key_pem)
        # Ensure base_img uses Page 0 and leaves Page 1 erased
        self.assertEqual(base_img[PAGE_SIZE : 2 * PAGE_SIZE], b"\xff" * PAGE_SIZE)

        writer = NVSV2PartitionWriter(partition_size=DEFAULT_PARTITION_SIZE)

        # Case A: Page 1 has PAGE_STATE_CORRUPT header
        img_corrupt_state = bytearray(base_img)
        img_corrupt_state[PAGE_SIZE : PAGE_SIZE + 32] = writer._build_page_header(1, state=PAGE_STATE_CORRUPT)
        res_a = inspect_nvs_sec_partition(img_corrupt_state)
        self.assertEqual(res_a.valid_nvs_pages, 1)
        self.assertFalse(res_a.is_provisioned)
        self.assertTrue(res_a.corrupt_or_unrecognized)

        # Case B: Page 1 has PAGE_STATE_ACTIVE but bad header CRC32
        img_bad_crc = bytearray(base_img)
        bad_hdr = bytearray(writer._build_page_header(1, state=PAGE_STATE_ACTIVE))
        bad_hdr[28] ^= 0xFF
        img_bad_crc[PAGE_SIZE : PAGE_SIZE + 32] = bad_hdr
        res_b = inspect_nvs_sec_partition(img_bad_crc)
        self.assertEqual(res_b.valid_nvs_pages, 1)
        self.assertFalse(res_b.is_provisioned)
        self.assertTrue(res_b.corrupt_or_unrecognized)

        # Case C: Page 1 has random non-0xFF bytes
        img_random = bytearray(base_img)
        img_random[PAGE_SIZE : 2 * PAGE_SIZE] = b"\xde\xad\xbe\xef" * (PAGE_SIZE // 4)
        res_c = inspect_nvs_sec_partition(img_random)
        self.assertEqual(res_c.valid_nvs_pages, 1)
        self.assertFalse(res_c.is_provisioned)
        self.assertTrue(res_c.corrupt_or_unrecognized)

    def test_multipage_wear_leveling_newer_seq_wins(self):
        writer = NVSV2PartitionWriter(partition_size=DEFAULT_PARTITION_SIZE)
        # Page 0: seq_num=0 (FULL) with join_counter=5
        page0_part = bytearray(
            writer.synthesize_credentials_partition(
                device_mac=self.mac,
                k_join_hex=self.k_join,
                join_counter=5,
                k_beacon_hex=self.k_beacon,
            )
        )
        page0 = bytearray(page0_part[0:PAGE_SIZE])
        struct.pack_into("<I", page0, 0, PAGE_STATE_FULL)
        page0[0:32] = writer._build_page_header(seq_num=0, state=PAGE_STATE_FULL)

        # Page 1: seq_num=1 (ACTIVE) with updated join_counter=17
        jc_data = bytearray(b"\xff" * 8)
        struct.pack_into("<I", jc_data, 0, 17)
        e_jc = writer._pack_entry_header(1, ITEM_TYPE_U32, 1, CHUNK_ANY, "join_counter", bytes(jc_data))
        page1 = writer._finalize_page(1, [e_jc], writer._build_page_header(seq_num=1, state=PAGE_STATE_ACTIVE))

        # Place newer page first in flash to confirm seq_num ordering (not physical page order)
        combined = bytearray(b"\xff" * DEFAULT_PARTITION_SIZE)
        combined[0:PAGE_SIZE] = page1
        combined[PAGE_SIZE : 2 * PAGE_SIZE] = page0

        res = inspect_nvs_sec_partition(combined)
        self.assertEqual(res.valid_nvs_pages, 2)
        self.assertTrue(res.is_provisioned)
        self.assertEqual(res.join_counter, 17)
        self.assertEqual(res.device_mac, self.mac)

    def test_v1_blob_k_join_supported(self):
        writer = NVSV2PartitionWriter(partition_size=DEFAULT_PARTITION_SIZE)
        k_join_bytes = bytes.fromhex(self.k_join)
        entries = [
            writer._pack_entry_header(0, ITEM_TYPE_U8, 1, CHUNK_ANY, "nvs_sec", bytes([1]) + b"\xff" * 7),
        ]
        hdr_data = bytearray(b"\xff" * 8)
        struct.pack_into("<H", hdr_data, 0, len(k_join_bytes))
        struct.pack_into("<I", hdr_data, 4, writer._crc32(k_join_bytes))
        entries.append(writer._pack_entry_header(1, ITEM_TYPE_BLOB, 2, CHUNK_ANY, "k_join", bytes(hdr_data)))
        entries.append(k_join_bytes)
        page0 = writer._finalize_page(0, entries, writer._build_page_header(0, PAGE_STATE_ACTIVE))
        img = page0 + b"\xff" * (DEFAULT_PARTITION_SIZE - PAGE_SIZE)

        res = inspect_nvs_sec_partition(img)
        self.assertTrue(res.is_provisioned)
        self.assertTrue(res.has_valid_k_join)

    def test_invalid_partition_length_raises(self):
        with self.assertRaises(ValueError):
            inspect_nvs_sec_partition(b"\xff" * 100)
        with self.assertRaises(ValueError):
            inspect_nvs_sec_partition(b"")

    def test_erased_entries_skipped_and_same_page_update_wins(self):
        writer = NVSV2PartitionWriter(partition_size=DEFAULT_PARTITION_SIZE)
        jc_old = bytearray(b"\xff" * 8)
        struct.pack_into("<I", jc_old, 0, 5)
        jc_new = bytearray(b"\xff" * 8)
        struct.pack_into("<I", jc_new, 0, 29)
        entries = [
            writer._pack_entry_header(0, ITEM_TYPE_U8, 1, CHUNK_ANY, "nvs_sec", bytes([1]) + b"\xff" * 7),
            writer._pack_entry_header(1, ITEM_TYPE_U32, 1, CHUNK_ANY, "join_counter", bytes(jc_old)),
            writer._pack_entry_header(1, ITEM_TYPE_U32, 1, CHUNK_ANY, "join_counter", bytes(jc_new)),
        ]
        k_join_bytes = bytes.fromhex(self.k_join)
        hdr_data = bytearray(b"\xff" * 8)
        struct.pack_into("<H", hdr_data, 0, len(k_join_bytes))
        struct.pack_into("<I", hdr_data, 4, writer._crc32(k_join_bytes))
        entries.append(writer._pack_entry_header(1, ITEM_TYPE_BLOB, 2, CHUNK_ANY, "k_join", bytes(hdr_data)))
        entries.append(k_join_bytes)

        page0 = bytearray(writer._finalize_page(0, entries, writer._build_page_header(0, PAGE_STATE_ACTIVE)))
        # Mark slot 1 (old join_counter=5) as ENTRY_STATE_ERASED (0b00)
        bm_byte = page0[HEADER_SIZE + (1 // 4)]
        bm_byte &= ~(0x03 << ((1 % 4) * 2))
        bm_byte |= ENTRY_STATE_ERASED << ((1 % 4) * 2)
        page0[HEADER_SIZE + (1 // 4)] = bm_byte

        img = bytes(page0) + b"\xff" * (DEFAULT_PARTITION_SIZE - PAGE_SIZE)
        res = inspect_nvs_sec_partition(img)
        self.assertTrue(res.is_provisioned)
        self.assertFalse(res.corrupt_or_unrecognized)
        self.assertEqual(res.join_counter, 29)

    def test_multichunk_cross_page_v2_blob_with_chunk_start_0x80(self):
        writer = NVSV2PartitionWriter(partition_size=DEFAULT_PARTITION_SIZE)
        k_join_bytes = bytes.fromhex("33" * 16 + "44" * 16)
        chunk0 = k_join_bytes[:16]
        chunk1 = k_join_bytes[16:]

        def build_blob_data_entries(ns_id: int, key: str, chunk_idx: int, data: bytes) -> list[bytes]:
            padded = data + b"\xff" * ((ENTRY_SIZE - (len(data) % ENTRY_SIZE)) % ENTRY_SIZE)
            span = 1 + len(padded) // ENTRY_SIZE
            hdr = bytearray(b"\xff" * 8)
            struct.pack_into("<H", hdr, 0, len(data))
            struct.pack_into("<I", hdr, 4, writer._crc32(data))
            out = [writer._pack_entry_header(ns_id, ITEM_TYPE_BLOB_DATA, span, chunk_idx, key, bytes(hdr))]
            for off in range(0, len(padded), ENTRY_SIZE):
                out.append(padded[off : off + ENTRY_SIZE])
            return out

        # Page 0 (FULL, seq 0): namespace + chunk 0x80
        p0_entries = [
            writer._pack_entry_header(0, ITEM_TYPE_U8, 1, CHUNK_ANY, "nvs_sec", bytes([1]) + b"\xff" * 7),
            *build_blob_data_entries(1, "k_join", 0x80, chunk0),
        ]
        page0 = writer._finalize_page(0, p0_entries, writer._build_page_header(0, PAGE_STATE_FULL))

        # Page 1 (ACTIVE, seq 1): chunk 0x81 + BLOB_IDX (chunk_start=0x80, chunk_count=2)
        idx_data = bytearray(b"\xff" * 8)
        struct.pack_into("<I", idx_data, 0, len(k_join_bytes))
        idx_data[4] = 2
        idx_data[5] = 0x80
        p1_entries = [
            *build_blob_data_entries(1, "k_join", 0x81, chunk1),
            writer._pack_entry_header(1, ITEM_TYPE_BLOB_IDX, 1, CHUNK_ANY, "k_join", bytes(idx_data)),
        ]
        page1 = writer._finalize_page(1, p1_entries, writer._build_page_header(1, PAGE_STATE_ACTIVE))

        img = page0 + page1 + b"\xff" * (DEFAULT_PARTITION_SIZE - 2 * PAGE_SIZE)
        res = inspect_nvs_sec_partition(img)
        self.assertTrue(res.is_provisioned)
        self.assertTrue(res.has_valid_k_join)
        self.assertFalse(res.corrupt_or_unrecognized)

    def test_entry_level_corruption_inside_valid_page_sets_corrupt_flag(self):
        base_img = synthesize_nvs_partition(
            device_mac=self.mac,
            k_join_hex=self.k_join,
            join_counter=7,
            k_beacon_hex=self.k_beacon,
        )

        # Case A: Corrupt entry header CRC32 on slot 1 (device_mac) while keeping page header valid
        img_bad_entry_crc = bytearray(base_img)
        slot1_off = HEADER_SIZE + BITMAP_SIZE + 1 * ENTRY_SIZE
        img_bad_entry_crc[slot1_off + 4] ^= 0xFF
        res_a = inspect_nvs_sec_partition(img_bad_entry_crc)
        self.assertTrue(res_a.corrupt_or_unrecognized)

        # Case B: Corrupt BLOB_DATA payload byte (bad data CRC32) while keeping entry header valid
        img_bad_data_crc = bytearray(base_img)
        # Slot 2 is payload of device_mac BLOB_DATA
        slot2_off = HEADER_SIZE + BITMAP_SIZE + 2 * ENTRY_SIZE
        img_bad_data_crc[slot2_off] ^= 0xFF
        res_b = inspect_nvs_sec_partition(img_bad_data_crc)
        self.assertTrue(res_b.corrupt_or_unrecognized)

        # Case C: Invalid bitmap state 0b01 on slot 0
        img_bad_bitmap = bytearray(base_img)
        img_bad_bitmap[HEADER_SIZE] = (img_bad_bitmap[HEADER_SIZE] & ~0x03) | 0x01
        res_c = inspect_nvs_sec_partition(img_bad_bitmap)
        self.assertTrue(res_c.corrupt_or_unrecognized)

        # Case D: BLOB_IDX referencing missing chunk
        writer = NVSV2PartitionWriter(partition_size=DEFAULT_PARTITION_SIZE)
        idx_data = bytearray(b"\xff" * 8)
        struct.pack_into("<I", idx_data, 0, 32)
        idx_data[4] = 1
        idx_data[5] = 0
        p_missing_chunk = writer._finalize_page(
            0,
            [
                writer._pack_entry_header(0, ITEM_TYPE_U8, 1, CHUNK_ANY, "nvs_sec", bytes([1]) + b"\xff" * 7),
                writer._pack_entry_header(1, ITEM_TYPE_BLOB_IDX, 1, CHUNK_ANY, "k_join", bytes(idx_data)),
            ],
            writer._build_page_header(0, PAGE_STATE_ACTIVE),
        )
        res_d = inspect_nvs_sec_partition(p_missing_chunk + b"\xff" * (DEFAULT_PARTITION_SIZE - PAGE_SIZE))
        self.assertTrue(res_d.corrupt_or_unrecognized)
        self.assertFalse(res_d.is_provisioned)

    def test_node_join_firmware_monotonic_counter_inspected(self):
        writer = NVSV2PartitionWriter(partition_size=DEFAULT_PARTITION_SIZE)
        base = bytearray(
            writer.synthesize_credentials_partition(
                device_mac=self.mac,
                k_join_hex=self.k_join,
                join_counter=0,
                k_beacon_hex=self.k_beacon,
            )
        )
        page0 = bytearray(base[0:PAGE_SIZE])
        page0[0:32] = writer._build_page_header(seq_num=0, state=PAGE_STATE_FULL)

        ctr_data = bytearray(b"\xff" * 8)
        struct.pack_into("<I", ctr_data, 0, 53)
        page1 = writer._finalize_page(
            1,
            [
                writer._pack_entry_header(0, ITEM_TYPE_U8, 1, CHUNK_ANY, "node_join", bytes([2]) + b"\xff" * 7),
                writer._pack_entry_header(2, ITEM_TYPE_U32, 1, CHUNK_ANY, "join_ctr", bytes(ctr_data)),
            ],
            writer._build_page_header(seq_num=1, state=PAGE_STATE_ACTIVE),
        )
        img = bytes(page0) + page1 + b"\xff" * (DEFAULT_PARTITION_SIZE - 2 * PAGE_SIZE)
        res = inspect_nvs_sec_partition(img)
        self.assertTrue(res.is_provisioned)
        self.assertTrue(res.has_node_join_counter)
        self.assertEqual(res.node_join_counter, 53)
        self.assertEqual(res.join_counter, 53)

    def test_continuation_slot_bad_bitmap_state_fails_closed_even_with_valid_crc(self):
        base_img = synthesize_nvs_partition(
            device_mac=self.mac,
            k_join_hex=self.k_join,
            join_counter=7,
            k_beacon_hex=self.k_beacon,
        )
        # Verify slot 4 is k_join BLOB_DATA header (span=2) and slot 5 is its continuation payload slot
        slot4_off = HEADER_SIZE + BITMAP_SIZE + 4 * ENTRY_SIZE
        self.assertEqual(base_img[slot4_off + 1], ITEM_TYPE_BLOB_DATA)
        self.assertEqual(base_img[slot4_off + 2], 2)
        self.assertTrue(base_img[slot4_off + 8 : slot4_off + 24].startswith(b"k_join\x00"))

        cont_slot = 5
        bm_idx = HEADER_SIZE + (cont_slot // 4)
        bm_shift = (cont_slot % 4) * 2

        for bad_state in (0b01, ENTRY_STATE_ERASED):
            mutated = bytearray(base_img)
            mutated[bm_idx] = (mutated[bm_idx] & ~(0x03 << bm_shift)) | (bad_state << bm_shift)
            res = inspect_nvs_sec_partition(mutated)
            self.assertTrue(res.corrupt_or_unrecognized, f"Expected corrupt_or_unrecognized for state {bad_state:#04b}")
            self.assertFalse(res.is_provisioned, f"Expected is_provisioned=False for state {bad_state:#04b}")
            self.assertFalse(res.has_valid_k_join, f"Expected has_valid_k_join=False for state {bad_state:#04b}")

    def test_synthesize_nvs_partition_external_tool_wipes_temp_files(self):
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
            data = synthesize_nvs_partition(
                device_mac=self.mac,
                k_join_hex=self.k_join,
                join_counter=1,
                k_beacon_hex=self.k_beacon,
                use_external_tool=True,
                nvs_tool_path="/usr/bin/fake_nvs_gen.py",
            )

        self.assertEqual(len(data), DEFAULT_PARTITION_SIZE)
        self.assertIn("credentials.csv", wiped_names)
        self.assertIn("credentials.bin", wiped_names)


class TestFullFlashImageResolver(unittest.TestCase):
    """Test prebuilt full-flash resolution, path safety, and overlap checks."""

    def test_parse_valid_flasher_args(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            spec = resolve_full_flash_images(build_dir=build_dir)
            self.assertEqual([off for off, _ in spec.segments], [0x1000, 0x8000, 0x10000])
            self.assertEqual(spec.write_flash_args, ["--flash_mode", "dio", "--flash_size", "4MB", "--flash_freq", "40m"])
            self.assertEqual(spec.chip, "esp32")
            self.assertEqual(spec.before, "default_reset")
            self.assertEqual(spec.after, "hard_reset")

    def test_missing_prebuilt_binary_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            (build_dir / "bootloader" / "bootloader.bin").unlink()
            with self.assertRaises(ProvisioningError) as ctx:
                parse_flasher_args(build_dir)
            self.assertIn("idf.py build", str(ctx.exception))

    def test_missing_core_section_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            fa_path = build_dir / "flasher_args.json"
            data = json.loads(fa_path.read_text(encoding="utf-8"))
            del data["bootloader"]
            fa_path.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaises(ProvisioningError):
                parse_flasher_args(build_dir)

    def test_aliased_core_section_offsets_rejected_in_explicit_and_fallback_branches(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)

            # Case 1: Explicit core sections aliasing the same offset
            build_dir_explicit = _create_prebuilt_build_dir(root / "explicit", include_core_sections=True)
            fa_explicit = build_dir_explicit / "flasher_args.json"
            data_explicit = json.loads(fa_explicit.read_text(encoding="utf-8"))
            data_explicit["partition-table"] = {
                "offset": "0x1000",
                "file": "bootloader/bootloader.bin",
            }
            fa_explicit.write_text(json.dumps(data_explicit), encoding="utf-8")
            with self.assertRaises(ProvisioningError) as ctx_explicit:
                parse_flasher_args(build_dir_explicit)
            self.assertIn("distinct flash offsets", str(ctx_explicit.exception))

            # Case 2: Fallback heuristic branch where a single entry matches both bootloader & partition
            build_dir_fallback = _create_prebuilt_build_dir(root / "fallback", include_core_sections=False)
            (build_dir_fallback / "bootloader_partition.bin").write_bytes(b"\xe9" * 512)
            fa_fallback = build_dir_fallback / "flasher_args.json"
            data_fallback = json.loads(fa_fallback.read_text(encoding="utf-8"))
            data_fallback["flash_files"] = {
                "0x1000": "bootloader_partition.bin",
                "0x10000": "sensor_node.bin",
            }
            fa_fallback.write_text(json.dumps(data_fallback), encoding="utf-8")
            with self.assertRaises(ProvisioningError) as ctx_fallback:
                parse_flasher_args(build_dir_fallback)
            self.assertIn("distinct flash offsets", str(ctx_fallback.exception))

    def test_path_traversal_and_symlink_escape_rejected(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            outside = root / "outside.bin"
            outside.write_bytes(b"\x01" * 64)
            build_dir = _create_prebuilt_build_dir(root)

            # 1) Relative .. traversal inside flasher_args.json
            fa_path = build_dir / "flasher_args.json"
            data = json.loads(fa_path.read_text(encoding="utf-8"))
            data["flash_files"]["0x10000"] = "../outside.bin"
            data["app"]["file"] = "../outside.bin"
            fa_path.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaises(ProvisioningError):
                parse_flasher_args(build_dir)

            # 2) Symlink escaping build_dir
            build_dir2 = _create_prebuilt_build_dir(root / "case2")
            app_link = build_dir2 / "sensor_node.bin"
            app_link.unlink()
            app_link.symlink_to(outside)
            with self.assertRaises(ProvisioningError):
                parse_flasher_args(build_dir2)

            # 3) Leading '-' option injection in path
            with self.assertRaises(ProvisioningError):
                validate_safe_binary_path(Path("-malicious.bin"), "firmware")

    def test_disallowed_write_flash_args_rejected(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(
                Path(tmpdir),
                write_flash_args=["--erase-all", "true"],
            )
            with self.assertRaises(ProvisioningError):
                parse_flasher_args(build_dir)

    def test_explicit_three_binaries_and_partial_rejected(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            bl = root / "bootloader.bin"
            pt = root / "partition-table.bin"
            app = root / "sensor_node.bin"
            bl.write_bytes(b"\x01" * 256)
            pt.write_bytes(b"\x02" * 256)
            app.write_bytes(b"\x03" * 256)

            spec = resolve_full_flash_images(
                bootloader_bin=bl,
                partition_table_bin=pt,
                firmware_bin=app,
            )
            self.assertEqual([off for off, _ in spec.segments], [0x1000, 0x8000, 0x10000])

            # Omitting firmware_bin fails closed
            with self.assertRaises(ProvisioningError):
                resolve_full_flash_images(bootloader_bin=bl, partition_table_bin=pt)

    def test_overlap_with_nvs_or_sibling_segment_rejected(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            bl = root / "bootloader.bin"
            pt = root / "partition-table.bin"
            app = root / "sensor_node.bin"
            bl.write_bytes(b"\x01" * 256)
            # partition-table at 0x8000 with size 0x2000 overlaps NVS [0x9000, 0xF000)
            pt.write_bytes(b"\x02" * 0x2000)
            app.write_bytes(b"\x03" * 256)

            with self.assertRaises(ProvisioningError) as ctx:
                resolve_full_flash_images(
                    bootloader_bin=bl,
                    partition_table_bin=pt,
                    firmware_bin=app,
                )
            self.assertIn("overlaps", str(ctx.exception))


class TestNodeHardwareLifecycleAndDECSec06(unittest.TestCase):
    """Test DEC-SEC-06 NVS readback protection, full-flash execution, and fail-closed errors."""

    def test_already_provisioned_node_skips_nvs_and_backend_flashes_firmware_only(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_dir = _create_prebuilt_build_dir(root)
            existing_nvs = synthesize_nvs_partition(
                device_mac="112233445566",
                k_join_hex="aa" * 32,
                join_counter=9,
                k_beacon_hex="bb" * 32,
            )
            esptool_calls: list[list[str]] = []

            def fake_run(cmd, **kwargs):
                esptool_calls.append(cmd)
                if "read_flash" in cmd:
                    out_file = Path(cmd[-1])
                    out_file.write_bytes(existing_nvs)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                if "write_flash" in cmd:
                    return MagicMock(returncode=0, stdout="Wrote OK", stderr="")
                raise AssertionError(f"Unexpected esptool command: {cmd}")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend,
                self.assertLogs("provision_node", level="INFO") as logs,
            ):
                config = ProvisioningConfig(
                    port="/dev/ttyUSB0",
                    build_dir=build_dir,
                    dry_run=False,
                )
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_SUCCESS)
            mock_backend.assert_not_called()
            self.assertEqual(len(esptool_calls), 2)
            self.assertIn("read_flash", esptool_calls[0])
            write_cmd = esptool_calls[1]
            self.assertIn("write_flash", write_cmd)
            self.assertIn("0x1000", write_cmd)
            self.assertIn("0x8000", write_cmd)
            self.assertIn("0x10000", write_cmd)
            self.assertNotIn("0x9000", write_cmd)
            joined = "\n".join(logs.output)
            self.assertIn("112233445566", joined)
            self.assertIn("join_counter=9", joined)
            self.assertNotIn("aa" * 32, joined)

    def test_erased_node_provisions_nvs_and_full_flashes_in_one_write_flash(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_dir = _create_prebuilt_build_dir(root)
            esptool_calls: list[list[str]] = []

            def fake_run(cmd, **kwargs):
                esptool_calls.append(cmd)
                if "read_flash" in cmd:
                    Path(cmd[-1]).write_bytes(b"\xff" * DEFAULT_PARTITION_SIZE)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                if "read_mac" in cmd:
                    return MagicMock(returncode=0, stdout="MAC: 24:0a:c4:01:02:03\n", stderr="")
                if "write_flash" in cmd:
                    # Verify temporary NVS file is 0600
                    nvs_idx = cmd.index("0x9000") + 1
                    nvs_path = Path(cmd[nvs_idx])
                    self.assertEqual(stat.S_IMODE(nvs_path.stat().st_mode), 0o600)
                    self.assertEqual(stat.S_IMODE(nvs_path.parent.stat().st_mode), 0o700)
                    return MagicMock(returncode=0, stdout="Wrote OK", stderr="")
                raise AssertionError(f"Unexpected esptool command: {cmd}")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend,
            ):
                config = ProvisioningConfig(
                    port="/dev/ttyUSB0",
                    build_dir=build_dir,
                    dry_run=False,
                )
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_SUCCESS)
            mock_backend.assert_called_once()
            self.assertEqual(len(esptool_calls), 3)
            write_cmd = esptool_calls[2]
            # Verify sorted offsets in a single write_flash call
            idx_bl = write_cmd.index("0x1000")
            idx_pt = write_cmd.index("0x8000")
            idx_nvs = write_cmd.index("0x9000")
            idx_app = write_cmd.index("0x10000")
            self.assertTrue(idx_bl < idx_pt < idx_nvs < idx_app)

    def test_force_reprovision_overwrites_nvs(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_dir = _create_prebuilt_build_dir(root)
            esptool_calls: list[list[str]] = []

            def fake_run(cmd, **kwargs):
                esptool_calls.append(cmd)
                if "read_mac" in cmd:
                    return MagicMock(returncode=0, stdout="MAC: 24:0a:c4:99:88:77\n", stderr="")
                if "write_flash" in cmd:
                    return MagicMock(returncode=0, stdout="Wrote OK", stderr="")
                raise AssertionError(f"Unexpected esptool command: {cmd}")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend,
            ):
                config = ProvisioningConfig(
                    port="/dev/ttyUSB0",
                    build_dir=build_dir,
                    force_reprovision=True,
                    dry_run=False,
                )
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_SUCCESS)
            mock_backend.assert_called_once()
            self.assertEqual(len(esptool_calls), 2)
            self.assertIn("0x9000", esptool_calls[1])

    def test_read_flash_failure_fails_closed_before_backend_and_write(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))

            def fake_run(cmd, **kwargs):
                if "read_flash" in cmd:
                    return MagicMock(returncode=2, stdout="", stderr="serial timeout")
                raise AssertionError(f"Should not execute {cmd} after read_flash failure")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend,
            ):
                config = ProvisioningConfig(port="/dev/ttyUSB0", build_dir=build_dir, dry_run=False)
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_ERROR)
            mock_backend.assert_not_called()

    def test_corrupt_nvs_fails_closed_without_force_reprovision(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))

            def fake_run(cmd, **kwargs):
                if "read_flash" in cmd:
                    Path(cmd[-1]).write_bytes(b"\x12\x34\x56\x78" * (DEFAULT_PARTITION_SIZE // 4))
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                raise AssertionError(f"Should not execute {cmd} when NVS is corrupt")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend,
            ):
                config = ProvisioningConfig(port="/dev/ttyUSB0", build_dir=build_dir, dry_run=False)
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_ERROR)
            mock_backend.assert_not_called()

    def test_mixed_valid_and_corrupt_nvs_fails_closed_without_force_reprovision(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            cert_pem = ("-----BEGIN " + "CERTIFICATE-----\nQUJDREVGRw==\n-----END " + "CERTIFICATE-----\n").encode()
            key_pem = (
                "-----BEGIN " + "PRIVATE " + "KEY-----\nQUJDREVGRw==\n-----END " + "PRIVATE " + "KEY-----\n"
            ).encode()
            mixed_img = bytearray(synthesize_gateway_tls_partition("gw-a", cert_pem, cert_pem, key_pem))
            mixed_img[PAGE_SIZE : 2 * PAGE_SIZE] = b"\xde\xad\xbe\xef" * (PAGE_SIZE // 4)

            def fake_run(cmd, **kwargs):
                if "read_flash" in cmd:
                    Path(cmd[-1]).write_bytes(mixed_img)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                raise AssertionError(f"Should not execute {cmd} when NVS contains a corrupt page")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend,
            ):
                config = ProvisioningConfig(port="/dev/ttyUSB0", build_dir=build_dir, dry_run=False)
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_ERROR)
            mock_backend.assert_not_called()

    def test_inspect_device_nvs_sec_zeroizes_readinto_buffer_and_rejects_mismatched_size(self):
        captured_bufs: list[bytearray] = []
        real_zeroize = zeroize_memory

        def spy_zeroize(buf):
            captured_bufs.append(buf)
            real_zeroize(buf)

        def fake_short_read(
            port, baud, nvs_offset, nvs_size, output_path, esptool_path=None, chip="esp32", no_stub=False
        ):
            output_path.write_bytes(b"\xaa" * (nvs_size - 1))

        with (
            patch("tools.provisioning.provision_node.read_nvs_partition", side_effect=fake_short_read),
            patch("tools.provisioning.provision_node.zeroize_memory", side_effect=spy_zeroize),
        ):
            with self.assertRaises(ProvisioningError):
                inspect_device_nvs_sec("/dev/ttyUSB0", 460800, 0x9000, DEFAULT_PARTITION_SIZE)

        self.assertEqual(len(captured_bufs), 1)
        self.assertEqual(bytes(captured_bufs[0]), b"\x00" * DEFAULT_PARTITION_SIZE)

    def test_invalid_serial_port_option_injection_rejected(self):
        config = ProvisioningConfig(port="--erase-all", dry_run=False)
        self.assertEqual(run_provisioning(config), EXIT_ERROR)

    def test_dry_run_with_build_dir_logs_full_flash_plan(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            parser = build_parser()
            args = parser.parse_args(
                ["--dry-run", "--mock-backend", "--mac", "001122334455", "--build-dir", str(build_dir)]
            )
            with self.assertLogs("provision_node", level="INFO") as logs:
                rc = run_provisioning(config_from_args(args))
            self.assertEqual(rc, EXIT_SUCCESS)
            joined = "\n".join(logs.output)
            self.assertIn("0x1000", joined)
            self.assertIn("0x8000", joined)
            self.assertIn("0x10000", joined)

    def test_partial_nvs_sec_without_valid_k_join_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            partial_img = synthesize_nvs_partition(
                device_mac="aabbccddeeff",
                k_join_hex="00" * 32,
                join_counter=9,
                k_beacon_hex="00" * 32,
            )

            def fake_run(cmd, **kwargs):
                if "read_flash" in cmd:
                    Path(cmd[-1]).write_bytes(partial_img)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                raise AssertionError(f"Should not execute {cmd} on partial nvs_sec without --force-reprovision")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend,
            ):
                config = ProvisioningConfig(port="/dev/ttyUSB0", build_dir=build_dir, dry_run=False)
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_ERROR)
            mock_backend.assert_not_called()

    def test_node_join_counter_without_nvs_sec_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            writer = NVSV2PartitionWriter(partition_size=DEFAULT_PARTITION_SIZE)
            ctr_data = bytearray(b"\xff" * 8)
            struct.pack_into("<I", ctr_data, 0, 11)
            page0 = writer._finalize_page(
                0,
                [
                    writer._pack_entry_header(0, ITEM_TYPE_U8, 1, CHUNK_ANY, "node_join", bytes([1]) + b"\xff" * 7),
                    writer._pack_entry_header(1, ITEM_TYPE_U32, 1, CHUNK_ANY, "join_ctr", bytes(ctr_data)),
                ],
                writer._build_page_header(0, PAGE_STATE_ACTIVE),
            )
            node_join_only_img = page0 + b"\xff" * (DEFAULT_PARTITION_SIZE - PAGE_SIZE)

            def fake_run(cmd, **kwargs):
                if "read_flash" in cmd:
                    Path(cmd[-1]).write_bytes(node_join_only_img)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                raise AssertionError(f"Should not execute {cmd} when node_join:join_ctr is present")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend,
            ):
                config = ProvisioningConfig(port="/dev/ttyUSB0", build_dir=build_dir, dry_run=False)
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_ERROR)
            mock_backend.assert_not_called()

    def test_build_dir_override_offset_collision_fails_closed_and_relocated_override_drops_stale(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            build_dir = _create_prebuilt_build_dir(root)
            alt_pt = root / "alt_pt.bin"
            alt_app = root / "alt_app.bin"
            alt_pt.write_bytes(b"\xaa" * 128)
            alt_app.write_bytes(b"\xbb" * 256)

            # Colliding override offset (partition table placed at app's 0x10000) must fail closed
            with self.assertRaises(ProvisioningError):
                resolve_full_flash_images(
                    build_dir=build_dir,
                    partition_table_bin=alt_pt,
                    partition_table_offset=0x10000,
                )

            # Relocated app override at 0x20000 must drop stale 0x10000 app binary
            spec = resolve_full_flash_images(
                build_dir=build_dir,
                firmware_bin=alt_app,
                firmware_offset=0x20000,
            )
            offsets = [off for off, _ in spec.segments]
            self.assertEqual(offsets, [0x1000, 0x8000, 0x20000])
            self.assertEqual(spec.segments[-1][1], alt_app.resolve())

            # Multi-override collision: bootloader@0x8000 + partition-table@0x8000 must fail closed
            alt_bl = root / "alt_bl.bin"
            alt_bl.write_bytes(b"\xe9" * 128)
            with self.assertRaises(ProvisioningError):
                resolve_full_flash_images(
                    build_dir=build_dir,
                    bootloader_bin=alt_bl,
                    bootloader_offset=0x8000,
                    partition_table_bin=alt_pt,
                    partition_table_offset=0x8000,
                )

            # Multi-override relocation: bootloader@0x8000 + partition-table@0x20000 preserves both overrides
            spec_multi = resolve_full_flash_images(
                build_dir=build_dir,
                bootloader_bin=alt_bl,
                bootloader_offset=0x8000,
                partition_table_bin=alt_pt,
                partition_table_offset=0x20000,
            )
            self.assertEqual([off for off, _ in spec_multi.segments], [0x8000, 0x10000, 0x20000])
            self.assertEqual(spec_multi.segments[0][1], alt_bl.resolve())
            self.assertEqual(spec_multi.segments[2][1], alt_pt.resolve())

    def test_flash_device_rejects_symlink_nvs_control_chars_and_read_mac_wraps_timeout(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            real_nvs = root / "real_nvs.bin"
            real_nvs.write_bytes(b"\xff" * 64)
            sym_nvs = root / "sym_nvs.bin"
            sym_nvs.symlink_to(real_nvs)

            with self.assertRaises(ProvisioningError):
                flash_device(port="/dev/ttyUSB0", baud=460800, nvs_offset=0x9000, nvs_bin=sym_nvs)

            with self.assertRaises(ProvisioningError):
                flash_device(
                    port="/dev/ttyUSB0",
                    baud=460800,
                    flash_segments=[(0x10000, Path("/tmp/bad\tpath.bin"))],
                )

            with self.assertRaises(ProvisioningError):
                validate_safe_binary_path(Path("/tmp/bad\x1bpath.bin"), "firmware")

        with (
            patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
            patch(
                "tools.provisioning.provision_node.subprocess.run",
                side_effect=__import__("subprocess").TimeoutExpired(cmd=["esptool"], timeout=15),
            ),
        ):
            with self.assertRaises(ProvisioningError):
                __import__("tools.provisioning.provision_node", fromlist=["read_chip_mac"]).read_chip_mac(
                    "/dev/ttyUSB0", 460800
                )

    def test_invalid_nvs_bounds_and_leading_dash_outdir_fail_before_backend(self):
        with patch("tools.provisioning.provision_node.register_device_with_backend") as mock_backend:
            rc_neg = run_provisioning(
                ProvisioningConfig(
                    port=None,
                    mac="001122334455",
                    nvs_partition_offset=-0x1000,
                    dry_run=True,
                    mock_backend=True,
                )
            )
            rc_small = run_provisioning(
                ProvisioningConfig(
                    port=None,
                    mac="001122334455",
                    nvs_partition_size=0x1000,
                    dry_run=True,
                    mock_backend=True,
                )
            )
            rc_dash_outdir = run_provisioning(
                ProvisioningConfig(
                    port=None,
                    mac="001122334455",
                    outdir=Path("-evil-outdir"),
                    dry_run=True,
                    mock_backend=True,
                )
            )
        self.assertEqual(rc_neg, EXIT_ERROR)
        self.assertEqual(rc_small, EXIT_ERROR)
        self.assertEqual(rc_dash_outdir, EXIT_ERROR)
        mock_backend.assert_not_called()


class TestBackendAutoLoginAndURLValidation(unittest.TestCase):
    """Test Backend auto-login (/api/v1/auth/login), URL transport security, and secret masking."""

    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_login_with_backend_success_and_no_secret_logs(self, mock_urlopen):
        mock_resp = MagicMock()
        mock_resp.read.return_value = json.dumps(
            {"token_type": "Bearer", "access_token": "REPLACE_TEST_JWT_TOKEN_123", "expires_in": 900, "role": "ADMIN"}
        ).encode("utf-8")
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        with self.assertLogs("provision_node", level="INFO") as logs:
            tok = login_with_backend(
                "https://backend.example.invalid/",
                "admin_user",
                "REPLACE_TEST_PASS_123",
            )

        self.assertEqual(tok, "REPLACE_TEST_JWT_TOKEN_123")
        req = mock_urlopen.call_args[0][0]
        self.assertEqual(req.get_method(), "POST")
        self.assertEqual(req.full_url, "https://backend.example.invalid/api/v1/auth/login")
        body = json.loads(req.data.decode("utf-8"))
        self.assertEqual(body, {"username": "admin_user", "password": "REPLACE_TEST_PASS_123"})

        joined_logs = "\n".join(logs.output)
        self.assertNotIn("REPLACE_TEST_PASS_123", joined_logs)
        self.assertNotIn("REPLACE_TEST_JWT_TOKEN_123", joined_logs)
        self.assertIn("admin_user", joined_logs)

    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_login_401_aborts_immediately_without_retry_or_secret_leak(self, mock_urlopen):
        http_err = urllib.error.HTTPError(
            url="https://backend.example.invalid/api/v1/auth/login",
            code=401,
            msg="Unauthorized",
            hdrs={},
            fp=io.BytesIO(
                b'{"code": "INVALID_CREDENTIALS", "detail": "echo REPLACE_TEST_SECRET_401"}'
            ),
        )
        mock_urlopen.side_effect = http_err

        with self.assertLogs("provision_node", level="ERROR") as logs:
            with self.assertRaises(ProvisioningError) as ctx:
                login_with_backend(
                    "https://backend.example.invalid",
                    "admin_user",
                    "REPLACE_TEST_SECRET_401",
                    max_retries=3,
                )

        self.assertEqual(mock_urlopen.call_count, 1)
        self.assertIn("401", str(ctx.exception))
        self.assertIn("INVALID_CREDENTIALS", str(ctx.exception))
        self.assertNotIn("REPLACE_TEST_SECRET_401", str(ctx.exception))
        self.assertNotIn("REPLACE_TEST_SECRET_401", "\n".join(logs.output))

    @patch("time.sleep")
    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_login_500_transient_retries_then_succeeds(self, mock_urlopen, mock_sleep):
        http_err = urllib.error.HTTPError(
            url="https://backend.example.invalid/api/v1/auth/login",
            code=500,
            msg="Internal Server Error",
            hdrs={},
            fp=io.BytesIO(b'{"code": "INTERNAL_ERROR"}'),
        )
        mock_ok = MagicMock()
        mock_ok.__enter__.return_value.read.return_value = json.dumps(
            {"token_type": "Bearer", "access_token": "REPLACE_TEST_RETRY_TOKEN", "role": "ADMIN"}
        ).encode("utf-8")
        mock_urlopen.side_effect = [http_err, mock_ok]

        tok = login_with_backend(
            "https://backend.example.invalid",
            "admin_user",
            "REPLACE_TEST_PASS_500",
            max_retries=3,
        )
        self.assertEqual(tok, "REPLACE_TEST_RETRY_TOKEN")
        self.assertEqual(mock_urlopen.call_count, 2)
        mock_sleep.assert_called_once_with(0.5)

    @patch("time.sleep")
    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_login_network_error_scrubs_secret_and_fails(self, mock_urlopen, mock_sleep):
        mock_urlopen.side_effect = urllib.error.URLError("dial failed REPLACE_TEST_NET_SECRET")

        with self.assertLogs("provision_node", level="WARNING") as logs:
            with self.assertRaises(ProvisioningError) as ctx:
                login_with_backend(
                    "https://backend.example.invalid",
                    "admin_user",
                    "REPLACE_TEST_NET_SECRET",
                    max_retries=2,
                )

        self.assertEqual(mock_urlopen.call_count, 2)
        mock_sleep.assert_called_once_with(0.5)
        self.assertNotIn("REPLACE_TEST_NET_SECRET", str(ctx.exception))
        self.assertNotIn("REPLACE_TEST_NET_SECRET", "\n".join(logs.output))

    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_login_malformed_json_or_missing_token_fails_closed(self, mock_urlopen):
        for raw_payload in (
            b"not-valid-json",
            b'{"token_type": "Bearer"}',
            b'{"token_type": "Bearer", "access_token": ""}',
            b'{"token_type": "Bearer", "access_token": "bad\\ntoken"}',
        ):
            mock_resp = MagicMock()
            mock_resp.read.return_value = raw_payload
            mock_urlopen.return_value.__enter__.return_value = mock_resp
            with self.assertRaises(ProvisioningError):
                login_with_backend(
                    "https://backend.example.invalid",
                    "admin_user",
                    "REPLACE_TEST_PASS_BAD_RESP",
                    max_retries=1,
                )

    def test_validate_backend_url_transport_and_credential_rules(self):
        # Non-loopback HTTP rejected fail-closed by default
        with self.assertRaises(ProvisioningError):
            validate_backend_url("http://backend.example.invalid:8080")

        # HTTPS allowed
        self.assertEqual(
            validate_backend_url("https://backend.example.invalid/"),
            "https://backend.example.invalid",
        )

        # Loopback HTTP allowed (localhost, 127.0.0.1, ::1)
        self.assertEqual(validate_backend_url("http://localhost:8080/"), "http://localhost:8080")
        self.assertEqual(validate_backend_url("http://127.0.0.1:8080"), "http://127.0.0.1:8080")
        self.assertEqual(validate_backend_url("http://[::1]:8080"), "http://[::1]:8080")

        # Non-loopback HTTP allowed ONLY with explicit allow_insecure_http=True and emits warning
        with self.assertLogs("provision_node", level="WARNING") as logs:
            url = validate_backend_url("http://backend.example.invalid:8080", allow_insecure_http=True)
        self.assertEqual(url, "http://backend.example.invalid:8080")
        self.assertTrue(any("--allow-insecure-http" in line for line in logs.output))

        # Embedded credentials rejected fail-closed without echoing password
        with self.assertRaises(ProvisioningError) as ctx:
            validate_backend_url("https://admin:REPLACE_EMBEDDED_SECRET@backend.example.invalid")
        self.assertNotIn("REPLACE_EMBEDDED_SECRET", str(ctx.exception))

        # Non-HTTP(S) schemes and control chars rejected
        for bad_url in (
            "file:///etc/passwd",
            "ftp://backend.example.invalid",
            "https://backend.example.invalid\n/evil",
            "",
        ):
            with self.assertRaises(ProvisioningError):
                validate_backend_url(bad_url)


class TestPasswordInputEnvFileAndPrecedence(unittest.TestCase):
    """Test password resolution, absence of --password flag, --env-file validation, and precedence."""

    def test_no_cli_password_flag_exists(self):
        parser = build_parser()
        with io.StringIO() as err_buf, patch("sys.stderr", err_buf):
            with self.assertRaises(SystemExit) as ctx:
                parser.parse_args(["--password", "REPLACE_CLI_SECRET"])
        self.assertEqual(ctx.exception.code, 2)

    def test_password_input_methods_and_precedence(self):
        # 1) --password-stdin overrides PROVISION_PASSWORD and strips only trailing CR/LF
        cfg_stdin = ProvisioningConfig(
            port=None,
            username="admin_user",
            login_password="REPLACE_ENV_PASS",
            password_stdin=True,
        )
        with patch("sys.stdin", io.StringIO("REPLACE_STDIN_PASS with space \r\nsecond_line\n")):
            self.assertEqual(resolve_login_password(cfg_stdin, "admin_user"), "REPLACE_STDIN_PASS with space ")

        # Empty stdin fails closed
        with patch("sys.stdin", io.StringIO("\n")):
            with self.assertRaises(ProvisioningError):
                resolve_login_password(cfg_stdin, "admin_user")

        # 2) PROVISION_PASSWORD / env-file used when --password-stdin not set
        cfg_env = ProvisioningConfig(port=None, username="admin_user", login_password="REPLACE_ENV_PASS")
        self.assertEqual(resolve_login_password(cfg_env, "admin_user"), "REPLACE_ENV_PASS")

        # 3) Interactive TTY falls back to getpass.getpass()
        cfg_tty = ProvisioningConfig(port=None, username="admin_user")
        fake_tty = MagicMock()
        fake_tty.isatty.return_value = True
        with (
            patch("sys.stdin", fake_tty),
            patch("tools.provisioning.provision_node.getpass.getpass", return_value="REPLACE_TTY_PASS") as mock_gp,
        ):
            self.assertEqual(resolve_login_password(cfg_tty, "admin_user"), "REPLACE_TTY_PASS")
        mock_gp.assert_called_once()

        # 4) Non-TTY without env/stdin fails closed
        fake_nontty = MagicMock()
        fake_nontty.isatty.return_value = False
        with patch("sys.stdin", fake_nontty):
            with self.assertRaises(ProvisioningError):
                resolve_login_password(cfg_tty, "admin_user")

    def test_env_file_fail_closed_validation(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)

            # Parent traversal rejected
            with self.assertRaises(ProvisioningError):
                load_provision_env_file(Path("../secret.env"))

            # Leading '-' filename rejected
            dash_file = root / "-bad.env"
            dash_file.write_text("PROVISION_USERNAME=admin\n", encoding="utf-8")
            with self.assertRaises(ProvisioningError):
                load_provision_env_file(dash_file)

            # Control char in path rejected
            with self.assertRaises(ProvisioningError):
                load_provision_env_file(Path(f"{tmpdir}/bad\n.env"))

            # Symlink rejected
            real_env = root / "real.env"
            real_env.write_text("PROVISION_USERNAME=admin\n", encoding="utf-8")
            sym_env = root / "link.env"
            sym_env.symlink_to(real_env)
            with self.assertRaises(ProvisioningError):
                load_provision_env_file(sym_env)

            # Missing file rejected
            with self.assertRaises(ProvisioningError):
                load_provision_env_file(root / "missing.env")

            # Disallowed keys rejected (fail-closed allowlist)
            for bad_line in ("PATH=/tmp", "FOO=bar", "PROVISION_UNKNOWN=1"):
                bad_key_file = root / "bad_key.env"
                bad_key_file.write_text(f"{bad_line}\n", encoding="utf-8")
                with self.assertRaises(ProvisioningError):
                    load_provision_env_file(bad_key_file)

            # Malformed line without '=' rejected without leaking line content
            malformed = root / "malformed.env"
            malformed.write_text("REPLACE_RAW_SECRET_NO_EQUALS\n", encoding="utf-8")
            with self.assertRaises(ProvisioningError) as ctx:
                load_provision_env_file(malformed)
            self.assertNotIn("REPLACE_RAW_SECRET_NO_EQUALS", str(ctx.exception))

            # Permissive permissions warning when secret present, no shell expansion
            perm_file = root / "perm.env"
            perm_file.write_text(
                "# comment line\n"
                'PROVISION_USERNAME="admin_user"\n'
                "PROVISION_PASSWORD='REPLACE_$HOME_LITERAL'\n",
                encoding="utf-8",
            )
            os.chmod(perm_file, 0o644)
            with self.assertLogs("provision_node", level="WARNING") as logs:
                loaded = load_provision_env_file(perm_file)
            self.assertEqual(loaded["PROVISION_USERNAME"], "admin_user")
            self.assertEqual(loaded["PROVISION_PASSWORD"], "REPLACE_$HOME_LITERAL")
            self.assertTrue(any("chmod 600" in m for m in logs.output))
            self.assertNotIn("REPLACE_$HOME_LITERAL", "\n".join(logs.output))

    def test_precedence_cli_gt_env_gt_env_file_gt_default_and_short_flags(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            env_file = root / "node.env"
            env_file.write_text(
                "\n".join(
                    [
                        "PROVISION_PORT=/dev/ttyUSB_FILE",
                        "ESPPORT=/dev/ttyUSB_FILE_ESP",
                        "PROVISION_BACKEND_URL=https://file.example.invalid",
                        "PROVISION_TOKEN=REPLACE_FILE_TOKEN",
                        "PROVISION_USERNAME=file_user",
                        "PROVISION_PASSWORD=REPLACE_FILE_PASS",
                        "PROVISION_NETWORK_ID=7",
                        f"PROVISION_BUILD_DIR={root / 'file_build'}",
                        f"PROVISION_FIRMWARE_BIN={root / 'file_fw.bin'}",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            os.chmod(env_file, 0o600)
            parser = build_parser()

            # Level 1: --env-file beats defaults (and PROVISION_ENV_FILE fallback works)
            args_file_only = parser.parse_args([])
            cfg_file = config_from_args(args_file_only, environ={"PROVISION_ENV_FILE": str(env_file)})
            self.assertEqual(cfg_file.port, "/dev/ttyUSB_FILE")
            self.assertEqual(cfg_file.backend_url, "https://file.example.invalid")
            self.assertEqual(cfg_file.token, "REPLACE_FILE_TOKEN")
            self.assertEqual(cfg_file.username, "file_user")
            self.assertEqual(cfg_file.login_password, "REPLACE_FILE_PASS")
            self.assertEqual(cfg_file.network_id, 7)
            self.assertEqual(cfg_file.build_dir, root / "file_build")
            self.assertEqual(cfg_file.firmware_bin, root / "file_fw.bin")
            self.assertEqual(cfg_file.env_file, env_file)

            # Level 2: env vars beat --env-file (and PROVISION_PORT > ESPPORT)
            env_with_espport = {"ESPPORT": "/dev/ttyUSB_ENV_ESP"}
            cfg_espport = config_from_args(parser.parse_args(["-e", str(env_file)]), environ=env_with_espport)
            self.assertEqual(cfg_espport.port, "/dev/ttyUSB_ENV_ESP")

            env_full = {
                "PROVISION_PORT": "/dev/ttyUSB_ENV",
                "ESPPORT": "/dev/ttyUSB_ENV_ESP",
                "PROVISION_BACKEND_URL": "https://env.example.invalid",
                "PROVISION_TOKEN": "REPLACE_ENV_TOKEN",
                "PROVISION_USERNAME": "env_user",
                "PROVISION_PASSWORD": "REPLACE_ENV_PASS",
                "PROVISION_NETWORK_ID": "9",
                "PROVISION_BUILD_DIR": str(root / "env_build"),
                "PROVISION_FIRMWARE_BIN": str(root / "env_fw.bin"),
            }
            cfg_env = config_from_args(parser.parse_args(["-e", str(env_file)]), environ=env_full)
            self.assertEqual(cfg_env.port, "/dev/ttyUSB_ENV")
            self.assertEqual(cfg_env.backend_url, "https://env.example.invalid")
            self.assertEqual(cfg_env.token, "REPLACE_ENV_TOKEN")
            self.assertEqual(cfg_env.username, "env_user")
            self.assertEqual(cfg_env.login_password, "REPLACE_ENV_PASS")
            self.assertEqual(cfg_env.network_id, 9)
            self.assertEqual(cfg_env.build_dir, root / "env_build")
            self.assertEqual(cfg_env.firmware_bin, root / "env_fw.bin")

            # Level 3: CLI short flags beat env & --env-file, EVEN when CLI explicitly passes default values!
            args_cli = parser.parse_args(
                [
                    "-p",
                    "/dev/ttyUSB_CLI",
                    "-b",
                    str(root / "cli_build"),
                    "--firmware-bin",
                    str(root / "cli_fw.bin"),
                    "--backend-url",
                    DEFAULT_BACKEND_URL,
                    "--token",
                    "REPLACE_CLI_TOKEN",
                    "-u",
                    "cli_user",
                    "-n",
                    str(DEFAULT_NETWORK_ID),
                    "-e",
                    str(env_file),
                ]
            )
            cfg_cli = config_from_args(args_cli, environ=env_full)
            self.assertEqual(cfg_cli.port, "/dev/ttyUSB_CLI")
            self.assertEqual(cfg_cli.backend_url, DEFAULT_BACKEND_URL)
            self.assertEqual(cfg_cli.token, "REPLACE_CLI_TOKEN")
            self.assertEqual(cfg_cli.username, "cli_user")
            self.assertEqual(cfg_cli.network_id, DEFAULT_NETWORK_ID)
            self.assertEqual(cfg_cli.build_dir, root / "cli_build")
            self.assertEqual(cfg_cli.firmware_bin, root / "cli_fw.bin")

            # repr(config) must never expose sensitive fields
            cfg_repr = repr(cfg_cli)
            self.assertNotIn("REPLACE_CLI_TOKEN", cfg_repr)
            self.assertNotIn("REPLACE_ENV_PASS", cfg_repr)

            # Level 4: defaults when neither CLI nor env nor env-file set
            cfg_default = config_from_args(parser.parse_args([]), environ={})
            self.assertIsNone(cfg_default.port)
            self.assertEqual(cfg_default.backend_url, DEFAULT_BACKEND_URL)
            self.assertEqual(cfg_default.network_id, DEFAULT_NETWORK_ID)
            self.assertIn("PROVISION_BACKEND_URL", ALLOWED_ENV_FILE_KEYS)


class TestLazyAutoLoginAndDECSec06Integration(unittest.TestCase):
    """Test lazy auto-login ordering with DEC-SEC-06, --token precedence, and skip/mock modes."""

    def test_already_provisioned_node_never_prompts_or_logs_in(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            existing_nvs = synthesize_nvs_partition(
                device_mac="112233445566",
                k_join_hex="aa" * 32,
                join_counter=12,
                k_beacon_hex="bb" * 32,
            )

            def fake_run(cmd, **kwargs):
                if "read_flash" in cmd:
                    Path(cmd[-1]).write_bytes(existing_nvs)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                if "write_flash" in cmd:
                    return MagicMock(returncode=0, stdout="Wrote OK", stderr="")
                raise AssertionError(f"Unexpected esptool command: {cmd}")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.getpass.getpass") as mock_getpass,
                patch("tools.provisioning.provision_node.login_with_backend") as mock_login,
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_reg,
            ):
                config = ProvisioningConfig(
                    port="/dev/ttyUSB0",
                    build_dir=build_dir,
                    backend_url="https://backend.example.invalid",
                    username="admin_user",
                    dry_run=False,
                )
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_SUCCESS)
            mock_getpass.assert_not_called()
            mock_login.assert_not_called()
            mock_reg.assert_not_called()

    def test_erased_node_lazy_auto_login_order_and_zero_secret_logs(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))
            call_order: list[str] = []

            def fake_run(cmd, **kwargs):
                if "read_flash" in cmd:
                    call_order.append("read_flash")
                    Path(cmd[-1]).write_bytes(b"\xff" * DEFAULT_PARTITION_SIZE)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                if "read_mac" in cmd:
                    call_order.append("read_mac")
                    return MagicMock(returncode=0, stdout="MAC: 24:0a:c4:01:02:03\n", stderr="")
                if "write_flash" in cmd:
                    call_order.append("write_flash")
                    return MagicMock(returncode=0, stdout="Wrote OK", stderr="")
                raise AssertionError(f"Unexpected esptool command: {cmd}")

            def fake_login(backend_url, username, pwd, **kwargs):
                call_order.append("login")
                self.assertEqual(backend_url, "https://backend.example.invalid")
                self.assertEqual(username, "admin_user")
                self.assertEqual(pwd, "REPLACE_LAZY_LOGIN_PASS")
                return "REPLACE_LAZY_JWT_TOKEN"

            def fake_register(**kwargs):
                call_order.append("register")
                self.assertEqual(kwargs["token"], "REPLACE_LAZY_JWT_TOKEN")
                return {"device_mac": kwargs["device_mac"], "network_id": 1, "generation": 1, "status": "ACTIVE"}

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch("tools.provisioning.provision_node.login_with_backend", side_effect=fake_login),
                patch("tools.provisioning.provision_node.register_device_with_backend", side_effect=fake_register),
                self.assertLogs("provision_node", level="INFO") as logs,
            ):
                config = ProvisioningConfig(
                    port="/dev/ttyUSB0",
                    build_dir=build_dir,
                    backend_url="https://backend.example.invalid",
                    username="admin_user",
                    login_password="REPLACE_LAZY_LOGIN_PASS",
                    dry_run=False,
                )
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_SUCCESS)
            self.assertEqual(call_order, ["read_flash", "read_mac", "login", "register", "write_flash"])
            joined = "\n".join(logs.output)
            self.assertNotIn("REPLACE_LAZY_LOGIN_PASS", joined)
            self.assertNotIn("REPLACE_LAZY_JWT_TOKEN", joined)

    def test_force_reprovision_with_username_performs_login(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))

            def fake_run(cmd, **kwargs):
                if "read_mac" in cmd:
                    return MagicMock(returncode=0, stdout="MAC: 24:0a:c4:99:88:77\n", stderr="")
                if "write_flash" in cmd:
                    return MagicMock(returncode=0, stdout="Wrote OK", stderr="")
                raise AssertionError(f"Unexpected esptool command: {cmd}")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
                patch(
                    "tools.provisioning.provision_node.login_with_backend",
                    return_value="REPLACE_FORCE_TOKEN",
                ) as mock_login,
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_reg,
            ):
                config = ProvisioningConfig(
                    port="/dev/ttyUSB0",
                    build_dir=build_dir,
                    backend_url="https://backend.example.invalid",
                    username="admin_user",
                    login_password="REPLACE_FORCE_PASS",
                    force_reprovision=True,
                    dry_run=False,
                )
                rc = run_provisioning(config)

            self.assertEqual(rc, EXIT_SUCCESS)
            mock_login.assert_called_once()
            self.assertEqual(mock_reg.call_args.kwargs["token"], "REPLACE_FORCE_TOKEN")

    def test_explicit_token_and_skip_or_mock_backend_skip_auto_login(self):
        with (
            patch("tools.provisioning.provision_node.login_with_backend") as mock_login,
            patch("tools.provisioning.provision_node.register_device_with_backend") as mock_reg,
        ):
            # Case 1: explicit token beats username
            rc1 = run_provisioning(
                ProvisioningConfig(
                    port=None,
                    mac="001122334455",
                    backend_url="https://backend.example.invalid",
                    token="REPLACE_DIRECT_TOKEN",
                    username="admin_user",
                    login_password="REPLACE_UNUSED_PASS",
                    dry_run=True,
                )
            )
            self.assertEqual(rc1, EXIT_SUCCESS)
            mock_login.assert_not_called()
            self.assertEqual(mock_reg.call_args.kwargs["token"], "REPLACE_DIRECT_TOKEN")

            # Case 2: --mock-backend skips login_with_backend
            rc2 = run_provisioning(
                ProvisioningConfig(
                    port=None,
                    mac="001122334455",
                    backend_url="https://backend.example.invalid",
                    username="admin_user",
                    login_password="REPLACE_UNUSED_PASS",
                    dry_run=True,
                    mock_backend=True,
                )
            )
            self.assertEqual(rc2, EXIT_SUCCESS)
            mock_login.assert_not_called()

            # Case 3: --skip-backend skips login_with_backend
            rc3 = run_provisioning(
                ProvisioningConfig(
                    port=None,
                    mac="001122334455",
                    backend_url="https://backend.example.invalid",
                    username="admin_user",
                    login_password="REPLACE_UNUSED_PASS",
                    dry_run=True,
                    skip_backend=True,
                )
            )
            self.assertEqual(rc3, EXIT_SUCCESS)
            mock_login.assert_not_called()


class TestSecurityRemediationHardening(unittest.TestCase):
    """Verify HTTP 3xx fail-closed, strict Bearer token/URL validation, env-file O_NONBLOCK, and bounded reads."""

    def test_real_loopback_http_307_and_308_redirects_fail_closed_without_following(self):
        """End-to-end loopback HTTPServer test without mocking _urlopen_no_redirect."""
        sentinel_hits: list[str] = []
        source_hits: list[tuple[int, str]] = []
        active_code = [307]

        class SentinelHandler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                if length > 0:
                    self.rfile.read(length)
                sentinel_hits.append(self.path)
                self.send_response(200)
                self.end_headers()

            def do_GET(self):
                sentinel_hits.append(self.path)
                self.send_response(200)
                self.end_headers()

            def log_message(self, format, *args):  # noqa: A002
                pass

        sentinel_server = http.server.HTTPServer(("127.0.0.1", 0), SentinelHandler)
        sentinel_port = sentinel_server.server_address[1]
        sentinel_url = f"http://127.0.0.1:{sentinel_port}/steal-creds-sentinel"

        class RedirectHandler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                if length > 0:
                    self.rfile.read(length)
                code = active_code[0]
                source_hits.append((code, self.path))
                self.send_response(code)
                self.send_header("Location", sentinel_url)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, format, *args):  # noqa: A002
                pass

        redirect_server = http.server.HTTPServer(("127.0.0.1", 0), RedirectHandler)
        redirect_port = redirect_server.server_address[1]
        redirect_base = f"http://127.0.0.1:{redirect_port}"

        sentinel_thread = threading.Thread(target=sentinel_server.serve_forever, daemon=True)
        redirect_thread = threading.Thread(target=redirect_server.serve_forever, daemon=True)
        sentinel_thread.start()
        redirect_thread.start()
        try:
            for redirect_code in (307, 308):
                active_code[0] = redirect_code
                source_hits.clear()

                with self.assertRaises(ProvisioningError) as login_ctx:
                    login_with_backend(
                        redirect_base,
                        "admin_user",
                        "REPLACE_REDIRECT_LOGIN_SECRET",
                        max_retries=3,
                        timeout=5.0,
                    )
                self.assertIn(f"HTTP {redirect_code}", str(login_ctx.exception))
                self.assertNotIn("steal-creds-sentinel", str(login_ctx.exception))
                self.assertNotIn("REPLACE_REDIRECT_LOGIN_SECRET", str(login_ctx.exception))
                self.assertEqual(len(source_hits), 1, f"Login must not retry HTTP {redirect_code}")
                self.assertEqual(sentinel_hits, [], f"Login must not follow HTTP {redirect_code}")

                source_hits.clear()
                with self.assertRaises(ProvisioningError) as reg_ctx:
                    register_device_with_backend(
                        backend_url=redirect_base,
                        network_id=1,
                        device_mac="001122334455",
                        k_join_hex="aa" * 32,
                        token="REPLACE_REDIRECT_BEARER_TOKEN",
                        max_retries=3,
                        timeout=5.0,
                    )
                self.assertIn(f"HTTP {redirect_code}", str(reg_ctx.exception))
                self.assertNotIn("steal-creds-sentinel", str(reg_ctx.exception))
                self.assertNotIn("REPLACE_REDIRECT_BEARER_TOKEN", str(reg_ctx.exception))
                self.assertNotIn("aa" * 32, str(reg_ctx.exception))
                self.assertEqual(len(source_hits), 1, f"Registration must not retry HTTP {redirect_code}")
                self.assertEqual(sentinel_hits, [], f"Registration must not follow HTTP {redirect_code}")
        finally:
            redirect_server.shutdown()
            redirect_server.server_close()
            sentinel_server.shutdown()
            sentinel_server.server_close()
            redirect_thread.join(timeout=5)
            sentinel_thread.join(timeout=5)

    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_invalid_bearer_tokens_rejected_fail_closed_without_raw_or_repr_leak(self, mock_urlopen):
        bad_tokens = [
            "REPLACE_TOK_CR\rEvil: 1",
            "REPLACE_TOK_LF\nEvil: 1",
            "REPLACE_TOK_CRLF\r\nX-Injected: yes",
            "REPLACE_TOK_TRAIL_LF\n",
            "REPLACE_TOK_NUL\x00tail",
            "REPLACE_TOK internal space",
            "REPLACE_TOK_NONASCII_\u00e9",
            "",
            "   ",
            "A" * (MAX_BEARER_TOKEN_LEN + 1),
        ]

        # 1) Direct validator + register_device_with_backend + run_provisioning
        for bad_tok in bad_tokens:
            escaped_tok = repr(bad_tok)[1:-1]
            with self.assertRaises(ProvisioningError) as val_ctx:
                _validate_bearer_token(bad_tok)
            if bad_tok.strip():
                self.assertNotIn(bad_tok, str(val_ctx.exception))
                self.assertNotIn(escaped_tok, str(val_ctx.exception))

            with self.assertRaises(ProvisioningError) as reg_ctx:
                register_device_with_backend(
                    backend_url="https://backend.example.invalid",
                    network_id=1,
                    device_mac="001122334455",
                    k_join_hex="11" * 32,
                    token=bad_tok,
                    max_retries=1,
                )
            if bad_tok.strip():
                self.assertNotIn(bad_tok, str(reg_ctx.exception))
                self.assertNotIn(escaped_tok, str(reg_ctx.exception))

            with self.assertLogs("provision_node", level="ERROR") as logs:
                rc = run_provisioning(
                    ProvisioningConfig(
                        port=None,
                        mac="001122334455",
                        backend_url="https://backend.example.invalid",
                        token=bad_tok,
                        dry_run=True,
                    )
                )
            self.assertEqual(rc, EXIT_ERROR)
            joined_logs = "\n".join(logs.output)
            if bad_tok.strip():
                self.assertNotIn(bad_tok, joined_logs)
                self.assertNotIn(escaped_tok, joined_logs)

        mock_urlopen.assert_not_called()

        # 2) login_with_backend rejects malicious access_token returned by server without leaking it
        for bad_tok in (
            "REPLACE_SRV_TOK\r\nEvil: 1",
            "REPLACE_SRV_TOK\x00abc",
            "REPLACE_SRV_TOK with space",
            "REPLACE_SRV_TOK_\u00e9",
        ):
            mock_resp = MagicMock()
            mock_resp.read.return_value = json.dumps(
                {"token_type": "Bearer", "access_token": bad_tok}
            ).encode("utf-8")
            mock_urlopen.return_value.__enter__.return_value = mock_resp
            with self.assertRaises(ProvisioningError) as login_ctx:
                login_with_backend(
                    "https://backend.example.invalid",
                    "admin_user",
                    "REPLACE_PASS_SRV_TOK",
                    max_retries=1,
                )
            self.assertNotIn(bad_tok, str(login_ctx.exception))
            self.assertNotIn(repr(bad_tok)[1:-1], str(login_ctx.exception))

        # 3) _scrub_secret scrubs both raw and repr()-escaped bytes/str forms (http.client defense-in-depth)
        tricky = "REPLACE_CRLF_SECRET\r\nX-Injected: 1"
        http_client_msg = f"Invalid header value {('Bearer ' + tricky).encode('utf-8')!r}"
        scrubbed = _scrub_secret(http_client_msg, tricky)
        self.assertNotIn("REPLACE_CRLF_SECRET", scrubbed)
        self.assertNotIn("X-Injected", scrubbed)
        self.assertIn("[REDACTED]", scrubbed)

    def test_non_loopback_http_rejected_for_token_and_before_getpass_prompt(self):
        # 1) Non-loopback http:// with --token rejected fail-closed in run_provisioning unless --allow-insecure-http
        with patch("tools.provisioning.provision_node.register_device_with_backend") as mock_reg:
            rc_blocked = run_provisioning(
                ProvisioningConfig(
                    port=None,
                    mac="001122334455",
                    backend_url="http://backend.example.invalid:8080",
                    token="REPLACE_VALID_TOKEN",
                    dry_run=True,
                )
            )
            self.assertEqual(rc_blocked, EXIT_ERROR)
            mock_reg.assert_not_called()

            # Explicitly passing allow_insecure_http=True allows non-loopback http:// with warning
            with self.assertLogs("provision_node", level="WARNING") as logs:
                rc_allowed = run_provisioning(
                    ProvisioningConfig(
                        port=None,
                        mac="001122334455",
                        backend_url="http://backend.example.invalid:8080",
                        token="REPLACE_VALID_TOKEN",
                        allow_insecure_http=True,
                        dry_run=True,
                    )
                )
            self.assertEqual(rc_allowed, EXIT_SUCCESS)
            mock_reg.assert_called_once()
            self.assertTrue(any("--allow-insecure-http" in line for line in logs.output))

        # 2) register_device_with_backend directly rejects file://, ftp://, control chars, and embedded URL creds
        with patch("tools.provisioning.provision_node._urlopen_no_redirect") as mock_urlopen:
            for bad_url in (
                "file:///etc/passwd",
                "ftp://backend.example.invalid",
                "https://admin:REPLACE_URL_EMBED_SECRET@backend.example.invalid",
                "https://backend.example.invalid\n/evil",
            ):
                with self.assertRaises(ProvisioningError) as ctx:
                    register_device_with_backend(
                        backend_url=bad_url,
                        network_id=1,
                        device_mac="001122334455",
                        k_join_hex="22" * 32,
                        token="REPLACE_VALID_TOKEN",
                    )
                self.assertNotIn("REPLACE_URL_EMBED_SECRET", str(ctx.exception))
            mock_urlopen.assert_not_called()

        # 3) UX ordering: non-loopback http:// with --username fails BEFORE calling getpass.getpass()
        fake_tty = MagicMock()
        fake_tty.isatty.return_value = True
        with (
            patch("sys.stdin", fake_tty),
            patch("tools.provisioning.provision_node.getpass.getpass") as mock_getpass,
            patch("tools.provisioning.provision_node.login_with_backend") as mock_login,
            patch("tools.provisioning.provision_node.register_device_with_backend") as mock_reg,
        ):
            rc = run_provisioning(
                ProvisioningConfig(
                    port=None,
                    mac="001122334455",
                    backend_url="http://backend.example.invalid:8080",
                    username="admin_user",
                    dry_run=True,
                )
            )
        self.assertEqual(rc, EXIT_ERROR)
        mock_getpass.assert_not_called()
        mock_login.assert_not_called()
        mock_reg.assert_not_called()

    def test_env_file_rejects_malformed_keys_without_echo_and_rejects_fifo_nonblocking(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)

            # 1) Malformed key syntax and disallowed raw secret lines never echo raw key text
            for idx, (line, forbidden_echo) in enumerate(
                (
                    ("SECRET_PAYLOAD==\n", "SECRET_PAYLOAD"),
                    ("secret-payload==\n", "secret-payload"),
                    ("\x1b[31mANSI_SECRET=1\n", "\x1b[31m"),
                    ("A" * 65 + "=1\n", "A" * 65),
                )
            ):
                env_path = root / f"bad_syntax_{idx}.env"
                env_path.write_text(line, encoding="utf-8")
                with self.assertRaises(ProvisioningError) as ctx:
                    load_provision_env_file(env_path)
                self.assertNotIn(forbidden_echo, str(ctx.exception))

            # 2) FIFO rejected immediately via O_NONBLOCK without hanging
            if hasattr(os, "mkfifo"):
                fifo_path = root / "hanging.env"
                os.mkfifo(fifo_path)
                with self.assertRaises(ProvisioningError) as fifo_ctx:
                    load_provision_env_file(fifo_path)
                self.assertIn("regular file", str(fifo_ctx.exception))

    @patch("tools.provisioning.provision_node._urlopen_no_redirect")
    def test_oversized_http_responses_and_invalid_token_type_fail_closed(self, mock_urlopen):
        oversized_payload = b"{" + b" " * (MAX_BACKEND_RESPONSE_BYTES + 16) + b"}"

        # 1) Oversized login response rejected fail-closed immediately (no retry)
        mock_big_login = MagicMock()
        mock_big_login.read.side_effect = lambda n=-1: oversized_payload[:n] if n >= 0 else oversized_payload
        mock_urlopen.return_value.__enter__.return_value = mock_big_login
        with self.assertRaises(ProvisioningError) as login_big_ctx:
            login_with_backend(
                "https://backend.example.invalid",
                "admin_user",
                "REPLACE_PASS_OVERSIZE",
                max_retries=3,
            )
        self.assertIn("maximum allowed size", str(login_big_ctx.exception))
        self.assertEqual(mock_urlopen.call_count, 1)

        # 2) Oversized registration response rejected fail-closed immediately (no retry)
        mock_urlopen.reset_mock()
        mock_big_reg = MagicMock()
        mock_big_reg.read.side_effect = lambda n=-1: oversized_payload[:n] if n >= 0 else oversized_payload
        mock_urlopen.return_value.__enter__.return_value = mock_big_reg
        with self.assertRaises(ProvisioningError) as reg_big_ctx:
            register_device_with_backend(
                backend_url="https://backend.example.invalid",
                network_id=1,
                device_mac="001122334455",
                k_join_hex="33" * 32,
                token="REPLACE_VALID_TOKEN",
                max_retries=3,
            )
        self.assertIn("maximum allowed size", str(reg_big_ctx.exception))
        self.assertEqual(mock_urlopen.call_count, 1)

        # 3) Non-Bearer token_type (e.g., Basic, empty, non-string) rejected fail-closed
        for bad_type in ("Basic", "Digest", "", 123):
            mock_urlopen.reset_mock()
            mock_bad_type = MagicMock()
            mock_bad_type.read.return_value = json.dumps(
                {"token_type": bad_type, "access_token": "REPLACE_VALID_TOKEN"}
            ).encode("utf-8")
            mock_urlopen.return_value.__enter__.return_value = mock_bad_type
            with self.assertRaises(ProvisioningError) as type_ctx:
                login_with_backend(
                    "https://backend.example.invalid",
                    "admin_user",
                    "REPLACE_PASS_BAD_TYPE",
                    max_retries=2,
                )
            self.assertIn("token_type", str(type_ctx.exception))
            self.assertEqual(mock_urlopen.call_count, 1)


class TestNoStubSupport(unittest.TestCase):
    """Test --no-stub / PROVISION_NO_STUB parsing, precedence, fail-closed validation, and esptool propagation."""

    def test_parse_bool_flag_valid_and_invalid(self):
        self.assertIs(_parse_bool_flag(True, "test"), True)
        self.assertIs(_parse_bool_flag(False, "test"), False)
        for truthy in ("1", "true", "TRUE", "True", " yes ", "ON", "On"):
            self.assertIs(_parse_bool_flag(truthy, "test"), True, f"Failed for {truthy!r}")
        for falsy in ("0", "false", "FALSE", "False", " no ", "OFF", "Off"):
            self.assertIs(_parse_bool_flag(falsy, "test"), False, f"Failed for {falsy!r}")
        for invalid in ("2", "maybe", "tru", "fals", "", "   ", 1, 0, None):
            with self.assertRaises(ProvisioningError, msg=f"Should reject {invalid!r}"):
                _parse_bool_flag(invalid, "PROVISION_NO_STUB")

    def test_read_chip_mac_no_stub_flag_placement(self):
        captured: list[list[str]] = []

        def fake_run(cmd, **kwargs):
            captured.append(list(cmd))
            self.assertFalse(kwargs.get("shell", False))
            return MagicMock(returncode=0, stdout="MAC: 24:0a:c4:01:02:03\n", stderr="")

        with (
            patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
            patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
        ):
            self.assertEqual(read_chip_mac("/dev/ttyUSB0", 115200), "240ac4010203")
            self.assertEqual(read_chip_mac("/dev/ttyUSB0", 115200, no_stub=False), "240ac4010203")
            self.assertEqual(read_chip_mac("/dev/ttyUSB0", 115200, no_stub=True), "240ac4010203")

        self.assertNotIn("--no-stub", captured[0])
        self.assertNotIn("--no-stub", captured[1])
        self.assertIn("--no-stub", captured[2])
        self.assertLess(captured[2].index("--no-stub"), captured[2].index("read_mac"))

    def test_read_nvs_partition_and_inspect_device_nvs_sec_no_stub_flag_placement(self):
        captured: list[list[str]] = []

        def fake_run(cmd, **kwargs):
            captured.append(list(cmd))
            self.assertFalse(kwargs.get("shell", False))
            Path(cmd[-1]).write_bytes(b"\xff" * DEFAULT_PARTITION_SIZE)
            return MagicMock(returncode=0, stdout="Read OK", stderr="")

        with tempfile.TemporaryDirectory() as tmpdir:
            out_default = Path(tmpdir) / "nvs_default.bin"
            out_nostub = Path(tmpdir) / "nvs_nostub.bin"
            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
            ):
                read_nvs_partition("/dev/ttyUSB0", 115200, 0x9000, DEFAULT_PARTITION_SIZE, out_default)
                read_nvs_partition(
                    "/dev/ttyUSB0", 115200, 0x9000, DEFAULT_PARTITION_SIZE, out_nostub, no_stub=True
                )
                res_default = inspect_device_nvs_sec("/dev/ttyUSB0", 115200, 0x9000, DEFAULT_PARTITION_SIZE)
                res_nostub = inspect_device_nvs_sec(
                    "/dev/ttyUSB0", 115200, 0x9000, DEFAULT_PARTITION_SIZE, no_stub=True
                )

        self.assertTrue(res_default.is_erased)
        self.assertTrue(res_nostub.is_erased)
        self.assertNotIn("--no-stub", captured[0])
        self.assertIn("--no-stub", captured[1])
        self.assertLess(captured[1].index("--no-stub"), captured[1].index("read_flash"))
        self.assertNotIn("--no-stub", captured[2])
        self.assertIn("--no-stub", captured[3])
        self.assertLess(captured[3].index("--no-stub"), captured[3].index("read_flash"))

    def test_flash_device_no_stub_flag_placement(self):
        captured: list[list[str]] = []

        def fake_run(cmd, **kwargs):
            captured.append(list(cmd))
            self.assertFalse(kwargs.get("shell", False))
            return MagicMock(returncode=0, stdout="Wrote OK", stderr="")

        with tempfile.TemporaryDirectory() as tmpdir:
            nvs_bin = Path(tmpdir) / "nvs.bin"
            nvs_bin.write_bytes(b"\xff" * DEFAULT_PARTITION_SIZE)
            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run),
            ):
                flash_device(
                    port="/dev/ttyUSB0",
                    baud=115200,
                    nvs_offset=0x9000,
                    nvs_bin=nvs_bin,
                    before="default_reset",
                    after="hard_reset",
                )
                flash_device(
                    port="/dev/ttyUSB0",
                    baud=115200,
                    nvs_offset=0x9000,
                    nvs_bin=nvs_bin,
                    before="default_reset",
                    after="hard_reset",
                    no_stub=True,
                )

        self.assertNotIn("--no-stub", captured[0])
        self.assertIn("--no-stub", captured[1])
        self.assertLess(captured[1].index("--no-stub"), captured[1].index("write_flash"))

    def test_run_provisioning_propagates_no_stub_blank_and_already_provisioned(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            build_dir = _create_prebuilt_build_dir(Path(tmpdir))

            # Flow 1: Blank node -> read_flash, read_mac, write_flash all receive --no-stub before subcommand
            blank_cmds: list[list[str]] = []

            def fake_run_blank(cmd, **kwargs):
                blank_cmds.append(list(cmd))
                if "read_flash" in cmd:
                    Path(cmd[-1]).write_bytes(b"\xff" * DEFAULT_PARTITION_SIZE)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                if "read_mac" in cmd:
                    return MagicMock(returncode=0, stdout="MAC: 24:0a:c4:01:02:03\n", stderr="")
                if "write_flash" in cmd:
                    return MagicMock(returncode=0, stdout="Wrote OK", stderr="")
                raise AssertionError(f"Unexpected esptool command: {cmd}")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run_blank),
            ):
                rc_blank = run_provisioning(
                    ProvisioningConfig(
                        port="/dev/ttyUSB0",
                        baud=115200,
                        build_dir=build_dir,
                        mock_backend=True,
                        dry_run=False,
                        no_stub=True,
                    )
                )

            self.assertEqual(rc_blank, EXIT_SUCCESS)
            self.assertEqual(len(blank_cmds), 3)
            for cmd, subcmd in zip(blank_cmds, ("read_flash", "read_mac", "write_flash")):
                self.assertIn("--no-stub", cmd)
                self.assertLess(cmd.index("--no-stub"), cmd.index(subcmd))

            # Flow 2: Already-provisioned node (DEC-SEC-06 firmware-only upgrade) -> read_flash and write_flash
            existing_nvs = synthesize_nvs_partition(
                device_mac="112233445566",
                k_join_hex="aa" * 32,
                join_counter=7,
                k_beacon_hex="bb" * 32,
            )
            upgrade_cmds: list[list[str]] = []

            def fake_run_upgrade(cmd, **kwargs):
                upgrade_cmds.append(list(cmd))
                if "read_flash" in cmd:
                    Path(cmd[-1]).write_bytes(existing_nvs)
                    return MagicMock(returncode=0, stdout="Read OK", stderr="")
                if "write_flash" in cmd:
                    return MagicMock(returncode=0, stdout="Wrote OK", stderr="")
                raise AssertionError(f"Unexpected esptool command: {cmd}")

            with (
                patch("tools.provisioning.provision_node.find_esptool_path", return_value="/usr/bin/esptool.py"),
                patch("tools.provisioning.provision_node.subprocess.run", side_effect=fake_run_upgrade),
                patch("tools.provisioning.provision_node.register_device_with_backend") as mock_reg,
            ):
                rc_upgrade = run_provisioning(
                    ProvisioningConfig(
                        port="/dev/ttyUSB0",
                        baud=115200,
                        build_dir=build_dir,
                        mock_backend=True,
                        dry_run=False,
                        no_stub=True,
                    )
                )

            self.assertEqual(rc_upgrade, EXIT_SUCCESS)
            mock_reg.assert_not_called()
            self.assertEqual(len(upgrade_cmds), 2)
            for cmd, subcmd in zip(upgrade_cmds, ("read_flash", "write_flash")):
                self.assertIn("--no-stub", cmd)
                self.assertLess(cmd.index("--no-stub"), cmd.index(subcmd))
            # DEC-SEC-06: NVS partition offset 0x9000 must NOT be written
            self.assertNotIn("0x9000", upgrade_cmds[1])

    def test_config_from_args_no_stub_precedence_and_fail_closed(self):
        self.assertIn("PROVISION_NO_STUB", ALLOWED_ENV_FILE_KEYS)
        parser = build_parser()

        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            env_file_true = root / "true.env"
            env_file_true.write_text("PROVISION_NO_STUB=1\n", encoding="utf-8")

            # Default is False
            cfg_default = config_from_args(parser.parse_args([]), environ={})
            self.assertFalse(cfg_default.no_stub)

            # --env-file enables no_stub
            cfg_file = config_from_args(parser.parse_args(["-e", str(env_file_true)]), environ={})
            self.assertTrue(cfg_file.no_stub)

            # env PROVISION_NO_STUB=0 overrides --env-file PROVISION_NO_STUB=1
            cfg_env_override = config_from_args(
                parser.parse_args(["-e", str(env_file_true)]),
                environ={"PROVISION_NO_STUB": "0"},
            )
            self.assertFalse(cfg_env_override.no_stub)

            # CLI --no-stub overrides env PROVISION_NO_STUB=0
            cfg_cli_override = config_from_args(
                parser.parse_args(["-e", str(env_file_true), "--no-stub"]),
                environ={"PROVISION_NO_STUB": "0"},
            )
            self.assertTrue(cfg_cli_override.no_stub)

            # Case-insensitive valid values in env
            for raw, expected in (
                ("1", True),
                ("true", True),
                ("YES", True),
                ("On", True),
                ("0", False),
                ("FALSE", False),
                ("no", False),
                ("off", False),
            ):
                cfg_val = config_from_args(parser.parse_args([]), environ={"PROVISION_NO_STUB": raw})
                self.assertIs(cfg_val.no_stub, expected)

            # Invalid values in env fail closed
            for bad in ("2", "maybe", "tru"):
                with self.assertRaises(ProvisioningError):
                    config_from_args(parser.parse_args([]), environ={"PROVISION_NO_STUB": bad})

            # Invalid values in --env-file fail closed
            for idx, bad in enumerate(("2", "maybe", "tru")):
                bad_file = root / f"bad_{idx}.env"
                bad_file.write_text(f"PROVISION_NO_STUB={bad}\n", encoding="utf-8")
                with self.assertRaises(ProvisioningError):
                    config_from_args(parser.parse_args(["-e", str(bad_file)]), environ={})


if __name__ == "__main__":
    unittest.main()
