"use client";

import React from "react";
import type { NodeStatus, NodeSummary } from "@/types/api";
import type {
  GatewayPlacement,
  NodePlacement,
  NormalizedPoint,
  SpatialMap,
  ViewportFrame,
} from "@/types/spatial";
import {
  computeNodeGatewayDistance2dM,
  formatDistanceMeters,
} from "@/lib/spatial/calibration";
import {
  computeCssToViewBoxScale,
  resolveVizLodTier,
  selectVisibleDistanceLinkKeys,
  trimLineEndpoints,
  type DistanceLabelCandidate,
} from "@/lib/spatial/viz/geometry";
import { normalizeNodeStatus } from "@/components/nodes/nodeStatus";

export interface NetworkLinksLayerProps {
  map: SpatialMap;
  gatewayPlacements: readonly GatewayPlacement[];
  nodePlacements: readonly NodePlacement[];
  visible: boolean;
  viewportScale: number;
  frame?: ViewportFrame;
  nodesByKey?: ReadonlyMap<
    string,
    Pick<NodeSummary, "status" | "last_rssi_dbm"> & { rf_stale?: boolean | null }
  >;
  showRfOverlay?: boolean;
  activeLinkKeys?: ReadonlySet<string>;
  dragPreview?: { key: string; point: NormalizedPoint } | null;
  hoveredNodeKey?: string | null;
  selectedGatewayFilter?: string;
  selectedZoneFilter?: string;
}

const NODE_TRIM_CSS_PX = 11;
const GATEWAY_TRIM_CSS_PX = 16;
const DISTANCE_PILL_PERP_OFFSET_CSS_PX = 11;

function resolveRssiLineStroke(
  rssiDbm: number | null | undefined,
  rfStale: boolean
): string {
  if (rfStale || typeof rssiDbm !== "number" || !Number.isFinite(rssiDbm)) {
    return "var(--color-state-offline)";
  }
  if (rssiDbm >= -85) {
    return "var(--color-state-active)";
  }
  if (rssiDbm >= -105) {
    return "var(--color-state-warning)";
  }
  return "var(--color-state-critical)";
}

/**
 * Layer 04 (z-40): Concept C Pure Straight Node <-> Gateway Links with 4-Gate 2D Distance Callouts.
 * - Strict Owner rule: ONLY pure straight `<line>` strokes trimmed cleanly to Node (11px) & Gateway (16px)
 *   perimeters — ZERO range-gate tick marks, ZERO arrows, ZERO chevrons, ZERO dots/particles along the line.
 * - Preserves `data-testid="network-link-${gw}-${node}"` and `data-testid="link-distance-${gw}-${node}"`.
 */
