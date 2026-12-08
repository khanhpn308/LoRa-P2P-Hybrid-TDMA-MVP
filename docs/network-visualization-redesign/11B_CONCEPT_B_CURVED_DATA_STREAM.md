# 11B — Concept B: Curved Data Stream (Hybrid GSAP Core Specification)

- **Document Role:** Wave 3 Concept B Design & Implementation Specification (`AG-06 Concept B Designer & Implementer`)
- **Concept ID:** `concept-b` · **Flow Style:** `curved-stream`
- **Target Operational Persona:** Executive NOC Wall Presentation · Live Client Demonstrations · Multi-Gateway Corridor Facilities
- **Aesthetic Anchor:** Modern Technology · Dynamic · `Flowmap.gl` + `deck.gl TripsLayer` Vector Cartography harmonized with [`clients/DESIGN.md`](../../clients/DESIGN.md) v2.0 (Zero-Shadow Chrome, Industrial Blue & Slate, Light/Dark Parity)
- **Owned Implementation Files:**
  - [`clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/conceptBMeta.ts`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/conceptBMeta.ts)
  - [`clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx`](../../clients/web-dashboard/src/components/spatial/viz/concepts/concept-b/ConceptBStage.tsx)

---

## 1. Visual Identity & Architectural Differentiation

**Curved Data Stream** gives operators and executives instant directional comprehension across dense star-of-stars LoRa networks without sacrificing ANSI/ISA-101 calm-state ergonomics:

| Visual Axis | Concept B (`Curved Data Stream`) Implementation | Why It Differs From Concepts A & C |
|---|---|---|
| **Link Geometry (L04)** | Deterministic Quadratic Bezier arcs (`curvatureFactor = 0.16`, `seedKey = link.linkKey`) trimmed to `11 CSS px` (Node) and `16 CSS px` (Gateway), with subtle tangent-aligned midpoint directional chevrons (`t = 0.5`). | Unlike Concept A's straight Euclidean hairlines and Concept C's straight RF vectors, bounded Bezier curvature naturally fans apart collinear corridor nodes. |
| **Node Marker (L05)** | Layered concentric **Transponder Disc** (`20px` Tier 1–2, `16px` Tier 3, `14px` Tier 4 inside a fixed `36×36px` hit-target): outer surface halo → platter disc → status bezel ring → redundant status core + **outer-bezel directional bearing pip pointing along the initial curve tangent $B'(0)$ toward its parent Gateway**. | Distinct from Concept A's flat minimalist ring-dot and Concept C's `270°` 3-segment RSSI radar arc. |
| **Gateway Hub (L05)** | `34×34px` **Dual-Plate Squircle Network Hub** (`rx = 10px` super-ellipse inside a `42×42px` hit-target): outer contrast halo, outer structural frame, recessed tinted inner well, symmetric concentric wave-hub glyph, corner operational badge dot, energized reception ring, and rounded `gatewayId` capsule. | Distinct from Concept A's `32px` rounded-square tile and Concept C's `36px` precision hexagon. |
| **Distance Pills (L04)** | Anchored at the exact **Quadratic Bezier apex $B(0.5)$ + `11 CSS px` convex outward normal offset** (`94%` opaque rounded capsule, `10.5px` tabular monospace), governed by `selectVisibleDistanceLinkKeys`. | Staggers parallel fan-in distance labels automatically without stamping pills on top of links or markers. |
| **Telemetry Capsules (L07)** | Dedicated top-most plane (`z-[60]`): `nodeCode` rounded capsule `+14px` below node; `showRfOverlay` capsule `-16px` above node featuring a `3×10px` **left vertical RSSI-tier color bar** + `0.0 dB`-safe `formatRfTelemetryBadge`. | Strictly non-colliding vertical slotting; hovered/selected readouts always float above neighboring markers and passing packet trails. |

---

## 2. 0.0px Geometric Alignment With Shared `GsapPacketFlowLayer`

`ConceptBStage` delegates all 60 FPS packet flight to the shared 24-slot imperative [`GsapPacketFlowLayer.tsx`](../../clients/web-dashboard/src/components/spatial/viz/GsapPacketFlowLayer.tsx) (`flowStyle="curved-stream"`), guaranteeing **0 React re-renders per animation frame** and **0.000px geometric deviation** between L04 resting curves and L06 travelling comet streams:

| Parameter | `GsapPacketFlowLayer` (`curved-stream`) | `ConceptBStage` (L04 Curves) | Alignment Proof |
|---|---|---|---|
| **ViewBox Scale** | `computeCssToViewBoxScale(w, frame.baseWidth \|\| 900, frame.scale \|\| 1)` | Identical `computeCssToViewBoxScale` call | Identical optical pixel mapping `[0.5×, 8.0×]` |
| **Endpoint Trim** | `startTrim = 11 * vbPerCss`, `endTrim = 16 * vbPerCss` (uplink) | `CONCEPT_B_NODE_TRIM_CSS_PX = 11`, `CONCEPT_B_GATEWAY_TRIM_CSS_PX = 16` | Exact identical `trimLineEndpoints` output |
| **Curve Formula** | `computeCurvedTrajectory(x1, y1, x2, y2, linkKey, 0.16)` | `computeCurvedTrajectory(x1, y1, x2, y2, link.linkKey, CONCEPT_B_CURVATURE_FACTOR)` (`0.16`) | Byte-for-byte identical `M x1 y1 Q cx cy x2 y2` SVG path `d` |
| **Initial Bearing Pip** | N/A | $\theta_0 = \operatorname{atan2}(c_y - y_1,\ c_x - x_1)$ (`B'(0)`) | Bezel pip points tangentially directly into the start of the Bezier arc |
| **Apex Chevron & Pill** | `midX = curved.apexX`, `midY = curved.apexY` | `apex = 0.25*P0 + 0.5*P1 + 0.25*P2`, tangent `B'(0.5) = P2 - P0`, normal offset `11 CSS px` convex | Chevron rides tangent to the curve; pill floats cleanly outside the bend |

### Mid-Flight Drag Re-Anchoring
When an operator drags a Node (`>= 5.0 CSS px` pointer movement, clamped `[0.01, 0.99]`):
1. `ConceptBStage` invokes `onNodeDrag(nodeKey, xNorm, yNorm)` and `packetFlowRef?.current?.reanchorNode(nodeKey)` immediately.
2. A synchronous `useLayoutEffect([nodes])` re-invokes `reanchorNode(nodeKey)` right after React commits the updated `nodes` prop into `GsapPacketFlowLayer`, eliminating 1-frame stale-ref lag during live drags.
3. Pressing `Escape` (or `pointercancel`) aborts the drag and smoothly restores original `(origXNorm, origYNorm)` coordinates and GSAP trajectories.
4. Movements `< 5.0 CSS px` trigger clean click selection (`onSelectNode`) without drag jitter; double-click triggers `onNavigateNodeDetail(gatewayId, nodeId)`.

---

## 3. Orthogonal 3-Channel State Encoding & Focus Isolation

Concept B enforces strict non-colliding visual channels so connection status, RF activity, and UI selection never overwrite one another:

1. **Channel 1 — Persistent Connection Status (Inner Transponder Core + Bezel Ring):**
   - `ONLINE`: Luminous emerald jewel core with inner contrast pinpoint + solid bezel ring.
   - `WAITING`: Surface-filled amber ring-core with center pinpoint + solid amber bezel ring.
   - `HANDSHAKE_FAIL`: Critical red split fault core with crisp diagonal slash + red bezel ring + dashed red idle arc.
   - `OFFLINE` / `UNSYNCED` / `UNKNOWN`: Muted slate hollow ring + dashed bezel (`0.78` opacity) + delicate `4 4` dashed idle arc (`0.24` opacity).
2. **Channel 2 — Transient RF Uplink Activity (`activeNodeKeys` / `activeGatewayIds`):**
   - Severity-colored (`P0_EMERGENCY`..`P3_NORMAL` via `compareSeverityPriority`) outer concentric energy halo ring around active nodes (`r + 2.4px` primary + `r + 5.2px` secondary geometric ring, zero blur) and energized reception squircle ring around active Gateways.
   - Paired with GSAP's 4-phase `curved-stream` timeline: dual-ring source emission → auto-rotated teardrop comet + 26% fading trail → dual-layer squircle arrival pulse → calm decay.
