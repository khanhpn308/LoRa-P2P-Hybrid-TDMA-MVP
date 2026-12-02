#!/usr/bin/env bash
# Read-only offline diagnostics by default; installation requires explicit opt-in flags.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd -P)"
REPO="$ROOT"
PROFILE="core"
JSON=0
ONLINE=0
SMOKE=0
ONBOARDING=0
INSTALL_CORE=0
INSTALL_MCP=0

# Explicit confirmation: trim surrounding whitespace, never infer consent.
confirm_action() {
  local expected="$1" prompt="$2" answer
  while true; do
    printf '%s [%s/n]: ' "$prompt" "$expected"
    IFS= read -r answer || return 1
    # Trim only leading/trailing whitespace (including CR from pasted input).
    answer="${answer#"${answer%%[![:space:]]*}"}"
    answer="${answer%"${answer##*[![:space:]]}"}"
    case "$answer" in
      "$expected") return 0 ;;
      n|N) return 1 ;;
      *) printf 'Invalid confirmation. Type %s to approve or n to cancel.\n' "$expected" >&2 ;;
    esac
  done
}

# Version-pinned image planning: no network or changes during discovery.
tracked_pin_text() {
  local repo="$1" path="$2" pinned current
  [ -f "$repo/$path" ] && [ ! -L "$repo/$path" ] || return 1
  pinned="$(git -C "$repo" show "HEAD:$path")" || return 1
  current="$(cat -- "$repo/$path")" || return 1
  [ "$current" = "$pinned" ] || return 1
  printf '%s\n' "$pinned"
}

