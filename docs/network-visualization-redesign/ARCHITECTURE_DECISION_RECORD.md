# Architecture Decision Record: Hybrid Domain Packet Orchestrator + GSAP Animation Engine (ADR-VIZ-004)

- **Document ID:** `ADR-VIZ-004`
- **Status:** **`APPROVED BY OWNER — OPTION B`** *(Steps 1–3 executed in isolated redesign worktree; ready for Wave 3 Concept A/B/C integration)*
- **Date:** 2026-12-08
- **Author / Reviewer:** Independent Principal Frontend & Animation Architecture Reviewer (`anim-reviewer` · Carbon High)
- **Empirical Evidence Inputs:**
  - Independent Codebase Audit: [`ARCHITECTURE_REVIEW.md`](ARCHITECTURE_REVIEW.md) & [`21_ANIMATION_LIBRARY_EVALUATION_AND_AUDIT.md`](21_ANIMATION_LIBRARY_EVALUATION_AND_AUDIT.md)
  - Headless Chrome 155 CDP Benchmark (`1440x900@1x`, 50 Nodes / 3 Gateways / 4 Zones, 30-Packet Burst): [`evidence/performance/before_vs_gsap_spike.json`](evidence/performance/before_vs_gsap_spike.json)
  - GSAP Hybrid PoC Implementation: [`clients/web-dashboard/src/components/spatial/viz/spike/GsapPacketSpikeStage.tsx`](../../clients/web-dashboard/src/components/spatial/viz/spike/GsapPacketSpikeStage.tsx) vs. Baseline Custom Hook [`CustomEngineBeforeBenchStage.tsx`](../../clients/web-dashboard/src/components/spatial/viz/spike/CustomEngineBeforeBenchStage.tsx)
- **Relationship to Prior Wave 2 ADRs (Upon Human Approval):**
  - **Amends [`decisions/ADR-VIZ-001-rendering-strategy.md`](decisions/ADR-VIZ-001-rendering-strategy.md):** Retains Co-Registered Affine-Stage Inline SVG (`<svg viewBox="0 0 W H">`) + Counter-Scaled HTML `<button>` Hit-Targets (`0.0 px` drift across `[0.5x, 8.0x]` zoom), while relaxing the zero-npm-dependency clause solely to admit `gsap@3.15.1` + `@gsap/react@2.1.2` (`0` transitive npm dependencies).
  - **Supersedes [`decisions/ADR-VIZ-002-packet-animation-engine.md`](decisions/ADR-VIZ-002-packet-animation-engine.md) (Execution Layer Only):** Retains all 5 domain invariants (decoupled lossless telemetry ledger, `MAX = 24` phase-aware slot eviction & `< 180 ms` rapid-repeat coalescing, zero-tick idle, tab-visibility stale purge, and zero-motion `prefers-reduced-motion` fallback), while replacing the custom 60Hz `requestAnimationFrame` -> React `setSnapshot(engine.step())` scheduler and manual Bezier/phase math with GSAP (`gsap.timeline` + `MotionPathPlugin` + `useGSAP` + `gsap.matchMedia`) driving a pre-allocated 24-slot SVG DOM pool.
  - **Preserves [`decisions/ADR-VIZ-003-preview-isolation.md`](decisions/ADR-VIZ-003-preview-isolation.md):** Production `/network-map` and all 124 `data-testid` / 25 E2E contracts remain 100% untouched.

---

## 1. Context & Problem Statement

During Wave 2 of the Spatial Network Visualization Redesign, 8 TypeScript/test files totaling **4,475 lines of code** were authored under `src/lib/spatial/viz/`, `src/components/spatial/viz/`, and `tests/spatial_viz_*.test.ts` to avoid adding third-party npm packages. Wave 3 concept expansion was paused to conduct an independent architectural audit and an empirical Before-vs-GSAP Proof of Concept (PoC).

The audit ([`ARCHITECTURE_REVIEW.md`](ARCHITECTURE_REVIEW.md)) and Chrome 155 CDP benchmark ([`before_vs_gsap_spike.json`](evidence/performance/before_vs_gsap_spike.json)) established two hard facts:

