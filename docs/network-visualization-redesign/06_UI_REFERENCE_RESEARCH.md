# 06 — UI/UX Reference Research & Visual Pattern Synthesis

- **Document Role:** Phase 1 External Reference Verification, Pattern Inventory & Concept Brief Inputs
- **Author:** AG-02 UI/UX Research Agent (`ux-researcher`)
- **Worktree:** `.worktrees/wt-542-viz-redesign` (Branch: `experiment/542-network-viz-redesign`)
- **Target System:** LoRa P2P Event-Only MVP — `/network-map` 7-Layer Spatial Network Visualization (`clients/web-dashboard`, Next.js 16 + React 19 + TypeScript + Tailwind + SVG/CSS/Canvas)
- **Design System Authority:** [`clients/DESIGN.md`](../../clients/DESIGN.md) v2.0 (Minimalist Industrial · Inter · Industrial Blue & Slate · Zero-Shadow Chrome · Canvas-Only Animations)
- **Protocol & Data Authority:** [ADR-0004 Pure CAD + CSMA/CA MAC](../adr/0004-pure-cad-csma-ca-mac.md) & [`realtimeQueue.ts`](../../clients/web-dashboard/src/lib/spatial/realtimeQueue.ts) (Gateway Continuous RX 24/7, event-driven uplink `ALERT_TRIGGERED`, bounded `MAX_ACTIVE_ANIMATIONS = 24`, no downlink RF waves, no fake coverage circles)

---

## Executive Summary

This research evaluates **12 external references** — all **8 required initial sources** plus **4 high-caliber industrial/networking benchmarks** (Ubiquiti UniFi Topology/InnerSpace, Grafana Node Graph & Canvas Panels, Cilium Hubble UI, and ANSI/ISA-101 High-Performance HMI) — and maps every applicable pattern directly onto the existing 7-layer floorplan overlay architecture in `clients/web-dashboard/src/components/spatial/`.

