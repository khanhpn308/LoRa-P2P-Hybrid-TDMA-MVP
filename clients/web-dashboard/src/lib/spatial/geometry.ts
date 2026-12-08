/**
 * Planar Zone Polygon Geometry Engine (IEEE-754 float64, GEOMETRY_EPSILON = 1e-9).
 * Exact algorithmic parity with backend-go/internal/domain/spatial_geometry.go:
 * - Vertex count (3..256; RECTANGLE == 4) & finite [0,1] bounds
 * - Signed Shoelace area (> 1e-9), collinear & duplicate-vertex rejection
 * - 180-degree fold-back spike & non-adjacent edge self-intersection rejection
 * - Positive-area polygon overlap theorem (allowing external shared-edge/corner touching)
 * - Boundary-inclusive Point-in-Polygon with ascending BigInt(zone_id) tie-break (0..1 Zone)
 */

import type {
  NormalizedPoint,
  PolygonValidationResult,
  SpatialZone,
  SpatialZoneKind,
} from "../../types/spatial.ts";

export const GEOMETRY_EPSILON = 1e-9;
export const MIN_ZONE_VERTICES = 3;
export const MAX_ZONE_VERTICES = 256;

function cross2D(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function isValidNormalizedPoint(pt: NormalizedPoint): boolean {
  return (
    Number.isFinite(pt.x_norm) &&
    Number.isFinite(pt.y_norm) &&
    pt.x_norm >= 0 &&
    pt.x_norm <= 1 &&
    pt.y_norm >= 0 &&
    pt.y_norm <= 1
  );
}

export function pointToSegmentDistance(
  p: NormalizedPoint,
  a: NormalizedPoint,
  b: NormalizedPoint
): number {
  const abx = b.x_norm - a.x_norm;
  const aby = b.y_norm - a.y_norm;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= GEOMETRY_EPSILON * GEOMETRY_EPSILON) {
    return Math.hypot(p.x_norm - a.x_norm, p.y_norm - a.y_norm);
  }
  let t = ((p.x_norm - a.x_norm) * abx + (p.y_norm - a.y_norm) * aby) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = a.x_norm + t * abx;
  const projY = a.y_norm + t * aby;
  return Math.hypot(p.x_norm - projX, p.y_norm - projY);
}

function segmentsProperCross(
  a: NormalizedPoint,
  b: NormalizedPoint,
  c: NormalizedPoint,
  d: NormalizedPoint,
  eps: number
): boolean {
  const rx = b.x_norm - a.x_norm;
  const ry = b.y_norm - a.y_norm;
  const sx = d.x_norm - c.x_norm;
  const sy = d.y_norm - c.y_norm;
  const rLen = Math.hypot(rx, ry);
  const sLen = Math.hypot(sx, sy);
  if (rLen <= eps || sLen <= eps) {
    return false;
  }
  const denom = cross2D(rx, ry, sx, sy);
  if (Math.abs(denom) <= eps * rLen * sLen) {
    return false;
  }
  const qpx = c.x_norm - a.x_norm;
  const qpy = c.y_norm - a.y_norm;
  const t = cross2D(qpx, qpy, sx, sy) / denom;
  const u = cross2D(qpx, qpy, rx, ry) / denom;
  return t > eps && t < 1.0 - eps && u > eps && u < 1.0 - eps;
}

function segmentsIntersectInclusive(
  a: NormalizedPoint,
  b: NormalizedPoint,
  c: NormalizedPoint,
  d: NormalizedPoint,
  eps: number
): boolean {
  if (
    Math.max(a.x_norm, b.x_norm) < Math.min(c.x_norm, d.x_norm) - eps ||
    Math.max(c.x_norm, d.x_norm) < Math.min(a.x_norm, b.x_norm) - eps ||
    Math.max(a.y_norm, b.y_norm) < Math.min(c.y_norm, d.y_norm) - eps ||
    Math.max(c.y_norm, d.y_norm) < Math.min(a.y_norm, b.y_norm) - eps
  ) {
    return false;
  }

  if (
    pointToSegmentDistance(a, c, d) <= eps ||
    pointToSegmentDistance(b, c, d) <= eps ||
    pointToSegmentDistance(c, a, b) <= eps ||
    pointToSegmentDistance(d, a, b) <= eps
  ) {
    return true;
  }

  return segmentsProperCross(a, b, c, d, eps);
}

