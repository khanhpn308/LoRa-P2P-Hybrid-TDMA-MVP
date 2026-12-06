# ESP32 Gateway & Sensor Node Prebuilt Full-Flash & Provisioning Guide

This guide documents the host-side provisioning and flashing workflow for ESP32-WROOM-32E devices using the unified CLI entrypoint [`tools/provisioning/flash_provision.py`](../../tools/provisioning/flash_provision.py) and its underlying role-isolated tools ([`provision_gateway.py`](../../tools/provisioning/provision_gateway.py) and [`provision_node.py`](../../tools/provisioning/provision_node.py)).

> [!IMPORTANT]
> - **Prebuilt binaries only (never invokes `idf.py build`):** Build firmware separately with ESP-IDF v6.1 (`idf.py build`) before running provisioning. The CLI fails closed if `flasher_args.json` or any required binary (`bootloader.bin`, `partition-table.bin`, application `.bin`) is missing.
> - **Strict Role Isolation (`DEC-SEC-01`):** The Gateway workflow provisions ONLY mTLS certificates (`nvs_tls`) and never generates, imports, or handles `K_JOIN` or `nvs_sec`.
> - **Anti-Overwrite Protection (`DEC-SEC-06`):** Before provisioning a Sensor Node, the CLI reads back the on-chip NVS partition via `esptool read_flash` and inspects `nvs_sec`. If valid `K_JOIN` credentials are already present, `nvs_sec` (including monotonic `JOIN_COUNTER`) is preserved and only firmware segments are flashed unless `--force-reprovision` is explicitly passed.
> - **No Hardcoded Hosts or Credentials:** All `scp` parameters, backend URLs, and bearer tokens must be passed via CLI flags or environment variables. Never commit keys, certificates, or `.bin` NVS artifacts to Git.

---

## 1. Prerequisites

1. Prebuilt ESP-IDF v6.1 firmware artifacts:
   - Gateway: `firmware/gateway_master/build/` (containing `flasher_args.json`, `bootloader/bootloader.bin`, `partition_table/partition-table.bin`, and `gateway_master.bin`).
   - Sensor Node: `firmware/sensor_node/build/` (containing `flasher_args.json`, `bootloader/bootloader.bin`, `partition_table/partition-table.bin`, and `sensor_node.bin`).
2. Host tools:
   - Python 3.10+
   - `esptool.py` (from PATH, `IDF_PATH`, `~/.espressif/python_env`, or `--esptool-path`)
   - `openssl` (for Gateway X.509 Subject CN, public-key pair, and CA chain verification)
   - `scp` (only when pulling Gateway certificates remotely via `--scp-host` / `GATEWAY_SCP_HOST`)

---

## 2. Unified CLI Architecture

| Subcommand | Underlying Owner | NVS Namespace | Protection & Validation |
|---|---|---|---|
| `flash_provision.py gateway` | `tools/provisioning/provision_gateway.py` | `nvs_tls` | PEM validation, OpenSSL CN == `--gateway-id`, cert/key pair & CA verification, parameterized `scp` (`shell=False`, `0700`/`0600`), single-shot full-flash |
| `flash_provision.py node` | `tools/provisioning/provision_node.py` | `nvs_sec` | `esptool read_flash` + NVS v2 inspection (`DEC-SEC-06`), CSPRNG 256-bit `K_JOIN`, Backend `POST /api/v1/devices/provision` (409 fail-closed), single-shot full-flash |

Shared prebuilt full-flash resolution enforces:
- Strict allowlist on `flasher_args.json` `write_flash_args` (`--flash_mode`, `--flash_size`, `--flash_freq`) and `extra_esptool_args` (`chip`, `before`, `after`).
- Rejection of parent traversal (`..`), absolute paths in `flasher_args.json`, symlink escapes outside `--build-dir`, and leading-`-` option injection.
- Overlap checking across all firmware segments and against the reserved NVS partition range `[nvs_offset, nvs_offset + nvs_size)`.

---

## 3. Gateway Master Workflow (`gateway`)

