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
  _BOOTSTRAP_TMP=()
  cleanup_bootstrap_tmp() {
    local item
    for item in "${_BOOTSTRAP_TMP[@]}"; do
      [ -e "$item" ] || [ -L "$item" ] || continue
      rm -rf -- "$item" 2>/dev/null || true
    done
  }
  trap cleanup_bootstrap_tmp EXIT
  block() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
  fail() { printf 'NOT_READY: %s\n' "$*" >&2; exit 1; }
  [ -t 0 ] && [ -t 1 ] || fail "--bootstrap requires an interactive terminal"
  [ "$EUID" -ne 0 ] || fail "Run bootstrap as your normal Linux/WSL user, not root"
  linux_info="$(detect_linux_platform /etc/os-release)" || exit $?
  IFS='|' read -r os_id os_version_id os_codename <<< "$linux_info"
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

  if ! command -v python3 >/dev/null; then
    if [ "$os_id" = "ubuntu" ] && [ -n "$os_version_id" ] && command -v apt-get >/dev/null &&
       sed -n '/"supported_platforms"/,/"codex"/p' "$ROOT/scripts/harness_bootstrap_manifest.json" | grep -Fq "\"$os_version_id\":"; then
      printf 'Preliminary plan: install Ubuntu python3 to read tracked bootstrap manifest/pins (network/sudo).\n'
      confirm_action INSTALL "Approve Python prerequisite" || fail "Cancelled; no packages changed"
      command -v sudo >/dev/null || fail "sudo unavailable"
      sudo apt-get update && sudo apt-get install -y -- python3 || fail "Python prerequisite installation failed"
      command -v python3 >/dev/null || fail "Python prerequisite unavailable"
    else
      fail "Python >= 3.10 is required (automatic OS package install disabled without an approved OS manifest); install Python 3.10+ with your OS package manager and rerun"
    fi
  fi
  if ! python3 -c 'import sys; raise SystemExit(sys.version_info < (3, 10))'; then
    fail "Existing Python is older than 3.10; correct the runtime before rerunning"
  fi

  platform_status="" platform_arch="" platform_deb_arch="" platform_wsl2="" platform_manifest_approved="" platform_compatible=""
  read_platform_detection "$ROOT" /etc/os-release platform_status os_id os_version_id os_codename platform_arch platform_deb_arch platform_wsl2 platform_manifest_approved platform_compatible ||
    block "UNSUPPORTED: Platform detection failed for ${os_id:-unknown} ${os_version_id:-unknown}"
  [ "$platform_compatible" = "True" ] ||
    block "UNSUPPORTED: Host platform ${os_id:-unknown} ${os_version_id:-unknown} (${os_codename:-unknown}) is incompatible or has mismatched os-release/architecture"

  compat_mode=0
  if [ "$platform_manifest_approved" != "True" ]; then
    compat_mode=1
    printf 'Platform %s %s (%s, arch=%s, wsl2=%s) has no approved OS installation manifest: running in COMPATIBILITY_MODE (OS/APT installation disabled; validating existing capabilities).\n' \
      "${os_id:-unknown}" "${os_version_id:-rolling}" "${os_codename:-none}" "$platform_arch" "$platform_wsl2"
  else
    command -v apt-get >/dev/null || fail "apt-get unavailable"
  fi

  packages=()
  for p in git gh; do
    command -v "$p" >/dev/null || packages+=("$p")
  done
  if ((compat_mode)) && (("${#packages[@]}")); then
    block "COMPATIBILITY_MODE: Missing required OS packages (${packages[*]}); automatic OS/APT install is disabled without an approved OS manifest. Install them with your Linux package manager and rerun."
  fi

  machine_arch="$platform_arch"
  need_codex=0
  codex_version=""; codex_url=""; codex_sha256=""; codex_sha512=""; codex_member=""
  if [[ "$provider" != agy ]] && ! command -v codex >/dev/null; then
    if [ -e "$HOME/.local/bin/codex" ] || [ -L "$HOME/.local/bin/codex" ]; then
      fail "Existing local Codex path is not executable; inspect it rather than overwriting"
    fi
    need_codex=1
    read_tool_manifest "$ROOT" codex "$machine_arch" codex_version codex_url codex_sha256 codex_sha512 codex_member ||
      fail "Cannot load pinned Codex manifest"
  fi

  need_agy=0
  agy_version=""; agy_url=""; agy_sha256=""; agy_sha512=""; agy_member=""
  if [[ "$provider" != codex ]] && ! command -v agy >/dev/null; then
    if [ -e "$HOME/.local/bin/agy" ] || [ -L "$HOME/.local/bin/agy" ]; then
      fail "Existing local AGY path is not executable; inspect it rather than overwriting"
    fi
    need_agy=1
    read_tool_manifest "$ROOT" agy "$machine_arch" agy_version agy_url agy_sha256 agy_sha512 agy_member ||
      fail "Cannot load pinned AGY manifest"
  fi

  need_node=0
  node_version_pin=""; node_url=""; node_sha256=""; node_sha512=""; node_top_dir=""
  if [[ "$profile" == backend || "$profile" == all ]]; then
    if detect_node_requirement; then
      need_node=0
    else
      rc=$?
      if [ "$rc" -eq 2 ]; then
        block "Incompatible or partial Node.js/npm runtime on host (require Node 22+ and working npm); resolve it rather than overwriting"
      fi
      for exe in node npm npx; do
        if [ -e "$HOME/.local/bin/$exe" ] || [ -L "$HOME/.local/bin/$exe" ]; then
          fail "Existing local $exe path cannot be overwritten; inspect $HOME/.local/bin/$exe"
        fi
      done
      need_node=1
      read_tool_manifest "$ROOT" node "$machine_arch" node_version_pin node_url node_sha256 node_sha512 node_top_dir ||
        fail "Cannot load pinned Node.js manifest"
      if [ -e "$HOME/.local/share/lora-harness/$node_top_dir" ] || [ -L "$HOME/.local/share/lora-harness/$node_top_dir" ]; then
        fail "Existing local Node directory $HOME/.local/share/lora-harness/$node_top_dir cannot be overwritten; inspect it first"
      fi
    fi
  fi

  need_codegraph=0
  cg_version=""; cg_url=""; cg_sha256=""; cg_sha512=""; cg_top_dir=""; cg_existing_bin=""; cg_existing_ver=""
  if detect_codegraph_requirement "$ROOT"; then
    need_codegraph=0
    cg_existing_bin="$(command -v codegraph)"
    cg_existing_ver="$("$cg_existing_bin" --version 2>/dev/null || true)"
  else
    rc=$?
    if [ "$rc" -eq 2 ]; then
      cg_existing_bin="$(command -v codegraph || true)"
      block "BLOCKED_CODEGRAPH: Existing 'codegraph' at ${cg_existing_bin:-PATH} is incompatible or unrelated (require @colbymchenry/codegraph >=1.6.2,<2.0.0); resolve it manually without silent overwrite."
    fi
    if [ -e "$HOME/.local/bin/codegraph" ] || [ -L "$HOME/.local/bin/codegraph" ]; then
      fail "Existing local CodeGraph path $HOME/.local/bin/codegraph is not executable; inspect it rather than overwriting"
    fi
    need_codegraph=1
    read_tool_manifest "$ROOT" codegraph "$machine_arch" cg_version cg_url cg_sha256 cg_sha512 cg_top_dir ||
      block "BLOCKED_CODEGRAPH: No approved CodeGraph release manifest for architecture '${machine_arch:-unknown}'."
    cg_dest="$HOME/.local/share/lora-harness/codegraph-v${cg_version}-${cg_top_dir}"
    if [ -e "$cg_dest" ] || [ -L "$cg_dest" ]; then
      fail "Existing local CodeGraph directory $cg_dest cannot be overwritten; inspect it first"
    fi
  fi

  need_docker_pkg=0
  need_compose_pkg=0
  docker_ready_now=0
  docker_repo_uri=""; docker_suite=""; docker_component=""; docker_gpg_url=""; docker_gpg_sha256=""; docker_gpg_sha512=""; docker_gpg_fp=""
  docker_pkg_line=""; docker_conflict_line=""
  docker_pkgs=()
  if [[ "$profile" != core ]]; then
    if ! command -v docker >/dev/null; then
      if ((compat_mode)); then
        block "COMPATIBILITY_MODE: Docker Engine is missing; automatic Docker APT installation is disabled without an approved OS manifest. Install Docker Engine manually and rerun."
      fi
      need_docker_pkg=1
      deb_arch="$(dpkg --print-architecture 2>/dev/null || true)"
      read_docker_manifest "$ROOT" "$os_id" "$os_version_id" "$os_codename" "$deb_arch" docker_repo_uri docker_suite docker_component docker_gpg_url docker_gpg_sha256 docker_gpg_sha512 docker_gpg_fp docker_pkg_line docker_conflict_line ||
        block "No approved Docker package manifest for ${os_id} ${os_version_id} (${os_codename}) architecture '${deb_arch:-unknown}'; install Docker manually per https://docs.docker.com/engine/install/ubuntu/"
      check_docker_apt_safety "$docker_repo_uri" "$docker_suite" "$docker_component" "$docker_gpg_sha256" "$docker_gpg_sha512" "$docker_conflict_line"
      read -r -a docker_pkgs <<< "$docker_pkg_line"
    else
      if (( ! compat_mode )); then
        check_docker_sources_suite_matches_host "$os_codename"
      fi
      if docker info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
        if [[ "$profile" == firmware ]] || docker compose version >/dev/null 2>&1; then
          docker_ready_now=1
        elif ((compat_mode)); then
          block "COMPATIBILITY_MODE: Docker Compose plugin is missing for existing Docker Engine; install/enable Docker Compose manually for your Linux distribution and rerun."
        else
          # Existing Docker Engine without Compose: only add pinned compose plugin if exact manifest docker-ce is installed.
          installed_ce="$(dpkg-query -W -f='${Status} ${Version}\n' docker-ce 2>/dev/null || true)"
          deb_arch="$(dpkg --print-architecture 2>/dev/null || true)"
          if read_docker_manifest "$ROOT" "$os_id" "$os_version_id" "$os_codename" "$deb_arch" docker_repo_uri docker_suite docker_component docker_gpg_url docker_gpg_sha256 docker_gpg_sha512 docker_gpg_fp docker_pkg_line docker_conflict_line &&
             [[ "$installed_ce" == "install ok installed "* ]]; then
            expected_ce=""
            for spec in $docker_pkg_line; do
              case "$spec" in
                docker-ce=*) expected_ce="${spec#docker-ce=}" ;;
                docker-compose-plugin=*) compose_spec="$spec" ;;
              esac
            done
            if [ "${installed_ce#install ok installed }" = "$expected_ce" ] && [ -n "${compose_spec:-}" ]; then
              check_docker_apt_safety "$docker_repo_uri" "$docker_suite" "$docker_component" "$docker_gpg_sha256" "$docker_gpg_sha512" "$docker_conflict_line"
              need_compose_pkg=1
              docker_pkgs=("$compose_spec")
            else
              block "Docker Compose plugin unavailable for existing Docker installation; install/enable Docker Compose without replacing your Docker Engine, then rerun."
            fi
          else
            block "Docker Compose plugin unavailable for existing Docker installation; install/enable Docker Compose without replacing your Docker Engine, then rerun."
          fi
        fi
      fi
    fi
  fi

  if ((need_codex)) || ((need_agy)) || ((need_node)) || ((need_codegraph)) || ((need_docker_pkg)); then
    command -v curl >/dev/null || packages+=(curl)
    command -v tar >/dev/null || packages+=(tar)
    command -v sha256sum >/dev/null || packages+=(coreutils)
  fi
  if ((need_node)) || ((need_codegraph)); then
    command -v gzip >/dev/null || packages+=(gzip)
  fi
  if ((need_docker_pkg)) || ((need_compose_pkg)); then
    [ -f /etc/ssl/certs/ca-certificates.crt ] || packages+=(ca-certificates)
  fi
  if ((compat_mode)) && (("${#packages[@]}")); then
    block "COMPATIBILITY_MODE: Missing required host archive/network utilities (${packages[*]}); automatic OS/APT package install is disabled without an approved OS manifest."
  fi

  image_plan=""
  cache_plan=""
  approved_images_and_caches=0
  cache_head="$(git -C "$ROOT" rev-parse HEAD)" || fail "Cannot read checkout revision"
  if [[ "$profile" == core ]]; then
    approved_images_and_caches=1
  elif ((docker_ready_now)) && { [ "$need_node" -eq 0 ] || [ ! -e "$ROOT/clients/web-dashboard/node_modules" ]; }; then
    image_plan="$(plan_pinned_images "$ROOT" "$profile")" || fail "Cannot prepare pinned image plan"
    cache_plan="$(python3 "$ROOT/scripts/harness_bootstrap.py" --repo "$ROOT" --profile "$profile" --cache-plan)" ||
      fail "Cannot prepare dependency cache plan"
    approved_images_and_caches=1
  fi

  printf '\nBootstrap plan (platform=%s %s, arch=%s, wsl2=%s, mode=%s):\n' \
    "${os_id:-unknown}" "${os_version_id:-rolling}" "$platform_arch" "$platform_wsl2" "$platform_status"
  if ((compat_mode)); then
    printf '  OS/APT packages: disabled in COMPATIBILITY_MODE (using existing host dependencies)\n'
  elif (("${#packages[@]}")); then
    printf '  sudo apt-get update; sudo apt-get install: %s\n' "${packages[*]}"
  else
    printf '  Core packages: already present\n'
  fi
  if ((need_codex)); then
    printf '  Codex %s: %s\n    SHA-256: %s\n    Install to: %s/.local/bin/codex (no sudo)\n' "$codex_version" "$codex_url" "$codex_sha256" "$HOME"
  elif [[ "$provider" != agy ]]; then
    printf '  Codex: already present; do not upgrade automatically\n'
  fi
  if ((need_agy)); then
    printf '  AGY %s: %s\n    SHA-256: %s\n    Install to: %s/.local/bin/agy (no sudo)\n' "$agy_version" "$agy_url" "$agy_sha256" "$HOME"
  elif [[ "$provider" != codex ]]; then
    printf '  AGY: already present; do not upgrade automatically\n'
  fi
  if ((need_node)); then
    printf '  Node.js %s (with bundled npm): %s\n    SHA-256: %s\n    Install to: %s/.local/share/lora-harness/%s + ~/.local/bin/{node,npm,npx} (no sudo)\n' \
      "$node_version_pin" "$node_url" "$node_sha256" "$HOME" "$node_top_dir"
  elif [[ "$profile" == backend || "$profile" == all ]]; then
    printf '  Node.js/npm: compatible host runtime already present; preserve existing version\n'
  fi
  if ((need_codegraph)); then
    printf '  CodeGraph %s (@colbymchenry/codegraph CLI, mandatory all profiles): %s\n    SHA-256: %s\n    Storage/Network: ~63 MB HTTPS download, ~160 MB extracted in %s/.local/share/lora-harness/codegraph-v%s-%s + ~/.local/bin/codegraph (no sudo; bundled Node runtime)\n' \
      "$cg_version" "$cg_url" "$cg_sha256" "$HOME" "$cg_version" "$cg_top_dir"
  else
    printf '  CodeGraph %s: compatible existing installation preserved (%s); do not upgrade automatically\n' \
      "$cg_existing_ver" "$cg_existing_bin"
  fi
  printf '  CodeGraph index: read-only check of %s/.codegraph (separate INDEX consent only if missing/stale)\n' "$ROOT"
  if ((need_docker_pkg)); then
    printf '  Docker Engine & Compose (official signed Ubuntu %s (%s) repo %s, key SHA-256 %s):\n    %s\n' "$os_version_id" "$os_codename" "$docker_repo_uri" "$docker_gpg_sha256" "${docker_pkgs[*]}"
    printf '    Auto-start: after INSTALL, will run sudo systemctl enable --now containerd.service docker.service (if systemd is active)\n'
    printf '    Privilege boundary: DOCKER_GROUP (root-equivalent) still requires separate confirmation; no chmod 666 or WSL restart\n'
  elif ((need_compose_pkg)); then
    printf '  Docker Compose plugin (pinned): %s\n' "${docker_pkgs[*]}"
  elif [[ "$profile" != core ]]; then
    printf '  Docker Engine/Compose: existing installation preserved\n'
  fi
  printf '  Profile: %s\n' "$profile"
  if ((approved_images_and_caches)); then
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
  else
    printf '  Docker pulls & cache hydration: will be planned with separate approval after Docker/Node runtime readiness\n'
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
    install_tarball_binary Codex codex "$codex_url" "$codex_sha256" "$codex_sha512" "$codex_member"
    hash -r
  fi
  if ((need_agy)); then
    install_tarball_binary AGY agy "$agy_url" "$agy_sha256" "$agy_sha512" "$agy_member"
    hash -r
  fi
  if ((need_node)); then
    install_node_runtime "$node_url" "$node_sha256" "$node_top_dir"
    hash -r
  fi
  if ((need_codegraph)); then
    install_codegraph_runtime "$cg_version" "$cg_url" "$cg_sha256" "$cg_top_dir"
    hash -r
  fi
  codegraph --version >/dev/null || block "BLOCKED_CODEGRAPH: CodeGraph version probe failed"
  ensure_codegraph_index "$ROOT" "$ROOT/scripts/harness_bootstrap.py"
  codegraph query --path "$ROOT" --limit 1 --json main >/dev/null ||
    block "BLOCKED_CODEGRAPH: CodeGraph read-only smoke query failed"
  if ((need_docker_pkg)) || ((need_compose_pkg)); then
    command -v sudo >/dev/null || fail "sudo unavailable"
    configure_docker_apt_and_install "$docker_repo_uri" "$docker_suite" "$docker_component" "$docker_gpg_url" "$docker_gpg_sha256" "$docker_gpg_sha512" "$docker_gpg_fp" "${docker_pkgs[@]}"
  fi
  if [[ "$profile" != core ]]; then
    ensure_docker_daemon_and_group "$need_docker_pkg"
    if [[ "$profile" == backend || "$profile" == all ]]; then
      docker compose version >/dev/null 2>&1 || block "Docker Compose plugin unavailable; inspect Docker installation and rerun"
    fi
  fi

  if ! ((approved_images_and_caches)); then
    image_plan="$(plan_pinned_images "$ROOT" "$profile")" || fail "Cannot prepare pinned image plan"
    cache_plan="$(python3 "$ROOT/scripts/harness_bootstrap.py" --repo "$ROOT" --profile "$profile" --cache-plan)" ||
      fail "Cannot prepare dependency cache plan"
    if [ -n "$image_plan" ] || [ -n "$cache_plan" ]; then
      printf '\nPost-runtime image & cache plan:\n'
      [ -n "$image_plan" ] && printf '  Docker pulls (repository-pinned tags):\n%s\n' "$image_plan"
      [ -n "$cache_plan" ] && printf '  Missing caches (tracked lockfiles at %s):\n%s\n' "$cache_head" "$cache_plan"
      confirm_action PULL "Approve these pinned pulls and cache hydrations" || fail "Cancelled before Docker pulls or cache hydration"
    fi
  fi

  # Revalidate the plan after approval; never pull a newly discovered version.
  if [[ "$profile" != core ]]; then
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