function allVerticesCollinear(vertices: readonly NormalizedPoint[]): boolean {
  if (vertices.length < 3) return true;
  const origin = vertices[0];
  const anchor = vertices[1];
  const dx = anchor.x_norm - origin.x_norm;
  const dy = anchor.y_norm - origin.y_norm;
  const baseLen = Math.hypot(dx, dy);
  if (baseLen <= GEOMETRY_EPSILON) return true;
  for (let i = 2; i < vertices.length; i += 1) {
    const dist =
      Math.abs(cross2D(dx, dy, vertices[i].x_norm - origin.x_norm, vertices[i].y_norm - origin.y_norm)) /
      baseLen;
    if (dist > GEOMETRY_EPSILON) {
      return false;
    }
  }
  return true;
}

/**
 * Validates a RECTANGLE or POLYGON zone against all planar invariants.
 */
export function validateZonePolygon(
  kind: SpatialZoneKind,
  vertices: readonly NormalizedPoint[]
): PolygonValidationResult {
  const n = vertices.length;
  if (kind === "RECTANGLE") {
    if (n !== 4) {
      return {
        valid: false,
        code: n < 4 ? "ZONE_TOO_FEW_VERTICES" : "ZONE_TOO_MANY_VERTICES",
        message: `Zone hình chữ nhật yêu cầu đúng 4 đỉnh (hiện có ${n}).`,
      };
    }
  } else {
    if (n < MIN_ZONE_VERTICES) {
      return {
        valid: false,
        code: "ZONE_TOO_FEW_VERTICES",
        message: `Zone đa giác yêu cầu tối thiểu ${MIN_ZONE_VERTICES} đỉnh.`,
      };
    }
    if (n > MAX_ZONE_VERTICES) {
      return {
        valid: false,
        code: "ZONE_TOO_MANY_VERTICES",
        message: `Zone đa giác tối đa ${MAX_ZONE_VERTICES} đỉnh.`,
      };
    }
  }

  for (let i = 0; i < n; i += 1) {
    if (!isValidNormalizedPoint(vertices[i])) {
      return {
        valid: false,
        code: "COORDINATE_OUT_OF_RANGE",
        message: "Tọa độ đỉnh Zone phải nằm trong phạm vi bản đồ [0, 1].",
      };
    }
  }

  let signedArea2 = 0;
  for (let i = 0; i < n; i += 1) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    if (Math.hypot(b.x_norm - a.x_norm, b.y_norm - a.y_norm) <= GEOMETRY_EPSILON) {
      return {
        valid: false,
        code: "ZONE_DEGENERATE",
        message: "Zone chứa hai đỉnh liên tiếp trùng nhau.",
      };
    }
    signedArea2 += a.x_norm * b.y_norm - b.x_norm * a.y_norm;
  }
  const signedArea = 0.5 * signedArea2;

  if (allVerticesCollinear(vertices)) {
    return {
      valid: false,
      code: "ZONE_DEGENERATE",
      message: "Các đỉnh của Zone thẳng hàng (diện tích bằng 0).",
    };
  }

  // Reject 180-degree fold-back spikes between adjacent edges.
  for (let i = 0; i < n; i += 1) {
    const prev = vertices[(i + n - 1) % n];
    const curr = vertices[i];
    const next = vertices[(i + 1) % n];
    const e1x = curr.x_norm - prev.x_norm;
    const e1y = curr.y_norm - prev.y_norm;
    const e2x = next.x_norm - curr.x_norm;
    const e2y = next.y_norm - curr.y_norm;
    const l1 = Math.hypot(e1x, e1y);
    const l2 = Math.hypot(e2x, e2y);
    const crossNorm = (e1x * e2y - e1y * e2x) / (l1 * l2);
    const dotNorm = (e1x * e2x + e1y * e2y) / (l1 * l2);
    if (Math.abs(crossNorm) <= GEOMETRY_EPSILON && dotNorm < 0) {
      return {
        valid: false,
        code: "ZONE_SELF_INTERSECTING",
        message: "Zone có cạnh gập ngược 180° (tự cắt).",
      };
    }
  }

  // Reject non-adjacent edge intersections before zero-area check so symmetric bowties report ZONE_SELF_INTERSECTING.
  for (let i = 0; i < n; i += 1) {
    const a1 = vertices[i];
    const a2 = vertices[(i + 1) % n];
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      const b1 = vertices[j];
      const b2 = vertices[(j + 1) % n];
      if (segmentsIntersectInclusive(a1, a2, b1, b2, GEOMETRY_EPSILON)) {
        return {
          valid: false,
          code: "ZONE_SELF_INTERSECTING",
          message: "Các cạnh của Zone tự cắt nhau.",
        };
      }
    }
  }

  if (Math.abs(signedArea) <= GEOMETRY_EPSILON) {
    return {
      valid: false,
      code: "ZONE_DEGENERATE",
      message: "Diện tích Zone quá nhỏ hoặc suy biến.",
    };
  }

  return {
    valid: true,
    signedArea,
  };
}

