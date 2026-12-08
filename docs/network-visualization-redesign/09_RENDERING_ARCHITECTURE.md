# 09 — Frontend Rendering & State Architecture

- **Document Role:** Wave 2 Technical Rendering Architecture & Shared Core Blueprint (`AG-03 Frontend Architect`)
- **Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign`
- **Architecture Decision Records:**
  - [`decisions/ADR-VIZ-001-rendering-strategy.md`](decisions/ADR-VIZ-001-rendering-strategy.md)
  - [`decisions/ADR-VIZ-002-packet-animation-engine.md`](decisions/ADR-VIZ-002-packet-animation-engine.md)
  - [`decisions/ADR-VIZ-003-preview-isolation.md`](decisions/ADR-VIZ-003-preview-isolation.md)

---

## 1. Architectural Goals & Non-Regression Boundaries

1. **Zero Production Regression:** All 109 existing unit tests, ESLint 10 rules (`@typescript-eslint/no-explicit-any: "error"`), 18 Spatial REST endpoints, 8 Co-Map `409` conflict handlers, 124 `data-testid` selectors, and 25 Full-Stack CDP E2E scenarios (`E2E-01..25`) remain 100% untouched during design iteration.
2. **Zero New NPM Dependencies:** `package.json` remains frozen (`Next.js 16.4.5`, `React 19`, `TypeScript 5.7`, `Tailwind 3.4`, `lucide-react`, native `node --test --experimental-strip-types`).
3. **0.0px Coordinate Drift Across `[0.5×, 8.0×]` Zoom:** Floorplan image, vector links, active packet trajectories, and interactive DOM hit-targets co-register inside a single shared CSS affine transform stage (`translate3d(panX, panY, 0) scale(scale)`).
4. **Strict Separation of Concerns (4 Orthogonal State Planes):**
   - **Business & Device Topology State** (`VizMapMeta`, `VizGatewayModel`, `VizNodeModel`, `VizLinkModel`)
   - **Network & Telemetry Event Stream** (`VizPacketEvent` + lossless engine telemetry counters)
   - **Bounded Visual Animation Snapshot** (`VizAnimationFrameSnapshot`, capped at `MAX = 24` slots, `0` rAF ticks at idle)
   - **UI Selection, Hover & Viewport State** (`VizSelectionState`, `ViewportFrame`, LOD/display controls)

---

## 2. Module Topology & Dual-Consumer Architecture

```mermaid
flowchart TD
    subgraph PureCore["Pure TS Visualization Core (src/lib/spatial/viz/*.ts — DOM-free, .ts imports)"]
        C["contracts.ts\nUnified DTOs & VizConceptStageProps"]
        T["tokens.ts\nLight/Dark Tokens, Status, Severity, RSSI, Backdrop Filters"]
        G["geometry.ts\nCSS-to-ViewBox Scale, Trimming, De Casteljau Bezier, LOD & AABB Labels"]
        E["animationEngine.ts\nPacketAnimationEngine (3-Key Dedup, MAX=24 Slots, 4-Phase FSM)"]
    end

    subgraph ReactCore["Shared React Integration (src/components/spatial/viz/)"]
        H["usePacketAnimationEngine.ts\nSingle-rAF Hook (Idle Auto-Stop, visibilitychange, reducedMotion)"]
        CA["ConceptAStage (Minimal Signal Flow)"]
        CB["ConceptBStage (Curved Data Stream)"]
        CC["ConceptCStage (RF Radar Network)"]
    end

    subgraph Consumers["Decoupled Route Consumers"]
        P["/dev/network-visualization-preview\nIsolated Synthetic Fixture Workbench (0 API Writes, 0 WSS)"]
        M["/network-map (Future Post-Acceptance Cutover)\nPreserves 124 data-testid & 25 E2E Invariants"]
    end

    C --> T
    C --> G
    C --> E
    E --> H
    C --> CA & CB & CC
    T --> CA & CB & CC
    G --> CA & CB & CC
    H --> P
    CA & CB & CC --> P
    H -. "After Human Design Acceptance ONLY" .-> M
    CA & CB & CC -. "Selected Winner / Hybrid" .-> M