# Bootstrap provisioning helpers:
detect_linux_platform() {
  local os_release_path="${1:-/etc/os-release}"
  local line key val os_id="" version_id="" codename=""
  [ -f "$os_release_path" ] && [ -r "$os_release_path" ] ||
    fail "Linux os-release file missing or unreadable ($os_release_path)"
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    if [ -z "$line" ] || [[ "$line" == \#* ]] || [[ "$line" != *=* ]]; then
      continue
    fi
    key="${line%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    val="${line#*=}"
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"
    if [ "${#val}" -ge 2 ]; then
      if [[ "$val" == \"*\" ]] || [[ "$val" == \'*\' ]]; then
        val="${val:1:${#val}-2}"
      fi
    fi
    case "$key" in
      ID) os_id="${val,,}" ;;
      VERSION_ID) version_id="$val" ;;
      VERSION_CODENAME) codename="${val,,}" ;;
    esac
  done < "$os_release_path"
  [ -n "$os_id" ] ||
    fail "Invalid os-release ($os_release_path): missing ID"
  printf '%s|%s|%s\n' "$os_id" "$version_id" "$codename"
}

read_platform_detection() {
  local repo="$1" os_release_path="$2"
  local out_status="$3" out_os="$4" out_ver="$5" out_code="$6" out_arch="$7" out_deb="$8" out_wsl="$9" out_manifest="${10}" out_compat="${11}"
  local raw k v
  raw="$(python3 "$ROOT/scripts/harness_bootstrap.py" --repo "$repo" --detect-platform --os-release-path "$os_release_path")" || true
  [ -n "$raw" ] || return 1
  while IFS='=' read -r k v; do
    case "$k" in
      support_status) printf -v "${out_status?}" '%s' "$v" ;;
      os_id) printf -v "${out_os?}" '%s' "$v" ;;
      version_id) printf -v "${out_ver?}" '%s' "$v" ;;
      codename) printf -v "${out_code?}" '%s' "$v" ;;
      machine_arch) printf -v "${out_arch?}" '%s' "$v" ;;
      deb_arch) printf -v "${out_deb?}" '%s' "$v" ;;
      wsl2) printf -v "${out_wsl?}" '%s' "$v" ;;
      manifest_approved) printf -v "${out_manifest?}" '%s' "$v" ;;
      compatible) printf -v "${out_compat?}" '%s' "$v" ;;
    esac
  done <<< "$raw"
}

