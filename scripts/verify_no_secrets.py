#!/usr/bin/env python3
"""Check tracked worktree/index files and added diff lines, never print secrets.

Scope and limitations:
- Scans tracked worktree/index entries and added Git diff lines for forbidden
  credential paths, unmerged/non-regular/symlink/submodule index entries,
  private-key markers, GitHub/AWS token signatures, and literal
  POSTGRES_PASSWORD, MQTT_PASSWORD, password, api_key, or access_token values.
- Signature/placeholder/path scan only: accepts empty/whitespace values, $,
  REPLACE_, or < placeholder prefixes across all files; limits unquoted code
  expression, TypeScript type, and Python call exemptions strictly to verified
  source-code file suffixes while preserving full detection on configuration
  files and untrusted content.
- Does not scan untracked/gitignored files, full Git history, or arbitrary
  high-entropy strings; not a guarantee of general secret detection.
"""

import re
import subprocess
import sys
from pathlib import Path, PurePosixPath


MAX_BYTES = 8_000_000
MAX_TOTAL = 64_000_000
PRIVATE_KEY = re.compile(rb"(?m)^[ \t]*-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----")
_KEY_NAMES = rb"(?:POSTGRES_PASSWORD|MQTT_PASSWORD|password|api_key|access_token)"
CREDENTIAL = re.compile(
    rb"(?im)^[ \t]*(?:\"" + _KEY_NAMES + rb"\"|'" + _KEY_NAMES + rb"'|" + _KEY_NAMES
    + rb")[ \t]*([:=])[ \t]*(?:\"([^\"\r\n]*)\"|'([^'\r\n]*)'|([^\"'\s#][^\s#]*))"
)
TOKEN = re.compile(rb"(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}")
_EXPR_CODE_SUFFIXES = frozenset((".go", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"))
_TS_TYPE_SUFFIXES = frozenset((".ts", ".tsx"))
_CODE_EXPR_RE = re.compile(rb"^[A-Za-z_][A-Za-z0-9_.]*(?:\([^()]*\))?[,;]$")
_PY_CALL_RE = re.compile(rb"^[A-Za-z_][A-Za-z0-9_.]*\(")
_TS_TYPE_RE = re.compile(rb"^(?:string|number|boolean|unknown|any|void|never);?$")


def git(*args):
    return subprocess.run(
        ["git", *args], check=True, capture_output=True, timeout=30
    ).stdout


def forbidden_path(name):
    path = PurePosixPath(name)
    return (
        (path.name == ".env" or path.name.startswith(".env."))
        and path.name != ".env.example"
    ) or path.suffix.lower() in {".key", ".p12", ".pfx", ".jks", ".keystore"} or (
        "secrets" in path.parts or path.name == "mosquitto.passwd"
    )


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


def contains_secret(data, path=None):
    if PRIVATE_KEY.search(data) or TOKEN.search(data):
        return True
    for match in CREDENTIAL.finditer(data):
        sep = match[1]
        if match[2] is not None or match[3] is not None:
            raw_val = match[2] if match[2] is not None else match[3]
            value = raw_val.strip(b" \t")
            if value and not value.startswith((b"$", b"REPLACE_", b"<")):
                return True
            continue
        value = match[4].strip(b" \t")
        if not value or value.startswith((b"$", b"REPLACE_", b"<")):
            continue
        if _is_verified_code_exemption(sep, value, path):
            continue
        return True
    return False


def _diff_has_secret(diff_bytes):
    current_path = None
    in_hunk = False
    added = []
    for line in diff_bytes.splitlines():
        if line.startswith(b"diff --git "):
            if added and contains_secret(b"\n".join(added), path=current_path):
                return True
            added.clear()
            current_path = None
            in_hunk = False
        elif not in_hunk and line.startswith(b"+++ "):
            target = line[4:]
            if target.startswith(b"b/"):
                current_path = target[2:].decode("utf-8", "surrogateescape")
            elif target.startswith(b'"b/') and target.endswith(b'"'):
                current_path = target[3:-1].decode("utf-8", "surrogateescape")
            else:
                current_path = None
        elif line.startswith(b"@@ "):
            in_hunk = True
        elif in_hunk and line.startswith(b"+"):
            added.append(line[1:])
    return bool(added and contains_secret(b"\n".join(added), path=current_path))


def main():
    root = Path(git("rev-parse", "--show-toplevel").decode().strip())
    failures = set()
    total = 0
    staged = git("ls-files", "--stage", "-z").decode().split("\0")
    for entry in filter(None, staged):
        metadata, name = entry.split("\t", 1)
        mode, blob, stage = metadata.split()
        if stage != "0" or mode not in ("100644", "100755"):
            failures.add(f"{name}: unmerged, symlink or submodule index entry")
            continue
        if forbidden_path(name):
            failures.add(f"{name}: forbidden credential path")
            continue
        path = root / name
        if path.is_symlink():
            failures.add(f"{name}: symlink not scanned")
            continue
        if path.is_file():
            data = path.read_bytes()
            total += len(data)
            if len(data) > MAX_BYTES or total > MAX_TOTAL:
                raise ValueError("Worktree exceeds scan budget")
            if contains_secret(data, path=name):
                failures.add(f"{name}: secret signature in worktree")
        blob_size = int(git("cat-file", "-s", blob))
        total += blob_size
        if blob_size > MAX_BYTES or total > MAX_TOTAL:
            raise ValueError("Index exceeds scan budget")
        if contains_secret(git("cat-file", "blob", blob), path=name):
            failures.add(f"{name}: secret signature in index")
    for args in (("diff", "--no-ext-diff", "--no-textconv", "--unified=0"),
                 ("diff", "--cached", "--no-ext-diff", "--no-textconv", "--unified=0")):
        if _diff_has_secret(git(*args)):
            failures.add("Git diff: secret signature in added lines")
    for failure in sorted(failures):
        print(f"FAIL: {failure}")
    print(f"{'FAIL' if failures else 'PASS'}: tracked files, index and Git diff secret checks")
    return bool(failures)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        print(f"FAIL: secret scan could not complete ({type(error).__name__})", file=sys.stderr)
        sys.exit(1)
