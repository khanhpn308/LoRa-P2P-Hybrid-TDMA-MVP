import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDeterministicTopology,
  createConcurrentPacketBatch,
  createDemoTickEvent,
  createPacketBurstSequence,
  createPreviewMapMeta,
  createPreviewZones,
  createSinglePacketEvent,
  DARK_INDUSTRIAL_FLOORPLAN_DATA_URI,
  LIGHT_INDUSTRIAL_FLOORPLAN_DATA_URI,
  VIZ_NODE_DENSITY_PRESETS,
  VIZ_PREVIEW_IMAGE_HEIGHT_PX,
  VIZ_PREVIEW_IMAGE_WIDTH_PX,
  VIZ_PREVIEW_SCALE_M_PER_PX,
} from "../src/lib/spatial/viz/fixtures.ts";
import { PacketOrchestrator } from "../src/lib/spatial/viz/packetOrchestrator.ts";
import { polygonsOverlapPositiveArea, validateZonePolygon } from "../src/lib/spatial/geometry.ts";

describe("Spatial Visualization Deterministic Fixtures (1..100 Nodes & Packet Streams)", () => {
  test("produces valid non-overlapping zones and 1600x960 light/dark floorplan SVGs", () => {
    assert.ok(LIGHT_INDUSTRIAL_FLOORPLAN_DATA_URI.startsWith("data:image/svg+xml;charset=utf-8,"));
    assert.ok(DARK_INDUSTRIAL_FLOORPLAN_DATA_URI.startsWith("data:image/svg+xml;charset=utf-8,"));
    assert.notStrictEqual(LIGHT_INDUSTRIAL_FLOORPLAN_DATA_URI, DARK_INDUSTRIAL_FLOORPLAN_DATA_URI);

    const lightMap = createPreviewMapMeta("light-map", true);
    const darkMap = createPreviewMapMeta("dark-map", true);
    const uncalMap = createPreviewMapMeta("light-map", false);

    assert.strictEqual(lightMap.imageWidthPx, VIZ_PREVIEW_IMAGE_WIDTH_PX);
    assert.strictEqual(lightMap.imageHeightPx, VIZ_PREVIEW_IMAGE_HEIGHT_PX);
    assert.strictEqual(lightMap.calibration?.scale_m_per_px, VIZ_PREVIEW_SCALE_M_PER_PX);
    assert.strictEqual(darkMap.calibrationStatus, "VALID");
    assert.strictEqual(uncalMap.calibrationStatus, "UNCONFIGURED");
    assert.strictEqual(uncalMap.calibration, null);

    const zones = createPreviewZones(lightMap.mapId);
    assert.strictEqual(zones.length, 4);
    for (let i = 0; i < zones.length; i += 1) {
      assert.strictEqual(validateZonePolygon(zones[i].kind, zones[i].vertices).valid, true);
      for (let j = i + 1; j < zones.length; j += 1) {
        assert.strictEqual(
          polygonsOverlapPositiveArea(zones[i].vertices, zones[j].vertices),
          false,
          `Zones ${zones[i].name} and ${zones[j].name} must not overlap`
        );
      }
    }
  });

  test("buildDeterministicTopology is 100% deterministic and valid across all 5 density tiers (1, 10, 25, 50, 100)", () => {
    for (const density of VIZ_NODE_DENSITY_PRESETS) {
      const a = buildDeterministicTopology(density, "light-map");
      const b = buildDeterministicTopology(density, "light-map");

      assert.deepStrictEqual(a, b, `Topology for ${density} nodes must be strictly deterministic`);
      assert.strictEqual(a.nodes.length, density);
      assert.strictEqual(a.links.length, density);

      const expectedGws = density <= 10 ? 1 : density <= 25 ? 2 : 3;
      assert.strictEqual(a.gateways.length, expectedGws);

      const seenNodeKeys = new Set<string>();
      for (const n of a.nodes) {
        assert.ok(!seenNodeKeys.has(n.nodeKey), `Duplicate nodeKey ${n.nodeKey}`);
        seenNodeKeys.add(n.nodeKey);
        assert.ok(n.xNorm >= 0.08 && n.xNorm <= 0.92);
        assert.ok(n.yNorm >= 0.08 && n.yNorm <= 0.92);
        if (n.status !== "WAITING") {
          assert.ok(n.rssiDbm !== null && n.rssiDbm >= -113 && n.rssiDbm <= -66);
          assert.ok(n.snrDb !== null && n.snrDb >= -8.5 && n.snrDb <= 11.2);
          assert.ok(n.lastSeenAt !== null);
        } else {
          assert.strictEqual(n.rssiDbm, null);
          assert.strictEqual(n.snrDb, null);
          assert.strictEqual(n.lastSeenAt, null);
        }
      }

      for (const link of a.links) {
        assert.ok(
          link.distanceMeters !== null && Number.isFinite(link.distanceMeters) && link.distanceMeters > 0,
          `Link ${link.linkKey} must have valid calibrated 2D distance`
        );
        assert.ok(link.distanceLabel.endsWith(" m"));
      }

      if (density >= 10) {
        const hasZeroSnr = a.nodes.some((n) => n.snrDb === 0);
        assert.strictEqual(hasZeroSnr, true, `Density ${density} must include a 0.0 dB SNR node`);
        const statuses = new Set(a.nodes.map((n) => n.status));
        assert.ok(statuses.has("ONLINE"));
        assert.ok(statuses.has("WAITING"));
        assert.ok(statuses.has("HANDSHAKE_FAIL"));
        assert.ok(statuses.has("OFFLINE"));
      }
    }
  });

  test("packet generators are deterministic and exercise MAX=24 animation cap with 100% lossless telemetry", () => {
    const topo = buildDeterministicTopology(50, "dark-map");
    assert.strictEqual(topo.map.mapId, "preview-plant-dark");

    const single = createSinglePacketEvent(topo.nodes[0], 1, "P0_EMERGENCY", "uplink");
    assert.strictEqual(single.direction, "uplink");
    assert.strictEqual(single.severity, "P0_EMERGENCY");
    assert.strictEqual(single.observedAtIso, null);

    const batchA = createConcurrentPacketBatch(topo.nodes, 8, 100);
    const batchB = createConcurrentPacketBatch(topo.nodes, 8, 100);
    assert.deepStrictEqual(batchA, batchB);
    assert.strictEqual(batchA.length, 8);
    assert.ok(new Set(batchA.map((e) => e.gatewayId)).size >= 2);

    const burst = createPacketBurstSequence(topo.nodes, 30, 500);
    assert.strictEqual(burst.length, 30);

    let nowMs = 1_000_000;
    const orchestrator = new PacketOrchestrator({ nowFn: () => nowMs });
    for (const evt of burst) {
      const res = orchestrator.ingestPacket(evt, 200);
      assert.strictEqual(res.acceptedTelemetry, true);
      nowMs += 5;
    }

    const stats = orchestrator.getTelemetryStats(nowMs);
    const activeSlots = orchestrator.getActiveSlots(nowMs);
    assert.strictEqual(stats.totalAcceptedPackets, 30);
    assert.ok(activeSlots.length > 0 && activeSlots.length <= 24);

    // Auto demo tick generator is reproducible and non-null
    const tick0A = createDemoTickEvent(topo.nodes, 0);
    const tick0B = createDemoTickEvent(topo.nodes, 0);
    assert.ok(tick0A !== null);
    assert.deepStrictEqual(tick0A, tick0B);
    assert.strictEqual(createDemoTickEvent([], 0), null);
  });
});