The entrypoint [`tools/provisioning/flash_provision.py`](../../tools/provisioning/flash_provision.py) is directly executable (`chmod +x`) and supports 1-command provisioning via `-e` / `--env-file` (or `PROVISION_ENV_FILE`), short flags (`-g` / `--gateway-id`, `-p` / `--port`, `-b` / `--build-dir`, `-e` / `--env-file`), local `--cert-dir`, and single-root `--scp-remote-secrets-dir`.

**Option precedence (strict, fail-closed):** `CLI > environment variable > --env-file > default`
- Serial port order: `-p`/`--port` > `PROVISION_PORT` > `ESPPORT` > `--env-file` (`PROVISION_PORT` > `ESPPORT`).
- `--env-file` is parsed strictly as `KEY=VALUE` (allowlisted keys only, regular non-symlink UTF-8 file `<= 64 KiB`, zero shell evaluation/expansion, and `PROVISION_ENV_FILE` is disallowed inside env files).
- Safe `~/` handling: `--scp-identity` expands `~/...` locally (rejecting `~`, `~otheruser/...`, `..`, and symlinks); `--scp-remote-*` normalizes `~/...` relative to remote `$HOME` (rejecting `~`, `~otheruser/...`, `~//...`, `..`, and leading `-`).

### 3.1 One-Command Setup with `.env.gateway` (Recommended)

Create a local, gitignored `.env.gateway` file (use placeholders below; **never** commit `.env*` files, private keys, or secrets to Git):

```dotenv
# Placeholder-only Gateway provisioning template (choose EITHER SCP OR local GATEWAY_CERT_DIR)
GATEWAY_ID=gw-a
PROVISION_PORT=/dev/ttyUSB0
GATEWAY_BUILD_DIR=firmware/gateway_master/build

# Option 1: Fetch mTLS bundle via parameterized SCP (single root with broker/ + clients/)
GATEWAY_SCP_HOST=<BROKER_SCP_HOST>
GATEWAY_SCP_USER=<SCP_USER>
GATEWAY_SCP_PORT=22
GATEWAY_SCP_IDENTITY=~/.ssh/<DEPLOY_KEY>
GATEWAY_SCP_REMOTE_SECRETS_DIR=~/deploy/secrets

# Option 2 (alternative to SCP): Local certificate directory (broker/+clients/ or flat layout)
# GATEWAY_CERT_DIR=deploy/secrets
```

Run offline dry-run verification or 1-command full-flash:

```bash
# Offline dry-run (validates env file, paths/SCP config, and prebuilt build/ without USB or network)
./tools/provisioning/flash_provision.py gateway -e .env.gateway --dry-run

# 1-command full-flash + mTLS NVS provisioning
./tools/provisioning/flash_provision.py gateway -e .env.gateway

# Override gateway ID, serial port, or build directory on the fly via CLI (CLI > env > --env-file)
./tools/provisioning/flash_provision.py gateway -e .env.gateway -g gw-b -p /dev/ttyUSB1 -b firmware/gateway_master/build

# Or select the env file via environment variable
PROVISION_ENV_FILE=.env.gateway ./tools/provisioning/flash_provision.py gateway --dry-run
```

### 3.2 Local `--cert-dir` & Explicit Local Certificate Flags

When SCP is not configured, `--cert-dir` (or `GATEWAY_CERT_DIR`) automatically resolves either:
- **Structured layout:** `<cert-dir>/broker/ca.crt` + `<cert-dir>/clients/<gw-id>.{crt,key}`
- **Flat layout:** `<cert-dir>/ca.crt` + `<cert-dir>/<gw-id>.{crt,key}`

If both layouts exist simultaneously, or any file/directory is a symlink or missing, the tool fails closed.

```bash
# Dry-run with local --cert-dir (structured or flat)
./tools/provisioning/flash_provision.py gateway \
  -g gw-a \
  --cert-dir deploy/secrets \
  -b firmware/gateway_master/build \
  --dry-run

# Backward-compatible explicit local certificate files
python3 tools/provisioning/flash_provision.py gateway \
  --gateway-id gw-a \
  --ca-cert deploy/secrets/broker/ca.crt \
  --client-cert deploy/secrets/clients/gw-a.crt \
  --client-key deploy/secrets/clients/gw-a.key \
  --build-dir firmware/gateway_master/build \
  --dry-run
```

