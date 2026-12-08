"use client";

import React, { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import type { AlertSeverity } from "@/types/api";
import type {
  GatewayPlacement,
  NodePlacement,
  NormalizedPoint,
  RealtimeWaveItem,
  SpatialMap,
  ViewportFrame,
} from "@/types/spatial";
import {
  computeCssToViewBoxScale,
  trimLineEndpoints,
} from "@/lib/spatial/viz/geometry";

gsap.registerPlugin(useGSAP);

export interface SignalAlertLayerProps {
  map: SpatialMap;
  visible: boolean;
  viewportScale: number;
  frame?: ViewportFrame;
  gatewayPlacements: readonly GatewayPlacement[];
  nodePlacements: readonly NodePlacement[];
  activeWaves: readonly RealtimeWaveItem[];
  dragPreview?: { key: string; point: NormalizedPoint } | null;
}

const NODE_TRIM_CSS_PX = 11;
const GATEWAY_TRIM_CSS_PX = 16;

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

function buildPointyHexPoints(cx: number, cy: number, radius: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const rad = ((i * 60 - 30) * Math.PI) / 180;
    pts.push(
      `${(cx + radius * Math.cos(rad)).toFixed(2)},${(cy + radius * Math.sin(rad)).toFixed(2)}`
    );
  }
  return pts.join(" ");
}

/**
 * Layer 06 (z-60): Concept C GSAP Bounded Realtime Signal & Alert Layer (MAX_ACTIVE_ANIMATIONS = 24).
 * - Strict Owner rule: ZERO circular particles, ZERO arrows/chevrons, ZERO symbols along the link.
 * - 4-phase GSAP timeline per wave:
 *   1) Concentric circular source ripple at Node (0..450ms)
 *   2) Pure straight-line strokeDashoffset energy beam Node -> Gateway (120..920ms)
 *   3) Crisp pointy-top hexagonal RX pulse at Gateway (920..1400ms)
 *   4) Calm line fade-out (1400..1700ms)
 * - Respects `prefers-reduced-motion: reduce` with 0 GSAP tweens + static pure straight line
 *   + `data-testid="reduced-motion-static-ring"` at Node + static hexagonal ring at Gateway.
 * - Returns `null` when `!visible || activeWaves.length === 0` (exact E2E-18/E2E-19 contract).
 */
