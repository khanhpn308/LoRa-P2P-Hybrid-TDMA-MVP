"use client";

import React from "react";
import type { NodeSummary } from "@/types/api";
import type {
  NodePlacement,
  NormalizedPoint,
  ViewportFrame,
} from "@/types/spatial";

export interface RfQualityOverlayLayerProps {
  mapId: string;
  frame: ViewportFrame;
  visible: boolean;
  nodePlacements: readonly NodePlacement[];
  nodesByKey: ReadonlyMap<
    string,
    Pick<NodeSummary, "last_rssi_dbm" | "last_snr_db" | "rf_stale">
  >;
  hoveredNodeKey?: string | null;
  dragPreview?: { key: string; point: NormalizedPoint } | null;
  selectedGatewayFilter?: string;
  selectedZoneFilter?: string;
}

function isFiniteNum(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function getRfBorderClass(
  rssi: number | null | undefined,
  stale: boolean
): string {
  if (stale || !isFiniteNum(rssi)) {
    return "border-border text-text-secondary";
  }
  if (rssi >= -85) {
    return "border-state-active text-text-primary";
  }
  if (rssi >= -105) {
    return "border-state-warning text-text-primary";
  }
  return "border-state-critical text-text-primary";
}

/**
 * Layer 07 (z-70): Concept C Top-Slotted RF Quality Badges (RSSI dBm + 0.0 dB-safe SNR + STALE).
 * - Anchored ABOVE the Node reticle (`-30px`) so it never collides with the `N-001` tag below.
 * - Omits empty `— · —` badges when both RSSI & SNR are absent and not stale (unless hovered).
 */
export const RfQualityOverlayLayer: React.FC<RfQualityOverlayLayerProps> = ({
  mapId,
  frame,
  visible,
  nodePlacements,
  nodesByKey,
  hoveredNodeKey = null,
  dragPreview = null,
  selectedGatewayFilter = "ALL",
  selectedZoneFilter = "ALL",
}) => {
  if (!visible) {
    return null;
  }

  const counterScale = 1 / Math.max(frame.scale, 0.5);

  return (
    <div
      data-testid="layer-07-rf-overlay"
      className="w-full h-full relative pointer-events-none select-none"
    >
      {nodePlacements.map((np) => {
        if (np.map_id !== mapId || np.x_norm === null || np.y_norm === null) {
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

        const key = `${np.gateway_id}:${np.node_id}`;
        const info = nodesByKey.get(key);
        const rssi = info?.last_rssi_dbm ?? null;
        const snr = info?.last_snr_db ?? null;
        const stale = Boolean(info?.rf_stale);
        const hasAnyRf = isFiniteNum(rssi) || isFiniteNum(snr);

        // Omit empty "— · —" clutter when unmeasured and not stale (unless hovered)
        if (!hasAnyRf && !stale && hoveredNodeKey !== key) {
          return null;
        }

        const activePos =
          dragPreview && dragPreview.key === `node:${key}`
            ? dragPreview.point
            : { x_norm: np.x_norm, y_norm: np.y_norm };

        const rssiText = isFiniteNum(rssi) ? `${rssi} dBm` : "—";
        const snrText = isFiniteNum(snr) ? `${snr.toFixed(1)} dB` : "—";
        const borderClass = getRfBorderClass(rssi, stale);

        return (
          <div
            key={`rf-pill-${key}`}
            data-testid={`rf-overlay-pill-${np.gateway_id}-${np.node_id}`}
            style={{
              left: `${activePos.x_norm * 100}%`,
              top: `${activePos.y_norm * 100}%`,
              transform: `translate(-50%, -30px) scale(${counterScale})`,
            }}
            className={`absolute px-1.5 py-0.5 rounded-[2px] bg-surface border text-[10px] font-mono tabular-nums whitespace-nowrap leading-tight flex items-center gap-1 ${borderClass}`}
          >
            <span>{rssiText}</span>
            <span className="text-text-secondary">·</span>
            <span>{snrText}</span>
            {stale && (
              <span className="px-1 rounded-[2px] bg-amber-500/15 text-state-warning font-sans font-semibold text-[9px]">
                STALE
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
};
