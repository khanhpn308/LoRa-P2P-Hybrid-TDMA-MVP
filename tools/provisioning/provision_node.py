#!/usr/bin/env python3
"""Factory Flashing & NVS K_JOIN Provisioning CLI Tool for Sensor Nodes.

Automates the provisioning workflow for ESP32 Sensor Nodes:
  1. Generates 256-bit CSPRNG root key K_JOIN and acquires unique device MAC.
  2. Registers device identity and K_JOIN with Backend via POST /api/v1/devices/provision.
  3. Synthesizes an ESP-IDF v6.1 compatible NVS credentials binary partition.
  4. Flashes NVS credentials partition and optional firmware binary via esptool.py.
  5. Enforces security guarantees: memory zeroization, secure disk erasure, masked logs.
  6. Supports full --dry-run mode for offline CI and verification without USB hardware.
"""

from __future__ import annotations

import argparse
from collections.abc import Mapping
from dataclasses import dataclass, field
import getpass
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from typing import Any, Optional
import urllib.error
import urllib.parse
import urllib.request

try:
    from tools.provisioning.nvs_generator import (
        DEFAULT_PARTITION_SIZE,
        NVSSecInspectionResult,
        generate_nvs_csv,
        inspect_nvs_sec_partition,
        synthesize_nvs_partition,
        validate_key,
        validate_mac,
    )
except ImportError:
    # Handle direct script invocation from outside module root
    script_dir = Path(__file__).resolve().parent
    repo_root = script_dir.parent.parent
    if str(repo_root) not in sys.path:
        sys.path.insert(0, str(repo_root))
    from tools.provisioning.nvs_generator import (
        DEFAULT_PARTITION_SIZE,
        NVSSecInspectionResult,
        generate_nvs_csv,
        inspect_nvs_sec_partition,
        synthesize_nvs_partition,
        validate_key,
        validate_mac,
    )


# Logging setup
logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("provision_node")


EXIT_SUCCESS = 0
EXIT_ERROR = 1
EXIT_CONFLICT = 2


class ProvisioningError(Exception):
    """Base exception for provisioning failures."""


class DeviceAlreadyProvisionedError(ProvisioningError):
    """Raised when Backend returns 409 Conflict."""


ALLOWED_FLASH_MODES = frozenset({"qio", "qout", "dio", "dout", "keep"})
ALLOWED_FLASH_FREQS = frozenset({"40m", "26m", "20m", "80m", "keep"})
FLASH_SIZE_PATTERN = re.compile(r"^(?:detect|keep|\d+(?:KB|MB))$")
ALLOWED_CHIPS = frozenset({"esp32", "esp32s2", "esp32s3", "esp32c3", "esp32c6", "esp32h2"})
ALLOWED_BEFORE_MODES = frozenset(
    {"default_reset", "default-reset", "usb_reset", "no_reset", "no_reset_no_sync"}
)
ALLOWED_AFTER_MODES = frozenset({"hard_reset", "hard-reset", "soft_reset", "no_reset", "no_reset_stub"})

DEFAULT_BACKEND_URL = "http://localhost:8080"
DEFAULT_NETWORK_ID = 1
MAX_ENV_FILE_BYTES = 65536
MAX_BEARER_TOKEN_LEN = 8192
MAX_BACKEND_RESPONSE_BYTES = 65536
ENV_KEY_PATTERN = re.compile(r"^[A-Z][A-Z0-9_]*$")
ALLOWED_ENV_FILE_KEYS = frozenset(
    {
        "PROVISION_BACKEND_URL",
        "PROVISION_TOKEN",
        "PROVISION_USERNAME",
        "PROVISION_PASSWORD",
        "PROVISION_NETWORK_ID",
        "PROVISION_PORT",
        "ESPPORT",
        "PROVISION_BUILD_DIR",
        "PROVISION_FIRMWARE_BIN",
        "PROVISION_NO_STUB",
    }
)
_SAFE_ERROR_CODE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
_SAFE_ROLE_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")


@dataclass(frozen=True)
class FlashImageSpec:
    """Validated prebuilt firmware flash image layout (never invokes `idf.py build`)."""

    segments: list[tuple[int, Path]]
    write_flash_args: list[str]
    chip: str = "esp32"
    before: Optional[str] = None
    after: Optional[str] = None
    core_offsets: dict[str, int] = field(default_factory=dict)


def validate_nvs_partition_bounds(nvs_offset: int, nvs_size: int) -> tuple[int, int]:
    """Validate NVS partition flash offset and size fail-closed before side effects."""
    if not isinstance(nvs_offset, int) or isinstance(nvs_offset, bool) or nvs_offset < 0:
        raise ProvisioningError(
            f"Invalid NVS partition offset {nvs_offset!r}: must be a non-negative integer."
        )
    min_nvs_size = 3 * 4096
    if (
        not isinstance(nvs_size, int)
        or isinstance(nvs_size, bool)
        or nvs_size < min_nvs_size
        or (nvs_size % 4096) != 0
    ):
        raise ProvisioningError(
            f"Invalid NVS partition size {nvs_size!r}: must be a multiple of 0x1000 (>= 0x{min_nvs_size:x})."
        )
    return nvs_offset, nvs_size


def validate_safe_output_path(path: Path, label: str) -> Path:
    """Validate a host output file or directory path fail-closed against option injection and symlinks."""
    raw = str(path)
    if not raw or not raw.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise ProvisioningError(f"Invalid {label} path: empty or contains forbidden control characters.")
    if raw.startswith("-"):
        raise ProvisioningError(f"Invalid {label} path '{raw}': leading '-' is not allowed.")
    if ".." in path.parts:
        raise ProvisioningError(f"Invalid {label} path '{raw}': parent traversal '..' is not allowed.")
    if path.is_symlink():
        raise ProvisioningError(f"Invalid {label} path '{raw}': symlinks are not allowed.")
    resolved = path.resolve()
    if resolved.is_symlink():
        raise ProvisioningError(f"Invalid {label} path '{resolved}': symlinks are not allowed.")
    return resolved


def validate_serial_port(port: Optional[str]) -> str:
    """Validate serial port identifier against option injection and control characters."""
    if port is None or not isinstance(port, str):
        raise ProvisioningError("Serial --port is required for hardware flashing/inspection.")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in port):
        raise ProvisioningError("Invalid serial --port: control characters are not allowed.")
    clean_port = port.strip()
    if not clean_port:
        raise ProvisioningError("Serial --port cannot be empty.")
    if clean_port.startswith("-"):
        raise ProvisioningError(f"Invalid serial --port '{clean_port}': must not start with '-'.")
    return clean_port


def validate_safe_binary_path(
    path: Path,
    label: str,
    base_dir: Optional[Path] = None,
    reject_symlink: bool = False,
) -> Path:
    """Validate a prebuilt firmware/NVS binary path fail-closed against traversal/injection."""
    raw = str(path)
    if not raw or not raw.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise ProvisioningError(f"Invalid {label} path: empty or contains forbidden control characters.")
    if raw.startswith("-"):
        raise ProvisioningError(f"Invalid {label} path '{raw}': leading '-' is not allowed.")
    if ".." in path.parts:
        raise ProvisioningError(f"Invalid {label} path '{raw}': parent traversal '..' is not allowed.")
    if reject_symlink and path.is_symlink():
        raise ProvisioningError(f"Invalid {label} path '{raw}': symlinks are not allowed.")

    if base_dir is not None:
        if path.is_absolute():
            raise ProvisioningError(
                f"Invalid {label} path '{raw}': absolute paths are not allowed inside flasher_args.json."
            )
        base_root = base_dir.resolve()
        candidate = (base_root / path).resolve()
        if not candidate.is_relative_to(base_root):
            raise ProvisioningError(
                f"Invalid {label} path '{raw}': resolved path escapes build directory '{base_root}'."
            )
    else:
        candidate = path.resolve()

    if reject_symlink and candidate.is_symlink():
        raise ProvisioningError(f"Invalid {label} path '{candidate}': symlinks are not allowed.")
    if not candidate.is_file():
        raise ProvisioningError(
            f"Prebuilt {label} binary not found at '{candidate}'. "
            "Build firmware separately first (this tool does not invoke 'idf.py build')."
        )
    return candidate


def validate_no_segment_overlaps(
    segments: list[tuple[int, Path]],
    reserved_ranges: Optional[list[tuple[int, int, str]]] = None,
) -> list[tuple[int, Path]]:
    """Verify flash segments do not overlap each other or reserved regions; return sorted."""
    enriched: list[tuple[int, int, Path]] = []
    for offset, path in segments:
        if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
            raise ProvisioningError(f"Invalid flash offset {offset!r} for '{path}': must be non-negative integer.")
        if not path.is_file():
            raise ProvisioningError(
                f"Flash binary not found at '{path}'. Build firmware first (this tool does not invoke 'idf.py build')."
            )
        size = path.stat().st_size
        end = offset + size
        enriched.append((offset, end, path))

    enriched.sort(key=lambda item: (item[0], item[1]))

    for idx in range(len(enriched) - 1):
        cur_start, cur_end, cur_path = enriched[idx]
        nxt_start, nxt_end, nxt_path = enriched[idx + 1]
        if cur_start == nxt_start or cur_end > nxt_start:
            raise ProvisioningError(
                f"Flash segment overlap detected: '{cur_path.name}' [0x{cur_start:x}, 0x{cur_end:x}) "
                f"overlaps '{nxt_path.name}' [0x{nxt_start:x}, 0x{nxt_end:x})."
            )

    if reserved_ranges:
        for res_start, res_size, res_label in reserved_ranges:
            if (
                not isinstance(res_start, int)
                or isinstance(res_start, bool)
                or res_start < 0
                or not isinstance(res_size, int)
                or isinstance(res_size, bool)
                or res_size <= 0
            ):
                raise ProvisioningError(
                    f"Invalid reserved range for {res_label}: start={res_start!r}, size={res_size!r}."
                )
            res_end = res_start + res_size
            for seg_start, seg_end, seg_path in enriched:
                overlaps_empty = (seg_start == seg_end) and (res_start <= seg_start < res_end)
                overlaps_nonempty = (seg_start < res_end) and (res_start < seg_end)
                if overlaps_empty or overlaps_nonempty:
                    raise ProvisioningError(
                        f"Flash segment '{seg_path.name}' [0x{seg_start:x}, 0x{seg_end:x}) "
                        f"overlaps reserved {res_label} [0x{res_start:x}, 0x{res_end:x})."
                    )

    return [(start, path) for start, _end, path in enriched]


