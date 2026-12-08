"use client";

import React from "react";
import type {
  NodePlacement,
  NormalizedPoint,
  SpatialMap,
  SpatialToolMode,
  SpatialZone,
  SpatialZoneKind,
} from "@/types/spatial";
import {
  makeRectangleVertices,
  polygonTopLeftAnchor,
  polygonsOverlapPositiveArea,
  validateZonePolygon,
} from "@/lib/spatial/geometry";

export interface ZonePolygonLayerProps {
  map: SpatialMap;
  zones: readonly SpatialZone[];
  nodePlacements: readonly NodePlacement[];
  visible: boolean;
  opacity: number;
  viewportScale: number;
  toolMode: SpatialToolMode;
  selectedZoneFilter: string;
  editingZoneId: string | null;
  draftKind: SpatialZoneKind;
  draftVertices: readonly NormalizedPoint[];
  draftColor: string;
  cursorNormalized: NormalizedPoint | null;
  alertZoneIds?: ReadonlySet<string>;
  onSelectZoneForEdit?: (zone: SpatialZone) => void;
  onCloseDraftPolygon?: () => void;
}

/**
 * Layer 03 (z-30): Planar Spatial Zone Polygons & Interactive Draft Overlay.
 * Enforces Hit-Testing Matrix: pointer-events: none in VIEW_NAVIGATE, EDIT_PLACEMENT,
 * and PRESENTATION so Zone polygons never intercept clicks or drags on Layer 05 markers.
 */
