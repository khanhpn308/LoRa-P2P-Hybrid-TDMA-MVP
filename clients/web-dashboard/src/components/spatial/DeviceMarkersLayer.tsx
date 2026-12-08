"use client";

import React, { useEffect, useRef, useState } from "react";
import type {
  GatewayItem,
  GatewayMode,
  NodeStatus,
  NodeSummary,
  UserRole,
} from "@/types/api";
import type {
  GatewayPlacement,
  NodePlacement,
  NormalizedPoint,
  SpatialToolMode,
  ViewportFrame,
} from "@/types/spatial";
import {
  beginPointerGesture,
  cancelPointerGesture,
  canDragDevice,
  createInitialGestureState,
  endPointerGesture,
  movePointerGesture,
  type GestureTarget,
  type PointerGestureState,
} from "@/lib/spatial/gestures";
import { inverseProjectClientPoint } from "@/lib/spatial/viewport";
import { formatNodeCode } from "@/lib/spatial/navigation";
import { buildCircularArcPathD } from "@/lib/spatial/viz/geometry";
import {
  getNodeStatusPresentation,
  normalizeNodeStatus,
} from "@/components/nodes/nodeStatus";

export interface MarkerDragPreview {
  key: string;
  point: NormalizedPoint;
}

export interface DeviceMarkersLayerProps {
  mapId: string;
  frame: ViewportFrame;
  toolMode: SpatialToolMode;
  role: UserRole | null | undefined;
  isDemoMode: boolean;
  visible: boolean;
  gatewayPlacements: readonly GatewayPlacement[];
  nodePlacements: readonly NodePlacement[];
  gatewaysById: ReadonlyMap<string, GatewayItem>;
  nodesByKey: ReadonlyMap<
    string,
    Pick<NodeSummary, "name" | "status" | "last_rssi_dbm" | "last_snr_db"> & {
      rf_stale?: boolean | null;
    }
  >;
  hoveredNodeKey?: string | null;
  activeRxNodeKeys?: ReadonlySet<string>;
  activeGatewayIds?: ReadonlySet<string>;
  selectedGatewayFilter?: string;
  selectedZoneFilter?: string;
  onHoverNode?: (nodeKey: string | null) => void;
  onDragPreviewChange?: (preview: MarkerDragPreview | null) => void;
  onNodeClick: (gatewayId: string, nodeId: number) => void;
  onGatewayClick: (gatewayId: string) => void;
  onCommitNodeDrag: (
    gatewayId: string,
    nodeId: number,
    nextPoint: NormalizedPoint,
    expectedRevision?: number
  ) => void;
  onCommitGatewayDrag: (
    gatewayId: string,
    nextPoint: NormalizedPoint,
    expectedRevision?: number
  ) => void;
}

const RSSI_SEGMENT_ANGLES = [-90, 30, 150] as const;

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

function buildCornerBracketsPath(offset: number, arm: number): string {
  const o = offset.toFixed(2);
  const inner = (offset - arm).toFixed(2);
  return [
    `M -${o} -${inner} L -${o} -${o} L -${inner} -${o}`,
    `M ${inner} -${o} L ${o} -${o} L ${o} -${inner}`,
    `M ${o} ${inner} L ${o} ${o} L ${inner} ${o}`,
    `M -${inner} ${o} L -${o} ${o} L -${o} ${inner}`,
  ].join(" ");
}

const GW_HEX_OUTER_CASING = buildPointyHexPoints(0, 0, 17.8);
const GW_HEX_ACTIVE_RIM = buildPointyHexPoints(0, 0, 18.6);
const GW_HEX_BODY = buildPointyHexPoints(0, 0, 16);
const GW_BRACKETS_PATH = buildCornerBracketsPath(20.5, 5.2);
const NODE_BRACKETS_PATH = buildCornerBracketsPath(14.0, 4.2);

