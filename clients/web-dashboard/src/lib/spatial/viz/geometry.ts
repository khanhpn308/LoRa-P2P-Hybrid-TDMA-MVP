/**
 * Shared Vector Geometry, Static Straight/Curved Link Trajectories,
 * Optical CSS-to-ViewBox Scaling, 4-Tier Density LOD, and Screen-Space AABB
 * Distance Label Collision Suppression.
 *
 * Pure TypeScript (100% DOM-free & JSX-free; explicit .ts relative imports).
 * Zero `getTotalLength` / `getPointAtLength` DOM queries — O(1) float64 arithmetic.
 */

import {
  computeNodeGatewayDistance2dM,
  formatDistanceMeters,
} from "../calibration.ts";
import { clampScale } from "../viewport.ts";
import type {
  VizDistanceDisplayMode,
  VizGatewayModel,
  VizLinkModel,
  VizLodTier,
  VizMapMeta,
  VizNodeModel,
} from "./contracts.ts";
import { classifyRssiQualityTier } from "./tokens.ts";

// ==========================================
// 1. Optical CSS-to-ViewBox Scale Normalization
// ==========================================

const DEFAULT_FALLBACK_BASE_WIDTH_PX = 720;

/**
 * Computes the exact conversion factor `viewBoxUnitsPerCssPx` so that any SVG
 * stroke, trim radius, or particle radius inside `<svg viewBox="0 0 imageWidthPx imageHeightPx">`
 * renders at exact optical CSS pixel size across any uploaded floorplan dimension
 * (`1..8192 px`) and any viewport zoom (`[0.5, 8.0]`), eliminating the baseline `/ 700` bug.
 */
export function computeCssToViewBoxScale(
  imageWidthPx: number,
  renderedBaseWidthPx: number,
  zoomScale: number
): number {
  const safeImageW =
    Number.isFinite(imageWidthPx) && imageWidthPx > 0 ? imageWidthPx : 1;
  const safeBaseW =
    Number.isFinite(renderedBaseWidthPx) && renderedBaseWidthPx > 0
      ? renderedBaseWidthPx
      : DEFAULT_FALLBACK_BASE_WIDTH_PX;
  const clampedZoom = clampScale(zoomScale);
  return safeImageW / (safeBaseW * clampedZoom);
}

/**
 * Counter-scale factor applied to HTML marker hit-targets inside the scaled stage.
 */
export function computeMarkerCounterScale(zoomScale: number): number {
  return 1 / clampScale(zoomScale);
}

// ==========================================
// 2. Endpoint Trimming & Straight Trajectories
// ==========================================

export interface VectorPoint2D {
  x: number;
  y: number;
}

export interface TrimmedLineEndpoints {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  chordLength: number;
  trimmedLength: number;
  unitX: number;
  unitY: number;
  angleDeg: number;
  isCollapsed: boolean;
}

/**
 * Trims a line segment `(x1, y1) -> (x2, y2)` inward by `startTrimUnits` and `endTrimUnits`
 * so link strokes and particle heads meet marker perimeters cleanly without bleeding
 * through hollow status cores. Clamps proportional trim on ultra-short segments so
 * direction never inverts.
 */
export function trimLineEndpoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  startTrimUnits: number,
  endTrimUnits: number
): TrimmedLineEndpoints {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const chordLength = Math.hypot(dx, dy);

  if (!Number.isFinite(chordLength) || chordLength <= 1e-6) {
    return {
      x1,
      y1,
      x2,
      y2,
      chordLength: 0,
      trimmedLength: 0,
      unitX: 0,
      unitY: 0,
      angleDeg: 0,
      isCollapsed: true,
    };
  }

  const unitX = dx / chordLength;
  const unitY = dy / chordLength;
  const angleDeg = Math.atan2(dy, dx) * (180 / Math.PI);

  const safeStart =
    Number.isFinite(startTrimUnits) && startTrimUnits > 0 ? startTrimUnits : 0;
  const safeEnd =
    Number.isFinite(endTrimUnits) && endTrimUnits > 0 ? endTrimUnits : 0;
  const totalRequested = safeStart + safeEnd;
  const maxAllowedTrim = chordLength * 0.85;

  const scale =
    totalRequested > maxAllowedTrim && totalRequested > 0
      ? maxAllowedTrim / totalRequested
      : 1;
  const effStart = safeStart * scale;
  const effEnd = safeEnd * scale;

  return {
    x1: x1 + unitX * effStart,
    y1: y1 + unitY * effStart,
    x2: x2 - unitX * effEnd,
    y2: y2 - unitY * effEnd,
    chordLength,
    trimmedLength: Math.max(0, chordLength - effStart - effEnd),
    unitX,
    unitY,
    angleDeg,
    isCollapsed: totalRequested >= chordLength,
  };
}

