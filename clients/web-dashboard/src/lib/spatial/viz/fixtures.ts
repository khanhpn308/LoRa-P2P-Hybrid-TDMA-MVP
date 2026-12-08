/**
 * Deterministic Visualization Fixtures & Synthetic Packet Event Generators
 * for `/dev/network-visualization-preview` and 1..100 Node Performance Benchmarks.
 *
 * Pure TypeScript: 100% JSX-free, DOM-free, zero `any`, explicit `.ts` relative imports.
 * Strictly deterministic via mulberry32 PRNG (NO `Math.random()`, NO `Date.now()`).
 */

import type { AlertSeverity, GatewayMode, NodeStatus } from "../../../types/api.ts";
import type { SpatialZone } from "../../../types/spatial.ts";
import { resolveZoneIdInclusive } from "../geometry.ts";
import { formatNodeCode } from "../navigation.ts";
import type {
  VizGatewayModel,
  VizLinkModel,
  VizMapMeta,
  VizNodeModel,
  VizPacketDirection,
  VizPacketEvent,
} from "./contracts.ts";
import { buildVizLinks } from "./geometry.ts";

// ==========================================
// 1. Constants & Deterministic PRNG
// ==========================================

export const VIZ_PREVIEW_IMAGE_WIDTH_PX = 1600;
export const VIZ_PREVIEW_IMAGE_HEIGHT_PX = 960;
export const VIZ_PREVIEW_SCALE_M_PER_PX = 0.25;
export const VIZ_NODE_DENSITY_PRESETS = [1, 10, 25, 50, 100] as const;

export type VizNodeDensityPreset = (typeof VIZ_NODE_DENSITY_PRESETS)[number];
export type VizPreviewMapVariant = "light-map" | "dark-map";

const BASE_PREVIEW_EPOCH_MS = Date.UTC(2026, 11, 8, 7, 0, 0);

