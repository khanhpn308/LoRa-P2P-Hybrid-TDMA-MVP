import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRfScatterPoints,
  buildRfSpatialSampleRows,
  computeZoneRfStats,
  exportSpatialRfCsv,
  exportSpatialRfJson,
  RF_CSV_HEADERS,
  sanitizeCsvCellString,
} from "../src/lib/spatial/rfAnalytics.ts";
import type {
  GatewayPlacement,
  NodePlacement,
  SpatialMap,
  SpatialZone,
} from "../src/types/spatial.ts";
import type { NodeSummary } from "../src/types/api.ts";

const TEST_MAP: SpatialMap = {
  map_id: "10",
  name: "Xưởng A",
  description: "",
  status: "ACTIVE",
  image_mime_type: "image/png",
  image_width_px: 2000,
  image_height_px: 1000,
  aspect_ratio: 2.0,
  image_size_bytes: 1024,
  image_sha256: "sha",
  image_url: "/api/v1/maps/10/image",
  calibration_status: "VALID",
  calibration: {
    point_a: { x_norm: 0.1, y_norm: 0.2 },
    point_b: { x_norm: 0.2, y_norm: 0.2 },
    pixel_distance_px: 200,
    real_distance_m: 100,
    scale_m_per_px: 0.5,
  },
  placement_review_required: false,
  zone_count: 1,
  gateway_count: 1,
  placed_node_count: 3,
  unplaced_node_count: 0,
  revision: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  archived_at: null,
};

