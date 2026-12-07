/**
 * Isolated Client-Side Demo Simulation Engine (DEC-R0-08, REQ-PRE-01).
 * Strictly in-memory; issues ZERO backend write requests and enforces write isolation
 * via assertNotDemoWrite() (throwing DemoModeReadOnlyError).
 */

import type { AlertSeverity } from "../../types/api.ts";
import type {
  DemoScenarioId,
  DemoSimulationNode,
  DemoSimulationState,
  GatewayPlacement,
  NodePlacement,
  RealtimeWaveItem,
  SpatialMap,
  SpatialMapWorkspace,
  SpatialZone,
} from "../../types/spatial.ts";
import { MAX_ACTIVE_ANIMATIONS, WAVE_TTL_MS } from "./realtimeQueue.ts";

export const DEMO_MODE_BANNER_MESSAGE =
  "CHẾ ĐỘ MÔ PHỎNG DEMO (DỮ LIỆU TỔNG HỢP TRÊN TRÌNH DUYỆT) — Mọi sự kiện đều là giả lập, không kết nối hay ghi xuống hệ thống thật.";

export class DemoModeReadOnlyError extends Error {
  public readonly code = "DEMO_MODE_READ_ONLY" as const;

  constructor(operation?: string) {
    super(
      operation
        ? `Chế độ Mô phỏng Demo chỉ đọc — thao tác '${operation}' bị chặn.`
        : "Chế độ Mô phỏng Demo chỉ đọc — không cho phép ghi dữ liệu."
    );
    this.name = "DemoModeReadOnlyError";
  }
}

/**
 * Guard invoked before any mutating API call when Demo Mode could be active.
 */
export function assertNotDemoWrite(isDemoMode: boolean, operation?: string): void {
  if (isDemoMode) {
    throw new DemoModeReadOnlyError(operation);
  }
}