function rayCastInside(pt: NormalizedPoint, vertices: readonly NormalizedPoint[]): boolean {
  let inside = false;
  const n = vertices.length;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const vi = vertices[i];
    const vj = vertices[j];
    if ((vi.y_norm > pt.y_norm) !== (vj.y_norm > pt.y_norm)) {
      const intersectX =
        ((vj.x_norm - vi.x_norm) * (pt.y_norm - vi.y_norm)) / (vj.y_norm - vi.y_norm) + vi.x_norm;
      if (pt.x_norm < intersectX) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/**
 * Boundary-inclusive Point-in-Polygon (within GEOMETRY_EPSILON of any edge counts as inside).
 */
export function pointInOrOnPolygon(
  pt: NormalizedPoint,
  vertices: readonly NormalizedPoint[]
): boolean {
  const n = vertices.length;
  if (n < MIN_ZONE_VERTICES) return false;
  for (let i = 0; i < n; i += 1) {
    if (pointToSegmentDistance(pt, vertices[i], vertices[(i + 1) % n]) <= GEOMETRY_EPSILON) {
      return true;
    }
  }
  return rayCastInside(pt, vertices);
}

/**
 * Strict interior Point-in-Polygon (more than GEOMETRY_EPSILON away from all edges).
 */
export function pointInPolygonStrict(
  pt: NormalizedPoint,
  vertices: readonly NormalizedPoint[]
): boolean {
  const n = vertices.length;
  if (n < MIN_ZONE_VERTICES) return false;
  for (let i = 0; i < n; i += 1) {
    if (pointToSegmentDistance(pt, vertices[i], vertices[(i + 1) % n]) <= GEOMETRY_EPSILON) {
      return false;
    }
  }
  return rayCastInside(pt, vertices);
}

function polygonBounds(pts: readonly NormalizedPoint[]): [number, number, number, number] {
  let minX = pts[0].x_norm;
  let maxX = pts[0].x_norm;
  let minY = pts[0].y_norm;
  let maxY = pts[0].y_norm;
  for (let i = 1; i < pts.length; i += 1) {
    const pt = pts[i];
    if (pt.x_norm < minX) minX = pt.x_norm;
    if (pt.x_norm > maxX) maxX = pt.x_norm;
    if (pt.y_norm < minY) minY = pt.y_norm;
    if (pt.y_norm > maxY) maxY = pt.y_norm;
  }
  return [minX, minY, maxX, maxY];
}

function anyEdgeSubsegmentStrictlyInside(
  src: readonly NormalizedPoint[],
  target: readonly NormalizedPoint[]
): boolean {
  for (let i = 0; i < src.length; i += 1) {
    const a = src[i];
    const b = src[(i + 1) % src.length];
    const rx = b.x_norm - a.x_norm;
    const ry = b.y_norm - a.y_norm;
    const rLenSq = rx * rx + ry * ry;
    if (rLenSq <= GEOMETRY_EPSILON * GEOMETRY_EPSILON) continue;
    const rLen = Math.sqrt(rLenSq);
    const ts: number[] = [0.0, 1.0];

    for (let j = 0; j < target.length; j += 1) {
      const c = target[j];
      const d = target[(j + 1) % target.length];

      if (pointToSegmentDistance(c, a, b) <= GEOMETRY_EPSILON) {
        const t = ((c.x_norm - a.x_norm) * rx + (c.y_norm - a.y_norm) * ry) / rLenSq;
        if (t > GEOMETRY_EPSILON && t < 1.0 - GEOMETRY_EPSILON) {
          ts.push(t);
        }
      }

      const sx = d.x_norm - c.x_norm;
      const sy = d.y_norm - c.y_norm;
      const sLen = Math.hypot(sx, sy);
      if (sLen <= GEOMETRY_EPSILON) continue;
      const denom = cross2D(rx, ry, sx, sy);
      if (Math.abs(denom) > GEOMETRY_EPSILON * rLen * sLen) {
        const qpx = c.x_norm - a.x_norm;
        const qpy = c.y_norm - a.y_norm;
        const t = cross2D(qpx, qpy, sx, sy) / denom;
        const u = cross2D(qpx, qpy, rx, ry) / denom;
        if (
          t > GEOMETRY_EPSILON &&
          t < 1.0 - GEOMETRY_EPSILON &&
          u >= -GEOMETRY_EPSILON &&
          u <= 1.0 + GEOMETRY_EPSILON
        ) {
          ts.push(t);
        }
      }
    }

    ts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k += 1) {
      if (ts[k + 1] - ts[k] <= GEOMETRY_EPSILON) continue;
      const tMid = 0.5 * (ts[k] + ts[k + 1]);
      const mid: NormalizedPoint = {
        x_norm: a.x_norm + tMid * rx,
        y_norm: a.y_norm + tMid * ry,
      };
      if (pointInPolygonStrict(mid, target)) {
        return true;
      }
    }
  }
  return false;
}

function pointInTriangleInclusive(
  p: NormalizedPoint,
  a: NormalizedPoint,
  b: NormalizedPoint,
  c: NormalizedPoint
): boolean {
  const c1 = cross2D(b.x_norm - a.x_norm, b.y_norm - a.y_norm, p.x_norm - a.x_norm, p.y_norm - a.y_norm);
  const c2 = cross2D(c.x_norm - b.x_norm, c.y_norm - b.y_norm, p.x_norm - b.x_norm, p.y_norm - b.y_norm);
  const c3 = cross2D(a.x_norm - c.x_norm, a.y_norm - c.y_norm, p.x_norm - c.x_norm, p.y_norm - c.y_norm);
  return c1 >= -GEOMETRY_EPSILON && c2 >= -GEOMETRY_EPSILON && c3 >= -GEOMETRY_EPSILON;
}

function findStrictInteriorPoint(vertices: readonly NormalizedPoint[]): NormalizedPoint | null {
  const n = vertices.length;
  if (n < MIN_ZONE_VERTICES) return null;

  const pts: NormalizedPoint[] = vertices.map((v) => ({ x_norm: v.x_norm, y_norm: v.y_norm }));
  let area2 = 0;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area2 += a.x_norm * b.y_norm - b.x_norm * a.y_norm;
  }
  if (area2 < 0) {
    pts.reverse();
  }

  for (let i = 0; i < n; i += 1) {
    const prevIdx = (i + n - 1) % n;
    const nextIdx = (i + 1) % n;
    const prev = pts[prevIdx];
    const curr = pts[i];
    const next = pts[nextIdx];
    const orient = cross2D(
      curr.x_norm - prev.x_norm,
      curr.y_norm - prev.y_norm,
      next.x_norm - curr.x_norm,
      next.y_norm - curr.y_norm
    );
    if (orient <= GEOMETRY_EPSILON * GEOMETRY_EPSILON) continue;

    let isEar = true;
    for (let j = 0; j < n; j += 1) {
      if (j === prevIdx || j === i || j === nextIdx) continue;
      if (pointInTriangleInclusive(pts[j], prev, curr, next)) {
        isEar = false;
        break;
      }
    }
    if (!isEar) continue;

    const centroid: NormalizedPoint = {
      x_norm: (prev.x_norm + curr.x_norm + next.x_norm) / 3.0,
      y_norm: (prev.y_norm + curr.y_norm + next.y_norm) / 3.0,
    };
    if (pointInPolygonStrict(centroid, vertices)) {
      return centroid;
    }
  }
  return null;
}

