# Independent Frontend & Animation Architecture Review

- **Reviewer Role:** Independent Principal Frontend & Animation Architecture Reviewer (`anim-reviewer` · Carbon High — completely independent of Wave 2 authors `AG-03` / `AG-08`)
- **Date:** 2026-12-08
- **Target Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign` (Read-Only Source Audit)
- **Companion Numbered Artifact:** [`21_ANIMATION_LIBRARY_EVALUATION_AND_AUDIT.md`](21_ANIMATION_LIBRARY_EVALUATION_AND_AUDIT.md)
- **Scope Audited (8 TypeScript/Test Files · 4,475 Total Lines + Existing Spatial Viewport & Realtime Queue):**
  1. [`clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts) (`290` lines)
  2. [`clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts) (`856` lines)
  3. [`clients/web-dashboard/src/lib/spatial/viz/contracts.ts`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts) (`353` lines)
  4. [`clients/web-dashboard/src/lib/spatial/viz/geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts) (`741` lines)
  5. [`clients/web-dashboard/src/lib/spatial/viz/tokens.ts`](../../clients/web-dashboard/src/lib/spatial/viz/tokens.ts) (`632` lines)
  6. [`clients/web-dashboard/tests/spatial_viz_engine.test.ts`](../../clients/web-dashboard/tests/spatial_viz_engine.test.ts) (`708` lines)
  7. [`clients/web-dashboard/src/lib/spatial/viz/fixtures.ts`](../../clients/web-dashboard/src/lib/spatial/viz/fixtures.ts) (`757` lines)
  8. [`clients/web-dashboard/tests/spatial_viz_fixtures.test.ts`](../../clients/web-dashboard/tests/spatial_viz_fixtures.test.ts) (`138` lines)
  - *Baseline Context Verified:* [`clients/web-dashboard/package.json`](../../clients/web-dashboard/package.json), [`clients/web-dashboard/src/components/spatial/SpatialViewport.tsx`](../../clients/web-dashboard/src/components/spatial/SpatialViewport.tsx) (`463` lines), [`clients/web-dashboard/src/lib/spatial/realtimeQueue.ts`](../../clients/web-dashboard/src/lib/spatial/realtimeQueue.ts) (`314` lines).

---

## Executive Summary & Architectural Verdict

Pausing Wave 3 expansion after observing **4,475 lines of newly introduced TypeScript** was the **right engineering call**.

An independent line-by-line audit reveals that the Wave 2 codebase contains **two fundamentally different classes of code fused together**:

1. **High-Value Domain & Spatial Engineering (~3,490 LOC across `tokens.ts`, `fixtures.ts`, most of `contracts.ts` & `geometry.ts`, and the ingestion half of `animationEngine.ts`):**
   Contract-honest LoRa MAC V2 (`ADR-0004`) uplink validation, 3-key deduplication (`eventId`, `alertId`, `gatewayId:nodeId:eventRef`), lossless telemetry accounting decoupled from visual slot caps (`VizTelemetryStats`), phase-aware `MAX = 24` burst eviction, `<180 ms` rapid-repeat per-node coalescing, optical `CSS-px -> viewBox` stroke scaling (fixing the baseline `/ 700` distortion bug), 4-tier density LOD, greedy screen-space AABB distance-pill collision avoidance, deterministic Mulberry32 1..100-node fixtures, and `0.0 dB` SNR-safe semantic tokens. **No generic animation library provides any of this.**
2. **Reinvented Generic Animation Primitives & a Critical 60Hz React Re-Render Bottleneck (~985 LOC across `usePacketAnimationEngine.ts`, the evaluation/stepping half of `animationEngine.ts`, Bezier slicing in `geometry.ts`, and frame-progress contracts/tests):**
   - `usePacketAnimationEngine.ts` (`L144–L160`) runs a manual `window.requestAnimationFrame` loop that calls React `setSnapshot(engine.step())` **on every VSync tick (60Hz–120Hz)**.
   - On every 16.6ms tick during packet flight, `engine.step()` (`animationEngine.ts` `L681–L811`) allocates a brand-new `VizAnimationFrameSnapshot`, up to 24 `VizActivePacketAnimation` objects (26 properties each), 5 per-device/per-link float highlight dictionaries, and clones both `lastAcceptedAtByNodeKey` and `lastAcceptedAtByGatewayId` telemetry maps—triggering **108–216 full React reconciliation passes per 1.8-second packet flight** across the active visualization stage.
   - To move a particle and comet tail without an animation engine, `animationEngine.ts` (`L565–L621`) and `geometry.ts` (`L200–L229`, `L352–L432`) hand-roll timeline phase branching, cosine easing, sine bell-curve envelopes, piecewise linear intensity ramps, tangent `Math.atan2` rotation, and polar-form De Casteljau quadratic Bezier subpath slicing.

### Architectural Recommendation: **Adopt Option B (Hybrid Architecture — Lean Domain `PacketOrchestrator` + GSAP)**

| Candidate Architecture | Verdict | Core Rationale |
|---|---|---|
| **Option B (RECOMMENDED): Hybrid — Lean Custom Domain `PacketOrchestrator` (~220 LOC) + GSAP (`gsap@3.15.1` + `MotionPathPlugin` + `@gsap/react@2.1.2` `useGSAP` + `gsap.matchMedia`)** | **ADOPT** | Keeps 100% of contract-honest LoRa ingestion, 3-key dedup, lossless telemetry, and `MAX=24` slot governance in pure testable TypeScript (`node --test`), while delegating all timeline sequencing, easing, curved/straight SVG `<path>` traversal, tangent `autoRotate`, `strokeDashoffset` comet trails, and DOM cleanup to GSAP. **Eliminates 60Hz React `setSnapshot()` re-renders completely (`0` React renders during flight)** and deletes ~760+ lines of custom rAF/interpolation/subdivision machinery at a modest **~29 KB gzipped** route-local cost with **0 transitive npm dependencies**. |
| **Option A: Full GSAP (No Custom Domain Orchestrator)** | **REJECT** | GSAP is a general-purpose tween/timeline engine; it has zero knowledge of 3-key WSS/MQTT QoS1 deduplication, 60s `observedAtIso` staleness rejection, lossless telemetry counters when `animationsEnabled === false`, `<180ms` per-node burst coalescing, or `10s` `activeRxNodeKeys` recency windows. Pushing domain policy into imperative `useGSAP` callbacks would break `node --test` headless determinism and couple business telemetry to DOM lifecycle. |
| **Option C: Retain Current Custom `PacketAnimationEngine` + `usePacketAnimationEngine`** | **REJECT** | Maintains ~1,146+ lines of bespoke rAF/tween/subdivision infrastructure and suffers from a structural **60Hz–120Hz React `useState` reconciliation bottleneck** (`setSnapshot` every frame). Fixing the 60Hz React bottleneck inside the custom engine would require writing a custom imperative DOM-ref mutator Registry—literally rebuilding GSAP from scratch inside an IIoT repository. |
| **Alternative Library: Motion for React (`motion@15.0.1`, MIT)** | **DO NOT SELECT** | Strong for declarative UI layout transitions, `<AnimatePresence>`, and simple `pathLength`/`pathOffset` line drawing (~33 KB gzipped full / ~16 KB `domAnimation`), **but lacks an SVG-`viewBox`-aware equivalent to GSAP's `MotionPathPlugin`**. Moving particles along dynamic `<svg viewBox="0 0 1600 960">` Bezier paths via CSS `offset-path: path(...)` suffers coordinate-space mismatch inside scaled `viewBox` + CSS `scale(frame.scale)` containers, and cross-element 4-phase causal timelines are significantly clumsier than `gsap.timeline()`. |
| **Alternative Library: `deck.gl` `TripsLayer` (`@deck.gl/geo-layers@9.4.2`, MIT)** | **DO NOT SELECT** | Overkill and architecturally mismatched for `1..100` nodes and `<= 24` concurrent alerts. Pulls in **17+ WebGL/GIS packages (~150–220+ KB gzipped)**, mounts a separate WebGL2 `<canvas>` outside SVG DOM, cannot animate SVG `<circle>` ripples or gateway status rings, and risks sub-pixel pan/zoom compositing shear against the CSS `translate3d(...) scale(...)` stage in `SpatialViewport.tsx`. |

---

## Part 1: Research & Technology Evaluation (11-Dimension Engineering Matrix)

