/**
 * 2-Point Intrinsic-Pixel CAD Calibration, 4-Gate 2D Distance, Aspect-Ratio Delta Classifier,
 * Dynamic 1-2-5 Scale Bar, and Ephemeral 2-Point Measurement Ruler Mathematics.
 * Mirrors backend-go/internal/domain/spatial_calibration.go & spatial_image.go.
 */

import type {
  AspectRatioClassification,
  GatewayPlacement,
  NodePlacement,
  NormalizedPoint,
  RulerMeasurement,
  ScaleBarSpec,
  SpatialCalibration,
  SpatialErrorCode,
  SpatialMap,
  ViewportFrame,
} from "../../types/spatial.ts";

export const MIN_CALIBRATION_PIXEL_SPAN = 10.0;
export const MAX_CALIBRATION_REAL_DISTANCE_M = 100_000.0;
export const MAX_MAP_DIMENSION_PX = 8192;
export const ASPECT_RATIO_MISMATCH_THRESHOLD_PCT = 0.5;

export type CalibrationComputationResult =
  | { ok: true; calibration: SpatialCalibration }
  | { ok: false; code: SpatialErrorCode; message: string };

function isValidNormalizedCoord(v: number): boolean {
  return Number.isFinite(v) && v >= 0 && v <= 1;
}

function isValidNormalizedPoint(pt: NormalizedPoint): boolean {
  return isValidNormalizedCoord(pt.x_norm) && isValidNormalizedCoord(pt.y_norm);
}

/**
 * Validates 2-point CAD calibration in intrinsic image pixels (W_px x H_px)
 * and computes pixel_distance_px and scale_m_per_px.
 */
export function computeCalibration(
  widthPx: number,
  heightPx: number,
  pointA: NormalizedPoint,
  pointB: NormalizedPoint,
  realDistanceM: number
): CalibrationComputationResult {
  if (
    !Number.isInteger(widthPx) ||
    !Number.isInteger(heightPx) ||
    widthPx < 1 ||
    widthPx > MAX_MAP_DIMENSION_PX ||
    heightPx < 1 ||
    heightPx > MAX_MAP_DIMENSION_PX
  ) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Kích thước ảnh bản đồ không hợp lệ.",
    };
  }

  if (!isValidNormalizedPoint(pointA) || !isValidNormalizedPoint(pointB)) {
    return {
      ok: false,
      code: "COORDINATE_OUT_OF_RANGE",
      message: "Tọa độ điểm hiệu chuẩn phải nằm trong khoảng [0, 1].",
    };
  }

  if (
    !Number.isFinite(realDistanceM) ||
    realDistanceM <= 0 ||
    realDistanceM > MAX_CALIBRATION_REAL_DISTANCE_M
  ) {
    return {
      ok: false,
      code: "INVALID_CALIBRATION_DISTANCE",
      message: "Khoảng cách thực tế phải lớn hơn 0 m và không vượt quá 100,000 m.",
    };
  }

  const dxPx = (pointB.x_norm - pointA.x_norm) * widthPx;
  const dyPx = (pointB.y_norm - pointA.y_norm) * heightPx;
  const pixelDist = Math.hypot(dxPx, dyPx);

  if (pixelDist < MIN_CALIBRATION_PIXEL_SPAN) {
    return {
      ok: false,
      code: "CALIBRATION_POINTS_TOO_CLOSE",
      message: `Hai điểm A và B quá gần nhau (${pixelDist.toFixed(1)} px; tối thiểu ${MIN_CALIBRATION_PIXEL_SPAN.toFixed(0)} px).`,
    };
  }

  const scaleMPerPx = realDistanceM / pixelDist;
  return {
    ok: true,
    calibration: {
      point_a: { x_norm: pointA.x_norm, y_norm: pointA.y_norm },
      point_b: { x_norm: pointB.x_norm, y_norm: pointB.y_norm },
      pixel_distance_px: pixelDist,
      real_distance_m: realDistanceM,
      scale_m_per_px: scaleMPerPx,
    },
  };
}