read_tool_manifest() {
  local repo="$1" tool="$2" arch="$3" out_ver="$4" out_url="$5" out_256="$6" out_512="$7" out_target="$8"
  local raw
  raw="$(python3 "$ROOT/scripts/harness_bootstrap.py" --repo "$repo" --manifest-tool "$tool" --arch "$arch")" || return 1
  {
    IFS= read -r "${out_ver?}"
    IFS= read -r "${out_url?}"
    IFS= read -r "${out_256?}"
    IFS= read -r "${out_512?}"
    IFS= read -r "${out_target?}"
  } <<< "$raw"
}

read_docker_manifest() {
  local repo="$1" os_id="$2" version_id="$3" codename="$4" arch="$5"
  local out_uri="$6" out_suite="$7" out_comp="$8" out_gpg_url="$9" out_gpg_256="${10}" out_gpg_512="${11}" out_gpg_fp="${12}" out_pkgs="${13}" out_conflicts="${14}"
  local raw
  raw="$(python3 "$ROOT/scripts/harness_bootstrap.py" --repo "$repo" --manifest-docker --os-id "$os_id" --version-id "$version_id" --codename "$codename" --arch "$arch")" || return 1
  {
    IFS= read -r "${out_uri?}"
    IFS= read -r "${out_suite?}"
    IFS= read -r "${out_comp?}"
    IFS= read -r "${out_gpg_url?}"
    IFS= read -r "${out_gpg_256?}"
    IFS= read -r "${out_gpg_512?}"
    IFS= read -r "${out_gpg_fp?}"
    IFS= read -r "${out_pkgs?}"
    IFS= read -r "${out_conflicts?}"
  } <<< "$raw"
}

