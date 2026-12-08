# 05 — Baseline Assessment (`wt-542-viz-redesign`)

- **Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign`
- **Branch / Base SHA:** `experiment/542-network-viz-redesign` (`b56a2a216024a8a471981284e3588fe163173983`)
- **Assessed By:** `baseline-evidence` (AG-11/AG-12)
- **Live Target Inspected (Read-Only + 0-Write Demo):** `http://127.0.0.1:3000` (`lora-accept-542-web-dashboard-1`) & `http://127.0.0.1:8080` (`lora-accept-542-backend-1`)
- **Browser Engine:** Google Chrome `155.0.8059.84` via zero-dep CDP v1.3 (`1440x900`, `dpr=1`)

---

## 1. Baseline Build, Lint, and Unit-Test Status

Full command output and exit codes are archived in [`evidence/tests/baseline_test_lint_build.log`](evidence/tests/baseline_test_lint_build.log).

| Check | Command | Exit Code | Result / Counts | Notes |
|---|---|---|---|---|
| **Unit Tests** | `npm --prefix "$WT/clients/web-dashboard" test` | `0` | **PASS** — `109` tests across `34` suites (`109` pass, `0` fail, `0` skipped, `1435.2 ms`) | Uses `node --test --experimental-strip-types tests/*.test.ts` |
| **Lint** | `npm --prefix "$WT/clients/web-dashboard" run lint` | `0` | **PASS** — `eslint .` exited cleanly with 0 errors/warnings | Covers entire `web-dashboard` workspace |
| **Prod Build (default `next build` / Turbopack)** | `npm --prefix "$WT/clients/web-dashboard" run build` | `1` | **FAIL (Worktree Symlink Environment Issue)** | Turbopack (`Next.js 16.4.5`) rejects symlinked `node_modules -> /home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/clients/web-dashboard/node_modules` because target lies outside Turbopack's filesystem root (`$WT/clients/web-dashboard`) |
| **Prod Build (Webpack diagnostic)** | `(cd "$WT/clients/web-dashboard" && ./node_modules/.bin/next build --webpack)` | `0` | **PASS** — Compiled all `13` App Router routes (`/`, `/login`, `/monitoring`, `/network-map`, `/nodes`, `/nodes/[id]`, `/gateways`, `/gateways/[id]`, `/settings`, `/test`, `/users`, `/users/[id]`, `/_not-found`) | Confirms TypeScript/Next.js source is clean; default Turbopack build fails solely due to worktree `node_modules` symlink topology |

### Prior Full-Stack E2E Reference (Read-Only Check)
- `/tmp/harness-e2e-issue-542/e2e_summary.json` (executed `2026-12-08T01:40:56.819Z` on base SHA `b56a2a216024a8a471981284e3588fe163173983`): `25 / 25` E2E scenarios passed (`E2E-01..E2E-25`), `demo_mode_mutating_http_requests: 0`, `uncaught_page_errors: 0`, `console_errors: 0`, `calibration_rel_error_pct: 0`.

---

## 2. Current Component Inventory (`L01..L07` & Supporting Modules)

The spatial map stage is rendered inside [`SpatialViewport.tsx`](../../clients/web-dashboard/src/components/spatial/SpatialViewport.tsx) via an affine-transformed container (`data-testid="spatial-stage"`, `transform: translate3d(panX, panY, 0) scale(scale)`, `scale ∈ [0.5, 8.0]`) stacking 7 co-registered layers (`z-10` through `z-[70]`), plus viewport HUD controls (`z-[80]`):

