# 11A — Concept A: Minimal Signal Flow (Implementation & Design Specification)

- **Concept ID:** `concept-a` (`Minimal Signal Flow` / *Luồng Tín Hiệu Tối Giản*)
- **Role:** AG-05 Concept A Designer & Implementer
- **Architecture Base:** Option B Hybrid GSAP Core (`PacketOrchestrator` + `GsapPacketFlowLayer` with `flowStyle="minimal-straight"`)
- **Primary Operational Persona:** 24/7 Industrial Control-Room Shift Operator (ANSI/ISA-101 HPHMI + `clients/DESIGN.md` v2.0 Zero-Shadow)
- **Owned Implementation Files:**
  - `clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/conceptAMeta.ts`
  - `clients/web-dashboard/src/components/spatial/viz/concepts/concept-a/ConceptAStage.tsx`
  - `docs/network-visualization-redesign/11A_CONCEPT_A_MINIMAL_SIGNAL_FLOW.md`

---

## 1. Design Thesis & Industrial Ergonomics

Concept A (**Minimal Signal Flow**) maximizes signal-to-noise ratio for continuous 8–12 hour industrial monitoring shifts across 1 to 100+ battery-powered LoRa P2P sensor nodes (`ADR-0004` event-driven CAD + CSMA/CA MAC V2):

1. **Calm Idle, Unmistakable Events:** Zero pixels move when no packet slots are active (zero breathing LEDs, zero idle dashes, zero synthetic RF coverage discs). Faults and live `ALERT_TRIGGERED` uplinks break through a quiet Slate topology immediately.
2. **Zero-Shadow Discipline & Floorplan Contrast Resilience:** All pills, zone tags, and markers obey `0px` decorative drop-shadows (`boxShadow: "none"`), using `2px` outer surface halos (`tokens.markerHalo`) and `+2 CSS px` link under-casings (`tokens.linkCasingStroke`) so topology stays WCAG 2.2 AA legible over blinding white CAD blueprints and dark facility maps alike.
3. **Zero-60Hz React Re-Render Architecture:** `ConceptAStage` is wrapped in `React.memo` and mounts the shared 24-slot `GsapPacketFlowLayer` (`flowStyle="minimal-straight"`), delegating all 4-phase packet motion to GSAP imperative timelines with zero per-frame React state updates.

---

## 2. Layer-by-Layer Architecture (`data-testid="viz-stage-concept-a"`)

| Layer | Z-Index | Element / Mechanism | Key Invariants |
|---|---:|---|---|
| **L01 Base Map** | `z-10` | `<img>` (`object-fill`, `pointer-events-none`) + optional backdrop scrim / SVG blueprint grid fallback | Applies `resolveMapBackdropFilter(mapBackdropMode ?? "original", theme).cssFilter` strictly to the map image (never mutating markers/links). Uses unique `useId()` SVG pattern when `map.imageUrl` is absent. |
| **L03 Planar Zones** | `z-20` | `<svg viewBox="0 0 W H">` `<polygon>` + counter-scaled top-left corner tags | Rendered when `showZoneOverlay !== false && zones?.length`. `0.08` fill opacity, `1.0 CSS px` crisp dashed stroke (`5 3`), and top-left vertex corner label tags so tags never collide with centered device markers. |
| **L04 Straight Trimmed Links** | `z-30` | `<svg viewBox="0 0 W H">` two-pass `<path>` layers (`idle` then `elevated`) | **100.0% pixel-aligned** with `GsapPacketFlowLayer` (`flowStyle="minimal-straight"`): exact `computeCssToViewBoxScale(imageWidthPx, baseWidth \|\| 900, scale \|\| 1)`, `11 CSS px` node trim, and `16 CSS px` gateway trim via `trimLineEndpoints` + `computeStraightTrajectory`. |
| **L04b Distance Pills** | `z-35` | Counter-scaled HTML `tabular-nums` pills (`10px` Inter, `94%` surface, `1px` border, `0px` shadow) | Offset **`11 CSS px` perpendicularly** along the deterministic upward/rightward link unit normal so pills NEVER cover the link stroke. Filtered via `selectVisibleDistanceLinkKeys` (`smart \| hover \| always`, passing marker AABBs as `occupiedBoxesCssPx`). Uncalibrated `"—"` pills are suppressed unless explicitly hovered/selected. |
| **L05 + L07 Device Markers & Labels** | `z-50` | Counter-scaled wrapper divs (`computeMarkerCounterScale`) with transparent interactive `<button>` hit-targets & crisp inline SVGs | Nodes (`36×36px` hit-target, `data-testid="viz-node-${nodeKey}"`) and Gateways (`42×42px` hit-target, `data-testid="viz-gw-${gatewayId}"`) carry `data-spatial-interactive="true"` and strictly orthogonal 3-channel visual encoding. |
| **L06 Shared GSAP Packet Layer** | `z-60` | `<GsapPacketFlowLayer ref={packetFlowRef} flowStyle="minimal-straight" ... />` | Pre-allocated 24-slot pool driving 4-phase causal motion: Source Ring → Straight Bead + Fading Trail → Rounded-Square Gateway Pulse → Calm Decay, plus static directional chevron fallback under `reducedMotion`. |

