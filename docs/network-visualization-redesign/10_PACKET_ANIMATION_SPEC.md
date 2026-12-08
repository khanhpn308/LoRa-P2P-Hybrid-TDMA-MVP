# 10 — Real-Time Packet Animation & Telemetry Semantics Specification

- **Document Role:** Wave 2 State Machine, Timing & Contract-Honest Telemetry Specification (`AG-08 Packet Animation Engineer`)
- **Code Counterparts:**
  - [`clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts`](../../clients/web-dashboard/src/lib/spatial/viz/animationEngine.ts)
  - [`clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts`](../../clients/web-dashboard/src/components/spatial/viz/usePacketAnimationEngine.ts)
  - [`clients/web-dashboard/tests/spatial_viz_engine.test.ts`](../../clients/web-dashboard/tests/spatial_viz_engine.test.ts)
- **Protocol Authority:** [`docs/adr/0004-pure-cad-csma-ca-mac.md`](../adr/0004-pure-cad-csma-ca-mac.md), [`contracts/api/websocket.md`](../../contracts/api/websocket.md), [`04_REPOSITORY_DISCOVERY.md` §4](04_REPOSITORY_DISCOVERY.md)

---

## 1. Contract-Honest Telemetry Semantics (Non-Negotiable Rules)

From verified inspection of Go backend `subscriber.go`, `realtime/events.go`, and `ADR-0004` (Pure CAD + CSMA/CA MAC V2):

1. **Gateway-RX Ingested Uplink Representation Only:**
   - The web dashboard receives `ALERT_TRIGGERED` over WSS **only after** the Sensor Node has woken up, completed CAD/CSMA-CA, transmitted `UP_EVENT (0x41)` to the continuous-RX Gateway, and the Go Backend has ingested the Gateway's MQTT 5.0 `uplink/alert` message.
   - Therefore, every canvas packet animation represents a **confirmed Gateway-received uplink event** traversing the logical `Node → Gateway` association—**never** a sub-millisecond physical air-interface oscilloscope.
2. **Never Fabricate TX-Start Timestamps or Time-on-Air (ToA):**
   - WSS `ALERT_TRIGGERED` contains no Spreading Factor, Bandwidth, CAD retry count, air-interface TX-start timestamp, or Time-on-Air. Motion duration (`750–1100 ms`) is a **human-perceptible ergonomic visualization duration** scaled smoothly by screen-space link length, never labeled as physical RF propagation delay or LoRa ToA.
3. **Never Promote `NodeStatus` on `ALERT_TRIGGERED`:**
   - An `ALERT_TRIGGERED` packet arriving from a node whose persistent status is `OFFLINE`, `UNSYNCED`, `UNKNOWN`, `WAITING`, or `HANDSHAKE_FAIL` triggers the transient 4-phase outer wave **without** mutating or disguising the node's persistent status core. Persistent status updates strictly follow `NODE_STATUS_CHANGED` and REST `/api/v1/nodes` reconciliation.
4. **Zero RF Waves on UI Alert Acknowledgment:**
   - Operator alert acknowledgment in the UI (`ALERT_ACKNOWLEDGED`) is a database/UI workflow action, not a LoRa radio transmission, and MUST spawn **zero** packet animations.
5. **Clean Directionality Contract (`"uplink" | "downlink"`):**
   - `VizPacketEvent.direction` types both `"uplink"` (Node → Gateway) and `"downlink"` (Gateway → Node) so trajectory evaluators and future explicitly contracted diagnostics remain extensible without refactoring.
   - In all live LoRa MAC V2 monitoring flows, `direction` is strictly `"uplink"` (`DOWN_EVENT_ACK 0x42` is handled autonomously by Gateway firmware with zero WSS visualization event).

---

## 2. Four-Phase Packet Animation State Machine & Exact Timing

Each spawned visual animation slot executes a deterministic 4-phase causal timeline relative to its effective start timestamp $t_0$ (`elapsedMs = nowMs - effectiveStartMs`):

```text
elapsed: 0ms    120ms         450ms                      T_arr               T_arr+480ms   T_end
         |--- Ph1 (450ms) ----|                          |                   |             |
                |--------- Phase 2: Travel + Trail ------|                   |             |
                |          (T_travel = 750..1100ms)      |--- Ph3 (480ms) ---|-- Ph4 (300) |
         Source Ripple        Directional Flow + Tail       Gateway Pulse      Calm Decay
```

### 2.1 Timing Constants & Chord-Scaled Travel Duration