export const SignalAlertLayer: React.FC<SignalAlertLayerProps> = ({
  map,
  visible,
  viewportScale,
  frame,
  gatewayPlacements,
  nodePlacements,
  activeWaves,
  dragPreview = null,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const timelinesByWaveIdRef = useRef<Map<string, gsap.core.Timeline>>(
    new Map()
  );
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  const { contextSafe } = useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: reduce)", () => {
        setReducedMotion(true);
        return () => {
          setReducedMotion(false);
        };
      });
      const timelinesMap = timelinesByWaveIdRef.current;
      return () => {
        for (const tl of timelinesMap.values()) {
          tl.kill();
        }
        timelinesMap.clear();
        mm.revert();
      };
    },
    { scope: svgRef }
  );

  const w = map.image_width_px;
  const h = map.image_height_px;
  const baseWidthPx = frame?.baseWidth && frame.baseWidth > 0 ? frame.baseWidth : 720;
  const vbPerCss =
    w > 0 ? computeCssToViewBoxScale(w, baseWidthPx, viewportScale) : 1;

  // Synchronize GSAP timelines strictly on discrete wave arrivals / removals (zero 60Hz React state)
  useEffect(() => {
    const timelines = timelinesByWaveIdRef.current;

    if (!visible || reducedMotion || activeWaves.length === 0 || !svgRef.current) {
      for (const tl of timelines.values()) {
        tl.kill();
      }
      timelines.clear();
      return;
    }

    const activeIds = new Set(activeWaves.map((wave) => wave.id));
    for (const [waveId, tl] of timelines.entries()) {
      if (!activeIds.has(waveId)) {
        tl.kill();
        timelines.delete(waveId);
      }
    }

    const startWaveTimeline = contextSafe((waveId: string) => {
      const svgEl = svgRef.current;
      if (!svgEl || timelines.has(waveId)) return;
      const group = svgEl.querySelector<SVGGElement>(
        `g[data-wave-id="${CSS.escape(waveId)}"]`
      );
      if (!group) return;

      const srcOuter = group.querySelector<SVGCircleElement>('[data-part="src-outer"]');
      const srcInner = group.querySelector<SVGCircleElement>('[data-part="src-inner"]');
      const activeLine = group.querySelector<SVGPathElement>('[data-part="active-line"]');
      const beamPath = group.querySelector<SVGPathElement>('[data-part="beam-line"]');
      const destHex = group.querySelector<SVGPolygonElement>('[data-part="dest-hex"]');

      const pathLen = Number(beamPath?.getAttribute("data-path-len") || "120");
      const beamLen = Math.max(24 * vbPerCss, pathLen * 0.28);

      const tl = gsap.timeline();

      // Phase 1 (0..0.45s): Concentric circular ripple at Node perimeter
      if (srcOuter) {
        tl.fromTo(
          srcOuter,
          { attr: { r: 10 * vbPerCss }, opacity: 0.9 },
          {
            attr: { r: 24 * vbPerCss },
            opacity: 0,
            duration: 0.45,
            ease: "power2.out",
          },
          0
        );
      }
      if (srcInner) {
        tl.fromTo(
          srcInner,
          { attr: { r: 6 * vbPerCss }, opacity: 0.72 },
          {
            attr: { r: 17 * vbPerCss },
            opacity: 0,
            duration: 0.38,
            ease: "power2.out",
          },
          0.05
        );
      }

      // Phase 2 (0.12..0.92s): Pure straight-line highlight + strokeDashoffset energy beam
      if (activeLine) {
        tl.fromTo(
          activeLine,
          { opacity: 0.14 },
          { opacity: 0.62, duration: 0.14, ease: "power1.out" },
          0
        );
        tl.to(
          activeLine,
          { opacity: 0, duration: 0.3, ease: "power1.out" },
          1.4
        );
      }

      if (beamPath) {
        beamPath.setAttribute(
          "stroke-dasharray",
          `${beamLen.toFixed(2)} ${(pathLen + beamLen).toFixed(2)}`
        );
        tl.fromTo(
          beamPath,
          { attr: { "stroke-dashoffset": beamLen }, opacity: 0.96 },
          {
            attr: { "stroke-dashoffset": -pathLen },
            opacity: 0.18,
            duration: 0.8,
            ease: "sine.inOut",
          },
          0.12
        );
        tl.to(beamPath, { opacity: 0, duration: 0.16, ease: "power1.out" }, 0.92);
      }

      // Phase 3 (0.92..1.40s): Pointy-top hexagonal RX arrival pulse at Gateway
      if (destHex) {
        tl.fromTo(
          destHex,
          { scale: 1.0, opacity: 0.92, transformOrigin: "50% 50%" },
          {
            scale: 1.38,
            opacity: 0,
            duration: 0.48,
            ease: "power2.out",
            transformOrigin: "50% 50%",
          },
          0.92
        );
      }

      timelines.set(waveId, tl);
    });

    for (const wave of activeWaves) {
      if (!timelines.has(wave.id)) {
        startWaveTimeline(wave.id);
      }
    }
  }, [activeWaves, contextSafe, reducedMotion, vbPerCss, visible]);

  if (!visible || activeWaves.length === 0 || w < 1 || h < 1) {
    return null;
  }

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
      ref={svgRef}
      data-testid="layer-06-signal-alert"
      data-reduced-motion={reducedMotion ? "true" : "false"}
      data-active-wave-count={activeWaves.length}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="w-full h-full pointer-events-none select-none overflow-visible"
    >
      {activeWaves.map((wave) => {
        const nodeKey = `${wave.gatewayId}:${wave.nodeId}`;
        const np = nodeByKey.get(nodeKey);
        if (!np || np.x_norm === null || np.y_norm === null) {
          return null;
        }
        const nodePos =
          dragPreview && dragPreview.key === `node:${nodeKey}`
            ? dragPreview.point
            : { x_norm: np.x_norm, y_norm: np.y_norm };

        const nx = nodePos.x_norm * w;
        const ny = nodePos.y_norm * h;
        const color = getSeverityStroke(wave.severity);

        const gw = gwById.get(wave.gatewayId);
        const gwPos =
          gw && gw.x_norm !== null && gw.y_norm !== null
            ? dragPreview && dragPreview.key === `gw:${wave.gatewayId}`
              ? dragPreview.point
              : { x_norm: gw.x_norm, y_norm: gw.y_norm }
            : null;
        const gx = gwPos ? gwPos.x_norm * w : null;
        const gy = gwPos ? gwPos.y_norm * h : null;

        const trimmed =
          gx !== null && gy !== null
            ? trimLineEndpoints(
                nx,
                ny,
                gx,
                gy,
                NODE_TRIM_CSS_PX * vbPerCss,
                GATEWAY_TRIM_CSS_PX * vbPerCss
              )
            : null;
        const pathD =
          trimmed && !trimmed.isCollapsed
            ? `M ${trimmed.x1.toFixed(2)} ${trimmed.y1.toFixed(2)} L ${trimmed.x2.toFixed(2)} ${trimmed.y2.toFixed(2)}`
            : null;
        const pathLen = trimmed ? Math.max(1, trimmed.trimmedLength) : 1;

        return (
          <g
            key={wave.id}
            data-wave-id={wave.id}
            data-testid={`signal-wave-${wave.gatewayId}-${wave.nodeId}`}
            data-severity={wave.severity}
          >
            {reducedMotion ? (
              <>
                {/* Static pure straight highlighted line (0 dashes, 0 arrows/dots) */}
                {trimmed && !trimmed.isCollapsed && (
                  <line
                    x1={trimmed.x1}
                    y1={trimmed.y1}
                    x2={trimmed.x2}
                    y2={trimmed.y2}
                    stroke={color}
                    strokeOpacity={0.9}
                    strokeWidth={2.4 * vbPerCss}
                    strokeLinecap="butt"
                  />
                )}
                {/* Static high-contrast Node ring (E2E-18/E2E-24 contract) */}
                <circle
                  cx={nx}
                  cy={ny}
                  r={15 * vbPerCss}
                  fill={color}
                  fillOpacity={0.14}
                  stroke={color}
                  strokeWidth={2.0 * vbPerCss}
                  data-testid="reduced-motion-static-ring"
                />
                {/* Static hexagonal Gateway RX perimeter ring */}
                {gx !== null && gy !== null && (
                  <polygon
                    points={buildPointyHexPoints(gx, gy, 19 * vbPerCss)}
                    fill="none"
                    stroke={color}
                    strokeOpacity={0.85}
                    strokeWidth={2.0 * vbPerCss}
                    strokeLinejoin="miter"
                  />
                )}
              </>
            ) : (
              <>
                {/* Phase 2: Pure straight line highlight + directional strokeDashoffset energy beam */}
                {pathD && (
                  <>
                    <path
                      data-part="active-line"
                      d={pathD}
                      fill="none"
                      stroke={color}
                      strokeWidth={1.8 * vbPerCss}
                      strokeLinecap="butt"
                      style={{ opacity: 0 }}
                    />
                    <path
                      data-part="beam-line"
                      data-path-len={pathLen.toFixed(2)}
                      d={pathD}
                      fill="none"
                      stroke={color}
                      strokeWidth={3.0 * vbPerCss}
                      strokeLinecap="round"
                      style={{ opacity: 0 }}
                    />
                  </>
                )}

                {/* Phase 1: Concentric circular Node source ripple */}
                <circle
                  data-part="src-outer"
                  cx={nx}
                  cy={ny}
                  r={10 * vbPerCss}
                  fill="none"
                  stroke={color}
                  strokeWidth={1.7 * vbPerCss}
                  style={{ opacity: 0 }}
                />
                <circle
                  data-part="src-inner"
                  cx={nx}
                  cy={ny}
                  r={6 * vbPerCss}
                  fill="none"
                  stroke={color}
                  strokeWidth={1.2 * vbPerCss}
                  style={{ opacity: 0 }}
                />

                {/* Phase 3: Crisp pointy-top hexagonal Gateway RX arrival pulse */}
                {gx !== null && gy !== null && (
                  <polygon
                    data-part="dest-hex"
                    points={buildPointyHexPoints(gx, gy, 17 * vbPerCss)}
                    fill="none"
                    stroke={color}
                    strokeWidth={1.9 * vbPerCss}
                    strokeLinejoin="miter"
                    style={{ opacity: 0 }}
                  />
                )}
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
};