detect_node_requirement() {
  local has_node=0 has_npm=0 ver
  command -v node >/dev/null 2>&1 && has_node=1
  command -v npm >/dev/null 2>&1 && has_npm=1
  if [ "$has_node" -eq 0 ] && [ "$has_npm" -eq 0 ]; then
    return 1
  fi
  if [ "$has_node" -ne "$has_npm" ]; then
    return 2
  fi
  ver="$(node --version 2>/dev/null || true)"
  if [[ "$ver" =~ ^v([0-9]+)\.[0-9]+\.[0-9]+$ ]] && (( BASH_REMATCH[1] >= 22 )) && npm --version >/dev/null 2>&1; then
    return 0
  fi
  return 2
}

install_tarball_binary() {
  local label="$1" bin_name="$2" url="$3" sha256="$4" sha512="$5" member="$6"
  local tmp staged
  tmp="$(mktemp -d)" || fail "Cannot create temporary download directory for $label"
  _BOOTSTRAP_TMP+=("$tmp")
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 3 --retry-delay 2 --connect-timeout 15 --max-time 300 -o "$tmp/archive.tar.gz" "$url" || fail "$label download failed"
  printf '%s  %s\n' "$sha256" "$tmp/archive.tar.gz" | sha256sum -c - >/dev/null || fail "$label SHA-256 checksum mismatch"
  if [ -n "$sha512" ]; then
    printf '%s  %s\n' "$sha512" "$tmp/archive.tar.gz" | sha512sum -c - >/dev/null || fail "$label SHA-512 checksum mismatch"
  fi
  tar -xOzf "$tmp/archive.tar.gz" "$member" > "$tmp/$bin_name" || fail "Unexpected $label archive layout"
  [ -s "$tmp/$bin_name" ] || fail "Empty $label binary"
  [ ! -L "$HOME/.local" ] && [ ! -L "$HOME/.local/bin" ] || fail "Refusing symlinked local install directory"
  mkdir -p -- "$HOME/.local/bin" || fail "Cannot create local bin"
  staged="$(mktemp "$HOME/.local/bin/.${bin_name}.XXXXXX")" || fail "Cannot stage $label binary"
  _BOOTSTRAP_TMP+=("$staged")
  install -m 0755 -- "$tmp/$bin_name" "$staged" || fail "Cannot stage $label executable"
  ln -T -- "$staged" "$HOME/.local/bin/$bin_name" || fail "Local $label path exists or cannot be published"
  rm -f -- "$staged" "$tmp/archive.tar.gz" "$tmp/$bin_name"
  rmdir -- "$tmp"
}

