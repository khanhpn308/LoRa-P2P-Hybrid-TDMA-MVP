# ADR-VIZ-001: Co-Registered SVG + DOM Hit-Target + Single-rAF Rendering Strategy

- **Status:** Accepted (Wave 2 Architecture Gate)
- **Date:** 2026-12-08
- **Deciders:** AG-03 Frontend Architect, AG-04 Design Director, AG-08 Packet Animation Engineer
- **Scope:** Redesign of Spatial Network Map Topology & Real-time Packet Visualization (`clients/web-dashboard`)

---

## Context

The spatial network map renders `1..4` Gateways, `1..100+` LoRa sensor Nodes, planar spatial Zones, same-map logical Node↔Gateway links, and up to `MAX = 24` concurrent real-time uplink packet animations co-registered over an arbitrary user-uploaded floorplan image (`PNG/JPEG/WebP`, `1..8192 px`) across zoom levels `[0.5×, 8.0×]`.

We must choose a rendering technology stack for Concepts A, B, and C that satisfies:
1. Razor-sharp vector quality across `[0.5×, 8.0×]` zoom and HiDPI (`dpr = 1..3`) displays.
2. `0.0 px` coordinate drift between the floorplan image, zones, links, packet animations, and draggable device markers.
3. Full accessibility (`<button>` keyboard tabbing, `:focus-visible`, ARIA attributes, `prefers-reduced-motion`) and preservation of the `< 5.0 CSS px` click vs `>= 5.0 CSS px` pointer-captured CAS drag state machine.
4. Zero new npm dependencies (`package.json` untouched) and compatibility with `node --test --experimental-strip-types`.

---

## Options Evaluated

### Option 1: Shared Affine-Stage Inline SVG (Links & Waves) + Counter-Scaled DOM Interactive Hit-Targets + Single-rAF `PacketAnimationEngine` *(Selected)*
- **Mechanism:** Co-register inline `<svg viewBox="0 0 W H">` planes for static/active links and `<= 24` moving packet vectors alongside counter-scaled HTML `<button>` hit targets (`>=36px` Node, `>=40px` Gateway) inside the single CSS-transformed stage (`translate3d(panX, panY, 0) scale(scale)`), updating active animations through a single shared `requestAnimationFrame` loop that halts completely at idle.
- **Pros:**
  - `0` npm dependencies (`0 KB` third-party bundle overhead).
  - `0.0 px` inter-layer drift because browser compositor applies one affine matrix to `<img>`, `<svg>`, and marker `<button>` anchors simultaneously.
  - Infinite vector sharpness at `8.0×` zoom; native CSS variable support (`--color-*`) for instant Light/Dark switching.
  - Native DOM accessibility, keyboard focus, pointer capture, and `data-testid` E2E compatibility.
  - With pure arithmetic De Casteljau Bezier subdivision (`geometry.ts`) and `MAX = 24` active animations, per-frame SVG attribute updates touch `< 75` lightweight vector nodes (`< 0.4 ms/frame` on desktop hardware).
- **Cons:**
  - Would not scale to `5,000+` simultaneous animated particles (irrelevant to LoRa P2P MVP where `node_id ∈ [1..254]` per Gateway and active waves are bounded at `24`).

### Option 2: Full HTML5 Canvas 2D Topology & Marker Renderer
- **Pros:** Fast immediate-mode drawing for thousands of primitives; built-in `ctx.quadraticCurveTo`.
- **Cons:**
  - Loses native DOM `<button>` keyboard tabbing, screen-reader semantics, CSS `:focus-visible`, and existing `data-testid="marker-node-*"` / `network-link-*` DOM selectors required by `E2E-01..25`.
  - Requires manual DPR backing-store reallocation up to `8.0×` zoom (risking giant canvas memory allocations or blurry upscaling) and custom spatial hit-testing indices duplicating browser DOM hit-testing.

### Option 3: WebGL / Graph Libraries (`deck.gl TripsLayer`, `Flowmap.gl`, `PixiJS`, or `React Flow`)
- **Pros:** GPU shader trails (`TripsLayer`) or prebuilt node-edge editors (`React Flow`).
- **Cons:**
  - Violates zero-new-dependency constraint (`+250 KB .. 1.2 MB` gzipped bundle bloat).
  - WebGL context creation/loss overhead and separate camera/projection matrices introduce sub-pixel drift against authenticated HTML `<img>` floorplans and break CAS pointer-capture drag workflows.

---

## Decision

Select **Option 1**: **Co-registered Affine-Stage Inline SVG + Counter-Scaled DOM Interactive Hit-Targets + Single-rAF `PacketAnimationEngine`**, backed by pure TypeScript math modules (`src/lib/spatial/viz/{contracts,tokens,geometry,animationEngine}.ts`).

We borrow the **visual grammar** of `deck.gl TripsLayer` (fading comet tails via De Casteljau quadratic Bezier subpaths), `Flowmap.gl` (bounded directional arcs & hover focus-isolation), and `ANSI/ISA-101` (calm neutral idle topology) while keeping runtime dependencies at zero and DOM/E2E ergonomics 100% native.

---

## Consequences

- **Positive:** Zero `package.json` changes; 100% unit-testable under `node --test --experimental-strip-types`; seamless future cutover to `/network-map` preserving all 124 `data-testid` hooks.
- **Guardrail:** Renderers must never call `getTotalLength()` / `getPointAtLength()` or apply SVG `<feGaussianBlur>` filters during animation frames; all path sampling uses closed-form analytic functions in `src/lib/spatial/viz/geometry.ts`.