/**
 * Returns true iff two simple polygons have strictly positive interior intersection area.
 * Adjacent polygons touching solely along a shared edge or vertex return false.
 */
export function polygonsOverlapPositiveArea(
  p: readonly NormalizedPoint[],
  q: readonly NormalizedPoint[]
): boolean {
  if (p.length < MIN_ZONE_VERTICES || q.length < MIN_ZONE_VERTICES) {
    return false;
  }

  const [pMinX, pMinY, pMaxX, pMaxY] = polygonBounds(p);
  const [qMinX, qMinY, qMaxX, qMaxY] = polygonBounds(q);
  if (
    pMaxX <= qMinX + GEOMETRY_EPSILON ||
    qMaxX <= pMinX + GEOMETRY_EPSILON ||
    pMaxY <= qMinY + GEOMETRY_EPSILON ||
    qMaxY <= pMinY + GEOMETRY_EPSILON
  ) {
    return false;
  }

  // 1. Proper transverse interior crossing between any edge pair.
  for (let i = 0; i < p.length; i += 1) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    for (let j = 0; j < q.length; j += 1) {
      const c = q[j];
      const d = q[(j + 1) % q.length];
      if (segmentsProperCross(a, b, c, d, GEOMETRY_EPSILON)) {
        return true;
      }
    }
  }

  // 2 & 3. Subdivided edge midpoints strictly inside the other polygon.
  if (anyEdgeSubsegmentStrictlyInside(p, q)) {
    return true;
  }
  if (anyEdgeSubsegmentStrictlyInside(q, p)) {
    return true;
  }

  // 4. Ear-clipping strict interior point check catches P == Q and inscribed containment.
  const interiorP = findStrictInteriorPoint(p);
  if (interiorP && pointInPolygonStrict(interiorP, q)) {
    return true;
  }
  const interiorQ = findStrictInteriorPoint(q);
  if (interiorQ && pointInPolygonStrict(interiorQ, p)) {
    return true;
  }

  return false;
}

