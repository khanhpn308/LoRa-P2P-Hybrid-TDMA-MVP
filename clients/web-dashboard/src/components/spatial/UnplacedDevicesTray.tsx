"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronUp, MapPin, Radio, Cpu, ArrowRight } from "lucide-react";
import type { GatewayItem, NodeStatus, NodeSummary, UserRole } from "@/types/api";
import type {
  GatewayPlacement,
  NodePlacement,
  SpatialMap,
} from "@/types/spatial";
import { formatNodeCode } from "@/lib/spatial/navigation";
import {
  getNodeStatusPresentation,
  normalizeNodeStatus,
} from "@/components/nodes/nodeStatus";

export interface UnplacedDevicesTrayProps {
  activeMap: SpatialMap;
  mapsById: ReadonlyMap<string, SpatialMap>;
  role: UserRole | null | undefined;
  isDemoMode: boolean;
  allGateways: readonly GatewayItem[];
  allNodes: readonly NodeSummary[];
  allGatewayPlacements: readonly GatewayPlacement[];
  activeMapNodePlacements: readonly NodePlacement[];
  armedPlacement: { kind: "node" | "gateway"; gatewayId: string; nodeId?: number } | null;
  onArmPlacement: (target: { kind: "node" | "gateway"; gatewayId: string; nodeId?: number }) => void;
  onNodeClick: (gatewayId: string, nodeId: number) => void;
  onSwitchMap: (mapId: string) => void;
}

/**
 * Collapsible Co-Map Unplaced Devices Tray (DEC-R0-03, REQ-PLC-03, 5-Tier Co-Map FK):
 * - Shows UNPLACED Gateways & Nodes assigned to activeMap with authentic nodeStatus.ts badges.
 * - Allows ADMIN to place unassigned Gateways (or relocate a Gateway from another map with confirmation).
 * - Allows ADMIN/OPERATOR to place Nodes whose parent Gateway is already mapped to activeMap.
 * - For Nodes whose parent Gateway belongs to a DIFFERENT Map, renders a read-only link/switch button
 *   instead of permitting invalid cross-map drops.
 */
