# 08 — Visualization Design System, Tokens & Density LOD Specification

- **Document Role:** Wave 2 Canvas Semantic Token System, Optical Sizing & 4-Tier Density Specification (`AG-04 Design Director` + `AG-03 Frontend Architect`)
- **Code Counterpart:** [`clients/web-dashboard/src/lib/spatial/viz/tokens.ts`](../../clients/web-dashboard/src/lib/spatial/viz/tokens.ts) & [`geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts)
- **Canonical Chrome Authority:** [`clients/DESIGN.md`](../../clients/DESIGN.md) v2.0 & [`clients/web-dashboard/src/app/globals.css`](../../clients/web-dashboard/src/app/globals.css)

---

## 1. Chrome-to-Canvas Token Harmonization Boundary

[`clients/DESIGN.md`](../../clients/DESIGN.md) establishes a strict boundary between **Application Chrome** and **Map Canvas Visualization**:

1. **Application Chrome (`Header`, `Sidebar`, Toolbars, Inspector Panels, Modals, Cards):**
   - Strictly obeys `.card-zero-shadow`: `1px` solid `--color-border`, `8px` border radius, `40px` control height, `0px` box-shadow, zero gradients, zero animations.
   - **Prohibited Palette Guard:** Never uses the deprecated Stitch frontmatter `#FAF8FF` / `#004AC6` violet palette; strictly binds to the approved `DESIGN.md §2` Industrial Blue & Slate tokens.
2. **Map Canvas Stage (`[data-testid="spatial-stage"]`):**
   - Inherits the exact same semantic color families (`--color-interactive`, `--color-state-active`, `--color-state-connected`, `--color-state-warning`, `--color-state-critical`, `--color-state-offline`) so status colors carry identical meaning across tables, sidebars, and spatial markers.
   - Adds **canvas-scoped contrast tokens** (outer marker casings, link under-casings, translucent high-opacity pill fills, and non-destructive floorplan backdrop filters) required to guarantee WCAG 2.2 AA readability over arbitrary user-uploaded images.

---

## 2. Semantic Color Tokens (Light & Dark Parity)

All canvas renderers resolve colors through `src/lib/spatial/viz/tokens.ts` (matching CSS variables in `globals.css`):

### 2.1 Core Surface, Text & Structural Tokens

| Token Key (`VizThemeTokens`) | CSS Custom Property | Light Mode | Dark Mode | Canvas Role & Contrast Verification |
|---|---|---|---|---|
| `canvasBg` | `--color-canvas` | `#F5F7FA` | `#0B1220` | Viewport letterbox background outside map aspect frame |
| `surfaceBg` | `--color-surface` | `#FFFFFF` | `#172335` | Marker body fill, pill background base (`>= 12.6:1` text contrast) |
| `chromeBg` | `--color-chrome` | `#FFFFFF` | `#111C2E` | Surrounding toolbar & inspector chrome |
| `border` | `--color-border` | `#E2E8F0` | `#334155` | `1px` pill border & Resting marker divider |
| `textPrimary` | `--color-text-primary` | `#0F172A` | `#F8FAFC` | Node/Gateway codes, calibrated distance numerals (`15.8:1` Light / `15.4:1` Dark on surface) |
| `textSecondary` | `--color-text-secondary` | `#475569` | `#CBD5E1` | Secondary metadata, units, stale tags (`7.5:1` Light / `10.1:1` Dark on surface) |
| `interactive` | `--color-interactive` | `#2563EB` | `#93C5FD` | Selection/hover offset frame, `P2_MEDIUM` wave (`5.17:1` Light / `8.9:1` Dark vs surface/halo) |
| `selectionTint` | `--color-sidebar-selected` | `#DBEAFE` | `#1E3A5F` | Gateway inner hub tint (Concept B), selected badge fill |
| `markerHalo` | *(canvas casing)* | `#FFFFFF` | `#0B1220` | `1.5–2.0px` outer contrast casing separating markers from busy CAD lines |
| `markerOuterStroke` | *(canvas rim)* | `#CBD5E1` | `#475569` | Subtle outer structural boundary around light/dark surface discs |
| `linkIdleStroke` | `--color-state-offline` | `#64748B` | `#94A3B8` | Resting topology hairline (`0.36` Light / `0.38` Dark opacity) |
| `linkCasingStroke` | *(canvas casing)* | `#FFFFFF` | `#0B1220` | Dual-stroke under-casing (`0.78–0.82` opacity) beneath active/hovered links |
| `pillBg` | *(canvas badge)* | `rgba(255, 255, 255, 0.94)` | `rgba(23, 35, 53, 0.94)` | High-opacity flat pill backdrop (`0px` blur, `0px` shadow) |

### 2.2 Persistent Device Connection Status Tokens (Redundant Shape + Color)

To satisfy WCAG 2.2 AA `1.4.1 Use of Color` and `1.4.11 Non-text Contrast (>= 3.0:1)`, every connection state pairs semantic hue with a distinct geometric ring/core pattern:

| `NodeStatus` | Light Hex | Dark Hex | Geometric Marker Encoding (`ringPattern`) | Idle Link Style | Label (VI / EN) |
|---|---|---|---|---|---|
| `ONLINE` | `#15803D` | `#4ADE80` | **`solid`** — Solid filled core + continuous rim (`5.0:1` Light / `8.7:1` Dark vs halo) | Solid neutral hairline (`36–38%` alpha) | `Trực tuyến` / `Online` |
| `WAITING` | `#A16207` | `#FBBF24` | **`hollow-dot`** — `2px` amber ring + `4px` center pinpoint over surface fill (`5.0:1` Light / `9.8:1` Dark) | Fine `4 3` dashed hairline (`30%` alpha) | `Chờ xác nhận` / `Waiting` |
| `HANDSHAKE_FAIL` | `#B91C1C` | `#F87171` | **`notch-alert`** — `2px` critical ring + internal cross/bar glyph (`6.4:1` Light / `6.2:1` Dark) | `3 3` dashed critical-tinted hairline (`34%` alpha) | `Lỗi bắt tay` / `Handshake Fail` |
| `OFFLINE` | `#64748B` | `#94A3B8` | **`dashed-hollow`** — Hollow surface core + muted slate rim (`4.6:1` Light / `6.4:1` Dark), `0.78` marker opacity | `3 4` dashed neutral hairline (`24%` alpha) | `Ngoại tuyến` / `Offline` |
| `UNSYNCED` | `#64748B` | `#94A3B8` | **`dashed-hollow`** — Same neutral family as `OFFLINE`, distinct text label per `DESIGN.md §2` | `3 4` dashed neutral hairline (`24%` alpha) | `Chưa đồng bộ` / `Unsynced` |
| `UNKNOWN` | `#64748B` | `#94A3B8` | **`dashed-hollow`** — Same neutral family, explicit `Không rõ` / `Unknown` text label | `2 4` dotted neutral hairline (`22%` alpha) | `Không rõ` / `Unknown` |

**Gateway Operational Mode Mapping (`GatewayMode`):**
- `ACTIVE` / `AUTONOMOUS` (`online: true, operating: true`): Primary frame `--color-state-connected` (`#1D4ED8` / `#93C5FD`), operational corner pip `--color-state-active` (`#15803D` / `#4ADE80`).
- `BOOTSTRAP` / `RECOVERY` (`online: true, operating: false`): Primary frame `--color-state-connected`, corner pip `--color-state-warning` (`#A16207` / `#FBBF24`).
- `FAULT`: Primary frame `--color-state-critical` (`#B91C1C` / `#F87171`), corner pip `--color-state-critical`.
- `OFFLINE` (`online: false`): Dashed frame `--color-state-offline` (`#64748B` / `#94A3B8`), hollow corner pip.

### 2.3 Packet Event Severity Tokens (`AlertSeverity`)

| Severity | Light Hex | Dark Hex | Active Link Width | Particle Radius | Redundant Visual Distinction |
|---|---|---|---:|---:|---|
| `P0_EMERGENCY` | `#B91C1C` | `#F87171` | `2.5 CSS px` | `5.5 CSS px` | Double-ring source/arrival pulse + boldest comet/vector stroke (`priorityRank = 4`) |
| `P1_HIGH` | `#A16207` | `#FBBF24` | `2.3 CSS px` | `5.0 CSS px` | Bold single ring + high-contrast amber particle (`priorityRank = 3`) |
| `P2_MEDIUM` | `#2563EB` | `#93C5FD` | `2.1 CSS px` | `4.5 CSS px` | Standard single ring + interactive blue particle (`priorityRank = 2`) |
| `P3_NORMAL` | `#1D4ED8` | `#93C5FD` | `2.0 CSS px` | `4.0 CSS px` | Restrained single ring + connected blue particle (`priorityRank = 1`) |

### 2.4 RSSI Quality Tier Tokens (Layer 07 & Concept C Arcs)

Preserves existing project thresholds (`RfQualityOverlayLayer.tsx` & `rf_quality.test.ts`) while strictly preserving numeric `0.0 dB` SNR:

| Tier (`VizRssiQualityTier`) | Condition | Light Hex | Dark Hex | Concept C Arc Segments | Badge Border / Style |
|---|---|---|---:|---|---|
| `strong` | `!rfStale && rssiDbm >= -85` | `#15803D` | `#4ADE80` | `3 / 3` solid segments | Solid `stateActive` |
| `moderate` | `!rfStale && -105 <= rssiDbm < -85` | `#A16207` | `#FBBF24` | `2 / 3` solid segments | Solid `stateWarning` |
| `weak` | `!rfStale && rssiDbm < -105` | `#B91C1C` | `#F87171` | `1 / 3` solid segment | Solid `stateCritical` |
| `stale` | `rfStale === true && Number.isFinite(rssiDbm)` | `#64748B` | `#94A3B8` | `1 / 3` dashed segment | Dashed `stateOffline` + `STALE` tag |
| `missing` | `rssiDbm === null \|\| !Number.isFinite(rssiDbm)` | `#64748B` | `#94A3B8` | `0 / 3` fine dotted track | Muted `border` (suppressed at idle) |

---

## 3. Arbitrary Floorplan Contrast Kit & `BaseMapLayer` Backdrop Modes

Because an operator in Dark Mode may load a bright white architectural PNG (and an operator in Light Mode may load a dark satellite or factory photo), `resolveMapBackdropFilter(mode, theme)` provides three **non-destructive CSS presentation modes** applied strictly to the Layer 01 `<img>` element (zero mutation of the uploaded binary Blob):

| Backdrop Mode (`VizMapBackdropMode`) | Light Theme `<img>` CSS Filter & Scrim | Dark Theme `<img>` CSS Filter & Scrim | Operational Purpose |
|---|---|---|---|
| **`original`** *(Default)* | `filter: none`, scrim `0%` | `filter: none`, scrim `0%` | True-color floorplan inspection & CAD color verification |
| **`muted`** *(CAD Focus)* | `grayscale(38%) contrast(94%) opacity(0.86)` + `8%` `#F5F7FA` scrim | `grayscale(42%) brightness(0.78) contrast(95%)` + `18%` `#0B1220` scrim | Softens saturated colored rooms/furniture so semantic status markers stand out |
| **`dimmed`** *(High Telemetry Contrast)* | `grayscale(55%) opacity(0.68)` + `22%` `#F5F7FA` scrim | `grayscale(55%) brightness(0.56) saturate(0.72)` + `34%` `#0B1220` scrim | Night-shift / presentation focus mode; prevents blinding white blueprints in Dark Mode and makes live packet bursts unmistakable |

---

## 4. Optical Sizing & Typography Specification

All screen-space optical dimensions below represent **effective rendered CSS pixels** after counter-scaling (`computeMarkerCounterScale(zoomScale)` for DOM hit boxes and `computeCssToViewBoxScale(imageWidthPx, baseWidthPx, zoomScale)` for SVG vector strokes):

| Visual Element | Target Optical Range | Concept A | Concept B | Concept C | Accessibility / Hit-Testing Rule |
|---|---|---|---|---|---|
| **Node Visual Core** | `16–22 CSS px` | `18 px` (`14–16px` in LOD 3–4) | `20 px` (`16px` in LOD 3–4) | `20 px` core (`26 px` w/ RF arc) | Outer `1.5–2px` `markerHalo` always present |
| **Node Interactive Hit Box** | **`>= 32 × 32 CSS px`** | `36 × 36 px` | `36 × 36 px` | `36 × 36 px` | Centered `<button>` preserving `<5.0px` click vs `>=5.0px` drag |
| **Gateway Visual Hub** | `28–36 CSS px` | `32 × 32 px` (`rx=6px`) | `34 × 34 px` (`rx=10px`) | `36 × 36 px` hexagon | `1.6×–1.8×` node diameter + distinct polygon silhouette |
| **Gateway Interactive Hit Box** | **`>= 40 × 40 CSS px`** | `40 × 40 px` | `40 × 40 px` | `42 × 42 px` | Keyboard focusable (`:focus-visible` ring) |
| **Selection / Hover Frame** | Core `+ 8 CSS px` | `26 px` circle / `40 px` sq | `28 px` circle / `42 px` sq | `32 px` circle / `44 px` hex | `2px` `--color-interactive` stroke separated by `2px` clear gap |
| **Idle Link Width** | `1.0–1.5 CSS px` | `1.2 px` (`0.9–1.0px` LOD 3–4) | `1.25 px` (`0.95–1.05px` LOD 3–4) | `1.2 px` (`0.95–1.05px` LOD 3–4) | `1.0px` dashed when node is `OFFLINE`/`UNSYNCED`/`UNKNOWN` |
| **Active / Selected Link Width** | `2.0–2.5 CSS px` | `2.0–2.5 px` (by severity) | `2.1–2.5 px` (by severity) | `2.0–2.5 px` (by severity) | Backed by `+2.0 CSS px` `linkCasingStroke` under-path |
| **Packet Particle Head** | `4.0–6.0 CSS px` | `4.0–5.5 px` radius | `4.5–5.5 px` radius + `2px` core | `5.0–6.0 px` directional chevron | Scaled modestly by severity (`P3` `4px` → `P0` `5.5–6px`) |
| **Packet Fading Trail** | `14–22%` of link chord | `16%` straight tapered segment | `18%` De Casteljau Bezier subpath | `18%` 3-dash telemetry train | Retracts cleanly to `0` length upon Gateway arrival |
| **Source / Arrival Ripple** | `10–28 CSS px` radius | `10 → 22 px` (`GW: 16 → 23px`) | `11 → 25 px` (`GW: 17 → 25px`) | `12 → 26 px` `80°` sector (`GW: 18 → 26px`) | Strictly bounded (`<= 28px` radius); never encroaches adjacent rooms |
| **Node / Gateway ID Pill** | `10–11 px` mono | `10.5 px` (`font-weight: 600`) | `10.5 px` (`font-weight: 600`) | `10.5 px` (`font-weight: 600`) | `Inter` / monospace + `tabular-nums`, `1px` border, `4px` radius |
| **Distance / RF Telemetry Pill** | `11–12 px` tabular | `11 px` (`font-weight: 500`) | `11 px` (`font-weight: 500`) | `11 px` (`font-weight: 500`) | Vertical slotting: Node ID **below** (`+16px`), RF pill **above** (`-18px`) |

---

## 5. Four-Tier Density Level-of-Detail (LOD) Rules

`resolveVizLodTier(nodeCount, zoomScale)` in `src/lib/spatial/viz/geometry.ts` dynamically adapts visual density across 1 to 100+ placed nodes, with automatic zoom-in promotion (`zoomScale >= 2.2` promotes 1 tier gentler; `zoomScale >= 4.0` promotes 2 tiers gentler):

| LOD Tier | Placed Node Count (at `1.0×` zoom) | Node Visual Core | Node Code Labels (`N-001`) | Gateway ID Labels (`GW-01`) | Idle Link Opacity & Width | Distance Pills (`Smart` Mode) | RF Overlay (`showRfOverlay = true`) |
|---|---|---|---|---|---|---|---|
| **Tier 1 (Low)** | **`1 .. 15`** | Full size (`18–20px`) | **Visible** below all placed nodes | **Always visible** | `1.2–1.25px` @ `36–38%` | Up to **`12`** calibrated links `>= 68 CSS px` passing AABB collision check + Hover/Selected/Active | Compact top-slotted `RSSI · SNR` pill on nodes with telemetry (`missing` `— · —` suppressed at idle!) |
| **Tier 2 (Medium)** | **`16 .. 35`** | Standard (`18–20px`) | **Smart non-colliding** or Hovered / Selected / Active-RX | **Always visible** | `1.1px` @ `32%` | Up to **`6`** longest non-colliding calibrated links + Hover/Selected/Active | Compact RSSI tier micro-chip / Concept C segmented arc; full `RSSI · SNR` on hover/select/active |
| **Tier 3 (High)** | **`36 .. 65`** | Compact (`16px`) | **Hidden at idle**; revealed on Hover, Select, Focus, or Active Wave | **Always visible** | `1.0px` @ `26%` (`16%` when another node is hovered) | **Hover / Selected / Active Wave only** (`0` ambient midpoint pills) | Concept C `270°` segmented arc or `4px` tier pip; full readout on hover/select |
| **Tier 4 (Dense)** | **`66 .. 100+`** | Precision (`14–16px`, `36px` hit box kept!) | **Hidden at idle** (or zoom `>= 2.2×` promotes locally to Tier 3/2) | **Always visible** | `0.9px` @ `20%` (`14%` when another node is hovered) | **Hover / Selected / Active Wave only** | Micro-encoding only; right-hand `NetworkNodeListPanel` serves as dense numeric table |