1. **Valuable First-Party Domain Engineering (~3,558 LOC raw / ~3,338 LOC compact) Cannot Be Replaced by Any Animation Library:**
   - Contract-honest LoRa P2P MAC V2 (`ADR-0004`) uplink validation, `60s` timestamp staleness rejection, and 3-key FIFO deduplication (`env:${eventId}`, `alert:${alertId}`, `ref:${gatewayId}:${nodeId}:${eventRef}`).
   - Strict decoupling of lossless `VizTelemetryStats` (`totalAcceptedPackets`, `10s` `activeRxNodeKeys`) from the `MAX = 24` visual animation cap and `animationsEnabled` toggle.
   - Optical `CSS-px -> viewBox` scaling (`computeCssToViewBoxScale`, fixing the baseline `/ 700` stroke distortion bug), perimeter endpoint trimming (`trimLineEndpoints`), 4-tier density LOD, greedy screen-space AABB distance-pill collision suppression, 4-gate calibrated 2D link building (`buildVizLinks`), `0.0 dB`-safe RF formatting, CVD-redundant semantic tokens, and deterministic Mulberry32 `1..100`-node fixtures.
2. **Reinventing Generic Animation Primitives (~917 LOC) Created a Measurable React Reconciliation & Heap-Churn Bottleneck:**
   - [`usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts#L144-L160) executes a recursive `requestAnimationFrame` loop calling React `setSnapshot(engine.step())` at **60Hz–120Hz**.
   - On the deterministic 50-node / 3-gateway floorplan under a 30-packet burst (24 concurrent visual slots over `2.5s`), the custom engine forced **`113` full React Stage re-renders** (`96` mid-flight) and generated **`+2.23 MB` of JS Heap churn** (`5.93 MB -> 8.16 MB`) from per-frame snapshot, highlight-map, and De Casteljau subpath string allocations.
   - By contrast, the Hybrid GSAP PoC (`GsapPacketSpikeStage.tsx`) on the identical 50-node floorplan and 30-packet burst achieved **`0` React re-renders during the entire burst** (`100%` elimination) and **`+0.61 MB` JS Heap delta** (`72.6%` reduction in heap churn) while preserving `30/30` lossless telemetry and `0` leaked tweens on unmount (`288 -> 0`).

---

## 2. Evaluation of Architectural Options

### Option A — Pure GSAP Replacement (Discard Custom Engine Entirely, No Domain Orchestrator)
- **Description:** Remove `PacketAnimationEngine` completely and wire packet events directly into React component `useGSAP` handlers that spawn GSAP timelines per event.
- **Pros:**
  - Lowest apparent initial LOC; uses native `gsap.timeline()` and `MotionPathPlugin`.
- **Cons (Disqualifying):**
  - **Breaks Telemetry & Protocol Integrity:** GSAP has no concept of 3-key WSS/MQTT QoS1 deduplication, `60s` `observedAtIso` staleness rejection, `< 180 ms` per-node chattering burst coalescing, or phase-aware `MAX = 24` slot eviction.
  - **Couples Lossless Telemetry to DOM Presence:** When `animationsEnabled === false`, `reducedMotion === true`, or the visualization component is unmounted/tab-hidden, coupling packet acceptance to DOM tween callbacks risks dropping `totalAcceptedPackets` and `activeRxNodeKeys` updates.
  - **Breaks Fast Headless `node --test` Determinism:** Embedding ingestion/dedup rules inside `"use client"` GSAP components prevents running millisecond-exact unit tests under `node --test --experimental-strip-types` (`< 200 ms`, zero `jsdom`).
- **Verdict:** **REJECTED.**

---

### Option B — Hybrid Architecture: Lean Custom Domain `PacketOrchestrator` + GSAP Execution Layer *(RECOMMENDED)*
- **Description:** Strictly separate **Domain Telemetry & Spatial Geometry (`Category A`, pure DOM-free TypeScript)** from **Visual Timeline & Motion-Path Execution (`Category B`, GSAP + pre-allocated 24-slot SVG DOM pool)**:
  - **Keep (`Category A`):** Extract a lean `~220 LOC` clock-injectable `PacketOrchestrator` from `animationEngine.ts` (retaining validation, 3-key dedup, staleness guard, lossless `VizTelemetryStats`, `< 180 ms` stagger/coalescing, and `MAX = 24` phase-aware eviction) alongside `tokens.ts`, `fixtures.ts`, and the spatial/optical/LOD/AABB/static-curve core of `geometry.ts`.
  - **Adopt GSAP (`Category B`):** Use `gsap@3.15.1`, `gsap/MotionPathPlugin`, and `@gsap/react@2.1.2` (`useGSAP`, `contextSafe`, `gsap.matchMedia`) to drive a pre-allocated 24-slot `<g>` SVG pool imperatively on `gsap.ticker` with **0 React re-renders per frame**.
- **Empirical Evidence (`before_vs_gsap_spike.json`):**
  - **React Re-Renders (30-Packet Burst, 50 Nodes):** **`0`** (down from `113`).
  - **JS Heap Churn (2.5s Burst):** **`+0.61 MB`** (down `72.6%` from `+2.23 MB`).
  - **Frame Rate:** `59.6 FPS` (`p50 = 16.7 ms`, `p95 = 16.7 ms`).
  - **Dynamic Geometry (Scenario C):** Live mid-flight node drag (`GW-01:1`) re-anchored smoothly (`progress: 0.265 -> 0.621` monotonically, `0` backwards reset) and `[0.5x..8.0x]` zoom/pan exhibited `0.0 px` inter-layer drift.
  - **Lifecycle & Cleanup (Scenario D):** Mid-burst unmount (`288 -> 0` active tweens), map switch (`96 -> 0` tweens), tab-resume (`0` stale tweens), `animationsEnabled=false` (`8/8` accepted telemetry, `0` tweens), `reducedMotion=true` (`0` motion tweens), and duplicate drop (`duplicateDrops: 1`, `0` duplicate animations) all passed with `0` console/page errors.
- **Verdict:** **RECOMMENDED FOR HUMAN APPROVAL.**

---

### Option C — Retain Current Custom Animation Engine (`animationEngine.ts` + `usePacketAnimationEngine.ts`)
- **Description:** Keep the existing 1,146-line custom engine + React rAF hook and per-frame De Casteljau Bezier subdivision helpers with zero external npm animation dependencies.
- **Pros:**
  - `0 KB` third-party npm bundle cost; 100% first-party code ownership (no third-party license terms).
- **Cons (Disqualifying):**
  - **Severe React Render Coupling:** Drives animations by calling React `setSnapshot()` at 60Hz–120Hz (`113` full Stage renders and `+2.23 MB` heap delta per 2.5s burst at 50 nodes—and worse once rich Wave 3 Concept A/B/C DOM markers, distance pills, and RF badges mount inside the Stage).
  - **False Economy of "Fixing" the Custom Engine:** Eliminating 60Hz React renders without GSAP would require building a custom imperative SVG DOM-ref registry, custom attribute tweeners, custom timeline chaining, and custom path-following tangent math—literally maintaining a bespoke `~1,200+ LOC` in-house clone of GSAP inside an IIoT product team.
- **Verdict:** **REJECTED.**

---

### Side-by-Side Decision Matrix (Options A vs. B vs. C)

| Criterion | Option A: Pure GSAP | **Option B: Hybrid (`PacketOrchestrator` + GSAP)** | Option C: Retain Custom Engine |
|---|---|---|---|
| **React Re-Renders during 2.5s Burst (Measured)** | `0–2` | **`0` (`100%` eliminated)** | **`113` (`96` mid-flight at 60Hz)** |
| **JS Heap Delta during 2.5s Burst (Measured)** | Low (unbounded without cap) | **`+0.61 MB` (`-72.6%` vs Custom)** | **`+2.23 MB`** |
| **Lossless Telemetry (`animOff`, `>24` Burst, Dedup)** | Fragile / Coupled to DOM | **`100%` Lossless (`30/30` burst, `8/8` `animOff`)** | `100%` Lossless (`30/30`) |
| **Straight & Curved `<path>` + `autoRotate` + Live Drag** | Native + manual re-anchor | **Native `MotionPathPlugin` + `motionStartProgress` re-anchor** | Manual `atan2` + De Casteljau per-frame slicing |
| **Unmount / Map-Switch Leak Safety (Measured)** | `useGSAP` auto-revert | **Verified `288 -> 0` & `96 -> 0` tweens (`0` leaks)** | Manual 5-`useEffect` `cancelAnimationFrame` |
| **First-Party Animation/Sampling Code to Maintain** | ~350 LOC (tangled) | **`~370 LOC` cleanly split (`~220` TS + `~150` TSX)** | **`~1,266+ LOC` (`856` + `290` + `120` Bezier slicing)** |
| **Headless `node --test` Speed (`< 200 ms`)** | Broken (needs DOM/GSAP mock) | **Preserved (`PacketOrchestrator` is 100% DOM/GSAP-free)** | Preserved |
| **Added Route-Local Gzipped Bundle (`0` Transitive Deps)** | `+38.42 KB` raw-dist gzip | **`+38.42 KB` raw-dist gzip (`~29–35 KB` bundled)** | `0 KB` external |

---

## 3. Direct Answers to All 6 Decision Gate Questions

### 1. Is GSAP suitable for our spatial network visualization requirements?
**Yes — proven both analytically and empirically.** GSAP `3.15.1` (`gsap.timeline` + `MotionPathPlugin` + `gsap.matchMedia`) paired with `@gsap/react@2.1.2` (`useGSAP` + `contextSafe`) natively solves 4-phase causal packet sequencing, SVG `<svg viewBox="0 0 1600 960">` straight & quadratic Bezier path traversal with automatic tangent orientation, `0.0 px` drift inside `SpatialViewport`'s CSS `translate3d(...) scale(...)` stage, live mid-flight node-drag trajectory re-anchoring, `0`-render pre-allocated SVG slot pooling, and `0`-leak unmount/map-switch cleanup under React 19 and Next.js 16.4.5.

### 2. Exact Modules, Types & Functions to KEEP (`Category A — Domain Logic`)
- **[`src/lib/spatial/viz/tokens.ts`](../../clients/web-dashboard/src/lib/spatial/viz/tokens.ts) (`632` LOC — Keep 100%):** Light/Dark `DESIGN.md` Zero-Shadow palettes, canvas contrast halos, non-destructive backdrop filters (`resolveMapBackdropFilter`), CVD-redundant `NodeStatus` & `GatewayMode` styles, packet severity hierarchy (`resolvePacketSeverityTokens`, `compareSeverityPriority`), RSSI quality tiers, `0.0 dB`-safe `formatRfTelemetryBadge`, and `VIZ_OPTICAL_SIZING` / `resolveLodProfile`.
- **[`src/lib/spatial/viz/fixtures.ts`](../../clients/web-dashboard/src/lib/spatial/viz/fixtures.ts) (`757` LOC — Keep 100%) & [`tests/spatial_viz_fixtures.test.ts`](../../clients/web-dashboard/tests/spatial_viz_fixtures.test.ts) (`138` LOC — Keep 100%):** Mulberry32 deterministic `1..100`-node topologies, `1600x960` industrial floorplan SVGs, 4 non-overlapping zones, and deterministic packet/burst generators.
- **[`src/lib/spatial/viz/geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts) (`~621` of `741` LOC — Keep 84%):** `computeCssToViewBoxScale`, `computeMarkerCounterScale`, `trimLineEndpoints`, static `<path d>` & arc-length builders (`computeStraightTrajectory`, `hashDeterministicSeed`, `computeCurvedTrajectory`, `buildCircularArcPathD`), `resolveVizLodTier`, greedy screen-space AABB collision suppression (`selectVisibleDistanceLinkKeys`), and 4-gate calibrated `buildVizLinks`.
- **Domain Core of [`src/lib/spatial/viz/animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts) (Extracted into `packetOrchestrator.ts`, `~220` LOC):** Canonical phase duration constants, `computeTravelDurationMs`, `computeTotalAnimationDurationMs`, contract-honest `ingestPacket` validation (`nodeId ∈ [1..254]`, `60s` `observedAtIso` staleness check), 3-key FIFO `seenKeys` deduplication (`MAX = 2000`), lossless `VizTelemetryStats` ledger (`10s` `rxExpiryByNodeKey`), `< 180 ms` per-node `+90 ms` stagger & 3rd+ burst coalescing, `MAX = 24` phase-aware `pickEvictionIndex`, `releaseSlot`, `handleVisibilityResume`, and `clearSlots`.
- **Core DTOs in [`src/lib/spatial/viz/contracts.ts`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts) (`~280` of `353` LOC):** All topology models (`VizMapMeta`, `VizGatewayModel`, `VizNodeModel`, `VizLinkModel`), `VizPacketEvent`, `VizSelectionState`, `VizTelemetryStats`, `VizIngestPacketResult`, promoted `VizPacketSlotDescriptor`, and `VizConceptStageProps`.

### 3. Exact Modules, Types & Functions to REPLACE / RETIRE (`Category B — Generic Animation Primitives`)
- **Retire [`src/components/spatial/viz/usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts) (`290` LOC):** Delete the 60Hz `window.requestAnimationFrame` recursive `tick()` loop, 60Hz `setSnapshot()` React state publisher, manual `cancelAnimationFrame` / `setTimeout` refs, and manual `window.matchMedia` listener.
- **Retire Frame-Stepping & Easing Methods in [`src/lib/spatial/viz/animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts) (`~291` LOC of method bodies + boilerplate):** Delete `evaluateSlot(slot, nowMs)` (`L492–L651`) and 60Hz `step(nowMs)` float highlight-map aggregator (`L681–L811`).
- **Retire Per-Frame Path Sampling & De Casteljau Slicing in [`src/lib/spatial/viz/geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts) (`~120` LOC):** Delete `StraightSubsegment`, `evaluateStraightPoint`, `sampleStraightSegment` (`L161–L169`, `L200–L229`), `evaluateQuadraticPoint`, `evaluateQuadraticTangentAngleDeg`, `QuadraticBezierSubdivision`, `subdivideQuadraticBezier`, and `buildQuadraticSubpathD` (`L352–L432`).
- **Retire 60Hz Frame-Progress DTOs in [`src/lib/spatial/viz/contracts.ts`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts) (`~73` LOC):** Delete `VizPacketAnimationPhase`, the 11 per-frame float fields on `VizActivePacketAnimation`, `VizNodeHighlightEntry`, `VizGatewayHighlightEntry`, `VizActiveLinkHighlightEntry`, and `VizAnimationFrameSnapshot`.