| Layer / Component | Source File | Z-Index | Rendering Tech | Current Responsibilities & Styling |
|---|---|---|---|---|
| **Viewport Stage** | [`SpatialViewport.tsx`](../../clients/web-dashboard/src/components/spatial/SpatialViewport.tsx#L421-L441) | `container` | HTML `div` + CSS `translate3d`/`scale` | `ResizeObserver` 0.5px hysteresis, wheel zoom, pointer pan, top-left Zoom/Fit/100% HUD, bottom-left `ScaleBarHud`, bottom-right readout. |
| **L01 — Base Map** | [`BaseMapLayer.tsx`](../../clients/web-dashboard/src/components/spatial/BaseMapLayer.tsx#L19-L62) | `z-10` | HTML `<img>` (`object-fill`) | Renders authenticated Bearer Blob `objectURL` (or SVG data URI in Demo). Supports opacity `[0.2, 1.0]` (`default 1.0`). |
| **L02 — Grid & Calibration** | [`GridCalibrationLayer.tsx`](../../clients/web-dashboard/src/components/spatial/GridCalibrationLayer.tsx#L31-L212) | `z-20` | Inline `<svg>` | 10-column CAD reference grid (`opacity 0.35`), persistent 2-point Calibration `A—B` dashed orange line (`#A16207` / `#FBBF24`) + blue circles (`A`, `B`), and ephemeral measurement ruler `P1—P2`. |
| **L03 — Zones** | [`ZonePolygonLayer.tsx`](../../clients/web-dashboard/src/components/spatial/ZonePolygonLayer.tsx#L43-L264) | `z-30` | Inline `<svg>` | Persisted zone `<polygon>` fills (`defaultOpacity: 0.16`) + centroid `<rect>+<text>` pill (`"{zone.name} ({count})"`). Interactive only in `ZONE_DRAW` / `ZONE_EDIT`. |
| **L04 — Network Links** | [`NetworkLinksLayer.tsx`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L29-L144) | `z-40` | Inline `<svg>` | Draws straight `<line>` between same-map placed Gateway and Node (`strokeDasharray="${strokeUnit * 3.5} ${strokeUnit * 2.2}"`, `strokeOpacity: 0.48` idle / `0.95` hovered) + midpoint `<rect>+<text>` distance pill (`526.8 m`, `—` if uncalibrated). |
| **L05 — Device Markers** | [`DeviceMarkersLayer.tsx`](../../clients/web-dashboard/src/components/spatial/DeviceMarkersLayer.tsx#L101-L410) | `z-50` | HTML `<button>` + Lucide `<svg>` icons | Counter-scaled (`1 / Math.max(frame.scale, 0.5)`). Gateways: `32x32` (`w-8 h-8`) `rounded-md` box + `Radio` icon + mono ID pill. Nodes: `28x28` (`w-7 h-7`) `rounded-full` circle + `Cpu` icon + `10px` status dot (`-top-0.5 -right-0.5`) + mono code pill (`N-001`) whose border turns warning amber during `isRxActive`. |
| **L06 — Signal & Alert Waves** | [`SignalAlertLayer.tsx`](../../clients/web-dashboard/src/components/spatial/SignalAlertLayer.tsx#L38-L162) + [`globals.css`](../../clients/web-dashboard/src/app/globals.css#L71-L118) | `z-[60]` | Inline `<svg>` + CSS keyframes | Bounded at `MAX_ACTIVE_ANIMATIONS = 24` (`WAVE_TTL_MS = 3200`). Renders per-wave dashed `<line>` (`strokeDasharray="${strokeUnit * 6} ${strokeUnit * 4}"`, `.spatial-canvas-pulse` `1.8s linear`) + 2 concentric `<circle>` ripples at Node (`.spatial-canvas-ripple` `2.8s cubic-bezier(0.22, 1, 0.36, 1)`). `prefers-reduced-motion: reduce` swaps ripples for a static high-contrast ring (`data-testid="reduced-motion-static-ring"`). |
| **L07 — RF Quality Pills** | [`RfQualityOverlayLayer.tsx`](../../clients/web-dashboard/src/components/spatial/RfQualityOverlayLayer.tsx#L43-L115) | `z-[70]` | HTML `<div>` pills | Counter-scaled per-node RF badge (`-76 dBm · 8.0 dB` + optional `STALE` tag) positioned at `transform: translate(-50%, 22px) scale(counterScale)`. Visible by default (`L07.visible = true`). |
| **Right-Side Node List** | [`NetworkNodeListPanel.tsx`](../../clients/web-dashboard/src/components/spatial/NetworkNodeListPanel.tsx#L57-L338) | sidebar | HTML `<aside>` (`360px`/`400px`) | 2-line rows (`gw-a · N-001`, distance, RSSI, Focus crosshair button, Zone, status, transient `RX mới` chip `10s` TTL, SNR, `last_seen`). Bi-directional `hoveredNodeKey` sync with canvas. |
| **Layer Manager & Presentation** | [`LayerManagerPopover.tsx`](../../clients/web-dashboard/src/components/spatial/LayerManagerPopover.tsx), [`PresentationOverlay.tsx`](../../clients/web-dashboard/src/components/spatial/PresentationOverlay.tsx) | `z-[90]` / `z-[95]` | HTML | `LayerManagerPopover` toggles `L01..L07` visibility & `L01..L03` opacity. `PresentationOverlay` mounts a second `SpatialViewport` + `NetworkNodeListPanel` for Live/Demo fullscreen mode. |

---

## 3. Visual & UX Issues Verified from Rendered UI and Code

### 3.1 Baseline Browser Screenshots (Captured `2026-12-08T07:02:40Z`, `1440x900`)
All three screenshots were captured from live `http://127.0.0.1:3000/network-map` (`Zone B · VALID`, `1657x825` map, `gw-a` + `N-001`, zero DB mutations):
- [`evidence/baseline/baseline_idle_light.png`](evidence/baseline/baseline_idle_light.png) — Idle workspace, Light theme (`0` page/console errors, `0px` horizontal overflow).
- [`evidence/baseline/baseline_idle_dark.png`](evidence/baseline/baseline_idle_dark.png) — Idle workspace, Dark theme (`0` page/console errors, `0px` horizontal overflow).
- [`evidence/baseline/baseline_active_demo.png`](evidence/baseline/baseline_active_demo.png) — Active Demo Mode (`SPARSE_ALERTS`, `0` mutating HTTP requests, active `L06` wave + `L05` active border + `RX mới` badge).

*(Multi-node/multi-zone overlap behavior was also cross-checked against read-only E2E artifacts `/tmp/harness-e2e-issue-542/04_realtime_alert_layer06_and_reduced_motion.png` and `05_presentation_live_and_demo_banner.png`.)*

### 3.2 Verified Visual & UX Shortcomings

1. **L07 RF Pill Collides Directly with L05 Node Code Label (`baseline_idle_light.png`, `baseline_idle_dark.png`, `baseline_active_demo.png`):**
   - `DeviceMarkersLayer.tsx` anchors the node button (`translate(-50%, -50%)`) with a `28px` circle plus a `~16px` mono code pill (`N-001`) stacked below (`gap-0.5`), extending `~22px` below node center.
   - `RfQualityOverlayLayer.tsx` (`line 98`) anchors the RF pill at `transform: translate(-50%, 22px)`, placing the top border of `-76 dBm · 8.0 dB` (and `— · —` when null!) **directly overlapping the bottom of the `N-001` badge**.
   - Even when a node is `OFFLINE` with zero telemetry (`N-001` in `baseline_idle_light.png`), `L07` renders an empty `— · —` pill creating unnecessary visual clutter.

2. **Coarse Dashed Lines Without Directional Packet Travel (`L04` + `L06` in `baseline_active_demo.png`):**
   - `NetworkLinksLayer.tsx` (`line 112`) draws all idle links as chunky dashed lines (`strokeDasharray="${strokeUnit * 3.5} ${strokeUnit * 2.2}"`) in `--color-state-connected` regardless of whether traffic is flowing or the node is `OFFLINE`.
   - `SignalAlertLayer.tsx` (`lines 110–119`) overlays a second coarse dashed line (`strokeDasharray="${strokeUnit * 6} ${strokeUnit * 4}"`) animated via `globals.css` `.spatial-canvas-pulse` (`stroke-dashoffset: 48 -> 0`, `1.8s linear`). Because `48` is a hardcoded SVG user-unit offset independent of link length, it produces a coarse marching-dash effect rather than a directional traveling packet head + fading comet tail, and there is **no destination arrival pulse** at the Gateway.
   - The `L06` node source ripples (`2` concentric `<circle>` tags expanding `scale(0.35 -> 2.8)` over `2.8s`) inflate into a wide bullseye that visually engulfs neighboring labels and RF pills (`baseline_active_demo.png`, `05_presentation_live_and_demo_banner.png`).

3. **Unconditional Midpoint Distance Pills & Zone Label Collisions (`L03` + `L04`):**
   - `NetworkLinksLayer.tsx` (`lines 90–138`) renders every link's distance pill (`526.8 m`, `250.0 m`, `305.2 m`) permanently at `(x1 + x2) / 2, (y1 + y2) / 2` with no density threshold, hover/focus filtering, or collision avoidance. In multi-node maps (`05_presentation_live_and_demo_banner.png`), distance pills, Zone centroid pills (`Khu Lò Nhiệt (2)`, `Hành Lang Kỹ Thuật (0)`), node badges, and RF pills stack unreadably.

4. **Dark Theme & Light Floorplan Contrast Mismatch (`baseline_idle_dark.png`):**
   - In Dark mode (`--color-canvas: #0B1220`), user-uploaded bright street/CAD floorplans (`Zone B`) render at 100% luminance with no optional non-destructive dimming/scrim control and no contrast casing/halo on SVG link strokes. Meanwhile `--color-state-connected` (`#93C5FD` at `0.48` opacity) nearly vanishes against light floorplan backgrounds.

5. **Persistent Calibration Segment Clutter (`L02` in `baseline_idle_light.png`, `baseline_active_demo.png`):**
   - `GridCalibrationLayer.tsx` (`line 92`) renders the `A — B` calibration line and bright blue `A`/`B` endpoint circles whenever `L02.visible` is true (`default: true`), including during `VIEW_NAVIGATE` monitoring and `DEMO` presentation, competing with real Gateway/Node topology markers.

6. **Workspace Vertical Budget & Sidebar Selection Coupling:**
   - On `1440x900` workspace view (`baseline_idle_light.png`), the page header + mode toolbar + Unplaced Tray push `spatial-stage` down to `top: 527.5px` (`height: 341px`), pushing the bottom of the viewport and `ScaleBarHud` (`200 m`) below the `900px` fold.
   - `NetworkNodeListPanel.tsx` shares `hoveredNodeKey` and `activeRxNodeKeys` (`RX mới` badge) with the canvas, but lacks a persistent selected-node highlight state (only transient hover) and lacks a visual RF pulse/wave correspondence. Also, `PresentationOverlay` mounts a duplicate `SpatialViewport` + `NetworkNodeListPanel` on top of the still-mounted workspace viewport (`688` total DOM nodes vs `484` idle).

---

## 4. Baseline DOM / SVG Element Counts & Regression Risks

### 4.1 Measured DOM / SVG Metrics (`1440x900`, `Zone B · VALID`: 1 Gateway, 1 Placed Node, 0 Zones)

| Metric | `idle_light` | `idle_dark` | `active_demo` (full page) | `active_demo` (inside `presentation-overlay` only) |
|---|---:|---:|---:|---:|
| Total DOM Nodes | `484` | `484` | `688` | `203` |
| `<svg>` Elements in Stage | `5` | `5` | `5` (bg) + `6` (overlay) | `6` (`L02`, `L03`, `L04`, `L05`x2 icons, `L06`) |
| `L02` SVG Children (`line/circle/text/g`) | `20` | `20` | — | `20` |
| `L03` Zone Polygons | `0` | `0` | — | `0` |
| `L04` Network Links | `1` (`5` SVG children) | `1` (`5` SVG children) | — | `1` (`5` SVG children) |
| `L05` Gateways / Nodes | `1` GW / `1` Node (`9` el) | `1` GW / `1` Node (`9` el) | — | `1` GW / `1` Node (`9` el) |
| `L06` Active Waves (`data-active-wave-count`) | `0` (`L06` unmounted) | `0` (`L06` unmounted) | — | `1` (`4` SVG children) |
| `L07` RF Pills | `1` | `1` | — | `1` |
| Node List Rows / `RX mới` Badges | `1` / `0` | `1` / `0` | `2` / `1` | `1` / `1` |
| Horizontal Overflow (`scrollWidth <= innerWidth`) | `true` (`1425 <= 1440`) | `true` (`1425 <= 1440`) | `true` (`1425 <= 1440`) | `true` (`1425 <= 1440`) |
| `.card-zero-shadow` (`boxShadow`, `borderTopWidth`) | `none`, `1px` | `none`, `1px` | `none`, `1px` | — |

### 4.2 Critical Non-Regression Risks for Redesign
1. **Selector / E2E Testid Contracts:** `spatial_fullstack_e2e.mjs` and unit tests depend on exact `data-testid` attributes (`spatial-viewport`, `spatial-stage`, `layer-01-base-map` .. `layer-07-rf-overlay`, `marker-gw-*`, `marker-node-*`, `network-link-*`, `link-distance-*`, `signal-wave-*`, `reduced-motion-static-ring`, `rf-overlay-pill-*`, `node-list-row-*`, `node-list-rx-*`, `node-list-focus-*`). Any redesigned layer integrated into `/network-map` must preserve these selectors or keep strict backwards compatibility.
2. **Pointer Gesture FSM (`<5.0 px` click vs `>=5.0 px` CAS drag):** Marker hit-target changes (`>= 32px`) must preserve `data-spatial-interactive="true"`, pointer capture, `VIEW_NAVIGATE`/`EDIT_PLACEMENT` drag rules, and `0.0px` inter-layer coordinate drift (`L01..L07` co-registration).
3. **Contract-Honest Realtime Semantics:** `SpatialRealtimeQueue` (`MAX_ACTIVE_ANIMATIONS = 24`, 3-key dedup, zero waves on `ALERT_ACKNOWLEDGED`, never promoting `WAITING`/`OFFLINE` to `ONLINE` on `ALERT_TRIGGERED`, and `prefers-reduced-motion: reduce`) must remain invariant. Frontend only observes Gateway-ingested uplink events (`ALERT_TRIGGERED`, `NODE_STATUS_CHANGED`, `GATEWAY_STATUS_CHANGED`)—never invent air-interface TX start timestamps or uncontracted downlink waves.
4. **Zero-Write Demo Mode & Zero-Shadow Chrome:** Demo Mode must issue `0` mutating HTTP requests (`assertNotDemoWrite`), and all application chrome cards must maintain `box-shadow: none` + `1px` border.
5. **Turbopack Worktree Build Constraint:** Because `$WT/clients/web-dashboard/node_modules` is a symlink to the main repo, `npm run build` (Turbopack) fails in worktree context unless `next build --webpack` is used or `node_modules` is materialized locally inside the worktree.

---

## 5. Evidence Index
- Build/Lint/Test Log: [`evidence/tests/baseline_test_lint_build.log`](evidence/tests/baseline_test_lint_build.log)
- Idle Light (`1440x900`): [`evidence/baseline/baseline_idle_light.png`](evidence/baseline/baseline_idle_light.png)
- Idle Dark (`1440x900`): [`evidence/baseline/baseline_idle_dark.png`](evidence/baseline/baseline_idle_dark.png)
- Active Demo Mode (`1440x900`): [`evidence/baseline/baseline_active_demo.png`](evidence/baseline/baseline_active_demo.png)