| Constant | Value | Formula / Description |
|---|---:|---|
| `SOURCE_RIPPLE_DURATION_MS` | **`450 ms`** | Phase 1 expanding emission ring/wavefront at origin endpoint `[0, 450] ms` |
| `SOURCE_TO_TRAVEL_LEAD_MS` | **`120 ms`** | Brief kinetic lead before particle detaches from source perimeter (`t = 120 ms`) |
| `MIN_TRAVEL_DURATION_MS` | **`750 ms`** | Minimum Phase 2 transit time on short links (`<= 150 CSS px`) |
| `MAX_TRAVEL_DURATION_MS` | **`1100 ms`** | Maximum Phase 2 transit time on long cross-facility links (`>= 565 CSS px`) |
| `DESTINATION_PULSE_DURATION_MS` | **`480 ms`** | Phase 3 arrival confirmation pulse on destination Gateway `[T_arr, T_arr + 480] ms` |
| `CALM_DECAY_DURATION_MS` | **`300 ms`** | Phase 4 link & afterglow decay back to calm baseline `[T_arr + 480, T_end] ms` |

Given screen-space chord length $L_{\text{css}}$ (default `220 CSS px` if omitted):

$$T_{\text{travel}} = \operatorname{clamp}\!\bigl(\operatorname{round}(620 + 0.85 \cdot \max(0, L_{\text{css}})),\ 750,\ 1100\bigr)\ \text{ms}$$

Key milestone timestamps (relative to `effectiveStartMs`):
- $T_{\text{travelStart}} = 120\ \text{ms}$
- $T_{\text{arr}} = 120 + T_{\text{travel}} \in [870,\ 1220]\ \text{ms}$
- $T_{\text{pulseEnd}} = T_{\text{arr}} + 480 \in [1350,\ 1700]\ \text{ms}$
- $T_{\text{end}} = T_{\text{pulseEnd}} + 300 \in [1650,\ 2000]\ \text{ms}$ (fits cleanly inside baseline `WAVE_TTL_MS = 3200 ms`).

### 2.2 Dominant Phase Classification & Normalized `[0..1]` Progress Curves

At any timestamp `nowMs` (`e = nowMs - effectiveStartMs`):

1. **Dominant `phase` Enum (`VizPacketAnimationPhase`):**
   - `e < 120`: `"source-ripple"`
   - `120 <= e < T_arr`: `"packet-travel"`
   - `T_arr <= e < T_pulseEnd`: `"gateway-pulse"`
   - `T_pulseEnd <= e < T_end`: `"decay"`
   - `e >= T_end`: `"completed"` (`isCompleted = true`, pruned from `activeAnimations`)

2. **Normalized Phase Progress Values (`0..1`):**
   - **`sourceRippleProgress`:**
     $$p_{\text{src}} = \operatorname{clamp}_{0,1}\!\left(\frac{e}{450}\right)$$
   - **`travelProgress` (Smooth Sine Ease-In-Out):**
     Let $u = \operatorname{clamp}_{0,1}\!\left(\frac{e - 120}{T_{\text{travel}}}\right)$. Then:
     $$p_{\text{travel}} = \frac{1 - \cos(\pi u)}{2}$$
     *(Strictly monotonic on $[0, 1]$, exact $0$ at $u=0$, $0.5$ at $u=0.5$, $1.0$ at $u=1$, eliminating robotic abrupt start/stop.)*
   - **`trailStartProgress` (Monotonic Emerging-and-Retracting Comet Tail):**
     With nominal tail span $\lambda = 0.18$ (`18%` of trajectory):
     $$p_{\text{trailStart}} = \operatorname{clamp}_{0,1}\!\bigl(p_{\text{travel}} - \lambda \sin(\pi u)\bigr)$$
     - At launch ($u = 0$): $p_{\text{trailStart}} = 0,\ p_{\text{travel}} = 0$ (tail emerges smoothly out of source perimeter without extending behind the node).
     - At mid-flight ($u = 0.5$): $p_{\text{trailStart}} = 0.32,\ p_{\text{travel}} = 0.50$ (full `18%` fading comet tail).
     - At arrival ($u = 1.0$): $p_{\text{trailStart}} = 1.0,\ p_{\text{travel}} = 1.0$ (tail absorbs cleanly into Gateway perimeter).
     - Invariant: $0 \le p_{\text{trailStart}} \le p_{\text{travel}} \le 1$ and $\frac{d}{du} p_{\text{trailStart}} \ge 0$ everywhere on $[0, 1]$.
   - **`destinationPulseProgress`:**
     $$p_{\text{dst}} = \operatorname{clamp}_{0,1}\!\left(\frac{e - T_{\text{arr}}}{480}\right)$$
   - **`decayProgress`:**
     $$p_{\text{decay}} = \operatorname{clamp}_{0,1}\!\left(\frac{e - T_{\text{pulseEnd}}}{300}\right)$$