### 4. Recommended Final Target Architecture
1. **`src/lib/spatial/viz/packetOrchestrator.ts` (`~220` LOC, Pure TS, `0` DOM/GSAP imports):** Deterministic domain gatekeeper tested directly via `node --test --experimental-strip-types` in `< 200 ms`. Returns `{ acceptedTelemetry, spawnedSlot?, evictedAnimationId?, coalesced?, dropReason?, telemetryStats }`.
2. **`src/components/spatial/viz/GsapPacketFlowLayer.tsx` + `useGsapPacketEngine.ts` (`~240` LOC combined, `"use client"`):** Pre-allocates a fixed 24-slot `<svg viewBox="0 0 W H">` pool (`<g data-packet-slot="0..23">`) inside `SpatialViewport` `layer05`/`layer06`. Uses `useGSAP` + `contextSafe` + `gsap.matchMedia()` to bind 4-phase `gsap.timeline()` sequences (`Source Ripple -> MotionPathPlugin Particle + strokeDashoffset Comet Trail -> Gateway Arrival Pulse -> Calm Link Decay`) directly to pooled SVG DOM nodes with **`0` React re-renders per frame**, synchronous `motionStartProgress` re-anchoring on live node/gateway drag, and wall-clock `visibilitychange` expiry pruning.
3. **Wave 3 Concept Stages (`ConceptAStage`, `ConceptBStage`, `ConceptCStage`):** Mount `GsapPacketFlowLayer` as an orthogonal co-registered SVG plane (`straight` mode for Concepts A & C; `curved` mode for Concept B; directional arc pulse option for Concept C) without ever re-rendering 100 Node/Link markers during packet flight.

