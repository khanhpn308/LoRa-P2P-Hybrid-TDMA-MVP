"use client";

import React, { useMemo, useState } from "react";
import { BarChart3, ChevronDown, ChevronUp, Download } from "lucide-react";
import type { NodeSummary } from "@/types/api";
import type {
  GatewayPlacement,
  NodePlacement,
  RfScatterPoint,
  SpatialMap,
  SpatialZone,
} from "@/types/spatial";
import {
  buildRfScatterPoints,
  buildRfSpatialSampleRows,
  computeZoneRfStats,
  exportSpatialRfCsv,
  exportSpatialRfJson,
} from "@/lib/spatial/rfAnalytics";
import { formatNodeCode } from "@/lib/spatial/navigation";

export interface RfAnalyticsPanelProps {
  map: SpatialMap;
  zones: readonly SpatialZone[];
  gatewayPlacements: readonly GatewayPlacement[];
  nodePlacements: readonly NodePlacement[];
  nodes: readonly NodeSummary[];
  selectedGatewayFilter: string;
  selectedZoneFilter: string;
  isDemoMode: boolean;
  onNodeClick: (gatewayId: string, nodeId: number) => void;
}

interface ScatterChartProps {
  testId: string;
  pointTestIdPrefix: string;
  title: string;
  yLabel: string;
  unit: string;
  points: readonly RfScatterPoint[];
  valueSelector: (pt: RfScatterPoint) => number | null;
  defaultYMin: number;
  defaultYMax: number;
  onNodeClick: (gatewayId: string, nodeId: number) => void;
}

const PureSvgScatterChart: React.FC<ScatterChartProps> = ({
  testId,
  pointTestIdPrefix,
  title,
  yLabel,
  unit,
  points,
  valueSelector,
  defaultYMin,
  defaultYMax,
  onNodeClick,
}) => {
  const [hovered, setHovered] = useState<RfScatterPoint | null>(null);

  const validPoints = useMemo(
    () =>
      points.filter((pt) => {
        const v = valueSelector(pt);
        return typeof v === "number" && Number.isFinite(v);
      }),
    [points, valueSelector]
  );

  const svgW = 520;
  const svgH = 230;
  const padL = 52;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const maxDist = Math.max(
    10,
    ...validPoints.map((p) => p.distance_2d_m)
  ) * 1.1;

  const yVals = validPoints.map((p) => valueSelector(p) as number);
  const yMin = yVals.length > 0 ? Math.min(defaultYMin, Math.floor(Math.min(...yVals) - 2)) : defaultYMin;
  const yMax = yVals.length > 0 ? Math.max(defaultYMax, Math.ceil(Math.max(...yVals) + 2)) : defaultYMax;
  const ySpan = Math.max(1, yMax - yMin);

  const toX = (dist: number) => padL + (dist / maxDist) * plotW;
  const toY = (val: number) => padT + plotH - ((val - yMin) / ySpan) * plotH;

  const yTicks = 4;
  const xTicks = 4;

  return (
    <div className="p-3 rounded-lg border border-border bg-canvas/40 space-y-2 min-w-0">
      <div className="flex items-center justify-between gap-2 text-xs min-h-[20px] whitespace-nowrap overflow-hidden">
        <span className="font-semibold text-text-primary truncate">{title}</span>
        {hovered ? (
          <span className="font-mono tabular-nums text-[11px] text-interactive truncate">
            {hovered.gateway_id}·{formatNodeCode(hovered.node_id)} |{" "}
            {hovered.distance_2d_m.toFixed(1)} m |{" "}
            {(valueSelector(hovered) as number).toFixed(1)} {unit}
          </span>
        ) : (
          <span className="text-[11px] text-text-secondary">
            {validPoints.length} điểm hợp lệ
          </span>
        )}
      </div>

      {validPoints.length === 0 ? (
        <div className="h-[190px] flex items-center justify-center text-xs text-text-secondary text-center px-4">
          Cần bản đồ đã hiệu chuẩn VALID và Node có dữ liệu RF + vị trí hợp lệ để vẽ biểu đồ.
        </div>
      ) : (
        <svg
          data-testid={testId}
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="w-full h-auto block"
        >
          {/* Grid & Axes */}
          {Array.from({ length: yTicks + 1 }, (_, i) => {
            const val = yMin + (i / yTicks) * ySpan;
            const y = toY(val);
            return (
              <g key={`yt-${i}`}>
                <line
                  x1={padL}
                  y1={y}
                  x2={svgW - padR}
                  y2={y}
                  stroke="var(--color-border)"
                  strokeDasharray="3 3"
                />
                <text
                  x={padL - 6}
                  y={y + 3}
                  textAnchor="end"
                  fill="var(--color-text-secondary)"
                  fontSize={10}
                  fontFamily="Inter, Arial, sans-serif"
                >
                  {val.toFixed(0)}
                </text>
              </g>
            );
          })}

          {Array.from({ length: xTicks + 1 }, (_, i) => {
            const d = (i / xTicks) * maxDist;
            const x = toX(d);
            return (
              <g key={`xt-${i}`}>
                <line
                  x1={x}
                  y1={padT}
                  x2={x}
                  y2={svgH - padB}
                  stroke="var(--color-border)"
                  strokeOpacity={0.5}
                />
                <text
                  x={x}
                  y={svgH - padB + 14}
                  textAnchor="middle"
                  fill="var(--color-text-secondary)"
                  fontSize={10}
                  fontFamily="Inter, Arial, sans-serif"
                >
                  {d.toFixed(0)} m
                </text>
              </g>
            );
          })}

          <text
            x={padL}
            y={12}
            fill="var(--color-text-secondary)"
            fontSize={10}
            fontFamily="Inter, Arial, sans-serif"
          >
            {yLabel}
          </text>

          {/* Clickable Plotted Scatter Circles -> Direct Node Detail (DEC-R0-09) */}
          {validPoints.map((pt) => {
            const val = valueSelector(pt) as number;
            const cx = toX(pt.distance_2d_m);
            const cy = toY(val);
            const isHov =
              hovered?.gateway_id === pt.gateway_id && hovered?.node_id === pt.node_id;

            return (
              <circle
                key={`${pt.gateway_id}:${pt.node_id}`}
                role="link"
                tabIndex={0}
                data-testid={`${pointTestIdPrefix}-${pt.gateway_id}-${pt.node_id}`}
                data-distance-m={pt.distance_2d_m.toFixed(2)}
                data-value={val.toFixed(2)}
                aria-label={`${pt.gateway_id} ${formatNodeCode(pt.node_id)}: ${pt.distance_2d_m.toFixed(1)} m, ${val.toFixed(1)} ${unit}`}
                cx={cx}
                cy={cy}
                r={isHov ? 7 : 5.5}
                fill={pt.rf_stale ? "var(--color-surface)" : "var(--color-interactive)"}
                fillOpacity={pt.rf_stale ? 1 : 0.85}
                stroke={pt.rf_stale ? "var(--color-state-warning)" : "var(--color-interactive)"}
                strokeWidth={pt.rf_stale ? 2 : 1.5}
                strokeDasharray={pt.rf_stale ? "2 2" : undefined}
                onMouseEnter={() => setHovered(pt)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => onNodeClick(pt.gateway_id, pt.node_id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onNodeClick(pt.gateway_id, pt.node_id);
                  }
                }}
                className="cursor-pointer focus:outline-none"
              >
                <title>{`${pt.gateway_id} · ${formatNodeCode(pt.node_id)} | ${pt.distance_2d_m.toFixed(1)} m | ${val.toFixed(1)} ${unit}${pt.rf_stale ? " (STALE)" : ""}`}</title>
              </circle>
            );
          })}
        </svg>
      )}
    </div>
  );
};

function triggerDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function fmtStat(v: number | null, decimals = 1): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return v.toFixed(decimals);
}

/**
 * Collapsible Pure-SVG RF Analytics & Provenance-Complete CSV/JSON Export Card (REQ-RFA-01).
 */
export const RfAnalyticsPanel: React.FC<RfAnalyticsPanelProps> = ({
  map,
  zones,
  gatewayPlacements,
  nodePlacements,
  nodes,
  selectedGatewayFilter,
  selectedZoneFilter,
  isDemoMode,
  onNodeClick,
}) => {
  const [expanded, setExpanded] = useState<boolean>(true);
  const [includeStale, setIncludeStale] = useState<boolean>(true);

  const scatterPoints = useMemo(
    () =>
      buildRfScatterPoints(map, zones, gatewayPlacements, nodePlacements, nodes, {
        includeStale,
        gatewayId: selectedGatewayFilter === "ALL" ? null : selectedGatewayFilter,
        zoneId: selectedZoneFilter === "ALL" ? null : selectedZoneFilter,
      }),
    [
      gatewayPlacements,
      includeStale,
      map,
      nodePlacements,
      nodes,
      selectedGatewayFilter,
      selectedZoneFilter,
      zones,
    ]
  );

  const zoneStats = useMemo(
    () => computeZoneRfStats(map, zones, gatewayPlacements, nodePlacements, nodes),
    [gatewayPlacements, map, nodePlacements, nodes, zones]
  );

  const handleExportCsv = () => {
    if (isDemoMode) return;
    const rows = buildRfSpatialSampleRows(
      map,
      zones,
      gatewayPlacements,
      nodePlacements,
      nodes
    );
    const csv = exportSpatialRfCsv(rows);
    triggerDownload(csv, `spatial-rf-map-${map.map_id}.csv`, "text/csv;charset=utf-8");
  };

  const handleExportJson = () => {
    if (isDemoMode) return;
    const rows = buildRfSpatialSampleRows(
      map,
      zones,
      gatewayPlacements,
      nodePlacements,
      nodes
    );
    const json = exportSpatialRfJson(rows, { map_id: map.map_id, map_name: map.name });
    triggerDownload(json, `spatial-rf-map-${map.map_id}.json`, "application/json;charset=utf-8");
  };

  return (
    <section
      aria-label="Phân tích chất lượng RF theo khoảng cách và Zone"
      data-testid="rf-analytics-panel"
      className="card-zero-shadow overflow-hidden"
    >
      {/* Header */}
      <div className="px-4 py-3 bg-canvas/50 border-b border-border flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 text-sm font-semibold text-text-primary cursor-pointer"
        >
          <BarChart3 className="w-4 h-4 text-interactive shrink-0" />
          <span>Phân tích RF (RSSI / SNR theo khoảng cách & Zone)</span>
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-text-secondary" />
          ) : (
            <ChevronDown className="w-4 h-4 text-text-secondary" />
          )}
        </button>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-1.5 text-text-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="rf-include-stale-checkbox"
              checked={includeStale}
              onChange={(e) => setIncludeStale(e.target.checked)}
            />
            <span>Bao gồm dữ liệu cũ (Stale)</span>
          </label>

          <button
            type="button"
            data-testid="rf-export-csv-btn"
            disabled={isDemoMode}
            onClick={handleExportCsv}
            title={
              isDemoMode
                ? "Tắt xuất CSV trong chế độ Mô phỏng Demo để bảo vệ dữ liệu thực nghiệm"
                : "Xuất bộ dữ liệu RF 12 cột chuẩn CSV"
            }
            className="h-8 px-2.5 rounded-md border border-border bg-surface hover:bg-canvas disabled:opacity-50 text-text-primary font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-interactive" />
            <span>Xuất CSV</span>
          </button>

          <button
            type="button"
            data-testid="rf-export-json-btn"
            disabled={isDemoMode}
            onClick={handleExportJson}
            title={
              isDemoMode
                ? "Tắt xuất JSON trong chế độ Mô phỏng Demo"
                : "Xuất bộ dữ liệu RF chuẩn JSON"
            }
            className="h-8 px-2.5 rounded-md border border-border bg-surface hover:bg-canvas disabled:opacity-50 text-text-primary font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-interactive" />
            <span>Xuất JSON</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="p-4 space-y-4">
          {/* Two Side-by-Side Pure SVG Scatter Plots */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <PureSvgScatterChart
              testId="rf-scatter-rssi"
              pointTestIdPrefix="rf-scatter-rssi-point"
              title="RSSI (dBm) vs. Khoảng cách 2D (m)"
              yLabel="RSSI (dBm)"
              unit="dBm"
              points={scatterPoints}
              valueSelector={(pt) => pt.rssi_dbm}
              defaultYMin={-120}
              defaultYMax={-40}
              onNodeClick={onNodeClick}
            />
            <PureSvgScatterChart
              testId="rf-scatter-snr"
              pointTestIdPrefix="rf-scatter-snr-point"
              title="SNR (dB) vs. Khoảng cách 2D (m)"
              yLabel="SNR (dB)"
              unit="dB"
              points={scatterPoints}
              valueSelector={(pt) => pt.snr_db}
              defaultYMin={-12}
              defaultYMax={12}
              onNodeClick={onNodeClick}
            />
          </div>

          {/* Zone RF Summary Statistics Table */}
          <div className="overflow-x-auto border border-border rounded-lg">
            <table
              data-testid="zone-rf-stats-table"
              className="w-full text-left border-collapse text-xs min-w-[680px]"
            >
              <thead>
                <tr className="h-10 bg-canvas/60 border-b border-border text-text-secondary font-medium">
                  <th className="px-3 py-2">Zone</th>
                  <th className="px-3 py-2 text-right">Tổng Node</th>
                  <th className="px-3 py-2 text-right">Hợp lệ (Fresh)</th>
                  <th className="px-3 py-2 text-right">Cũ (Stale)</th>
                  <th className="px-3 py-2 text-right">Thiếu RF</th>
                  <th className="px-3 py-2 text-right">RSSI Min / TB / Trung vị (dBm)</th>
                  <th className="px-3 py-2 text-right">SNR Min / TB / Trung vị (dB)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {zoneStats.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-text-secondary">
                      Chưa có dữ liệu thống kê RF theo Zone trên bản đồ này.
                    </td>
                  </tr>
                ) : (
                  zoneStats.map((row) => (
                    <tr key={row.zone_id ?? "__UNZONED__"} className="h-11 hover:bg-canvas/40">
                      <td className="px-3 py-2 font-medium text-text-primary">{row.zone_name}</td>
                      <td className="px-3 py-2 text-right font-mono">{row.total_nodes}</td>
                      <td className="px-3 py-2 text-right font-mono text-state-active">
                        {row.valid_count}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-state-warning">
                        {row.stale_count}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-text-secondary">
                        {row.missing_count}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-text-primary">
                        {row.valid_count > 0
                          ? `${fmtStat(row.rssi_min_dbm)} / ${fmtStat(row.rssi_avg_dbm)} / ${fmtStat(row.rssi_median_dbm)}`
                          : "—"}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-text-primary">
                        {row.valid_count > 0
                          ? `${fmtStat(row.snr_min_db)} / ${fmtStat(row.snr_avg_db)} / ${fmtStat(row.snr_median_db)}`
                          : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};