plan_pinned_images() {
  local repo="$1" profile="$2" idf go_pin go_mod go_bin go_version image service_pins
  local -a wanted=()
  case "$profile" in web|infra) profile=backend ;; esac
  case "$profile" in
    core) return 0 ;;
    firmware|backend|all) ;;
    *) return 1 ;;
  esac
  if [[ "$profile" == firmware || "$profile" == all ]]; then
    idf="$(tracked_pin_text "$repo" firmware/esp-idf-version.txt)" ||
      { echo "Missing or locally modified ESP-IDF pin" >&2; return 1; }
    [[ "$idf" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] ||
      { echo "Invalid ESP-IDF version pin" >&2; return 1; }
    wanted+=("espressif/idf:$idf")
  fi
  if [[ "$profile" == backend || "$profile" == all ]]; then
    go_pin="$(tracked_pin_text "$repo" .go-version)" ||
      { echo "Missing or locally modified Go pin" >&2; return 1; }
    go_mod="$(tracked_pin_text "$repo" backend-go/go.mod)" ||
      { echo "Missing or locally modified go.mod" >&2; return 1; }
    [[ "$go_pin" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] &&
      [ "$(printf '%s\n' "$go_mod" | awk '$1 == "go" {print $2}')" = "$go_pin" ] ||
      { echo "Invalid or inconsistent Go version pin" >&2; return 1; }
    go_bin="$(command -v go || true)"
    if [ -z "$go_bin" ] && [ -x /usr/local/go/bin/go ]; then
      go_bin=/usr/local/go/bin/go
    fi
    go_version=""
    if [ -n "$go_bin" ]; then
      go_version="$(GOTOOLCHAIN=local "$go_bin" version 2>/dev/null || true)"
    fi
    if [[ "$go_version" != "go version go$go_pin "* ]]; then
      wanted+=("golang:$go_pin-alpine")
    fi
  fi
  if [[ "$profile" == backend || "$profile" == all ]]; then
    service_pins="$(python3 "$ROOT/scripts/harness_bootstrap.py" --repo "$repo" --profile "$profile")" ||
      { echo "Cannot prepare tracked Compose service image pins" >&2; return 1; }
    while IFS= read -r image; do
      [ -n "$image" ] && wanted+=("$image")
    done <<< "$service_pins"
  fi
  if (("${#wanted[@]}")); then
    command -v docker >/dev/null &&
      docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 ||
      { echo "Docker daemon unavailable; install/configure Docker with approved privileges first" >&2; return 1; }
  fi
  for image in "${wanted[@]}"; do
    if ! docker image inspect "$image" >/dev/null 2>&1; then
      printf '%s\n' "$image"
    fi
  done
}

# Explicit, supervised clean-machine provisioning (core-first).
bootstrap() (
  set -euo pipefail
  block() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
  fail() { printf 'NOT_READY: %s\n' "$*" >&2; exit 1; }
  [ -t 0 ] && [ -t 1 ] || fail "--bootstrap requires an interactive terminal"
  [ "$EUID" -ne 0 ] || fail "Run bootstrap as your normal Ubuntu/WSL user, not root"
  [ -r /etc/os-release ] || fail "Ubuntu 24.04 required"
  . /etc/os-release
  [ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = 24.04 ] || fail "Automatic bootstrap supports Ubuntu 24.04 (including WSL2)"
  command -v apt-get >/dev/null || fail "apt-get unavailable"
  command -v git >/dev/null || fail "Install Git and clone the trusted repository first"
  [ "$(git -C "$ROOT" rev-parse --show-toplevel)" = "$ROOT" ] || fail "Run from a trusted repository checkout"
  for v in LORA_ALLOW_PROD_DB LORA_ALLOW_RF_TX; do
    value="${!v-}"
    case "${value,,}" in 1|true|yes|on) fail "Unset $v before bootstrap" ;; esac
  done
  for v in LORA_ENV APP_ENV; do
    value="${!v-}"
    case "${value,,}" in prod|production) fail "Unset $v before bootstrap" ;; esac
  done
  export PATH="$HOME/.local/bin:$PATH"
  printf 'AI provider [codex/agy/both] (codex): '
  read -r provider || exit 1
  provider="${provider:-codex}"
  case "$provider" in codex|agy|both) ;; *) fail "Unknown provider" ;; esac
  printf 'Development profile [core/firmware/backend/all] (core; backend includes web and infra): '
  read -r profile || exit 1
  profile="${profile:-core}"
  case "$profile" in web|infra) profile=backend ;; esac
  case "$profile" in core|firmware|backend|all) ;; *) fail "Unknown profile" ;; esac
  printf 'Configure optional read-only Harness MCP? [y/N]: '
  read -r mcp || exit 1
  case "$mcp" in y|Y|n|N|"") ;; *) fail "Answer y or n" ;; esac
  # Do not execute an unpinned remote AGY shell installer.
  if [[ "$provider" != codex ]] && ! command -v agy >/dev/null; then
    block "AGY missing. Use the official installer at https://antigravity.google/docs/getting-started?tab=cli, then rerun; no verified pinned automated AGY installer is configured."
  fi
  if [[ "$profile" != core ]]; then
    if ! command -v docker >/dev/null; then
      block "Docker Engine has no approved installer pin. Provision an Owner-approved version using https://docs.docker.com/engine/install/ubuntu/ or enable existing Docker Desktop WSL2 integration."
    fi
    docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 ||
      block "Docker daemon is inaccessible. Check the Docker context, daemon and user access, then rerun."
  fi
  if [[ "$profile" == backend || "$profile" == all ]]; then
    docker compose version >/dev/null 2>&1 ||
      block "Docker Compose plugin unavailable. Provision an Owner-approved version; no installer pin is configured."
    node_version="$(node --version 2>/dev/null || true)"
    if ! [[ "$node_version" =~ ^v([0-9]+)\.[0-9]+\.[0-9]+$ ]] ||
       (( BASH_REMATCH[1] < 22 )) || ! npm --version >/dev/null 2>&1; then
      block "Compatible Node.js (22+) and npm required. Obtain Owner approval for an exact release, bundled npm and checksum from https://nodejs.org/download/release/."
    fi
  fi
  packages=()
  for p in python3 git gh; do
    command -v "$p" >/dev/null || packages+=("$p")
  done
  if command -v python3 >/dev/null && ! python3 -c 'import sys; raise SystemExit(sys.version_info < (3, 10))'; then
    fail "Existing Python is older than 3.10; correct the runtime before rerunning"
  fi
  need_codex=0
  if [[ "$provider" != agy ]] && ! command -v codex >/dev/null; then
    need_codex=1
    case "$(uname -m)" in
      x86_64) asset=codex-x86_64-unknown-linux-musl; digest=a2342a8f7f68f088be30620ccfe9cb84162c93a6b56177855961cda3ed6be392 ;;
      aarch64|arm64) asset=codex-aarch64-unknown-linux-musl; digest=0b99526c185a4425fe96a2214fb7b6a6a7f7c1471883b7afbebe97e15e83e79e ;;
      *) fail "Unsupported Codex architecture" ;;
    esac
    codex_url="https://github.com/openai/codex/releases/download/rust-v0.172.0/$asset.tar.gz"
    command -v curl >/dev/null || packages+=(curl)
    command -v tar >/dev/null || packages+=(tar)
    command -v sha256sum >/dev/null || packages+=(coreutils)
    if [ -e "$HOME/.local/bin/codex" ] || [ -L "$HOME/.local/bin/codex" ]; then
      fail "Existing local Codex path is not executable; inspect it rather than overwriting"
    fi
  fi
  # Service pin discovery requires Python standard library only.
  if [[ "$profile" != core ]] && ! command -v python3 >/dev/null; then
    printf 'Preliminary plan: install Ubuntu python3 to read tracked Compose pins (network/sudo).\n'
    confirm_action INSTALL "Approve Python prerequisite" || fail "Cancelled; no packages changed"
    command -v sudo >/dev/null || fail "sudo unavailable"
    sudo apt-get update && sudo apt-get install -y -- python3 || fail "Python prerequisite installation failed"
    command -v python3 >/dev/null || fail "Python prerequisite unavailable"
    remaining=()
    for package in "${packages[@]}"; do
      [ "$package" = python3 ] || remaining+=("$package")
    done
    packages=("${remaining[@]}")
  fi
  image_plan="$(plan_pinned_images "$ROOT" "$profile")" || fail "Cannot prepare pinned image plan"
  cache_plan=""
  cache_head="$(git -C "$ROOT" rev-parse HEAD)" || fail "Cannot read checkout revision"
  if [[ "$profile" != core ]]; then
    cache_plan="$(python3 "$ROOT/scripts/harness_bootstrap.py" --repo "$ROOT" --profile "$profile" --cache-plan)" ||
      fail "Cannot prepare dependency cache plan"
  fi
  printf '\nBootstrap plan (Ubuntu package sources configured on this host):\n'
  if (("${#packages[@]}")); then printf '  sudo apt-get update; sudo apt-get install: %s\n' "${packages[*]}"; else printf '  Core packages: already present\n'; fi
  if ((need_codex)); then
    printf '  Download: %s\n  SHA-256: %s\n  Install to: %s/.local/bin/codex (no sudo)\n' "$codex_url" "$digest" "$HOME"
  else
    printf '  Selected provider binaries already present; do not upgrade them automatically\n'
  fi
  printf '  Profile: %s\n' "$profile"
  if [ -n "$image_plan" ]; then
    printf '  Docker pulls (repository-pinned tags; network/storage required):\n%s\n' "$image_plan"
  else
    printf '  Required toolchain/service images: already available or not required\n'
  fi
  if [ -n "$cache_plan" ]; then
    printf '  Missing caches (tracked lockfiles at %s; staged downloads and storage):\n%s\n' "$cache_head" "$cache_plan"
  else
    printf '  Cache hydration: no missing selected caches\n'
  fi
  printf '  GitHub auth check; optional user login; selected-profile doctor + smoke\n'
  [[ "$mcp" =~ ^[yY]$ ]] && printf '  Optional MCP: existing installer with its own confirmation\n'
  confirm_action INSTALL "Approve this plan" || fail "Cancelled; no further packages or images changed"
  if (("${#packages[@]}")); then
    command -v sudo >/dev/null || fail "sudo unavailable"
    sudo apt-get update || fail "apt update failed; rerun after resolving package sources"
    sudo apt-get install -y -- "${packages[@]}" || fail "apt install failed; rerun after resolving package state"
  fi
  if ((need_codex)); then
    tmp="$(mktemp -d)" || fail "Cannot create temporary download directory"
    staged=""
    cleanup_download() {
      [ -z "$staged" ] || rm -f -- "$staged"
      rm -f -- "$tmp/archive.tar.gz" "$tmp/codex"
      rmdir -- "$tmp"
    }
    trap cleanup_download EXIT
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 300 -o "$tmp/archive.tar.gz" "$codex_url" || fail "Codex download failed"
    printf '%s  %s\n' "$digest" "$tmp/archive.tar.gz" | sha256sum -c - || fail "Codex checksum mismatch"
    tar -xOzf "$tmp/archive.tar.gz" "$asset" > "$tmp/codex" || fail "Unexpected Codex archive layout"
    [ -s "$tmp/codex" ] || fail "Empty Codex binary"
    [ ! -L "$HOME/.local" ] && [ ! -L "$HOME/.local/bin" ] || fail "Refusing symlinked local install directory"
    mkdir -p -- "$HOME/.local/bin" || fail "Cannot create local bin"
    # Stage on the same filesystem, then publish atomically without overwriting.
    staged="$(mktemp "$HOME/.local/bin/.codex.XXXXXX")" || fail "Cannot stage Codex binary"
    install -m 0755 -- "$tmp/codex" "$staged" || fail "Cannot stage Codex executable"
    ln -T -- "$staged" "$HOME/.local/bin/codex" || fail "Local Codex path exists or cannot be published"
    cleanup_download
    trap - EXIT
    hash -r
  fi
  # Revalidate the plan after approval; never pull a newly discovered version.
  current_image_plan="$(plan_pinned_images "$ROOT" "$profile")" || fail "Pinned image plan no longer valid"
  if [ -n "$current_image_plan" ]; then
    while IFS= read -r image; do
      [ -n "$image" ] || continue
      printf '%s\n' "$image_plan" | grep -Fxq -- "$image" ||
        fail "Image plan changed; rerun bootstrap for approval"
      docker pull "$image" || fail "Docker pull failed for $image; rerun after resolving network/storage"
      docker image inspect "$image" >/dev/null 2>&1 || fail "Image unavailable after pull: $image"
    done <<< "$current_image_plan"
  fi
  while IFS= read -r cache; do
    [ -n "$cache" ] || continue
    [ "$(git -C "$ROOT" rev-parse HEAD)" = "$cache_head" ] || fail "Cache plan revision changed; rerun for approval"
    python3 "$ROOT/scripts/harness_bootstrap.py" --repo "$ROOT" --profile "$profile" --hydrate-cache "$cache" ||
      fail "Cache hydration failed for $cache"
  done <<< "$cache_plan"
  if [[ "$provider" != agy ]]; then codex --version || fail "Codex version probe failed"; fi
  if [[ "$provider" != codex ]]; then agy --version || fail "AGY version probe failed"; fi
  if ! gh auth status >/dev/null 2>&1; then
    confirm_action LOGIN "GitHub login required. Open the official login flow" || fail "GitHub authentication not verified"
    gh auth login || fail "GitHub login failed"
  fi
  if [[ "$mcp" =~ ^[yY]$ ]]; then
    if ! mcp_plan="$(python3 "$ROOT/scripts/harness_mcp_setup.py" --plan)" ||
       ! printf '%s\n' "$mcp_plan" | python3 -c '
