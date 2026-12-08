"use client";

import React from "react";
import type {
  GatewayPlacement,
  NodePlacement,
  SpatialMap,
} from "@/types/spatial";
import {
  computeNodeGatewayDistance2dM,
  formatDistanceMeters,
} from "@/lib/spatial/calibration";

export interface NetworkLinksLayerProps {
  map: SpatialMap;
  gatewayPlacements: readonly GatewayPlacement[];
  nodePlacements: readonly NodePlacement[];
  visible: boolean;
  viewportScale: number;
  hoveredNodeKey?: string | null;
  selectedGatewayFilter?: string;
  selectedZoneFilter?: string;
}

/**
 * Layer 04 (z-40): Same-Map Placed Node <-> Gateway Network Links with 4-Gate 2D Distance Badges.
 * Cross-map or unplaced devices never draw misleading 2D links (DEC-R0-02, REQ-CAL-02).
 */
export const NetworkLinksLayer: React.FC<NetworkLinksLayerProps> = ({
  map,
  gatewayPlacements,
  nodePlacements,
  visible,
  viewportScale,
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

  const invScale = Math.max(0.25, 1 / Math.max(viewportScale, 0.5));
  const strokeUnit = Math.max(1.2, (map.image_width_px / 700) * 1.5 * invScale);
  const fontSize = Math.max(10, (map.image_width_px / 700) * 11 * invScale);
  const pillPadX = fontSize * 0.55;
  const pillHeight = fontSize * 1.6;

  return (
    <svg
      data-testid="layer-04-network-links"
      viewBox={`0 0 ${map.image_width_px} ${map.image_height_px}`}
      preserveAspectRatio="none"
      className="w-full h-full pointer-events-none select-none overflow-visible"
    >
      {nodePlacements.map((np) => {
        if (np.map_id !== map.map_id || np.x_norm === null || np.y_norm === null) {
          return null;
        }
        if (selectedGatewayFilter !== "ALL" && np.gateway_id !== selectedGatewayFilter) {
          return null;
        }
        if (selectedZoneFilter === "__UNZONED__" && np.zone_id !== null) {
          return null;
        }
        if (
          selectedZoneFilter !== "ALL" &&
          selectedZoneFilter !== "__UNZONED__" &&
          np.zone_id !== selectedZoneFilter
        ) {
          return null;
        }

        const gw = gwById.get(np.gateway_id);
        if (!gw || gw.x_norm === null || gw.y_norm === null) {
          return null;
        }

        const x1 = gw.x_norm * map.image_width_px;
        const y1 = gw.y_norm * map.image_height_px;
        const x2 = np.x_norm * map.image_width_px;
        const y2 = np.y_norm * map.image_height_px;
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;

        const distM = computeNodeGatewayDistance2dM(map, np, gw);
        const label = formatDistanceMeters(distM, 1);
        const nodeKey = `${np.gateway_id}:${np.node_id}`;
        const isHighlighted = hoveredNodeKey === nodeKey;
        const pillWidth = Math.max(fontSize * 2.4, label.length * fontSize * 0.62 + pillPadX * 2);

        return (
          <g
            key={nodeKey}
            data-testid={`network-link-${np.gateway_id}-${np.node_id}`}
          >
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={isHighlighted ? "var(--color-interactive)" : "var(--color-state-connected)"}
              strokeOpacity={isHighlighted ? 0.95 : 0.48}
              strokeWidth={isHighlighted ? strokeUnit * 1.6 : strokeUnit}
              strokeDasharray={`${strokeUnit * 3.5} ${strokeUnit * 2.2}`}
            />
            <g transform={`translate(${midX}, ${midY})`}>
              <rect
                x={-pillWidth / 2}
                y={-pillHeight / 2}
                width={pillWidth}
                height={pillHeight}
                rx={fontSize * 0.35}
                fill="var(--color-surface)"
                fillOpacity={0.94}
                stroke={isHighlighted ? "var(--color-interactive)" : "var(--color-border)"}
                strokeWidth={Math.max(0.8, strokeUnit * 0.65)}
              />
              <text
                x={0}
                y={fontSize * 0.34}
                textAnchor="middle"
                fill="var(--color-text-primary)"
                fontSize={fontSize}
                fontFamily="Inter, Arial, sans-serif"
                fontWeight={isHighlighted ? 600 : 500}
                data-testid={`link-distance-${np.gateway_id}-${np.node_id}`}
              >
                {label}
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
};
