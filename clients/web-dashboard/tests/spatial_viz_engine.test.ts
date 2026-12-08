import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createEmptyVizSelectionState } from "../src/lib/spatial/viz/contracts.ts";
import type {
  VizGatewayModel,
  VizMapMeta,
  VizNodeModel,
  VizPacketEvent,
} from "../src/lib/spatial/viz/contracts.ts";
import {
  classifyRssiQualityTier,
  formatRfTelemetryBadge,
  getVizThemeTokens,
  resolveGatewayStatusTokens,
  resolveLodProfile,
  resolveMapBackdropFilter,
  resolveNodeStatusTokens,
  resolvePacketSeverityTokens,
  resolveRssiQualityTokens,
} from "../src/lib/spatial/viz/tokens.ts";
import {
  buildCircularArcPathD,
  buildVizLinks,
  computeCssToViewBoxScale,
  computeCurvedTrajectory,
  computeMarkerCounterScale,
  computeStraightTrajectory,
  resolveVizLodTier,
  selectVisibleDistanceLinkKeys,
  trimLineEndpoints,
} from "../src/lib/spatial/viz/geometry.ts";
import type { DistanceLabelCandidate } from "../src/lib/spatial/viz/geometry.ts";
import {
  CALM_DECAY_DURATION_MS,
  computeTotalAnimationDurationMs,
  computeTravelDurationMs,
  DESTINATION_PULSE_DURATION_MS,
  MAX_PACKET_TRAVEL_DURATION_MS,
  MIN_PACKET_TRAVEL_DURATION_MS,
  PacketOrchestrator,
  RAPID_REPEAT_STAGGER_STEP_MS,
  SOURCE_RIPPLE_DURATION_MS,
  SOURCE_TO_TRAVEL_LEAD_MS,
} from "../src/lib/spatial/viz/packetOrchestrator.ts";

let syntheticEventRefSeq = 5000;

function makePacketEvent(
  overrides: Partial<VizPacketEvent> & {
    eventId: string;
    alertId: string;
    nodeId: number;
  }
): VizPacketEvent {
  syntheticEventRefSeq += 1;
  const {
    eventId,
    alertId,
    nodeId,
    eventRef = syntheticEventRefSeq,
    gatewayId = "GW-01",
    direction = "uplink",
    severity = "P1_HIGH",
    observedAtIso = null,
    ...rest
  } = overrides;
  return {
    eventId,
    alertId,
    eventRef,
    gatewayId,
    nodeId,
    direction,
    severity,
    observedAtIso,
    ...rest,
  };
}

