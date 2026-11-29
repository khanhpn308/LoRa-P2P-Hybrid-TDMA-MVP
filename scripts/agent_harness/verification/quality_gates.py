"""Read-only, offline Native Fast Lane checks. Never executes receipt commands."""
from __future__ import annotations

import argparse
import ast
import hashlib
import ipaddress
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

try:
    from ..core.scope import violations
    from . import standards_policy
except ImportError:
    from core.scope import violations
    from verification import standards_policy

# Control paths take precedence over the ordinary Markdown fast path.
# Retired legacy Harness paths remain protected so duplicate reintroduction cannot bypass gates.
POLICY_FILES = {
    ".github/copilot-instructions.md",
    "docs/quality_score.md",
    "docs/development/coding-standards.md",
    "docs/development/firmware/c_coding_standard_v2.md",
    "docs/development/backend-go/go_backend_engineering_standard_v2.md",
    "docs/development/harness-fast-lane.md",
    "docs/development/harness-quality-gates.md",
    "docs/development/ai_task_start_protocol.md",
    "docs/development/agent-harness-firmware.md",
    "docs/development/agy-supervised-pilot.md",
    "docs/development/c-clean-code-refactoring-standard.md",
    "docs/development/ccars-graph-first-adoption.md",
}
POLICY_PREFIXES = (".agents/", ".agent-harness/", ".codex/",
                   ".github/instructions/", "scripts/agent_harness/",
                   "docs/agent_harness/", "docs/harness/", "docs/standards/",
                   "docs/references/harness-engineering/")