install_node_runtime() {
  local url="$1" sha256="$2" top_dir="$3"
  local tmp stage share_root="$HOME/.local/share/lora-harness" dest exe
  tmp="$(mktemp -d)" || fail "Cannot create temporary download directory for Node.js"
  _BOOTSTRAP_TMP+=("$tmp")
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 3 --retry-delay 2 --connect-timeout 15 --max-time 300 -o "$tmp/node.tar.gz" "$url" || fail "Node.js download failed"
  printf '%s  %s\n' "$sha256" "$tmp/node.tar.gz" | sha256sum -c - >/dev/null || fail "Node.js SHA-256 checksum mismatch"
  [ ! -L "$HOME/.local" ] && [ ! -L "$HOME/.local/bin" ] && [ ! -L "$HOME/.local/share" ] && [ ! -L "$share_root" ] ||
    fail "Refusing symlinked local install directory"
  mkdir -p -- "$HOME/.local/bin" "$share_root" || fail "Cannot create local Node directories"
  stage="$(mktemp -d "$share_root/.node-stage.XXXXXX")" || fail "Cannot create Node staging directory"
  _BOOTSTRAP_TMP+=("$stage")
  tar -xzf "$tmp/node.tar.gz" -C "$stage" || fail "Unexpected Node.js archive layout"
  for exe in node npm npx; do
    [ -f "$stage/$top_dir/bin/$exe" ] && [ -x "$stage/$top_dir/bin/$exe" ] || fail "Missing Node.js executable $exe in archive"
    [ ! -e "$HOME/.local/bin/$exe" ] && [ ! -L "$HOME/.local/bin/$exe" ] || fail "Local $exe path appeared during staging"
  done
  dest="$share_root/$top_dir"
  mv -T --no-clobber -- "$stage/$top_dir" "$dest" || fail "Node.js destination exists or cannot be published"
  for exe in node npm npx; do
    ln -s -- "$dest/bin/$exe" "$HOME/.local/bin/$exe" || fail "Cannot link $exe to ~/.local/bin"
  done
  rm -rf -- "$stage" "$tmp"
}

