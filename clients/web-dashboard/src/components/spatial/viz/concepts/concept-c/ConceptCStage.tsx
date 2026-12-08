"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AlertSeverity, GatewayMode } from "@/types/api";
import type { SpatialZone } from "@/types/spatial";
import { GsapPacketFlowLayer } from "@/components/spatial/viz/GsapPacketFlowLayer";
import type {
  VizConceptStageProps,
  VizGatewayModel,
  VizLinkModel,
  VizLodTier,
  VizNodeModel,
  VizPacketFlowHandle,
} from "@/lib/spatial/viz/contracts";
import {
  buildCircularArcPathD,
  computeCssToViewBoxScale,
  computeMarkerCounterScale,
  resolveVizLodTier,
  selectVisibleDistanceLinkKeys,
  trimLineEndpoints,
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

const DRAG_THRESHOLD_CSS_PX = 5.0;
const NODE_TRIM_CSS_PX = 11;
const GATEWAY_TRIM_CSS_PX = 16;
const CALLOUT_PERP_OFFSET_CSS_PX = 11;
const COMPACT_PANE_MAX_WIDTH_PX = 520;
const MAX_TIER34_ACTIVE_CODE_TAGS = 6;
const TIER34_GATEWAY_CLEARANCE_CSS_PX = 48;

/**
 * Exact pointy-top hexagon vertex generator (`i * 60 - 30` deg)
 * 100.0% aligned with `GsapPacketFlowLayer.tsx` (`flowStyle="rf-radar-wavefront"`).
 */
function buildPointyHexPoints(cx: number, cy: number, radius: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const rad = ((i * 60 - 30) * Math.PI) / 180;
    pts.push(
      `${(cx + radius * Math.cos(rad)).toFixed(2)},${(cy + radius * Math.sin(rad)).toFixed(2)}`
    );
  }
  return pts.join(" ");
}

/**
 * Builds 4-corner orthogonal tactical reticle target brackets (`⌜ ⌝ ⌞ ⌟`)
 * centered at `(0, 0)` with half-span `offset` and corner arm length `arm`.
 */
function buildCornerBracketsPath(offset: number, arm: number): string {
  const o = offset.toFixed(2);
  const inner = (offset - arm).toFixed(2);
  return [
    `M -${o} -${inner} L -${o} -${o} L -${inner} -${o}`,
    `M ${inner} -${o} L ${o} -${o} L ${o} -${inner}`,
    `M ${o} ${inner} L ${o} ${o} L ${inner} ${o}`,
    `M -${inner} ${o} L -${o} ${o} L -${o} ${inner}`,
  ].join(" ");
}

// Precomputed pure-math SVG primitives (0 per-render trigonometry across 100 nodes)
const RSSI_SEGMENT_CENTER_ANGLES = [-90, 30, 150] as const;
const RSSI_RING_ARC_PATHS: readonly string[] = RSSI_SEGMENT_CENTER_ANGLES.map(
  (centerDeg) => buildCircularArcPathD(0, 0, 9, centerDeg, 96)
);

const GATEWAY_HEX_HALO_POINTS = buildPointyHexPoints(0, 0, 19.6);
const GATEWAY_HEX_RIM_POINTS = buildPointyHexPoints(0, 0, 18.0);
const GATEWAY_HEX_INNER_POINTS = buildPointyHexPoints(0, 0, 14.4);
const GATEWAY_HEX_ACTIVE_POINTS = buildPointyHexPoints(0, 0, 20.6);
const GATEWAY_BRACKETS_PATH = buildCornerBracketsPath(21.4, 5.2);

function resolveGatewayModeMicroTag(mode: GatewayMode, online: boolean): string {
  if (!online || mode === "OFFLINE") return "OFF";
  switch (mode) {
    case "ACTIVE":
      return "ACT";
    case "AUTONOMOUS":
      return "AUT";
    case "FAULT":
      return "FLT";
    case "BOOTSTRAP":
      return "BST";
    case "RECOVERY":
      return "RCV";
    default:
      return "ACT";
  }
}

function clampNormCoord(v: number): number {
  return Math.max(0.01, Math.min(0.99, v));
}

function hasValidRfReading(
  rssiDbm: number | null | undefined,
  snrDb: number | null | undefined
): boolean {
  return (
    (typeof rssiDbm === "number" && Number.isFinite(rssiDbm)) ||
    (typeof snrDb === "number" && Number.isFinite(snrDb))
  );
}

function isOfflineLikeStatus(status: VizNodeModel["status"]): boolean {
  return status === "OFFLINE" || status === "UNSYNCED" || status === "UNKNOWN";
}

interface ComputedLinkGeometry {
  link: VizLinkModel;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  midX: number;
  midY: number;
  unitX: number;
  unitY: number;
  chordLength: number;
  trimmedLength: number;
  isCollapsed: boolean;
  calloutVbX: number;
  calloutVbY: number;
  calloutLeftPct: number;
  calloutTopPct: number;
  isSelectedOrHovered: boolean;
  isDirectlyFocused: boolean;
  isActive: boolean;
  isHighlighted: boolean;
  isDimmed: boolean;
  calloutText: string;
}

interface ActivePointerDragSession {
  kind: "node" | "gateway";
  id: string;
  pointerId: number;
  target: HTMLButtonElement;
  startClientX: number;
  startClientY: number;
  origXNorm: number;
  origYNorm: number;
  lastXNorm: number;
  lastYNorm: number;
  revision?: number;
  isDragging: boolean;
  cleanup: () => void;
}

interface PreparedZoneGeometry {
  zone: SpatialZone;
  pointsAttr: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  fiducialPathD: string;
  sectorCode: string;
}

/**
 * Concept C — "RF Radar Network"
 *
 * Precision RF engineering visualization built on the Option B Hybrid GSAP Core:
 * - L01: Non-destructive backdrop-filtered floorplan image
 * - L03: Technical RF sector zones with 6px L-shaped corner fiducial ticks
 * - L04: Pure trimmed straight bearing lines (11px Node / 16px GW, zero line ticks/symbols)
 *        with RF-aware hierarchy + chamfered monospace callouts
 * - L05: 3-segment circular RSSI arc reticle Nodes & pointy-top Hexagon RF Hubs
 * - L06: Shared 24-slot imperative `GsapPacketFlowLayer` (`flowStyle="rf-radar-wavefront"`)
 * - L07: Non-colliding vertical monospace node codes & 0.0 dB-safe RF tags
 *
 * Strict Scientific Honesty: ZERO fake coverage circles, ZERO ambient motion.
 */