3. **Channel 3 — UI Selection, Hover & Focus Isolation (`selection`):**
   - Crisp `+4px` `--color-interactive` orbit ring with **2 opposing horizontal axis ticks** around highlighted nodes (and outer orbit squircle with vertical axis ticks around highlighted Gateways).
   - **Flow Chain Illumination:** Highlighting any Node or Gateway dims unrelated resting curves to `0.14` opacity (and dims unrelated nodes to `0.62`), while elevating connected curved arc(s) to a second paint pass at `2.3 CSS px` interactive blue backed by a `+2.2 CSS px` (`4.5 CSS px` total) surface contrast under-casing stroke.

---

## 4. Density Scalability (`1 → 100` Nodes) & Light/Dark Parity

| Density Preset (at `1.0×` zoom) | Resolved LOD Tier | Node Core / Hit Box | Idle Curved Arcs | Midpoint Chevrons | Apex Distance Pills (`smart`) | Node Code & RF Capsules |
|---|---|---|---|---|---|---|
| **1 – 15 Nodes** | **Tier 1** | `20px` / `36×36px` | `1.35px` @ `0.38` (`0.24` offline) | Visible (`>= 46px` chord, `0.45` alpha) | Up to `12` non-colliding + hover/active | Ambient `nodeCode` (`+14px`) & valid RF (`-16px`) |
| **16 – 35 Nodes** | **Tier 2** | `20px` / `36×36px` | `1.25px` @ `0.34` (`0.22` offline) | Visible (`>= 46px` chord, `0.41` alpha) | Up to `6` non-colliding + hover/active | Progressive: hover / select / focus / active-RX only |
| **36 – 65 Nodes** | **Tier 3** | `16px` / `36×36px` | `1.10px` @ `0.28` (`0.18` offline) | Visible (`>= 46px` chord, `0.33` alpha) | Hover / select / active-wave only | Progressive: hover / select / focus / active-RX only |
| **66 – 100+ Nodes** | **Tier 4** | `14px` / `36×36px` | `0.95px` @ `0.22` (`0.14` offline) | Hidden at idle (shown on focus chain) | Hover / select / active-wave only | Progressive: hover / select / focus / active-RX only |

- **Zoom-In Promotion:** Zooming into a dense 100-node floorplan (`>= 2.2×` or `>= 4.0×`) automatically promotes LOD tiers via `resolveVizLodTier(nodes.length, frame.scale)` while `computeMarkerCounterScale` keeps all marker silhouettes and pill typography optically invariant.
- **Arbitrary Floorplan Contrast:** Every color resolves through `getVizThemeTokens(theme)` with outer `markerHalo` casings, dual-stroke active link casings, `94%` opaque flat capsules (`0px` blur, `0px` shadow), and non-destructive `resolveMapBackdropFilter(mapBackdropMode, theme)` applied strictly to L01 `<img>` (+ optional L01 scrim).
- **Reduced Motion & Idle Calmness:** Zero pixels move when `activeSlots.length === 0`. Under `reducedMotion === true` or OS `prefers-reduced-motion: reduce`, `GsapPacketFlowLayer` runs `0` motion tweens and renders static high-contrast curved severity indicators.

---

## 5. Verification Checklist

- [x] `ConceptBStage` wrapped in `React.memo`, implementing `VizConceptStageProps` with `data-testid="viz-stage-concept-b"` and `data-concept-id="concept-b"`.
- [x] Strict zero `any` (`@typescript-eslint/no-explicit-any: "error"`).
- [x] 100% alignment with `GsapPacketFlowLayer` `flowStyle="curved-stream"` (`curvatureFactor = 0.16`, `seedKey = link.linkKey`, trim `11px` / `16px`).
- [x] Full pointer-capture `<5.0 CSS px` click vs `>=5.0 CSS px` drag, live `reanchorNode`, `onNodeDragCommit`, `Escape` cancel, and double-click navigation.
- [x] `npx eslint src/components/spatial/viz/concepts/concept-b/` and `npx tsc --noEmit` verified EXIT `0`.