def _validate_write_flash_args(raw_args: Any) -> list[str]:
    """Validate esptool write_flash arguments from flasher_args.json against strict allowlist."""
    if raw_args is None:
        return []
    if not isinstance(raw_args, list) or not all(isinstance(tok, str) for tok in raw_args):
        raise ProvisioningError("flasher_args.json 'write_flash_args' must be a list of strings.")

    validated: list[str] = []
    i = 0
    while i < len(raw_args):
        flag = raw_args[i]
        if i + 1 >= len(raw_args):
            raise ProvisioningError(f"Unsupported or incomplete write_flash_args flag '{flag}' in flasher_args.json.")
        val = raw_args[i + 1]
        if flag in ("--flash_mode", "--flash-mode"):
            if val not in ALLOWED_FLASH_MODES:
                raise ProvisioningError(f"Disallowed flash mode '{val}' in flasher_args.json.")
        elif flag in ("--flash_size", "--flash-size"):
            if not FLASH_SIZE_PATTERN.fullmatch(val):
                raise ProvisioningError(f"Disallowed flash size '{val}' in flasher_args.json.")
        elif flag in ("--flash_freq", "--flash-freq"):
            if val not in ALLOWED_FLASH_FREQS:
                raise ProvisioningError(f"Disallowed flash freq '{val}' in flasher_args.json.")
        else:
            raise ProvisioningError(f"Disallowed write_flash_args flag '{flag}' in flasher_args.json.")
        validated.extend([flag, val])
        i += 2
    return validated


def _parse_flash_offset(raw_offset: Any, label: str) -> int:
    if isinstance(raw_offset, int) and not isinstance(raw_offset, bool):
        offset = raw_offset
    elif isinstance(raw_offset, str) and raw_offset.strip():
        try:
            offset = int(raw_offset.strip(), 0)
        except ValueError as exc:
            raise ProvisioningError(f"Invalid flash offset '{raw_offset}' for {label}.") from exc
    else:
        raise ProvisioningError(f"Invalid flash offset {raw_offset!r} for {label}.")
    if offset < 0:
        raise ProvisioningError(f"Negative flash offset 0x{offset:x} for {label}.")
    return offset


def parse_flasher_args(build_dir: Path) -> FlashImageSpec:
    """Parse and strictly validate ESP-IDF prebuilt `build/flasher_args.json`."""
    raw_dir = str(build_dir)
    if not raw_dir or not raw_dir.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw_dir):
        raise ProvisioningError("Invalid --build-dir: empty or contains forbidden control characters.")
    if raw_dir.startswith("-"):
        raise ProvisioningError(f"Invalid --build-dir '{raw_dir}': leading '-' is not allowed.")
    if ".." in build_dir.parts:
        raise ProvisioningError(f"Invalid --build-dir '{raw_dir}': parent traversal '..' is not allowed.")
    if not build_dir.is_dir():
        raise ProvisioningError(
            f"Prebuilt firmware build directory not found at '{build_dir}'. "
            "Build firmware separately first (this tool does not invoke 'idf.py build')."
        )

    build_root = build_dir.resolve()
    flasher_args_path = (build_dir / "flasher_args.json").resolve()
    if not flasher_args_path.is_relative_to(build_root) or not flasher_args_path.is_file():
        raise ProvisioningError(
            f"Missing prebuilt 'flasher_args.json' in '{build_root}'. "
            "Build firmware separately first (this tool does not invoke 'idf.py build')."
        )

    try:
        data = json.loads(flasher_args_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ProvisioningError(f"Failed to parse '{flasher_args_path}': {exc}") from exc

    if not isinstance(data, dict):
        raise ProvisioningError(f"Invalid flasher_args.json in '{build_root}': root must be a JSON object.")

    flash_files = data.get("flash_files")
    if not isinstance(flash_files, dict) or not flash_files:
        raise ProvisioningError(f"Invalid flasher_args.json in '{build_root}': 'flash_files' must be a non-empty map.")

    write_flash_args = _validate_write_flash_args(data.get("write_flash_args"))

    chip = "esp32"
    before: Optional[str] = None
    after: Optional[str] = None
    extra_args = data.get("extra_esptool_args")
    if extra_args is not None:
        if not isinstance(extra_args, dict):
            raise ProvisioningError("flasher_args.json 'extra_esptool_args' must be a JSON object.")
        if "chip" in extra_args and extra_args["chip"] is not None:
            raw_chip = extra_args["chip"]
            if not isinstance(raw_chip, str) or raw_chip not in ALLOWED_CHIPS:
                raise ProvisioningError(f"Disallowed chip '{raw_chip}' in flasher_args.json.")
            chip = raw_chip
        if "before" in extra_args and extra_args["before"] is not None:
            raw_before = extra_args["before"]
            if not isinstance(raw_before, str) or raw_before not in ALLOWED_BEFORE_MODES:
                raise ProvisioningError(f"Disallowed before mode '{raw_before}' in flasher_args.json.")
            before = raw_before
        if "after" in extra_args and extra_args["after"] is not None:
            raw_after = extra_args["after"]
            if not isinstance(raw_after, str) or raw_after not in ALLOWED_AFTER_MODES:
                raise ProvisioningError(f"Disallowed after mode '{raw_after}' in flasher_args.json.")
            after = raw_after

    resolved_map: dict[int, Path] = {}
    rel_map: dict[int, str] = {}
    for offset_str, rel_file in flash_files.items():
        if not isinstance(rel_file, str):
            raise ProvisioningError(f"flasher_args.json 'flash_files[{offset_str}]' path must be a string.")
        offset = _parse_flash_offset(offset_str, f"flash_files[{offset_str}]")
        if offset in resolved_map:
            raise ProvisioningError(f"Duplicate flash offset 0x{offset:x} in flasher_args.json.")
        resolved_path = validate_safe_binary_path(
            Path(rel_file),
            label=f"flash_files[{offset_str}]",
            base_dir=build_root,
        )
        resolved_map[offset] = resolved_path
        rel_map[offset] = rel_file

    # Verify all 3 core ESP-IDF sections: bootloader, partition-table, app
    core_sections = ("bootloader", "partition-table", "app")
    core_offsets: dict[str, int] = {}
    if any(section in data for section in core_sections):
        for section in core_sections:
            sec_obj = data.get(section)
            if not isinstance(sec_obj, dict):
                raise ProvisioningError(
                    f"Missing required core section '{section}' in '{flasher_args_path}'. "
                    "Full-flash requires prebuilt bootloader, partition-table, and app binaries."
                )
            sec_offset_raw = sec_obj.get("offset")
            sec_file_raw = sec_obj.get("file")
            if not isinstance(sec_file_raw, str):
                raise ProvisioningError(f"Invalid 'file' in flasher_args.json section '{section}'.")
            sec_offset = _parse_flash_offset(sec_offset_raw, section)
            sec_path = validate_safe_binary_path(Path(sec_file_raw), label=section, base_dir=build_root)
            if sec_offset not in resolved_map or resolved_map[sec_offset] != sec_path:
                raise ProvisioningError(
                    f"flasher_args.json section '{section}' (offset=0x{sec_offset:x}, file='{sec_file_raw}') "
                    "is missing from or inconsistent with 'flash_files'."
                )
            core_offsets[section] = sec_offset
    else:
        bootloader_offs = [
            off for off, rel in rel_map.items() if off == 0x1000 or "bootloader" in Path(rel).name.lower()
        ]
        part_offs = [
            off for off, rel in rel_map.items() if off == 0x8000 or "partition" in Path(rel).name.lower()
        ]
        app_offs = [
            off
            for off in rel_map
            if off not in set(bootloader_offs) and off not in set(part_offs) and off >= 0x10000
        ]
        if not bootloader_offs or not part_offs or not app_offs:
            raise ProvisioningError(
                f"Incomplete flash_files in '{flasher_args_path}': full-flash requires prebuilt "
                "bootloader, partition-table, and app binaries."
            )
        core_offsets["bootloader"] = bootloader_offs[0]
        core_offsets["partition-table"] = part_offs[0]
        core_offsets["app"] = app_offs[0]

    if len(set(core_offsets.values())) != len(core_sections):
        raise ProvisioningError(
            f"flasher_args.json core sections {list(core_sections)} must have distinct flash offsets; "
            f"got {', '.join(f'{k}=0x{v:x}' for k, v in core_offsets.items())}."
        )

    sorted_segments = validate_no_segment_overlaps(list(resolved_map.items()))
    return FlashImageSpec(
        segments=sorted_segments,
        write_flash_args=write_flash_args,
        chip=chip,
        before=before,
        after=after,
        core_offsets=core_offsets,
    )


def resolve_full_flash_images(
    build_dir: Optional[Path] = None,
    bootloader_bin: Optional[Path] = None,
    bootloader_offset: int = 0x1000,
    partition_table_bin: Optional[Path] = None,
    partition_table_offset: int = 0x8000,
    firmware_bin: Optional[Path] = None,
    firmware_offset: int = 0x10000,
    nvs_offset: int = 0x9000,
    nvs_size: int = DEFAULT_PARTITION_SIZE,
) -> FlashImageSpec:
    """Resolve and validate prebuilt firmware binaries and offsets without invoking `idf.py build`."""
    validate_nvs_partition_bounds(nvs_offset, nvs_size)

    if build_dir is not None:
        base_spec = parse_flasher_args(build_dir)
        override_specs = [
            ("bootloader", bootloader_bin, bootloader_offset),
            ("partition-table", partition_table_bin, partition_table_offset),
            ("app", firmware_bin, firmware_offset),
        ]
        removed_base_offsets = {
            base_spec.core_offsets[section_name]
            for section_name, override_path, _override_offset in override_specs
            if override_path is not None and section_name in base_spec.core_offsets
        }
        segments: list[tuple[int, Path]] = [
            (off, p) for off, p in base_spec.segments if off not in removed_base_offsets
        ]
        for section_name, override_path, override_offset in override_specs:
            if override_path is None:
                continue
            label = "firmware" if section_name == "app" else section_name
            segments.append((override_offset, validate_safe_binary_path(override_path, label)))
        write_flash_args = list(base_spec.write_flash_args)
        chip = base_spec.chip
        before = base_spec.before
        after = base_spec.after
    elif bootloader_bin is not None or partition_table_bin is not None:
        if bootloader_bin is None or partition_table_bin is None or firmware_bin is None:
            raise ProvisioningError(
                "Full-flash mode without --build-dir requires all three of "
                "--bootloader-bin, --partition-table-bin, and --firmware-bin."
            )
        segments = [
            (bootloader_offset, validate_safe_binary_path(bootloader_bin, "bootloader")),
            (partition_table_offset, validate_safe_binary_path(partition_table_bin, "partition-table")),
            (firmware_offset, validate_safe_binary_path(firmware_bin, "firmware")),
        ]
        write_flash_args = []
        chip = "esp32"
        before = None
        after = None
    elif firmware_bin is not None:
        segments = [(firmware_offset, validate_safe_binary_path(firmware_bin, "firmware"))]
        write_flash_args = []
        chip = "esp32"
        before = None
        after = None
    else:
        return FlashImageSpec(segments=[], write_flash_args=[])

    sorted_segments = validate_no_segment_overlaps(
        segments,
        reserved_ranges=[(nvs_offset, nvs_size, "NVS partition")],
    )
    return FlashImageSpec(
        segments=sorted_segments,
        write_flash_args=write_flash_args,
        chip=chip,
        before=before,
        after=after,
    )


def mask_secret(secret_hex: str) -> str:
    """Mask key material for safe logging without secret leakage."""
    if not secret_hex or len(secret_hex) < 8:
        return "[REDACTED]"
    return f"{secret_hex[:4]}...{secret_hex[-4:]} [REDACTED 256-bit Key]"


def zeroize_memory(buf: bytearray | memoryview) -> None:
    """Securely overwrite in-memory buffer with zeroes."""
    if isinstance(buf, (bytearray, memoryview)):
        for i in range(len(buf)):
            buf[i] = 0


def secure_wipe_file(file_path: Path) -> None:
    """Securely overwrite regular file data with zeroes before deletion without following symlinks."""
    try:
        if file_path.is_symlink():
            logger.warning("Refusing to securely wipe symlink path %s", file_path)
            return

        flags = os.O_WRONLY
        if hasattr(os, "O_NOFOLLOW"):
            flags |= os.O_NOFOLLOW
        try:
            fd = os.open(str(file_path), flags)
        except FileNotFoundError:
            return

        is_regular = False
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                logger.warning("Refusing to securely wipe non-regular file %s", file_path)
                return
            is_regular = True
            remaining = st.st_size
            zero_chunk = b"\x00" * 65536
            while remaining > 0:
                to_write = zero_chunk if remaining >= len(zero_chunk) else zero_chunk[:remaining]
                written = os.write(fd, to_write)
                if written <= 0:
                    raise OSError(f"Short write while wiping {file_path}")
                remaining -= written
            os.fsync(fd)
        finally:
            os.close(fd)

        if is_regular and not file_path.is_symlink():
            try:
                file_path.unlink()
            except FileNotFoundError:
                pass
    except OSError as exc:
        logger.warning("Failed secure wipe of file %s: %s", file_path, exc)


def generate_csprng_key_bytes() -> bytearray:
    """Generate cryptographically secure 256-bit random key in mutable bytearray."""
    return bytearray(secrets.token_bytes(32))


def generate_synthetic_mac() -> str:
    """Generate a locally administered, unicast 6-byte MAC address for testing/dry-run."""
    # Byte 0 has bit 1 set (locally administered) and bit 0 cleared (unicast) => 0x02
    random_tail = secrets.token_bytes(5)
    return "02" + random_tail.hex()


def parse_mac_from_esptool_output(output: str) -> str:
    """Extract 12-hex MAC address from esptool read_mac output."""
    match = re.search(r"MAC:\s*([0-9a-fA-F: -]{12,17})", output)
    if not match:
        raise ProvisioningError(f"Could not parse chip MAC address from esptool output:\n{output}")
    raw_mac = match.group(1).replace(":", "").replace("-", "").replace(" ", "").strip().lower()
    return validate_mac(raw_mac)


def find_esptool_path(custom_path: Optional[str] = None) -> str:
    """Locate esptool.py executable in system or virtualenvs."""
    if custom_path:
        if Path(custom_path).is_file():
            return custom_path
        which = shutil.which(custom_path)
        if which:
            return which
        raise ProvisioningError(f"Specified esptool not found: {custom_path}")

    # Check PATH
    for name in ("esptool.py", "esptool"):
        which = shutil.which(name)
        if which:
            return which

    # Check IDF_PATH
    idf_path = os.environ.get("IDF_PATH")
    if idf_path:
        candidate = Path(idf_path) / "components" / "esptool_py" / "esptool" / "esptool.py"
        if candidate.is_file():
            return str(candidate)

    # Check common ~/.espressif python envs
    home_espressif = Path.home() / ".espressif" / "python_env"
    if home_espressif.is_dir():
        for env_dir in home_espressif.iterdir():
            candidate = env_dir / "bin" / "esptool.py"
            if candidate.is_file():
                return str(candidate)

    raise ProvisioningError("esptool.py not found in PATH or ~/.espressif virtualenvs")


def _scrub_secret(text: str, *secrets_to_scrub: Optional[str]) -> str:
    """Remove raw and repr-escaped occurrences of secret material from error text."""
    sanitized = text
    variants: list[str] = []
    for secret in secrets_to_scrub:
        if not secret:
            continue
        candidates = (
            secret,
            repr(secret)[1:-1],
            repr(secret.encode("utf-8", errors="replace"))[2:-1],
        )
        for cand in candidates:
            if cand and cand not in variants:
                variants.append(cand)
    variants.sort(key=len, reverse=True)
    for variant in variants:
        sanitized = sanitized.replace(variant, "[REDACTED]")
    return sanitized


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Fail closed on all HTTP 3xx redirects to protect credentials and keys."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        if fp is not None:
            try:
                fp.close()
            except OSError:
                pass
        raise ProvisioningError(
            f"Refusing to follow HTTP {code} redirect to protect credentials and keys."
        )

    def http_error_302(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
    ) -> Any:
        return self.redirect_request(req, fp, code, msg, headers, "")

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


_NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirectHandler())


