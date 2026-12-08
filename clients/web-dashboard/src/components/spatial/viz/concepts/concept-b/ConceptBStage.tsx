"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AlertSeverity } from "@/types/api";
import type {
  VizConceptStageProps,
  VizGatewayModel,
  VizLinkModel,
  VizLodTier,
  VizNodeModel,
  VizPacketFlowHandle,
} from "@/lib/spatial/viz/contracts";
import {
  computeCssToViewBoxScale,
  computeCurvedTrajectory,
  computeMarkerCounterScale,
  resolveVizLodTier,
  selectVisibleDistanceLinkKeys,
  trimLineEndpoints,
  type CurvedTrajectory,
  type DistanceLabelCandidate,
  type ScreenAabb,
} from "@/lib/spatial/viz/geometry";
import {
  compareSeverityPriority,
  formatRfTelemetryBadge,
  getVizThemeTokens,
  resolveGatewayStatusTokens,
  resolveMapBackdropFilter,
  resolveNodeStatusTokens,
  resolvePacketSeverityTokens,
  resolveRssiQualityTokens,
} from "@/lib/spatial/viz/tokens";
import { GsapPacketFlowLayer } from "@/components/spatial/viz/GsapPacketFlowLayer";
import {
  CONCEPT_B_APEX_PILL_OFFSET_CSS_PX,
  CONCEPT_B_CURVATURE_FACTOR,
  CONCEPT_B_GATEWAY_TRIM_CSS_PX,
  CONCEPT_B_NODE_TRIM_CSS_PX,
} from "./conceptBMeta";

const DRAG_THRESHOLD_CSS_PX = 5.0;
const COORD_CLAMP_MIN = 0.01;
const COORD_CLAMP_MAX = 0.99;
const COMPACT_PANE_WIDTH_CSS_PX = 520;
const TIER34_MAX_ACTIVE_CODE_PILLS = 6;
const TIER34_GATEWAY_CLEARANCE_CSS_PX = 48;
const TIER34_PILL_SPACING_CSS_PX = 40;
const GATEWAY_DISTANCE_PILL_OBSTACLE_CSS_PX = 34;

interface ComputedCurvedLink {
  link: VizLinkModel;
  curved: CurvedTrajectory;
  chordAngleDeg: number;
  chordLengthCssPx: number;
  initialTangentDeg: number;
  pillNormX: number;
  pillNormY: number;
  pillAnchorCssX: number;
  pillAnchorCssY: number;
  isDashedIdle: boolean;
  isHighlighted: boolean;
  isPacketActive: boolean;
}

interface ComputedZoneOverlay {
  zoneId: string;
  name: string;
  color: string;
  pointsAttr: string;
  labelNormX: number;
  labelNormY: number;
  widthCssPx: number;
}

interface ActivePointerDragSession {
  kind: "node" | "gateway";
  key: string;
  revision: number | undefined;
  pointerId: number;
  target: HTMLButtonElement;
  startClientX: number;
  startClientY: number;
  origXNorm: number;
  origYNorm: number;
  lastXNorm: number;
  lastYNorm: number;
  canDrag: boolean;
  isDragging: boolean;
}

function clampNorm(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(COORD_CLAMP_MIN, Math.min(COORD_CLAMP_MAX, v));
}

function resolveNodeVisualDiameterPx(lodTier: VizLodTier): number {
  if (lodTier === 4) return 14;
  if (lodTier === 3) return 16;
  return 20;
}

function resolveIdleArcWidthCssPx(lodTier: VizLodTier): number {
  if (lodTier === 1) return 1.35;
  if (lodTier === 2) return 1.25;
  if (lodTier === 3) return 1.1;
  return 0.95;
}

function resolveIdleArcOpacityFactor(lodTier: VizLodTier): number {
  if (lodTier === 1) return 1.0;
  if (lodTier === 2) return 0.9;
  if (lodTier === 3) return 0.74;
  return 0.58;
}

function hasValidRfReading(node: VizNodeModel): boolean {
  const hasRssi = typeof node.rssiDbm === "number" && Number.isFinite(node.rssiDbm);
  const hasSnr = typeof node.snrDb === "number" && Number.isFinite(node.snrDb);
  return hasRssi || hasSnr;
}

/**
 * Concept B — "Curved Data Stream"
 * Modern Dynamic Topology & Executive NOC Wall Presentation Stage.
 *
 * Implements the unified `VizConceptStageProps` contract on the Hybrid GSAP Core:
 * - L01: Non-destructive Base Map with `resolveMapBackdropFilter` applied strictly to `<img>`.
 * - L03: Modern planar spatial zones (0.09 fill, 1.2px perimeter, crisp rounded header pill).
 * - L04: Quadratic Bezier curved arcs (`curvatureFactor = 0.16`, `seedKey = link.linkKey`,
 *        trimmed `11px` Node / `16px` Gateway) matching `GsapPacketFlowLayer` (`curved-stream`)
 *        with 0.0px geometric deviation + tangent midpoint chevrons + curve-apex distance pills.
 * - L05: Layered concentric transponder disc nodes (with curve-tangent bearing pip) &
 *        34x34px dual-plate squircle network hubs.
 * - L06: Shared 24-slot `GsapPacketFlowLayer` (`flowStyle="curved-stream"`).
 * - L07: Non-colliding vertical-slotted progressive disclosure capsules (`+14px` nodeCode,
 *        `-16px` RF telemetry badge with left vertical RSSI-tier bar).
 */
