"use client";

import React, { useMemo, useState } from "react";
import { Search, Crosshair, Radio } from "lucide-react";
import type { NodeStatus, NodeSummary } from "@/types/api";
import type {
  GatewayPlacement,
  NodePlacement,
  SpatialMap,
} from "@/types/spatial";
import {
  computeNodeGatewayDistance2dM,
  formatDistanceMeters,
} from "@/lib/spatial/calibration";
import { formatNodeCode } from "@/lib/spatial/navigation";
import {
  getNodeStatusPresentation,
  normalizeNodeStatus,
} from "@/components/nodes/nodeStatus";

export interface NetworkNodeListPanelProps {
  map: SpatialMap;
  gatewayPlacements: readonly GatewayPlacement[];
  nodePlacements: readonly NodePlacement[];
  nodesByKey: ReadonlyMap<
    string,
    Pick<
      NodeSummary,
      "name" | "status" | "last_rssi_dbm" | "last_snr_db" | "rf_stale" | "last_seen_at"
    >
  >;
  selectedGatewayFilter: string;
  selectedZoneFilter: string;
  hoveredNodeKey: string | null;
  activeRxNodeKeys: ReadonlySet<string>;
  onHoverNode: (key: string | null) => void;
  onFocusNode: (placement: NodePlacement) => void;
  onNodeClick: (gatewayId: string, nodeId: number) => void;
  maxHeightClassName?: string;
}

function isFiniteNum(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("vi-VN", { hour12: false });
}

/**
 * Persistent Right-Hand 2-Line Network Node List Panel (REQ-LST-01, DEC-R0-09).
 * Exact DESIGN.md width budget: 360px @ 1280px / 400px @ 1440px, 0px horizontal overflow.
 */
