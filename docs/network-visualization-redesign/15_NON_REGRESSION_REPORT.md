# 15 — Phase 5 Non-Regression & Isolation Verification Report

- **Verified By:** `baseline-evidence` (`AG-11/AG-12`, `Gemini 4 Hydrogen - High`)
- **Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign` (`experiment/542-network-viz-redesign`)
- **Base SHA:** `b56a2a216024a8a471981284e3588fe163173983`
- **Verification Log:** [`evidence/tests/phase5_functional_nonregression.log`](evidence/tests/phase5_functional_nonregression.log)

---

## 1. Boundary & Git Isolation Verification

Verified directly via `git -C "$WT" status -sb`, `git -C "$WT" diff --name-only`, `git -C "$WT" diff b56a2a216024a8a471981284e3588fe163173983 --stat`, and root `git status -sb`:

| Surface / Path | Expected Invariant | Verification Result |
|---|---|---|
| **Root Repository (`/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP`, `main`)** | Never modified; user's uncommitted firmware edits preserved untouched. | **PASS** — `M firmware/gateway_master/components/gateway_app/src/gateway_app.c` and `M firmware/gateway_master/sdkconfig.defaults` intact; zero new edits in root `main`. |
| **Parent Feature Worktree (`/tmp/wt-issue-542`)** | Completely untouched (`b56a2a216024a8a471981284e3588fe163173983`). | **PASS** — Untouched. |
| **Production `/network-map` (`clients/web-dashboard/src/app/network-map/**`)** | Zero modifications (`0` diff lines). | **PASS** — Untouched (`git diff --name-only` omits `/network-map`). |
| **17 Production Spatial Components (`clients/web-dashboard/src/components/spatial/*.tsx`)** | Zero modifications to `BaseMapLayer`, `DeviceMarkersLayer`, `NetworkLinksLayer`, `SignalAlertLayer`, `RfQualityOverlayLayer`, `NetworkNodeListPanel`, `SpatialViewport`, `PresentationOverlay`, etc. | **PASS** — All `17` `.tsx` files completely untouched. |
| **Firmware, Go Backend & Contracts (`firmware/**`, `backend-go/**`, `contracts/**`)** | Zero modifications. | **PASS** — Untouched. |
| **Modified Tracked Files in `$WT`** | Strictly limited to GSAP dependencies & narrow `/dev/network-visualization-preview` `AuthGuard.tsx` exemption. | **PASS** — Exactly `3` tracked files modified (`clients/web-dashboard/package.json`, `clients/web-dashboard/package-lock.json`, `clients/web-dashboard/src/components/auth/AuthGuard.tsx`: `+28/-2` lines total). |

---

## 2. Repository Structure, Contracts & Existing Test Suites

| Check | Command | Exit Code | Result / Honest Scope Notes |
|---|---|---|---|
| **All Dashboard Unit Tests** | `npm --prefix "$WT/clients/web-dashboard" test` | `0` | **PASS** — `119/119` passed across `36` suites (`0` failed, `0` skipped). All `109` pre-existing tests across `api_client`, `integration`, `node_status`, `rf_quality`, `spatial_geometry`, `spatial_rf_analytics`, `spatial_validation_realtime`, `spatial_viewport_calibration`, `test_mode`, and `time_series_chart` remain 100% green, plus `10` new pure-Node tests in `spatial_viz_engine.test.ts` & `spatial_viz_fixtures.test.ts`. |
| **ESLint 10** | `npm --prefix "$WT/clients/web-dashboard" run lint` | `0` | **PASS** — `0` errors, `0` warnings across entire `web-dashboard`. |
| **TypeScript (`tsc --noEmit`)** | `(cd "$WT/clients/web-dashboard" && ./node_modules/.bin/tsc --noEmit)` | `0` | **PASS** — `0` type errors across production and preview routes. |
| **Monorepo Structure Gate** | `python3 "$WT/scripts/verify_structure.py"` | `0` | **PASS** — All required foundation, firmware CMake, `.go-version` (`1.27.3`), `contracts/`, and `.github/ISSUE_TEMPLATE` checks passed. |
| **Contract Schema Validator** | `python3 "$WT/contracts/tests/check_contracts.py"` | `1` *(Env Dep Missing)* | **NOT_VERIFIED (Missing Python Package)** — Host `python3` lacks `openapi_spec_validator` (`ModuleNotFoundError: No module named 'openapi_spec_validator'`). `contracts/**` files have `0` modifications (`git diff` clean). |

---

## 3. Runtime & Telemetry Non-Regression Guarantees

1. **Zero Production API / DB Mutations:** Network capture during the entire `PORT=3108` Chrome CDP functional + 14-screenshot suite (`phase5_functional_nonregression.log`) recorded **`0` mutating `/api/` HTTP requests** (`POST`, `PUT`, `PATCH`, `DELETE`).
2. **AuthGuard Isolation:** `AuthGuard.tsx` exemption applies strictly to `pathname === "/dev/network-visualization-preview"`; all production routes (`/`, `/monitoring`, `/network-map`, `/nodes`, `/gateways`, `/settings`, `/test`, `/users`) remain auth-guarded and `RealtimeProvider` stays disconnected when unauthenticated.
3. **Contract-Honest Telemetry & `MAX=24` Invariants Preserved:**
   - `PacketOrchestrator` enforces `nodeId ∈ [1..254]`, `60s` timestamp staleness, 3-key FIFO dedup (`MAX=2000`), `MAX=24` concurrent slot capping (`burstAccepted=37`, `burstSlots=24/24`, `burstEvicted=13`), and lossless `VizTelemetryStats` when `animationsEnabled=false` (`0` tweens) or `reducedMotion=true` (`0` motion tweens).
   - Live E2E (`E2E-01..E2E-25`) against production `/network-map` was **NOT re-run** in Wave 5 because production `/network-map` and `backend-go/**` were untouched; baseline `25/25` E2E evidence remains valid at `/tmp/harness-e2e-issue-542/e2e_summary.json` (`b56a2a216024a8a471981284e3588fe163173983`).
   - `HIL_VERIFIED` and `RF_VERIFIED` remain **`NOT_VERIFIED`** (out of scope for UI visualization preview).