### Key Research Takeaways
1. **Motion Is Telemetry — Idle Must Be Calm:** Both `otolis/Meshtastic-Network-Dashboard` (*"Motion is telemetry. Idle is still. No ambient perpetual pulsing."*) and ANSI/ISA-101 (*"Grey first, color second"*) converge on the same industrial ergonomics principle: when idle links and markers stay quiet and neutral, genuine LoRa fault-uplink packets command immediate peripheral attention without inducing alarm fatigue.
2. **Pure SVG + GPU-Composited CSS (with Optional Canvas2D Fallback) Beats Heavy WebGL/Graph Libraries:** Our `/network-map` renders **10–100 static/draggable devices** co-registered over an arbitrary user-uploaded floorplan (`PNG/JPEG/WebP`) inside an existing affine stage (`translate3d(panX, panY, 0) scale(scale)`). Heavy WebGL engines (`deck.gl`, `flowmap.gl`) or layout-engine graphs (`React Flow`) introduce unnecessary bundle/runtime complexity and break our co-registered DOM/SVG hit-testing (`<5.0px` click vs `>=5.0px` CAS drag). Instead, we should adopt their **visual grammar** (React Flow's path-following SVG particles, `TripsLayer`'s fading comet trail, Flowmap's gentle directional arcs) using lightweight native SVG + CSS/rAF.
3. **Three Orthogonal Visual Channels Prevent State Collisions:** Current `DeviceMarkersLayer.tsx` conflates hover/selection, connection status, and RX activity on overlapping ring/border styles. Separating **Core Fill/Dot** (Connection Status), **Transient Outer Wave/Particle** (RF Event Activity), and **Crisp Selection Frame** (UI Hover/Focus) eliminates visual ambiguity across both Light and Dark themes.
4. **Progressive Disclosure & Dual-Stroke Contrast Solve Arbitrary Floorplans:** User-uploaded maps range from white CAD blueprints to dark satellite photos and multicolored factory layouts. Combining a **outer casing/halo stroke** on links and markers, **smart density-based suppression** of distance and RF pills above 15–20 nodes, and an optional **non-destructive Base Map Dim/Desaturate control** preserves WCAG 2.2 AA readability across all backgrounds.

---

## 1. Verified Reference Matrix

> **Access Verification Honesty Statement:** All URLs were probed directly via standard HTTP requests without attempting to bypass any WAF, Cloudflare, or anti-bot challenge. Where a URL returned an anti-bot/deferred response (Dribbble HTTP 202), it is recorded transparently and supplemented with publicly indexed documentation from the same author/ecosystem. Open-source licenses were verified directly via GitHub repository metadata API.

### 1.1 Initial 8 Reference Sources

| # | Source & URL | Access Status | License (Verified) | Visual Pattern & Architecture | Strengths | Limitations / Risks for Our App | Applicable Patterns for LoRa Spatial Map |
|---|---|---|---|---|---|---|---|
| 1 | **Network Topology Mapper — Synergy Codes**<br>`https://dribbble.com/shots/26605027-Network-topology-mapper` | **HTTP 202 (JS/WAF Gated)** — No raw HTML title returned; not bypassed. Supplemented via Synergy Codes public portfolio & open-source **Overflow UI** / React Flow architecture docs. | Proprietary design shot (Synergy Codes Overflow UI companion is OSS) | Enterprise node-link topology diagramming: crisp flat card/icon nodes, clean orthogonal/curved edge routing, restrained neutral idle canvas, focused inspector drawer. | High visual polish, clear hierarchy between hub/infrastructure vs leaf devices, minimal chrome clutter, strong light-mode legibility. | Built for abstract graph editors (React Flow / GoJS) with card-sized nodes (`120–200px` wide) that would completely obscure a physical factory floorplan. | Adopt **clean hub-vs-leaf geometric hierarchy**, crisp `1px` structural borders matching `.card-zero-shadow`, and restrained neutral idle edges. Reject oversized card-nodes on floorplan. |
| 2 | **Meshtastic Network Dashboard (`otolis`)**<br>`https://github.com/otolis/Meshtastic-Network-Dashboard` | **HTTP 200 (Accessible)** — Verified GitHub repo & `README.md` (`pushed: 2026-04-18`, `0 stars`, TypeScript). | **None (`license: null`)** — All rights reserved; **do not copy code**, study design concepts only. | D3 force-directed abstract mesh graph, dark HUD aesthetic. Maps Role→color, SNR→glow intensity, Status→border style (solid online / dashed amber stale / dashed red offline). | Exceptional motion philosophy: **"Motion is telemetry. Idle is still. When a packet traverses the mesh, its hop path animates a signal line edge-by-edge and pulses the nodes along the way. No ambient perpetual pulsing."** Message row selection highlights path on graph. | Abstract force-directed graph (not floorplan-pinned); dark-only HUD with neon glow violates our Light-first `DESIGN.md` zero-glow chrome; scaling radius by throughput distorts spatial accuracy. | Adopt **"Idle is still / Motion is telemetry"** rule, edge-to-destination pulse choreography, dashed/muted offline border encoding, and **bidirectional list ↔ map link highlight** on hover/selection. |
| 3 | **MeshMonitor — Interactive Maps**<br>`https://meshmonitor.org/features/maps`<br>(`Yeraze/meshmonitor`) | **HTTP 200 (Accessible)** — Verified full Maps documentation & GitHub metadata (`747 stars`, TypeScript). | **BSD-3-Clause** (Permissive OSS) | Geographic interactive map (Leaflet / MapLibre GL) for LoRa Meshtastic/MeshCore nodes. Distinct role glyphs for infrastructure (Router tower, Base station) vs standard pins + corner badges for leaf roles. | **Orthogonal channel separation** (v4.15.2): fill conveys SNR quality while outline/accent conveys node identity synced with sidebar row so signals never collide. Solid active vs faded inactive markers. Dedicated Traceroute paths & link quality overlays. | Outdoor geographic tile paradigm with 5-color rainbow SNR fills (`Green/Yellow/Orange/Red/Gray`) which can clash with our strict `DESIGN.md` semantic palette and arbitrary indoor CAD floorplans. | Adopt **role-differentiated marker silhouette** (tower/hub glyph for Gateway vs compact dot/ring for Node), **solid active vs faded inactive** opacity semantics, and **orthogonal fill vs outline** encoding. |
| 4 | **Mesh Radar**<br>`https://meshradar.pl/` | **HTTP 200 (Accessible)** — Verified live Polish Meshtastic map shell & public `meshradar.io` telemetry docs. | Proprietary live web service (no OSS license) | Live dark-mode Carto basemap plotting LoRa nodes & passive SX1302 concentrator packet flows with compact live counters (`Aktywne 1h`, `Aktywne 24h`, `Pakiety 1h`), SF/preset filter pills (`Long*`, `Medium*`, `Short*`), and SNR sorting. | Clean dark-basemap contrast where bright packet arcs pop immediately against desaturated map tiles; crisp compact HUD filter pills for switching node/link views and sorting by SNR/recency. | Dark-only Carto basemap cannot assume control over user-uploaded bright white CAD blueprints; regional multi-hop mesh topology differs from our Star-of-Stars (`Node → Gateway`) MAC V2 architecture. | Adopt **low-contrast desaturated base map aesthetic** (via optional non-destructive Dim/Desaturate toggle on Layer 01) and concise RF-filter/SNR inspection patterns. |
| 5 | **Flowmap.gl**<br>`https://flowmap.gl/docs/intro/`<br>(`flowmapblue/flowmap.gl`) | **HTTP 200 (Accessible)** — Verified official docs & GitHub metadata (`144 stars`, TypeScript). | **Apache-2.0** (Permissive OSS) | WebGL `deck.gl` origin-destination flow layer supporting thousands of geographic flows, zoom-based location clustering, 40+ dark/light palettes, and optional animated directional particles along tapered/curved flow paths. | Clear **directional legibility** via subtle curvature and tapered/animated flow lines; built-in Light & Dark mode palettes; hover isolates origin/destination flows while dimming unrelated edges. | Heavy WebGL (`deck.gl` + `luma.gl`) dependency designed for 10,000+ geo-projected lat/lon flows; overkill and mismatched for 10–100 normalized `[0,1]` floorplan points. | Adopt **subtle curved directional arcs** (Concept B), **hover focus-isolation** (dim non-hovered links to 20–30% opacity when inspecting a node), and explicit Light/Dark flow palettes. |
| 6 | **React Flow — Animated SVG Edge**<br>`https://reactflow.dev/ui/components/animated-svg-edge`<br>(`xyflow/xyflow`) | **HTTP 200 (Accessible)** — Verified official UI component docs & GitHub metadata (`39,313 stars`, TypeScript). | **MIT** (Permissive OSS) | Pure SVG edge animation pattern attaching custom SVG particle shapes (`<circle>`, chevrons, packets) to a path via SMIL `<animateMotion>` / `animateMotionProps` along any SVG `<path>` (straight or Bezier). | **Zero WebGL**, razor-sharp vector crispness at any zoom (`0.5×–8.0×`), effortless support for arbitrary custom SVG particle geometries, directly composable inside our existing SVG `Layer 04`/`Layer 06`. | React Flow's full canvas runtime manages its own viewport/node store, which would conflict with our custom `SpatialViewport.tsx` + `expected_revision` CAS drag-and-drop. Note also SMIL `<animateMotion>` pauses awkwardly with CSS `prefers-reduced-motion` unless conditionally unmounted in React. | **Directly adopt the SVG path-motion technique** (using CSS `offset-path` / `stroke-dashoffset` or controlled SVG `<animateMotion>` gated by `reducedMotion`) inside `SignalAlertLayer.tsx` without importing React Flow. |
| 7 | **deck.gl — TripsLayer**<br>`https://deck.gl/docs/api-reference/geo-layers/trips-layer`<br>(`visgl/deck.gl`) | **HTTP 200 (Accessible)** — Verified official API reference (`currentTime`, `fadeTrail`, `trailLength`, `widthMinPixels`, `capRounded`) & GitHub metadata (`14,873 stars`). | **MIT** (Permissive OSS) | Time-parameterized GPU path renderer drawing moving directional pulses with smooth alpha-fading tails (`fadeTrail: true`, configurable `trailLength`, `capRounded: true`, `widthMinPixels`). | The gold standard for **directional packet motion aesthetics**: a bright rounded leading head followed by a short, smoothly decaying tail conveys direction of travel in a single static frame even without arrowheads. | Requires WebGL2 context, `float32` relative timestamps, and geographic projection — unnecessary heavyweight dependency for `<= 24` concurrent SVG/Canvas animations. | **Adopt the `fadeTrail` comet-tail visual model** in pure SVG (animated short dash + linear gradient alpha mask or 3-step tapered trail + rounded head) or lightweight 2D Canvas overlay for Concept B. |
| 8 | **JT-GELFLOW**<br>`https://jasoncheng7115.github.io/jt-gelflow/`<br>(`jasoncheng7115/jt-gelflow`) | **HTTP 200 (Accessible)** — Verified live landing docs & GitHub metadata (`79 stars`, TypeScript). | **Apache-2.0** (Permissive OSS) | Self-hosted real-time Graylog/GELF traffic visualizer with 4 synchronized views (2D animated particle flow, 2D Map arcs up to `16×` zoom, 3D Globe, Sankey), zone classification, and hover flow-chain highlighting. | Clear real-time "network breathing" mental model; hovering any node/path highlights the entire connected flow chain; supports deep zoom (`16×`) with crisp arcs; zero-cloud self-hosted ops ethos aligns with our stack. | Continuous high-volume firehose particle streams suit IP firewall logs, NOT event-only LoRa fault alerts; starfield/3D globe aesthetics conflict with flat industrial floorplan monitoring. | Adopt **hover chain-highlighting** (hovering a Node highlights its Node + Link + parent Gateway + Sidebar row simultaneously) and **discrete event-triggered particle bursts** (capped at `MAX=24`). |

---

### 1.2 Proactive Additional High-Caliber Benchmarks (Industrial IoT / SCADA / Network Telemetry)

| # | Source & Reference | Access Status | License | Visual Pattern & Architecture | Strengths | Limitations / Risks | Applicable Patterns for LoRa Spatial Map |
|---|---|---|---|---|---|---|---|
| 9 | **ANSI/ISA-101 High-Performance HMI / SCADA Guidelines** (`isa.org` / HPHMI literature) | **Verified via public standards summaries (`search_web`)** | Industry Standard (Non-code design authority) | Control-room ergonomics standard for industrial monitoring: **"Grey first, color second"**, flat 2D schematic backgrounds, color reserved strictly for abnormal/alarm conditions, redundant coding (Color + Shape + Text). | Directly validated for 8–12 hour operator shifts; maximizes signal-to-noise ratio; guarantees color-blind accessibility (~8% male operators); eliminates false urgency from decorative green/glowing widgets. | Pure classic ISA-101 monochromatic grey (`#CCCCCC`) can feel dated for modern web demos unless modernized with crisp Slate/Blue industrial typography (`clients/DESIGN.md`). | **Primary foundation for Concept A** and universal rule across all 3 concepts: **muted neutral idle links/chrome**, saturated color strictly for status/severity/active packets, redundant shape+icon+color coding. |
| 10 | **Ubiquiti UniFi Network Topology & InnerSpace Floorplan** (`ui.com` / UniFi Controller docs) | **Verified via public docs & engineering summaries (`search_web`)** | Proprietary (Commercial UX benchmark) | Combines logical node-link topology (distinct medium styling: solid wired vs dashed/curved wireless links, port/RSSI hover inspection) with **InnerSpace** blueprint upload (`PDF/PNG`) spatial overlays and clean inspector sidebars. | Benchmark for consumer-grade visual refinement inside enterprise networking; clean distinction between Infrastructure (Gateway/AP) and Clients; uncluttered canvas via on-demand hover metadata and collapsible inspector panels. | Skeuomorphic hardware product renders add visual weight at 50–100 nodes; UniFi InnerSpace renders simulated Wi-Fi heatmaps which are explicitly **forbidden** in our contract (`clients/DESIGN.md` §7: no frontend coverage calculations or fake RF propagation maps). | Adopt **blueprint-aware subtle link weight**, clean **Infrastructure vs Client visual hierarchy**, and **hover/click progressive disclosure** of link/RSSI details. Explicitly exclude RF heatmaps/coverage circles. |
| 11 | **Grafana Node Graph & Canvas Panels** (`grafana/grafana`, `grafana.com/docs`) | **Verified via official Grafana docs & GitHub API (`78,524 stars`)** | **AGPL-3.0** (Strong copyleft — **pattern study only**, never copy code) | **Canvas Panel** supports pixel-precise manual positioning over custom floorplan blueprints with data-bound color/visibility; **Node Graph** uses compact circular nodes with `arc__<name>` segmented border rings and `highlighted` edge paths. | Proven industrial observability pattern: compact nodes with **segmented arc rings** encode secondary telemetry (e.g., RF quality tier or activity) without floating text boxes; Canvas panel validates fixed physical floorplan anchoring over auto-layouts. | Dense `mainstat` + `secondarystat` text inside every node fails on busy floorplan backgrounds; flashing borders on threshold breach cause operator fatigue if unthrottled. | Adopt **compact segmented ring / telemetry arc** pattern for **Concept C (RF Radar Network)** and data-driven conditional visibility rules for labels & badges. |
| 12 | **Cilium Hubble UI Service Map** (`cilium/hubble-ui`, `cilium.io`) | **Verified via official Cilium docs & GitHub API (`550 stars`)** | **Apache-2.0** (Permissive OSS) | Real-time eBPF service dependency graph with live animated directional flow edges, semantic verdict colors (normal vs dropped/error), and namespace/cluster filtering. | Crystal-clear separation between **static structural topology** (quiet thin grey paths) and **live packet verdict flows** (brief directional pulses colored by severity/verdict), paired with synchronized right-hand event/flow table. | Automatic graph layout with wide rectangular service boxes does not translate directly to `[0,1]` physical floorplan coordinates. | Adopt **dual-layer link rendering**: persistent low-contrast topological backbone (`Layer 04`) overlaid by transient severity-colored directional pulses (`Layer 06`), synced with our right-hand `NetworkNodeListPanel`. |

---

## 2. Current Codebase Gap Audit (Mapping to `$WT/clients/web-dashboard`)

Direct inspection of our worktree source code reveals **six concrete visual/UX bottlenecks** that directly inform our 15 Research Objectives and 3 Concept Briefs:

| Component & File Reference | Current Implementation | Observed Visual / UX / Scaling Deficits | Preservation Invariants (Must Not Break) |
|---|---|---|---|
| **`DeviceMarkersLayer.tsx`**<br>(`L299–309`, `L384–405`) | **Gateway:** `32×32px` (`w-8 h-8`) `rounded-md` + `<Radio>` + always-visible `10px` mono badge.<br>**Node:** `28×28px` (`w-7 h-7`) circle + `<Cpu>` + `10px` top-right dot + always-visible `10px` mono badge (`~34×46px` total footprint). | 1. **Oversized Node Footprint:** At 25–100 nodes, `28px` circle + always-visible label pill causes severe occlusion of the floorplan and neighboring markers.<br>2. **State Channel Collision (`L386`, `L396`):** `isHovered` replaces `colors.ringClass` (hiding connection status on hover!), while `isRxActive` hijacks the label pill border into `border-state-warning` (confusing normal `P2/P3` RX activity with Warning severity!).<br>3. **No Outer Casing/Halo:** `bg-surface` markers blend into white CAD floorplans (Light mode) or dark photos (Dark mode) without a contrasting separation stroke. | Preserve `counterScale = 1 / Math.max(frame.scale, 0.5)`, `data-testid="marker-gw-*"` / `marker-node-*`, `<5.0 CSS px` click-to-detail vs `>=5.0 CSS px` CAS drag (`expected_revision`), `Escape` cancel, and Hit-Testing Matrix (`pointer-events: none` in draw/calibrate/measure modes). |
| **`NetworkLinksLayer.tsx`**<br>(`L50–55`, `L104–139`) | SVG `<line>` with coarse `strokeDasharray` (`3.5× / 2.2×`), `var(--color-state-connected)` at `0.48` opacity. Renders `<rect>` + `<text>` distance pill at midpoint `(midX, midY)` for **100% of links unconditionally**. | 1. **Coarse Blue Dashed Clutter:** Idle links look permanently "active/selected" because they use saturated connected-blue dashes instead of calm neutral hairlines.<br>2. **Unconditional Pill Collision:** Every link draws a midpoint distance box even at 50–100 nodes or short `<60px` links, forming unreadable pill piles around the Gateway.<br>3. **No Contrast Casing:** Single-stroke lines vanish over identically colored CAD walls or floorplan lines. | Preserve same-map-only invariant (`DEC-R0-02`), 4-gate `computeNodeGatewayDistance2dM` (`—` when uncalibrated/cross-map/unplaced), `viewBox="0 0 image_width_px image_height_px"`, and `data-testid="network-link-*"` / `link-distance-*`. |
| **`SignalAlertLayer.tsx`** + **`globals.css`**<br>(`L109–156`; `globals.css L71–118`) | SVG `<line>` with `spatial-canvas-pulse` (`stroke-dashoffset: 48→0` over `1.8s`) + 2 concentric node `<circle>` ripples (`spatial-ripple-expand` over `2.8s`). | 1. **No True Directional Travel:** Marching-ants `stroke-dashoffset` looks like a jittery dashed line rather than a crisp packet moving Node → Gateway.<br>2. **Zero Gateway Arrival Feedback:** No destination pulse on Gateway when packet arrives.<br>3. **Monolithic Timing:** Ripple and line fire simultaneously with no 4-phase choreography (`Source → Particle+Trail → Destination → Decay`).<br>4. **Long 2.8s Ripple Overlap:** Slow `2.8s` expanding rings (`scale 2.8`) clutter adjacent nodes during bursts and visually resemble fake RF coverage circles. | Preserve `MAX_ACTIVE_ANIMATIONS = 24`, `WAVE_TTL_MS`, 3-key deduplication in `SpatialRealtimeQueue`, severity token mapping (`P0_EMERGENCY`→critical, `P1_HIGH`→warning, `P2/P3`→interactive), `prefers-reduced-motion` static fallback (`REQ-NFR-03`), and canvas-only animation boundary (`DEC-R0-01`). |
| **`RfQualityOverlayLayer.tsx`**<br>(`L92–111`) | DOM `<div>` pills (`RSSI dBm · SNR dB [STALE]`) anchored at `translate(-50%, 22px)` below **every placed node** when Layer 07 is enabled. | 1. **Guaranteed Label Overlap:** `22px` Y-offset overlaps directly with `DeviceMarkersLayer`'s own node code badge (`N-001`) and neighboring markers at >15 nodes.<br>2. **High Visual Noise:** Full text strings (`-92 dBm · 7.5 dB STALE`) across 50+ nodes overwhelm the floorplan. | Preserve `0.0 dB`-safe `isFiniteNum` formatting, `—` unavailable semantics, explicit `STALE` tag, RSSI tier thresholds (`>= -85`, `>= -105`, `< -105`), and `data-testid="rf-overlay-pill-*"`. |
| **`clients/DESIGN.md`**<br>(`§1–§7`) | Flat `.card-zero-shadow` chrome (`1px` border, `0px` shadow), approved Light/Dark palette (`#F5F7FA`/`#0B1220`, `#2563EB`/`#93C5FD`, `#15803D`/`#4ADE80`, `#A16207`/`#FBBF24`, `#B91C1C`/`#F87171`, `#64748B`/`#94A3B8`), Inter + `tabular-nums`. | Must strictly honor approved tokens — **no prohibited `#FAF8FF`/`#004AC6` violet palette**, no glassmorphism/drop shadows on app chrome, and no fabricated data (`ALERT_TRIGGERED` never promotes node to `ONLINE` and never implies RF ACK). | 100% token compliance across both Light and Dark themes; WCAG 2.2 AA contrast verification on all new canvas tokens. |

---

## 3. Synthesis Across All 15 Research Objectives (RO-01 – RO-15)

### RO-01: Node Marker Anatomy (Compact Core + Generous Hit Target)
- **Visual Core Size:** Shrink end-device Node markers from `28×28px` + heavy `<Cpu>` glyph down to **`16–22px`** visual diameter (recommended default **`18px`** core with `2px` outer contrast casing = `22px` total optical footprint).
- **Invisible Hit Target (`>= 32px`):** Wrap the `18px` visual glyph inside a transparent centered **`36×36px`** (minimum `32×32px`) interactive `<button>` hit box. This preserves effortless pointer clicking (`<5.0px`) and drag initiation (`>=5.0px`) while cutting visual map occlusion by **~60%** compared to baseline.
- **Zero-Icon or Micro-Dot Core:** At `16–20px`, intricate icons (`<Cpu>`) turn into muddy pixel noise at scale. Use a crisp geometric node core (filled status core + inner center dot or crisp ring) so shape reads cleanly even on zoomed-out 100-node floorplans.

### RO-02: Orthogonal State Encoding (Connection Status vs RF Activity vs UI Selection)
Never reuse the same visual attribute for two different meanings. Enforce **three strictly orthogonal channels**:

| State Dimension | Visual Channel | Exact Encoding (Light / Dark) | Rationale |
|---|---|---|---|
| **1. Persistent Connection Status** (Backend truth: `ONLINE`, `WAITING`, `HANDSHAKE_FAIL`, `OFFLINE`/`UNKNOWN`) | **Inner Core Fill + Border Style** (redundant shape/pattern for color-blindness) | • `ONLINE`: Solid active core (`#15803D` / `#4ADE80`)<br>• `WAITING`: Amber hollow ring + center dot (`#A16207` / `#FBBF24`)<br>• `HANDSHAKE_FAIL`: Critical core + inner cross/alert notch (`#B91C1C` / `#F87171`)<br>• `OFFLINE`/`UNKNOWN`: Muted neutral fill/hollow (`#64748B` / `#94A3B8`) at `75%` opacity | Never overwritten by hover or RF activity. Follows ISA-101 & MeshMonitor redundant coding. |
| **2. Transient RF Uplink Activity** (`ALERT_TRIGGERED` wave / `RX_BADGE_TTL_MS`) | **Animated Outer Pulse + Directional Packet (`Layer 06`) + Small Live Dot Indicator** | Transient severity-colored pulse (`P0` Critical, `P1` Warning, `P2/P3` Interactive Blue) originating from node perimeter, leaving core status untouched. | Honors `REQ-RT-02`: `ALERT_TRIGGERED` never mutates or disguises persistent connection status. |
| **3. UI Hover / Selection / Sidebar Focus** (`hoveredNodeKey` / `:focus-visible`) | **Crisp Concentric Selection Frame (Offset `+4px`)** | `2px` solid `--color-interactive` (`#2563EB` / `#93C5FD`) ring separated by a `2px` `--color-surface` gap + crisp corner brackets or scale `1.12×` (non-layout-shifting). | Clearly communicates keyboard/mouse focus and sidebar synchronization without hiding connection status. |

### RO-03: Gateway Identification & Architectural Hierarchy
- **Size & Silhouette Distinction:** Gateways are fixed RF concentrator hubs (1–4 per floorplan) and must be unmistakable within `<200ms` of visual scan.
  - **Footprint:** **`28–36px`** visual hub (recommended **`32×32px`** visual badge inside a `40×40px` hit target — roughly `1.6×–1.8×` the Node core).
  - **Shape Grammar:** Distinct non-circular geometry so Nodes (circles) and Gateways (structural polygons) are distinguishable even in monochrome:
    - *Concept A:* **Rounded Square (`6px` radius)** with crisp `2px` `--color-state-connected` frame + `16px` `<Radio>` icon + bottom-right status LED dot.
    - *Concept B:* **Layered Hub Squircle (`8px` radius)** with subtle inner accent ring and crisp center transceiver glyph.
    - *Concept C:* **Precision Hexagon / Chamfered Octagon** (`clip-path` / inline SVG polygon) evoking an RF tower/base-station anchor with directional tick marks.
  - **Gateway Reception State:** Receives the **Phase 3 Destination Pulse** (a tight, crisp perimeter flash on packet arrival) — proving visually that the Gateway successfully ingested the uplink frame.

### RO-04: Link Geometry (Straight vs Subtle Quadratic Bezier + Zoom-Invariant Endpoints)
- **Endpoint Trimming (Mandatory for Visual Precision):** Do not terminate link strokes at the raw center `(x, y)` underneath semi-transparent nodes or let arrowheads/particles hide beneath markers. Compute unit vector $\vec{u} = \frac{P_{gw} - P_{node}}{\|P_{gw} - P_{node}\|}$ and clip visual particle start/end to node perimeter $r_{node}$ and gateway perimeter $r_{gw}$ (in zoom-compensated viewBox units).
- **Straight Lines (Concept A & C):** Shortest-path Euclidean line `<path d="M x1 y1 L x2 y2" />` communicates physical CAD distance honestly and aligns directly with the 2D calibrated distance measurement (`computeNodeGatewayDistance2dM`).
- **Subtle Quadratic Bezier Curves (Concept B):** `<path d="M x1 y1 Q cx cy x2 y2" />` where control point $(c_x, c_y)$ is offset perpendicular to the chord midpoint by a **deterministic, bounded sagitta**:
  $$\text{offset} = \text{clamp}(0.10 \times L,\ 8\text{px},\ 36\text{px}) \times s(\text{nodeId})$$
  where $s \in \{-1, +1\}$ alternates deterministically (or curves consistently clockwise relative to the Gateway centroid) to prevent overlapping collinear Node→Gateway paths while keeping curve length within `~2%` of Euclidean chord length so physical proximity remains truthful.
- **Zoom-Invariant Endpoints:** All geometry is anchored in `[0, 1]` normalized coordinates multiplied by `(image_width_px, image_height_px)` inside the shared affine stage (`SpatialViewport`), while stroke widths and curve control offsets clamp sensibly across `[0.5, 8.0]` zoom.

### RO-05: Link Visual Hierarchy & Contrast
- **Idle Backbone (`Layer 04`):** Drop the current noisy blue dashes. Render idle links as calm, unobtrusive **`1.0–1.5 CSS px`** solid (or ultra-fine hairline) neutral strokes (`#64748B` / `#94A3B8` at `32–42%` opacity, or `1.2px` solid neutral with a soft contrast casing).
- **Offline Node Link:** Thin **`1.0px`** muted dashed stroke (`dasharray: 3 4`, `22–28%` opacity) to visually indicate an unconfirmed/offline association without deleting topology context.
- **Hovered / Selected / Active Link:** Elevates immediately to **`2.0–2.5 CSS px`** at `90–100%` opacity in `--color-interactive` (hover/select) or severity token (active packet), while optionally dimming unrelated links to `18–25%` opacity during focused node inspection (Flowmap.gl / JT-GELFLOW focus-isolation pattern).
- **Dual-Stroke Casing (Arbitrary Floorplans):** Render a wider low-opacity contrast under-stroke (`strokeWidth + 2px`, `--color-surface` at `65–75%` opacity) beneath active/highlighted links (and subtly on idle links when needed) so a `1.2px` link remains legible crossing both black CAD walls and white empty spaces.

### RO-06: Packet Animation & 4-Phase Motion Choreography (`Layer 06`)
Replace the current monolithic marching-ants line + slow `2.8s` double ripple with a tight, unmistakable **4-phase directional uplink choreography** (`Node → Gateway`, total lifecycle `1.7s–2.4s`, fitting comfortably inside `WAVE_TTL_MS = 3200`):

```text
t = 0ms           450ms                         1350ms              1850ms    2200ms
|---- Phase 1 ----|---------- Phase 2 -----------|---- Phase 3 -----|- Ph 4 -|
  Source Ripple     Directional Particle + Trail   Gateway Arrival    Decay
   (400–600ms)             (700–1200ms)             (400–650ms)     (200–400ms)
```

1. **Phase 1 — Source Emission Ripple (`400–600ms`, starts `t = 0ms`):**
   - Tight single expanding ring from Node perimeter (`1.0× → 2.1×` core radius, max `~24 CSS px` radius — **never** sprawling across neighboring rooms), easing `cubic-bezier(0.16, 1, 0.3, 1)`, fading `opacity: 0.85 → 0`.
2. **Phase 2 — Directional Particle + Short Fading Trail (`700–1200ms`, starts `t = 120ms`, overlapping Phase 1 slightly for kinetic continuity):**
   - A crisp leading particle (`3.5–5.0 CSS px` radius with white/surface inner specular core or contrast halo) travels smoothly along the exact `Layer 04` path (`M node → gateway`) using ease-in-out or slight ease-out (`cubic-bezier(0.25, 0.8, 0.25, 1)`).
   - Followed by a **short fading tail** (`14–22%` of path length, clamped to `24–72 CSS px`, inspired by `deck.gl TripsLayer`'s `fadeTrail`), rendered in pure SVG via animated `stroke-dasharray` + directional `<linearGradient>` or multi-segment tapered trail.
   - Duration scales modestly with pixel path length (e.g. `clamp(700ms, 550ms + distPx * 0.9ms, 1200ms)`) so short links don't crawl and long links don't teleport.
3. **Phase 3 — Destination Gateway Pulse (`400–650ms`, triggers upon particle arrival `t ≈ 820–1320ms`):**
   - Crisp confirmation ring / perimeter highlight around the receiving Gateway silhouette (`1.0× → 1.45×` hub size, `opacity: 0.9 → 0`) in the packet's severity color, visually completing the causal chain `Node → Gateway`.
4. **Phase 4 — Calm Link Decay (`200–400ms`):**
   - The momentarily energized link highlight smoothly eases back (`opacity: 0.85 → idle`) to resting state, restoring calm baseline.

### RO-07: Reduced-Motion & WCAG 2.2 AA Accessibility
- **Honor `prefers-reduced-motion: reduce`** (both CSS `@media` and JS `matchMedia` listener already present in `SignalAlertLayer.tsx`, plus optional manual "Reduce Motion" toggle in preview/toolbar):
  - **Zero moving particles or expanding rings.**
  - Instead, display a **static high-contrast active state** for the `WAVE_TTL_MS` window: solid `2.5px` severity-colored link with a **static directional chevron (`▸`)** at midpoint pointing Node → Gateway, plus a crisp static `2px` severity halo around both source Node and receiving Gateway.
- **Color-Blind & Contrast Redundancy (WCAG 2.2 AA):**
  - Every severity/status level uses at least **two encodings**: Color + Shape/Dash/Text (e.g., `P0_EMERGENCY` uses wider `2.5px` stroke + double-ring static indicator + critical red; `OFFLINE` uses dashed link + muted hollow node).
  - Verify `>= 3:1` non-text contrast for graphical markers/links against their casing/surface and `>= 4.5:1` for all text pills (`10–12px` Inter / tabular monospace).

### RO-08: Ripple, Glow & Anti-Clutter Control
- **Strict Bans:**
  - **NO continuous idle blinking, breathing, or pulsing** on healthy online nodes or gateways (per `otolis` & ISA-101).
  - **NO ambient rotating radar sweep** across the floorplan.
  - **NO translucent RF coverage circles or heatmap blobs** around Gateways or Nodes (violates `clients/DESIGN.md` §7 and misleads operators about indoor RF attenuation).
  - **NO neon bloom / heavy Gaussian blur `feGaussianBlur` filters** that degrade SVG compositing FPS and violate Zero-Shadow Industrial discipline. (If Concept B/C uses a subtle glow on active particles only, use a clean 2-layer concentric semi-transparent stroke at `20–25%` opacity — zero `filter: drop-shadow` / `feGaussianBlur` GPU tax!)
- **Burst Discipline (`MAX_ACTIVE_ANIMATIONS = 24`):**
  - Retain the `MAX = 24` FIFO cap in `SpatialRealtimeQueue`.
  - When the same Node emits rapid repeat events within `<350ms`, coalesce or stagger visually so overlapping ripples never turn into a strobing blob.

### RO-09: Information Density Scaling (10 / 25 / 50 / 100 Placed Nodes)
Designing for 5 demo nodes fails in real factories. Every concept must define explicit **Level-of-Detail (LOD)** behavior across four concrete density tiers:

| Tier | Typical Map Density | Node Core & Labels | Links (`Layer 04`) | Distance Pills | RF Overlay (`Layer 07`) | Target FPS & DOM Budget |
|---|---|---|---|---|---|---|
| **Tier 1 (Low)** | `1–15 nodes` | `18–20px` core; compact mono code (`N-001`) visible beneath node with halo pill | Idle `1.2px` neutral links visible | Visible on links `>= 72 CSS px` long (auto-skip ultra-short links unless hovered) | Compact pills visible if Layer 07 enabled, positioned to avoid node-code collision | `60 FPS`; `< 120` SVG/DOM nodes |
| **Tier 2 (Medium)** | `16–35 nodes` | `18px` core; node codes visible only when non-overlapping (or on hover/active/selected) | Idle `1.0–1.2px` neutral links (`30–35%` opacity) | **Smart Suppression:** shown only for hovered, selected, active-wave, or top-spaced non-colliding links | Compact color-coded micro-dot/bar on node; full `RSSI · SNR` pill on hover/selected/alert | `60 FPS`; `< 250` SVG/DOM nodes |
| **Tier 3 (High)** | `36–65 nodes` | `16px` compact core; labels hidden by default except Gateways, Hovered, Selected, and Active-RX nodes | Idle `1.0px` hairlines (`22–28%` opacity) + strong focus-isolation on hover | **Hover / Selected / Active Only** (zero persistent midpoint pileup) | Micro-quality ring/dot encoding only; full RSSI/SNR tooltip on hover/selected | `>= 55 FPS`; `< 400` SVG/DOM nodes |
| **Tier 4 (Dense)** | `66–100+ nodes` | `14–16px` precision dot core (`32px` hit target preserved; zoom `>= 2.0×` reveals labels via local viewport density check) | Idle `0.85–1.0px` hairlines (`18–22%` opacity); hover instantly isolates selected link to `2.2px` | **Hover / Selected / Active Only** (or zoom-revealed when screen-space link length `>= 120px` and clear of neighbors) | Micro-encoding + sidebar `NetworkNodeListPanel` as primary numeric table | `>= 50 FPS`; `< 600` SVG/DOM nodes, bounded `<= 24` active animations |

### RO-10: Distance Label Progressive Disclosure
- Replace the current all-or-nothing midpoint `<rect>` pill with a **3-mode progressive disclosure policy** (defaulting to **Smart**):
  1. **Smart (Recommended Default):** Show distance pill **always** when `visibleLinks <= 12` AND screen-space chord length `>= 72 CSS px` AND midpoint passes a fast `O(N)` greedy bounding-box collision check (priority: `Active Wave > Selected/Hovered > Gateway-sorted`). Above 12 links (or on colliding/short segments), reveal cleanly on **Hover, Focus/Select, or Active Packet**.
  2. **Hover / Selected Only (Minimal Mode):** Zero idle distance pills on canvas; midpoint pill pops crisply on hover/selection (and during active alert if desired).
  3. **Always (Engineering Audit Mode):** Opt-in toggle for calibration verification or screenshots, still applying slight perpendicular offset/collision nudging where possible.
- **Contract Honesty Preserved:** Whenever calibration is invalid or devices are unplaced/cross-map, distance remains `—` (never `0.0 m`). Format strictly with `tabular-nums` (`14.2 m`).

### RO-11: RF Quality Overlay (`Layer 07`) Ergonomics
- Fix the baseline `translate(-50%, 22px)` collision with node code labels (`DeviceMarkersLayer.tsx`):
  - **Unified Label Stack / Anchor Offset:** Place Layer 07 telemetry cleanly **above** the marker (`translate(-50%, -26px)`) or integrated into a **single unified hover/active telemetry pill** (`N-001 · -78 dBm · 9.2 dB`), preventing two independent layers from stamping on top of each other.
  - **At Medium/High Density (`> 15 nodes`):** When Layer 07 is toggled on, show a **compact 3-segment signal strength arc or micro-chip** (`-78`) without cluttering the map, expanding to full `RSSI dBm · SNR dB [STALE]` on hover/selection.

### RO-12: Light-Map, Dark-Map & Arbitrary Uploaded Floorplan Contrast Strategy
Because users upload **arbitrary floorplan images** (bright white AutoCAD blueprints, dark architectural renders, low-contrast scans, colorful factory layouts), UI theme (`Light` / `Dark`) does **not** guarantee floorplan brightness! Solve this with a **4-part theme-independent contrast kit**:
1. **Outer Contrast Casing (Halo):** Every Node marker, Gateway hub, and active link carries a `1.5–2.0px` outer halo (`#FFFFFF` in Light theme / `#0B1220` in Dark theme, or adaptive high-contrast surface ring) so colored elements never bleed into similarly colored floorplan pixels.
2. **Backdrop-Backed Pills:** All floating labels (Node IDs, Distance pills, RF badges) sit on `92–96%` opaque `--color-surface` pills with a `1px` `--color-border` perimeter (`0px` blur/shadow, honoring `.card-zero-shadow`).
3. **Optional Non-Destructive Base Map Dim / Desaturate Toggle (`Layer 01` CSS filter):** Provide a lightweight toolbar/layer control — e.g., **Map Contrast: `Original` | `Muted (CAD Focus)` | `Dimmed`** applying CSS `filter: grayscale(35%) opacity(0.82)` (Light) or `brightness(0.68) saturate(0.75)` (Dark) strictly on the `<img>` inside `BaseMapLayer` without mutating the uploaded Blob. This instantly lifts topology readability on noisy colored blueprints.
4. **WCAG 2.2 AA Token Discipline:** Stick strictly to the approved `DESIGN.md §2` Light and Dark tokens (`--color-interactive`, `--color-state-active`, `--color-state-connected`, `--color-state-warning`, `--color-state-critical`, `--color-state-offline`).

### RO-13: Zoom & Pan Visual Invariance (`[0.5×, 8.0×]`)
- **Stage Transform Preserved:** All 7 layers remain co-registered under `SpatialViewport`'s single `translate3d(panX, panY, 0) scale(scale)` transform so marker positions, link endpoints, and packet trajectories have **0.0px drift** during pan/zoom.
- **Optical Size Stability:**
  - DOM markers (`Layer 05`, `Layer 07`): continue `scale(1 / Math.max(frame.scale, 0.5))` (or dampened scale `clamp(1 / scale, 0.2, 1.4)` so markers stay readable at `0.5×` and crisp at `8.0×`).
  - SVG strokes (`Layer 04`, `Layer 06`): use `vector-effect="non-scaling-stroke"` (or viewBox `invScale` tied to actual rendered CSS width of the stage rather than fixed `/ 700` heuristic!) so a `1.5 CSS px` link stays genuinely `1.5 CSS px` regardless of whether the uploaded floorplan is `800×600` or `4096×3072`!
  - *(Critical Engineering Finding from Code Audit)*: Current `NetworkLinksLayer.tsx:L51` uses `(map.image_width_px / 700) * 1.5 * invScale`, which assumes the container is always `700px` wide. Computing `pxPerViewBoxUnit = renderedStageWidth / map.image_width_px` (or using `vector-effect="non-scaling-stroke"`) eliminates thin/bloated stroke distortion across `1280px`, `1440px`, Presentation Fullscreen, and `4K` floorplans!

### RO-14: Rendering Technology Fit (SVG + CSS vs Canvas2D vs WebGL)
| Technology | Fit for `/network-map` (`10–100` nodes, `<=24` waves) | Verdict |
|---|---|---|
| **Pure SVG (`L04` + `L06`) + DOM Interactive Markers (`L05`) + GPU CSS Animations** | Native vector sharpness across `0.5×–8.0×` zoom; zero new npm dependencies; direct CSS custom-property theme switching (`:root` / `.dark`); exact DOM accessibility (`<button>`, keyboard focus, `data-testid`); negligible DOM count (`< 450` elements at 100 nodes). | **Primary Recommended Architecture** for all 3 Concepts (shared visualization core). |
| **Hybrid Lightweight HTML5 Canvas2D (`L06` particles only)** | Useful optional upgrade if future requirements exceed `> 100` concurrent particles/trails, though unnecessary at `MAX_ACTIVE_ANIMATIONS = 24`. | **Optional fallback**, not needed for MVP `MAX=24`. |
| **WebGL (`deck.gl`, `flowmap.gl`, `PixiJS`) or Graph Engine (`React Flow`, `GoJS`)** | Adds `200KB–1MB+` bundle weight, WebGL context-loss handling, separate coordinate/hit-test systems that break our `SpatialViewport` + CAS drag tests. | **Rejected as runtime dependency** — borrow visual grammar only. |

### RO-15: Contract-Honest Telemetry Semantics & Sidebar Sync
- **Honest Event Framing:** Under MAC V2 (`ADR-0004`), the backend only pushes `ALERT_TRIGGERED` **after** the Gateway receives and ingests the LoRa uplink frame via MQTT 5.0. Therefore:
  - Animations visualize **"Reported Uplink Event (Node → Gateway)"**, never real-time physical RF time-of-flight (ToA) or TX-start timestamps.
  - Never animate Gateway → Node downlink packets (no downlink event exists in WSS contract; UI alert ACK emits zero RF waves).
  - Never promote an `OFFLINE`/`UNKNOWN` node marker to `ONLINE` solely from `ALERT_TRIGGERED` (`SpatialRealtimeQueue` invariant).
- **Bidirectional Sidebar Sync (`NetworkNodeListPanel` ↔ Map Canvas):**
  - Hovering or keyboard-focusing a Node row in the right-hand panel triggers the exact same `hoveredNodeKey` focus-isolation on the Map Canvas (elevating the Node selection frame, its Gateway link, its distance pill, and subtly highlighting its parent Gateway).
  - Conversely, hovering a Node on the Map highlights its row in `NetworkNodeListPanel`.
  - When a Node emits an `ALERT_TRIGGERED` wave, show a calm, time-bounded `LIVE RX` pill in the Sidebar row (matching `RX_BADGE_TTL_MS`) without mutating the Node's connection status pill.

---

## 4. Visual Pattern Inventory (Do's & Anti-Patterns)

Aligned with **Industrial × Modern × Minimal × Real-time Telemetry** (`clients/DESIGN.md` + ISA-101):

### 4.1 Recommended Patterns (DO)
| Category | Pattern | Concrete Specification |
|---|---|---|
| **Calm Baseline** | Neutral, quiet idle topology | Idle links `1.0–1.25px` Slate (`30–40%` opacity); zero continuous idle animation; color reserved for status, selection, and live events. |
| **Compact Geometry** | Precision node core + large invisible hit box | `16–20px` visual Node core inside `>=32×32px` hit target; `28–36px` geometric Hub Gateway (rounded-square or hexagon). |
| **Orthogonal Channels** | Separate Status / RF Event / Selection | Core fill+pattern = Connection Status; outer transient wave+particle = RF Event; offset blue frame = Hover/Focus. |
| **Kinetic Causality** | 4-phase directional packet choreography | Source Ripple (`450ms`) → Particle + short fading trail (`850ms`) → Gateway arrival pulse (`450ms`) → Link decay (`300ms`). |
| **Contrast Resilience** | Dual-stroke casing + non-destructive map dim | `1.5–2px` surface halo on markers & active links; `94%` opaque bordered pills; optional `Original / Muted / Dimmed` Layer 01 filter. |
| **Progressive Disclosure** | Density-aware Smart Labels | Auto-suppress overlapping distance & RF pills above 12–15 nodes; reveal crisply on hover, selection, or active wave. |
| **Focus Isolation** | Dim non-selected context on hover | When hovering a Node/Link, highlight its Node + Link + Gateway (`95–100%`) and gently recede unrelated links (`20–25%`). |
| **Accessibility** | Reduced-motion static vector + redundant coding | Static high-contrast link + directional chevron (`▸`) + perimeter rings under `prefers-reduced-motion`; never rely on hue alone. |

### 4.2 Anti-Patterns (AVOID)
| Anti-Pattern | Why It Fails in Industrial LoRa Floorplans | Seen In / Avoided From |
|---|---|---|
| **Continuous Idle Blinking / Breathing Dots** | Creates permanent alarm fatigue and masks real fault-uplink bursts. | Classic SCADA misuse; rejected by `otolis` & ISA-101. |
| **Fake Omnidirectional RF Coverage Circles / Heatmaps** | Misleads field engineers (indoor walls/steel attenuate 433/868/915 MHz unpredictably) and violates `clients/DESIGN.md` §7. | UniFi InnerSpace Wi-Fi heatmaps; baseline oversized `2.8×` ripples. |
| **Always-Visible Midpoint Distance + RF Pills at 50+ Nodes** | Forms illegible overlapping label soup covering the Gateway and floorplan walls. | Current baseline `NetworkLinksLayer.tsx` & `RfQualityOverlayLayer.tsx`. |
| **Marching-Ants Dashed Lines for Packet Motion** | Looks static/jittery, fails to clearly indicate direction (`Node → Gateway`), and competes with dashed offline links. | Current baseline `SignalAlertLayer.tsx` (`spatial-packet-pulse`). |
| **Heavy Neon Glow / `feGaussianBlur` Bloom / Dark-Only HUD** | Violates `DESIGN.md` Zero-Shadow Light/Dark parity, causes eye strain in bright rooms, and tanks SVG FPS at 24 concurrent waves. | Hobbyist cyber-HUD dashboards (`meshradar`/dark-only concepts). |
| **Hover Overwriting Status Color** | Operator loses visibility of whether a hovered node is `ONLINE`, `WAITING`, or `HANDSHAKE_FAIL`. | Current baseline `DeviceMarkersLayer.tsx:L386`. |
| **Oversized Card-Nodes on Floorplans** | Hides physical room/corridor context that makes spatial placement valuable. | React Flow / Hubble abstract service boxes. |

---

## 5. Actionable Concept Brief Inputs (Phase 2 Blueprint)

All three concepts share the **exact same functional core, data contracts, `SpatialRealtimeQueue`, `[0,1]` coordinate system, 4-gate distance honesty, Light/Dark `DESIGN.md` tokens, `>=32px` hit targets, and `prefers-reduced-motion` fallback**. They differ meaningfully in **visual language, link geometry, gateway silhouette, particle trail craft, and engineering telemetry density** so stakeholders can compare three genuinely distinct, production-worthy directions in `/dev/network-visualization-preview`.

---

### Concept A — Minimal Signal Flow *(Industrial / Daily Operations Default)*
- **Design Inspiration:** ANSI/ISA-101 High-Performance HMI + Synergy Codes precision topology + Cilium Hubble quiet-backbone / active-verdict split.
- **Target Persona & Use Case:** 24/7 factory control-room operators monitoring 20–100 sensors across bright CAD blueprints or dark night-shift screens where zero clutter and instant fault legibility matter most.
- **Marker Anatomy:**
  - **Node (`18px` core / `36px` hit target):** Clean circular precision dot (`12px` inner status core + `3px` surface ring + `1.5px` neutral outer casing). `OFFLINE` uses hollow ring; `HANDSHAKE_FAIL` adds tiny internal `!` or cross glyph.
  - **Gateway (`32×32px` rounded-square `6px` radius / `40px` hit target):** Flat architectural tile with `2px` `--color-state-connected` frame, crisp `16px` `<Radio>` glyph, corner status LED, and pinned compact monospace ID chip (`GW-01`).
- **Link Geometry & Hierarchy:**
  - **Straight Euclidean hairlines** (`1.2px` neutral Slate at `34%` opacity idle; `1.0px` fine dotted for offline nodes; `2.2px` crisp solid + subtle surface casing on hover/active).
  - **Focus-isolation:** Hovering a node drops non-related links to `18%` opacity and displays the midpoint distance pill cleanly.
- **Packet Motion Choreography (`1.75s` total):**
  - *Phase 1 (`0–420ms`):* Single crisp `1.5px` expanding ring at Node (`1.0× → 1.9×`).
  - *Phase 2 (`100–950ms`):* High-precision `4px` circular dot with a short, sharp solid-to-transparent linear trail (`28–44px` long) gliding straight along the clipped segment `Node → Gateway`.
  - *Phase 3 (`950–1450ms`):* Tight square perimeter pulse (`1.0× → 1.35×`) expanding off the Gateway's rounded-square frame.
  - *Phase 4 (`1450–1750ms`):* Smooth `300ms` link opacity decay back to quiet neutral baseline.
- **Labels & Density:** Smart progressive disclosure (`<= 12` non-colliding labels shown; above that, Gateway IDs stay pinned while Node IDs & distance pills appear cleanly on hover, select, or active wave).

---

### Concept B — Curved Data Stream *(Modern Dynamic Topology & Presentation)*
- **Design Inspiration:** Flowmap.gl directional arcs + `deck.gl TripsLayer` fading comet trails + React Flow animated SVG paths + Ubiquiti UniFi visual polish.
- **Target Persona & Use Case:** Executive dashboards, live Presentation Mode (`PresentationOverlay`), and multi-gateway spatial overviews where simultaneous Node→Gateway flows benefit from visual separation and sleek modern polish.
- **Marker Anatomy:**
  - **Node (`20px` core / `36px` hit target):** Double-ring modern telemetry pill-dot (`10px` vibrant status core nested inside a `20px` `--color-surface` disc with `1.5px` subtle status-tinted rim and `1.5px` outer contrast casing).
  - **Gateway (`34×34px` squircle `10px` radius / `40px` hit target):** Dual-bordered concentrator hub with soft tinted inner core (`--color-sidebar-selected`), crisp `<Radio>` glyph, and subtle directional anchor ring.
- **Link Geometry & Hierarchy:**
  - **Subtle Quadratic Bezier Arcs:** Deterministic perpendicular sagitta (`clamp(0.10 * L, 8px, 34px)`) separating collinear paths gracefully without distorting spatial proximity.
  - Idle arcs rendered at `1.25px` neutral Slate (`36%` opacity) with soft tapered start/end caps; active/hovered arc smoothly ramps to `2.4px` with contrast casing.
- **Packet Motion Choreography (`2.1s` total):**
  - *Phase 1 (`0–500ms`):* Fluid soft-edged emission halo at Node (`1.0× → 2.1×`, dual-opacity concentric stroke without blur filter).
  - *Phase 2 (`120–1220ms`):* **Comet-Trail Particle (`TripsLayer`-inspired)** — rounded bright leading head (`4.5px` with crisp white/surface inner pinpoint) pulling a smooth **gradient-faded curved tail** (`18–22%` of arc length, rendered via SVG `<linearGradient>` + animated `stroke-dasharray`/`stroke-dashoffset` synchronized with the curved path).
  - *Phase 3 (`1220–1780ms`):* Smooth squircle ripple + brief Gateway core tint flash upon arrival.
  - *Phase 4 (`1780–2100ms`):* Silky `320ms` arc afterglow fade back to resting curve.
- **Labels & Density:** Distance pill curves neatly tangent/aligned to the Bezier apex (`t = 0.5` on curve) using Smart suppression + hover reveal; optional subtle directional micro-tick on hovered arc.

---

### Concept C — RF Radar Network *(RF Engineering Telemetry & Directional Wave Semantics)*
- **Design Inspiration:** MeshMonitor RF role/SNR encoding + `otolis` packet-driven telemetry + Grafana Node Graph segmented telemetry arcs + Mesh Radar RF-engineering clarity (strictly **without** fake coverage circles or idle radar sweeps).
- **Target Persona & Use Case:** RF field engineers calibrating CAD distances, diagnosing weak links (`RSSI < -105 dBm`, low SNR, `STALE` flags), and verifying Gateway reception health in industrial environments.
- **Marker Anatomy:**
  - **Node (`20px` core + optional `26px` segmented RF telemetry arc / `36px` hit target):** Precision technical reticle node — inner `10px` Connection Status core + outer **`270°` segmented RF Quality Arc** (inspired by Grafana Node Graph `arc__*`: 3 discrete arcs for Strong `>= -85 dBm`, Moderate `-85..-105`, Weak `< -105`, dashed neutral if `STALE`/unavailable). Gives instant RF health awareness **without** floating text clutter!
  - **Gateway (`36×36px` Precision Hexagon / Chamfered Octagon / `42px` hit target):** Distinct SVG hexagonal RF hub with crisp inner cross-reticle ticks, `<Radio>` icon, and compact telemetry badge showing Gateway ID.
- **Link Geometry & Hierarchy:**
  - **Precision Straight Vector Paths** with subtle technical tick marks at the Gateway anchor and optional RF-tier tinting *only* when Layer 07 (`RF Quality Overlay`) is active (calm `1.2px` neutral hairlines when Layer 07 is off).
  - Hovering any Node/Link reveals a compact **technical vector callout** (`14.2 m · -82 dBm · +8.5 dB`) positioned cleanly outside node-label collision zones.
- **Packet Motion Choreography (`2.0s` total):**
  - *Phase 1 (`0–480ms`):* **Directional Sector Wavefront** (two tight `70°`–`90°` SVG arcs facing *toward* the Gateway vector — never a fake 360° coverage circle!) launching cleanly from the Node perimeter.
  - *Phase 2 (`120–1120ms`):* Sharp **directional chevron/diamond RF pulse** (`6px` vector head) + short segmented telemetry trail (`3` crisp trailing dashes fading in opacity) traveling Node → Gateway.
  - *Phase 3 (`1120–1680ms`):* Crisp **hexagonal perimeter lock-on flash** + inward/outward thin arrival ring at the receiving Gateway.
  - *Phase 4 (`1680–2000ms`):* Clean `320ms` vector decay back to technical hairline.
- **Labels & Density:** Engineering-first progressive disclosure: segmented node RF arcs stay legible even at 50–100 nodes without text overlap; full numeric `RSSI / SNR / Distance` pills appear smartly on hover/select/active or via explicit "Audit Labels" toggle.

---

### 5.1 Side-by-Side Concept Differentiation Matrix

| Dimension | Concept A: Minimal Signal Flow | Concept B: Curved Data Stream | Concept C: RF Radar Network |
|---|---|---|---|
| **Primary Aesthetic** | ISA-101 Industrial Operational | Modern Dynamic Presentation | RF Engineering Telemetry |
| **Node Core (`>=32px` hit)** | `18px` minimalist status dot + halo | `20px` double-ring modern telemetry dot | `20px` reticle core + `26px` 3-segment RF arc |
| **Gateway Hub Silhouette** | `32px` Rounded Square (`6px` radius) | `34px` Layered Squircle (`10px` radius) | `36px` Precision Hexagon + anchor ticks |
| **Link Geometry** | Straight Euclidean hairline (`1.2px`) | Subtle Quadratic Bezier arc (`1.25px`) | Straight technical vector (`1.2px`) + RF-layer tint |
| **Phase 1: Source Emission** | Single crisp circular ripple (`420ms`) | Soft concentric emission halo (`500ms`) | Directional `80°` wavefront arcs aimed at GW (`480ms`) |
| **Phase 2: Packet + Trail** | Crisp `4px` dot + short linear trail (`850ms`) | Bright head + curved gradient comet tail (`1100ms`) | Directional chevron/diamond + 3-dash RF burst (`1000ms`) |
| **Phase 3: Gateway Arrival** | Square perimeter lock flash (`500ms`) | Squircle ripple + subtle core flash (`560ms`) | Hexagonal lock-on pulse (`560ms`) |
| **Phase 4: Decay** | `300ms` smooth opacity return | `320ms` curved afterglow decay | `320ms` vector reset |
| **Distance & RF Disclosure** | Smart suppression (`<=12` visible), hover reveal | Curved-apex pill (Smart/Hover) | Segmented RF arcs always legible; numeric callout on hover/audit |
| **Reduced-Motion Fallback** | Static `2.5px` straight link + `▸` + halos | Static `2.5px` curved link + `▸` + halos | Static `2.5px` vector + directional bracket + hex lock |
| **Best Fit Scenario** | Daily 24/7 industrial fault monitoring | Live demos, Presentation Mode, multi-node flow clarity | RF commissioning, link diagnostics, CAD calibration review |

---

## 6. Handoff Notes for Phase 2 (Architecture & Preview Implementation)

1. **Shared Visualization Geometry & Contrast Primitives:** Build a shared, pure TypeScript utility module (`src/lib/spatial/visualizationGeometry.ts`) providing:
   - Clipped endpoint math (`trimLineToRadii`) and deterministic quadratic Bezier control point solver (`computeQuadraticArc`)
   - Screen-space greedy label collision suppression (`selectVisibleLabelKeys` supporting `smart | hover | always` modes across 10/25/50/100 nodes)
   - Viewport-accurate CSS-px stroke normalization (`pxPerViewBoxUnit`) so stroke widths stay consistent across any uploaded floorplan resolution (`1..8192px`)
2. **Non-Destructive Base Map Contrast Control:** Wire an optional `mapBackdropMode: "original" | "muted" | "dimmed"` CSS filter strictly on `Layer 01` (`BaseMapLayer`) so all three concepts can be validated against bright white CAD blueprints, dark architectural maps, and high-noise factory photos in `/dev/network-visualization-preview`.
3. **Zero Regression Boundary:** Keep all new concept renderers and preview harnesses isolated until stakeholder review selects a winning concept (or hybrid) for promotion to production `/network-map`.
