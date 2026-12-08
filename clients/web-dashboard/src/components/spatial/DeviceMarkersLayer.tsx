"use client";

import React, { useEffect, useRef, useState } from "react";
import { Radio, Cpu } from "lucide-react";
import type { GatewayItem, NodeStatus, NodeSummary, UserRole } from "@/types/api";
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
import {
  getNodeStatusPresentation,
  normalizeNodeStatus,
} from "@/components/nodes/nodeStatus";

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
  nodesByKey: ReadonlyMap<string, Pick<NodeSummary, "name" | "status" | "last_rssi_dbm" | "last_snr_db">>;
  hoveredNodeKey?: string | null;
  activeRxNodeKeys?: ReadonlySet<string>;
  selectedGatewayFilter?: string;
  selectedZoneFilter?: string;
  onHoverNode?: (nodeKey: string | null) => void;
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

function getMarkerStatusColors(status: NodeStatus): {
  dotClass: string;
  ringClass: string;
  label: string;
} {
  const pres = getNodeStatusPresentation(normalizeNodeStatus(status));
  switch (pres.tone) {
    case "connected":
      return {
        dotClass: "bg-state-active",
        ringClass: "border-state-active",
        label: pres.connectionLabel,
      };
    case "waiting":
      return {
        dotClass: "bg-amber-500",
        ringClass: "border-amber-500",
        label: pres.connectionLabel,
      };
    case "handshake_fail":
      return {
        dotClass: "bg-rose-600",
        ringClass: "border-rose-600",
        label: pres.connectionLabel,
      };
    default:
      return {
        dotClass: "bg-state-offline",
        ringClass: "border-state-offline",
        label: pres.connectionLabel,
      };
  }
}

/**
 * Layer 05 (z-50): Interactive Gateway & Node Markers.
 * - Enforces Hit-Testing Matrix: pointer-events: none in ZONE_DRAW/ZONE_EDIT/CALIBRATE/MEASURE.
 * - Enforces <5.0 CSS px click -> direct Node Detail vs >=5.0 CSS px CAS drag-and-drop.
 * - Counter-scales markers (1 / frame.scale) to stay visually consistent across zoom [0.5, 8.0].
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
  selectedGatewayFilter = "ALL",
  selectedZoneFilter = "ALL",
  onHoverNode,
  onNodeClick,
  onGatewayClick,
  onCommitNodeDrag,
  onCommitGatewayDrag,
}) => {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<PointerGestureState>(createInitialGestureState());
  const [dragPreview, setDragPreview] = useState<{
    key: string;
    point: NormalizedPoint;
  } | null>(null);

  // Escape key cancels any in-progress marker drag cleanly with 0 API calls
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && gestureRef.current.phase === "DRAGGING") {
        const { state } = cancelPointerGesture(gestureRef.current);
        gestureRef.current = state;
        setDragPreview(null);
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
        setDragPreview({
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
    setDragPreview(null);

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
    setDragPreview(null);
  };

  return (
    <div
      ref={layerRef}
      data-testid="layer-05-device-markers"
      className={`w-full h-full relative ${interactive ? "pointer-events-none" : "pointer-events-none"}`}
    >
      {/* Gateway Markers (Router Square) */}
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
            title={`Gateway ${gw.gateway_id} (${online ? "Đã kết nối" : "Ngoại tuyến"})${draggable ? " — Kéo để di chuyển" : ""}`}
            style={{
              left: `${activePos.x_norm * 100}%`,
              top: `${activePos.y_norm * 100}%`,
              transform: `translate(-50%, -50%) scale(${counterScale})`,
            }}
            className={`absolute flex flex-col items-center gap-0.5 focus:outline-none ${
              interactive
                ? draggable
                  ? "pointer-events-auto cursor-move"
                  : "pointer-events-auto cursor-pointer"
                : "pointer-events-none"
            }`}
          >
            <span
              className={`w-8 h-8 rounded-md bg-surface border-2 flex items-center justify-center ${
                online ? "border-state-connected text-state-connected" : "border-state-offline text-state-offline"
              }`}
            >
              <Radio className="w-4 h-4" />
            </span>
            <span className="px-1.5 py-0.5 rounded bg-surface border border-border text-[10px] font-mono font-semibold text-text-primary whitespace-nowrap leading-none">
              {gw.gateway_id}
            </span>
          </button>
        );
      })}

      {/* Node Markers (Sensor Circle) */}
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
        const colors = getMarkerStatusColors(status);
        const nodeCode = formatNodeCode(np.node_id);
        const isHovered = hoveredNodeKey === compositeKey;
        const isRxActive = activeRxNodeKeys?.has(compositeKey) ?? false;
        const draggable = canDragDevice(role, "node", toolMode, isDemoMode);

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
            title={`${np.gateway_id} · ${nodeCode} (${colors.label})${draggable ? " — Nhấp để xem chi tiết, kéo để di chuyển" : " — Nhấp để xem chi tiết"}`}
            style={{
              left: `${activePos.x_norm * 100}%`,
              top: `${activePos.y_norm * 100}%`,
              transform: `translate(-50%, -50%) scale(${counterScale})`,
            }}
            className={`absolute flex flex-col items-center gap-0.5 focus:outline-none ${
              interactive
                ? draggable
                  ? "pointer-events-auto cursor-move"
                  : "pointer-events-auto cursor-pointer"
                : "pointer-events-none"
            }`}
          >
            <span
              className={`relative w-7 h-7 rounded-full bg-surface border-2 flex items-center justify-center ${
                isHovered ? "border-interactive ring-2 ring-interactive/40" : colors.ringClass
              }`}
            >
              <Cpu className="w-3.5 h-3.5 text-text-primary" />
              <span
                className={`absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border border-surface ${colors.dotClass}`}
              />
            </span>
            <span
              className={`px-1.5 py-0.5 rounded bg-surface border text-[10px] font-mono font-semibold whitespace-nowrap leading-none ${
                isRxActive
                  ? "border-state-warning text-state-warning"
                  : isHovered
                  ? "border-interactive text-interactive"
                  : "border-border text-text-primary"
              }`}
            >
              {nodeCode}
            </span>
          </button>
        );
      })}
    </div>
  );
};
