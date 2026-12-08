# 11 — Visual Concepts Comparison & Unified Design Synthesis

- **Scope:** Comparative synthesis of **Concept A (`Minimal Signal Flow`)**, **Concept B (`Curved Data Stream`)**, and **Concept C (`RF Radar Network`)** built on the approved **Option B Hybrid GSAP Architecture** (`PacketOrchestrator` + `GsapPacketFlowLayer` with `gsap@3.15.1` / `MotionPathPlugin` / `@gsap/react@2.1.2`).
- **Source Specifications:**
  - [`11A_CONCEPT_A_MINIMAL_SIGNAL_FLOW.md`](11A_CONCEPT_A_MINIMAL_SIGNAL_FLOW.md) (`ConceptAStage.tsx`, `conceptAMeta.ts`)
  - [`11B_CONCEPT_B_CURVED_DATA_STREAM.md`](11B_CONCEPT_B_CURVED_DATA_STREAM.md) (`ConceptBStage.tsx`, `conceptBMeta.ts`)
  - [`11C_CONCEPT_C_RF_RADAR_NETWORK.md`](11C_CONCEPT_C_RF_RADAR_NETWORK.md) (`ConceptCStage.tsx`, `conceptCMeta.ts`)

---

## 1. Shared Architectural Foundation (Zero-Drift & Zero-60Hz Re-Render)

All three concepts implement [`VizConceptStageProps`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts) wrapped in `React.memo` and share the same non-destructive data/motion guarantees:

1. **Calm Idle, Telemetry-Only Motion:** Zero pixels move when `activeSlots.length === 0` (no ambient pulsing LEDs, no rotating radar sweeps, no marching-ants dashes, and zero synthetic RF coverage discs).
2. **Contract-Honest Event Semantics (`ADR-0004`):** Live uplinks visualize Gateway-RX ingested `ALERT_TRIGGERED` events (`direction: "uplink"`), never fabricating air-interface TX start timestamps or promoting `WAITING`/`OFFLINE` nodes to `ONLINE`.
3. **100.0% Geometric Parity with `GsapPacketFlowLayer`:** Each concept uses identical `computeCssToViewBoxScale(imageWidthPx, baseWidth || 900, scale || 1)` and endpoint trimming (`11 CSS px` at Nodes, `16 CSS px` at Gateways) so L04 resting links and L06 travelling GSAP particles superpose with `0.00 px` deviation across `[0.5×, 8.0×]` zoom.
4. **Imperative 24-Slot GSAP Pool:** Packet flight runs via GSAP timelines over 24 pre-allocated SVG slots with **0 React re-renders per animation frame**, `contextSafe` live-drag `reanchorNode`/`reanchorGateway`, `visibilitychange` wall-clock pruning, and `gsap.matchMedia()` `prefers-reduced-motion` static directional indicators.
5. **Zero-Shadow Industrial Chrome & Non-Colliding Vertical Slotting:** Flat `94–95%` opaque pills (`0px` drop-shadow, `0px` blur) eliminate the baseline `L07`/`L05` collision by anchoring `nodeCode` downward (`+13..+15px`) and valid RF telemetry upward (`-15..-17px`), suppressing empty `— · —` badges and strictly preserving `0.0 dB` SNR.

---

## 2. Side-by-Side Concept Comparison Matrix

