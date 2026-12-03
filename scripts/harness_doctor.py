#!/usr/bin/env python3
"""Offline-first, read-only developer diagnostics for Native Harness Fast Lane.

No authentication tokens, command stdout/stderr or private-key contents are printed.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

# Preserve the read-only diagnostic contract when importing the local helper.
sys.dont_write_bytecode = True
from harness_bootstrap import (
    classify_platform_support,
    detect_expected_codegraph_languages,
    detect_host_platform,
    evaluate_codegraph_status,
    is_compatible_codegraph_version,
    parse_codegraph_semver,
    required_services,
    service_image_pins,
    validate_docker_sources_file,
)

ROOT = Path(__file__).resolve().parents[1]
OS_RELEASE_PATH = Path("/etc/os-release")
DOCKER_APT_SOURCES_DIR = Path("/etc/apt/sources.list.d")
MIN_PYTHON = (3, 10)
PROFILES = ("core", "firmware", "backend", "all")
PROFILE_ALIASES = {"web": "backend", "infra": "backend"}
FIRMWARE_TARGETS = ("gateway_master", "sensor_node")
_GO_VERSION_RE = re.compile(r"go(\d+\.\d+(?:\.\d+)?)")
_GOMOD_GO_RE = re.compile(r"^go\s+(\d+\.\d+(?:\.\d+)?)\s*$", re.MULTILINE)
_GIT_FILTER_RE = re.compile(r"^filter\.([^.\s]+)\.(?:clean|process)\s+\S")


def probe(argv: list[str], timeout: int = 10) -> bool:
    """Run a bounded fixed command; suppress output to avoid credential exposure."""
    try:
        if argv and Path(argv[0]).name == "gh" and argv[1:] == ["--version"]:
            # Avoid gh auto-migration failures on minimal/offline hosts.yml during binary probe.
            with tempfile.TemporaryDirectory(prefix="gh-probe-") as tmp_cfg:
                env = dict(os.environ)
                env["GH_CONFIG_DIR"] = tmp_cfg
                completed = subprocess.run(
                    argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL, timeout=timeout, check=False, env=env,
                )
                return completed.returncode == 0
        completed = subprocess.run(
            argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, timeout=timeout, check=False,
        )
        return completed.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def probe_stdout(argv: list[str], timeout: int = 10, *, max_output: int = 8192) -> tuple[int | None, str]:
    """Run a bounded fixed command returning (returncode, stdout); suppress stderr."""
    try:
        completed = subprocess.run(
            argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=timeout, check=False,
        )
        raw = completed.stdout or b""
        if isinstance(raw, bytes):
            text = raw[:max_output].decode("utf-8", errors="replace")
        else:
            text = str(raw)[:max_output]
        return completed.returncode, text
    except (OSError, subprocess.TimeoutExpired):
        return None, ""


def item(name: str, status: str, required: bool, detail: str, hint: str = "") -> dict:
    return {"check": name, "status": status, "required": required,
            "detail": detail, "hint": hint}


def auth_configured() -> bool:
    """Presence only; never open hosts.yml or read token values."""
    if os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN"):
        return True
    config = os.environ.get("GH_CONFIG_DIR")
    base = Path(config).expanduser() if config else Path.home() / ".config" / "gh"
    return (base / "hosts.yml").is_file()


def _no_symlink_components(repo: Path, relative: str) -> bool:
    root = repo.resolve()
    current = root
    for part in Path(relative).parts:
        current = current / part
        if current.is_symlink():
            return False
    return current.is_file() and current.resolve().is_relative_to(root)


def _check_filesystem_boundaries(raw_repo: Path, repo: Path, add) -> bool:
    """Verify non-symlinked repo, .codegraph, and ~/.local boundaries with required POSIX permissions."""
    issues: list[str] = []
    if raw_repo.is_symlink() or not repo.is_dir():
        issues.append(f"repo root '{raw_repo}' is symlinked or not a directory")
    elif not os.access(repo, os.R_OK | os.X_OK):
        issues.append(f"repo root '{repo}' lacks POSIX read/traverse permissions")

    cg_dir = repo / ".codegraph"
    if os.path.lexists(cg_dir):
        if cg_dir.is_symlink() or not cg_dir.is_dir():
            issues.append(f"'{cg_dir}' is symlinked or not a directory")
        elif not os.access(cg_dir, os.R_OK | os.W_OK | os.X_OK):
            issues.append(f"'{cg_dir}' lacks POSIX read/write/traverse permissions")

    home = Path.home()
    if os.path.lexists(home):
        if home.is_symlink() or not home.is_dir():
            issues.append(f"home directory '{home}' is symlinked or not a directory")
        else:
            local_root = home / ".local"
            for local_path in (
                local_root,
                local_root / "bin",
                local_root / "share",
                local_root / "share" / "lora-harness",
            ):
                if os.path.lexists(local_path):
                    if local_path.is_symlink() or not local_path.is_dir():
                        issues.append(f"'{local_path}' is symlinked or not a directory")
                    elif not os.access(local_path, os.R_OK | os.W_OK | os.X_OK):
                        issues.append(f"'{local_path}' lacks POSIX read/write/traverse permissions")

    ok = not issues
    add(
        "filesystem_boundaries",
        ok,
        True,
        "Repository, .codegraph, and ~/.local filesystem boundaries and POSIX permissions valid",
        "Unsafe filesystem boundary: " + "; ".join(issues),
        "Use regular non-symlinked directories with user read/write/traverse permissions for repo, .codegraph, and ~/.local.",
    )
    return ok


def _find_off_path_binary(candidate: Path) -> str | None:
    try:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    except OSError:
        pass
    return None


def _parse_go_version_from_bin(go_bin: str) -> str | None:
    rc, out = probe_stdout([go_bin, "version"], timeout=10)
    if rc != 0:
        return None
    m = _GO_VERSION_RE.search(out)
    return m.group(1) if m else None


def _env_isolation_ok() -> tuple[bool, str]:
    prod_flags = []
    for var in ("LORA_ALLOW_PROD_DB", "LORA_ALLOW_RF_TX"):
        val = os.environ.get(var, "").strip().lower()
        if val in ("1", "true", "yes", "on"):
            prod_flags.append(var)
    for var in ("LORA_ENV", "APP_ENV"):
        val = os.environ.get(var, "").strip().lower()
        if val in ("prod", "production"):
            prod_flags.append(f"{var}={val}")
    if prod_flags:
        return False, "Unsafe production/RF environment override active: " + ", ".join(prod_flags)
    return True, "Dev/test isolation defaults active; no deploy/flash/RF/prod overrides"


def build_role_capabilities(
    *,
    ai_ok: bool,
    codex_path: str | None,
    agy_path: str | None,
    docker_ok: bool,
    esp_idf_ok: bool,
    mcp_sdk_ok: bool,
    codegraph_ok: bool | None = None,
) -> list[dict]:
    """Publish explicit role capability, invocation, prerequisites and isolation boundaries (H2-TOL-01/OD-04)."""
    if codegraph_ok is None:
        cg_status = "NOT_CHECKED"
    else:
        cg_status = "AVAILABLE" if codegraph_ok else "UNAVAILABLE_BLOCKED"
    return [
        {
            "role": "coordinator",
            "owner": "Owner / Native Fast Lane Coordinator",
            "invocation": "AGENTS.md + .agents/agents/harness-coordinator.md (Chay Issue #N / Nghiem thu PR #N)",
            "prerequisites": ["AGENTS.md G0 PASS", "gh auth", "ai_provider (agy or codex)"],
            "permissions": {"read": "repo + GH Issue/PR", "write": "planning/handoff only (or explicit Worker fallback)", "network": "gh CLI only", "credentials": "user gh session; no secret echo"},
            "isolation_mode": "operator_cli_context_only_no_os_sandbox",
            "status": "AVAILABLE_SUPERVISED_ONLY" if ai_ok else "UNAVAILABLE_BLOCKED",
        },
        {
            "role": "worker",
            "owner": "Scoped Worker (AGY interactive or Codex CLI)",
            "invocation": "Native AGY/Codex session or scripts/agent_harness/adapters/codex.py",
            "prerequisites": ["G0 agent_context.py", "Host-selected Rule IDs", "isolated Issue branch/worktree"],
            "permissions": {"read": "candidate worktree + injected rules", "write": "allowed Issue paths only (codex --sandbox workspace-write)", "network": "none in offline build boundary", "credentials": "none"},
            "isolation_mode": "workspace_write_or_operator_supervised_not_vm_sandbox",
            "status": "AVAILABLE_SUPERVISED_ONLY" if (codex_path or agy_path) else "UNAVAILABLE_BLOCKED",
        },
        {
            "role": "host_verifier",
            "owner": "Trusted Host Deterministic Gates",
            "invocation": "scripts/agent_harness/{core/agent_context.py,core/scope.py,verification/quality_gates.py,verification/pr_review.py}",
            "prerequisites": ["Python >= 3.10", "git", "clean git filter config"],
            "permissions": {"read": "candidate + external evidence dir", "write": "external evidence dir only", "network": "gh read-only in pr_review.py", "credentials": "gh user session only"},
            "isolation_mode": "host_deterministic_fail_closed",
            "status": "AVAILABLE",
        },
        {
            "role": "auditor",
            "owner": "Fresh Independent Auditor",
            "invocation": "invoke_subagent (Fresh-Independent-Auditor) or pr_review.py --auto-audit (adapters/antigravity.py)",
            "prerequisites": ["agy CLI for headless auto-audit or native invoke_subagent", "frozen diff + evidence inventory"],
            "permissions": {"read": "frozen snapshot/evidence only", "write": "NONE (read-only; evidence mutation fails closed)", "network": "none during review", "credentials": "none"},
            "isolation_mode": "read_only_context_separated_snapshot",
            "status": "AVAILABLE" if agy_path else "UNAVAILABLE_HEADLESS_FAIL_CLOSED",
        },
        {
            "role": "build_boundary",
            "owner": "Host Firmware Build Sandbox",
            "invocation": "scripts/agent_harness/toolchains/resolver.py / core/runtime_boundary.py",
            "prerequisites": ["Docker engine", "espressif/idf:v6.1 image", "firmware managed_components cache"],
            "permissions": {"read": "worktree bind mount", "write": "worktree build dir + tmpfs /tmp", "network": "none (--network=none)", "credentials": "none (--cap-drop=ALL, --read-only)"},
            "isolation_mode": "docker_network_none_readonly_cap_drop",
            "status": "AVAILABLE" if (docker_ok and esp_idf_ok) else "UNAVAILABLE_BLOCKED",
        },
        {
            "role": "mcp_readonly_bridge",
            "owner": "Optional Read-Only MCP Host Bridge",
            "invocation": "scripts/agent_harness/adapters/mcp_server.py (opt-in via --install-mcp)",
            "prerequisites": ["mcp==2.3.0 in ~/.local/share/lora-harness/mcp-venv"],
            "permissions": {"read": "preflight/status/verify_candidate", "write": "NONE (read-only P1 bridge)", "network": "gh read-only in preflight", "credentials": "none"},
            "isolation_mode": "read_only_3_tools_no_write",
            "status": "AVAILABLE_OPTIONAL" if mcp_sdk_ok else "OPTIONAL_NOT_CONFIGURED",
        },
        {
            "role": "codegraph",
            "owner": "Mandatory Graph-First Discovery (@colbymchenry/codegraph)",
            "invocation": "codegraph CLI (status/query/callers/callees/impact) for Codex & AGY",
            "prerequisites": ["codegraph >=1.6.2,<2.0.0 on PATH", "valid .codegraph/ index for repo root"],
            "permissions": {"read": "indexed repo graph (.codegraph/codegraph.db)", "write": "NONE in doctor (bootstrap init/sync requires explicit INDEX consent)", "network": "none", "credentials": "none"},
            "isolation_mode": "offline_local_sqlite_graph_not_whole_repo_llm_scan",
            "status": cg_status,
        },
    ]


def _check_codegraph(repo: Path, add) -> bool:
    """Verify mandatory offline CodeGraph CLI, index freshness/root, language coverage, and query capability."""
    cg_bin = shutil.which("codegraph")
    cg_off_path = None if cg_bin else _find_off_path_binary(Path.home() / ".local" / "bin" / "codegraph")
    if not cg_bin:
        if cg_off_path:
            add("codegraph_cli", False, True, "",
                f"CodeGraph CLI not on PATH (found off-PATH at {cg_off_path})",
                "Add ~/.local/bin to PATH so Codex, AGY, and doctor can invoke codegraph.")
        else:
            add("codegraph_cli", False, True, "",
                "CodeGraph CLI missing (BLOCKED_CODEGRAPH)",
                "Run 'bash scripts/setup_harness.sh --bootstrap' to install pinned CodeGraph 1.6.2 (no sudo).")
        for check_name, msg in (
            ("codegraph_index", "CodeGraph CLI unavailable; cannot verify repository index (BLOCKED_CODEGRAPH)"),
            ("codegraph_coverage", "CodeGraph CLI unavailable; cannot verify language coverage (BLOCKED_CODEGRAPH)"),
            ("codegraph_query", "CodeGraph CLI unavailable; cannot verify graph query capability (BLOCKED_CODEGRAPH)"),
        ):
            add(check_name, False, True, "", msg, "Install CodeGraph 1.6.2 via --bootstrap, then build index.")
        return False

    rc_ver, ver_out = probe_stdout([cg_bin, "--version"], timeout=10)
    cg_ver = parse_codegraph_semver(ver_out)
    if rc_ver != 0 or cg_ver is None:
        add("codegraph_cli", False, True, "",
            f"Unrecognized or broken CodeGraph executable at {cg_bin} (BLOCKED_CODEGRAPH)",
            "Ensure @colbymchenry/codegraph >= 1.6.2 is installed (do not use an unrelated package named codegraph).")
        for check_name, msg in (
            ("codegraph_index", "CodeGraph CLI unrecognized; cannot verify index (BLOCKED_CODEGRAPH)"),
            ("codegraph_coverage", "CodeGraph CLI unrecognized; cannot verify language coverage (BLOCKED_CODEGRAPH)"),
            ("codegraph_query", "CodeGraph CLI unrecognized; cannot verify graph query capability (BLOCKED_CODEGRAPH)"),
        ):
            add(check_name, False, True, "", msg, "Verify @colbymchenry/codegraph >= 1.6.2 on PATH.")
        return False

    if not is_compatible_codegraph_version(ver_out):
        add("codegraph_cli", False, True, "",
            f"Unsupported CodeGraph version {ver_out.strip()} at {cg_bin}; require >=1.6.2,<2.0.0 (BLOCKED_CODEGRAPH)",
            "Upgrade/replace existing CodeGraph with pinned v1.6.2 without silent overwrite.")
        for check_name, msg in (
            ("codegraph_index", "CodeGraph CLI version unsupported; cannot verify index (BLOCKED_CODEGRAPH)"),
            ("codegraph_coverage", "CodeGraph CLI version unsupported; cannot verify language coverage (BLOCKED_CODEGRAPH)"),
            ("codegraph_query", "CodeGraph CLI version unsupported; cannot verify graph query capability (BLOCKED_CODEGRAPH)"),
        ):
            add(check_name, False, True, "", msg, "Resolve CodeGraph version to >=1.6.2,<2.0.0.")
        return False

    expected_langs = detect_expected_codegraph_languages(repo)
    rc_st, status_out = probe_stdout([cg_bin, "status", str(repo), "--json"], timeout=15, max_output=65536)
    eval_res = (
        evaluate_codegraph_status(status_out, repo, expected_langs)
        if rc_st == 0
        else {"state": "INVALID_TOOL", "detail": "codegraph status --json failed"}
    )
    state = str(eval_res.get("state", "INVALID_TOOL"))
    detail = str(eval_res.get("detail", ""))
    if state in ("INVALID_TOOL", "INCOMPATIBLE_VERSION"):
        add("codegraph_cli", False, True, "",
            f"CodeGraph CLI incompatible ({detail}) (BLOCKED_CODEGRAPH)",
            "Ensure @colbymchenry/codegraph >= 1.6.2 is installed on PATH.")
        for check_name in ("codegraph_index", "codegraph_coverage", "codegraph_query"):
            add(check_name, False, True, "",
                f"Cannot run {check_name}: {detail} (BLOCKED_CODEGRAPH)",
                "Verify @colbymchenry/codegraph installation.")
        return False

    add("codegraph_cli", True, True,
        f"CodeGraph {ver_out.strip()} available ({cg_bin})", "", "")

    index_ok = state in ("READY", "COVERAGE_EMPTY", "UNSUPPORTED_COVERAGE")
    index_hints = {
        "INDEX_MISSING": f"Run 'codegraph init -y {repo}' (or rerun bootstrap and approve INDEX).",
        "WRONG_ROOT": f"Initialize a dedicated index for this worktree: codegraph init -y {repo}",
        "INDEX_STALE": f"Run 'codegraph sync {repo}' to update .codegraph/ without discarding repo changes.",
        "INDEX_INCOMPLETE": f"Run 'codegraph index {repo}' to rebuild .codegraph/ without discarding repo changes.",
    }
    add("codegraph_index", index_ok, True,
        f"CodeGraph index valid for {repo}",
        f"{detail} (BLOCKED_CODEGRAPH)",
        index_hints.get(state, "Inspect .codegraph/ index state."))

    if not index_ok:
        add("codegraph_coverage", False, True, "",
            f"Cannot verify language coverage until index is valid ({state}) (BLOCKED_CODEGRAPH)",
            index_hints.get(state, ""))
        add("codegraph_query", False, True, "",
            f"Cannot verify graph query capability until index is valid ({state}) (BLOCKED_CODEGRAPH)",
            index_hints.get(state, ""))
        return False

    coverage_ok = state == "READY"
    add("codegraph_coverage", coverage_ok, True,
        f"Language coverage verified ({', '.join(eval_res.get('languages', []))}); non-graph files (*.sh, *.md, *.sql) remain outside graph scope",
        f"{detail} (BLOCKED_CODEGRAPH)",
        f"Run 'codegraph index {repo}' and verify tracked code languages; shell/markdown/sql files are outside graph scope.")

    if not coverage_ok:
        add("codegraph_query", False, True, "",
            f"Cannot verify graph query capability until coverage is valid ({state}) (BLOCKED_CODEGRAPH)",
            f"Run 'codegraph index {repo}' to populate graph coverage.")
        return False

    rc_q, out_q = probe_stdout(
        [cg_bin, "query", "--path", str(repo), "--limit", "1", "--json", "main"],
        timeout=15, max_output=65536,
    )
    query_ok = False
    query_detail = ""
    if rc_q == 0:
        try:
            q_items = json.loads(out_q)
        except (ValueError, TypeError, RecursionError):
            q_items = None
        if isinstance(q_items, list) and q_items and isinstance(q_items[0], dict):
            node = q_items[0].get("node")
            sym = node.get("name") if isinstance(node, dict) else None
            file_path = node.get("filePath") if isinstance(node, dict) else None
            if isinstance(sym, str) and sym:
                callers_cmd = [cg_bin, "callers", "--path", str(repo)]
                if isinstance(file_path, str) and file_path:
                    callers_cmd.extend(["--file", file_path])
                callers_cmd.extend(["--limit", "1", "--json", sym])
                rc_c, out_c = probe_stdout(callers_cmd, timeout=15, max_output=65536)
                if rc_c == 0:
                    try:
                        c_data = json.loads(out_c)
                    except (ValueError, TypeError, RecursionError):
                        c_data = None
                    if isinstance(c_data, dict) and isinstance(c_data.get("callers"), list):
                        query_ok = True
                        query_detail = f"Graph query and caller traversal verified (symbol={sym})"
        elif isinstance(q_items, list):
            rc_f, out_f = probe_stdout(
                [cg_bin, "files", "--path", str(repo), "--max-depth", "1", "--json"],
                timeout=15, max_output=65536,
            )
            if rc_f == 0:
                try:
                    f_items = json.loads(out_f)
                except (ValueError, TypeError, RecursionError):
                    f_items = None
                if isinstance(f_items, list) and len(f_items) > 0:
                    query_ok = True
                    query_detail = "Graph index file query verified"
    add("codegraph_query", query_ok, True,
        query_detail,
        "CodeGraph read-only query/callers probe failed (BLOCKED_CODEGRAPH)",
        f"Verify .codegraph/ integrity with 'codegraph status {repo}' and 'codegraph index {repo}'.")
    return query_ok


def collect(repo: Path = ROOT, profile: str = "core",
            check_auth: bool = False) -> dict:
    profile = PROFILE_ALIASES.get(profile, profile)
    if profile not in PROFILES:
        raise ValueError("Unknown profile")
    raw_repo = repo
    repo = repo.resolve()
    checks: list[dict] = []

    def add(name: str, ok: bool, required: bool, success: str,
            failure: str, hint: str = "") -> None:
        checks.append(item(name, "PASS" if ok else ("FAIL" if required else "WARN"),
                           required, success if ok else failure, "" if ok else hint))

    add("python", sys.version_info >= MIN_PYTHON, True,
        "Python version supported", "Python 3.10 or newer required",
        "Install Python 3 with your OS package manager.")

    platform = detect_host_platform(OS_RELEASE_PATH, repo=repo)
    add("os_platform", bool(platform.get("compatible", False)), True,
        str(platform["detail"]), str(platform["detail"]),
        "Run on Linux x86_64/aarch64 (Ubuntu 24.04/26.04 manifest-supported or compatible Linux with required capabilities).")

    _check_filesystem_boundaries(raw_repo, repo, add)

    git = shutil.which("git")
    add("git", bool(git) and probe(["git", "--version"]), True,
        "Git executable available", "Git is unavailable",
        "Install git (Ubuntu: sudo apt-get install git).")

    is_repo = bool(git) and probe(
        ["git", "-C", str(repo), "rev-parse", "--show-toplevel"])
    add("repository", is_repo, True, "Git checkout detected",
        "Not inside a Git checkout", "Run from a cloned repository checkout.")

    if is_repo:
        try:
            dirty = subprocess.run(
                ["git", "-C", str(repo), "status", "--porcelain",
                 "--untracked-files=normal"],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, timeout=10, check=False,
            )
            clean = dirty.returncode == 0 and not dirty.stdout
        except (OSError, subprocess.TimeoutExpired):
            clean = False
        add("working_tree", clean, False,
            "No local changes detected", "Local changes exist or status unavailable",
            "Preserve changes; never reset/stash automatically.")

        # Detect unsafe clean/process Git filters (matches quality_gates.py policy).
        rc_flt, out_flt = probe_stdout(
            ["git", "-C", str(repo), "config", "--get-regexp", r"^filter\..*\.(clean|process)$"],
            timeout=10,
        )
        unsafe_filters = [
            line for line in out_flt.splitlines()
            if (m := _GIT_FILTER_RE.match(line.strip())) is not None and m.group(1) != "lfs"
        ]
        filter_ok = rc_flt in (0, 1) and not unsafe_filters
        add("git_clean_filters", filter_ok, True,
            "No unsafe Git clean/process filters configured",
            "Unsupported Git clean/process filter detected",
            "Remove non-LFS filter.*.clean/process before running Host gates.")

    agents_ok = _no_symlink_components(repo, "AGENTS.md") and os.access(repo / "AGENTS.md", os.R_OK)
    add("agents_context_integrity", agents_ok, True,
        "AGENTS.md is a regular non-symlinked readable file",
        "AGENTS.md missing, unreadable, or uses symlinked path",
        "Ensure AGENTS.md is a tracked regular readable file inside the checkout.")

    gh = shutil.which("gh")
    add("gh", bool(gh) and probe([gh, "--version"]), True,
        "GitHub CLI executable verified", "GitHub CLI missing or non-executable",
        "Install gh using your OS package manager.")
    configured = auth_configured()
    add("gh_auth_config", configured, True, "GitHub auth configuration detected; "
        "token validity NOT_VERIFIED", "GitHub auth not configured",
        "Run gh auth login as your normal WSL/Linux user (not root).")
    if check_auth:
        add("gh_auth_online", bool(gh) and probe(["gh", "auth", "status"], 15),
            True, "gh auth status succeeded", "gh auth status failed",
            "Check account/network; run gh auth login if needed.")
    else:
        checks.append(item("gh_auth_online", "SKIP", False,
                           "NOT_VERIFIED: use --check-auth to validate online"))

    for path in ("AGENTS.md",
                 "docs/agent_harness/workflows/harness-fast-lane.md",
                 "docs/agent_harness/workflows/harness-quality-gates.md",
                 ".agents/agents/harness-coordinator.md"):
        add("config:" + path, (repo / path).is_file(), True,
            "Repository configuration present", "Missing repository configuration",
            "Sync main and verify checkout; do not generate fake agent config.")

    codex, agy = shutil.which("codex"), shutil.which("agy")
    codex_off_path = None if codex else _find_off_path_binary(Path.home() / ".local" / "bin" / "codex")
    codex_ok = False
    if codex:
        codex_ok = probe([codex, "--version"])
        if codex_ok:
            add("codex_cli", True, False, "Codex CLI executable verified on PATH", "")
        else:
            add("codex_cli", False, False, "",
                f"Codex CLI at {codex} failed executable probe (--version)",
                "Verify Codex CLI binary compatibility and permissions.")
    elif codex_off_path:
        add("codex_cli", False, False, "",
            f"Codex CLI not on PATH (found off-PATH at {codex_off_path})",
            "Add ~/.local/bin to PATH if invoking Codex CLI.")
    else:
        add("codex_cli", False, False, "", "Codex CLI not found",
            "Install via the provider's official instructions if you choose Codex.")

    agy_off_path = None if agy else _find_off_path_binary(Path.home() / ".local" / "bin" / "agy")
    agy_ok = False
    if agy:
        agy_ok = probe([agy, "--version"])
        if agy_ok:
            add("agy_cli", True, False, "AGY CLI executable verified on PATH", "")
        else:
            add("agy_cli", False, False, "",
                f"AGY CLI at {agy} failed executable probe (--version)",
                "Verify AGY CLI binary compatibility and permissions.")
    elif agy_off_path:
        add("agy_cli", False, False, "",
            f"AGY CLI not on PATH (found off-PATH at {agy_off_path})",
            "Add ~/.local/bin to PATH if invoking AGY CLI.")
    else:
        add("agy_cli", False, False, "", "AGY CLI not found",
            "Run 'bash scripts/setup_harness.sh --bootstrap' or install via official instructions if you choose AGY.")
    ai_ok = codex_ok or agy_ok
    add("ai_provider", ai_ok, True,
        "At least one AI CLI executable verified on PATH",
        "Neither codex nor agy passed executable probe on PATH",
        "Install at least one working CLI (or add ~/.local/bin to PATH) and authenticate it manually.")

    env_ok, env_detail = _env_isolation_ok()
    add("env_isolation", env_ok, True, env_detail, env_detail,
        "Unset production DB / RF TX overrides before running Harness bootstrap or verification.")

    codegraph_ok = _check_codegraph(repo, add)

    needs_docker = profile in ("firmware", "backend", "all")
    docker = shutil.which("docker") if needs_docker else None
    daemon = False
    esp_idf_image_ok = False
    if needs_docker:
        if platform["supported"]:
            src_status, src_detail = validate_docker_sources_file(
                DOCKER_APT_SOURCES_DIR,
                expected_suite=str(platform["codename"]),
            )
            if src_status == "SKIP":
                checks.append(item("docker_apt_sources", "SKIP", False, src_detail))
            else:
                add("docker_apt_sources", src_status == "PASS", True,
                    src_detail, src_detail,
                    "Align /etc/apt/sources.list.d/docker.sources with host Ubuntu codename and remove legacy docker.list.")
        else:
            reason = (
                "compatibility mode (no approved OS APT manifest)"
                if platform.get("compatible")
                else "unsupported os_platform"
            )
            checks.append(item("docker_apt_sources", "SKIP", False,
                               f"Skipped Docker APT source suite check ({reason})"))
        add("docker_cli", bool(docker), True,
            "Docker CLI installed", "Docker CLI missing",
            "Install Docker Engine in WSL2/Linux; Docker Desktop is optional.")
        daemon = bool(docker) and probe(["docker", "info", "--format",
                                         "{{.ServerVersion}}"], 15)
        add("docker_daemon", daemon, True,
            "Docker daemon accessible without sudo",
            "Docker daemon/socket unavailable to current user",
            "Check systemd/service and socket privileges; do not chmod 666 docker.sock.")
        if profile in ("backend", "all"):
            add("docker_compose", bool(docker) and daemon and
                probe(["docker", "compose", "version"]), True,
                "Docker Compose plugin available", "Docker Compose plugin unavailable",
                "Install docker-compose-plugin from the supported repository.")
        else:
            checks.append(item("docker_compose", "SKIP", False, f"Not required in {profile} profile"))

        if profile in ("firmware", "all"):
            version_file = repo / "firmware" / "esp-idf-version.txt"
            try:
                pin = version_file.read_text(encoding="utf-8").strip()
            except OSError:
                pin = ""
            add("esp_idf_pin", pin == "v6.1", True, "Repository pins ESP-IDF v6.1",
                "ESP-IDF pin differs from expected v6.1 or is missing",
                "Do not upgrade SDK silently; inspect firmware/esp-idf-version.txt.")
            esp_idf_image_ok = bool(docker) and daemon and probe(
                ["docker", "image", "inspect", "espressif/idf:v6.1"], 15)
            add("esp_idf_image", esp_idf_image_ok, True,
                "ESP-IDF v6.1 image cached locally",
                "ESP-IDF v6.1 image missing or inaccessible",
                "After reviewing storage/network requirements: docker pull espressif/idf:v6.1")

            # Check firmware managed_components dependency cache against dependencies.lock.
            lock_targets = [
                t for t in FIRMWARE_TARGETS
                if (repo / "firmware" / t / "dependencies.lock").is_file()
            ]
            if lock_targets:
                missing_targets = []
                for target in lock_targets:
                    tdir = repo / "firmware" / target
                    managed = tdir / "managed_components"
                    lock_txt = (tdir / "dependencies.lock").read_text(encoding="utf-8", errors="ignore")
                    if not managed.is_dir() or not any(managed.iterdir()):
                        missing_targets.append(target)
                    elif "espressif/mqtt" in lock_txt and not (managed / "espressif__mqtt").is_dir():
                        missing_targets.append(f"{target}(espressif__mqtt)")
                add("firmware_deps_cache", not missing_targets, True,
                    "Firmware managed_components cache present for offline builds",
                    "Missing firmware managed_components cache: " + ", ".join(missing_targets),
                    "Hydrate dependencies with explicit authorization before running --network=none builds.")
            else:
                checks.append(item("firmware_deps_cache", "SKIP", False,
                                   "No firmware dependencies.lock found in checkout"))
        else:
            for name in ("esp_idf_pin", "esp_idf_image", "firmware_deps_cache"):
                checks.append(item(name, "SKIP", False, f"Not required in {profile} profile"))
    else:
        for name in ("docker_apt_sources", "docker_cli", "docker_daemon", "docker_compose",
                     "esp_idf_pin", "esp_idf_image", "firmware_deps_cache"):
            checks.append(item(name, "SKIP", False, f"Not required in {profile} profile"))

    # Local service image cache, not running services or database readiness.
    services = required_services(profile)
    pins = {}
    if services:
        try:
            pins = service_image_pins(repo, profile)
        except ValueError:
            pass
        add("compose_image_pins", bool(pins), True,
            "Required service image pins read from tracked deploy/compose.yaml",
            "Required Compose pins missing, unsupported or locally modified",
            "Inspect tracked deploy/compose.yaml; do not substitute latest.")
    else:
        checks.append(item("compose_image_pins", "SKIP", False,
                           f"Not required in {profile} profile"))
    for service, name in (("postgres", "postgres_image"), ("mqtt-dev", "mqtt_image"),
                          ("reverse-proxy", "nginx_image")):
        if service not in services:
            checks.append(item(name, "SKIP", False, f"Not required in {profile} profile"))
        elif service not in pins:
            add(name, False, True, "", "Cannot verify missing service image pin",
                "Resolve compose_image_pins before pulling images.")
        else:
            image = pins[service]
            cached = bool(docker) and daemon and probe(["docker", "image", "inspect", image], 15)
            add(name, cached, True, f"Service image cached ({image})",
                f"Service image missing or inaccessible ({image})",
                f"After reviewing network/storage requirements: docker pull {image}")

    # Backend (Go) pin & toolchain checks
    if profile in ("backend", "all"):
        go_ver_file = repo / ".go-version"
        go_mod_file = repo / "backend-go" / "go.mod"
        go_pin = ""
        try:
            go_pin = go_ver_file.read_text(encoding="utf-8").strip()
        except OSError:
            go_pin = ""
        go_mod_ver = ""
        try:
            m = _GOMOD_GO_RE.search(go_mod_file.read_text(encoding="utf-8"))
            go_mod_ver = m.group(1) if m else ""
        except OSError:
            go_mod_ver = ""
        go_pin_ok = bool(go_pin) and go_pin == go_mod_ver
        add("go_pin", go_pin_ok, True,
            f"Repository pins Go {go_pin} consistently (.go-version & go.mod)",
            f"Go version pin missing or mismatched (.go-version={go_pin!r}, go.mod={go_mod_ver!r})",
            "Align .go-version and backend-go/go.mod before building.")

        host_go_bin = shutil.which("go") or _find_off_path_binary(Path("/usr/local/go/bin/go"))
        host_go_ver = _parse_go_version_from_bin(host_go_bin) if host_go_bin else None
        host_go_exact = bool(go_pin) and host_go_ver == go_pin
        if host_go_ver is None:
            add("go_host_version", False, False, "",
                "Host go binary not found",
                f"Use pinned Docker golang:{go_pin or '1.27.3'}-alpine image.")
        elif not host_go_exact:
            add("go_host_version", False, False, "",
                f"Host Go version drift: {host_go_ver} != pinned {go_pin} ({host_go_bin})",
                f"Do not rely on drifted host Go; use Docker golang:{go_pin}-alpine.")
        else:
            add("go_host_version", True, False, f"Host Go matches pinned {go_pin}", "")

        go_image = f"golang:{go_pin}-alpine" if go_pin else "golang:1.27.3-alpine"
        go_docker_ok = bool(docker) and daemon and probe(
            ["docker", "image", "inspect", go_image], 15)
        add("go_docker_image", go_docker_ok, False,
            f"Pinned Go container image cached ({go_image})",
            f"Pinned Go container image missing ({go_image})",
            f"After reviewing network/storage requirements: docker pull {go_image}")

        add("go_toolchain", go_pin_ok and (host_go_exact or go_docker_ok), True,
            f"Pinned Go {go_pin} toolchain available",
            f"No matching pinned Go {go_pin or '?'} toolchain (host drift/absent and {go_image} missing)",
            f"Ensure {go_image} is cached or install exact Go {go_pin}.")
    else:
        for name in ("go_pin", "go_host_version", "go_docker_image", "go_toolchain"):
            checks.append(item(name, "SKIP", False, f"Not required in {profile} profile"))

    # Web (Next.js) dependency cache checks
    if profile in ("backend", "all"):
        web_dir = repo / "clients" / "web-dashboard"
        pkg_ok = (web_dir / "package.json").is_file() and (web_dir / "package-lock.json").is_file()
        add("web_lockfile", pkg_ok, True,
            "Web package.json and package-lock.json present",
            "Missing clients/web-dashboard package.json or package-lock.json",
            "Verify checkout integrity for clients/web-dashboard.")
        node_bin = shutil.which("node")
        npm_bin = shutil.which("npm")
        node_off_path = None if node_bin else _find_off_path_binary(Path.home() / ".local" / "bin" / "node")
        if node_bin and npm_bin:
            rc_node, node_out = probe_stdout([node_bin, "--version"], timeout=10)
            node_ver_match = re.match(r"^v(\d+)\.", node_out.strip()) if rc_node == 0 else None
            if node_ver_match and int(node_ver_match.group(1)) < 22:
                add("node_cli", False, True, "",
                    f"Node.js {node_out.strip()} is older than required v22+",
                    "Install Node.js 22+ before running web checks.")
            elif not probe([npm_bin, "--version"]):
                add("node_cli", False, True, "",
                    f"npm at {npm_bin} failed executable probe (--version)",
                    "Ensure working Node.js 22+ and npm are available on PATH.")
            else:
                detail = (
                    f"Node.js ({node_out.strip()}) and npm executable verified"
                    if node_ver_match else "Node.js and npm executable verified"
                )
                add("node_cli", True, True, detail, "", "")
        elif node_off_path:
            add("node_cli", False, True, "",
                f"Node.js not on PATH (found off-PATH at {node_off_path})",
                "Add ~/.local/bin to PATH before running web checks.")
        else:
            add("node_cli", False, True, "",
                "Node.js or npm missing on PATH",
                "Run 'bash scripts/setup_harness.sh --bootstrap' or install pinned Node.js 22+ runtime before running web checks.")
        node_mods = web_dir / "node_modules"
        web_deps_ok = node_mods.is_dir() and any(node_mods.iterdir())
        add("web_deps_cache", web_deps_ok, True,
            "Web node_modules dependency cache present",
            "Missing clients/web-dashboard/node_modules dependency cache",
            "Run 'npm ci --prefix clients/web-dashboard' only when dependency installation is authorized.")
    else:
        for name in ("web_lockfile", "node_cli", "web_deps_cache"):
            checks.append(item(name, "SKIP", False, f"Not required in {profile} profile"))

    mcp_py = Path.home() / ".local/share/lora-harness/mcp-venv/bin/python"
    mcp_sdk_ok = _find_off_path_binary(mcp_py) is not None
    capabilities = build_role_capabilities(
        ai_ok=ai_ok,
        codex_path=codex if codex_ok else None,
        agy_path=agy if agy_ok else None,
        docker_ok=bool(docker) and daemon,
        esp_idf_ok=esp_idf_image_ok,
        mcp_sdk_ok=mcp_sdk_ok,
        codegraph_ok=codegraph_ok,
    )

    failures = [v["check"] for v in checks if v["required"] and v["status"] != "PASS"]
    support_status = classify_platform_support(platform, failures)
    return {"schema_version": 1, "profile": profile, "repo": str(repo),
            "platform": platform,
            "platform_support_status": support_status,
            "ready": not failures, "failed_required_checks": failures,
            "checks": checks, "capabilities": capabilities,
            "limitations": [
                "This preflight does not establish Build, HIL, RF, TLS or security PASS.",
                "Service image cache checks do not establish database/broker startup, migrations or service health.",
                "Offline auth configuration is not proof of a valid GitHub session.",
                "Full Access / Turbo CLI mode is NOT an OS/filesystem/network sandbox.",
                "Bootstrap and diagnostics never install packages, deploy, flash, or transmit RF by default.",
            ]}


def quality_gate_status(rc: int | None, output: str) -> str:
    """Require a valid baseline report; an arbitrary exit 1 is not a gate verdict."""
    try:
        report = json.loads(output)
        if not isinstance(report, dict):
            return "TASK_QUALITY_NOT_VERIFIED"
        source = report.get("source_sha", "")
        if (not isinstance(source, str) or not re.fullmatch(r"[0-9a-f]{40}", source)
                or report.get("base_sha") != source
                or report.get("ready_to_merge") is not False
                or not isinstance(report.get("results"), list)):
            return "TASK_QUALITY_NOT_VERIFIED"
        if rc == 0 and report.get("auto_check") == "AUTO_CHECK_PASS":
            return "TASK_QUALITY_PASS"
        if rc == 1 and report.get("auto_check") == "BLOCKED":
            return "TASK_QUALITY_BLOCKED"
    except (ValueError, TypeError, RecursionError):
        pass
    return "TASK_QUALITY_NOT_VERIFIED"


def run_smoke_checks(repo: Path, profile: str) -> dict:
    """Execute read-only, non-destructive baseline smoke checks (no auto-install/network)."""
    repo = repo.resolve()
    smoke_commands: list[tuple[str, list[str]]] = [
        ("g0_agent_context", [sys.executable, str(ROOT / "scripts/agent_harness/core/agent_context.py"), "--repo", str(repo)]),
        ("verify_structure", [sys.executable, str(repo / "scripts/verify_structure.py")]),
        ("quality_gates_head", [sys.executable, str(ROOT / "scripts/agent_harness/verification/quality_gates.py"), "--repo", str(repo), "--base", "HEAD"]),
    ]
    if profile in ("firmware", "all"):
        smoke_commands.append((
            "toolchain_check",
            [sys.executable, str(ROOT / "scripts/agent_harness/toolchains/check.py"),
             "--version", "6.1", "--repo", str(repo), "--check-deps"],
        ))
    results: list[dict] = []
    all_ok = True
    for name, cmd in smoke_commands:
        if name == "quality_gates_head":
            rc, out = probe_stdout(cmd, timeout=60, max_output=2_097_152)
        else:
            rc, out = probe_stdout(cmd, timeout=60)
        passed = rc == 0
        if not passed:
            all_ok = False
        results.append({
            "smoke": name,
            "status": "PASS" if passed else "FAIL",
            "exit_code": rc,
            "command": [Path(cmd[0]).name, *[Path(c).name if i == 1 else c for i, c in enumerate(cmd[1:], start=1)]],
            "summary": out.strip()[:240],
        })
        if name == "quality_gates_head":
            results[-1]["quality_status"] = quality_gate_status(rc, out)
    return {"executed": True, "passed": all_ok, "checks": results}


def classify_readiness(report: dict, smoke: dict | None = None) -> dict:
    """Separate onboarding readiness from current-worktree quality acceptance.

    Preserve the legacy strict ready/failed_required_checks contract. Only an
    explicit onboarding invocation may use onboarding_ready as its exit status.
    A broken or missing quality runner is not a successful onboarding check.
    """
    initial_ready = bool(report["ready"])
    environment_failures = list(report["failed_required_checks"])
    task_quality_status = "NOT_RUN"
    if smoke is not None:
        checks = smoke["checks"]
        quality = [s for s in checks if s["smoke"] == "quality_gates_head"]
        required_smoke = {"g0_agent_context", "verify_structure"}
        if report.get("profile") in ("firmware", "all"):
            required_smoke.add("toolchain_check")
        for name in sorted(required_smoke):
            matching = [s for s in checks if s["smoke"] == name]
            if len(matching) != 1:
                environment_failures.append(f"smoke:{name}:missing_or_duplicate")
        for s in checks:
            if s["status"] != "PASS":
                name = f"smoke:{s['smoke']}"
                report["failed_required_checks"].append(name)
                if s["smoke"] != "quality_gates_head":
                    environment_failures.append(name)
        if len(quality) == 1:
            gate = quality[0]
            verdict = gate.get("quality_status")
            if gate["status"] == "PASS" and gate["exit_code"] == 0 and verdict == "TASK_QUALITY_PASS":
                task_quality_status = verdict
            elif gate["status"] == "FAIL" and gate["exit_code"] == 1 and verdict == "TASK_QUALITY_BLOCKED":
                task_quality_status = verdict
            else:
                task_quality_status = "TASK_QUALITY_NOT_VERIFIED"
        else:
            task_quality_status = "TASK_QUALITY_NOT_VERIFIED"
        if not smoke["passed"]:
            report["ready"] = False

    environment_ready = initial_ready and not environment_failures
    report["environment_ready"] = environment_ready
    report["environment_failed_checks"] = environment_failures
    report["task_quality_status"] = task_quality_status
    report["onboarding_ready"] = environment_ready and task_quality_status in (
        "TASK_QUALITY_PASS", "TASK_QUALITY_BLOCKED"
    )
    if "platform" in report:
        report["platform_support_status"] = classify_platform_support(report["platform"], environment_failures)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=(*PROFILES, *PROFILE_ALIASES), default="core",
                        help="backend includes Web Dashboard and infrastructure; web and infra are legacy aliases")
    parser.add_argument("--repo", type=Path, default=ROOT,
                        help="Target repository checkout path (defaults to trusted root)")
    parser.add_argument("--json", action="store_true", help="Machine-readable output")
    parser.add_argument("--check-auth", action="store_true",
                        help="Opt-in gh auth status; may access GitHub")
    parser.add_argument("--smoke", action="store_true",
                        help="Run read-only baseline smoke checks without modifying files")
    parser.add_argument("--onboarding", action="store_true",
                        help="Run smoke checks; report environment readiness separately from current-worktree gates")
    args = parser.parse_args(argv)
    if args.smoke and args.onboarding:
        parser.error("--smoke and --onboarding are separate modes")
    profile = PROFILE_ALIASES.get(args.profile, args.profile)
    report = collect(repo=args.repo, profile=profile, check_auth=args.check_auth)
    smoke = None
    if args.smoke or args.onboarding:
        smoke = run_smoke_checks(repo=args.repo, profile=profile)
        report["smoke"] = smoke
    classify_readiness(report, smoke)
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        plat = report.get("platform", {})
        status = report.get("platform_support_status", "UNSUPPORTED")
        print(
            f"LoRa Harness doctor | profile={profile} | repo={report['repo']} "
            f"| platform_support={status} (wsl2={bool(plat.get('wsl2', False))})"
        )
        for result in report["checks"]:
            print(f"[{result['status']}] {result['check']}: {result['detail']}")
            if result["status"] in ("FAIL", "WARN") and result["hint"]:
                print(f"  Remedy: {result['hint']}")
        if "smoke" in report:
            for s in report["smoke"]["checks"]:
                print(f"[{s['status']}] smoke:{s['smoke']} (exit={s['exit_code']})")
        if args.smoke or args.onboarding:
            print("ENVIRONMENT_READY" if report["environment_ready"] else "ENVIRONMENT_NOT_READY")
            print(report["task_quality_status"])
            if report["task_quality_status"] == "TASK_QUALITY_BLOCKED":
                print("Current-worktree gates remain BLOCKED; do not treat onboarding as task acceptance.")
            elif report["task_quality_status"] == "TASK_QUALITY_NOT_VERIFIED":
                print("Quality gate runner result unavailable or invalid; onboarding cannot complete.")
        if args.onboarding:
            print("ONBOARDING_READY" if report["onboarding_ready"] else "ONBOARDING_NOT_READY")
        else:
            print("READY" if report["ready"] else "NOT_READY")
        print("Build/HIL/RF/security are NOT_VERIFIED by this doctor.")
    return 0 if (report["onboarding_ready"] if args.onboarding else report["ready"]) else 1


if __name__ == "__main__":
    sys.exit(main())
