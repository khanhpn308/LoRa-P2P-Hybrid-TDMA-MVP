# 04 — Repository Discovery & Baseline Architecture Audit

**Document Role:** Phase 0 Repository Discovery (`AG-01 Repository Analyst`)  
**Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign`  
**Branch / Base SHA:** `experiment/542-network-viz-redesign` @ `b56a2a216024a8a471981284e3588fe163173983`  
**Scope:** Complete read-only engineering audit of the existing Web Dashboard, 7-layer Spatial Network Map, Real-time Event Pipeline, Backend Go spatial/WSS contracts, legacy `app_service` comparison, and Non-Regression Inventory.

---

## 1. Application Architecture

### 1.1 Authoritative Frontend Stack (`clients/web-dashboard/`)

Verified from `clients/web-dashboard/package.json` (L1–32), `next.config.ts` (L1–9), `tsconfig.json` (L1–42), `tailwind.config.ts` (L1–122), and `eslint.config.mjs` (L1–17):

| Layer / Tool | Pinned Version / Config | Evidence |
|---|---|---|
| Framework | **Next.js `^16.4.5`** (App Router, `output: "standalone"`, `reactStrictMode: true`) | `package.json:16`, `next.config.ts:3-6` |
| UI Runtime | **React `^19.0.0`**, **React DOM `^19.0.0`** | `package.json:17-18` |
| Language | **TypeScript `^5.7.2`** (`strict: true`, `allowImportingTsExtensions: true`, `paths: { "@/*": ["./src/*"] }`) | `package.json:29`, `tsconfig.json:10-29` |
| Styling | **Tailwind CSS `^3.4.16`** (`darkMode: "class"`), **PostCSS `^8.4.49`** | `package.json:27-28`, `tailwind.config.ts:4` |
| Icons & Class Utilities | **`lucide-react ^0.468.0`**, **`clsx ^2.1.1`**, **`tailwind-merge ^2.5.5`** | `package.json:14-15,19` |
| Linter | **ESLint `^10.14.0`**, `typescript-eslint ^8.72.1` (**`@typescript-eslint/no-explicit-any: "error"`**) | `package.json:22,26,30`, `eslint.config.mjs:13` |
| Test Runner | Native Node test runner: **`node --test --experimental-strip-types tests/*.test.ts`** (`"type": "module"`) | `package.json:10,12` |
| Charting / Canvas Libs | **Zero third-party charting/canvas/map libraries** (100% native HTML/SVG/CSS; no Leaflet/D3/Recharts/Konva) | `package.json:13-20` |

> **Critical Build & Test Constraint:** Pure TypeScript logic modules under `src/lib/` and `src/components/nodes/nodeStatus.ts` use **explicit `.ts` relative imports** (e.g., `import type { ... } from "../../types/spatial.ts"`) so Node's `--experimental-strip-types` can execute unit tests directly without a bundler, while React UI components under `src/components/` and `src/app/` use `@/*` path aliases resolved by Next.js/TypeScript.

### 1.2 Design System, Theme Tokens & Global Shell (`clients/DESIGN.md`, `globals.css`, `layout.tsx`)

- **Canonical Design System (`clients/DESIGN.md` v2.0, L107–332):** Minimalist Industrial · `Inter` (`subsets: ["latin", "vietnamese"]` in `src/app/layout.tsx:6-10`) · Industrial Blue & Slate. Prohibits ornamental glow, gradients, glassmorphism, and ambient drop shadows on application chrome.
- **Semantic CSS Custom Properties (`src/app/globals.css:5-37`, mirrored in `tailwind.config.ts:14-84`):**
  - **Light (`:root`):** `--color-canvas: #F5F7FA`, `--color-surface: #FFFFFF`, `--color-chrome: #FFFFFF`, `--color-border: #E2E8F0`, `--color-text-primary: #0F172A`, `--color-text-secondary: #475569`, `--color-interactive: #2563EB`, `--color-sidebar-selected: #DBEAFE`, `--color-state-active: #15803D`, `--color-state-connected: #1D4ED8`, `--color-state-warning: #A16207`, `--color-state-critical: #B91C1C`, `--color-state-offline: #64748B`.
  - **Dark (`.dark`):** `--color-canvas: #0B1220`, `--color-surface: #172335`, `--color-chrome: #111C2E`, `--color-border: #334155`, `--color-text-primary: #F8FAFC`, `--color-text-secondary: #CBD5E1`, `--color-interactive: #93C5FD`, `--color-sidebar-selected: #1E3A5F`, `--color-state-active: #4ADE80`, `--color-state-connected: #93C5FD`, `--color-state-warning: #FBBF24`, `--color-state-critical: #F87171`, `--color-state-offline: #94A3B8`.
- **FOUT Prevention & Theme Class:** `src/app/layout.tsx:12-22,37-40` injects `#theme-fout-blocker` synchronously in `<head>` to toggle `document.documentElement.classList.add('dark')` from `localStorage.getItem('theme')` or `prefers-color-scheme: dark`.
- **Utility Classes (`src/app/globals.css:50-69`):**
  - `.tabular-nums` (`font-variant-numeric: tabular-nums`)
  - `.card-zero-shadow` (`background-color: var(--color-surface); border: 1px solid var(--color-border); border-radius: 8px; box-shadow: none !important;`)
  - `.control-standard` (`40px` height, `8px` radius, `1px` border)
- **Canvas-Only Animation & `prefers-reduced-motion` Boundary (`clients/DESIGN.md:265`, `src/app/globals.css:71-118`):**
  - Animations are permitted **strictly inside the Map Canvas** (never on chrome/cards/modals/sidebars).
  - `@media (prefers-reduced-motion: reduce)` forces `animation: none !important; transition: none !important;` on `.spatial-canvas-ripple` and `.spatial-canvas-pulse`; JS `window.matchMedia("(prefers-reduced-motion: reduce)")` in `SignalAlertLayer.tsx:48-57` renders static high-contrast rings as fallback.
- **Provider & Auth Guard Hierarchy (`src/app/layout.tsx:43-45`, `src/components/providers/AppProviders.tsx:9-19`):**
  - `ThemeProvider` → `AuthProvider` → `RealtimeProvider` → `AuthGuard` → `{children}`.
  - **`AuthGuard.tsx:17-61`** blocks rendering and redirects via `router.replace("/login")` for **every route** where `!isAuthenticated && pathname !== "/login"`.
  - **`AppShell.tsx:26-59`** enforces defense-in-depth (`if (isLoading || !isAuthenticated) return null;`), renders fixed `56px` `Header` + `256px`/`64px` collapsible `Sidebar` (`Sidebar.tsx:83-85`) + `<main className="flex-1 min-w-0 overflow-y-auto bg-canvas p-6">`. `/network-map` passes `fullWidth` (`network-map/page.tsx:1123`) to disable `max-w-[1136px] mx-auto` while respecting the exact desktop width budget (`600px + 16px + 360px = 976px` @ `1280px`; `720px + 16px + 400px = 1136px` @ `1440px`, `clients/DESIGN.md:225-227`).

### 1.3 Backend Go Architecture (`backend-go/`)

- **Go `1.27.3` Modular Monolith** (`.go-version:1`, `backend-go/go.mod:1-14`): `gorilla/websocket v1.5.3`, `eclipse/paho.mqtt.golang v1.4.3`, `lib/pq v1.12.3`, `go.uber.org/goleak v1.3.0`.
- **HTTP Router (`backend-go/internal/api/router.go:81-188`):**
  - Unauthenticated on `rootMux`: health check, `POST /api/v1/auth/...`, and `GET /api/v1/ws/realtime` (self-authenticates via single-use ticket query param).
  - Protected on `apiMux` under `auth.AuthMiddleware(jwtService)`: monitoring (`/api/v1/gateways`, `/api/v1/nodes`), alerts (`/api/v1/alerts`), channels, device provisioning, join requests, admin test mode, and all 18 Spatial REST routes (`SpatialHandler.RegisterRoutes`, `backend-go/internal/api/spatial_handler.go:73-92`).
- **PostgreSQL 16 Spatial Schema (`backend-go/migrations/000011_spatial_network_monitoring.up.sql:1-180`):** 5-tier relational hierarchy (`spatial_maps` → `spatial_zones`, `gateway_spatial_placements`, `node_spatial_placements`) enforcing Co-Map invariants at the DB layer via composite foreign keys.

### 1.4 Read-Only Verification of Legacy `/home/khanh/projects/app_service`

Read-only inspection of `/home/khanh/projects/app_service/package.json` (L1–74), `src/pages/GPSPage.jsx` (L1–95), and `src/components/Dashboard/GPS/MapViewer.jsx` (L1–202) confirms **`$WT/clients/web-dashboard` is the sole authoritative codebase**:

| Dimension | Legacy `app_service` (`GPSPage` / `MapViewer.jsx`) | Authoritative `$WT/clients/web-dashboard` (`/network-map`) |
|---|---|---|
| Stack | React `19.1.1` + Vite `7.1.2` + Tailwind v4 + `react-router-dom` + Radix UI + Recharts + Vitest | Next.js `16.4.5` App Router + React `19.0.0` + Tailwind `3.4.16` + pure TS/SVG + `node --test` |
| Domain | Generic UWB/GPS indoor positioning (`/api/devices`, `/ws/global`, anchors & tags) | Industrial LoRa P2P Event-Only MAC V2 (Gateways, Nodes, Zones, CAD calibration, RF RSSI/SNR) |
| Coordinate System | `0..100%` bottom-left Y-inverted (`100 - y`, `MapViewer.jsx:50-51,135`) | `[0, 1]^2` top-left normalized (`x_norm, y_norm`) with IEEE-754 affine viewport |
| Layers & Visuals | Single flat overlay (`MapViewer.jsx:116-196`), `animate-ping`, `shadow-lg`, no zoom/pan, no links/zones/RF | 7 co-registered layers (`L01..L07`), `[0.5, 8.0]` affine zoom/pan, Zero-Shadow baseline |
| Ported Pattern | Only the `ResizeObserver` `fitFrame` 0.5px hysteresis concept (`MapViewer.jsx:15-43`) | Clean-room pure-TS implementation in `src/lib/spatial/viewport.ts:49-128` |

---

## 2. Spatial Map Architecture

### 2.1 Custom Floorplan Upload & Authenticated Blob Rendering

- **Client Pre-Upload Validation (`src/lib/spatial/fileValidation.ts:14-581`):** Mirrors Go `domain/spatial_image.go` with zero pixel-buffer allocation (header-only byte parsing):
  - Allowed formats: static **PNG**, **JPEG**, **WebP** only.
  - Hard bounds: `MAX_MAP_IMAGE_BYTES = 15 MiB` (`15,728,640` bytes, L14), `MAX_MAP_DIMENSION_PX = 8192` (`1..8192 px`, L15), `MAX_MAP_TOTAL_PIXELS = 50_000_000` (50 MP decompression-bomb cap, L16).
  - Security rejections: SVG/XML/HTML/DOCTYPE markup (leading 4 KiB scan + ext/MIME, `SVG_FORBIDDEN`, L29–95), animated WebP (`ANIM`/`ANMF` chunks or `VP8X` `0x02` flag, `ANIMATED_IMAGE_FORBIDDEN`, L286–292,341–347), and 3-way magic-bytes vs. extension vs. declared-MIME mismatch (`IMAGE_FORMAT_MISMATCH`, L507–525).
- **Authenticated Binary Image Delivery (`src/lib/api/client.ts:218-339`, `src/lib/api/spatial.ts:154-170`, `backend-go/internal/api/spatial_handler.go:27,405-408`):**
  - Frontend fetches `GET /api/v1/maps/{map_id}/image` with `Authorization: Bearer <token>` (never JWT in query string) via `fetchAuthenticatedBlobUrl()`. Rejects `image/svg+xml` (`415 SVG_FORBIDDEN`, `client.ts:303-309`) and returns `{ objectUrl, mimeType, etag, revoke }`.
  - Backend enforces `Content-Security-Policy: default-src 'none'; img-src 'self'; sandbox`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=0, must-revalidate`, and `ETag`.
  - `src/app/network-map/page.tsx:393-443` keys image fetches by `${activeMap.map_id}:${activeMap.image_sha256}` with `AbortController` cancellation and guaranteed `URL.revokeObjectURL()` cleanup on map switch or unmount.
  - `BaseMapLayer.tsx:19-62` renders `<img src={imageObjectUrl} className="w-full h-full block object-fill select-none pointer-events-none" />` inside `Layer 01` (`z-10`).

### 2.2 Multi-Map Lifecycle & Image Replacement (`MapManagementModal.tsx`, `spatial.ts`)

- **Lifecycle States:** `ACTIVE` | `ARCHIVED` (`src/types/spatial.ts:13`). Toolbar checkbox `showArchivedMaps` (`network-map/page.tsx:1209-1217`) toggles visibility of archived maps; archived maps are excluded from new join-approval assignment (`nodes/page.tsx:1300`).
- **Optimistic Revision CAS:** All metadata updates (`PATCH /api/v1/maps/{map_id}`), image replacement (`POST /api/v1/maps/{map_id}/image`), calibration mutations, zone edits, and device placements carry `expected_revision` and reconcile `409 REVISION_CONFLICT`.
- **Replace Image & Aspect-Ratio Guard (`calibration.ts:167-198`, `MapManagementModal.tsx:215-279`):**
  - Uses exact BigInt cross-multiplication (`|W_new*H_old - W_old*H_new| * 200 > W_old*H_new`, i.e., `0.5%` delta).
  - `<= 0.5%` delta: preserves coordinates, transitions calibration to `STALE` (banner at `network-map/page.tsx:1394-1418`).
  - `> 0.5%` delta: backend returns `409 ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED` unless `confirm_reset=true`, which resets calibration and flags `placement_review_required: true` (banner + ack button at `network-map/page.tsx:1367-1391`).
- **Safe Map Deletion (`MapManagementModal.tsx:281-309`):** Returns `409 MAP_IN_USE_CONFIRM_REQUIRED` when gateways/nodes are bound; ADMIN confirms with `?force_unassign=true`.

### 2.3 5-Tier Co-Map Placement (`Map --< Gateway --< Node`)

- **Database Enforcement (`000011_spatial_network_monitoring.up.sql:115-173`):**
  - `gateway_spatial_placements` has `UNIQUE(gateway_id, map_id)`.
  - `node_spatial_placements` holds 4 composite FKs: `(gateway_id, node_id) -> node_health`, `(network_id, device_mac_bytes) -> devices` (prevents ghost coordinates when a `node_id` is purged and reassigned to new hardware MAC), `(gateway_id, map_id) -> gateway_spatial_placements ON UPDATE CASCADE ON DELETE RESTRICT`, and `(map_id, zone_id) -> spatial_zones ON DELETE SET NULL (zone_id)`.
  - Paired nullability check `(x_norm IS NULL) = (y_norm IS NULL)` distinguishes `UNPLACED` vs. `PLACED`; `x_norm IS NOT NULL OR zone_id IS NULL` forbids unplaced nodes from belonging to a zone.
- **Join Approval Integration (`src/app/nodes/page.tsx:1270-1320`, `backend-go/internal/api/join_request_handler.go:290-323`):** Approving a pending join request accepts optional `map_id` (post-commit non-rollback hook). If the parent Gateway is already on a map, the Node is restricted to that map; if the Gateway is unmapped, ADMIN auto-binds Gateway + Node as `UNPLACED`, whereas OPERATOR sees a disabled map select.
- **Unplaced Devices Tray (`UnplacedDevicesTray.tsx:40-361`):** Collapsible bar above the split-pane showing `UNPLACED` Gateways/Nodes. Supports both HTML5 drag-and-drop (`application/x-spatial-device`, `SpatialViewport.tsx:294-324`) and click-to-arm (`armedPlacement`, `network-map/page.tsx:960-963`) placement. Nodes whose parent Gateway belongs to another map show a read-only map-switch button rather than permitting illegal cross-map drops.

### 2.4 Viewport, Gesture State Machine, Calibration & Planar Zone Math

- **Affine Viewport (`src/lib/spatial/viewport.ts:8-321`, `SpatialViewport.tsx:98-440`):**
  - Aspect-preserving letterbox frame (`baseWidth`, `baseHeight`, `offsetX`, `offsetY`) inside the viewport container, updated via `ResizeObserver` with `RESIZE_HYSTERESIS_PX = 0.5` (`viewport.ts:10,53-68`).
  - Single shared CSS affine transform on `[data-testid="spatial-stage"]` (`SpatialViewport.tsx:421-432`):
    ```css
    transform-origin: 0 0;
    transform: translate3d(panX, panY, 0) scale(scale);
    ```
  - Scale clamped to `[0.5, 8.0]` (`MIN_VIEWPORT_SCALE = 0.5`, `MAX_VIEWPORT_SCALE = 8.0`). Wheel zoom (`1.15x` per tick) and button zoom (`1.25x`) anchor around cursor/center via `zoomViewportAtPoint()`.
  - Forward projection (`viewport.ts:133-141`): `u = offsetX + panX + scale * (x_norm * baseWidth)`, `v = offsetY + panY + scale * (y_norm * baseHeight)`. Inverse projection (`viewport.ts:147-196`) maintains `< 1e-9` float64 roundtrip error.
- **Pointer Gesture State Machine (`src/lib/spatial/gestures.ts:13-241`, `DeviceMarkersLayer.tsx:163-240`):**
  - Threshold: `POINTER_DRAG_THRESHOLD_PX = 5.0` CSS px (`gestures.ts:13`).
  - Movement `< 5.0px` → `NAVIGATE_DETAIL` directly to `/nodes/N-xxx?gateway_id=GW-xx` or `/gateways/GW-xx` (`navigation.ts:15-29`).
  - Movement `>= 5.0px` in `EDIT_PLACEMENT` (when authorized: `ADMIN` drags GW+Node; `OPERATOR` drags Node only; `VIEWER`/Demo/Presentation always locked) → `DRAGGING` live preview → `COMMIT_DRAG` with optimistic CAS (`expected_revision`) or `Escape`/`pointercancel` rollback (`ROLLBACK_DRAG`, zero API calls).
  - Cross-map Gateway move triggers `409 GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED` → `GatewayRelocateConfirmModal.tsx:29-116` → retries with `confirm_relocate_nodes: true`, cascading bound nodes to `UNPLACED` on the target map (`network-map/page.tsx:699-756`).
- **2-Point CAD Calibration & 4-Gate 2D Distance (`src/lib/spatial/calibration.ts:20-351`):**
  - Intrinsic pixel span `hypot((xB - xA)*W_px, (yB - yA)*H_px) >= 10.0 px` (`MIN_CALIBRATION_PIXEL_SPAN`), `0 < real_distance_m <= 100_000` → `scale_m_per_px = real_distance_m / pixel_distance_px`.
  - **4-Gate Distance Calculation (`computeNodeGatewayDistance2dM`, L116–160):** Returns `null` (rendered as `—`) unless (1) Node & Gateway share `map_id`, (2) Node is `PLACED` in `[0,1]^2`, (3) Gateway is `PLACED` in `[0,1]^2`, and (4) `map.calibration_status === "VALID"` with positive finite `scale_m_per_px`.
  - **Dynamic 1-2-5 Scale Bar (`computeScaleBar`, L246–313)** in `ScaleBarHud` (`GridCalibrationLayer.tsx:222-254`) and ephemeral client-only 2-point **Measurement Ruler** (`computeRulerMeasurement`, L318–344, accessible to all 3 roles including `VIEWER`).
- **Planar Zone Geometry (`src/lib/spatial/geometry.ts:18-557`):**
  - `GEOMETRY_EPSILON = 1e-9`, `3..256` vertices (`RECTANGLE == 4`), Shoelace signed area check, collinear/duplicate rejection, 180° fold-back spike & non-adjacent edge self-intersection rejection (`ZONE_SELF_INTERSECTING` → 422), positive-area overlap check allowing shared-edge/vertex touch (`ZONE_OVERLAP` → 409), boundary-inclusive PiP with ascending `BigInt(zone_id)` tie-break (`0..1` Zone per Node).

---

## 3. Current Network Visualization Architecture

### 3.1 7-Layer Stage & Z-Index Stack

All 7 spatial layers mount as siblings inside `[data-testid="spatial-stage"]` (`SpatialViewport.tsx:421-440`), sharing the identical affine transform (`0.0px` theoretical inter-layer drift):

| Layer | Component | Z-Index | DOM / SVG Structure | Hit-Testing (`pointer-events`) | Opacity Control |
|---|---|---|---|---|---|
| **L01** | `BaseMapLayer.tsx` | `z-10` | HTML `<div>` + `<img>` (`object-fill`, Blob `objectURL`) | Always `none` | `0.20–1.00` (default `1.00`) |
| **L02** | `GridCalibrationLayer.tsx` | `z-20` | SVG (`viewBox="0 0 W H"`, `preserveAspectRatio="none"`): 10-col grid, A–B segment, P1–P2 ruler + pill | Always `none` | `0.10–0.80` (default `0.35`) |
| **L03** | `ZonePolygonLayer.tsx` | `z-30` | SVG (`viewBox="0 0 W H"`): `<polygon>` zones, centroid name+count pills, red border on active alert zone, draft polygon + vertex handles | `auto` ONLY in `ZONE_DRAW`/`ZONE_EDIT`; `none` otherwise | `0.05–0.40` (default `0.16`) |
| **L04** | `NetworkLinksLayer.tsx` | `z-40` | SVG (`viewBox="0 0 W H"`): straight dashed `<line>` GW↔Node + midpoint `<rect>`/`<text>` distance pill (`formatDistanceMeters`) | Always `none` | Fixed `1.0` |
| **L05** | `DeviceMarkersLayer.tsx` | `z-50` | HTML `<div>` + positioned `<button>` markers (`left: x%`, `top: y%`, counter-scaled `1/max(scale,0.5)`) | `auto` on buttons in `VIEW_NAVIGATE`/`EDIT_PLACEMENT`/`PRESENTATION`; `none` in draw/calib/measure | Fixed `1.0` |
| **L06** | `SignalAlertLayer.tsx` | `z-[60]` | SVG (`viewBox="0 0 W H"`): Node→GW dashed pulse `<line>` (`.spatial-canvas-pulse`) + 2 `<circle>` ripples (`.spatial-canvas-ripple`) or static ring (`reducedMotion`) | Always `none` | Fixed `1.0` |
| **L07** | `RfQualityOverlayLayer.tsx` | `z-[70]` | HTML `<div>` + positioned pills (`translate(-50%, 22px) scale(counterScale)`): `RSSI dBm · SNR dB` + `STALE` badge | Always `none` | Fixed `1.0` |
| **HUD / Chrome** | `SpatialViewport`, Popover, Overlays, Modals, Toast | `z-[80]` HUDs, `z-[90]` LayerPopover, `z-[95]` Presentation, `z-[100]` MapModal, `z-[110]` RelocateModal, `z-[120]` Toast | HTML Zero-Shadow surfaces | `data-spatial-interactive="true"` prevents stage pan/click | N/A |

### 3.2 Component Anatomy & State Mapping

- **Device Markers (`DeviceMarkersLayer.tsx:61-93,249-407`):**
  - **Gateway Marker:** `32×32px` rounded-md square (`border-2`), `Radio` icon (`16px`), monospace `gateway_id` pill underneath. Uses only binary `gwInfo?.online` (`border-state-connected` vs `border-state-offline`).
  - **Node Marker:** `28×28px` circle (`border-2`), `Cpu` icon (`14px`), `10×10px` top-right status dot, monospace `N-xxx` code pill underneath (turns `border-state-warning text-state-warning` during 10s `activeRxNodeKeys` window, or `border-interactive` when `hoveredNodeKey` matches).
  - **Node Status Mapping (`nodeStatus.ts:75-131`, `DeviceMarkersLayer.tsx:61-93`):**
    - `ONLINE` → `tone: "connected"` → `bg-state-active` / `border-state-active`
    - `WAITING` → `tone: "waiting"` → `bg-amber-500` / `border-amber-500` (raw Tailwind, not CSS token)
    - `HANDSHAKE_FAIL` → `tone: "handshake_fail"` → `bg-rose-600` / `border-rose-600` (raw Tailwind, not CSS token)
    - `OFFLINE` / `UNSYNCED` / `UNKNOWN` → `tone: "disconnected"` → `bg-state-offline` / `border-state-offline`
- **Network Links (`NetworkLinksLayer.tsx:29-144`):**
  - Draws a straight dashed line (`stroke-dasharray`) between same-map placed Gateway and Node.
  - Stroke color is static `--color-state-connected` (`opacity 0.48`), switching to `--color-interactive` (`opacity 0.95`, `1.6x` width) only on `hoveredNodeKey === nodeKey`.
  - Distance pill is always rendered at exact midpoint `((x1+x2)/2, (y1+y2)/2)` even when uncalibrated (`—`).
- **Signal & Alert Waves (`SignalAlertLayer.tsx:21-162`, `globals.css:72-118`):**
  - Severity stroke: `P0_EMERGENCY` → `--color-state-critical`, `P1_HIGH` → `--color-state-warning`, `P2_MEDIUM`/`P3_NORMAL` → `--color-interactive`.
  - Ripple: two `<circle>` elements (`r = baseRadius` unfilled + `r = 0.65*baseRadius` filled `0.22`) animated by `.spatial-canvas-ripple` (`scale(0.35) -> scale(2.8)`, `opacity 0.92 -> 0`, `2.8s cubic-bezier(0.22, 1, 0.36, 1) forwards`).
  - Packet pulse: single `<line>` from Node `(nx, ny)` to Gateway `(gwx, gwy)` animated by `.spatial-canvas-pulse` (`stroke-dashoffset: 48 -> 0`, `opacity 0.95 -> 0`, `1.8s linear forwards`).
  - Wave TTL in queue: `WAVE_TTL_MS = 3200 ms`, pruned every `500 ms` (`network-map/page.tsx:543-549`).
- **RF Quality Overlay (`RfQualityOverlayLayer.tsx:24-115`):**
  - Threshold border classes: `rssi >= -85` → `border-state-active`, `rssi >= -105` → `border-state-warning`, `< -105` → `border-state-critical`, stale/null → `border-border`.
  - Safely preserves `0.0 dB` SNR via `typeof v === "number" && Number.isFinite(v)` (never falsy-checks `snr`).
- **Sidebar Synchronization (`NetworkNodeListPanel.tsx:57-338`):**
  - Two-line rows: Line 1 = status dot + `GW · N-xxx` + truncated name + 2D distance + RSSI + Focus crosshair button (`focusNormalizedPoint(..., minScale=2.0)`); Line 2 = zone name + raw `status` enum + `RX mới` badge (10s TTL) + `SNR` + `STALE` + `last_seen_at` (`HH:MM:SS`).
  - Bidirectional hover sync via shared `hoveredNodeKey` state (`network-map/page.tsx:167`). Clicking row navigates directly to Node Detail.
- **Presentation & RF Analytics (`PresentationOverlay.tsx`, `RfAnalyticsPanel.tsx`):**
  - Fullscreen `fixed inset-0 z-[95]` overlay supports `LIVE` (WSS, drag locked) and `DEMO` (in-memory `demoSimulation.ts` ticking every `750ms`, 3 scenarios: `SPARSE_ALERTS`, `BURST_TRAFFIC`, `GATEWAY_FAILOVER`, non-dismissible amber warning banner, `assertNotDemoWrite()` write barrier).
  - Below split-pane: `RfAnalyticsPanel.tsx` renders pure-SVG `RSSI vs. Distance` and `SNR vs. Distance` scatter plots (clickable points → Node Detail), Zone RF stats table (Min/Avg/Median over fresh samples only), and 12-column CSV (with formula-injection neutralization preserving negative numbers) + JSON export.

### 3.3 Current Visual, UX & Performance Shortcomings (Redesign Drivers)

1. **L06 Packet Pulse Animation Defect (`globals.css:87-100`, `SignalAlertLayer.tsx:110-119`):**
   - `.spatial-canvas-pulse` uses a hardcoded CSS `stroke-dashoffset: 48 -> 0` inside an SVG whose `viewBox` is `0 0 image_width_px image_height_px` (e.g., `2000×1000`). A 48-unit offset shift moves dashes by only ~2.4% of map width and does **not** render a coherent directional packet/energy impulse traversing the full Node→Gateway link length, nor does it scale with link length or viewport zoom (`invScale`).
   - Additionally, **no Gateway RX arrival feedback** exists on the target Gateway when an event arrives, even though the underlying physical truth of `ALERT_TRIGGERED` is a Gateway RX ingestion event.
2. **Severe Label & Pill Overlap / Visual Clutter (`DeviceMarkersLayer.tsx:371-405`, `RfQualityOverlayLayer.tsx:95-100`, `NetworkLinksLayer.tsx:114-138`):**
   - `RfQualityOverlayLayer` positions every RF pill at `transform: translate(-50%, 22px) scale(counterScale)` relative to the node center, directly colliding with `DeviceMarkersLayer`'s own `N-xxx` label pill placed immediately below the `28px` node circle (spanning roughly `+15px..+34px` below center).
   - `NetworkLinksLayer` unconditionally renders a midpoint distance pill on **every** link simultaneously (even when uncalibrated `—` or when 5+ nodes fan into one Gateway), creating stacked, illegible badges across dense topologies.
   - No decluttering policy, zoom-dependent LOD (Level of Detail), or progressive disclosure (e.g., showing link distance/RF details on hover/select or cleanly offset without collision).
3. **Weak Visual Encoding of Link Health, Topology Hierarchy & Device State:**
   - L04 links encode **zero RF or liveness semantics** — an offline node, a weak `-115 dBm` stale link, and a strong `-70 dBm` online link all draw the exact same dashed blue line (`--color-state-connected`, `0.48` opacity).
   - Gateway markers ignore operational mode (`ACTIVE`, `AUTONOMOUS`, `RECOVERY`, `FAULT`, `BOOTSTRAP`, `OFFLINE`) and reduce everything to a binary `online` boolean (`DeviceMarkersLayer.tsx:263`).
   - Node marker status uses off-palette raw Tailwind classes (`bg-amber-500`, `bg-rose-600`) instead of `DESIGN.md` semantic tokens (`--color-state-warning`, `--color-state-critical`), and `OFFLINE`, `UNSYNCED`, `UNKNOWN` are visually indistinguishable on the canvas.
4. **No Persistent Selection / Inspection State (Hover-Only Coupling):**
   - There is no `selectedDeviceKey` state distinct from transient `hoveredNodeKey`. Clicking the Focus button in `NetworkNodeListPanel` sets `hoveredNodeKey` (`network-map/page.tsx:1040`), which disappears the moment the pointer crosses another node or leaves the row. Gateways have zero hover/focus synchronization with the sidebar or links.
   - Clicking a node marker immediately navigates away to `/nodes/N-xxx?gateway_id=GW-xx` (required `<5px` click invariant for production E2E-23), leaving no lightweight contextual hover readout/inspector summary for rapid triage without leaving the map.
5. **Pan/Zoom Performance Bottleneck & Architectural Duplication (`network-map/page.tsx`, `SpatialViewport.tsx`):**
   - Every `pointermove` pixel during canvas pan updates React state `transform` in `SpatialViewport.tsx:255`, which triggers `useEffect(() => onFrameChange?.(frame))` (L164–166) → `setViewportFrame` in the **1,918-line `NetworkMapPage` monolith**, forcing full React reconciliation of all 7 layers, `NetworkNodeListPanel`, `RfAnalyticsPanel`, and modals at 60Hz!
   - `NetworkMapPage` duplicates the entire 7-layer `<SpatialViewport>` composition twice (lines 1511–1636 for main workspace, lines 1714–1826 for `PresentationOverlay`).
   - SVG layers compute `invScale` and rebuild all SVG DOM elements on every scale tick instead of cleanly separating transform-only pan/zoom from throttled/GPU-composited rendering or vector-effect/counter-scaling.
   - In `SignalAlertLayer.tsx:136-154`, CSS `transform-box: fill-box` SVG circle scaling can trigger inconsistent sub-pixel rasterization across browsers at extreme zoom (`8.0x`) and lacks smooth lifecycle synchronization with `requestAnimationFrame` or SVG SMIL/WAAPI timing.

---

## 4. Real-Time Event Pipeline (`Device → Gateway → MQTT 5.0 → Go Backend → WSS → Frontend`)

### 4.1 End-to-End Physical & Software Data Flow

Verified across `docs/adr/0004-pure-cad-csma-ca-mac.md` (L36–139), `backend-go/internal/mqtt/subscriber.go` (L32–619, 928–1141), `backend-go/internal/realtime/events.go` (L13–278) & `hub.go` (L34–231), `backend-go/internal/presence/rf_tracker.go` (L8–562), `contracts/api/websocket.md` (L1–49), `src/lib/realtime/useWebSocketHub.ts` (L23–204), `src/lib/realtime/RealtimeContext.tsx` (L1–46), `src/lib/spatial/realtimeQueue.ts` (L1–314), and `src/app/network-map/page.tsx` (L445–564):

```text
[Sensor Node (ESP32 + SX1276, Battery, Deep Sleep)]
  1. Physical Button EXT0 wakeup -> build UP_EVENT (0x41, 26B, AES-128-CCM-8)
  2. SX1276 CAD (~1.5-2 LoRa symbols) + Exponential Random Backoff [16..256ms], max 5 retries
  3. TX UP_EVENT on static VN920 channel (CH00-CH10, BW 125kHz, <= +14 dBm)
  4. Single RX window (T_rx_ack = 200ms) awaiting Gateway DOWN_EVENT_ACK (0x42, 19B) -> Deep Sleep
         │  LoRa P2P RF (MAC V2 — ADR-0004; TDMA fully superseded)
         ▼
[Gateway (ESP32 + SX1276, Mains-powered, Continuous RX 24/7)]
  5. RxDone -> authenticate CCM-8 + replay check -> persist WAL/SQLite
  6. Immediate TX DOWN_EVENT_ACK (0x42, 19B) -> return to MODE_RXCONTINUOUS
  7. Publish MQTT 5.0/TLS:
       • iot/v1/gw/{gw}/uplink/alert      (JSON alert + optional nested "rf": {rssi_dbm, snr_db, ...})
       • iot/v1/gw/{gw}/uplink/rf-metrics (JSON single/batched RF samples)
       • iot/v1/gw/{gw}/uplink/status     (JSON birth/LWT online/offline)
       • iot/v1/gw/{gw}/uplink/heartbeat  (Binary 0x01 GW HB, 0x02 Node Bitmap, 0x03 Handshake Done)
       • iot/v1/gw/{gw}/uplink/join-hello|join-request
         │  MQTT 5.0 / TLS (Mosquitto Broker)
         ▼
[Go Modular Monolith Backend (GatewayStatusSubscriber)]
  8. handleAlertMessage (subscriber.go:417-580):
       - Updates in-memory presenceTracker + RFTracker (if wire["rf"] present; 300s node freshness)
       - Persists domain.Event to PostgreSQL (eventStore.RecordEvent)
       - Calls hub.BroadcastAlert -> WSS ALERT_TRIGGERED (NO RSSI/SNR in WSS payload!)
  9. handleRFMetricsMessage (subscriber.go:1016-1141):
       - Updates in-memory RFTracker ONLY -> emits ZERO WSS events
 10. handleHeartbeatMessage / handleMessage / JoinRequestHandler:
       - Broadcasts WSS GATEWAY_STATUS_CHANGED & NODE_STATUS_CHANGED (WAITING / ONLINE / HANDSHAKE_FAIL)
         │  WSS (/api/v1/ws/realtime?ticket=<single-use 30s ticket>)
         ▼
[Frontend Web Dashboard (useWebSocketHub -> RealtimeContext -> NetworkMapPage)]
 11. SpatialRealtimeQueue.ingestEnvelope() on ALERT_TRIGGERED:
       - 3-key dedup -> enqueues RealtimeWaveItem (cap MAX=24, TTL 3200ms) -> L06 SignalAlertLayer
       - Sets activeRxNodeKeys (TTL 10_000ms) -> L05 warning border + Sidebar "RX mới" badge + L03 alertZoneIds
       - Triggers 400ms debounced GET /api/v1/nodes?limit=100 -> refreshes RSSI/SNR/rf_stale/last_seen_at
       - NEVER promotes node.status to ONLINE on ALERT_TRIGGERED
```

### 4.2 Exact WSS Envelope & Event Types Inventory

Canonical envelope (`backend-go/internal/realtime/events.go:50-57`, `src/types/api.ts:319-326`):
```json
{
  "schema_version": "1.0-draft",
  "event_id": "<UUIDv4 generated by Go Backend>",
  "type": "<RealtimeEventType>",
  "emitted_at": "2026-12-08T07:00:00Z",
  "cursor": null,
  "payload": { ... }
}
```

| WSS Event `type` | Emitted by Go Backend? | Exact Payload Fields (`events.go` / `subscriber.go`) | Consumed by `/network-map`? | Notes |
|---|---|---|---|---|
| **`ALERT_TRIGGERED`** | **Yes** (`subscriber.go:569`, `hub.go:183`) | `gateway_id` (string), `node_id` (1..254), `alert_id` (decimal string), `event_ref` (u32), `event_code` (u8), `event_value` (i16), `severity` (`P0_EMERGENCY`\|`P1_HIGH`\|`P2_MEDIUM`\|`P3_NORMAL`), `triggered_at` (`string\|null`) | **Yes** (`network-map/page.tsx:484-494`) | Primary L06 wave trigger + 10s RX badge + 400ms debounced REST RF refresh. **Does NOT contain RSSI/SNR/ToA/TX time.** |
| **`NODE_STATUS_CHANGED`** | **Yes** (`subscriber.go:350`, `join_request_handler.go:242,269`) | `gateway_id`, `node_id` (1..254), `status` (`ONLINE`\|`OFFLINE`\|`UNSYNCED`\|`UNKNOWN`\|`WAITING`\|`HANDSHAKE_FAIL`), `updated_at` (UTC `Z` or `null`) | **Yes** (`network-map/page.tsx:495-511`) | Strict `(gateway_id, node_id)` match; updates `status` (and `last_seen_at` only when `ONLINE`). |
| **`GATEWAY_STATUS_CHANGED`** | **Yes** (`subscriber.go:247,289,408`) | `gateway_id`, `mode` (`BOOTSTRAP`\|`ACTIVE`\|`AUTONOMOUS`\|`RECOVERY`\|`FAULT`\|`OFFLINE`), `last_seen_at` (`string\|null`) | **Yes** (`network-map/page.tsx:512-530`) | Updates `mode`, `online` (`mode !== "OFFLINE"`), `operating` (`ACTIVE` or `AUTONOMOUS`), `last_seen_at`. |
| **`NODE_JOIN_REQUEST`** | **Yes** (`subscriber.go:720-738`) | `id`, `device_mac`, `gateway_id`, `rssi`, `snr`, `status`, `created_at` | No (ignored by `network-map`) | Consumed on `/nodes` provisioning queue; safe ignore on `/network-map`. |
| **`SCHEDULE_STATE_CHANGED`** | Legacy helper only (`hub.go:192`) | `gateway_id`, `schedule_id`, `version`, `state` | No | Superseded by ADR-0004 (MAC V2 has no TDMA schedules). |
| **`TELEMETRY_UPDATE`** | Legacy helper only (`hub.go:265`) | `gateway_id`, `node_id`, `reading_id`, `event_id`, `observed_at`, `data` | No | Deprecated historical playback only (`websocket.md:20`). |
| **`COMMAND_STATE_CHANGED`** | Not implemented in `events.go` | Proposed in `websocket.md:24` | No | Safely ignored if ever emitted. |
| `ALERT_ACKNOWLEDGED` | **Never emitted** (`alert_handler.go` has no hub) | N/A | **Explicitly ignored** (`realtimeQueue.ts:178-186`) | UI alert ACK MUST emit zero RF waves (`DEC-R0-06`, E2E-19). |

### 4.3 Deduplication, Bounding, Reconnection & Telemetry Truthfulness Confirmation

- **3-Key Deduplication (`src/lib/spatial/realtimeQueue.ts:199-225`):**
  1. `env:${envelope.event_id}` (if non-empty)
  2. `alert:${payload.alert_id}`
  3. `ref:${payload.gateway_id}:${payload.node_id}:${payload.event_ref}` (when `event_ref > 0`)
  - Bounded `seenKeys` Set (`MAX_SEEN_EVENT_KEYS = 2000`, FIFO eviction, L23,148–155).
- **Animation & Badge Bounds (`realtimeQueue.ts:22-26,242-248`):**
  - `MAX_ACTIVE_ANIMATIONS = 24` (oldest waves evicted on burst > 24).
  - `WAVE_TTL_MS = 3200 ms`, `RX_BADGE_TTL_MS = 10_000 ms`, `RF_REFRESH_DEBOUNCE_MS = 400 ms`.
  - Clean `reset()` purge on map switch and unmount (`network-map/page.tsx:361-368,470-475`).
- **WebSocket Lifecycle & Resync (`useWebSocketHub.ts:73-180`, `network-map/page.tsx:553-564`):**
  - Auth: `POST /api/v1/auth/ws-ticket` (30s single-use ticket) → `ws(s)://{host}/api/v1/ws/realtime?ticket=...` (zero token logging).
  - Reconnect: exponential backoff `min(1000 * 2^attempt, 30000)` with `±20%` jitter (`0.8..1.2`).
  - Resync: On `prevConn !== "CONNECTED" && connectionState === "CONNECTED"`, `/network-map` invokes `refreshAll()` (REST snapshot reconciliation for maps, placements, gateways, and nodes). Note: `getNodes({ limit: 100 })` (`network-map/page.tsx:249,455`) fetches up to 100 nodes per request without pagination loop.
- **Hard Architectural Truthfulness Confirmation (Critical for Redesign Semantics):**
  1. **Gateway-RX / Backend-Ingested Only:** The frontend **ONLY** observes events **after** the Gateway has already received the LoRa uplink, written WAL, sent `DOWN_EVENT_ACK`, published MQTT, and the Go backend has ingested it (`subscriber.go:448,566-579`).
  2. **No Air-Interface TX Start Timestamp:** Neither the Node nor the Gateway sends a Node TX-start timestamp to the frontend. `triggered_at` in WSS `ALERT_TRIGGERED` is set to backend `observedAt := s.nowUTC()` (`subscriber.go:448,501,567`); even Gateway's `radio_rx_monotonic_us` is not forwarded to WSS.
  3. **No Downlink Visualization Event:** `DOWN_EVENT_ACK` (0x42), `downlink/join-wait`, `downlink/join-grant`, `downlink/node-revoke`, and `downlink/test-mode` (`subscriber.go:743-880`) produce **zero** WSS visualization frames. Any redesign MUST NOT fabricate "downlink ACK received" animations or claim real-time radio-ACK confirmation from UI alert ACK.
  4. **No ToA / CAD / Backoff / Live RF in WSS Payload:** Spreading Factor, Bandwidth, Time-on-Air (ToA), CAD retry counts, and per-packet RSSI/SNR are **absent** from `ALERT_TRIGGERED`. Live RSSI/SNR/stale metadata is fetched out-of-band via the 400ms debounced `GET /api/v1/nodes` REST call backed by `RFTracker` (`DefaultNodeRFFreshness = 300s`, `rf_tracker.go:10`).
  5. **Therefore:** Any Node→Gateway packet animation on L06 must be honestly designed and labeled as an **event-receipt visual representation** (visualizing a Gateway-confirmed uplink event along the logical Node→Gateway link, not a sub-millisecond live RF air-interface oscilloscope).

---

## 5. Non-Regression Inventory & Task Dependency Implications

### 5.1 Must-Preserve Functional Capabilities, Routes & Contracts

| Category | Must-Preserve Surface / Invariant | Verification Source |
|---|---|---|
| **Routes** | `/`, `/monitoring`, `/network-map`, `/gateways`, `/gateways/[id]`, `/nodes`, `/nodes/[id]`, `/users`, `/test`, `/settings`, `/login` | `src/app/**/page.tsx`, `Sidebar.tsx:21-29` |
| **Sidebar Navigation** | Exact 5 top-level entries (`Tổng quan`, `Theo dõi`, `Bản đồ mạng`, `Quản lý` [Gateway/Node/Người dùng], `Cài đặt`, plus ADMIN-only `Test`), `data-testid="sidebar-nav-network-map"` | `Sidebar.tsx:88-245`, `DESIGN.md:209-219`, E2E-01 |
| **18 Spatial REST APIs** | Full CRUD on `/api/v1/maps/*`, `/calibration`, `/zones/*`, `/spatial/placements`, `/spatial/nodes/{gw}/{node}/placement`, `/spatial/gateways/{gw}/placement` | `src/lib/api/spatial.ts:61-372`, `spatial_handler.go:73-92`, `contracts/api/openapi.yaml:588-1200` |
| **8 Canonical `409` Codes** | `MAP_IN_USE_CONFIRM_REQUIRED`, `ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED`, `ZONE_OVERLAP`, `REVISION_CONFLICT`, `GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED`, `GATEWAY_NOT_ASSIGNED_TO_MAP`, `NODE_MAP_MISMATCH_WITH_GATEWAY`, `NODE_DEVICE_IDENTITY_MISSING` | `src/types/spatial.ts:44-52` |
| **RBAC Matrix** | `ADMIN`: full map/zone/calib/GW+Node placement/delete; `OPERATOR`: map create/edit/archive, zone/calib, Node-only placement (no GW drag/relocate, no map delete/replace image); `VIEWER`: read-only + Measurement Ruler + Presentation/Demo | `gestures.ts:66-82`, `MapManagementModal.tsx:55-56`, `CalibrationToolBar.tsx:47`, E2E-08/15/21 |
| **Gesture & Navigation** | `< 5.0 CSS px` click on Node marker (plus Node List, Unplaced Tray, RF Scatter points) navigates directly to `/nodes/N-xxx?gateway_id=GW-xx`; `>= 5.0 CSS px` drags with CAS + Escape rollback | `gestures.ts`, `navigation.ts`, E2E-08, E2E-23 |
| **Coordinate & Distance Math** | `[0,1]^2` float64 roundtrip `< 1e-9`, DPR 1↔2 zero drift, 2-point CAD calibration `< 0.1%` error, 4-gate 2D distance (`—` when any gate fails), 1-2-5 Scale Bar, ephemeral Ruler | `viewport.ts`, `calibration.ts`, E2E-04, E2E-13..15 |
| **Planar Zones** | Rectangle/Polygon `3..256` vertices, bowtie/self-intersect 422, positive-area overlap 409, shared-edge allowed, inclusive PiP `BigInt(zone_id)` tie-break, Focus-to-Zone | `geometry.ts`, E2E-10..12 |
| **Realtime & Contract Honesty** | 3-key dedup, `MAX = 24` wave cap, `ALERT_TRIGGERED` never promotes `WAITING`/`OFFLINE` to `ONLINE`, UI ACK emits `0` waves, map switch purges L06 waves, `prefers-reduced-motion` static fallback | `realtimeQueue.ts`, `SignalAlertLayer.tsx`, E2E-18, E2E-19, E2E-24 |
| **RF Analytics & Export** | `0.0 dB` SNR preserved (never null/falsy), stale segregated from fresh zone stats, 12-column CSV with formula-injection neutralization (keeping negative dBm/dB numeric) & JSON export; disabled in Demo Mode | `rfAnalytics.ts`, `RfAnalyticsPanel.tsx`, E2E-20, E2E-22 |
| **Demo Mode Isolation** | Non-dismissible high-contrast banner, `assertNotDemoWrite()`, `0` mutating HTTP requests, live DB untouched | `demoSimulation.ts`, `PresentationOverlay.tsx`, E2E-24 |
| **Zero-Shadow Chrome** | `.card-zero-shadow` (`0px` shadow, `1px` border) across Light/Dark themes; zero app-level horizontal overflow at `1280px` & `1440px` | `DESIGN.md`, `globals.css`, E2E-01 |

### 5.2 Existing Test & E2E Suites Inventory

- **Unit & Integration Tests (`npm test` → `node --test --experimental-strip-types tests/*.test.ts` — 10 files, 3,739 lines):**
  - Spatial-specific: `tests/spatial_geometry.test.ts` (152L), `tests/spatial_viewport_calibration.test.ts` (239L), `tests/spatial_validation_realtime.test.ts` (313L), `tests/spatial_rf_analytics.test.ts` (243L).
  - Core dashboard: `tests/api_client.test.ts` (124L), `tests/integration.test.ts` (940L), `tests/node_status.test.ts` (410L), `tests/rf_quality.test.ts` (570L), `tests/test_mode.test.ts` (482L), `tests/time_series_chart.test.ts` (266L).
- **Full-Stack Browser CDP E2E Suite (`clients/web-dashboard/e2e/spatial_fullstack_e2e.mjs` — 2,156 lines, 25 scenarios `E2E-01..E2E-25`):**
  - Drives real PostgreSQL 16 + Mosquitto v5 + Go Backend + Next.js production build + headless Chrome via CDP.
  - **124 `data-testid` hooks** across `src/components/spatial/*.tsx` and `src/app/network-map/page.tsx` are asserted by E2E-01..25 (notably: `spatial-viewport`, `spatial-stage`, `layer-01-base-map`..`layer-07-rf-overlay`, `marker-gw-*`, `marker-node-*`, `network-link-*`, `link-distance-*`, `signal-wave-*`, `reduced-motion-static-ring`, `rf-overlay-pill-*`, `network-node-list-panel`, `node-list-row-*`, `node-list-rx-*`, `presentation-overlay`, `demo-mode-banner`, `spatial-scale-bar`). **Any cutover to `/network-map` must preserve all existing `data-testid` and `data-*` attribute contracts.**

### 5.3 Architectural Recommendations for Isolated Preview Route & Shared Visualization Core

1. **Isolated Preview Route (`/dev/network-visualization-preview`) & `AuthGuard` Implication:**
   - **Location:** `clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx`.
   - **Critical Dependency Discovered (`AuthGuard.tsx:17-61`):** Because `RootLayout` wraps every route in `AppProviders → AuthGuard`, any unauthenticated browser visit to `/dev/network-visualization-preview` will currently be **blocked and redirected to `/login`** unless handled explicitly.
   - **Recommendation:** Allow `/dev/network-visualization-preview` to bypass `AuthGuard` ONLY as an explicit, narrowly scoped client-side preview exemption (or behind a deterministic read-only preview bypass check for exact pathname `/dev/network-visualization-preview`, while keeping `RealtimeProvider` disconnected when unauthenticated since `autoConnect: isAuthenticated` in `RealtimeContext.tsx:30`), AND render the preview inside its own self-contained Light/Dark preview harness (never touching `AppShell` auth guard or production `/network-map`). Confirm this security boundary explicitly in Phase 1 design decisions so zero authenticated API calls or production data can ever load on the preview route.
2. **Shared Visualization Core Placement (Zero Regression, Dual-Consumer Design):**
   - **Pure TS Core (`src/lib/spatial/viz/` or `src/lib/spatial/`):** Place pure, DOM-free visualization math, link-quality color/stroke mappers, label collision avoidance / LOD layout heuristics, wave trajectory kinematics, and mock scenario generators here using **explicit `.ts` relative imports** and **zero `any` types** so `npm test` (`node --test --experimental-strip-types`), `npm run lint`, and `npm run build` all pass cleanly.
   - **Shared Visual Stage Components (`src/components/spatial/viz/`):** Build the redesigned canvas stage, vector link renderer, refined marker primitives, smooth directional event-pulse engine, and synchronized inspector/list components as prop-driven pure view components (accepting `SpatialMap`, `SpatialZone[]`, `GatewayPlacement[]`, `NodePlacement[]`, `nodesByKey`, `gatewaysById`, `activeWaves`, `viewportFrame`, and callbacks).
   - **Decoupled Consumption Path:**
     - During preview iterations, `/dev/network-visualization-preview` feeds deterministic synthetic scenarios (sparse alert, burst >24, offline/waiting/handshake-fail, dense overlapping nodes, light/dark, `prefers-reduced-motion`, zoom `0.5x–8.0x`) directly into the shared visualization core — **leaving production `/network-map` 100% untouched**.
     - During final cutover, `/network-map/page.tsx` can replace its duplicated 7-layer stage (both main workspace L1511–1636 and `PresentationOverlay` L1714–1826) with a single shared stage component while retaining all 124 `data-testid` hooks, `SpatialViewport` imperative pan/zoom optimization (decoupling pan/zoom transform refs from full-page React re-renders), RBAC/CAS/Co-Map mutations, and all 25 E2E invariants.
