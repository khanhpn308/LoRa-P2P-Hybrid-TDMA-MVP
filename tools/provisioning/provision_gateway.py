#!/usr/bin/env python3
"""Factory Flashing & NVS mTLS Certificate Provisioning CLI Tool for ESP32 Gateway.

Automates the provisioning workflow for ESP32-WROOM-32E Gateway Master:
  1. Validates ca.crt, client cert (<gw-id>.crt), and client private key (<gw-id>.key),
     either from local paths or fetched via parameterized `scp` (no hardcoded hosts/paths).
  2. Verifies client certificate Subject CN matches --gateway-id (matching Mosquitto ACL
     use_identity_as_username true) and verifies cert/key public-key pair and CA chain.
  3. Synthesizes an ESP-IDF v6.1 compatible NVS binary partition containing namespace
     'nvs_tls' (gateway_id, ca_cert, client_cert, client_key as null-terminated blobs).
  4. Flashes NVS credentials partition (default 0x9000) and optional full-flash prebuilt
     firmware segments (bootloader + partition-table + gateway_master.bin) in one
     `esptool write_flash` invocation without invoking `idf.py build`.
  5. Enforces security guarantees: memory zeroization, secure temp-file wiping, masked logs,
     0700/0600 permissions, strict DEC-SEC-01 isolation, and --dry-run CI support.
"""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import logging
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
from typing import Optional

try:
    from tools.provisioning.nvs_generator import (
        DEFAULT_PARTITION_SIZE,
        synthesize_gateway_tls_partition,
        validate_gateway_id,
        validate_pem_bytes,
    )
    from tools.provisioning.provision_node import (
        ALLOWED_AFTER_MODES,
        ALLOWED_BEFORE_MODES,
        ALLOWED_CHIPS,
        EXIT_ERROR,
        EXIT_SUCCESS,
        ProvisioningError,
        _validate_write_flash_args,
        find_esptool_path,
        format_esptool_cmd,
        resolve_full_flash_images,
        secure_wipe_file,
        validate_no_segment_overlaps,
        validate_safe_binary_path,
        validate_safe_output_path,
        validate_serial_port,
        zeroize_memory,
    )
except ImportError:
    script_dir = Path(__file__).resolve().parent
    repo_root = script_dir.parent.parent
    if str(repo_root) not in sys.path:
        sys.path.insert(0, str(repo_root))
    from tools.provisioning.nvs_generator import (
        DEFAULT_PARTITION_SIZE,
        synthesize_gateway_tls_partition,
        validate_gateway_id,
        validate_pem_bytes,
    )
    from tools.provisioning.provision_node import (
        ALLOWED_AFTER_MODES,
        ALLOWED_BEFORE_MODES,
        ALLOWED_CHIPS,
        EXIT_ERROR,
        EXIT_SUCCESS,
        ProvisioningError,
        _validate_write_flash_args,
        find_esptool_path,
        format_esptool_cmd,
        resolve_full_flash_images,
        secure_wipe_file,
        validate_no_segment_overlaps,
        validate_safe_binary_path,
        validate_safe_output_path,
        validate_serial_port,
        zeroize_memory,
    )


logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("provision_gateway")

CN_EXTRACT_PATTERN = re.compile(r"(?:^|,\s*|\s+)CN\s*=\s*([^\r\n,/]+)")
HOSTNAME_PATTERN = re.compile(r"^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$")
SCP_USER_PATTERN = re.compile(r"^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$")
SCP_REMOTE_DIR_PATTERN = re.compile(r"^[a-zA-Z0-9_./+][a-zA-Z0-9_./+-]*$")


def parse_hex_int(value: str) -> int:
    """Parse integer from decimal or 0x-prefixed hex string."""
    return int(value, 0)


def validate_scp_host(host: str) -> str:
    """Validate SCP host (hostname, IPv4, or IPv6) fail-closed against injection."""
    if not isinstance(host, str) or not host or len(host) > 253:
        raise ProvisioningError("Invalid --scp-host: must be a non-empty hostname or IP address (<=253 chars).")
    if host != host.strip() or any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in host):
        raise ProvisioningError("Invalid --scp-host: whitespace and control characters are not allowed.")
    if host.startswith("-"):
        raise ProvisioningError(f"Invalid --scp-host '{host}': leading '-' is not allowed.")
    if any(
        ch in host
        for ch in (";", "&", "|", "$", "`", "(", ")", "<", ">", "\\", "'", '"', "/", "@", "%", "*", "?", "~", "{", "}")
    ):
        raise ProvisioningError(f"Invalid --scp-host '{host}': forbidden characters detected.")

    candidate = host[1:-1] if (host.startswith("[") and host.endswith("]")) else host
    if "[" in candidate or "]" in candidate or "%" in candidate:
        raise ProvisioningError(f"Invalid --scp-host '{host}': invalid bracket or IPv6 scope syntax.")
    try:
        ip_obj = ipaddress.ip_address(candidate)
        if getattr(ip_obj, "scope_id", None) is not None or "%" in str(ip_obj):
            raise ProvisioningError(f"Invalid --scp-host '{host}': IPv6 zone/scope IDs are not allowed.")
        return str(ip_obj)
    except ValueError:
        pass

    if ":" in host or "[" in host or "]" in host:
        raise ProvisioningError(f"Invalid --scp-host '{host}': invalid hostname or IP address.")

    if not HOSTNAME_PATTERN.fullmatch(host) or ".." in host:
        raise ProvisioningError(f"Invalid --scp-host '{host}': invalid hostname syntax.")

    for label in host.split("."):
        if not label or len(label) > 63 or label.startswith("-") or label.endswith("-"):
            raise ProvisioningError(f"Invalid --scp-host '{host}': invalid DNS label '{label}'.")

    return host


