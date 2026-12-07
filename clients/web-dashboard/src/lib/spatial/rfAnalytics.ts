/**
 * Pure-TS RF Analytics Engine & Provenance-Complete CSV/JSON Exporter (REQ-RFA-01).
 * - Projects RSSI/SNR vs. 2D Distance scatter points strictly for valid 2D calibrated placements.
 * - Preserves 0.0 dB SNR accurately (never drops 0 as falsy).
 * - Segregates fresh vs. rf_stale vs. missing samples per Zone (+ Unzoned).
 * - Sanitizes leading formula characters (=, +, -, @, \t, \r) on string CSV cells without corrupting
 *   negative numeric measurements (e.g., -105 dBm, -7.75 dB).
 */

import type { NodeSummary } from "../../types/api.ts";
import type {
  GatewayPlacement,
  NodePlacement,
  RfScatterPoint,
  RfSpatialSampleRow,
  SpatialMap,
  SpatialZone,
  ZoneRfStatsRow,
} from "../../types/spatial.ts";
import { computeNodeGatewayDistance2dM } from "./calibration.ts";
import { buildNodeDetailHref, formatNodeCode } from "./navigation.ts";

export const RF_CSV_HEADERS = [
  "timestamp",
  "gateway_id",
  "node_id",
  "device_mac",
  "map_id",
  "zone_name",
  "calibration_scale_m_per_px",
  "distance_2d_m",
  "rssi_dbm",
  "snr_db",
  "rf_source",
  "rf_stale",
] as const;

