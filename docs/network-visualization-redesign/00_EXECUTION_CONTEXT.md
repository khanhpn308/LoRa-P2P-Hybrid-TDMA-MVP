# 00 — Execution Context

- **Project:** LoRa Real-time Network Visualization Redesign (Preview & Design Acceptance for Issue #542 Spatial Map)
- **Execution Mode:** Harness-driven Multi-Model Agent Swarm (isolated worktree, non-destructive to `main` and `/network-map` production)
- **Verified By:** `baseline-evidence` (AG-13 Documentation Agent role)

---

## 1. Repository & Worktree Topology

| Role | Path | Branch | Head SHA | Status / Rules |
|---|---|---|---|---|
| **Root Repository** | `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP` | `main` | `27eb6c1dff1edba4eda6f1ade65dfe5ad3850532` | **READ-ONLY / NEVER EDIT.** Preserves uncommitted firmware edits: `firmware/gateway_master/components/gateway_app/src/gateway_app.c`, `firmware/gateway_master/sdkconfig.defaults`. |
| **Parent Feature Worktree** | `/tmp/wt-issue-542` | `feature/542-spatial-network-monitoring` | `b56a2a216024a8a471981284e3588fe163173983` | **READ-ONLY / UNTOUCHED.** Parent Epic Issue `#542` / PR `#543` source baseline. |
| **Isolated Redesign Worktree (`WT`)** | `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign` | `experiment/542-network-viz-redesign` | `b56a2a216024a8a471981284e3588fe163173983` | **ACTIVE WORKSPACE.** All redesign docs, shared visualization core, Concepts A/B/C, preview route (`/dev/network-visualization-preview`), and evidence live strictly here. |
| **Legacy Historical App** | `/home/khanh/projects/app_service` | — | — | **HISTORICAL REFERENCE ONLY.** Older React/Vite prototype (`GPSPage.jsx`, `components/Dashboard/GPS/`); authoritative Next.js dashboard is `$WT/clients/web-dashboard`. |

---

## 2. G0 Host Context Verification

- **Gate Output File:** `/home/khanh/.gemini/antigravity/brain/68d0453b-17ed-4913-8499-affc069eb998/scratch_g0_context.json`
- **Status:** `HOST_CONTEXT_LOADED`
- **Source SHA:** `b56a2a216024a8a471981284e3588fe163173983`
- **`AGENTS.md` Blob SHA:** `717136e6c730d4758a252934fc1e03634f136083` (`12,757` bytes)
- **`AGENTS.md` SHA-256:** `438812a1808eeccc2b40cf1974e11c074d97e51e8d08b5b4d0391136439ddc8b`

---

## 3. Running Local Services (Read-Only / 0-Write Demo Target)

Verified via `docker ps` and live HTTP health/API checks:

| Container | Image | Host Port Binding | State | Usage Rule |
|---|---|---|---|---|
| `lora-accept-542-web-dashboard-1` | `lora-accept-542-web-dashboard` | `127.0.0.1:3000->3000/tcp` | Up (healthy) | Baseline UI inspection & 1440x900 CDP screenshot capture (`/login`, `/network-map` + 0-write Demo Mode). |
| `lora-accept-542-backend-1` | `lora-accept-542-backend` | `127.0.0.1:8080->8080/tcp` | Up (healthy) | `/api/v1/health` `{"status":"ok"}`; read-only `GET` inspection (`Zone B` map_id=`2` VALID, `zone A` map_id=`1`, `gw-a` + `N-001`). **Zero DB mutations permitted.** |
| `lora-accept-542-postgres-1` | `postgres:16-alpine` | `127.0.0.1:5432->5432/tcp` | Up (healthy) | Do not mutate records. |
| `lora-accept-542-mqtt-dev-1` | `eclipse-mosquitto:2.0` | `0.0.0.0:1883->1883/tcp` | Up | Loopback/dev MQTT 5.0 broker. |

*(Prior full-stack E2E artifacts from `b56a2a216024a8a471981284e3588fe163173983` also exist read-only under `/tmp/harness-e2e-issue-542/`; never edit or delete `/tmp/harness-e2e-issue-542/`.)*

---

## 4. Scope & Non-Destructive Guardrails

1. **Production `/network-map` Protected:** Redesign concepts (A/B/C) are developed and showcased inside an isolated preview route (`/dev/network-visualization-preview`) without altering or promoting over production `/network-map` until explicit `READY_FOR_HUMAN_DESIGN_ACCEPTANCE` owner sign-off.
2. **Contract-Honest Telemetry:** Per `ADR-0004` and `contracts/api/websocket.md`, the frontend receives Gateway-ingested uplink events (`ALERT_TRIGGERED`, `NODE_STATUS_CHANGED`, `GATEWAY_STATUS_CHANGED`); it must not fabricate air-interface TX start timestamps, Time-on-Air, or uncontracted downlink waves.
3. **Zero-Shadow Chrome & Theme Parity:** All application chrome cards adhere to `clients/DESIGN.md` (`.card-zero-shadow` = `box-shadow: none`, `1px` solid border) across Light and Dark modes, while canvas-only signal/packet animations honor `prefers-reduced-motion: reduce`.
