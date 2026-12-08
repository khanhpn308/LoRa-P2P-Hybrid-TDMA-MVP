# 13 — Phase 5 Functional Test & Visual Evidence Report

- **Executed By:** `baseline-evidence` (`AG-11/AG-12` Functional QA & Visual Evidence Agent, `Gemini 4 Hydrogen - High`)
- **Worktree:** `/home/khanh/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP/.worktrees/wt-542-viz-redesign` (`experiment/542-network-viz-redesign`)
- **Target Tested:** `http://127.0.0.1:3108/dev/network-visualization-preview` (`next start -p 3108`, cleanly shut down after run)
- **Browser & Viewport:** `Chrome/155.0.8059.84` via zero-dep CDP v1.3 (`1440×900`, `dpr=1`)
- **Execution Log:** [`evidence/tests/phase5_functional_nonregression.log`](evidence/tests/phase5_functional_nonregression.log)

---

## 1. Automated Static, Unit & Browser Suite Summary

| Suite / Gate | Command / Harness | Result | Measured Counts & Notes |
|---|---|---|---|
| **Unit Tests** | `npm --prefix "$WT/clients/web-dashboard" test` | **PASS (`EXIT 0`)** | `119/119` passed across `36` suites (`0` fail, `0` skipped, `736.9 ms`), covering `spatial_viz_engine.test.ts` (`PacketOrchestrator`, geometry, LOD, AABB) and `spatial_viz_fixtures.test.ts`. |
| **ESLint 10** | `npm --prefix "$WT/clients/web-dashboard" run lint` | **PASS (`EXIT 0`)** | `0` errors, `0` warnings (`@typescript-eslint/no-explicit-any: error`). |
| **TypeScript** | `(cd "$WT/clients/web-dashboard" && ./node_modules/.bin/tsc --noEmit)` | **PASS (`EXIT 0`)** | `0` type errors across all preview, concept, core, and existing dashboard modules. |
| **Chrome CDP Functional Suite** | `phase5_functional_and_visual.mjs` on `PORT=3108` | **PASS (`6 / 6` Suites)** | `0` uncaught `pageErrors`, `0` `consoleErrors`, **`0` mutating `/api/` HTTP requests**, `0 px` horizontal overflow (`scrollWidth: 1440 <= innerWidth: 1440`) across all 14 captures. |

---

## 2. Functional Test Matrix (`FT-01 .. FT-06`)