```

### 2.1 Node `--experimental-strip-types` Compatibility Rule
Because `npm test` executes `node --test --experimental-strip-types tests/*.test.ts` directly without Next.js/Webpack module resolution:
- Every module under `src/lib/spatial/viz/*.ts` is **100% JSX-free and DOM-free** (guarding any optional `Date.now` / `performance.now` cleanly via injectable `nowFn`).
- Every relative import inside `src/lib/spatial/viz/*.ts` uses **explicit `.ts` file extensions** (e.g., `import { computeNodeGatewayDistance2dM } from "../calibration.ts";`) and **never** uses `@/*` path aliases.

---

## 3. Co-Registered Layer Stack & Rendering Mechanics

Inside the affine stage (`width: frame.baseWidth`, `height: frame.baseHeight`, `transformOrigin: 0 0`, `transform: translate3d(panX, panY, 0) scale(scale)`), each concept renders co-registered sub-planes:

| Plane | Z-Order | Technology | Responsibility & Performance Optimization |
|---|---|---|---|
| **Backdrop Plane** | `z-10` | HTML `<img>` + optional scrim `<div>` | Floorplan image with non-destructive CSS filter (`resolveMapBackdropFilter`: `original \| muted \| dimmed`). `pointer-events: none`. |
| **Zone / Grid Context** | `z-20..30` | Inline `<svg viewBox="0 0 W H">` | Optional reference grid & planar spatial zones (`SpatialZone[]`). `pointer-events: none` during monitoring. |
| **Topology Link Plane** | `z-40` | Inline `<svg viewBox="0 0 W H">` | Trimmed straight segments (Concepts A, C) or quadratic Bezier arcs (Concept B), dual-stroke contrast casings on active/selected links, and collision-suppressed distance pills. `pointer-events: none`. |
| **Packet Animation Plane** | `z-50` | Inline `<svg viewBox="0 0 W H">` | Renders `<= 24` active 4-phase packet animations driven by `VizAnimationFrameSnapshot` (`sourceRippleProgress`, `travelProgress`, `trailStartProgress`, `destinationPulseProgress`, `decayProgress`). Unmounts/empties completely when `activeAnimations.length === 0`. |
| **Interactive Device Plane** | `z-60` | Positioned HTML `<button>` hit targets (`>=36px` Node, `>=40px` Gateway) + crisp inline SVG glyphs | Counter-scaled via `scale(1 / clampScale(frame.scale))` around `(xNorm * 100%, yNorm * 100%)`. Preserves keyboard `:focus-visible`, ARIA labels, and `<5.0px` click vs `>=5.0px` pointer-captured drag. |
| **Contextual Telemetry Plane** | `z-70` | Positioned HTML/SVG badges | Non-colliding top-slotted (`-18px`) or hover-isolated RF readout (`RSSI dBm · SNR dB · STALE`). `pointer-events: none`. |

---

## 4. Exact Vector & Screen-Space Geometry Solutions (`src/lib/spatial/viz/geometry.ts`)

### 4.1 Solving the Baseline `/ 700` Stroke Distortion Bug
Baseline `NetworkLinksLayer.tsx` estimated stroke thickness via `(map.image_width_px / 700) * 1.5 * invScale`, causing strokes to appear overly thick or hair-thin whenever container width differed from `700px` (e.g., `1280px` split-pane vs `1920px` fullscreen presentation).

Inside `SpatialViewport`, `imageWidthPx` viewBox units span `frame.baseWidth * frame.scale` screen CSS pixels. Therefore, the exact conversion factor is:

$$\text{viewBoxUnitsPerCssPx} = \frac{\text{imageWidthPx}}{\text{frame.baseWidth} \times \text{clamp}(\text{frame.scale},\ 0.5,\ 8.0)}$$

Multiplying any desired optical dimension (e.g., `1.2 CSS px` idle link, `2.4 CSS px` active link, `5.0 CSS px` particle radius, `18 CSS px` gateway perimeter trim) by `computeCssToViewBoxScale(...)` guarantees **exact optical pixel fidelity** across `800×600` images and `8192×8192` CAD plans alike.

### 4.2 Zero-Thrash De Casteljau Curved Comet Subpaths (Concept B)
Calling DOM `SVGPathElement.getTotalLength()` and `getPointAtLength()` inside a 60 FPS loop forces synchronous browser style/layout recalculation across up to 24 active curves per frame.

Instead, `geometry.ts` uses the **symmetric bilinear blossom (polar form) of De Casteljau subdivision** for a quadratic Bezier curve $B(t)$ with control points $(P_0, P_1, P_2)$:

$$\mathcal{B}[u, v] = (1 - u)(1 - v) P_0 + \bigl((1 - u)v + u(1 - v)\bigr) P_1 + u v P_2$$

For any trailing interval $[a, b] = [\text{trailStartProgress}, \text{travelProgress}] \subseteq [0, 1]$, the exact sub-curve is itself a single quadratic Bezier segment with control points:

$$Q_0 = \mathcal{B}[a, a], \qquad Q_1 = \mathcal{B}[a, b], \qquad Q_2 = \mathcal{B}[b, b]$$

`buildQuadraticSubpathD(traj, trailStartProgress, travelProgress)` emits `"M Q0.x Q0.y Q Q1.x Q1.y Q2.x Q2.y"` in **15 pure float64 arithmetic operations**—zero divisions, zero singularities as $a \to 1$, zero DOM queries, and `< 10^{-12}` geometric error!

### 4.3 Deterministic Screen-Space AABB Distance Label Suppression
`selectVisibleDistanceLinkKeys(candidates, options)` eliminates midpoint pill pileups in $O(N \log N + N \cdot K)$ time:
1. **`hover` mode:** Returns only `isSelectedOrHovered` links.
2. **`always` mode:** Returns all links (audit mode).
3. **`smart` mode:**
   - **Priority 0:** Always accepts `isSelectedOrHovered` links and registers their screen-space bounding boxes.
   - **Priority 1:** Accepts non-colliding `isActiveAnimation` calibrated links (up to 6).
   - **Priority 2 (LOD Tiers 1 & 2 only):** Filters out uncalibrated `—` labels and short chords (`< 68 CSS px`), sorts deterministically by descending `chordLengthCssPx` (tie-broken by `linkKey`), and greedily accepts pills that collide with neither device markers (`occupiedBoxesCssPx`) nor higher-priority pills up to the tier budget (`12` in Tier 1, `6` in Tier 2, `0` ambient in Tiers 3–4).

---

## 5. Unified Concept Stage Interface (`VizConceptStageProps`)

Every Wave 3 concept component (`ConceptAStage`, `ConceptBStage`, `ConceptCStage`) implements the identical `VizConceptStageProps` contract from `src/lib/spatial/viz/contracts.ts`:

- **Topology & Metadata:** `map: VizMapMeta`, `zones?: readonly SpatialZone[]`, `gateways: readonly VizGatewayModel[]`, `nodes: readonly VizNodeModel[]`, `links: readonly VizLinkModel[]`
- **Live Animation Snapshot:** `animationSnapshot: VizAnimationFrameSnapshot`
- **Interaction & Viewport State:** `selection: VizSelectionState`, `frame: ViewportFrame`, `toolMode?: SpatialToolMode`, `canDragNodes?: boolean`, `canDragGateways?: boolean`
- **Visual & Accessibility Controls:** `theme: VizThemeMode`, `mapBackdropMode?: VizMapBackdropMode`, `distanceDisplayMode: VizDistanceDisplayMode`, `showRfOverlay: boolean`, `showZoneOverlay?: boolean`, `animationsEnabled: boolean`, `reducedMotion: boolean`, `lodTierOverride?: VizLodTier | null`
- **Callbacks:**
  - `onSelectNode?: (nodeKey: string | null) => void`
  - `onSelectGateway?: (gatewayId: string | null) => void`
  - `onHoverNode?: (nodeKey: string | null) => void`
  - `onHoverGateway?: (gatewayId: string | null) => void`
  - `onFocusNode?: (nodeKey: string | null) => void`
  - `onNodeDrag?: (nodeKey: string, xNorm: number, yNorm: number) => void`
  - `onNodeDragCommit?: (nodeKey: string, xNorm: number, yNorm: number, expectedRevision?: number) => void`
  - `onGatewayDrag?: (gatewayId: string, xNorm: number, yNorm: number) => void`
  - `onGatewayDragCommit?: (gatewayId: string, xNorm: number, yNorm: number, expectedRevision?: number) => void`
  - `onNavigateNodeDetail?: (gatewayId: string, nodeId: number) => void`
  - `onNavigateGatewayDetail?: (gatewayId: string) => void`

Because all three concepts share `VizConceptStageProps`, the preview workbench can hot-swap between Concept A, Concept B, and Concept C **mid-packet-flight** while preserving viewport zoom/pan, node drag positions, selected device state, and in-progress packet animations seamlessly.