3. **Endpoint & Link Highlight Intensities (`0..1`):**
   - **`sourceHighlightLevel`:** `1.0 - p_src` while $0 \le e < 450$ (`1.0` immediately on frame 0, fading to `0.0` at `450 ms`); `0.0` for $e < 0$ or $e \ge 450$.
   - **`linkHighlightLevel`:** Ramps `0.4 → 1.0` over `[0, 120) ms`, holds `1.0` across `[120, T_pulseEnd) ms`, and decays `1.0 → 0.0` via `1 - p_decay` across `[T_pulseEnd, T_end) ms`.
   - **`destinationHighlightLevel`:** `0.0` before $T_{\text{arr}}$; snaps to `1.0` at $T_{\text{arr}}$ and eases `1.0 → 0.3` across `[T_arr, T_pulseEnd) ms`, then `0.3 * (1 - p_decay) → 0.0` across `[T_pulseEnd, T_end) ms`.

*(Note: When `direction === "uplink"`, source = Node and destination = Gateway. If synthetic `"downlink"` is tested in preview, source/destination highlight aggregation flips cleanly to Gateway → Node.)*

---

## 3. Edge-Case & Resilience Matrix

| Edge Case | Deterministic Engine / Hook Behavior |
|---|---|
| **3-Key Duplicate Delivery** (WSS retry / MQTT QoS1 redelivery) | Checked against bounded FIFO `seenKeys` (`MAX = 2000`): `env:${eventId}`, `alert:${alertId}`, `ref:${gatewayId}:${nodeId}:${eventRef}` (`eventRef > 0`). Duplicates return `{ acceptedTelemetry: false, spawnedAnimation: false, dropReason: "DUPLICATE_EVENT" }`. |
| **Stale Historical Timestamp** | If `observedAtIso` parses to a valid epoch timestamp older than `nowMs - maxStaleAgeMs` (default `60,000 ms`), rejected with `{ acceptedTelemetry: false, spawnedAnimation: false, dropReason: "STALE_TIMESTAMP" }`. Null `observedAtIso` is accepted as live ingestion time. |
| **`> 24` Concurrent Burst** (e.g. 50 nodes fault simultaneously) | **100% (`50 / 50`)** return `acceptedTelemetry: true` and update `telemetryStats` + `activeRxNodeKeys`. Visual slots stay strictly `<= 24` by evicting the oldest slot in `"decay"` / `"gateway-pulse"` phase (or oldest overall). |
| **Rapid Repeat `< 180 ms` on Same Node** | 2nd packet within `180 ms` on the same `nodeKey` staggers by `+90 ms` so two distinct pulses separate cleanly. A 3rd+ packet within `180 ms` on that same node coalesces (`acceptedTelemetry: true, spawnedAnimation: false, coalesced: true`), upgrading severity if higher priority without starving other nodes' slots. |
| **Animations Disabled (`animationsEnabled = false`)** | `ingestPacket` still validates dedup/staleness and records `acceptedTelemetry: true`, while spawning `0` visual slots (`dropReason: "ANIMATIONS_DISABLED"`) and running `0` rAF ticks. |
| **`prefers-reduced-motion: reduce`** | `usePacketAnimationEngine` runs **`0` `requestAnimationFrame` loops**. `engine.step(nowMs)` emits static active snapshots (`isStaticReducedMotion: true`, `travelProgress: 0.5`, `trailStartProgress: 0.5`, `sourceRippleProgress: 0`, `destinationPulseProgress: 0`, highlight levels `= 1.0`) so concepts render static `2.5px` severity links + directional midpoint chevrons (`▸`) + static rings until TTL expiry. |
| **Browser Tab Hidden & Resumed (`visibilitychange`)** | Hiding tab cancels active `requestAnimationFrame` immediately. Returning to tab calls `engine.handleVisibilityResume(nowMs)`, purging all animations whose `expiresAtMs <= nowMs` so old waves never replay in a burst on focus. |
| **Map Switch / Disconnect (`clearAnimations()`)** | Immediately empties all visual animation slots and transient `rxExpiry` highlights so waves from Map A never ghost over Map B's coordinates. |
