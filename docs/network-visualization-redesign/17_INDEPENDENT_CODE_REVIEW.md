# 17 — Independent Principal Code & Architecture Review (Phase 7)

- **Reviewer Role:** `AG-15` Independent Principal Frontend & Animation Code Reviewer (`anim-reviewer` · Carbon High — strictly independent of implementation authors `repo-analyst`, `ux-researcher`, `concept-a-v2`, `concept-b-v2`, and `concept-c-v2`)
- **Review Date:** 2026-12-08
- **Target Worktree & Branch:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign` (`experiment/542-network-viz-redesign`)
- **Governing Authorities Audited Against:**
  - [`AGENTS.md`](../../AGENTS.md), [`docs/adr/0004-pure-cad-csma-ca-mac.md`](../adr/0004-pure-cad-csma-ca-mac.md), [`clients/DESIGN.md`](../../clients/DESIGN.md)
  - [`ARCHITECTURE_DECISION_RECORD.md`](ARCHITECTURE_DECISION_RECORD.md) (`ADR-VIZ-004` — Owner-Approved **Option B Hybrid Architecture**)
  - [`MIGRATION_PLAN.md`](MIGRATION_PLAN.md), [`09_RENDERING_ARCHITECTURE.md`](09_RENDERING_ARCHITECTURE.md), [`10_PACKET_ANIMATION_SPEC.md`](10_PACKET_ANIMATION_SPEC.md)
  - Empirical Phase 5 Chrome 155 CDP Matrix: [`evidence/performance/phase5_perf_results.json`](evidence/performance/phase5_perf_results.json)

---

## Executive Verdict & Summary of Findings

| Gate Criterion | Independent Verification Result |
|---|---|
| **Overall Phase 7 Code Review Verdict** | **`PASS — APPROVED FOR HUMAN DESIGN PREVIEW & CONCEPT SELECTION` (Round 1 & Wave 7 Round 2 Re-Verified)** |
| **Post-Wave-7 Residual Severity Distribution** | **`0` CRITICAL · `0` HIGH · `0` MEDIUM · `1` LOW *(Deferred Pre-Merge Gate `F-05`)* · `1` INFORMATIONAL *(Future Cutover Note `F-08`)*** *(Round 1 initial: `2` MEDIUM, `4` LOW, `2` INFO — `6` resolved in Wave 7)* |
| **Independent Unit Test Execution** | **PASS** (`npm test` -> `119/119` tests across `36` suites, `0` failures) |
| **Independent Static Analysis & Type Safety** | **PASS** (`npm run lint` -> `0` errors/warnings; `npx tsc --noEmit` -> `EXIT 0`; `0` `: any` / `as any` occurrences) |
| **Option B Hybrid Migration Completeness** | **VERIFIED** (`animationEngine.ts`, `usePacketAnimationEngine.ts`, and `spike/*` cleanly retired; `PacketOrchestrator` + 24-slot `GsapPacketFlowLayer` + `useGsapPacketEngine` shared across Concepts A, B, and C) |
| **Production Non-Regression & Isolation** | **VERIFIED** (`0` edits to `firmware/**`, `backend-go/**`, `contracts/**`, `/network-map/**`, or the 17 existing `src/components/spatial/*.tsx` components; root `main` untouched) |

### Audited Source & Test Inventory (`12,908` Lines Inspected Direct-from-Source)

| Layer | Audited Files | LOC | Status |
|---|---|---:|---|
| **Pure-TS Domain Core (`src/lib/spatial/viz/`)** | [`contracts.ts`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts) (`345`), [`tokens.ts`](../../clients/web-dashboard/src/lib/spatial/viz/tokens.ts) (`632`), [`geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts) (`618`), [`packetOrchestrator.ts`](../../clients/web-dashboard/src/lib/spatial/viz/packetOrchestrator.ts) (`595`), [`fixtures.ts`](../../clients/web-dashboard/src/lib/spatial/viz/fixtures.ts) (`757`) | `2,947` | **PASS** (`100%` DOM/React/GSAP-free, explicit `.ts` imports) |
| **Shared GSAP & UI Core (`src/components/spatial/viz/`)** | [`GsapPacketFlowLayer.tsx`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx) (`1,231`), [`useGsapPacketEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/useGsapPacketEngine.ts) (`304`), [`VizRealtimeSidebar.tsx`](../../clients/web-dashboard/src/components/spatial/viz/VizRealtimeSidebar.tsx) (`825`), [`index.ts`](../../clients/web-dashboard/src/components/spatial/viz/index.ts) (`63`) | `2,423` | **PASS** (`0` per-frame React re-renders during flight) |
| **Wave 3 Visual Concepts (`concepts/concept-{a,b,c}/`)** | [`ConceptAStage.tsx`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/ConceptAStage.tsx) (`1,551`) + [`conceptAMeta.ts`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/conceptAMeta.ts) (`80`), [`ConceptBStage.tsx`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx) (`1,745`) + [`conceptBMeta.ts`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/conceptBMeta.ts) (`118`), [`ConceptCStage.tsx`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx) (`1,546`) + [`conceptCMeta.ts`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/conceptCMeta.ts) (`73`) | `5,113` | **PASS** (`100%` `VizConceptStageProps` compliance) |
| **Isolated Preview Workbench & Tracked Diffs** | [`src/app/dev/network-visualization-preview/page.tsx`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx) (`1,592`), [`src/components/auth/AuthGuard.tsx`](../../clients/web-dashboard/src/components/auth/AuthGuard.tsx) (`+9/-2` diff), [`package.json`](../../clients/web-dashboard/package.json) (`+2` exact deps) | `1,592` | **PASS** (`0` API writes, `0` WSS sockets when unauthenticated) |
| **Headless Unit Tests (`tests/`)** | [`tests/spatial_viz_engine.test.ts`](../../clients/web-dashboard/tests/spatial_viz_engine.test.ts) (`694`), [`tests/spatial_viz_fixtures.test.ts`](../../clients/web-dashboard/tests/spatial_viz_fixtures.test.ts) (`139`) | `833` | **PASS** (`100%` deterministic, `< 200 ms`) |

---

## Detailed Audit Across All 15 Mandatory Dimensions

### 1. Architecture Consistency (`ADR-VIZ-004` Option B Hybrid Adherence)
- **Verification:** Confirmed complete compliance with Owner-approved **Option B**.
  - Legacy 60Hz `animationEngine.ts`, `usePacketAnimationEngine.ts`, and temporary `spike/` wrappers are completely deleted from the worktree.
  - [`PacketOrchestrator`](../../clients/web-dashboard/src/lib/spatial/viz/packetOrchestrator.ts#L156-L595) owns 100% of Category A domain rules without a single `step()`, `evaluateSlot()`, `Math.cos`, `Math.sin`, React, DOM, or GSAP reference.
  - [`useGsapPacketEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/useGsapPacketEngine.ts#L83-L304) bridges discrete domain transitions (`ingestPacket`, `ingestBatch`, `handleSlotComplete`, `clearAll`, `handleVisibilityResume`) to [`GsapPacketFlowLayer.tsx`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L233-L1231) via an imperative `VizPacketFlowHandle` ref (`0` `requestAnimationFrame` loops in React hooks).
  - `ConceptAStage`, `ConceptBStage`, and `ConceptCStage` all implement the identical [`VizConceptStageProps`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts#L291-L345) interface, allowing [`page.tsx`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L138-L151) to hot-swap concepts or mount all three simultaneously in 3-Up Compare Mode.

### 2. Component Boundaries & Single-Responsibility Separation
- **Verification:** Clean 5-module vertical separation with zero cyclic imports:
  1. `contracts.ts` — Pure structural DTOs (uses structural `VizRefLike<T>` at [`L283–L285`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts#L283-L285) so `contracts.ts` never imports `react`).
  2. `tokens.ts` & `geometry.ts` — Pure stateless visual token resolvers and vector/AABB/LOD math.
  3. `packetOrchestrator.ts` — Stateful clock-injectable domain event validator, deduplicator, slot allocator, and lossless telemetry ledger.
  4. `GsapPacketFlowLayer.tsx` & `useGsapPacketEngine.ts` — Imperative 24-slot SVG pool and GSAP timeline controller.
  5. `Concept{A,B,C}Stage.tsx` & `VizRealtimeSidebar.tsx` — Presentation & interaction surfaces consuming pre-validated props.

### 3. Shared Visualization Core Reuse (Anti-Copy-Paste Check)
- **Verification:** Inspected all three concept stages (`5,113` LOC total) to verify whether GSAP animation logic or core math was duplicated:
  - **Zero GSAP Imports in Concept Stages:** Neither `ConceptAStage.tsx`, `ConceptBStage.tsx`, nor `ConceptCStage.tsx` imports `gsap` or `@gsap/react`. All three delegate 100% of packet emission, particle flight, comet trails, arrival pulses, reduced-motion fallbacks, and live-drag path re-anchoring to the single shared [`GsapPacketFlowLayer`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx) (`flowStyle="minimal-straight"` at [`ConceptAStage.tsx#L1533-L1545`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/ConceptAStage.tsx#L1533-L1545), `flowStyle="curved-stream"` at [`ConceptBStage.tsx#L1571-L1583`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx#L1571-L1583), and `flowStyle="rf-radar-wavefront"` at [`ConceptCStage.tsx#L1499-L1510`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L1499-L1510)).
  - **Shared Math & Token Reuse:** All three concepts delegate optical scaling to `computeCssToViewBoxScale` & `computeMarkerCounterScale`, endpoint trimming to `trimLineEndpoints`, LOD tiering to `resolveVizLodTier`, distance-pill decluttering to `selectVisibleDistanceLinkKeys`, and `0.0 dB`-safe formatting to `formatRfTelemetryBadge`.
  - **Genuine Design Differentiation:** The ~1,550–1,745 LOC per concept stage consists of genuinely distinct visual ergonomics (Concept A: ISA-101 minimal circular cores + rounded-square hubs + blueprint grid fallback; Concept B: FNV-1a quadratic Bezier arcs + tangent bearing-pip transponder discs + dual-plate squircle hubs; Concept C: 3-segment `96°` RSSI reticle arcs + pointy-top hexagonal concentrators + perpendicular range-gate ticks + 4-corner tactical brackets). *(Note: pointer `<5px` click vs `>=5px` drag gesture state machines are implemented locally in each concept stage; extracting a shared `useSpatialMarkerDrag` hook post-selection when cutting over the winning concept to `/network-map` will keep production code even drier.)*

### 4. Event Semantics & LoRa MAC V2 (`ADR-0004`) Truthfulness
- **Verification:** **100% Compliant.**
  - **Gateway-RX Uplink Honesty:** `contracts.ts` (`L40–L47`), `fixtures.ts` (`L633`), and `page.tsx` (`L606`) strictly model `ALERT_TRIGGERED` events as `"uplink"` (`Node -> Gateway`). Zero fake air-interface TX-start timestamps, Spreading Factor guesses, or LoRa Time-on-Air claims appear anywhere in UI labels or code.
  - **Orthogonal Persistent Status (Zero Status Promotion on Packet RX):** Across `ConceptAStage.tsx` (`L1429–L1501`), `ConceptBStage.tsx` (`L1445–L1561`), `ConceptCStage.tsx` (`L1388–L1443`), and `VizRealtimeSidebar.tsx` (`L124–L198`, `L479–L482`), persistent `NodeStatus` (`ONLINE`, `WAITING`, `HANDSHAKE_FAIL`, `OFFLINE`, `UNSYNCED`, `UNKNOWN`) is rendered on Channel 1 (inner core + CVD-safe ring pattern) and is **never** overwritten or promoted to `ONLINE` when an uplink packet arrives.
  - **Zero Fake RF Coverage Circles:** Verified `ConceptCStage.tsx` contains zero arbitrary omnidirectional coverage radii or idle radar sweep animations.
  - **Lossless Telemetry Decoupling:** In [`packetOrchestrator.ts#L372-L385`](../../clients/web-dashboard/src/lib/spatial/viz/packetOrchestrator.ts#L372-L385), `totalAcceptedPackets`, `lastAcceptedAtByNodeKey`, `lastAcceptedAtByGatewayId`, and `rxExpiryByNodeKey` (`10s` TTL) execute *before* `if (!this.animationsEnabled)` and *before* `MAX = 24` slot bounding.
  - **Strict `0.0 dB` SNR Preservation:** Verified `typeof snrDb === "number" && Number.isFinite(snrDb)` checks in [`tokens.ts#L550`](../../clients/web-dashboard/src/lib/spatial/viz/tokens.ts#L550) and guaranteed `0.0 dB` fixture injection at `density >= 10` in [`fixtures.ts#L538-L539`](../../clients/web-dashboard/src/lib/spatial/viz/fixtures.ts#L538-L539).

### 5. Animation Lifecycle & GSAP Safety
- **Verification:** Inspected [`GsapPacketFlowLayer.tsx`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx):
  - Module-level `gsap.registerPlugin(MotionPathPlugin, useGSAP)` (`L43`).
  - Pre-allocated 24-slot pool (`POOL_INDICES`, `L103–L106`, `L1124–L1225`) avoids React DOM node mount/unmount thrash during bursts.
  - Both `safeSpawnSlot` (`L993–L995`) and `safeReanchorMatchingSlots` (`L997–L1000`) wrap imperative GSAP creation in `useGSAP`'s `contextSafe(...)` scoped to `svgRef` (`L369–L384`).
  - `gsap.matchMedia()` (`L371–L377`) binds `(prefers-reduced-motion: reduce)` and pairs with the prop `reducedMotion` (`L252`) to bypass all motion tweens (`L636–L674`), rendering a static high-contrast directional chevron at `(geom.midX, geom.midY)`.
  - Rapid-repeat `+90 ms` staggering (`slot.launchDelayMs`) feeds directly into `gsap.timeline({ delay: delaySec })` (`L683`, `L704`), and 3rd+ burst severity upgrades invoke `upgradeSlotSeverity` (`L1023–L1039`) mutating active SVG stroke attributes in O(1) without restarting the timeline.
  - **Empirical Confirmation (`phase5_perf_results.json`):** `stageRenderDeltaDuringFlight === 0` across single and 6-packet concurrent flights at all densities `1..100`, and idle `idleActiveTweens === 0`. *(See Finding `F-02` below for a `MEDIUM` timing refinement on live drag re-anchoring.)*

### 6. State Isolation (4 Orthogonal State Planes)
- **Verification:** Confirmed strict separation across:
  1. **Topology Plane:** `map`, `zones`, `gateways`, `nodes`, `links` (`useMemo` derived via `buildVizLinks`).
  2. **Telemetry Plane:** `telemetryStats` (`VizTelemetryStats`), updated only on discrete packet ingest/clear/resume events.
  3. **UI Interaction Plane:** `selection` (`selectedNodeKey`, `hoveredNodeKey`, `focusedNodeKey`, gateway equivalents) and `frames` (`ViewportFrame`).
  4. **Imperative Animation Plane:** `activeSlotsRef` and `poolDomRefs` inside `GsapPacketFlowLayer`, mutated at 60–120Hz by `gsap.ticker` completely outside React Fiber state.

### 7. Coordinate Accuracy (`0.0 px` Inter-Layer Drift & Live Drag Parity)
- **Verification:** Mathematically cross-checked L04 link path generation against L06 `GsapPacketFlowLayer` `resolveSlotGeometry` ([`GsapPacketFlowLayer.tsx#L150-L218`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L150-L218)):
  - **Shared Stage:** Both L04 and L06 sit inside `SpatialViewport`'s `[data-testid="spatial-stage"]` (`transformOrigin: "0 0"`, `translate3d(panX, panY, 0) scale(scale)`), using identical `viewBox="0 0 ${imageWidthPx} ${imageHeightPx}"` and `preserveAspectRatio="none"`.
  - **Optical Scale & Endpoint Trims:**
    - `ConceptAStage` (`L42–L43`, `L208`, `L365–L371`): `startTrim = 11 * vbPerCss`, `endTrim = 16 * vbPerCss`, `computeStraightTrajectory`. Matches `GsapPacketFlowLayer` (`minimal-straight`, `uplink`) to **float64 machine epsilon (`0.0000 px` drift)**.
    - `ConceptBStage` (`conceptBMeta.ts#L15-L17`, `ConceptBStage.tsx#L334-L355`): `startTrim = 11 * vbPerCss`, `endTrim = 16 * vbPerCss`, `curvatureFactor = 0.16`, `seedKey = link.linkKey`, `computeCurvedTrajectory`. Matches `GsapPacketFlowLayer` (`curved-stream`, `uplink`) to **float64 machine epsilon (`0.0000 px` drift)**. *(See Finding `F-03` (`LOW`) regarding synthetic `"downlink"` normal sign in `curved-stream`.)*
    - `ConceptCStage` (`L37–L38`, `L46–L55`, `L380`): `startTrim = 11 * vbPerCss`, `endTrim = 16 * vbPerCss`, and pointy-top hexagon `i * 60 - 30` deg at `18 * vb` matches `GsapPacketFlowLayer` `buildHexPoints(geom.dx, geom.dy, 18 * vb)` (`L108–L117`, `L523`) vertex-for-vertex.
  - **Sidebar Focus Crosshair Math (`page.tsx#L477-L484`):** `panX = f.containerWidth / 2 - f.offsetX - targetScale * (target.xNorm * f.baseWidth)` accurately inverts `SpatialViewport`'s `left: frame.offsetX` + `translate3d(panX, panY, 0) scale(scale)` transform to center the target node in the viewport.

### 8. Race Conditions & Concurrency
- **Verification:** Checked rapid burst eviction, 3-Up Compare broadcast fan-out, and drag-commit ordering:
  - **Eviction Ordering:** In `PacketOrchestrator.ingestPacket` (`L429–L437`), when `slots.length >= 24`, `pickEvictionIndex(nowMs)` (`L570–L594`) evicts in strict priority order: `decay` (tier 0) -> `gateway-pulse` (tier 1) -> `packet-travel` (tier 2) -> `source-ripple` (tier 3), tie-breaking by lowest severity (`P3_NORMAL` first) and oldest `effectiveStartMs`. `GsapPacketFlowLayer.allocatePoolSlot(evictAnimationId)` (`L562–L570`) immediately kills and recycles that exact pool index.
  - **Post-Drag Prop Commit Ordering:** Because `onNodeDrag` updates React state asynchronously while `reanchorNode` reads `nodesByKeyRef.current`, all three concept stages AND `page.tsx` (`L411–L423`) schedule a post-commit `useEffect` / `useLayoutEffect` calling `reanchorNode` after `nodes` updates in `nodesByKeyRef.current`. This eliminates stale-coordinate races on drag release.
  - **3-Up Compare Fan-In:** Examined `broadcastFlowHandle` (`page.tsx#L302-L366`) where 3 mounted `GsapPacketFlowLayer` instances share one `handleSlotComplete` callback (`page.tsx#L779`). `PacketOrchestrator.releaseSlot` (`L290–L296`) is idempotent (`if (idx === -1) return false`), preventing duplicate React `setDiscreteState` renders on frames 2 and 3. *(See Finding `F-01` (`MEDIUM`) for an edge case when switching concepts or mixing reduced-motion timers in 3-Up mode.)*

### 9. Resource Cleanup & Memory Leak Safety
- **Verification:** Checked every timer, event listener, and GSAP allocation:
  - `GsapPacketFlowLayer.tsx` (`L335–L359`, `L378–L381`): `releaseSlotByIndex` clears `runtime.staticTimer`, kills `motionTween`, `trailTween`, `extraTweens`, and `timeline`, and hides the SVG `<g>`. Unmount cleanup runs `clearAllInternal()` + `mm.revert()`.
  - `useGsapPacketEngine.ts` (`L127–L141`, `L186–L199`): `matchMedia` `"change"` and `document` `"visibilitychange"` listeners both unregister cleanly on unmount; `scopeKey` changes (`L157–L166`) purge all active GSAP timelines and orchestrator slots immediately.
  - `page.tsx` (`L391–L396`, `L694–L708`): `220 ms` HUD tween polling `setInterval` runs *only* while `activeSlots.length > 0` and clears on idle/unmount; Auto-Demo `setInterval` clears when toggled off or unmounted.
  - `ConceptCStage.tsx` (`L268–L273`, `L667–L679`): `activeDragRef.current?.cleanup()` removes `pointermove`/`pointerup`/`pointercancel` and `window` `keydown` listeners on gesture end and component unmount.
  - **Empirical Heap Check (`phase5_perf_results.json`):** Across `1..100` nodes and continuous `220 ms` high-rate streams, JS heap stays bounded within a normal V8 minor/major GC sawtooth (`6.6 MB – 33.6 MB`) with `0` monotonic leak growth and `0` leftover tweens at idle.

### 10. Dependency Changes (`package.json` Audit)
- **Verification:** Inspected `git diff -- clients/web-dashboard/package.json`:
  - **Exact Additions:** `"@gsap/react": "2.1.2"` and `"gsap": "3.15.1"` (pinned exact versions, no `^` range drift).
  - **Transitive Runtime Dependencies:** **`0`**. No competing animation libraries (`motion`, `framer-motion`, `@deck.gl/*`, `d3`, `pixi.js`) installed.
  - **License Compliance:** Verified under Webflow's April 30, 2025 Standard "No Charge" GSAP License (`https://gsap.com/standard-license`) as documented in `ADR-VIZ-004`.

### 11. Test Coverage & Determinism
- **Verification:** Independently executed `npm test` (`119/119` passing tests across `36` suites):
  - [`tests/spatial_viz_engine.test.ts`](../../clients/web-dashboard/tests/spatial_viz_engine.test.ts) (`694` LOC) tests light/dark `DESIGN.md` tokens, backdrop filters, CVD status ring patterns, `0.0 dB` SNR formatting, `computeCssToViewBoxScale`, short-chord non-inverting `trimLineEndpoints`, deterministic `computeCurvedTrajectory` & `buildCircularArcPathD`, 4-tier LOD + greedy AABB collision suppression across `1, 10, 25, 50, 100` nodes, 4-gate `buildVizLinks` uncalibrated/calibrated honesty, `PacketOrchestrator` slot descriptors, explicit `releaseSlot`, `nodeId ∈ [1..254]` validation, 3-key deduplication, `60s` staleness drop, 60-packet burst (`24` slot cap + `60/60` lossless telemetry), decay-first phase-aware eviction, `< 180 ms` stagger + 3rd-burst severity upgrade coalescing, `animationsEnabled=false` lossless telemetry, surgical `handleVisibilityResume` (expired vs surviving partition), and `clearSlots`.
  - [`tests/spatial_viz_fixtures.test.ts`](../../clients/web-dashboard/tests/spatial_viz_fixtures.test.ts) (`139` LOC) verifies positive-area zone non-overlap, strict `mulberry32` reproducibility across all 5 density presets (`1..100`), `0.0 dB` SNR node presence, and 30-packet burst ingestion.

### 12. Maintainability & TypeScript Strictness
- **Verification:**
  - `grep` across all new/updated files confirmed **`0` occurrences** of `: any`, `as any`, or `<any>`.
  - `grep` across `src/lib/spatial/viz/*.ts` confirmed **100% explicit `.ts` relative imports** and **`0` `@/*` path aliases**, preserving native Node `--experimental-strip-types` test execution without build steps.
  - `npx tsc --noEmit` and `npm run lint` (ESLint 10 + `typescript-eslint` 8.72) both pass with **`0` errors and `0` warnings**.

### 13. Non-Regression Guarantees
- **Verification:** Inspected `git status -sb` and `git diff --name-only` in both `.worktrees/wt-542-viz-redesign` and root `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP`:
  - **Only 3 tracked files modified in `$WT`:** `clients/web-dashboard/package.json`, `clients/web-dashboard/package-lock.json`, and `clients/web-dashboard/src/components/auth/AuthGuard.tsx`.
  - **`0` edits** to `clients/web-dashboard/src/app/network-map/**` or any of the 17 existing production components in `clients/web-dashboard/src/components/spatial/*.tsx`.
  - **`0` edits** to `firmware/**`, `backend-go/**`, `contracts/**`, or `scripts/**`.
  - Root workspace `main` was untouched by all visualization swarm operations.

### 14. Preview Data Isolation (`/dev/network-visualization-preview`)
- **Verification:** Inspected [`AuthGuard.tsx#L18-L33`](../../clients/web-dashboard/src/components/auth/AuthGuard.tsx#L18-L33), [`AppProviders.tsx#L9-L18`](../../clients/web-dashboard/src/components/providers/AppProviders.tsx#L9-L18), [`RealtimeContext.tsx#L24-L38`](../../clients/web-dashboard/src/lib/realtime/RealtimeContext.tsx#L24-L38), and [`page.tsx`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx):
  - `AuthGuard.tsx` checks exact equality `pathname === "/dev/network-visualization-preview"` (no wildcard or prefix traversal). Every other route remains 100% auth-protected.
  - `RealtimeProvider` passes `autoConnect: isAuthenticated` to `useWebSocketHub` (`RealtimeContext.tsx#L30`). When opening `/dev/network-visualization-preview` unauthenticated, `isAuthenticated` is `false`, so **`0` WebSocket connections and `0` `/api/v1/auth/ws-ticket` requests are made**.
  - `page.tsx` imports zero REST API clients (`apiFetch`, `spatialApi`, etc.); all drags, status switches, and packet bursts mutate local React `useState` / `PacketOrchestrator` memory only, and double-click detail navigation is safely intercepted in-page (`page.tsx#L550-L563`). *(See Finding `F-05` (`LOW`) for production env-flag gating prior to final `main` merge.)*

---

## 15. Classified Findings Ledger & Concrete Remediations

No `CRITICAL` or `HIGH` defects were found. The following `2 MEDIUM`, `4 LOW`, and `2 INFORMATIONAL` items are documented with exact `file:line` citations for engineering polish during post-selection `/network-map` cutover:

### `[MEDIUM]` Findings

#### `F-01` — 3-Up Compare Mode Shares Single `onPacketSlotComplete` Callback Across 3 Independent `GsapPacketFlowLayer` Timelines
- **Severity:** `MEDIUM`
- **Location:** [`clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L311-L321`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L311-L321), [`#L779`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L779), [`#L839-L850`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L839-L850)
- **Observation:** In 3-Up Compare Mode, `broadcastFlowHandle.spawnSlot` spawns the same `slot.animationId` on `flowRefA`, `flowRefB`, and `flowRefC`, and all three stages pass `onPacketSlotComplete: handleSlotComplete`. Because `PacketOrchestrator.releaseSlot(animationId)` (`packetOrchestrator.ts#L290-L296`) is idempotent, the 2nd and 3rd `onSlotComplete` calls safely no-op under normal synchronous completion. However, if a slot is re-anchored mid-drag on only one stage or completes 1 frame earlier on Concept A while Concept B is still finishing its last decay tick, `orchestrator` marks the slot free 1 frame before Concept B/C finish their local `releaseSlotByIndex`.
- **Remediation (Preview Workbench Polish):** Pass `onPacketSlotComplete={handleSlotComplete}` only to the primary driver stage in 3-Up Compare Mode (`conceptId === "concept-a"` when `compareMode === true`, or `conceptId === activeConcept` in single-stage mode) while letting secondary compare stages self-release their local pool DOM slots silently (`onPacketSlotComplete={undefined}`).

#### `F-02` — Live Mid-Flight Drag Re-Anchoring (`reanchorMatchingSlotsScoped`) Uses Eased Progress for Remaining Linear Duration and Skips Unstarted Lead-Window `trailTween` Closures
- **Severity:** `MEDIUM`
- **Location:** [`clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L790-L803`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L790-L803), [`#L928-L986`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L928-L986)
- **Observation:**
  1. When `runtime.motionTween.isActive()` is `true` (`L928`), `remDur` is computed as `Math.max(0.06, runtime.travelDurationSec * (1 - globalProg))` (`L938–L941`), where `globalProg` comes from `motionTween.progress()` (which on the initial tween follows `ease: "sine.inOut"`). Meanwhile, `runtime.timeline` still fires the particle fade-out (`L784–L788`) and Phase 3 Gateway arrival pulse (`L806–L853`) at fixed wall-clock `arrivalSec = travelLeadSec + travelDurSec`. If `globalProg < (tl.time() - 0.12) / travelDurSec` (early half of `sine.inOut`), `remDur` exceeds `arrivalSec - tl.time()` by up to ~110ms so the particle fades slightly before reaching `1.0`.
  2. If a node is dragged during the initial `0..120ms` ripple lead window (or during `launchDelayMs` stagger) *before* `motionTween.isActive()` becomes `true`, `configureSlotEndpointsDom` updates `<path d>`, which `MotionPathPlugin` picks up cleanly at `t = 0.12s`, but `trailTween` (`L790–L802`) still holds the pre-drag `trailLen` and `-pathLen` values in its `fromTo` vars closure.
- **Remediation (Before Production `/network-map` Cutover):**
  - Compute remaining travel duration directly from the parent timeline's clock: `const remDur = Math.max(0.05, (SOURCE_TO_TRAVEL_LEAD_MS / 1000 + runtime.travelDurationSec) - (runtime.timeline?.time() ?? 0.12));` so re-anchored `nextMotion` and `nextTrail` land at the Gateway at the exact millisecond Phase 3 `destPulse` fires.
  - If `runtime.timeline && runtime.timeline.time() < SOURCE_TO_TRAVEL_LEAD_MS / 1000`, replace `runtime.trailTween` on `runtime.timeline` at position `travelLeadSec` using the updated `geom.arcLength`.

---

### `[LOW]` Findings

#### `F-03` — Synthetic `"downlink"` Curved Trajectory Mirrors Convex Bend Direction Relative to Static Concept B Link Arc
- **Severity:** `LOW` *(Zero impact on live LoRa MAC V2 monitoring, where `ALERT_TRIGGERED` is strictly `"uplink"`)*
- **Location:** [`clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L167-L185`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L167-L185)
- **Observation:** In `resolveSlotGeometry`, when `direction === "downlink"`, `(sx, sy)` and `(dx, dy)` are swapped (`Gateway -> Node`) before calling `computeCurvedTrajectory(trimmed.x1, trimmed.y1, trimmed.x2, trimmed.y2, linkKey, 0.16)`. Reversing the chord vector negates the perpendicular normal `(-dy/L, dx/L)` while `hashDeterministicSeed(linkKey)` produces the same `bendSign`, causing a synthetic `"downlink"` curved comet to bow to the opposite side of the chord compared to `ConceptBStage`'s static `Node -> Gateway` curve.
- **Remediation:** Always compute `computeCurvedTrajectory` in canonical `Node -> Gateway` endpoint order (`nodeTrim = 11 * vb`, `gwTrim = 16 * vb`) so `pathD` is 100% identical to `ConceptBStage`, and drive directionality via `MotionPathPlugin` (`start: isUplink ? 0 : 1, end: isUplink ? 1 : 0, autoRotate: isUplink ? true : 180`) and reversed `strokeDashoffset` endpoints (`-pathLen -> trailLen`).

#### `F-04` — Repeat-Click Node Deselection Toggle Differs Between Concept A vs. Concepts B & C
- **Severity:** `LOW`
- **Location:** [`ConceptAStage.tsx#L650-L652`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/ConceptAStage.tsx#L650-L652) vs. [`ConceptBStage.tsx#L615`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx#L615) and [`ConceptCStage.tsx#L1300`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L1300)
- **Observation:** Clicking an already-selected Node marker in `ConceptAStage` (or clicking the row in `VizRealtimeSidebar.tsx#L512`) toggles selection off (`null`), whereas clicking an already-selected Node marker in `ConceptBStage` or `ConceptCStage` passes `node.nodeKey` unconditionally (requiring a canvas background click or Sidebar Inspector `X` click to deselect).
- **Remediation:** Standardize `onSelectNode?.(selection.selectedNodeKey === node.nodeKey ? null : node.nodeKey)` (and gateway equivalent) across the selected winning concept stage.

#### `F-05` — Gate `AuthGuard.tsx` `/dev/network-visualization-preview` Exemption Behind Development/Preview Flag Prior to `main` Merge
- **Severity:** `LOW`
- **Location:** [`clients/web-dashboard/src/components/auth/AuthGuard.tsx#L18-L33`](../../clients/web-dashboard/src/components/auth/AuthGuard.tsx#L18-L33)
- **Observation:** The exact-path exemption `pathname === "/dev/network-visualization-preview"` is safe for this isolated redesign branch (and necessary for running `next start` production performance benchmarks under headless Chrome CDP without auth tokens; `RealtimeProvider` remains disconnected and `0` API calls occur). However, shipping an unauthenticated `/dev/*` route to a hardened production deployment on `main` is unnecessary once design selection completes.
- **Remediation:** Before merging the final cutover PR to `main`, either guard `isDevVizPreviewRoute` with `(process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_ENABLE_VIZ_PREVIEW === "true")` or remove the dev preview route exemption once the chosen concept is integrated into auth-guarded `/network-map`.

#### `F-06` — First Click on Preview `Reduced Motion` Button Is a No-Op When OS `prefers-reduced-motion: reduce` Is Already Active
- **Severity:** `LOW`
- **Location:** [`clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L182-L184`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L182-L184), [`#L1433-L1435`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L1433-L1435)
- **Observation:** `reducedMotionOverride` initializes to `null`. If OS `prefers-reduced-motion: reduce` is active (`reducedMotion === true`), clicking the toolbar toggle runs `setReducedMotionOverride((prev) => (prev === true ? false : true))`, transitioning `null -> true` on the first click before toggling to `false` on the second click.
- **Remediation:** Change `onClick` at `page.tsx#L1434` to `setReducedMotionOverride(!reducedMotion)`.

---

### `[INFORMATIONAL]` Notes

#### `F-07` — Minor Stale Comment & Unused `extraTweens` Array Cleanup
- **Severity:** `INFORMATIONAL`
- **Location:** [`contracts.ts#L10`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts#L10), [`GsapPacketFlowLayer.tsx#L84`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L84)
- **Note:** Update the header comment on `contracts.ts#L10` from `(VizActivePacketAnimation, VizAnimationFrameSnapshot)` to `(VizPacketSlotDescriptor, VizPacketFlowHandle)` and remove the unused `extraTweens: []` field on `ActiveSlotRuntime` during final code tidy.

#### `F-08` — Single-Deduplication Handoff Architecture for Future Post-Acceptance `/network-map` Cutover
- **Severity:** `INFORMATIONAL`
- **Location:** [`clients/web-dashboard/src/lib/spatial/realtimeQueue.ts#L125-L257`](../../clients/web-dashboard/src/lib/spatial/realtimeQueue.ts#L125-L257) vs. [`clients/web-dashboard/src/lib/spatial/viz/packetOrchestrator.ts#L303-L370`](../../clients/web-dashboard/src/lib/spatial/viz/packetOrchestrator.ts#L303-L370)
- **Note:** When the Human Owner selects Concept A, B, C (or a hybrid) and authorizes production `/network-map` cutover in a follow-up wave, parse incoming WSS `RealtimeEnvelope` payloads with `extractAlertTriggeredPayload` and feed `VizPacketEvent` directly into `useGsapPacketEngine` (`PacketOrchestrator`) rather than chaining `SpatialRealtimeQueue.ingestEnvelope` in front of `PacketOrchestrator.ingestPacket` (which would otherwise reject every packet as a duplicate in the second `seenKeys` cache if keys were shared, or duplicate 2,000-key memory if separate).

---

## 16. Wave 7 Post-Refinement Re-Verification Sign-Off (Round 2)

Following Wave 7 surgical refinements (`#57..#61`), all 9 modified modules (`fixtures.ts`, `contracts.ts`, `GsapPacketFlowLayer.tsx`, `page.tsx`, `VizRealtimeSidebar.tsx`, `ConceptAStage.tsx`, `ConceptBStage.tsx`, `conceptBMeta.ts`, and `ConceptCStage.tsx`) were re-inspected directly from source and re-verified against TypeScript, ESLint 10, zero-`any` grep, and the full 36-suite headless unit test runner.

### 16.1 Round 2 Independent Verification Gate Receipts

- `npx tsc --noEmit` -> **EXIT `0`** (`0` TypeScript errors)
- `npm run lint` -> **EXIT `0`** (`0` ESLint errors, `0` warnings)
- `npm test` -> **EXIT `0`** (`119/119` tests passing across `36` suites, `0` failures)
- `grep -rn ": any\|as any\|<any>"` across `src/lib/spatial/viz`, `src/components/spatial/viz`, and `src/app/dev/network-visualization-preview` -> **`0` occurrences (`ZERO_ANY_WAVE7`)**
- Non-regression boundary re-confirmed: still **only 3 tracked files** touched in `$WT` (`package.json`, `package-lock.json`, `AuthGuard.tsx`); `0` edits to `/network-map`, the 17 existing `src/components/spatial/*.tsx` components, `backend-go/**`, `firmware/**`, `contracts/**`, or root `main`.

### 16.2 Code Review & Wave 7 Refinement Disposition Matrix

| Item ID | Round 1 Severity | Round 2 Status | Post-Refinement Source Verification (`file:line`) |
|---|---|---|---|
| **`CR-F01`** (`W7-07`) | `MEDIUM` | **`RESOLVED`** | [`page.tsx#L781-L784`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L781-L784) (`onPacketSlotComplete: !compareMode \|\| conceptId === "concept-a" ? handleSlotComplete : undefined`, with `compareMode` in `useCallback` deps at `#L820`) — eliminates triple-stage completion fan-in race in 3-Up Compare Mode. |
| **`CR-F02`** (`W7-07`) | `MEDIUM` | **`RESOLVED`** | [`GsapPacketFlowLayer.tsx#L951-L1054`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L951-L1054) — computes `remDur = Math.max(0.05, arrivalSec - tlTime)` (`#L975`) for exact Phase 3 Gateway pulse synchronization on mid-flight drag, and adds `else if (runtime.timeline && tlTime < leadSec)` (`#L1013-L1054`) refreshing unstarted `motionTween` & `trailTween` on `runtime.timeline` during the `0..120 ms` ripple lead window. |
| **`CR-F03`** (`W7-07`) | `LOW` | **`RESOLVED`** | [`GsapPacketFlowLayer.tsx#L179-L215`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L179-L215), [`#L795-L824`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L795-L824), [`#L962-L990`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L962-L990) — computes `curved-stream` Bezier geometry in canonical `Node -> Gateway` order regardless of `direction` and reverses traversal via `reversedPath: !isUplink` (`start: 1 -> end: 0` + reversed `trailStartOffset`/`trailEndOffset`), guaranteeing `0.0000 px` chord-normal parity on synthetic downlinks as well as live uplinks. |
| **`CR-F04`** (`W7-02`) | `LOW` | **`RESOLVED`** | [`ConceptBStage.tsx#L1452`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx#L1452), [`#L1463`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx#L1463) & [`ConceptCStage.tsx#L1127`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L1127), [`#L1397`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L1397) — repeat-click toggle (`isSelected ? null : node.nodeKey` and gateway equivalent) unified across Concepts A, B, C, and `VizRealtimeSidebar`. |
| **`CR-F05`** | `LOW` | **`DEFERRED TO PRE-MERGE GATE`** | [`AuthGuard.tsx#L18-L33`](../../clients/web-dashboard/src/components/auth/AuthGuard.tsx#L18-L33) — exact-path `/dev/network-visualization-preview` exemption intentionally retained on the isolated redesign branch for unauthenticated browser/CDP preview (`0` WSS sockets, `0` API calls); gate behind `NODE_ENV !== "production"` or remove when cutting over to auth-guarded `/network-map` prior to merging to `main`. |
| **`CR-F06`** (`W7-07`) | `LOW` | **`RESOLVED`** | [`page.tsx#L1439`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L1439) — `onClick={() => setReducedMotionOverride(!reducedMotion)}` toggles immediately on the first click even when OS `prefers-reduced-motion: reduce` is active. |
| **`CR-F07`** (`W7-07`) | `INFORMATIONAL` | **`RESOLVED`** | [`contracts.ts#L10`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts#L10) — header comment updated to `(VizPacketSlotDescriptor, VizPacketFlowHandle)`. |
| **`CR-F08`** | `INFORMATIONAL` | **`DOCUMENTED FOR CUTOVER`** | Architectural single-dedup handoff note (`extractAlertTriggeredPayload -> PacketOrchestrator`) preserved for future post-selection `/network-map` integration. |
| **`FT-F02`** (`W7-07`) | `LOW` | **`RESOLVED`** | [`page.tsx#L621-L635`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L621-L635) — non-overlapping `packetSeqRef` strides (`+= 16` for 6-packet multi, `+= 64` for 30-packet burst) eliminate `eventRef` sequence collisions across mixed manual triggers. |
| **`W7-01`** | Design / UX | **`RESOLVED`** | [`fixtures.ts#L121-L127`](../../clients/web-dashboard/src/lib/spatial/viz/fixtures.ts#L121-L127) — baked-in floorplan bay labels moved to bottom-right corner codes (`BAY-01..04`, `text-anchor="end"`, `fill-opacity="0.50"`), clearing top-left L03 zone headers and `GW-01`. |
| **`W7-02`** (`FT-F01`) | `MEDIUM` (UX) | **`RESOLVED`** | [`ConceptAStage.tsx#L1435-L1473`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/ConceptAStage.tsx#L1435-L1473), [`ConceptBStage.tsx#L1429-L1468`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx#L1429-L1468), [`ConceptCStage.tsx#L1376-L1413`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L1376-L1413) — removed `onFocus`/`onBlur` from canvas `<button>` markers (preserving keyboard `:focus-visible` outlines while preventing unintended `185%` camera auto-zoom on marker clicks). |
| **`W7-03`** (`FT-F03`) | `LOW` (Density) | **`RESOLVED`** | [`ConceptAStage.tsx#L1339-L1369`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/ConceptAStage.tsx#L1339-L1369), `ConceptBStage.tsx`, [`ConceptCStage.tsx#L1318-L1329`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L1318-L1329) — removed 10s `activeRxNodeKeys` from floating canvas pills, enforced `isCompactPane` (`containerWidth < 520`) & Tier 3–4 `isSelected \|\| isHovered` RF pill gating, and capped Tier 3–4 active `nodeCode` pills to `<= 6` clear of Gateway hubs. |
| **`W7-04`** | Design / Z-Order | **`RESOLVED`** | [`ConceptAStage.tsx#L1084-L1092`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/ConceptAStage.tsx#L1084-L1092), [`ConceptBStage.tsx#L1112-L1122`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx#L1112-L1122), [`conceptBMeta.ts#L18`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/conceptBMeta.ts#L18) (`13 CSS px` apex offset), [`ConceptCStage.tsx#L1020-L1039`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L1020-L1039) — distance pills (`z-[40..42]`) now stack cleanly above `GsapPacketFlowLayer` (`z-[34..35]`). |
| **`W7-05`** | Design / Contrast | **`RESOLVED`** | [`ConceptCStage.tsx#L845-L861`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L845-L861), [`#L1251-L1282`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L1251-L1282) — lowered idle RF bearing opacity (`0.34 / 0.28 / 0.22`, dimmed `<= 0.18` during active flight) and consolidated Gateway mode tag into bottom `[ GW-01 · ● ACT ]` nameplate. |
| **`W7-06`** | Design / Sidebar | **`RESOLVED`** | [`VizRealtimeSidebar.tsx#L625-L785`](../../clients/web-dashboard/src/components/spatial/viz/VizRealtimeSidebar.tsx#L625-L785) — compacted inline Selected Device Inspector (`grid-cols-3` + inline RF row, `~75 px` height reduction) preserving all telemetry fields and `0.0 dB` SNR safety. |

---

## Final Sign-Off (Post-Wave-7 Round 2)

The Wave 2–7 Hybrid GSAP Visualization Core, Synchronized Realtime Sidebar, Three Refined Visual Concept Stages (`Concept A: Minimal Signal Flow`, `Concept B: Curved Data Stream`, `Concept C: RF Radar Network`), and Isolated Preview Workbench (`/dev/network-visualization-preview`) pass **all Round 2 Principal Code Review gates with `0 CRITICAL · 0 HIGH · 0 MEDIUM` findings**.

**Final Verdict:** **`APPROVED`** — cleared for Round 2 Design Sign-Off, Phase 8 Recommendation Synthesis, and Human Owner Design Selection.

---

## 17. Final Production `/network-map` Cutover & `Cách A` Audit Sign-Off (Round 3)

Following the Human Owner's final design acceptance selecting **Concept C (`RF Radar Network`)** with the strict pure-straight-line directive (*"bỏ luôn hạt sáng tròn, bỏ hết ký hiệu trên đường nối node gateway, chỉ giữ lại đường kẻ"* — zero circular particles, zero directional arrows/chevrons, zero range-gate tick marks on Node–Gateway links) and authorizing **Cách A** (production `/network-map` cutover + production lockdown of `/dev/network-visualization-preview`, board `#78..#81`), all **9 modified/cutover source modules** were audited line-by-line directly from source against [`e2e/spatial_fullstack_e2e.mjs`](../../clients/web-dashboard/e2e/spatial_fullstack_e2e.mjs) (`E2E-01..E2E-25`), [`ADR-0004`](../adr/0004-pure-cad-csma-ca-mac.md), [`clients/DESIGN.md`](../../clients/DESIGN.md), and [`ADR-VIZ-004`](ARCHITECTURE_DECISION_RECORD.md).

### 17.1 Round 3 Audited Cutover & Refinement Inventory

| File | LOC / Diff | Role in Cutover | Audit Result |
|---|---:|---|---|
| [`DeviceMarkersLayer.tsx`](../../clients/web-dashboard/src/components/spatial/DeviceMarkersLayer.tsx) | `713` LOC | Production `L05` Concept C `36×36px` Hexagon RF Concentrator Hubs + `22/17/15px` 3-Segment RSSI Arc Reticles + tactical hover/focus brackets + live `onDragPreviewChange` | **PASS (`0` defects)** |
| [`NetworkLinksLayer.tsx`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx) | `354` LOC | Production `L04` pure straight `<line>` links trimmed to Node (`11px`) & Gateway (`16px`) perimeters + `11px` perpendicular-offset 4-gate 2D distance callouts | **PASS (`0` defects)** |
| [`SignalAlertLayer.tsx`](../../clients/web-dashboard/src/components/spatial/SignalAlertLayer.tsx) | `431` LOC | Production `L06` scoped GSAP (`gsap@3.15.1` + `@gsap/react@2.1.2` `useGSAP` + `gsap.matchMedia`) 4-phase pure straight-line `strokeDashoffset` sweep + Node concentric ripple + Gateway hexagonal RX pulse (`0` particles/symbols) | **PASS (`0` defects)** |
| [`RfQualityOverlayLayer.tsx`](../../clients/web-dashboard/src/components/spatial/RfQualityOverlayLayer.tsx) | `136` LOC | Production `L07` top-slotted (`-30px`) `2px`-radius monospace RF quality badges (`0.0 dB`-safe SNR, `STALE` tag, empty `— · —` suppression unless hovered) | **PASS (`0` defects)** |
| [`src/app/network-map/page.tsx`](../../clients/web-dashboard/src/app/network-map/page.tsx) | `1,954` LOC (`+36/-0`) | Purely additive prop threading (`frame`, `nodesByKey`, `showRfOverlay`, `activeLinkKeys`, `activeGatewayIds`, `hoveredNodeKey`, `dragPreview`) to `L04..L07` in main workspace & `PresentationOverlay` | **PASS (`0` defects)** |
| [`AuthGuard.tsx`](../../clients/web-dashboard/src/components/auth/AuthGuard.tsx) | `91` LOC | **Cách A Layer 1** auth gate: restricts `/dev/network-visualization-preview` exemption strictly to `NODE_ENV === "development" \|\| NEXT_PUBLIC_ENABLE_VIZ_PREVIEW === "true"` | **PASS (`CR-F05` CLOSED)** |
| [`dev/network-visualization-preview/page.tsx`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx) | `1,608` LOC | **Cách A Layer 2** route gate: calls `notFound()` (`next/navigation`) before workbench hook execution whenever `!IS_DEV_PREVIEW_ENABLED`; defaults dev workbench to `"concept-c"` | **PASS (`CR-F05` CLOSED)** |
| [`ConceptCStage.tsx`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx) | `1,591` LOC | Dev Preview Concept C `L04` pure straight `<line>` refinement (`RANGE_GATE_OFFSET_CSS_PX`, `showRangeGates`, and `rangeGateD` completely removed) | **PASS (`0` defects)** |
| [`GsapPacketFlowLayer.tsx`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx) | `1,326` LOC | Dev Preview `L06` `flowStyle="rf-radar-wavefront"` pure straight-line beam (`dom.particle` hidden `display: "none"` in animated, `reducedMotion`, and live-drag `reanchorMatchingSlotsScoped`) | **PASS (`0` defects)** |

### 17.2 Independent Static, Type, Hygiene & Unit Test Receipts

- `npm test` (`node --test --experimental-strip-types tests/*.test.ts`) -> **EXIT `0`** (`119/119` passing tests across `36` suites in `651 ms`, `0` failures)
- `npm run lint` (`eslint .`) -> **EXIT `0`** (`0` errors, `0` warnings)
- `npx tsc --noEmit` -> **EXIT `0`** (`0` TypeScript errors)
- `grep -rnE ': any\b|as any\b|<any>'` across `src/components/spatial`, `src/lib/spatial/viz`, `src/app/network-map`, `src/app/dev/network-visualization-preview`, and `src/components/auth/AuthGuard.tsx` -> **`0` occurrences (`ZERO_ANY_CONFIRMED`)**
- `grep -rni 'rangegate|range_gate' src/` -> **`0` occurrences (`ZERO_RANGE_GATE_IN_SRC`)**
- Non-regression & workspace boundary check (`git status -sb` / `git diff --stat`):
  - Only the expected **8 tracked frontend files** modified in `.worktrees/wt-542-viz-redesign` (`package.json`, `package-lock.json`, `AuthGuard.tsx`, `network-map/page.tsx`, `DeviceMarkersLayer.tsx`, `NetworkLinksLayer.tsx`, `SignalAlertLayer.tsx`, `RfQualityOverlayLayer.tsx`).
  - **`0` edits** to `backend-go/**`, `firmware/**`, `contracts/**`, `e2e/**`, or the remaining 13 spatial components (`SpatialViewport.tsx`, `BaseMapLayer.tsx`, `GridCalibrationLayer.tsx`, `CalibrationToolBar.tsx`, `ZonePolygonLayer.tsx`, `ZoneEditorModal.tsx`, `LayerManagerPopover.tsx`, `MapManagementModal.tsx`, `UnplacedDevicesTray.tsx`, `GatewayRelocateConfirmModal.tsx`, `NetworkNodeListPanel.tsx`, `PresentationOverlay.tsx`, `RfAnalyticsPanel.tsx`).
  - Root repository `main` untouched.

### 17.3 Detailed Verification of Mandatory Cutover Invariants

#### 1. Zero-Particle / Zero-Symbol Pure Straight-Line Compliance
- **Production `L04` ([`NetworkLinksLayer.tsx#L283-L315`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L283-L315)):** Renders strictly pure `<line>` elements trimmed to `NODE_TRIM_CSS_PX = 11` and `GATEWAY_TRIM_CSS_PX = 16` ([`#L44-L45`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L44-L45), [`#L163-L170`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L163-L170)). Online/waiting/handshake-fail links use solid `1.2 CSS px` hairlines (`dashArray = undefined` at [`#L274-L276`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L274-L276); fine `2 3` dash applies solely to `OFFLINE`/`UNSYNCED`/`UNKNOWN` links). Distance callout pills are offset `11 CSS px` perpendicular to the midpoint ([`#L46`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L46), [`#L174-L177`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L174-L177)) so no box sits on the stroke. Zero particles, zero arrowheads/chevrons, zero range-gate tick notches.
- **Production `L06` ([`SignalAlertLayer.tsx#L141-L239`](../../clients/web-dashboard/src/components/spatial/SignalAlertLayer.tsx#L141-L239), [`#L325-L425`](../../clients/web-dashboard/src/components/spatial/SignalAlertLayer.tsx#L325-L425)):** Zero travelling `<circle>` particle and zero `MotionPathPlugin` glyphs. Phase 1 (`0..0.45s`) animates concentric circular ripples (`src-outer`, `src-inner`) at the Node center; Phase 2 (`0.12..0.92s`) animates ONLY a pure straight `<path d="M x1 y1 L x2 y2">` highlight (`active-line`) + directional `stroke-dashoffset` energy beam (`beam-line`, `beamLen -> -pathLen`); Phase 3 (`0.92..1.40s`) expands a pointy-top hexagonal `<polygon data-part="dest-hex">` (`1.0x -> 1.38x`) around the Gateway Hexagon Hub; Phase 4 (`1.40..1.70s`) fades `active-line` to `0`. In `reducedMotion` ([`#L325-L363`](../../clients/web-dashboard/src/components/spatial/SignalAlertLayer.tsx#L325-L363)), renders a static solid straight `<line>` (`strokeLinecap="butt"`, zero dashes/arrows/dots) + static Node ring + static Gateway hexagon ring.
- **Dev Preview Parity ([`ConceptCStage.tsx#L794-L885`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx#L794-L885) & [`GsapPacketFlowLayer.tsx#L468-L470`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L468-L470), [`#L530-L565`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L530-L565), [`#L650-L660`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L650-L660), [`#L782-L811`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L782-L811), [`#L971-L1079`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx#L971-L1079)):** `ConceptCStage` `renderBearingVector` renders strictly pure `<line>` strokes with zero `rangeGateD` ticks. In `GsapPacketFlowLayer`, `flowStyle === "rf-radar-wavefront"` hides `dom.particle` (`display: "none"`, `opacity: "0"`, `r="0"`, `headD=""`), omits `motionTween`, removes `stroke-dasharray` from `dom.activeLink`, and tracks `runtime.trailTween.progress()` cleanly during live mid-flight node/gateway drag re-anchoring (`#L971-L976`, `#L1181-L1185`).

#### 2. 100% Full-Stack E2E (`E2E-01..E2E-25`) & GSAP Lifecycle Parity
Cross-checked every DOM selector, attribute, null-unmount contract, and geometric bounding-box invariant asserted by [`e2e/spatial_fullstack_e2e.mjs`](../../clients/web-dashboard/e2e/spatial_fullstack_e2e.mjs):
- **`L04` Contracts (`E2E-14`, `E2E-17`):** `data-testid="layer-04-network-links"` returns `null` when `!visible` ([`NetworkLinksLayer.tsx#L85-L87`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L85-L87)); preserves `data-testid="network-link-${gw}-${node}"` ([`#L286`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L286)) and `data-testid="link-distance-${gw}-${node}"` ([`#L343`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L343)) rendering exact `formatDistanceMeters(distM, 1)` (`"250.0 m"`). All pills remain unconditionally visible at `<= 12` placed links ([`#L231-L232`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L231-L232)) across `1.0x`, `2.5x` zoom, pan, `1280x800@1x`, and `1440x900@2x`, while applying `selectVisibleDistanceLinkKeys` `"smart"` decluttering above 12 links ([`#L233-L249`](../../clients/web-dashboard/src/components/spatial/NetworkLinksLayer.tsx#L233-L249)).
- **`L05` Contracts (`E2E-04`, `E2E-07..09`, `E2E-17`, `E2E-23`, `E2E-25`):** `data-testid="layer-05-device-markers"` fills `w-full h-full` (`< 0.5px` stage drift in `E2E-04`) and returns `null` when `!visible` ([`DeviceMarkersLayer.tsx#L229-L231`](../../clients/web-dashboard/src/components/spatial/DeviceMarkersLayer.tsx#L229-L231)). Unplaced devices (`x_norm === null || y_norm === null`) return `null` (`0` fake `(0,0)` markers in `E2E-07`/`E2E-09`). `data-testid="marker-gw-${id}"` (`44×44px`) and `data-testid="marker-node-${gw}-${node}"` (`36×36px`) preserve `data-node-status`, `data-x-norm`, `data-y-norm`, `data-spatial-interactive`, centered `getBoundingClientRect()` hit boxes (bottom labels are out-of-flow `position: absolute`), and 100% of `gestures.ts` `< 5.0px` click navigation (`E2E-23`) vs `>= 5.0px` RBAC CAS drag (`E2E-08`).
- **`L06` Contracts & Zero-Leak GSAP Lifecycle (`E2E-18`, `E2E-19`, `E2E-24`):**
  - Returns `null` whenever `!visible || activeWaves.length === 0` ([`SignalAlertLayer.tsx#L248-L250`](../../clients/web-dashboard/src/components/spatial/SignalAlertLayer.tsx#L248-L250)), satisfying `E2E-18` map-switch reset (`#L1668`) and `E2E-19` pre/post-ACK `querySelector('[data-testid="layer-06-signal-alert"]') === null` (`#L1695`, `#L1711`).
  - Preserves `data-reduced-motion={reducedMotion ? "true" : "false"}` (`E2E-24` `#L1966`), `data-active-wave-count={activeWaves.length}` (`E2E-18` `<= 24` burst assertion at `#L1662`), `data-testid="signal-wave-${gw}-${node}"` (`E2E-18` `#L1606`), `data-severity`, and `data-testid="reduced-motion-static-ring"` (`E2E-18` `#L1624`).
  - `useGSAP` (`@gsap/react@2.1.2`, [`SignalAlertLayer.tsx#L94-L113`](../../clients/web-dashboard/src/components/spatial/SignalAlertLayer.tsx#L94-L113)) registers `gsap.matchMedia()` on mount (even while idle returning `null`) and wraps `startWaveTimeline` in `contextSafe(...)` ([`#L141`](../../clients/web-dashboard/src/components/spatial/SignalAlertLayer.tsx#L141)) using direct DOM element references (`#L149-L153`). Active timelines are explicitly killed and cleared on wave expiry (`#L134-L139`), idle transition / `reducedMotion` activation / `visible=false` (`#L125-L130`), and component unmount (`#L104-L110`), guaranteeing **`0` GSAP tween or timeline leaks**.
- **`L07` Contracts (`E2E-17`, `E2E-18`):** `data-testid="layer-07-rf-overlay"` returns `null` when `!visible` ([`RfQualityOverlayLayer.tsx#L62-L64`](../../clients/web-dashboard/src/components/spatial/RfQualityOverlayLayer.tsx#L62-L64)) and always mounts its container when `visible === true` (`E2E-17` `#L1555`). `data-testid="rf-overlay-pill-${gw}-${node}"` renders `-74 dBm · 9.3 dB` (`E2E-18` `#L1610-L1612`) and preserves numeric `0.0 dB` SNR via `Number.isFinite` ([`#L26-L28`](../../clients/web-dashboard/src/components/spatial/RfQualityOverlayLayer.tsx#L26-L28), [`#L109`](../../clients/web-dashboard/src/components/spatial/RfQualityOverlayLayer.tsx#L109)).
- **Single-Deduplication Realtime Ownership (`CR-F08` Verified Clean):** [`src/app/network-map/page.tsx#L188`](../../clients/web-dashboard/src/app/network-map/page.tsx#L188), [`#L483-L555`](../../clients/web-dashboard/src/app/network-map/page.tsx#L483-L555) retains `SpatialRealtimeQueue` as the single 3-key deduplication and `MAX_ACTIVE_ANIMATIONS = 24` wave state owner feeding `SignalAlertLayer` directly—avoiding any double-deduplication chain while keeping LoRa MAC V2 (`ADR-0004`) status truthfulness (`0` `NodeStatus` promotion on `ALERT_TRIGGERED`, `0` fake waves on `ALERT_ACKNOWLEDGED`) 100% intact.

#### 3. `Cách A` Production Security Closure (`CR-F05` -> `RESOLVED`)
- **Layer 1 — Unauthenticated Route Guard ([`AuthGuard.tsx#L18-L37`](../../clients/web-dashboard/src/components/auth/AuthGuard.tsx#L18-L37)):** `isDevPreviewEnabled` evaluates to `true` **only** when `process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_ENABLE_VIZ_PREVIEW === "true"`. In production builds (`NODE_ENV === "production"` with `NEXT_PUBLIC_ENABLE_VIZ_PREVIEW` unset), `isDevVizPreviewRoute` is `false`: unauthenticated visits to `/dev/network-visualization-preview` are blocked at the loading curtain and redirected via `router.replace("/login")`.
- **Layer 2 — Authenticated Route Lockdown ([`src/app/dev/network-visualization-preview/page.tsx#L164-L173`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L164-L173)):** `NetworkVisualizationPreviewPage` checks `if (!IS_DEV_PREVIEW_ENABLED) { notFound(); }` prior to mounting `NetworkVisualizationPreviewWorkbench` (and prior to any React hook calls, satisfying Rules of Hooks), ensuring `/dev/network-visualization-preview` returns Next.js 404 even to authenticated users in production builds while remaining accessible in `npm run dev` (landing directly on `"concept-c"` at [`#L177`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L177)).

### 17.4 Round 3 Findings & Post-Fix Re-Verification Ledger (`#84..#87`)

- **`0` CRITICAL · `0` HIGH · `0` MEDIUM · `0` LOW · `1` INFORMATIONAL (`CF-I01`)** (`CR-F01..CR-F08`, `CF-01`, and `CF-02` all **`RESOLVED` / `CLOSED`**).

| Item ID | Initial Round 3 Severity | Final Status | Source-Level Root-Cause & Post-Fix Verification (`file:line`) |
|---|---|---|---|
| **`CF-01`** | `MEDIUM` | **`RESOLVED`** | `globals.css#L8,L25` defines `--color-surface` & `--color-state-warning` as hex strings mapped to `DEFAULT: "var(--color-surface)"` in `tailwind.config.ts#L22`, causing Tailwind v3 `/95` & `/15` modifiers to compile to invalid `rgb(#172335 / 0.95)` (`transparent`). Re-verified direct-from-source after `#85`: replaced `bg-surface/95` with solid `bg-surface` at [`DeviceMarkersLayer.tsx#L500`](../../clients/web-dashboard/src/components/spatial/DeviceMarkersLayer.tsx#L500), [`DeviceMarkersLayer.tsx#L697`](../../clients/web-dashboard/src/components/spatial/DeviceMarkersLayer.tsx#L697), and [`RfQualityOverlayLayer.tsx#L121`](../../clients/web-dashboard/src/components/spatial/RfQualityOverlayLayer.tsx#L121), and replaced `bg-state-warning/15` with valid `bg-amber-500/15` at [`RfQualityOverlayLayer.tsx#L127`](../../clients/web-dashboard/src/components/spatial/RfQualityOverlayLayer.tsx#L127). |
| **`CF-02`** | `MEDIUM` | **`RESOLVED`** | `buildCircularArcPathD` previously interpolated raw float64 `Math.cos`/`Math.sin` (1-ULP Node v22 SSR vs Chromium V8 mismatch on default `"concept-c"` route). Re-verified direct-from-source after `#85`: [`geometry.ts#L327-L337`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts#L327-L337) now rounds `xStart`, `yStart`, `xEnd`, `yEnd`, and `safeR` via `Number(v.toFixed(3))` with `-0 -> 0` normalization (`Object.is(rounded, -0)`), guaranteeing bit-identical SSR and CSR SVG `d` attributes. |
| **`CR-F05`** | `LOW` *(Round 1/2)* | **`CLOSED`** | Two-layer `Cách A` production lockdown verified at [`AuthGuard.tsx#L18-L37`](../../clients/web-dashboard/src/components/auth/AuthGuard.tsx#L18-L37) (`-> /login` when unauthenticated) and [`dev/network-visualization-preview/page.tsx#L164-L173`](../../clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx#L164-L173) (`notFound()` before workbench hooks in production builds). |
| **`CR-F08`** | `INFORMATIONAL` | **`VERIFIED CLEAN`** | [`src/app/network-map/page.tsx#L188`](../../clients/web-dashboard/src/app/network-map/page.tsx#L188), [`#L483-L555`](../../clients/web-dashboard/src/app/network-map/page.tsx#L483-L555) retains `SpatialRealtimeQueue` as single 3-key dedup & `MAX_ACTIVE_ANIMATIONS = 24` wave owner feeding `SignalAlertLayer` directly. |
| **`CF-I01`** | `INFORMATIONAL` | **`NOTE (NON-BLOCKING)`** | In standalone Demo Mode on an empty DB (`workspace === null`), synthetic `GW-DEMO-01`/`02` placements preserve baseline `online = false` (`OFF` badge) at [`DeviceMarkersLayer.tsx#L369-L371`](../../clients/web-dashboard/src/components/spatial/DeviceMarkersLayer.tsx#L369-L371) while still lighting the active hexagonal RX energy rim on synthetic waves. |

### Final Round 3 Production Cutover Verdict

**`APPROVED`** — Production `/network-map` Concept C pure-straight-line cutover (`0` circular particles, `0` directional arrows/chevrons, `0` range-gate line ticks), `Cách A` `/dev/network-visualization-preview` production security lockdown, and `CF-01`/`CF-02` surface & SSR deterministic float fixes pass **all Principal Architecture, GSAP Lifecycle, LoRa MAC V2 Truthfulness, Type/Lint/Unit-Test (`119/119`), and 25-Scenario E2E Contract Parity gates with `0 CRITICAL · 0 HIGH · 0 MEDIUM · 0 LOW` open findings**.