detect_codegraph_requirement() {
  local repo="${1:-$PWD}" ver major minor patch status_json
  if ! command -v codegraph >/dev/null 2>&1; then
    return 1
  fi
  ver="$(codegraph --version 2>/dev/null || true)"
  ver="${ver#"${ver%%[![:space:]]*}"}"
  ver="${ver%"${ver##*[![:space:]]}"}"
  if [[ ! "$ver" =~ ^v?([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    return 2
  fi
  major="${BASH_REMATCH[1]}"
  minor="${BASH_REMATCH[2]}"
  patch="${BASH_REMATCH[3]}"
  if [ "$major" -ne 1 ] || [ "$minor" -lt 6 ] || { [ "$minor" -eq 6 ] && [ "$patch" -lt 2 ]; }; then
    return 2
  fi
  status_json="$(codegraph status "$repo" --json 2>/dev/null || true)"
  if [[ "$status_json" != *'"initialized":'* ]] ||
     [[ "$status_json" != *'"version":'* ]] ||
     [[ "$status_json" != *'"projectPath":'* ]] ||
     [[ "$status_json" != *'"indexPath":'* ]]; then
    return 2
  fi
  return 0
}

install_codegraph_runtime() {
  local version="$1" url="$2" sha256="$3" top_dir="$4"
  local tmp stage share_root="$HOME/.local/share/lora-harness" dest
  tmp="$(mktemp -d)" || fail "Cannot create temporary download directory for CodeGraph"
  _BOOTSTRAP_TMP+=("$tmp")
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 3 --retry-delay 2 --connect-timeout 15 --max-time 300 -o "$tmp/codegraph.tar.gz" "$url" || fail "CodeGraph download failed"
  printf '%s  %s\n' "$sha256" "$tmp/codegraph.tar.gz" | sha256sum -c - >/dev/null || fail "CodeGraph SHA-256 checksum mismatch"
  [ ! -L "$HOME/.local" ] && [ ! -L "$HOME/.local/bin" ] && [ ! -L "$HOME/.local/share" ] && [ ! -L "$share_root" ] ||
    fail "Refusing symlinked local install directory"
  mkdir -p -- "$HOME/.local/bin" "$share_root" || fail "Cannot create local CodeGraph directories"
  stage="$(mktemp -d "$share_root/.codegraph-stage.XXXXXX")" || fail "Cannot create CodeGraph staging directory"
  _BOOTSTRAP_TMP+=("$stage")
  tar -xzf "$tmp/codegraph.tar.gz" -C "$stage" || fail "Unexpected CodeGraph archive layout"
  [ -f "$stage/$top_dir/bin/codegraph" ] && [ ! -L "$stage/$top_dir/bin/codegraph" ] && [ -x "$stage/$top_dir/bin/codegraph" ] ||
    fail "Missing CodeGraph executable $top_dir/bin/codegraph in archive"
  [ ! -e "$HOME/.local/bin/codegraph" ] && [ ! -L "$HOME/.local/bin/codegraph" ] ||
    fail "Local codegraph path appeared during staging"
  dest="$share_root/codegraph-v${version}-${top_dir}"
  mv -T --no-clobber -- "$stage/$top_dir" "$dest" || fail "CodeGraph destination exists or cannot be published"
  ln -s -- "$dest/bin/codegraph" "$HOME/.local/bin/codegraph" || fail "Cannot link codegraph to ~/.local/bin"
  rm -rf -- "$stage" "$tmp"
}

ensure_codegraph_index() {
  local repo="$1" harness_py="$2"
  local status_json eval_out cg_state cg_detail
  [ ! -L "$repo/.codegraph" ] || block "BLOCKED_CODEGRAPH: symlinked $repo/.codegraph is not allowed"
  git -C "$repo" check-ignore -q .codegraph/ || block "BLOCKED_CODEGRAPH: .codegraph/ must be gitignored in $repo"
  status_json="$(codegraph status "$repo" --json 2>/dev/null || true)"
  eval_out="$(printf '%s' "$status_json" | python3 "$harness_py" --repo "$repo" --codegraph-check)" ||
    block "BLOCKED_CODEGRAPH: cannot evaluate CodeGraph status"
  {
    IFS= read -r cg_state
    IFS= read -r cg_detail
  } <<< "$eval_out"
  case "$cg_state" in
    READY)
      printf 'CodeGraph index: %s (reused without mutation)\n' "$cg_detail"
      return 0
      ;;
    WRONG_ROOT|INVALID_TOOL|INCOMPATIBLE_VERSION)
      block "BLOCKED_CODEGRAPH: $cg_detail"
      ;;
    INDEX_MISSING)
      printf '\nCodeGraph index missing for %s.\n  Storage/side effects: creates gitignored .codegraph/ local SQLite cache (~40-60 MB); tracked source and working-tree edits are untouched.\n' "$repo"
      confirm_action INDEX "Build CodeGraph index for $repo" ||
        block "BLOCKED_CODEGRAPH: CodeGraph index initialization declined; run 'codegraph init -y $repo' or rerun bootstrap."
      codegraph init -y "$repo" || fail "CodeGraph index initialization failed"
      ;;
    INDEX_STALE)
      printf '\nCodeGraph index stale for %s (%s).\n  Updates gitignored .codegraph/ cache only; working-tree changes are preserved.\n' "$repo" "$cg_detail"
      confirm_action INDEX "Sync CodeGraph index for $repo" ||
        block "BLOCKED_CODEGRAPH: CodeGraph index sync declined; run 'codegraph sync $repo' or rerun bootstrap."
      codegraph sync "$repo" || fail "CodeGraph index sync failed"
      ;;
    INDEX_INCOMPLETE|COVERAGE_EMPTY|UNSUPPORTED_COVERAGE)
      printf '\nCodeGraph index requires rebuild for %s (%s).\n  Rebuilds gitignored .codegraph/ cache only; working-tree changes are preserved.\n' "$repo" "$cg_detail"
      confirm_action INDEX "Rebuild CodeGraph index for $repo" ||
        block "BLOCKED_CODEGRAPH: CodeGraph index rebuild declined; run 'codegraph index $repo' or rerun bootstrap."
      codegraph index "$repo" || fail "CodeGraph index rebuild failed"
      ;;
    *)
      block "BLOCKED_CODEGRAPH: unexpected CodeGraph state '$cg_state'"
      ;;
  esac
  status_json="$(codegraph status "$repo" --json 2>/dev/null || true)"
  eval_out="$(printf '%s' "$status_json" | python3 "$harness_py" --repo "$repo" --codegraph-check)" ||
    block "BLOCKED_CODEGRAPH: cannot verify CodeGraph status after indexing"
  {
    IFS= read -r cg_state
    IFS= read -r cg_detail
  } <<< "$eval_out"
  [ "$cg_state" = "READY" ] || block "BLOCKED_CODEGRAPH: $cg_detail"
  printf 'CodeGraph index: %s\n' "$cg_detail"
}