def validate_scp_user(user: str) -> str:
    """Validate SCP username fail-closed against option/shell injection."""
    if not isinstance(user, str) or not SCP_USER_PATTERN.fullmatch(user):
        raise ProvisioningError(
            f"Invalid --scp-user '{user}': expected 1..64 chars matching [a-zA-Z0-9_][a-zA-Z0-9_.-]*."
        )
    return user


def validate_scp_port(port: int) -> int:
    """Validate TCP port for SCP (1..65535)."""
    if not isinstance(port, int) or isinstance(port, bool) or not (1 <= port <= 65535):
        raise ProvisioningError(f"Invalid --scp-port '{port}': must be an integer between 1 and 65535.")
    return port


def validate_scp_remote_dir(remote_dir: str) -> str:
    """Validate POSIX remote directory path for SCP fail-closed against traversal/injection."""
    if not isinstance(remote_dir, str) or not remote_dir:
        raise ProvisioningError("Invalid remote SCP directory: cannot be empty.")
    if remote_dir != remote_dir.strip() or any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in remote_dir):
        raise ProvisioningError("Invalid remote SCP directory: whitespace and control characters are not allowed.")
    if remote_dir.startswith("-") or ":" in remote_dir:
        raise ProvisioningError(f"Invalid remote SCP directory '{remote_dir}': leading '-' and ':' are not allowed.")
    if not SCP_REMOTE_DIR_PATTERN.fullmatch(remote_dir):
        raise ProvisioningError(
            f"Invalid remote SCP directory '{remote_dir}': contains disallowed characters."
        )
    posix_path = PurePosixPath(remote_dir)
    if ".." in posix_path.parts:
        raise ProvisioningError(f"Invalid remote SCP directory '{remote_dir}': parent traversal '..' is not allowed.")
    normalized = str(posix_path)
    if (
        not posix_path.parts
        or normalized.startswith("-")
        or posix_path.parts[0].startswith("-")
    ):
        raise ProvisioningError(
            f"Invalid remote SCP directory '{remote_dir}': normalized path '{normalized}' must not start with '-'."
        )
    return normalized


def validate_scp_identity(path: Path) -> Path:
    """Validate SSH private key identity path for SCP."""
    raw = str(path)
    if not raw or "\x00" in raw or "\n" in raw or "\r" in raw:
        raise ProvisioningError("Invalid --scp-identity path: empty or contains control characters.")
    if raw.startswith("-"):
        raise ProvisioningError(f"Invalid --scp-identity path '{raw}': leading '-' is not allowed.")
    if ".." in path.parts:
        raise ProvisioningError(f"Invalid --scp-identity path '{raw}': parent traversal '..' is not allowed.")
    resolved = path.resolve()
    if not resolved.is_file():
        raise ProvisioningError(f"SSH identity file not found: {resolved}")
    return resolved


def validate_scp_cert_dir(path: Path) -> Path:
    """Validate local destination directory for SCP cert downloads fail-closed."""
    if isinstance(path, str):
        if not path:
            raise ProvisioningError("Invalid --cert-dir path: empty path is not allowed.")
        path = Path(path)
    if not isinstance(path, Path):
        raise ProvisioningError("Invalid --cert-dir: must be a filesystem path.")
    raw = str(path)
    if not raw or not raw.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise ProvisioningError("Invalid --cert-dir path: empty or contains control characters.")
    if raw.startswith("-"):
        raise ProvisioningError(f"Invalid --cert-dir path '{raw}': leading '-' is not allowed.")
    if ".." in path.parts:
        raise ProvisioningError(f"Invalid --cert-dir path '{raw}': parent traversal '..' is not allowed.")
    if not path.is_absolute() and path.parts and ":" in path.parts[0]:
        raise ProvisioningError(
            f"Invalid --cert-dir path '{raw}': relative path containing ':' is ambiguous with remote scp specs."
        )
    if path.is_symlink():
        raise ProvisioningError(f"Invalid --cert-dir path '{raw}': symlinks are not allowed.")
    resolved = path.resolve()
    if not resolved.is_absolute():
        raise ProvisioningError(f"Invalid --cert-dir path '{raw}': failed to resolve to an absolute path.")
    if resolved.is_symlink():
        raise ProvisioningError(f"Invalid --cert-dir path '{resolved}': symlinks are not allowed.")
    if resolved.exists() and not resolved.is_dir():
        raise ProvisioningError(f"Invalid --cert-dir path '{resolved}': path exists and is not a directory.")
    return resolved