def _urlopen_no_redirect(req: urllib.request.Request, timeout: float) -> Any:
    """Execute an HTTP(S) request without following any HTTP 3xx redirects."""
    return _NO_REDIRECT_OPENER.open(req, timeout=timeout)


def _validate_bearer_token(token: Any, label: str = "Bearer token") -> str:
    """Validate Bearer token fail-closed against control chars, whitespace, non-ASCII, and excessive length."""
    if not isinstance(token, str):
        raise ProvisioningError(f"Invalid {label}: must be a non-empty printable ASCII string.")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in token):
        raise ProvisioningError(f"Invalid {label}: control characters are not allowed.")
    clean = token.strip()
    if not clean or len(clean) > MAX_BEARER_TOKEN_LEN:
        raise ProvisioningError(
            f"Invalid {label}: length must be between 1 and {MAX_BEARER_TOKEN_LEN} characters."
        )
    if not all(33 <= ord(ch) <= 126 for ch in clean):
        raise ProvisioningError(
            f"Invalid {label}: must contain only printable non-whitespace ASCII characters."
        )
    return clean


def _read_bounded_response(
    stream: Any,
    max_bytes: int = MAX_BACKEND_RESPONSE_BYTES,
    label: str = "Backend response",
) -> bytes:
    """Read an HTTP response or error stream up to max_bytes fail-closed."""
    raw = stream.read(max_bytes + 1)
    if not isinstance(raw, (bytes, bytearray)):
        raise ProvisioningError(f"{label} returned unexpected non-bytes payload.")
    if len(raw) > max_bytes:
        raise ProvisioningError(f"{label} exceeded maximum allowed size ({max_bytes} bytes).")
    return bytes(raw)


def _is_loopback_host(hostname: str) -> bool:
    """Return True if hostname resolves lexically to localhost or a loopback IP."""
    lower_host = hostname.lower()
    if lower_host == "localhost":
        return True
    try:
        return ipaddress.ip_address(lower_host).is_loopback
    except ValueError:
        return False


def validate_backend_url(
    backend_url: str,
    *,
    allow_insecure_http: bool = False,
    require_https_for_credentials: bool = True,
) -> str:
    """Validate Backend URL fail-closed against non-HTTP(S) schemes, embedded credentials, and cleartext HTTP."""
    if not isinstance(backend_url, str):
        raise ProvisioningError("Backend URL must be a non-empty string.")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in backend_url):
        raise ProvisioningError("Invalid Backend URL: control characters are not allowed.")
    clean_url = backend_url.strip()
    if not clean_url:
        raise ProvisioningError("Backend URL cannot be empty.")

    parsed = urllib.parse.urlparse(clean_url)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise ProvisioningError(
            f"Unsupported Backend URL scheme '{parsed.scheme}': only 'http' and 'https' are allowed."
        )
    if parsed.username is not None or parsed.password is not None:
        raise ProvisioningError("Backend URL must not contain embedded username or password credentials.")

    hostname = parsed.hostname
    if not hostname:
        raise ProvisioningError("Invalid Backend URL: missing hostname.")
    try:
        _ = parsed.port
    except ValueError as exc:
        raise ProvisioningError("Invalid Backend URL: invalid port number.") from exc
    if parsed.params or parsed.query or parsed.fragment:
        raise ProvisioningError("Invalid Backend URL: query parameters and fragments are not allowed.")

    if scheme == "http" and require_https_for_credentials and not _is_loopback_host(hostname):
        if not allow_insecure_http:
            raise ProvisioningError(
                f"Refusing to send credentials or device keys over non-loopback http:// host '{hostname}'. "
                "Use https:// or pass --allow-insecure-http explicitly."
            )
        logger.warning(
            "Sending credentials or device keys over non-loopback http:// host '%s' (--allow-insecure-http).",
            hostname,
        )

    return clean_url.rstrip("/")


def _extract_safe_error_code(raw_body: bytes, secret: Optional[str] = None) -> Optional[str]:
    """Extract only an allowlisted short error code from a JSON error body without exposing raw content."""
    if not raw_body:
        return None
    try:
        parsed = json.loads(raw_body.decode("utf-8", errors="replace"))
    except (ValueError, json.JSONDecodeError):
        return None
    if not isinstance(parsed, dict):
        return None
    code = parsed.get("code")
    if isinstance(code, str) and _SAFE_ERROR_CODE_RE.fullmatch(code):
        if secret and secret in code:
            return None
        return code
    return None