function resolveGatewayPresentation(
  online: boolean,
  mode: GatewayMode | undefined
): {
  modeCode: "ACT" | "AUT" | "REC" | "FLT" | "OFF";
  frameStroke: string;
  pipFill: string;
  isDashed: boolean;
} {
  if (!online || mode === "OFFLINE") {
    return {
      modeCode: "OFF",
      frameStroke: "var(--color-state-offline)",
      pipFill: "var(--color-state-offline)",
      isDashed: true,
    };
  }
  if (mode === "FAULT") {
    return {
      modeCode: "FLT",
      frameStroke: "var(--color-state-critical)",
      pipFill: "var(--color-state-critical)",
      isDashed: false,
    };
  }
  if (mode === "RECOVERY" || mode === "BOOTSTRAP") {
    return {
      modeCode: "REC",
      frameStroke: "var(--color-state-connected)",
      pipFill: "var(--color-state-warning)",
      isDashed: false,
    };
  }
  if (mode === "AUTONOMOUS") {
    return {
      modeCode: "AUT",
      frameStroke: "var(--color-state-connected)",
      pipFill: "var(--color-state-active)",
      isDashed: false,
    };
  }
  return {
    modeCode: "ACT",
    frameStroke: "var(--color-state-connected)",
    pipFill: "var(--color-state-active)",
    isDashed: false,
  };
}

function resolveRssiSegments(
  rssiDbm: number | null | undefined,
  rfStale: boolean
): { litCount: 0 | 1 | 2 | 3; color: string } {
  if (rfStale || typeof rssiDbm !== "number" || !Number.isFinite(rssiDbm)) {
    return { litCount: 0, color: "var(--color-state-offline)" };
  }
  if (rssiDbm >= -85) {
    return { litCount: 3, color: "var(--color-state-active)" };
  }
  if (rssiDbm >= -105) {
    return { litCount: 2, color: "var(--color-state-warning)" };
  }
  return { litCount: 1, color: "var(--color-state-critical)" };
}

/**
 * Layer 05 (z-50): Interactive Concept C RF Radar Gateway & Node Markers.
 * - Gateways: 36x36px Pointy-Top Hexagon RF Concentrator Hub (44x44px hit target) + bottom plate [ ID · ● MODE ].
 * - Nodes: 22px (17px/15px at >35/>65 nodes) 3-Segment Circular RSSI Arc Reticle + orthogonal status core + 4-corner tactical brackets.
 * - Preserves 100% of gestures.ts <5.0px click vs >=5.0px RBAC CAS drag, Escape cancel, and hit-testing matrix.
 */