export const NetworkLinksLayer: React.FC<NetworkLinksLayerProps> = ({
  map,
  gatewayPlacements,
  nodePlacements,
  visible,
  viewportScale,
  frame,
  nodesByKey,
  showRfOverlay = false,
  activeLinkKeys,
  dragPreview = null,
  hoveredNodeKey = null,
  selectedGatewayFilter = "ALL",
  selectedZoneFilter = "ALL",
}) => {
  if (!visible || map.image_width_px < 1 || map.image_height_px < 1) {
    return null;
  }

  const gwById = new Map<string, GatewayPlacement>();
  for (const gw of gatewayPlacements) {
    if (gw.map_id === map.map_id && gw.x_norm !== null && gw.y_norm !== null) {
      gwById.set(gw.gateway_id, gw);
    }
  }

  const baseWidthPx = frame?.baseWidth && frame.baseWidth > 0 ? frame.baseWidth : 720;
  const vbPerCss = computeCssToViewBoxScale(
    map.image_width_px,
    baseWidthPx,
    viewportScale
  );

  interface PreparedLink {
    nodeKey: string;
    gatewayId: string;
    nodeId: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    isCollapsed: boolean;
    pillX: number;
    pillY: number;
    chordLengthCssPx: number;
    label: string;
    hasCalibratedDistance: boolean;
    isHighlighted: boolean;
    isActive: boolean;
    isOfflineLike: boolean;
    strokeColor: string;
  }

  const prepared: PreparedLink[] = [];

  for (const np of nodePlacements) {
    if (np.map_id !== map.map_id || np.x_norm === null || np.y_norm === null) {
      continue;
    }
    if (selectedGatewayFilter !== "ALL" && np.gateway_id !== selectedGatewayFilter) {
      continue;
    }
    if (selectedZoneFilter === "__UNZONED__" && np.zone_id !== null) {
      continue;
    }
    if (
      selectedZoneFilter !== "ALL" &&
      selectedZoneFilter !== "__UNZONED__" &&
      np.zone_id !== selectedZoneFilter
    ) {
      continue;
    }

    const gw = gwById.get(np.gateway_id);
    if (!gw || gw.x_norm === null || gw.y_norm === null) {
      continue;
    }

    const nodeKey = `${np.gateway_id}:${np.node_id}`;
    const nodePos =
      dragPreview && dragPreview.key === `node:${nodeKey}`
        ? dragPreview.point
        : { x_norm: np.x_norm, y_norm: np.y_norm };
    const gwPos =
      dragPreview && dragPreview.key === `gw:${np.gateway_id}`
        ? dragPreview.point
        : { x_norm: gw.x_norm, y_norm: gw.y_norm };

    const rawNodeX = nodePos.x_norm * map.image_width_px;
    const rawNodeY = nodePos.y_norm * map.image_height_px;
    const rawGwX = gwPos.x_norm * map.image_width_px;
    const rawGwY = gwPos.y_norm * map.image_height_px;

    const trimmed = trimLineEndpoints(
      rawNodeX,
      rawNodeY,
      rawGwX,
      rawGwY,
      NODE_TRIM_CSS_PX * vbPerCss,
      GATEWAY_TRIM_CSS_PX * vbPerCss
    );

    const midX = (trimmed.x1 + trimmed.x2) / 2;
    const midY = (trimmed.y1 + trimmed.y2) / 2;
    const perpOffsetVb = DISTANCE_PILL_PERP_OFFSET_CSS_PX * vbPerCss;
    // Offset perpendicular to the link so the callout box never sits on top of the straight stroke
    const pillX = midX - trimmed.unitY * perpOffsetVb;
    const pillY = midY + trimmed.unitX * perpOffsetVb;

    const effectiveNodePlacement: NodePlacement =
      dragPreview && dragPreview.key === `node:${nodeKey}`
        ? { ...np, x_norm: nodePos.x_norm, y_norm: nodePos.y_norm }
        : np;
    const effectiveGwPlacement: GatewayPlacement =
      dragPreview && dragPreview.key === `gw:${np.gateway_id}`
        ? { ...gw, x_norm: gwPos.x_norm, y_norm: gwPos.y_norm }
        : gw;

    const distM = computeNodeGatewayDistance2dM(
      map,
      effectiveNodePlacement,
      effectiveGwPlacement
    );
    const label = formatDistanceMeters(distM, 1);

    const info = nodesByKey?.get(nodeKey);
    const status: NodeStatus = info ? normalizeNodeStatus(info.status) : "ONLINE";
    const isOfflineLike =
      status === "OFFLINE" || status === "UNSYNCED" || status === "UNKNOWN";
    const isHighlighted = hoveredNodeKey === nodeKey;
    const isActive = activeLinkKeys?.has(nodeKey) ?? false;

    const strokeColor = isHighlighted
      ? "var(--color-interactive)"
      : showRfOverlay || isActive
        ? resolveRssiLineStroke(info?.last_rssi_dbm, Boolean(info?.rf_stale))
        : "var(--color-state-offline)";

    prepared.push({
      nodeKey,
      gatewayId: np.gateway_id,
      nodeId: np.node_id,
      x1: trimmed.x1,
      y1: trimmed.y1,
      x2: trimmed.x2,
      y2: trimmed.y2,
      isCollapsed: trimmed.isCollapsed,
      pillX,
      pillY,
      chordLengthCssPx: trimmed.chordLength / Math.max(vbPerCss, 1e-6),
      label,
      hasCalibratedDistance: distM !== null,
      isHighlighted,
      isActive,
      isOfflineLike,
      strokeColor,
    });
  }

  // Apply smart collision suppression when dense (> 12 links); preserve all pills at <= 12 links
  let visiblePillKeys: ReadonlySet<string>;
  if (prepared.length <= 12) {
    visiblePillKeys = new Set(prepared.map((p) => p.nodeKey));
  } else {
    const lodTier = resolveVizLodTier(prepared.length, viewportScale);
    const candidates: DistanceLabelCandidate[] = prepared.map((p) => ({
      linkKey: p.nodeKey,
      label: p.label,
      hasCalibratedDistance: p.hasCalibratedDistance,
      anchorCssX: p.pillX / Math.max(vbPerCss, 1e-6),
      anchorCssY: p.pillY / Math.max(vbPerCss, 1e-6),
      chordLengthCssPx: p.chordLengthCssPx,
      isSelectedOrHovered: p.isHighlighted,
      isActiveAnimation: p.isActive,
    }));
    visiblePillKeys = selectVisibleDistanceLinkKeys(candidates, {
      mode: "smart",
      lodTier,
    });
  }

  const hasHoverFocus = Boolean(hoveredNodeKey);
  const fontSize = 10 * vbPerCss;
  const pillPadX = 4.5 * vbPerCss;
  const pillHeight = 16 * vbPerCss;
  const pillRadius = 2 * vbPerCss;

  return (
    <svg
      data-testid="layer-04-network-links"
      viewBox={`0 0 ${map.image_width_px} ${map.image_height_px}`}
      preserveAspectRatio="none"
      className="w-full h-full pointer-events-none select-none overflow-visible"
    >
      {prepared.map((item) => {
        const elevated = item.isHighlighted || item.isActive;
        const strokeWidthCss = elevated ? 2.1 : item.isOfflineLike ? 1.05 : 1.2;
        const strokeOpacity = elevated
          ? 0.94
          : hasHoverFocus
            ? 0.15
            : item.isOfflineLike
              ? 0.22
              : 0.34;
        const dashArray = item.isOfflineLike
          ? `${(2 * vbPerCss).toFixed(2)} ${(3 * vbPerCss).toFixed(2)}`
          : undefined;
        const showPill = visiblePillKeys.has(item.nodeKey);
        const pillWidth = Math.max(
          fontSize * 2.5,
          item.label.length * fontSize * 0.62 + pillPadX * 2
        );

        return (
          <g
            key={item.nodeKey}
            data-testid={`network-link-${item.gatewayId}-${item.nodeId}`}
          >
            {/* Surface contrast under-casing on highlighted/active pure straight line */}
            {!item.isCollapsed && elevated && (
              <line
                x1={item.x1}
                y1={item.y1}
                x2={item.x2}
                y2={item.y2}
                stroke="var(--color-surface)"
                strokeOpacity={0.86}
                strokeWidth={(strokeWidthCss + 2.0) * vbPerCss}
                strokeLinecap="butt"
              />
            )}

            {/* Pure straight line — ZERO ticks, ZERO arrows, ZERO dots */}
            {!item.isCollapsed && (
              <line
                x1={item.x1}
                y1={item.y1}
                x2={item.x2}
                y2={item.y2}
                stroke={item.strokeColor}
                strokeOpacity={strokeOpacity}
                strokeWidth={strokeWidthCss * vbPerCss}
                strokeDasharray={dashArray}
                strokeLinecap="butt"
              />
            )}

            {/* Offset squared 2px-radius monospace distance callout */}
            {showPill && (
              <g transform={`translate(${item.pillX}, ${item.pillY})`}>
                <rect
                  x={-pillWidth / 2}
                  y={-pillHeight / 2}
                  width={pillWidth}
                  height={pillHeight}
                  rx={pillRadius}
                  fill="var(--color-surface)"
                  fillOpacity={0.94}
                  stroke={
                    item.isHighlighted
                      ? "var(--color-interactive)"
                      : "var(--color-border)"
                  }
                  strokeWidth={Math.max(0.8 * vbPerCss, 0.9 * vbPerCss)}
                />
                <text
                  x={0}
                  y={fontSize * 0.35}
                  textAnchor="middle"
                  fill="var(--color-text-primary)"
                  fontSize={fontSize}
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                  fontWeight={item.isHighlighted ? 600 : 500}
                  data-testid={`link-distance-${item.gatewayId}-${item.nodeId}`}
                >
                  {item.label}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
};