import json, sys
plan = json.load(sys.stdin)
print(json.dumps(plan, indent=2))
if any(plan[key]["status"] == "BLOCKED" for key in ("codex", "agy")):
    sys.exit("BLOCKED: MCP configuration conflict; resolve it separately")
if plan["sdk"] != "READY":
    sys.exit("BLOCKED: new MCP SDK environment requires an approved transitive dependency lock")' ||
       ! (
         # The legacy installer rechecks SDK state after approval.
         for setting in "${!PIP_@}"; do unset "$setting"; done
         PIP_CONFIG_FILE=/dev/null PIP_NO_INDEX=1 PIP_NO_CACHE_DIR=1 \
           python3 "$ROOT/scripts/harness_mcp_setup.py" --apply
       ); then
      printf 'Optional MCP setup did not complete; existing configuration must not be overwritten automatically.\n' >&2
      confirm_action SKIP "Continue without verified MCP" || fail "MCP setup incomplete"
      printf 'MCP: SKIP (NOT_VERIFIED)\n'
    fi
  fi
  bash "$ROOT/scripts/setup_harness.sh" --profile "$profile" --check-auth --onboarding || fail "Onboarding checks failed; resolve reported blockers and rerun"
  printf 'Environment checks passed. Current-worktree task gates, provider authentication and native session capabilities remain separate.\n'
  printf 'Launch provider [codex/agy/skip] (skip): '
  read -r launch || exit 1
  case "$launch" in
    codex) [[ "$provider" != agy ]] || fail "Codex was not selected"; cd "$ROOT"; exec codex ;;
    agy) [[ "$provider" != codex ]] || fail "AGY was not selected"; cd "$ROOT"; exec agy ;;
    skip|"") printf 'Start the selected CLI from the repository when ready. Reopen the shell if ~/.local/bin was not on PATH.\n' ;;
    *) fail "Unknown launch choice" ;;
  esac
)

