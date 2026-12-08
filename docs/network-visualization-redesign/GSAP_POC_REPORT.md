# GSAP Technical Spike & PoC Engineering Report (Hybrid Option B)

**Author Role:** `AG-01` / Neon High Technical Spike Engineer (`repo-analyst`)  
**Worktree / Branch:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign` (`experiment/542-network-viz-redesign`)  
**Base Commit SHA:** `b56a2a216024a8a471981284e3588fe163173983`  
**Status:** `VERIFIED_POC — READY_FOR_ARCHITECTURE_DECISION` (Zero existing Wave 2 or production `/network-map` files modified or deleted)  
**Primary Evidence Artifact:** `docs/network-visualization-redesign/evidence/performance/before_vs_gsap_spike.json`

---

## 1. Executive Summary

To evaluate replacing our custom `requestAnimationFrame` + 60Hz React state animation scheduler (`usePacketAnimationEngine.ts` + per-frame interpolation/subdivision in `animationEngine.ts` / `geometry.ts`) with a battle-tested dedicated animation library, we built and empirically verified an isolated **Hybrid Option B Proof of Concept**:

- **Category A (Domain Event Orchestration — Custom Pure TS):** Reuses the existing `PacketAnimationEngine` (read-only) strictly as a **Domain Event Orchestrator** for contract-honest `ALERT_TRIGGERED` validation, 60s staleness guard, 3-key FIFO deduplication (`eventId`, `alertId`, `gatewayId:nodeId:eventRef`), rapid-repeat coalescing, `MAX_ACTIVE_ANIMATIONS = 24` visual slot capping, and **100% lossless telemetry accounting** (`totalAcceptedPackets`, `totalDuplicateDrops`, `activeRxNodeKeys` 10s window — even when animations are disabled or slots overflow).
- **Category B (Animation Execution — GSAP 3.15.1 + `MotionPathPlugin` + `@gsap/react` 2.1.2):** Drives a pre-allocated **24-slot SVG DOM pool** directly via `gsap.ticker`, `gsap.timeline()`, `MotionPathPlugin`, `useGSAP()` context scoping, and `gsap.matchMedia()` — eliminating **100% of per-frame React re-renders** (`113 → 0` renders across a 2.5s 30-packet burst on a 50-node calibrated floorplan) and reducing burst JS Heap churn by **72.6%** (`+2.23 MB → +0.61 MB`) with **0 leaked GSAP tweens** across unmount, map switching, and tab visibility transitions.

All 4 mandatory PoC scenarios (**Scenario A, B, C, D**) and all quality gates (`npm run lint`, `npx tsc --noEmit`, `npm test` `119/119`, `npm run build` Turbopack) **PASSED** with `0` browser page errors and `0` console errors.

---

## 2. PoC Architecture & Isolation Boundaries

### 2.1 Component Topology

```text
/dev/network-visualization-preview  (src/app/dev/network-visualization-preview/page.tsx)
 ├── AuthGuard.tsx                  Narrow exact-path exemption ONLY for
 │                                  pathname === "/dev/network-visualization-preview"
 │                                  (RealtimeProvider stays disconnected when unauthenticated;
 │                                   all production routes remain 100% auth-guarded)
 ├── Deterministic Topology State   buildDeterministicTopology(1|10|25|50|100, light|dark)
 │                                  from untouched src/lib/spatial/viz/fixtures.ts
 ├── Engine Toggle: "GSAP PoC (Option B)"
 │    └── GsapPacketSpikeStage.tsx  (React.memo + forwardRef)
 │         ├── Domain Orchestrator  PacketAnimationEngine (read-only reuse for validation,
 │         │                        3-key dedup, MAX=24 slot eviction, lossless telemetry)
 │         ├── SpatialViewport      Existing untouched affine pan/zoom stage [0.5x..8.0x]
 │         ├── Layer 01 / 03 / 04   BaseMapLayer + Zones + Dual-Stroke Straight/Curved SVG Links
 │         ├── Layer 05             Draggable Node Markers + Gateway Markers (counter-scaled)
 │         └── Layer 06 (GSAP Pool) 24 pre-allocated SVG <g> slots mutated directly by
 │                                  gsap.timeline() + MotionPathPlugin (0 React re-renders/frame)
 └── Engine Toggle: "Custom Engine (BEFORE)"
      └── CustomEngineBeforeBenchStage.tsx (React.memo + forwardRef)
           ├── usePacketAnimationEngine.ts (untouched 60Hz rAF -> setSnapshot hook)
           └── Identical SpatialViewport + L01/L03/L04/L05 + De Casteljau L06 rendering