/**
 * 4-Gate 2D Euclidean Node <-> Gateway distance in meters (DEC-R0-02, DEC-R0-04, REQ-CAL-02).
 * Returns null (render '—') whenever any gate fails:
 *  1. Node and Gateway must be assigned to the same active map.
 *  2. Node must be PLACED (non-null finite [0,1] coords).
 *  3. Gateway must be PLACED (non-null finite [0,1] coords).
 *  4. Map calibration_status must be 'VALID' with positive finite scale_m_per_px and dimensions.
 */
export function computeNodeGatewayDistance2dM(
  map: Pick<
    SpatialMap,
    "map_id" | "image_width_px" | "image_height_px" | "calibration_status" | "calibration"
  > | null | undefined,
  nodePlc: Pick<NodePlacement, "map_id" | "x_norm" | "y_norm"> | null | undefined,
  gwPlc: Pick<GatewayPlacement, "map_id" | "x_norm" | "y_norm"> | null | undefined
): number | null {
  if (!map || !nodePlc || !gwPlc) {
    return null;
  }
  if (map.calibration_status !== "VALID" || !map.calibration) {
    return null;
  }
  const scale = map.calibration.scale_m_per_px;
  if (!Number.isFinite(scale) || scale <= 0) {
    return null;
  }
  if (map.image_width_px < 1 || map.image_height_px < 1) {
    return null;
  }
  if (nodePlc.map_id !== map.map_id || gwPlc.map_id !== map.map_id) {
    return null;
  }
  if (
    nodePlc.x_norm === null ||
    nodePlc.y_norm === null ||
    gwPlc.x_norm === null ||
    gwPlc.y_norm === null
  ) {
    return null;
  }
  if (
    !isValidNormalizedCoord(nodePlc.x_norm) ||
    !isValidNormalizedCoord(nodePlc.y_norm) ||
    !isValidNormalizedCoord(gwPlc.x_norm) ||
    !isValidNormalizedCoord(gwPlc.y_norm)
  ) {
    return null;
  }

  const dxPx = (nodePlc.x_norm - gwPlc.x_norm) * map.image_width_px;
  const dyPx = (nodePlc.y_norm - gwPlc.y_norm) * map.image_height_px;
  return Math.hypot(dxPx, dyPx) * scale;
}

/**
 * Classifies aspect-ratio change on Replace Map Image using exact integer cross-multiplication
 * matching Go domain.ValidateAspectRatioReplace:
 * |W_new * H_old - W_old * H_new| * 200 <= W_old * H_new  (0.5% boundary).
 */
export function classifyAspectRatioDelta(
  oldW: number,
  oldH: number,
  newW: number,
  newH: number
): AspectRatioClassification {
  if (
    !Number.isInteger(oldW) ||
    !Number.isInteger(oldH) ||
    !Number.isInteger(newW) ||
    !Number.isInteger(newH) ||
    oldW <= 0 ||
    oldH <= 0 ||
    newW <= 0 ||
    newH <= 0
  ) {
    return { deltaPct: 100, requiresConfirmReset: true };
  }

  const bOldW = BigInt(oldW);
  const bOldH = BigInt(oldH);
  const bNewW = BigInt(newW);
  const bNewH = BigInt(newH);

  let lhs = bNewW * bOldH - bOldW * bNewH;
  if (lhs < BigInt(0)) lhs = -lhs;
  const rhs = bOldW * bNewH;

  const deltaPct = (Number(lhs) / Number(rhs)) * 100.0;
  const requiresConfirmReset = lhs * BigInt(200) > rhs;
  return { deltaPct, requiresConfirmReset };
}

const NICE_MULTIPLIERS = [1, 2, 5] as const;

function pickNiceStep(rawValue: number, pxPerUnit: number, minWidthPx = 56, maxWidthPx = 140): number {
  if (!Number.isFinite(rawValue) || rawValue <= 0 || !Number.isFinite(pxPerUnit) || pxPerUnit <= 0) {
    return 1;
  }
  const baseExp = Math.floor(Math.log10(rawValue));
  const candidates: number[] = [];
  for (let exp = baseExp - 1; exp <= baseExp + 1; exp += 1) {
    const pow10 = Math.pow(10, exp);
    for (const m of NICE_MULTIPLIERS) {
      candidates.push(m * pow10);
    }
  }

  let bestInRange: number | null = null;
  let bestInRangeDist = Infinity;
  let bestOverall = candidates[0];
  let bestOverallDist = Infinity;

  for (const cand of candidates) {
    const width = cand * pxPerUnit;
    const dist = Math.abs(cand - rawValue) / rawValue;
    if (width >= minWidthPx && width <= maxWidthPx && dist < bestInRangeDist) {
      bestInRange = cand;
      bestInRangeDist = dist;
    }
    if (dist < bestOverallDist) {
      bestOverall = cand;
      bestOverallDist = dist;
    }
  }
  return bestInRange ?? bestOverall;
}