usage() {
  cat <<'HELP'
Usage: bash scripts/setup_harness.sh [--profile core|firmware|backend|all]
       [--repo PATH] [--json] [--smoke] [--onboarding] [--check-auth] [--install-core] [--install-mcp] [--help]
       bash scripts/setup_harness.sh --bootstrap

Default: offline read-only diagnostics; no sudo, downloads, package installs, or file edits.
--repo PATH: inspect a specific repository checkout or worktree (default: script repo root).
--smoke: run strict read-only baseline smoke checks (G0, structure, quality gates, firmware toolchain).
--onboarding: run the same smoke checks, report environment and task quality separately; task acceptance is never implied.
--install-core: explicitly opt in to apt packages python3/git/gh (interactive confirmation).
--install-mcp: explicitly opt in to install pinned optional MCP SDK v2.3.0 and register Codex/AGY.
--bootstrap: interactive Ubuntu 24.04 core/provider provisioning + pinned image pulls + profile diagnostics (standalone flag).
--check-auth: opt in to gh auth status (may contact GitHub).
Firmware profile checks local Docker engine + ESP-IDF v6.1 image + managed_components cache.
Backend profile combines pinned Go, Web Dashboard, Docker/Compose and PostgreSQL/MQTT/Nginx images.
Legacy --profile web and --profile infra are aliases for backend.
HELP
}
if [ "$#" -eq 1 ] && [ "$1" = --bootstrap ]; then
  bootstrap
  exit $?