describe("Spatial Visualization Shared Core: Tokens, Geometry, LOD & PacketOrchestrator", () => {
  test("semantic tokens enforce DESIGN.md palette, backdrop filters, status redundancy, and 0.0 dB SNR safety", () => {
    const light = getVizThemeTokens("light");
    const dark = getVizThemeTokens("dark");

    assert.strictEqual(light.canvasBg, "#F5F7FA");
    assert.strictEqual(light.surfaceBg, "#FFFFFF");
    assert.strictEqual(light.interactive, "#2563EB");
    assert.strictEqual(dark.canvasBg, "#0B1220");
    assert.strictEqual(dark.surfaceBg, "#172335");
    assert.strictEqual(dark.interactive, "#93C5FD");

    // Backdrop filters stay non-destructive across modes
    assert.strictEqual(
      resolveMapBackdropFilter("original", "light").cssFilter,
      "none"
    );
    assert.ok(
      resolveMapBackdropFilter("muted", "light").cssFilter.includes("grayscale")
    );
    assert.ok(
      resolveMapBackdropFilter("dimmed", "dark").cssFilter.includes("brightness")
    );

    // Distinct shape patterns for color-vision deficiency redundancy
    const online = resolveNodeStatusTokens("ONLINE", "light");
    const waiting = resolveNodeStatusTokens("WAITING", "light");
    const fail = resolveNodeStatusTokens("HANDSHAKE_FAIL", "light");
    const offline = resolveNodeStatusTokens("OFFLINE", "light");
    const unsynced = resolveNodeStatusTokens("UNSYNCED", "light");
    const unknown = resolveNodeStatusTokens("UNKNOWN", "light");

    assert.strictEqual(online.ringPattern, "solid");
    assert.strictEqual(waiting.ringPattern, "hollow-dot");
    assert.strictEqual(fail.ringPattern, "notch-alert");
    assert.strictEqual(offline.ringPattern, "dashed-hollow");
    assert.notStrictEqual(offline.labelVi, unsynced.labelVi);
    assert.notStrictEqual(offline.labelVi, unknown.labelVi);

    // Gateway operational modes
    assert.strictEqual(
      resolveGatewayStatusTokens("ACTIVE", true, "dark").operating,
      true
    );
    assert.strictEqual(
      resolveGatewayStatusTokens("RECOVERY", true, "dark").operating,
      false
    );
    assert.strictEqual(
      resolveGatewayStatusTokens("OFFLINE", false, "dark").isDashedFrame,
      true
    );

    // Severity hierarchy
    const p0 = resolvePacketSeverityTokens("P0_EMERGENCY", "light");
    const p3 = resolvePacketSeverityTokens("P3_NORMAL", "light");
    assert.ok(p0.priorityRank > p3.priorityRank);
    assert.ok(p0.activeLinkWidthCssPx > p3.activeLinkWidthCssPx);
    assert.strictEqual(p0.doubleRing, true);

    // RSSI tiers & strict preservation of numeric 0.0 dB SNR
    assert.strictEqual(classifyRssiQualityTier(-78, false), "strong");
    assert.strictEqual(classifyRssiQualityTier(-95, false), "moderate");
    assert.strictEqual(classifyRssiQualityTier(-112, false), "weak");
    assert.strictEqual(classifyRssiQualityTier(-78, true), "stale");
    assert.strictEqual(classifyRssiQualityTier(null, false), "missing");
    assert.strictEqual(
      resolveRssiQualityTokens(-80, false, "light").activeSegments,
      3
    );

    assert.strictEqual(
      formatRfTelemetryBadge(-82, 0.0, false),
      "-82 dBm · 0.0 dB"
    );
    assert.strictEqual(
      formatRfTelemetryBadge(-98, -4.5, true),
      "-98 dBm · -4.5 dB · STALE"
    );
    assert.strictEqual(formatRfTelemetryBadge(null, null, false), "—");
  });

  test("computeCssToViewBoxScale & endpoint trimming maintain optical invariance without inverting short chords", () => {
    // 4000px CAD image rendered inside 800px stage at 2.0x zoom => 1 CSS px = 2.5 viewBox units
    const scale4k = computeCssToViewBoxScale(4000, 800, 2.0);
    assert.strictEqual(scale4k, 2.5);

    // Zoom clamps safely to [0.5, 8.0]
    assert.strictEqual(computeCssToViewBoxScale(1000, 500, 20.0), 1000 / (500 * 8.0));
    assert.strictEqual(computeMarkerCounterScale(4.0), 0.25);

    // Normal horizontal trim: (100, 200) -> (500, 200), trim 15 & 25 => (115, 200) -> (475, 200)
    const trimmed = trimLineEndpoints(100, 200, 500, 200, 15, 25);
    assert.strictEqual(trimmed.x1, 115);
    assert.strictEqual(trimmed.y1, 200);
    assert.strictEqual(trimmed.x2, 475);
    assert.strictEqual(trimmed.y2, 200);
    assert.strictEqual(trimmed.trimmedLength, 360);
    assert.strictEqual(trimmed.isCollapsed, false);

    // Ultra-short chord (10px) with oversized trims (20 + 20 = 40px) never reverses direction
    const shortTrim = trimLineEndpoints(0, 0, 10, 0, 20, 20);
    assert.ok(shortTrim.x2 > shortTrim.x1);
    assert.strictEqual(shortTrim.unitX, 1);
    assert.strictEqual(shortTrim.isCollapsed, true);

    // Straight trajectory geometry
    const straight = computeStraightTrajectory(0, 0, 300, 400);
    assert.strictEqual(straight.length, 500);
    assert.strictEqual(straight.midX, 150);
    assert.strictEqual(straight.midY, 200);
    assert.strictEqual(straight.pathD, "M 0 0 L 300 400");
  });

  test("static quadratic Bezier trajectories and circular sector arcs produce deterministic SVG paths", () => {
    const curvedA = computeCurvedTrajectory(120, 680, 1480, 220, "GW-01:17", 0.18);
    const curvedB = computeCurvedTrajectory(120, 680, 1480, 220, "GW-01:17", 0.18);
    assert.deepStrictEqual(curvedA, curvedB);
    assert.ok(curvedA.approxArcLength > curvedA.chordLength);
    assert.ok(curvedA.approxArcLength < curvedA.chordLength * 1.08);
    assert.ok(curvedA.pathD.startsWith("M ") && curvedA.pathD.includes(" Q "));

    // Apex B(0.5) = 0.25*P0 + 0.5*C + 0.25*P2
    const expectedApexX = 0.25 * curvedA.x1 + 0.5 * curvedA.cx + 0.25 * curvedA.x2;
    const expectedApexY = 0.25 * curvedA.y1 + 0.5 * curvedA.cy + 0.25 * curvedA.y2;
    assert.ok(Math.abs(curvedA.apexX - expectedApexX) < 1e-10);
    assert.ok(Math.abs(curvedA.apexY - expectedApexY) < 1e-10);

    const arcD = buildCircularArcPathD(100, 100, 20, 45, 80);
    assert.ok(arcD.startsWith("M ") && arcD.includes(" A 20 20 0 0 1 "));
  });

  test("4-tier LOD & greedy AABB distance label collision suppression scale across 1, 10, 25, 50, and 100 nodes", () => {
    assert.strictEqual(resolveVizLodTier(1, 1.0), 1);
    assert.strictEqual(resolveVizLodTier(10, 1.0), 1);
    assert.strictEqual(resolveVizLodTier(25, 1.0), 2);
    assert.strictEqual(resolveVizLodTier(50, 1.0), 3);
    assert.strictEqual(resolveVizLodTier(100, 1.0), 4);

    // Deep zoom (4.5x) promotes a 100-node cluster by 2 tiers (Tier 4 -> Tier 2)
    assert.strictEqual(resolveVizLodTier(100, 4.5), 2);
    assert.strictEqual(resolveLodProfile(4).showAmbientNodeLabels, false);
    assert.strictEqual(resolveLodProfile(1).showAmbientNodeLabels, true);

    const makeFanInCandidates = (count: number): DistanceLabelCandidate[] => {
      const items: DistanceLabelCandidate[] = [];
      for (let i = 1; i <= count; i += 1) {
        // Place half of midpoints tightly clustered and half spaced across canvas
        const clustered = i % 2 === 0;
        items.push({
          linkKey: `GW-01:${i}`,
          label: `${(25 + i * 3.2).toFixed(1)} m`,
          hasCalibratedDistance: true,
          anchorCssX: clustered ? 300 + (i % 3) * 4 : 80 + (i * 75) % 640,
          anchorCssY: clustered ? 240 + (i % 3) * 3 : 60 + Math.floor(i / 8) * 36,
          chordLengthCssPx: 90 + (i % 10) * 20,
          isSelectedOrHovered: i === count,
          isActiveAnimation: i === 1,
        });
      }
      return items;
    };

    // 1 node: shown cleanly
    const c1 = makeFanInCandidates(1);
    assert.strictEqual(
      selectVisibleDistanceLinkKeys(c1, { mode: "smart", lodTier: 1 }).size,
      1
    );

    // 10 nodes (Tier 1): overlapping clustered midpoints suppressed; non-overlapping + hovered shown (<= 10)
    const c10 = makeFanInCandidates(10);
    const vis10 = selectVisibleDistanceLinkKeys(c10, { mode: "smart", lodTier: 1 });
    assert.ok(vis10.has("GW-01:10"), "Hovered node must always display");
    assert.ok(vis10.size >= 4 && vis10.size < 10, "Clustered collisions must be suppressed");

    // 25 nodes (Tier 2): ambient capped at 6 + P0 hovered + P1 active
    const c25 = makeFanInCandidates(25);
    const vis25 = selectVisibleDistanceLinkKeys(c25, { mode: "smart", lodTier: 2 });
    assert.ok(vis25.has("GW-01:25"));
    assert.ok(vis25.size <= 8);

    // 50 nodes (Tier 3) & 100 nodes (Tier 4): 0 ambient pills, ONLY hovered/selected (P0) & active wave (P1)
    for (const [count, tier] of [
      [50, 3],
      [100, 4],
    ] as const) {
      const cDense = makeFanInCandidates(count);
      const visDense = selectVisibleDistanceLinkKeys(cDense, {
        mode: "smart",
        lodTier: tier,
      });
      assert.strictEqual(visDense.size, 2);
      assert.ok(visDense.has(`GW-01:${count}`));
      assert.ok(visDense.has("GW-01:1"));

      // Hover-only mode shows strictly the hovered link
      const hoverOnly = selectVisibleDistanceLinkKeys(cDense, {
        mode: "hover",
        lodTier: tier,
      });
      assert.deepStrictEqual(Array.from(hoverOnly), [`GW-01:${count}`]);

      // Always (audit) mode returns all count links
      const alwaysAll = selectVisibleDistanceLinkKeys(cDense, {
        mode: "always",
        lodTier: tier,
      });
      assert.strictEqual(alwaysAll.size, count);
    }

    // 4-gate buildVizLinks honesty check
    const uncalibMap: VizMapMeta = {
      mapId: "map-1",
      name: "Factory Floor 1",
      imageWidthPx: 2000,
      imageHeightPx: 1000,
      calibrationStatus: "UNCONFIGURED",
      calibration: null,
    };
    const gateways: VizGatewayModel[] = [
      {
        gatewayId: "GW-01",
        name: "Main GW",
        mapId: "map-1",
        xNorm: 0.5,
        yNorm: 0.5,
        online: true,
        operating: true,
        mode: "ACTIVE",
        lastSeenAt: null,
      },
    ];
    const nodes: VizNodeModel[] = [
      {
        nodeKey: "GW-01:1",
        gatewayId: "GW-01",
        nodeId: 1,
        nodeCode: "N-001",
        name: "Boiler Sensor",
        mapId: "map-1",
        xNorm: 0.2,
        yNorm: 0.5,
        zoneId: null,
        zoneName: null,
        status: "ONLINE",
        rssiDbm: -80,
        snrDb: 0.0,
        rfStale: false,
        lastSeenAt: null,
      },
    ];
    const uncalibLinks = buildVizLinks(uncalibMap, gateways, nodes);
    assert.strictEqual(uncalibLinks.length, 1);
    assert.strictEqual(uncalibLinks[0].distanceMeters, null);
    assert.strictEqual(uncalibLinks[0].distanceLabel, "—");

    const calibLinks = buildVizLinks(
      {
        ...uncalibMap,
        calibrationStatus: "VALID",
        calibration: {
          point_a: { x_norm: 0, y_norm: 0 },
          point_b: { x_norm: 0.5, y_norm: 0 },
          pixel_distance_px: 1000,
          real_distance_m: 100,
          scale_m_per_px: 0.1,
        },
      },
      gateways,
      nodes
    );
    assert.strictEqual(calibLinks[0].distanceMeters, 60);
    assert.strictEqual(calibLinks[0].distanceLabel, "60.0 m");
    assert.deepStrictEqual(createEmptyVizSelectionState(), {
      selectedNodeKey: null,
      selectedGatewayId: null,
      hoveredNodeKey: null,
      hoveredGatewayId: null,
      focusedNodeKey: null,
    });
  });

  test("PacketOrchestrator computes exact slot timing descriptors, active lookup sets, and explicit releaseSlot", () => {
    assert.strictEqual(computeTravelDurationMs(40), MIN_PACKET_TRAVEL_DURATION_MS);
    assert.strictEqual(computeTravelDurationMs(900), MAX_PACKET_TRAVEL_DURATION_MS);

    let nowMs = 50_000;
    const orchestrator = new PacketOrchestrator({ nowFn: () => nowMs });

    const linkLenPx = 220;
    const expectedTravelMs = computeTravelDurationMs(linkLenPx);
    const expectedTotalMs = computeTotalAnimationDurationMs(expectedTravelMs);

    assert.strictEqual(
      expectedTotalMs,
      SOURCE_TO_TRAVEL_LEAD_MS +
        expectedTravelMs +
        DESTINATION_PULSE_DURATION_MS +
        CALM_DECAY_DURATION_MS
    );
    assert.ok(SOURCE_RIPPLE_DURATION_MS < expectedTotalMs);

    const res = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "evt-101",
        alertId: "alt-101",
        nodeId: 4,
        severity: "P0_EMERGENCY",
      }),
      linkLenPx
    );
    assert.strictEqual(res.acceptedTelemetry, true);
    assert.strictEqual(res.spawnedAnimation, true);
    assert.ok(res.slot !== undefined);
    assert.strictEqual(res.slot.animationId, res.animationId);
    assert.strictEqual(res.slot.nodeKey, "GW-01:4");
    assert.strictEqual(res.slot.launchDelayMs, 0);
    assert.strictEqual(res.slot.travelDurationMs, expectedTravelMs);
    assert.strictEqual(res.slot.totalDurationMs, expectedTotalMs);
    assert.strictEqual(res.slot.expiresAtMs, nowMs + expectedTotalMs);

    assert.strictEqual(orchestrator.hasActiveSlots(nowMs), true);
    assert.strictEqual(orchestrator.getActiveSlotCount(nowMs), 1);
    assert.strictEqual(orchestrator.getActiveLinkKeys(nowMs).has("GW-01:4"), true);
    assert.strictEqual(orchestrator.getActiveNodeKeys(nowMs).has("GW-01:4"), true);
    assert.strictEqual(orchestrator.getActiveGatewayIds(nowMs).has("GW-01"), true);

    // Explicit GSAP onComplete release frees the slot without altering telemetry
    assert.strictEqual(orchestrator.releaseSlot(res.slot.animationId, nowMs + 100), true);
    assert.strictEqual(orchestrator.releaseSlot(res.slot.animationId, nowMs + 100), false);
    assert.strictEqual(orchestrator.hasActiveSlots(nowMs + 100), false);
    assert.strictEqual(orchestrator.getTelemetryStats(nowMs + 100).totalAcceptedPackets, 1);

    // Natural expiry prunes slot automatically if releaseSlot wasn't called yet
    const res2 = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "evt-102",
        alertId: "alt-102",
        nodeId: 5,
        severity: "P2_MEDIUM",
      }),
      linkLenPx
    );
    assert.strictEqual(res2.spawnedAnimation, true);
    nowMs += expectedTotalMs + 1;
    assert.strictEqual(orchestrator.getActiveSlotCount(nowMs), 0);
    assert.strictEqual(orchestrator.hasActiveSlots(nowMs), false);
    assert.strictEqual(orchestrator.getTelemetryStats(nowMs).totalAcceptedPackets, 2);
  });

  test("enforces validation, 3-key dedup, stale drop, >24 phase-aware eviction with lossless telemetry, and rapid-repeat stagger/coalescing", () => {
    let nowMs = Date.parse("2026-12-08T07:00:00.000Z");
    const orchestrator = new PacketOrchestrator({ nowFn: () => nowMs });

    // Invalid nodeId (out of 1..254) rejected cleanly
    const invalidRes = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "evt-invalid",
        alertId: "alt-invalid",
        nodeId: 0,
      })
    );
    assert.strictEqual(invalidRes.acceptedTelemetry, false);
    assert.strictEqual(invalidRes.dropReason, "INVALID_EVENT");

    const baseEvt = makePacketEvent({
      eventId: "evt-dup-1",
      alertId: "alt-dup-1",
      nodeId: 9,
      eventRef: 777,
      observedAtIso: "2026-12-08T06:59:58.000Z",
    });

    assert.strictEqual(orchestrator.ingestPacket(baseEvt).acceptedTelemetry, true);

    // Duplicate key 1: identical eventId
    const d1 = orchestrator.ingestPacket({
      ...baseEvt,
      alertId: "alt-other",
      eventRef: 778,
    });
    assert.strictEqual(d1.acceptedTelemetry, false);
    assert.strictEqual(d1.dropReason, "DUPLICATE_EVENT");

    // Duplicate key 2: identical alertId
    const d2 = orchestrator.ingestPacket({
      ...baseEvt,
      eventId: "evt-other",
      eventRef: 779,
    });
    assert.strictEqual(d2.acceptedTelemetry, false);
    assert.strictEqual(d2.dropReason, "DUPLICATE_EVENT");

    // Duplicate key 3: identical gatewayId:nodeId:eventRef
    const d3 = orchestrator.ingestPacket({
      ...baseEvt,
      eventId: "evt-other-2",
      alertId: "alt-other-2",
      eventRef: 777,
    });
    assert.strictEqual(d3.acceptedTelemetry, false);
    assert.strictEqual(d3.dropReason, "DUPLICATE_EVENT");

    // Stale timestamp (> 60s old) rejected cleanly
    const stale = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "evt-stale",
        alertId: "alt-stale",
        nodeId: 10,
        observedAtIso: "2026-12-08T06:55:00.000Z",
      })
    );
    assert.strictEqual(stale.acceptedTelemetry, false);
    assert.strictEqual(stale.dropReason, "STALE_TIMESTAMP");

    // Clear visual slots & fire a 60-packet simultaneous burst across 60 distinct nodes
    orchestrator.clearSlots({ resetTelemetry: true, clearSeenKeys: true });
    for (let i = 1; i <= 60; i += 1) {
      const r = orchestrator.ingestPacket(
        makePacketEvent({
          eventId: `burst-evt-${i}`,
          alertId: `burst-alt-${i}`,
          nodeId: i,
          eventRef: 2000 + i,
        })
      );
      assert.strictEqual(
        r.acceptedTelemetry,
        true,
        `Packet ${i} telemetry must never be dropped`
      );
      if (i > 24) {
        assert.ok(r.evictedAnimationId !== undefined);
      }
    }

    const burstStats = orchestrator.getTelemetryStats(nowMs);
    assert.strictEqual(burstStats.totalAcceptedPackets, 60);
    assert.strictEqual(burstStats.activeRxNodeKeys.length, 60);
    assert.strictEqual(orchestrator.getActiveSlots(nowMs).length, 24);
    assert.strictEqual(burstStats.totalSlotEvictions, 36);

    // Phase-aware eviction prioritizes decay-phase slot over fresh source-ripple slot
    orchestrator.clearSlots({ resetTelemetry: true, clearSeenKeys: true });
    const oldStartMs = nowMs;
    const oldRes = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "phase-old",
        alertId: "phase-old-a",
        nodeId: 1,
        severity: "P0_EMERGENCY",
      }),
      80
    );
    assert.ok(oldRes.slot !== undefined);
    // Advance until `phase-old` is in its final decay phase
    nowMs = oldStartMs + oldRes.slot.totalDurationMs - 100;
    for (let i = 2; i <= 25; i += 1) {
      const r = orchestrator.ingestPacket(
        makePacketEvent({
          eventId: `phase-new-${i}`,
          alertId: `phase-new-a-${i}`,
          nodeId: i,
          severity: "P3_NORMAL",
        }),
        220
      );
      if (i === 25) {
        assert.strictEqual(
          r.evictedAnimationId,
          oldRes.animationId,
          "Decay-phase slot must be evicted before fresh source-ripple slots"
        );
      }
    }

    // Rapid-repeat (<180ms) on the same node: 2nd staggers (+90ms), 3rd coalesces & upgrades severity
    orchestrator.clearSlots({ resetTelemetry: true, clearSeenKeys: true });
    const rFirst = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "rapid-1",
        alertId: "rapid-a1",
        nodeId: 12,
        severity: "P3_NORMAL",
      })
    );
    nowMs += 40;
    const rSecond = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "rapid-2",
        alertId: "rapid-a2",
        nodeId: 12,
        severity: "P2_MEDIUM",
      })
    );
    nowMs += 40;
    const rThird = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "rapid-3",
        alertId: "rapid-a3",
        nodeId: 12,
        severity: "P0_EMERGENCY",
      })
    );

    assert.strictEqual(rFirst.spawnedAnimation, true);
    assert.strictEqual(rSecond.spawnedAnimation, true);
    assert.ok(rFirst.slot !== undefined && rSecond.slot !== undefined);
    assert.strictEqual(
      rSecond.slot.effectiveStartMs - rFirst.slot.effectiveStartMs,
      RAPID_REPEAT_STAGGER_STEP_MS
    );
    assert.strictEqual(rSecond.slot.launchDelayMs, RAPID_REPEAT_STAGGER_STEP_MS - 40);

    assert.strictEqual(rThird.acceptedTelemetry, true);
    assert.strictEqual(rThird.spawnedAnimation, false);
    assert.strictEqual(rThird.coalesced, true);
    assert.strictEqual(rThird.upgradedAnimationId, rSecond.animationId);
    assert.strictEqual(rThird.upgradedSeverity, "P0_EMERGENCY");

    const rapidSlots = orchestrator.getActiveSlots(nowMs);
    assert.strictEqual(orchestrator.getTelemetryStats(nowMs).totalAcceptedPackets, 3);
    assert.strictEqual(rapidSlots.length, 2);
    assert.strictEqual(
      rapidSlots[1].severity,
      "P0_EMERGENCY",
      "Coalesced burst must upgrade slot severity"
    );

    // Disabling animations keeps telemetry lossless while evicting active visual slots
    const toggleEvict = orchestrator.setAnimationsEnabled(false, nowMs);
    assert.strictEqual(toggleEvict.evictedAnimationIds.length, 2);
    const disabledRes = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "no-anim-1",
        alertId: "no-anim-a1",
        nodeId: 25,
      })
    );
    assert.strictEqual(disabledRes.acceptedTelemetry, true);
    assert.strictEqual(disabledRes.spawnedAnimation, false);
    assert.strictEqual(disabledRes.dropReason, "ANIMATIONS_DISABLED");
    assert.strictEqual(orchestrator.getActiveSlots(nowMs).length, 0);
    assert.strictEqual(orchestrator.getTelemetryStats(nowMs).totalAcceptedPackets, 4);
  });

  test("handles surgical tab-visibility resume (expired vs surviving split) and map-switch clearSlots", () => {
    let nowMs = 100_000;
    const orchestrator = new PacketOrchestrator({ nowFn: () => nowMs });

    // Spawn 2 older packets (t = 100_000)
    const oldIds: string[] = [];
    for (let i = 1; i <= 2; i += 1) {
      const r = orchestrator.ingestPacket(
        makePacketEvent({
          eventId: `tab-old-${i}`,
          alertId: `tab-old-a-${i}`,
          nodeId: i,
        }),
        80
      );
      if (r.animationId) oldIds.push(r.animationId);
    }

    // Advance 1.4s and spawn 2 fresh packets (t = 101_400)
    nowMs += 1_400;
    const freshIds: string[] = [];
    for (let i = 3; i <= 4; i += 1) {
      const r = orchestrator.ingestPacket(
        makePacketEvent({
          eventId: `tab-fresh-${i}`,
          alertId: `tab-fresh-a-${i}`,
          nodeId: i,
        }),
        600
      );
      if (r.animationId) freshIds.push(r.animationId);
    }

    // Advance 500ms (t = 101_900): older packets (total 1650ms -> exp 101_650) expired,
    // fresh packets (total 2000ms -> exp 103_400) survive for surgical GSAP tl.time() seek
    nowMs += 500;
    const resumed = orchestrator.handleVisibilityResume(nowMs);
    assert.deepStrictEqual(resumed.expiredAnimationIds, oldIds);
    assert.deepStrictEqual(
      resumed.survivingSlots.map((s) => s.animationId),
      freshIds
    );
    assert.strictEqual(orchestrator.getActiveSlotCount(nowMs), 2);

    // Advance 6s: all surviving packets now expire cleanly
    nowMs += 6_000;
    const resumedEmpty = orchestrator.handleVisibilityResume(nowMs);
    assert.deepStrictEqual(resumedEmpty.expiredAnimationIds, freshIds);
    assert.strictEqual(resumedEmpty.survivingSlots.length, 0);

    // Map-switch clearSlots purges active slots & transient RX badges immediately
    const mapRes = orchestrator.ingestPacket(
      makePacketEvent({
        eventId: "map-a-1",
        alertId: "map-a-alt-1",
        nodeId: 3,
      })
    );
    assert.strictEqual(orchestrator.getActiveSlotCount(nowMs), 1);
    const cleared = orchestrator.clearSlots({ nowMs });
    assert.deepStrictEqual(cleared.clearedAnimationIds, [mapRes.animationId]);
    assert.strictEqual(orchestrator.getActiveSlotCount(nowMs), 0);
    assert.strictEqual(
      orchestrator.getTelemetryStats(nowMs).activeRxNodeKeys.length,
      0
    );
  });
});
