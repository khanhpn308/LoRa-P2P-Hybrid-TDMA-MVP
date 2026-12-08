import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  GEOMETRY_EPSILON,
  MAX_ZONE_VERTICES,
  makeRectangleVertices,
  pointInOrOnPolygon,
  pointInPolygonStrict,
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
});