export interface RfAnalyticsNodeInput {
  gateway_id: string;
  node_id: number;
  device_mac?: string | null;
  name?: string;
  last_rssi_dbm: number | null;
  last_snr_db: number | null;
  rf_source?: string | null;
  rf_stale?: boolean | null;
  last_rf_at?: string | null;
  last_seen_at?: string | null;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function makeNodeKey(gatewayId: string, nodeId: number): string {
  return `${gatewayId.trim()}:${Math.trunc(nodeId)}`;
}

function computeStatsSummary(values: readonly number[]): {
  min: number | null;
  avg: number | null;
  median: number | null;
} {
  if (values.length === 0) {
    return { min: null, avg: null, median: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const min = sorted[0];
  let sum = 0;
  for (const v of sorted) {
    sum += v;
  }
  const avg = sum / sorted.length;
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
  return { min, avg, median };
}

/**
 * Builds scatter plot points for RSSI vs. Distance and SNR vs. Distance on the active calibrated map.
 */
export function buildRfScatterPoints(
  map: SpatialMap | null | undefined,
  zones: readonly SpatialZone[],
  gwPlacements: readonly GatewayPlacement[],
  nodePlacements: readonly NodePlacement[],
  nodes: readonly (NodeSummary | RfAnalyticsNodeInput)[],
  options?: {
    includeStale?: boolean;
    zoneId?: string | null;
    gatewayId?: string | null;
  }
): RfScatterPoint[] {
  if (!map || map.calibration_status !== "VALID") {
    return [];
  }

  const includeStale = options?.includeStale ?? true;
  const zoneMap = new Map<string, string>();
  for (const z of zones) {
    zoneMap.set(z.zone_id, z.name);
  }
  const gwMap = new Map<string, GatewayPlacement>();
  for (const gw of gwPlacements) {
    gwMap.set(gw.gateway_id, gw);
  }
  const nodeInfoMap = new Map<string, NodeSummary | RfAnalyticsNodeInput>();
  for (const n of nodes) {
    nodeInfoMap.set(makeNodeKey(n.gateway_id, n.node_id), n);
  }

  const points: RfScatterPoint[] = [];
  for (const np of nodePlacements) {
    if (np.map_id !== map.map_id) continue;
    if (options?.gatewayId && np.gateway_id !== options.gatewayId) continue;
    if (options?.zoneId === "__UNZONED__" && np.zone_id !== null) continue;
    if (
      options?.zoneId &&
      options.zoneId !== "__UNZONED__" &&
      np.zone_id !== options.zoneId
    ) {
      continue;
    }

    const gw = gwMap.get(np.gateway_id);
    const distM = computeNodeGatewayDistance2dM(map, np, gw);
    if (distM === null) continue;

    const info = nodeInfoMap.get(makeNodeKey(np.gateway_id, np.node_id));
    if (!info) continue;

    const rssi = isFiniteNumber(info.last_rssi_dbm) ? info.last_rssi_dbm : null;
    const snr = isFiniteNumber(info.last_snr_db) ? info.last_snr_db : null;
    if (rssi === null && snr === null) continue;

    const isStale = Boolean(info.rf_stale);
    if (!includeStale && isStale) continue;

    const resolvedZoneName =
      np.zone_name ?? (np.zone_id ? zoneMap.get(np.zone_id) ?? null : null);

    points.push({
      gateway_id: np.gateway_id,
      node_id: np.node_id,
      device_mac: np.device_mac || info.device_mac || null,
      name: info.name || formatNodeCode(np.node_id),
      zone_id: np.zone_id,
      zone_name: resolvedZoneName,
      distance_2d_m: distM,
      rssi_dbm: rssi,
      snr_db: snr,
      rf_source: info.rf_source ?? null,
      rf_stale: isStale,
      href: buildNodeDetailHref(np.gateway_id, np.node_id),
    });
  }

  points.sort((a, b) => a.distance_2d_m - b.distance_2d_m || a.node_id - b.node_id);
  return points;
}

/**
 * Computes per-Zone (plus Unzoned) RF statistics (Min / Avg / Median) strictly over
 * fresh (non-stale) samples while explicitly counting stale & missing samples.
 */
export function computeZoneRfStats(
  map: SpatialMap | null | undefined,
  zones: readonly SpatialZone[],
  gwPlacements: readonly GatewayPlacement[],
  nodePlacements: readonly NodePlacement[],
  nodes: readonly (NodeSummary | RfAnalyticsNodeInput)[]
): ZoneRfStatsRow[] {
  if (!map) return [];

  const nodeInfoMap = new Map<string, NodeSummary | RfAnalyticsNodeInput>();
  for (const n of nodes) {
    nodeInfoMap.set(makeNodeKey(n.gateway_id, n.node_id), n);
  }
  const gwMap = new Map<string, GatewayPlacement>();
  for (const gw of gwPlacements) {
    gwMap.set(gw.gateway_id, gw);
  }

  interface Bucket {
    zoneId: string | null;
    zoneName: string;
    total: number;
    valid: number;
    stale: number;
    missing: number;
    rssiVals: number[];
    snrVals: number[];
  }

  const buckets = new Map<string, Bucket>();
  for (const z of zones) {
    buckets.set(z.zone_id, {
      zoneId: z.zone_id,
      zoneName: z.name,
      total: 0,
      valid: 0,
      stale: 0,
      missing: 0,
      rssiVals: [],
      snrVals: [],
    });
  }

  const unzonedKey = "__UNZONED__";
  const ensureUnzoned = (): Bucket => {
    let b = buckets.get(unzonedKey);
    if (!b) {
      b = {
        zoneId: null,
        zoneName: "Chưa thuộc Zone (Unzoned)",
        total: 0,
        valid: 0,
        stale: 0,
        missing: 0,
        rssiVals: [],
        snrVals: [],
      };
      buckets.set(unzonedKey, b);
    }
    return b;
  };

  for (const np of nodePlacements) {
    if (np.map_id !== map.map_id) continue;
    const bucket =
      np.zone_id && buckets.has(np.zone_id) ? buckets.get(np.zone_id)! : ensureUnzoned();
    bucket.total += 1;

    const info = nodeInfoMap.get(makeNodeKey(np.gateway_id, np.node_id));
    const hasRssi = info !== undefined && isFiniteNumber(info.last_rssi_dbm);
    const hasSnr = info !== undefined && isFiniteNumber(info.last_snr_db);
    const hasDistance =
      computeNodeGatewayDistance2dM(map, np, gwMap.get(np.gateway_id)) !== null;

    if (!info || (!hasRssi && !hasSnr)) {
      bucket.missing += 1;
      continue;
    }

    if (info.rf_stale) {
      bucket.stale += 1;
      continue;
    }

    // Valid fresh RF sample (counts even if map uncalibrated, while distance-dependent charts gate separately).
    void hasDistance;
    bucket.valid += 1;
    if (hasRssi) bucket.rssiVals.push(info.last_rssi_dbm as number);
    if (hasSnr) bucket.snrVals.push(info.last_snr_db as number);
  }

  const rows: ZoneRfStatsRow[] = [];
  for (const bucket of buckets.values()) {
    const rssiStats = computeStatsSummary(bucket.rssiVals);
    const snrStats = computeStatsSummary(bucket.snrVals);
    rows.push({
      zone_id: bucket.zoneId,
      zone_name: bucket.zoneName,
      total_nodes: bucket.total,
      valid_count: bucket.valid,
      stale_count: bucket.stale,
      missing_count: bucket.missing,
      rssi_min_dbm: rssiStats.min,
      rssi_avg_dbm: rssiStats.avg,
      rssi_median_dbm: rssiStats.median,
      snr_min_db: snrStats.min,
      snr_avg_db: snrStats.avg,
      snr_median_db: snrStats.median,
    });
  }

  return rows;
}

/**
 * Builds the canonical 12-field provenance dataset for CSV and JSON export (REQ-RFA-01).
 */
export function buildRfSpatialSampleRows(
  map: SpatialMap,
  zones: readonly SpatialZone[],
  gwPlacements: readonly GatewayPlacement[],
  nodePlacements: readonly NodePlacement[],
  nodes: readonly (NodeSummary | RfAnalyticsNodeInput)[],
  timestampIso = new Date().toISOString()
): RfSpatialSampleRow[] {
  const zoneMap = new Map<string, string>();
  for (const z of zones) {
    zoneMap.set(z.zone_id, z.name);
  }
  const gwMap = new Map<string, GatewayPlacement>();
  for (const gw of gwPlacements) {
    gwMap.set(gw.gateway_id, gw);
  }
  const nodeInfoMap = new Map<string, NodeSummary | RfAnalyticsNodeInput>();
  for (const n of nodes) {
    nodeInfoMap.set(makeNodeKey(n.gateway_id, n.node_id), n);
  }

  const calibrationScale =
    map.calibration_status === "VALID" && map.calibration
      ? map.calibration.scale_m_per_px
      : null;

  const rows: RfSpatialSampleRow[] = [];
  for (const np of nodePlacements) {
    if (np.map_id !== map.map_id) continue;
    const info = nodeInfoMap.get(makeNodeKey(np.gateway_id, np.node_id));
    const distM = computeNodeGatewayDistance2dM(map, np, gwMap.get(np.gateway_id));
    const resolvedZoneName =
      np.zone_name ?? (np.zone_id ? zoneMap.get(np.zone_id) ?? null : null);

    rows.push({
      timestamp: info?.last_rf_at || info?.last_seen_at || timestampIso,
      gateway_id: np.gateway_id,
      node_id: np.node_id,
      device_mac: np.device_mac || info?.device_mac || null,
      map_id: map.map_id,
      zone_name: resolvedZoneName,
      calibration_scale_m_per_px: calibrationScale,
      distance_2d_m: distM !== null ? Number(distM.toFixed(4)) : null,
      rssi_dbm: info && isFiniteNumber(info.last_rssi_dbm) ? info.last_rssi_dbm : null,
      snr_db: info && isFiniteNumber(info.last_snr_db) ? info.last_snr_db : null,
      rf_source: info?.rf_source ?? null,
      rf_stale: info && typeof info.rf_stale === "boolean" ? info.rf_stale : null,
    });
  }

  rows.sort(
    (a, b) => a.gateway_id.localeCompare(b.gateway_id) || a.node_id - b.node_id
  );
  return rows;
}

const FORMULA_TRIGGER_PATTERN = /^[\s]*[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet CSV formula injection on string cells (=, +, -, @, \t, \r)
 * by prefixing a single quote and applying RFC-4180 double-quote escaping.
 * Never invoked on numeric measurement columns so negative dBm/dB remain valid numbers.
 */
export function sanitizeCsvCellString(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "";
  }
  let safe = value;
  const needsFormulaPrefix =
    FORMULA_TRIGGER_PATTERN.test(safe) ||
    safe.startsWith("\t") ||
    safe.startsWith("\r");
  if (needsFormulaPrefix) {
    safe = `'${safe}`;
  }
  const mustQuote =
    needsFormulaPrefix ||
    safe.includes(",") ||
    safe.includes('"') ||
    safe.includes("\n") ||
    safe.includes("\r");
  if (mustQuote) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatCsvNumber(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return "";
  return String(value);
}

function formatCsvBoolean(value: boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  return value ? "true" : "false";
}

/**
 * Serializes provenance-complete 12-column RF spatial sample rows to RFC-4180 CSV.
 */
export function exportSpatialRfCsv(rows: readonly RfSpatialSampleRow[]): string {
  const lines: string[] = [RF_CSV_HEADERS.join(",")];
  for (const row of rows) {
    lines.push(
      [
        sanitizeCsvCellString(row.timestamp),
        sanitizeCsvCellString(row.gateway_id),
        formatCsvNumber(row.node_id),
        sanitizeCsvCellString(row.device_mac),
        sanitizeCsvCellString(row.map_id),
        sanitizeCsvCellString(row.zone_name),
        formatCsvNumber(row.calibration_scale_m_per_px),
        formatCsvNumber(row.distance_2d_m),
        formatCsvNumber(row.rssi_dbm),
        formatCsvNumber(row.snr_db),
        sanitizeCsvCellString(row.rf_source),
        formatCsvBoolean(row.rf_stale),
      ].join(",")
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Serializes provenance-complete RF spatial sample rows to formatted JSON.
 */
export function exportSpatialRfJson(
  rows: readonly RfSpatialSampleRow[],
  meta?: { map_id?: string; map_name?: string; exported_at?: string }
): string {
  return JSON.stringify(
    {
      schema_version: "1.0",
      exported_at: meta?.exported_at ?? new Date().toISOString(),
      map_id: meta?.map_id ?? rows[0]?.map_id ?? null,
      map_name: meta?.map_name ?? null,
      count: rows.length,
      samples: rows,
    },
    null,
    2
  );
}