export interface StraightTrajectory {
  kind: "straight";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  length: number;
  unitX: number;
  unitY: number;
  angleDeg: number;
  midX: number;
  midY: number;
  pathD: string;
}

export function computeStraightTrajectory(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): StraightTrajectory {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  const unitX = length > 1e-6 ? dx / length : 0;
  const unitY = length > 1e-6 ? dy / length : 0;
  const angleDeg = length > 1e-6 ? Math.atan2(dy, dx) * (180 / Math.PI) : 0;

  return {
    kind: "straight",
    x1,
    y1,
    x2,
    y2,
    length,
    unitX,
    unitY,
    angleDeg,
    midX: 0.5 * (x1 + x2),
    midY: 0.5 * (y1 + y2),
    pathD: `M ${x1} ${y1} L ${x2} ${y2}`,
  };
}

// ==========================================
// 3. Quadratic Bezier Trajectories & Circular Sector Arcs
// ==========================================

export interface CurvedTrajectory {
  kind: "quadratic";
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  x2: number;
  y2: number;
  chordLength: number;
  approxArcLength: number;
  bendSign: 1 | -1;
  /** Curve midpoint B(0.5), ideal non-overlapping anchor for Concept B distance pills */
  apexX: number;
  apexY: number;
  pathD: string;
}

/**
 * Deterministic 32-bit FNV-1a hash so parallel fan-in links curve consistently
 * across re-renders without random jitter.
 */
