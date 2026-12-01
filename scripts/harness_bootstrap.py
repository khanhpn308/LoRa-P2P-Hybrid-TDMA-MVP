#!/usr/bin/env python3
"""Read literal image pins from the canonical tracked Compose file.

Bounded extractor for the repository's block-style service declarations,
not a general YAML parser. Unsupported declarations fail closed.
No .env interpolation, Docker calls or network.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import re
import subprocess
import sys

COMPOSE_PATH = "deploy/compose.yaml"
SERVICE_REPOS = {
    "postgres": "postgres",
    "mqtt-dev": "eclipse-mosquitto",
    "reverse-proxy": "nginx",
}
PROFILE_SERVICES = {
    "core": (),
    "firmware": (),
    "backend": ("postgres", "mqtt-dev"),
    "infra": ("postgres", "mqtt-dev", "reverse-proxy"),
    "all": ("postgres", "mqtt-dev", "reverse-proxy"),
}


def required_services(profile: str) -> tuple[str, ...]:
    try:
        return PROFILE_SERVICES["backend" if profile == "web" else profile]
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--profile", required=True, choices=(*PROFILE_SERVICES, "web"))
    args = parser.parse_args()
    try:
        for image in service_image_pins(args.repo, args.profile).values():
            print(image)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