---

## 3. Link Focus Isolation & Calm Idle Hierarchy

- **Idle Online / Waiting Links:** `1.2 CSS px` solid neutral Slate (`0.36` opacity at Tier 1; gracefully attenuated via `resolveLodProfile(lodTier)` at Tiers 3–4 for 50–100 nodes).
- **Idle Offline / Fault Links (`OFFLINE`, `HANDSHAKE_FAIL`, `UNSYNCED`, `UNKNOWN`):** `1.0 CSS px` micro-dashed (`3 4`) at `0.24` opacity (`HANDSHAKE_FAIL` subtly tinted critical when not focus-dimmed).
- **Focus Isolation:** Whenever any node or gateway is hovered or selected (`selectedNodeKey || hoveredNodeKey || selectedGatewayId || hoveredGatewayId`), all unrelated links recede to **`0.15` opacity**, while connected links (and links in `activeLinkKeys`) elevate in Paint Pass 2 to **`2.1 CSS px`** backed by a **`4.1 CSS px` (`+2.0 CSS px`) contrast surface under-casing**.

---

## 4. Orthogonal 3-Channel ISA-101 Marker Encoding

Concept A enforces complete visual orthogonality so operator state inspection never loses persistent health status during hover or packet bursts:

### 4.1 Node Markers (`18px` T1/T2 · `15px` T3 · `13px` T4 inside `36×36px` button)

| Channel | State Source | Visual Grammar |
|---|---|---|
| **Channel 1: Connection Status** *(Immutable)* | `node.status` | `ONLINE`: solid emerald core + crisp halo micro-dot · `WAITING`: `2px` hollow amber ring + amber center dot · `HANDSHAKE_FAIL`: critical red core + crisp inner `×` cross SVG · `OFFLINE`/`UNSYNCED`/`UNKNOWN`: muted slate hollow `1.75px` ring at `78%` opacity. |
| **Contrast Halo** | Always present | `2px` solid `tokens.markerHalo` ring separating core from arbitrary CAD/dark map lines. |
| **Channel 2: RF Activity** | `activeNodeKeys.has(nodeKey)` or `telemetryStats.activeRxNodeKeys` | Crisp `1.5px` outer energy rim (`r = coreRadius + 3.25px`) colored by active packet severity (or `tokens.interactive` for 10s recency) without touching the status core. |
| **Channel 3: UI Selection / Hover / Focus** | `selection.{selected,hovered,focused}NodeKey` | Crisp `+4px` offset `2px` `tokens.interactive` ring (`r = coreRadius + 5.75px`) clearing both the halo and RF rim cleanly. |

### 4.2 Gateway Concentrator Hubs (`32×32px` Rounded Square `rx=6px` inside `42×42px` button)