export const DeviceMarkersLayer: React.FC<DeviceMarkersLayerProps> = ({
  mapId,
  frame,
  toolMode,
  role,
  isDemoMode,
  visible,
  gatewayPlacements,
  nodePlacements,
  gatewaysById,
  nodesByKey,
  hoveredNodeKey = null,
  activeRxNodeKeys,
  activeGatewayIds,
  selectedGatewayFilter = "ALL",
  selectedZoneFilter = "ALL",
  onHoverNode,
  onDragPreviewChange,
  onNodeClick,
  onGatewayClick,
  onCommitNodeDrag,
  onCommitGatewayDrag,
}) => {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<PointerGestureState>(createInitialGestureState());
  const [dragPreview, setDragPreview] = useState<MarkerDragPreview | null>(null);

  const onDragPreviewChangeRef = useRef(onDragPreviewChange);
  onDragPreviewChangeRef.current = onDragPreviewChange;

  const updateDragPreview = (next: MarkerDragPreview | null) => {
    setDragPreview(next);
    onDragPreviewChangeRef.current?.(next);
  };

  // Escape key cancels any in-progress marker drag cleanly with 0 API calls
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && gestureRef.current.phase === "DRAGGING") {
        const { state } = cancelPointerGesture(gestureRef.current);
        gestureRef.current = state;
        setDragPreview(null);
        onDragPreviewChangeRef.current?.(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!visible) {
    return null;
  }

  const interactive =
    toolMode === "VIEW_NAVIGATE" ||
    toolMode === "EDIT_PLACEMENT" ||
    toolMode === "PRESENTATION";

  const counterScale = 1 / Math.max(frame.scale, 0.5);

  // Count visible placed nodes on this map for LOD optical sizing
  let visibleNodeCount = 0;
  for (const np of nodePlacements) {
    if (np.map_id !== mapId || np.x_norm === null || np.y_norm === null) continue;
    if (selectedGatewayFilter !== "ALL" && np.gateway_id !== selectedGatewayFilter) continue;
    if (selectedZoneFilter === "__UNZONED__" && np.zone_id !== null) continue;
    if (
      selectedZoneFilter !== "ALL" &&
      selectedZoneFilter !== "__UNZONED__" &&
      np.zone_id !== selectedZoneFilter
    ) {
      continue;
    }
    visibleNodeCount += 1;
  }

  const nodeReticlePx =
    visibleNodeCount > 65 ? 15 : visibleNodeCount > 35 ? 17 : 22;
  const showAmbientNodeTag = visibleNodeCount <= 35;

  const projectFromEvent = (clientX: number, clientY: number): NormalizedPoint | null => {
    const viewportEl = layerRef.current?.closest("[data-testid='spatial-viewport']");
    if (!viewportEl) return null;
    const rect = viewportEl.getBoundingClientRect();
    return inverseProjectClientPoint(frame, rect, clientX, clientY, { clamp: true });
  };

  const makeTargetKey = (t: GestureTarget): string =>
    t.kind === "gateway" ? `gw:${t.gatewayId}` : `node:${t.gatewayId}:${t.nodeId}`;

  const handleMarkerPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    target: GestureTarget
  ) => {
    if (!interactive || e.button !== 0) return;
    e.stopPropagation();
    const canDrag = canDragDevice(role, target.kind, toolMode, isDemoMode);
    e.currentTarget.setPointerCapture(e.pointerId);
    gestureRef.current = beginPointerGesture(
      e.pointerId,
      e.clientX,
      e.clientY,
      target,
      canDrag
    );
  };

  const handleMarkerPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const { state, action } = movePointerGesture(
      gestureRef.current,
      e.pointerId,
      e.clientX,
      e.clientY
    );
    gestureRef.current = state;

    if (action.type === "START_DRAG" || action.type === "UPDATE_DRAG") {
      e.preventDefault();
      e.stopPropagation();
      const pt = projectFromEvent(e.clientX, e.clientY);
      if (pt) {
        updateDragPreview({
          key: makeTargetKey(action.target),
          point: pt,
        });
      }
    }
  };

  const handleMarkerPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const { state, action } = endPointerGesture(
      gestureRef.current,
      e.pointerId,
      e.clientX,
      e.clientY
    );
    gestureRef.current = state;
    updateDragPreview(null);

    if (action.type === "NAVIGATE_DETAIL") {
      if (action.target.kind === "node" && action.target.nodeId !== undefined) {
        onNodeClick(action.target.gatewayId, action.target.nodeId);
      } else if (action.target.kind === "gateway") {
        onGatewayClick(action.target.gatewayId);
      }
    } else if (action.type === "COMMIT_DRAG") {
      const pt = projectFromEvent(action.clientX, action.clientY);
      if (!pt) return;
      if (action.target.kind === "node" && action.target.nodeId !== undefined) {
        onCommitNodeDrag(action.target.gatewayId, action.target.nodeId, pt, action.target.revision);
      } else if (action.target.kind === "gateway") {
        onCommitGatewayDrag(action.target.gatewayId, pt, action.target.revision);
      }
    }
  };

  const handleMarkerPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const { state } = cancelPointerGesture(gestureRef.current);
    gestureRef.current = state;
    updateDragPreview(null);
  };

  return (
    <div
      ref={layerRef}
      data-testid="layer-05-device-markers"
      className="w-full h-full relative pointer-events-none"
    >
      {/* Gateway Markers — Concept C 36x36px Pointy-Top Hexagon RF Concentrator Hub */}
      {gatewayPlacements.map((gw) => {
        if (gw.map_id !== mapId || gw.x_norm === null || gw.y_norm === null) {
          return null;
        }
        if (selectedGatewayFilter !== "ALL" && gw.gateway_id !== selectedGatewayFilter) {
          return null;
        }
        const key = `gw:${gw.gateway_id}`;
        const activePos =
          dragPreview && dragPreview.key === key
            ? dragPreview.point
            : { x_norm: gw.x_norm, y_norm: gw.y_norm };

        const gwInfo = gatewaysById.get(gw.gateway_id);
        const online = gwInfo ? gwInfo.online : false;
        const gwPres = resolveGatewayPresentation(online, gwInfo?.mode);
        const isReceiving = activeGatewayIds?.has(gw.gateway_id) ?? false;
        const draggable = canDragDevice(role, "gateway", toolMode, isDemoMode);

        return (
          <button
            key={key}
            type="button"
            data-spatial-interactive={interactive ? "true" : undefined}
            data-testid={`marker-gw-${gw.gateway_id}`}
            data-x-norm={activePos.x_norm.toFixed(6)}
            data-y-norm={activePos.y_norm.toFixed(6)}
            onPointerDown={(e) =>
              handleMarkerPointerDown(e, {
                kind: "gateway",
                gatewayId: gw.gateway_id,
                origin: { x_norm: gw.x_norm as number, y_norm: gw.y_norm as number },
                revision: gw.revision,
              })
            }
            onPointerMove={handleMarkerPointerMove}
            onPointerUp={handleMarkerPointerUp}
            onPointerCancel={handleMarkerPointerCancel}
            title={`Gateway ${gw.gateway_id} (${online ? gwPres.modeCode : "OFF"})${draggable ? " — Kéo để di chuyển" : ""}`}
            style={{
              left: `${activePos.x_norm * 100}%`,
              top: `${activePos.y_norm * 100}%`,
              transform: `translate(-50%, -50%) scale(${counterScale})`,
            }}
            className={`group absolute w-11 h-11 flex items-center justify-center focus:outline-none ${
              interactive
                ? draggable
                  ? "pointer-events-auto cursor-move"
                  : "pointer-events-auto cursor-pointer"
                : "pointer-events-none"
            }`}
          >
            <svg
              viewBox="-22 -22 44 44"
              width={36}
              height={36}
              className="overflow-visible shrink-0"
              aria-hidden="true"
            >
              {/* Outer surface contrast casing */}
              <polygon
                points={GW_HEX_OUTER_CASING}
                fill="none"
                stroke="var(--color-surface)"
                strokeWidth={3.6}
                strokeLinejoin="miter"
              />

              {/* Active hexagonal RX energy rim */}
              {isReceiving && (
                <polygon
                  points={GW_HEX_ACTIVE_RIM}
                  fill="none"
                  stroke="var(--color-interactive)"
                  strokeWidth={2}
                  strokeLinejoin="miter"
                />
              )}

              {/* Primary Hexagon Body */}
              <polygon
                points={GW_HEX_BODY}
                fill="var(--color-surface)"
                stroke={gwPres.frameStroke}
                strokeWidth={2}
                strokeDasharray={gwPres.isDashed ? "4 3" : undefined}
                strokeLinejoin="miter"
              />

              {/* 4 Cardinal Azimuth Ticks */}
              <g
                stroke={gwPres.frameStroke}
                strokeWidth={1.15}
                strokeOpacity={0.72}
              >
                <line x1={0} y1={-15.6} x2={0} y2={-12.6} />
                <line x1={0} y1={15.6} x2={0} y2={12.6} />
                <line x1={-13.8} y1={0} x2={-11.2} y2={0} />
                <line x1={13.8} y1={0} x2={11.2} y2={0} />
              </g>

              {/* Dipole Antenna Transceiver Core */}
              <g
                fill="none"
                stroke={gwPres.frameStroke}
                strokeWidth={1.45}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1={0} y1={-6.0} x2={0} y2={6.5} />
                <line x1={-3.5} y1={6.5} x2={3.5} y2={6.5} />
                <line x1={-5.0} y1={-3.5} x2={5.0} y2={-3.5} />
                <circle
                  cx={0}
                  cy={-3.5}
                  r={1.7}
                  fill={gwPres.pipFill}
                  stroke="var(--color-surface)"
                  strokeWidth={0.8}
                />
                <path
                  d="M -5.6 -6.2 Q -7.8 -3.5 -5.6 -0.8"
                  strokeWidth={1.1}
                  strokeOpacity={0.8}
                />
                <path
                  d="M 5.6 -6.2 Q 7.8 -3.5 5.6 -0.8"
                  strokeWidth={1.1}
                  strokeOpacity={0.8}
                />
              </g>

              {/* Focus-visible tactical corner brackets */}
              <path
                d={GW_BRACKETS_PATH}
                fill="none"
                stroke="var(--color-interactive)"
                strokeWidth={1.8}
                strokeLinecap="square"
                className="opacity-0 group-focus-visible:opacity-100"
              />
            </svg>

            {/* Bottom Monospace Plate: [ GW-ID · ● MODE ] */}
            <span className="absolute top-full mt-0.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-[2px] bg-surface border border-border text-[10px] font-mono font-semibold text-text-primary whitespace-nowrap leading-none inline-flex items-center gap-1">
              <span>{gw.gateway_id}</span>
              <span className="text-text-secondary">·</span>
              <span
                className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: gwPres.pipFill }}
              />
              <span className="text-[9px] text-text-secondary">{gwPres.modeCode}</span>
            </span>
          </button>
        );
      })}

      {/* Node Markers — Concept C 3-Segment Circular RSSI Arc Reticle + Status Core */}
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

        const compositeKey = `${np.gateway_id}:${np.node_id}`;
        const key = `node:${compositeKey}`;
        const activePos =
          dragPreview && dragPreview.key === key
            ? dragPreview.point
            : { x_norm: np.x_norm, y_norm: np.y_norm };

        const info = nodesByKey.get(compositeKey);
        const status: NodeStatus = info ? normalizeNodeStatus(info.status) : "UNKNOWN";
        const pres = getNodeStatusPresentation(status);
        const nodeCode = formatNodeCode(np.node_id);
        const isHovered = hoveredNodeKey === compositeKey;
        const isRxActive = activeRxNodeKeys?.has(compositeKey) ?? false;
        const draggable = canDragDevice(role, "node", toolMode, isDemoMode);
        const rssiSegs = resolveRssiSegments(
          info?.last_rssi_dbm,
          Boolean(info?.rf_stale)
        );
        const showNodeTag = showAmbientNodeTag || isHovered || isRxActive;

        return (
          <button
            key={key}
            type="button"
            data-spatial-interactive={interactive ? "true" : undefined}
            data-testid={`marker-node-${np.gateway_id}-${np.node_id}`}
            data-node-status={status}
            data-x-norm={activePos.x_norm.toFixed(6)}
            data-y-norm={activePos.y_norm.toFixed(6)}
            onMouseEnter={() => onHoverNode?.(compositeKey)}
            onMouseLeave={() => onHoverNode?.(null)}
            onPointerDown={(e) =>
              handleMarkerPointerDown(e, {
                kind: "node",
                gatewayId: np.gateway_id,
                nodeId: np.node_id,
                origin: { x_norm: np.x_norm as number, y_norm: np.y_norm as number },
                revision: np.revision,
              })
            }
            onPointerMove={handleMarkerPointerMove}
            onPointerUp={handleMarkerPointerUp}
            onPointerCancel={handleMarkerPointerCancel}
            title={`${np.gateway_id} · ${nodeCode} (${pres.connectionLabel})${draggable ? " — Nhấp để xem chi tiết, kéo để di chuyển" : " — Nhấp để xem chi tiết"}`}
            style={{
              left: `${activePos.x_norm * 100}%`,
              top: `${activePos.y_norm * 100}%`,
              transform: `translate(-50%, -50%) scale(${counterScale})`,
            }}
            className={`group absolute w-9 h-9 flex items-center justify-center focus:outline-none ${
              interactive
                ? draggable
                  ? "pointer-events-auto cursor-move"
                  : "pointer-events-auto cursor-pointer"
                : "pointer-events-none"
            }`}
          >
            <svg
              viewBox="-16 -16 32 32"
              width={nodeReticlePx}
              height={nodeReticlePx}
              className="overflow-visible shrink-0"
              aria-hidden="true"
            >
              {/* Outer surface contrast halo */}
              <circle
                cx={0}
                cy={0}
                r={11.5}
                fill="var(--color-surface)"
                fillOpacity={0.94}
              />

              {/* 3-Segment Circular RSSI Quality Arc Reticle (96° arcs / 24° gaps) */}
              {RSSI_SEGMENT_ANGLES.map((centerDeg, idx) => {
                const isLit = idx < rssiSegs.litCount;
                const d = buildCircularArcPathD(0, 0, 9.4, centerDeg, 96);
                return (
                  <path
                    key={centerDeg}
                    d={d}
                    fill="none"
                    stroke={isLit ? rssiSegs.color : "var(--color-state-offline)"}
                    strokeOpacity={isLit ? 0.95 : 0.34}
                    strokeWidth={isLit ? 2.15 : 1.15}
                    strokeLinecap="butt"
                  />
                );
              })}

              {/* Orthogonal Inner Connection-Status Core */}
              {status === "ONLINE" && (
                <>
                  <circle cx={0} cy={0} r={4.6} fill="var(--color-state-active)" />
                  <circle cx={0} cy={0} r={1.4} fill="var(--color-surface)" />
                </>
              )}
              {status === "WAITING" && (
                <>
                  <circle
                    cx={0}
                    cy={0}
                    r={4.6}
                    fill="var(--color-surface)"
                    stroke="var(--color-state-warning)"
                    strokeWidth={1.8}
                  />
                  <circle cx={0} cy={0} r={1.6} fill="var(--color-state-warning)" />
                </>
              )}
              {status === "HANDSHAKE_FAIL" && (
                <>
                  <path
                    d="M 0 -5.2 L 5.2 0 L 0 5.2 L -5.2 0 Z"
                    fill="var(--color-state-critical)"
                  />
                  <path
                    d="M -1.8 -1.8 L 1.8 1.8 M 1.8 -1.8 L -1.8 1.8"
                    stroke="var(--color-surface)"
                    strokeWidth={1.25}
                    strokeLinecap="round"
                  />
                </>
              )}
              {status !== "ONLINE" &&
                status !== "WAITING" &&
                status !== "HANDSHAKE_FAIL" && (
                  <circle
                    cx={0}
                    cy={0}
                    r={4.4}
                    fill="var(--color-surface)"
                    stroke="var(--color-state-offline)"
                    strokeWidth={1.6}
                  />
                )}

              {/* 4-Corner Tactical Reticle Target Brackets on Hover / Focus-Visible */}
              <g
                className={
                  isHovered
                    ? "opacity-100"
                    : "opacity-0 group-focus-visible:opacity-100"
                }
              >
                <path
                  d={NODE_BRACKETS_PATH}
                  fill="none"
                  stroke="var(--color-surface)"
                  strokeWidth={3.2}
                  strokeLinecap="square"
                />
                <path
                  d={NODE_BRACKETS_PATH}
                  fill="none"
                  stroke="var(--color-interactive)"
                  strokeWidth={1.65}
                  strokeLinecap="square"
                />
              </g>
            </svg>

            {/* Squared 2px-Radius Monospace Node Code Tag Below */}
            {showNodeTag && (
              <span
                className={`absolute top-full mt-0.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-[2px] bg-surface border text-[10px] font-mono font-semibold whitespace-nowrap leading-none ${
                  isRxActive
                    ? "border-state-warning text-state-warning"
                    : isHovered
                      ? "border-interactive text-interactive"
                      : "border-border text-text-primary"
                }`}
              >
                {nodeCode}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};