### 1.1 Environment & Rendering Stage Constraints Verified
- **Runtime Stack ([`package.json`](../../clients/web-dashboard/package.json#L13-L31)):** Next.js `^16.4.5`, React `^19.0.0`, React DOM `^19.0.0`, TypeScript `^5.7.2`, Tailwind CSS `^3.4.16`, ESLint `^10.14.0` (`@typescript-eslint/no-explicit-any: error`), native Node test runner (`node --test --experimental-strip-types tests/*.test.ts` with `"type": "module"`).
- **Co-Registered 7-Layer Affine Stage ([`SpatialViewport.tsx`](../../clients/web-dashboard/src/components/spatial/SpatialViewport.tsx#L420-L440)):** All 7 spatial planes (`z-10` floorplan `<img>` through `z-[70]` badges) sit inside one shared stage transformed via `transformOrigin: "0 0"` and `transform: translate3d(${frame.panX}px, ${frame.panY}px, 0) scale(${frame.scale})` across `[0.5x, 8.0x]` zoom. Vector layers render `<svg viewBox="0 0 ${imageWidthPx} ${imageHeightPx}">` (`800x600` up to `8192x8192`).

### 1.2 Comprehensive 11-Dimension Comparison Matrix

| # | Evaluation Dimension | 1. GSAP (`gsap@3.15.1` + `@gsap/react@2.1.2` + `MotionPathPlugin`) | 2. Motion for React (`motion@15.0.1`) | 3. `deck.gl` `TripsLayer` (`@deck.gl/geo-layers@9.4.2`) | 4. Current Custom Engine (`animationEngine.ts` + `usePacketAnimationEngine.ts`) |
|---|---|---|---|---|---|
| **1** | **SVG Animation** (`<circle>`, `<path>`, `<line>`, `strokeDashoffset`, `viewBox` transforms) | **Best-in-Class.** First-class SVG attribute (`attr: { r, cx, cy }`), `strokeDashoffset`, `svgOrigin`, and cross-browser `transformOrigin: "50% 50%"` normalization inside arbitrary `viewBox` coordinates. | **Good for Strokes, Weak for Arbitrary SVG Transforms.** Built-in `pathLength` / `pathOffset` on `<motion.path>`, but transform origin & coordinate alignment inside scaled `viewBox` SVGs require care. | **None (WebGL Canvas Only).** Renders triangles/lines in a WebGL2 framebuffer; cannot animate SVG `<circle>` ripples, dual-stroke casings, or DOM markers. | **Manual via React VDOM.** Computes raw math in JS and relies on React re-rendering `<circle r={...}>` and `<path d={...}>` JSX attributes at 60Hz. |
| **2** | **Particle Movement** (sub-pixel smoothness, React re-render overhead) | **Sub-pixel float64, 0 React re-renders.** Mutates SVG `transform="matrix(...)"` directly on `gsap.ticker` (`60Hz–120Hz+`). React renders only on slot mount & unmount. | **Sub-pixel via WAAPI / `MotionValue`, low React overhead**, *except* multi-element 4-phase state handoffs often trigger React phase state updates unless written imperatively with `useAnimate`. | **GPU shader sub-pixel interpolation**, but requires a continuous JS `requestAnimationFrame` loop calling `setProps({ currentTime })` every frame. | **Poor React Architecture.** Sub-pixel float64 math, **but calls `setSnapshot()` via `useState` at 60Hz–120Hz**, forcing full React component tree reconciliation every 16.6ms. |
| **3** | **Motion Path** (straight & quadratic Bezier `<path>` in `viewBox`, `autoRotate`, live node drag) | **Native via `MotionPathPlugin`.** Directly tracks `<path d="M..L..">` and `<path d="M..Q..">` in SVG `viewBox` units with `align`, `alignOrigin: [0.5, 0.5]`, `autoRotate: true`, and `start`/`end` directionality. Live node drag supported by progress-preserving tween re-anchoring (`start: tween.progress(), end: 1`). | **Fragmented.** Relies on CSS `offset-path: path("...")`, which interprets coordinates in CSS px rather than responsive SVG `viewBox` user units unless manually matrix-matched; no `align` helper across elements. | **Polyline Waypoints Only.** Expects `[x, y, timestamp][]` vertices (curved Beziers must be pre-tessellated in JS); no discrete tangent-rotated SVG glyph head; dragging nodes requires rebuilding vertex buffers. | **Reinvented Math.** Hand-rolls linear lerp (`sampleStraightSegment`), quadratic Bezier evaluation, `Math.atan2` tangent (`evaluateQuadraticTangentAngleDeg`), and De Casteljau slicing (`subdivideQuadraticBezier`). |
| **4** | **Timeline Sequencing** (`Source Ripple -> Travel + Trail -> Gateway Pulse -> Fade-out`) | **Best-in-Class.** Declarative `gsap.timeline()` with relative position parameters (`0`, `0.12`, `">"`, `">"`) chains all 4 causal phases across multiple SVG targets in ~25 lines of readable code. | **Awkward Across Multiple Elements.** Declarative `transition.delay` lacks causal awareness when `travelDuration` scales dynamically (`750–1100ms`); `useAnimate` sequence arrays lack rich timeline scrubbing/seeking. | **Unsupported.** `TripsLayer` only renders a moving fading trail (`currentTime - trailLength`); cannot sequence origin ripples, arrival pulses, or afterglow link decay. | **Hardcoded Imperative Math.** 160 lines of `elapsed` timestamp branching (`evaluateSlot`, `L492–L651`) calculating 6 normalized `[0..1]` floats and 3 piecewise highlight envelopes every frame. |
| **5** | **Concurrent Animations** (`24` simultaneous timelines, dynamic spawn/evict, `0` sibling reset) | **Excellent.** Each packet slot owns an isolated `gsap.core.Timeline` in a `Map<id, Timeline>`. Spawning #15 or `.kill()`-ing evicted #1 never touches or resets timelines #2..#14. | **Good with Keyed `<AnimatePresence>`.** Keyed `<motion.g key={id}>` isolates siblings, though premature eviction cleanup + imperative sequence cancellation requires extra bookkeeping. | **Built for 10,000+ Trails, Clumsy for Eviction.** Batch buffer updates require rebuilding the `data` array when evicting individual active trips. | **Good Domain Slot Isolation, High Render Coupling.** `slots[]` array isolates per-slot timestamps, but every slot ticks inside one monolithic `setSnapshot()` state object, re-rendering all siblings together. |
| **6** | **React 19 Lifecycle** (`useGSAP` vs `<motion.*>` vs custom `useEffect` rAF) | **Verified Compatible.** `@gsap/react@2.1.2` (`useGSAP` + `contextSafe`) supports React 19 StrictMode double-mount/unmount and Concurrent rendering cleanly without ref/tween duplication. | **Verified Compatible.** `motion@15.0.1` (`motion/react`) explicitly supports React 19 and Next.js App Router (`motion/react-client`). | **Friction Risk.** `@deck.gl/react@9.4.2` wraps heavy class lifecycles and WebGL context initialization that add SSR/client hydration guards in Next.js 16 + React 19. | **Compatible (`useEffect` + `useRef` + `useState`)**, but couples imperative 60Hz `requestAnimationFrame` directly into React 19 state scheduling. |
| **7** | **Cleanup** (unmount, map-switch, tab visibility, `0` leaks) | **Automatic + Deterministic.** `useGSAP(..., { scope, dependencies: [scopeKey] })` calls `ctx.revert()` automatically on unmount & map switch (`0` leaked tweens). `gsap.matchMedia()` auto-reverts on `prefers-reduced-motion`. Tab resume pairs with a 6-line wall-clock `tl.time()` / expiry purge. | **Automatic on Unmount.** Component unmount cancels WAAPI/frameloop animations; tab-hidden stale expiry still requires custom domain timers. | **Heavy Cleanup.** Must explicitly finalize WebGL buffers, shaders, and WebGL2 context (`deck.finalize()`) to avoid browser *"Too many active WebGL contexts"* warnings on repeated mounts. | **Manual (`cancelScheduledWork`, `L97–L106`).** Carefully written `cancelAnimationFrame` + `clearTimeout` + `visibilitychange` hooks, but 100% custom-maintained across 5 separate `useEffect` blocks. |
| **8** | **Performance** (`gsap.ticker` direct DOM mutation vs 60Hz `setSnapshot`) | **Optimal for `<= 24` Packets / `100` Nodes.** `0` React re-renders during flight, `0` VDOM diffs, `0` per-frame JS snapshot/map allocations; mutates ~3–4 SVG attributes per active packet and auto-sleeps ticker at idle. | **High for Single Elements**, moderate overhead when coordinating 4 phases x 24 concurrent multi-node SVG subtrees. | **High GPU Throughput at `10,000+` Nodes**, **Net Negative at `<= 100` Nodes** due to WebGL2 context memory (~30–60 MB GPU/heap baseline) and continuous canvas compositing over a large floorplan. | **Sub-Optimal during Bursts.** `0` rAF at idle (good), **but 60Hz `setSnapshot()` during bursts allocates ~33 objects/frame (~4,000+ objects per 2s burst) and re-renders the React Stage 60–120 times/sec.** |
| **9** | **Bundle Size** (minified + gzipped, tree-shaking, transitive deps) | **~29 KB min+gzip total** (`gsap` core `~23.5 KB` + `MotionPathPlugin` `~4.5 KB` + `@gsap/react` `~1.2 KB`). **0 transitive npm dependencies.** Route-scoped to spatial client chunk. | **~32–34 KB min+gzip** for standard `<motion.*>` SVG (`~16 KB` with `LazyMotion` + `domAnimation`, still lacking SVG `MotionPathPlugin`). 2 internal motion sub-packages. | **~150–220+ KB min+gzip.** Pulls in **17+ transitive WebGL/GIS packages** (`@luma.gl/*`, `@math.gl/*`, `@loaders.gl/*`, `earcut`, `mjolnir.js`). | **0 KB external npm deps**, ~4.5 KB min+gzip of custom engine code (at the cost of **~985+ lines** of first-party source & test maintenance). |
| **10** | **Maintainability** (industry-standard API vs custom rAF/Bezier engine) | **High.** Universal industry-standard timeline & motion-path API; eliminates ~760+ lines of custom frame-stepping, easing, highlight envelopes, and De Casteljau slicing. | **Moderate.** Clean for simple UI fades, but custom SVG viewBox path math (`geometry.ts`) would still have to be retained and maintained manually. | **Low for This Domain.** Introduces WebGL/GLSL/GIS concepts completely foreign to the existing HTML/SVG/Tailwind dashboard team and breaks `124` DOM/SVG E2E inspection patterns. | **Low Long-Term.** Every future choreography change (e.g., P0 double-pulse, ack bounce, easing tweak) requires editing analytical math equations and updating frame-by-frame unit tests. |
| **11** | **License** (verified terms & commercial/SaaS caveats) | **Webflow Standard "No Charge" GSAP License** (`gsap.com/standard-license`, updated April 30, 2025). **100% Free ($0)** including `MotionPathPlugin` for commercial & paid SaaS apps. Sole restriction: cannot build a *visual no-code animation/website builder competing with Webflow*. *(Custom proprietary source-available license, not OSI MIT.)* | **MIT License.** OSI-approved permissive open-source; zero commercial or competitive restrictions. | **MIT License.** OSI-approved permissive open-source (OpenJS Foundation / vis.gl); zero restrictions. | **First-Party Proprietary / Repo License.** Zero third-party licensing terms. |

---

## Part 2: Answers to All 9 Mandatory Architecture Review Questions

### Q1. What capabilities is the current Custom Animation Engine self-implementing?

Across [`usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts) (`290` lines), [`animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts) (`856` lines), and [`geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts) (`741` lines), the current implementation self-implements **two distinct layers**:

1. **Generic Animation Infrastructure (Reinvented Primitives — ~985 LOC including dedicated tests/contracts):**
   - **Frame Scheduler & Loop Lifecycle:** Manual `window.requestAnimationFrame` recursive `tick()` loop, `window.cancelAnimationFrame` tracking (`rafIdRef`), reduced-motion `setTimeout` expiry scheduling (`staticExpiryTimerRef`), and React `useState` 60Hz frame publishing (`setSnapshot(engine.step())`) in [`usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts#L83-L161).
   - **Timeline Sequencing & Phase State Machine:** Elapsed-millisecond phase transitions (`"source-ripple"` `0..120ms` -> `"packet-travel"` `120..120+T_travel` -> `"gateway-pulse"` `+480ms` -> `"decay"` `+300ms` -> `"completed"`) in [`animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L565-L598).
   - **Mathematical Easing & Envelope Interpolation:** Manual sine-in-out easing `0.5 * (1 - Math.cos(Math.PI * rawTravelU))`, comet-tail span bell-curve modulation `this.trailSpanFraction * Math.sin(Math.PI * rawTravelU)`, linear `clamp01` phase ratios, and piecewise `if/else` endpoint/link opacity ramps (`sourceHighlightLevel`, `linkHighlightLevel`, `destinationHighlightLevel`) in [`animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L570-L621).
   - **Per-Frame Multi-Slot Intensity Aggregation:** Rebuilding 5 lookup maps (`nodeHighlightMap`, `gatewayHighlightMap`, `activeLinkMap`, `sourceHighlightLevelByNode`, `destinationHighlightLevelByGateway`) on every 16.6ms tick in [`animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L681-L811).
   - **Parametric Path Sampling, Tangent Rotation & Comet-Tail Slicing:** Linear point/segment lerp (`evaluateStraightPoint`, `sampleStraightSegment` in [`geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts#L200-L229)) and quadratic Bezier point evaluation, derivative tangent angle `Math.atan2` (`evaluateQuadraticTangentAngleDeg`), and polar-form De Casteljau subpath subdivision (`subdivideQuadraticBezier`, `buildQuadraticSubpathD` in [`geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts#L352-L432)).
2. **Domain-Specific LoRa Telemetry & Spatial Topology Logic (~3,490 LOC across core + fixtures + tests):**
   - Contract-honest `VizPacketEvent` validation, `60s` staleness guard, 3-key deduplication, lossless `VizTelemetryStats` ledger, `<180ms` rapid-repeat per-node stagger/coalescing, `MAX = 24` phase-aware slot eviction, optical `viewBox` scale math, 4-gate 2D calibrated link building, 4-tier LOD, greedy screen-space AABB distance-pill collision suppression, semantic tokens, and deterministic `1..100`-node fixtures.

---

### Q2. Which of those capabilities does GSAP (`gsap` Core + `MotionPathPlugin` + `@gsap/react` `useGSAP` + `gsap.matchMedia`) already support natively?

GSAP natively provides **100% of the generic scheduling, sequencing, easing, SVG path following, and cleanup primitives** listed in Q1.1:

| Custom Engine Capability | Exact Native GSAP Equivalent |
|---|---|
| Manual `requestAnimationFrame` loop + idle auto-stop ([`usePacketAnimationEngine.ts#L108-L161`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts#L108-L161)) | **`gsap.ticker`** — single shared global rAF loop across all timelines; automatically powers down (sleeps with `0` rAF ticks) when no tweens are active. |
| 4-phase causal timeline (`0ms`, `120ms`, `+T_travel`, `+480ms`, `+300ms`) & staggered repeats ([`animationEngine.ts#L440-L446`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L440-L446), [`#L565-L598`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L565-L598)) | **`gsap.timeline({ delay: staggerSec, onComplete })`** with declarative position parameters (`0`, `0.12`, `">"`, `">"`). |
| Cosine travel ease `0.5 * (1 - Math.cos(Math.PI * u))` & opacity ramps ([`animationEngine.ts#L574-L621`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L574-L621)) | Native **`ease: "sine.inOut"`** (mathematically identical to $\frac{1 - \cos(\pi u)}{2}$), `"power2.out"` for expanding ripples, and `"power1.inOut"` for calm decay. |
| Particle `(x, y)` evaluation & tangent rotation along straight `M..L..` and curved `M..Q..` SVG `<path>` ([`geometry.ts#L200-L209`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts#L200-L209), [`#L352-L376`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts#L352-L376)) | **`MotionPathPlugin`** (`motionPath: { path: pathEl, align: pathEl, alignOrigin: [0.5, 0.5], autoRotate: true, start: isUplink ? 0 : 1, end: isUplink ? 1 : 0 }`). |
| Emerging & retracting comet-tail subpath slicing (`sampleStraightSegment`, `subdivideQuadraticBezier` in [`geometry.ts#L211-L229`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts#L211-L229), [`#L392-L432`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts#L392-L432)) | Native SVG **`strokeDasharray` + GSAP `strokeDashoffset` tween** directly on the static `<path d={trajectory.pathD}>` using `trajectory.length` / `trajectory.approxArcLength` (zero per-frame Bezier subdivision or `d`-attribute string allocation). |
| React 19 StrictMode scoping, unmount cleanup & `scopeKey` map-switch teardown ([`usePacketAnimationEngine.ts#L190-L201`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts#L190-L201), [`#L225-L230`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts#L225-L230)) | **`useGSAP(() => { ... }, { scope: containerRef, dependencies: [scopeKey] })`** + **`contextSafe()`** from `@gsap/react` (automatic `ctx.revert()` kills all tweens/delayedCalls and strips inline mutations). |
| OS `prefers-reduced-motion: reduce` listener & static timer ([`usePacketAnimationEngine.ts#L126-L138`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts#L126-L138), [`#L164-L178`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts#L164-L178)) | **`gsap.matchMedia()`** + **`gsap.delayedCall(ttlSec, releaseSlot)`** (auto-reverts active timelines immediately if the user toggles OS reduced motion). |

---

### Q3. Which capabilities MUST remain custom domain implementation (**Category A — Domain Logic**)?

The following capabilities encode **LoRa P2P MAC V2 (`ADR-0004`) protocol truthfulness, telemetry integrity, and calibrated CAD floorplan geometry**. No animation library provides them, and they MUST remain first-party, DOM-free, deterministic TypeScript under `src/lib/spatial/viz/`:

1. **Packet Event Ingestion & Contract-Honest Validation ([`animationEngine.ts#L299-L363`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L299-L363)):**
   - Enforces non-empty `gatewayId`, integer `nodeId` in `[1..254]`, valid `eventId || alertId`, explicit `"uplink" | "downlink"` direction (`ALERT_TRIGGERED` is strictly Gateway-RX uplink; UI `ALERT_ACKNOWLEDGED` spawns zero RF animations; `ALERT_TRIGGERED` never mutates persistent `NodeStatus`), and rejects historical replays older than `maxStaleAgeMs = 60,000 ms`.
2. **3-Key Deduplication with Bounded FIFO Memory ([`animationEngine.ts#L199-L209`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L199-L209), [`#L370-L398`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L370-L398)):**
   - Deduplicates WSS reconnect / MQTT QoS1 redeliveries across `env:${eventId}`, `alert:${alertId}`, and `ref:${gatewayId}:${nodeId}:${eventRef}` (`eventRef > 0`) bounded to `MAX_SEEN_EVENT_KEYS = 2000`.
3. **Lossless Telemetry Ledger Decoupled from Visual Slots ([`animationEngine.ts#L155-L164`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L155-L164), [`#L404-L417`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L404-L417), [`#L653-L675`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L653-L675)):**
   - Guarantees `totalAcceptedPackets`, `lastAcceptedAtByNodeKey`, `lastAcceptedAtByGatewayId`, and the `10s` `activeRxNodeKeys` recency window remain **100% lossless** even when `animationsEnabled === false`, `reducedMotion === true`, or a 60-node simultaneous fault burst overflows the 24 visual slots.
4. **Concurrency Bounding (`MAX = 24`), Rapid-Repeat Coalescing & Phase-Aware Eviction ([`animationEngine.ts#L222-L244`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L222-L244), [`#L419-L456`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L419-L456)):**
   - Staggers a 2nd packet on the same node within `< 180 ms` by `+90 ms`, coalesces 3rd+ simultaneous chattering bursts on the same node (upgrading slot severity via `compareSeverityPriority` without starving other nodes), and evicts the oldest slot already in `"decay"` or `"gateway-pulse"` (`pickEvictionIndex(nowMs)`) when `> 24` distinct packets overlap.
5. **Chord-Scaled Ergonomic Duration Policy & Tab-Hidden Expiry Policy ([`animationEngine.ts#L75-L96`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L75-L96), [`#L818-L823`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts#L818-L823)):**
   - Maps screen-space chord length into human-perceptible `[750, 1100] ms` travel time and purges wall-clock-expired slots on `document.visibilitychange` so backgrounded tabs never replay stale alarms.
6. **Topological Link Resolution, `[0, 1]^2` Optical Geometry, 4-Tier LOD & AABB Label Collision Avoidance ([`geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts) & [`tokens.ts`](../../clients/web-dashboard/src/lib/spatial/viz/tokens.ts)):**
   - `buildVizLinks` (4-gate calibrated 2D distance), `computeCssToViewBoxScale` (fixing the `/ 700` stroke distortion bug), `computeMarkerCounterScale`, `trimLineEndpoints`, static `<path d>` builders (`computeStraightTrajectory`, `computeCurvedTrajectory`, `buildCircularArcPathD`), `resolveVizLodTier`, `selectVisibleDistanceLinkKeys`, `0.0 dB`-safe `formatRfTelemetryBadge`, and CVD-redundant semantic tokens.

---

### Q4. How cleanly does GSAP integrate with React 19 and our existing 7-layer SVG/DOM Overlay (`SpatialViewport.tsx`)?

**Integration is clean, non-invasive, and requires zero modifications to [`SpatialViewport.tsx`](../../clients/web-dashboard/src/components/spatial/SpatialViewport.tsx).**

1. **React 19 Compatibility:** `@gsap/react@2.1.2` declares compatibility with React 19 and replaces raw `useEffect` tween setup with `useGSAP(() => { ... }, { scope: layerRef, dependencies: [scopeKey] })`. Event-driven packet arrivals (`ingestPacket` / `ingestBatch`) invoke `contextSafe((slot) => { ... })` so dynamically spawned packet timelines are automatically registered inside the active `gsap.Context` and reverted on unmount even under React 19 StrictMode double-mounting and Concurrent transitions.
2. **7-Layer Slot Integration:** `SpatialViewport.tsx` (`L433–L439`) exposes `layer01..layer07` as co-registered `absolute inset-0` slots inside `[data-testid="spatial-stage"]`:
   - `layer04` (`z-40`): Static/idle SVG topology links (`<path d={traj.pathD}>`) + collision-suppressed distance pills.
   - `layer05` (`z-50`): `<PacketFlowAnimationLayer>` containing a single `<svg viewBox="0 0 ${imageWidthPx} ${imageHeightPx}">` with at most `24` keyed `<g key={slot.animationId}>` slot groups.
   - `layer06` (`z-[60]`): Interactive HTML `<button>` Node & Gateway markers (`pointer-events-auto`, `>= 36px` / `>= 40px` hit targets, keyboard `:focus-visible`, pointer-drag handlers).
3. **Zero Cross-Layer Prop-Drilling at 60Hz:** Because `layer05`'s `<svg viewBox="0 0 W H">` shares the **exact** coordinate system of `layer04` and `layer06`, each packet slot `<g>` renders its own concentric `source-ripple` `<circle cx={originX} cy={originY}>`, active link highlight + `comet-trail` `<path>`, `particle-head` `<g>`, and `dest-pulse` `<circle cx={destX} cy={destY}>`. GSAP animates all 4 phases entirely inside `layer05` without re-rendering `100` `<NodeMarker>` components in `layer06`!

---

### Q5. Does GSAP affect or distort the map coordinate system (`[0, 1]^2` normalized coordinates, `viewBox="0 0 W H"`, `[0.5x..8.0x]` zoom/pan)?

**No — `0.0 px` coordinate drift is preserved across all `[0.5x, 8.0x]` zoom and pan operations, provided `MotionPathPlugin` runs inside the co-registered SVG `viewBox`.**

Here is the exact mathematical verification:
1. **Normalized `[0, 1]^2` -> `viewBox` Mapping Stays Unchanged:** Device anchors convert once per geometry render via `x = xNorm * imageWidthPx` and `y = yNorm * imageHeightPx`, trimmed to marker perimeters via `trimLineEndpoints` (`geometry.ts` `L87–L144`).
2. **Parent Affine Stage Composes Automatically:** `SpatialViewport.tsx` (`L430`) applies `transform: translate3d(panX, panY, 0) scale(scale)` to `[data-testid="spatial-stage"]` (the ancestor of `layer01..layer07`).
3. **Local `viewBox` Matrix Isolation:** When `MotionPathPlugin` animates an SVG `<g data-role="particle-head">` with `{ path: trackPathEl, align: trackPathEl, alignOrigin: [0.5, 0.5], autoRotate: true }` where **both** `particle-head` and `trackPathEl` live inside the **same** `<svg viewBox="0 0 W H">`, GSAP computes the local SVG `matrix(a, b, c, d, tx, ty)` in **`viewBox` user units (`0..W`, `0..H`)**.
4. **Live Zoom & Pan Invariance:** When the operator pans or wheel-zooms the map *while a packet is mid-flight*, `SpatialViewport` updates the parent CSS `translate3d(...) scale(...)` on `spatial-stage`. Because GSAP's SVG transform is purely in `viewBox` user space (`0..W`, `0..H`), the browser compositor applies the new parent stage matrix instantaneously with **0.0px drift** and **zero need to restart or recalculate in-flight GSAP tweens on pan/zoom**! *(Only optical stroke widths / radii scaled by `computeCssToViewBoxScale` update cleanly via CSS custom properties or lightweight SVG attributes on zoom settle.)*

---

### Q6. How well does GSAP solve concurrent packet animations (up to 24 simultaneous timelines, dynamic spawn/evict, rapid bursts)?

**Exceptionally well—this is GSAP's core architectural strength.**

1. **True Timeline Independence:** Each active `VizPacketSlotDescriptor` (`<= 24`) maps `1:1` to its own `gsap.core.Timeline` stored in `timelinesRef.current: Map<string, gsap.core.Timeline>`.
2. **Zero Sibling Disruption on Dynamic Spawn:** When a batch of 8 concurrent packets arrives across 3 gateways, React mounts only the 8 new `<g key={slot.animationId}>` DOM groups (existing 10 in-flight `<g>` groups have stable keys and untouched DOM nodes), and `useGSAP` spawns 8 new timelines on `gsap.ticker`. Existing timelines never reset, jump, or pause.
3. **O(1) Surgical Eviction on `> 24` Bursts:** During a 30- or 60-packet burst, `PacketOrchestrator.ingestPacket()` accepts **100% of telemetry** (`totalAcceptedPackets = 60`), picks the least disruptive visual slot to evict via `pickEvictionIndex(nowMs)` (oldest slot in `"decay"` or `"gateway-pulse"`), and returns `evictedAnimationId`. The React layer calls `timelinesRef.current.get(evictedAnimationId)?.kill()` and drops that key—cleanly terminating only the evicted timeline while the remaining 23 continue uninterrupted at 60–120fps.

---

### Q7. Are there memory-leak or animation-lifecycle conflict risks (unmount, map switch, tab visibility, dynamic node drag mid-tween) and how do we mitigate them?

An honest Principal review must flag **four real lifecycle edge cases** with GSAP and prescribe their exact mitigations:

| Risk Scenario | What Happens Naively in GSAP | Exact Engineering Mitigation in Hybrid Option B |
|---|---|---|
| **1. Unmount & Map Switch (`scopeKey` change)** | Orphaned tweens hold closures over detached SVG DOM nodes and fire `onComplete` `setState` after unmount. | Wrap layer in **`useGSAP(..., { scope: svgRef, dependencies: [scopeKey] })`**. On unmount or `scopeKey` (`mapId`) change, `@gsap/react` automatically executes `ctx.revert()`, killing every timeline and `delayedCall` inside the context (`0` leaked tweens). |
| **2. React StrictMode Double-Effect Execution** | Creating timelines inside `useEffect` spawns duplicate competing tweens on the same SVG element. | Never create GSAP tweens in `useEffect`; use **`useGSAP`** + **`contextSafe`** exclusively, keyed by `timelinesRef.current.has(slot.animationId)` guard. |
| **3. Hidden Browser Tab Resume (`gsap.ticker.lagSmoothing` Caveat)** | **Subtle Trap:** GSAP defaults to `gsap.ticker.lagSmoothing(500, 33)`. When a tab is hidden for 15 seconds, GSAP pauses its internal virtual clock to "smooth lag"—meaning 15-second-old LoRa packets would **resume and replay visually on tab focus**, violating `ADR-VIZ-002` Invariant 4! | Keep the lightweight **`document.visibilitychange`** handler: on `"visible"`, run `orchestrator.pruneExpired(Date.now())`, `.kill()` all timelines whose wall-clock `expiresAtMs <= nowMs`, and sync any still-valid mid-flight timeline to real wall-clock elapsed seconds via `tl.time((nowMs - slot.effectiveStartMs) / 1000)`. *(Do not call global `lagSmoothing(0)` if other UI animations rely on smoothing; per-timeline wall-clock sync is surgical and side-effect-free.)* |
| **4. Live Node/Gateway Drag Mid-Flight (`MotionPathPlugin` LUT Cache Caveat)** | **Subtle Trap:** `MotionPathPlugin` parses `<path d="...">` into an arc-length lookup table when the motion tween initializes. If an operator drags a Node while a packet is mid-flight, updating `<path d="...">` in the DOM does **not** automatically move the cached Bezier curve for an already-running tween! | Store a reference to each slot's Phase 2 `motionTween` (and `nodeKey`/`gatewayId`). On `onNodeDrag` / `onGatewayDrag` affecting an active slot in Phase 2: read `const p = motionTween.progress()` (`0 < p < 1`), update the SVG `<path d={newPathD}>` attribute directly, kill the old motion sub-tween, and replace/re-anchor from `start: isUplink ? p : 1 - p` to `end: isUplink ? 1 : 0` over remaining duration `(1 - p) * travelSec` (`ease: "none"` / `"sine.out"`). The flying particle tracks the dragged node smoothly with **zero jump and zero reset to t=0**! |

---

### Q8. What is the exact dependency & bundle size cost, and what are the exact verified license terms?

1. **NPM Dependency Footprint (`package.json` impact):**
   - Add **only two packages**: `"gsap": "3.15.1"` and `"@gsap/react": "2.1.2"`.
   - **Transitive Runtime Dependencies:** **`0`** (`gsap` has zero dependencies; `@gsap/react` depends only on `gsap` and peer `react`). No supply-chain bloat.
2. **Production Bundle Size Impact (Minified + Gzipped, Tree-Shaken ESM):**
   - `gsap` core (`gsap.timeline`, tweens, eases, ticker, `matchMedia`): **`~23.5 KB` gzipped**
   - `gsap/MotionPathPlugin`: **`~4.5 KB` gzipped**
   - `@gsap/react` (`useGSAP`, `contextSafe`): **`~1.2 KB` gzipped**
   - **Combined Route-Local Client Chunk Delta:** **`~29.2 KB` gzipped** (loaded *only* on `"use client"` spatial map routes `/network-map` and `/dev/network-visualization-preview`; `0 KB` added to `/login`, `/alerts`, `/gateways`, `/nodes`, or Next.js Server Components).
3. **Official License Verification (`https://gsap.com/standard-license` — Post-Webflow April 30, 2025 Update):**
   - **100% Free ($0) Including All Plugins:** Following Webflow's acquisition of GreenSock, as of **April 30, 2025**, GSAP core and **all** formerly paid Club GSAP plugins (including `MotionPathPlugin`, `DrawSVGPlugin`, `MorphSVGPlugin`) are **100% free** under the updated **Standard "No Charge" GSAP License**—no license key, no seat fee, and no subscription token in CI/CD.
   - **Commercial & Paid SaaS Permitted:** Webflow officially **removed** the legacy pre-2025 "multiple end-user paywall / Business Green" fee requirement. Commercial enterprise software, internal industrial dashboards, and subscription/paywalled SaaS applications are permitted at **$0**.
   - **Two Exact Legal Nuances to Record in ADR:**
     1. *Non-Compete Restriction (Section III):* GSAP may **not** be used to build a visual, no-code animation editor or website-building tool that competes directly with Webflow. An Industrial IoT LoRa P2P Network Dashboard has **zero overlap** with Webflow's business—100% compliant.
     2. *Custom Source-Available License (Not OSI MIT/Apache-2.0):* GSAP's copyright headers must remain intact (standard bundler behavior), and the license is a custom proprietary "No Charge" license rather than an OSI-approved open-source license. Because `iiot-lora-web-dashboard` is `"private": true` ([`package.json#L4`](../../clients/web-dashboard/package.json#L4)), this is completely compatible; if the Owner ever intends to re-license the frontend under strict GPL, note that distinction explicitly.

---

### Q9. Does adopting GSAP (Option B Hybrid vs Option A Full GSAP vs Option C Custom Engine) genuinely reduce complexity and long-term maintenance cost?

**Yes — decisively, both in runtime performance and codebase surface area:**

| Metric | Option C: Retain Custom Engine (`Current`) | Option A: Full GSAP (`No Domain Orchestrator`) | **Option B: Hybrid (`Domain Orchestrator + GSAP`)** |
|---|---|---|---|
| **React Re-Renders per 1.8s Packet Flight (60Hz / 120Hz)** | **108 – 216 full Stage re-renders** (`setSnapshot` every rAF) | `0 – 2` renders, **but breaks telemetry invariants** | **`2` discrete renders total** (`1` spawn + `1` completion; **`0` during flight!**) |
| **Per-Frame JS Heap Allocations (24-Packet Burst)** | `~33` objects/frame (`~4,000+` objects / 2s burst) | Low, unmanaged | **`0` React snapshot/map allocations during flight** |
| **Animation & Engine Code to Maintain (LOC)** | **`1,146` LOC** (`animationEngine.ts` `856` + `usePacketAnimationEngine.ts` `290`) + **`~120` LOC** Bezier/segment sampling in `geometry.ts` + **`~75` LOC** progress DTOs = **`~1,341` LOC** | ~350 LOC tangled UI + ad-hoc dedup inside React components (untestable in `node --test`) | **`~220` LOC** pure `PacketOrchestrator` + **`~150` LOC** `PacketFlowAnimationLayer` = **`~370` LOC** (**~72% net reduction in animation code!**) |
| **Lossless Telemetry When `animationsEnabled = false` or `Slots > 24`** | Yes (`100%` lossless) | **Broken / Fragile** (couples telemetry to DOM tweens) | **Yes (`100%` lossless, verified in pure `node --test`)** |
| **`node --test --experimental-strip-types` Headless Speed** | `< 200 ms` (0 DOM deps) | Fails / requires `jsdom` + bundler mocks for GSAP | **`< 200 ms`** (`PacketOrchestrator` stays 100% DOM-free & GSAP-free!) |
| **Cost to Add New Choreography** (e.g. P0 double ripple, gateway fault flash, curved trail tweak) | High — derive analytical curves, edit `evaluateSlot`, update frame-float tests | Medium | **Trivial — 2–4 lines of standard `gsap.timeline()` configuration** |

---

## Part 3: Exhaustive Line-by-Line Audit of All 8 Files (`4,475` LOC)

Classification Legend:
- **Category A (`KEEP — Domain Logic`):** Valuable LoRa protocol truthfulness, 3-key deduplication, lossless telemetry, slot bounding/coalescing, calibrated spatial geometry, 4-tier LOD, AABB collision avoidance, semantic tokens, and deterministic fixtures.
- **Category B (`DELEGATE TO GSAP & REMOVE`):** Reinvented generic `requestAnimationFrame` loops, 60Hz React `setSnapshot` state updates, manual timeline phase math, custom easing/envelope functions, per-frame highlight map rebuilds, and per-frame path sampling / De Casteljau comet-tail slicing.
- **`SPLIT / REFACTOR`:** Composite interface or function whose domain metadata stays (**Category A**) while its per-frame progress/rAF coupling is deleted (**Category B**).

---

### 3.1 File 1: [`src/components/spatial/viz/usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts) (`290` lines)

| Lines | Symbol / Code Block | Classification | Detailed Audit Finding & Migration Action |
|---|---|---|---|
| `L11–L23` | `UsePacketAnimationEngineOptions` | **Category A (`KEEP`)** | Rename to `UsePacketOrchestratorOptions`. Preserves `animationsEnabled`, `reducedMotionOverride` (Preview Workbench toggle), `maxConcurrent` (`24`), and `scopeKey` (map-switch boundary). |
| `L25–L40` | `UsePacketAnimationEngineResult` | **`SPLIT / REFACTOR`** | **KEEP** `reducedMotion`, `ingestPacket`, `ingestBatch`, `clearAnimations`, plus discrete `activeSlots` & `telemetryStats`. **REMOVE (Category B)** 60Hz `snapshot: VizAnimationFrameSnapshot`. |
| `L51–L82` | Hook init, SSR-safe `matchMedia` initial state & `engineRef` | **`SPLIT / REFACTOR`** | Instantiate `PacketOrchestrator` in `orchestratorRef`. Delegate live OS media-query binding to `gsap.matchMedia()` combined with `reducedMotionOverride`. |
| `L83–L85` | `[snapshot, setSnapshot] = useState(() => engine.step())` | **Category B (`REMOVE`)** | **Root cause of 60Hz React reconciliation bottleneck.** Replace with discrete `[state, setState]` updated *only* on `ingestPacket`, slot `onComplete`, `visibilitychange`, or `clearAnimations`. |
| `L87–L106` | `rafIdRef`, `staticExpiryTimerRef`, `cancelScheduledWork` | **Category B (`DELEGATE & REMOVE`)** | Manual `window.cancelAnimationFrame` and `clearTimeout` bookkeeping; superseded by `gsap.ticker`, `gsap.delayedCall`, and `useGSAP` `ctx.revert()`. |
| `L108–L161` | `syncAnimationLoop` & recursive `tick()` (`window.requestAnimationFrame`) | **Category B (`DELEGATE & REMOVE`)** | Calls `setSnapshot(engine.step())` on every animation frame (60Hz–120Hz). Delete completely; `gsap.ticker` drives SVG DOM attributes directly with `0` React renders. |
| `L163–L178` | Manual `prefers-reduced-motion` `MediaQueryList` `useEffect` | **Category B (`DELEGATE`)** | Replace with `gsap.matchMedia()` inside `useGSAP` so toggling OS reduced motion automatically reverts in-flight motion timelines. |
| `L180–L188` | `animationsEnabled` & `effectiveReducedMotion` sync `useEffect` | **`SPLIT / REFACTOR`** | **KEEP** `orchestrator.setAnimationsEnabled(animationsEnabled)`; **DELEGATE** active tween termination to GSAP context cleanup. |
| `L190–L201` | `scopeKey` map/scenario change `useEffect` | **Category A + B** | **KEEP** `orchestrator.clearSlots()` domain reset; **DELEGATE** tween teardown to `useGSAP(..., { dependencies: [scopeKey] })`. |
| `L203–L223` | `document.visibilitychange` `useEffect` | **Category A (`KEEP Policy`)** | **Critical IIoT operational rule:** on `"visible"`, prune expired slots (`expiresAtMs <= nowMs`), `.kill()` their GSAP timelines, and fast-forward surviving timelines via `tl.time(elapsedSec)` to defeat GSAP `lagSmoothing` stale replay. |
| `L225–L230` | Unmount `cancelScheduledWork` `useEffect` | **Category B (`DELEGATE & REMOVE`)** | Replaced automatically by `@gsap/react` `useGSAP` unmount `ctx.revert()`. |
| `L232–L282` | `ingestPacket`, `ingestBatch`, `clearAnimations` callbacks | **Category A (`KEEP API`)** | Keep exact public ingestion signatures; trigger discrete slot state update + `contextSafe` GSAP timeline spawn/kill instead of `syncAnimationLoop()`. |

---

### 3.2 File 2: [`src/lib/spatial/viz/animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts) (`856` lines)

| Lines | Symbol / Code Block | Classification | Detailed Audit Finding & Migration Action |
|---|---|---|---|
| `L51–L59` | `SOURCE_RIPPLE_DURATION_MS` (`450`), `SOURCE_TO_TRAVEL_LEAD_MS` (`120`), `MIN/MAX_PACKET_TRAVEL_DURATION_MS` (`750`/`1100`), `DESTINATION_PULSE_DURATION_MS` (`480`), `CALM_DECAY_DURATION_MS` (`300`), `DEFAULT_LINK_LENGTH_CSS_PX` (`220`), `DEFAULT_TRAIL_SPAN_FRACTION` (`0.18`) | **Category A (`KEEP`)** | Canonical domain timing & visual choreography constants. GSAP timelines divide these constants by `1000` (`0.45s`, `0.12s`, `0.75..1.10s`, `0.48s`, `0.30s`) so timing specs remain single-sourced. |
| `L60–L69` | `DEFAULT_MAX_STALE_PACKET_AGE_MS` (`60_000`), `RAPID_REPEAT_WINDOW_MS` (`180`), `RAPID_REPEAT_STAGGER_STEP_MS` (`90`), `VALID_SEVERITIES` | **Category A (`KEEP`)** | Core LoRa event freshness, rapid-repeat stagger, and severity validation constants. |
| `L75–L96` | `computeTravelDurationMs`, `computeTotalAnimationDurationMs` | **Category A (`KEEP`)** | Maps link chord length (`CSS px`) to `[750, 1100] ms` travel duration and computes exact `expiresAtMs` slot TTL. |
| `L102–L118` | `InternalAnimationSlot` | **Category A (`KEEP & Export`)** | Promote to exported `VizPacketSlotDescriptor` in `contracts.ts`! Already holds pure immutable slot metadata + timestamps with **zero** per-frame progress floats. |
| `L120–L131` | `PacketAnimationEngineOptions` | **Category A (`KEEP`)** | Rename to `PacketOrchestratorOptions` (drop unused `trailSpanFraction` from engine options since trail styling moves to SVG/GSAP layer). |
| `L137–L197` | `PacketAnimationEngine` fields & `constructor` | **Category A (`KEEP`)** | Clock-injectable (`nowFn`) deterministic state container holding `seenKeys`, bounded `slots[]`, and lossless telemetry ledger counters/Maps. |
| `L199–L209` | `recordSeenKey(key)` | **Category A (`KEEP`)** | Bounded FIFO deduplication set (`MAX_SEEN_EVENT_KEYS = 2000`). |
| `L211–L220` | `pruneExpiredState(nowMs)` | **Category A (`KEEP`)** | Prunes expired slots (`expiresAtMs <= nowMs`) and `10s` `rxExpiryByNodeKey` entries. Add explicit `releaseSlot(animationId, nowMs)` for GSAP `onComplete`. |
| `L222–L244` | `pickEvictionIndex(nowMs)` | **Category A (`KEEP`)** | Smart burst eviction preferring slots already in Phase 4 (`decay`) -> Phase 3 (`gateway-pulse`) -> oldest FIFO using wall-clock timestamp math (`nowMs - s.effectiveStartMs`). Zero per-frame stepping needed! |
| `L246–L293` | `hasActiveAnimations`, `getActiveAnimationCount`, `getNextExpiryMs`, `isAnimationsEnabled`, `isReducedMotion`, `setAnimationsEnabled`, `setReducedMotion` | **Category A (`KEEP`)** | Lightweight O(N <= 24) domain queries & policy toggles (remove `return this.step(nowMs)` coupling). |
| `L299–L490` | `ingestPacket(event, linkLengthCssPx)` | **Category A (`KEEP 100%`)** | **Crown-jewel domain logic (192 lines):** contract validation (`nodeId` `1..254`, direction), `60s` staleness drop, 3-key deduplication, lossless telemetry recording *before* checking `animationsEnabled`, `<180ms` per-node `+90ms` stagger & 3rd+ coalescing with severity upgrade, and `MAX=24` eviction returning `evictedAnimationId` (plus `spawnedSlot` descriptor). |
| `L492–L651` | `evaluateSlot(slot, nowMs)` (**160 lines**) | **Category B (`DELEGATE & REMOVE`)** | Manual per-frame timeline phase classification, cosine easing `0.5 * (1 - Math.cos(Math.PI * rawTravelU))`, sine comet-tail modulation, linear progress ratios, and piecewise highlight envelope interpolation. **100% replaced by a ~25-line `gsap.timeline()`.** |
| `L653–L675` | `buildTelemetryStatsSnapshot()` | **Category A (`KEEP — Event-Driven Only`)** | Keep lossless `VizTelemetryStats` snapshot builder, but invoke **only** when telemetry mutates (`ingestPacket`, `clearSlots`, `pruneExpired`), never at 60Hz! |
| `L681–L811` | `step(nowMs)` (**131 lines**) | **Category B (`DELEGATE & REMOVE`)** | Per-frame loop evaluating all slots and allocating 5 float highlight maps (`nodeHighlightMap`, `gatewayHighlightMap`, `activeLinkMap`, `sourceHighlightLevelByNode`, `destinationHighlightLevelByGateway`). Replace with `getActiveSlots(nowMs)` (~8 lines). |
| `L818–L823` | `handleVisibilityResume(nowMs)` | **Category A (`KEEP`)** | Purges slots that expired while tab was hidden and returns surviving slots so GSAP can seek them to current wall-clock time. |
| `L829–L855` | `clearAnimations(options)` | **Category A (`KEEP`)** | Purges active slots and `rxExpiryByNodeKey` on map-switch/disconnect while preserving or optionally resetting `telemetryStats` and `seenKeys`. |

---

### 3.3 File 3: [`src/lib/spatial/viz/contracts.ts`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts) (`353` lines)

| Lines | Symbol / Code Block | Classification | Detailed Audit Finding & Migration Action |
|---|---|---|---|
| `L30–L54` | `VizConceptId`, `VizThemeMode`, `VizDistanceDisplayMode`, `VizMapBackdropMode`, `VizLodTier`, `VizPacketDirection`, `VizRssiQualityTier` | **Category A (`KEEP 100%`)** | Core rendering mode & LoRa MAC V2 (`ADR-0004`) directionality contracts. |
| `L60–L138` | `VizMapMeta`, `VizGatewayModel`, `VizNodeModel`, `VizLinkModel` | **Category A (`KEEP 100%`)** | Canonical topology state DTOs (`0.0 dB` SNR preservation, 4-gate `distanceMeters: number \| null`). |
| `L144–L157` | `VizPacketEvent` | **Category A (`KEEP 100%`)** | Normalized network/telemetry packet input contract. |
| `L163–L179` | `VizSelectionState`, `createEmptyVizSelectionState` | **Category A (`KEEP 100%`)** | Orthogonal UI hover/selection/focus state. |
| `L185–L190` | `VizPacketAnimationPhase` | **Category B (`REMOVE`)** | Per-frame polled phase enum; superseded by sequential tweens inside `gsap.timeline()`. |
| `L192–L206` | `VizPacketDropReason`, `VizIngestPacketResult` | **Category A (`KEEP`)** | Domain ingestion outcome contract (augment `VizIngestPacketResult` with `slot?: VizPacketSlotDescriptor` for direct GSAP spawning). |
| `L208–L246` | `VizActivePacketAnimation` | **`SPLIT / REFACTOR`** | **KEEP** immutable slot fields `L209–L223` as `VizPacketSlotDescriptor`. **REMOVE (Category B)** the 11 per-frame float/phase fields (`L224–L245`: `phase`, `sourceRippleProgress`, `travelProgress`, `trailStartProgress`, `destinationPulseProgress`, `decayProgress`, `overallProgress`, `isCompleted`, `sourceHighlightLevel`, `linkHighlightLevel`, `destinationHighlightLevel`). |
| `L248–L270` | `VizNodeHighlightEntry`, `VizGatewayHighlightEntry`, `VizActiveLinkHighlightEntry` | **Category B (`REMOVE 60Hz Float Maps`)** | Per-frame `[0..1]` float intensity aggregation structs that forced React prop changes on every rAF tick. Replace with discrete `activeLinkKeys: ReadonlySet<string>` (needed only when a slot spawns/completes for P1 distance-pill disclosure). |
| `L272–L284` | `VizTelemetryStats` | **Category A (`KEEP 100%`)** | Lossless telemetry ledger contract (`totalAcceptedPackets`, drops, evictions, coalesced bursts, `activeRxNodeKeys`). |
| `L286–L303` | `VizAnimationFrameSnapshot` | **`SPLIT / REFACTOR`** | Replace 60Hz `VizAnimationFrameSnapshot` with discrete event-driven `VizPacketOrchestratorState` (`activeSlots: readonly VizPacketSlotDescriptor[]`, `activeLinkKeys: readonly string[]`, `telemetryStats: VizTelemetryStats`). |
| `L309–L353` | `VizConceptStageProps` | **Category A (`KEEP & Decouple from 60Hz`)** | Update `animationSnapshot` prop to discrete `packetState: VizPacketOrchestratorState` so Concept A/B/C stages **never** re-render on 60Hz animation ticks! |

---

### 3.4 File 4: [`src/lib/spatial/viz/geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts) (`741` lines)

| Lines | Symbol / Code Block | Classification | Detailed Audit Finding & Migration Action |
|---|---|---|---|
| `L29–L57` | `computeCssToViewBoxScale`, `computeMarkerCounterScale` | **Category A (`KEEP 100%`)** | Essential optical scaling math fixing the baseline `/ 700` stroke distortion bug across `800..8192 px` floorplans and `[0.5x..8.0x]` zoom. Used to size SVG strokes, particle radii, and GSAP ripple `r` targets accurately. |
| `L63–L144` | `VectorPoint2D`, `TrimmedLineEndpoints`, `trimLineEndpoints` | **Category A (`KEEP 100%`)** | Essential endpoint perimeter trimming with `0.85 * chordLength` short-chord guard so SVG `<path>` motion tracks terminate cleanly at Node/Gateway rims without inverting. |
| `L146–L159`, `L171–L198` | `StraightTrajectory`, `computeStraightTrajectory` | **Category A (`KEEP 100%`)** | Generates static trimmed `<path d="M x1 y1 L x2 y2">`, chord `length`, `(midX, midY)` distance-pill anchor, and `angleDeg`. Fed directly into `<path>` for GSAP `MotionPathPlugin` & `strokeDasharray`. |
| `L161–L169`, `L200–L229` | `StraightSubsegment`, `evaluateStraightPoint`, `sampleStraightSegment` | **Category B (`DELEGATE & REMOVE` — 39 lines)** | Per-frame linear point & comet-tail subsegment generator; completely superseded by GSAP `MotionPathPlugin` + `strokeDashoffset` tween on `StraightTrajectory.pathD`. |
| `L235–L350` | `CurvedTrajectory`, `hashDeterministicSeed`, `computeCurvedTrajectory` | **Category A (`KEEP 100%`)** | Essential deterministic FNV-1a seeded quadratic Bezier `<path d="M x1 y1 Q cx cy x2 y2">` builder for Concept B, providing `(apexX, apexY)` (`B(0.5)`) pill anchors and O(1) `approxArcLength` (eliminating DOM `getTotalLength()` layout reflows when initializing GSAP `strokeDasharray`!). |
| `L352–L432` | `evaluateQuadraticPoint`, `evaluateQuadraticTangentAngleDeg`, `QuadraticBezierSubdivision`, `subdivideQuadraticBezier`, `buildQuadraticSubpathD` | **Category B (`DELEGATE & REMOVE` — 81 lines)** | Per-frame Bezier point evaluation, tangent derivative `Math.atan2`, and De Casteljau comet-tail subpath slicing. While mathematically sound, **100% superseded** by GSAP `MotionPathPlugin` (`autoRotate: true`) + `strokeDashoffset` comet-tail tweening on the static `<path d={curved.pathD}>`. |
| `L439–L456` | `buildCircularArcPathD` | **Category A (`KEEP 100%`)** | Static SVG circular arc `<path d="M ... A ...">` generator for Concept C's 270° RF quality rings and 80° directional sector glyphs (which GSAP then animates). |
| `L467–L495` | `resolveVizLodTier` | **Category A (`KEEP 100%`)** | 4-tier density LOD (`1..15`, `16..35`, `36..65`, `66..100+`) with zoom-in promotion (`>= 2.2x`, `>= 4.0x`). |
| `L497–L669` | `ScreenAabb`, `DistanceLabelCandidate`, `SelectVisibleDistanceLabelsOptions`, `aabbIntersects`, `buildPillAabb`, `selectVisibleDistanceLinkKeys` | **Category A (`KEEP 100%`)** | Deterministic screen-space AABB greedy collision avoidance (`smart \| hover \| always`, P0 hovered/selected, P1 active link, P2 ambient budget). |
| `L680–L741` | `buildVizLinks` | **Category A (`KEEP 100%`)** | Authoritative 4-gate calibrated 2D Euclidean link builder (`computeNodeGatewayDistance2dM` + `formatDistanceMeters`). |

---

### 3.5 File 5: [`src/lib/spatial/viz/tokens.ts`](../../clients/web-dashboard/src/lib/spatial/viz/tokens.ts) (`632` lines)

| Lines | Symbol / Code Block | Classification | Detailed Audit Finding & Migration Action |
|---|---|---|---|
| `L26–L111` | `VizThemeTokens`, `VIZ_THEME_TOKENS`, `getVizThemeTokens` | **Category A (`KEEP 100%`)** | `clients/DESIGN.md` v2.0 Zero-Shadow Light/Dark palettes + canvas contrast halos/casings. |
| `L117–L178` | `VizMapBackdropFilterSpec`, `resolveMapBackdropFilter` | **Category A (`KEEP 100%`)** | Non-destructive `original \| muted \| dimmed` floorplan CSS filters. |
| `L184–L365` | `VizNodeRingPattern`, `VizNodeStatusStyle`, `resolveNodeStatusTokens`, `VizGatewayStatusStyle`, `resolveGatewayStatusTokens` | **Category A (`KEEP 100%`)** | Accessibility-compliant redundant shape + color tokens across all 6 `NodeStatus` and 6 `GatewayMode` states. |
| `L371–L445` | `VizPacketSeverityStyle`, `resolvePacketSeverityTokens`, `compareSeverityPriority` | **Category A (`KEEP 100%`)** | Severity hierarchy (`P0_EMERGENCY`..`P3_NORMAL`) providing stroke colors, particle radii, `doubleRing` flag, and burst-coalescing priority comparison consumed directly by GSAP timelines. |
| `L451–L558` | `RSSI_STRONG/MODERATE_MIN_DBM`, `classifyRssiQualityTier`, `VizRssiQualityStyle`, `resolveRssiQualityTokens`, `formatRfTelemetryBadge` | **Category A (`KEEP 100%`)** | RSSI quality tiers and `0.0 dB`-safe tabular SNR/RSSI badge formatter. |
| `L564–L632` | `VIZ_OPTICAL_SIZING`, `VizLodProfile`, `resolveLodProfile` | **Category A (`KEEP 100%`)** | Optical hit-box (`36px`/`40px`), min/max ripple & gateway pulse radii (used directly as GSAP `fromTo` `r` targets), and 4-tier LOD display profiles. |

---

### 3.6 File 6: [`tests/spatial_viz_engine.test.ts`](../../clients/web-dashboard/tests/spatial_viz_engine.test.ts) (`708` lines)

| Lines | Test Suite / Helper | Classification | Detailed Audit Finding & Migration Action |
|---|---|---|---|
| `L50–L82` | `makePacketEvent` helper | **Category A (`KEEP`)** | Deterministic `VizPacketEvent` test builder. |
| `L85–L164` | Test 1: Semantic tokens, backdrop filters, CVD status shapes, `0.0 dB` SNR safety | **Category A (`KEEP 100%`)** | Protects `DESIGN.md` token & `0.0 dB` formatting invariants. |
| `L166–L199` | Test 2: `computeCssToViewBoxScale`, `trimLineEndpoints` (`L166–L189`) + `sampleStraightSegment` (`L190–L199`) | **`SPLIT`** | **KEEP** optical scale & short-chord trimming assertions (`L166–L189`); **REMOVE (Category B)** `sampleStraightSegment` assertions (`L190–L199`). |
| `L201–L254` | Test 3: Curved trajectory & De Casteljau subdivision | **`SPLIT`** | **KEEP** `computeCurvedTrajectory` arc-length/apex determinism & `buildCircularArcPathD` (`L202–L210`, `L252–L254`); **REMOVE (Category B)** `subdivideQuadraticBezier` / `buildQuadraticSubpathD` interval-slicing loop (`L211–L250`). |
| `L256–L405` | Test 4: 4-tier LOD, AABB label collision suppression (`1..100` nodes), 4-gate `buildVizLinks` | **Category A (`KEEP 100%`)** | Essential spatial layout & calibration honesty regression suite. |
| `L407–L501` | Test 5: 4-phase causal lifecycle & monotonic comet trail progression | **`SPLIT / REFACTOR`** | **KEEP** `computeTravelDurationMs` (`[750, 1100] ms`), `computeTotalAnimationDurationMs`, slot allocation, and exact TTL expiry pruning (`L408–L429`, `L488–L500`). **REMOVE (Category B)** per-frame `sourceRippleProgress`, `travelProgress`, `trailStartProgress`, and float highlight assertions (`L430–L486`) replaced by CDP GSAP timeline verification. |
| `L503–L639` | Test 6: 3-key dedup, stale timestamp drop, `>24` burst capping + lossless `60/60` telemetry, `<180ms` rapid-repeat stagger/coalescing, `animationsEnabled=false` | **Category A (`KEEP 100%`)** | **Non-negotiable domain regression test.** Adapt `engine.step(nowMs).activeAnimations` references to `orchestrator.getActiveSlots(nowMs)`. |
| `L641–L707` | Test 7: Tab-hidden expiry purge, map-switch reset, `reducedMotion` TTL | **`SPLIT / REFACTOR`** | **KEEP** `handleVisibilityResume` stale purge, `clearSlots` map-switch reset, and `reducedMotion` slot TTL expiry; **REMOVE** `travelProgress: 0.5` / `trailStartProgress: 0.5` static float assertions (`L696–L702`). |

---

### 3.7 Files 7 & 8: [`src/lib/spatial/viz/fixtures.ts`](../../clients/web-dashboard/src/lib/spatial/viz/fixtures.ts) (`757` lines) & [`tests/spatial_viz_fixtures.test.ts`](../../clients/web-dashboard/tests/spatial_viz_fixtures.test.ts) (`138` lines)

| File & Lines | Symbol / Code Block | Classification | Detailed Audit Finding & Migration Action |
|---|---|---|---|
| `fixtures.ts` `L27–L166` | `mulberry32`, `LIGHT/DARK_INDUSTRIAL_FLOORPLAN_DATA_URI` (`1600x960`), `createPreviewMapMeta` (`0.25 m/px`) | **Category A (`KEEP 100%`)** | Deterministic offline floorplans & calibrated map metadata (`0` `Math.random()`, `0` `Date.now()`). |
| `fixtures.ts` `L168–L240` | `createPreviewZones` (4 non-overlapping plant bays) | **Category A (`KEEP 100%`)** | Verified non-overlapping `SpatialZone[]` fixtures. |
| `fixtures.ts` `L246–L610` | `buildDeterministicTopology` (`1 \| 10 \| 25 \| 50 \| 100` nodes across `1..3` gateways, guaranteed `0.0 dB` SNR at `>=10` nodes) | **Category A (`KEEP 100%`)** | Shared deterministic topology benchmark bed for Before/After CDP comparison and Wave 3 concept review. |
| `fixtures.ts` `L616–L757` | `createSinglePacketEvent`, `createConcurrentPacketBatch`, `createPacketBurstSequence`, `createDemoTickEvent` | **Category A (`KEEP 100%`)** | Deterministic synthetic packet streams (`observedAtIso: null` safe against wall-clock staleness). |
| `spatial_viz_fixtures.test.ts` `L21–L138` | Zone non-overlap, `1..100` determinism, and `30`-packet burst (`<= 24` slots, `30` accepted telemetry) tests | **Category A (`KEEP 100%`)** | Adapt `L120–L129` from `PacketAnimationEngine` to `PacketOrchestrator` during Phase 5 refactoring. |

---

## Part 4: Concrete Phase 5 Refactoring Blueprint (Option B Hybrid)

### 4.1 Clean Separation of Responsibilities

```mermaid
flowchart LR
    subgraph PureTS["Pure Domain Core (src/lib/spatial/viz/ — 0 DOM, 0 GSAP, node --test <200ms)"]
        PO["packetOrchestrator.ts (~220 LOC)\n• Contract Validation & 60s Staleness\n• 3-Key FIFO Dedup (MAX=2000)\n• Lossless VizTelemetryStats + 10s RX TTL\n• <180ms Stagger (+90ms) & Coalescing\n• MAX=24 Phase-Aware Slot Eviction"]
        GEO["geometry.ts (~620 LOC)\n• computeCssToViewBoxScale\n• trimLineEndpoints\n• Static Straight & Curved <path d>\n• 4-Tier LOD & AABB Pill Suppression\n• 4-Gate buildVizLinks"]
        TOK["tokens.ts (632 LOC)\n• Light/Dark DESIGN.md Tokens\n• Status, Severity & 0.0dB RF Styles"]
    end

    subgraph ReactGSAP["Client Execution Layer (src/components/spatial/viz/ — React 19 + GSAP)"]
        HOOK["usePacketOrchestrator.ts (~95 LOC)\n• Event-driven state (0 rAF setState!)\n• visibilitychange wall-clock prune\n• scopeKey map-switch reset"]
        LAYER["PacketFlowAnimationLayer.tsx (~155 LOC)\n• useGSAP(scope) + contextSafe\n• gsap.matchMedia() reduced-motion\n• 4-Phase gsap.timeline() per slot\n• MotionPathPlugin + strokeDashoffset\n• Live node-drag progress re-anchoring"]
    end

    PO -->|"Discrete VizPacketSlotDescriptor\n(spawn / evict / expire ONLY)"| HOOK
    HOOK --> LAYER
    GEO --> LAYER
    TOK --> LAYER
```

### 4.2 Reference GSAP 4-Phase Causal Timeline Blueprint (Zero React Re-Renders in Flight)

```tsx
// Inside PacketFlowAnimationLayer.tsx ("use client")
gsap.registerPlugin(MotionPathPlugin, useGSAP);

// Called once when a new VizPacketSlotDescriptor mounts (via contextSafe):
const spawnSlotTimeline = contextSafe((slot: VizPacketSlotDescriptor, nowMs: number) => {
  const groupEl = slotGroupRefs.current.get(slot.animationId);
  if (!groupEl || timelinesRef.current.has(slot.animationId)) return;

  const delaySec = Math.max(0, (slot.effectiveStartMs - nowMs) / 1000);
  const travelSec = slot.travelDurationMs / 1000;

  if (effectiveReducedMotion) {
    // Zero-motion static highlight indicator + deterministic TTL cleanup
    const dc = gsap.delayedCall(delaySec + slot.totalDurationMs / 1000, () => {
      timelinesRef.current.delete(slot.animationId);
      onSlotComplete(slot.animationId);
    });
    timelinesRef.current.set(slot.animationId, dc);
    return;
  }

  const trackEl = groupEl.querySelector<SVGPathElement>("[data-role='motion-track']")!;
  const linkEl = groupEl.querySelector<SVGPathElement>("[data-role='active-link']")!;
  const trailEl = groupEl.querySelector<SVGPathElement>("[data-role='comet-trail']")!;
  const headEl = groupEl.querySelector<SVGGElement>("[data-role='particle-head']")!;
  const srcRippleEl = groupEl.querySelector<SVGCircleElement>("[data-role='source-ripple']")!;
  const dstPulseEl = groupEl.querySelector<SVGCircleElement>("[data-role='dest-pulse']")!;

  const isUplink = slot.direction === "uplink";
  const arcLen = Number(trackEl.dataset.arcLen) || trackEl.getTotalLength();
  const trailLen = arcLen * 0.18;

  const tl = gsap.timeline({
    delay: delaySec,
    onComplete: () => {
      timelinesRef.current.delete(slot.animationId);
      motionTweensRef.current.delete(slot.animationId);
      onSlotComplete(slot.animationId);
    },
  });

  // Phase 1 (t = 0.00s): Source Emission Ripple (450ms) + Link Ramp (120ms)
  tl.fromTo(
    srcRippleEl,
    { attr: { r: minSrcR }, opacity: 0.95 },
    { attr: { r: maxSrcR }, opacity: 0, duration: 0.45, ease: "power2.out" },
    0
  ).fromTo(linkEl, { opacity: 0.4 }, { opacity: 1.0, duration: 0.12, ease: "none" }, 0);

  // Phase 2 (t = 0.12s): Directional Particle Head + Emerging/Retracting Comet Trail (750..1100ms)
  const motionTween = gsap.to(headEl, {
    duration: travelSec,
    ease: "sine.inOut",
    motionPath: {
      path: trackEl,
      align: trackEl,
      alignOrigin: [0.5, 0.5],
      autoRotate: isUplink ? true : 180,
      start: isUplink ? 0 : 1,
      end: isUplink ? 1 : 0,
    },
  });
  motionTweensRef.current.set(slot.animationId, motionTween);

  tl.set(headEl, { opacity: 1 }, 0.12)
    .add(motionTween, 0.12)
    .fromTo(
      trailEl,
      {
        opacity: 0.9,
        strokeDasharray: `${trailLen} ${arcLen + trailLen}`,
        strokeDashoffset: isUplink ? trailLen : -arcLen,
      },
      {
        strokeDashoffset: isUplink ? -arcLen : trailLen,
        duration: travelSec,
        ease: "sine.inOut",
      },
      0.12
    );

  // Phase 3 (t = ">"): Destination Gateway Arrival Pulse (480ms)
  tl.set([headEl, trailEl], { opacity: 0 }, ">")
    .fromTo(
      dstPulseEl,
      { attr: { r: minDstR }, opacity: 1.0 },
      { attr: { r: maxDstR }, opacity: 0, duration: 0.48, ease: "power2.out" },
      "<"
    );

  // Phase 4 (t = ">"): Calm Link Afterglow Decay (300ms)
  tl.to(linkEl, { opacity: 0, duration: 0.3, ease: "power1.inOut" }, ">");

  timelinesRef.current.set(slot.animationId, tl);
});
```

### 4.3 Live Production Cutover Safeguard: Avoiding Double-Deduplication with `SpatialRealtimeQueue`
During future post-acceptance cutover onto production `/network-map`, note that [`src/lib/spatial/realtimeQueue.ts`](../../clients/web-dashboard/src/lib/spatial/realtimeQueue.ts#L125-L257) (`SpatialRealtimeQueue`) **already** performs 3-key deduplication (`env:${event_id}`, `alert:${alert_id}`, `ref:${gateway_id}:${node_id}:${event_ref}`) on raw WSS `RealtimeEnvelope` messages. When cutting over `/network-map`:
- Either retire `SpatialRealtimeQueue`'s wave array in favor of `PacketOrchestrator` (keeping `extractAlertTriggeredPayload` & `extractGatewayStatusChangedPayload` as pure envelope parsers feeding `PacketOrchestrator.ingestPacket`), **or** pass validated `VizPacketEvent` records from a single ingestion point so `totalDuplicateDrops` is counted once and `seenKeys` memory is not duplicated across two parallel queues.

---

## Final Decision Gate Summary

1. **Do NOT discard Category A Domain Logic:** Retain `tokens.ts` (100%), `fixtures.ts` (100%), `buildVizLinks` / `computeCssToViewBoxScale` / `trimLineEndpoints` / static `<path d>` builders / 4-tier LOD / AABB label collision suppression in `geometry.ts` (~84%), and the contract-honest validation + 3-key dedup + lossless `VizTelemetryStats` + `MAX=24` burst eviction/coalescing core of `animationEngine.ts`.
2. **DO replace Category B Custom Animation Machinery with GSAP (`gsap@3.15.1` + `MotionPathPlugin` + `@gsap/react@2.1.2`):** Eliminate the 60Hz React `setSnapshot()` rAF loop in `usePacketAnimationEngine.ts`, delete `evaluateSlot()` / `step()` float interpolation in `animationEngine.ts`, and delete per-frame De Casteljau subpath slicing in `geometry.ts`.
3. **Proceed to Architecture Decision (`ADR-VIZ-002` Supersession) once Empirical GSAP PoC Metrics Confirm:**
   - `0` React re-renders per frame during active 24-packet flight (vs `60–120` renders/sec in custom engine),
   - `0` leaked GSAP tweens on component unmount & map switch,
   - `0.0 px` coordinate drift during `[0.5x..8.0x]` zoom/pan and smooth mid-flight trajectory tracking on live node drag,
   - `100%` lossless `totalAcceptedPackets` and `activeRxNodeKeys` accounting when `animationsEnabled === false`, `reducedMotion === true`, or `> 24` packets burst simultaneously.