const TEST_ZONES: SpatialZone[] = [
  {
    zone_id: "1",
    map_id: "10",
    name: "=SUM(A1:A2)",
    description: "",
    kind: "RECTANGLE",
    color: "#2563EB",
    vertices: [
      { x_norm: 0.0, y_norm: 0.0 },
      { x_norm: 0.5, y_norm: 0.0 },
      { x_norm: 0.5, y_norm: 1.0 },
      { x_norm: 0.0, y_norm: 1.0 },
    ],
    revision: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const TEST_GWS: GatewayPlacement[] = [
  {
    gateway_id: "GW-01",
    map_id: "10",
    placement_state: "PLACED",
    x_norm: 0.1,
    y_norm: 0.2,
    revision: 1,
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const TEST_NODE_PLACEMENTS: NodePlacement[] = [
  {
    gateway_id: "GW-01",
    node_id: 1,
    device_mac: "aa11bb22cc01",
    map_id: "10",
    placement_state: "PLACED",
    x_norm: 0.25,
    y_norm: 0.6,
    zone_id: "1",
    zone_name: "=SUM(A1:A2)",
    revision: 1,
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    gateway_id: "GW-01",
    node_id: 2,
    device_mac: "aa11bb22cc02",
    map_id: "10",
    placement_state: "PLACED",
    x_norm: 0.2,
    y_norm: 0.2,
    zone_id: "1",
    zone_name: "=SUM(A1:A2)",
    revision: 1,
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    gateway_id: "GW-01",
    node_id: 3,
    device_mac: "aa11bb22cc03",
    map_id: "10",
    placement_state: "PLACED",
    x_norm: 0.7,
    y_norm: 0.2,
    zone_id: null,
    zone_name: null,
    revision: 1,
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const TEST_NODES: NodeSummary[] = [
  {
    gateway_id: "GW-01",
    node_id: 1,
    device_mac: "aa11bb22cc01",
    name: "Node 01",
    last_seen_at: "2026-01-01T00:01:00Z",
    last_rssi_dbm: -105,
    last_snr_db: 0, // Must be preserved as 0.0 dB (never dropped as falsy!)
    last_rf_at: "2026-01-01T00:01:00Z",
    rf_source: "UP_EVENT",
    rf_stale: false,
    battery_mv: 3300,
    status: "ONLINE",
  },
  {
    gateway_id: "GW-01",
    node_id: 2,
    device_mac: "aa11bb22cc02",
    name: "Node 02",
    last_seen_at: "2026-01-01T00:01:00Z",
    last_rssi_dbm: -85,
    last_snr_db: -7.75,
    last_rf_at: "2026-01-01T00:01:00Z",
    rf_source: "UP_HEARTBEAT_ACK",
    rf_stale: false,
    battery_mv: 3300,
    status: "ONLINE",
  },
  {
    gateway_id: "GW-01",
    node_id: 3,
    device_mac: "aa11bb22cc03",
    name: "Node 03 Stale",
    last_seen_at: "2026-01-01T00:00:00Z",
    last_rssi_dbm: -112,
    last_snr_db: -9.5,
    last_rf_at: "2026-01-01T00:00:00Z",
    rf_source: "UP_EVENT",
    rf_stale: true,
    battery_mv: 3200,
    status: "ONLINE",
  },
];

describe("Spatial RF Analytics, 0 dB SNR Preservation & Formula-Safe CSV/JSON Export", () => {
  test("preserves 0.0 dB SNR, separates stale samples, and computes exact Zone Min/Avg/Median stats", () => {
    const allPts = buildRfScatterPoints(TEST_MAP, TEST_ZONES, TEST_GWS, TEST_NODE_PLACEMENTS, TEST_NODES, {
      includeStale: true,
    });
    assert.strictEqual(allPts.length, 3);
    const pt1 = allPts.find((p) => p.node_id === 1);
    assert.ok(pt1);
    assert.ok(Math.abs(pt1.distance_2d_m - 250) < 1e-9);
    assert.strictEqual(pt1.snr_db, 0);
    assert.strictEqual(pt1.href, "/nodes/N-001?gateway_id=GW-01");

    const freshOnly = buildRfScatterPoints(TEST_MAP, TEST_ZONES, TEST_GWS, TEST_NODE_PLACEMENTS, TEST_NODES, {
      includeStale: false,
    });
    assert.strictEqual(freshOnly.length, 2);

    const stats = computeZoneRfStats(TEST_MAP, TEST_ZONES, TEST_GWS, TEST_NODE_PLACEMENTS, TEST_NODES);
    assert.strictEqual(stats.length, 2); // Zone 1 + Unzoned
    const z1 = stats.find((s) => s.zone_id === "1");
    assert.ok(z1);
    assert.strictEqual(z1.total_nodes, 2);
    assert.strictEqual(z1.valid_count, 2);
    assert.strictEqual(z1.stale_count, 0);
    assert.strictEqual(z1.rssi_min_dbm, -105);
    assert.strictEqual(z1.rssi_avg_dbm, -95);
    assert.strictEqual(z1.rssi_median_dbm, -95);
    assert.strictEqual(z1.snr_min_db, -7.75);
    assert.strictEqual(z1.snr_avg_db, -3.875);
    assert.strictEqual(z1.snr_median_db, -3.875);

    const unzoned = stats.find((s) => s.zone_id === null);
    assert.ok(unzoned);
    assert.strictEqual(unzoned.stale_count, 1);
    assert.strictEqual(unzoned.valid_count, 0);
    assert.strictEqual(unzoned.rssi_avg_dbm, null);
  });

  test("neutralizes CSV formula injection on string cells without corrupting negative numbers (-105, -7.75)", () => {
    assert.strictEqual(sanitizeCsvCellString("=SUM(A1:A2)"), `"'=SUM(A1:A2)"`);
    assert.strictEqual(sanitizeCsvCellString("+cmd"), `"'+cmd"`);
    assert.strictEqual(sanitizeCsvCellString("-bad"), `"'-bad"`);
    assert.strictEqual(sanitizeCsvCellString("@evil"), `"'@evil"`);
    assert.strictEqual(sanitizeCsvCellString("\tcmd"), `"'\tcmd"`);

    const rows = buildRfSpatialSampleRows(
      TEST_MAP,
      TEST_ZONES,
      TEST_GWS,
      TEST_NODE_PLACEMENTS,
      TEST_NODES,
      "2026-01-01T00:02:00Z"
    );
    const csv = exportSpatialRfCsv(rows);
    const lines = csv.trim().split("\n");
    assert.strictEqual(lines[0], RF_CSV_HEADERS.join(","));
    assert.strictEqual(lines.length, 4);

    // Row 1 (node 1): formula zone_name neutralized, negative RSSI (-105) and 0 SNR kept as pure numbers
    assert.ok(lines[1].includes(`"'=SUM(A1:A2)"`));
    assert.ok(lines[1].includes(",250,-105,0,UP_EVENT,false"));
    // Row 2 (node 2): negative float SNR (-7.75) kept as pure number
    assert.ok(lines[2].includes(",100,-85,-7.75,UP_HEARTBEAT_ACK,false"));

    // JSON export includes all 12 fields & provenance
    const parsed = JSON.parse(exportSpatialRfJson(rows, { map_id: "10", map_name: "Xưởng A" })) as {
      count: number;
      samples: Array<Record<string, unknown>>;
    };
    assert.strictEqual(parsed.count, 3);
    assert.strictEqual(parsed.samples[0].snr_db, 0);
    assert.strictEqual(parsed.samples[0].calibration_scale_m_per_px, 0.5);
  });
});