/**
 * Deterministic 32-bit PRNG (Mulberry32). Never uses Math.random().
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampCoord(v: number, min = 0.08, max = 0.92): number {
  return Math.max(min, Math.min(max, v));
}

function roundTo(v: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(v * factor) / factor;
}

// ==========================================
// 2. Deterministic Industrial Floorplan SVGs (1600 x 960)
// ==========================================

function buildIndustrialFloorplanSvgDataUri(variant: VizPreviewMapVariant): string {
  const isDark = variant === "dark-map";
  const bg = isDark ? "#0D1729" : "#F8FAFC";
  const bayFill = isDark ? "#132138" : "#FFFFFF";
  const aisleFill = isDark ? "#0F1B30" : "#F1F5F9";
  const wallStroke = isDark ? "#334A6E" : "#94A3B8";
  const gridStroke = isDark ? "#1D2F4D" : "#E2E8F0";
  const equipmentStroke = isDark ? "#2D466B" : "#CBD5E1";
  const labelFill = isDark ? "#7E96B8" : "#64748B";
  const pillarFill = isDark ? "#476289" : "#CBD5E1";

  const verticalGridLines: string[] = [];
  for (let x = 160; x < 1600; x += 160) {
    verticalGridLines.push(`<line x1="${x}" y1="40" x2="${x}" y2="920"/>`);
  }
  const horizontalGridLines: string[] = [];
  for (let y = 160; y < 960; y += 160) {
    horizontalGridLines.push(`<line x1="40" y1="${y}" x2="1560" y2="${y}"/>`);
  }

  const pillars: string[] = [];
  for (const px of [80, 544, 1072, 1520]) {
    for (const py of [76, 442, 498, 844]) {
      pillars.push(`<rect x="${px - 5}" y="${py - 5}" width="10" height="10" fill="${pillarFill}"/>`);
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 960" width="1600" height="960">
  <rect width="1600" height="960" fill="${bg}"/>
  <g stroke="${gridStroke}" stroke-width="1" fill="none">
    ${verticalGridLines.join("")}
    ${horizontalGridLines.join("")}
  </g>
  <rect x="64" y="64" width="1472" height="832" fill="${aisleFill}" stroke="${wallStroke}" stroke-width="3"/>
  <rect x="80" y="76" width="464" height="366" fill="${bayFill}" stroke="${wallStroke}" stroke-width="2"/>
  <rect x="592" y="76" width="480" height="366" fill="${bayFill}" stroke="${wallStroke}" stroke-width="2"/>
  <rect x="1120" y="76" width="400" height="768" fill="${bayFill}" stroke="${wallStroke}" stroke-width="2"/>
  <rect x="80" y="498" width="992" height="346" fill="${bayFill}" stroke="${wallStroke}" stroke-width="2"/>
  <g stroke="${wallStroke}" stroke-width="1.5" stroke-dasharray="10 8" fill="none">
    <line x1="80" y1="470" x2="1100" y2="470"/>
    <line x1="568" y1="76" x2="568" y2="470"/>
    <line x1="1096" y1="76" x2="1096" y2="844"/>
  </g>
  <g stroke="${equipmentStroke}" stroke-width="1.5" fill="none">
    <rect x="120" y="136" width="140" height="84" rx="4"/>
    <rect x="310" y="136" width="140" height="84" rx="4"/>
    <rect x="120" y="280" width="330" height="76" rx="4"/>
    <rect x="640" y="138" width="380" height="58" rx="4"/>
    <rect x="640" y="256" width="380" height="58" rx="4"/>
    <rect x="1170" y="140" width="120" height="260" rx="2"/>
    <rect x="1340" y="140" width="120" height="260" rx="2"/>
    <rect x="1170" y="460" width="290" height="140" rx="2"/>
    <rect x="1170" y="650" width="290" height="140" rx="2"/>
    <rect x="140" y="560" width="240" height="210" rx="4"/>
    <rect x="460" y="560" width="260" height="110" rx="4"/>
    <rect x="780" y="560" width="230" height="210" rx="4"/>
  </g>
  <g>${pillars.join("")}</g>
  <g fill="${labelFill}" fill-opacity="0.50" font-family="Inter, Arial, sans-serif" font-size="13" font-weight="600" letter-spacing="0.08em" text-anchor="end">
    <text x="530" y="428">BAY-01</text>
    <text x="1058" y="428">BAY-02</text>
    <text x="1506" y="830">BAY-03</text>
    <text x="1058" y="830">BAY-04</text>
    <text x="1506" y="878" font-size="12">SCALE 0.25 m/px (400m × 240m)</text>
  </g>
</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const LIGHT_INDUSTRIAL_FLOORPLAN_DATA_URI =
  buildIndustrialFloorplanSvgDataUri("light-map");

export const DARK_INDUSTRIAL_FLOORPLAN_DATA_URI =
  buildIndustrialFloorplanSvgDataUri("dark-map");

export function createPreviewMapMeta(
  mapVariant: VizPreviewMapVariant,
  calibrated = true
): VizMapMeta {
  const isDark = mapVariant === "dark-map";
  return {
    mapId: isDark ? "preview-plant-dark" : "preview-plant-light",
    name: isDark
      ? "Nhà máy Khu A · Sơ đồ tối (400m × 240m)"
      : "Nhà máy Khu A · Bản vẽ CAD sáng (400m × 240m)",
    imageWidthPx: VIZ_PREVIEW_IMAGE_WIDTH_PX,
    imageHeightPx: VIZ_PREVIEW_IMAGE_HEIGHT_PX,
    imageUrl: isDark
      ? DARK_INDUSTRIAL_FLOORPLAN_DATA_URI
      : LIGHT_INDUSTRIAL_FLOORPLAN_DATA_URI,
    calibrationStatus: calibrated ? "VALID" : "UNCONFIGURED",
    calibration: calibrated
      ? {
          point_a: { x_norm: 0.1, y_norm: 0.15 },
          point_b: { x_norm: 0.35, y_norm: 0.15 },
          pixel_distance_px: 400,
          real_distance_m: 100,
          scale_m_per_px: VIZ_PREVIEW_SCALE_M_PER_PX,
        }
      : null,
    revision: 1,
  };
}

export function createPreviewZones(mapId: string): SpatialZone[] {
  const ts = new Date(BASE_PREVIEW_EPOCH_MS).toISOString();
  return [
    {
      zone_id: "101",
      map_id: mapId,
      name: "Khu Lò Nhiệt",
      description: "Vùng giám sát nhiệt độ lò nung",
      kind: "RECTANGLE",
      color: "#DC2626",
      vertices: [
        { x_norm: 0.05, y_norm: 0.08 },
        { x_norm: 0.34, y_norm: 0.08 },
        { x_norm: 0.34, y_norm: 0.46 },
        { x_norm: 0.05, y_norm: 0.46 },
      ],
      revision: 1,
      created_at: ts,
      updated_at: ts,
    },
    {
      zone_id: "102",
      map_id: mapId,
      name: "Dây Chuyền Lắp Ráp",
      description: "Vùng cảm biến rung & động cơ lắp ráp",
      kind: "RECTANGLE",
      color: "#2563EB",
      vertices: [
        { x_norm: 0.37, y_norm: 0.08 },
        { x_norm: 0.67, y_norm: 0.08 },
        { x_norm: 0.67, y_norm: 0.46 },
        { x_norm: 0.37, y_norm: 0.46 },
      ],
      revision: 1,
      created_at: ts,
      updated_at: ts,
    },
    {
      zone_id: "103",
      map_id: mapId,
      name: "Kho Linh Kiện",
      description: "Vùng kiểm soát ẩm & kho lưu trữ",
      kind: "RECTANGLE",
      color: "#15803D",
      vertices: [
        { x_norm: 0.7, y_norm: 0.08 },
        { x_norm: 0.95, y_norm: 0.08 },
        { x_norm: 0.95, y_norm: 0.88 },
        { x_norm: 0.7, y_norm: 0.88 },
      ],
      revision: 1,
      created_at: ts,
      updated_at: ts,
    },
    {
      zone_id: "104",
      map_id: mapId,
      name: "Trạm Điều Hành Trung Tâm",
      description: "Phòng kỹ thuật & hành lang trung tâm",
      kind: "RECTANGLE",
      color: "#D97706",
      vertices: [
        { x_norm: 0.05, y_norm: 0.52 },
        { x_norm: 0.67, y_norm: 0.52 },
        { x_norm: 0.67, y_norm: 0.88 },
        { x_norm: 0.05, y_norm: 0.88 },
      ],
      revision: 1,
      created_at: ts,
      updated_at: ts,
    },
  ];
}

// ==========================================
// 3. Deterministic Multi-Density Topology Builder
// ==========================================

export interface VizDeterministicTopology {
  map: VizMapMeta;
  zones: SpatialZone[];
  gateways: VizGatewayModel[];
  nodes: VizNodeModel[];
  links: VizLinkModel[];
}

interface GatewayBlueprint {
  gatewayId: string;
  name: string;
  xNorm: number;
  yNorm: number;
  mode: GatewayMode;
  channelId: string;
  frequencyHz: number;
  channelRssiDbm: number;
}

const NODE_ROLE_LABELS = [
  "Cảm biến Nhiệt",
  "Cảm biến Rung",
  "Đo Áp suất",
  "Cảm biến Khí",
  "Cảm biến Độ ẩm",
  "Relay Trạng thái",
  "Đo Dòng điện",
  "Giám sát Van",
] as const;

function getGatewayBlueprints(nodeCount: VizNodeDensityPreset): GatewayBlueprint[] {
  if (nodeCount <= 10) {
    return [
      {
        gatewayId: "GW-01",
        name: "Trạm điều hành GW-01",
        xNorm: 0.48,
        yNorm: 0.49,
        mode: "ACTIVE",
        channelId: "CH00",
        frequencyHz: 920250000,
        channelRssiDbm: -116,
      },
    ];
  }
  if (nodeCount <= 25) {
    return [
      {
        gatewayId: "GW-01",
        name: "Trạm Khu Tây GW-01",
        xNorm: 0.24,
        yNorm: 0.48,
        mode: "ACTIVE",
        channelId: "CH00",
        frequencyHz: 920250000,
        channelRssiDbm: -115,
      },
      {
        gatewayId: "GW-02",
        name: "Trạm Khu Đông GW-02",
        xNorm: 0.76,
        yNorm: 0.48,
        mode: "ACTIVE",
        channelId: "CH01",
        frequencyHz: 920750000,
        channelRssiDbm: -118,
      },
    ];
  }
  return [
    {
      gatewayId: "GW-01",
      name: "Trạm Khu Lò GW-01",
      xNorm: 0.21,
      yNorm: 0.29,
      mode: "ACTIVE",
      channelId: "CH00",
      frequencyHz: 920250000,
      channelRssiDbm: -114,
    },
    {
      gatewayId: "GW-02",
      name: "Trạm Điều hành GW-02",
      xNorm: 0.51,
      yNorm: 0.69,
      mode: "ACTIVE",
      channelId: "CH01",
      frequencyHz: 920750000,
      channelRssiDbm: -117,
    },
    {
      gatewayId: "GW-03",
      name: "Trạm Kho Đông GW-03",
      xNorm: 0.82,
      yNorm: 0.34,
      mode: "ACTIVE",
      channelId: "CH02",
      frequencyHz: 921250000,
      channelRssiDbm: -119,
    },
  ];
}

function buildStatusSchedule(nodeCount: VizNodeDensityPreset): NodeStatus[] {
  if (nodeCount === 1) {
    return ["ONLINE"];
  }
  if (nodeCount === 10) {
    return [
      "ONLINE",
      "ONLINE",
      "ONLINE",
      "ONLINE",
      "ONLINE",
      "ONLINE",
      "ONLINE",
      "WAITING",
      "HANDSHAKE_FAIL",
      "OFFLINE",
    ];
  }

  const statuses: NodeStatus[] = [];
  const waitingCount = Math.max(1, Math.round(nodeCount * 0.1));
  const failCount = Math.max(1, Math.round(nodeCount * 0.05));
  const offlineCount = Math.max(1, Math.round(nodeCount * 0.1));
  const onlineCount = nodeCount - waitingCount - failCount - offlineCount;

  for (let i = 0; i < onlineCount; i += 1) statuses.push("ONLINE");
  for (let i = 0; i < waitingCount; i += 1) statuses.push("WAITING");
  for (let i = 0; i < failCount; i += 1) statuses.push("HANDSHAKE_FAIL");
  for (let i = 0; i < offlineCount; i += 1) statuses.push("OFFLINE");
  return statuses;
}

function generateSpacedCoordinates(
  nodeCount: VizNodeDensityPreset,
  gateways: readonly GatewayBlueprint[],
  rng: () => number
): Array<{ xNorm: number; yNorm: number }> {
  if (nodeCount === 1) {
    return [{ xNorm: 0.22, yNorm: 0.26 }];
  }

  const coords: Array<{ xNorm: number; yNorm: number }> = [];
  const minNodeSpacing =
    nodeCount <= 10 ? 0.095 : nodeCount <= 25 ? 0.065 : nodeCount <= 50 ? 0.044 : 0.03;
  const minGwSpacing = nodeCount <= 25 ? 0.075 : 0.058;

  // Stratified grid anchors guarantee full plant coverage without clumps
  const cols = Math.ceil(Math.sqrt(nodeCount * 1.6));
  const rows = Math.ceil(nodeCount / cols);
  const cellW = 0.84 / cols;
  const cellH = 0.84 / rows;

  for (let i = 0; i < nodeCount; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cellCenterX = 0.08 + (col + 0.5) * cellW;
    const cellCenterY = 0.08 + (row + 0.5) * cellH;

    let chosenX = clampCoord(cellCenterX);
    let chosenY = clampCoord(cellCenterY);

    for (let attempt = 0; attempt < 24; attempt += 1) {
      const jitterScale = attempt < 16 ? 0.38 : 0.72;
      const candX = clampCoord(
        roundTo(cellCenterX + (rng() - 0.5) * cellW * jitterScale * 2, 4)
      );
      const candY = clampCoord(
        roundTo(cellCenterY + (rng() - 0.5) * cellH * jitterScale * 2, 4)
      );

      const tooCloseToGw = gateways.some(
        (gw) => Math.hypot(candX - gw.xNorm, candY - gw.yNorm) < minGwSpacing
      );
      if (tooCloseToGw) continue;

      const tooCloseToNode = coords.some(
        (pt) => Math.hypot(candX - pt.xNorm, candY - pt.yNorm) < minNodeSpacing
      );
      if (!tooCloseToNode) {
        chosenX = candX;
        chosenY = candY;
        break;
      }
    }

    coords.push({ xNorm: roundTo(chosenX, 4), yNorm: roundTo(chosenY, 4) });
  }

  return coords;
}

function findNearestGateway(
  xNorm: number,
  yNorm: number,
  gateways: readonly GatewayBlueprint[]
): GatewayBlueprint {
  let best = gateways[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const gw of gateways) {
    const d = Math.hypot(xNorm - gw.xNorm, yNorm - gw.yNorm);
    if (d < bestDist) {
      bestDist = d;
      best = gw;
    }
  }
  return best;
}

function formatMacHex(index: number): string {
  return `a4c138${(0x100000 + index).toString(16).padStart(6, "0")}`;
}

/**
 * Builds a deterministic industrial LoRa topology for density presets `1 | 10 | 25 | 50 | 100`.
 */