| Dimension | Concept A — `Minimal Signal Flow` | Concept B — `Curved Data Stream` | Concept C — `RF Radar Network` |
|---|---|---|---|
| **Concept ID & `flowStyle`** | `concept-a` · `minimal-straight` | `concept-b` · `curved-stream` | `concept-c` · `rf-radar-wavefront` |
| **Primary Persona** | 24/7 Industrial Control-Room Shift Operator (ANSI/ISA-101 HPHMI) | Executive NOC Wall Presentation, Live Demos, Multi-GW Corridors | RF Field Engineer, Spectrum Telemetry, Commissioning & Fault Triage |
| **L03 Planar Zones** | `0.08` fill, `1.0px` dashed (`5 3`) perimeter, top-left vertex corner label | `0.09` fill, `1.2px` solid architectural perimeter, rounded pill header | `0.07` fill, `1.0px` perimeter + `6px` L-shaped corner fiducial ticks + uppercase mono sector tag |
| **L04 Link Geometry** | Straight trimmed Euclidean hairlines (`1.2px` @ `0.36` online; `1.0px` `3 4` @ `0.24` offline) | Deterministic Quadratic Bezier (`curvatureFactor=0.16`, `1.35px` @ `0.38`; `4 4` @ `0.24` offline) + tangent midpoint chevrons (`t=0.5`) | Straight trimmed RF bearing vectors (`1.15px` @ `0.32`; `2 3` @ `0.22` offline) + `3px` perpendicular range-gate tick notches `14px` from terminals |
| **L04 RF Tint & Focus Isolation** | Unrelated links dim to `0.15`; connected/active links elevate to `2.1px` + `4.1px` surface under-casing | Unrelated curves dim to `0.14`; active/focused flow chains elevate to `2.3px` + `4.5px` surface under-casing | `showRfOverlay` or hover/active tints bearings by RSSI tier (`strong/moderate/weak`) over `+2px` casing; unrelated dim to `0.14` |
| **L04 Distance Pills** | `10px` tabular pill, `11px` perpendicular normal offset from chord midpoint | `10.5px` rounded capsule at exact Bezier apex `B(0.5)` + `11px` convex outward normal offset | `10px` `2px`-cornered mono tag `11px` perpendicular from midpoint; combines `142.5m \| -76dBm` when hovered/selected |
| **L05 Node Marker Anatomy** | `18 / 15 / 13px` flat geometric ISA-101 disc (`36×36px` hit box): solid emerald+dot (`ONLINE`), hollow amber+dot (`WAITING`), red+`×` (`HANDSHAKE_FAIL`), muted hollow (`OFFLINE`) | `20 / 16 / 14px` layered concentric **Transponder Disc** (`36×36px` hit box) + outer bezel **bearing pip along $B'(0)$** pointing toward Gateway | `22 / 17 / 15px` **RF Telemetry Reticle** (`36×36px` hit box): `r=4.5px` status core + outer `r=9px` **3-segment `96°` RSSI quality arcs** (`3/3`, `2/3`, `1/3` lit) |
| **L05 Gateway Hub Anatomy** | `32×32px` **Rounded Square (`rx=6px`)** inside `42×42px` hit box; tower/concentrator glyph + corner mode LED + `gatewayId` plate | `34×34px` **Dual-Plate Squircle (`rx=10px`)** inside `42×42px` hit box; recessed inner well + concentric wave glyph + `gatewayId` capsule | `36×36px` **Pointy-Top Hexagon (`R=18px`)** inside `44×44px` hit box; 4 cardinal azimuth ticks + dipole glyph + `-22px` mode micro-tag (`ACT`/`AUT`/`FLT`/`OFF`) |
| **L05 Channel 3 Selection** | `+4px` offset `2px` `--color-interactive` ring | `+4px` `--color-interactive` orbit ring with 2 opposing axis ticks | `+4px` **4-corner tactical reticle brackets (`⌜ ⌝ ⌞ ⌟`)** in `--color-interactive` |
| **L06 GSAP 4-Phase Motion** | Single `1.5px` source ring → straight fading tail + `4.5px` circular specular bead → rounded-square GW perimeter pulse → calm decay | Dual soft source ring → curved Bezier tapering comet trail + tangent-rotated capsule/droplet particle (`autoRotate`) → dual squircle GW pulse → decay | Directional RF emission arc → straight beam + tangent-rotated **curved RF wavefront crest `((`** (`autoRotate`) → hexagonal GW RX lock-on pulse → decay |
| **L06 Reduced-Motion Fallback** | Static `2.4px` severity link + midpoint chevron + static endpoint rings (`0` tweens) | Static highlighted Bezier arc + tangent chevron at `t=0.5` + static endpoint rings (`0` tweens) | Static `2.4px` bearing vector + directional bracket `❯` + static hex/reticle lock frames (`0` tweens) |

---

## 3. Node & Gateway Marker Anatomy Details

All three concepts strictly separate **Channel 1 (Connection Status)**, **Channel 2 (RF Activity / Signal Quality)**, and **Channel 3 (UI Selection / Hover / Focus)** so transient hover or packet events never overwrite persistent health state:

- **Hit-Target Accessibility:** Every Node marker renders inside a `36×36px` transparent `<button data-spatial-interactive="true">` and every Gateway renders inside a `42×42px` (Concepts A/B) or `44×44px` (Concept C) `<button data-spatial-interactive="true">`, counter-scaled by `computeMarkerCounterScale(frame.scale)` across `[0.5×, 8.0×]` zoom.
- **Redundant Color-Blindness Encoding:** Status is never color-only:
  - `ONLINE`: solid filled active emerald core (with center pinpoint in A/B).
  - `WAITING`: hollow amber ring + center dot.
  - `HANDSHAKE_FAIL`: critical red core with `×` cross (A/C diamond-cross) or diagonal split fault slash (B).
  - `OFFLINE` / `UNSYNCED` / `UNKNOWN`: muted hollow/dashed ring at reduced opacity.