def login_with_backend(
    backend_url: str,
    username: str, password: str,
    *,
    allow_insecure_http: bool = False,
    max_retries: int = 3,
    timeout: float = 10.0,
) -> str:
    """Authenticate against Backend POST /api/v1/auth/login and return a short-lived Bearer token."""
    clean_url = validate_backend_url(
        backend_url,
        allow_insecure_http=allow_insecure_http,
        require_https_for_credentials=True,
    )
    if not isinstance(username, str) or any(ord(ch) < 32 or ord(ch) == 127 for ch in username):
        raise ProvisioningError("Invalid Backend login username: must be a string without control characters.")
    clean_username = username.strip()
    if not (1 <= len(clean_username) <= 64):
        raise ProvisioningError("Invalid Backend login username: length must be between 1 and 64 characters.")

    if not isinstance(password, str) or not password or len(password) > 128:
        raise ProvisioningError("Invalid Backend login password: must be a non-empty string (<= 128 chars).")
    if any(ch in password for ch in ("\x00", "\r", "\n")):
        raise ProvisioningError("Invalid Backend login password: NUL and newline characters are not allowed.")
    if not isinstance(max_retries, int) or isinstance(max_retries, bool) or max_retries < 1:
        raise ProvisioningError("max_retries must be a positive integer.")

    endpoint = f"{clean_url}/api/v1/auth/login"
    payload_buf = bytearray(
        json.dumps({"username": clean_username, "password": password}).encode("utf-8")
    )
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    raw_token: Optional[str] = None
    last_error_summary = "unknown error"

    try:
        for attempt in range(1, max_retries + 1):
            try:
                req = urllib.request.Request(endpoint, data=bytes(payload_buf), headers=headers, method="POST")
                with _urlopen_no_redirect(req, timeout=timeout) as resp:
                    resp_bytes = _read_bounded_response(resp, label="Backend login response")
                try:
                    data = json.loads(resp_bytes.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                    raise ProvisioningError(
                        f"Invalid login response from Backend at {endpoint}: malformed JSON."
                    ) from exc
                if not isinstance(data, dict):
                    raise ProvisioningError(
                        f"Invalid login response from Backend at {endpoint}: expected JSON object."
                    )
                token_type = data.get("token_type")
                if token_type is not None and (
                    not isinstance(token_type, str) or token_type.strip().lower() != "bearer"
                ):
                    raise ProvisioningError(
                        "Backend login response returned unsupported token_type (expected Bearer)."
                    )
                raw_token = _validate_bearer_token(
                    data.get("access_token"),
                    label="Backend access_token",
                )
                raw_role = data.get("role")
                safe_role = (
                    raw_role
                    if isinstance(raw_role, str) and _SAFE_ROLE_RE.fullmatch(raw_role)
                    else "unknown"
                )
                logger.info(
                    "Authenticated with Backend at %s as user '%s' (role=%s).",
                    endpoint,
                    clean_username,
                    safe_role,
                )
                return raw_token

            except urllib.error.HTTPError as exc:
                try:
                    raw_err = _read_bounded_response(exc, label="Backend login error response")
                except (OSError, ProvisioningError):
                    raw_err = b""
                finally:
                    exc.close()
                if 300 <= exc.code <= 399:
                    raise ProvisioningError(
                        f"Refusing to follow HTTP {exc.code} redirect to protect credentials and keys."
                    ) from exc
                err_code = _extract_safe_error_code(raw_err, password)
                code_suffix = f" (code={err_code})" if err_code else ""

                if exc.code in (400, 401, 403):
                    reason_hint = (
                        "invalid credentials or inactive account"
                        if exc.code == 401
                        else "authentication rejected"
                    )
                    logger.error("Backend login failed at %s (HTTP %d)%s.", endpoint, exc.code, code_suffix)
                    raise ProvisioningError(
                        f"Backend login failed with HTTP {exc.code}: {reason_hint}{code_suffix}."
                    ) from exc

                if 500 <= exc.code <= 599:
                    logger.warning(
                        "Backend login transient HTTP %d error on attempt %d/%d%s.",
                        exc.code,
                        attempt,
                        max_retries,
                        code_suffix,
                    )
                    last_error_summary = f"HTTP {exc.code}{code_suffix}"
                else:
                    logger.error("Backend login failed at %s (HTTP %d)%s.", endpoint, exc.code, code_suffix)
                    raise ProvisioningError(
                        f"Backend login failed with HTTP {exc.code}{code_suffix}."
                    ) from exc

            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                safe_exc = _scrub_secret(str(exc), password)
                logger.warning(
                    "Network failure during Backend login on attempt %d/%d to %s: %s",
                    attempt,
                    max_retries,
                    endpoint,
                    safe_exc,
                )
                last_error_summary = safe_exc

            if attempt < max_retries:
                backoff_sec = 0.5 * (2 ** (attempt - 1))
                logger.info("Retrying Backend login in %.1f seconds...", backoff_sec)
                time.sleep(backoff_sec)

        raise ProvisioningError(f"Backend login failed after {max_retries} attempts: {last_error_summary}")
    finally:
        zeroize_memory(payload_buf)
        raw_token = None
        password = ""


def load_provision_env_file(env_file: Path) -> dict[str, str]:
    """Load an allowlisted local KEY=VALUE env file fail-closed without shell expansion."""
    if not isinstance(env_file, (str, os.PathLike)):
        raise ProvisioningError("Invalid --env-file path.")
    env_path = Path(env_file)
    raw = str(env_path)
    if not raw or not raw.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise ProvisioningError("Invalid --env-file path: empty or contains forbidden control characters.")
    if raw.startswith("-") or env_path.name.startswith("-"):
        raise ProvisioningError(f"Invalid --env-file path '{env_path.name}': leading '-' is not allowed.")
    if ".." in env_path.parts:
        raise ProvisioningError("Invalid --env-file path: parent traversal '..' is not allowed.")
    if env_path.is_symlink():
        raise ProvisioningError(f"Invalid --env-file '{env_path.name}': symlinks are not allowed.")

    flags = os.O_RDONLY
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    if hasattr(os, "O_NONBLOCK"):
        flags |= os.O_NONBLOCK
    try:
        fd = os.open(str(env_path), flags)
    except OSError as exc:
        raise ProvisioningError(
            f"Failed to open --env-file '{env_path.name}': {exc.strerror or exc}."
        ) from exc

    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise ProvisioningError(f"Invalid --env-file '{env_path.name}': must be a regular file.")
        if st.st_size > MAX_ENV_FILE_BYTES:
            raise ProvisioningError(
                f"Invalid --env-file '{env_path.name}': exceeds maximum size of {MAX_ENV_FILE_BYTES} bytes."
            )
        chunks: list[bytes] = []
        total_read = 0
        while True:
            chunk = os.read(fd, 8192)
            if not chunk:
                break
            total_read += len(chunk)
            if total_read > MAX_ENV_FILE_BYTES:
                raise ProvisioningError(
                    f"Invalid --env-file '{env_path.name}': exceeds maximum size of {MAX_ENV_FILE_BYTES} bytes."
                )
            chunks.append(chunk)
        raw_bytes = b"".join(chunks)
    finally:
        os.close(fd)

    try:
        content = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ProvisioningError(f"Invalid --env-file '{env_path.name}': file must be valid UTF-8.") from exc

    parsed: dict[str, str] = {}
    for lineno, line in enumerate(content.splitlines(), start=1):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if "=" not in line:
            raise ProvisioningError(
                f"Malformed line {lineno} in env file '{env_path.name}': expected KEY=VALUE."
            )
        raw_key, raw_val = line.split("=", 1)
        key = raw_key.strip()
        if len(key) > 64 or not ENV_KEY_PATTERN.fullmatch(key):
            raise ProvisioningError(
                f"Invalid key syntax on line {lineno} in env file '{env_path.name}'."
            )
        if key not in ALLOWED_ENV_FILE_KEYS:
            raise ProvisioningError(
                f"Disallowed key on line {lineno} in env file '{env_path.name}'."
            )
        val_trimmed = raw_val.strip()
        if len(val_trimmed) >= 2 and val_trimmed[0] == val_trimmed[-1] and val_trimmed[0] in ("'", '"'):
            val = val_trimmed[1:-1]
        else:
            val = val_trimmed
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in val):
            raise ProvisioningError(
                f"Invalid control character in value for key '{key}' on line {lineno} in env file '{env_path.name}'."
            )
        parsed[key] = val

    if (st.st_mode & 0o077) != 0 and any(
        parsed.get(secret_key) for secret_key in ("PROVISION_TOKEN", "PROVISION_PASSWORD")
    ):
        logger.warning(
            "Env file '%s' has permissive permissions (%03o); recommend chmod 600.",
            env_path.name,
            stat.S_IMODE(st.st_mode),
        )

    return parsed