### 3.3 Parameterized `scp` Environment & Full-Flash Details

```bash
export GATEWAY_SCP_HOST="<BROKER_SCP_HOST>"
export GATEWAY_SCP_USER="<SCP_USER>"
export GATEWAY_SCP_PORT="22"
export GATEWAY_SCP_IDENTITY="~/.ssh/<DEPLOY_KEY>"
export GATEWAY_SCP_REMOTE_SECRETS_DIR="~/deploy/secrets"

# Offline dry-run (no network scp or esptool)
./tools/provisioning/flash_provision.py gateway -g gw-a -b firmware/gateway_master/build --dry-run

# Full-flash + mTLS provisioning to ESP32 Gateway
./tools/provisioning/flash_provision.py gateway -g gw-a -b firmware/gateway_master/build -p /dev/ttyUSB0
```

- `--scp-remote-secrets-dir` (`GATEWAY_SCP_REMOTE_SECRETS_DIR`) derives `<root>/broker/ca.crt` and `<root>/clients/<gw-id>.{crt,key}`; `--scp-remote-ca-dir` and `--scp-remote-client-dir` can still override either path individually. Combining `--scp-remote-secrets-dir` with flat `--scp-remote-dir` fails closed as ambiguous.
- When using `scp`, the tool transfers exactly three explicit files (`ca.crt`, `<gw-id>.crt`, `<gw-id>.key`) with `shell=False` and `--` option termination (no wildcards).
- Target directory permissions are set to `0700` and `<gw-id>.key` to `0600`.
- OpenSSL checks Subject CN == `--gateway-id`, cert/key public-key match, and CA signature before NVS synthesis.
- `bootloader.bin` (`0x1000`), `partition-table.bin` (`0x8000`), synthesized `nvs_tls` (`0x9000`), and `gateway_master.bin` (`0x10000`) are flashed in a single sorted `esptool write_flash` invocation.
- Private key memory buffers are zeroized (`zeroize_memory`) and temporary NVS / downloaded key files are overwritten with zeroes (`secure_wipe_file`) in `finally`.

See [`docs/deploy/gateway-mtls-provisioning.md`](gateway-mtls-provisioning.md) for PKI generation and Mosquitto ACL details.

---

## 4. Sensor Node Workflow (`node`)

`tools/provisioning/flash_provision.py` is executable (`+x`), supports short flags (`-p`, `-b`, `-u`, `-n`, `-e`), environment variables, an allowlisted gitignored `--env-file`, and lazy automatic Backend login (`POST /api/v1/auth/login`) so a single command handles blank-node provisioning and repeat firmware upgrades without manual `curl`/`jq` steps.

### 4.1 Dry-Run Verification (Offline, No USB Hardware)

```bash
./tools/provisioning/flash_provision.py node \
  --dry-run \
  --mock-backend \
  --mac 001122334455 \
  -b firmware/sensor_node/build
```

### 4.2 Concise 1-Command Workflows

#### Option A: One-Time Local `.env.provision` (Recommended for Repeated Bench Flashing)

`.gitignore` already ignores `.env.*` (except `.env.example`). Create a local `chmod 600` `.env.provision` file (**never commit credentials to Git**):

```bash
cat <<'EOF' > .env.provision
PROVISION_BACKEND_URL=https://<BACKEND_HOST>
PROVISION_USERNAME=<ADMIN_USER>
PROVISION_PASSWORD=<ADMIN_PASSWORD>
# Or use PROVISION_TOKEN=<ADMIN_BEARER_TOKEN> instead of username/password
PROVISION_NETWORK_ID=1
PROVISION_BUILD_DIR=firmware/sensor_node/build
PROVISION_PORT=/dev/ttyUSB0
# Optional: disable esptool RAM stub flasher for WSL2 vhci_hcd / CH340 compatibility (default: false)
# PROVISION_NO_STUB=1
EOF
chmod 600 .env.provision
```

Then flash/provision with a single command (pass `-p` to override port on demand):

```bash
./tools/provisioning/flash_provision.py node -e .env.provision
```

#### Option B: Ad-Hoc 1-Command Workflow (Interactive Hidden Password Prompt)

No `curl`/`jq`, no `--password` CLI flag (forbidden so secrets never enter shell history or `ps`), and no token echoed to terminal:

```bash
./tools/provisioning/flash_provision.py node \
  -p /dev/ttyUSB0 \
  -b firmware/sensor_node/build \
  --backend-url "https://<BACKEND_HOST>" \
  -u "<ADMIN_USER>"
```

When `--token` / `PROVISION_TOKEN` is omitted and the node actually needs provisioning, the CLI prompts silently via `getpass` on an interactive TTY (or reads a single line via `--password-stdin`, or uses `PROVISION_PASSWORD`), authenticates against `POST /api/v1/auth/login`, and passes the short-lived Bearer token directly to `POST /api/v1/devices/provision` before zeroizing memory buffers.

#### Option C: Pre-Issued Bearer Token (`--token` / `PROVISION_TOKEN`)

```bash
export PROVISION_TOKEN="<ADMIN_BEARER_TOKEN>"

./tools/provisioning/flash_provision.py node \
  -p /dev/ttyUSB0 \
  -b firmware/sensor_node/build \
  --backend-url "https://<BACKEND_HOST>" \
  -n 1
```

### 4.3 Precedence, Short Flags, Env Vars & Transport Security

- **Configuration precedence:** `CLI flags > environment variables > --env-file > defaults`.
  - Explicitly passing a CLI flag (even if its value matches the default, e.g. `-n 1` or `--backend-url http://localhost:8080`) always overrides env vars and `--env-file`.
- **Short flags:** `-p` (`--port`), `-b` (`--build-dir`), `-u` (`--username`), `-n` (`--network-id`), `-e` (`--env-file`).
- **Supported env vars & `--env-file` allowlist:**
  - `PROVISION_BACKEND_URL`, `PROVISION_TOKEN`, `PROVISION_USERNAME`, `PROVISION_PASSWORD`, `PROVISION_NETWORK_ID`, `PROVISION_PORT` (takes precedence over `ESPPORT`), `ESPPORT`, `PROVISION_BUILD_DIR`, `PROVISION_FIRMWARE_BIN`, `PROVISION_NO_STUB` (fail-closed boolean: `1`/`true`/`yes`/`on` or `0`/`false`/`no`/`off`; default `false`).
  - `PROVISION_ENV_FILE` (environment variable fallback when `-e` / `--env-file` is omitted).
  - `--env-file` is fail-closed: rejects symlinks, parent traversal (`..`), leading-`-` filenames, malformed lines, non-allowlisted keys, and performs zero shell expansion.
- **Fail-closed transport security for credentials & device keys:**
  - Both Backend auto-login (`POST /api/v1/auth/login`) and device registration (`POST /api/v1/devices/provision`, carrying `--token` and `K_JOIN`) allow `https://` and loopback `http://` (`localhost`, `127.0.0.0/8`, `::1`).
  - Sending credentials or `K_JOIN` over non-loopback `http://` is **rejected fail-closed** (before any password prompt) unless `--allow-insecure-http` is explicitly passed (emits a warning; not recommended). Embedded credentials in URLs (`https://user:pass@...`) and all HTTP `3xx` redirects are always rejected fail-closed.
- **Blank-node lifecycle:**
  1. Validates prebuilt firmware binaries (`-b` / `--build-dir` or explicit `--bootloader-bin` + `--partition-table-bin` + `--firmware-bin`).
  2. Reads existing NVS partition via `esptool read_flash` into a `0700` temp directory (`0600` dump file), inspects it, then zeroizes and securely wipes the dump.
  3. Confirms NVS is blank/unprovisioned, reads factory eFuse MAC via `esptool read_mac`, lazily resolves/acquires the Backend Bearer token (if needed), and generates 256-bit CSPRNG `K_JOIN` (and `K_BEACON` if omitted).
  4. Registers identity and `K_JOIN` with Backend (`POST /api/v1/devices/provision`); fails closed with exit code `2` on HTTP `409 Conflict`.
  5. Synthesizes `nvs_sec` (`0600`), flashes `bootloader + partition-table + nvs_sec + sensor_node.bin` in one sorted `esptool write_flash` call, then zeroizes all key/password/token buffers and securely wipes temporary files.