fi
for arg in "$@"; do
  [ "$arg" != --bootstrap ] || { echo "--bootstrap must be used alone" >&2; exit 2; }
done
while [ "$#" -gt 0 ]; do
  case "$1" in
    --profile)
      [ "$#" -ge 2 ] || { echo "Missing --profile value" >&2; exit 2; }
      PROFILE="$2"; shift 2 ;;
    --repo)
      [ "$#" -ge 2 ] || { echo "Missing --repo value" >&2; exit 2; }
      REPO="$2"; shift 2 ;;
    --json) JSON=1; shift ;;
    --smoke) SMOKE=1; shift ;;
    --onboarding) ONBOARDING=1; shift ;;
    --check-auth) ONLINE=1; shift ;;
    --install-core) INSTALL_CORE=1; shift ;;
    --install-mcp) INSTALL_MCP=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done
case "$PROFILE" in web|infra) PROFILE=backend ;; esac
case "$PROFILE" in core|firmware|backend|all) ;; *)
  echo "Invalid profile: $PROFILE" >&2; exit 2 ;; esac

if [ "$SMOKE" -eq 1 ] && [ "$ONBOARDING" -eq 1 ]; then
  echo "--smoke and --onboarding are separate modes" >&2; exit 2
fi

if [ "$INSTALL_MCP" -eq 1 ] && { [ "$JSON" -eq 1 ] || [ "$SMOKE" -eq 1 ] || [ "$ONBOARDING" -eq 1 ]; }; then
  echo "--install-mcp cannot be combined with --json, --smoke or --onboarding" >&2; exit 2
