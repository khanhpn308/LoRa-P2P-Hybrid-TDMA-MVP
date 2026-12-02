#!/usr/bin/env python3
"""Plan tracked image pins and hydrate selected caches after operator approval."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import tempfile

COMPOSE_PATH = "deploy/compose.yaml"
MANIFEST_PATH = "scripts/harness_bootstrap_manifest.json"
SUPPORTED_PLATFORMS = {
    ("ubuntu", "24.04"): "noble",
    ("ubuntu", "26.04"): "resolute",
}
_ARCH_ALIASES = {"x86_64": "x86_64", "amd64": "x86_64", "aarch64": "aarch64", "arm64": "aarch64"}
_DEB_ARCH_ALIASES = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_SHA512_RE = re.compile(r"^[0-9a-f]{128}$")
_SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9_.:/+~=-]+$")
_SEMVER_RE = re.compile(r"^\s*v?(\d+)\.(\d+)\.(\d+)\s*$")
CODEGRAPH_MIN_VERSION = (1, 6, 2)
CODEGRAPH_MAX_MAJOR = 2
_CODEGRAPH_EXT_LANGS = {
    ".c": "c",
    ".h": "c",
    ".go": "go",
    ".ts": "ts_family",
    ".tsx": "ts_family",
    ".kt": "kotlin",
    ".kts": "kotlin",
    ".py": "python",
}
SERVICE_REPOS = {
    "postgres": "postgres",
    "mqtt-dev": "eclipse-mosquitto",
    "reverse-proxy": "nginx",
}
PROFILE_SERVICES = {
    "core": (),
    "firmware": (),
    "backend": ("postgres", "mqtt-dev", "reverse-proxy"),
    "all": ("postgres", "mqtt-dev", "reverse-proxy"),
}


def required_services(profile: str) -> tuple[str, ...]:
    try:
        return PROFILE_SERVICES["backend" if profile in ("web", "infra") else profile]
    except KeyError as exc:
        raise ValueError("Unknown development profile") from exc


def parse_service_images(text: str, services: tuple[str, ...]) -> dict[str, str]:
    """Accept only literal numeric version tags for selected services."""
    found: dict[str, str] = {}
    seen: set[str] = set()
    in_services = False
    sections = 0
    active = ""
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line.startswith(" "):
            in_services = line.strip() == "services:"
            sections += int(in_services)
            active = ""
        elif in_services and re.match(r"^  \S", line):
            match = re.fullmatch(r"  ([a-zA-Z0-9_-]+):\s*(?:#.*)?", line)
            if not match:
                raise ValueError("Unsupported Compose service declaration")
            active = match.group(1)
            if active in seen:
                raise ValueError("Duplicate Compose service declaration")
            seen.add(active)
        elif in_services and active in services:
            if re.match(r"^    (?:<<|image)\s*:", line):
                match = re.fullmatch(r"    image:\s+([a-z0-9./:_-]+)\s*(?:#.*)?", line)
                if not match or active in found:
                    raise ValueError("Unsupported or duplicate image pin for " + active)
                image = match.group(1)
                pattern = re.escape(SERVICE_REPOS[active]) + r":[0-9]+(?:\.[0-9]+)*(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?"
                if not re.fullmatch(pattern, image) or "latest" in image:
                    raise ValueError("Invalid version-pinned image for " + active)
                found[active] = image
    if sections != 1 or any(name not in found for name in services):
        raise ValueError("Required Compose image pins missing or unsupported")
    return {name: found[name] for name in services}


def read_tracked_file(repo: Path, relative: str, *, label: str) -> bytes:
    root = repo.resolve()
    path = root / relative
    try:
        if path.parent.is_symlink() or path.is_symlink() or not path.is_file():
            raise ValueError(f"{label} missing or symlinked")
        if path.stat().st_size > 262144:
            raise ValueError(f"{label} exceeds size limit")
        current = path.read_bytes()
        result = subprocess.run(
            ["git", "-C", str(root), "show", "HEAD:" + relative],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=10, check=False,
        )
        if result.returncode != 0 or result.stdout != current:
            raise ValueError(f"{label} is not identical to HEAD")
        return current
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError(f"Cannot safely read tracked {label}") from exc


def service_image_pins(repo: Path, profile: str) -> dict[str, str]:
    services = required_services(profile)
    if not services:
        return {}
    try:
        current = read_tracked_file(repo, COMPOSE_PATH, label="Compose pin file")
        return parse_service_images(current.decode("utf-8"), services)
    except UnicodeError as exc:
        raise ValueError("Cannot safely read tracked Compose image pins") from exc


def _require_safe_token(value: object, name: str) -> str:
    if not isinstance(value, str) or not value or not _SAFE_TOKEN_RE.fullmatch(value):
        raise ValueError(f"Invalid manifest field: {name}")
    return value


def load_install_manifest(repo: Path) -> dict:
    raw = read_tracked_file(repo, MANIFEST_PATH, label="Bootstrap manifest")
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError) as exc:
        raise ValueError("Invalid bootstrap manifest JSON") from exc
    if not isinstance(data, dict) or data.get("schema_version") != 1:
        raise ValueError("Unsupported bootstrap manifest schema")
    return data


def resolve_artifact_spec(manifest: dict, tool: str, machine_arch: str) -> dict[str, str]:
    if tool not in ("codex", "agy", "node", "codegraph"):
        raise ValueError(f"Unsupported manifest tool: {tool}")
    arch = _ARCH_ALIASES.get(machine_arch)
    if not arch:
        raise ValueError(f"Unsupported architecture for {tool}: {machine_arch}")
    entry = manifest.get(tool)
    if not isinstance(entry, dict):
        raise ValueError(f"Missing manifest section for {tool}")
    version = _require_safe_token(entry.get("version"), f"{tool}.version")
    if tool == "codegraph":
        min_ver = _require_safe_token(entry.get("min_version"), "codegraph.min_version")
        if parse_codegraph_semver(min_ver) is None or not is_compatible_codegraph_version(version):
            raise ValueError("Invalid CodeGraph version pin in manifest")
    artifacts = entry.get("artifacts")
    if not isinstance(artifacts, dict) or not isinstance(artifacts.get(arch), dict):
        raise ValueError(f"Missing {tool} artifact pin for {arch}")
    art = artifacts[arch]
    url = _require_safe_token(art.get("url"), f"{tool}.{arch}.url")
    if not url.startswith("https://"):
        raise ValueError(f"Non-HTTPS URL for {tool}")
    sha256 = _require_safe_token(art.get("sha256"), f"{tool}.{arch}.sha256")
    if not _SHA256_RE.fullmatch(sha256):
        raise ValueError(f"Invalid SHA-256 for {tool}")
    sha512 = ""
    if "sha512" in art and art["sha512"]:
        sha512 = _require_safe_token(art.get("sha512"), f"{tool}.{arch}.sha512")
        if not _SHA512_RE.fullmatch(sha512):
            raise ValueError(f"Invalid SHA-512 for {tool}")
    target_key = "top_dir" if tool in ("node", "codegraph") else "archive_member"
    target = _require_safe_token(art.get(target_key), f"{tool}.{arch}.{target_key}")
    if ".." in Path(target).parts or "/" in target:
        raise ValueError(f"Unsafe archive target for {tool}")
    return {"version": version, "url": url, "sha256": sha256, "sha512": sha512, "target": target}


def parse_codegraph_semver(text: str) -> tuple[int, int, int] | None:
    if not isinstance(text, str):
        return None
    match = _SEMVER_RE.fullmatch(text)
    if not match:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def is_compatible_codegraph_version(text: str) -> bool:
    ver = parse_codegraph_semver(text)
    return ver is not None and CODEGRAPH_MIN_VERSION <= ver < (CODEGRAPH_MAX_MAJOR, 0, 0)


def detect_expected_codegraph_languages(repo: Path) -> set[str]:
    """Infer required CodeGraph languages from tracked Git index paths without bulk source reads."""
    try:
        res = subprocess.run(
            ["git", "-C", str(repo), "ls-files", "-z"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=10, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return set()
    if res.returncode != 0 or not res.stdout:
        return set()
    expected: set[str] = set()
    for raw in res.stdout.split(b"\0"):
        if not raw:
            continue
        ext = Path(raw.decode("utf-8", errors="ignore")).suffix.lower()
        lang = _CODEGRAPH_EXT_LANGS.get(ext)
        if lang:
            expected.add(lang)
    return expected


def evaluate_codegraph_status(
    status_json: str,
    repo: Path,
    expected_langs: set[str] | None = None,
) -> dict[str, object]:
    """Classify read-only `codegraph status --json` output without mutating the repo."""
    repo_resolved = repo.resolve()
    cg_dir = repo / ".codegraph"
    if cg_dir.is_symlink():
        return {"state": "WRONG_ROOT", "detail": "Symlinked .codegraph directory is not allowed"}
    try:
        data = json.loads(status_json)
    except (ValueError, TypeError, RecursionError):
        return {"state": "INVALID_TOOL", "detail": "CodeGraph status output is not valid JSON"}
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("initialized"), bool)
        or not isinstance(data.get("version"), str)
        or not isinstance(data.get("projectPath"), str)
        or not isinstance(data.get("indexPath"), str)
    ):
        return {"state": "INVALID_TOOL", "detail": "CodeGraph status schema does not match @colbymchenry/codegraph"}
    version = data["version"]
    if not is_compatible_codegraph_version(version):
        return {
            "state": "INCOMPATIBLE_VERSION",
            "version": version,
            "detail": f"CodeGraph version {version} is incompatible (require >=1.6.2,<2.0.0)",
        }
    if not data["initialized"]:
        return {"state": "INDEX_MISSING", "version": version, "detail": f"CodeGraph index missing for {repo_resolved}"}
    if data.get("worktreeMismatch"):
        return {
            "state": "WRONG_ROOT",
            "version": version,
            "detail": f"CodeGraph worktree mismatch: {data.get('worktreeMismatch')}",
        }
    try:
        project_resolved = Path(data["projectPath"]).resolve()
        index_resolved = Path(data["indexPath"]).resolve()
    except OSError:
        return {"state": "WRONG_ROOT", "version": version, "detail": "Cannot resolve CodeGraph projectPath/indexPath"}
    if project_resolved != repo_resolved or index_resolved != (repo_resolved / ".codegraph"):
        return {
            "state": "WRONG_ROOT",
            "version": version,
            "detail": f"CodeGraph index root mismatch (index points to {project_resolved}, expected {repo_resolved})",
        }
    idx = data.get("index")
    if isinstance(idx, dict):
        if idx.get("reindexRecommended") is True or idx.get("state") != "complete":
            return {
                "state": "INDEX_INCOMPLETE",
                "version": version,
                "detail": f"CodeGraph index incomplete (state={idx.get('state')!r}, reindexRecommended={idx.get('reindexRecommended')!r})",
            }
    pending = data.get("pendingChanges")
    if isinstance(pending, dict):
        added = int(pending.get("added", 0) or 0)
        modified = int(pending.get("modified", 0) or 0)
        removed = int(pending.get("removed", 0) or 0)
        if added + modified + removed > 0:
            return {
                "state": "INDEX_STALE",
                "version": version,
                "pending": {"added": added, "modified": modified, "removed": removed},
                "detail": f"CodeGraph index is stale (added={added}, modified={modified}, removed={removed})",
            }
    file_count = int(data.get("fileCount", 0) or 0)
    node_count = int(data.get("nodeCount", 0) or 0)
    edge_count = int(data.get("edgeCount", 0) or 0)
    langs_raw = data.get("languages")
    langs = {str(x) for x in langs_raw} if isinstance(langs_raw, list) else set()
    if file_count <= 0 or node_count <= 0:
        return {
            "state": "COVERAGE_EMPTY",
            "version": version,
            "detail": f"CodeGraph index has insufficient graph coverage (files={file_count}, nodes={node_count})",
        }
    if expected_langs:
        missing: list[str] = []
        for req in sorted(expected_langs):
            if req == "ts_family":
                if not ("typescript" in langs or "tsx" in langs):
                    missing.append("typescript/tsx")
            elif req not in langs:
                missing.append(req)
        if missing:
            return {
                "state": "UNSUPPORTED_COVERAGE",
                "version": version,
                "missing_languages": missing,
                "languages": sorted(langs),
                "detail": "CodeGraph index missing required language coverage: " + ", ".join(missing),
            }
    return {
        "state": "READY",
        "version": version,
        "file_count": file_count,
        "node_count": node_count,
        "edge_count": edge_count,
        "languages": sorted(langs),
        "detail": f"CodeGraph {version} index ready ({file_count} files, {node_count} nodes, {edge_count} edges; languages={','.join(sorted(langs))})",
    }


def parse_os_release(path: Path = Path("/etc/os-release")) -> dict[str, str]:
    """Safely parse /etc/os-release key=value pairs without shell execution."""
    try:
        # Ubuntu /etc/os-release is a symlink to ../usr/lib/os-release.
        if not path.is_file():
            raise ValueError(f"os-release file missing or unreadable: {path}")
        if path.stat().st_size > 65536:
            raise ValueError(f"os-release file exceeds size limit: {path}")
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        raise ValueError(f"Cannot safely read os-release file: {path}") from exc
    parsed: dict[str, str] = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, raw_val = line.split("=", 1)
        key = key.strip()
        if not re.fullmatch(r"[A-Z0-9_]+", key):
            continue
        val = raw_val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
            quote = val[0]
            inner = val[1:-1]
            if quote == '"':
                inner = re.sub(r'\\([\\"$`])', r"\1", inner)
            val = inner
        parsed[key] = val
    return parsed


def detect_host_platform(
    os_release_path: Path = Path("/etc/os-release"),
    machine_arch: str | None = None,
    deb_arch: str | None = None,
) -> dict[str, object]:
    """Detect and validate host OS release and architecture without reading the manifest."""
    if machine_arch is None and deb_arch is None:
        raw_machine = platform.machine()
        norm_machine = _ARCH_ALIASES.get(raw_machine, raw_machine)
        norm_deb = _DEB_ARCH_ALIASES.get(raw_machine, "")
        arch_mismatch = False
    elif machine_arch is not None and deb_arch is None:
        norm_machine = _ARCH_ALIASES.get(machine_arch, machine_arch)
        norm_deb = _DEB_ARCH_ALIASES.get(machine_arch, "")
        arch_mismatch = False
    elif machine_arch is None and deb_arch is not None:
        norm_deb = _DEB_ARCH_ALIASES.get(deb_arch, "")
        norm_machine = _ARCH_ALIASES.get(deb_arch, deb_arch)
        arch_mismatch = False
    else:
        norm_machine = _ARCH_ALIASES.get(machine_arch, machine_arch)
        norm_deb = _DEB_ARCH_ALIASES.get(deb_arch, "")
        arch_mismatch = _DEB_ARCH_ALIASES.get(machine_arch, "") != norm_deb

    try:
        data = parse_os_release(os_release_path)
    except ValueError as exc:
        return {
            "supported": False,
            "os_id": "",
            "version_id": "",
            "codename": "",
            "machine_arch": norm_machine,
            "deb_arch": norm_deb,
            "detail": f"NOT_READY: {exc}",
        }

    os_id = data.get("ID", "").strip().lower()
    version_id = data.get("VERSION_ID", "").strip()
    codename = data.get("VERSION_CODENAME", "").strip().lower()

    if not os_id or not version_id or (os_id, version_id) not in SUPPORTED_PLATFORMS:
        return {
            "supported": False,
            "os_id": os_id,
            "version_id": version_id,
            "codename": codename,
            "machine_arch": norm_machine,
            "deb_arch": norm_deb,
            "detail": (
                f"NOT_READY: Unsupported OS '{os_id or 'unknown'} {version_id or 'unknown'}' "
                "(supported: Ubuntu 24.04 noble, Ubuntu 26.04 resolute)"
            ),
        }

    expected_codename = SUPPORTED_PLATFORMS[(os_id, version_id)]
    if codename != expected_codename:
        return {
            "supported": False,
            "os_id": os_id,
            "version_id": version_id,
            "codename": codename,
            "machine_arch": norm_machine,
            "deb_arch": norm_deb,
            "detail": (
                f"BLOCKED: Mismatched os-release codename '{codename or 'missing'}' "
                f"for {os_id} {version_id} (expected '{expected_codename}')"
            ),
        }

    if arch_mismatch or not norm_deb or norm_machine not in ("x86_64", "aarch64"):
        return {
            "supported": False,
            "os_id": os_id,
            "version_id": version_id,
            "codename": codename,
            "machine_arch": norm_machine,
            "deb_arch": norm_deb,
            "detail": (
                f"BLOCKED: Unsupported or mismatched architecture "
                f"(machine={machine_arch or norm_machine}, deb_arch={deb_arch or norm_deb or 'unknown'})"
            ),
        }

    return {
        "supported": True,
        "os_id": os_id,
        "version_id": version_id,
        "codename": codename,
        "machine_arch": norm_machine,
        "deb_arch": norm_deb,
        "detail": f"Supported Ubuntu {version_id} ({codename}, {norm_machine}/{norm_deb})",
    }


def validate_docker_sources_file(
    sources_dir: Path = Path("/etc/apt/sources.list.d"),
    *,
    expected_suite: str,
    expected_repo_uri: str | None = None,
    expected_component: str | None = None,
    expected_keyring: str | None = None,
) -> tuple[str, str]:
    """Validate Docker DEB822 APT source matches expected host suite without mixing suites."""
    docker_list = sources_dir / "docker.list"
    if docker_list.exists() or docker_list.is_symlink():
        return ("FAIL", f"Legacy {docker_list} exists; inspect it rather than overwriting.")
    docker_sources = sources_dir / "docker.sources"
    if not docker_sources.exists() and not docker_sources.is_symlink():
        return ("SKIP", f"{docker_sources} not present; preserving existing Docker runtime without APT source file")
    if docker_sources.is_symlink() or not docker_sources.is_file():
        return ("FAIL", f"Existing {docker_sources} is symlinked or not a regular file")
    try:
        if docker_sources.stat().st_size > 65536:
            return ("FAIL", f"Existing {docker_sources} exceeds size limit")
        raw_text = docker_sources.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return ("FAIL", f"Cannot read existing {docker_sources}")

    stanzas: list[dict[str, str]] = []
    current: dict[str, str] = {}
    last_key: str | None = None
    for raw_line in raw_text.splitlines():
        line = raw_line.rstrip("\r")
        if line.lstrip().startswith("#"):
            continue
        if not line.strip():
            if current:
                stanzas.append(current)
                current = {}
                last_key = None
            continue
        if line[0] in (" ", "\t"):
            if last_key is None:
                return ("FAIL", f"Malformed DEB822 continuation line in {docker_sources}")
            current[last_key] = f"{current[last_key]} {line.strip()}".strip()
            continue
        if ":" not in line:
            return ("FAIL", f"Malformed DEB822 line in {docker_sources}")
        key, val = line.split(":", 1)
        key = key.strip().lower()
        if not re.fullmatch(r"[a-z0-9-]+", key):
            return ("FAIL", f"Invalid DEB822 field name in {docker_sources}")
        current[key] = val.strip()
        last_key = key
    if current:
        stanzas.append(current)
    if not stanzas:
        return ("FAIL", f"Existing {docker_sources} contains no valid APT stanzas")

    for stanza in stanzas:
        suites = stanza.get("suites", "").split()
        if not suites:
            return ("FAIL", f"Existing {docker_sources} stanza is missing Suites:")
        for suite_tok in suites:
            if suite_tok != expected_suite:
                return (
                    "FAIL",
                    f"Existing {docker_sources} uses suite '{suite_tok}' instead of host suite '{expected_suite}'",
                )
        if expected_repo_uri is not None:
            uris = [u.rstrip("/") for u in stanza.get("uris", "").split()]
            if not uris or any(u != expected_repo_uri.rstrip("/") for u in uris):
                return ("FAIL", f"Existing {docker_sources} URIs do not match pinned {expected_repo_uri}")
        if expected_component is not None:
            comps = stanza.get("components", "").split()
            if not comps or any(c != expected_component for c in comps):
                return ("FAIL", f"Existing {docker_sources} Components do not match pinned {expected_component}")
        if expected_keyring is not None:
            signed_by = stanza.get("signed-by", "").strip()
            if signed_by != expected_keyring:
                return ("FAIL", f"Existing {docker_sources} Signed-By does not match pinned {expected_keyring}")
    return ("PASS", f"Docker APT source {docker_sources} matches host suite '{expected_suite}'")


def resolve_docker_spec(
    manifest: dict,
    deb_arch: str,
    *,
    os_id: str,
    version_id: str,
    codename: str,
) -> dict[str, object]:
    os_id = _require_safe_token(os_id, "os_id").lower()
    version_id = _require_safe_token(version_id, "version_id")
    codename = _require_safe_token(codename, "codename").lower()
    expected_codename = SUPPORTED_PLATFORMS.get((os_id, version_id))
    if expected_codename is None or expected_codename != codename:
        raise ValueError(f"Unsupported platform for Docker APT spec: {os_id} {version_id} ({codename})")

    supported_platforms = manifest.get("supported_platforms")
    if not isinstance(supported_platforms, dict):
        raise ValueError("Missing supported_platforms manifest section")
    sp_os = supported_platforms.get(os_id)
    if not isinstance(sp_os, dict) or not isinstance(sp_os.get(version_id), dict):
        raise ValueError(f"Platform missing from supported_platforms: {os_id} {version_id}")
    sp_entry = sp_os[version_id]
    if sp_entry.get("codename") != codename:
        raise ValueError(f"Manifest supported_platforms codename mismatch for {os_id} {version_id}")
    sp_arches = sp_entry.get("architectures")
    mapped_machine_arch = _ARCH_ALIASES.get(deb_arch)
    if not isinstance(sp_arches, list) or not mapped_machine_arch or mapped_machine_arch not in sp_arches:
        raise ValueError(f"Unsupported Docker {os_id} {version_id} ({codename}) architecture: {deb_arch}")

    docker_apt = manifest.get("docker_apt")
    if not isinstance(docker_apt, dict):
        raise ValueError("Missing Docker APT manifest section")
    os_entries = docker_apt.get(os_id)
    if not isinstance(os_entries, dict):
        raise ValueError(f"Missing Docker APT manifest entries for {os_id}")
    entry = os_entries.get(codename)
    if not isinstance(entry, dict):
        raise ValueError(f"Missing Docker APT manifest entry for {os_id} {codename}")
    if _require_safe_token(entry.get("version_id"), "docker.version_id") != version_id:
        raise ValueError(f"Manifest Docker version_id mismatch for {os_id} {codename}")

    arches = entry.get("architectures")
    if not isinstance(arches, list) or deb_arch not in arches:
        raise ValueError(f"Unsupported Docker {os_id} {version_id} ({codename}) architecture: {deb_arch}")
    repo_uri = _require_safe_token(entry.get("repo_uri"), "docker.repo_uri")
    if not repo_uri.startswith("https://"):
        raise ValueError("Non-HTTPS Docker APT repository URI")
    suite = _require_safe_token(entry.get("suite"), "docker.suite")
    if suite != codename:
        raise ValueError(f"Manifest Docker suite '{suite}' does not match codename '{codename}'")
    component = _require_safe_token(entry.get("component"), "docker.component")
    gpg_url = _require_safe_token(entry.get("gpg_url"), "docker.gpg_url")
    if not gpg_url.startswith("https://"):
        raise ValueError("Non-HTTPS Docker GPG URL")
    gpg_sha256 = _require_safe_token(entry.get("gpg_sha256"), "docker.gpg_sha256")
    if not _SHA256_RE.fullmatch(gpg_sha256):
        raise ValueError("Invalid Docker GPG SHA-256")
    gpg_sha512 = ""
    if "gpg_sha512" in entry and entry["gpg_sha512"]:
        gpg_sha512 = _require_safe_token(entry.get("gpg_sha512"), "docker.gpg_sha512")
        if not _SHA512_RE.fullmatch(gpg_sha512):
            raise ValueError("Invalid Docker GPG SHA-512")
    gpg_fp = _require_safe_token(entry.get("gpg_fingerprint"), "docker.gpg_fingerprint")
    if not re.fullmatch(r"[0-9A-F]{40}", gpg_fp):
        raise ValueError("Invalid Docker GPG fingerprint")
    pkgs_raw = entry.get("packages")
    if not isinstance(pkgs_raw, dict) or not pkgs_raw:
        raise ValueError("Missing Docker pinned packages")
    required_pkgs = ("docker-ce", "docker-ce-cli", "containerd.io",
                     "docker-buildx-plugin", "docker-compose-plugin")
    if any(pkg not in pkgs_raw for pkg in required_pkgs):
        raise ValueError("Incomplete Docker pinned package set")
    expected_pkg_suffix = f"~ubuntu.{version_id}~{codename}"
    packages = []
    for pkg, ver in pkgs_raw.items():
        _require_safe_token(pkg, f"docker.packages.{pkg}")
        _require_safe_token(ver, f"docker.packages.{pkg}.version")
        if ver == "latest" or "latest" in ver:
            raise ValueError("Unpinned latest Docker package")
        if expected_pkg_suffix not in ver:
            raise ValueError(
                f"Docker package pin {pkg}={ver} does not match expected platform suffix '{expected_pkg_suffix}'"
            )
        packages.append(f"{pkg}={ver}")
    conflicts_raw = entry.get("conflicting_packages", [])
    if not isinstance(conflicts_raw, list):
        raise ValueError("Invalid Docker conflicting_packages list")
    conflicts = [_require_safe_token(c, "docker.conflicting_packages") for c in conflicts_raw]
    return {
        "repo_uri": repo_uri,
        "suite": suite,
        "component": component,
        "gpg_url": gpg_url,
        "gpg_sha256": gpg_sha256,
        "gpg_sha512": gpg_sha512,
        "gpg_fingerprint": gpg_fp,
        "packages": packages,
        "conflicting_packages": conflicts,
    }


WEB = Path("clients/web-dashboard")
NPM_INPUTS = (WEB / "package.json", WEB / "package-lock.json")
FIRMWARE_TARGETS = ("gateway_master", "sensor_node")
CACHES = {
    "web": WEB / "node_modules",
    **{name: Path("firmware") / name / "managed_components" for name in FIRMWARE_TARGETS},
}


def run_step(label: str, argv: list[str], **kwargs) -> bytes:
    try:
        return subprocess.run(argv, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, check=True, timeout=900, **kwargs).stdout
    except (OSError, subprocess.SubprocessError) as exc:
        # Child output can contain registry endpoints or credentials.
        raise ValueError(f"{label} failed; check prerequisites and rerun") from exc


def cache_inputs(repo: Path, name: str, head: str) -> dict[Path, bytes]:
    if name == "web":
        paths = NPM_INPUTS
    else:
        manifests = run_step("List tracked firmware manifests", [
            "git", "-C", str(repo), "ls-tree", "-rz", "--name-only", head, "--", "firmware",
        ]).decode("utf-8").split("\0")
        paths = (CACHES[name].parent / "dependencies.lock", Path("firmware/esp-idf-version.txt"),
                 *(Path(path) for path in manifests if Path(path).name == "idf_component.yml"))
    pinned = {}
    for path in paths:
        pinned[path] = run_step(f"Read tracked {path}", ["git", "-C", str(repo), "show", f"{head}:{path}"])
        if (repo / path).resolve() != repo / path or (repo / path).read_bytes() != pinned[path]:
            raise ValueError(f"Cache input differs from tracked bytes: {path}")
    return pinned


def cache_missing(repo: Path, name: str) -> bool:
    path = repo / CACHES[name]
    if path.resolve() != path or not path.parent.is_dir():
        raise ValueError(f"Invalid or symlinked cache path: {CACHES[name]}")
    if not path.exists():
        return True
    if not path.is_dir() or not any(path.iterdir()):
        raise ValueError(f"Existing cache is empty or invalid; inspect and move it aside: {CACHES[name]}")
    return False


def selected_caches(profile: str) -> tuple[str, ...]:
    if profile in ("web", "infra", "backend"):
        return ("web",)
    if profile == "firmware":
        return FIRMWARE_TARGETS
    return (*FIRMWARE_TARGETS, "web") if profile == "all" else ()


def npm_environment(stage: Path) -> dict[str, str]:
    return {"PATH": os.environ["PATH"], "HOME": str(stage),
            "NPM_CONFIG_USERCONFIG": str(stage / "user.npmrc"),
            "NPM_CONFIG_GLOBALCONFIG": str(stage / "global.npmrc"),
            "NPM_CONFIG_CACHE": str(stage / ".npm")}


def populate_web(stage: Path, *, offline_probe: bool = False) -> None:
    probe = ("--dry-run", "--offline") if offline_probe else ()
    run_step("npm ci (check lockfile and Node/npm compatibility)", [
        "npm", "ci", "--engine-strict", "--ignore-scripts", "--no-audit", "--no-fund", *probe,
    ], cwd=stage / WEB, env=npm_environment(stage))


def write_web_inputs(stage: Path, inputs: dict[Path, bytes]) -> None:
    (stage / WEB).mkdir(parents=True)
    for path, data in inputs.items():
        (stage / path).write_bytes(data)


def validate_web_cache(repo: Path, inputs: dict[Path, bytes]) -> None:
    with tempfile.TemporaryDirectory(prefix="bootstrap-check-") as tmp:
        stage = Path(tmp)
        write_web_inputs(stage, inputs)
        populate_web(stage, offline_probe=True)
        (stage / CACHES["web"]).symlink_to(repo / CACHES["web"], target_is_directory=True)
        project = stage / WEB
        installed = run_step("Read installed npm dependency tree", [
            "npm", "ls", "--offline", "--all", "--parseable",
        ], cwd=project, env=npm_environment(stage)).decode().splitlines()
        locked = json.loads(inputs[NPM_INPUTS[1]])["packages"]
        packages = [Path(path) for path in installed if Path(path) != project]
        if not packages:
            raise ValueError("Existing node_modules has no locked packages")
        cache = repo / CACHES["web"]
        for path in packages:
            if not path.resolve().is_relative_to(cache):
                raise ValueError("Installed package path escapes node_modules")
            relative = path.relative_to(project).as_posix()
            installed_version = json.loads((path / "package.json").read_bytes()).get("version")
            if relative not in locked or installed_version != locked[relative].get("version"):
                raise ValueError("Existing node_modules differs from the tracked lockfile")


def resolve_idf(repo: Path):
    # The core doctor and Golden Journey can run without the firmware resolver.
    from agent_harness.toolchains import resolver

    try:
        return resolver.resolve(repo, version=resolver.load_project_version(repo), mode="container_only")
    except resolver.ToolchainError as exc:
        raise ValueError("Pinned ESP-IDF image or toolchain verification failed") from exc


VERIFY_COMPONENTS = """from pathlib import Path
import yaml
from idf_component_tools.hash_tools.validate import validate_hash_eq_hashdir
locked = yaml.safe_load(Path('dependencies.lock').read_bytes())['dependencies']
root = Path('managed_components')
expected = {name.replace('/', '__'): data['component_hash'] for name, data in locked.items()
            if data['source']['type'] != 'idf'}