export function buildDeterministicTopology(
  nodeCount: VizNodeDensityPreset,
  mapVariant: VizPreviewMapVariant = "light-map"
): VizDeterministicTopology {
  const map = createPreviewMapMeta(mapVariant, true);
  const zones = createPreviewZones(map.mapId);
  const zoneNameById = new Map(zones.map((z) => [z.zone_id, z.name]));

  const gwBlueprints = getGatewayBlueprints(nodeCount);
  const rng = mulberry32(0x54200000 + nodeCount * 7919);

  const coords = generateSpacedCoordinates(nodeCount, gwBlueprints, rng);
  const rawStatuses = buildStatusSchedule(nodeCount);

  // Deterministically shuffle non-single statuses using Fisher-Yates + mulberry32
  const statuses = [...rawStatuses];
  if (statuses.length > 1) {
    for (let i = statuses.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = statuses[i];
      statuses[i] = statuses[j];
      statuses[j] = tmp;
    }
    // Guarantee index 0 & 1 are ONLINE when nodeCount >= 10 so index 1 can carry 0.0 dB SNR cleanly
    if (statuses[0] !== "ONLINE") {
      const swapIdx = statuses.indexOf("ONLINE");
      if (swapIdx >= 0) {
        statuses[swapIdx] = statuses[0];
        statuses[0] = "ONLINE";
      }
    }
    if (statuses[1] !== "ONLINE") {
      const swapIdx = statuses.indexOf("ONLINE", 2);
      if (swapIdx >= 0) {
        statuses[swapIdx] = statuses[1];
        statuses[1] = "ONLINE";
      }
    }
  }

  const nextNodeIdByGw = new Map<string, number>();
  for (const gw of gwBlueprints) {
    nextNodeIdByGw.set(gw.gatewayId, 1);
  }

  const nodes: VizNodeModel[] = [];

  for (let i = 0; i < nodeCount; i += 1) {
    const { xNorm, yNorm } = coords[i];
    const gw = findNearestGateway(xNorm, yNorm, gwBlueprints);
    const localNodeId = nextNodeIdByGw.get(gw.gatewayId) ?? 1;
    nextNodeIdByGw.set(gw.gatewayId, localNodeId + 1);

    const status = statuses[i];
    const zoneId = resolveZoneIdInclusive({ x_norm: xNorm, y_norm: yNorm }, zones);
    const zoneName = zoneId ? zoneNameById.get(zoneId) ?? null : null;

    const normDist = Math.hypot(xNorm - gw.xNorm, yNorm - gw.yNorm);
    const distRatio = Math.min(1, normDist / 0.72);
    const rssiJitter = (rng() - 0.5) * 8;
    const rawRssi = Math.round(-68 - distRatio * 40 + rssiJitter);
    const clampedRssi = Math.max(-113, Math.min(-66, rawRssi));

    const snrJitter = (rng() - 0.5) * 3.0;
    const rawSnr = roundTo(10.5 - distRatio * 17.0 + snrJitter, 2);
    const clampedSnr = Math.max(-8.5, Math.min(11.2, rawSnr));

    const isWaiting = status === "WAITING";
    const isOffline = status === "OFFLINE";
    const isFail = status === "HANDSHAKE_FAIL";

    // Explicitly guarantee at least one ONLINE node carries exact 0.0 dB SNR when nodeCount >= 10
    const snrDb: number | null = isWaiting
      ? null
      : nodeCount >= 10 && i === 1
      ? 0
      : isFail
      ? roundTo(Math.min(-2.5, clampedSnr), 2)
      : clampedSnr;

    const rssiDbm: number | null = isWaiting
      ? null
      : isFail
      ? Math.min(-104, clampedRssi)
      : clampedRssi;

    const rfStale = !isWaiting && (isOffline || (i % 13 === 7));
    const ageSeconds = isWaiting ? null : isOffline ? 320 + i * 17 : 4 + (i % 45) * 3;
    const lastSeenAt =
      ageSeconds === null
        ? null
        : new Date(BASE_PREVIEW_EPOCH_MS - ageSeconds * 1000).toISOString();

    const roleLabel = NODE_ROLE_LABELS[i % NODE_ROLE_LABELS.length];

    nodes.push({
      nodeKey: `${gw.gatewayId}:${localNodeId}`,
      gatewayId: gw.gatewayId,
      nodeId: localNodeId,
      nodeCode: formatNodeCode(localNodeId),
      name: `${roleLabel} ${formatNodeCode(localNodeId)}`,
      deviceMac: formatMacHex(i + 1),
      mapId: map.mapId,
      xNorm,
      yNorm,
      zoneId,
      zoneName,
      status,
      rssiDbm,
      snrDb,
      rfStale,
      rfSource: isWaiting ? null : i % 4 === 0 ? "UP_HEARTBEAT_ACK" : "UP_EVENT",
      batteryMv: isWaiting ? null : 3180 + Math.round((1 - distRatio * 0.4) * 320),
      lastSeenAt,
      revision: 1,
    });
  }

  const baseIso = new Date(BASE_PREVIEW_EPOCH_MS).toISOString();
  const gateways: VizGatewayModel[] = gwBlueprints.map((gw) => ({
    gatewayId: gw.gatewayId,
    name: gw.name,
    mapId: map.mapId,
    xNorm: gw.xNorm,
    yNorm: gw.yNorm,
    online: true,
    operating: gw.mode === "ACTIVE",
    mode: gw.mode,
    channelId: gw.channelId,
    frequencyHz: gw.frequencyHz,
    nodeCount: (nextNodeIdByGw.get(gw.gatewayId) ?? 1) - 1,
    lastSeenAt: baseIso,
    channelRssiDbm: gw.channelRssiDbm,
    channelRfStale: false,
    revision: 1,
  }));

  const links = buildVizLinks(map, gateways, nodes);

  return {
    map,
    zones,
    gateways,
    nodes,
    links,
  };
}