_validate_docker_sources_stanza() {
  local sources_file="$1" expected_suite="$2" expected_uri="$3" expected_component="$4" expected_keyring="$5"
  local suites_val="$6" uris_val="$7" comps_val="$8" signed_val="$9"
  local tok_count=0 tok_item u_norm
  if [ -z "$suites_val" ]; then
    block "Existing $sources_file stanza is missing Suites:; inspect it rather than overwriting."
  fi
  for tok_item in $suites_val; do
    tok_count=$((tok_count + 1))
    if [ "$tok_item" != "$expected_suite" ]; then
      block "Existing $sources_file uses Docker APT suite '$tok_item' instead of host suite '$expected_suite' (mixed or mismatched suites are blocked); inspect it rather than overwriting."
    fi
  done
  if [ "$tok_count" -eq 0 ]; then
    block "Existing $sources_file stanza has empty Suites:; inspect it rather than overwriting."
  fi
  if [ -n "$expected_uri" ]; then
    tok_count=0
    for tok_item in $uris_val; do
      tok_count=$((tok_count + 1))
      u_norm="${tok_item%/}"
      if [ "$u_norm" != "${expected_uri%/}" ]; then
        block "Existing $sources_file differs from pinned Docker repository URI '$expected_uri'; inspect it rather than overwriting."
      fi
    done
    if [ "$tok_count" -eq 0 ]; then
      block "Existing $sources_file stanza is missing URIs:; inspect it rather than overwriting."
    fi
  fi
  if [ -n "$expected_component" ]; then
    tok_count=0
    for tok_item in $comps_val; do
      tok_count=$((tok_count + 1))
      if [ "$tok_item" != "$expected_component" ]; then
        block "Existing $sources_file differs from pinned Docker component '$expected_component'; inspect it rather than overwriting."
      fi
    done
    if [ "$tok_count" -eq 0 ]; then
      block "Existing $sources_file stanza is missing Components:; inspect it rather than overwriting."
    fi
  fi
  if [ -n "$expected_keyring" ]; then
    signed_val="${signed_val#"${signed_val%%[![:space:]]*}"}"
    signed_val="${signed_val%"${signed_val##*[![:space:]]}"}"
    if [ "$signed_val" != "$expected_keyring" ]; then
      block "Existing $sources_file Signed-By differs from pinned '$expected_keyring'; inspect it rather than overwriting."
    fi
  fi
}

_validate_docker_sources_deb822() {
  local sources_file="$1" expected_suite="$2" expected_uri="${3:-}" expected_component="${4:-}" expected_keyring="${5:-}"
  local line trimmed key val current_key=""
  local stanza_count=0 has_fields=0
  local st_suites="" st_uris="" st_components="" st_signed_by="" st_seen_keys=" "

  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    trimmed="${line#"${line%%[![:space:]]*}"}"
    if [[ "$trimmed" == \#* ]]; then
      continue
    fi
    if [ -z "$trimmed" ]; then
      if [ "$has_fields" -eq 1 ]; then
        stanza_count=$((stanza_count + 1))
        _validate_docker_sources_stanza "$sources_file" "$expected_suite" "$expected_uri" "$expected_component" "$expected_keyring" \
          "$st_suites" "$st_uris" "$st_components" "$st_signed_by"
        has_fields=0
        current_key=""
        st_suites=""
        st_uris=""
        st_components=""
        st_signed_by=""
        st_seen_keys=" "
      fi
      continue
    fi
    if [[ "$line" =~ ^[[:space:]]+ ]]; then
      if [ -z "$current_key" ]; then
        block "Existing $sources_file has malformed DEB822 continuation line; inspect it rather than overwriting."
      fi
      val="$trimmed"
      case "$current_key" in
        suites) st_suites="$st_suites $val" ;;
        uris) st_uris="$st_uris $val" ;;
        components) st_components="$st_components $val" ;;
        signed-by) st_signed_by="$st_signed_by $val" ;;
      esac
      continue
    fi
    if [[ ! "$line" =~ ^([A-Za-z0-9-]+):[[:space:]]*(.*)$ ]]; then
      block "Existing $sources_file has malformed DEB822 line; inspect it rather than overwriting."
    fi
    key="${BASH_REMATCH[1],,}"
    val="${BASH_REMATCH[2]}"
    val="${val%"${val##*[![:space:]]}"}"
    if [[ "$st_seen_keys" == *" $key "* ]]; then
      block "Existing $sources_file has duplicate DEB822 field '$key' in stanza; inspect it rather than overwriting."
    fi
    st_seen_keys="${st_seen_keys}${key} "
    has_fields=1
    current_key="$key"
    case "$key" in
      suites) st_suites="$val" ;;
      uris) st_uris="$val" ;;
      components) st_components="$val" ;;
      signed-by) st_signed_by="$val" ;;
    esac
  done < "$sources_file"

  if [ "$has_fields" -eq 1 ]; then
    stanza_count=$((stanza_count + 1))
    _validate_docker_sources_stanza "$sources_file" "$expected_suite" "$expected_uri" "$expected_component" "$expected_keyring" \
      "$st_suites" "$st_uris" "$st_components" "$st_signed_by"
  fi
  if [ "$stanza_count" -eq 0 ]; then
    block "Existing $sources_file contains no valid APT stanzas (comments-only or empty); inspect it rather than overwriting."
  fi
}

check_docker_sources_suite_matches_host() {
  local expected_suite="$1" sources_dir="${2:-/etc/apt/sources.list.d}"
  if [ -e "$sources_dir/docker.list" ] || [ -L "$sources_dir/docker.list" ]; then
    block "Legacy $sources_dir/docker.list exists; inspect it rather than overwriting."
  fi
  if [ ! -e "$sources_dir/docker.sources" ] && [ ! -L "$sources_dir/docker.sources" ]; then
    return 0
  fi
  if [ ! -f "$sources_dir/docker.sources" ] || [ -L "$sources_dir/docker.sources" ] || [ ! -r "$sources_dir/docker.sources" ]; then
    block "Existing $sources_dir/docker.sources is unreadable, symlinked or non-regular; inspect it rather than overwriting."
  fi
  _validate_docker_sources_deb822 "$sources_dir/docker.sources" "$expected_suite"
}

verify_docker_gpg_key() {
  local key_path="$1" gpg_sha256="$2" gpg_sha512="$3" gpg_fp="${4:-}" label="${5:-Docker GPG key}"
  local actual_sha actual_sha512
  actual_sha="$(sha256sum "$key_path" | awk '{print $1}')"
  [ "$actual_sha" = "$gpg_sha256" ] ||
    block "$label SHA-256 checksum mismatch."
  if [ -n "$gpg_sha512" ]; then
    actual_sha512="$(sha512sum "$key_path" | awk '{print $1}')"
    [ "$actual_sha512" = "$gpg_sha512" ] ||
      block "$label SHA-512 checksum mismatch."
  fi
  if [ -n "$gpg_fp" ] && command -v gpg >/dev/null 2>&1; then
    gpg --show-keys --with-colons "$key_path" 2>/dev/null | grep -Fq "fpr:::::::::$gpg_fp:" ||
      fail "$label fingerprint mismatch"
  fi
}