| ID | Scenario & Assertions Verified | Measured Output | Status |
|---|---|---|---|
| **FT-01** | **Concept A, B, C Rendering Across `1, 10, 25, 50, 100` Nodes:** Verify `viz-stage-concept-{a,b,c}` mounts and renders exact node & gateway counts (`1/1`, `10/1`, `25/2`, `50/3`, `100/3`). | Exact match across all `15` `(concept × density)` combinations (`100` nodes / `3` gateways at max preset). | **PASS** |
| **FT-02** | **3-Up Synchronized Side-by-Side Compare Mode:** Toggle `preview-toggle-compare`, verify all 3 stages mount together, trigger `Multi-Node (6)` (`preview-trigger-multi`), assert all 3 GSAP pools animate in lockstep. | `compareActiveCounts`: `A = 6`, `B = 6`, `C = 6` active slots simultaneously. | **PASS** |
| **FT-03** | **Bidirectional Canvas ↔ Sidebar Selection, Inspector, `RX` Badge & Focus:** Click map marker `GW-01:1` → verify inspector; click sidebar row `GW-02:2` (`ONLINE`) → verify inspector sync; trigger single packet → verify `viz-sidebar-rx-GW-02:2`; click Focus crosshair (`viz-sidebar-focus-GW-02:2`) → verify viewport zoom. | `rxBadgeVisible: true`, `zoomAfterFocus: "185%"`, inspector fields (`GW-02`, `MAC`, `(0.752, 0.179)`, `72.4 m`, `-85 dBm · 2.7 dB`, `3446 mV`) verified. *(See Finding F-01 below regarding `<button onFocus>` zoom behavior.)* | **PASS** *(with Finding F-01)* |
| **FT-04** | **Live Node Status Switch & Sidebar Search/Filters:** Cycle selected node status (`HANDSHAKE_FAIL` → `ONLINE`); filter sidebar by search `"GW-02"`, status `"WAITING"`, and RF `"stale"`. | `data-node-status="HANDSHAKE_FAIL"` updated immediately; search `"GW-02"` → `10/25`; `WAITING` filter → `3` rows; `stale` filter → `5` rows. | **PASS** |
| **FT-05** | **Live Drag Distance Update, Zoom/Pan, Backdrop & Distance Modes:** Drag `GW-01:1` (`+110, +65` px) and verify live 2D distance update; zoom in & fit; switch backdrop `dimmed`; compare `always` vs `hover` distance pills. | `distBefore: "85.1 m"` → `distAfter: "131.4 m"`; `zoomInPct: "231%"`; `imgFilterDimmed: "grayscale(55%) opacity(0.68)"`; `pillsAlways: 25` vs `pillsHover: 1`. | **PASS** |
| **FT-06** | **Packet Lifecycle, `MAX=24` Burst Cap, 3-Key Dedup, Anim OFF, Reduced Motion & Reset (`50` Nodes):** Trigger single (`1`), multi (`6`), burst (`30`), duplicate (`1`); reset; test `Anim OFF` (`6` packets) & `Reduced ON` (`6` packets); reset. | `burstAccepted: 37`, `burstSlots: "24/24"`, `burstEvicted: 13`, `dupDrops: 1`; `animOffAccepted: 6` (`0` tweens); `reducedAccepted: 12` (`0` motion tweens); `postResetTweens: 0`. *(See Finding F-02 regarding `packetSeqRef` overlap.)* | **PASS** *(with Finding F-02)* |

---

## 3. Visual Evidence Gallery (`1440×900`, 14 Real Browser Captures)

All screenshots are archived in `$WT/docs/network-visualization-redesign/evidence/{concept-a,concept-b,concept-c}/`:

| Concept / View | Idle Light (`25n`) | Active Light (`25n`) | Active Dark (`25n`) | High-Density Burst (`100n`) |
|---|---|---|---|---|
| **Concept A (`Minimal Signal Flow`)** | [`01_concept_a_idle_light_25n.png`](evidence/concept-a/01_concept_a_idle_light_25n.png) | [`02_concept_a_active_light_25n.png`](evidence/concept-a/02_concept_a_active_light_25n.png) | [`03_concept_a_active_dark_25n.png`](evidence/concept-a/03_concept_a_active_dark_25n.png) | [`04_concept_a_high_density_100n.png`](evidence/concept-a/04_concept_a_high_density_100n.png) |
| **Concept B (`Curved Data Stream`)** | [`01_concept_b_idle_light_25n.png`](evidence/concept-b/01_concept_b_idle_light_25n.png) | [`02_concept_b_active_light_25n.png`](evidence/concept-b/02_concept_b_active_light_25n.png) | [`03_concept_b_active_dark_25n.png`](evidence/concept-b/03_concept_b_active_dark_25n.png) | [`04_concept_b_high_density_100n.png`](evidence/concept-b/04_concept_b_high_density_100n.png) |
| **Concept C (`RF Radar Network`)** | [`01_concept_c_idle_light_25n.png`](evidence/concept-c/01_concept_c_idle_light_25n.png) | [`02_concept_c_active_light_25n.png`](evidence/concept-c/02_concept_c_active_light_25n.png) | [`03_concept_c_active_dark_25n.png`](evidence/concept-c/03_concept_c_active_dark_25n.png) | [`04_concept_c_high_density_100n.png`](evidence/concept-c/04_concept_c_high_density_100n.png) |

