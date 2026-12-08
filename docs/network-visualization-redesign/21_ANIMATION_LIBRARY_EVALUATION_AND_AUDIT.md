# 21 — Animation Library Evaluation & Line-by-Line Codebase Audit

> **Canonical Consolidated Review:** Per Architecture Review Scope Update (`#20`), the complete, exhaustive 11-Dimension Library Evaluation (`GSAP` vs `Motion for React` vs `deck.gl TripsLayer` vs `Custom Engine`), Direct Answers to All 9 Mandatory Architecture Review Questions (`Q1–Q9`), Exhaustive Line-by-Line Audit of All 8 Files (`4,475` LOC), and Concrete Phase 5 Hybrid Refactoring Blueprint are consolidated in:
>
> - **[`ARCHITECTURE_REVIEW.md`](ARCHITECTURE_REVIEW.md)**

---

## Quick Executive Verdict & Code Classification Summary

- **Recommended Architecture:** **Option B — Hybrid Architecture (Lean Custom Domain `PacketOrchestrator` `~220 LOC` + GSAP `gsap@3.15.1` + `MotionPathPlugin` + `@gsap/react@2.1.2` `useGSAP` + `gsap.matchMedia`)**.
- **Primary Bottleneck Identified in Current Custom Engine:** [`usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts#L144-L160) invokes React `setSnapshot(engine.step())` on every `requestAnimationFrame` tick (**60Hz–120Hz**), allocating `~33` snapshot/map objects per frame (`~4,000+` objects per 2s 24-packet burst) and forcing **108–216 full React component tree reconciliations per 1.8s packet flight**.
- **Bundle & Dependency Cost of GSAP:** **0 transitive npm dependencies**, **`~29.2 KB` minified + gzipped** route-local client chunk (`gsap` core `~23.5 KB` + `MotionPathPlugin` `~4.5 KB` + `@gsap/react` `~1.2 KB`), **100% free ($0)** for commercial & paid SaaS apps under Webflow's April 30, 2025 Standard "No Charge" GSAP License (`https://gsap.com/standard-license`, non-compete clause applies solely to visual animation/website builders competing with Webflow).

### File-by-File Keep (Category A) vs. Delegate/Remove (Category B) Summary

| Audited File | Total LOC | Category A (`KEEP — Domain Logic`) | Category B (`DELEGATE TO GSAP & REMOVE`) | Action Summary |
|---|---:|---:|---:|---|
| [`usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts) | `290` | `~95` | `~195` | **Remove** manual `rAF` `tick()` loop, 60Hz `setSnapshot()`, `cancelAnimationFrame` timers, and manual `matchMedia`. **Keep** public `ingestPacket`/`ingestBatch`/`clearAnimations` API, `scopeKey` reset, and `visibilitychange` wall-clock expiry policy. |
| [`animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts) | `856` | `~440` (`~220` compact) | `~416` | **Keep** contract validation, `60s` staleness check, 3-key FIFO dedup (`MAX=2000`), lossless `VizTelemetryStats` (`10s` `activeRxNodeKeys`), `<180ms` stagger/coalescing, and `MAX=24` phase-aware `pickEvictionIndex`. **Remove** `evaluateSlot()` (`160` LOC) and 60Hz `step()` highlight-map aggregator (`131` LOC). |
| [`contracts.ts`](../../clients/web-dashboard/src/lib/spatial/viz/contracts.ts) | `353` | `~280` | `~73` | **Keep** all topology, event, selection, stage, and `VizTelemetryStats` contracts; promote `VizPacketSlotDescriptor`. **Remove** 11 per-frame progress floats (`sourceRippleProgress`, `travelProgress`, `trailStartProgress`, etc.) and 60Hz float highlight maps. |
| [`geometry.ts`](../../clients/web-dashboard/src/lib/spatial/viz/geometry.ts) | `741` | `~621` | `~120` | **Keep** `computeCssToViewBoxScale` (fixes `/ 700` bug), `trimLineEndpoints`, static `<path d>` builders (`computeStraightTrajectory`, `computeCurvedTrajectory`, `buildCircularArcPathD`), 4-tier LOD, AABB distance-pill collision avoidance, and 4-gate `buildVizLinks`. **Remove** `evaluateStraightPoint`, `sampleStraightSegment`, `evaluateQuadraticPoint`, `evaluateQuadraticTangentAngleDeg`, `subdivideQuadraticBezier`, `buildQuadraticSubpathD`. |
| [`tokens.ts`](../../clients/web-dashboard/src/lib/spatial/viz/tokens.ts) | `632` | `632` (`100%`) | `0` | **Keep 100%.** Light/Dark `DESIGN.md` tokens, backdrop filters, CVD-safe status rings, severity styles, `0.0 dB`-safe `formatRfTelemetryBadge`, and optical sizing constants. |
| [`spatial_viz_engine.test.ts`](../../clients/web-dashboard/tests/spatial_viz_engine.test.ts) | `708` | `~595` | `~113` | **Keep** all token, optical scale, trimming, 4-tier LOD, AABB collision, 4-gate distance, 3-key dedup, staleness, `>24` burst lossless telemetry, coalescing, and tab-hidden expiry tests. **Remove** De Casteljau interval slicing & per-frame float progress assertions. |
| [`fixtures.ts`](../../clients/web-dashboard/src/lib/spatial/viz/fixtures.ts) | `757` | `757` (`100%`) | `0` | **Keep 100%.** Mulberry32 deterministic `1..100` node topologies, `1600x960` CAD floorplans, non-overlapping zones, and deterministic packet generators. |
| [`spatial_viz_fixtures.test.ts`](../../clients/web-dashboard/tests/spatial_viz_fixtures.test.ts) | `138` | `138` (`100%`) | `0` | **Keep 100%.** Adapt burst assertion (`L120–L129`) to `PacketOrchestrator` during Phase 5 refactoring. |
| **Total Audited** | **`4,475`** | **`~3,558` (`~3,338` compact)** | **`~917`** | **~72% reduction in animation engine/hook/sampling code + 100% elimination of 60Hz React Stage re-renders.** |

See [`ARCHITECTURE_REVIEW.md`](ARCHITECTURE_REVIEW.md) for the complete 11-dimension matrix, Q1–Q9 engineering proofs, line-range tables, GSAP lifecycle risk mitigations (`lagSmoothing` tab-resume & live node-drag `MotionPathPlugin` re-anchoring), and reference `gsap.timeline()` implementation.