check_docker_apt_safety() {
  local repo_uri="$1" suite="$2" component="$3" gpg_sha256="$4" gpg_sha512="$5" conflicts="$6"
  local pkg status
  for pkg in $conflicts; do
    status="$(dpkg-query -W -f='${Status}\n' "$pkg" 2>/dev/null || true)"
    if [ "$status" = "install ok installed" ]; then
      block "Conflicting package '$pkg' is installed; remove conflicting packages manually per https://docs.docker.com/engine/install/ubuntu/ before running bootstrap."
    fi
  done
  if [ -e /etc/apt/sources.list.d/docker.list ] || [ -L /etc/apt/sources.list.d/docker.list ]; then
    block "Legacy /etc/apt/sources.list.d/docker.list exists; inspect it rather than overwriting."
  fi
  if [ -e /etc/apt/keyrings/docker.asc ] || [ -L /etc/apt/keyrings/docker.asc ]; then
    [ -f /etc/apt/keyrings/docker.asc ] && [ ! -L /etc/apt/keyrings/docker.asc ] && [ -r /etc/apt/keyrings/docker.asc ] ||
      block "Existing /etc/apt/keyrings/docker.asc is unreadable, symlinked or non-regular; inspect it rather than overwriting."
    verify_docker_gpg_key /etc/apt/keyrings/docker.asc "$gpg_sha256" "$gpg_sha512" "" "Existing /etc/apt/keyrings/docker.asc"
  fi
  if [ -e /etc/apt/sources.list.d/docker.sources ] || [ -L /etc/apt/sources.list.d/docker.sources ]; then
    [ -f /etc/apt/sources.list.d/docker.sources ] && [ ! -L /etc/apt/sources.list.d/docker.sources ] && [ -r /etc/apt/sources.list.d/docker.sources ] ||
      block "Existing /etc/apt/sources.list.d/docker.sources is unreadable, symlinked or non-regular; inspect it rather than overwriting."
    _validate_docker_sources_deb822 /etc/apt/sources.list.d/docker.sources "$suite" "$repo_uri" "$component" "/etc/apt/keyrings/docker.asc"
  fi
}

configure_docker_apt_and_install() {
  local repo_uri="$1" suite="$2" component="$3" gpg_url="$4" gpg_sha256="$5" gpg_sha512="$6" gpg_fp="$7"
  shift 7
  local tmp arch
  if [ ! -e /etc/apt/keyrings/docker.asc ]; then
    tmp="$(mktemp -d)" || fail "Cannot create temporary directory for Docker GPG key"
    _BOOTSTRAP_TMP+=("$tmp")
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 3 --retry-delay 2 --connect-timeout 15 --max-time 60 -o "$tmp/docker.asc" "$gpg_url" ||
      fail "Docker GPG key download failed"
    verify_docker_gpg_key "$tmp/docker.asc" "$gpg_sha256" "$gpg_sha512" "$gpg_fp" "Docker GPG key"
    sudo install -m 0755 -d /etc/apt/keyrings || fail "Cannot create /etc/apt/keyrings"
    sudo install -m 0644 -- "$tmp/docker.asc" /etc/apt/keyrings/docker.asc || fail "Cannot install Docker GPG key"
    rm -rf -- "$tmp"
  fi
  if [ ! -e /etc/apt/sources.list.d/docker.sources ]; then
    arch="$(dpkg --print-architecture)"
    printf 'Types: deb\nURIs: %s\nSuites: %s\nComponents: %s\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/docker.asc\n' \
      "$repo_uri" "$suite" "$component" "$arch" | sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null ||
      fail "Cannot write /etc/apt/sources.list.d/docker.sources"
  fi
  sudo apt-get update || fail "apt update failed for Docker repository"
  sudo apt-get install -y -- "$@" || fail "Pinned Docker package installation failed"
}

ensure_docker_daemon_and_group() {
  local auto_start_daemon="${1:-0}"
  if docker info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
    return 0
  fi
  if [ "$(ps -p 1 -o comm= 2>/dev/null || true)" = "systemd" ] && command -v systemctl >/dev/null 2>&1; then
    if ! systemctl is-active --quiet docker 2>/dev/null; then
      if [ "$auto_start_daemon" -ne 1 ]; then
        confirm_action DAEMON "Start and enable containerd.service and docker.service via systemd" ||
          block "Docker daemon is not running; start it manually or approve systemd service activation."
      else
        printf 'Starting and enabling containerd.service and docker.service via systemd (approved in INSTALL plan)...\n'
      fi
      command -v sudo >/dev/null || fail "sudo unavailable"
      sudo systemctl enable --now containerd.service docker.service ||
        fail "Failed to start Docker systemd service"
    fi
  fi
  if docker info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
    return 0
  fi
  if [ -S /var/run/docker.sock ]; then
    if ! id -nG "$USER" | tr ' ' '\n' | grep -Fxq docker; then
      printf 'Notice: adding %s to the docker group grants root-equivalent access to the Docker daemon (never chmod 666 /var/run/docker.sock).\n' "$USER" >&2
      confirm_action DOCKER_GROUP "Add $USER to the root-equivalent docker group" ||
        block "Docker socket requires group membership or rootless/Desktop access; rerun after granting access."
      command -v sudo >/dev/null || fail "sudo unavailable"
      sudo usermod -aG docker "$USER" || fail "Failed to add $USER to docker group"
      block "Added $USER to the docker group. Open a new login shell / WSL terminal (or run 'newgrp docker') without auto-restarting WSL, then rerun: bash scripts/setup_harness.sh --bootstrap"
    fi
    if ! id -nG | tr ' ' '\n' | grep -Fxq docker; then
      block "User $USER is in the docker group, but this shell session lacks active group membership. Open a new login shell / WSL terminal and rerun: bash scripts/setup_harness.sh --bootstrap"
    fi
  fi
  block "Docker daemon is inaccessible without sudo. Check Docker service/Desktop integration and socket permissions, then rerun."
}
# End bootstrap provisioning helpers.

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
--bootstrap: interactive Linux core/provider provisioning (Ubuntu 24.04/26.04 manifest + Linux compatibility mode) + pinned image pulls + profile diagnostics (standalone flag).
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