def register_device_with_backend(
    backend_url: str,
    network_id: int,
    device_mac: str,
    k_join_hex: str,
    generation: int = 1,
    initial_join_counter: int = 0,
    token: Optional[str] = None,
    max_retries: int = 3,
    timeout: float = 10.0,
    mock_mode: bool = False,
    mock_status: int = 201,
) -> dict[str, Any]:
    """Register device identity and wrapped root key with Backend.

    Performs HTTP POST /api/v1/devices/provision with exponential backoff retries.
    Fail-closed on 409 Conflict to prevent orphan hardware keys.
    """
    clean_mac = validate_mac(device_mac)
    clean_k_join = validate_key(k_join_hex, "k_join")

    if mock_mode:
        logger.info("[MOCK BACKEND] Simulating registration for MAC=%s with status=%d", clean_mac, mock_status)
        if mock_status == 201:
            return {
                "device_mac": clean_mac,
                "network_id": network_id,
                "generation": generation,
                "status": "ACTIVE",
                "created_at": "2026-11-08T00:00:00Z",
            }
        elif mock_status == 409:
            raise DeviceAlreadyProvisionedError(
                f"Device MAC {clean_mac} is already provisioned in Backend (HTTP 409 Conflict)."
            )
        else:
            raise ProvisioningError(f"Mock Backend error: HTTP {mock_status}")

    clean_url = validate_backend_url(
        backend_url,
        allow_insecure_http=True,
        require_https_for_credentials=False,
    )
    clean_token: Optional[str] = None
    if token is not None:
        clean_token = _validate_bearer_token(token, label="Backend Bearer token")

    endpoint = f"{clean_url}/api/v1/devices/provision"
    payload = {
        "network_id": network_id,
        "device_mac": clean_mac,
        "k_join": clean_k_join,
        "generation": generation,
        "initial_join_counter": initial_join_counter,
    }
    payload_buf = bytearray(json.dumps(payload).encode("utf-8"))

    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if clean_token is not None:
        headers["Authorization"] = f"Bearer {clean_token}"

    logger.info("Registering device MAC=%s with Backend at %s", clean_mac, endpoint)

    last_error: Optional[Exception] = None

    try:
        for attempt in range(1, max_retries + 1):
            try:
                req = urllib.request.Request(endpoint, data=bytes(payload_buf), headers=headers, method="POST")
                with _urlopen_no_redirect(req, timeout=timeout) as resp:
                    resp_bytes = _read_bounded_response(resp, label="Backend registration response")
                try:
                    data = json.loads(resp_bytes.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                    raise ProvisioningError(
                        f"Invalid registration response from Backend at {endpoint}: malformed JSON."
                    ) from exc
                if not isinstance(data, dict):
                    raise ProvisioningError(
                        f"Invalid registration response from Backend at {endpoint}: expected JSON object."
                    )
                logger.info(
                    "Backend registered device successfully: MAC=%s network_id=%d generation=%d status=%s",
                    data.get("device_mac", clean_mac),
                    data.get("network_id", network_id),
                    data.get("generation", generation),
                    data.get("status", "ACTIVE"),
                )
                return data

            except urllib.error.HTTPError as exc:
                try:
                    raw_err = _read_bounded_response(exc, label="Backend registration error response")
                    err_body = _scrub_secret(
                        raw_err.decode("utf-8", errors="replace"),
                        clean_token,
                        token,
                        clean_k_join,
                    )
                except ProvisioningError:
                    err_body = f"[error body exceeded {MAX_BACKEND_RESPONSE_BYTES} bytes]"
                except OSError:
                    err_body = ""
                finally:
                    exc.close()

                if 300 <= exc.code <= 399:
                    raise ProvisioningError(
                        f"Refusing to follow HTTP {exc.code} redirect to protect credentials and keys."
                    ) from exc

                if exc.code == 409:
                    logger.error(
                        "Backend rejected registration: Device MAC %s already provisioned (HTTP 409 Conflict). Aborting flash.",
                        clean_mac,
                    )
                    raise DeviceAlreadyProvisionedError(
                        f"Device MAC {clean_mac} is already provisioned in Backend (HTTP 409 Conflict): {err_body}"
                    ) from exc

                if 500 <= exc.code <= 599:
                    logger.warning(
                        "Backend HTTP %d error on attempt %d/%d: %s",
                        exc.code,
                        attempt,
                        max_retries,
                        err_body,
                    )
                    last_error = exc
                else:
                    logger.error("Backend rejected registration (HTTP %d): %s", exc.code, err_body)
                    raise ProvisioningError(
                        f"Backend rejected registration with status {exc.code}: {err_body}"
                    ) from exc

            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                safe_exc = _scrub_secret(str(exc), clean_token, token, clean_k_join)
                logger.warning(
                    "Network connection failure on attempt %d/%d to %s: %s",
                    attempt,
                    max_retries,
                    endpoint,
                    safe_exc,
                )
                last_error = exc

            if attempt < max_retries:
                backoff_sec = 0.5 * (2 ** (attempt - 1))
                logger.info("Retrying registration in %.1f seconds...", backoff_sec)
                time.sleep(backoff_sec)

        raise ProvisioningError(
            f"Backend registration failed after {max_retries} attempts: "
            f"{_scrub_secret(str(last_error), clean_token, token, clean_k_join)}"
        )
    finally:
        zeroize_memory(payload_buf)
        clean_token = None


@dataclass
class ProvisioningConfig:
    port: Optional[str]
    baud: int = 460800
    backend_url: str = DEFAULT_BACKEND_URL
    token: Optional[str] = field(default=None, repr=False)
    network_id: int = DEFAULT_NETWORK_ID
    mac: Optional[str] = None
    firmware_bin: Optional[Path] = None
    firmware_offset: int = 0x10000
    nvs_partition_offset: int = 0x9000
    nvs_partition_size: int = DEFAULT_PARTITION_SIZE
    k_beacon: Optional[str] = field(default=None, repr=False)
    generation: int = 1
    initial_join_counter: int = 0
    dry_run: bool = False
    skip_backend: bool = False
    mock_backend: bool = False
    mock_backend_status: int = 201
    outdir: Optional[Path] = None
    keep_artifacts: bool = False
    nvs_gen_tool: Optional[str] = None
    esptool_path: Optional[str] = None
    build_dir: Optional[Path] = None
    bootloader_bin: Optional[Path] = None
    bootloader_offset: int = 0x1000
    partition_table_bin: Optional[Path] = None
    partition_table_offset: int = 0x8000
    force_reprovision: bool = False
    username: Optional[str] = None
    login_password: Optional[str] = field(default=None, repr=False)
    password_stdin: bool = False
    env_file: Optional[Path] = None
    allow_insecure_http: bool = False
    no_stub: bool = False


def format_esptool_cmd(tool: str) -> list[str]:
    """Construct base argv prefix for an already-located esptool executable/script."""
    if tool.endswith(".py"):
        py_bin = Path(tool).parent / "python"
        py_exec = str(py_bin) if py_bin.is_file() else sys.executable
        return [py_exec, tool]
    return [tool]


def build_esptool_base_cmd(esptool_path: Optional[str] = None) -> list[str]:
    """Locate esptool and construct base argv prefix without shell interpolation."""
    return format_esptool_cmd(find_esptool_path(esptool_path))


def read_chip_mac(
    port: str,
    baud: int,
    esptool_path: Optional[str] = None,
    no_stub: bool = False,
) -> str:
    """Read factory eFuse MAC from ESP32 using esptool.py."""
    clean_port = validate_serial_port(port)
    cmd = build_esptool_base_cmd(esptool_path) + [
        "--port",
        clean_port,
        "--baud",
        str(baud),
    ]
    if no_stub:
        cmd.append("--no-stub")
    cmd.append("read_mac")
    logger.info("Reading ESP32 eFuse MAC from port %s via esptool...", clean_port)
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15, check=False)
    except subprocess.SubprocessError as exc:
        raise ProvisioningError(f"esptool read_mac execution error: {exc}") from exc
    if proc.returncode != 0:
        raise ProvisioningError(
            f"esptool read_mac failed (exit code {proc.returncode}):\n{proc.stderr}\n{proc.stdout}"
        )
    return parse_mac_from_esptool_output(proc.stdout)


def read_nvs_partition(
    port: str,
    baud: int,
    nvs_offset: int,
    nvs_size: int,
    output_path: Path,
    esptool_path: Optional[str] = None,
    chip: str = "esp32",
    no_stub: bool = False,
) -> None:
    """Read raw NVS partition image from ESP32 flash via `esptool read_flash`."""
    clean_port = validate_serial_port(port)
    if chip not in ALLOWED_CHIPS:
        raise ProvisioningError(f"Disallowed chip '{chip}' for esptool read_flash.")
    if nvs_offset < 0 or nvs_size <= 0:
        raise ProvisioningError(f"Invalid NVS read_flash range: offset=0x{nvs_offset:x}, size=0x{nvs_size:x}")
    resolved_output = validate_safe_output_path(output_path, "read_flash output")

    cmd = build_esptool_base_cmd(esptool_path) + [
        "--chip",
        chip,
        "--port",
        clean_port,
        "--baud",
        str(baud),
    ]
    if no_stub:
        cmd.append("--no-stub")
    cmd.extend(
        [
            "read_flash",
            hex(nvs_offset),
            hex(nvs_size),
            str(resolved_output),
        ]
    )
    logger.info(
        "Inspecting existing NVS partition on %s (offset=0x%x, size=0x%x)...",
        clean_port,
        nvs_offset,
        nvs_size,
    )
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60, check=False)
    except subprocess.SubprocessError as exc:
        raise ProvisioningError(f"esptool read_flash execution error: {exc}") from exc
    if proc.returncode != 0:
        raise ProvisioningError(
            f"esptool read_flash failed (exit code {proc.returncode}):\n{proc.stderr}\n{proc.stdout}"
        )
    if not resolved_output.is_file() or resolved_output.stat().st_size != nvs_size:
        actual = resolved_output.stat().st_size if resolved_output.is_file() else 0
        raise ProvisioningError(
            f"esptool read_flash produced incomplete NVS dump: expected {nvs_size} bytes, got {actual}."
        )
    os.chmod(resolved_output, 0o600)


def inspect_device_nvs_sec(
    port: str,
    baud: int,
    nvs_offset: int,
    nvs_size: int,
    esptool_path: Optional[str] = None,
    chip: str = "esp32",
    no_stub: bool = False,
) -> NVSSecInspectionResult:
    """Read back and inspect the device NVS partition while zeroizing and wiping temporary data."""
    tmp_dir_obj = tempfile.TemporaryDirectory(prefix="nvs_readback_")
    os.chmod(tmp_dir_obj.name, 0o700)
    dump_path = Path(tmp_dir_obj.name) / "nvs_readback.bin"
    raw_buf: Optional[bytearray] = None
    try:
        read_nvs_partition(
            port=port,
            baud=baud,
            nvs_offset=nvs_offset,
            nvs_size=nvs_size,
            output_path=dump_path,
            esptool_path=esptool_path,
            chip=chip,
            no_stub=no_stub,
        )
        raw_buf = bytearray(nvs_size)
        with open(dump_path, "rb") as dump_file:
            bytes_read = dump_file.readinto(raw_buf)
            trailing = dump_file.read(1)
        if bytes_read != nvs_size or trailing:
            raise ProvisioningError(
                f"Unexpected NVS readback size for '{dump_path.name}': expected {nvs_size} bytes, got {bytes_read}"
                + (" (plus trailing bytes)" if trailing else "")
                + "."
            )
        return inspect_nvs_sec_partition(raw_buf)
    finally:
        if raw_buf is not None:
            zeroize_memory(raw_buf)
        secure_wipe_file(dump_path)
        try:
            tmp_dir_obj.cleanup()
        except OSError:
            pass