- **Ambient RF Readout Without Text Clutter (Concept C Differentiator):** Concept C encodes RSSI margin directly into three `96°` circular SVG arcs (`buildCircularArcPathD`, `24°` gaps): `3/3` emerald (`>= -85 dBm`), `2/3` amber (`-105..-86 dBm`), `1/3` red (`< -105 dBm`), or muted hairline (`stale`/`missing`). Operators can scan link margin across 100 nodes without enabling text badges.

---

## 4. Progressive Disclosure & Density LOD (`1 → 100+` Nodes)

All three concepts resolve `lodTier = lodTierOverride ?? resolveVizLodTier(nodes.length, frame.scale)` and share the same non-colliding vertical label clearance (`+13..+15px` below for `nodeCode`, `-15..-17px` above for valid `formatRfTelemetryBadge` when `showRfOverlay` is enabled):

| Density Preset (at `1.0×` zoom) | LOD Tier | Visual Footprint (A / B / C) | `nodeCode` & RF Capsule Visibility | `smart` Distance Pills (`selectVisibleDistanceLinkKeys`) |
|---|---|---|---|---|
| **1 – 15 Nodes** | **Tier 1** | `18 / 20 / 22 px` | Ambient on all nodes (RF only when finite RSSI/SNR exists) | Up to `12` collision-free calibrated + active + hover/select |
| **16 – 35 Nodes** | **Tier 2** | `18 / 20 / 22 px` | Progressive: hover, selected, focused, or active RX only | Up to `6` collision-free calibrated + active + hover/select |
| **36 – 65 Nodes** | **Tier 3** | `15 / 16 / 17 px` | Progressive: hover, selected, focused, or active RX only | Hover, selected, or active packet only (`0` ambient) |
| **66 – 100+ Nodes** | **Tier 4** | `13 / 14 / 15 px` | Progressive: hover, selected, focused, or active RX only | Hover, selected, or active packet only (`0` ambient) |

Zooming into dense maps (`>= 2.2×` / `>= 4.0×`) dynamically promotes the LOD tier via `resolveVizLodTier`, progressively revealing local node codes and distance pills in the inspected bay.

---

## 5. Light, Dark & Arbitrary Floorplan Contrast Strategy

1. **Non-Destructive L01 Backdrop Modes (`original | muted | dimmed`):** `resolveMapBackdropFilter` applies CSS desaturation/luminance adjustments strictly to the `<img>` floorplan element, preventing bright white CAD uploads from glaring in Dark theme (`#0B1220`) while keeping L04–L07 crisp at 100% contrast.
2. **Contrast Casings & Halos:** Every marker includes a `2px` outer `tokens.markerHalo` ring; elevated/active links in all three concepts paint a `+2.0..+2.2 CSS px` `tokens.linkCasingStroke` under-stroke behind the colored trajectory.
3. **Flat High-Opacity Instrument Pills:** All distance, zone, node-code, and RF tags use `94–95%` opaque surface fill, `1px` crisp border, and `0px` box-shadow / `0px` backdrop blur.

---

## 6. Comparative Strengths & Trade-Offs for Human Design Selection

| Criterion | Concept A (`Minimal Signal Flow`) | Concept B (`Curved Data Stream`) | Concept C (`RF Radar Network`) |
|---|---|---|---|
| **Best Use Case** | 24/7 factory shift monitoring; minimal eye fatigue over 8–12h shifts | Executive NOC wall screens, stakeholder demos, linear/corridor maps with collinear nodes | RF site surveys, link-margin troubleshooting, mixed-RSSI industrial deployments |
| **Visual Clarity at 50–100 Nodes** | **Highest idle quietness** — straight minimal hairlines minimize crossing visual weight | Curved arcs fan apart collinear nodes cleanly, though dense central hubs carry more arc sweep | **Highest information density without text** via 3-segment RSSI arcs; slightly richer marker silhouette |
| **Geometry vs Distance Honesty** | Straight chords mirror true Euclidean 2D layout directly | Curvature (`0.16`) separates overlapping vectors gracefully while apex pill reports true calibrated 2D distance | Straight bearing vectors + range-gate ticks emphasize direct line-of-sight azimuth |
| **Live Motion Readability** | Cleanest high-contrast dot + tail; unmistakable P0/P1 emergency pop | Most fluid, modern presentation feel (`autoRotate` droplet + tapering comet trail) | Distinct RF physics feel (`((` curved wavefront crests + hex RX lock-on) with zero fake range rings |

**Decision Readiness:** All three concepts are ready for interactive side-by-side comparison on `/dev/network-visualization-preview` across `1 | 10 | 25 | 50 | 100` nodes, Light/Dark themes, and live/auto-demo packet streams so the human owner can select a preferred direction (or hybridize elements) before any promotion to production `/network-map`.