### 4.4 Firmware Upgrade on an Already-Provisioned Node (`DEC-SEC-06`)

Running the exact same 1-command invocation on a node that already has valid `nvs_sec`:
- Detects valid `nvs_sec` (`has_valid_k_join=True`) during `read_flash` inspection.
- Logs sanitized `device_mac` and `join_counter` (never raw keys).
- **Skips** password prompting (`getpass`), Backend login (`POST /api/v1/auth/login`), key generation, Backend registration, and NVS flashing (`0x9000` is NOT touched).
- Flashes **only** the firmware segments (`0x1000`, `0x8000`, `0x10000`), preserving `K_JOIN` and monotonic `JOIN_COUNTER`.

### 4.5 Explicit Re-Provisioning (`--force-reprovision`) & Fail-Closed Cases

- If `esptool read_flash` fails or the NVS partition contains non-empty unrecognized/corrupt bytes, the tool **aborts fail-closed** before prompting, logging in, calling Backend, or flashing.
- Only when `--force-reprovision` is explicitly passed will the tool bypass the `DEC-SEC-06` protection gate and overwrite `nvs_sec` (note: Backend still enforces conflict rules unless the device record is intentionally re-provisioned/rotated).

### 4.6 Troubleshooting WSL2 (`vhci_hcd`) / CH340 Stub Failures (`--no-stub`)

When flashing ESP32 nodes over USB/IP in WSL2 (`vhci_hcd`) with CH340 USB-to-UART bridges, `esptool` RAM stub uploads or `read_flash`/`write_flash` operations can fail with `Corrupt data` or kernel `urb->status -104` resets.

- Pass `--no-stub` (often combined with `--baud 115200`) to bypass the RAM stub and communicate directly with the ESP32 ROM bootloader across `read_flash`, `read_mac`, and `write_flash`:

```bash
./tools/provisioning/flash_provision.py node -e .env.provision --baud 115200 --no-stub
```

- Alternatively, set `PROVISION_NO_STUB=1` in the environment or `.env.provision` (precedence: `--no-stub` > `PROVISION_NO_STUB` env > `--env-file` > default `no_stub=False`). Invalid boolean values fail closed with exit code `1`.
- Default behavior remains `no_stub=False` (stub enabled) for native Linux/macOS hosts.

---

## 5. Verification Separation (Offline Unit Tests vs. HIL Bench)

Offline CI and unit tests (`tests/unit/test_provision_node_tool.py`, `tests/unit/test_provision_gateway_tool.py`, `tests/unit/test_flash_provision_cli.py`) verify NVS synthesis/inspection, auto-login & URL transport validation, `--env-file` fail-closed parsing & precedence, `DEC-SEC-01` / `DEC-SEC-06` logic, and mocked `esptool`/`scp` command construction. They do **not** prove physical UART/RF/HIL behavior.

### HIL Bench Verification Checklist (Manual, Physical Hardware Required)

- [ ] **Gateway Fresh Flash:** Flash prebuilt `gateway_master` + `nvs_tls` (via local certs and via parameterized `scp`) onto an erased ESP32-WROOM-32E; verify UART logs `Loaded mTLS credentials from NVS namespace 'nvs_tls'` and successful mTLS handshake to Mosquitto `mqtt-tls:8883`.
- [ ] **Sensor Node 1-Command Factory Flash (Auto-Login):** Run `./tools/provisioning/flash_provision.py node -e .env.provision` (or `-p ... -b ... --backend-url https://<BACKEND_HOST> -u <ADMIN_USER>`) onto an erased ESP32-WROOM-32E; verify automatic `/api/v1/auth/login` + `/api/v1/devices/provision` registration without echoing password/token, and UART boot showing valid `nvs_sec` load and LoRa Join attempt.
- [ ] **Sensor Node 1-Command Firmware Upgrade (`DEC-SEC-06`):** Re-run the exact same command on the already-provisioned node; verify CLI skips password prompt, Backend login, Backend registration, and NVS overwrite, flashes firmware only, and UART confirms preserved `device_mac`, `K_JOIN`, and monotonic `join_counter`.
- [ ] **Sensor Node Force Re-Provision:** Verify `--force-reprovision` overwrites `nvs_sec` only when explicitly authorized.