def flash_device(
    port: str,
    baud: int,
    nvs_offset: Optional[int] = None,
    nvs_bin: Optional[Path] = None,
    firmware_offset: Optional[int] = None,
    firmware_bin: Optional[Path] = None,
    esptool_path: Optional[str] = None,
    flash_segments: Optional[list[tuple[int, Path]]] = None,
    write_flash_args: Optional[list[str]] = None,
    chip: str = "esp32",
    before: Optional[str] = None,
    after: Optional[str] = None,
    no_stub: bool = False,
) -> None:
    """Flash NVS partition and/or prebuilt firmware segments in a single `esptool write_flash` call."""
    clean_port = validate_serial_port(port)
    if chip not in ALLOWED_CHIPS:
        raise ProvisioningError(f"Disallowed chip '{chip}' for esptool write_flash.")
    if before is not None and before not in ALLOWED_BEFORE_MODES:
        raise ProvisioningError(f"Disallowed before mode '{before}' for esptool write_flash.")
    if after is not None and after not in ALLOWED_AFTER_MODES:
        raise ProvisioningError(f"Disallowed after mode '{after}' for esptool write_flash.")

    validated_wf_args = _validate_write_flash_args(write_flash_args) if write_flash_args else []

    segments: list[tuple[int, Path]] = []
    if flash_segments:
        for seg_off, seg_path in flash_segments:
            segments.append((seg_off, validate_safe_binary_path(seg_path, "flash segment")))
    if nvs_bin is not None:
        if nvs_offset is None:
            raise ProvisioningError("nvs_offset is required when nvs_bin is provided.")
        resolved_nvs = validate_safe_binary_path(nvs_bin, "NVS", reject_symlink=True)
        segments.append((nvs_offset, resolved_nvs))

    if firmware_bin is not None:
        resolved_fw = validate_safe_binary_path(firmware_bin, "firmware")
        fw_off = firmware_offset if firmware_offset is not None else 0x10000
        already_present = any(off == fw_off and p.resolve() == resolved_fw for off, p in segments)
        if not already_present:
            segments.append((fw_off, resolved_fw))

    if not segments:
        raise ProvisioningError("No flash segments specified for esptool write_flash.")

    sorted_segments = validate_no_segment_overlaps(segments)

    cmd = build_esptool_base_cmd(esptool_path)
    cmd.extend(["--chip", chip, "--port", clean_port, "--baud", str(baud)])
    if before:
        cmd.extend(["--before", before])
    if after:
        cmd.extend(["--after", after])
    if no_stub:
        cmd.append("--no-stub")
    cmd.append("write_flash")
    if validated_wf_args:
        cmd.extend(validated_wf_args)
    for off, seg_path in sorted_segments:
        cmd.extend([hex(off), str(seg_path.resolve())])

    logger.info("Executing esptool flashing command: %s", " ".join(cmd))
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180, check=False)
    except subprocess.SubprocessError as exc:
        raise ProvisioningError(f"esptool write_flash execution error: {exc}") from exc
    if proc.returncode != 0:
        raise ProvisioningError(
            f"esptool write_flash failed (exit code {proc.returncode}):\n{proc.stderr}\n{proc.stdout}"
        )
    logger.info("Flashing completed successfully.")


def resolve_login_password(config: ProvisioningConfig, username: str) -> str:
    """Resolve Backend login password lazily without ever accepting a CLI --password flag."""
    if config.password_stdin:
        line = sys.stdin.readline()
        secret = line.rstrip("\r\n")
        if not secret:
            raise ProvisioningError("No password provided on stdin (--password-stdin).")
        return secret

    if config.login_password:
        return config.login_password

    if sys.stdin.isatty():
        secret = getpass.getpass(f"Backend password for '{username}': ")
        if not secret:
            raise ProvisioningError("Empty password entered.")
        return secret

    raise ProvisioningError(
        "Backend login password required: set PROVISION_PASSWORD, use --password-stdin, "
        "provide --token/PROVISION_TOKEN, or run in an interactive TTY."
    )


def run_provisioning(config: ProvisioningConfig) -> int:
    """Execute complete provisioning and flashing lifecycle with DEC-SEC-06 protection."""
    temp_dir_obj: Optional[tempfile.TemporaryDirectory] = None
    created_files: list[Path] = []
    k_join_raw: Optional[bytearray] = None
    k_beacon_raw: Optional[bytearray] = None
    pwd_buf: Optional[bytearray] = None
    token_buf: Optional[bytearray] = None
    raw_pwd: Optional[str] = None
    effective_token: Optional[str] = None

    try:
        # 0. Resolve and validate prebuilt full-flash images and --outdir fail-closed first
        validated_outdir: Optional[Path] = None
        if config.outdir is not None:
            validated_outdir = validate_safe_output_path(Path(config.outdir), "--outdir")
            if validated_outdir.exists() and not validated_outdir.is_dir():
                raise ProvisioningError(f"Invalid --outdir '{validated_outdir}': path exists and is not a directory.")

        flash_spec = resolve_full_flash_images(
            build_dir=config.build_dir,
            bootloader_bin=config.bootloader_bin,
            bootloader_offset=config.bootloader_offset,
            partition_table_bin=config.partition_table_bin,
            partition_table_offset=config.partition_table_offset,
            firmware_bin=config.firmware_bin,
            firmware_offset=config.firmware_offset,
            nvs_offset=config.nvs_partition_offset,
            nvs_size=config.nvs_partition_size,
        )

        # 1. Hardware Protection Gate (DEC-SEC-06): never overwrite existing nvs_sec unless forced
        clean_port: Optional[str] = None
        if not config.dry_run:
            clean_port = validate_serial_port(config.port)
            if not config.force_reprovision:
                inspection = inspect_device_nvs_sec(
                    port=clean_port,
                    baud=config.baud,
                    nvs_offset=config.nvs_partition_offset,
                    nvs_size=config.nvs_partition_size,
                    esptool_path=config.esptool_path,
                    chip=flash_spec.chip,
                    no_stub=config.no_stub,
                )
                if inspection.corrupt_or_unrecognized:
                    raise ProvisioningError(
                        "NVS partition contains non-empty unrecognized/corrupt data; "
                        "refusing to overwrite without --force-reprovision."
                    )
                if inspection.has_nvs_sec_namespace and not inspection.has_valid_k_join:
                    raise ProvisioningError(
                        "Existing 'nvs_sec' namespace detected without a valid non-zero K_JOIN; "
                        "refusing to overwrite potential monotonic JOIN_COUNTER without --force-reprovision (DEC-SEC-06)."
                    )
                if inspection.has_node_join_counter and not inspection.is_provisioned:
                    raise ProvisioningError(
                        f"Existing monotonic 'node_join:join_ctr' ({inspection.node_join_counter}) detected "
                        "without valid 'nvs_sec'; refusing to overwrite without --force-reprovision (DEC-SEC-06)."
                    )
                if inspection.is_provisioned:
                    logger.info(
                        "Existing valid nvs_sec detected on %s (device_mac=%s, join_counter=%s, k_beacon_present=%s). "
                        "Preserving K_JOIN and monotonic JOIN_COUNTER (DEC-SEC-06); skipping re-provisioning.",
                        clean_port,
                        inspection.device_mac or "unknown",
                        inspection.join_counter if inspection.join_counter is not None else "unknown",
                        inspection.has_k_beacon,
                    )
                    if flash_spec.segments:
                        flash_device(
                            port=clean_port,
                            baud=config.baud,
                            nvs_offset=None,
                            nvs_bin=None,
                            esptool_path=config.esptool_path,
                            flash_segments=flash_spec.segments,
                            write_flash_args=flash_spec.write_flash_args,
                            chip=flash_spec.chip,
                            before=flash_spec.before,
                            after=flash_spec.after,
                            no_stub=config.no_stub,
                        )
                        logger.info("Firmware-only full flash completed while preserving existing nvs_sec.")
                    else:
                        logger.info("Existing nvs_sec preserved; no firmware binaries requested to flash.")
                    return EXIT_SUCCESS
            else:
                logger.warning(
                    "--force-reprovision enabled: existing nvs_sec credentials and monotonic JOIN_COUNTER "
                    "will be overwritten on %s.",
                    clean_port,
                )

        # 2. Acquire Target MAC Address
        if config.mac:
            target_mac = validate_mac(config.mac)
            logger.info("Using user-specified target MAC: %s", target_mac)
        elif config.dry_run:
            target_mac = generate_synthetic_mac()
            logger.info("[DRY-RUN] Generated simulated test MAC: %s", target_mac)
        else:
            assert clean_port is not None
            target_mac = read_chip_mac(
                clean_port,
                config.baud,
                config.esptool_path,
                no_stub=config.no_stub,
            )
            logger.info("Successfully read chip eFuse MAC: %s", target_mac)

        # 3. Validate Backend URL & Lazily Resolve Bearer Token (only after DEC-SEC-06 confirms provisioning is needed)
        validated_backend_url = config.backend_url
        if not config.skip_backend and not config.mock_backend:
            validated_backend_url = validate_backend_url(
                config.backend_url,
                allow_insecure_http=config.allow_insecure_http,
                require_https_for_credentials=True,
            )
            if config.token is not None:
                effective_token = _validate_bearer_token(config.token, label="Backend Bearer token")
                token_buf = bytearray(effective_token.encode("utf-8"))
            elif config.username and config.username.strip():
                clean_user = config.username.strip()
                raw_pwd = resolve_login_password(config, clean_user)
                pwd_buf = bytearray(raw_pwd.encode("utf-8"))
                effective_token = login_with_backend(
                    validated_backend_url,
                    clean_user,
                    raw_pwd,
                    allow_insecure_http=config.allow_insecure_http,
                )
                token_buf = bytearray(effective_token.encode("utf-8"))
            elif config.password_stdin or config.login_password:
                raise ProvisioningError("--username (or PROVISION_USERNAME) is required for Backend login.")
            else:
                effective_token = None

        # 4. Generate CSPRNG Cryptographic Keys
        k_join_raw = generate_csprng_key_bytes()
        k_join_hex = bytes(k_join_raw).hex()

        if config.k_beacon:
            k_beacon_hex = validate_key(config.k_beacon, "k_beacon")
        else:
            k_beacon_raw = generate_csprng_key_bytes()
            k_beacon_hex = bytes(k_beacon_raw).hex()

        logger.info(
            "Generated CSPRNG root key K_JOIN: %s",
            mask_secret(k_join_hex),
        )
        logger.info(
            "Configured beacon key K_BEACON: %s",
            mask_secret(k_beacon_hex),
        )

        # 5. Register Identity and K_JOIN with Backend
        if not config.skip_backend:
            register_device_with_backend(
                backend_url=validated_backend_url,
                network_id=config.network_id,
                device_mac=target_mac,
                k_join_hex=k_join_hex,
                generation=config.generation,
                initial_join_counter=config.initial_join_counter,
                token=effective_token,
                mock_mode=config.mock_backend,
                mock_status=config.mock_backend_status,
            )
        else:
            logger.info("[DRY-RUN] Backend registration skipped (--skip-backend).")

        # 6. Prepare Workspace Directory for NVS Synthesis
        if validated_outdir is not None:
            work_dir = validated_outdir
            work_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
            os.chmod(work_dir, 0o700)
        else:
            temp_dir_obj = tempfile.TemporaryDirectory(prefix="nvs_prov_")
            os.chmod(temp_dir_obj.name, 0o700)
            work_dir = Path(temp_dir_obj.name)

        nvs_csv_path = work_dir / f"nvs_sec_{target_mac}.csv"
        nvs_bin_path = work_dir / f"nvs_credentials_{target_mac}.bin"
        if nvs_csv_path.is_symlink() or nvs_bin_path.is_symlink():
            raise ProvisioningError(
                f"Refusing to overwrite pre-existing symlink artifact path in '{work_dir}'."
            )
        created_files.extend([nvs_csv_path, nvs_bin_path])

        # 7. Synthesize NVS Partition Binary (ESP-IDF v6.1 Format)
        logger.info(
            "Synthesizing NVS partition (size=0x%x) to %s...",
            config.nvs_partition_size,
            nvs_bin_path,
        )
        synthesize_nvs_partition(
            device_mac=target_mac,
            k_join_hex=k_join_hex,
            join_counter=config.initial_join_counter,
            k_beacon_hex=k_beacon_hex,
            partition_size=config.nvs_partition_size,
            output_bin=nvs_bin_path,
            output_csv=nvs_csv_path,
            use_external_tool=bool(config.nvs_gen_tool),
            nvs_tool_path=config.nvs_gen_tool,
        )
        if nvs_bin_path.is_file():
            os.chmod(nvs_bin_path, 0o600)
        if nvs_csv_path.is_file():
            os.chmod(nvs_csv_path, 0o600)
        logger.info("NVS credentials binary partition created (%d bytes).", nvs_bin_path.stat().st_size)

        # 8. Flash Device or Simulate Flash
        if config.dry_run:
            logger.info(
                "[DRY-RUN] Flashing simulated: NVS partition (offset=0x%x, size=0x%x)",
                config.nvs_partition_offset,
                config.nvs_partition_size,
            )
            for seg_offset, seg_path in flash_spec.segments:
                logger.info(
                    "[DRY-RUN] Flashing simulated: Firmware binary %s at offset 0x%x",
                    seg_path,
                    seg_offset,
                )
            if flash_spec.write_flash_args:
                logger.info(
                    "[DRY-RUN] Validated esptool write_flash_args: %s",
                    " ".join(flash_spec.write_flash_args),
                )
            logger.info("[DRY-RUN] Provisioning cycle completed successfully.")
        else:
            assert clean_port is not None
            flash_device(
                port=clean_port,
                baud=config.baud,
                nvs_offset=config.nvs_partition_offset,
                nvs_bin=nvs_bin_path,
                esptool_path=config.esptool_path,
                flash_segments=flash_spec.segments,
                write_flash_args=flash_spec.write_flash_args,
                chip=flash_spec.chip,
                before=flash_spec.before,
                after=flash_spec.after,
                no_stub=config.no_stub,
            )
            logger.info("Hardware provisioning and flashing completed successfully for MAC=%s.", target_mac)

        return EXIT_SUCCESS

    except DeviceAlreadyProvisionedError as exc:
        logger.error(
            "PROVISIONING CONFLICT: %s",
            _scrub_secret(str(exc), raw_pwd, effective_token, config.token, config.login_password),
        )
        return EXIT_CONFLICT

    except Exception as exc:
        logger.error(
            "PROVISIONING FAILED: %s",
            _scrub_secret(str(exc), raw_pwd, effective_token, config.token, config.login_password),
        )
        return EXIT_ERROR

    finally:
        # 9. Secure Memory Zeroization
        if k_join_raw is not None:
            zeroize_memory(k_join_raw)
        if k_beacon_raw is not None:
            zeroize_memory(k_beacon_raw)
        if pwd_buf is not None:
            zeroize_memory(pwd_buf)
        if token_buf is not None:
            zeroize_memory(token_buf)
        raw_pwd = None
        effective_token = None

        # 10. Secure Disk Cleanup
        if not config.keep_artifacts:
            for file_path in created_files:
                secure_wipe_file(file_path)
            if temp_dir_obj:
                try:
                    temp_dir_obj.cleanup()
                except OSError:
                    pass
        else:
            logger.info("Retaining generated provisioning artifacts in: %s", created_files)