export const ZonePolygonLayer: React.FC<ZonePolygonLayerProps> = ({
  map,
  zones,
  nodePlacements,
  visible,
  opacity,
  viewportScale,
  toolMode,
  selectedZoneFilter,
  editingZoneId,
  draftKind,
  draftVertices,
  draftColor,
  cursorNormalized,
  alertZoneIds,
  onSelectZoneForEdit,
  onCloseDraftPolygon,
}) => {
  if (!visible || map.image_width_px < 1 || map.image_height_px < 1) {
    return null;
  }

  const w = map.image_width_px;
  const h = map.image_height_px;
  const invScale = Math.max(0.25, 1 / Math.max(viewportScale, 0.5));
  const strokeUnit = Math.max(1.2, (w / 700) * 1.6 * invScale);
  const fontSize = Math.max(6.5, (w / 700) * 8 * invScale);
  const vertexR = Math.max(4, (w / 700) * 5.5 * invScale);

  const isZoneInteractive = toolMode === "ZONE_DRAW" || toolMode === "ZONE_EDIT";

  // Node count per zone on this map
  const nodeCountByZone = new Map<string, number>();
  for (const np of nodePlacements) {
    if (np.map_id === map.map_id && np.zone_id) {
      nodeCountByZone.set(np.zone_id, (nodeCountByZone.get(np.zone_id) ?? 0) + 1);
    }
  }

  // Compute draft preview vertices & real-time validity
  const previewVertices: NormalizedPoint[] = (() => {
    if (draftVertices.length === 0) return [];
    if (draftKind === "RECTANGLE") {
      if (draftVertices.length === 1 && cursorNormalized) {
        return makeRectangleVertices(draftVertices[0], cursorNormalized);
      }
      if (draftVertices.length === 2) {
        return makeRectangleVertices(draftVertices[0], draftVertices[1]);
      }
      return [...draftVertices];
    }
    return [...draftVertices];
  })();

  let draftInvalid = false;
  if (previewVertices.length >= 3) {
    const val = validateZonePolygon(draftKind, previewVertices);
    if (!val.valid) {
      draftInvalid = true;
    } else {
      for (const z of zones) {
        if (z.zone_id === editingZoneId) continue;
        if (polygonsOverlapPositiveArea(previewVertices, z.vertices)) {
          draftInvalid = true;
          break;
        }
      }
    }
  }

  const toPointsAttr = (pts: readonly NormalizedPoint[]) =>
    pts.map((p) => `${(p.x_norm * w).toFixed(2)},${(p.y_norm * h).toFixed(2)}`).join(" ");

  return (
    <svg
      data-testid="layer-03-zones"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className={`w-full h-full select-none overflow-visible ${
        isZoneInteractive ? "pointer-events-auto" : "pointer-events-none"
      }`}
    >
      {/* Persisted Zones */}
      {zones.map((zone) => {
        if (zone.zone_id === editingZoneId) return null;
        const isFilteredOut =
          selectedZoneFilter !== "ALL" &&
          selectedZoneFilter !== "__UNZONED__" &&
          zone.zone_id !== selectedZoneFilter;
        const isAlertActive = alertZoneIds?.has(zone.zone_id) ?? false;
        const anchor = polygonTopLeftAnchor(zone.vertices);
        const count = nodeCountByZone.get(zone.zone_id) ?? 0;

        return (
          <g
            key={zone.zone_id}
            data-testid={`zone-polygon-${zone.zone_id}`}
            data-zone-alert={isAlertActive ? "true" : "false"}
            onClick={(e) => {
              if (!isZoneInteractive || !onSelectZoneForEdit) return;
              e.stopPropagation();
              onSelectZoneForEdit(zone);
            }}
            className={isZoneInteractive ? "cursor-pointer" : "pointer-events-none"}
          >
            <polygon
              points={toPointsAttr(zone.vertices)}
              fill={zone.color || "#2563EB"}
              fillOpacity={isFilteredOut ? opacity * 0.25 : opacity}
              stroke={isAlertActive ? "var(--color-state-critical)" : zone.color || "#2563EB"}
              strokeOpacity={isFilteredOut ? 0.35 : 0.9}
              strokeWidth={isAlertActive ? strokeUnit * 2.2 : strokeUnit}
            />
            {anchor &&
              (() => {
                const label = `${zone.name} (${count})`;
                const pillPadX = fontSize * 0.45;
                const pillW = Math.max(
                  fontSize * 2.8,
                  label.length * fontSize * 0.54 + pillPadX * 2
                );
                const pillH = fontSize * 1.42;
                const labelInset = Math.max(strokeUnit * 1.6, fontSize * 0.35);
                const maxPillX = Math.max(0, w - pillW - labelInset * 0.5);
                const maxPillY = Math.max(0, h - pillH - labelInset * 0.5);
                const pillX = Math.max(0, Math.min(anchor.x_norm * w + labelInset, maxPillX));
                const pillY = Math.max(0, Math.min(anchor.y_norm * h + labelInset, maxPillY));
                return (
                  <g opacity={isFilteredOut ? 0.35 : 1}>
                    <rect
                      x={pillX}
                      y={pillY}
                      width={pillW}
                      height={pillH}
                      rx={fontSize * 0.24}
                      fill="var(--color-surface)"
                      fillOpacity={0.92}
                      stroke={
                        isAlertActive ? "var(--color-state-critical)" : zone.color || "#2563EB"
                      }
                      strokeWidth={isAlertActive ? strokeUnit * 0.8 : strokeUnit * 0.55}
                    />
                    <text
                      x={pillX + pillPadX}
                      y={pillY + pillH * 0.5 + fontSize * 0.34}
                      textAnchor="start"
                      fill="var(--color-text-primary)"
                      fontSize={fontSize}
                      fontWeight={600}
                      fontFamily="Inter, Arial, sans-serif"
                    >
                      {label}
                    </text>
                  </g>
                );
              })()}
          </g>
        );
      })}

      {/* Active Draft Zone Polygon / Rectangle */}
      {isZoneInteractive && previewVertices.length > 0 && (
        <g data-testid="zone-draft-overlay">
          {previewVertices.length >= 3 ? (
            <polygon
              points={toPointsAttr(previewVertices)}
              fill={draftInvalid ? "#B91C1C" : draftColor}
              fillOpacity={0.22}
              stroke={draftInvalid ? "#B91C1C" : draftColor}
              strokeWidth={strokeUnit * 1.8}
              strokeDasharray={`${strokeUnit * 4} ${strokeUnit * 2.5}`}
            />
          ) : (
            <polyline
              points={toPointsAttr(previewVertices)}
              fill="none"
              stroke={draftColor}
              strokeWidth={strokeUnit * 1.8}
            />
          )}

          {/* Rubber-band preview line to cursor when drawing POLYGON */}
          {draftKind === "POLYGON" && cursorNormalized && draftVertices.length >= 1 && (
            <line
              x1={draftVertices[draftVertices.length - 1].x_norm * w}
              y1={draftVertices[draftVertices.length - 1].y_norm * h}
              x2={cursorNormalized.x_norm * w}
              y2={cursorNormalized.y_norm * h}
              stroke={draftColor}
              strokeOpacity={0.7}
              strokeWidth={strokeUnit * 1.3}
              strokeDasharray={`${strokeUnit * 3} ${strokeUnit * 3}`}
            />
          )}

          {/* Vertex Handles */}
          {previewVertices.map((pt, idx) => (
            <circle
              key={`draft-v-${idx}`}
              cx={pt.x_norm * w}
              cy={pt.y_norm * h}
              r={idx === 0 && draftKind === "POLYGON" && draftVertices.length >= 3 ? vertexR * 1.3 : vertexR}
              fill={idx === 0 ? draftColor : "var(--color-surface)"}
              stroke={draftInvalid ? "#B91C1C" : draftColor}
              strokeWidth={strokeUnit * 1.3}
              onClick={(e) => {
                if (
                  idx === 0 &&
                  draftKind === "POLYGON" &&
                  draftVertices.length >= 3 &&
                  onCloseDraftPolygon
                ) {
                  e.stopPropagation();
                  onCloseDraftPolygon();
                }
              }}
              className={
                idx === 0 && draftKind === "POLYGON" && draftVertices.length >= 3
                  ? "cursor-pointer"
                  : undefined
              }
            />
          ))}
        </g>
      )}
    </svg>
  );
};