// ==========================================
// 4. Deterministic Packet Event Generators
// ==========================================

const SEVERITY_CYCLE: readonly AlertSeverity[] = [
  "P2_MEDIUM",
  "P1_HIGH",
  "P0_EMERGENCY",
  "P1_HIGH",
  "P3_NORMAL",
];

/**
 * Generates a single deterministic `VizPacketEvent`.
 * Leaves `observedAtIso: null` by default so live browser engines never reject
 * synthetic fixtures as wall-clock stale (`maxStaleAgeMs = 60s`).
 */
export function createSinglePacketEvent(
  node: VizNodeModel,
  seq: number,
  severity?: AlertSeverity,
  direction: VizPacketDirection = "uplink"
): VizPacketEvent {
  const safeSeq = Math.max(1, Math.trunc(seq));
  const resolvedSeverity =
    severity ?? SEVERITY_CYCLE[(safeSeq - 1) % SEVERITY_CYCLE.length];

  return {
    eventId: `viz-evt-${node.gatewayId}-${node.nodeId}-${safeSeq}`,
    alertId: `viz-alert-${node.gatewayId}-${node.nodeId}-${safeSeq}`,
    eventRef: safeSeq,
    gatewayId: node.gatewayId,
    nodeId: node.nodeId,
    direction,
    severity: resolvedSeverity,
    observedAtIso: null,
    rssiDbm: node.rssiDbm,
    snrDb: node.snrDb,
    eventCode: 100 + (safeSeq % 4),
    eventValue: roundTo(24 + ((safeSeq * 7) % 50) * 0.5, 1),
  };
}