### 5. Estimated Migration Cost
- **Engineering Effort:** Compact, low-risk **4-step incremental refactor** (~2–3 hours engineering / 1 focused swarm wave; see [`MIGRATION_PLAN.md`](MIGRATION_PLAN.md)), largely extracting code already written in `animationEngine.ts` and promoting the already-verified `GsapPacketSpikeStage.tsx` pool mechanics.
- **Net Codebase Impact:** Deletes `~917` lines of custom rAF/interpolation/Bezier-slicing/test code and replaces them with `~240` lines of reusable GSAP pool layer code (plus retire temporary `spike/` benchmark stages after migration verification).
- **Production Regression Risk:** **`0.0%`** during migration and Wave 3 evaluation—all work stays isolated inside `.worktrees/wt-542-viz-redesign` under `src/lib/spatial/viz/`, `src/components/spatial/viz/`, and `/dev/network-visualization-preview`, touching zero production `/network-map` files.

### 6. Residual Risks & Concrete Mitigations

| # | Residual Risk | Severity | Concrete Mitigation |
|---|---|---|---|
| **R1** | **GSAP `lagSmoothing(500, 33)` Hidden-Tab Replay:** By default GSAP shifts its internal clock when a tab is backgrounded, replaying old animations on focus. | Medium | Handled via `document.visibilitychange` listener: backgrounding kills/halts active visual pool slots and resuming runs `orchestrator.handleVisibilityResume(Date.now())` so expired bursts never replay (empirically verified: `postTabResumeTweens = 0`). |
| **R2** | **`MotionPathPlugin` Path Geometry Caching on Live Node Drag:** `MotionPathPlugin` caches `<path>` LUT at tween start; dragging a node mid-flight leaves an un-updated tween on the old trajectory. | Medium | Mitigated and empirically verified (`Scenario C` PASS, `progress: 0.265 -> 0.621`): `reanchorSlotsForNodes` records `globalProg`, updates `<path d>`, and re-anchors `motionPath` from `start: globalProg, end: 1` over remaining duration `(1 - globalProg) * travelSec` (`nextMotion.progress(0)` synchronous flush). |
| **R3** | **Bundle Footprint (`+38.42 KB` raw-dist gzipped):** Adding `gsap` (`27.84 KB` gzip) + `MotionPathPlugin` (`9.55 KB` gzip) + `@gsap/react` (`1.03 KB` gzip) increases spatial route JS payload. | Low | `0` transitive npm dependencies; confined strictly to `"use client"` spatial visualization chunks (`/network-map` post-cutover & `/dev/network-visualization-preview`), adding `0 KB` to `/login`, `/alerts`, `/gateways`, `/nodes`, or SSR payloads. Enforce single-library rule (never install `motion` or `deck.gl` alongside `gsap`). |
| **R4** | **Webflow Standard "No Charge" License (Non-OSI Custom License):** GSAP (`https://gsap.com/standard-license`, April 30, 2025) is 100% free ($0) for commercial & paywalled SaaS apps including `MotionPathPlugin`, but prohibits competing with Webflow's visual animation/website builder and is not OSI MIT. | Low | IIoT LoRa Network Monitoring has zero competitive overlap with Webflow, and `iiot-lora-web-dashboard` is `"private": true`. Record license URL in repository third-party notices and preserve bundled copyright headers. |
| **R5** | **Double-Deduplication on Future `/network-map` Cutover:** Production `/network-map` currently uses `SpatialRealtimeQueue` (`src/lib/spatial/realtimeQueue.ts`), which maintains its own `seenKeys` set. | Low | During post-acceptance `/network-map` cutover, route validated `RealtimeEnvelope` `ALERT_TRIGGERED` events through a single deduplication owner (`PacketOrchestrator`) rather than chaining two `seenKeys` sets in series. |

---

## 4. Decision Gate Sign-Off Checklist (Awaiting Human Owner)

- [x] Independent Principal Architecture Audit completed ([`ARCHITECTURE_REVIEW.md`](ARCHITECTURE_REVIEW.md))
- [x] Isolated GSAP Hybrid PoC & Headless Chrome 155 Before/After Benchmark completed ([`before_vs_gsap_spike.json`](evidence/performance/before_vs_gsap_spike.json))
- [x] Existing Wave 2 files (`animationEngine.ts`, `usePacketAnimationEngine.ts`, `contracts.ts`, `geometry.ts`, `tokens.ts`, `fixtures.ts`, `spatial_viz_engine.test.ts`) and production `/network-map` preserved **100% untouched**
- [ ] **Human Owner Decision:** Approve **Option B (Hybrid `PacketOrchestrator` + GSAP `3.15.1` / `@gsap/react` `2.1.2`)** to authorize execution of [`MIGRATION_PLAN.md`](MIGRATION_PLAN.md).