Special Comparative & Sync Captures:
- **3-Up Synchronized Compare (Active Multi-Node):** [`evidence/concept-a/05_side_by_side_3up_compare_active.png`](evidence/concept-a/05_side_by_side_3up_compare_active.png) — confirms Concept A, B, and C animate `6/6` concurrent slots simultaneously in lockstep.
- **Sidebar Sync & Selected Device Inspector:** [`evidence/concept-b/05_sidebar_sync_selected_inspector.png`](evidence/concept-b/05_sidebar_sync_selected_inspector.png) — confirms pinned inspector, `RX` badge, and zero-shadow layout.

---

## 4. Visual & UX Findings Observed During Screenshot Inspection

1. **Finding F-01 (`MEDIUM` — Accidental `185%` Viewport Zoom on Canvas Marker Click):**
   - **Evidence:** Visible in [`05_sidebar_sync_selected_inspector.png`](evidence/concept-b/05_sidebar_sync_selected_inspector.png) (`185%` zoom focused on Bay 01 while `GW-02:2` is selected).
   - **Root Cause:** `ConceptAStage.tsx:1367`, `ConceptBStage.tsx`, and `ConceptCStage.tsx:1308` invoke `onFocusNode?.(node.nodeKey)` inside `<button onFocus>`, while `network-visualization-preview/page.tsx:457-492` wires `handleFocusNode` (which triggers `targetScale = 1.85` pan/zoom) to `onFocusNode`. Clicking any map node focuses the `<button>` and unintentionally zooms the viewport to `185%`.
   - **Recommended Fix (Phase 7):** Separate keyboard focus highlight (`onFocusNode`) from explicit viewport zoom-to-node (`onZoomToNode`, triggered solely by the Sidebar Focus crosshair button).

2. **Finding F-02 (`LOW` — `packetSeqRef` Sequence Overlap Between Burst and Multi Triggers):**
   - **Evidence:** Observed during `FT-06` before isolating `Anim OFF` behind `preview-reset`: `network-visualization-preview/page.tsx:632` advances `packetSeqRef.current += 50` before emitting `30` burst events (`seq .. seq+29`), so a subsequent `handleTriggerMulti` (`+= 10`, line `621`) generates `eventRef` values inside `[seq, seq+29]`, triggering `1` legitimate 3-key `PacketOrchestrator` deduplication drop (`5/6` instead of `6/6` new packets).
   - **Recommended Fix (Phase 7):** Advance `packetSeqRef.current += 100` (or `+= batch.length`) *after* generating batch/burst sequences.

3. **Finding F-03 (`LOW` — Active `RF ON` Badge Overlap at `100` Nodes During `24`-Slot Burst & 3-Up Narrow Cells):**
   - **Evidence:** Visible in [`04_concept_a_high_density_100n.png`](evidence/concept-a/04_concept_a_high_density_100n.png), [`04_concept_b_high_density_100n.png`](evidence/concept-b/04_concept_b_high_density_100n.png), [`04_concept_c_high_density_100n.png`](evidence/concept-c/04_concept_c_high_density_100n.png), and [`05_side_by_side_3up_compare_active.png`](evidence/concept-a/05_side_by_side_3up_compare_active.png).
   - **Observation:** At Tier 1–2 (`25` nodes), `-15..-17px` RF pills and `+13..+15px` node labels have zero vertical collision. At `100` nodes during a `24`-slot burst with `RF ON`, all `24` active nodes simultaneously reveal full `-80 dBm · 7.8 dB` pills, causing localized pill-to-pill overlap near dense Gateway clusters (`GW-01`, `GW-02`). Additionally, L03 zone tags overlap the SVG floorplan's baked-in `BAY 01 · KHU LÒ NHIỆT` title text.
      - **Recommended Polish (Phase 7):** At Tier 3–4 (`>=36` nodes), show compact RF pills strictly on hovered/selected/focused nodes (or apply greedy AABB suppression to active RF pills), and shift floorplan SVG bay labels slightly downward (`y + 22px`).

