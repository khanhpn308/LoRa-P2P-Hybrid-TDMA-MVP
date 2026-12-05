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

### 3.1 Dry-Run Verification (Offline, No USB Hardware or Network)

Using local certificate files:
```bash
python3 tools/provisioning/flash_provision.py gateway \
  --gateway-id gw-a \
  --ca-cert deploy/secrets/broker/ca.crt \
  --client-cert deploy/secrets/clients/gw-a.crt \
  --client-key deploy/secrets/clients/gw-a.key \
  --build-dir firmware/gateway_master/build \
  --dry-run
```

Using parameterized `scp` environment variables (validates host/user/port/remote-dir and prebuilt binaries offline without opening a network connection):
```bash
export GATEWAY_SCP_HOST="<BROKER_SCP_HOST>"
export GATEWAY_SCP_USER="<SCP_USER>"
export GATEWAY_SCP_PORT="22"
export GATEWAY_SCP_IDENTITY="$HOME/.ssh/<DEPLOY_KEY>"
export GATEWAY_SCP_REMOTE_CA_DIR="/srv/mosquitto/secrets/broker"
export GATEWAY_SCP_REMOTE_CLIENT_DIR="/srv/mosquitto/secrets/clients"

python3 tools/provisioning/flash_provision.py gateway \
  --gateway-id gw-a \
  --build-dir firmware/gateway_master/build \
  --dry-run
```

### 3.2 Full-Flash + mTLS Provisioning to ESP32 Gateway

```bash
python3 tools/provisioning/flash_provision.py gateway \
  --gateway-id gw-a \
  --build-dir firmware/gateway_master/build \
  --port /dev/ttyUSB0
```

- When using `scp`, the tool transfers exactly three explicit files (`ca.crt`, `<gw-id>.crt`, `<gw-id>.key`) with `shell=False` and `--` option termination (no wildcards).
- Target directory permissions are set to `0700` and `<gw-id>.key` to `0600`.
- OpenSSL checks Subject CN == `--gateway-id`, cert/key public-key match, and CA signature before NVS synthesis.
- `bootloader.bin` (`0x1000`), `partition-table.bin` (`0x8000`), synthesized `nvs_tls` (`0x9000`), and `gateway_master.bin` (`0x10000`) are flashed in a single sorted `esptool write_flash` invocation.
- Private key memory buffers are zeroized (`zeroize_memory`) and temporary NVS / downloaded key files are overwritten with zeroes (`secure_wipe_file`) in `finally`.

See [`docs/deploy/gateway-mtls-provisioning.md`](gateway-mtls-provisioning.md) for PKI generation and Mosquitto ACL details.

---

## 4. Sensor Node Workflow (`node`)

### 4.1 Dry-Run Verification (Offline, No USB Hardware)

```bash
python3 tools/provisioning/flash_provision.py node \
  --dry-run \
  --mock-backend \
  --mac 001122334455 \
  --build-dir firmware/sensor_node/build
```

### 4.2 Factory Flash & Provisioning (Blank/Erased Node)

```bash
export BACKEND_TOKEN="<ADMIN_BEARER_TOKEN>"

python3 tools/provisioning/flash_provision.py node \
  --port /dev/ttyUSB0 \
  --build-dir firmware/sensor_node/build \
  --backend-url "https://<BACKEND_HOST>" \
  --token "$BACKEND_TOKEN" \
  --network-id 1
```

Lifecycle on a blank node:
1. Validates prebuilt firmware binaries (`--build-dir` or explicit `--bootloader-bin` + `--partition-table-bin` + `--firmware-bin`).
2. Reads existing NVS partition via `esptool read_flash` into a `0700` temp directory (`0600` dump file), inspects it, then zeroizes and securely wipes the dump.
3. Confirms NVS is blank/unprovisioned, reads factory eFuse MAC via `esptool read_mac`, generates 256-bit CSPRNG `K_JOIN` (and `K_BEACON` if omitted).
4. Registers identity and `K_JOIN` with Backend (`POST /api/v1/devices/provision`); fails closed with exit code `2` on HTTP `409 Conflict`.
5. Synthesizes `nvs_sec` (`0600`), flashes `bootloader + partition-table + nvs_sec + sensor_node.bin` in one sorted `esptool write_flash` call, then zeroizes key buffers and securely wipes temporary files.

### 4.3 Firmware Upgrade on an Already-Provisioned Node (`DEC-SEC-06`)

Running the exact same command on a node that already has valid `nvs_sec`:
- Detects valid `nvs_sec` (`has_valid_k_join=True`) during `read_flash` inspection.
- Logs sanitized `device_mac` and `join_counter` (never raw keys).
- **Skips** key generation, Backend registration, and NVS flashing (`0x9000` is NOT touched).
- Flashes **only** the firmware segments (`0x1000`, `0x8000`, `0x10000`), preserving `K_JOIN` and monotonic `JOIN_COUNTER`.

### 4.4 Explicit Re-Provisioning (`--force-reprovision`) & Fail-Closed Cases

- If `esptool read_flash` fails or the NVS partition contains non-empty unrecognized/corrupt bytes, the tool **aborts fail-closed** before calling Backend or flashing.
- Only when `--force-reprovision` is explicitly passed will the tool bypass the `DEC-SEC-06` protection gate and overwrite `nvs_sec` (note: Backend still enforces conflict rules unless the device record is intentionally re-provisioned/rotated).

---

## 5. Verification Separation (Offline Unit Tests vs. HIL Bench)

Offline CI and unit tests (`tests/unit/test_provision_node_tool.py`, `tests/unit/test_provision_gateway_tool.py`, `tests/unit/test_flash_provision_cli.py`) verify NVS synthesis/inspection, fail-closed validation, `DEC-SEC-01` / `DEC-SEC-06` logic, and mocked `esptool`/`scp` command construction. They do **not** prove physical UART/RF/HIL behavior.

### HIL Bench Verification Checklist (Manual, Physical Hardware Required)

- [ ] **Gateway Fresh Flash:** Flash prebuilt `gateway_master` + `nvs_tls` (via local certs and via parameterized `scp`) onto an erased ESP32-WROOM-32E; verify UART logs `Loaded mTLS credentials from NVS namespace 'nvs_tls'` and successful mTLS handshake to Mosquitto `mqtt-tls:8883`.
- [ ] **Sensor Node Factory Flash:** Flash prebuilt `sensor_node` + `nvs_sec` onto an erased ESP32-WROOM-32E; verify Backend registration and UART boot showing valid `nvs_sec` load and LoRa Join attempt.
- [ ] **Sensor Node Firmware Upgrade (`DEC-SEC-06`):** Re-run `flash_provision.py node --build-dir ... --port ...` on the already-provisioned node; verify CLI skips NVS overwrite, flashes firmware only, and UART confirms preserved `device_mac`, `K_JOIN`, and monotonic `join_counter`.
- [ ] **Sensor Node Force Re-Provision:** Verify `--force-reprovision` overwrites `nvs_sec` only when explicitly authorized.