if not expected or {path.name for path in root.iterdir()} != set(expected):
    raise ValueError('Managed components differ from lockfile')
for name, digest in expected.items():
    validate_hash_eq_hashdir(root / name, digest)
"""


def populate_firmware(repo: Path, stage: Path, name: str, head: str,
                      inputs: dict[Path, bytes]) -> None:
    archive = stage / "firmware.tar"
    run_step("Snapshot tracked firmware", [
        "git", "-C", str(repo), "archive", f"--output={archive}", head, "firmware",
    ])
    run_step("Extract firmware snapshot", ["tar", "-xf", str(archive), "-C", str(stage)])
    archive.unlink()
    if any((stage / path).read_bytes() != data for path, data in inputs.items()):
        raise ValueError("Firmware snapshot inputs differ from HEAD")
    toolchain = resolve_idf(stage)
    project = stage / CACHES[name].parent
    command = toolchain.command(stage, project, "reconfigure")
    command[command.index("--network=none")] = "--network=bridge"
    command[3:3] = ["--env", "IDF_COMPONENT_CHECK_NEW_VERSION=0",
                     "--env", "IDF_COMPONENT_STRICT_CHECKSUM=1"]
    run_step(f"ESP-IDF reconfigure for {name}", command)
    if any((stage / path).read_bytes() != data for path, data in inputs.items()):
        raise ValueError(f"ESP-IDF rewrote pinned inputs for {name}; cache discarded")
    validate_firmware_cache(toolchain.command(stage, project), name)


def validate_firmware_cache(command: list[str], name: str) -> None:
    mount = command.index("--mount") + 1
    command[mount] += ",readonly"
    run_step(f"Validate locked component hashes for {name}", [
        *command[:-1], "python", "-c", VERIFY_COMPONENTS,
    ])


def validate_existing_cache(repo: Path, name: str, inputs: dict[Path, bytes]) -> None:
    try:
        if name == "web":
            validate_web_cache(repo, inputs)
        else:
            toolchain = resolve_idf(repo)
            validate_firmware_cache(toolchain.command(repo, repo / CACHES[name].parent), name)
    except (ValueError, KeyError, OSError) as exc:
        raise ValueError(f"Existing {CACHES[name]} failed offline verification; "
                         "check runtime or move the cache aside before retrying") from exc


def checkout_head(repo: Path) -> str:
    return run_step("Read HEAD", ["git", "-C", str(repo), "rev-parse", "HEAD"]).decode().strip()


def hydrate_cache(repo: Path, name: str) -> None:
    head = checkout_head(repo)
    inputs = cache_inputs(repo, name, head)
    if not cache_missing(repo, name):
        validate_existing_cache(repo, name, inputs)
        print(f"SKIP: preserving existing {CACHES[name]}")
        return
    destination = repo / CACHES[name]
    with tempfile.TemporaryDirectory(prefix=".bootstrap-", dir=destination.parent) as tmp:
        stage = Path(tmp)
        if name == "web":
            write_web_inputs(stage, inputs)
            populate_web(stage)
        else:
            populate_firmware(repo, stage, name, head, inputs)
        if any((stage / path).read_bytes() != data for path, data in inputs.items()):
            raise ValueError(f"Staged cache inputs changed for {name}; cache discarded")
        if checkout_head(repo) != head or cache_inputs(repo, name, head) != inputs:
            raise ValueError("Checkout changed during hydration; cache discarded")
        staged = stage / CACHES[name]
        if not staged.is_dir() or staged.is_symlink() or not any(staged.iterdir()):
            raise ValueError(f"No usable cache produced for {name}")
        try:
            run_step(f"Publish {name} cache", ["mv", "-T", "--no-clobber", str(staged), str(destination)])
        except ValueError:
            if not os.path.lexists(destination):
                raise
        if staged.exists():
            raise ValueError(f"Cache path appeared during hydration; preserved {CACHES[name]}")
    print(f"Hydrated {CACHES[name]}")

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--profile", choices=(*PROFILE_SERVICES, "web", "infra"))
    parser.add_argument("--arch")
    parser.add_argument("--os-id")
    parser.add_argument("--version-id")
    parser.add_argument("--codename")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--cache-plan", action="store_true")
    mode.add_argument("--hydrate-cache", choices=CACHES)
    mode.add_argument("--manifest-tool", choices=("codex", "agy", "node", "codegraph"))
    mode.add_argument("--manifest-docker", action="store_true")
    mode.add_argument("--codegraph-check", action="store_true")
    args = parser.parse_args()
    try:
        repo = args.repo.resolve(strict=True)
        if args.codegraph_check:
            raw_status = sys.stdin.read()
            expected_langs = detect_expected_codegraph_languages(repo)
            result = evaluate_codegraph_status(raw_status, repo, expected_langs)
            print(result["state"])
            print(result["detail"])
            return 0
        if args.manifest_tool:
            if not args.arch:
                raise ValueError("--arch is required with --manifest-tool")
            spec = resolve_artifact_spec(load_install_manifest(repo), args.manifest_tool, args.arch)
            for key in ("version", "url", "sha256", "sha512", "target"):
                print(spec[key])
            return 0
        if args.manifest_docker:
            if not args.arch or not args.os_id or not args.version_id or not args.codename:
                raise ValueError("--arch, --os-id, --version-id, and --codename are required with --manifest-docker")
            spec = resolve_docker_spec(
                load_install_manifest(repo),
                args.arch,
                os_id=args.os_id,
                version_id=args.version_id,
                codename=args.codename,
            )
            print(spec["repo_uri"])
            print(spec["suite"])
            print(spec["component"])
            print(spec["gpg_url"])
            print(spec["gpg_sha256"])
            print(spec["gpg_sha512"])
            print(spec["gpg_fingerprint"])
            print(" ".join(spec["packages"]))
            print(" ".join(spec["conflicting_packages"]))
            return 0
        if not args.profile:
            raise ValueError("--profile is required")
        selected = selected_caches(args.profile)
        if args.cache_plan:
            head = checkout_head(repo) if selected else ""
            for name in selected:
                inputs = cache_inputs(repo, name, head)
                if cache_missing(repo, name):
                    print(name)
                else:
                    validate_existing_cache(repo, name, inputs)
        elif args.hydrate_cache:
            if args.hydrate_cache not in selected:
                raise ValueError("Cache is outside the selected profile")
            hydrate_cache(repo, args.hydrate_cache)
        else:
            for image in service_image_pins(repo, args.profile).values():
                print(image)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except OSError:
        print("Cache checkout or staging operation failed; inspect permissions and rerun", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