export const NetworkNodeListPanel: React.FC<NetworkNodeListPanelProps> = ({
  map,
  gatewayPlacements,
  nodePlacements,
  nodesByKey,
  selectedGatewayFilter,
  selectedZoneFilter,
  hoveredNodeKey,
  activeRxNodeKeys,
  onHoverNode,
  onFocusNode,
  onNodeClick,
  maxHeightClassName = "max-h-[616px]",
}) => {
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [rfFilter, setRfFilter] = useState<string>("ALL");

  const gwById = useMemo(() => {
    const m = new Map<string, GatewayPlacement>();
    for (const gp of gatewayPlacements) {
      if (gp.map_id === map.map_id) {
        m.set(gp.gateway_id, gp);
      }
    }
    return m;
  }, [gatewayPlacements, map.map_id]);

  const rows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return nodePlacements
      .filter((np) => {
        if (np.map_id !== map.map_id) return false;
        if (selectedGatewayFilter !== "ALL" && np.gateway_id !== selectedGatewayFilter) {
          return false;
        }
        if (selectedZoneFilter === "__UNZONED__" && np.zone_id !== null) {
          return false;
        }
        if (
          selectedZoneFilter !== "ALL" &&
          selectedZoneFilter !== "__UNZONED__" &&
          np.zone_id !== selectedZoneFilter
        ) {
          return false;
        }

        const key = `${np.gateway_id}:${np.node_id}`;
        const info = nodesByKey.get(key);
        const status: NodeStatus = normalizeNodeStatus(info?.status ?? "UNKNOWN");

        if (statusFilter !== "ALL" && status !== statusFilter) {
          return false;
        }

        const hasRf = isFiniteNum(info?.last_rssi_dbm) || isFiniteNum(info?.last_snr_db);
        const stale = Boolean(info?.rf_stale);
        if (rfFilter === "fresh" && (!hasRf || stale)) return false;
        if (rfFilter === "stale" && (!hasRf || !stale)) return false;
        if (rfFilter === "missing" && hasRf) return false;

        if (q) {
          const code = formatNodeCode(np.node_id).toLowerCase();
          const name = (info?.name || "").toLowerCase();
          const gw = np.gateway_id.toLowerCase();
          const zone = (np.zone_name || "").toLowerCase();
          if (
            !code.includes(q) &&
            !name.includes(q) &&
            !gw.includes(q) &&
            !zone.includes(q)
          ) {
            return false;
          }
        }
        return true;
      })
      .sort(
        (a, b) => a.gateway_id.localeCompare(b.gateway_id) || a.node_id - b.node_id
      );
  }, [
    map.map_id,
    nodePlacements,
    nodesByKey,
    rfFilter,
    searchQuery,
    selectedGatewayFilter,
    selectedZoneFilter,
    statusFilter,
  ]);

  return (
    <aside
      aria-label="Danh sách Node trên bản đồ"
      data-testid="network-node-list-panel"
      className={`w-full lg:w-[360px] xl:w-[400px] shrink-0 card-zero-shadow flex flex-col overflow-hidden ${maxHeightClassName}`}
    >
      {/* Header + Compact Search & Filters */}
      <div className="p-3 border-b border-border bg-canvas/50 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-text-primary">
            Danh sách Node mạng
          </span>
          <span
            data-testid="node-list-count"
            className="text-xs font-mono tabular-nums text-text-secondary"
          >
            {rows.length} Node
          </span>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-text-secondary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            data-testid="node-list-search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm Node, Gateway, Zone..."
            className="w-full h-9 pl-8 pr-2.5 rounded-lg bg-surface border border-border text-xs text-text-primary placeholder:text-text-secondary/60 focus:outline-none focus:border-interactive"
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <select
            data-testid="node-list-status-filter"
            aria-label="Lọc trạng thái Node"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-8 px-2 rounded-md bg-surface border border-border text-[11px] font-medium text-text-primary cursor-pointer"
          >
            <option value="ALL">Trạng thái: Tất cả</option>
            <option value="ONLINE">ONLINE</option>
            <option value="WAITING">WAITING</option>
            <option value="HANDSHAKE_FAIL">HANDSHAKE_FAIL</option>
            <option value="OFFLINE">OFFLINE</option>
          </select>
          <select
            data-testid="node-list-rf-filter"
            aria-label="Lọc tín hiệu RF"
            value={rfFilter}
            onChange={(e) => setRfFilter(e.target.value)}
            className="h-8 px-2 rounded-md bg-surface border border-border text-[11px] font-medium text-text-primary cursor-pointer"
          >
            <option value="ALL">RF: Tất cả</option>
            <option value="fresh">RF hợp lệ (Fresh)</option>
            <option value="stale">RF cũ (Stale)</option>
            <option value="missing">Chưa có RF</option>
          </select>
        </div>
      </div>

      {/* 2-Line Structured Rows */}
      <div className="divide-y divide-border overflow-y-auto flex-1">
        {rows.length === 0 ? (
          <div className="p-6 text-center text-xs text-text-secondary">
            Không có Node nào phù hợp bộ lọc trên bản đồ này.
          </div>
        ) : (
          rows.map((np) => {
            const key = `${np.gateway_id}:${np.node_id}`;
            const info = nodesByKey.get(key);
            const status = normalizeNodeStatus(info?.status ?? "UNKNOWN");
            const pres = getNodeStatusPresentation(status);
            const nodeCode = formatNodeCode(np.node_id);
            const distM = computeNodeGatewayDistance2dM(map, np, gwById.get(np.gateway_id));
            const rssiText = isFiniteNum(info?.last_rssi_dbm)
              ? `${info.last_rssi_dbm} dBm`
              : "—";
            const snrText = isFiniteNum(info?.last_snr_db)
              ? `${info.last_snr_db.toFixed(1)} dB`
              : "—";
            const isHovered = hoveredNodeKey === key;
            const isRxActive = activeRxNodeKeys.has(key);

            const statusDotClass =
              pres.tone === "connected"
                ? "bg-state-active"
                : pres.tone === "waiting"
                ? "bg-amber-500"
                : pres.tone === "handshake_fail"
                ? "bg-rose-600"
                : "bg-state-offline";

            return (
              <div
                key={key}
                role="button"
                tabIndex={0}
                data-testid={`node-list-row-${np.gateway_id}-${np.node_id}`}
                data-node-status={status}
                onMouseEnter={() => onHoverNode(key)}
                onMouseLeave={() => onHoverNode(null)}
                onClick={() => onNodeClick(np.gateway_id, np.node_id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onNodeClick(np.gateway_id, np.node_id);
                  }
                }}
                title={`Xem chi tiết ${np.gateway_id} · ${nodeCode}`}
                className={`px-3 py-2.5 text-xs cursor-pointer transition-colors focus:outline-none focus:bg-canvas ${
                  isHovered ? "bg-canvas" : "hover:bg-canvas/60"
                }`}
              >
                {/* Line 1: Composite GW+Node + Distance + RSSI + Focus Button */}
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`} />
                    <span className="font-mono font-semibold text-text-primary shrink-0">
                      {np.gateway_id} · {nodeCode}
                    </span>
                    {info?.name && (
                      <span className="text-text-secondary truncate text-[11px]">
                        {info.name}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
                    <span
                      data-testid={`node-list-dist-${np.gateway_id}-${np.node_id}`}
                      className="text-text-primary font-medium"
                    >
                      {formatDistanceMeters(distM, 1)}
                    </span>
                    <span className="text-text-secondary">{rssiText}</span>
                    {np.placement_state === "PLACED" && (
                      <button
                        type="button"
                        data-testid={`node-list-focus-${np.gateway_id}-${np.node_id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onFocusNode(np);
                        }}
                        title="Định vị Node trên bản đồ"
                        aria-label={`Định vị ${nodeCode} trên bản đồ`}
                        className="w-6 h-6 rounded border border-border bg-surface hover:border-interactive text-text-secondary hover:text-interactive flex items-center justify-center cursor-pointer"
                      >
                        <Crosshair className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Line 2: Zone + Status + RX Activity + SNR + Last Seen */}
                <div className="flex items-center justify-between gap-2 mt-1 text-[11px] text-text-secondary min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="truncate">
                      {np.zone_name || "Chưa thuộc Zone"}
                    </span>
                    <span>·</span>
                    <span className="font-medium text-text-primary shrink-0">
                      {status}
                    </span>
                    {isRxActive && (
                      <span
                        data-testid={`node-list-rx-${np.gateway_id}-${np.node_id}`}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-state-warning/15 text-state-warning font-semibold text-[10px] shrink-0"
                      >
                        <Radio className="w-2.5 h-2.5" />
                        RX mới
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                    <span>SNR {snrText}</span>
                    {info?.rf_stale && (
                      <span className="text-state-warning font-sans font-semibold text-[10px]">
                        STALE
                      </span>
                    )}
                    <span>· {formatShortTime(info?.last_seen_at)}</span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