def _format_scp_remote_spec(host: str, user: Optional[str], remote_dir: str, filename: str) -> str:
    host_part = f"[{host}]" if ":" in host else host
    target_prefix = f"{user}@{host_part}" if user else host_part
    remote_file = str(PurePosixPath(remote_dir) / filename)
    if remote_file.startswith("-"):
        raise ProvisioningError(f"Invalid remote SCP file path '{remote_file}': leading '-' is not allowed.")
    return f"{target_prefix}:{remote_file}"


def fetch_gateway_certs_via_scp(
    gateway_id: str,
    scp_host: str,
    remote_ca_dir: str,
    remote_client_dir: str,
    dest_dir: Path,
    scp_user: Optional[str] = None,
    scp_port: Optional[int] = None,
    scp_identity: Optional[Path] = None,
    scp_path: Optional[str] = None,
) -> tuple[Path, Path, Path]:
    """Fetch ca.crt, <gw-id>.crt, and <gw-id>.key via parameterized `scp` (shell=False)."""
    clean_gw_id = validate_gateway_id(gateway_id)
    clean_host = validate_scp_host(scp_host)
    clean_ca_dir = validate_scp_remote_dir(remote_ca_dir)
    clean_client_dir = validate_scp_remote_dir(remote_client_dir)
    clean_user = validate_scp_user(scp_user) if scp_user is not None else None
    clean_port = validate_scp_port(scp_port) if scp_port is not None else None
    clean_identity = validate_scp_identity(scp_identity) if scp_identity is not None else None
    clean_dest_dir = validate_scp_cert_dir(dest_dir)

    if scp_path is not None:
        if not scp_path or "\x00" in scp_path or scp_path.startswith("-"):
            raise ProvisioningError(f"Invalid --scp-path '{scp_path}'.")
        if Path(scp_path).is_file():
            scp_bin = scp_path
        else:
            resolved_bin = shutil.which(scp_path)
            if not resolved_bin:
                raise ProvisioningError(f"Specified scp executable not found: {scp_path}")
            scp_bin = resolved_bin
    else:
        resolved_bin = shutil.which("scp")
        if not resolved_bin:
            raise ProvisioningError("scp executable not found in PATH.")
        scp_bin = resolved_bin

    if clean_dest_dir.is_symlink():
        raise ProvisioningError(f"Refusing to download certificates into symlink directory: {clean_dest_dir}")
    clean_dest_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(clean_dest_dir, 0o700)

    local_ca = clean_dest_dir / "ca.crt"
    local_cert = clean_dest_dir / f"{clean_gw_id}.crt"
    local_key = clean_dest_dir / f"{clean_gw_id}.key"
    for target in (local_ca, local_cert, local_key):
        if target.is_symlink():
            raise ProvisioningError(f"Refusing to overwrite symlink certificate path: {target}")

    stage_dir_obj = tempfile.TemporaryDirectory(prefix=".scp_stage_", dir=str(clean_dest_dir))
    stage_dir = Path(stage_dir_obj.name)
    os.chmod(stage_dir, 0o700)

    staged_ca = stage_dir / "ca.crt"
    staged_cert = stage_dir / f"{clean_gw_id}.crt"
    staged_key = stage_dir / f"{clean_gw_id}.key"

    transfers = [
        (_format_scp_remote_spec(clean_host, clean_user, clean_ca_dir, "ca.crt"), staged_ca, local_ca, False),
        (
            _format_scp_remote_spec(clean_host, clean_user, clean_client_dir, f"{clean_gw_id}.crt"),
            staged_cert,
            local_cert,
            False,
        ),
        (
            _format_scp_remote_spec(clean_host, clean_user, clean_client_dir, f"{clean_gw_id}.key"),
            staged_key,
            local_key,
            True,
        ),
    ]

    promoted_key = False
    try:
        for remote_spec, staged_dest, _final_dest, is_key in transfers:
            cmd = [scp_bin, "-q"]
            if clean_port is not None:
                cmd.extend(["-P", str(clean_port)])
            if clean_identity is not None:
                cmd.extend(["-i", str(clean_identity)])
            cmd.extend(["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "--", remote_spec, str(staged_dest)])

            logger.info("Fetching %s via scp into %s...", staged_dest.name, clean_dest_dir)
            try:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    timeout=30,
                    check=False,
                    umask=0o077,
                )
            except subprocess.SubprocessError as exc:
                raise ProvisioningError(f"scp transfer error for '{staged_dest.name}': {exc}") from exc
            if proc.returncode != 0 or not staged_dest.is_file() or staged_dest.is_symlink():
                detail = proc.stderr.strip() or proc.stdout.strip() or "file not created or symlink rejected"
                raise ProvisioningError(
                    f"scp transfer failed for '{staged_dest.name}' (exit {proc.returncode}): {detail}"
                )
            os.chmod(staged_dest, 0o600 if is_key else 0o644)

        for _remote_spec, staged_dest, final_dest, is_key in transfers:
            if final_dest.is_symlink():
                raise ProvisioningError(f"Refusing to replace symlink certificate path: {final_dest}")
            os.replace(staged_dest, final_dest)
            if is_key:
                promoted_key = True
            os.chmod(final_dest, 0o600 if is_key else 0o644)
    except BaseException:
        if staged_key.exists() and not staged_key.is_symlink():
            secure_wipe_file(staged_key)
        if promoted_key and local_key.exists() and not local_key.is_symlink():
            secure_wipe_file(local_key)
        raise
    finally:
        if staged_key.exists() and not staged_key.is_symlink():
            secure_wipe_file(staged_key)
        try:
            stage_dir_obj.cleanup()
        except OSError:
            pass

    return local_ca, local_cert, local_key


def _require_openssl_bin() -> str:
    """Locate required openssl CLI binary fail-closed for mTLS certificate verification."""
    openssl_bin = shutil.which("openssl")
    if not openssl_bin:
        raise ProvisioningError(
            "openssl CLI not found in PATH; cannot verify mTLS certificates "
            "(use --skip-cn-check only for synthetic unit tests)."
        )
    return openssl_bin


def extract_cert_common_name(cert_path: Path) -> str:
    """Extract X.509 Subject CN using openssl CLI (fails closed if openssl is missing)."""
    openssl_bin = _require_openssl_bin()

    try:
        proc = subprocess.run(
            [openssl_bin, "x509", "-in", str(cert_path), "-noout", "-subject", "-nameopt", "RFC2253"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except subprocess.SubprocessError as exc:
        raise ProvisioningError(f"openssl failed while inspecting '{cert_path}': {exc}") from exc
    if proc.returncode != 0:
        raise ProvisioningError(
            f"openssl failed to inspect certificate '{cert_path}': {proc.stderr.strip()}"
        )

    subject_line = proc.stdout.strip()
    if subject_line.startswith("subject="):
        subject_line = subject_line[len("subject=") :].strip()

    match = CN_EXTRACT_PATTERN.search(subject_line)
    if not match:
        raise ProvisioningError(f"Certificate '{cert_path}' has no Subject CN field: {subject_line}")
    return match.group(1).strip()


def verify_cert_and_key_pair(cert_path: Path, key_path: Path) -> None:
    """Verify public key of client certificate matches client private key via openssl."""
    openssl_bin = _require_openssl_bin()

    try:
        cert_pub = subprocess.run(
            [openssl_bin, "x509", "-in", str(cert_path), "-pubkey", "-noout"],
            capture_output=True,
            timeout=10,
            check=False,
        )
        key_pub = subprocess.run(
            [openssl_bin, "pkey", "-in", str(key_path), "-pubout"],
            capture_output=True,
            timeout=10,
            check=False,
        )
    except subprocess.SubprocessError as exc:
        raise ProvisioningError(f"openssl failed while verifying cert/key pair: {exc}") from exc
    if cert_pub.returncode != 0 or key_pub.returncode != 0:
        raise ProvisioningError("Failed to extract public key from client certificate or private key")
    if cert_pub.stdout.strip() != key_pub.stdout.strip():
        raise ProvisioningError(
            f"Client private key '{key_path.name}' does not match public key in '{cert_path.name}'"
        )


def verify_cert_signed_by_ca(ca_path: Path, cert_path: Path) -> None:
    """Verify client certificate chains to ca_cert via openssl verify."""
    openssl_bin = _require_openssl_bin()

    try:
        proc = subprocess.run(
            [openssl_bin, "verify", "-CAfile", str(ca_path), str(cert_path)],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except subprocess.SubprocessError as exc:
        raise ProvisioningError(f"openssl failed during CA verification: {exc}") from exc
    if proc.returncode != 0:
        raise ProvisioningError(
            f"Client certificate '{cert_path.name}' failed CA verification against '{ca_path.name}': "
            f"{proc.stderr.strip() or proc.stdout.strip()}"
        )


def flash_gateway_nvs_esptool(
    esptool_path: str,
    port: str,
    baud: int,
    nvs_offset: int,
    nvs_bin_path: Path,
    firmware_bin_path: Optional[Path] = None,
    firmware_offset: int = 0x10000,
    flash_segments: Optional[list[tuple[int, Path]]] = None,
    write_flash_args: Optional[list[str]] = None,
    chip: str = "esp32",
    before: Optional[str] = None,
    after: Optional[str] = None,
) -> None:
    """Flash NVS mTLS partition and optional prebuilt firmware segments in one esptool call."""
    clean_port = validate_serial_port(port)
    if chip not in ALLOWED_CHIPS:
        raise ProvisioningError(f"Disallowed chip '{chip}' for esptool write_flash.")
    if before is not None and before not in ALLOWED_BEFORE_MODES:
        raise ProvisioningError(f"Disallowed before mode '{before}' for esptool write_flash.")
    if after is not None and after not in ALLOWED_AFTER_MODES:
        raise ProvisioningError(f"Disallowed after mode '{after}' for esptool write_flash.")
    resolved_nvs = validate_safe_binary_path(nvs_bin_path, "NVS", reject_symlink=True)

    validated_wf_args = _validate_write_flash_args(write_flash_args) if write_flash_args else []

    segments: list[tuple[int, Path]] = []
    if flash_segments:
        for seg_off, seg_path in flash_segments:
            segments.append((seg_off, validate_safe_binary_path(seg_path, "flash segment")))
    segments.append((nvs_offset, resolved_nvs))

    if firmware_bin_path is not None:
        fw_resolved = validate_safe_binary_path(firmware_bin_path, "firmware")
        already_present = any(off == firmware_offset and p.resolve() == fw_resolved for off, p in segments)
        if not already_present:
            segments.append((firmware_offset, fw_resolved))

    sorted_segments = validate_no_segment_overlaps(segments)

    cmd = format_esptool_cmd(esptool_path)
    cmd.extend(["--chip", chip, "--port", clean_port, "--baud", str(baud)])
    if before:
        cmd.extend(["--before", before])
    if after:
        cmd.extend(["--after", after])
    cmd.append("write_flash")
    if validated_wf_args:
        cmd.extend(validated_wf_args)
    for off, seg_path in sorted_segments:
        cmd.extend([hex(off), str(seg_path.resolve())])

    logger.info(
        "Executing esptool flash to port %s (NVS offset=0x%x, total_segments=%d)...",
        clean_port,
        nvs_offset,
        len(sorted_segments),
    )
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180, check=False)
    except subprocess.SubprocessError as exc:
        raise ProvisioningError(f"esptool write_flash execution error: {exc}") from exc
    if proc.returncode != 0:
        raise ProvisioningError(
            f"esptool write_flash failed (exit {proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}"
        )
    logger.info("ESP32 Gateway NVS flash completed and verified.")


def add_gateway_arguments(parser: argparse.ArgumentParser) -> argparse.ArgumentParser:
    """Register Gateway full-flash and mTLS NVS provisioning CLI arguments."""
    parser.add_argument(
        "--gateway-id",
        default="gw-a",
        help="Canonical Gateway ID matching CONFIG_GATEWAY_ID and client cert CN (default: gw-a).",
    )
    parser.add_argument(
        "--ca-cert",
        default=None,
        type=Path,
        help="Path to Broker CA certificate PEM (ca.crt). Optional when using --scp-host / GATEWAY_SCP_HOST.",
    )
    parser.add_argument(
        "--client-cert",
        default=None,
        type=Path,
        help="Path to Gateway client certificate PEM (e.g. gw-a.crt). Optional when using SCP.",
    )
    parser.add_argument(
        "--client-key",
        default=None,
        type=Path,
        help="Path to Gateway client private key PEM (e.g. gw-a.key). Optional when using SCP.",
    )

    # Parameterized SCP options (env fallbacks: GATEWAY_SCP_*, GATEWAY_CERT_DIR)
    parser.add_argument(
        "--scp-host",
        default=None,
        help="Remote host/IP to fetch mTLS certs via scp (env fallback: GATEWAY_SCP_HOST).",
    )
    parser.add_argument(
        "--scp-user",
        default=None,
        help="SSH username for scp cert fetch (env fallback: GATEWAY_SCP_USER).",
    )
    parser.add_argument(
        "--scp-port",
        type=int,
        default=None,
        help="SSH port for scp cert fetch (env fallback: GATEWAY_SCP_PORT).",
    )
    parser.add_argument(
        "--scp-identity",
        type=Path,
        default=None,
        help="SSH private key file for scp cert fetch (env fallback: GATEWAY_SCP_IDENTITY).",
    )
    parser.add_argument(
        "--scp-remote-dir",
        default=None,
        help="Remote flat directory containing ca.crt, <gw-id>.crt, <gw-id>.key (env: GATEWAY_SCP_REMOTE_DIR).",
    )
    parser.add_argument(
        "--scp-remote-ca-dir",
        default=None,
        help="Remote directory override for ca.crt (env fallback: GATEWAY_SCP_REMOTE_CA_DIR).",
    )
    parser.add_argument(
        "--scp-remote-client-dir",
        default=None,
        help="Remote directory override for <gw-id>.crt and <gw-id>.key (env: GATEWAY_SCP_REMOTE_CLIENT_DIR).",
    )
    parser.add_argument(
        "--cert-dir",
        type=Path,
        default=None,
        help="Optional local target directory for scp-fetched certs (default: wiped 0700 temp dir; env: GATEWAY_CERT_DIR).",
    )
    parser.add_argument(
        "--scp-path",
        default=None,
        help="Optional path to scp executable.",
    )

    # Serial & Full-Flash options (prebuilt binaries only; never invokes idf.py build)
    parser.add_argument("--port", default=None, help="ESP32 serial port (e.g. /dev/ttyUSB0).")
    parser.add_argument("--baud", type=int, default=460800, help="Serial baud rate (default: 460800).")
    parser.add_argument(
        "--nvs-offset",
        type=parse_hex_int,
        default=0x9000,
        help="Flash offset of NVS partition (default: 0x9000).",
    )
    parser.add_argument(
        "--partition-size",
        type=parse_hex_int,
        default=DEFAULT_PARTITION_SIZE,
        help="NVS partition size in bytes (default: 0x6000).",
    )
    parser.add_argument(
        "--build-dir",
        type=Path,
        default=None,
        help="Path to prebuilt ESP-IDF build/ directory containing flasher_args.json (never runs idf.py build).",
    )
    parser.add_argument(
        "--bootloader-bin",
        type=Path,
        default=None,
        help="Optional path to prebuilt bootloader.bin for full-flash.",
    )
    parser.add_argument(
        "--bootloader-offset",
        type=parse_hex_int,
        default=0x1000,
        help="Flash offset of bootloader.bin (default: 0x1000).",
    )
    parser.add_argument(
        "--partition-table-bin",
        type=Path,
        default=None,
        help="Optional path to prebuilt partition-table.bin for full-flash.",
    )
    parser.add_argument(
        "--partition-table-offset",
        type=parse_hex_int,
        default=0x8000,
        help="Flash offset of partition-table.bin (default: 0x8000).",
    )
    parser.add_argument(
        "--firmware-bin",
        type=Path,
        default=None,
        help="Optional path to gateway_master.bin to flash alongside NVS.",
    )
    parser.add_argument(
        "--firmware-offset",
        type=parse_hex_int,
        default=0x10000,
        help="Flash offset of gateway_master.bin (default: 0x10000).",
    )
    parser.add_argument(
        "--output-bin",
        type=Path,
        default=None,
        help="Optional output path to retain synthesized NVS .bin (chmod 0600; NEVER commit to Git).",
    )
    parser.add_argument(
        "--use-idf-tool",
        action="store_true",
        help="Prefer ESP-IDF nvs_partition_gen.py when available instead of built-in writer.",
    )
    parser.add_argument(
        "--skip-cn-check",
        action="store_true",
        help="Skip OpenSSL CN and CA chain checks (not recommended outside synthetic unit tests).",
    )
    parser.add_argument("--esptool-path", default=None, help="Custom path to esptool.py.")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate configuration/certificates and synthesize NVS partition without flashing hardware.",
    )
    return parser


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Provision ESP32 Gateway Master mTLS credentials into ESP-IDF v6.1 NVS flash.",
    )
    return add_gateway_arguments(parser)


def _resolve_scp_env_options(args: argparse.Namespace) -> dict[str, object]:
    """Resolve SCP options from CLI args with environment variable fallbacks."""
    scp_host = args.scp_host if args.scp_host is not None else os.environ.get("GATEWAY_SCP_HOST")
    if scp_host == "":
        scp_host = None

    scp_user = args.scp_user if args.scp_user is not None else os.environ.get("GATEWAY_SCP_USER")
    if scp_user == "":
        scp_user = None

    scp_port: Optional[int] = args.scp_port
    if scp_port is None:
        env_port = os.environ.get("GATEWAY_SCP_PORT")
        if env_port is not None and env_port.strip() != "":
            try:
                scp_port = int(env_port.strip(), 10)
            except ValueError as exc:
                raise ProvisioningError(f"Invalid GATEWAY_SCP_PORT '{env_port}': must be an integer.") from exc

    scp_identity: Optional[Path] = args.scp_identity
    if scp_identity is None:
        env_identity = os.environ.get("GATEWAY_SCP_IDENTITY")
        if env_identity is not None and env_identity.strip() != "":
            scp_identity = Path(env_identity.strip())

    scp_remote_dir = (
        args.scp_remote_dir if args.scp_remote_dir is not None else os.environ.get("GATEWAY_SCP_REMOTE_DIR")
    )
    if scp_remote_dir == "":
        scp_remote_dir = None

    scp_remote_ca_dir = (
        args.scp_remote_ca_dir
        if args.scp_remote_ca_dir is not None
        else os.environ.get("GATEWAY_SCP_REMOTE_CA_DIR")
    )
    if scp_remote_ca_dir == "":
        scp_remote_ca_dir = None

    scp_remote_client_dir = (
        args.scp_remote_client_dir
        if args.scp_remote_client_dir is not None
        else os.environ.get("GATEWAY_SCP_REMOTE_CLIENT_DIR")
    )
    if scp_remote_client_dir == "":
        scp_remote_client_dir = None

    cert_dir: Optional[Path] = args.cert_dir
    if cert_dir is None:
        env_cert_dir = os.environ.get("GATEWAY_CERT_DIR")
        if env_cert_dir is not None and env_cert_dir != "":
            cert_dir = Path(env_cert_dir)

    return {
        "scp_host": scp_host,
        "scp_user": scp_user,
        "scp_port": scp_port,
        "scp_identity": scp_identity,
        "scp_remote_dir": scp_remote_dir,
        "scp_remote_ca_dir": scp_remote_ca_dir,
        "scp_remote_client_dir": scp_remote_client_dir,
        "cert_dir": cert_dir,
    }


def run_provisioning(args: argparse.Namespace) -> int:
    gateway_id = validate_gateway_id(args.gateway_id)

    # Resolve & validate prebuilt full-flash segments fail-closed up front
    flash_spec = resolve_full_flash_images(
        build_dir=getattr(args, "build_dir", None),
        bootloader_bin=getattr(args, "bootloader_bin", None),
        bootloader_offset=getattr(args, "bootloader_offset", 0x1000),
        partition_table_bin=getattr(args, "partition_table_bin", None),
        partition_table_offset=getattr(args, "partition_table_offset", 0x8000),
        firmware_bin=args.firmware_bin,
        firmware_offset=args.firmware_offset,
        nvs_offset=args.nvs_offset,
        nvs_size=args.partition_size,
    )

    scp_cfg = _resolve_scp_env_options(args)
    local_certs_given = any(x is not None for x in (args.ca_cert, args.client_cert, args.client_key))
    local_certs_complete = all(x is not None for x in (args.ca_cert, args.client_cert, args.client_key))

    if args.scp_host is not None and local_certs_given:
        raise ProvisioningError(
            "Ambiguous certificate source: specify either local --ca-cert/--client-cert/--client-key "
            "OR --scp-host, not both."
        )

    use_scp = False
    if local_certs_complete:
        use_scp = False
    elif local_certs_given:
        raise ProvisioningError(
            "All three of --ca-cert, --client-cert, and --client-key must be specified together."
        )
    elif scp_cfg["scp_host"] is not None:
        use_scp = True
    else:
        raise ProvisioningError(
            "Missing mTLS certificate source: provide --ca-cert/--client-cert/--client-key "
            "or configure --scp-host (or GATEWAY_SCP_HOST)."
        )

    scp_tmp_dir_obj: Optional[tempfile.TemporaryDirectory[str]] = None
    scp_temp_files: list[Path] = []
    tmp_dir_obj: Optional[tempfile.TemporaryDirectory[str]] = None
    temp_bin_path: Optional[Path] = None
    key_buf: Optional[bytearray] = None

    try:
        if use_scp:
            clean_host = validate_scp_host(str(scp_cfg["scp_host"]))
            raw_ca_dir = scp_cfg["scp_remote_ca_dir"] or scp_cfg["scp_remote_dir"]
            raw_client_dir = scp_cfg["scp_remote_client_dir"] or scp_cfg["scp_remote_dir"]
            if not raw_ca_dir or not raw_client_dir:
                raise ProvisioningError(
                    "SCP mode requires --scp-remote-dir (or both --scp-remote-ca-dir and --scp-remote-client-dir)."
                )
            clean_ca_dir = validate_scp_remote_dir(str(raw_ca_dir))
            clean_client_dir = validate_scp_remote_dir(str(raw_client_dir))
            clean_user = validate_scp_user(str(scp_cfg["scp_user"])) if scp_cfg["scp_user"] is not None else None
            clean_port = (
                validate_scp_port(int(scp_cfg["scp_port"])) if scp_cfg["scp_port"] is not None else None
            )
            clean_identity = (
                validate_scp_identity(scp_cfg["scp_identity"])
                if isinstance(scp_cfg["scp_identity"], Path)
                else None
            )
            clean_cert_dir = (
                validate_scp_cert_dir(scp_cfg["cert_dir"])
                if isinstance(scp_cfg["cert_dir"], Path)
                else None
            )

            if args.dry_run:
                planned_specs = [
                    _format_scp_remote_spec(clean_host, clean_user, clean_ca_dir, "ca.crt"),
                    _format_scp_remote_spec(clean_host, clean_user, clean_client_dir, f"{gateway_id}.crt"),
                    _format_scp_remote_spec(clean_host, clean_user, clean_client_dir, f"{gateway_id}.key"),
                ]
                logger.info(
                    "[DRY-RUN] Validated SCP configuration for gateway_id='%s' (transfers: %s)",
                    gateway_id,
                    ", ".join(planned_specs),
                )
                logger.info(
                    "[DRY-RUN] Skipping network scp and esptool flash (would flash nvs_tls offset=0x%x size=0x%x%s)",
                    args.nvs_offset,
                    args.partition_size,
                    f" + {len(flash_spec.segments)} firmware segment(s)" if flash_spec.segments else "",
                )
                for seg_off, seg_path in flash_spec.segments:
                    logger.info("[DRY-RUN] Planned firmware segment: 0x%x -> %s", seg_off, seg_path)
                return EXIT_SUCCESS

            if not args.output_bin and not args.port:
                raise ProvisioningError("Either --port, --output-bin, or --dry-run must be specified")

            if clean_cert_dir is not None:
                dest_dir = clean_cert_dir
            else:
                scp_tmp_dir_obj = tempfile.TemporaryDirectory(prefix="gw_scp_certs_")
                os.chmod(scp_tmp_dir_obj.name, 0o700)
                dest_dir = Path(scp_tmp_dir_obj.name)

            ca_cert_path, client_cert_path, client_key_path = fetch_gateway_certs_via_scp(
                gateway_id=gateway_id,
                scp_host=clean_host,
                remote_ca_dir=clean_ca_dir,
                remote_client_dir=clean_client_dir,
                dest_dir=dest_dir,
                scp_user=clean_user,
                scp_port=clean_port,
                scp_identity=clean_identity,
                scp_path=args.scp_path,
            )
            if scp_tmp_dir_obj is not None:
                scp_temp_files.extend([client_key_path, client_cert_path, ca_cert_path])
        else:
            ca_cert_path = args.ca_cert
            client_cert_path = args.client_cert
            client_key_path = args.client_key

        for label, path in (
            ("CA cert", ca_cert_path),
            ("Client cert", client_cert_path),
            ("Client key", client_key_path),
        ):
            if path is None or not path.is_file():
                raise ProvisioningError(f"{label} file not found: {path}")

        if not args.dry_run and not args.output_bin and not args.port:
            raise ProvisioningError("Either --port, --output-bin, or --dry-run must be specified")

        ca_bytes = validate_pem_bytes(ca_cert_path.read_bytes(), "ca_cert", is_private_key=False)
        cert_bytes = validate_pem_bytes(client_cert_path.read_bytes(), "client_cert", is_private_key=False)
        key_buf = bytearray(validate_pem_bytes(client_key_path.read_bytes(), "client_key", is_private_key=True))

        if not args.skip_cn_check:
            cn = extract_cert_common_name(client_cert_path)
            if cn != gateway_id:
                raise ProvisioningError(
                    f"Certificate CN '{cn}' does not match --gateway-id '{gateway_id}' "
                    f"(required by deploy/mosquitto/tls.conf use_identity_as_username)"
                )
            verify_cert_and_key_pair(client_cert_path, client_key_path)
            verify_cert_signed_by_ca(ca_cert_path, client_cert_path)

        ca_sha = hashlib.sha256(ca_bytes).hexdigest()[:16]
        cert_sha = hashlib.sha256(cert_bytes).hexdigest()[:16]
        logger.info(
            "Validated mTLS bundle for gateway_id='%s' (ca_sha256=%s..., client_cert_sha256=%s..., key_len=%dB [REDACTED])",
            gateway_id,
            ca_sha,
            cert_sha,
            len(key_buf),
        )

        if args.output_bin is not None:
            target_bin = validate_safe_output_path(args.output_bin, "--output-bin")
        else:
            tmp_dir_obj = tempfile.TemporaryDirectory(prefix="gw_nvs_tls_")
            os.chmod(tmp_dir_obj.name, 0o700)
            temp_bin_path = Path(tmp_dir_obj.name) / f"nvs_tls_{gateway_id}.bin"
            target_bin = temp_bin_path

        bin_data = synthesize_gateway_tls_partition(
            gateway_id=gateway_id,
            ca_cert_pem=ca_bytes,
            client_cert_pem=cert_bytes,
            client_key_pem=key_buf,
            partition_size=args.partition_size,
            output_bin=target_bin,
            use_external_tool=args.use_idf_tool,
        )
        logger.info(
            "Synthesized NVS partition 'nvs_tls' (%d bytes, offset=0x%x)",
            len(bin_data),
            args.nvs_offset,
        )

        if args.dry_run:
            logger.info(
                "[DRY-RUN] Skipping esptool flash (would flash %d bytes to offset 0x%x%s)",
                len(bin_data),
                args.nvs_offset,
                f" + {len(flash_spec.segments)} firmware segment(s)" if flash_spec.segments else "",
            )
            for seg_off, seg_path in flash_spec.segments:
                logger.info("[DRY-RUN] Planned firmware segment: 0x%x -> %s", seg_off, seg_path)
            return EXIT_SUCCESS

        if args.port:
            esptool_bin = find_esptool_path(args.esptool_path)
            flash_gateway_nvs_esptool(
                esptool_path=esptool_bin,
                port=args.port,
                baud=args.baud,
                nvs_offset=args.nvs_offset,
                nvs_bin_path=target_bin,
                flash_segments=flash_spec.segments,
                write_flash_args=flash_spec.write_flash_args,
                chip=flash_spec.chip,
                before=flash_spec.before,
                after=flash_spec.after,
            )

        if args.output_bin is not None:
            os.chmod(args.output_bin, 0o600)
            logger.warning(
                "Retained NVS binary at %s (chmod 0600, contains private key — NEVER commit to Git)",
                args.output_bin,
            )

        return EXIT_SUCCESS

    finally:
        if key_buf is not None:
            zeroize_memory(key_buf)
        if temp_bin_path is not None and temp_bin_path.exists():
            secure_wipe_file(temp_bin_path)
        if tmp_dir_obj is not None:
            try:
                tmp_dir_obj.cleanup()
            except OSError:
                pass
        for fetched_file in scp_temp_files:
            if fetched_file.exists():
                secure_wipe_file(fetched_file)
        if scp_tmp_dir_obj is not None:
            try:
                scp_tmp_dir_obj.cleanup()
            except OSError:
                pass


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return run_provisioning(args)
    except (ProvisioningError, ValueError, OSError, RuntimeError, subprocess.SubprocessError) as exc:
        logger.error("Gateway mTLS provisioning failed: %s", exc)
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