REGISTRY = {
    "SECRET-SCAN": ("P0", "all"),
    "DIFF-CHECK": ("P1", "all"),
    "FIRMWARE-CHECK": ("P1", "firmware"),
    "BACKEND-CHECK": ("P1", "backend"),
    "TOOLING-CHECK": ("P1", "tooling"),
    "INFRA-CHECK": ("P1", "infra"),
    "SEC-KEY-MOUNT": ("P0", "mqtt"),
    "MQTT-ACL-PERM": ("P1", "mqtt"),
    "NET-LOOPBACK": ("P0", "infra"),
    "TLS-AUTH/ACL-NEGATIVE": ("P0", "mqtt"),
    "SECURITY-CHECK": ("P1", "security"),
    "STANDARDS-CHECK": ("P1", "standards"),
}
MAX_BYTES = 8_000_000
MAX_TOTAL = 64_000_000
PRIVATE_KEY = re.compile(rb"(?m)^[ \t]*-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----")
_KEY_NAMES = rb"(?:POSTGRES_PASSWORD|MQTT_PASSWORD|password|api_key|access_token)"
PASSWORD = re.compile(
    rb"(?im)^[ \t]*(?:\"" + _KEY_NAMES + rb"\"|'" + _KEY_NAMES + rb"'|" + _KEY_NAMES
    + rb")[ \t]*([:=])[ \t]*(?:\"([^\"\r\n]*)\"|'([^'\r\n]*)'|([^\"'\s#][^\s#]*))"
)
TOKEN = re.compile(rb"(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}")
_EXPR_CODE_SUFFIXES = frozenset((".go", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"))
_TS_TYPE_SUFFIXES = frozenset((".ts", ".tsx"))
_CODE_EXPR_RE = re.compile(rb"^[A-Za-z_][A-Za-z0-9_.]*(?:\([^()]*\))?[,;]$")
_PY_CALL_RE = re.compile(rb"^[A-Za-z_][A-Za-z0-9_.]*\(")
_TS_TYPE_RE = re.compile(rb"^(?:string|number|boolean|unknown|any|void|never);?$")
ACL_ERROR = re.compile(
    r"(?im)^.*(?:warning:.*(?:acl|owner|permission|group|root)|chown:|read-only file system|permission denied|"
    r"unable to open (?:acl|config)|error opening acl|acl.*(?:world.readable|invalid|incorrect|not owned|not.*(?:owner|group))|"
    r"address already in use|error:.*(?:start|config|acl)).*$")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def git_command(repo, *args):
    command = ["git", "--no-optional-locks", "-c", "core.fsmonitor=false",
               "-c", "filter.lfs.clean=", "-c", "filter.lfs.process=", "-c", "filter.lfs.smudge=",
               "-C", str(repo)]
    if args and args[0] == "diff":
        standards_policy.check_git_filters(repo, exc_class=ValueError,
                                          err_msg="Configured Git conversion filters require trusted disposable checkout")
    return [*command, *args]


def git(repo, *args):
    return subprocess.run(
        git_command(repo, *args), check=True,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30).stdout


def safe_read(root, name):
    """Only bounded regular files inside the selected root, without symlinks."""
    if (not isinstance(name, str) or forbidden(name)
            or violations(root, (name,), (name,))):
        raise ValueError("Unsafe file path")
    parts = PurePosixPath(name).parts
    if not parts:
        raise ValueError("Missing file path")
    directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    finally:
        os.close(directory)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
            raise ValueError("Nonregular or oversized file")
        data = stream.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError("Oversized file")
        return data


def forbidden(name):
    p = PurePosixPath(name)
    return (p.name.startswith(".env") and p.name != ".env.example") or (
        p.suffix.lower() in {".key", ".p12", ".pfx", ".jks", ".keystore"}
        or "secrets" in p.parts or p.name == "mosquitto.passwd")


def _is_verified_code_exemption(sep, value, path):
    if not path:
        return False
    suffix = PurePosixPath(path).suffix.lower()
    if suffix == ".py":
        return bool(_PY_CALL_RE.match(value))
    if sep == b":" and suffix in _EXPR_CODE_SUFFIXES:
        if _CODE_EXPR_RE.match(value):
            return True
        if suffix in _TS_TYPE_SUFFIXES and _TS_TYPE_RE.match(value.lower()):
            return True
    return False


def secret_line(data, path=None):
    """Return 1-based line of a private-key, token, or literal credential match, else None.

    Signature/placeholder scan only; accepts empty/whitespace values and $, REPLACE_, or <
    placeholder prefixes across all inputs. Limits unquoted code expression, TypeScript type,
    and Python call exemptions strictly to verified source-code file suffixes (never config
    files or untrusted receipt content).
    """
    match = PRIVATE_KEY.search(data) or TOKEN.search(data)
    if match:
        return data[:match.start()].count(b"\n") + 1
    for match in PASSWORD.finditer(data):
        sep = match[1]
        if match[2] is not None or match[3] is not None:
            raw_val = match[2] if match[2] is not None else match[3]
            value = raw_val.strip(b" \t")
            if value and not value.startswith((b"$", b"REPLACE_", b"<")):
                return data[:match.start()].count(b"\n") + 1
            continue
        value = match[4].strip(b" \t")
        if not value or value.startswith((b"$", b"REPLACE_", b"<")):
            continue
        if _is_verified_code_exemption(sep, value, path):
            continue
        return data[:match.start()].count(b"\n") + 1
    return None


# Exact-path allowlist for standalone tooling/security tests under tests/integration/.
# Wildcard directory exemptions and filename-keyword rules are forbidden; any new path or
# infra/MQTT dependency falls back fail-closed to full infra+mqtt routing.
STANDALONE_TOOLING_INTEGRATION_TESTS = frozenset({
    "tests/integration/test_verify_no_secrets.py",
})
_STANDALONE_TEST_ALLOWED_IMPORTS = frozenset({
    "os", "re", "subprocess", "sys", "tempfile", "unittest", "pathlib", "verify_no_secrets",
})
_STANDALONE_TEST_ALLOWED_SUBPROCESS_IMPORTS = frozenset({
    "run", "PIPE", "SubprocessError", "CalledProcessError", "TimeoutExpired",
})
_STANDALONE_TEST_FORBIDDEN_NAMES = frozenset({
    "__import__", "eval", "exec", "compile", "getattr", "globals", "locals", "vars", "importlib",
})
_STANDALONE_TEST_FORBIDDEN_ATTRS = frozenset({
    "Popen", "call", "check_call", "check_output", "getoutput", "getstatusoutput",
    "system", "popen", "import_module", "which", "modules",
    "execl", "execle", "execlp", "execlpe", "execv", "execve", "execvp", "execvpe",
    "spawnl", "spawnle", "spawnlp", "spawnlpe", "spawnv", "spawnve", "spawnvp", "spawnvpe",
})
_STANDALONE_TEST_INFRA_TERMS_RE = re.compile(
    r"\b(?:docker|deploy|postgres|postgresql|psql|psycopg|psycopg2|paho|mosquitto(?!\.passwd\b)|"
    r"eclipse-mosquitto|postgres:16|test_local_infra|test_infra_security|mqtt_session_key|"
    r"suback|puback|acl|broker|tls|ssl)\b"
)
_STANDALONE_TEST_INFRA_SUBSTRINGS = (
    "contracts/mqtt",
    "deploy/",
    "backend-go/migrations",
    "tests/integration/secrets",
    ":1883",
    ":5432",
    ":8883",
)


def _is_sys_executable(node, sys_aliases, executable_aliases):
    if isinstance(node, ast.Name):
        return node.id in executable_aliases
    return (isinstance(node, ast.Attribute)
            and isinstance(node.value, ast.Name)
            and node.value.id in sys_aliases
            and node.attr == "executable")


def _is_scanner_path_expr(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value.replace("\\", "/").endswith("scripts/verify_no_secrets.py")
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
        return _is_scanner_path_expr(node.right)
    return False


def _is_scanner_arg(node, scanner_names):
    if isinstance(node, ast.Name):
        return node.id in scanner_names
    if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
            and node.func.id == "str" and len(node.args) == 1 and not node.keywords):
        inner = node.args[0]
        return isinstance(inner, ast.Name) and inner.id in scanner_names
    return _is_scanner_path_expr(node)


def _is_allowed_subprocess_run(call, sys_aliases, executable_aliases, scanner_names):
    for kw in call.keywords:
        if kw.arg == "shell":
            if not (isinstance(kw.value, ast.Constant) and kw.value.value is False):
                return False
        elif kw.arg is None:
            return False
    cmd_node = call.args[0] if call.args else None
    if cmd_node is None:
        for kw in call.keywords:
            if kw.arg == "args":
                cmd_node = kw.value
                break
    if not isinstance(cmd_node, (ast.List, ast.Tuple)) or not cmd_node.elts:
        return False
    first = cmd_node.elts[0]
    if isinstance(first, ast.Constant) and first.value == "git":
        return True
    if _is_sys_executable(first, sys_aliases, executable_aliases) and len(cmd_node.elts) >= 2:
        if not _is_scanner_arg(cmd_node.elts[1], scanner_names):
            return False
        for extra in cmd_node.elts[2:]:
            if isinstance(extra, ast.Starred):
                return False
            if isinstance(extra, ast.Constant) and isinstance(extra.value, str):
                if extra.value.startswith(("-c", "-m")):
                    return False
        return True
    return False


def _verify_standalone_tooling_test_source(data):
    """Fail-closed AST/content check verifying no infra/MQTT dependencies were introduced."""
    try:
        tree = ast.parse(data.decode("utf-8"))
    except (UnicodeDecodeError, SyntaxError, ValueError):
        return False

    has_unittest = False
    sys_aliases = set()
    executable_aliases = set()
    subprocess_aliases = set()
    run_aliases = set()
    scanner_names = {"SCANNER"}

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".", 1)[0]
                if top not in _STANDALONE_TEST_ALLOWED_IMPORTS:
                    return False
                if alias.name not in _STANDALONE_TEST_ALLOWED_IMPORTS and alias.name not in ("unittest.mock", "os.path"):
                    return False
                bound = alias.asname or top
                if top == "unittest":
                    has_unittest = True
                elif alias.name == "sys":
                    sys_aliases.add(bound)
                elif alias.name == "subprocess":
                    subprocess_aliases.add(bound)
        elif isinstance(node, ast.ImportFrom):
            if node.level != 0 or not node.module:
                return False
            top = node.module.split(".", 1)[0]
            if top not in _STANDALONE_TEST_ALLOWED_IMPORTS:
                return False
            if node.module not in _STANDALONE_TEST_ALLOWED_IMPORTS and node.module != "unittest.mock":
                return False
            if top == "unittest":
                has_unittest = True
            for alias in node.names:
                if alias.name == "*":
                    return False
                bound = alias.asname or alias.name
                if node.module == "subprocess":
                    if alias.name not in _STANDALONE_TEST_ALLOWED_SUBPROCESS_IMPORTS:
                        return False
                    if alias.name == "run":
                        run_aliases.add(bound)
                elif node.module == "os":
                    if alias.name in _STANDALONE_TEST_FORBIDDEN_ATTRS or alias.name.startswith(("exec", "spawn")):
                        return False
                elif node.module == "sys" and alias.name == "executable":
                    executable_aliases.add(bound)
        elif isinstance(node, ast.Name):
            if node.id in _STANDALONE_TEST_FORBIDDEN_NAMES:
                return False
        elif isinstance(node, ast.Attribute):
            if node.attr in _STANDALONE_TEST_FORBIDDEN_ATTRS:
                return False
            if (isinstance(node.value, ast.Name) and node.value.id in subprocess_aliases
                    and node.attr not in _STANDALONE_TEST_ALLOWED_SUBPROCESS_IMPORTS):
                return False
        elif isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in scanner_names:
                    if not _is_scanner_path_expr(node.value):
                        return False
        elif isinstance(node, ast.AnnAssign):
            if isinstance(node.target, ast.Name) and node.target.id in scanner_names:
                if node.value is None or not _is_scanner_path_expr(node.value):
                    return False
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            low = node.value.lower()
            if any(sub in low for sub in _STANDALONE_TEST_INFRA_SUBSTRINGS):
                return False
            if _STANDALONE_TEST_INFRA_TERMS_RE.search(low):
                return False

    if not has_unittest:
        return False

    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        is_sp_run = (
            (isinstance(node.func, ast.Name) and node.func.id in run_aliases)
            or (isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id in subprocess_aliases
                and node.func.attr == "run")
        )
        if is_sp_run and not _is_allowed_subprocess_run(node, sys_aliases, executable_aliases, scanner_names):
            return False
    return True


def is_standalone_tooling_integration_test(name, repo=None):
    """Return True iff exact-path standalone tooling test is verified free of infra/MQTT deps."""
    if not isinstance(name, str) or name.lower() not in STANDALONE_TOOLING_INTEGRATION_TESTS:
        return False
    if repo is None:
        return True
    try:
        data = safe_read(Path(repo), name)
    except (OSError, ValueError):
        return False
    return _verify_standalone_tooling_test_source(data)


def route(paths, repo=None):
    risks = {"all"}
    for name in paths:
        low = name.lower()
        if (PurePosixPath(low).name == "agents.md" or low in POLICY_FILES
                or low.startswith(POLICY_PREFIXES)):
            risks.update(("tooling", "security"))
            continue
        if low.startswith(("contracts/", "docs/adr/")):
            risks.add("security")
        elif low.endswith(".md"):
            continue
        if low.startswith("tests/agent_harness/"):
            risks.update(("tooling", "security"))
            continue
        if is_standalone_tooling_integration_test(name, repo=repo):
            risks.update(("tooling", "security"))
            continue
        if low in STANDALONE_TOOLING_INTEGRATION_TESTS:
            risks.update(("tooling", "security"))
        if low.startswith(("scripts/", ".github/workflows/")):
            risks.add("tooling")
        if low.startswith("firmware/"):
            risks.add("firmware")
        if low.startswith("backend-go/"):
            risks.add("backend")
        if low.startswith(("deploy/", "tests/integration/", ".env")) or "compose" in low:
            risks.update(("infra", "mqtt"))
        if any(word in low for word in ("mqtt", "mosquitto", "tls", "acl")):
            risks.update(("infra", "mqtt"))
        if low.startswith(".github/workflows/"):
            risks.add("security")
        if forbidden(name) or any(word in low for word in (
                "secret", "credential", "security", "quality_gates", "auth", "crypto")):
            risks.add("security")
    return risks


def inventory(repo, base):
    """Bind receipts to HEAD, base, index and all tracked/nonignored source bytes."""
    head = git(repo, "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    base = git(repo, "rev-parse", "--verify", base + "^{commit}").decode().strip()
    staged = git(repo, "ls-files", "--stage", "-z")
    flags = git(repo, "ls-files", "-v", "-z").decode().split("\0")
    if any(entry and (entry[0].islower() or entry[0] == "S") for entry in flags):
        raise ValueError("Hidden index flags can conceal changed-file routing")
    names = set(filter(None, git(repo, "ls-files", "-z").decode().split("\0")))
    extra = set(filter(None, git(repo, "ls-files", "--others", "--exclude-standard", "-z").decode().split("\0")))
    paths = sorted(set(filter(None, git(repo, "diff", "--no-ext-diff", "--no-textconv",
                                       "--no-renames", "--name-only", "-z", base).decode().split("\0"))) | extra)
    hashes = {}
    findings = []
    total = 0
    for name in sorted(names | extra):
        if forbidden(name):
            # Known credential paths are rejected without opening their contents.
            findings.append((name, 1))
            hashes[name] = "FORBIDDEN"
            continue
        if not (repo / name).exists() and not (repo / name).is_symlink():
            hashes[name] = None
            continue
        data = safe_read(repo, name)
        total += len(data)
        if total > MAX_TOTAL:
            raise ValueError("Source exceeds scan budget")
        hashes[name] = digest(data)
        line = secret_line(data, path=name)
        if line:
            findings.append((name, line))
    # Inspect the index as well: a worktree edit must not hide a staged secret.
    for entry in filter(None, staged.decode().split("\0")):
        metadata, name = entry.split("\t", 1)
        mode, blob, stage = metadata.split()
        if stage != "0" or mode not in ("100644", "100755"):
            raise ValueError("Unmerged, symlink or submodule index entry")
        if forbidden(name):
            continue
        size = int(git(repo, "cat-file", "-s", blob))
        total += size
        if size > MAX_BYTES or total > MAX_TOTAL:
            raise ValueError("Index exceeds scan budget")
        line = secret_line(git(repo, "cat-file", "blob", blob), path=name)
        if line:
            findings.append((name, line))
    diff_bytes = git(repo, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", base)
    untracked_hashes = {name: hashes[name] for name in sorted(extra)}
    diff_sha256 = digest(
        diff_bytes + b"\n" + json.dumps(untracked_hashes, sort_keys=True).encode("utf-8")
    )
    payload = {"source_sha": head, "base_sha": base, "index_sha256": digest(staged),
               "files": hashes, "changed_paths": paths}
    return {"source_sha": head, "base_sha": base,
            "diff_sha256": diff_sha256,
            "candidate_sha256": digest(json.dumps(payload, sort_keys=True).encode()),
            "changed_paths": paths}, findings


def mounts_check(facts, log):
    if facts.get("runtime_inventory_complete") is not True:
        return "NOT_VERIFIED", "Runtime mount inventory is incomplete"
    clients = facts["clients"]
    if not {"anonymous", "gw-a", "gw-b", "backend"}.issubset({c["identity"] for c in clients}):
        return "NOT_VERIFIED", "Missing broker/client identity coverage"
    for client in [*clients, dict(facts["broker"], identity="server")]:
        identity = client["identity"]
        mounts = client["mounts"]
        if not mounts:
            return "NOT_VERIFIED", "Missing expanded mount sources"
        key_count = 0
        for mount in mounts:
            source, target = PurePosixPath(mount["source"]), PurePosixPath(mount["target"])
            if (not source.is_absolute() or not target.is_absolute()
                    or ".." in source.parts or ".." in target.parts):
                return "FAIL", "Unsafe mount source or target"
            if mount["read_only"] is not True:
                return "FAIL", "Credential mount is writable"
            if source.suffix == ".key" or target.suffix == ".key" or mount["kind"] == "private_key":
                key_count += 1
                expected = identity + ".key"
                if identity == "anonymous" or source.name != expected or target.name != expected:
                    return "FAIL", "Private key belongs to another identity"
                mode = int(mount["mode"], 8)
                if mode & 0o007 or mode & 0o137 or not mode & 0o400:
                    return "FAIL", "Private key permissions exceed owner/group read policy"
                if identity != "server" and mode != 0o600:
                    return "FAIL", "Client private key must be owner-only mode0600"
            elif mount["kind"] != "public_certificate" or source.suffix not in (".crt", ".pem"):
                return "NOT_VERIFIED", "Expand directory/unknown mounts into verified file inventory"
        if key_count != (0 if identity == "anonymous" else 1):
            return "FAIL", "Missing or duplicate identity key"
    return "PASS", "Runtime mount sources, identity isolation and permissions checked"


def acl_check(facts, log):
    if ACL_ERROR.search(log):
        return "FAIL", "Broker ownership/permissions/startup warning or error"
    if facts.get("runtime") is not True or facts.get("startup_logs_complete") is not True:
        return "NOT_VERIFIED", "Runtime broker stat and complete startup logs required"
    uid, gid = facts["broker_uid"], facts["broker_gid"]
    if (type(uid) is not int or type(gid) is not int or uid <= 0 or gid <= 0
            or facts["acl_uid"] != uid or facts["acl_gid"] != gid
            or facts["acl_mode"] != "0600" or facts["acl_readable"] is not True):
        return "FAIL", "ACL must be readable, owner/group matched to non-root broker, mode0600"
    return "PASS", "Runtime ACL ownership/readability and broker startup checked"


def network_check(facts, log):
    bindings = facts["bindings"]
    if not bindings:
        return "NOT_VERIFIED", "No published port inventory"
    for binding in bindings:
        if not ipaddress.ip_address(binding["host_ip"]).is_loopback:
            return "FAIL", "Published service binds a non-loopback address"
    if facts.get("runtime") is not True or facts.get("inventory_complete") is not True:
        return "NOT_VERIFIED", "Resolved runtime bindings and complete service inventory required"
    if not facts.get("network_context") or facts.get("representative") is not True:
        return "NOT_VERIFIED", "Network context does not represent the claimed deployment"
    address = ipaddress.ip_address(facts["non_loopback_address"])
    if address.is_loopback or address.is_unspecified or facts["control_reachable"] is not True:
        return "NOT_VERIFIED", "Non-loopback control path must succeed from the probe context"
    for binding in bindings:
        if binding["localhost_reachable"] is not True or binding["non_loopback_reachable"] is not False:
            return "FAIL", "Positive localhost or negative non-loopback probe failed"
    return "PASS", "Loopback bindings and controlled negative reachability checked"


def tls_check(facts, log):
    required = ("server_verified", "allowed_flow", "wrong_cert_rejected", "anonymous_rejected",
                "cross_gateway_publish_denied", "cross_gateway_subscribe_denied")
    if facts.get("runtime") is not True or any(key not in facts for key in required):
        return "NOT_VERIFIED", "Missing TLS/ACL runtime positive or negative evidence"
    if any(facts[key] is not True for key in required):
        return "FAIL", "TLS authentication or Gateway authorization regression"
    return "PASS", "Positive TLS flow and all required authentication/ACL denials checked"


VALIDATORS = {"SEC-KEY-MOUNT": mounts_check, "MQTT-ACL-PERM": acl_check,
              "NET-LOOPBACK": network_check, "TLS-AUTH/ACL-NEGATIVE": tls_check}


def receipt_check(rule, entry, evidence_root, source):
    """Verify Host-collected bytes, never trust a supplied PASS or execute a command."""
    if entry is None:
        return "NOT_RUN", "Required local receipt missing", {}
    metadata = {}
    try:
        if (entry["source_sha"] != source["source_sha"]
                or entry["candidate_sha256"] != source["candidate_sha256"]):
            return "NOT_VERIFIED", "Stale source/index/worktree receipt", {}
        obs_raw = entry.get("observations")
        if any(entry.get(k) for k in ("waived", "owner_waived", "commit_only", "skipped")) or (
            isinstance(obs_raw, dict)
            and any(obs_raw.get(k) for k in ("waived", "owner_waived", "commit_only", "skipped"))
        ):
            return "NOT_VERIFIED", "Waived, skipped, or commit-only receipt cannot pass Host gate", {}
        if (not isinstance(entry["command"], list) or not entry["command"]
                or not all(isinstance(arg, str) and arg for arg in entry["command"])
                or not isinstance(entry["tool_version"], str) or not entry["tool_version"].strip()
                or type(entry["exit_code"]) is not int
                or len(entry["tool_version"]) > 250
                or "\n" in entry["tool_version"]
                or secret_line(entry["tool_version"].encode())):
            raise ValueError("Invalid command, tool version or exit code")
        cmd_sha256 = digest(json.dumps(entry["command"]).encode())
        if entry.get("command_sha256") is not None and entry["command_sha256"] != cmd_sha256:
            return "NOT_VERIFIED", "Receipt command_sha256 mismatch", {}
        entry_diff_sha = entry.get("diff_sha256")
        if entry_diff_sha is None and isinstance(obs_raw, dict):
            entry_diff_sha = obs_raw.get("diff_sha256")
        if entry_diff_sha is not None and source.get("diff_sha256") and entry_diff_sha != source["diff_sha256"]:
            return "NOT_VERIFIED", "Stale diff_sha256 receipt", {}
        raw = safe_read(evidence_root, entry["receipt_path"])
        if digest(raw) != entry["receipt_sha256"]:
            return "NOT_VERIFIED", "Receipt hash mismatch", {}
        log = raw.decode("utf-8")
        if not log.strip() or secret_line(raw):
            return "NOT_VERIFIED", "Empty or credential-bearing receipt rejected", {}
        # Commands are hashed to avoid echoing passwords embedded in arguments.
        metadata = {"command": "sha256:" + cmd_sha256,
                    "command_sha256": cmd_sha256,
                    "exit_code": entry["exit_code"], "receipt_path": entry["receipt_path"],
                    "tool_version": entry["tool_version"], "receipt_sha256": digest(raw)}
        if entry_diff_sha is not None:
            metadata["diff_sha256"] = entry_diff_sha
        entry_status = str(entry.get("status", "") or "").upper()
        obs_status = str(obs_raw.get("status", "") or "").upper() if isinstance(obs_raw, dict) else ""
        if entry_status == "NOT_RUN" or obs_status == "NOT_RUN":
            return "NOT_RUN", "Mandatory check marked NOT_RUN", metadata
        if entry_status == "NOT_VERIFIED" or obs_status == "NOT_VERIFIED" or (
            isinstance(obs_raw, dict) and obs_raw.get("prerequisite_missing")
        ):
            prereq = obs_raw.get("prerequisite_missing") if isinstance(obs_raw, dict) else ""
            msg = f"Missing prerequisite: {prereq}" if prereq else "Mandatory check marked NOT_VERIFIED"
            return "NOT_VERIFIED", msg, metadata
        if entry["exit_code"] != 0:
            return "FAIL", "Host command exited unsuccessfully", metadata
        facts = entry["observations"]
        if not isinstance(facts, dict):
            raise ValueError("Invalid observations object")
        if rule in VALIDATORS:
            status, reason = VALIDATORS[rule](facts, log)
            return status, reason, metadata
        if facts.get("checks_complete") is not True:
            return "NOT_VERIFIED", "Required module/security checks are incomplete", metadata
        return "PASS", "Host receipt verified; review command and test coverage", metadata
    except (KeyError, TypeError, ValueError, AttributeError, OSError):
        return "NOT_VERIFIED", "Malformed, unavailable or unsafe evidence", metadata


def reject_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate evidence key")
        result[key] = value
    return result


def standards_check(repo, base, source, payload, evidence_root):
    """Recompute applicability and validate separate Host, Worker and Auditor bytes."""
    selected = None

    def incomplete(status, reason):
        rows = [{"rule_id": r["rule_id"], "rule_sha256": r["rule_sha256"], "status": status,
                 "source_sha": source["source_sha"], "failure_action": r["failure_action"],
                 "file:line": standards_policy.STANDARDS[r["component"]] + ":" + str(r["line"]),
                 "severity": "P1", "limitation": reason} for r in selected["rules"]] if selected else []
        return selected, rows, status, reason

    try:
        frozen = payload.get("selection") if isinstance(payload, dict) else None
        is_v2 = isinstance(frozen, dict) and (frozen.get("schema_version") == 2 or "partitions" in frozen)
        version_arg = 2 if is_v2 else None
        candidate_sha_arg = source.get("candidate_sha256") if is_v2 else None
        selected = standards_policy.select_rules(
            repo, frozen.get("allowed_paths", ()) if isinstance(frozen, dict) else (),
            requested_ids=frozen.get("requested_ids", ()) if isinstance(frozen, dict) else (),
            base=base, expected_source_sha=source["source_sha"],
            version=version_arg, candidate_sha256=candidate_sha_arg)
        if not selected["selected_ids"]:
            if frozen is not None and frozen != selected:
                raise ValueError("Stale standards selection")
            return selected, [], "NOT_RUN", "No C/Go implementation impact"
        if frozen is None:
            return incomplete("NOT_RUN", "Required scoped rules/injection receipts missing")
        if frozen != selected:
            raise ValueError("Missing, stale or altered applicable rules")
        standards_policy.verify_selection(repo, frozen)
        hashes = {r["rule_id"]: r["rule_sha256"] for r in selected["rules"]}
        reports = {}
        verdicts = []
        identities = set()
        paths = set()
        from adapters.antigravity import check_report
        for role in ("worker", "auditor"):
            entry = payload.get(role)
            status, _, _ = receipt_check("STANDARDS-CHECK", entry, evidence_root, source)
            if status != "PASS":
                raise ValueError("Missing valid independent injection/report receipt")
            raw = safe_read(evidence_root, entry["receipt_path"])
            record = json.loads(raw, object_pairs_hook=reject_duplicates)
            if (not isinstance(record["agent_id"], str) or not record["agent_id"].strip()
                    or record["agent_id"] in identities or entry["receipt_path"] in paths
                    or record["role"] != role
                    or record["selection_sha256"] != selected["selection_sha256"]
                    or record["selected_ids"] != selected["selected_ids"]
                    or record["rule_hashes"] != hashes):
                raise ValueError("Incomplete, shared or stale injection record")
            if not is_v2 and record.get("agent_input_sha256") != selected["agent_input_sha256"]:
                raise ValueError("Incomplete, shared or stale injection record")
            identities.add(record["agent_id"])
            paths.add(entry["receipt_path"])
            inventory = record["evidence_inventory"]
            if not isinstance(inventory, dict) or not inventory:
                raise ValueError("Actual Host check inventory required")
            for name, expected in inventory.items():
                if digest(safe_read(evidence_root, name)) != expected:
                    raise ValueError("Model evidence does not match Host bytes")
            if role == "worker":
                edit = json.loads(safe_read(evidence_root, record["edit_receipt_path"]),
                                  object_pairs_hook=reject_duplicates)
                if (edit["selected_ids"] != selected["selected_ids"]
                        or edit["rule_hashes"] != hashes):
                    raise ValueError("Applicable rules were not injected before Worker edit")
                if edit.get("source_sha") != source["source_sha"] and edit.get("base_sha") != base:
                    raise ValueError("Applicable rules were not injected before Worker edit")
                if is_v2:
                    if edit.get("selection_sha256") != selected["selection_sha256"]:
                        raise ValueError("Applicable rules were not injected before Worker edit")
                    injected_parts = edit.get("injected_partitions", [])
                    if not injected_parts or len(injected_parts) != len(selected["partitions"]):
                        raise ValueError("Partial pre-edit injection; all partitions required")
                    injected_ids = [rid for p in injected_parts for rid in p.get("rule_ids", [])]
                    if injected_ids != selected["selected_ids"]:
                        raise ValueError("Injected partitions do not cover complete mandatory union")
                    if not edit.get("prompt_sha256") or not edit.get("candidate_sha256"):
                        raise ValueError("Pre-edit prompt or snapshot hash missing")
                else:
                    if edit.get("agent_input_sha256") != selected["agent_input_sha256"]:
                        raise ValueError("Applicable rules were not injected before Worker edit")

            if is_v2 and "partition_reports" in record:
                part_reps = record["partition_reports"]
                if not isinstance(part_reps, list) or len(part_reps) != len(selected["partitions"]):
                    raise ValueError("Missing final Worker partition reports")
                role_results = {}
                part_statuses = []
                for idx, p in enumerate(selected["partitions"]):
                    pr = part_reps[idx]
                    if pr.get("partition_index") != p["partition_index"] or pr.get("partition_hash") != p["partition_hash"]:
                        raise ValueError("Partition report manifest mismatch")
                    rep = check_report(pr["report"], set(source["changed_paths"]),
                                       required_rules=p["rules"],
                                       selection_sha256=p["partition_hash"],
                                       evidence_inventory=inventory)
                    part_statuses.append(rep["status"])
                    for r in rep["rule_results"]:
                        role_results[r["rule_id"]] = r
                reports[role] = role_results
                verdicts.append("PASS" if all(s == "PASS" for s in part_statuses) else ("FAIL" if "FAIL" in part_statuses else "INCONCLUSIVE"))
            else:
                report = check_report(record["report"], set(source["changed_paths"]),
                                      required_rules=selected["rules"],
                                      selection_sha256=selected["selection_sha256"],
                                      evidence_inventory=inventory)
                reports[role] = {r["rule_id"]: r for r in report["rule_results"]}
                verdicts.append(report["status"])
        entries = payload["rules"]
        if not isinstance(entries, dict) or set(entries) != set(hashes):
            raise ValueError("Missing or unexpected per-ID Host evidence")
        results = []
        for rule in selected["rules"]:
            rule_id = rule["rule_id"]
            entry = entries[rule_id]
            status, reason, metadata = receipt_check("STANDARDS-CHECK", entry, evidence_root, source)
            facts = entry.get("observations", {}) if isinstance(entry, dict) else {}
            if (facts.get("selection_sha256") != selected["selection_sha256"]
                    or facts.get("rule_sha256") != hashes[rule_id]):
                status, reason = "NOT_VERIFIED", "Per-ID source/selection binding missing"
            model_states = [reports[role][rule_id]["status"] for role in reports]
            if "FAIL" in model_states:
                status, reason = "FAIL", "Worker/Auditor identified a rule violation"
            elif "WAIVED_WITH_REASON" in model_states:
                status, reason = "WAIVED_WITH_REASON", "Written exception awaits human technical review"
            elif any(s != "PASS" for s in model_states):
                status, reason = "NOT_VERIFIED", "Worker/Auditor rule coverage is incomplete"
            results.append({"rule_id": rule_id, "status": status, "severity": "P1",
                            "file:line": standards_policy.STANDARDS[rule["component"]] + ":" + str(rule["line"]),
                            "source_sha": source["source_sha"],
                            "rule_sha256": hashes[rule_id], "failure_action": rule["failure_action"],
                            "limitation": reason, **metadata})
        passed = all(r["status"] == "PASS" for r in results) and all(v == "PASS" for v in verdicts)
        return selected, results, "PASS" if passed else "NOT_VERIFIED", "Per-ID Host evidence and separate model reports checked"
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        return incomplete("NOT_VERIFIED", "Standards source, routing, injection or per-ID evidence verification failed")


def evaluate(repo, base, manifest=None, evidence_root=None):
    repo = repo.resolve(strict=True)
    if manifest is not None and (evidence_root is None or evidence_root.resolve(strict=True).is_relative_to(repo)):
        raise ValueError("Host evidence must remain outside candidate worktree")
    if Path(git(repo, "rev-parse", "--show-toplevel").decode().strip()) != repo:
        raise ValueError("Select the repository root")
    source, secrets = inventory(repo, base)
    risks = route(source["changed_paths"], repo=repo)
    entries = {}
    standards_payload = None
    manifest_hash = None
    document = None
    if manifest is not None:
        manifest_bytes = safe_read(evidence_root, manifest)
        manifest_hash = digest(manifest_bytes)
        document = json.loads(manifest_bytes, object_pairs_hook=reject_duplicates)
        entries = document["checks"]
        standards_payload = document.get("standards")
        if (not isinstance(entries, dict)
                or set(entries) - set(REGISTRY)
                or any(not isinstance(v, dict) for v in entries.values() if v is not None)):
            raise ValueError("Unknown rule or invalid checks object")
        for list_key in ("command_receipts", "mandatory_checks", "planned_checks"):
            if list_key in document and document[list_key] is not None and not isinstance(document[list_key], list):
                raise ValueError(f"Invalid manifest {list_key} field")
    selection, rule_results, standard_status, standard_reason = standards_check(
        repo, source["base_sha"], source, standards_payload, evidence_root)
    if standard_status != "NOT_RUN" or (selection is not None and selection["selected_ids"]):
        risks.add("standards")
    results = []
    for rule, (severity, risk) in REGISTRY.items():
        result = {"rule_id": rule, "status": "NOT_RUN", "severity": severity,
                  "file:line": (source["changed_paths"][0] + ":1") if source["changed_paths"] else "N/A", "command": None, "exit_code": None,
                  "receipt_path": None, "tool_version": "Python " + sys.version.split()[0],
                  "source_sha": source["source_sha"], "limitation": ""}
        if risk not in risks:
            result["limitation"] = "Not selected by changed-file risk routing"
        elif rule == "SECRET-SCAN":
            result.update(status="FAIL" if secrets else "PASS",
                          **{"file:line": f"{secrets[0][0]}:{secrets[0][1]}" if secrets else "N/A"},
                          command="built-in tracked/worktree/index signature scan", exit_code=int(bool(secrets)),
                          limitation="Signature/path scan only; no arbitrary-secret or full-history guarantee")
        elif rule == "DIFF-CHECK":
            checked = subprocess.run(git_command(repo, "diff", "--no-ext-diff", "--no-textconv",
                                                 "--check", source["base_sha"]),
                                     capture_output=True, timeout=30)
            result.update(status="PASS" if checked.returncode == 0 else "FAIL",
                          command="git diff --no-ext-diff --no-textconv --check <base>",
                          exit_code=checked.returncode,
                          limitation="Untracked text is scanned for secrets; stage it before final diff check")
        elif rule == "STANDARDS-CHECK":
            result.update(status=standard_status, limitation=standard_reason,
                          command="tracked scoped standards routing and per-ID evidence validation")
        else:
            status, reason, metadata = receipt_check(rule, entries.get(rule), evidence_root, source)
            result.update(metadata, status=status, limitation=reason)
        results.append(result)

    mandatory_blockers = []
    if document is not None:
        results_by_rule = {r["rule_id"]: r for r in results}
        # Severity precedence for blocking: FAIL (4) > NOT_VERIFIED (3) > NOT_RUN (2) > PASS (1)
        prio = {"PASS": 1, "NOT_RUN": 2, "NOT_VERIFIED": 3, "FAIL": 4}

        def escalate(rule_id, new_status, reason, meta=None):
            if rule_id in results_by_rule:
                cur = results_by_rule[rule_id]
                cur_status = cur["status"]
                if cur_status == "PASS" or prio.get(new_status, 0) > prio.get(cur_status, 0):
                    if meta:
                        cur.update(meta)
                    cur["status"] = new_status
                    cur["limitation"] = reason
            mandatory_blockers.append(f"{rule_id or 'MANDATORY'}:{new_status}:{reason}")

        cmd_receipts_doc = document.get("command_receipts") or []
        seen_checks = set()
        receipt_check_ids = set()
        for entry in cmd_receipts_doc:
            if not isinstance(entry, dict):
                raise ValueError("command_receipts entry must be an object")
            obs = entry.get("observations") if isinstance(entry.get("observations"), dict) else {}
            if obs.get("check_id"):
                cid_cr = str(obs["check_id"])
                seen_checks.add(cid_cr)
                receipt_check_ids.add(cid_cr)
            gid = entry.get("gate_rule_id")
            st, rsn, meta = receipt_check(gid if gid in REGISTRY else "TOOLING-CHECK", entry, evidence_root, source)
            if st != "PASS":
                escalate(gid, st, rsn, meta)

        mandatory_doc = document.get("mandatory_checks") or []
        for mc in mandatory_doc:
            if not isinstance(mc, dict):
                raise ValueError("mandatory_checks entry must be an object")
            cid = str(mc.get("check_id", "") or "")
            if cid:
                seen_checks.add(cid)
            gid = mc.get("gate_rule_id")
            mc_src = mc.get("source_sha")
            mc_cand = mc.get("candidate_sha256")
            mc_diff = mc.get("diff_sha256")
            if (mc_src is not None and mc_src != source["source_sha"]) or (
                mc_cand is not None and mc_cand != source["candidate_sha256"]
            ) or (mc_diff is not None and source.get("diff_sha256") and mc_diff != source["diff_sha256"]):
                escalate(gid, "NOT_VERIFIED", f"Stale mandatory check snapshot for {cid or 'unknown'}")
                continue
            mc_status = str(mc.get("status", "") or "").upper()
            mc_exit = mc.get("exit_code")
            prereq_missing = bool(mc.get("prerequisite_missing"))
            if prereq_missing or mc_status == "NOT_VERIFIED":
                reason = str(mc.get("reason") or f"Mandatory check {cid} missing prerequisite or NOT_VERIFIED")
                escalate(gid, "NOT_VERIFIED", reason)
            elif mc_status == "NOT_RUN":
                escalate(gid, "NOT_RUN", f"Mandatory check {cid} is NOT_RUN")
            elif mc_status in ("FAIL", "BLOCKED") or mc_exit not in (0, None):
                escalate(gid, "FAIL", f"Mandatory check {cid} failed (exit={mc_exit})")
            elif mc_status != "PASS":
                escalate(gid, "NOT_VERIFIED", f"Mandatory check {cid} has invalid status {mc_status!r}")
            elif "command_receipts" in document and cid and cid not in receipt_check_ids:
                escalate(gid, "NOT_VERIFIED", f"Mandatory check {cid} declared PASS without command receipt")

        planned_doc = document.get("planned_checks") or []
        for planned_id in planned_doc:
            if not isinstance(planned_id, str) or not planned_id:
                raise ValueError("planned_checks entry must be a non-empty string")
            if planned_id not in seen_checks:
                mandatory_blockers.append(f"PLANNED:NOT_RUN:Mandatory planned check {planned_id!r} did not execute")

    after, _ = inventory(repo, base)
    if after != source:
        raise ValueError("Candidate changed during checks")
    if manifest is not None and digest(safe_read(evidence_root, manifest)) != manifest_hash:
        raise ValueError("Manifest changed during checks")
    selected = [r for r in results if REGISTRY[r["rule_id"]][1] in risks]
    auto_pass = all(r["status"] == "PASS" for r in selected) and not mandatory_blockers
    security = bool(risks & {"mqtt", "security", "firmware"})
    return {**source, "manifest_sha256": manifest_hash,
            "runner_sha256": digest(Path(__file__).read_bytes()),
            "risks": sorted(risks), "results": results,
            "standards": {"selected_ids": selection["selected_ids"] if selection else [],
                          "selection_sha256": selection["selection_sha256"] if selection else None,
                          "results": rule_results, "status": standard_status,
                          "limitation": standard_reason},
            "auto_check": "AUTO_CHECK_PASS" if auto_pass else "BLOCKED",
            "audit": "NOT_VERIFIED",
            "human_security_review": "HUMAN_SECURITY_REVIEW_PENDING" if security else "NOT_REQUIRED",
            "ready_to_merge": False,
            "limitation": "Local Host evidence integrity only. Receipt authorship and coverage need review; "
                          "model audit is separate; this CLI never certifies human review or enforces GitHub merge policy."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--base", required=True, help="Trusted base commit/ref, not an Issue-supplied command")
    parser.add_argument("--evidence-dir", type=Path)
    parser.add_argument("--manifest", help="Relative JSON path inside the Host evidence directory")
    parser.add_argument("--fingerprint-only", action="store_true")
    args = parser.parse_args()
    try:
        if args.base.startswith("-") or bool(args.manifest) != bool(args.evidence_dir):
            raise ValueError("Unsafe base or incomplete evidence arguments")
        repo = args.repo.resolve(strict=True)
        if args.fingerprint_only:
            report, _ = inventory(repo, args.base)
        else:
            report = evaluate(repo, args.base, args.manifest,
                              args.evidence_dir.resolve(strict=True) if args.evidence_dir else None)
        print(json.dumps(report, indent=2))
        return 0 if args.fingerprint_only or report["auto_check"] == "AUTO_CHECK_PASS" else 1
    except (OSError, ValueError, KeyError, TypeError, RecursionError, subprocess.SubprocessError):
        # Never echo exception text, git stderr, source bytes or command arguments.
        print(json.dumps({"auto_check": "BLOCKED", "status": "NOT_VERIFIED",
                          "ready_to_merge": False, "limitation": "Input, source or evidence verification failed"}))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