fi

if [ "$INSTALL_CORE" -eq 1 ]; then
  [ "$JSON" -eq 0 ] && [ "$SMOKE" -eq 0 ] && [ "$ONBOARDING" -eq 0 ] || { echo "--install-core cannot be combined with --json, --smoke or --onboarding" >&2; exit 2; }
  [ -f /etc/os-release ] || { echo "Automatic package mode requires Debian/Ubuntu." >&2; exit 2; }
  # Do not execute untrusted shell content; /etc/os-release is the local OS file.
  . /etc/os-release
  case "$ID" in ubuntu|debian) ;; *)
    echo "Package install is only supported for Ubuntu/Debian; install manually." >&2
    exit 2 ;; esac
  command -v apt-get >/dev/null || { echo "apt-get unavailable" >&2; exit 2; }
  set --
  command -v python3 >/dev/null || set -- "$@" python3
  command -v git >/dev/null || set -- "$@" git
  command -v gh >/dev/null || set -- "$@" gh
  if [ "$#" -gt 0 ]; then
    printf 'Proposed packages (no Docker or AI CLI):\n'
    printf '  %s\n' "$@"
    printf 'Requires sudo apt-get update/install and network access.\n'
    printf 'Type INSTALL to approve these exact packages: '
    read -r CONFIRM || { echo "Cancelled" >&2; exit 1; }
    [ "$CONFIRM" = INSTALL ] || { echo "Cancelled; no packages changed." >&2; exit 1; }
    command -v sudo >/dev/null || { echo "sudo unavailable" >&2; exit 1; }
    sudo apt-get update
    sudo apt-get install -y -- "$@"
  else
    echo "Core executables already present; no package changes."
  fi
fi

if ! command -v python3 >/dev/null; then
  echo "Python3 missing. On Ubuntu, run: sudo apt-get install python3" >&2
  echo "Or use --install-core for an explicit interactive package plan." >&2
  exit 1
fi

# Optional MCP onboarding only runs when explicitly requested via --install-mcp.
if [ "$INSTALL_MCP" -eq 1 ]; then
  python3 "$ROOT/scripts/harness_mcp_setup.py" --apply || exit 1
fi

set -- --profile "$PROFILE" --repo "$REPO"
if [ "$JSON" -eq 1 ]; then set -- "$@" --json; fi
if [ "$ONLINE" -eq 1 ]; then set -- "$@" --check-auth; fi
if [ "$SMOKE" -eq 1 ]; then set -- "$@" --smoke; fi
if [ "$ONBOARDING" -eq 1 ]; then set -- "$@" --onboarding; fi
exec python3 "$ROOT/scripts/harness_doctor.py" "$@"