```

### 2.2 Security & Non-Regression Isolation

- **Zero Production `/network-map` Mutations:** `src/app/network-map/page.tsx` and all 17 existing components in `src/components/spatial/*.tsx` remain **100% untouched**.
- **Narrow `AuthGuard` Exemption (`src/components/auth/AuthGuard.tsx:18-33`):** Allows unauthenticated read-only preview access strictly for `pathname === "/dev/network-visualization-preview"`. Because `RealtimeProvider` passes `autoConnect: isAuthenticated` (`RealtimeContext.tsx:30`), unauthenticated preview visits issue **zero** REST API calls and **zero** WebSocket connections. Every other application route (`/`, `/monitoring`, `/network-map`, `/gateways`, `/nodes`, `/users`, `/test`, `/settings`) retains full JWT redirect protection.
- **Zero Mutating Backend Calls:** The preview workbench operates exclusively on deterministic in-memory fixtures (`fixtures.ts`).

---

## 3. Detailed Verification Walkthrough (Scenarios A–D)

All assertions below were executed programmatically against the production Next.js 16.4.5 Turbopack build (`PORT=3105`) using headless **Chrome 155.0.8059.84** at `1440×900@1x` via `docs/network-visualization-redesign/evidence/performance/spike_benchmark.mjs`, producing `before_vs_gsap_spike.json`.

### 3.1 Scenario A — Single Packet Choreography (Curved & Straight SVG `<path>`)

- **Trigger:** `[data-testid="poc-trigger-single"]` + live toggle `[data-testid="poc-toggle-curve"]`.
- **GSAP 4-Phase Timeline (`GsapPacketSpikeStage.tsx`):**
  1. **Phase 1 — Source Ripple (`0.00s → 0.42s`):** Concentric outer/inner `<circle>` rings expand at source Node `(sx, sy)` (`ease: "power2.out"`).
  2. **Phase 2 — Active Link + Particle + Comet Trail (`0.10s → 0.10s + travelSec`):**
     - Link highlight `<path>` fades in smoothly (`opacity: 0 → 0.56`).
     - Directional chevron/core particle `<g>` traverses the exact SVG `<path>` via `MotionPathPlugin` (`path: activeLink, align: activeLink, alignOrigin: [0.5, 0.5], autoRotate: true`).
     - Synchronized comet trail `<path>` animates `stroke-dashoffset` from `+trailLen` to `-arcLength` using pre-computed pure-math `arcLength` (zero `getTotalLength()` layout flushes!).
  3. **Phase 3 — Gateway RX Arrival Pulse (`"arrival"` label, `0.48s`):** Concentric arrival rings expand around the receiving Gateway `(dx, dy)` immediately upon packet arrival.
  4. **Phase 4 — Calm Link Decay (`"arrival+=0.14"`, `0.30s`):** Active link fades smoothly to `0`, and `onComplete` returns the pool slot to `visibility="hidden"` with **0 React re-renders**.
- **Verified Evidence (`before_vs_gsap_spike.json:44-48`):**
  - `totalAcceptedPackets === 1`, `activeVisualSlots === 1`.
  - Curved path verified: `M 262.49 191.83 Q 280.52 232.96 318.18 257.42`.
  - Live toggle mid-flight switched cleanly to straight path: `M 262.49 191.83 L 318.18 257.42`, with `MotionPathPlugin` tracking both identically.
  - **Result:** **PASS**.

### 3.2 Scenario B — Concurrent Multi-Node Packets, 30-Packet Burst (Cap 24) & 3-Key Dedup

- **Triggers:** `[data-testid="poc-trigger-multi"]` (8 concurrent packets across all 3 Gateways), `[data-testid="poc-trigger-burst"]` (30-packet burst), and `[data-testid="poc-trigger-duplicate"]`.
- **Verified Evidence (`before_vs_gsap_spike.json:25-42,49-53`):**
  - **Multi-node (8):** `totalAcceptedPackets === 8`, `activeVisualSlots === 8`, zero timeline collisions across simultaneous siblings.
  - **30-Packet Burst:** Visual slots strictly capped at **`peakActiveSlots === 24`** (6 evicted cleanly via `releaseSlot()` killing evicted GSAP timelines immediately), while lossless telemetry recorded **`acceptedPackets === 30 / 30`**.
  - **React Render Count During 2.5s Burst Flight:** `reactRendersBeforeBurst: 1`, `reactRendersAt160ms: 1`, `reactRendersAfterBurst: 1` → **`reactRenderDeltaDuringBurst === 0`**, **`reactRenderDeltaDuringFlight === 0`**.
  - **Duplicate Packet Replay:** Replaying exact last `eventId`/`alertId`/`eventRef` kept `totalAcceptedPackets === 8`, incremented **`totalDuplicateDrops === 1`**, and spawned `0` duplicate animations.
  - **Result:** **PASS**.

### 3.3 Scenario C — Dynamic Geometry (Mid-Flight Node Drag + `[0.5x..8.0x]` Zoom/Pan)

- **Mechanics Tested:**
  - Triggered an active curved packet on `GW-01:1`, waited `220ms` into flight, dragged `[data-testid="spike-node-GW-01-1"]` by `(+120px, +70px)` across 6 live pointermove steps while the particle was mid-flight, then zoomed in twice via `[data-testid="viewport-zoom-in"]` (`156%`) and reset via `[data-testid="viewport-fit"]`.
- **Mid-Flight GSAP `MotionPathPlugin` Re-Anchoring (`reanchorSlotsForNodes`):**
  - Because `MotionPathPlugin` caches `<path>` LUT geometry at tween creation, dragging a node updates `activeLink` & `trail` `d="..."` synchronously, computes monotonic **global path progress** (`globalProg = motionStartProgress + (1 - motionStartProgress) * localProgress`), kills only the stale `motionTween`/`trailTween`, updates `motionStartProgress = globalProg`, and binds a fresh `MotionPathPlugin` tween with `start: globalProg, end: 1` over `remDur = travelDurationSec * (1 - globalProg)` (calling `nextMotion.progress(0)` synchronously so the particle tracks the moved curve on the exact same frame).
- **Verified Evidence (`before_vs_gsap_spike.json:54-62`):**
  - `preDragPath`: `M 262.49 191.83 Q 280.52 232.96 318.18 257.42`
  - `postDragPath`: `M 439.74 296.32 Q 403.41 278.24 363.13 283.09`
  - `preDragProgress: 0.265` → **`postDragProgress: 0.621`** (strictly monotonic forward progression; zero backwards reset or jump to origin).
  - Zoom (`156%`) & Fit-to-View operated purely via `SpatialViewport`'s outer CSS `translate3d(panX, panY, 0) scale(scale)` transform while GSAP animated strictly in SVG `viewBox="0 0 1600 960"` coordinates (**0.0px coordinate drift**).
  - **Result:** **PASS**.

### 3.4 Scenario D — Lifecycle Cleanup & Lossless Telemetry Integrity

- **Verified Evidence (`before_vs_gsap_spike.json:63-74`):**
  1. **Animations Disabled (`poc-toggle-animations` → OFF):** Triggered 8 packets → **`animOffAccepted: 8`**, `animOffActiveSlots: 0`, `animOffTweens: 0`. Telemetry ledger remained **100% lossless** with zero visual overhead.
  2. **Reduced Motion (`poc-toggle-reduced-motion` → ON + `gsap.matchMedia()`):** Triggered single packet → accepted telemetry incremented (`8 → 9`), rendered static high-contrast SVG endpoint/link highlight with **`reducedMotionTweens: 0`**.
  3. **Map Switch (`light-map → dark-map`):** Active `preMapSwitchTweens: 96` dropped immediately to **`postMapSwitchTweens: 0`**.
  4. **Tab Visibility Resume (`visibilitychange` + `poc-simulate-tab-resume`):** Active timelines purged immediately to **`postTabResumeTweens: 0`**, preventing GSAP `lagSmoothing` burst replay storms when returning to a backgrounded tab.
  5. **Component Unmount Mid-30-Burst (`poc-toggle-mount`):** Active **`preUnmountTweens: 288`** (24 concurrent multi-tween timelines) dropped immediately to **`postUnmountTweens: 0`** via `useGSAP` context revert + defensive slot cleanup (**0 leaked tweens**).
  - **Result:** **PASS**.

---

## 4. Real Engineering Discoveries Caught & Resolved During Spike

Running real Chrome CDP tests surfaced three critical implementation insights that directly harden the eventual production migration:

1. **Multi-Step Mid-Drag Progress Bug (Caught by Scenario C):** On the first benchmark run, re-anchoring `MotionPathPlugin` during a 6-step drag read `motionTween.progress()` directly on each pointermove. Because a re-anchored tween (`start: 0.288, end: 1`) resets its *local* progress to `0.0`, reading local progress on step 2 pulled the particle backwards (`0.288 → 0.224`). Tracking `motionStartProgress` and computing `globalProg = motionStartProgress + (1 - motionStartProgress) * localProg` completely fixed this (`0.265 → 0.621` strictly monotonic).
2. **SVG Layout Thrashing on 24-Packet Burst Spawn (Caught by Frame Timing):** Calling `dom.activeLink.getTotalLength()` inside the 24-slot burst loop after mutating `d`/`stroke` attributes forced 24 synchronous SVG layout recalculations, causing an initial `maxMs: 100.1ms` launch spike. Replacing `getTotalLength()` with the pure-math `arcLength` already computed by `computeStraightTrajectory` / `computeCurvedTrajectory` (`< 0.05%` error) slashed `maxMs` by **3x** (`100.1ms → 33.3ms`) and brought burst FPS from `53.25` to **`59.6 FPS`**.
3. **Parent-to-Child Render Isolation (`React.memo`):** Wrapping the canvas stage in `React.memo(forwardRef(...))` prevented parent telemetry HUD counter updates from triggering spurious child SVG re-renders, achieving a true **`0` React render delta** across the entire 2.5s burst.

---

## 5. Dependency, Bundle Size, License & Safe Rollback Analysis

### 5.1 Exact Verified Package & Bundle Cost

Installed strictly inside the isolated worktree `$WT/clients/web-dashboard` (`added 2 packages`, **0 transitive npm dependencies**):

| Package | Exact Version | Transitive Deps | Artifact Inspected | Raw Size | Gzipped (level 9) |
|---|---:|---:|---|---:|---:|
| `gsap` | `3.15.1` | `0` | `dist/gsap.min.js` | `71.64 KB` (`73,357 B`) | **`27.84 KB`** (`28,511 B`) |
| `gsap` (`MotionPathPlugin`) | `3.15.1` | `0` | `dist/MotionPathPlugin.min.js` | `21.49 KB` (`22,002 B`) | **`9.55 KB`** (`9,776 B`) |
| `@gsap/react` | `2.1.2` | `0` | `dist/index.js` | `2.57 KB` (`2,631 B`) | **`1.03 KB`** (`1,053 B`) |
| **Combined Total (UMD upper bound)** | — | **`0`** | All 3 artifacts | **`95.70 KB`** | **`38.42 KB`** |

> **Tree-Shaking & Route Splitting:** Because `gsap` and `MotionPathPlugin` are imported exclusively by the spatial visualization route chunk, non-map routes (`/`, `/monitoring`, `/gateways`, `/nodes`, `/login`, `/settings`, `/users`, `/test`) incur **`0 KB`** bundle impact.

### 5.2 License Note

- `gsap@3.15.1` (including `MotionPathPlugin`) is distributed under Webflow's **Standard "No Charge" GSAP License** (`https://gsap.com/standard-license`, updated April 30, 2025): free (`$0`) for internal, open-source, and commercial SaaS/enterprise deployments. Its sole notable restriction is non-compete usage in products competing directly with Webflow's visual website/animation builder tools (irrelevant to an industrial LoRa IIoT monitoring dashboard). Note that it is a custom source-available commercial-friendly license rather than OSI MIT.
- `@gsap/react@2.1.2` is MIT-licensed.

### 5.3 Safe Instant Rollback Procedure

If the human decision gate rejects GSAP in favor of Option C, rolling back this PoC is a 100% clean, non-destructive 3-step operation:
```bash
WT="/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign"
npm --prefix "$WT/clients/web-dashboard" uninstall gsap @gsap/react
rm -rf "$WT/clients/web-dashboard/src/components/spatial/viz/spike" \
       "$WT/clients/web-dashboard/src/app/dev/network-visualization-preview"
git -C "$WT" checkout -- clients/web-dashboard/src/components/auth/AuthGuard.tsx
```

---

## 6. Modified & Untracked File Inventory (Preservation Proof)

### 6.1 Files Created / Modified by GSAP PoC

| File | Action | LOC | Purpose |
|---|---|---:|---|
| `clients/web-dashboard/package.json` | Modified | `+2` | Added `"gsap": "3.15.1"`, `"@gsap/react": "2.1.2"` |
| `clients/web-dashboard/package-lock.json` | Modified | lockfile | Exact lockfile entries (`0` transitive deps) |
| `clients/web-dashboard/src/components/auth/AuthGuard.tsx` | Modified | `+8 / -2` | Exact-path read-only preview route exemption |
| `clients/web-dashboard/src/components/spatial/viz/spike/GsapPacketSpikeStage.tsx` | Created | `1,396` | Hybrid Option B PoC stage (Domain Orchestrator + 24-slot GSAP pool) |
| `clients/web-dashboard/src/components/spatial/viz/spike/CustomEngineBeforeBenchStage.tsx` | Created | `603` | Apples-to-apples BEFORE benchmark stage using untouched custom hook |
| `clients/web-dashboard/src/app/dev/network-visualization-preview/page.tsx` | Created | `554` | Isolated PoC & Before/After Benchmark workbench |
| `docs/network-visualization-redesign/evidence/performance/spike_benchmark.mjs` | Created | `408` | Headless Chrome CDP Scenario A–D & perf harness |
| `docs/network-visualization-redesign/evidence/performance/before_vs_gsap_spike.json` | Created | `93` | Verified JSON benchmark & scenario receipt |

### 6.2 Existing Files Verified 100% Untouched

- **Wave 2 Core & Tests (Untouched):** `src/lib/spatial/viz/animationEngine.ts` (856L), `src/components/spatial/viz/usePacketAnimationEngine.ts` (290L), `src/lib/spatial/viz/contracts.ts` (353L), `src/lib/spatial/viz/geometry.ts` (741L), `src/lib/spatial/viz/tokens.ts` (632L), `src/lib/spatial/viz/fixtures.ts` (757L), `tests/spatial_viz_engine.test.ts` (708L), `tests/spatial_viz_fixtures.test.ts` (138L).
- **Production Spatial Map & Backend (Untouched):** `src/app/network-map/page.tsx`, all `src/components/spatial/*.tsx`, all `src/lib/spatial/*.ts`, all `backend-go/**`, and root `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP` (`main`).

### 6.3 Verification Gate Summary

| Gate | Command | Result |
|---|---|---|
| ESLint 10 (`no-explicit-any: error`) | `npm run lint` | **PASS** (exit 0, 0 errors, 0 warnings) |
| TypeScript 5.7 strict | `npx tsc --noEmit` | **PASS** (exit 0) |
| Node native unit tests | `npm test` | **PASS** (`119/119` across 36 suites, 0 failures) |
| Next.js 16.4.5 production build | `npm run build` (Turbopack) | **PASS** (13 routes compiled & prerendered) |
| Headless Chrome 155 CDP Spike Suite | `node spike_benchmark.mjs` | **PASS** (Scenarios A/B/C/D all `true`, 0 page/console errors) |
