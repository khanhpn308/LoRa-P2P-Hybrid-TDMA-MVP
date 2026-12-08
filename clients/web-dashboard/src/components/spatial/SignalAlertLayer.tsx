"use client";

import React, { useEffect, useState } from "react";
import type { AlertSeverity } from "@/types/api";
import type {
  GatewayPlacement,
  NodePlacement,
  RealtimeWaveItem,
  SpatialMap,
} from "@/types/spatial";

export interface SignalAlertLayerProps {
  map: SpatialMap;
  visible: boolean;
  viewportScale: number;
  gatewayPlacements: readonly GatewayPlacement[];
  nodePlacements: readonly NodePlacement[];
  activeWaves: readonly RealtimeWaveItem[];
}

function getSeverityStroke(severity: AlertSeverity): string {
  switch (severity) {
    case "P0_EMERGENCY":
      return "var(--color-state-critical)";
    case "P1_HIGH":
      return "var(--color-state-warning)";
    default:
      return "var(--color-interactive)";
  }
}

/**
 * Layer 06 (z-60): Bounded Realtime Signal & Alert Visualization (MAX_ACTIVE_ANIMATIONS = 24).
 * - Renders expanding ripple at Node + packet pulse traveling Node -> Gateway (same-map placed).
 * - Respects prefers-reduced-motion: reduce with a static high-contrast ring (REQ-NFR-03).
 * - Strictly canvas-only animation; zero shadow/glow on application chrome.
 */
export const SignalAlertLayer: React.FC<SignalAlertLayerProps> = ({
  map,
  visible,
  viewportScale,
  gatewayPlacements,
  nodePlacements,
  activeWaves,
}) => {
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const handler = (ev: MediaQueryListEvent) => setReducedMotion(ev.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  if (!visible || activeWaves.length === 0 || map.image_width_px < 1 || map.image_height_px < 1) {
    return null;
  }

  const w = map.image_width_px;
  const h = map.image_height_px;
  const invScale = Math.max(0.25, 1 / Math.max(viewportScale, 0.5));
  const baseRadius = Math.max(12, (w / 700) * 18 * invScale);
  const strokeUnit = Math.max(1.5, (w / 700) * 2.2 * invScale);

  const gwById = new Map<string, GatewayPlacement>();
  for (const gw of gatewayPlacements) {
    if (gw.map_id === map.map_id && gw.x_norm !== null && gw.y_norm !== null) {
      gwById.set(gw.gateway_id, gw);
    }
  }

  const nodeByKey = new Map<string, NodePlacement>();
  for (const np of nodePlacements) {
    if (np.map_id === map.map_id && np.x_norm !== null && np.y_norm !== null) {
      nodeByKey.set(`${np.gateway_id}:${np.node_id}`, np);
    }
  }

  return (
    <svg
      data-testid="layer-06-signal-alert"
      data-reduced-motion={reducedMotion ? "true" : "false"}
      data-active-wave-count={activeWaves.length}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="w-full h-full pointer-events-none select-none overflow-visible"
    >
      {activeWaves.map((wave) => {
        const np = nodeByKey.get(`${wave.gatewayId}:${wave.nodeId}`);
        if (!np || np.x_norm === null || np.y_norm === null) {
          return null;
        }
        const nx = np.x_norm * w;
        const ny = np.y_norm * h;
        const color = getSeverityStroke(wave.severity);
        const gw = gwById.get(wave.gatewayId);

        return (
          <g
            key={wave.id}
            data-testid={`signal-wave-${wave.gatewayId}-${wave.nodeId}`}
            data-severity={wave.severity}
          >
            {/* Node -> Gateway signal transfer segment */}
            {gw && gw.x_norm !== null && gw.y_norm !== null && (
              <line
                x1={nx}
                y1={ny}
                x2={gw.x_norm * w}
                y2={gw.y_norm * h}
                stroke={color}
                strokeWidth={strokeUnit * 1.4}
                strokeDasharray={`${strokeUnit * 6} ${strokeUnit * 4}`}
                className={reducedMotion ? undefined : "spatial-canvas-pulse"}
              />
            )}

            {/* Node alert ripple or reduced-motion static highlight ring */}
            {reducedMotion ? (
              <circle
                cx={nx}
                cy={ny}
                r={baseRadius * 1.25}
                fill={color}
                fillOpacity={0.18}
                stroke={color}
                strokeWidth={strokeUnit * 1.6}
                data-testid="reduced-motion-static-ring"
              />
            ) : (
              <>
                <circle
                  cx={nx}
                  cy={ny}
                  r={baseRadius}
                  fill="none"
                  stroke={color}
                  strokeWidth={strokeUnit * 1.6}
                  className="spatial-canvas-ripple"
                />
                <circle
                  cx={nx}
                  cy={ny}
                  r={baseRadius * 0.65}
                  fill={color}
                  fillOpacity={0.22}
                  stroke={color}
                  strokeWidth={strokeUnit}
                  className="spatial-canvas-ripple"
                />
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
};