export const ConceptBStage = React.memo(function ConceptBStage({
  map,
  zones,
  gateways,
  nodes,
  links,
  activeSlots,
  activeLinkKeys,
  activeNodeKeys,
  activeGatewayIds,
  packetFlowRef,
  onPacketSlotComplete,
  selection,
  frame,
  theme,
  mapBackdropMode = "original",
  distanceDisplayMode,
  showRfOverlay,
  showZoneOverlay = true,
  animationsEnabled,
  reducedMotion,
  canDragNodes,
  canDragGateways,
  lodTierOverride,
  onSelectNode,
  onSelectGateway,
  onHoverNode,
  onHoverGateway,
  onNavigateNodeDetail,
  onNavigateGatewayDetail,
  onNodeDrag,
  onNodeDragCommit,
  onGatewayDrag,
  onGatewayDragCommit,
}: VizConceptStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<ActivePointerDragSession | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);
  const handledByPointerUpRef = useRef<boolean>(false);
  const pendingReanchorNodeRef = useRef<string | null>(null);
  const pendingReanchorGatewayRef = useRef<string | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);

  const tokens = useMemo(() => getVizThemeTokens(theme), [theme]);
  const backdropSpec = useMemo(
    () => resolveMapBackdropFilter(mapBackdropMode ?? "original", theme),
    [mapBackdropMode, theme]
  );

  const safeImageW = Math.max(1, map.imageWidthPx || 1);
  const safeImageH = Math.max(1, map.imageHeightPx || 1);
  const safeBaseW = frame.baseWidth > 0 ? frame.baseWidth : 900;
  const safeBaseH =
    frame.baseHeight > 0 ? frame.baseHeight : (safeBaseW * safeImageH) / safeImageW;
  const safeScale = frame.scale > 0 ? frame.scale : 1;

  const vbPerCss = useMemo(
    () => computeCssToViewBoxScale(safeImageW, safeBaseW, safeScale),
    [safeImageW, safeBaseW, safeScale]
  );
  const markerCounterScale = useMemo(
    () => computeMarkerCounterScale(safeScale),
    [safeScale]
  );
  const lodTier: VizLodTier = useMemo(
    () => lodTierOverride ?? resolveVizLodTier(nodes.length, safeScale),
    [lodTierOverride, nodes.length, safeScale]
  );

  const nodeVisualDiameterPx = resolveNodeVisualDiameterPx(lodTier);
  const idleArcWidthCssPx = resolveIdleArcWidthCssPx(lodTier);
  const idleArcOpacityFactor = resolveIdleArcOpacityFactor(lodTier);

  // Sync GSAP particle trajectories right after dragged node/gateway coordinates commit
  useLayoutEffect(() => {
    const nodeKey = pendingReanchorNodeRef.current;
    if (nodeKey) {
      pendingReanchorNodeRef.current = null;
      packetFlowRef?.current?.reanchorNode(nodeKey);
    }
  }, [nodes, packetFlowRef]);

  useLayoutEffect(() => {
    const gwId = pendingReanchorGatewayRef.current;
    if (gwId) {
      pendingReanchorGatewayRef.current = null;
      packetFlowRef?.current?.reanchorGateway(gwId);
    }
  }, [gateways, packetFlowRef]);

  // Escape cancels an active drag gesture cleanly and restores original coordinates
  useEffect(() => {
    if (!draggingKey) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      const session = dragSessionRef.current;
      if (!session || !session.isDragging) return;
      ev.preventDefault();
      try {
        if (session.target.hasPointerCapture(session.pointerId)) {
          session.target.releasePointerCapture(session.pointerId);
        }
      } catch {
        // Ignore if pointer capture was already released
      }
      if (session.kind === "node") {
        pendingReanchorNodeRef.current = session.key;
        onNodeDrag?.(session.key, session.origXNorm, session.origYNorm);
        packetFlowRef?.current?.reanchorNode(session.key);
      } else {
        pendingReanchorGatewayRef.current = session.key;
        onGatewayDrag?.(session.key, session.origXNorm, session.origYNorm);
        packetFlowRef?.current?.reanchorGateway(session.key);
      }
      dragSessionRef.current = null;
      setDraggingKey(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [draggingKey, onGatewayDrag, onNodeDrag, packetFlowRef]);

  // Resolve highest active packet severity per Node and per Gateway for orthogonal RF halos
  const { severityByNodeKey, severityByGatewayId } = useMemo(() => {
    const nodeMap = new Map<string, AlertSeverity>();
    const gwMap = new Map<string, AlertSeverity>();
    for (const slot of activeSlots) {
      const prevNode = nodeMap.get(slot.nodeKey);
      if (!prevNode || compareSeverityPriority(slot.severity, prevNode) > 0) {
        nodeMap.set(slot.nodeKey, slot.severity);
      }
      const prevGw = gwMap.get(slot.gatewayId);
      if (!prevGw || compareSeverityPriority(slot.severity, prevGw) > 0) {
        gwMap.set(slot.gatewayId, slot.severity);
      }
    }
    return { severityByNodeKey: nodeMap, severityByGatewayId: gwMap };
  }, [activeSlots]);

  const hasFocusContext = Boolean(
    selection.selectedNodeKey ||
      selection.hoveredNodeKey ||
      selection.focusedNodeKey ||
      selection.selectedGatewayId ||
      selection.hoveredGatewayId
  );

  const stageCssWidth = safeBaseW * Math.max(0.5, Math.min(8, safeScale));
  const stageCssHeight = safeBaseH * Math.max(0.5, Math.min(8, safeScale));
  const isCompactPane = (frame.containerWidth || 960) < COMPACT_PANE_WIDTH_CSS_PX;

  // W7-03: In LOD Tiers 3-4 (50-100n), cap active-flight nodeCode capsules to <= 6
  // highest-severity nodes that lie >= 48 CSS px clear of every Gateway hub.
  const tier34ActiveCodeNodeKeys = useMemo(() => {
    const allowed = new Set<string>();
    if (lodTier < 3 || isCompactPane || activeNodeKeys.size === 0) {
      return allowed;
    }

    const candidates: Array<{
      nodeKey: string;
      xCss: number;
      yCss: number;
      severity: AlertSeverity;
    }> = [];

    for (const node of nodes) {
      if (!activeNodeKeys.has(node.nodeKey)) continue;
      const nx = node.xNorm * stageCssWidth;
      const ny = node.yNorm * stageCssHeight;

      let clearOfGateways = true;
      for (const gw of gateways) {
        const gx = gw.xNorm * stageCssWidth;
        const gy = gw.yNorm * stageCssHeight;
        if (Math.hypot(nx - gx, ny - gy) < TIER34_GATEWAY_CLEARANCE_CSS_PX) {
          clearOfGateways = false;
          break;
        }
      }
      if (!clearOfGateways) continue;

      candidates.push({
        nodeKey: node.nodeKey,
        xCss: nx,
        yCss: ny,
        severity: severityByNodeKey.get(node.nodeKey) ?? "P3_NORMAL",
      });
    }

    candidates.sort(
      (a, b) =>
        compareSeverityPriority(b.severity, a.severity) ||
        a.nodeKey.localeCompare(b.nodeKey)
    );

    const acceptedCoords: Array<{ xCss: number; yCss: number }> = [];
    for (const cand of candidates) {
      if (allowed.size >= TIER34_MAX_ACTIVE_CODE_PILLS) break;
      const collidesAccepted = acceptedCoords.some(
        (pt) =>
          Math.hypot(cand.xCss - pt.xCss, cand.yCss - pt.yCss) <
          TIER34_PILL_SPACING_CSS_PX
      );
      if (collidesAccepted) continue;
      allowed.add(cand.nodeKey);
      acceptedCoords.push({ xCss: cand.xCss, yCss: cand.yCss });
    }

    return allowed;
  }, [
    lodTier,
    isCompactPane,
    activeNodeKeys,
    nodes,
    gateways,
    stageCssWidth,
    stageCssHeight,
    severityByNodeKey,
  ]);

  // Precompute L03 Planar Zone polygons & safe top-left header anchors
  const computedZones = useMemo<ComputedZoneOverlay[]>(() => {
    if (showZoneOverlay === false || !zones || zones.length === 0) {
      return [];
    }
    const result: ComputedZoneOverlay[] = [];
    for (const zone of zones) {
      if (!zone.vertices || zone.vertices.length < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      const pts: string[] = [];
      for (const v of zone.vertices) {
        const vx = v.x_norm * safeImageW;
        const vy = v.y_norm * safeImageH;
        pts.push(`${vx.toFixed(1)},${vy.toFixed(1)}`);
        if (v.x_norm < minX) minX = v.x_norm;
        if (v.x_norm > maxX) maxX = v.x_norm;
        if (v.y_norm < minY) minY = v.y_norm;
      }
      const widthCssPx = (maxX - minX) * stageCssWidth;
      result.push({
        zoneId: zone.zone_id,
        name: zone.name,
        color: zone.color || tokens.interactive,
        pointsAttr: pts.join(" "),
        labelNormX: minX,
        labelNormY: minY,
        widthCssPx,
      });
    }
    return result;
  }, [showZoneOverlay, zones, safeImageW, safeImageH, stageCssWidth, tokens.interactive]);

  // Precompute L04 Quadratic Bezier arcs (100.0% aligned to GsapPacketFlowLayer curved-stream)
  const { computedLinks, initialTangentByNodeKey } = useMemo(() => {
    const startTrimVb = CONCEPT_B_NODE_TRIM_CSS_PX * vbPerCss;
    const endTrimVb = CONCEPT_B_GATEWAY_TRIM_CSS_PX * vbPerCss;
    const pillOffsetVb = CONCEPT_B_APEX_PILL_OFFSET_CSS_PX * vbPerCss;

    const list: ComputedCurvedLink[] = [];
    const tangentMap = new Map<string, number>();

    for (const link of links) {
      const sx = link.fromXNorm * safeImageW;
      const sy = link.fromYNorm * safeImageH;
      const dx = link.toXNorm * safeImageW;
      const dy = link.toYNorm * safeImageH;

      const trimmed = trimLineEndpoints(sx, sy, dx, dy, startTrimVb, endTrimVb);
      const curved = computeCurvedTrajectory(
        trimmed.x1,
        trimmed.y1,
        trimmed.x2,
        trimmed.y2,
        link.linkKey,
        CONCEPT_B_CURVATURE_FACTOR
      );

      // Initial tangent at t = 0: B'(0) = 2 * (P1 - P0)
      const tanDx = curved.cx - curved.x1;
      const tanDy = curved.cy - curved.y1;
      const initialTangentDeg =
        Math.hypot(tanDx, tanDy) > 1e-4
          ? (Math.atan2(tanDy, tanDx) * 180) / Math.PI
          : trimmed.angleDeg;
      tangentMap.set(link.nodeKey, initialTangentDeg);

      // Exact quadratic Bezier midpoint apex at t = 0.5 + convex normal offset
      const apexX = 0.25 * curved.x1 + 0.5 * curved.cx + 0.25 * curved.x2;
      const apexY = 0.25 * curved.y1 + 0.5 * curved.cy + 0.25 * curved.y2;

      const chordDx = curved.x2 - curved.x1;
      const chordDy = curved.y2 - curved.y1;
      const chordLen = Math.hypot(chordDx, chordDy);
      const normalX = chordLen > 1e-4 ? (-chordDy / chordLen) * curved.bendSign : 0;
      const normalY = chordLen > 1e-4 ? (chordDx / chordLen) * curved.bendSign : -1;

      const pillVbX = apexX + normalX * pillOffsetVb;
      const pillVbY = apexY + normalY * pillOffsetVb;
      const pillNormX = Math.max(0.02, Math.min(0.98, pillVbX / safeImageW));
      const pillNormY = Math.max(0.02, Math.min(0.98, pillVbY / safeImageH));

      const isDashedIdle =
        link.nodeStatus === "OFFLINE" ||
        link.nodeStatus === "HANDSHAKE_FAIL" ||
        link.nodeStatus === "UNSYNCED" ||
        link.nodeStatus === "UNKNOWN";

      const isHighlighted =
        link.nodeKey === selection.selectedNodeKey ||
        link.nodeKey === selection.hoveredNodeKey ||
        link.nodeKey === selection.focusedNodeKey ||
        link.gatewayId === selection.selectedGatewayId ||
        link.gatewayId === selection.hoveredGatewayId;

      const isPacketActive = activeLinkKeys.has(link.linkKey);

      list.push({
        link,
        curved,
        chordAngleDeg: trimmed.angleDeg,
        chordLengthCssPx: trimmed.chordLength / Math.max(1e-6, vbPerCss),
        initialTangentDeg,
        pillNormX,
        pillNormY,
        pillAnchorCssX: pillNormX * stageCssWidth,
        pillAnchorCssY: pillNormY * stageCssHeight,
        isDashedIdle,
        isHighlighted,
        isPacketActive,
      });
    }

    return { computedLinks: list, initialTangentByNodeKey: tangentMap };
  }, [
    links,
    safeImageW,
    safeImageH,
    vbPerCss,
    stageCssWidth,
    stageCssHeight,
    selection.selectedNodeKey,
    selection.hoveredNodeKey,
    selection.focusedNodeKey,
    selection.selectedGatewayId,
    selection.hoveredGatewayId,
    activeLinkKeys,
  ]);

  // Screen-space AABB collision suppression for Apex Distance Pills
  const visibleDistanceLinkKeys = useMemo(() => {
    const occupiedBoxesCssPx: ScreenAabb[] = [];
    for (const gw of gateways) {
      const gx = gw.xNorm * stageCssWidth;
      const gy = gw.yNorm * stageCssHeight;
      occupiedBoxesCssPx.push({
        minX: gx - GATEWAY_DISTANCE_PILL_OBSTACLE_CSS_PX,
        maxX: gx + GATEWAY_DISTANCE_PILL_OBSTACLE_CSS_PX,
        minY: gy - GATEWAY_DISTANCE_PILL_OBSTACLE_CSS_PX,
        maxY: gy + GATEWAY_DISTANCE_PILL_OBSTACLE_CSS_PX + 4,
      });
    }
    const nodeHalf = nodeVisualDiameterPx * 0.5 + 4;
    for (const node of nodes) {
      const nx = node.xNorm * stageCssWidth;
      const ny = node.yNorm * stageCssHeight;
      occupiedBoxesCssPx.push({
        minX: nx - nodeHalf,
        maxX: nx + nodeHalf,
        minY: ny - nodeHalf,
        maxY: ny + nodeHalf,
      });
    }

    const candidates: DistanceLabelCandidate[] = computedLinks.map((item) => ({
      linkKey: item.link.linkKey,
      label: item.link.distanceLabel,
      hasCalibratedDistance: item.link.distanceMeters !== null,
      anchorCssX: item.pillAnchorCssX,
      anchorCssY: item.pillAnchorCssY,
      chordLengthCssPx: item.chordLengthCssPx,
      isSelectedOrHovered: item.isHighlighted,
      isActiveAnimation: item.isPacketActive,
    }));

    return selectVisibleDistanceLinkKeys(candidates, {
      mode: distanceDisplayMode,
      lodTier,
      occupiedBoxesCssPx,
      pillHeightCssPx: 18,
      charWidthCssPx: 6.2,
      pillPadXCssPx: 8,
      collisionMarginCssPx: 4,
    });
  }, [
    gateways,
    nodes,
    computedLinks,
    stageCssWidth,
    stageCssHeight,
    nodeVisualDiameterPx,
    distanceDisplayMode,
    lodTier,
  ]);

  // Split resting vs illuminated arcs so focused flow chains always render on top
  const { restingLinks, illuminatedLinks } = useMemo(() => {
    const resting: ComputedCurvedLink[] = [];
    const illuminated: ComputedCurvedLink[] = [];
    for (const item of computedLinks) {
      if (item.isHighlighted) {
        illuminated.push(item);
      } else {
        resting.push(item);
      }
    }
    return { restingLinks: resting, illuminatedLinks: illuminated };
  }, [computedLinks]);

  const computePointerNormCoords = useCallback(
    (clientX: number, clientY: number): { xNorm: number; yNorm: number } | null => {
      const el = stageRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        xNorm: clampNorm((clientX - rect.left) / rect.width),
        yNorm: clampNorm((clientY - rect.top) / rect.height),
      };
    },
    []
  );

  // Pointer Gesture Handlers for Nodes (<5.0 CSS px click vs >=5.0 CSS px drag)
  const handleNodePointerDown = useCallback(
    (node: VizNodeModel, ev: React.PointerEvent<HTMLButtonElement>) => {
      if (ev.button !== 0 && ev.pointerType === "mouse") return;
      ev.stopPropagation();
      suppressNextClickRef.current = false;
      handledByPointerUpRef.current = false;
      const target = ev.currentTarget;
      try {
        target.setPointerCapture(ev.pointerId);
      } catch {
        // Ignore unsupported pointer capture environments
      }
      const canDrag = canDragNodes !== false && typeof onNodeDrag === "function";
      dragSessionRef.current = {
        kind: "node",
        key: node.nodeKey,
        revision: node.revision,
        pointerId: ev.pointerId,
        target,
        startClientX: ev.clientX,
        startClientY: ev.clientY,
        origXNorm: node.xNorm,
        origYNorm: node.yNorm,
        lastXNorm: node.xNorm,
        lastYNorm: node.yNorm,
        canDrag,
        isDragging: false,
      };
    },
    [canDragNodes, onNodeDrag]
  );

  const handleNodePointerMove = useCallback(
    (node: VizNodeModel, ev: React.PointerEvent<HTMLButtonElement>) => {
      const session = dragSessionRef.current;
      if (
        !session ||
        session.kind !== "node" ||
        session.key !== node.nodeKey ||
        session.pointerId !== ev.pointerId
      ) {
        return;
      }
      ev.stopPropagation();
      if (!session.canDrag) return;

      if (!session.isDragging) {
        const dist = Math.hypot(
          ev.clientX - session.startClientX,
          ev.clientY - session.startClientY
        );
        if (dist < DRAG_THRESHOLD_CSS_PX) return;
        session.isDragging = true;
        setDraggingKey(node.nodeKey);
      }

      const norm = computePointerNormCoords(ev.clientX, ev.clientY);
      if (!norm) return;
      session.lastXNorm = norm.xNorm;
      session.lastYNorm = norm.yNorm;
      pendingReanchorNodeRef.current = node.nodeKey;
      onNodeDrag?.(node.nodeKey, norm.xNorm, norm.yNorm);
      packetFlowRef?.current?.reanchorNode(node.nodeKey);
    },
    [computePointerNormCoords, onNodeDrag, packetFlowRef]
  );

  const handleNodePointerUp = useCallback(
    (node: VizNodeModel, ev: React.PointerEvent<HTMLButtonElement>) => {
      const session = dragSessionRef.current;
      if (
        !session ||
        session.kind !== "node" ||
        session.key !== node.nodeKey ||
        session.pointerId !== ev.pointerId
      ) {
        return;
      }
      ev.stopPropagation();
      try {
        if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
          ev.currentTarget.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // Ignore if already released
      }

      const wasDragging = session.isDragging;
      const finalX = session.lastXNorm;
      const finalY = session.lastYNorm;
      const rev = session.revision;
      dragSessionRef.current = null;

      if (wasDragging) {
        suppressNextClickRef.current = true;
        handledByPointerUpRef.current = false;
        setDraggingKey(null);
        pendingReanchorNodeRef.current = node.nodeKey;
        onNodeDragCommit?.(node.nodeKey, finalX, finalY, rev);
        packetFlowRef?.current?.reanchorNode(node.nodeKey);
      } else {
        handledByPointerUpRef.current = true;
        onSelectNode?.(
          selection.selectedNodeKey === node.nodeKey ? null : node.nodeKey
        );
      }
    },
    [onNodeDragCommit, onSelectNode, packetFlowRef, selection.selectedNodeKey]
  );

  const handleNodePointerCancel = useCallback(
    (node: VizNodeModel, ev: React.PointerEvent<HTMLButtonElement>) => {
      const session = dragSessionRef.current;
      if (
        !session ||
        session.kind !== "node" ||
        session.key !== node.nodeKey ||
        session.pointerId !== ev.pointerId
      ) {
        return;
      }
      ev.stopPropagation();
      try {
        if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
          ev.currentTarget.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // Ignore if already released
      }
      if (session.isDragging) {
        pendingReanchorNodeRef.current = node.nodeKey;
        onNodeDrag?.(node.nodeKey, session.origXNorm, session.origYNorm);
        packetFlowRef?.current?.reanchorNode(node.nodeKey);
        setDraggingKey(null);
      }
      dragSessionRef.current = null;
    },
    [onNodeDrag, packetFlowRef]
  );

  // Pointer Gesture Handlers for Gateways (<5.0 CSS px click vs >=5.0 CSS px drag)
  const handleGatewayPointerDown = useCallback(
    (gw: VizGatewayModel, ev: React.PointerEvent<HTMLButtonElement>) => {
      if (ev.button !== 0 && ev.pointerType === "mouse") return;
      ev.stopPropagation();
      suppressNextClickRef.current = false;
      handledByPointerUpRef.current = false;
      const target = ev.currentTarget;
      try {
        target.setPointerCapture(ev.pointerId);
      } catch {
        // Ignore unsupported pointer capture environments
      }
      const canDrag =
        canDragGateways !== false && typeof onGatewayDrag === "function";
      dragSessionRef.current = {
        kind: "gateway",
        key: gw.gatewayId,
        revision: gw.revision,
        pointerId: ev.pointerId,
        target,
        startClientX: ev.clientX,
        startClientY: ev.clientY,
        origXNorm: gw.xNorm,
        origYNorm: gw.yNorm,
        lastXNorm: gw.xNorm,
        lastYNorm: gw.yNorm,
        canDrag,
        isDragging: false,
      };
    },
    [canDragGateways, onGatewayDrag]
  );

  const handleGatewayPointerMove = useCallback(
    (gw: VizGatewayModel, ev: React.PointerEvent<HTMLButtonElement>) => {
      const session = dragSessionRef.current;
      if (
        !session ||
        session.kind !== "gateway" ||
        session.key !== gw.gatewayId ||
        session.pointerId !== ev.pointerId
      ) {
        return;
      }
      ev.stopPropagation();
      if (!session.canDrag) return;

      if (!session.isDragging) {
        const dist = Math.hypot(
          ev.clientX - session.startClientX,
          ev.clientY - session.startClientY
        );
        if (dist < DRAG_THRESHOLD_CSS_PX) return;
        session.isDragging = true;
        setDraggingKey(`gw:${gw.gatewayId}`);
      }

      const norm = computePointerNormCoords(ev.clientX, ev.clientY);
      if (!norm) return;
      session.lastXNorm = norm.xNorm;
      session.lastYNorm = norm.yNorm;
      pendingReanchorGatewayRef.current = gw.gatewayId;
      onGatewayDrag?.(gw.gatewayId, norm.xNorm, norm.yNorm);
      packetFlowRef?.current?.reanchorGateway(gw.gatewayId);
    },
    [computePointerNormCoords, onGatewayDrag, packetFlowRef]
  );

  const handleGatewayPointerUp = useCallback(
    (gw: VizGatewayModel, ev: React.PointerEvent<HTMLButtonElement>) => {
      const session = dragSessionRef.current;
      if (
        !session ||
        session.kind !== "gateway" ||
        session.key !== gw.gatewayId ||
        session.pointerId !== ev.pointerId
      ) {
        return;
      }
      ev.stopPropagation();
      try {
        if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
          ev.currentTarget.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // Ignore if already released
      }

      const wasDragging = session.isDragging;
      const finalX = session.lastXNorm;
      const finalY = session.lastYNorm;
      const rev = session.revision;
      dragSessionRef.current = null;

      if (wasDragging) {
        suppressNextClickRef.current = true;
        handledByPointerUpRef.current = false;
        setDraggingKey(null);
        pendingReanchorGatewayRef.current = gw.gatewayId;
        onGatewayDragCommit?.(gw.gatewayId, finalX, finalY, rev);
        packetFlowRef?.current?.reanchorGateway(gw.gatewayId);
      } else {
        handledByPointerUpRef.current = true;
        onSelectGateway?.(
          selection.selectedGatewayId === gw.gatewayId ? null : gw.gatewayId
        );
      }
    },
    [
      onGatewayDragCommit,
      onSelectGateway,
      packetFlowRef,
      selection.selectedGatewayId,
    ]
  );

  const handleGatewayPointerCancel = useCallback(
    (gw: VizGatewayModel, ev: React.PointerEvent<HTMLButtonElement>) => {
      const session = dragSessionRef.current;
      if (
        !session ||
        session.kind !== "gateway" ||
        session.key !== gw.gatewayId ||
        session.pointerId !== ev.pointerId
      ) {
        return;
      }
      ev.stopPropagation();
      try {
        if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
          ev.currentTarget.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // Ignore if already released
      }
      if (session.isDragging) {
        pendingReanchorGatewayRef.current = gw.gatewayId;
        onGatewayDrag?.(gw.gatewayId, session.origXNorm, session.origYNorm);
        packetFlowRef?.current?.reanchorGateway(gw.gatewayId);
        setDraggingKey(null);
      }
      dragSessionRef.current = null;
    },
    [onGatewayDrag, packetFlowRef]
  );

  // Midpoint directional chevron path scaled in viewBox units (aimed along +X)
  const chevronPathD = useMemo(() => {
    const a = 3.2 * vbPerCss;
    const b = 2.6 * vbPerCss;
    const tip = 2.4 * vbPerCss;
    return `M ${(-a).toFixed(2)} ${(-b).toFixed(2)} L ${tip.toFixed(2)} 0 L ${(-a).toFixed(2)} ${b.toFixed(2)}`;
  }, [vbPerCss]);

  const nodeRadius = nodeVisualDiameterPx / 2;
  const nodeDragCursorClass =
    canDragNodes !== false && typeof onNodeDrag === "function"
      ? "cursor-grab"
      : "cursor-pointer";
  const gwDragCursorClass =
    canDragGateways !== false && typeof onGatewayDrag === "function"
      ? "cursor-grab"
      : "cursor-pointer";

  return (
    <div
      ref={stageRef}
      data-testid="viz-stage-concept-b"
      data-concept-id="concept-b"
      className="relative w-full h-full select-none overflow-visible"
    >
      {/* ================================================================
          L01: Base Map Layer (Non-Destructive Backdrop Filter on <img> Only)
         ================================================================ */}
      <div
        data-testid="viz-concept-b-layer-01"
        className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
        style={{ backgroundColor: tokens.canvasBg }}
      >
        {map.imageUrl ? (
          <img
            src={map.imageUrl}
            alt={`Floorplan ${map.name}`}
            draggable={false}
            data-testid="viz-concept-b-base-map"
            className="w-full h-full block object-fill pointer-events-none"
            style={{ filter: backdropSpec.cssFilter }}
          />
        ) : null}
        {backdropSpec.scrimOpacity > 0 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundColor: backdropSpec.scrimColor,
              opacity: backdropSpec.scrimOpacity,
            }}
          />
        ) : null}
      </div>

      {/* ================================================================
          L03: Planar Spatial Zones (0.09 Fill, 1.2px Perimeter, Pill Header)
         ================================================================ */}
      {computedZones.length > 0 ? (
        <div
          data-testid="viz-concept-b-layer-03"
          className="pointer-events-none absolute inset-0 z-20 overflow-visible"
          aria-hidden="true"
        >
          <svg
            viewBox={`0 0 ${safeImageW} ${safeImageH}`}
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          >
            {computedZones.map((zone) => (
              <polygon
                key={zone.zoneId}
                data-zone-id={zone.zoneId}
                points={zone.pointsAttr}
                fill={zone.color}
                fillOpacity={0.09}
                stroke={zone.color}
                strokeOpacity={0.58}
                strokeWidth={1.2 * vbPerCss}
                strokeLinejoin="round"
              />
            ))}
          </svg>

          {computedZones.map((zone) =>
            zone.widthCssPx >= 64 ? (
              <div
                key={`${zone.zoneId}-pill`}
                className="pointer-events-none absolute"
                style={{
                  left: `${zone.labelNormX * 100}%`,
                  top: `${zone.labelNormY * 100}%`,
                  transform: `translate(6px, 6px) scale(${markerCounterScale})`,
                  transformOrigin: "0 0",
                }}
              >
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium tracking-tight whitespace-nowrap"
                  style={{
                    backgroundColor: tokens.pillBg,
                    border: `1px solid ${tokens.pillBorder}`,
                    color: tokens.textSecondary,
                  }}
                >
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: zone.color }}
                  />
                  {zone.name}
                </span>
              </div>
            ) : null
          )}
        </div>
      ) : null}

      {/* ================================================================
          L04: Quadratic Bezier Curved Arcs & Curve-Apex Distance Pills
         ================================================================ */}
      <div
        data-testid="viz-concept-b-layer-04"
        className="pointer-events-none absolute inset-0 z-30 overflow-visible"
      >
        <svg
          viewBox={`0 0 ${safeImageW} ${safeImageH}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          data-testid="viz-concept-b-links-svg"
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
        >
          {/* Pass 1: Resting / Non-Highlighted Curved Arcs */}
          <g data-testid="viz-concept-b-resting-arcs">
            {restingLinks.map((item) => {
              const strokeColor =
                item.link.nodeStatus === "HANDSHAKE_FAIL"
                  ? tokens.stateCritical
                  : tokens.linkIdleStroke;
              const baseOpacity = item.isDashedIdle ? 0.24 : 0.38;
              const strokeOpacity = hasFocusContext
                ? 0.14
                : baseOpacity * idleArcOpacityFactor;
              const dashArray = item.isDashedIdle
                ? `${(4 * vbPerCss).toFixed(2)} ${(4 * vbPerCss).toFixed(2)}`
                : undefined;
              const showChevron =
                item.chordLengthCssPx >= 46 && lodTier <= 3 && !hasFocusContext;

              return (
                <g key={item.link.linkKey} data-link-key={item.link.linkKey}>
                  <path
                    d={item.curved.pathD}
                    fill="none"
                    stroke={strokeColor}
                    strokeOpacity={strokeOpacity}
                    strokeWidth={idleArcWidthCssPx * vbPerCss}
                    strokeDasharray={dashArray}
                    strokeLinecap="round"
                  />
                  {showChevron ? (
                    <path
                      d={chevronPathD}
                      fill="none"
                      stroke={strokeColor}
                      strokeOpacity={0.45 * idleArcOpacityFactor}
                      strokeWidth={1.2 * vbPerCss}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      transform={`translate(${item.curved.apexX.toFixed(2)} ${item.curved.apexY.toFixed(2)}) rotate(${item.chordAngleDeg.toFixed(2)})`}
                    />
                  ) : null}
                </g>
              );
            })}
          </g>

          {/* Pass 2: Focus-Isolated Illuminated Flow Chains */}
          {illuminatedLinks.length > 0 ? (
            <g data-testid="viz-concept-b-illuminated-arcs">
              {illuminatedLinks.map((item) => {
                const dashArray = item.isDashedIdle
                  ? `${(4 * vbPerCss).toFixed(2)} ${(4 * vbPerCss).toFixed(2)}`
                  : undefined;
                const casingWidthVb = (2.3 + 2.2) * vbPerCss;
                const fgWidthVb = 2.3 * vbPerCss;

                return (
                  <g
                    key={item.link.linkKey}
                    data-link-key={item.link.linkKey}
                    data-link-highlighted="true"
                  >
                    {/* +2.2 CSS px surface contrast under-casing stroke */}
                    <path
                      d={item.curved.pathD}
                      fill="none"
                      stroke={tokens.linkCasingStroke}
                      strokeOpacity={tokens.linkCasingOpacity}
                      strokeWidth={casingWidthVb}
                      strokeLinecap="round"
                    />
                    <path
                      d={item.curved.pathD}
                      fill="none"
                      stroke={tokens.interactive}
                      strokeOpacity={0.94}
                      strokeWidth={fgWidthVb}
                      strokeDasharray={dashArray}
                      strokeLinecap="round"
                    />
                    {item.chordLengthCssPx >= 32 ? (
                      <path
                        d={chevronPathD}
                        fill="none"
                        stroke={tokens.interactive}
                        strokeOpacity={0.95}
                        strokeWidth={1.6 * vbPerCss}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        transform={`translate(${item.curved.apexX.toFixed(2)} ${item.curved.apexY.toFixed(2)}) rotate(${item.chordAngleDeg.toFixed(2)})`}
                      />
                    ) : null}
                  </g>
                );
              })}
            </g>
          ) : null}
        </svg>
      </div>

      {/* ================================================================
          L06: Shared 24-Slot GSAP Curved Stream Layer (z-[35]: above resting
               arcs z-30, strictly below distance pills z-[41] & markers z-50)
         ================================================================ */}
      <GsapPacketFlowLayer
        ref={packetFlowRef as React.Ref<VizPacketFlowHandle>}
        map={map}
        gateways={gateways}
        nodes={nodes}
        frame={frame}
        theme={theme}
        flowStyle="curved-stream"
        animationsEnabled={animationsEnabled}
        reducedMotion={reducedMotion}
        onSlotComplete={onPacketSlotComplete}
        className="pointer-events-none absolute inset-0 z-[35] h-full w-full overflow-visible"
      />

      {/* ================================================================
          L04b: Curve-Apex Distance Pills (z-[41] ABOVE GSAP streams z-[35]
                so active curved comet streams pass cleanly underneath numerals)
         ================================================================ */}
      <div
        data-testid="viz-concept-b-distance-pills"
        className="pointer-events-none absolute inset-0 z-[41] overflow-visible"
      >
        {computedLinks.map((item) => {
          if (!visibleDistanceLinkKeys.has(item.link.linkKey)) {
            return null;
          }
          const isEmphasized = item.isHighlighted || item.isPacketActive;
          return (
            <div
              key={`dist-${item.link.linkKey}`}
              data-testid={`viz-dist-${item.link.linkKey}`}
              className="pointer-events-none absolute"
              style={{
                left: `${item.pillNormX * 100}%`,
                top: `${item.pillNormY * 100}%`,
                transform: `translate(-50%, -50%) scale(${markerCounterScale})`,
                zIndex: item.isHighlighted ? 20 : 10,
              }}
            >
              <span
                className="inline-flex items-center rounded-full px-1.5 py-[2px] font-mono text-[10.5px] leading-none font-medium tabular-nums whitespace-nowrap"
                style={{
                  backgroundColor: tokens.pillBg,
                  border: `1px solid ${
                    item.isHighlighted ? tokens.interactive : tokens.pillBorder
                  }`,
                  color: isEmphasized
                    ? tokens.interactive
                    : tokens.textPrimary,
                }}
              >
                {item.link.distanceLabel}
              </span>
            </div>
          );
        })}
      </div>

      {/* ================================================================
          L05: Layered Transponder Disc Nodes & Squircle Hub Gateways (z-50)
         ================================================================ */}
      <div
        data-testid="viz-concept-b-layer-05"
        className="pointer-events-none absolute inset-0 z-50 overflow-visible"
      >
        {/* Squircle Hub Gateways (34x34px visual squircle inside 42x42px hit-target) */}
        {gateways.map((gw) => {
          const gwTok = resolveGatewayStatusTokens(gw.mode, gw.online, theme);
          const isSelected = selection.selectedGatewayId === gw.gatewayId;
          const isHovered = selection.hoveredGatewayId === gw.gatewayId;
          const isGwHighlighted = isSelected || isHovered;
          const isGwActive = activeGatewayIds.has(gw.gatewayId);
          const gwSeverity = severityByGatewayId.get(gw.gatewayId) ?? "P3_NORMAL";
          const gwActiveColor = resolvePacketSeverityTokens(
            gwSeverity,
            theme
          ).strokeColor;
          const isDraggingThis = draggingKey === `gw:${gw.gatewayId}`;

          return (
            <button
              key={gw.gatewayId}
              type="button"
              data-spatial-interactive="true"
              data-testid={`viz-gw-${gw.gatewayId}`}
              data-gateway-online={gw.online ? "true" : "false"}
              data-gateway-active={isGwActive ? "true" : "false"}
              aria-label={`Gateway ${gw.gatewayId} ${gw.name} (${gwTok.labelEn})`}
              aria-pressed={isSelected}
              onPointerDown={(ev) => handleGatewayPointerDown(gw, ev)}
              onPointerMove={(ev) => handleGatewayPointerMove(gw, ev)}
              onPointerUp={(ev) => handleGatewayPointerUp(gw, ev)}
              onPointerCancel={(ev) => handleGatewayPointerCancel(gw, ev)}
              onClick={(ev) => {
                ev.stopPropagation();
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  return;
                }
                if (handledByPointerUpRef.current) {
                  handledByPointerUpRef.current = false;
                  return;
                }
                onSelectGateway?.(isSelected ? null : gw.gatewayId);
              }}
              onDoubleClick={(ev) => {
                ev.stopPropagation();
                onNavigateGatewayDetail?.(gw.gatewayId);
              }}
              onPointerEnter={() => onHoverGateway?.(gw.gatewayId)}
              onPointerLeave={() => onHoverGateway?.(null)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  onSelectGateway?.(isSelected ? null : gw.gatewayId);
                }
              }}
              className={`pointer-events-auto absolute flex h-[42px] w-[42px] items-center justify-center rounded-xl bg-transparent p-0 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-interactive)] ${
                isDraggingThis ? "cursor-grabbing" : gwDragCursorClass
              }`}
              style={{
                left: `${gw.xNorm * 100}%`,
                top: `${gw.yNorm * 100}%`,
                transform: `translate(-50%, -50%) scale(${markerCounterScale})`,
                zIndex: isGwHighlighted ? 30 : 20,
              }}
            >
              <svg
                width={42}
                height={42}
                viewBox="0 0 42 42"
                aria-hidden="true"
                className="overflow-visible"
              >
                {/* Orthogonal Selection / Hover Orbit Frame */}
                {isGwHighlighted ? (
                  <g>
                    <rect
                      x={0.5}
                      y={0.5}
                      width={41}
                      height={41}
                      rx={13}
                      fill="none"
                      stroke={tokens.interactive}
                      strokeWidth={isSelected ? 1.9 : 1.45}
                      strokeDasharray={isSelected ? undefined : "4 3"}
                    />
                    <line
                      x1={21}
                      y1={-2.5}
                      x2={21}
                      y2={1}
                      stroke={tokens.interactive}
                      strokeWidth={1.6}
                      strokeLinecap="round"
                    />
                    <line
                      x1={21}
                      y1={41}
                      x2={21}
                      y2={44.5}
                      stroke={tokens.interactive}
                      strokeWidth={1.6}
                      strokeLinecap="round"
                    />
                  </g>
                ) : null}

                {/* Orthogonal Energized Reception Ring when Active */}
                {isGwActive ? (
                  <g>
                    <rect
                      x={1.5}
                      y={1.5}
                      width={39}
                      height={39}
                      rx={12}
                      fill="none"
                      stroke={gwActiveColor}
                      strokeWidth={1.8}
                      strokeOpacity={0.86}
                    />
                    <rect
                      x={-1.5}
                      y={-1.5}
                      width={45}
                      height={45}
                      rx={14.5}
                      fill="none"
                      stroke={gwActiveColor}
                      strokeWidth={1.1}
                      strokeOpacity={0.28}
                    />
                  </g>
                ) : null}

                {/* Outer Surface Contrast Halo Plate */}
                <rect
                  x={2.5}
                  y={2.5}
                  width={37}
                  height={37}
                  rx={11.5}
                  fill={tokens.markerHalo}
                />

                {/* Dual-Plate Squircle Hub Base (34x34px, rx=10 super-ellipse) */}
                <rect
                  x={4}
                  y={4}
                  width={34}
                  height={34}
                  rx={10}
                  fill={tokens.surfaceBg}
                  stroke={gwTok.frameColor}
                  strokeWidth={1.85}
                  strokeDasharray={gwTok.isDashedFrame ? "4 3" : undefined}
                />

                {/* Recessed Inner Tinted Hub Plate */}
                <rect
                  x={8}
                  y={8}
                  width={26}
                  height={26}
                  rx={7}
                  fill={gwTok.innerTintColor}
                  stroke={gwTok.frameColor}
                  strokeOpacity={0.28}
                  strokeWidth={1}
                />

                {/* Modern Concentric Wave-Hub Inline SVG Glyph */}
                <g
                  fill="none"
                  stroke={gwTok.frameColor}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {/* Inner symmetrical reception arcs */}
                  <path
                    d="M 16.4 17.2 A 5.6 5.6 0 0 0 16.4 24.8"
                    strokeWidth={1.55}
                  />
                  <path
                    d="M 25.6 17.2 A 5.6 5.6 0 0 1 25.6 24.8"
                    strokeWidth={1.55}
                  />
                  {/* Outer symmetrical reception arcs */}
                  <path
                    d="M 13.6 14.5 A 9.2 9.2 0 0 0 13.6 27.5"
                    strokeWidth={1.3}
                    strokeOpacity={0.78}
                  />
                  <path
                    d="M 28.4 14.5 A 9.2 9.2 0 0 1 28.4 27.5"
                    strokeWidth={1.3}
                    strokeOpacity={0.78}
                  />
                  {/* Core Hub Transceiver Node */}
                  <circle
                    cx={21}
                    cy={21}
                    r={2.7}
                    fill={gwTok.frameColor}
                    stroke="none"
                  />
                  <circle
                    cx={21}
                    cy={21}
                    r={1.0}
                    fill={tokens.markerHalo}
                    stroke="none"
                  />
                </g>

                {/* Online / Operational Mode Corner Badge Dot */}
                <circle
                  cx={33.5}
                  cy={8.5}
                  r={4.2}
                  fill={tokens.markerHalo}
                />
                <circle
                  cx={33.5}
                  cy={8.5}
                  r={2.8}
                  fill={gwTok.online ? gwTok.pipColor : tokens.surfaceBg}
                  stroke={gwTok.pipColor}
                  strokeWidth={gwTok.online ? 0 : 1.5}
                />
              </svg>
            </button>
          );
        })}

        {/* Layered Transponder Disc Nodes (20px/16px/14px inside 36x36px hit-target) */}
        {nodes.map((node) => {
          const nodeTok = resolveNodeStatusTokens(node.status, theme);
          const isSelected = selection.selectedNodeKey === node.nodeKey;
          const isHovered = selection.hoveredNodeKey === node.nodeKey;
          const isFocused = selection.focusedNodeKey === node.nodeKey;
          const isGwFocus =
            selection.selectedGatewayId === node.gatewayId ||
            selection.hoveredGatewayId === node.gatewayId;
          const isHighlighted = isSelected || isHovered || isFocused;
          const isPacketActive = activeNodeKeys.has(node.nodeKey);
          const isDimmedByFocus =
            hasFocusContext && !isHighlighted && !isGwFocus && !isPacketActive;

          const activeSev = severityByNodeKey.get(node.nodeKey) ?? "P3_NORMAL";
          const activeHaloColor = resolvePacketSeverityTokens(
            activeSev,
            theme
          ).strokeColor;

          const bearingDeg = initialTangentByNodeKey.get(node.nodeKey);
          const isDraggingThis = draggingKey === node.nodeKey;
          const r = nodeRadius;
          const coreR = Math.max(2.6, r * 0.43);
          const bezelR = Math.max(4.5, r - 1.9);
          const orbitR = r + 4;
          const pipTip = r + (lodTier === 4 ? 2.8 : 3.4);
          const pipBase = r - 0.3;
          const pipHalfW = lodTier === 4 ? 1.8 : 2.2;

          return (
            <button
              key={node.nodeKey}
              type="button"
              data-spatial-interactive="true"
              data-testid={`viz-node-${node.nodeKey}`}
              data-node-status={node.status}
              data-node-active={isPacketActive ? "true" : "false"}
              aria-label={`${node.nodeCode} ${node.name} (${nodeTok.labelEn})`}
              aria-pressed={isSelected}
              onPointerDown={(ev) => handleNodePointerDown(node, ev)}
              onPointerMove={(ev) => handleNodePointerMove(node, ev)}
              onPointerUp={(ev) => handleNodePointerUp(node, ev)}
              onPointerCancel={(ev) => handleNodePointerCancel(node, ev)}
              onClick={(ev) => {
                ev.stopPropagation();
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  return;
                }
                if (handledByPointerUpRef.current) {
                  handledByPointerUpRef.current = false;
                  return;
                }
                onSelectNode?.(isSelected ? null : node.nodeKey);
              }}
              onDoubleClick={(ev) => {
                ev.stopPropagation();
                onNavigateNodeDetail?.(node.gatewayId, node.nodeId);
              }}
              onPointerEnter={() => onHoverNode?.(node.nodeKey)}
              onPointerLeave={() => onHoverNode?.(null)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  onSelectNode?.(isSelected ? null : node.nodeKey);
                }
              }}
              className={`pointer-events-auto absolute flex h-[36px] w-[36px] items-center justify-center rounded-full bg-transparent p-0 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-interactive)] ${
                isDraggingThis ? "cursor-grabbing" : nodeDragCursorClass
              }`}
              style={{
                left: `${node.xNorm * 100}%`,
                top: `${node.yNorm * 100}%`,
                transform: `translate(-50%, -50%) scale(${markerCounterScale})`,
                opacity: isDimmedByFocus ? 0.62 : 1,
                zIndex: isHighlighted ? 28 : isPacketActive ? 24 : 10,
              }}
            >
              <svg
                width={36}
                height={36}
                viewBox="0 0 36 36"
                aria-hidden="true"
                className="overflow-visible"
              >
                {/* Channel 3: Orthogonal Selection / Hover / Focus Orbit Ring + 2 Opposing Axis Ticks */}
                {isHighlighted ? (
                  <g>
                    <circle
                      cx={18}
                      cy={18}
                      r={orbitR}
                      fill="none"
                      stroke={tokens.interactive}
                      strokeWidth={isSelected ? 1.85 : 1.45}
                      strokeDasharray={isSelected ? undefined : "3.5 2.5"}
                    />
                    <line
                      x1={18 - orbitR - 3}
                      y1={18}
                      x2={18 - orbitR + 0.5}
                      y2={18}
                      stroke={tokens.interactive}
                      strokeWidth={1.65}
                      strokeLinecap="round"
                    />
                    <line
                      x1={18 + orbitR - 0.5}
                      y1={18}
                      x2={18 + orbitR + 3}
                      y2={18}
                      stroke={tokens.interactive}
                      strokeWidth={1.65}
                      strokeLinecap="round"
                    />
                  </g>
                ) : null}

                {/* Channel 2: Orthogonal RF Activity Outer Concentric Energy Halo Ring */}
                {isPacketActive ? (
                  <g>
                    <circle
                      cx={18}
                      cy={18}
                      r={r + 2.4}
                      fill="none"
                      stroke={activeHaloColor}
                      strokeWidth={1.65}
                      strokeOpacity={0.88}
                    />
                    <circle
                      cx={18}
                      cy={18}
                      r={r + 5.2}
                      fill="none"
                      stroke={activeHaloColor}
                      strokeWidth={1.05}
                      strokeOpacity={0.28}
                    />
                  </g>
                ) : null}

                {/* Channel 1: Persistent Connection Status — Layered Concentric Transponder Disc */}
                <g opacity={nodeTok.markerOpacity}>
                  {/* Outer Surface Contrast Rim */}
                  <circle
                    cx={18}
                    cy={18}
                    r={r + 1.45}
                    fill={tokens.markerHalo}
                  />

                  {/* Directional Bearing Pip on Outer Bezel Aimed Along Initial Curve Tangent */}
                  {typeof bearingDeg === "number" ? (
                    <g transform={`translate(18 18) rotate(${bearingDeg.toFixed(1)})`}>
                      <polygon
                        points={`${pipTip.toFixed(2)},0 ${pipBase.toFixed(2)},${(-pipHalfW).toFixed(2)} ${pipBase.toFixed(2)},${pipHalfW.toFixed(2)}`}
                        fill={
                          isHighlighted
                            ? tokens.interactive
                            : nodeTok.rimStrokeColor
                        }
                        stroke={tokens.markerHalo}
                        strokeWidth={0.9}
                        strokeLinejoin="round"
                      />
                    </g>
                  ) : null}

                  {/* Transponder Platter Disc */}
                  <circle
                    cx={18}
                    cy={18}
                    r={r}
                    fill={tokens.surfaceBg}
                    stroke={tokens.markerOuterStroke}
                    strokeWidth={0.95}
                  />

                  {/* Layered Concentric Transponder Bezel Ring */}
                  <circle
                    cx={18}
                    cy={18}
                    r={bezelR}
                    fill="none"
                    stroke={nodeTok.rimStrokeColor}
                    strokeWidth={1.45}
                    strokeDasharray={
                      nodeTok.ringPattern === "dashed-hollow"
                        ? "2.6 2.1"
                        : undefined
                    }
                  />

                  {/* Inner Status Core (Redundant Shape + Color per NodeStatus) */}
                  {node.status === "ONLINE" ? (
                    <g>
                      <circle
                        cx={18}
                        cy={18}
                        r={coreR}
                        fill={nodeTok.coreFillColor}
                      />
                      <circle
                        cx={18}
                        cy={18}
                        r={Math.max(1.1, coreR * 0.36)}
                        fill={tokens.markerHalo}
                        fillOpacity={0.86}
                      />
                    </g>
                  ) : node.status === "WAITING" ? (
                    <g>
                      <circle
                        cx={18}
                        cy={18}
                        r={coreR}
                        fill={tokens.surfaceBg}
                        stroke={nodeTok.primaryColor}
                        strokeWidth={1.55}
                      />
                      <circle
                        cx={18}
                        cy={18}
                        r={Math.max(1.2, coreR * 0.38)}
                        fill={nodeTok.primaryColor}
                      />
                    </g>
                  ) : node.status === "HANDSHAKE_FAIL" ? (
                    /* Split Red Fault Core: dual opposing fault hemispheres + crisp slash */
                    <g>
                      <circle
                        cx={18}
                        cy={18}
                        r={coreR}
                        fill={nodeTok.primaryColor}
                      />
                      <line
                        x1={(18 - coreR * 0.85).toFixed(2)}
                        y1={(18 + coreR * 0.85).toFixed(2)}
                        x2={(18 + coreR * 0.85).toFixed(2)}
                        y2={(18 - coreR * 0.85).toFixed(2)}
                        stroke={tokens.surfaceBg}
                        strokeWidth={1.7}
                        strokeLinecap="round"
                      />
                    </g>
                  ) : (
                    /* OFFLINE / UNSYNCED / UNKNOWN: Muted Slate Hollow Ring */
                    <circle
                      cx={18}
                      cy={18}
                      r={Math.max(2.2, coreR * 0.88)}
                      fill="none"
                      stroke={nodeTok.primaryColor}
                      strokeWidth={1.45}
                    />
                  )}
                </g>
              </svg>
            </button>
          );
        })}
      </div>

      {/* ================================================================
          L07: Non-Colliding Progressive Disclosure Capsules (z-[60])
               - Gateway ID rounded capsule below hub
               - Node code capsule (+14px below node)
               - RF telemetry capsule (-16px above node, vertical tier bar)
         ================================================================ */}
      <div
        data-testid="viz-concept-b-layer-07"
        className="pointer-events-none absolute inset-0 z-[60] overflow-visible"
      >
        {/* Gateway Rounded ID Capsules (Always Visible) */}
        {gateways.map((gw) => {
          const gwTok = resolveGatewayStatusTokens(gw.mode, gw.online, theme);
          const isGwHighlighted =
            selection.selectedGatewayId === gw.gatewayId ||
            selection.hoveredGatewayId === gw.gatewayId;
          return (
            <div
              key={`gw-label-${gw.gatewayId}`}
              data-testid={`viz-gw-label-${gw.gatewayId}`}
              className="pointer-events-none absolute"
              style={{
                left: `${gw.xNorm * 100}%`,
                top: `${gw.yNorm * 100}%`,
                transform: `translate(-50%, 0) scale(${markerCounterScale})`,
                transformOrigin: "50% 0",
                zIndex: isGwHighlighted ? 35 : 22,
              }}
            >
              <div
                className="inline-flex items-center gap-1 rounded-full px-2 py-[2px] font-mono text-[10.5px] leading-none font-semibold tabular-nums whitespace-nowrap"
                style={{
                  transform: "translateY(22px)",
                  backgroundColor: tokens.pillBg,
                  border: `1px solid ${
                    isGwHighlighted ? tokens.interactive : tokens.pillBorder
                  }`,
                  color: isGwHighlighted
                    ? tokens.interactive
                    : tokens.textPrimary,
                }}
              >
                <span
                  className="inline-block h-1.5 w-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: gwTok.pipColor }}
                />
                <span>{gw.gatewayId}</span>
              </div>
            </div>
          );
        })}

        {/* Node Code (+14px) & RF Telemetry (-16px) Progressive Disclosure Capsules */}
        {nodes.map((node) => {
          const isSelected = selection.selectedNodeKey === node.nodeKey;
          const isHovered = selection.hoveredNodeKey === node.nodeKey;
          const isFocused = selection.focusedNodeKey === node.nodeKey;
          const isSelectedOrHovered = isSelected || isHovered;
          const isUiActive = isSelectedOrHovered || isFocused;
          const isPacketActive = activeNodeKeys.has(node.nodeKey);

          const showCodeCapsule =
            isUiActive ||
            (!isCompactPane &&
              (lodTier === 1 ||
                (lodTier === 2 && isPacketActive) ||
                (lodTier >= 3 && tier34ActiveCodeNodeKeys.has(node.nodeKey))));

          const showRfCapsule =
            showRfOverlay &&
            hasValidRfReading(node) &&
            (isSelectedOrHovered ||
              (!isCompactPane &&
                (lodTier === 1 || (lodTier === 2 && isPacketActive))));

          if (!showCodeCapsule && !showRfCapsule) {
            return null;
          }

          const rssiTok = showRfCapsule
            ? resolveRssiQualityTokens(node.rssiDbm, node.rfStale, theme)
            : null;
          const rfText = showRfCapsule
            ? formatRfTelemetryBadge(node.rssiDbm, node.snrDb, node.rfStale)
            : "";
          const isInteractiveHighlight = isUiActive;

          return (
            <div
              key={`node-capsules-${node.nodeKey}`}
              className="pointer-events-none absolute"
              style={{
                left: `${node.xNorm * 100}%`,
                top: `${node.yNorm * 100}%`,
                transform: `scale(${markerCounterScale})`,
                transformOrigin: "0 0",
                zIndex: isInteractiveHighlight ? 40 : isPacketActive ? 26 : 12,
              }}
            >
              {/* Above Node (-16px): RF Telemetry Capsule with Left Vertical RSSI-Tier Bar */}
              {showRfCapsule && rssiTok ? (
                <div
                  data-testid={`viz-node-rf-${node.nodeKey}`}
                  className="pointer-events-none absolute left-0 top-0"
                  style={{
                    transform: "translate(-50%, calc(-100% - 16px))",
                  }}
                >
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-2 py-[2.5px] font-mono text-[10px] leading-none font-medium tabular-nums whitespace-nowrap"
                    style={{
                      backgroundColor: tokens.pillBg,
                      borderWidth: "1px",
                      borderStyle: rssiTok.isDashed ? "dashed" : "solid",
                      borderColor: isInteractiveHighlight
                        ? tokens.interactive
                        : tokens.pillBorder,
                      color: tokens.textPrimary,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block h-[10px] w-[3px] rounded-full shrink-0"
                      style={{ backgroundColor: rssiTok.color }}
                    />
                    <span>{rfText}</span>
                  </span>
                </div>
              ) : null}

              {/* Below Node (+14px): Rounded nodeCode Capsule */}
              {showCodeCapsule ? (
                <div
                  data-testid={`viz-node-label-${node.nodeKey}`}
                  className="pointer-events-none absolute left-0 top-0"
                  style={{
                    transform: "translate(-50%, 14px)",
                  }}
                >
                  <span
                    className="inline-flex items-center rounded-full px-1.5 py-[2px] font-mono text-[10.5px] leading-none font-semibold tabular-nums whitespace-nowrap"
                    style={{
                      backgroundColor: tokens.pillBg,
                      border: `1px solid ${
                        isInteractiveHighlight
                          ? tokens.interactive
                          : tokens.pillBorder
                      }`,
                      color: isInteractiveHighlight
                        ? tokens.interactive
                        : tokens.textPrimary,
                    }}
                  >
                    {node.nodeCode}
                  </span>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
});

ConceptBStage.displayName = "ConceptBStage";

export default ConceptBStage;