export const UnplacedDevicesTray: React.FC<UnplacedDevicesTrayProps> = ({
  activeMap,
  mapsById,
  role,
  isDemoMode,
  allGateways,
  allNodes,
  allGatewayPlacements,
  activeMapNodePlacements,
  armedPlacement,
  onArmPlacement,
  onNodeClick,
  onSwitchMap,
}) => {
  const [collapsed, setCollapsed] = useState<boolean>(false);

  const isAdmin = role === "ADMIN" && !isDemoMode;
  const canPlaceNodes = (role === "ADMIN" || role === "OPERATOR") && !isDemoMode;

  const gwPlacementById = new Map<string, GatewayPlacement>();
  for (const gp of allGatewayPlacements) {
    gwPlacementById.set(gp.gateway_id, gp);
  }

  const nodePlacementByKey = new Map<string, NodePlacement>();
  for (const np of activeMapNodePlacements) {
    nodePlacementByKey.set(`${np.gateway_id}:${np.node_id}`, np);
  }

  const nodeSummaryByKey = new Map<string, NodeSummary>();
  for (const n of allNodes) {
    nodeSummaryByKey.set(`${n.gateway_id}:${n.node_id}`, n);
  }

  // 1. Gateways available to place on activeMap:
  //    - UNPLACED on activeMap
  //    - Unassigned to any map (ADMIN can bind + place)
  //    - Assigned to another map (ADMIN can relocate with Co-Map confirmation modal)
  const unplacedGateways: Array<{
    gatewayId: string;
    online: boolean;
    otherMapId: string | null;
    isAssignedHereUnplaced: boolean;
  }> = [];

  const seenGwIds = new Set<string>();
  for (const gp of allGatewayPlacements) {
    if (gp.map_id === activeMap.map_id && gp.placement_state === "UNPLACED") {
      seenGwIds.add(gp.gateway_id);
      const info = allGateways.find((g) => g.gateway_id === gp.gateway_id);
      unplacedGateways.push({
        gatewayId: gp.gateway_id,
        online: info?.online ?? false,
        otherMapId: null,
        isAssignedHereUnplaced: true,
      });
    }
  }
  for (const gw of allGateways) {
    if (seenGwIds.has(gw.gateway_id)) continue;
    const existing = gwPlacementById.get(gw.gateway_id);
    if (!existing) {
      unplacedGateways.push({
        gatewayId: gw.gateway_id,
        online: gw.online,
        otherMapId: null,
        isAssignedHereUnplaced: false,
      });
    } else if (existing.map_id !== activeMap.map_id && isAdmin) {
      unplacedGateways.push({
        gatewayId: gw.gateway_id,
        online: gw.online,
        otherMapId: existing.map_id,
        isAssignedHereUnplaced: false,
      });
    }
  }

  // 2. Nodes on activeMap with placement_state === "UNPLACED", plus unplaced nodes whose parent GW is on activeMap
  const trayNodes: Array<{
    gatewayId: string;
    nodeId: number;
    status: NodeStatus;
    name: string;
    parentGwMapId: string | null;
    isAssignedHereUnplaced: boolean;
  }> = [];
  const seenNodeKeys = new Set<string>();

  for (const np of activeMapNodePlacements) {
    if (np.map_id === activeMap.map_id && np.placement_state === "UNPLACED") {
      const key = `${np.gateway_id}:${np.node_id}`;
      seenNodeKeys.add(key);
      const summary = nodeSummaryByKey.get(key);
      trayNodes.push({
        gatewayId: np.gateway_id,
        nodeId: np.node_id,
        status: normalizeNodeStatus(summary?.status ?? "WAITING"),
        name: summary?.name || formatNodeCode(np.node_id),
        parentGwMapId: activeMap.map_id,
        isAssignedHereUnplaced: true,
      });
    }
  }

  for (const n of allNodes) {
    const key = `${n.gateway_id}:${n.node_id}`;
    if (seenNodeKeys.has(key)) continue;
    const existingOnThisMap = nodePlacementByKey.get(key);
    if (existingOnThisMap && existingOnThisMap.placement_state === "PLACED") {
      continue;
    }
    const parentGwPlc = gwPlacementById.get(n.gateway_id);
    if (parentGwPlc && parentGwPlc.map_id === activeMap.map_id) {
      seenNodeKeys.add(key);
      trayNodes.push({
        gatewayId: n.gateway_id,
        nodeId: n.node_id,
        status: normalizeNodeStatus(n.status),
        name: n.name || formatNodeCode(n.node_id),
        parentGwMapId: parentGwPlc.map_id,
        isAssignedHereUnplaced: false,
      });
    } else if (parentGwPlc && parentGwPlc.map_id !== activeMap.map_id) {
      seenNodeKeys.add(key);
      trayNodes.push({
        gatewayId: n.gateway_id,
        nodeId: n.node_id,
        status: normalizeNodeStatus(n.status),
        name: n.name || formatNodeCode(n.node_id),
        parentGwMapId: parentGwPlc.map_id,
        isAssignedHereUnplaced: false,
      });
    }
  }

  const sameMapUnplacedNodeCount = trayNodes.filter(
    (n) => n.parentGwMapId === activeMap.map_id
  ).length;
  const totalCount = unplacedGateways.length + trayNodes.length;

  return (
    <section
      aria-label="Khay thiết bị chưa đặt vị trí"
      data-testid="unplaced-devices-tray"
      className="card-zero-shadow overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="w-full px-4 py-2.5 bg-canvas/50 flex items-center justify-between text-xs font-medium text-text-primary cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <MapPin className="w-4 h-4 text-interactive shrink-0" />
          <span className="font-semibold">Khay thiết bị chờ đặt vị trí</span>
          <span className="px-2 py-0.5 rounded-full bg-surface border border-border font-mono tabular-nums text-[11px] text-text-secondary">
            {sameMapUnplacedNodeCount} Node · {unplacedGateways.length} Gateway
          </span>
        </div>
        {collapsed ? (
          <ChevronDown className="w-4 h-4 text-text-secondary" />
        ) : (
          <ChevronUp className="w-4 h-4 text-text-secondary" />
        )}
      </button>

      {!collapsed && (
        <div className="p-3 border-t border-border flex flex-wrap gap-2">
          {totalCount === 0 ? (
            <span className="text-xs text-text-secondary px-1">
              Tất cả thiết bị thuộc bản đồ này đã được đặt vị trí.
            </span>
          ) : (
            <>
              {unplacedGateways.map((gw) => {
                const isArmed =
                  armedPlacement?.kind === "gateway" &&
                  armedPlacement.gatewayId === gw.gatewayId;
                const otherMapName = gw.otherMapId
                  ? mapsById.get(gw.otherMapId)?.name || gw.otherMapId
                  : null;
                return (
                  <div
                    key={`tray-gw-${gw.gatewayId}`}
                    data-testid={`unplaced-gw-${gw.gatewayId}`}
                    draggable={isAdmin}
                    onDragStart={(e) => {
                      if (!isAdmin) return;
                      e.dataTransfer.setData(
                        "application/x-spatial-device",
                        JSON.stringify({ kind: "gateway", gatewayId: gw.gatewayId })
                      );
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs bg-surface ${
                      isArmed ? "border-interactive" : "border-border"
                    }`}
                  >
                    <Radio className="w-3.5 h-3.5 text-state-connected shrink-0" />
                    <span className="font-mono font-semibold text-text-primary">
                      {gw.gatewayId}
                    </span>
                    {otherMapName && (
                      <span className="text-[11px] text-state-warning">
                        (Đang ở: {otherMapName})
                      </span>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        data-testid={`place-gw-btn-${gw.gatewayId}`}
                        onClick={() =>
                          onArmPlacement({ kind: "gateway", gatewayId: gw.gatewayId })
                        }
                        className="px-2 py-0.5 rounded bg-interactive text-white text-[11px] font-medium cursor-pointer"
                      >
                        {otherMapName ? "Chuyển sang đây" : "Đặt lên bản đồ"}
                      </button>
                    )}
                  </div>
                );
              })}

              {trayNodes.map((n) => {
                const nodeCode = formatNodeCode(n.nodeId);
                const pres = getNodeStatusPresentation(n.status);
                const isSameMap = n.parentGwMapId === activeMap.map_id;
                const otherMapName =
                  !isSameMap && n.parentGwMapId
                    ? mapsById.get(n.parentGwMapId)?.name || n.parentGwMapId
                    : null;
                const isArmed =
                  armedPlacement?.kind === "node" &&
                  armedPlacement.gatewayId === n.gatewayId &&
                  armedPlacement.nodeId === n.nodeId;

                const statusPillClass =
                  pres.tone === "connected"
                    ? "text-state-active border-state-active/30 bg-state-active/10"
                    : pres.tone === "waiting"
                    ? "text-amber-600 dark:text-amber-400 border-amber-500/30 bg-amber-500/10"
                    : pres.tone === "handshake_fail"
                    ? "text-rose-600 dark:text-rose-400 border-rose-500/30 bg-rose-500/10"
                    : "text-text-secondary border-border bg-canvas";

                return (
                  <div
                    key={`tray-node-${n.gatewayId}-${n.nodeId}`}
                    data-testid={`unplaced-node-${n.gatewayId}-${n.nodeId}`}
                    data-node-status={n.status}
                    draggable={canPlaceNodes && isSameMap}
                    onDragStart={(e) => {
                      if (!canPlaceNodes || !isSameMap) return;
                      e.dataTransfer.setData(
                        "application/x-spatial-device",
                        JSON.stringify({
                          kind: "node",
                          gatewayId: n.gatewayId,
                          nodeId: n.nodeId,
                        })
                      );
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onClick={() => onNodeClick(n.gatewayId, n.nodeId)}
                    title={`Nhấp để xem chi tiết ${n.gatewayId} · ${nodeCode}`}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs bg-surface hover:border-interactive transition-colors cursor-pointer ${
                      isArmed ? "border-interactive" : "border-border"
                    }`}
                  >
                    <Cpu className="w-3.5 h-3.5 text-text-secondary shrink-0" />
                    <span className="font-mono font-semibold text-text-primary">
                      {n.gatewayId} · {nodeCode}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${statusPillClass}`}
                    >
                      {n.status}
                    </span>
                    {isSameMap ? (
                      canPlaceNodes && (
                        <button
                          type="button"
                          data-testid={`place-node-btn-${n.gatewayId}-${n.nodeId}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onArmPlacement({
                              kind: "node",
                              gatewayId: n.gatewayId,
                              nodeId: n.nodeId,
                            });
                          }}
                          className="px-2 py-0.5 rounded bg-interactive text-white text-[11px] font-medium cursor-pointer"
                        >
                          Đặt
                        </button>
                      )
                    ) : (
                      n.parentGwMapId && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSwitchMap(n.parentGwMapId as string);
                          }}
                          className="px-2 py-0.5 rounded border border-border bg-canvas hover:bg-surface text-text-secondary hover:text-interactive text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          title={`Gateway ${n.gatewayId} đang thuộc bản đồ ${otherMapName}`}
                        >
                          <span>Tới bản đồ GW</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      )
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </section>
  );
};