function selectActiveEligibleNodes(nodes: readonly VizNodeModel[]): VizNodeModel[] {
  const online = nodes.filter((n) => n.status === "ONLINE");
  if (online.length > 0) return online;
  const nonWaiting = nodes.filter((n) => n.status !== "WAITING");
  if (nonWaiting.length > 0) return nonWaiting;
  return [...nodes];
}

/**
 * Generates a concurrent batch of `count` packet events spread across distinct
 * online/active nodes and gateways for side-by-side Concept A/B/C comparison.
 */
export function createConcurrentPacketBatch(
  nodes: readonly VizNodeModel[],
  count: number,
  baseSeq: number
): VizPacketEvent[] {
  if (nodes.length === 0 || count <= 0) return [];
  const eligible = selectActiveEligibleNodes(nodes);
  const events: VizPacketEvent[] = [];

  // Interleave across gateways so multi-gateway hubs receive balanced concurrent traffic
  const byGw = new Map<string, VizNodeModel[]>();
  for (const n of eligible) {
    const bucket = byGw.get(n.gatewayId) ?? [];
    bucket.push(n);
    byGw.set(n.gatewayId, bucket);
  }
  const gwQueues = Array.from(byGw.values());
  const ordered: VizNodeModel[] = [];
  let round = 0;
  while (ordered.length < eligible.length) {
    let pushed = false;
    for (const q of gwQueues) {
      if (round < q.length) {
        ordered.push(q[round]);
        pushed = true;
      }
    }
    if (!pushed) break;
    round += 1;
  }

  const safeCount = Math.trunc(count);
  for (let i = 0; i < safeCount; i += 1) {
    const target = ordered[i % ordered.length];
    const seq = baseSeq + i;
    events.push(createSinglePacketEvent(target, seq));
  }
  return events;
}