function formatNiceNumber(n: number): string {
  if (n >= 10 || Math.abs(n - Math.round(n)) < 1e-9) {
    return String(Math.round(n));
  }
  return Number(n.toPrecision(3)).toString();
}

/**
 * Computes the dynamic viewport-invariant 1-2-5 Scale Bar HUD specification.
 * Screen pixels per intrinsic pixel: k_screen = (B_w / W_px) * scale.
 */
export function computeScaleBar(
  frame: ViewportFrame,
  map: Pick<
    SpatialMap,
    "image_width_px" | "calibration_status" | "calibration"
  > | null | undefined,
  targetWidthPx = 96
): ScaleBarSpec {
  const isStale = map?.calibration_status === "STALE";
  const isValid =
    map?.calibration_status === "VALID" &&
    map.calibration !== null &&
    Number.isFinite(map.calibration.scale_m_per_px) &&
    map.calibration.scale_m_per_px > 0;

  if (!map || map.image_width_px <= 0 || frame.baseWidth <= 0 || frame.scale <= 0) {
    return {
      widthPx: targetWidthPx,
      label: isStale ? "Tỷ lệ cũ (STALE)" : "Chưa hiệu chuẩn",
      unit: "px",
      value: 0,
      isStale,
      isUncalibrated: !isValid,
    };
  }

  const kScreen = (frame.baseWidth / map.image_width_px) * frame.scale;

  if (isValid && map.calibration) {
    const pxPerMeter = kScreen / map.calibration.scale_m_per_px;
    const rawMeters = targetWidthPx / pxPerMeter;
    const niceMeters = pickNiceStep(rawMeters, pxPerMeter);
    const widthPx = niceMeters * pxPerMeter;

    if (niceMeters < 1) {
      const cmVal = niceMeters * 100;
      return {
        widthPx,
        label: `${formatNiceNumber(cmVal)} cm`,
        unit: "cm",
        value: cmVal,
        isStale: false,
        isUncalibrated: false,
      };
    }

    return {
      widthPx,
      label: `${formatNiceNumber(niceMeters)} m`,
      unit: "m",
      value: niceMeters,
      isStale: false,
      isUncalibrated: false,
    };
  }

  const rawPx = targetWidthPx / kScreen;
  const nicePx = pickNiceStep(rawPx, kScreen);
  const widthPx = nicePx * kScreen;
  return {
    widthPx,
    label: `${formatNiceNumber(nicePx)} px`,
    unit: "px",
    value: nicePx,
    isStale,
    isUncalibrated: true,
  };
}

/**
 * Computes intrinsic pixel length and (when VALID) physical meters for the ephemeral 2-point Ruler.
 */
export function computeRulerMeasurement(
  map: Pick<
    SpatialMap,
    "image_width_px" | "image_height_px" | "calibration_status" | "calibration"
  >,
  pointA: NormalizedPoint,
  pointB: NormalizedPoint
): RulerMeasurement {
  const dxPx = (pointB.x_norm - pointA.x_norm) * map.image_width_px;
  const dyPx = (pointB.y_norm - pointA.y_norm) * map.image_height_px;
  const pixelDistance = Math.hypot(dxPx, dyPx);

  const metersDistance =
    map.calibration_status === "VALID" &&
    map.calibration &&
    Number.isFinite(map.calibration.scale_m_per_px) &&
    map.calibration.scale_m_per_px > 0
      ? pixelDistance * map.calibration.scale_m_per_px
      : null;

  return {
    pointA,
    pointB,
    pixelDistance,
    metersDistance,
  };
}

export function formatDistanceMeters(meters: number | null | undefined, decimals = 1): string {
  if (meters === null || meters === undefined || !Number.isFinite(meters)) {
    return "—";
  }
  return `${meters.toFixed(decimals)} m`;
}
