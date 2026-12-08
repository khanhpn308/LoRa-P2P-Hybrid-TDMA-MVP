# 07 — Design Direction & Concept Visual Briefs

- **Document Role:** Wave 2 Unified Design Direction & Concept Differentiation Charter (`AG-04 Design Director`)
- **Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign`
- **Branch:** `experiment/542-network-viz-redesign`
- **Governing Authorities:**
  - [`clients/DESIGN.md`](../../clients/DESIGN.md) v2.0 (Minimalist Industrial · Inter · Industrial Blue & Slate · Zero-Shadow Chrome · Canvas-Only Motion)
  - [`docs/adr/0004-pure-cad-csma-ca-mac.md`](../adr/0004-pure-cad-csma-ca-mac.md) (Event-Driven CAD + CSMA/CA MAC V2, Gateway Continuous RX 24/7)
  - [`04_REPOSITORY_DISCOVERY.md`](04_REPOSITORY_DISCOVERY.md), [`05_BASELINE_ASSESSMENT.md`](05_BASELINE_ASSESSMENT.md), [`06_UI_REFERENCE_RESEARCH.md`](06_UI_REFERENCE_RESEARCH.md)

---

## 1. Core Design Thesis: `Industrial × Modern × Minimal × Real-time Telemetry`

The LoRa Spatial Network Map is an operational control-room instrument for **event-driven industrial fault monitoring**, not a consumer marketing graphic or an abstract graph editor. Across 8-to-12-hour shifts, operators monitor 10 to 100+ battery-powered LoRa sensor nodes pinned to real CAD blueprints, architectural plans, and facility floorplans.

Our redesign synthesizes four complementary design pillars:

1. **Industrial (ANSI/ISA-101 Ergonomics & Truthfulness):**
   - *"Calm by default, unmistakable on fault."* Healthy topology recedes into quiet structural Slate so genuine threshold-violation uplinks (`ALERT_TRIGGERED`) command instant peripheral detection.
   - Every visual mark corresponds to backend-verified state. The frontend never fabricates radio propagation coverage, never infers liveness from silence, and never misrepresents a UI alert acknowledgment as an over-the-air packet.
2. **Modern (Vector Precision & Kinetic Causality):**
   - Crisp geometric silhouettes, optical stroke invariance across `0.5×–8.0×` zoom, and fluid 60 FPS directional motion (`Node → Gateway`) inspired by `deck.gl TripsLayer`, `Flowmap.gl`, and `React Flow` SVG edge choreography—executed cleanly without heavy WebGL dependencies.
3. **Minimal (Zero-Shadow Discipline & Progressive Disclosure):**
   - Application chrome remains 100% flat (`.card-zero-shadow`, `1px` structural borders, `0px` decorative drop shadows).
   - Inside the map canvas, visual noise is systematically eliminated: compact `16–22px` node cores replace bulky `28px` icon circles, and overlapping midpoint distance/RF pill piles yield to density-aware Level-of-Detail (LOD) progressive disclosure.
4. **Real-time Telemetry (Causal Event Storytelling):**
   - When a sensor wakes from deep sleep, runs CAD/CSMA-CA, and delivers an `UP_EVENT` (`0x41`) to a Gateway, the operator sees the complete causal story in `~1.7–2.0s`: **Source Node Emission → Directional Link Transit → Gateway Ingestion Pulse → Calm Decay**.

---

## 2. Anti-Clutter & Ergonomic Principles (Mandatory Across All Concepts)

Every concept implemented on the shared visualization core MUST enforce seven hard anti-clutter laws:

### 2.1 Idle Is Calm; Motion Is Telemetry
- **Rule:** When zero packets are in flight, **zero pixels move** on the map canvas.
- **Prohibited:** Continuous idle blinking, "breathing" healthy green LEDs, ambient rotating radar sweeps, or perpetual marching-ants dashes on idle links.
- **Why:** Perpetual motion induces alarm fatigue within minutes and masks genuine fault bursts.

### 2.2 Zero Fake RF Coverage Circles or Propagation Heatmaps
- **Rule:** Never draw omnidirectional translucent "coverage radius" discs or synthetic Wi-Fi-style heatmaps around Gateways or Nodes.
- **Why:** Indoor sub-GHz LoRa propagation (`920–923 MHz` VN920) is governed by reinforced concrete, steel machinery, and multipath fading. Circular coverage rings mislead field engineers and directly violate [`clients/DESIGN.md` §7](../../clients/DESIGN.md#L251).

### 2.3 Zero Ornamental Blur Filters or Chrome Glow
- **Rule:** Never apply `<feGaussianBlur>`, CSS `filter: drop-shadow(...)`, glassmorphism (`backdrop-filter: blur`), or neon bloom to application chrome or high-count SVG elements.
- **Allowed Canvas Accent:** Inside the map canvas only, active packet particles and transient ripples may use clean **concentric geometric strokes** at controlled alpha (`0.18–0.32` opacity) to achieve crisp luminance contrast at zero GPU filter cost.

### 2.4 Strictly Orthogonal 3-Channel State Encoding
Baseline `DeviceMarkersLayer.tsx` overloaded border color for connection status, hover state, and RX activity simultaneously—hiding whether a hovered node was `ONLINE` or `HANDSHAKE_FAIL`. All redesigned concepts separate device state into **three non-colliding visual channels**:

| Semantic Dimension | Dedicated Visual Channel | Invariant |
|---|---|---|
| **1. Persistent Connection Status** (`ONLINE`, `WAITING`, `HANDSHAKE_FAIL`, `OFFLINE`/`UNSYNCED`/`UNKNOWN`) | **Marker Core Fill + Inner Ring Geometry** (redundant color + shape pattern for color-vision deficiency) | Never overwritten or obscured by pointer hover, selection, or transient packet waves. |
| **2. Transient RF Uplink Activity** (`ALERT_TRIGGERED` 4-phase wave + 10s `RX` recency) | **Outer Perimeter Wave + Link Particle + Gateway Arrival Pulse** (colored by packet severity: `P0` Critical, `P1` Warning, `P2/P3` Interactive Blue) | Never mutates persistent `NodeStatus` (`OFFLINE`/`WAITING` nodes remain visually `OFFLINE`/`WAITING` at their core). |
| **3. UI Selection, Hover & Focus** (`selectedNodeKey`, `hoveredNodeKey`, `focusedNodeKey`, `selectedGatewayId`) | **Offset Concentric Selection Frame (`+4px` gap)** + **Focus-Isolation Link Dimming** (unrelated idle links recede to `~16%` opacity) | Clearly synchronizes Map Canvas ↔ Right-Hand `NetworkNodeListPanel` without colliding with core status or severity waves. |

### 2.5 Arbitrary Floorplan Contrast Resilience
- User-uploaded floorplans (`PNG/JPEG/WebP`) range from blinding white AutoCAD sheets to dark architectural renders and saturated facility photographs.
- Every marker, active link, and label pill carries an **outer contrast casing/halo** (`--color-surface` / theme halo) and pairs with an optional **non-destructive Layer 01 Backdrop Filter (`Original | Muted | Dimmed`)** so topology stays WCAG 2.2 AA legible over any image.

### 2.6 Density-Aware Progressive Disclosure (`10 → 100+` Nodes)
- Baseline collision defects—where Layer 07 RF pills (`translate(-50%, 22px)`) stamped directly onto Layer 05 `N-001` badges and Layer 04 rendered midpoint distance boxes on every wire—are eliminated via **unified vertical label slotting** (Node code below marker; RF telemetry above marker or inside unified hover callout) and **screen-space AABB collision suppression**.

### 2.7 Zoom-Invariant Optical Precision (`0.5× – 8.0×`)
- SVG strokes and trim radii compute exact viewBox scaling from `imageWidthPx / (frame.baseWidth * frame.scale)` (`computeCssToViewBoxScale`), fixing the baseline `/ 700` stroke distortion bug across small screenshots and `8192px` blueprints alike.

---

## 3. Differentiated Concept Visual Briefs

While all three concepts consume the exact same `VizConceptStageProps`, `PacketAnimationEngine`, semantic tokens, and `[0, 1]` coordinate math, they are **not superficial color swaps**. Each concept embodies a distinct visual grammar tailored to a concrete operational persona so human reviewers can evaluate genuine trade-offs in `/dev/network-visualization-preview`.

---

### 3.1 Concept A — `Minimal Signal Flow` *(Industrial Control-Room Operations)*

- **Design Ethos:** High-Performance HMI (ANSI/ISA-101) meets modern Swiss technical diagramming (Synergy Codes / Cilium Hubble). Maximum signal-to-noise ratio for 24/7 factory shift monitoring.
- **Marker Anatomy:**
  - **Node (`18px` visual core / `36×36px` hit box):** Compact circular precision target: `1.5px` outer contrast halo → `2px` neutral/status structural rim → `10px` status core (`ONLINE` solid green; `WAITING` hollow amber ring + center pinpoint; `HANDSHAKE_FAIL` critical red ring + internal cross bar; `OFFLINE` muted slate hollow ring). Zero internal `<Cpu>` clutter.
  - **Gateway (`32×32px` rounded-square `6px` radius / `40×40px` hit box):** Flat architectural concentrator tile with `2px` `--color-state-connected` border (`--color-state-offline` dashed when offline), crisp `15px` transceiver glyph, corner operational mode pip (`ACTIVE`/`AUTONOMOUS` green, `RECOVERY`/`BOOTSTRAP` amber, `FAULT` critical), and pinned monospace ID plate (`GW-01`).
- **Link Geometry:**
  - **Trimmed Straight Euclidean Hairlines:** Clipped cleanly to Node (`11px`) and Gateway (`18px`) perimeters so lines never bleed through hollow offline cores.
  - Idle online links: `1.2 CSS px` solid neutral Slate (`36%` opacity). Offline links: `1.0 CSS px` fine `3 4` dashed Slate (`24%` opacity). Selected/active links: `2.2 CSS px` solid with `4.2 CSS px` contrast under-casing.
- **4-Phase Motion Choreography:**
  1. *Source Ripple (`450ms`):* Single crisp `1.5px` circular ring expanding `10px → 22px` around the Node core.
  2. *Packet Flow + Trail (`750–1100ms`):* High-contrast `4.5px` circular energy bead with a crisp straight tapered comet tail (`~16%` of chord length) gliding straight from Node perimeter to Gateway perimeter.
  3. *Gateway Pulse (`480ms`):* Tight rounded-square frame expansion (`32px → 44px`, `1.8px` stroke) locking onto the Gateway silhouette.
  4. *Calm Decay (`300ms`):* Energized straight link eases smoothly back to `1.2px` neutral Slate.
- **Information Hierarchy:**
  - Cleanest idle canvas. Distance pills use `Smart` greedy collision suppression (`<= 12` non-overlapping calibrated links in Tier 1; hover/selected/active-only in Tiers 3–4). Node labels sit compactly below the core in Tier 1–2 and auto-hide into hover/active focus above 35 nodes.

---

### 3.2 Concept B — `Curved Data Stream` *(Modern Dynamic Topology & Presentation)*

- **Design Ethos:** Fluid origin-destination flow cartography (`Flowmap.gl` + `deck.gl TripsLayer` + Ubiquiti UniFi topology polish). Separates fan-in Star-of-Stars links visually and excels in live executive/client demonstrations (`PresentationOverlay`).
- **Marker Anatomy:**
  - **Node (`20px` visual core / `36×36px` hit box):** Layered modern telemetry disc: outer surface contrast halo → `20px` `--color-surface` platter with `1.5px` status-tinted rim → centered `9px` status jewel core (with geometric status pattern preserved for `WAITING`/`HANDSHAKE_FAIL`/`OFFLINE`).
  - **Gateway (`34×34px` layered squircle `10px` radius / `40×40px` hit box):** Concentrator hub featuring a subtle tinted inner well (`--color-sidebar-selected`), dual concentric frame, crisp radio core icon, and pill-shaped Gateway header badge.
- **Link Geometry:**
  - **Deterministic Quadratic Bezier Arcs:** Each `Node → Gateway` link curves along a bounded perpendicular control offset (`curvatureFactor = 0.16`, deterministic sign seeded by `nodeKey` so bundled corridor nodes fan gracefully into their Gateway instead of stacking collinearly, while keeping arc length within `~2%` of physical Euclidean distance).
  - Active/hovered arcs render a smooth `2.4 CSS px` dual-cased curve while unrelated arcs dim to `15%` opacity.
- **4-Phase Motion Choreography:**
  1. *Source Ripple (`450ms`):* Concentric dual-ring soft halo (`11px → 25px` outer + `10px → 17px` inner ring, zero blur filter).
  2. *Packet Flow + Curved Comet Trail (`750–1100ms`):* Exact **De Casteljau quadratic Bezier subpath** (`buildQuadraticSubpathD(traj, trailStartProgress, travelProgress)`) rendering a curved, tapered multi-layer comet tail topped by a `5px` specular leading head (`2px` surface inner pinpoint) that follows the arc curvature at 60 FPS with zero DOM layout queries.
  3. *Gateway Pulse (`480ms`):* Expanding squircle ripple (`34px → 48px`) + subtle inner core luminance pulse on arrival.
  4. *Calm Decay (`300ms`):* Curved arc afterglow settles smoothly back into its resting neutral trajectory.
- **Information Hierarchy:**
  - Distance pills anchor precisely at the **quadratic Bezier curve apex (`t = 0.5`)** rather than the straight chord midpoint, naturally staggering labels across parallel fan-in links! Hovering a link or node reveals a sleek unified pill (`N-004 · 38.2 m · -79 dBm`).

---

### 3.3 Concept C — `RF Radar Network` *(RF Engineering Telemetry & Directional Wave)*

- **Design Ethos:** Precision RF commissioning & field-diagnostics instrument (inspired by `MeshMonitor`, Grafana Node Graph segmented `arc__*` rings, and `otolis` packet-driven telemetry—strictly **without** fake 360° coverage circles or idle radar sweeps).
- **Marker Anatomy:**
  - **Node (`20px` reticle core + `26px` segmented RF telemetry arc / `36×36px` hit box):**
    - Inner `10px` core encodes persistent Connection Status (`ONLINE`, `WAITING`, `HANDSHAKE_FAIL`, `OFFLINE`).
    - Outer **`270°` 3-segment circular RF Quality Arc** encodes live RSSI health directly around the node perimeter (`3/3` solid green segments for `Strong >= -85 dBm`; `2/3` amber segments for `Moderate -85..-105 dBm`; `1/3` critical red segment for `Weak < -105 dBm`; fine dashed slate arc when `STALE` or missing). Engineers read network-wide RF link margin at 50–100 nodes **with zero floating text overlap**!
  - **Gateway (`36×36px` precision hexagon / `42×42px` hit box):** Distinct 6-sided SVG concentrator hub with cardinal reticle tick marks, mode indicator ring, center transceiver glyph, and technical monospace ID/channel tag.
- **Link Geometry:**
  - **Technical Vector Paths with Gateway Anchor Ticks:** Trimmed straight vector lines featuring a subtle `6px` perpendicular alignment tick near the Gateway perimeter.
  - When `showRfOverlay` (Layer 07) is active, idle links subtly adopt muted RF-tier stroke encoding (solid active/warning/critical tint at `45%` opacity, dashed when `rfStale`); when `showRfOverlay` is off, links remain neutral technical hairlines (`1.2px`).
- **4-Phase Motion Choreography:**
  1. *Source Wavefront (`450ms`):* **Directional `80°` Sector Wavefront Arcs**—two crisp SVG circular arcs oriented specifically along the `Node → Gateway` azimuth angle $\theta$ (`12px → 26px`), communicating directed uplink transmission toward the Gateway without implying fake omnidirectional room coverage.
  2. *Packet Flow + Segmented RF Burst (`750–1100ms`):* Oriented **directional chevron/diamond vector pulse** (`6px`, rotated to link azimuth $\theta$) followed by a **3-segment quantized telemetry dash train** stepping smoothly along the vector path.
  3. *Gateway Hex Lock-On (`480ms`):* Precision hexagonal perimeter lock-on ring (`36px → 50px`) + cardinal reticle flash confirming Gateway packet ingestion.
  4. *Calm Decay (`300ms`):* Vector path returns cleanly to baseline technical hairline.
- **Information Hierarchy:**
  - Maximizes dense-network diagnostic value: segmented node arcs carry ambient RF tier semantics at all densities, while hovering/selecting a node opens a structured tabular engineering readout (`DIST 42.5 m | RSSI -82 dBm | SNR +8.5 dB | FRESH`).

---

## 4. Concept Differentiation Summary Matrix

| Visual / Functional Axis | Concept A — `Minimal Signal Flow` | Concept B — `Curved Data Stream` | Concept C — `RF Radar Network` |
|---|---|---|---|
| **Primary Operational Persona** | 24/7 Shift Operator (Control Room) | Executive / Live Demo / Multi-GW Overview | RF Field Engineer / Commissioning & Triage |
| **Node Marker Anatomy** | `18px` minimalist ring-and-core dot | `20px` modern surface platter + jewel core | `20px` reticle core + `26px` 3-segment `270°` RF arc |
| **Gateway Hub Silhouette** | `32px` Rounded Square (`rx=6px`) + corner pip | `34px` Layered Squircle (`rx=10px`) + tinted well | `36px` Precision Hexagon + cardinal reticle ticks |
| **Link Path Geometry** | Trimmed Straight Euclidean hairline | Bounded Perpendicular Quadratic Bezier arc | Trimmed Straight Technical Vector + GW tick |
| **Phase 1: Source Emission (`450ms`)** | Single crisp circular ring (`10→22px`) | Dual concentric soft halo (`11→25px`, no blur) | Directional `80°` wavefront sector arcs aimed at GW |
| **Phase 2: Transit + Trail (`750–1100ms`)** | `4.5px` dot + straight tapered tail | `5px` specular head + De Casteljau curved comet tail | Rotated directional chevron/diamond + 3-dash RF train |
| **Phase 3: Gateway Arrival (`480ms`)** | Rounded-square perimeter lock pulse | Squircle expansion wave + inner well flash | Hexagonal perimeter lock-on ring + tick flash |
| **Phase 4: Calm Decay (`300ms`)** | Linear opacity ease to `1.2px` neutral | Curved arc afterglow decay to resting Bezier | Vector path reset to technical hairline |
| **Ambient RF Encoding (L07)** | Clean top-slotted pill (Tier 1) / hover pill | Unified curved-apex / hover telemetry badge | Zero-text `270°` 3-segment node arc + optional link tint |
| **Distance Pill Anchor** | Straight chord midpoint `(0.5)` | Quadratic Bezier apex `B(0.5)` (auto-staggers fan-in) | Offset technical vector callout |
| **`prefers-reduced-motion` Static State** | `2.5px` straight severity line + midpoint `▸` + rings | `2.5px` curved severity arc + apex `▸` + rings | `2.5px` vector + azimuth chevron bracket + hex lock |
