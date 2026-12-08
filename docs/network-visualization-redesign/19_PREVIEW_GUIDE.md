# Interactive Network Visualization Preview Guide

- **Route:** `/dev/network-visualization-preview`
- **Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign` (`branch: experiment/542-network-viz-redesign`)
- **Production Isolation:** **100% Isolated** — zero Backend API calls, zero PostgreSQL writes, zero MQTT/WSS connections, zero modifications to production `/network-map` (`AuthGuard.tsx` carries a narrow exact-path read-only exemption exclusively for `/dev/network-visualization-preview` while keeping `RealtimeProvider` disconnected).
- **Architecture:** Hybrid Option B (`ADR-VIZ-004`) — pure-TS `PacketOrchestrator` + shared 24-slot imperative `GsapPacketFlowLayer` (`gsap@3.15.1` + `MotionPathPlugin` + `@gsap/react@2.1.2`).

---

## 1. Quick Start (Local Isolated Preview)

```bash
cd /home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign/clients/web-dashboard
npm run dev
```

Open **`http://localhost:3000/dev/network-visualization-preview`** in Chrome / Chromium. No login credentials or running Go backend are required.

---

## 2. Switching Concepts & Side-by-Side Comparison

| Control | `data-testid` | Behavior |
|---|---|---|
| **Concept A: Minimal Signal Flow** | `preview-select-concept-a` | ANSI/ISA-101 HPHMI 24/7 operational view: straight trimmed hairlines (`11px`/`16px`), 3-channel circular nodes, rounded-square concentrator hubs, perpendicular-offset distance pills, `flowStyle="minimal-straight"` GSAP pulse beads. |
| **Concept B: Curved Data Stream** | `preview-select-concept-b` | Executive NOC & live demo view: deterministic FNV-1a Quadratic Bezier arcs (`curvatureFactor=0.16`), layered transponder discs with tangent bearing pips, dual-plate squircle hubs, curve-apex `B(0.5)` distance pills, `flowStyle="curved-stream"` GSAP comet teardrops. |
| **Concept C: RF Radar Network** | `preview-select-concept-c` | RF field engineering & triage view: straight range-gated bearing vectors (`14px` tick notches), 3-segment circular RSSI arc reticles (`96°` arcs / `24°` gaps), pointy-top hexagonal hubs, `+4px` corner target brackets, `flowStyle="rf-radar-wavefront"` directional `80°` azimuth emission + `((` wavefront crests (strictly zero fake coverage circles). |
| **Compare 3-Up** | `preview-toggle-compare` | Toggles between Single Full-Stage View and a **3-Up Synchronized Side-by-Side Grid** mounting Concept A, Concept B, and Concept C simultaneously over identical topology, selection, live drag state, and a broadcast `VizPacketFlowHandle` so every packet/burst animates in strict lockstep across all 3 concepts. |

---

## 3. Packet Simulation & Stress Testing Controls

| Control | `data-testid` | What to Observe |
|---|---|---|
| **Trigger Packet** | `preview-trigger-single` | Fires one contract-honest uplink packet from the currently selected active node (or cycles deterministically across active nodes). Observe the 4-phase causal sequence: Source emission -> Directional transit -> Gateway arrival pulse -> Calm decay (`0 px` idle motion afterward). |
| **Multi-Node (6)** | `preview-trigger-multi` | Spawns 6 concurrent uplinks distributed across multiple gateways to verify star-of-stars separation and visual legibility. |
| **Burst (30 / Cap 24)** | `preview-trigger-burst` | Fires 30 packets simultaneously. Verify in the bottom HUD (`preview-telemetry-hud`) that **`Accepted Packets` increments by `+30` (100% lossless telemetry)** while **`Active Slots` stays strictly bounded at `<= 24/24`** with phase-aware eviction (`Evicted` increments cleanly) and **zero React re-renders during flight**. |
| **Replay Duplicate** | `preview-trigger-duplicate` | Re-ingests the exact previous `VizPacketEvent` (matching `env:`, `alert:`, and `ref:` keys). Verify **`Duplicate Drops` increments by `+1`** and **zero duplicate animations** spawn. |
| **Auto Demo** | `preview-toggle-autodemo` | Continuously streams deterministic simulated packets at the selected cadence. |
| **Packet Frequency** | `preview-select-frequency` | Switches Auto Demo cadence between `2000ms` (Slow), `1000ms` (Normal), `450ms` (Fast), and `220ms` (High-Rate). |
| **Reset** | `preview-reset` | Clears all in-memory drags, status overrides, selection, active GSAP timelines, and resets telemetry counters + viewport zoom to `100%`. |

---

## 4. Topology Density, Live State & Direct Manipulation

