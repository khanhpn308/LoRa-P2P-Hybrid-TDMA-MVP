# ADR-VIZ-003: Isolated Preview Workbench (`/dev/network-visualization-preview`) & Auth/Production Safety Boundary

- **Status:** Accepted (Wave 2 Architecture Gate)
- **Date:** 2026-12-08
- **Deciders:** AG-03 Frontend Architect, AG-00 Swarm Coordinator
- **References:** [`04_REPOSITORY_DISCOVERY.md` §5.3](../04_REPOSITORY_DISCOVERY.md), [`02_SWARM_PLAN.md`](../02_SWARM_PLAN.md)

---

## Context

Stakeholders require an interactive side-by-side comparison workbench at `/dev/network-visualization-preview` to evaluate **Concept A (`Minimal Signal Flow`)**, **Concept B (`Curved Data Stream`)**, and **Concept C (`RF Radar Network`)** across Light/Dark themes, floorplan contrast modes (`original | muted | dimmed`), density tiers (`10 / 25 / 50 / 100` nodes), single-packet and `>24` burst simulations, zoom `[0.5×, 8.0×]`, and `prefers-reduced-motion` **before** any human decision is made to modify production `/network-map`.

Phase 0 discovery (`04_REPOSITORY_DISCOVERY.md` §1.2 & §5.3) identified two critical architectural constraints:
1. Production `/network-map/page.tsx` and `src/components/spatial/*.tsx` carry **124 E2E `data-testid` selectors** and **25 full-stack CDP scenarios (`E2E-01..25`)** that must suffer zero regressions.
2. `RootLayout` wraps all routes in `AppProviders` (`ThemeProvider → AuthProvider → RealtimeProvider → AuthGuard`), where `AuthGuard.tsx` redirects unauthenticated requests (`pathname !== "/login"`) to `/login`, while `RealtimeProvider` connects to WSS `/api/v1/ws/realtime` only when `isAuthenticated === true`.

---

## Decision

1. **Strict Production File Freeze Until Human Design Acceptance:**
   - Production `/network-map/page.tsx` and existing `src/components/spatial/{BaseMapLayer,GridCalibrationLayer,ZonePolygonLayer,NetworkLinksLayer,DeviceMarkersLayer,SignalAlertLayer,RfQualityOverlayLayer,NetworkNodeListPanel,PresentationOverlay,RfAnalyticsPanel,SpatialViewport}.tsx` remain **100% untouched** throughout Concept A/B/C development and verification.
   - All shared redesign logic resides under `src/lib/spatial/viz/*` and `src/components/spatial/viz/*`, consumed exclusively by `src/app/dev/network-visualization-preview/*`.

2. **Self-Contained Deterministic Synthetic Fixtures (Zero Production API / DB / WSS Coupling):**
   - `/dev/network-visualization-preview` operates strictly on in-memory deterministic synthetic floorplans (including both Light CAD Blueprint and Dark Facility Blueprint SVG/Canvas data URIs + custom local file preview via `URL.createObjectURL` in browser memory only) and deterministic device/event generators (`10`, `25`, `50`, `100` nodes; sparse uplink, multi-gateway fan-in, `>24` burst, offline/waiting/handshake-fail fault mix).
   - The preview route issues **zero REST API calls** (`/api/v1/*`) and **zero mutating HTTP requests**.

3. **Narrowly Scoped Read-Only `AuthGuard` Exemption for `/dev/network-visualization-preview`:**
   - When Wave 4 integrates the preview route, `AuthGuard.tsx` may exempt **only** the exact pathname `/dev/network-visualization-preview` (matching `/login`'s public-route check) so headless CDP visual QA and local design reviewers can load `/dev/network-visualization-preview` directly without credentials.
   - **Security Invariant:** Because `RealtimeContext` gates WebSocket ticket negotiation on `autoConnect: isAuthenticated`, an unauthenticated visit to `/dev/network-visualization-preview` opens **zero WSS connections**, reads **zero JWT tokens**, touches **zero `AppShell` authenticated endpoints**, and exposes **zero production tenant/device data**. All other application routes (`/`, `/monitoring`, `/network-map`, `/gateways/*`, `/nodes/*`, `/users/*`, `/test`, `/settings`) retain their mandatory `AuthGuard` + `AppShell` enforcement unchanged.

---

## Consequences

- **Zero Risk to Production Stack:** Existing 109 unit tests and 25 E2E scenarios remain completely insulated from concept experimentation.
- **Reproducible Visual Verification:** Headless Chrome CDP (`1440×900` & `1280×800`) can deterministically render, step, and screenshot all three concepts across identical topology seeds and packet bursts.
- **Explicit Promotion Gate:** Promoting a winning concept (or hybrid) into `/network-map` requires an explicit post-review `HUMAN_DESIGN_ACCEPTANCE` sign-off and an adapter preserving all 124 E2E `data-testid` hooks.