class _TrackExplicitAction(argparse.Action):
    """Record explicitly provided CLI flags on namespace._explicit_cli_args while preserving defaults."""

    def __call__(
        self,
        parser: argparse.ArgumentParser,
        namespace: argparse.Namespace,
        values: Any,
        option_string: Optional[str] = None,
    ) -> None:
        setattr(namespace, self.dest, values)
        existing = getattr(namespace, "_explicit_cli_args", None)
        explicit = set(existing) if existing is not None else set()
        explicit.add(self.dest)
        setattr(namespace, "_explicit_cli_args", explicit)


def add_node_arguments(parser: argparse.ArgumentParser) -> argparse.ArgumentParser:
    """Register Sensor Node flashing and NVS K_JOIN provisioning CLI arguments."""
    # Target Hardware Flashing
    parser.add_argument(
        "-p",
        "--port",
        action=_TrackExplicitAction,
        type=str,
        default=None,
        help="Serial port path (e.g. /dev/ttyUSB0 or COM3; fallback: PROVISION_PORT / ESPPORT)",
    )
    parser.add_argument("--baud", type=int, default=460800, help="Serial flashing baud rate")
    parser.add_argument(
        "--no-stub",
        action="store_true",
        default=False,
        help="Disable esptool RAM stub flasher (use ROM bootloader; useful for WSL2 vhci_hcd/CH340 compatibility; fallback: PROVISION_NO_STUB)",
    )
    parser.add_argument(
        "--mac",
        type=str,
        default=None,
        help="Target 12-hex MAC address (if omitted, read from chip eFuse via esptool)",
    )
    parser.add_argument(
        "-b",
        "--build-dir",
        action=_TrackExplicitAction,
        type=Path,
        default=None,
        help="Path to prebuilt ESP-IDF build/ directory containing flasher_args.json (never runs idf.py build)",
    )
    parser.add_argument(
        "--bootloader-bin",
        type=Path,
        default=None,
        help="Optional path to prebuilt bootloader.bin for full-flash",
    )
    parser.add_argument(
        "--bootloader-offset",
        type=lambda x: int(x, 0),
        default=0x1000,
        help="Flash offset for bootloader.bin",
    )
    parser.add_argument(
        "--partition-table-bin",
        type=Path,
        default=None,
        help="Optional path to prebuilt partition-table.bin for full-flash",
    )
    parser.add_argument(
        "--partition-table-offset",
        type=lambda x: int(x, 0),
        default=0x8000,
        help="Flash offset for partition-table.bin",
    )
    parser.add_argument(
        "--firmware-bin",
        action=_TrackExplicitAction,
        type=Path,
        default=None,
        help="Optional path to compiled sensor_node.bin to flash alongside credentials",
    )
    parser.add_argument(
        "--firmware-offset",
        type=lambda x: int(x, 0),
        default=0x10000,
        help="Flash offset for firmware binary",
    )
    parser.add_argument(
        "--nvs-partition-offset",
        type=lambda x: int(x, 0),
        default=0x9000,
        help="Flash offset for NVS credentials partition",
    )
    parser.add_argument(
        "--nvs-partition-size",
        type=lambda x: int(x, 0),
        default=DEFAULT_PARTITION_SIZE,
        help="Size of NVS credentials partition in bytes (multiple of 4096)",
    )
    parser.add_argument(
        "--force-reprovision",
        action="store_true",
        help="Explicitly overwrite existing nvs_sec K_JOIN and monotonic JOIN_COUNTER (DEC-SEC-06 override)",
    )

    # Backend REST API Parameters
    parser.add_argument(
        "--backend-url",
        action=_TrackExplicitAction,
        type=str,
        default=DEFAULT_BACKEND_URL,
        help="Backend base URL (fallback: PROVISION_BACKEND_URL)",
    )
    parser.add_argument(
        "--token",
        "--api-key",
        dest="token",
        action=_TrackExplicitAction,
        type=str,
        default=None,
        help="Bearer token for Backend POST /api/v1/devices/provision (fallback: PROVISION_TOKEN)",
    )
    parser.add_argument(
        "-u",
        "--username",
        action=_TrackExplicitAction,
        type=str,
        default=None,
        help="Backend login username for automatic POST /api/v1/auth/login when --token is omitted",
    )
    parser.add_argument(
        "--password-stdin",
        action="store_true",
        help="Read Backend login password from stdin (single line) when auto-login is needed",
    )
    parser.add_argument(
        "--allow-insecure-http",
        action="store_true",
        help="Explicitly allow sending credentials and device keys over non-loopback http:// (NOT recommended)",
    )
    parser.add_argument(
        "-n",
        "--network-id",
        action=_TrackExplicitAction,
        type=int,
        default=DEFAULT_NETWORK_ID,
        help="Target LoRa network identifier (fallback: PROVISION_NETWORK_ID)",
    )
    parser.add_argument(
        "-e",
        "--env-file",
        action=_TrackExplicitAction,
        type=Path,
        default=None,
        help="Path to local gitignored env file (e.g. .env.provision) with allowlisted PROVISION_* / ESPPORT keys",
    )
    parser.add_argument("--generation", type=int, default=1, help="Initial key generation counter")
    parser.add_argument(
        "--initial-join-counter",
        type=int,
        default=0,
        help="Initial monotonic flash join counter (default 0)",
    )
    parser.add_argument(
        "--k-beacon",
        type=str,
        default=None,
        help="Optional 64-hex K_BEACON key (if omitted, generated via CSPRNG)",
    )

    # Mode & Testing Flags
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Simulate generation, registration, and binary synthesis without opening serial port or flashing",
    )
    parser.add_argument(
        "--skip-backend",
        action="store_true",
        help="Skip Backend registration HTTP request (useful for offline generation)",
    )
    parser.add_argument(
        "--mock-backend",
        action="store_true",
        help="Simulate Backend response locally without network calls",
    )
    parser.add_argument(
        "--mock-backend-status",
        type=int,
        default=201,
        help="Simulated HTTP status code when --mock-backend is enabled (e.g. 201 or 409)",
    )
    parser.add_argument(
        "--outdir",
        type=Path,
        default=None,
        help="Directory to save generated CSV and binary partition files",
    )
    parser.add_argument(
        "--keep-artifacts",
        action="store_true",
        help="Do not wipe temporary CSV and binary partition files after completion",
    )
    parser.add_argument(
        "--nvs-gen-tool",
        type=str,
        default=None,
        help="Optional path or command to external nvs_partition_gen.py",
    )
    parser.add_argument(
        "--esptool-path",
        type=str,
        default=None,
        help="Optional path to custom esptool.py executable",
    )
    return parser