/**
 * Generates a deterministic burst sequence (e.g. `burstSize = 30`) to exercise
 * the `MAX_ACTIVE_ANIMATIONS = 24` visual cap alongside 100% lossless telemetry.
 */
export function createPacketBurstSequence(
  nodes: readonly VizNodeModel[],
  burstSize: number,
  baseSeq: number
): VizPacketEvent[] {
  if (nodes.length === 0 || burstSize <= 0) return [];
  const eligible = selectActiveEligibleNodes(nodes);
  const safeSize = Math.trunc(burstSize);
  const events: VizPacketEvent[] = [];

  for (let i = 0; i < safeSize; i += 1) {
    const target = eligible[(i * 3) % eligible.length];
    const seq = baseSeq + i;
    const severity: AlertSeverity =
      i % 7 === 0 ? "P0_EMERGENCY" : i % 3 === 0 ? "P1_HIGH" : "P2_MEDIUM";
    events.push(createSinglePacketEvent(target, seq, severity, "uplink"));
  }
  return events;
}

/**
 * Generates a deterministic Auto-Demo tick event so Concepts A, B, and C
 * receive the exact same packet sequence on identical tick indices.
 */
export function createDemoTickEvent(
  nodes: readonly VizNodeModel[],
  tickIndex: number
): VizPacketEvent | null {
  if (nodes.length === 0 || tickIndex < 0) return null;
  const eligible = selectActiveEligibleNodes(nodes);
  if (eligible.length === 0) return null;

  // Deterministic pseudo-random stride keeps demo flow natural while 100% reproducible
  const idx = (tickIndex * 7 + Math.floor(tickIndex / eligible.length)) % eligible.length;
  const target = eligible[idx];
  const seq = 10_000 + tickIndex;
  const severity: AlertSeverity =
    tickIndex % 9 === 0
      ? "P0_EMERGENCY"
      : tickIndex % 4 === 0
      ? "P1_HIGH"
      : tickIndex % 5 === 0
      ? "P3_NORMAL"
      : "P2_MEDIUM";

  return createSinglePacketEvent(target, seq, severity, "uplink");
}
