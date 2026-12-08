"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Battery,
  Crosshair,
  ExternalLink,
  MapPin,
  Radio,
  Search,
  Signal,
  X,
} from "lucide-react";
import type {
  VizGatewayModel,
  VizLinkModel,
  VizNodeModel,
  VizSelectionState,
  VizTelemetryStats,
  VizThemeMode,
} from "@/lib/spatial/viz/contracts";
import {
  formatRfTelemetryBadge,
  resolveNodeStatusTokens,
  resolveRssiQualityTokens,
} from "@/lib/spatial/viz/tokens";

export type VizSidebarStatusFilter =
  | "ALL"
  | "ONLINE"
  | "WAITING"
  | "HANDSHAKE_FAIL"
  | "OFFLINE";

export type VizSidebarRfFilter =
  | "ALL"
  | "strong"
  | "moderate"
  | "weak"
  | "stale"
  | "active-rx";

export interface VizRealtimeSidebarProps {
  nodes: readonly VizNodeModel[];
  gateways: readonly VizGatewayModel[];
  links: readonly VizLinkModel[];
  selection: VizSelectionState;
  telemetryStats: VizTelemetryStats;
  theme: VizThemeMode;
  onHoverNode: (nodeKey: string | null) => void;
  onSelectNode: (nodeKey: string | null) => void;
  onFocusNode: (nodeKey: string) => void;
  onChangeNodeStatus?: (
    nodeKey: string,
    nextStatus: VizNodeModel["status"]
  ) => void;
  onNavigateNodeDetail?: (gatewayId: string, nodeId: number) => void;
  className?: string;
  maxHeightClassName?: string;
}

const PREVIEW_STATUS_OPTIONS: readonly VizNodeModel["status"][] = [
  "ONLINE",
  "WAITING",
  "HANDSHAKE_FAIL",
  "OFFLINE",
];

function formatClockTimeFromMs(timestampMs: number | undefined): string {
  if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs)) {
    return "—";
  }
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) {
    return "—";
  }
  return d.toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function parseIsoMs(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function resolveDisplayLastSeen(
  nodeLastSeenAt: string | null,
  liveAcceptedMs: number | undefined
): { label: string; isFromLiveRx: boolean } {
  const persistedMs = parseIsoMs(nodeLastSeenAt);
  if (
    typeof liveAcceptedMs === "number" &&
    Number.isFinite(liveAcceptedMs) &&
    (persistedMs === undefined || liveAcceptedMs >= persistedMs)
  ) {
    return {
      label: formatClockTimeFromMs(liveAcceptedMs),
      isFromLiveRx: true,
    };
  }
  return {
    label: formatClockTimeFromMs(persistedMs),
    isFromLiveRx: false,
  };
}

function formatBatteryMv(batteryMv: number | null | undefined): string {
  if (typeof batteryMv !== "number" || !Number.isFinite(batteryMv)) {
    return "—";
  }
  return `${Math.round(batteryMv)} mV`;
}

/**
 * Redundant color + geometric pattern status indicator (ISA-101 / WCAG 2.2 AA).
 * Ensures connection status remains unambiguous without relying on hue alone.
 */
const NodeStatusGlyph: React.FC<{
  status: VizNodeModel["status"];
  theme: VizThemeMode;
}> = ({ status, theme }) => {
  const style = resolveNodeStatusTokens(status, theme);

  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      aria-hidden="true"
      className="shrink-0"
      style={{ opacity: style.markerOpacity }}
    >
      {style.ringPattern === "solid" && (
        <circle cx="7" cy="7" r="4.5" fill={style.primaryColor} />
      )}
      {style.ringPattern === "hollow-dot" && (
        <>
          <circle
            cx="7"
            cy="7"
            r="4.75"
            fill={style.coreFillColor}
            stroke={style.rimStrokeColor}
            strokeWidth="1.75"
          />
          <circle cx="7" cy="7" r="1.8" fill={style.primaryColor} />
        </>
      )}
      {style.ringPattern === "notch-alert" && (
        <>
          <circle
            cx="7"
            cy="7"
            r="4.75"
            fill={style.coreFillColor}
            stroke={style.rimStrokeColor}
            strokeWidth="1.75"
          />
          <line
            x1="5.1"
            y1="5.1"
            x2="8.9"
            y2="8.9"
            stroke={style.primaryColor}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <line
            x1="8.9"
            y1="5.1"
            x2="5.1"
            y2="8.9"
            stroke={style.primaryColor}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      )}
      {style.ringPattern === "dashed-hollow" && (
        <circle
          cx="7"
          cy="7"
          r="4.5"
          fill={style.coreFillColor}
          stroke={style.rimStrokeColor}
          strokeWidth="1.6"
          strokeDasharray="2.4 2"
        />
      )}
    </svg>
  );
};