function compareZoneIdAsc(aId: string, bId: string): number {
  try {
    const ba = BigInt(aId);
    const bb = BigInt(bId);
    if (ba < bb) return -1;
    if (ba > bb) return 1;
    return 0;
  } catch {
    return aId.localeCompare(bId);
  }
}

/**
 * Deterministically resolves the single containing zone_id for pt (0..1 invariant)
 * using boundary-inclusive PiP with ascending BigInt(zone_id) tie-breaking.
 */
export function resolveZoneIdInclusive(
  pt: NormalizedPoint,
  zones: readonly Pick<SpatialZone, "zone_id" | "vertices">[]
): string | null {
  if (zones.length === 0) return null;
  let bestId: string | null = null;
  for (let i = 0; i < zones.length; i += 1) {
    const z = zones[i];
    if (!pointInOrOnPolygon(pt, z.vertices)) continue;
    if (bestId === null || compareZoneIdAsc(z.zone_id, bestId) < 0) {
      bestId = z.zone_id;
    }
  }
  return bestId;
}

export function makeRectangleVertices(
  cornerA: NormalizedPoint,
  cornerB: NormalizedPoint
): NormalizedPoint[] {
  const xMin = Math.min(cornerA.x_norm, cornerB.x_norm);
  const xMax = Math.max(cornerA.x_norm, cornerB.x_norm);
  const yMin = Math.min(cornerA.y_norm, cornerB.y_norm);
  const yMax = Math.max(cornerA.y_norm, cornerB.y_norm);
  return [
    { x_norm: xMin, y_norm: yMin },
    { x_norm: xMax, y_norm: yMin },
    { x_norm: xMax, y_norm: yMax },
    { x_norm: xMin, y_norm: yMax },
  ];
}

export function polygonCentroid(vertices: readonly NormalizedPoint[]): NormalizedPoint | null {
  if (vertices.length === 0) return null;
  let sumX = 0;
  let sumY = 0;
  for (const v of vertices) {
    sumX += v.x_norm;
    sumY += v.y_norm;
  }
  return {
    x_norm: sumX / vertices.length,
    y_norm: sumY / vertices.length,
  };
}

function clamp01(value: number): number {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped === 0 ? 0 : clamped;
}

/**
 * Deterministically computes a top-left label anchor inside/on the zone polygon.
 * Prefers the bounding-box top-left corner (minX, minY) whenever it lies inside
 * or on the polygon boundary (e.g. rectangles and top-left-filled polygons);
 * otherwise falls back to the vertex-order-independent top-left-most vertex.
 */
export function polygonTopLeftAnchor(
  vertices: readonly NormalizedPoint[]
): NormalizedPoint | null {
  if (vertices.length === 0) return null;
  const finiteVertices = vertices.filter(
    (v) => Number.isFinite(v.x_norm) && Number.isFinite(v.y_norm)
  );
  if (finiteVertices.length === 0) return null;

  let minX = finiteVertices[0].x_norm;
  let minY = finiteVertices[0].y_norm;
  for (let i = 1; i < finiteVertices.length; i += 1) {
    const v = finiteVertices[i];
    if (v.x_norm < minX) minX = v.x_norm;
    if (v.y_norm < minY) minY = v.y_norm;
  }

  const bboxTopLeft: NormalizedPoint = { x_norm: minX, y_norm: minY };
  if (
    finiteVertices.length >= MIN_ZONE_VERTICES &&
    pointInOrOnPolygon(bboxTopLeft, finiteVertices)
  ) {
    return {
      x_norm: clamp01(minX),
      y_norm: clamp01(minY),
    };
  }

  let best: NormalizedPoint | null = null;
  for (let i = 0; i < finiteVertices.length; i += 1) {
    const v = finiteVertices[i];
    if (v.y_norm > minY + GEOMETRY_EPSILON) continue;
    if (
      best === null ||
      v.x_norm < best.x_norm ||
      (v.x_norm === best.x_norm && v.y_norm < best.y_norm)
    ) {
      best = v;
    }
  }

  const chosen = best ?? finiteVertices[0];
  return {
    x_norm: clamp01(chosen.x_norm),
    y_norm: clamp01(chosen.y_norm),
  };
}