export function generateDemoFloorplanSvgDataUri(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2000 1000" width="2000" height="1000">
  <rect width="2000" height="1000" fill="#F8FAFC"/>
  <g stroke="#CBD5E1" stroke-width="2" fill="none">
    <rect x="60" y="60" width="1880" height="880"/>
    <line x1="720" y1="60" x2="720" y2="940"/>
    <line x1="1380" y1="60" x2="1380" y2="940"/>
    <line x1="60" y1="500" x2="1940" y2="500" stroke-dasharray="12 10"/>
  </g>
  <g fill="#64748B" font-family="Inter, Arial, sans-serif" font-size="26" font-weight="600">
    <text x="110" y="120">KHU A · DÂY CHUYỀN ÉP NHIỆT (DEMO)</text>
    <text x="770" y="120">KHU B · LẮP RÁP TỰ ĐỘNG (DEMO)</text>
    <text x="1420" y="120">KHU C · KHO THÀNH PHẨM (DEMO)</text>
  </g>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function buildDefaultDemoMap(nowIso: string): SpatialMap {
  return {
    map_id: "demo-map-1",
    name: "Nhà máy Mẫu Khu A (Demo Tổng hợp)",
    description: "Bản đồ giả lập chạy hoàn toàn trên bộ nhớ trình duyệt.",
    status: "ACTIVE",
    image_mime_type: "image/png",
    image_width_px: 2000,
    image_height_px: 1000,
    aspect_ratio: 2.0,
    image_size_bytes: 0,
    image_sha256: "demo-synthetic-sha256",
    image_url: "",
    calibration_status: "VALID",
    calibration: {
      point_a: { x_norm: 0.1, y_norm: 0.2 },
      point_b: { x_norm: 0.2, y_norm: 0.2 },
      pixel_distance_px: 200,
      real_distance_m: 20,
      scale_m_per_px: 0.1,
    },
    placement_review_required: false,
    zone_count: 2,
    gateway_count: 2,
    placed_node_count: 5,
    unplaced_node_count: 1,
    revision: 1,
    created_at: nowIso,
    updated_at: nowIso,
    archived_at: null,
  };
}

function buildDefaultDemoZones(nowIso: string): SpatialZone[] {
  return [
    {
      zone_id: "9001",
      map_id: "demo-map-1",
      name: "Khu Máy Ép (Demo)",
      description: "Vùng giả lập nhiệt độ cao",
      kind: "RECTANGLE",
      color: "#2563EB",
      vertices: [
        { x_norm: 0.05, y_norm: 0.1 },
        { x_norm: 0.36, y_norm: 0.1 },
        { x_norm: 0.36, y_norm: 0.88 },
        { x_norm: 0.05, y_norm: 0.88 },
      ],
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
    },
    {
      zone_id: "9002",
      map_id: "demo-map-1",
      name: "Khu Lắp Ráp (Demo)",
      description: "Vùng giả lập dây chuyền tốc độ",
      kind: "RECTANGLE",
      color: "#15803D",
      vertices: [
        { x_norm: 0.38, y_norm: 0.1 },
        { x_norm: 0.68, y_norm: 0.1 },
        { x_norm: 0.68, y_norm: 0.88 },
        { x_norm: 0.38, y_norm: 0.88 },
      ],
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
    },
  ];
}

function buildDefaultDemoPlacements(nowIso: string): {
  gateways: GatewayPlacement[];
  nodes: NodePlacement[];
  telemetry: DemoSimulationNode[];
} {
  const gateways: GatewayPlacement[] = [
    {
      gateway_id: "GW-DEMO-01",
      map_id: "demo-map-1",
      placement_state: "PLACED",
      x_norm: 0.22,
      y_norm: 0.3,
      revision: 1,
      updated_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-02",
      map_id: "demo-map-1",
      placement_state: "PLACED",
      x_norm: 0.56,
      y_norm: 0.35,
      revision: 1,
      updated_at: nowIso,
    },
  ];

  const nodes: NodePlacement[] = [
    {
      gateway_id: "GW-DEMO-01",
      node_id: 1,
      device_mac: "de0000000001",
      map_id: "demo-map-1",
      placement_state: "PLACED",
      x_norm: 0.14,
      y_norm: 0.62,
      zone_id: "9001",
      zone_name: "Khu Máy Ép (Demo)",
      revision: 1,
      updated_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-01",
      node_id: 2,
      device_mac: "de0000000002",
      map_id: "demo-map-1",
      placement_state: "PLACED",
      x_norm: 0.3,
      y_norm: 0.72,
      zone_id: "9001",
      zone_name: "Khu Máy Ép (Demo)",
      revision: 1,
      updated_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-02",
      node_id: 1,
      device_mac: "de0000000003",
      map_id: "demo-map-1",
      placement_state: "PLACED",
      x_norm: 0.48,
      y_norm: 0.65,
      zone_id: "9002",
      zone_name: "Khu Lắp Ráp (Demo)",
      revision: 1,
      updated_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-02",
      node_id: 2,
      device_mac: "de0000000004",
      map_id: "demo-map-1",
      placement_state: "PLACED",
      x_norm: 0.62,
      y_norm: 0.76,
      zone_id: "9002",
      zone_name: "Khu Lắp Ráp (Demo)",
      revision: 1,
      updated_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-02",
      node_id: 3,
      device_mac: "de0000000005",
      map_id: "demo-map-1",
      placement_state: "PLACED",
      x_norm: 0.82,
      y_norm: 0.52,
      zone_id: null,
      zone_name: null,
      revision: 1,
      updated_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-01",
      node_id: 4,
      device_mac: "de0000000006",
      map_id: "demo-map-1",
      placement_state: "UNPLACED",
      x_norm: null,
      y_norm: null,
      zone_id: null,
      zone_name: null,
      revision: 1,
      updated_at: nowIso,
    },
  ];

  const telemetry: DemoSimulationNode[] = [
    {
      gateway_id: "GW-DEMO-01",
      node_id: 1,
      name: "Cảm biến Lò 01 (Demo)",
      status: "ONLINE",
      last_rssi_dbm: -74,
      last_snr_db: 9.25,
      rf_source: "UP_EVENT",
      rf_stale: false,
      last_seen_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-01",
      node_id: 2,
      name: "Cảm biến Lò 02 (Demo)",
      status: "ONLINE",
      last_rssi_dbm: -88,
      last_snr_db: 0.0,
      rf_source: "UP_HEARTBEAT_ACK",
      rf_stale: false,
      last_seen_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-02",
      node_id: 1,
      name: "Cảm biến Băng tải 01 (Demo)",
      status: "ONLINE",
      last_rssi_dbm: -82,
      last_snr_db: 5.5,
      rf_source: "UP_EVENT",
      rf_stale: false,
      last_seen_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-02",
      node_id: 2,
      name: "Cảm biến Băng tải 02 (Demo)",
      status: "ONLINE",
      last_rssi_dbm: -102,
      last_snr_db: -3.5,
      rf_source: "UP_EVENT",
      rf_stale: true,
      last_seen_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-02",
      node_id: 3,
      name: "Cảm biến Kho C (Demo)",
      status: "OFFLINE",
      last_rssi_dbm: -110,
      last_snr_db: -7.5,
      rf_source: "UP_HEARTBEAT_ACK",
      rf_stale: true,
      last_seen_at: nowIso,
    },
    {
      gateway_id: "GW-DEMO-01",
      node_id: 4,
      name: "Node mới chờ vị trí (Demo)",
      status: "WAITING",
      last_rssi_dbm: null,
      last_snr_db: null,
      rf_source: null,
      rf_stale: false,
      last_seen_at: null,
    },
  ];

  return { gateways, nodes, telemetry };
}

/**
 * Creates an isolated in-memory DemoSimulationState.
 * If seedWorkspace is provided, deep-clones its map/zones/placements so live state is never mutated.
 */
export function createDemoSimulationState(
  scenario: DemoScenarioId = "SPARSE_ALERTS",
  seedWorkspace?: SpatialMapWorkspace | null,
  nowMs = Date.now()
): DemoSimulationState {
  const nowIso = new Date(nowMs).toISOString();

  if (seedWorkspace && seedWorkspace.node_placements.length > 0) {
    const clonedMap: SpatialMap = {
      ...seedWorkspace.map,
      calibration: seedWorkspace.map.calibration ? { ...seedWorkspace.map.calibration } : null,
    };
    const clonedZones: SpatialZone[] = seedWorkspace.zones.map((z) => ({
      ...z,
      vertices: z.vertices.map((v) => ({ ...v })),
    }));
    const clonedGws: GatewayPlacement[] = seedWorkspace.gateway_placements.map((g) => ({ ...g }));
    const clonedNodes: NodePlacement[] = seedWorkspace.node_placements.map((n) => ({ ...n }));
    const demoNodes: DemoSimulationNode[] = clonedNodes.map((n, idx) => ({
      gateway_id: n.gateway_id,
      node_id: n.node_id,
      name: `Node N-${String(n.node_id).padStart(3, "0")} (Demo)`,
      status: n.placement_state === "PLACED" ? "ONLINE" : "WAITING",
      last_rssi_dbm: n.placement_state === "PLACED" ? -76 - (idx % 5) * 6 : null,
      last_snr_db: n.placement_state === "PLACED" ? Number((8.0 - (idx % 5) * 2.0).toFixed(2)) : null,
      rf_source: n.placement_state === "PLACED" ? "UP_EVENT" : null,
      rf_stale: false,
      last_seen_at: n.placement_state === "PLACED" ? nowIso : null,
    }));

    return {
      active: true,
      scenario,
      running: true,
      tick: 0,
      map: clonedMap,
      zones: clonedZones,
      gateway_placements: clonedGws,
      node_placements: clonedNodes,
      nodes: demoNodes,
      active_waves: [],
      banner_message: DEMO_MODE_BANNER_MESSAGE,
    };
  }

  const defaults = buildDefaultDemoPlacements(nowIso);
  return {
    active: true,
    scenario,
    running: true,
    tick: 0,
    map: buildDefaultDemoMap(nowIso),
    zones: buildDefaultDemoZones(nowIso),
    gateway_placements: defaults.gateways,
    node_placements: defaults.nodes,
    nodes: defaults.telemetry,
    active_waves: [],
    banner_message: DEMO_MODE_BANNER_MESSAGE,
  };
}

/**
 * Advances the in-memory Demo simulation by one deterministic tick without touching any network API.
 */
export function stepDemoSimulation(
  state: DemoSimulationState,
  nowMs = Date.now()
): DemoSimulationState {
  if (!state.active || !state.running) {
    return state;
  }

  const nextTick = state.tick + 1;
  const nowIso = new Date(nowMs).toISOString();
  const placedNodes = state.node_placements.filter((n) => n.placement_state === "PLACED");
  const retainedWaves = state.active_waves.filter((w) => w.expiresAtMs > nowMs);

  const newWaves: RealtimeWaveItem[] = [];
  const severities: readonly AlertSeverity[] = ["P0_EMERGENCY", "P1_HIGH", "P2_MEDIUM"];

  const emitWave = (np: NodePlacement, idxOffset: number): void => {
    const severity = severities[(nextTick + idxOffset) % severities.length];
    newWaves.push({
      id: `demo-wave-${nextTick}-${idxOffset}-${np.gateway_id}-${np.node_id}`,
      eventId: `demo-evt-${nextTick}-${idxOffset}`,
      alertId: `demo-alt-${nextTick}-${idxOffset}`,
      eventRef: nextTick * 10 + idxOffset,
      gatewayId: np.gateway_id,
      nodeId: np.node_id,
      severity,
      eventCode: 1,
      eventValue: 750 + ((nextTick * 17 + idxOffset * 31) % 200),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + WAVE_TTL_MS,
    });
  };

  let nextNodes = state.nodes.map((n) => ({ ...n }));

  if (placedNodes.length > 0) {
    if (state.scenario === "SPARSE_ALERTS") {
      const target = placedNodes[nextTick % placedNodes.length];
      emitWave(target, 0);
    } else if (state.scenario === "BURST_TRAFFIC") {
      const burstCount = Math.min(4, placedNodes.length);
      for (let i = 0; i < burstCount; i += 1) {
        emitWave(placedNodes[(nextTick + i) % placedNodes.length], i);
      }
    } else if (state.scenario === "GATEWAY_FAILOVER") {
      const target = placedNodes[nextTick % placedNodes.length];
      emitWave(target, 0);
      const failoverOffline = nextTick % 4 === 2;
      nextNodes = nextNodes.map((n) => {
        if (n.gateway_id === "GW-DEMO-02") {
          return {
            ...n,
            status: failoverOffline ? "OFFLINE" : "ONLINE",
            last_seen_at: failoverOffline ? n.last_seen_at : nowIso,
          };
        }
        return n;
      });
    }
  }

  // Update synthetic RF jitter slightly for emitting placed nodes while preserving WAITING/OFFLINE status.
  const emittingKeys = new Set(newWaves.map((w) => `${w.gatewayId}:${w.nodeId}`));
  nextNodes = nextNodes.map((n) => {
    if (!emittingKeys.has(`${n.gateway_id}:${n.node_id}`)) {
      return n;
    }
    const delta = ((nextTick + n.node_id) % 5) - 2;
    const baseRssi = n.last_rssi_dbm ?? -84;
    const baseSnr = n.last_snr_db ?? 4.0;
    return {
      ...n,
      last_rssi_dbm: Math.max(-120, Math.min(-45, baseRssi + delta)),
      last_snr_db: Number(Math.max(-12, Math.min(12, baseSnr + delta * 0.25)).toFixed(2)),
      rf_source: "UP_EVENT",
      rf_stale: false,
      last_seen_at: nowIso,
    };
  });

  const combinedWaves = [...retainedWaves, ...newWaves];
  if (combinedWaves.length > MAX_ACTIVE_ANIMATIONS) {
    combinedWaves.splice(0, combinedWaves.length - MAX_ACTIVE_ANIMATIONS);
  }

  return {
    ...state,
    tick: nextTick,
    nodes: nextNodes,
    active_waves: combinedWaves,
  };
}