export function hashDeterministicSeed(seedKey: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Computes a bounded perpendicular Quadratic Bezier trajectory `M x1 y1 Q cx cy x2 y2`.
 * Default `curvatureFactor = 0.16` yields a subtle mid-curve sagitta of `0.08 * chordLength`,
 * separating collinear links gracefully while keeping arc length within ~1.7% of Euclidean distance.
 */
export function computeCurvedTrajectory(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  deterministicSeedKey: string,
  curvatureFactor = 0.16
): CurvedTrajectory {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const chordLength = Math.hypot(dx, dy);
  const hash = hashDeterministicSeed(deterministicSeedKey);
  const bendSign: 1 | -1 = (hash & 1) === 0 ? 1 : -1;

  if (!Number.isFinite(chordLength) || chordLength <= 1e-6) {
    return {
      kind: "quadratic",
      x1,
      y1,
      cx: x1,
      cy: y1,
      x2,
      y2,
      chordLength: 0,
      approxArcLength: 0,
      bendSign,
      apexX: x1,
      apexY: y1,
      pathD: `M ${x1} ${y1} Q ${x1} ${y1} ${x2} ${y2}`,
    };
  }

  const safeFactor = Number.isFinite(curvatureFactor)
    ? Math.max(0, Math.min(0.35, Math.abs(curvatureFactor)))
    : 0.16;

  // Perpendicular unit normal (-dy/L, dx/L)
  const normalX = -dy / chordLength;
  const normalY = dx / chordLength;
  const midX = 0.5 * (x1 + x2);
  const midY = 0.5 * (y1 + y2);

  // Subtle deterministic variation (0.88x..1.12x) prevents identical overlapping twins
  const variation = 0.88 + (((hash >>> 8) & 0xff) / 255) * 0.24;
  const controlOffset = chordLength * safeFactor * variation * bendSign;

  const cx = midX + normalX * controlOffset;
  const cy = midY + normalY * controlOffset;
  const apexX = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
  const apexY = 0.25 * y1 + 0.5 * cy + 0.25 * y2;

  // 4-chord polyline quadrature for fast, accurate (<0.05%) arc length
  let approxArcLength = 0;
  let prevX = x1;
  let prevY = y1;
  for (let step = 1; step <= 4; step += 1) {
    const t = step / 4;
    const u = 1 - t;
    const px = u * u * x1 + 2 * u * t * cx + t * t * x2;
    const py = u * u * y1 + 2 * u * t * cy + t * t * y2;
    approxArcLength += Math.hypot(px - prevX, py - prevY);
    prevX = px;
    prevY = py;
  }

  return {
    kind: "quadratic",
    x1,
    y1,
    cx,
    cy,
    x2,
    y2,
    chordLength,
    approxArcLength,
    bendSign,
    apexX,
    apexY,
    pathD: `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`,
  };
}

/**
 * Builds an SVG circular arc path (`M xStart yStart A r r 0 largeArc 1 xEnd yEnd`)
 * centered at `(cx, cy)` and aimed along `centerAngleDeg` with angular span `spanDeg`
 * — ideal for Concept C's directional 80° sector wavefronts and 270° segmented RF rings.
 */
export function buildCircularArcPathD(
  cx: number,
  cy: number,
  radius: number,
  centerAngleDeg: number,
  spanDeg: number
): string {
  const safeR = Math.max(0.1, radius);
  const clampedSpan = Math.max(1, Math.min(359, Math.abs(spanDeg)));
  const startRad = ((centerAngleDeg - clampedSpan / 2) * Math.PI) / 180;
  const endRad = ((centerAngleDeg + clampedSpan / 2) * Math.PI) / 180;
  const fmt = (v: number): string => {
    const rounded = Number(v.toFixed(3));
    return String(Object.is(rounded, -0) ? 0 : rounded);
  };
  const xStart = fmt(cx + safeR * Math.cos(startRad));
  const yStart = fmt(cy + safeR * Math.sin(startRad));
  const xEnd = fmt(cx + safeR * Math.cos(endRad));
  const yEnd = fmt(cy + safeR * Math.sin(endRad));
  const rStr = fmt(safeR);
  const largeArc = clampedSpan > 180 ? 1 : 0;
  return `M ${xStart} ${yStart} A ${rStr} ${rStr} 0 ${largeArc} 1 ${xEnd} ${yEnd}`;
}

// ==========================================
// 4. 4-Tier Density LOD & Screen-Space Distance Label Collision Suppression
// ==========================================

/**
 * Resolves active density LOD tier (`1..4`) from placed node count (`1..15`, `16..35`,
 * `36..65`, `66..100+`) with zoom-in promotion (`>= 2.2x` promotes 1 tier gentler;
 * `>= 4.0x` promotes 2 tiers gentler).
 */
export function resolveVizLodTier(
  nodeCount: number,
  zoomScale = 1.0
): VizLodTier {
  const safeCount = Number.isFinite(nodeCount) ? Math.max(0, Math.trunc(nodeCount)) : 0;
  let baseTier: number;
  if (safeCount <= 15) {
    baseTier = 1;
  } else if (safeCount <= 35) {
    baseTier = 2;
  } else if (safeCount <= 65) {
    baseTier = 3;
  } else {
    baseTier = 4;
  }

  const clampedZoom = clampScale(zoomScale);
  let zoomAdjustment = 0;
  if (clampedZoom >= 4.0) {
    zoomAdjustment = -2;
  } else if (clampedZoom >= 2.2) {
    zoomAdjustment = -1;
  } else if (clampedZoom < 0.7 && safeCount > 15) {
    zoomAdjustment = 1;
  }

  const resolved = Math.max(1, Math.min(4, baseTier + zoomAdjustment));
  return resolved as VizLodTier;
}

export interface ScreenAabb {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface DistanceLabelCandidate {
  linkKey: string;
  /** Formatted label (e.g. "42.5 m" or "—" via formatDistanceMeters) */
  label: string;
  /** True when 4-gate 2D distance is finite and non-null */
  hasCalibratedDistance: boolean;
  /** Pill center X in screen/stage CSS pixels */
  anchorCssX: number;
  /** Pill center Y in screen/stage CSS pixels */
  anchorCssY: number;
  /** Link chord length in screen CSS pixels */
  chordLengthCssPx: number;
  isSelectedOrHovered?: boolean;
  isActiveAnimation?: boolean;
}

export interface SelectVisibleDistanceLabelsOptions {
  mode: VizDistanceDisplayMode;
  lodTier: VizLodTier;
  /** Screen-space marker bounding boxes to avoid stamping pills over Gateways/Nodes */
  occupiedBoxesCssPx?: readonly ScreenAabb[];
  minChordLengthCssPx?: number;
  pillHeightCssPx?: number;
  charWidthCssPx?: number;
  pillPadXCssPx?: number;
  collisionMarginCssPx?: number;
  maxSmartLabels?: number;
}

function aabbIntersects(a: ScreenAabb, b: ScreenAabb): boolean {
  return !(
    a.maxX < b.minX ||
    a.minX > b.maxX ||
    a.maxY < b.minY ||
    a.minY > b.maxY
  );
}

function buildPillAabb(
  cand: DistanceLabelCandidate,
  charWidthCssPx: number,
  pillPadXCssPx: number,
  pillHeightCssPx: number,
  marginCssPx: number
): ScreenAabb {
  const halfW =
    Math.max(26, cand.label.length * charWidthCssPx + pillPadXCssPx * 2) * 0.5 +
    marginCssPx;
  const halfH = pillHeightCssPx * 0.5 + marginCssPx;
  return {
    minX: cand.anchorCssX - halfW,
    maxX: cand.anchorCssX + halfW,
    minY: cand.anchorCssY - halfH,
    maxY: cand.anchorCssY + halfH,
  };
}

/**
 * Fast deterministic screen-space AABB greedy collision suppression for link distance pills.
 * Supports `"smart" | "hover" | "always"` disclosure modes across 1 to 100+ nodes.
 */
export function selectVisibleDistanceLinkKeys(
  candidates: readonly DistanceLabelCandidate[],
  options: SelectVisibleDistanceLabelsOptions
): Set<string> {
  const visible = new Set<string>();
  if (candidates.length === 0) {
    return visible;
  }

  if (options.mode === "always") {
    for (const c of candidates) {
      visible.add(c.linkKey);
    }
    return visible;
  }

  if (options.mode === "hover") {
    for (const c of candidates) {
      if (c.isSelectedOrHovered) {
        visible.add(c.linkKey);
      }
    }
    return visible;
  }

  // "smart" progressive disclosure mode
  const minChord = options.minChordLengthCssPx ?? 68;
  const pillH = options.pillHeightCssPx ?? 18;
  const charW = options.charWidthCssPx ?? 6.4;
  const padX = options.pillPadXCssPx ?? 9;
  const margin = options.collisionMarginCssPx ?? 4;

  const defaultTierMax =
    options.lodTier === 1 ? 12 : options.lodTier === 2 ? 6 : 0;
  const maxAmbient = options.maxSmartLabels ?? defaultTierMax;

  const acceptedBoxes: ScreenAabb[] = options.occupiedBoxesCssPx
    ? [...options.occupiedBoxesCssPx]
    : [];

  // Pass 1 (Priority P0): Selected or hovered links ALWAYS display (even uncalibrated "—")
  for (const cand of candidates) {
    if (cand.isSelectedOrHovered) {
      visible.add(cand.linkKey);
      acceptedBoxes.push(buildPillAabb(cand, charW, padX, pillH, margin));
    }
  }

  // Pass 2 (Priority P1): Active packet links reveal calibrated distance when non-colliding
  const activePool = candidates
    .filter(
      (c) =>
        !c.isSelectedOrHovered &&
        c.isActiveAnimation === true &&
        c.hasCalibratedDistance &&
        c.chordLengthCssPx >= minChord * 0.75
    )
    .sort(
      (a, b) =>
        b.chordLengthCssPx - a.chordLengthCssPx ||
        a.linkKey.localeCompare(b.linkKey)
    );

  let activeAccepted = 0;
  for (const cand of activePool) {
    if (activeAccepted >= 6) break;
    const box = buildPillAabb(cand, charW, padX, pillH, margin);
    if (!acceptedBoxes.some((existing) => aabbIntersects(box, existing))) {
      visible.add(cand.linkKey);
      acceptedBoxes.push(box);
      activeAccepted += 1;
    }
  }

  // Pass 3 (Priority P2): Ambient calibrated links in Tier 1 & Tier 2
  if (maxAmbient <= 0) {
    return visible;
  }

  const ambientPool = candidates
    .filter(
      (c) =>
        !visible.has(c.linkKey) &&
        c.hasCalibratedDistance &&
        c.chordLengthCssPx >= minChord
    )
    .sort(
      (a, b) =>
        b.chordLengthCssPx - a.chordLengthCssPx ||
        a.linkKey.localeCompare(b.linkKey)
    );

  let ambientAccepted = 0;
  for (const cand of ambientPool) {
    if (ambientAccepted >= maxAmbient) break;
    const box = buildPillAabb(cand, charW, padX, pillH, margin);
    if (!acceptedBoxes.some((existing) => aabbIntersects(box, existing))) {
      visible.add(cand.linkKey);
      acceptedBoxes.push(box);
      ambientAccepted += 1;
    }
  }

  return visible;
}

// ==========================================
// 5. Canonical VizLinkModel Builder (4-Gate Distance Honesty)
// ==========================================

/**
 * Builds canonical same-map `VizLinkModel[]` from `VizMapMeta`, `VizGatewayModel[]`,
 * and `VizNodeModel[]` using the authoritative 4-gate `computeNodeGatewayDistance2dM`
 * and `formatDistanceMeters` rules from `../calibration.ts`.
 */
export function buildVizLinks(
  map: VizMapMeta,
  gateways: readonly VizGatewayModel[],
  nodes: readonly VizNodeModel[]
): VizLinkModel[] {
  const gwById = new Map<string, VizGatewayModel>();
  for (const gw of gateways) {
    if (gw.mapId === map.mapId) {
      gwById.set(gw.gatewayId, gw);
    }
  }

  const mapForCalib = {
    map_id: map.mapId,
    image_width_px: map.imageWidthPx,
    image_height_px: map.imageHeightPx,
    calibration_status: map.calibrationStatus,
    calibration: map.calibration,
  };

  const links: VizLinkModel[] = [];
  for (const node of nodes) {
    if (node.mapId !== map.mapId) continue;
    const gw = gwById.get(node.gatewayId);
    if (!gw) continue;

    const distanceMeters = computeNodeGatewayDistance2dM(
      mapForCalib,
      {
        map_id: node.mapId,
        x_norm: node.xNorm,
        y_norm: node.yNorm,
      },
      {
        map_id: gw.mapId,
        x_norm: gw.xNorm,
        y_norm: gw.yNorm,
      }
    );

    links.push({
      linkKey: node.nodeKey,
      gatewayId: node.gatewayId,
      nodeId: node.nodeId,
      nodeKey: node.nodeKey,
      fromXNorm: node.xNorm,
      fromYNorm: node.yNorm,
      toXNorm: gw.xNorm,
      toYNorm: gw.yNorm,
      distanceMeters,
      distanceLabel: formatDistanceMeters(distanceMeters, 1),
      nodeStatus: node.status,
      gatewayOnline: gw.online,
      rssiDbm: node.rssiDbm,
      snrDb: node.snrDb,
      rfStale: node.rfStale,
      rssiQuality: classifyRssiQualityTier(node.rssiDbm, node.rfStale),
    });
  }

  return links;
}
