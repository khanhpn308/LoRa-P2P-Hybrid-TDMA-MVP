"use client";

import React, { useState, useMemo, useCallback, useId, useRef } from "react";
import { Activity, TrendingUp } from "lucide-react";
import {
  DENSE_SERIES_THRESHOLD,
  toTimestampMs,
  sortTimeSeriesPoints,
  computeTimeSeriesStats,
  mapTimestampToX,
  buildXAxisTicks,
  downsampleMinMax,
  findNearestPointByX,
  type TimeSeriesPoint,
} from "./timeSeriesMath";

export type { TimeSeriesPoint };

interface TimeSeriesChartProps {
  title?: string;
  description?: string;
  data: TimeSeriesPoint[];
  totalCount?: number;
  unit?: string;
  height?: number;
  emptyMessage?: string;
}

interface PlottedPoint extends TimeSeriesPoint {
  x: number;
  y: number;
}

export function TimeSeriesChart({
  title = "Biểu đồ biến thiên sự kiện cảm biến",
  description = "Theo dõi chuỗi giá trị cảm biến theo thời gian từ các bản tin UP_EVENT",
  data = [],
  totalCount,
  unit = "",
  height = 240,
  emptyMessage = "Chưa có dữ liệu sự kiện nào được ghi nhận cho thiết bị này.",
}: TimeSeriesChartProps) {
  const gradientId = useId();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoveredKey, setHoveredKey] = useState<{
    id: string | number;
    timestamp: string | Date | number;
  } | null>(null);

  // Sort entire loaded dataset chronologically
  const sortedData = useMemo(() => sortTimeSeriesPoints(data), [data]);

  // Compute full-dataset KPIs & scale bounds before any downsampling
  const stats = useMemo(
    () => computeTimeSeriesStats(sortedData),
    [sortedData]
  );

  const isDense = sortedData.length > DENSE_SERIES_THRESHOLD;

  const plottedData = useMemo(
    () =>
      isDense
        ? downsampleMinMax(sortedData, DENSE_SERIES_THRESHOLD)
        : sortedData,
    [isDense, sortedData]
  );

  const effectiveTotal =
    typeof totalCount === "number" && totalCount >= 0
      ? Math.max(totalCount, stats.total)
      : stats.total;
  const eventCountBadge =
    effectiveTotal > stats.total
      ? `Hiển thị ${stats.total} / ${effectiveTotal} sự kiện gần nhất`
      : `${effectiveTotal} sự kiện`;

  // Chart Dimensions
  const svgWidth = 800;
  const svgHeight = height;
  const padLeft = 55;
  const padRight = 30;
  const padTop = 25;
  const padBottom = 35;
  const plotWidth = svgWidth - padLeft - padRight;
  const plotHeight = svgHeight - padTop - padBottom;

  const getY = useCallback(
    (val: number) => {
      const range = stats.max - stats.min;
      if (range === 0) return padTop + plotHeight / 2;
      const normalized = (val - stats.min) / range;
      return padTop + plotHeight - normalized * plotHeight;
    },
    [stats.max, stats.min, padTop, plotHeight]
  );

  // Generate SVG path points positioned proportionally by real timestamp
  const points: PlottedPoint[] = useMemo(() => {
    return plottedData.map((d) => ({
      ...d,
      x: mapTimestampToX(
        toTimestampMs(d.timestamp),
        stats.minTsMs,
        stats.maxTsMs,
        padLeft,
        plotWidth
      ),
      y: getY(d.value),
    }));
  }, [plottedData, stats.minTsMs, stats.maxTsMs, padLeft, plotWidth, getY]);

  // Resolve active hovered point from current points to avoid stale tooltips after filter switches
  const activeHovered: PlottedPoint | null = useMemo(() => {
    if (!hoveredKey) return null;
    return (
      points.find(
        (pt) =>
          pt.id === hoveredKey.id && pt.timestamp === hoveredKey.timestamp
      ) ?? null
    );
  }, [hoveredKey, points]);

  // Generate SVG path string (d="M ... L ...")
  const linePath = useMemo(() => {
    if (points.length === 0) return "";
    return points.reduce((acc, p, i) => {
      return i === 0 ? `M ${p.x} ${p.y}` : `${acc} L ${p.x} ${p.y}`;
    }, "");
  }, [points]);

  // Generate Area fill path
  const areaPath = useMemo(() => {
    if (points.length === 0) return "";
    const firstX = points[0].x;
    const lastX = points[points.length - 1].x;
    const bottomY = padTop + plotHeight;
    return `${linePath} L ${lastX} ${bottomY} L ${firstX} ${bottomY} Z`;
  }, [points, linePath, plotHeight, padTop]);

  // Horizontal Grid Lines
  const gridTicks = 4;
  const yTicks = useMemo(() => {
    const ticks = [];
    const step = (stats.max - stats.min) / gridTicks;
    for (let i = 0; i <= gridTicks; i++) {
      const val = Math.round(stats.min + step * i);
      const y = getY(val);
      ticks.push({ val, y });
    }
    return ticks;
  }, [stats.max, stats.min, getY]);

  // Adaptive evenly-spaced X-Axis ticks (HH:mm:ss for <=24h, dd/MM HH:mm for >24h)
  const xTicks = useMemo(() => {
    if (sortedData.length === 0) return [];
    return buildXAxisTicks(stats.minTsMs, stats.maxTsMs, padLeft, plotWidth, 5);
  }, [sortedData.length, stats.minTsMs, stats.maxTsMs, padLeft, plotWidth]);

  const getSeverityColor = (severity?: string) => {
    switch (severity) {
      case "P0_EMERGENCY":
        return "#f43f5e"; // rose-500
      case "P1_HIGH":
        return "#f59e0b"; // amber-500
      case "P2_MEDIUM":
        return "#3b82f6"; // blue-500
      default:
        return "#10b981"; // emerald-500
    }
  };

  const handleDenseMouseMove = useCallback(
    (e: React.MouseEvent<SVGRectElement>) => {
      const svgEl = svgRef.current;
      if (!svgEl || points.length === 0) return;
      const rect = svgEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((e.clientX - rect.left) / rect.width) * svgWidth;
      const nearest = findNearestPointByX(points, svgX);
      if (nearest) {
        setHoveredKey({ id: nearest.id, timestamp: nearest.timestamp });
      }
    },
    [points, svgWidth]
  );

  const handleHoverClear = useCallback(() => {
    setHoveredKey(null);
  }, []);

  return (
    <section className="bg-chrome rounded-lg border border-border">
      {/* Header & KPI Summary */}
      <div className="p-5 pb-3 border-b border-border flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-t-lg">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded bg-interactive/10 text-interactive flex items-center justify-center shrink-0">
            <TrendingUp className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-text-primary">{title}</h2>
            <p className="text-xs text-text-secondary mt-0.5">{description}</p>
          </div>
        </div>

        {/* Realtime KPI Badges */}
        {sortedData.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="px-2.5 py-1 rounded bg-canvas border border-border">
              <span className="text-text-secondary mr-1.5">Mới nhất:</span>
              <strong className="font-mono text-text-primary">
                {stats.latest} {unit}
              </strong>
            </div>
            <div className="px-2.5 py-1 rounded bg-canvas border border-border">
              <span className="text-text-secondary mr-1.5">Đỉnh:</span>
              <strong className="font-mono text-state-critical">
                {stats.rawMax} {unit}
              </strong>
            </div>
            <div className="px-2.5 py-1 rounded bg-canvas border border-border">
              <span className="text-text-secondary mr-1.5">Đáy:</span>
              <strong className="font-mono text-text-primary">
                {stats.rawMin} {unit}
              </strong>
            </div>
            <div className="px-2.5 py-1 rounded bg-interactive/10 border border-interactive/20 text-interactive font-medium">
              <span>{eventCountBadge}</span>
            </div>
          </div>
        )}
      </div>

      {/* Main Chart Canvas Area */}
      <div className="relative p-4 w-full select-none">
        {sortedData.length === 0 ? (
          <div className="h-44 flex flex-col items-center justify-center text-center px-4">
            <Activity className="w-8 h-8 text-text-secondary/40 mb-2" />
            <p className="text-sm font-medium text-text-secondary">{emptyMessage}</p>
            <span className="text-xs text-text-secondary/60 mt-1">
              Hệ thống sẽ cập nhật tự động khi có gói tin UP_EVENT gửi lên từ nút cảm biến.
            </span>
          </div>
        ) : (
          <div className="relative w-full overflow-x-auto">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full h-auto min-w-[580px] overflow-visible"
            >
              <defs>
                {/* Gradient area fill */}
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2563eb" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="#2563eb" stopOpacity="0.0" />
                </linearGradient>
              </defs>

              {/* Grid Lines & Y-Axis Labels */}
              {yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={padLeft}
                    y1={tick.y}
                    x2={svgWidth - padRight}
                    y2={tick.y}
                    stroke="currentColor"
                    className="text-border"
                    strokeDasharray="4 4"
                    strokeWidth="1"
                  />
                  <text
                    x={padLeft - 10}
                    y={tick.y + 4}
                    textAnchor="end"
                    className="text-[11px] font-mono fill-current text-text-secondary/80"
                  >
                    {tick.val}
                  </text>
                </g>
              ))}

              {/* Bottom Baseline */}
              <line
                x1={padLeft}
                y1={padTop + plotHeight}
                x2={svgWidth - padRight}
                y2={padTop + plotHeight}
                stroke="currentColor"
                className="text-border"
                strokeWidth="1.5"
              />

              {/* Area Fill */}
              {areaPath && (
                <path d={areaPath} fill={`url(#${gradientId})`} />
              )}

              {/* Main Trend Line */}
              {linePath && (
                <path
                  d={linePath}
                  fill="none"
                  stroke="#3b82f6"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Data Points: Sparse discrete markers vs Dense interactive overlay */}
              {!isDense ? (
                points.map((pt) => {
                  const color = getSeverityColor(pt.severity);
                  const isHovered =
                    activeHovered?.id === pt.id &&
                    activeHovered?.timestamp === pt.timestamp;
                  return (
                    <g
                      key={pt.id}
                      className="cursor-pointer transition-transform"
                      onMouseEnter={() => {
                        setHoveredKey({ id: pt.id, timestamp: pt.timestamp });
                      }}
                      onMouseLeave={handleHoverClear}
                    >
                      {/* Expanded invisible hit target for easier hover */}
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r="14"
                        fill="transparent"
                        className="cursor-pointer"
                      />
                      {/* Hover Pulse Ring */}
                      {isHovered && (
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r="10"
                          fill={color}
                          opacity="0.25"
                        />
                      )}
                      {/* Outer Circle */}
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={isHovered ? "6" : "4.5"}
                        fill="var(--surface, #0f172a)"
                        stroke={color}
                        strokeWidth="2.5"
                      />
                      {/* Inner Center Dot */}
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={isHovered ? "3" : "2"}
                        fill={color}
                      />
                    </g>
                  );
                })
              ) : (
                <g>
                  {activeHovered && (
                    <g pointerEvents="none">
                      <line
                        x1={activeHovered.x}
                        y1={padTop}
                        x2={activeHovered.x}
                        y2={padTop + plotHeight}
                        stroke="currentColor"
                        className="text-interactive/50"
                        strokeDasharray="3 3"
                        strokeWidth="1"
                      />
                      <circle
                        cx={activeHovered.x}
                        cy={activeHovered.y}
                        r="10"
                        fill={getSeverityColor(activeHovered.severity)}
                        opacity="0.25"
                      />
                      <circle
                        cx={activeHovered.x}
                        cy={activeHovered.y}
                        r="5.5"
                        fill="var(--surface, #0f172a)"
                        stroke={getSeverityColor(activeHovered.severity)}
                        strokeWidth="2.5"
                      />
                      <circle
                        cx={activeHovered.x}
                        cy={activeHovered.y}
                        r="2.5"
                        fill={getSeverityColor(activeHovered.severity)}
                      />
                    </g>
                  )}
                  <rect
                    x={padLeft}
                    y={padTop}
                    width={plotWidth}
                    height={plotHeight}
                    fill="transparent"
                    className="cursor-crosshair"
                    onMouseMove={handleDenseMouseMove}
                    onMouseLeave={handleHoverClear}
                  />
                </g>
              )}

              {/* Adaptive Evenly-Spaced Time Labels on X-Axis */}
              {xTicks.map((tick, idx) => {
                let textAnchor: "start" | "middle" | "end" = "middle";
                if (xTicks.length > 1) {
                  if (idx === 0) {
                    textAnchor = "start";
                  } else if (idx === xTicks.length - 1) {
                    textAnchor = "end";
                  }
                }

                return (
                  <text
                    key={`${tick.timestampMs}-${idx}`}
                    x={tick.x}
                    y={svgHeight - 8}
                    textAnchor={textAnchor}
                    className="text-[10px] font-mono fill-current text-text-secondary/70"
                  >
                    {tick.label}
                  </text>
                );
              })}
            </svg>

            {/* Floating Tooltip */}
            {activeHovered && (() => {
              const xRatio = activeHovered.x / svgWidth;
              const yRatio = activeHovered.y / svgHeight;
              const isUpper = yRatio < 0.45;

              let xTranslate = "-50%";
              if (xRatio < 0.15) {
                xTranslate = "0%";
              } else if (xRatio > 0.85) {
                xTranslate = "-100%";
              }

              const yTranslate = isUpper ? "14px" : "calc(-100% - 14px)";
              const displayUnit = (activeHovered.unit || unit || "").trim();

              return (
                <div
                  className="absolute pointer-events-none z-50 bg-slate-900/95 backdrop-blur-sm text-white rounded-lg p-2.5 text-xs shadow-2xl border border-slate-700 min-w-[170px]"
                  style={{
                    left: `${xRatio * 100}%`,
                    top: `${yRatio * 100}%`,
                    transform: `translate(${xTranslate}, ${yTranslate})`,
                  }}
                >
                  <div className="font-semibold text-slate-100 flex items-center justify-between gap-2 border-b border-slate-800 pb-1 mb-1.5">
                    <span>{activeHovered.name || `Sự kiện #${activeHovered.id}`}</span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{
                        backgroundColor: `${getSeverityColor(activeHovered.severity)}22`,
                        color: getSeverityColor(activeHovered.severity),
                      }}
                    >
                      {activeHovered.severity || "NORMAL"}
                    </span>
                  </div>
                  <div className="flex justify-between items-center text-slate-300 py-0.5">
                    <span className="text-slate-400">Giá trị đo:</span>
                    <span className="font-mono font-bold text-white text-sm">
                      {activeHovered.value} {displayUnit}
                    </span>
                  </div>
                  {activeHovered.code !== undefined && (
                    <div className="flex justify-between items-center text-slate-300 py-0.5">
                      <span className="text-slate-400">Mã vi phạm:</span>
                      <span className="font-mono text-slate-200">
                        0x{activeHovered.code.toString(16).padStart(2, "0").toUpperCase()}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between items-center text-slate-400 text-[10px] pt-1 mt-1 border-t border-slate-800/80">
                    <span>Thời gian:</span>
                    <span className="font-mono">
                      {new Date(activeHovered.timestamp).toLocaleString("vi-VN")}
                    </span>
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </div>
    </section>
  );
}
