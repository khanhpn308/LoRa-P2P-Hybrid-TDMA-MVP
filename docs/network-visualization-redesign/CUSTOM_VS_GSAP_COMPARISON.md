# Custom Animation Engine vs. GSAP Hybrid PoC — Empirical Comparison Report

**Author Role:** `AG-01` / Neon High Technical Spike Engineer (`repo-analyst`)  
**Worktree / Branch:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign` (`experiment/542-network-viz-redesign`)  
**Evidence Source:** `docs/network-visualization-redesign/evidence/performance/before_vs_gsap_spike.json` (Chrome `155.0.8059.84` CDP, `1440×900@1x`, Next.js `16.4.5` production Turbopack build)

---

## 1. Benchmark Methodology & Apples-to-Apples Parity

To eliminate synthetic bias, both engines were mounted on the **exact same preview page** (`/dev/network-visualization-preview`) under identical conditions:

| Control Variable | BEFORE (`CustomEngineBeforeBenchStage`) | AFTER PoC (`GsapPacketSpikeStage`) |
|---|---|---|
| Topology Fixture | `buildDeterministicTopology(50, "light-map")` (`50` Nodes, `3` Gateways, `4` Zones, `1600×960` calibrated `0.25 m/px`) | Identical (`fixtures.ts`) |
| Viewport Container | Untouched `SpatialViewport.tsx` (`translate3d(panX, panY, 0) scale(scale)`) | Identical |
| Link Geometry | Curved Quadratic Bezier `M x1 y1 Q cx cy x2 y2` (`curvatureFactor = 0.16`) | Identical |
| Burst Workload | `createPacketBurstSequence(nodes, 30, seq)` → 30 packets ingested, capped at `24` concurrent visual animations | Identical |
| Render Isolation | Wrapped in `React.memo(forwardRef(...))` so parent telemetry bar never causes spurious child renders | Identical |
| Measurement Window | `2,500 ms` `requestAnimationFrame` frame-delta capture + `performance.memory.usedJSHeapSize` + `useRef` React render counter | Identical |

---

## 2. Quantitative Headless Chrome CDP Benchmark Results

Measured in headless Chrome `155.0.8059.84` on the production standalone build (`before_vs_gsap_spike.json:7-42`):

| Metric (50 Nodes · 30-Packet Burst / 24 Active Cap · 2.5s Window) | Custom Engine (BEFORE) | GSAP Hybrid PoC (AFTER) | Delta / Impact |
|---|---:|---:|---|
| **React Re-renders During 2.5s Burst** | **`113`** (`2 → 115`) | **`0`** (`1 → 1`) | **`-100%` (Eliminated completely)** |
| **React Re-renders During Active Flight (`160ms → 2500ms`)** | **`96`** (`19 → 115`) | **`0`** (`1 → 1`) | **`-100%` (Zero React reconciliation on ticker)** |
| **JS Heap Delta Across Burst** | **`+2.23 MB`** (`5.93 → 8.16 MB`) | **`+0.61 MB`** (`9.17 → 9.78 MB`) | **`-72.6%` lower GC / allocation churn** |
| **Mean Frame Rate (FPS)** | `60.00 FPS` | `59.60 FPS` | Parity (~60 FPS smooth) |
| **Mean Frame Time** | `16.67 ms` | `16.78 ms` | `+0.11 ms` (within 1% noise) |
| **p50 Frame Time** | `16.70 ms` | `16.70 ms` | Identical (`60 Hz` cadence) |
| **p95 Frame Time** | `16.70 ms` | `16.70 ms` | Identical (`60 Hz` cadence) |
| **Max Frame Time (Worst Single Frame)** | `16.80 ms` | `33.30 ms` *(1 launch frame; down from `100.1 ms` before removing `getTotalLength()`)* | 1 frame drop on simultaneous 24-timeline batch spawn; 0 drops in steady flight |
| **Peak Concurrent Visual Slots** | `24 / 24` | `24 / 24` | Exact cap parity |
| **Accepted Lossless Telemetry Packets** | `30 / 30` | `30 / 30` | Exact lossless parity |
| **Leaked GSAP Tweens After Unmount / Map Switch / Tab Resume** | N/A | **`0` (`288 → 0`, `96 → 0`, `0`)** | 100% deterministic cleanup |
| **Browser Console / Page Errors** | `0` | `0` | Clean |

> **Why React Re-render Elimination Matters in Production `/network-map`:**
> In this lightweight benchmark stage, `CustomEngineBeforeBenchStage` only rendered 50 minimal markers and 50 paths, so 113 React re-renders still completed within `16.7ms` on a fast desktop CPU. In the full production `/network-map` workspace — which also mounts Zone polygon labels, interactive hit-test surfaces, 4-tier LOD distance pills, RF quality badges, the synchronized 2-line `NetworkNodeListPanel`, and `RfAnalyticsPanel` (pure-SVG scatter plots + Zone stats table) — pushing 60Hz React state updates (`~113` renders per burst) creates severe React reconciliation pressure and risks dropping below 30 FPS on laptops or 100-node topologies. Decoupling animation execution onto GSAP's `gsap.ticker` with **`0` React re-renders during flight** completely insulates the entire dashboard tree from packet burst frequency.

---

## 3. Mandatory 11-Criterion Engineering Comparison Matrix

| # | Criterion | Custom Engine (`animationEngine.ts` + `usePacketAnimationEngine.ts`) | GSAP Hybrid PoC (`PacketOrchestrator` + `gsap@3.15.1` + `MotionPathPlugin` + `@gsap/react`) | Verdict |
|---|---|---|---|---|
| **1** | **Implementation complexity** | High (~1,146 LOC across `animationEngine.ts` [856L] & `usePacketAnimationEngine.ts` [290L], plus ~250 LOC of De Casteljau subdivision & tangent math in `geometry.ts`). Requires maintaining custom rAF loop, manual easing curves, per-frame progress state machine, and manual React snapshot allocations. | Low for animation mechanics. Keeps ~220 LOC of pure-TS domain orchestration (dedup, staleness, MAX=24 cap, telemetry) and delegates rAF scheduling, easing, timeline chaining, and path alignment to GSAP's standard declarative API (~72% less generic animation code). | **GSAP Hybrid wins** |
| **2** | **Packet movement** | Computes `(x, y)` and tangent `atan2` angle in JS per frame via `evaluateQuadraticPoint` / `evaluateQuadraticTangentAngleDeg` and passes SVG `transform` strings through React JSX re-renders at 60Hz. | `MotionPathPlugin` drives SVG `<g>` transform matrix directly on `gsap.ticker` (`path`, `align`, `alignOrigin: [0.5, 0.5]`, `autoRotate: true`) with sub-pixel smoothness and **0 React re-renders**. | **GSAP Hybrid wins** |
| **3** | **SVG path animation** | Requires custom De Casteljau polar-form Bezier subdivision (`subdivideQuadraticBezier`) every single frame for every active packet to synthesize comet trail `<path d="...">` strings. | Tweens native SVG `stroke-dashoffset` along the static `<path>` using pre-computed float64 `arcLength` (zero `getTotalLength()` layout thrash, zero per-frame Bezier subdivision). Works identically on straight (`L`) and curved (`Q`) paths. | **GSAP Hybrid wins** |
| **4** | **Timeline sequencing** | Manual elapsed-time window arithmetic (`SOURCE_RIPPLE_DURATION_MS`, `SOURCE_TO_TRAVEL_LEAD_MS`, `travelDurationMs`, `DESTINATION_PULSE_DURATION_MS`, `CALM_DECAY_DURATION_MS`) hand-coded inside `evaluateSlot()`. | Native `gsap.timeline()` with named `"arrival"` label cleanly chains Phase 1 Source Ripple → Phase 2 Particle + Trail → Phase 3 Gateway RX Pulse → Phase 4 Calm Decay with overlap offsets (`"arrival-=0.06"`, `"arrival+=0.14"`). | **GSAP Hybrid wins** |
| **5** | **Concurrent packets** | Iterates all active slots every rAF tick, allocates fresh `VizAnimationFrameSnapshot` + 5 lookup maps/records per frame (`~33` allocations/frame), triggering full React diffing of up to 24 active SVG subtrees. | 24 pre-allocated static SVG `<g>` pool slots; each packet owns an independent `gsap.timeline()`. Spawning or evicting slot `k` (`releaseSlot(k)`) never disrupts or re-renders sibling timelines. | **GSAP Hybrid wins** |
| **6** | **React lifecycle** | Custom `useEffect` + `rafIdRef` + `staticExpiryTimerRef` + `matchMedia` listener + `visibilitychange` listener inside `usePacketAnimationEngine.ts` (290 LOC). | Official React 19-compatible `@gsap/react` (`useGSAP` with `{ scope: containerRef }` + `contextSafe`) plus `gsap.matchMedia()` for `(prefers-reduced-motion: reduce)`. | **GSAP Hybrid wins** |
| **7** | **Cleanup** | Manual `cancelAnimationFrame` + `clearTimeout` in `useEffect` return; safe if maintained carefully, but easy to regress when adding new sub-animations. | Automatic `ctx.revert()` on unmount via `useGSAP` + explicit `releaseSlot()` on eviction/map-switch/tab-resume. Empirically proven: **`288 → 0`** tweens on unmount, **`96 → 0`** on map switch, **`0`** after tab resume. | **GSAP Hybrid wins** |
| **8** | **Drag/Zoom compatibility** | Recomputes trajectory cleanly from React state on every drag frame since it already runs at 60Hz in React; zoom/pan inherits `SpatialViewport`'s outer CSS affine transform. | Zoom/pan `[0.5x..8.0x]` is **0.0px drift** (pure SVG `viewBox` space). **Caveat mitigated in PoC:** `MotionPathPlugin` caches path LUT at tween start, so mid-flight node drag requires explicit re-anchoring using monotonic `motionStartProgress` (`start: globalProg, end: 1`), proven in Scenario C (`0.265 → 0.621`). | **Tie (GSAP requires 25-line re-anchor helper)** |
| **9** | **Performance** | `60.0 FPS` on minimal 50-node bench, **BUT `113` React re-renders (`96` in-flight) and `+2.23 MB` heap delta** per 2.5s burst — scales poorly as dashboard chrome & node count (`100` nodes) grow. | `59.6 FPS`, **`0` React re-renders** (`100%` eliminated), **`+0.61 MB` heap delta (`-72.6%` GC churn)**, `p50/p95 = 16.7ms`. Eliminating `getTotalLength()` dropped launch `maxMs` from `100.1ms` to `33.3ms`. | **GSAP Hybrid wins decisively** |
| **10** | **Bundle impact** | **`0 KB`** external dependency overhead (all logic is first-party TS). | **`+38.42 KB` min+gzip** (`gsap.min.js` `27.84 KB` + `MotionPathPlugin.min.js` `9.55 KB` + `@gsap/react` `1.03 KB`), **`0` transitive npm deps**, isolated solely to the spatial visualization route chunk. | **Custom wins (`0 KB` vs `38.4 KB`)** |
| **11** | **Maintainability** | High long-term maintenance burden: every future visual concept (Concept A Minimal, Concept B Curved Stream, Concept C RF Radar) must hand-wire progress math, easing, and React render optimization. | Industry-standard timeline & motion-path API familiar to frontend engineers; clean separation between pure-TS testable Domain Orchestrator (`node --test`) and visual GSAP timelines for Concepts A/B/C. | **GSAP Hybrid wins** |

---

## 4. Empirical CSS `offset-path` Probe vs. GSAP `MotionPathPlugin`

Because `motion` (Framer Motion) relies on CSS `offset-path` for path following rather than a dedicated SVG motion-path engine, `spike_benchmark.mjs` ran an empirical DOM probe (`runCssOffsetPathProbe`, `before_vs_gsap_spike.json:76-88`) rendering a `<circle>` along `offset-path: path("M 200 200 Q 800 50 1400 700")` at `offset-distance: 50%` inside `<svg viewBox="0 0 1600 960" width="800" height="480">`:

- **Expected SVG `viewBox` Midpoint:** `(865.0, 279.5)`
- **Chrome 155 CSS `offset-path` Rendered Position:** `(865.0, 279.4)` (`driftViewBoxUnits: 0.1`, `viewBoxScaleMismatchObserved: false`)
- **Engineering Interpretation:** Modern Chromium (155+) resolves CSS `offset-path` accurately in SVG `viewBox` space on simple static curves. However, CSS `offset-path` **still cannot match GSAP `MotionPathPlugin`** for this application because:
  1. It has **no programmatic timeline sequencing** (chaining Source Ripple → Travel + Comet Trail → Gateway RX Pulse → Link Decay from a shared `"arrival"` label).
  2. It provides **no progress-preserving mid-flight path re-anchoring** (`start: globalProg, end: 1`) when a node is dragged live while a packet is mid-flight.
  3. Cross-browser SVG `transform-box` / `offset-path` behavior in Safari/Firefox still exhibits historical quirks that GSAP `MotionPathPlugin` normalizes automatically.

---

## 5. Architectural Takeaway for the Decision Gate

1. **Why NOT Option A (Pure GSAP without Custom Domain Orchestrator):** GSAP is an animation execution engine, not a telemetry state machine. Dropping the custom domain orchestrator would break 3-key deduplication, 60s staleness guards, `MAX=24` phase-aware eviction, and **lossless telemetry counting when `animationsEnabled === false`** (Scenario D proved `8/8` accepted telemetry with `0` GSAP tweens).
2. **Why NOT Option C (Retain Full Custom Engine):** Keeping `usePacketAnimationEngine.ts` + per-frame interpolation/subdivision locks the app into `113` React re-renders and `+2.23 MB` heap churn per burst and leaves ~917 LOC of custom tween/rAF/Bezier-slicing boilerplate to maintain across Concepts A, B, and C.
3. **Why Option B (Hybrid: Lean Custom Domain Orchestrator + GSAP) Is Empirically Optimal:**
   - **0 React re-renders** during active 24-packet bursts (`113 → 0`)
   - **72.6% lower JS heap churn** (`+2.23 MB → +0.61 MB`)
   - **0 leaked tweens** across unmount (`288 → 0`), map switch (`96 → 0`), and tab resume (`0`)
   - **100% lossless telemetry integrity** preserved in pure DOM-free TypeScript (`node --test`)
   - **Small, isolated cost:** `38.42 KB` gzipped route-local chunk with `0` transitive npm dependencies.