export const ConceptCStage = React.memo(function ConceptCStage({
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
  canDragNodes = false,
  canDragGateways = false,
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
  const activeDragRef = useRef<ActivePointerDragSession | null>(null);
  const suppressClickIdRef = useRef<string | null>(null);
  const pendingReanchorNodeKeyRef = useRef<string | null>(null);
  const pendingReanchorGatewayIdRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const tokens = useMemo(() => getVizThemeTokens(theme), [theme]);
  const backdropSpec = useMemo(
    () => resolveMapBackdropFilter(mapBackdropMode, theme),
    [mapBackdropMode, theme]
  );

  const imageW = Math.max(1, map.imageWidthPx);
  const imageH = Math.max(1, map.imageHeightPx);
  const baseW = frame.baseWidth || 900;
  const baseH = frame.baseHeight || 540;
  const zoomScale = frame.scale || 1;

  // Exact scale parity with GsapPacketFlowLayer.tsx
  const vbPerCss = computeCssToViewBoxScale(imageW, baseW, zoomScale);
  const markerCounterScale = computeMarkerCounterScale(zoomScale);
  const lodTier: VizLodTier =
    lodTierOverride ?? resolveVizLodTier(nodes.length, zoomScale);
  const isCompactPane = (frame.containerWidth || 960) < COMPACT_PANE_MAX_WIDTH_PX;
  const hasActivePacketFlight =
    activeSlots.length > 0 || activeLinkKeys.size > 0;

  // Flush GSAP trajectory re-anchoring right after dragged node/gateway coords commit
  useEffect(() => {
    if (pendingReanchorNodeKeyRef.current) {
      const key = pendingReanchorNodeKeyRef.current;
      pendingReanchorNodeKeyRef.current = null;
      packetFlowRef?.current?.reanchorNode(key);
    }
  }, [nodes, packetFlowRef]);

  useEffect(() => {
    if (pendingReanchorGatewayIdRef.current) {
      const gwId = pendingReanchorGatewayIdRef.current;
      pendingReanchorGatewayIdRef.current = null;
      packetFlowRef?.current?.reanchorGateway(gwId);
    }
  }, [gateways, packetFlowRef]);

  // Ensure any active pointer/Escape listeners are released cleanly on unmount
  useEffect(() => {
    return () => {
      activeDragRef.current?.cleanup();
      activeDragRef.current = null;
    };
  }, []);

  // Resolve highest active packet severity per Node and Gateway for energy rims
  const { severityByNodeKey, severityByGatewayId } = useMemo(() => {
    const nodeMap = new Map<string, AlertSeverity>();
    const gwMap = new Map<string, AlertSeverity>();
    for (const slot of activeSlots) {
      const prevNode = nodeMap.get(slot.nodeKey);
      if (
        !prevNode ||
        compareSeverityPriority(slot.severity, prevNode) > 0
      ) {
        nodeMap.set(slot.nodeKey, slot.severity);
      }
      const prevGw = gwMap.get(slot.gatewayId);
      if (
        !prevGw ||
        compareSeverityPriority(slot.severity, prevGw) > 0
      ) {
        gwMap.set(slot.gatewayId, slot.severity);
      }
    }
    return { severityByNodeKey: nodeMap, severityByGatewayId: gwMap };
  }, [activeSlots]);

  // Cap Tier 3–4 active nodeCode tags to <= 6 highest-severity nodes clear of Gateway AABBs
  const activeTier34CodeTagNodeKeys = useMemo<ReadonlySet<string>>(() => {
    const allowed = new Set<string>();
    if (lodTier < 3 || isCompactPane || activeNodeKeys.size === 0) {
      return allowed;
    }

    const screenW = baseW * zoomScale;
    const screenH = baseH * zoomScale;
    const gwPositions = gateways.map((gw) => ({
      x: gw.xNorm * screenW,
      y: gw.yNorm * screenH,
    }));

    const candidates: Array<{
      nodeKey: string;
      severity: AlertSeverity;
      x: number;
      y: number;
    }> = [];

    for (const node of nodes) {
      if (!activeNodeKeys.has(node.nodeKey)) continue;
      const nx = node.xNorm * screenW;
      const ny = node.yNorm * screenH;
      const tooCloseToGateway = gwPositions.some(
        (gw) => Math.hypot(nx - gw.x, ny - gw.y) < TIER34_GATEWAY_CLEARANCE_CSS_PX
      );
      if (tooCloseToGateway) continue;

      candidates.push({
        nodeKey: node.nodeKey,
        severity: severityByNodeKey.get(node.nodeKey) ?? "P3_NORMAL",
        x: nx,
        y: ny,
      });
    }

    candidates.sort(
      (a, b) =>
        compareSeverityPriority(b.severity, a.severity) ||
        a.nodeKey.localeCompare(b.nodeKey)
    );

    const acceptedBoxes: ScreenAabb[] = [];
    for (const cand of candidates) {
      if (allowed.size >= MAX_TIER34_ACTIVE_CODE_TAGS) break;
      const tagBox: ScreenAabb = {
        minX: cand.x - 24,
        maxX: cand.x + 24,
        minY: cand.y + 10,
        maxY: cand.y + 32,
      };
      const overlaps = acceptedBoxes.some(
        (box) =>
          !(
            tagBox.maxX < box.minX ||
            tagBox.minX > box.maxX ||
            tagBox.maxY < box.minY ||
            tagBox.minY > box.maxY
          )
      );
      if (overlaps) continue;
      allowed.add(cand.nodeKey);
      acceptedBoxes.push(tagBox);
    }

    return allowed;
  }, [
    lodTier,
    isCompactPane,
    activeNodeKeys,
    baseW,
    baseH,
    zoomScale,
    gateways,
    nodes,
    severityByNodeKey,
  ]);

  const hasFocusContext =
    selection.selectedNodeKey !== null ||
    selection.hoveredNodeKey !== null ||
    selection.focusedNodeKey !== null ||
    selection.selectedGatewayId !== null ||
    selection.hoveredGatewayId !== null;

  // L03 Technical RF Sector Zones
  const preparedZones = useMemo<PreparedZoneGeometry[]>(() => {
    if (showZoneOverlay === false || !zones || zones.length === 0) {
      return [];
    }
    const tickCss = 6 * vbPerCss;
    const out: PreparedZoneGeometry[] = [];
    for (const zone of zones) {
      if (!zone.vertices || zone.vertices.length < 3) continue;
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      const pts: string[] = [];

      for (const v of zone.vertices) {
        const vx = v.x_norm * imageW;
        const vy = v.y_norm * imageH;
        if (vx < minX) minX = vx;
        if (vy < minY) minY = vy;
        if (vx > maxX) maxX = vx;
        if (vy > maxY) maxY = vy;
        pts.push(`${vx.toFixed(2)},${vy.toFixed(2)}`);
      }

      const width = Math.max(0, maxX - minX);
      const height = Math.max(0, maxY - minY);
      const t = Math.min(tickCss, width * 0.25, height * 0.25);

      const fiducialPathD = [
        `M ${(minX + t).toFixed(2)} ${minY.toFixed(2)} L ${minX.toFixed(2)} ${minY.toFixed(2)} L ${minX.toFixed(2)} ${(minY + t).toFixed(2)}`,
        `M ${(maxX - t).toFixed(2)} ${minY.toFixed(2)} L ${maxX.toFixed(2)} ${minY.toFixed(2)} L ${maxX.toFixed(2)} ${(minY + t).toFixed(2)}`,
        `M ${maxX.toFixed(2)} ${(maxY - t).toFixed(2)} L ${maxX.toFixed(2)} ${maxY.toFixed(2)} L ${(maxX - t).toFixed(2)} ${maxY.toFixed(2)}`,
        `M ${(minX + t).toFixed(2)} ${maxY.toFixed(2)} L ${minX.toFixed(2)} ${maxY.toFixed(2)} L ${minX.toFixed(2)} ${(maxY - t).toFixed(2)}`,
      ].join(" ");

      const cleanedName = zone.name.trim().toUpperCase();
      out.push({
        zone,
        pointsAttr: pts.join(" "),
        minX,
        minY,
        maxX,
        maxY,
        width,
        height,
        fiducialPathD,
        sectorCode: cleanedName || zone.zone_id.toUpperCase(),
      });
    }
    return out;
  }, [showZoneOverlay, zones, imageW, imageH, vbPerCss]);

  // L04 Trimmed RF Bearing Vectors & Screen-Space Callout Collision Candidates
  const { idleLinks, highlightedLinks, visibleCalloutLinks } = useMemo(() => {
    const startTrim = NODE_TRIM_CSS_PX * vbPerCss;
    const endTrim = GATEWAY_TRIM_CSS_PX * vbPerCss;
    const calloutOffsetVb = CALLOUT_PERP_OFFSET_CSS_PX * vbPerCss;
    const screenW = baseW * zoomScale;
    const screenH = baseH * zoomScale;

    const computed: ComputedLinkGeometry[] = [];
    const candidates: DistanceLabelCandidate[] = [];

    for (const link of links) {
      const sx = link.fromXNorm * imageW;
      const sy = link.fromYNorm * imageH;
      const dx = link.toXNorm * imageW;
      const dy = link.toYNorm * imageH;

      const trimmed = trimLineEndpoints(sx, sy, dx, dy, startTrim, endTrim);
      const midX = 0.5 * (trimmed.x1 + trimmed.x2);
      const midY = 0.5 * (trimmed.y1 + trimmed.y2);

      // Consistent upward-biased perpendicular offset (~11 CSS px from midpoint)
      let perpX = -trimmed.unitY;
      let perpY = trimmed.unitX;
      if (perpY > 0 || (Math.abs(perpY) < 1e-6 && perpX < 0)) {
        perpX = -perpX;
        perpY = -perpY;
      }
      const calloutVbX = midX + perpX * calloutOffsetVb;
      const calloutVbY = midY + perpY * calloutOffsetVb;

      const isDirectlyFocused =
        selection.selectedNodeKey === link.nodeKey ||
        selection.hoveredNodeKey === link.nodeKey ||
        selection.focusedNodeKey === link.nodeKey;
      const isGatewayFocused =
        selection.selectedGatewayId === link.gatewayId ||
        selection.hoveredGatewayId === link.gatewayId;
      const isSelectedOrHovered = isDirectlyFocused || isGatewayFocused;
      const isActive = activeLinkKeys.has(link.linkKey);
      const isHighlighted = isSelectedOrHovered || isActive;
      const isDimmed = hasFocusContext && !isHighlighted;

      const hasValidRssi =
        typeof link.rssiDbm === "number" && Number.isFinite(link.rssiDbm);
      const compactDist =
        link.distanceMeters !== null && Number.isFinite(link.distanceMeters)
          ? `${link.distanceMeters.toFixed(1)}m`
          : "—";
      const calloutText =
        isDirectlyFocused && hasValidRssi
          ? `${compactDist} | ${Math.round(link.rssiDbm as number)}dBm${link.rfStale ? " STALE" : ""}`
          : link.distanceLabel;

      const entry: ComputedLinkGeometry = {
        link,
        x1: trimmed.x1,
        y1: trimmed.y1,
        x2: trimmed.x2,
        y2: trimmed.y2,
        midX,
        midY,
        unitX: trimmed.unitX,
        unitY: trimmed.unitY,
        chordLength: trimmed.chordLength,
        trimmedLength: trimmed.trimmedLength,
        isCollapsed: trimmed.isCollapsed,
        calloutVbX,
        calloutVbY,
        calloutLeftPct: (calloutVbX / imageW) * 100,
        calloutTopPct: (calloutVbY / imageH) * 100,
        isSelectedOrHovered,
        isDirectlyFocused,
        isActive,
        isHighlighted,
        isDimmed,
        calloutText,
      };
      computed.push(entry);

      if (!trimmed.isCollapsed) {
        candidates.push({
          linkKey: link.linkKey,
          label: calloutText,
          hasCalibratedDistance:
            link.distanceMeters !== null && Number.isFinite(link.distanceMeters),
          anchorCssX: (calloutVbX / imageW) * screenW,
          anchorCssY: (calloutVbY / imageH) * screenH,
          chordLengthCssPx: trimmed.chordLength / vbPerCss,
          isSelectedOrHovered: isDirectlyFocused,
          isActiveAnimation: isActive,
        });
      }
    }

    // Reserve screen-space marker footprints so distance tags never stamp over hubs/nodes
    const occupiedBoxesCssPx: ScreenAabb[] = [];
    for (const gw of gateways) {
      const gx = gw.xNorm * screenW;
      const gy = gw.yNorm * screenH;
      occupiedBoxesCssPx.push({
        minX: gx - 34,
        maxX: gx + 34,
        minY: gy - 26,
        maxY: gy + 36,
      });
    }
    for (const node of nodes) {
      const nx = node.xNorm * screenW;
      const ny = node.yNorm * screenH;
      occupiedBoxesCssPx.push({
        minX: nx - 18,
        maxX: nx + 18,
        minY: ny - 20,
        maxY: ny + 22,
      });
    }

    const visibleKeys = selectVisibleDistanceLinkKeys(candidates, {
      mode: distanceDisplayMode,
      lodTier,
      occupiedBoxesCssPx,
      minChordLengthCssPx: 72,
      pillHeightCssPx: 18,
      charWidthCssPx: 6.2,
      pillPadXCssPx: 8,
      collisionMarginCssPx: 5,
    });

    const idle: ComputedLinkGeometry[] = [];
    const highlighted: ComputedLinkGeometry[] = [];
    const callouts: ComputedLinkGeometry[] = [];

    for (const item of computed) {
      if (item.isHighlighted) {
        highlighted.push(item);
      } else {
        idle.push(item);
      }
      if (visibleKeys.has(item.link.linkKey)) {
        callouts.push(item);
      }
    }

    return {
      idleLinks: idle,
      highlightedLinks: highlighted,
      visibleCalloutLinks: callouts,
    };
  }, [
    links,
    gateways,
    nodes,
    imageW,
    imageH,
    baseW,
    baseH,
    zoomScale,
    vbPerCss,
    selection,
    activeLinkKeys,
    hasFocusContext,
    distanceDisplayMode,
    lodTier,
  ]);

  // Unified <5.0px click vs >=5.0px drag pointer handler with Escape cancellation
  const startPointerSession = useCallback(
    (
      kind: "node" | "gateway",
      id: string,
      origXNorm: number,
      origYNorm: number,
      revision: number | undefined,
      ev: React.PointerEvent<HTMLButtonElement>
    ) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();

      activeDragRef.current?.cleanup();
      activeDragRef.current = null;

      const target = ev.currentTarget;
      const pointerId = ev.pointerId;
      const dragAllowed =
        kind === "node"
          ? Boolean(canDragNodes && onNodeDrag)
          : Boolean(canDragGateways && onGatewayDrag);

      if (!dragAllowed) {
        return;
      }

      try {
        target.setPointerCapture(pointerId);
      } catch {
        // Synthetic pointer events in tests may omit active pointer capture
      }

      const session: ActivePointerDragSession = {
        kind,
        id,
        pointerId,
        target,
        startClientX: ev.clientX,
        startClientY: ev.clientY,
        origXNorm,
        origYNorm,
        lastXNorm: origXNorm,
        lastYNorm: origYNorm,
        revision,
        isDragging: false,
        cleanup: () => undefined,
      };

      const applyDragCoords = (nextX: number, nextY: number) => {
        session.lastXNorm = nextX;
        session.lastYNorm = nextY;
        if (kind === "node") {
          pendingReanchorNodeKeyRef.current = id;
          onNodeDrag?.(id, nextX, nextY);
          packetFlowRef?.current?.reanchorNode(id);
        } else {
          pendingReanchorGatewayIdRef.current = id;
          onGatewayDrag?.(id, nextX, nextY);
          packetFlowRef?.current?.reanchorGateway(id);
        }
      };

      const cancelDragToOrigin = () => {
        if (session.isDragging) {
          applyDragCoords(session.origXNorm, session.origYNorm);
          suppressClickIdRef.current = id;
          window.setTimeout(() => {
            if (suppressClickIdRef.current === id) {
              suppressClickIdRef.current = null;
            }
          }, 120);
        }
        session.cleanup();
        activeDragRef.current = null;
        setDraggingId((prev) => (prev === id ? null : prev));
      };

      const onPointerMove = (moveEv: PointerEvent) => {
        if (moveEv.pointerId !== pointerId) return;
        const dist = Math.hypot(
          moveEv.clientX - session.startClientX,
          moveEv.clientY - session.startClientY
        );
        if (!session.isDragging) {
          if (dist < DRAG_THRESHOLD_CSS_PX) return;
          session.isDragging = true;
          suppressClickIdRef.current = id;
          setDraggingId(id);
        }

        const stageEl = stageRef.current;
        if (!stageEl) return;
        const rect = stageEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const nextX = clampNormCoord((moveEv.clientX - rect.left) / rect.width);
        const nextY = clampNormCoord((moveEv.clientY - rect.top) / rect.height);
        applyDragCoords(nextX, nextY);
      };

      const onPointerUp = (upEv: PointerEvent) => {
        if (upEv.pointerId !== pointerId) return;
        const didDrag = session.isDragging;
        const finalX = session.lastXNorm;
        const finalY = session.lastYNorm;

        session.cleanup();
        activeDragRef.current = null;
        setDraggingId((prev) => (prev === id ? null : prev));

        if (didDrag) {
          suppressClickIdRef.current = id;
          window.setTimeout(() => {
            if (suppressClickIdRef.current === id) {
              suppressClickIdRef.current = null;
            }
          }, 120);
          if (kind === "node") {
            onNodeDragCommit?.(id, finalX, finalY, session.revision);
          } else {
            onGatewayDragCommit?.(id, finalX, finalY, session.revision);
          }
        }
      };

      const onPointerCancel = (cancelEv: PointerEvent) => {
        if (cancelEv.pointerId !== pointerId) return;
        cancelDragToOrigin();
      };

      const onKeyDown = (keyEv: KeyboardEvent) => {
        if (keyEv.key === "Escape") {
          keyEv.preventDefault();
          cancelDragToOrigin();
        }
      };

      session.cleanup = () => {
        target.removeEventListener("pointermove", onPointerMove);
        target.removeEventListener("pointerup", onPointerUp);
        target.removeEventListener("pointercancel", onPointerCancel);
        window.removeEventListener("keydown", onKeyDown);
        try {
          if (target.hasPointerCapture(pointerId)) {
            target.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore if already released
        }
      };

      target.addEventListener("pointermove", onPointerMove);
      target.addEventListener("pointerup", onPointerUp);
      target.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("keydown", onKeyDown);
      activeDragRef.current = session;
    },
    [
      canDragNodes,
      canDragGateways,
      onNodeDrag,
      onNodeDragCommit,
      onGatewayDrag,
      onGatewayDragCommit,
      packetFlowRef,
    ]
  );

  // Optical sizing scaled cleanly by density LOD
  const reticleDiameterPx = lodTier <= 2 ? 22 : lodTier === 3 ? 17 : 15;
  const reticleScale = reticleDiameterPx / 22;
  const nodeBracketOffset = Math.min(16.2, reticleDiameterPx / 2 + 4);
  const nodeBracketPath = useMemo(
    () => buildCornerBracketsPath(nodeBracketOffset, 4.2),
    [nodeBracketOffset]
  );

  const idleLinkWidthCss =
    lodTier <= 2 ? 1.15 : lodTier === 3 ? 1.0 : 0.9;
  const lodIdleOpacityFactor =
    lodTier === 1 ? 1.0 : lodTier === 2 ? 0.92 : lodTier === 3 ? 0.78 : 0.62;
  const calloutSurfaceBg =
    theme === "dark"
      ? "rgba(23, 35, 53, 0.95)"
      : "rgba(255, 255, 255, 0.95)";

  const renderBearingVector = (item: ComputedLinkGeometry) => {
    const {
      link,
      x1,
      y1,
      x2,
      y2,
      isCollapsed,
      isHighlighted,
      isDirectlyFocused,
      isDimmed,
    } = item;
    if (isCollapsed) return null;

    const rssiTok = resolveRssiQualityTokens(link.rssiDbm, link.rfStale, theme);
    const offlineLike = isOfflineLikeStatus(link.nodeStatus);
    const useRfTint = showRfOverlay || isHighlighted;

    let strokeColor = tokens.linkIdleStroke;
    let strokeOpacity = offlineLike
      ? 0.22 * lodIdleOpacityFactor
      : 0.32 * lodIdleOpacityFactor;
    let strokeWidthCss = idleLinkWidthCss;
    let dashArray: string | undefined = offlineLike
      ? `${(2 * vbPerCss).toFixed(2)} ${(3 * vbPerCss).toFixed(2)}`
      : undefined;
    let showUnderStroke = false;
    const underStrokeOpacity = tokens.linkCasingOpacity;

    if (isHighlighted) {
      strokeColor =
        rssiTok.tier !== "missing" ? rssiTok.color : tokens.interactive;
      strokeWidthCss = isDirectlyFocused ? 2.15 : 1.9;
      strokeOpacity = 0.94;
      showUnderStroke = true;
      if (rssiTok.isDashed || offlineLike) {
        dashArray = `${(4 * vbPerCss).toFixed(2)} ${(3 * vbPerCss).toFixed(2)}`;
      } else {
        dashArray = undefined;
      }
    } else if (isDimmed) {
      strokeColor = useRfTint && rssiTok.tier !== "missing"
        ? rssiTok.color
        : tokens.linkIdleStroke;
      strokeOpacity = 0.14;
      strokeWidthCss = Math.min(idleLinkWidthCss, 1.0);
    } else if (showRfOverlay) {
      strokeColor = rssiTok.color;
      strokeWidthCss = idleLinkWidthCss;
      const baseRfOpacity =
        rssiTok.tier === "missing"
          ? 0.2 * lodIdleOpacityFactor
          : (lodTier <= 2 ? 0.34 : lodTier === 3 ? 0.28 : 0.22);
      strokeOpacity = hasActivePacketFlight
        ? Math.min(baseRfOpacity, 0.18)
        : baseRfOpacity;
      showUnderStroke = false;
      if (rssiTok.isDashed || offlineLike) {
        dashArray = `${(3 * vbPerCss).toFixed(2)} ${(3 * vbPerCss).toFixed(2)}`;
      }
    } else if (hasActivePacketFlight) {
      strokeOpacity = Math.min(strokeOpacity, 0.18);
    }

    return (
      <g key={link.linkKey} data-testid={`viz-link-${link.linkKey}`}>
        {showUnderStroke && (
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={tokens.linkCasingStroke}
            strokeOpacity={underStrokeOpacity}
            strokeWidth={(strokeWidthCss + 2.0) * vbPerCss}
            strokeLinecap="butt"
          />
        )}
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={strokeColor}
          strokeOpacity={strokeOpacity}
          strokeWidth={strokeWidthCss * vbPerCss}
          strokeDasharray={dashArray}
          strokeLinecap="butt"
        />
      </g>
    );
  };

  return (
    <div
      ref={stageRef}
      data-testid="viz-stage-concept-c"
      data-concept-id="concept-c"
      className="relative w-full h-full select-none overflow-visible"
    >
      {/* L01 Base Map (non-destructive backdrop filter applied strictly to map image) */}
      <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
        {map.imageUrl ? (
          <img
            src={map.imageUrl}
            alt={map.name}
            draggable={false}
            className="w-full h-full block object-fill pointer-events-none"
            style={{ filter: backdropSpec.cssFilter }}
          />
        ) : (
          <div
            className="w-full h-full"
            style={{ backgroundColor: tokens.canvasBg }}
          />
        )}
        {backdropSpec.scrimOpacity > 0 && (
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundColor: backdropSpec.scrimColor,
              opacity: backdropSpec.scrimOpacity,
            }}
          />
        )}
      </div>

      {/* L03 Planar Technical RF Sector Zones */}
      {preparedZones.length > 0 && (
        <svg
          className="pointer-events-none absolute inset-0 z-20 h-full w-full overflow-visible"
          viewBox={`0 0 ${imageW} ${imageH}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          data-testid="viz-concept-c-zones"
        >
          {preparedZones.map((pz) => {
            const zoneColor = pz.zone.color || tokens.interactive;
            const showLabel =
              pz.width >= 52 * vbPerCss && pz.height >= 24 * vbPerCss;
            return (
              <g key={pz.zone.zone_id}>
                <polygon
                  points={pz.pointsAttr}
                  fill={zoneColor}
                  fillOpacity={0.07}
                  stroke={zoneColor}
                  strokeWidth={1.0 * vbPerCss}
                  strokeOpacity={0.58}
                />
                <path
                  d={pz.fiducialPathD}
                  fill="none"
                  stroke={zoneColor}
                  strokeWidth={1.5 * vbPerCss}
                  strokeOpacity={0.88}
                  strokeLinecap="square"
                />
                {showLabel && (
                  <text
                    x={pz.minX + 7 * vbPerCss}
                    y={pz.minY + 13 * vbPerCss}
                    fill={zoneColor}
                    fillOpacity={0.88}
                    stroke={tokens.markerHalo}
                    strokeWidth={2.4 * vbPerCss}
                    paintOrder="stroke"
                    fontSize={9.5 * vbPerCss}
                    fontWeight={600}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                    letterSpacing={(0.6 * vbPerCss).toFixed(2)}
                  >
                    {pz.sectorCode}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}

      {/* L04 RF Bearing Vectors (idle layer beneath highlighted layer) */}
      <svg
        className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible"
        viewBox={`0 0 ${imageW} ${imageH}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        data-testid="viz-concept-c-links"
      >
        <g data-layer="idle-bearings">{idleLinks.map(renderBearingVector)}</g>
        <g data-layer="highlighted-bearings">
          {highlightedLinks.map(renderBearingVector)}
        </g>
      </svg>

      {/* L06 Shared 24-Slot Imperative GSAP RF Wavefront Layer (above L04 vectors, below distance callouts & markers) */}
      <div className="pointer-events-none absolute inset-0 z-[35] overflow-visible">
        <GsapPacketFlowLayer
          ref={packetFlowRef as React.Ref<VizPacketFlowHandle>}
          map={map}
          gateways={gateways}
          nodes={nodes}
          frame={frame}
          theme={theme}
          flowStyle="rf-radar-wavefront"
          animationsEnabled={animationsEnabled}
          reducedMotion={reducedMotion}
          onSlotComplete={onPacketSlotComplete}
        />
      </div>

      {/* L04 Ambient Chamfered Monospace Callouts (above GSAP wavefronts, below L05 markers) */}
      {visibleCalloutLinks.some((item) => !item.isDirectlyFocused) && (
        <div
          className="pointer-events-none absolute inset-0 z-[42] overflow-visible"
          data-testid="viz-concept-c-callouts"
        >
          {visibleCalloutLinks
            .filter((item) => !item.isDirectlyFocused)
            .map((item) => {
              const rssiTok = resolveRssiQualityTokens(
                item.link.rssiDbm,
                item.link.rfStale,
                theme
              );
              const accentColor =
                rssiTok.tier !== "missing" ? rssiTok.color : tokens.border;
              return (
                <div
                  key={`callout-${item.link.linkKey}`}
                  data-testid={`viz-callout-${item.link.linkKey}`}
                  className="pointer-events-none absolute whitespace-nowrap rounded-[2px] border px-1.5 py-[2px] font-mono text-[10px] font-medium leading-none tabular-nums"
                  style={{
                    left: `${item.calloutLeftPct}%`,
                    top: `${item.calloutTopPct}%`,
                    transform: `translate(-50%, -50%) scale(${markerCounterScale})`,
                    backgroundColor: calloutSurfaceBg,
                    borderColor: tokens.border,
                    borderLeftWidth: "2px",
                    borderLeftColor: accentColor,
                    color: tokens.textPrimary,
                  }}
                >
                  {item.calloutText}
                </div>
              );
            })}
        </div>
      )}

      {/* L05 + L07 Interactive 3-Segment RSSI Reticle Nodes & Precision Hexagon Gateways */}
      <div
        className="pointer-events-none absolute inset-0 z-50 overflow-visible"
        data-testid="viz-concept-c-markers"
      >
        {/* Precision Hexagon RF Concentrator Gateways */}
        {gateways.map((gw: VizGatewayModel) => {
          const gwTok = resolveGatewayStatusTokens(gw.mode, gw.online, theme);
          const isSelected = selection.selectedGatewayId === gw.gatewayId;
          const isHovered = selection.hoveredGatewayId === gw.gatewayId;
          const isGwFocused = isSelected || isHovered;
          const isActiveGw = activeGatewayIds.has(gw.gatewayId);
          const activeSev = severityByGatewayId.get(gw.gatewayId);
          const activeRimColor = activeSev
            ? resolvePacketSeverityTokens(activeSev, theme).strokeColor
            : tokens.interactive;
          const modeTag = resolveGatewayModeMicroTag(gw.mode, gw.online);
          const isDraggingGw = draggingId === gw.gatewayId;
          const canDragThisGw = Boolean(canDragGateways && onGatewayDrag);

          return (
            <div
              key={gw.gatewayId}
              className="pointer-events-none absolute"
              style={{
                left: `${gw.xNorm * 100}%`,
                top: `${gw.yNorm * 100}%`,
                zIndex: isGwFocused || isDraggingGw ? 62 : 54,
                transform: `translate(-50%, -50%) scale(${markerCounterScale})`,
              }}
            >
              {/* 44x44px Interactive Gateway Hit-Target (upper hex vertex 100% clear for wavefront lock-on) */}
              <button
                type="button"
                data-spatial-interactive="true"
                data-testid={`viz-gw-${gw.gatewayId}`}
                aria-label={`Gateway ${gw.gatewayId} (${gw.name}) — ${gwTok.labelEn}`}
                onPointerDown={(ev) =>
                  startPointerSession(
                    "gateway",
                    gw.gatewayId,
                    gw.xNorm,
                    gw.yNorm,
                    gw.revision,
                    ev
                  )
                }
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (suppressClickIdRef.current === gw.gatewayId) {
                    suppressClickIdRef.current = null;
                    return;
                  }
                  onSelectGateway?.(isSelected ? null : gw.gatewayId);
                }}
                onDoubleClick={(ev) => {
                  ev.stopPropagation();
                  onNavigateGatewayDetail?.(gw.gatewayId);
                }}
                onMouseEnter={() => onHoverGateway?.(gw.gatewayId)}
                onMouseLeave={() => onHoverGateway?.(null)}
                className={`pointer-events-auto relative flex h-11 w-11 items-center justify-center rounded-sm bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive ${
                  canDragThisGw
                    ? isDraggingGw
                      ? "cursor-grabbing"
                      : "cursor-grab"
                    : "cursor-pointer"
                }`}
              >
                <svg
                  width={44}
                  height={44}
                  viewBox="-22 -22 44 44"
                  className="overflow-visible"
                  aria-hidden="true"
                >
                  {/* Active Hexagonal Energy Rim during GW RX */}
                  {isActiveGw && (
                    <polygon
                      points={GATEWAY_HEX_ACTIVE_POINTS}
                      fill="none"
                      stroke={activeRimColor}
                      strokeWidth={1.6}
                      strokeOpacity={0.92}
                    />
                  )}

                  {/* Outer Surface Contrast Casing */}
                  <polygon
                    points={GATEWAY_HEX_HALO_POINTS}
                    fill={tokens.markerHalo}
                    fillOpacity={0.96}
                    stroke={tokens.markerOuterStroke}
                    strokeWidth={0.8}
                  />

                  {/* Precision 36px Pointy-Top Hexagon Perimeter (R = 18px) */}
                  <polygon
                    points={GATEWAY_HEX_RIM_POINTS}
                    fill={tokens.surfaceBg}
                    stroke={gwTok.frameColor}
                    strokeWidth={2.0}
                    strokeDasharray={gwTok.isDashedFrame ? "4 2.5" : undefined}
                  />

                  {/* Subtle Inner Concentrator Chamber */}
                  <polygon
                    points={GATEWAY_HEX_INNER_POINTS}
                    fill={gwTok.online ? gwTok.innerTintColor : "none"}
                    fillOpacity={gwTok.online ? 0.42 : 0}
                    stroke={gwTok.frameColor}
                    strokeWidth={0.65}
                    strokeOpacity={0.35}
                  />

                  {/* 4 Cardinal Azimuth Tick Marks (N, E, S, W) */}
                  <g
                    stroke={gwTok.frameColor}
                    strokeWidth={1.25}
                    strokeOpacity={0.85}
                    strokeLinecap="butt"
                  >
                    <line x1={0} y1={-17.5} x2={0} y2={-14.2} />
                    <line x1={15.2} y1={0} x2={12.0} y2={0} />
                    <line x1={0} y1={17.5} x2={0} y2={14.2} />
                    <line x1={-15.2} y1={0} x2={-12.0} y2={0} />
                  </g>

                  {/* Dipole Antenna Transceiver SVG Core */}
                  <g
                    fill="none"
                    stroke={gwTok.frameColor}
                    strokeWidth={1.45}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    {/* Vertical mast & ground base */}
                    <line x1={0} y1={-6.2} x2={0} y2={6.8} />
                    <line x1={-3.6} y1={6.8} x2={3.6} y2={6.8} />
                    {/* Dipole top cross-elements */}
                    <line x1={-5.2} y1={-3.6} x2={5.2} y2={-3.6} />
                    {/* Transceiver feedpoint dot */}
                    <circle
                      cx={0}
                      cy={-3.6}
                      r={1.7}
                      fill={gwTok.pipColor}
                      stroke={tokens.surfaceBg}
                      strokeWidth={0.8}
                    />
                    {/* Directional lateral RF transceiver chevrons */}
                    <path d="M -5.8 -6.4 Q -8.0 -3.6 -5.8 -0.8" strokeWidth={1.15} strokeOpacity={0.82} />
                    <path d="M 5.8 -6.4 Q 8.0 -3.6 5.8 -0.8" strokeWidth={1.15} strokeOpacity={0.82} />
                  </g>

                  {/* Orthogonal Tactical Selection / Hover Brackets */}
                  {isGwFocused && (
                    <g opacity={isSelected ? 1 : 0.85}>
                      <path
                        d={GATEWAY_BRACKETS_PATH}
                        fill="none"
                        stroke={tokens.markerHalo}
                        strokeWidth={3.4}
                        strokeLinecap="square"
                      />
                      <path
                        d={GATEWAY_BRACKETS_PATH}
                        fill="none"
                        stroke={tokens.interactive}
                        strokeWidth={1.8}
                        strokeLinecap="square"
                      />
                    </g>
                  )}
                </svg>
              </button>

              {/* Unified Monospace Gateway Nameplate [ GW-01 · ● ACT ] below Hexagon */}
              <div
                data-testid={`viz-gw-label-${gw.gatewayId}`}
                className="pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[2px] border px-1.5 py-[2px] font-mono text-[10px] font-semibold leading-none tabular-nums"
                style={{
                  top: "calc(50% + 22px)",
                  backgroundColor: calloutSurfaceBg,
                  borderColor: isGwFocused ? tokens.interactive : tokens.border,
                  color: tokens.textPrimary,
                }}
              >
                <span className="inline-flex items-center gap-1">
                  <span>{gw.gatewayId}</span>
                  <span style={{ color: tokens.textSecondary }}>·</span>
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: gwTok.online
                        ? gwTok.pipColor
                        : "transparent",
                      border: `1px solid ${gwTok.pipColor}`,
                    }}
                  />
                  <span
                    className="text-[9px] tracking-wider"
                    style={{ color: tokens.textSecondary }}
                  >
                    {modeTag}
                  </span>
                </span>
              </div>
            </div>
          );
        })}

        {/* 3-Segment RSSI Arc Reticle Nodes */}
        {nodes.map((node: VizNodeModel) => {
          const statusTok = resolveNodeStatusTokens(node.status, theme);
          const rssiTok = resolveRssiQualityTokens(
            node.rssiDbm,
            node.rfStale,
            theme
          );
          const isSelected = selection.selectedNodeKey === node.nodeKey;
          const isHovered = selection.hoveredNodeKey === node.nodeKey;
          const isFocused = selection.focusedNodeKey === node.nodeKey;
          const isNodeHighlighted = isSelected || isHovered || isFocused;
          const isActiveNode = activeNodeKeys.has(node.nodeKey);
          const isDraggingNode = draggingId === node.nodeKey;
          const canDragThisNode = Boolean(canDragNodes && onNodeDrag);

          const activeSev = severityByNodeKey.get(node.nodeKey);
          const activePulseColor = activeSev
            ? resolvePacketSeverityTokens(activeSev, theme).strokeColor
            : tokens.interactive;

          // Focus-isolation subtly recedes unrelated nodes during inspection
          const nodeDimOpacity =
            hasFocusContext &&
            !isNodeHighlighted &&
            !isActiveNode &&
            selection.selectedGatewayId !== node.gatewayId &&
            selection.hoveredGatewayId !== node.gatewayId
              ? 0.62
              : statusTok.markerOpacity;

          // W7-03: Strict high-density & 3-Up Compare label discipline (zero 10s recentRx pill flood)
          const showCodeTag =
            isNodeHighlighted ||
            (!isCompactPane &&
              (lodTier === 1 ||
                (lodTier === 2 && isActiveNode) ||
                (lodTier >= 3 && activeTier34CodeTagNodeKeys.has(node.nodeKey))));
          const hasRf = hasValidRfReading(node.rssiDbm, node.snrDb);
          const showRfTag =
            showRfOverlay &&
            hasRf &&
            (isSelected || isHovered || (!isCompactPane && lodTier === 1));

          const isStaleOrMissing =
            rssiTok.tier === "stale" || rssiTok.tier === "missing";

          return (
            <div
              key={node.nodeKey}
              className="pointer-events-none absolute"
              style={{
                left: `${node.xNorm * 100}%`,
                top: `${node.yNorm * 100}%`,
                zIndex:
                  isSelected || isDraggingNode
                    ? 64
                    : isHovered || isFocused
                      ? 60
                      : isActiveNode
                        ? 56
                        : 50,
                transform: `translate(-50%, -50%) scale(${markerCounterScale})`,
              }}
            >
              {/* Above-Node Monospace RF Telemetry Tag (-17px clearance) */}
              {showRfTag && (
                <div
                  data-testid={`viz-rf-tag-${node.nodeKey}`}
                  className="pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[2px] border px-1.5 py-[2px] font-mono text-[9.5px] font-medium leading-none tabular-nums"
                  style={{
                    bottom: "calc(50% + 17px)",
                    backgroundColor: calloutSurfaceBg,
                    borderColor: isNodeHighlighted
                      ? tokens.interactive
                      : tokens.border,
                    borderLeftWidth: "2px",
                    borderLeftColor: rssiTok.color,
                    color: tokens.textPrimary,
                  }}
                >
                  {formatRfTelemetryBadge(
                    node.rssiDbm,
                    node.snrDb,
                    node.rfStale
                  )}
                </div>
              )}

              {/* 36x36px Interactive Node Hit-Target */}
              <button
                type="button"
                data-spatial-interactive="true"
                data-testid={`viz-node-${node.nodeKey}`}
                aria-label={`Node ${node.nodeCode} (${node.name}) — ${statusTok.labelEn}, RF ${formatRfTelemetryBadge(node.rssiDbm, node.snrDb, node.rfStale)}`}
                onPointerDown={(ev) =>
                  startPointerSession(
                    "node",
                    node.nodeKey,
                    node.xNorm,
                    node.yNorm,
                    node.revision,
                    ev
                  )
                }
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (suppressClickIdRef.current === node.nodeKey) {
                    suppressClickIdRef.current = null;
                    return;
                  }
                  onSelectNode?.(isSelected ? null : node.nodeKey);
                }}
                onDoubleClick={(ev) => {
                  ev.stopPropagation();
                  onNavigateNodeDetail?.(node.gatewayId, node.nodeId);
                }}
                onMouseEnter={() => onHoverNode?.(node.nodeKey)}
                onMouseLeave={() => onHoverNode?.(null)}
                className={`pointer-events-auto relative flex h-9 w-9 items-center justify-center rounded-sm bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive ${
                  canDragThisNode
                    ? isDraggingNode
                      ? "cursor-grabbing"
                      : "cursor-grab"
                    : "cursor-pointer"
                }`}
                style={{ opacity: nodeDimOpacity }}
              >
                <svg
                  width={36}
                  height={36}
                  viewBox="-18 -18 36 36"
                  className="overflow-visible"
                  aria-hidden="true"
                >
                  {/* Scaled 22px -> 17px (Tier 3) -> 15px (Tier 4) RF Telemetry Reticle */}
                  <g transform={`scale(${reticleScale.toFixed(4)})`}>
                    {/* Transient active RX outer rim (Orthogonal Channel 2) */}
                    {isActiveNode && (
                      <circle
                        cx={0}
                        cy={0}
                        r={12.4}
                        fill="none"
                        stroke={activePulseColor}
                        strokeWidth={1.45}
                        strokeOpacity={0.9}
                      />
                    )}

                    {/* Outer Contrast Halo Backing (Arbitrary Floorplan Resilience) */}
                    <circle
                      cx={0}
                      cy={0}
                      r={11}
                      fill={tokens.markerHalo}
                      fillOpacity={0.96}
                      stroke={tokens.markerOuterStroke}
                      strokeWidth={0.75}
                    />

                    {/* Outer 3-Segment Circular RSSI Quality Ring (r=9, 3x96deg, 24deg gaps) */}
                    {RSSI_RING_ARC_PATHS.map((arcD, segIdx) => {
                      const isLit =
                        !isStaleOrMissing && segIdx < rssiTok.activeSegments;
                      const segStroke = isLit
                        ? rssiTok.color
                        : rssiTok.tier === "stale"
                          ? tokens.stateOffline
                          : tokens.markerOuterStroke;
                      const segWidth = isLit ? 2.25 : 1.25;
                      const segOpacity = isLit
                        ? 0.96
                        : rssiTok.tier === "stale"
                          ? 0.58
                          : 0.44;
                      const segDash =
                        rssiTok.tier === "stale" ? "2 1.8" : undefined;

                      return (
                        <path
                          key={segIdx}
                          d={arcD}
                          fill="none"
                          stroke={segStroke}
                          strokeWidth={segWidth}
                          strokeOpacity={segOpacity}
                          strokeDasharray={segDash}
                          strokeLinecap="butt"
                        />
                      );
                    })}

                    {/* Inner Connection Status Core (r = 4.5px, Orthogonal Channel 1) */}
                    {node.status === "ONLINE" && (
                      <circle
                        cx={0}
                        cy={0}
                        r={4.5}
                        fill={statusTok.primaryColor}
                      />
                    )}

                    {node.status === "WAITING" && (
                      <g>
                        <circle
                          cx={0}
                          cy={0}
                          r={4.2}
                          fill={tokens.surfaceBg}
                          stroke={statusTok.primaryColor}
                          strokeWidth={1.7}
                        />
                        <circle
                          cx={0}
                          cy={0}
                          r={1.6}
                          fill={statusTok.primaryColor}
                        />
                      </g>
                    )}

                    {node.status === "HANDSHAKE_FAIL" && (
                      <g>
                        <polygon
                          points="0,-5.0 5.0,0 0,5.0 -5.0,0"
                          fill={statusTok.primaryColor}
                        />
                        <path
                          d="M -1.9 -1.9 L 1.9 1.9 M 1.9 -1.9 L -1.9 1.9"
                          stroke={tokens.surfaceBg}
                          strokeWidth={1.35}
                          strokeLinecap="round"
                        />
                      </g>
                    )}

                    {isOfflineLikeStatus(node.status) && (
                      <circle
                        cx={0}
                        cy={0}
                        r={4.1}
                        fill={tokens.surfaceBg}
                        stroke={statusTok.primaryColor}
                        strokeWidth={1.6}
                        strokeDasharray="2.2 1.5"
                      />
                    )}
                  </g>

                  {/* Orthogonal 4-Corner Tactical Reticle Brackets (Channel 3, +4px offset) */}
                  {isNodeHighlighted && (
                    <g opacity={isSelected || isFocused ? 1.0 : 0.85}>
                      <path
                        d={nodeBracketPath}
                        fill="none"
                        stroke={tokens.markerHalo}
                        strokeWidth={3.3}
                        strokeLinecap="square"
                      />
                      <path
                        d={nodeBracketPath}
                        fill="none"
                        stroke={tokens.interactive}
                        strokeWidth={1.75}
                        strokeLinecap="square"
                      />
                    </g>
                  )}
                </svg>
              </button>

              {/* Below-Node Monospace Code Tag (+15px clearance) */}
              {showCodeTag && (
                <div
                  data-testid={`viz-code-tag-${node.nodeKey}`}
                  className="pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[2px] border px-1.5 py-[2px] font-mono text-[10px] font-semibold leading-none tabular-nums"
                  style={{
                    top: "calc(50% + 15px)",
                    backgroundColor: calloutSurfaceBg,
                    borderColor: isNodeHighlighted
                      ? tokens.interactive
                      : tokens.border,
                    color: tokens.textPrimary,
                  }}
                >
                  <span className="inline-flex items-center gap-1">
                    {isActiveNode && (
                      <span
                        className="inline-block h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: activePulseColor }}
                      />
                    )}
                    {node.nodeCode}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* L07 Elevated Focused/Hovered Technical Callouts (142.5m | -76dBm above markers & wavefronts) */}
      {visibleCalloutLinks.some((item) => item.isDirectlyFocused) && (
        <div
          className="pointer-events-none absolute inset-0 z-[65] overflow-visible"
          data-testid="viz-concept-c-focused-callouts"
        >
          {visibleCalloutLinks
            .filter((item) => item.isDirectlyFocused)
            .map((item) => (
              <div
                key={`callout-focused-${item.link.linkKey}`}
                data-testid={`viz-callout-${item.link.linkKey}`}
                className="pointer-events-none absolute whitespace-nowrap rounded-[2px] border px-1.5 py-[2px] font-mono text-[10px] font-semibold leading-none tabular-nums"
                style={{
                  left: `${item.calloutLeftPct}%`,
                  top: `${item.calloutTopPct}%`,
                  transform: `translate(-50%, -50%) scale(${markerCounterScale})`,
                  backgroundColor: calloutSurfaceBg,
                  borderColor: tokens.interactive,
                  borderLeftWidth: "2px",
                  borderLeftColor: tokens.interactive,
                  color: tokens.textPrimary,
                }}
              >
                {item.calloutText}
              </div>
            ))}
        </div>
      )}
    </div>
  );
});

ConceptCStage.displayName = "ConceptCStage";
