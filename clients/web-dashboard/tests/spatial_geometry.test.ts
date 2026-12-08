import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  GEOMETRY_EPSILON,
  MAX_ZONE_VERTICES,
  makeRectangleVertices,
  pointInOrOnPolygon,
  pointInPolygonStrict,
  polygonCentroid,
  polygonTopLeftAnchor,
  polygonsOverlapPositiveArea,
  resolveZoneIdInclusive,
  validateZonePolygon,
} from "../src/lib/spatial/geometry.ts";
import type { NormalizedPoint, SpatialZone } from "../src/types/spatial.ts";

describe("Spatial Planar Geometry Engine (epsilon=1e-9 parity with Go)", () => {
  test("validates convex rectangle and concave L-shaped polygon", () => {
    const rect = makeRectangleVertices({ x_norm: 0.1, y_norm: 0.2 }, { x_norm: 0.5, y_norm: 0.7 });
    const rectRes = validateZonePolygon("RECTANGLE", rect);
    assert.strictEqual(rectRes.valid, true);
    assert.ok(Math.abs(Math.abs(rectRes.signedArea ?? 0) - 0.2) < 1e-12);

    const concaveL: NormalizedPoint[] = [
      { x_norm: 0.1, y_norm: 0.1 },
      { x_norm: 0.5, y_norm: 0.1 },
      { x_norm: 0.5, y_norm: 0.3 },
      { x_norm: 0.3, y_norm: 0.3 },
      { x_norm: 0.3, y_norm: 0.6 },
      { x_norm: 0.1, y_norm: 0.6 },
    ];
    const lRes = validateZonePolygon("POLYGON", concaveL);
    assert.strictEqual(lRes.valid, true);
    assert.ok(Math.abs(Math.abs(lRes.signedArea ?? 0) - 0.14) < 1e-12);
  });

  test("rejects <3 vertices, >256 vertices, out-of-range coordinates, collinear & bowtie/fold polygons", () => {
    const tooFew = validateZonePolygon("POLYGON", [
      { x_norm: 0.1, y_norm: 0.1 },
      { x_norm: 0.2, y_norm: 0.2 },
    ]);
    assert.strictEqual(tooFew.valid, false);
    assert.strictEqual(tooFew.code, "ZONE_TOO_FEW_VERTICES");

    const manyPts: NormalizedPoint[] = [];
    for (let i = 0; i < MAX_ZONE_VERTICES + 1; i += 1) {
      const angle = (2 * Math.PI * i) / (MAX_ZONE_VERTICES + 1);
      manyPts.push({
        x_norm: 0.5 + 0.2 * Math.cos(angle),
        y_norm: 0.5 + 0.2 * Math.sin(angle),
      });
    }
    const tooMany = validateZonePolygon("POLYGON", manyPts);
    assert.strictEqual(tooMany.valid, false);
    assert.strictEqual(tooMany.code, "ZONE_TOO_MANY_VERTICES");

    const oob = validateZonePolygon("POLYGON", [
      { x_norm: -0.01, y_norm: 0.1 },
      { x_norm: 0.5, y_norm: 0.1 },
      { x_norm: 0.5, y_norm: 0.5 },
    ]);
    assert.strictEqual(oob.valid, false);
    assert.strictEqual(oob.code, "COORDINATE_OUT_OF_RANGE");

    const collinear = validateZonePolygon("POLYGON", [
      { x_norm: 0.1, y_norm: 0.1 },
      { x_norm: 0.3, y_norm: 0.3 },
      { x_norm: 0.6, y_norm: 0.6 },
    ]);
    assert.strictEqual(collinear.valid, false);
    assert.strictEqual(collinear.code, "ZONE_DEGENERATE");

    // Symmetric bowtie has signedArea == 0, must still report ZONE_SELF_INTERSECTING
    const bowtie = validateZonePolygon("POLYGON", [
      { x_norm: 0.1, y_norm: 0.1 },
      { x_norm: 0.5, y_norm: 0.5 },
      { x_norm: 0.5, y_norm: 0.1 },
      { x_norm: 0.1, y_norm: 0.5 },
    ]);
    assert.strictEqual(bowtie.valid, false);
    assert.strictEqual(bowtie.code, "ZONE_SELF_INTERSECTING");

    // 180-degree fold-back spike
    const fold = validateZonePolygon("POLYGON", [
      { x_norm: 0.1, y_norm: 0.1 },
      { x_norm: 0.5, y_norm: 0.1 },
      { x_norm: 0.3, y_norm: 0.1 },
      { x_norm: 0.3, y_norm: 0.5 },
    ]);
    assert.strictEqual(fold.valid, false);
    assert.strictEqual(fold.code, "ZONE_SELF_INTERSECTING");
  });

  test("positive-area overlap rejects overlaps, inscribed & identical polygons while allowing shared-edge touch", () => {
    const leftRect = makeRectangleVertices({ x_norm: 0.1, y_norm: 0.1 }, { x_norm: 0.4, y_norm: 0.5 });
    const touchingRightRect = makeRectangleVertices(
      { x_norm: 0.4, y_norm: 0.1 },
      { x_norm: 0.7, y_norm: 0.5 }
    );
    const touchingCornerRect = makeRectangleVertices(
      { x_norm: 0.4, y_norm: 0.5 },
      { x_norm: 0.7, y_norm: 0.8 }
    );
    assert.strictEqual(polygonsOverlapPositiveArea(leftRect, touchingRightRect), false);
    assert.strictEqual(polygonsOverlapPositiveArea(leftRect, touchingCornerRect), false);

    // Partial overlap
    const overlapping = makeRectangleVertices({ x_norm: 0.35, y_norm: 0.2 }, { x_norm: 0.6, y_norm: 0.6 });
    assert.strictEqual(polygonsOverlapPositiveArea(leftRect, overlapping), true);

    // Identical polygon (and reversed winding)
    assert.strictEqual(polygonsOverlapPositiveArea(leftRect, [...leftRect].reverse()), true);

    // Diamond inscribed inside square (all vertices lie on boundary of outer square!)
    const outer = makeRectangleVertices({ x_norm: 0.0, y_norm: 0.0 }, { x_norm: 1.0, y_norm: 1.0 });
    const inscribedDiamond: NormalizedPoint[] = [
      { x_norm: 0.5, y_norm: 0.0 },
      { x_norm: 1.0, y_norm: 0.5 },
      { x_norm: 0.5, y_norm: 1.0 },
      { x_norm: 0.0, y_norm: 0.5 },
    ];
    assert.strictEqual(polygonsOverlapPositiveArea(outer, inscribedDiamond), true);
    assert.strictEqual(polygonsOverlapPositiveArea(inscribedDiamond, outer), true);
  });

  test("boundary-inclusive PiP and deterministic BigInt(zone_id) ascending tie-break", () => {
    const zLeft: Pick<SpatialZone, "zone_id" | "vertices"> = {
      zone_id: "100",
      vertices: makeRectangleVertices({ x_norm: 0.1, y_norm: 0.1 }, { x_norm: 0.4, y_norm: 0.5 }),
    };
    const zRight: Pick<SpatialZone, "zone_id" | "vertices"> = {
      zone_id: "20",
      vertices: makeRectangleVertices({ x_norm: 0.4, y_norm: 0.1 }, { x_norm: 0.7, y_norm: 0.5 }),
    };

    const sharedEdgePt: NormalizedPoint = { x_norm: 0.4, y_norm: 0.3 };
    assert.strictEqual(pointInOrOnPolygon(sharedEdgePt, zLeft.vertices), true);
    assert.strictEqual(pointInPolygonStrict(sharedEdgePt, zLeft.vertices), false);

    // Numeric BigInt order: 20 < 100 (whereas lexicographical "100" < "20" would be wrong!)
    assert.strictEqual(resolveZoneIdInclusive(sharedEdgePt, [zLeft, zRight]), "20");
    assert.strictEqual(resolveZoneIdInclusive(sharedEdgePt, [zRight, zLeft]), "20");

    // Strictly inside zLeft
    assert.strictEqual(resolveZoneIdInclusive({ x_norm: 0.2, y_norm: 0.3 }, [zLeft, zRight]), "100");
    // Outside both
    assert.strictEqual(resolveZoneIdInclusive({ x_norm: 0.9, y_norm: 0.9 }, [zLeft, zRight]), null);
    // Tolerance check within epsilon
    assert.strictEqual(
      pointInOrOnPolygon({ x_norm: 0.1 - GEOMETRY_EPSILON * 0.5, y_norm: 0.25 }, zLeft.vertices),
      true
    );
  });

  test("polygonTopLeftAnchor handles empty and non-finite inputs", () => {
    assert.strictEqual(polygonTopLeftAnchor([]), null);
    assert.strictEqual(
      polygonTopLeftAnchor([
        { x_norm: Number.NaN, y_norm: 0.2 },
        { x_norm: 0.3, y_norm: Number.POSITIVE_INFINITY },
        { x_norm: Number.NEGATIVE_INFINITY, y_norm: Number.NaN },
      ]),
      null
    );
  });

  test("polygonTopLeftAnchor returns exact top-left corner for RECTANGLE regardless of vertex winding", () => {
    const rect = makeRectangleVertices({ x_norm: 0.15, y_norm: 0.25 }, { x_norm: 0.65, y_norm: 0.8 });
    const expected = { x_norm: 0.15, y_norm: 0.25 };
    assert.deepStrictEqual(polygonTopLeftAnchor(rect), expected);

    // Rotated and reversed windings produce identical top-left anchor
    for (let shift = 1; shift < rect.length; shift += 1) {
      const rotated = [...rect.slice(shift), ...rect.slice(0, shift)];
      assert.deepStrictEqual(polygonTopLeftAnchor(rotated), expected);
    }
    assert.deepStrictEqual(polygonTopLeftAnchor([...rect].reverse()), expected);
  });

  test("polygonTopLeftAnchor returns (minX, minY) for concave polygon when bbox top-left is inside/on boundary", () => {
    const standardL: NormalizedPoint[] = [
      { x_norm: 0.1, y_norm: 0.1 },
      { x_norm: 0.5, y_norm: 0.1 },
      { x_norm: 0.5, y_norm: 0.3 },
      { x_norm: 0.3, y_norm: 0.3 },
      { x_norm: 0.3, y_norm: 0.6 },
      { x_norm: 0.1, y_norm: 0.6 },
    ];
    assert.deepStrictEqual(polygonTopLeftAnchor(standardL), { x_norm: 0.1, y_norm: 0.1 });
    assert.deepStrictEqual(polygonTopLeftAnchor([...standardL].reverse()), {
      x_norm: 0.1,
      y_norm: 0.1,
    });
  });

  test("polygonTopLeftAnchor picks deterministic top-left-most vertex when (minX, minY) lies outside polygon", () => {
    // Inverted L-shape with top-left cutout: bbox top-left (0.1, 0.1) is outside
    const invertedL: NormalizedPoint[] = [
      { x_norm: 0.4, y_norm: 0.1 },
      { x_norm: 0.7, y_norm: 0.1 },
      { x_norm: 0.7, y_norm: 0.6 },
      { x_norm: 0.1, y_norm: 0.6 },
      { x_norm: 0.1, y_norm: 0.4 },
      { x_norm: 0.4, y_norm: 0.4 },
    ];
    const expectedL = { x_norm: 0.4, y_norm: 0.1 };
    assert.deepStrictEqual(polygonTopLeftAnchor(invertedL), expectedL);
    for (let shift = 1; shift < invertedL.length; shift += 1) {
      const rotated = [...invertedL.slice(shift), ...invertedL.slice(0, shift)];
      assert.deepStrictEqual(polygonTopLeftAnchor(rotated), expectedL);
    }
    assert.deepStrictEqual(polygonTopLeftAnchor([...invertedL].reverse()), expectedL);

    // Upward-pointing triangle: bbox top-left (0.2, 0.1) is outside
    const upwardTriangle: NormalizedPoint[] = [
      { x_norm: 0.5, y_norm: 0.1 },
      { x_norm: 0.8, y_norm: 0.7 },
      { x_norm: 0.2, y_norm: 0.7 },
    ];
    assert.deepStrictEqual(polygonTopLeftAnchor(upwardTriangle), { x_norm: 0.5, y_norm: 0.1 });
    assert.deepStrictEqual(polygonTopLeftAnchor([...upwardTriangle].reverse()), {
      x_norm: 0.5,
      y_norm: 0.1,
    });

    // Diamond: bbox top-left (0.2, 0.1) is outside
    const diamond: NormalizedPoint[] = [
      { x_norm: 0.5, y_norm: 0.1 },
      { x_norm: 0.8, y_norm: 0.5 },
      { x_norm: 0.5, y_norm: 0.9 },
      { x_norm: 0.2, y_norm: 0.5 },
    ];
    assert.deepStrictEqual(polygonTopLeftAnchor(diamond), { x_norm: 0.5, y_norm: 0.1 });
    assert.deepStrictEqual(
      polygonTopLeftAnchor([diamond[2], diamond[3], diamond[0], diamond[1]]),
      { x_norm: 0.5, y_norm: 0.1 }
    );
  });

  test("polygonTopLeftAnchor deterministically breaks near-tie top y_norm within GEOMETRY_EPSILON by smallest x_norm", () => {
    // Inverted L where top-right vertex is 0.5 * GEOMETRY_EPSILON higher than top-left vertex
    const nearTiePoly: NormalizedPoint[] = [
      { x_norm: 0.7, y_norm: 0.1 },
      { x_norm: 0.7, y_norm: 0.6 },
      { x_norm: 0.1, y_norm: 0.6 },
      { x_norm: 0.1, y_norm: 0.4 },
      { x_norm: 0.4, y_norm: 0.4 },
      { x_norm: 0.4, y_norm: 0.1 + GEOMETRY_EPSILON * 0.5 },
    ];
    const expected = { x_norm: 0.4, y_norm: 0.1 + GEOMETRY_EPSILON * 0.5 };
    assert.deepStrictEqual(polygonTopLeftAnchor(nearTiePoly), expected);
    assert.deepStrictEqual(polygonTopLeftAnchor([...nearTiePoly].reverse()), expected);
    assert.deepStrictEqual(
      polygonTopLeftAnchor([...nearTiePoly.slice(3), ...nearTiePoly.slice(0, 3)]),
      expected
    );

    // Exact x_norm tie within top epsilon picks smaller y_norm regardless of order
    const exactXTie: NormalizedPoint[] = [
      { x_norm: 0.4, y_norm: 0.1 + GEOMETRY_EPSILON * 0.5 },
      { x_norm: 0.4, y_norm: 0.1 },
    ];
    assert.deepStrictEqual(polygonTopLeftAnchor(exactXTie), { x_norm: 0.4, y_norm: 0.1 });
    assert.deepStrictEqual(polygonTopLeftAnchor([...exactXTie].reverse()), {
      x_norm: 0.4,
      y_norm: 0.1,
    });
  });

  test("polygonTopLeftAnchor preserves [0, 1] boundary corners and clamps out-of-range / -0 values", () => {
    const fullMapRect = makeRectangleVertices(
      { x_norm: 0, y_norm: 0 },
      { x_norm: 1, y_norm: 1 }
    );
    const originAnchor = polygonTopLeftAnchor(fullMapRect);
    assert.deepStrictEqual(originAnchor, { x_norm: 0, y_norm: 0 });
    assert.strictEqual(Object.is(originAnchor?.x_norm, -0), false);
    assert.strictEqual(Object.is(originAnchor?.y_norm, -0), false);

    // Exact (1, 1) boundary corner
    const bottomRightPt = polygonTopLeftAnchor([{ x_norm: 1, y_norm: 1 }]);
    assert.deepStrictEqual(bottomRightPt, { x_norm: 1, y_norm: 1 });

    // Out-of-range negative and -0 coordinates clamp to +0
    const negOutOfRange = polygonTopLeftAnchor([
      { x_norm: -0.25, y_norm: -0 },
      { x_norm: 0.5, y_norm: -0 },
      { x_norm: 0.5, y_norm: 0.5 },
      { x_norm: -0.25, y_norm: 0.5 },
    ]);
    assert.deepStrictEqual(negOutOfRange, { x_norm: 0, y_norm: 0 });
    assert.strictEqual(Object.is(negOutOfRange?.x_norm, -0), false);
    assert.strictEqual(Object.is(negOutOfRange?.y_norm, -0), false);

    // Out-of-range > 1 coordinates clamp to 1
    const highOutOfRange = polygonTopLeftAnchor([
      { x_norm: 1.4, y_norm: 1.2 },
      { x_norm: 1.8, y_norm: 1.6 },
    ]);
    assert.deepStrictEqual(highOutOfRange, { x_norm: 1, y_norm: 1 });
  });

  test("polygonCentroid remains backward compatible", () => {
    assert.strictEqual(polygonCentroid([]), null);
    const rect = makeRectangleVertices({ x_norm: 0.2, y_norm: 0.4 }, { x_norm: 0.6, y_norm: 0.8 });
    const c = polygonCentroid(rect);
    assert.ok(c !== null);
    assert.ok(Math.abs(c.x_norm - 0.4) < 1e-12);
    assert.ok(Math.abs(c.y_norm - 0.6) < 1e-12);
  });
});
