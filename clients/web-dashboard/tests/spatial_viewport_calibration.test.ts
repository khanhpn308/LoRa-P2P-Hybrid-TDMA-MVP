import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  computeFitFrame,
  focusNormalizedBox,
  forwardProjectNormalized,
  inverseProjectViewportPoint,
  shouldCommitContainerResize,
  zoomViewportAtPoint,
} from "../src/lib/spatial/viewport.ts";
import {
  classifyAspectRatioDelta,
  computeCalibration,
  computeNodeGatewayDistance2dM,
  computeRulerMeasurement,
  computeScaleBar,
  formatDistanceMeters,
} from "../src/lib/spatial/calibration.ts";
import {
  beginPointerGesture,
  canDragDevice,
  cancelPointerGesture,
  endPointerGesture,
  movePointerGesture,
} from "../src/lib/spatial/gestures.ts";
import {
  buildNodeDetailHref,
  parseGatewayIdQuery,
  parseNodeDetailNumericId,
} from "../src/lib/spatial/navigation.ts";
import type { GatewayPlacement, NodePlacement, SpatialMap } from "../src/types/spatial.ts";

describe("Spatial Viewport, Calibration, Gesture FSM & Multi-Gateway Navigation", () => {
  test("affine viewport roundtrip error < 1e-9 across scale [0.5, 8.0], pan, and fitFrame 0.5px hysteresis", () => {
    assert.strictEqual(
      shouldCommitContainerResize({ width: 720, height: 480 }, { width: 720.49, height: 480.2 }),
      false
    );
    assert.strictEqual(
      shouldCommitContainerResize({ width: 720, height: 480 }, { width: 720.5, height: 480 }),
      true
    );

    const base = computeFitFrame(720, 500, 2000, 1000);
    assert.strictEqual(base.baseWidth, 720);
    assert.strictEqual(base.baseHeight, 360);
    assert.strictEqual(base.offsetX, 0);
    assert.strictEqual(base.offsetY, 70);

    const scales = [0.5, 1.0, 2.5, 8.0];
    const pts = [
      { x_norm: 0.1, y_norm: 0.2 },
      { x_norm: 0.25, y_norm: 0.6 },
      { x_norm: 0.9999, y_norm: 0.0001 },
    ];

    for (const targetScale of scales) {
      const zoomed = zoomViewportAtPoint(base, targetScale, 310, 220);
      for (const pt of pts) {
        const screen = forwardProjectNormalized(zoomed, pt);
        const recovered = inverseProjectViewportPoint(zoomed, screen.x, screen.y);
        assert.ok(recovered !== null);
        assert.ok(Math.abs(recovered.x_norm - pt.x_norm) < 1e-9);
        assert.ok(Math.abs(recovered.y_norm - pt.y_norm) < 1e-9);
      }
    }

    // Cursor-anchored zoom keeps the point under the cursor stationary
    const anchor = { x: 280, y: 190 };
    const beforePt = inverseProjectViewportPoint(base, anchor.x, anchor.y);
    assert.ok(beforePt !== null);
    const afterZoom = zoomViewportAtPoint(base, 3.0, anchor.x, anchor.y);
    const afterPt = inverseProjectViewportPoint(afterZoom, anchor.x, anchor.y);
    assert.ok(afterPt !== null);
    assert.ok(Math.abs(afterPt.x_norm - beforePt.x_norm) < 1e-12);
    assert.ok(Math.abs(afterPt.y_norm - beforePt.y_norm) < 1e-12);

    // Focus to zone centers its midpoint
    const focused = focusNormalizedBox(base, { xMin: 0.1, yMin: 0.2, xMax: 0.4, yMax: 0.5 });
    const midScreen = forwardProjectNormalized(focused, { x_norm: 0.25, y_norm: 0.35 });
    assert.ok(Math.abs(midScreen.x - base.containerWidth / 2) < 1e-9);
    assert.ok(Math.abs(midScreen.y - base.containerHeight / 2) < 1e-9);
  });

  test("2-point CAD calibration (<0.1% error), 4-gate distance guard, 1-2-5 Scale Bar, and AR delta classifier", () => {
    const calRes = computeCalibration(
      2000,
      1000,
      { x_norm: 0.1, y_norm: 0.2 },
      { x_norm: 0.2, y_norm: 0.2 },
      100.0
    );
    assert.strictEqual(calRes.ok, true);
    if (!calRes.ok) return;
    assert.strictEqual(calRes.calibration.pixel_distance_px, 200);
    assert.strictEqual(calRes.calibration.scale_m_per_px, 0.5);

    // Reject coincident points (<10px) and <= 0m
    const tooClose = computeCalibration(
      2000,
      1000,
      { x_norm: 0.1, y_norm: 0.2 },
      { x_norm: 0.102, y_norm: 0.2 },
      10
    );
    assert.strictEqual(tooClose.ok, false);
    if (!tooClose.ok) assert.strictEqual(tooClose.code, "CALIBRATION_POINTS_TOO_CLOSE");

    const nonPositive = computeCalibration(
      2000,
      1000,
      { x_norm: 0.1, y_norm: 0.2 },
      { x_norm: 0.2, y_norm: 0.2 },
      0
    );
    assert.strictEqual(nonPositive.ok, false);
    if (!nonPositive.ok) assert.strictEqual(nonPositive.code, "INVALID_CALIBRATION_DISTANCE");

    const map: Pick<
      SpatialMap,
      "map_id" | "image_width_px" | "image_height_px" | "calibration_status" | "calibration"
    > = {
      map_id: "1",
      image_width_px: 2000,
      image_height_px: 1000,
      calibration_status: "VALID",
      calibration: calRes.calibration,
    };
    const gw: Pick<GatewayPlacement, "map_id" | "x_norm" | "y_norm"> = {
      map_id: "1",
      x_norm: 0.1,
      y_norm: 0.2,
    };
    const node: Pick<NodePlacement, "map_id" | "x_norm" | "y_norm"> = {
      map_id: "1",
      x_norm: 0.25,
      y_norm: 0.6,
    };

    const dist = computeNodeGatewayDistance2dM(map, node, gw);
    assert.ok(dist !== null);
    assert.ok(Math.abs(dist - 250.0) < 1e-9);
    assert.strictEqual(formatDistanceMeters(dist), "250.0 m");

    // 4-gate guards: STALE, UNCONFIGURED, UNPLACED, cross-map all return null -> '—'
    assert.strictEqual(
      computeNodeGatewayDistance2dM({ ...map, calibration_status: "STALE" }, node, gw),
      null
    );
    assert.strictEqual(
      computeNodeGatewayDistance2dM({ ...map, calibration_status: "UNCONFIGURED", calibration: null }, node, gw),
      null
    );
    assert.strictEqual(
      computeNodeGatewayDistance2dM(map, { ...node, x_norm: null, y_norm: null }, gw),
      null
    );
    assert.strictEqual(
      computeNodeGatewayDistance2dM(map, node, { ...gw, map_id: "2" }),
      null
    );
    assert.strictEqual(formatDistanceMeters(null), "—");

    // Dynamic 1-2-5 Scale Bar
    const frame = computeFitFrame(720, 500, 2000, 1000, 2.0);
    const bar = computeScaleBar(frame, map);
    assert.strictEqual(bar.isUncalibrated, false);
    assert.strictEqual(bar.isStale, false);
    assert.strictEqual(bar.unit, "m");
    assert.ok(bar.widthPx >= 40 && bar.widthPx <= 160);

    // Ephemeral Ruler
    const ruler = computeRulerMeasurement(map, { x_norm: 0.1, y_norm: 0.2 }, { x_norm: 0.25, y_norm: 0.6 });
    assert.ok(Math.abs(ruler.pixelDistance - 500) < 1e-9);
    assert.ok(ruler.metersDistance !== null && Math.abs(ruler.metersDistance - 250) < 1e-9);

    // Aspect Ratio classifier (<= 0.5% vs > 0.5%)
    const within = classifyAspectRatioDelta(2000, 1000, 4000, 2008); // 0.398%
    assert.strictEqual(within.requiresConfirmReset, false);
    const exceeded = classifyAspectRatioDelta(2000, 1000, 2000, 1200); // 16.67%
    assert.strictEqual(exceeded.requiresConfirmReset, true);
  });

  test("<5.0 CSS px click navigates vs >=5.0 CSS px drag commits/cancels and enforces RBAC", () => {
    assert.strictEqual(canDragDevice("ADMIN", "gateway", "EDIT_PLACEMENT", false), true);
    assert.strictEqual(canDragDevice("OPERATOR", "gateway", "EDIT_PLACEMENT", false), false);
    assert.strictEqual(canDragDevice("OPERATOR", "node", "EDIT_PLACEMENT", false), true);
    assert.strictEqual(canDragDevice("VIEWER", "node", "EDIT_PLACEMENT", false), false);
    assert.strictEqual(canDragDevice("ADMIN", "node", "PRESENTATION", false), false);
    assert.strictEqual(canDragDevice("ADMIN", "node", "EDIT_PLACEMENT", true), false);

    const target = {
      kind: "node" as const,
      gatewayId: "GW-01",
      nodeId: 12,
      origin: { x_norm: 0.25, y_norm: 0.6 },
      revision: 3,
    };

    // < 5px click -> NAVIGATE_DETAIL
    let st = beginPointerGesture(1, 100, 100, target, true);
    let step = movePointerGesture(st, 1, 103, 103); // hypot(3,3) = 4.24 < 5.0
    assert.strictEqual(step.action.type, "NONE");
    const upClick = endPointerGesture(step.state, 1, 103, 103);
    assert.strictEqual(upClick.action.type, "NAVIGATE_DETAIL");

    // >= 5px drag with permission -> START_DRAG -> UPDATE_DRAG -> COMMIT_DRAG
    st = beginPointerGesture(2, 100, 100, target, true);
    step = movePointerGesture(st, 2, 105, 100); // exactly 5.0 px
    assert.strictEqual(step.action.type, "START_DRAG");
    const move2 = movePointerGesture(step.state, 2, 130, 120);
    assert.strictEqual(move2.action.type, "UPDATE_DRAG");
    const commit = endPointerGesture(move2.state, 2, 130, 120);
    assert.strictEqual(commit.action.type, "COMMIT_DRAG");

    // Escape / pointercancel during drag -> ROLLBACK_DRAG
    st = beginPointerGesture(3, 100, 100, target, true);
    step = movePointerGesture(st, 3, 110, 100);
    const rolled = cancelPointerGesture(step.state);
    assert.strictEqual(rolled.action.type, "ROLLBACK_DRAG");

    // >= 5px drag without permission -> SUPPRESS_CLICK (no navigate, no drag)
    st = beginPointerGesture(4, 100, 100, target, false);
    step = movePointerGesture(st, 4, 110, 100);
    assert.strictEqual(step.state.phase, "SUPPRESS_CLICK");
    const suppressedEnd = endPointerGesture(step.state, 4, 110, 100);
    assert.strictEqual(suppressedEnd.action.type, "NONE");
  });

  test("buildNodeDetailHref encodes multi-gateway ?gateway_id= and parses numeric node IDs", () => {
    assert.strictEqual(buildNodeDetailHref("GW-01", 12), "/nodes/N-012?gateway_id=GW-01");
    assert.strictEqual(buildNodeDetailHref("GW-02", 1), "/nodes/N-001?gateway_id=GW-02");
    assert.strictEqual(parseNodeDetailNumericId("N-012"), 12);
    assert.strictEqual(parseNodeDetailNumericId("1"), 1);
    assert.strictEqual(parseNodeDetailNumericId("invalid"), null);
    assert.strictEqual(parseGatewayIdQuery(" GW-01 "), "GW-01");
    assert.strictEqual(parseGatewayIdQuery("--"), undefined);
  });
});