---

## 5. Round 2 — Wave 7 Post-Refinement Re-Verification (`2026-12-08T09:32:15Z`)

After Wave 7 surgical refinements (`W7-01 .. W7-07`), all 4 build/verification gates and Chrome CDP Round 2 checks were re-executed on freshly built `.next/` (`PORT=3108`, cleanly shut down after capture; log: [`evidence/tests/wave7_reverification.log`](evidence/tests/wave7_reverification.log)):

| Gate / Wave 7 Verification Check | Measured Result | Status |
|---|---|---|
| **`npm test` / `npm run lint` / `tsc --noEmit` / `npm run build` (Turbopack)** | All `4` gates exited `0` (`119/119` unit tests across `36` suites, `0` ESLint/TS errors, `12/12` static routes built) | **PASS** |
| **`W7-02` No Auto-Zoom on Canvas Click & Repeat-Click Toggle** | Clicking `GW-01:1` across Concepts A, B, C opens inspector while keeping zoom at **`100%`** (`0` unintended `185%` jumps); repeat-click cleanly toggles inspector closed (`true` across A, B, C) | **PASS** |
| **`W7-06` Compact Sidebar Inspector & Explicit Focus Zoom** | Clicking sidebar row `GW-02:2` keeps zoom at `100%`, displays `208 px` compact inspector with **`6` simultaneously visible node rows** (`>= 4`) and `RX` badge (`true`); clicking `viz-sidebar-focus-GW-02:2` explicitly zooms to **`185%`** | **PASS** |
| **`W7-03` Narrow 3-Up & 100-Node Burst Pill Suppression** | 3-Up Compare active (`A=6, B=6, C=6` active slots) -> **`0` floating RF pills**; 100-node 24-slot burst across Concepts A, B, C -> **`0` floating RF pills** and **`6` (`<= 6`)** non-overlapping active `nodeCode` pills | **PASS** |
| **`W7-01`, `W7-04`, `W7-05` Visual Refinements Verified from `_v2` PNGs** | `BAY-01..04` corner codes clear top-left L03 zone headers; Concept B distance pills (`63.1 m`, `72.4 m`, `95.8 m`) sit cleanly above active curved streams; Concept C `[ GW-01 · ● ACT ]` bottom plate clears upper hexagon arrival pulses | **PASS** |
| **`W7-07` Burst→Multi Lossless Telemetry & Reduced Motion** | `Anim OFF` (`+6` accepted, `0` tweens) and `Reduced ON` (`+6` accepted, `0` tweens) verified lossless (`0` pageErrors, `0` consoleErrors, `0` mutating `/api/` requests) | **PASS** |

> **Minor Residual Note (`LOW` — `page.tsx:600,621,633`):** `handleTriggerSingle` increments `packetSeqRef.current += 1` *before* assigning `seq`, whereas `handleTriggerMulti` and `handleTriggerBurst` read `baseSeq = packetSeqRef.current` *before* incrementing (`+= 16` / `+= 64`). When `Trigger Packet` is immediately followed by `Multi-Node (6)` before resetting, `multi[0]` shares `seq` with `single`, producing `1` legitimate 3-key `PacketOrchestrator` dedup drop (`36` instead of `37` before `Anim OFF`). All Wave 7 `Anim OFF` (`+6`) and `Reduced Motion` (`+6`) assertions pass cleanly (`wave7_reverification.log`).

### Updated Visual Evidence Index (Wave 7 Refreshed `1440×900` PNGs)
All 14 files under `$WT/docs/network-visualization-redesign/evidence/{concept-a,concept-b,concept-c}/` were refreshed after Wave 7 rebuild, with key `_v2` verification captures inspected directly (`02_concept_{a,b,c}_active_light_25n`, `04_concept_{b,c}_high_density_100n`, `05_side_by_side_3up_compare_active`, `05_sidebar_sync_selected_inspector`).

