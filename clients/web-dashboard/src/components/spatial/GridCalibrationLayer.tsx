"use client";

import React from "react";
import type {
  NormalizedPoint,
  SpatialMap,
  ViewportFrame,
} from "@/types/spatial";
import {
  computeRulerMeasurement,
  computeScaleBar,
} from "@/lib/spatial/calibration";

export interface GridCalibrationLayerProps {
  map: SpatialMap;
  visible: boolean;
  opacity: number;
  viewportScale: number;
  isCalibrating: boolean;
  calibPointA: NormalizedPoint | null;
  calibPointB: NormalizedPoint | null;
  isMeasuring: boolean;
  rulerPointA: NormalizedPoint | null;
  rulerPointB: NormalizedPoint | null;
  cursorNormalized: NormalizedPoint | null;
}

/**
 * Layer 02 (z-20): Reference CAD Grid, 2-Point Calibration A-B Segment, and Ephemeral Ruler P1-P2.
 */
export const GridCalibrationLayer: React.FC<GridCalibrationLayerProps> = ({
  map,
  visible,
  opacity,
  viewportScale,
  isCalibrating,
  calibPointA,
  calibPointB,
  isMeasuring,
  rulerPointA,
  rulerPointB,
  cursorNormalized,
}) => {
  if (map.image_width_px < 1 || map.image_height_px < 1) {
    return null;
  }

  const w = map.image_width_px;
  const h = map.image_height_px;
  const invScale = Math.max(0.25, 1 / Math.max(viewportScale, 0.5));
  const strokeUnit = Math.max(1, (w / 700) * 1.4 * invScale);
  const handleR = Math.max(4, (w / 700) * 6 * invScale);
  const fontSize = Math.max(10, (w / 700) * 11 * invScale);

  // Build subtle 10-division CAD reference grid lines
  const gridCols = 10;
  const gridRows = Math.max(4, Math.round((h / w) * gridCols));

  const effectiveCalibA = isCalibrating ? calibPointA : map.calibration?.point_a ?? null;
  const effectiveCalibB = isCalibrating
    ? calibPointB ?? (calibPointA ? cursorNormalized : null)
    : map.calibration?.point_b ?? null;

  const effectiveRulerB = isMeasuring ? rulerPointB ?? (rulerPointA ? cursorNormalized : null) : null;
  const rulerMeasurement =
    isMeasuring && rulerPointA && effectiveRulerB
      ? computeRulerMeasurement(map, rulerPointA, effectiveRulerB)
      : null;

  return (
    <svg
      data-testid="layer-02-grid-calibration"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="w-full h-full pointer-events-none select-none overflow-visible"
    >
      {/* Subtle CAD Reference Grid */}
      {visible && (
        <g stroke="var(--color-border)" strokeOpacity={opacity} strokeWidth={strokeUnit * 0.7}>
          {Array.from({ length: gridCols - 1 }, (_, i) => {
            const x = ((i + 1) / gridCols) * w;
            return <line key={`vx-${i}`} x1={x} y1={0} x2={x} y2={h} />;
          })}
          {Array.from({ length: gridRows - 1 }, (_, i) => {
            const y = ((i + 1) / gridRows) * h;
            return <line key={`hy-${i}`} x1={0} y1={y} x2={w} y2={y} />;
          })}
        </g>
      )}

      {/* Calibration A-B Line */}
      {(visible || isCalibrating) && effectiveCalibA && (
        <g data-testid="calibration-segment">
          {effectiveCalibB && (
            <>
              <line
                x1={effectiveCalibA.x_norm * w}
                y1={effectiveCalibA.y_norm * h}
                x2={effectiveCalibB.x_norm * w}
                y2={effectiveCalibB.y_norm * h}
                stroke={isCalibrating ? "var(--color-interactive)" : "var(--color-state-warning)"}
                strokeWidth={strokeUnit * (isCalibrating ? 2.0 : 1.3)}
                strokeDasharray={isCalibrating ? undefined : `${strokeUnit * 4} ${strokeUnit * 3}`}
              />
              <circle
                cx={effectiveCalibB.x_norm * w}
                cy={effectiveCalibB.y_norm * h}
                r={handleR}
                fill="var(--color-surface)"
                stroke="var(--color-interactive)"
                strokeWidth={strokeUnit * 1.5}
              />
              <text
                x={effectiveCalibB.x_norm * w + handleR * 1.4}
                y={effectiveCalibB.y_norm * h - handleR * 0.5}
                fill="var(--color-interactive)"
                fontSize={fontSize}
                fontWeight={600}
                fontFamily="Inter, Arial, sans-serif"
              >
                B
              </text>
            </>
          )}
          <circle
            cx={effectiveCalibA.x_norm * w}
            cy={effectiveCalibA.y_norm * h}
            r={handleR}
            fill="var(--color-surface)"
            stroke="var(--color-interactive)"
            strokeWidth={strokeUnit * 1.5}
          />
          <text
            x={effectiveCalibA.x_norm * w + handleR * 1.4}
            y={effectiveCalibA.y_norm * h - handleR * 0.5}
            fill="var(--color-interactive)"
            fontSize={fontSize}
            fontWeight={600}
            fontFamily="Inter, Arial, sans-serif"
          >
            A
          </text>
        </g>
      )}

      {/* Ephemeral Measurement Ruler P1-P2 */}
      {isMeasuring && rulerPointA && (
        <g data-testid="measurement-ruler-overlay">
          {effectiveRulerB && rulerMeasurement && (
            <>
              <line
                x1={rulerPointA.x_norm * w}
                y1={rulerPointA.y_norm * h}
                x2={effectiveRulerB.x_norm * w}
                y2={effectiveRulerB.y_norm * h}
                stroke="var(--color-state-active)"
                strokeWidth={strokeUnit * 2.0}
              />
              <circle
                cx={effectiveRulerB.x_norm * w}
                cy={effectiveRulerB.y_norm * h}
                r={handleR * 0.85}
                fill="var(--color-state-active)"
              />
              {(() => {
                const midX = ((rulerPointA.x_norm + effectiveRulerB.x_norm) / 2) * w;
                const midY = ((rulerPointA.y_norm + effectiveRulerB.y_norm) / 2) * h;
                const text =
                  rulerMeasurement.metersDistance !== null
                    ? `${rulerMeasurement.metersDistance.toFixed(2)} m (${rulerMeasurement.pixelDistance.toFixed(0)} px)`
                    : `${rulerMeasurement.pixelDistance.toFixed(1)} px · —`;
                const pillW = text.length * fontSize * 0.6 + fontSize;
                const pillH = fontSize * 1.8;
                return (
                  <g transform={`translate(${midX}, ${midY - handleR * 1.8})`}>
                    <rect
                      x={-pillW / 2}
                      y={-pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={fontSize * 0.35}
                      fill="var(--color-surface)"
                      stroke="var(--color-state-active)"
                      strokeWidth={strokeUnit}
                    />
                    <text
                      x={0}
                      y={fontSize * 0.35}
                      textAnchor="middle"
                      fill="var(--color-text-primary)"
                      fontSize={fontSize}
                      fontWeight={600}
                      fontFamily="Inter, Arial, sans-serif"
                    >
                      {text}
                    </text>
                  </g>
                );
              })()}
            </>
          )}
          <circle
            cx={rulerPointA.x_norm * w}
            cy={rulerPointA.y_norm * h}
            r={handleR * 0.85}
            fill="var(--color-state-active)"
          />
        </g>
      )}
    </svg>
  );
};

export interface ScaleBarHudProps {
  frame: ViewportFrame;
  map: SpatialMap;
}

/**
 * Viewport-pinned Bottom-Left 1-2-5 Dynamic Scale Bar HUD (REQ-CAL-03).
 */
export const ScaleBarHud: React.FC<ScaleBarHudProps> = ({ frame, map }) => {
  const spec = computeScaleBar(frame, map);
  const clampedWidth = Math.max(40, Math.min(180, Math.round(spec.widthPx)));

  return (
    <div
      data-testid="spatial-scale-bar"
      data-scale-width-px={clampedWidth}
      data-calibration-status={map.calibration_status}
      className="px-3 py-1.5 rounded-lg bg-surface/95 border border-border flex flex-col gap-1"
    >
      <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-text-primary">
        <span data-testid="scale-bar-label" className="font-semibold">
          {spec.label}
        </span>
        {spec.isStale && (
          <span className="text-[10px] font-sans font-medium text-state-warning">
            Tỷ lệ cũ (STALE)
          </span>
        )}
        {!spec.isStale && spec.isUncalibrated && (
          <span className="text-[10px] font-sans text-text-secondary">
            Chưa hiệu chuẩn
          </span>
        )}
      </div>
      <div
        style={{ width: `${clampedWidth}px` }}
        className="h-1.5 border-b-2 border-l-2 border-r-2 border-text-primary"
      />
    </div>
  );
};
