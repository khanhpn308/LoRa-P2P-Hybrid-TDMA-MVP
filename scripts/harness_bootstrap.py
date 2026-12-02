#!/usr/bin/env python3
"""Plan tracked image pins and hydrate selected caches after operator approval."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

COMPOSE_PATH = "deploy/compose.yaml"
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


def service_image_pins(repo: Path, profile: str) -> dict[str, str]:
    services = required_services(profile)
    if not services:
        return {}
    root = repo.resolve()
    path = root / COMPOSE_PATH
    try:
        if path.parent.is_symlink() or path.is_symlink() or not path.is_file():
            raise ValueError("Compose pin file missing or symlinked")
        if path.stat().st_size > 262144:
            raise ValueError("Compose pin file exceeds size limit")
        current = path.read_bytes()
        result = subprocess.run(
            ["git", "-C", str(root), "show", "HEAD:" + COMPOSE_PATH],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=10, check=False,
        )
        if result.returncode != 0 or result.stdout != current:
            raise ValueError("Compose pin file is not identical to HEAD")
        return parse_service_images(current.decode("utf-8"), services)
    except (OSError, UnicodeError, subprocess.TimeoutExpired) as exc:
        raise ValueError("Cannot safely read tracked Compose image pins") from exc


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
    parser.add_argument("--profile", required=True, choices=(*PROFILE_SERVICES, "web", "infra"))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--cache-plan", action="store_true")
    mode.add_argument("--hydrate-cache", choices=CACHES)
    args = parser.parse_args()
    try:
        repo = args.repo.resolve(strict=True)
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