def build_parser() -> argparse.ArgumentParser:
    """Construct command-line argument parser."""
    parser = argparse.ArgumentParser(
        description="Factory Flashing & NVS K_JOIN Provisioning CLI Tool for LoRa Sensor Nodes",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    return add_node_arguments(parser)


def _nonempty_str(val: Optional[str]) -> Optional[str]:
    if isinstance(val, str):
        stripped = val.strip()
        if stripped:
            return stripped
    return None


def _nonempty_secret(val: Optional[str]) -> Optional[str]:
    if isinstance(val, str) and val != "":
        return val
    return None


_BOOL_TRUE_VALUES = frozenset({"1", "true", "yes", "on"})
_BOOL_FALSE_VALUES = frozenset({"0", "false", "no", "off"})


def _parse_bool_flag(raw_value: Any, source_label: str) -> bool:
    if isinstance(raw_value, bool):
        return raw_value
    if isinstance(raw_value, str):
        normalized = raw_value.strip().lower()
        if normalized in _BOOL_TRUE_VALUES:
            return True
        if normalized in _BOOL_FALSE_VALUES:
            return False
    raise ProvisioningError(
        f"Invalid boolean value for {source_label}: expected one of 1/true/yes/on or 0/false/no/off."
    )


def _parse_network_id(raw_value: Any, source_label: str) -> int:
    if isinstance(raw_value, int) and not isinstance(raw_value, bool):
        parsed = raw_value
    elif isinstance(raw_value, str):
        try:
            parsed = int(raw_value.strip(), 10)
        except ValueError as exc:
            raise ProvisioningError(
                f"Invalid network_id from {source_label}: must be a positive base-10 integer."
            ) from exc
    else:
        raise ProvisioningError(f"Invalid network_id from {source_label}: must be a positive integer.")
    if parsed < 1:
        raise ProvisioningError(f"Invalid network_id from {source_label}: must be >= 1.")
    return parsed


def config_from_args(
    args: argparse.Namespace,
    environ: Optional[Mapping[str, str]] = None,
) -> ProvisioningConfig:
    """Convert parsed CLI namespace into ProvisioningConfig with precedence CLI > env > --env-file > default."""
    env = os.environ if environ is None else environ
    explicit = getattr(args, "_explicit_cli_args", None)

    def _cli_provided(dest: str) -> bool:
        if explicit is not None:
            return dest in explicit
        val = getattr(args, dest, None)
        if val is None:
            return False
        if dest == "backend_url":
            return val != DEFAULT_BACKEND_URL
        if dest == "network_id":
            return val != DEFAULT_NETWORK_ID
        return True

    # Resolve --env-file (CLI > PROVISION_ENV_FILE > None)
    resolved_env_file: Optional[Path] = None
    if _cli_provided("env_file"):
        cli_env_file = getattr(args, "env_file", None)
        if cli_env_file is not None:
            resolved_env_file = Path(cli_env_file)
    else:
        env_file_from_env = _nonempty_str(env.get("PROVISION_ENV_FILE"))
        if env_file_from_env is not None:
            resolved_env_file = Path(env_file_from_env)

    env_file_values: dict[str, str] = (
        load_provision_env_file(resolved_env_file) if resolved_env_file is not None else {}
    )

    # port: CLI > PROVISION_PORT > ESPPORT > env-file PROVISION_PORT > env-file ESPPORT > None
    if _cli_provided("port"):
        resolved_port: Optional[str] = getattr(args, "port", None)
    else:
        resolved_port = (
            _nonempty_str(env.get("PROVISION_PORT"))
            or _nonempty_str(env.get("ESPPORT"))
            or _nonempty_str(env_file_values.get("PROVISION_PORT"))
            or _nonempty_str(env_file_values.get("ESPPORT"))
        )

    # backend_url: CLI > PROVISION_BACKEND_URL > env-file PROVISION_BACKEND_URL > DEFAULT_BACKEND_URL
    if _cli_provided("backend_url"):
        resolved_backend_url: str = getattr(args, "backend_url")
    else:
        resolved_backend_url = (
            _nonempty_str(env.get("PROVISION_BACKEND_URL"))
            or _nonempty_str(env_file_values.get("PROVISION_BACKEND_URL"))
            or DEFAULT_BACKEND_URL
        )

    # token: CLI > PROVISION_TOKEN > env-file PROVISION_TOKEN > None
    if _cli_provided("token"):
        resolved_token: Optional[str] = getattr(args, "token", None)
    else:
        resolved_token = (
            _nonempty_secret(env.get("PROVISION_TOKEN"))
            or _nonempty_secret(env_file_values.get("PROVISION_TOKEN"))
        )

    # username: CLI > PROVISION_USERNAME > env-file PROVISION_USERNAME > None
    if _cli_provided("username"):
        resolved_username: Optional[str] = getattr(args, "username", None)
    else:
        resolved_username = (
            _nonempty_str(env.get("PROVISION_USERNAME"))
            or _nonempty_str(env_file_values.get("PROVISION_USERNAME"))
        )

    # login_password: env PROVISION_PASSWORD > env-file PROVISION_PASSWORD > None (no CLI flag)
    resolved_login_password = (
        _nonempty_secret(env.get("PROVISION_PASSWORD"))
        or _nonempty_secret(env_file_values.get("PROVISION_PASSWORD"))
    )

    # network_id: CLI > PROVISION_NETWORK_ID > env-file PROVISION_NETWORK_ID > DEFAULT_NETWORK_ID
    if _cli_provided("network_id"):
        resolved_network_id = _parse_network_id(getattr(args, "network_id"), "--network-id")
    elif _nonempty_str(env.get("PROVISION_NETWORK_ID")) is not None:
        resolved_network_id = _parse_network_id(env.get("PROVISION_NETWORK_ID"), "PROVISION_NETWORK_ID")
    elif _nonempty_str(env_file_values.get("PROVISION_NETWORK_ID")) is not None:
        resolved_network_id = _parse_network_id(
            env_file_values.get("PROVISION_NETWORK_ID"), "--env-file PROVISION_NETWORK_ID"
        )
    else:
        resolved_network_id = DEFAULT_NETWORK_ID

    # build_dir: CLI > PROVISION_BUILD_DIR > env-file PROVISION_BUILD_DIR > None
    if _cli_provided("build_dir"):
        cli_build_dir = getattr(args, "build_dir", None)
        resolved_build_dir: Optional[Path] = Path(cli_build_dir) if cli_build_dir is not None else None
    else:
        bd_str = (
            _nonempty_str(env.get("PROVISION_BUILD_DIR"))
            or _nonempty_str(env_file_values.get("PROVISION_BUILD_DIR"))
        )
        resolved_build_dir = Path(bd_str) if bd_str is not None else None

    # firmware_bin: CLI > PROVISION_FIRMWARE_BIN > env-file PROVISION_FIRMWARE_BIN > None
    if _cli_provided("firmware_bin"):
        cli_fw_bin = getattr(args, "firmware_bin", None)
        resolved_firmware_bin: Optional[Path] = Path(cli_fw_bin) if cli_fw_bin is not None else None
    else:
        fw_str = (
            _nonempty_str(env.get("PROVISION_FIRMWARE_BIN"))
            or _nonempty_str(env_file_values.get("PROVISION_FIRMWARE_BIN"))
        )
        resolved_firmware_bin = Path(fw_str) if fw_str is not None else None

    # no_stub: CLI > PROVISION_NO_STUB > env-file PROVISION_NO_STUB > False
    if bool(getattr(args, "no_stub", False)):
        resolved_no_stub = True
    elif _nonempty_str(env.get("PROVISION_NO_STUB")) is not None:
        resolved_no_stub = _parse_bool_flag(env.get("PROVISION_NO_STUB"), "PROVISION_NO_STUB")
    elif _nonempty_str(env_file_values.get("PROVISION_NO_STUB")) is not None:
        resolved_no_stub = _parse_bool_flag(
            env_file_values.get("PROVISION_NO_STUB"), "--env-file PROVISION_NO_STUB"
        )
    else:
        resolved_no_stub = False

    return ProvisioningConfig(
        port=resolved_port,
        baud=args.baud,
        backend_url=resolved_backend_url,
        token=resolved_token,
        network_id=resolved_network_id,
        mac=args.mac,
        firmware_bin=resolved_firmware_bin,
        firmware_offset=args.firmware_offset,
        nvs_partition_offset=args.nvs_partition_offset,
        nvs_partition_size=args.nvs_partition_size,
        k_beacon=args.k_beacon,
        generation=args.generation,
        initial_join_counter=args.initial_join_counter,
        dry_run=args.dry_run,
        skip_backend=args.skip_backend,
        mock_backend=args.mock_backend,
        mock_backend_status=args.mock_backend_status,
        outdir=args.outdir,
        keep_artifacts=args.keep_artifacts,
        nvs_gen_tool=args.nvs_gen_tool,
        esptool_path=args.esptool_path,
        build_dir=resolved_build_dir,
        bootloader_bin=args.bootloader_bin,
        bootloader_offset=args.bootloader_offset,
        partition_table_bin=args.partition_table_bin,
        partition_table_offset=args.partition_table_offset,
        force_reprovision=args.force_reprovision,
        username=resolved_username,
        login_password=resolved_login_password,
        password_stdin=bool(getattr(args, "password_stdin", False)),
        env_file=resolved_env_file,
        allow_insecure_http=bool(getattr(args, "allow_insecure_http", False)),
        no_stub=resolved_no_stub,
    )


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        config = config_from_args(args)
    except (ProvisioningError, ValueError, OSError) as exc:
        logger.error("PROVISIONING CONFIGURATION FAILED: %s", exc)
        return EXIT_ERROR
    return run_provisioning(config)


if __name__ == "__main__":
    sys.exit(main())
