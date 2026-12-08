# 11C — Concept C: "RF Radar Network" Design & Implementation Specification

- **Concept ID:** `concept-c` (`CONCEPT_C_META` / `conceptCMeta`)
- **Flow Style:** `flowStyle="rf-radar-wavefront"` on shared 24-slot `GsapPacketFlowLayer` (Option B Hybrid GSAP Core)
- **Operational Persona:** RF Field Engineer · Spectrum Telemetry · Tactical Commissioning & Fault Triage
- **Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign`
- **Owned Files:**
  - `clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/conceptCMeta.ts`
  - `clients/web-dashboard/src/components/spatial/viz/concepts/concept-c/ConceptCStage.tsx`
  - `docs/network-visualization-redesign/11C_CONCEPT_C_RF_RADAR_NETWORK.md`

---

## 1. Design Thesis & Scientific Honesty Contract

**RF Radar Network** delivers an industrial RF commissioning and diagnostics instrument tailored to LoRa P2P Event-Only networks (`ADR-0004` Pure CAD + CSMA/CA MAC V2, Gateway Continuous RX 24/7). It communicates link margin, bearing geometry, and Gateway-RX uplink wavefronts across **1 to 100+ nodes** in both Light and Dark floorplans while enforcing strict RF truthfulness:

1. **Zero Fake Coverage Circles or Heatmaps:** Indoor `920–923 MHz` propagation is governed by reinforced concrete, machinery, and multipath fading. Concept C never draws static radar range rings, omnidirectional coverage discs, or fabricated signal heatmaps around Gateways or Nodes.
2. **Idle Is Calm; Motion Is Telemetry:** Zero pixels animate when no packets are in flight. No rotating radar sweeps, no pulsing idle LEDs, no marching-ants dashes.
3. **Zero Ornamental Blur / Zero Chrome Shadow:** Zero `<feGaussianBlur>`, zero `drop-shadow`, zero `backdrop-filter: blur`. Contrast over arbitrary floorplans is achieved purely with crisp geometric contrast casings (`markerHalo`, `linkCasingStroke`) and 95%-opaque flat surface instrument tags.
4. **0.0 dB SNR & `STALE` Precision:** Telemetry formatting routes strictly through `formatRfTelemetryBadge` (`typeof snrDb === "number" && Number.isFinite(snrDb)`), preserving `0.0 dB` and `· STALE` flags without falsy coercion.

---

## 2. Co-Registered Layer Stack & 100.0% Hybrid GSAP Core Alignment

`ConceptCStage` (`React.memo`, implementing `VizConceptStageProps`) renders inside `<div ref={stageRef} data-testid="viz-stage-concept-c" data-concept-id="concept-c" className="relative w-full h-full select-none overflow-visible">`:

| Layer | Z-Index | Implementation & Pixel-Parity Invariant |
|---|---|---|
| **L01 Base Map** | `z-10` | `<img>` (`w-full h-full block object-fill pointer-events-none`) with `resolveMapBackdropFilter(mapBackdropMode ?? "original", theme)` applied **strictly** to the map image (plus non-destructive scrim when `muted`/`dimmed`). |
| **L03 Planar RF Sector Zones** | `z-20` | Inline SVG (`viewBox="0 0 imageW imageH"`): `0.07` translucent sector fill, `1.0 CSS px` crisp perimeter, `6 CSS px` L-shaped corner fiducial ticks, and uppercase monospace sector code with halo backing. Rendered when `showZoneOverlay !== false && zones?.length`. |
| **L04 RF Bearing Vectors** | `z-30` | Inline SVG (`viewBox="0 0 imageW imageH"`): straight vectors trimmed to **`11 CSS px`** (Node reticle) and **`16 CSS px`** (Gateway hexagon apothem) via `trimLineEndpoints` + `computeCssToViewBoxScale(imageW, baseW, zoomScale)` — **100.0% identical** to `GsapPacketFlowLayer.tsx`. Features perpendicular range-gate tick notches `14 CSS px` inward from each endpoint. Idle bearings render beneath highlighted bearings. |
| **L04 Ambient Callouts** | `z-45` | Collision-suppressed (`selectVisibleDistanceLinkKeys`) `2px`-cornered monospace instrument tags (`10px font-mono tabular-nums`, `95%` surface fill, `1px` border + `2px` RSSI accent edge), offset `11 CSS px` perpendicular to bearing midpoint. |
| **L05 Interactive Devices** | `z-50` | Counter-scaled (`computeMarkerCounterScale(frame.scale)`) `<button data-spatial-interactive="true">` hit targets (`36×36px` Nodes, `44×44px` Gateways) hosting inline-SVG 3-Segment RSSI Reticles and Pointy-Top Hexagon RF Concentrator Hubs + non-colliding vertical monospace tags. |
| **L06 GSAP RF Wavefront Layer** | `z-55` | Shared imperative `<GsapPacketFlowLayer flowStyle="rf-radar-wavefront" ... />` (`pointer-events-none`, 24 pre-allocated SVG slots, **0 React 60Hz re-renders**). |
| **L07 Focused Technical Readouts** | `z-65` | Elevated hovered/selected callouts combining calibrated distance and RSSI (`142.5m \| -76dBm`), guaranteed legible above neighboring markers and active wavefronts. |

### Exact Geometric Parity with `GsapPacketFlowLayer` (`flowStyle="rf-radar-wavefront"`)

| Geometric Parameter | `GsapPacketFlowLayer.tsx` | `ConceptCStage.tsx` | Drift |
|---|---|---|---:|
| Scale conversion | `computeCssToViewBoxScale(w, frame.baseWidth \|\| 900, frame.scale \|\| 1)` | Identical call & fallback | `0.00 px` |
| Node endpoint trim | `11 * vbPerCss` | `NODE_TRIM_CSS_PX = 11 * vbPerCss` (`22px` reticle outer radius = `11px`) | `0.00 px` |
| Gateway endpoint trim | `16 * vbPerCss` | `GATEWAY_TRIM_CSS_PX = 16 * vbPerCss` (pointy-top hex `R = 18px` apothem = `15.59px`) | `0.00 px` |
| Gateway hexagon orientation | `buildHexPoints(dx, dy, 18 * vb)` (`i * 60 - 30` deg, pointy-top) | `buildPointyHexPoints(0, 0, 18.0)` (`i * 60 - 30` deg, pointy-top) | `0.00°` |
| Source emission start radius | `srcArc` at `14 * 0.85 = 11.9 CSS px` aimed along bearing | Node reticle outer halo `r = 11.0 CSS px` | Clears reticle cleanly |

---

## 3. Visual Grammar & Orthogonal 3-Channel State Encoding

### 3.1 Node Marker — 3-Segment Circular RSSI Arc Reticle (`viz-node-${nodeKey}`)

Inside a `36×36px` interactive hit-target, the inline SVG reticle scales by density LOD (`22px` at Tiers 1–2, `17px` at Tier 3, `15px` at Tier 4) while separating semantics into three non-colliding channels:

1. **Channel 1 — Persistent Connection Status (Inner Core `r = 4.5px`):**
   - `ONLINE`: Solid emerald filled disc.
   - `WAITING`: Hollow amber ring (`1.7px` stroke) + center pinpoint (`r = 1.6px`).
   - `HANDSHAKE_FAIL`: Critical filled diamond (`5.0px` vertex radius) with high-contrast internal `×` cross.
   - `OFFLINE` / `UNSYNCED` / `UNKNOWN`: Muted slate dashed hollow ring (`stroke-dasharray="2.2 1.5"`).
2. **Channel 2 — Ambient RSSI Margin (Outer `r = 9.0px` 3-Segment Ring) & Transient RX Rim:**
   - Constructed from three precomputed `96°` circular arcs (`buildCircularArcPathD(0, 0, 9, angle, 96)` at `-90°`, `30°`, `150°`) separated by exact `24°` azimuth gaps (`3 × 96° + 3 × 24° = 360°`) over an outer `r = 11px` surface contrast halo.
   - `strong` (`>= -85 dBm`): `3 / 3` segments lit in `stateActive`.
   - `moderate` (`-105..-86 dBm`): `2 / 3` segments lit in `stateWarning`, 3rd muted.
   - `weak` (`< -105 dBm`): `1 / 3` segment lit in `stateCritical`, 2 muted.
   - `stale` / `missing`: Fine muted hairline segments (dashed when `stale`).
   - Active packet flight adds a crisp outer `r = 12.4px` severity rim without altering the inner status core.
3. **Channel 3 — UI Selection / Hover / Focus (`+4px` Tactical Reticle Brackets):**
   - Crisp 4-corner orthogonal brackets (`⌜ ⌝ ⌞ ⌟`) in `--color-interactive` over a contrast halo backing, framing the reticle at `+4px` offset.

### 3.2 Gateway Marker — Precision Hexagon RF Concentrator Hub (`viz-gw-${gatewayId}`)

- `36×36px` pointy-top hexagon (`R = 18px`) centered in a `44×44px` interactive `<button>`.
- Layered outer surface contrast casing (`R = 19.6px`), `2px` status-coded perimeter (dashed when `OFFLINE`), subtle inner concentrator chamber, 4 cardinal azimuth tick marks (`N/E/S/W`), and custom inline-SVG dipole antenna transceiver core.
- **Mode Micro-Tag** slotted above (`-22px`): `ACT` / `AUT` / `FLT` / `OFF` (plus `BST` / `RCV`) with status pip.
- **Gateway ID Tag** slotted below (`+22px`): monospace `gatewayId` badge.
- **Active Hexagonal Energy Rim** (`R = 20.6px`) colored by highest active packet severity whenever `activeGatewayIds.has(gw.gatewayId)`.

### 3.3 Calm Idle vs RF-Aware Bearing Vectors

- **Calm Idle (`showRfOverlay = false`):** `1.15 CSS px` technical slate bearing (`0.32` opacity; `2 3` dot-dash at `0.22` opacity for `OFFLINE`/`UNSYNCED`/`UNKNOWN`), gently attenuated by LOD at 50–100 nodes.
- **RF Overlay (`showRfOverlay = true`):** Tints bearings by `resolveRssiQualityTokens(link.rssiDbm, link.rfStale, theme)` over a `+2 CSS px` surface contrast under-stroke.
- **Hovered / Selected / Active Link:** Elevated onto the top SVG group (`1.9–2.15 CSS px` RF-tinted stroke over `+2 CSS px` contrast casing). Unrelated vectors dim to **`0.14` opacity** during node or gateway inspection.

---

## 4. Density LOD Scaling (`1 → 100` Nodes) & Non-Colliding Labels

| Density / LOD Tier | Reticle Size | Node Code Tag (`+15px` below) | RF Telemetry Tag (`-17px` above, `showRfOverlay=true`) | Distance Callouts (`smart` mode) |
|---|---:|---|---|---|
| **Tier 1 (`1..15` nodes or deep zoom)** | `22 px` | Visible on all nodes | Visible on nodes with valid RSSI/SNR (`0.0 dB` safe) | Up to 12 collision-free + focused/active |
| **Tier 2 (`16..35` nodes)** | `22 px` | Hover / Select / Focus / Active-RX | Hover / Select / Focus / Active-RX | Up to 6 collision-free + focused/active |
| **Tier 3 (`36..65` nodes)** | `17 px` | Hover / Select / Focus / Active-RX | Hover / Select / Focus / Active-RX | Hover / Select / Active-RX only |
| **Tier 4 (`66..100+` nodes)** | `15 px` | Hover / Select / Focus / Active-RX | Hover / Select / Focus / Active-RX | Hover / Select / Active-RX only |

Vertical slotting guarantees zero tag overlap: RF tag bottom sits `17px` above center (clearing both the `11px` reticle and `15px` tactical bracket), while node code top sits `15px` below center.

---

## 5. Pointer Interaction & Live GSAP Trajectory Re-Anchoring

Both Nodes (`canDragNodes`) and Gateways (`canDragGateways`) implement a deterministic pointer gesture state machine:

- **Click (`< 5.0 CSS px`):** Fires `onSelectNode` / `onSelectGateway` without mutating coordinates; double-click triggers `onNavigateNodeDetail` / `onNavigateGatewayDetail`.
- **Drag (`>= 5.0 CSS px`):** Projects client coordinates against `stageRef.current.getBoundingClientRect()` (inheriting zoom/pan automatically), clamps to `[0.01, 0.99]`, calls `onNodeDrag` / `onGatewayDrag` + `packetFlowRef?.current?.reanchorNode` / `reanchorGateway` live (plus post-commit `useEffect` flush so in-flight GSAP wavefronts re-anchor against fresh coordinates with zero drift), and commits via `onNodeDragCommit` / `onGatewayDragCommit` on `pointerup`.
- **Escape / Pointer Cancel:** Immediately restores original `(origXNorm, origYNorm)`, re-anchors active GSAP paths, suppresses synthetic click, and cleans up pointer capture & window listeners.