| Control | `data-testid` | What to Test |
|---|---|---|
| **Node Density** | `preview-select-density` | Hot-swaps deterministic Mulberry32 topologies across **`1`, `10`, `25`, `50`, and `100` nodes** (`1` to `3` gateways, 4 non-overlapping planar zones). Verify 4-tier optical LOD scaling (`Tier 1..4`) and greedy AABB distance-pill collision suppression. |
| **Node Status Switcher** | `preview-select-node-status` | Live-switches the selected node (or first node) between **`ONLINE`**, **`WAITING`**, **`HANDSHAKE_FAIL`**, and **`OFFLINE`**. Verify redundant shape + color core updates (`solid` / `hollow-dot` / `notch-alert` / `dashed-hollow`) and link styling without overwriting selection rings or RF badges. Also available inline inside the Sidebar Selected Device Inspector. |
| **Live Drag-and-Drop** | `viz-node-*` / `viz-gw-*` | Drag any node or gateway `>= 5.0 CSS px` across the floorplan. While a packet is in flight, verify **live monotonic GSAP path re-anchoring** (particle stays locked to the moving link without resetting backward) and live calibrated 2D distance updates on both canvas pills and Sidebar rows. Press `Escape` mid-drag to cancel. Click `< 5.0 CSS px` to select; double-click to inspect intercepted route navigation notice. |
| **Zoom & Pan (`0.5x..8.0x`)** | `viewport-zoom-in`, `viewport-zoom-out`, `viewport-fit` | Scroll-wheel zoom and drag empty canvas to pan. Verify `0.0 px` inter-layer drift between floorplan, zones, links, GSAP particles, and counter-scaled markers. |

---

## 5. Floorplan Contrast, Layers, Theme & Accessibility

| Control | `data-testid` | Purpose |
|---|---|---|
| **Map Variant** | `preview-toggle-map-variant` | Switches floorplan image between **Light CAD Blueprint** (`1600×960`) and **Dark Operations Schematic** (`1600×960`) to verify universal arbitrary-floorplan contrast halos. |
| **UI Theme** | `preview-toggle-theme` | Switches application chrome and `.dark` CSS tokens between **Light** and **Dark** themes independently of the uploaded map image brightness (testing all 4 combinations: Light UI + Light Map, Light UI + Dark Map, Dark UI + Light Map, Dark UI + Dark Map). |
| **Backdrop Contrast** | `preview-select-backdrop` | Applies non-destructive CSS backdrop filter (`original`, `muted`, `dimmed`) strictly to the `L01` floorplan raster `<img>` without dimming markers or links. |
| **Distance Mode** | `preview-select-distance-mode` | Switches distance pill visibility between `smart` (AABB collision-free), `hover` (selected/hovered/active only), and `always` (all calibrated links). |
| **RF Overlay (`L07`)** | `preview-toggle-rf` | Toggles compact tabular `RSSI · SNR` telemetry badges (strictly preserving `0.0 dB` SNR numerically and omitting empty `— · —` badges). |
| **Zones (`L03`)** | `preview-toggle-zones` | Toggles the 4 industrial planar zone polygons. |
| **Animations ON/OFF** | `preview-toggle-animations` | Disables all GSAP visual slots (`0` tweens) while keeping **`Accepted Packets` and Sidebar 10s `RX` recency badges 100% lossless**. |
| **Reduced Motion** | `preview-toggle-reduced-motion` | Overrides `prefers-reduced-motion: reduce`: runs **0 GSAP motion tweens** and displays static high-contrast directional midpoint chevrons + endpoint highlight rings until slot expiry. |

---

## 6. Synchronized Right-Hand Sidebar (`VizRealtimeSidebar`)

- **Bidirectional Hover & Selection:** Hovering or clicking a row (`viz-sidebar-row-${nodeKey}`) highlights the node and isolates its connected link on the map; clicking a map node scrolls its Sidebar row into view (`scrollIntoView({ block: "nearest" })`) and opens the pinned **Selected Device Inspector** (`viz-sidebar-inspector`).
- **Focus Crosshair (`viz-sidebar-focus-${nodeKey}`):** Smoothly zooms (`>= 185%`) and centers the `SpatialViewport` (or all 3 viewports in 3-Up Compare Mode) directly onto the target node.
- **Zero-Jump Stable Layout:** Rows remain deterministically ordered (`gatewayId ASC`, `nodeId ASC`) with fixed-width `42px` `RX` badge slots so `30`-packet bursts cause `0.0 px` vertical or horizontal layout shift.

---

## 7. Telemetry & Performance HUD (`preview-telemetry-hud`)

The bottom Zero-Shadow HUD strip reports live metrics directly from `PacketOrchestrator` and the imperative GSAP handle:
- `Accepted Packets` · `Active Slots (x/24)` · `Duplicate Drops` · `Evicted`
- `Active GSAP Tweens` (live DOM counter reading `gsap.globalTimeline.getChildren(true, true, true).length`, dropping cleanly to `0` at idle and `0` on unmount)
- `Stage React Renders` (imperative DOM counter confirming `0` React stage re-renders per animation frame during packet flight)
- `ISOLATED PREVIEW · 0 PRODUCTION API/DB WRITES` safety badge.
