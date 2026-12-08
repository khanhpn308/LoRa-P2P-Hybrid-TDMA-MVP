# ADR-VIZ-002: Decoupled Telemetry Ledger & Single-rAF Bounded Packet Animation Engine

- **Status:** Accepted (Wave 2 Architecture Gate)
- **Date:** 2026-12-08
- **Deciders:** AG-03 Frontend Architect, AG-08 Packet Animation Engineer
- **Code Counterparts:**
  - [`clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts`](../../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts)
  - [`clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts`](../../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts)

---

## Context

Baseline `SignalAlertLayer.tsx` relied on fixed CSS keyframe animations (`stroke-dashoffset: 48 -> 0` over `1.8s` and `scale(0.35 -> 2.8)` over `2.8s`) pruned by a `500 ms` `setInterval` in `network-map/page.tsx`. That approach suffered from four structural defects:
1. CSS `stroke-dashoffset: 48` could not adapt to varying link pixel lengths or curved Bezier trajectories, nor could it sequence a 4-phase causal chain (`Source Ripple → Directional Particle + Fading Trail → Destination Gateway Pulse → Calm Decay`).
2. Coupling packet acceptance directly to visual wave items risked conflating telemetry counts with visual animation throttling when bursts exceeded `24` packets or when animations were disabled.
3. Backgrounded browser tabs could queue CSS animations or stale waves and replay out-of-date visual flashes upon tab focus.
4. Continuous timers or uncoordinated per-component `requestAnimationFrame` loops waste CPU/battery when the industrial network is idle (which is 99% of normal event-only LoRa operation).

---

## Decision

Implement a pure, clock-injectable **`PacketAnimationEngine`** (`src/lib/spatial/viz/animationEngine.ts`) paired with a single-loop React hook **`usePacketAnimationEngine`** (`src/components/spatial/viz/usePacketAnimationEngine.ts`) governed by five architectural invariants:

1. **Strict Separation of Telemetry Acceptance vs. Visual Animation Slots:**
   - Every valid, non-stale, non-duplicate packet passing 3-key deduplication (`env:${eventId}`, `alert:${alertId}`, `ref:${gatewayId}:${nodeId}:${eventRef}`) returns `acceptedTelemetry: true` and updates `telemetryStats` (`totalAcceptedPackets`, `lastAcceptedAtByNodeKey`, `lastAcceptedAtByGatewayId`, `activeRxNodeKeys`) **even when** `animationsEnabled === false` or all `24` visual slots are occupied.
2. **Bounded `MAX = 24` Visual Slots with Smart Phase-Aware Eviction & Rapid-Repeat Discipline:**
   - Concurrent visual slots never exceed `maxConcurrent = 24`.
   - When full, the engine evicts the **oldest slot already in `"decay"` or `"gateway-pulse"` phase** first (falling back to oldest overall), preserving newly launched source ripples.
   - Rapid repeat events (`< 180 ms`) from the **same node** stagger by `+90 ms` for the second pulse and coalesce on 3rd+ simultaneous bursts so a chattering fault sensor never monopolizes the 24-slot pool or creates strobing z-fighting.
3. **Single Shared `requestAnimationFrame` Loop with True Zero-Tick Idle:**
   - `usePacketAnimationEngine` schedules `window.requestAnimationFrame` **only** while `engine.hasActiveAnimations() && animationsEnabled && !reducedMotion && document.visibilityState !== "hidden"`.
   - The instant the final animation reaches `isCompleted`, the loop stops (`0` rAF callbacks/sec at idle).
4. **Tab-Visibility Expiry Purge (`handleVisibilityResume`):**
   - On `document.visibilitychange` → `"hidden"`, the rAF loop cancels immediately.
   - On resume → `"visible"`, `engine.handleVisibilityResume(nowMs)` purges every slot whose lifecycle elapsed while hidden so stale packets never replay upon returning to the dashboard.
5. **Zero-rAF `prefers-reduced-motion` Static Snapshot:**
   - When `reducedMotion` is active, zero rAF frames run. Active events produce a deterministic static highlight snapshot (`travelProgress = 0.5`, `trailStartProgress = 0.5`, endpoint & link highlight levels = `1.0`) cleaned up by a single lightweight expiry `setTimeout`.

---

## Consequences

- **Deterministic Unit Testing:** Injecting a synthetic clock (`nowFn`) lets `node --test` step millisecond-by-millisecond through all 4 phases, burst eviction, duplicate rejection, and tab-visibility resume without real sleeps or browser timers.
- **Predictable Performance:** Frame work is strictly $O(\text{activeSlots}) \le O(24)$ during bursts and $O(0)$ at idle.