- Precision `32×32px` rounded-square (`6px` radius) framed by a `2px` outer contrast halo and `2px` operational stroke (`solid` when connected, `4 3` dashed when offline).
- Clean geometric tower/concentrator SVG glyph (mast, base pedestal, symmetric RF antenna arcs).
- Corner online/operational mode LED pip (`ACTIVE`/`AUTONOMOUS` emerald, `BOOTSTRAP`/`RECOVERY` amber, `FAULT` critical, `OFFLINE` hollow slate).
- Channel 2 RX rim highlight (`1.5px` rounded square) when `activeGatewayIds.has(gw.gatewayId)` and Channel 3 `+4px` offset selection frame when hovered/selected.
- Pinned `11px` monospace `gatewayId` plate below (`+21px`) visible at all LOD tiers.

---

## 5. Density LOD & Zero-Collision Label Slotting (`1 → 100+` Nodes)

`lodTier = lodTierOverride ?? resolveVizLodTier(nodes.length, frame.scale)` scales visual density cleanly across all benchmark presets (`1, 10, 25, 50, 100` nodes):

| Density / LOD Tier | Node Core | Below Node (`+13px`): `10.5px` Mono `nodeCode` | Above Node (`-15px`): `10px` Tabular RF Badge (`showRfOverlay`) | Smart Distance Pills |
|---|---:|---|---|---|
| **Tier 1 (`1..15`)** | `18px` | Ambient on all nodes | Ambient on nodes with finite RSSI or SNR (empty `—` suppressed) | Up to 12 non-colliding calibrated + active + hover/select |
| **Tier 2 (`16..35`)** | `18px` | Hover, Selected, Focused, or Active (`activeNodeKeys`) | Hover, Selected, Focused, or Active (finite telemetry only) | Up to 6 non-colliding calibrated + active + hover/select |
| **Tier 3 (`36..65`)** | `15px` | Hover, Selected, Focused, or Active | Hover, Selected, Focused, or Active (finite telemetry only) | Active + Hover/Select only (`0` ambient) |
| **Tier 4 (`66..100+`)** | `13px` | Hover, Selected, Focused, or Active | Hover, Selected, Focused, or Active (finite telemetry only) | Active + Hover/Select only (`0` ambient) |

Because `nodeCode` anchors downward from `top: calc(50% + 13px)` and the RF telemetry badge anchors upward from `bottom: calc(50% + 15px)`, they maintain a guaranteed `28px` vertical clearance around the marker center (`0.0px` overlap), and hovered/selected markers elevate `zIndex` cleanly above neighbors.

---

## 6. Pointer Interaction & Live GSAP Drag Re-Anchoring

- **Click vs Drag Threshold (`5.0 CSS px`):** Pointer capture on node (`canDragNodes`) and gateway (`canDragGateways`) buttons separates `< 5.0 CSS px` clicks (toggles `onSelectNode` / `onSelectGateway`) from `>= 5.0 CSS px` drags.
- **Double-Click & Keyboard:** Double-click invokes `onNavigateNodeDetail` / `onNavigateGatewayDetail`. `Enter`/`Space` toggles selection; `Focus`/`Blur` syncs `onFocusNode`.
- **Live Re-Anchoring:** During drag, normalized coordinates `(clientX - stageRect.left) / stageRect.width` clamped to `[0.01, 0.99]` invoke `onNodeDrag` / `onGatewayDrag` and immediately call `packetFlowRef?.current?.reanchorNode` / `reanchorGateway` (plus post-prop-commit sync) so in-flight GSAP packets re-anchor monotonically with zero jump. `pointerup` commits via `onNodeDragCommit` / `onGatewayDragCommit`; `Escape` cancels and restores original coordinates without committing.

---

## 7. Verification Receipt

- `cd "$WT/clients/web-dashboard" && npx eslint src/components/spatial/viz/concepts/concept-a/ && npx tsc --noEmit` → **EXIT 0** (`0` errors, `0` warnings, `0` `any` types).
- Verified scope isolation: only the 3 Concept A owned files inside `$WT` were created; root `main`, `/tmp/wt-issue-542`, production `/network-map`, and sibling concept files remain untouched.