/**
 * UI-06: Real-time Synchronized Spatial Network Sidebar.
 * - Strictly Zero-Shadow Industrial Chrome (.card-zero-shadow, 1px border, 0px shadow, zero chrome animations).
 * - Deterministic non-jumping sort order (gatewayId ASC, nodeId ASC).
 * - Fixed-width reserved LIVE RX chip slot guarantees 0.0px layout shift on packet bursts.
 * - Bidirectional Hover/Selection sync + auto-scroll + pinned inline Selected Device Inspector.
 */
export const VizRealtimeSidebar: React.FC<VizRealtimeSidebarProps> = ({
  nodes,
  gateways,
  links,
  selection,
  telemetryStats,
  theme,
  onHoverNode,
  onSelectNode,
  onFocusNode,
  onChangeNodeStatus,
  onNavigateNodeDetail,
  className = "",
  maxHeightClassName = "max-h-[680px]",
}) => {
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] =
    useState<VizSidebarStatusFilter>("ALL");
  const [rfFilter, setRfFilter] = useState<VizSidebarRfFilter>("ALL");

  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const activeRxNodeSet = useMemo(
    () => new Set<string>(telemetryStats.activeRxNodeKeys),
    [telemetryStats.activeRxNodeKeys]
  );

  const linkByNodeKey = useMemo(() => {
    const map = new Map<string, VizLinkModel>();
    for (const link of links) {
      map.set(link.nodeKey, link);
    }
    return map;
  }, [links]);

  const gatewayById = useMemo(() => {
    const map = new Map<string, VizGatewayModel>();
    for (const gw of gateways) {
      map.set(gw.gatewayId, gw);
    }
    return map;
  }, [gateways]);

  const onlineNodeCount = useMemo(() => {
    let count = 0;
    for (const node of nodes) {
      if (node.status === "ONLINE") {
        count += 1;
      }
    }
    return count;
  }, [nodes]);

  // Stable deterministic ordering (gatewayId ASC, nodeId ASC) — NEVER auto-resorts on RX bursts
  const sortedNodes = useMemo(() => {
    return [...nodes].sort(
      (a, b) =>
        a.gatewayId.localeCompare(b.gatewayId) || a.nodeId - b.nodeId
    );
  }, [nodes]);

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedNodes.filter((node) => {
      if (statusFilter !== "ALL" && node.status !== statusFilter) {
        return false;
      }

      if (rfFilter !== "ALL") {
        if (rfFilter === "active-rx") {
          if (!activeRxNodeSet.has(node.nodeKey)) {
            return false;
          }
        } else {
          const rfTokens = resolveRssiQualityTokens(
            node.rssiDbm,
            node.rfStale,
            theme
          );
          if (rfTokens.tier !== rfFilter) {
            return false;
          }
        }
      }

      if (q.length > 0) {
        const matchesCode = node.nodeCode.toLowerCase().includes(q);
        const matchesName = node.name.toLowerCase().includes(q);
        const matchesGw = node.gatewayId.toLowerCase().includes(q);
        const matchesZone = (node.zoneName ?? "").toLowerCase().includes(q);
        if (!matchesCode && !matchesName && !matchesGw && !matchesZone) {
          return false;
        }
      }

      return true;
    });
  }, [sortedNodes, searchQuery, statusFilter, rfFilter, activeRxNodeSet, theme]);

  const selectedNode = useMemo(() => {
    if (!selection.selectedNodeKey) return null;
    return (
      nodes.find((n) => n.nodeKey === selection.selectedNodeKey) ?? null
    );
  }, [nodes, selection.selectedNodeKey]);

  // Auto-scroll selected row smoothly into view when a marker is clicked on the canvas
  useEffect(() => {
    const selectedKey = selection.selectedNodeKey;
    if (!selectedKey) return;
    const rowEl = rowRefs.current.get(selectedKey);
    if (!rowEl || typeof rowEl.scrollIntoView !== "function") return;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    rowEl.scrollIntoView({
      block: "nearest",
      behavior: prefersReducedMotion ? "auto" : "smooth",
    });
  }, [selection.selectedNodeKey]);

  const selectedLink = selectedNode
    ? linkByNodeKey.get(selectedNode.nodeKey) ?? null
    : null;
  const selectedGateway = selectedNode
    ? gatewayById.get(selectedNode.gatewayId) ?? null
    : null;

  return (
    <aside
      aria-label="Danh sách Node mạng thời gian thực"
      data-testid="viz-realtime-sidebar"
      data-theme-mode={theme}
      className={`${
        theme === "dark" ? "dark" : ""
      } w-full lg:w-[360px] xl:w-[400px] shrink-0 card-zero-shadow bg-surface text-text-primary flex flex-col overflow-hidden ${maxHeightClassName} ${className}`}
    >
      {/* Header + Lossless Telemetry Summary + Search & Filters */}
      <div className="p-3 border-b border-border bg-canvas/70 space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Activity
              className="w-4 h-4 text-interactive shrink-0"
              aria-hidden="true"
            />
            <span className="text-sm font-semibold text-text-primary truncate">
              Danh sách Node mạng
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[11px]">
            <span
              data-testid="viz-sidebar-count"
              className="px-1.5 py-0.5 rounded bg-surface border border-border text-text-primary font-medium"
              title="Số Node đang hiển thị / Tổng số Node"
            >
              {filteredNodes.length}/{nodes.length}
            </span>
            <span
              data-testid="viz-sidebar-online-count"
              className="px-1.5 py-0.5 rounded bg-surface border border-border text-state-active font-medium"
              title="Số Node trực tuyến (Backend xác nhận)"
            >
              {onlineNodeCount} ON
            </span>
            <span
              data-testid="viz-sidebar-packet-count"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface border border-border text-interactive font-semibold"
              title="Tổng số gói tin hợp lệ đã tiếp nhận (lossless)"
            >
              <Radio className="w-3 h-3" aria-hidden="true" />
              {telemetryStats.totalAcceptedPackets}
            </span>
          </div>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search
            className="w-3.5 h-3.5 text-text-secondary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            data-testid="viz-sidebar-search"
            aria-label="Tìm theo mã Node, tên, Gateway hoặc Zone"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm N-001, tên, Gateway, Zone..."
            className="w-full h-9 pl-8 pr-7 rounded-lg bg-surface border border-border text-xs text-text-primary placeholder:text-text-secondary/70 focus:outline-none focus:border-interactive"
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Xóa từ khóa tìm kiếm"
              className="w-5 h-5 rounded text-text-secondary hover:text-text-primary absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center justify-center cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Status & RF Quality Filters */}
        <div className="grid grid-cols-2 gap-1.5">
          <select
            data-testid="viz-sidebar-status-filter"
            aria-label="Lọc trạng thái kết nối Node"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as VizSidebarStatusFilter)
            }
            className="h-8 px-2 rounded-md bg-surface border border-border text-[11px] font-medium text-text-primary focus:outline-none focus:border-interactive cursor-pointer"
          >
            <option value="ALL">Trạng thái: Tất cả</option>
            <option value="ONLINE">ONLINE</option>
            <option value="WAITING">WAITING</option>
            <option value="HANDSHAKE_FAIL">HANDSHAKE_FAIL</option>
            <option value="OFFLINE">OFFLINE</option>
          </select>

          <select
            data-testid="viz-sidebar-rf-filter"
            aria-label="Lọc chất lượng tín hiệu RF"
            value={rfFilter}
            onChange={(e) =>
              setRfFilter(e.target.value as VizSidebarRfFilter)
            }
            className="h-8 px-2 rounded-md bg-surface border border-border text-[11px] font-medium text-text-primary focus:outline-none focus:border-interactive cursor-pointer"
          >
            <option value="ALL">RF: Tất cả</option>
            <option value="strong">Mạnh (≥ -85 dBm)</option>
            <option value="moderate">Trung bình (-85..-105)</option>
            <option value="weak">Yếu (&lt; -105 dBm)</option>
            <option value="stale">Dữ liệu cũ (STALE)</option>
            <option value="active-rx">Đang nhận gói (RX)</option>
          </select>
        </div>
      </div>

      {/* Deterministic 2-Line Industrial Telemetry Rows */}
      <div
        role="list"
        aria-label="Danh sách thiết bị Node"
        className="divide-y divide-border overflow-y-auto flex-1 min-h-0"
      >
        {filteredNodes.length === 0 ? (
          <div
            data-testid="viz-sidebar-empty"
            className="p-6 text-center text-xs text-text-secondary"
          >
            Không có Node nào phù hợp bộ lọc hiện tại.
          </div>
        ) : (
          filteredNodes.map((node) => {
            const link = linkByNodeKey.get(node.nodeKey);
            const statusTokens = resolveNodeStatusTokens(node.status, theme);
            const rfTokens = resolveRssiQualityTokens(
              node.rssiDbm,
              node.rfStale,
              theme
            );
            const rfBadgeText = formatRfTelemetryBadge(
              node.rssiDbm,
              node.snrDb,
              node.rfStale
            );
            const isSelected = selection.selectedNodeKey === node.nodeKey;
            const isHovered = selection.hoveredNodeKey === node.nodeKey;
            const isRxActive = activeRxNodeSet.has(node.nodeKey);
            const liveAcceptedMs =
              telemetryStats.lastAcceptedAtByNodeKey[node.nodeKey];
            const lastSeen = resolveDisplayLastSeen(
              node.lastSeenAt,
              liveAcceptedMs
            );

            // Fixed 2px left border prevents horizontal shift; subtle tonal background only
            const rowStateClass = isSelected
              ? "border-l-interactive bg-sidebar-selected/65"
              : isHovered
              ? "border-l-interactive/70 bg-canvas"
              : isRxActive
              ? "border-l-state-connected bg-canvas/50"
              : "border-l-transparent bg-surface hover:bg-canvas/60";

            return (
              <div
                key={node.nodeKey}
                ref={(el) => {
                  if (el) {
                    rowRefs.current.set(node.nodeKey, el);
                  } else {
                    rowRefs.current.delete(node.nodeKey);
                  }
                }}
                role="listitem"
                tabIndex={0}
                aria-selected={isSelected}
                data-testid={`viz-sidebar-row-${node.nodeKey}`}
                data-node-status={node.status}
                data-rx-active={isRxActive ? "true" : "false"}
                onMouseEnter={() => onHoverNode(node.nodeKey)}
                onMouseLeave={() => onHoverNode(null)}
                onClick={() =>
                  onSelectNode(isSelected ? null : node.nodeKey)
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectNode(isSelected ? null : node.nodeKey);
                  }
                }}
                className={`px-3 py-2 border-l-2 text-xs cursor-pointer transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-interactive ${rowStateClass}`}
              >
                {/* Line 1: Redundant Status Glyph + GW·Node + Name + 2D Distance + Focus Button */}
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <NodeStatusGlyph status={node.status} theme={theme} />
                    <span className="font-mono font-semibold text-text-primary tabular-nums shrink-0">
                      {node.gatewayId} · {node.nodeCode}
                    </span>
                    <span className="text-text-secondary truncate text-[11px]">
                      {node.name}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                    <span
                      data-testid={`viz-sidebar-distance-${node.nodeKey}`}
                      className="text-[11px] font-medium text-text-primary min-w-[44px] text-right"
                      title="Khoảng cách 2D hiệu chuẩn tới Gateway"
                    >
                      {link?.distanceLabel ?? "—"}
                    </span>
                    <button
                      type="button"
                      data-testid={`viz-sidebar-focus-${node.nodeKey}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusNode(node.nodeKey);
                      }}
                      title={`Định vị ${node.nodeCode} trên bản đồ`}
                      aria-label={`Định vị ${node.nodeCode} trên bản đồ`}
                      className="w-6 h-6 rounded border border-border bg-surface hover:border-interactive text-text-secondary hover:text-interactive flex items-center justify-center cursor-pointer shrink-0"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Line 2: Zone + Status + 0.0-safe RF + Last Seen + Reserved Fixed-Width RX Chip */}
                <div className="flex items-center justify-between gap-1.5 mt-1 text-[11px] text-text-secondary min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="px-1.5 py-0.2 rounded bg-canvas border border-border text-[10px] text-text-secondary truncate max-w-[92px]">
                      {node.zoneName ?? "Chưa phân vùng"}
                    </span>
                    <span
                      className="font-medium shrink-0 text-[10px]"
                      style={{ color: statusTokens.primaryColor }}
                    >
                      {statusTokens.labelVi}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[10px]">
                    <span
                      className="inline-flex items-center gap-1 truncate max-w-[126px]"
                      title={`RF (${rfTokens.labelVi}): ${rfBadgeText}`}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: rfTokens.color }}
                        aria-hidden="true"
                      />
                      <span className="text-text-primary truncate">
                        {rfBadgeText}
                      </span>
                    </span>

                    <span
                      className="text-text-secondary shrink-0"
                      title={
                        lastSeen.isFromLiveRx
                          ? "Thời điểm tiếp nhận gói mới nhất (Live RX)"
                          : "Thời điểm cập nhật gần nhất từ máy chủ"
                      }
                    >
                      {lastSeen.label}
                    </span>

                    {/* Fixed-width 42px slot guarantees 0.0px layout shift on RX bursts */}
                    <span className="w-[42px] shrink-0 flex justify-end">
                      {isRxActive ? (
                        <span
                          data-testid={`viz-sidebar-rx-${node.nodeKey}`}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded border border-interactive/50 bg-sidebar-selected text-interactive font-sans font-semibold text-[9px] leading-tight"
                          title="Hoạt động nhận gói gần đây (trong 10 giây)"
                        >
                          <Radio className="w-2.5 h-2.5" aria-hidden="true" />
                          RX
                        </span>
                      ) : (
                        <span
                          aria-hidden="true"
                          className="inline-block w-[42px] h-[16px]"
                        />
                      )}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Pinned Inline Selected Device Inspector Card (Compact W7-06 Height Budget) */}
      {selectedNode && (
        <div
          data-testid="viz-sidebar-inspector"
          className="border-t border-border bg-canvas/85 px-2.5 py-2 space-y-1.5 shrink-0"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <NodeStatusGlyph status={selectedNode.status} theme={theme} />
              <div className="min-w-0 leading-tight">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono font-semibold text-xs text-text-primary tabular-nums">
                    {selectedNode.gatewayId} · {selectedNode.nodeCode}
                  </span>
                  <span
                    className="text-[10px] font-medium"
                    style={{
                      color: resolveNodeStatusTokens(selectedNode.status, theme)
                        .primaryColor,
                    }}
                  >
                    ({resolveNodeStatusTokens(selectedNode.status, theme).labelVi})
                  </span>
                </div>
                <p className="text-[10px] text-text-secondary truncate">
                  {selectedNode.name}
                  {selectedNode.zoneName ? ` · ${selectedNode.zoneName}` : ""}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => onFocusNode(selectedNode.nodeKey)}
                title="Định vị trên bản đồ"
                aria-label={`Định vị ${selectedNode.nodeCode} trên bản đồ`}
                className="w-6 h-6 rounded border border-border bg-surface hover:border-interactive text-text-secondary hover:text-interactive flex items-center justify-center cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                data-testid="viz-sidebar-inspector-close"
                onClick={() => onSelectNode(null)}
                title="Đóng bảng chi tiết"
                aria-label="Đóng bảng chi tiết thiết bị"
                className="w-6 h-6 rounded border border-border bg-surface hover:border-interactive text-text-secondary hover:text-text-primary flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Dense 3-Column Telemetry Grid + Inline RF Strip (tabular-nums, explicit '—') */}
          <div className="grid grid-cols-3 gap-x-2 gap-y-1 text-[10.5px] leading-tight bg-surface border border-border rounded-lg px-2 py-1.5">
            <div className="min-w-0">
              <div className="text-[9.5px] text-text-secondary">Gateway</div>
              <div className="font-mono font-medium text-text-primary truncate">
                {selectedNode.gatewayId}
                {selectedGateway
                  ? ` · ${selectedGateway.online ? "ON" : "OFF"}`
                  : ""}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[9.5px] text-text-secondary">
                Khoảng cách 2D
              </div>
              <div className="font-mono font-medium text-text-primary tabular-nums truncate">
                {selectedLink?.distanceLabel ?? "—"}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[9.5px] text-text-secondary flex items-center gap-0.5">
                <Battery className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                <span>Pin</span>
              </div>
              <div className="font-mono font-medium text-text-primary tabular-nums truncate">
                {formatBatteryMv(selectedNode.batteryMv)}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[9.5px] text-text-secondary">MAC</div>
              <div
                className="font-mono font-medium text-text-primary tabular-nums truncate"
                title={selectedNode.deviceMac ?? "—"}
              >
                {selectedNode.deviceMac ?? "—"}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[9.5px] text-text-secondary flex items-center gap-0.5">
                <MapPin className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                <span>Tọa độ</span>
              </div>
              <div className="font-mono font-medium text-text-primary tabular-nums truncate">
                ({selectedNode.xNorm.toFixed(2)}, {selectedNode.yNorm.toFixed(2)})
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[9.5px] text-text-secondary">Gói RX</div>
              <div className="font-mono font-medium text-text-primary tabular-nums truncate">
                {formatClockTimeFromMs(
                  telemetryStats.lastAcceptedAtByNodeKey[selectedNode.nodeKey]
                )}
              </div>
            </div>

            <div className="col-span-3 flex items-center justify-between gap-2 pt-1 mt-0.5 border-t border-border/70">
              <div className="flex items-center gap-1 min-w-0 font-mono font-medium text-text-primary tabular-nums">
                <Signal
                  className="w-3 h-3 text-text-secondary shrink-0"
                  aria-hidden="true"
                />
                <span className="truncate">
                  {formatRfTelemetryBadge(
                    selectedNode.rssiDbm,
                    selectedNode.snrDb,
                    selectedNode.rfStale
                  )}
                </span>
              </div>
              <span
                className="text-[10px] font-sans font-semibold shrink-0"
                style={{
                  color: resolveRssiQualityTokens(
                    selectedNode.rssiDbm,
                    selectedNode.rfStale,
                    theme
                  ).color,
                }}
              >
                {selectedNode.rfStale
                  ? "STALE (Cũ)"
                  : resolveRssiQualityTokens(
                      selectedNode.rssiDbm,
                      selectedNode.rfStale,
                      theme
                    ).labelVi}
              </span>
            </div>
          </div>

          {/* Optional Compact Inline Status Switch for Preview Verification */}
          {onChangeNodeStatus && (
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-medium text-text-secondary shrink-0">
                Trạng thái
              </span>
              <div className="grid grid-cols-4 gap-1 flex-1 min-w-0">
                {PREVIEW_STATUS_OPTIONS.map((st) => {
                  const active = selectedNode.status === st;
                  const shortLabel =
                    st === "HANDSHAKE_FAIL" ? "HS_FAIL" : st;
                  return (
                    <button
                      key={st}
                      type="button"
                      data-testid={`viz-inspector-status-${st}`}
                      onClick={() =>
                        onChangeNodeStatus(selectedNode.nodeKey, st)
                      }
                      className={`h-6 px-1 rounded border text-[10px] font-mono font-medium cursor-pointer transition-colors ${
                        active
                          ? "border-interactive bg-sidebar-selected text-interactive font-semibold"
                          : "border-border bg-surface text-text-secondary hover:text-text-primary hover:border-interactive/60"
                      }`}
                    >
                      {shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {onNavigateNodeDetail && (
            <button
              type="button"
              data-testid="viz-sidebar-inspector-detail"
              onClick={() =>
                onNavigateNodeDetail(
                  selectedNode.gatewayId,
                  selectedNode.nodeId
                )
              }
              className="w-full h-7 px-2 rounded-lg border border-border bg-surface hover:border-interactive text-[11px] font-medium text-text-primary hover:text-interactive inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>Xem trang chi tiết Node</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </aside>
  );
};
