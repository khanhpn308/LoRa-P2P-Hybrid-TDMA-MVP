# Incremental Migration Plan: Hybrid Domain `PacketOrchestrator` + GSAP Layer

- **Status:** **`EXECUTED — STEPS 1..3 COMPLETE`** *(Option B Approved by Owner; ready for Step 4 Wave 3 Concept A/B/C integration)*
- **Prerequisite Decision Record:** [`ARCHITECTURE_DECISION_RECORD.md`](ARCHITECTURE_DECISION_RECORD.md)
- **Audit Reference:** [`ARCHITECTURE_REVIEW.md`](ARCHITECTURE_REVIEW.md)
- **Target Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign`

> [!IMPORTANT]
> **Pre-Approval Preservation Guarantee:** Zero existing Wave 2 modules (`animationEngine.ts`, `usePacketAnimationEngine.ts`, `contracts.ts`, `geometry.ts`, `tokens.ts`, `fixtures.ts`, `spatial_viz_engine.test.ts`) and zero production `/network-map` modules have been modified or deleted prior to Owner approval. Execute Steps 1–4 below **only after** the Owner approves **Option B** in [`ARCHITECTURE_DECISION_RECORD.md`](ARCHITECTURE_DECISION_RECORD.md).

---

## 1. Migration Objectives & Invariants

1. **Preserve 100% of Category A Domain Logic:** Contract-honest `VizPacketEvent` validation, `60s` timestamp staleness guard, 3-key FIFO deduplication (`MAX = 2000`), lossless `VizTelemetryStats` (`totalAcceptedPackets` & `10s` `activeRxNodeKeys` preserved even when `animationsEnabled === false` or bursts exceed `24`), `< 180 ms` rapid-repeat stagger (`+90 ms`) & coalescing, `MAX = 24` phase-aware eviction, optical `CSS-px -> viewBox` scaling, 4-tier LOD, greedy AABB distance-pill collision avoidance, 4-gate calibrated `buildVizLinks`, `0.0 dB`-safe RF tokens, and deterministic `1..100`-node fixtures.
2. **Eliminate 100% of Category B Custom Animation Machinery (~917 LOC):** Retire the 60Hz React `setSnapshot()` rAF loop, manual phase/easing/highlight-envelope math (`evaluateSlot`, `step`), and per-frame Bezier/segment comet-tail slicing (`subdivideQuadraticBezier`, `buildQuadraticSubpathD`, `sampleStraightSegment`).
3. **Keep `node --test --experimental-strip-types` DOM-Free & `< 200 ms`:** `src/lib/spatial/viz/*.ts` MUST never import `gsap`, `@gsap/react`, React, or browser globals, and MUST retain explicit `.ts` relative import extensions.
4. **Zero Production `/network-map` Blast Radius:** Production `/network-map`, `SpatialRealtimeQueue`, all 18 REST clients, 124 `data-testid` hooks, and 25 Full-Stack CDP E2E tests remain untouched throughout Steps 1–4.

---

## 2. Four-Step Incremental Execution Plan

```mermaid
flowchart LR
    S1["Step 1: Pure Domain Core\nExtract packetOrchestrator.ts (~220 LOC)\nVerify headless node --test"] --> S2["Step 2: Slim Contracts & Geometry\nRemove 60Hz float DTOs & Bezier slicing\nRetire animationEngine.ts step/evaluateSlot"]
    S2 --> S3["Step 3: Shared GSAP Pool Layer\nPromote GsapPacketFlowLayer + useGsapPacketEngine\nRetire usePacketAnimationEngine.ts & spike/"]
    S3 --> S4["Step 4: Resume Wave 3 Concepts\nBuild Concept A, B, C Stages on unified\nPacketOrchestrator + GsapPacketFlowLayer"]
```

---

### Step 1: Extract Pure-TS Domain `PacketOrchestrator` (`~220 LOC`)

- **Target Files:**
  - `CREATE` `clients/web-dashboard/src/lib/spatial/viz/packetOrchestrator.ts`
  - `UPDATE` `clients/web-dashboard/src/lib/spatial/viz/contracts.ts` (add `VizPacketSlotDescriptor` and `slot?: VizPacketSlotDescriptor` on `VizIngestPacketResult`)
- **Exact Scope of Work:**
  1. Promote `InternalAnimationSlot` from [`animationEngine.ts#L102-L118`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L102-L118) to exported `VizPacketSlotDescriptor` in `contracts.ts` (`animationId`, `eventId`, `alertId`, `eventRef`, `gatewayId`, `nodeId`, `nodeKey`, `linkKey`, `direction`, `severity`, `startedAtMs`, `effectiveStartMs`, `launchDelayMs`, `travelDurationMs`, `totalDurationMs`, `expiresAtMs`).
  2. Port ONLY the Category A domain methods from `animationEngine.ts` into `PacketOrchestrator`:
     - Timing & policy constants (`SOURCE_RIPPLE_DURATION_MS = 450`, `SOURCE_TO_TRAVEL_LEAD_MS = 120`, `MIN/MAX_PACKET_TRAVEL_DURATION_MS = 750..1100`, `DESTINATION_PULSE_DURATION_MS = 480`, `CALM_DECAY_DURATION_MS = 300`, `DEFAULT_MAX_STALE_PACKET_AGE_MS = 60_000`, `RAPID_REPEAT_WINDOW_MS = 180`, `RAPID_REPEAT_STAGGER_STEP_MS = 90`).
     - `computeTravelDurationMs(linkLengthCssPx)` & `computeTotalAnimationDurationMs(travelDurationMs)`.
     - `ingestPacket(event, linkLengthCssPx)`: contract validation (`nodeId ∈ [1..254]`), `60s` `observedAtIso` staleness drop, 3-key FIFO `seenKeys` (`MAX = 2000`), lossless `VizTelemetryStats` & `rxExpiryByNodeKey` (`10s` TTL), `< 180 ms` rapid-repeat stagger/coalescing (returning `upgradedAnimationId` + upgraded `severity` when a 3rd+ burst upgrades an active slot!), and `MAX = 24` phase-aware `pickEvictionIndex(nowMs)` returning `{ acceptedTelemetry, spawnedAnimation, slot, evictedAnimationId, coalesced, dropReason }`.
     - Lifecycle methods: `releaseSlot(animationId, nowMs)`, `getActiveSlots(nowMs)`, `getActiveLinkKeys(nowMs)`, `getTelemetryStats(nowMs)`, `handleVisibilityResume(nowMs)` (returning `{ expiredAnimationIds, survivingSlots }`), `setAnimationsEnabled(enabled, nowMs)`, and `clearSlots(options)`.
  3. Confirm **zero** `evaluateSlot()`, **zero** `step()`, **zero** `Math.cos`/`Math.sin`, and **zero** DOM/GSAP imports exist in `packetOrchestrator.ts`.
- **Step 1 Gate:** `node --test --experimental-strip-types tests/*.test.ts` passes `100%`.

---

### Step 2: Slim `contracts.ts`, `geometry.ts` & Unit Tests; Retire `animationEngine.ts`

- **Target Files:**
  - `EDIT` `clients/web-dashboard/src/lib/spatial/viz/contracts.ts`
  - `EDIT` `clients/web-dashboard/src/lib/spatial/viz/geometry.ts`
  - `EDIT` `clients/web-dashboard/tests/spatial_viz_engine.test.ts`
  - `EDIT` `clients/web-dashboard/tests/spatial_viz_fixtures.test.ts`
  - `DELETE` `clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts` (`856` LOC — replaced by `~220` LOC `packetOrchestrator.ts`)
- **Exact Scope of Work:**
  1. **`contracts.ts` (`-73` LOC):**
     - Remove `VizPacketAnimationPhase`, `VizActivePacketAnimation` (11 float progress fields), `VizNodeHighlightEntry`, `VizGatewayHighlightEntry`, `VizActiveLinkHighlightEntry`, and `VizAnimationFrameSnapshot`.
     - Replace `VizConceptStageProps.animationSnapshot` with discrete, zero-60Hz props: `telemetryStats: VizTelemetryStats`, `activeLinkKeys?: ReadonlySet<string>` (updated only on slot spawn/release for P1 smart distance-pill reveal), and an imperative ref/bus handle to `GsapPacketFlowLayer`.
  2. **`geometry.ts` (`-120` LOC):**
     - Delete `StraightSubsegment`, `evaluateStraightPoint`, `sampleStraightSegment` (`L161–L169`, `L200–L229`).
     - Delete `evaluateQuadraticPoint`, `evaluateQuadraticTangentAngleDeg`, `QuadraticBezierSubdivision`, `subdivideQuadraticBezier`, `buildQuadraticSubpathD` (`L352–L432`).
     - Keep 100% of `computeCssToViewBoxScale`, `computeMarkerCounterScale`, `trimLineEndpoints`, `computeStraightTrajectory`, `hashDeterministicSeed`, `computeCurvedTrajectory`, `buildCircularArcPathD`, `resolveVizLodTier`, `selectVisibleDistanceLinkKeys`, and `buildVizLinks`.
  3. **Unit Tests (`spatial_viz_engine.test.ts` & `spatial_viz_fixtures.test.ts`):**
     - Point domain ingestion, 3-key dedup, staleness, 60-packet burst (`<= 24` slots, `60/60` telemetry), rapid-repeat stagger/coalescing, `animationsEnabled=false`, map-switch clear, and tab-hidden expiry tests to `PacketOrchestrator`.
     - Remove obsolete per-frame float assertions (`travelProgress === 0.5`, `trailStartProgress === 0.32`) and De Casteljau interval-slicing assertions.
- **Step 2 Gate:** `npm test` (`< 200 ms`), `npx tsc --noEmit`, and `npm run lint` pass with `0` errors.

---

### Step 3: Promote Shared 24-Slot GSAP Pool Layer & Retire `usePacketAnimationEngine.ts` + Temporary Spike Wrappers

- **Target Files:**
  - `CREATE` `clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx` (`~160` LOC)
  - `CREATE` `clients/web-dashboard/src/components/spatial/viz/useGsapPacketEngine.ts` (`~80` LOC)
  - `DELETE` `clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts` (`290` LOC)
  - `DELETE` `clients/web-dashboard/src/components/spatial/viz/spike/CustomEngineBeforeBenchStage.tsx` (after archiving benchmark evidence in `docs/network-visualization-redesign/evidence/`)
  - `DELETE` `clients/web-dashboard/src/components/spatial/viz/spike/GsapPacketSpikeStage.tsx` (promoted into shared `GsapPacketFlowLayer.tsx` + Wave 3 Workbench)
- **Exact Scope of Work (Incorporating 3 Production Polish Refinements from PoC Review):**
  1. **Pre-Allocated 24-Slot SVG Pool (`GsapPacketFlowLayer.tsx`):**
     - Renders `<svg viewBox="0 0 ${imageWidthPx} ${imageHeightPx}">` containing 24 pre-mounted `<g data-packet-slot="0..23" visibility="hidden">` subtrees (`active-link`, `comet-trail`, `src-outer`, `src-inner`, `dest-outer`, `dest-inner`, and directional `particle` head).
     - Supports concept visual variants cleanly via a lightweight `flowStyle: "minimal-straight" | "curved-stream" | "rf-radar-sector"` prop so Concepts A, B, and C share **one** battle-tested GSAP execution engine instead of duplicating GSAP code across 3 stages!
     - Respects `launchDelayMs` (`(slot.effectiveStartMs - nowMs) / 1000` via `gsap.timeline({ delay })`) so rapid-repeat `+90 ms` staggered packets separate cleanly on the link, and supports `direction: "uplink" | "downlink"` (`start: 0 -> end: 1` vs `start: 1 -> end: 0`).
  2. **PoC Refinement 1 — Exact Timeline Re-Anchoring Bookkeeping on Live Drag:**
     - Keep `GsapPacketSpikeStage`'s verified `reanchorSlotsForNodes` (`motionStartProgress` monotonic progress calculation + `nextMotion.progress(0)` synchronous DOM flush), and ensure re-anchored `nextMotion` / `nextTrail` tweens replace `runtime.motionTween` / `runtime.trailTween` inside the scoped `useGSAP` `contextSafe` closure so `ctx.revert()` and `releaseSlot` guarantee `0` orphaned tweens under rapid continuous dragging.
  3. **PoC Refinement 2 — Surgical Wall-Clock Tab-Visibility Sync:**
     - On `document.visibilitychange` -> `"visible"`, call `const { expiredAnimationIds, survivingSlots } = orchestrator.handleVisibilityResume(Date.now())`: immediately `releaseSlot` all expired slots, and seek any packet that was hidden only briefly (`< 1.8s`, still in-flight) to `tl.time((nowMs - slot.effectiveStartMs) / 1000)` rather than killing fresh sub-second flights unnecessarily.
  4. **PoC Refinement 3 — Zero `step()` Calls on Ingest:**
     - `useGsapPacketEngine` reads `res.slot.travelDurationMs` and `orchestrator.getTelemetryStats()` directly from `PacketOrchestrator`, eliminating the temporary `engine.step()` bridge call used in the read-only PoC (`GsapPacketSpikeStage.tsx#L296`, `#L863`).
- **Step 3 Gate:** `npm test`, `npm run lint`, `npx tsc --noEmit`, and `npm run build` pass with `0` errors; Chrome CDP verifies `0` React Stage re-renders during a 30-packet burst and `0` active GSAP tweens after unmount.

---

### Step 4: Resume Wave 3 Concept Implementations (`Concept A`, `Concept B`, `Concept C`) in Isolated Preview Workbench

- **Target Files:**
  - `CREATE` `clients/web-dashboard/src/components/spatial/viz/ConceptAStage.tsx` (*Minimal Signal Flow* — straight trimmed links + `GsapPacketFlowLayer` `flowStyle="minimal-straight"`)
  - `CREATE` `clients/web-dashboard/src/components/spatial/viz/ConceptBStage.tsx` (*Curved Data Stream* — deterministic FNV-1a quadratic Bezier arcs + `GsapPacketFlowLayer` `flowStyle="curved-stream"`)
  - `CREATE` `clients/web-dashboard/src/components/spatial/viz/ConceptCStage.tsx` (*RF Radar Network* — 270° segmented RF quality rings + 80° directional sector emission + `GsapPacketFlowLayer` `flowStyle="rf-radar-sector"`)
  - `UPDATE` `clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx` (Concept A / B / C hot-swappable switcher, `1 | 10 | 25 | 50 | 100` node density selector, Light/Dark & Backdrop filter toggles, Single / Multi / 30-Burst / Auto-Demo controls, Reduced-Motion & Animations-Enabled toggles, and live Telemetry/FPS HUD).
- **Step 4 Gate:** All 3 concepts hot-swap cleanly over identical `fixtures.ts` topologies with `0` React re-renders per animation frame, `0` console/page errors, `0` API writes, `0` WSS connections, and full visual/performance evidence ready for Human Design Selection.

---

## 3. Effort, Complexity & Line-of-Code Impact Summary

| Module | Current LOC | Target LOC (Post-Step 3) | Net Delta | Notes |
|---|---:|---:|---:|---|
| `src/lib/spatial/viz/animationEngine.ts` -> `packetOrchestrator.ts` | `856` | `~220` | **`-636`** | Pure domain validation, 3-key dedup, lossless telemetry, `MAX=24` eviction; `0` frame math |
| `src/components/spatial/viz/usePacketAnimationEngine.ts` -> `useGsapPacketEngine.ts` + `GsapPacketFlowLayer.tsx` | `290` | `~240` | **`-50`** | Replaces 60Hz `setSnapshot` rAF hook with 24-slot `0`-render GSAP SVG pool |
| `src/lib/spatial/viz/geometry.ts` | `741` | `~621` | **`-120`** | Retires De Casteljau slicing & point sampling; keeps optical scale, LOD, AABB, 4-gate links |
| `src/lib/spatial/viz/contracts.ts` | `353` | `~280` | **`-73`** | Retires 60Hz float snapshot DTOs; promotes `VizPacketSlotDescriptor` |
| `src/lib/spatial/viz/tokens.ts` | `632` | `632` | `0` | 100% retained |
| `src/lib/spatial/viz/fixtures.ts` | `757` | `757` | `0` | 100% retained |
| `tests/spatial_viz_engine.test.ts` + `spatial_viz_fixtures.test.ts` | `846` | `~735` | **`-111`** | Retires obsolete float-frame & Bezier-slicing assertions; keeps 100% of domain tests |
| **Shared Visualization Core Total** | **`4,475`** | **`~3,485`** | **`-990` LOC (`-22.1%` overall / `-72%` animation engine code)** | **Eliminates 100% of in-flight React re-renders (`113 -> 0`) and `72.6%` of burst heap churn** |

---

## 4. Instant Rollback Procedures

### 4.1 Pre-Approval Rollback (If Owner Rejects GSAP at Decision Gate)
Because all 8 Wave 2 files were preserved 100% untouched during the PoC, reverting the GSAP PoC requires only removing the spike directory, preview page, narrow `AuthGuard` dev-route exemption, and npm packages inside `.worktrees/wt-542-viz-redesign`:

```bash
WT=/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign
git -C "$WT" checkout -- clients/web-dashboard/package.json clients/web-dashboard/package-lock.json clients/web-dashboard/src/components/auth/AuthGuard.tsx
rm -rf "$WT/clients/web-dashboard/src/components/spatial/viz/spike" \
       "$WT/clients/web-dashboard/src/app/dev/network-visualization-preview"
npm --prefix "$WT/clients/web-dashboard" install
npm --prefix "$WT/clients/web-dashboard" test
```

### 4.2 Per-Step Rollback During Approved Migration
Commit each migration step (`Step 1` .. `Step 4`) as an atomic commit on branch `feat/542-network-viz-redesign` inside `.worktrees/wt-542-viz-redesign` only after `npm test && npm run lint && npx tsc --noEmit` exit `0`. Any step that fails a verification gate rolls back cleanly via `git -C "$WT" checkout -- <step-files>` without affecting prior verified commits or production `/network-map`.
