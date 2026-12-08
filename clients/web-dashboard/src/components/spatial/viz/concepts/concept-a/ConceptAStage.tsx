"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef } from "react";
import type { AlertSeverity, NodeStatus } from "@/types/api";
import type { SpatialZone } from "@/types/spatial";
import { clampScale } from "@/lib/spatial/viewport";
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
  computeMarkerCounterScale,
  computeStraightTrajectory,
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
  resolveLodProfile,
  resolveMapBackdropFilter,
  resolveNodeStatusTokens,
  resolvePacketSeverityTokens,
  resolveRssiQualityTokens,
} from "@/lib/spatial/viz/tokens";
import { GsapPacketFlowLayer } from "@/components/spatial/viz/GsapPacketFlowLayer";

/**
 * Exact endpoint trim radii matching `GsapPacketFlowLayer.tsx` (`flowStyle="minimal-straight"`):
 * `startTrim = 11 * vbPerCss` (node), `endTrim = 16 * vbPerCss` (gateway).
 */
const NODE_LINK_TRIM_CSS_PX = 11;
const GATEWAY_LINK_TRIM_CSS_PX = 16;
const DISTANCE_PILL_NORMAL_OFFSET_CSS_PX = 11;
const DRAG_THRESHOLD_CSS_PX = 5.0;
const DRAG_NORM_MIN = 0.01;
const DRAG_NORM_MAX = 0.99;

interface PointerDragSession {
  kind: "node" | "gateway";
  key: string;
  revision?: number;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  origXNorm: number;
  origYNorm: number;
  lastXNorm: number;
  lastYNorm: number;
  isDragging: boolean;
  canDrag: boolean;
  targetEl: HTMLButtonElement;
}

interface ComputedStraightLink {
  link: VizLinkModel;
  pathD: string;
  isCollapsed: boolean;
  isSelectedOrHovered: boolean;
  isActivePacket: boolean;
  isElevated: boolean;
  isOfflineOrFault: boolean;
  isHandshakeFail: boolean;
  hasCalibratedDistance: boolean;
  pillXNorm: number;
  pillYNorm: number;
  chordLengthCssPx: number;
  activeSeverity: AlertSeverity | null;
}

interface ComputedZoneOverlay {
  zone: SpatialZone;
  pointsAttr: string;
  labelXNorm: number;
  labelYNorm: number;
}

function clampDragNorm(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(DRAG_NORM_MIN, Math.min(DRAG_NORM_MAX, value));
}

function resolveNodeCoreDiameterPx(lodTier: VizLodTier): number {
  if (lodTier === 4) return 13;
  if (lodTier === 3) return 15;
  return 18;
}

function isOfflineOrFaultStatus(status: NodeStatus): boolean {
  return (
    status === "OFFLINE" ||
    status === "HANDSHAKE_FAIL" ||
    status === "UNSYNCED" ||
    status === "UNKNOWN"
  );
}

function pickTopLeftZoneVertex(zone: SpatialZone): {
  xNorm: number;
  yNorm: number;
} {
  let best = zone.vertices[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const v of zone.vertices) {
    // Prefer top-most then left-most vertex so corner tag stays clear of centered nodes
    const score = v.y_norm * 2 + v.x_norm;
    if (score < bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return { xNorm: best.x_norm, yNorm: best.y_norm };
}

/**
 * Concept A — "Minimal Signal Flow"
 *
 * Industrial · Minimal · 24/7 Operational Control Room stage (ANSI/ISA-101 HPHMI)
 * built directly on the shared Option B Hybrid GSAP Core (`GsapPacketFlowLayer`).
 *
 * Layer stack inside `[data-testid="viz-stage-concept-a"]`:
 * - L01 (z-10): Base floorplan raster with non-destructive backdrop filter (+ blueprint fallback)
 * - L03 (z-20): Crisp dashed planar zones with top-left corner label tags
 * - L04 (z-30): Trimmed straight Euclidean hairlines (100% aligned with GSAP core)
 * - L06 (z-34): Shared 24-slot `GsapPacketFlowLayer` (`flowStyle="minimal-straight"`)
 * - L04b (z-40): Perpendicular-offset tabular distance pills (stacked above active packet streams)
 * - L05 + L07 (z-50): Precision ISA-101 circular node cores, rounded-square gateway hubs & zero-collision vertical labels
 */
export const ConceptAStage: React.FC<VizConceptStageProps> = React.memo(
  function ConceptAStage({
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
    lodTierOverride = null,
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
  }) {
    const blueprintPatternId = useId();
    const stageRef = useRef<HTMLDivElement | null>(null);
    const dragSessionRef = useRef<PointerDragSession | null>(null);
    const lastReanchorNodeRef = useRef<string | null>(null);
    const lastReanchorGatewayRef = useRef<string | null>(null);

    const tokens = useMemo(() => getVizThemeTokens(theme), [theme]);
    const backdropSpec = useMemo(
      () => resolveMapBackdropFilter(mapBackdropMode, theme),
      [mapBackdropMode, theme]
    );

    const safeImageW =
      Number.isFinite(map.imageWidthPx) && map.imageWidthPx > 0
        ? map.imageWidthPx
        : 1200;
    const safeImageH =
      Number.isFinite(map.imageHeightPx) && map.imageHeightPx > 0
        ? map.imageHeightPx
        : 720;
    const safeBaseW =
      Number.isFinite(frame.baseWidth) && frame.baseWidth > 0
        ? frame.baseWidth
        : 900;
    const safeBaseH =
      Number.isFinite(frame.baseHeight) && frame.baseHeight > 0
        ? frame.baseHeight
        : 540;
    const safeScale = clampScale(frame.scale || 1);

    // Exact optical scale formula matching GsapPacketFlowLayer.tsx
    const vbPerCss = computeCssToViewBoxScale(
      safeImageW,
      safeBaseW,
      safeScale
    );
    const vbPerCssY = computeCssToViewBoxScale(
      safeImageH,
      safeBaseH,
      safeScale
    );
    const counterScale = computeMarkerCounterScale(safeScale);

    const lodTier: VizLodTier = useMemo(
      () => lodTierOverride ?? resolveVizLodTier(nodes.length, safeScale),
      [lodTierOverride, nodes.length, safeScale]
    );
    const lodProfile = useMemo(() => resolveLodProfile(lodTier), [lodTier]);
    const nodeCorePx = resolveNodeCoreDiameterPx(lodTier);

    // Highest-priority active packet severity per link, node, and gateway
    const activeSeverityMaps = useMemo(() => {
      const byLink = new Map<string, AlertSeverity>();
      const byNode = new Map<string, AlertSeverity>();
      const byGateway = new Map<string, AlertSeverity>();

      for (const slot of activeSlots) {
        const prevLink = byLink.get(slot.linkKey);
        if (
          !prevLink ||
          compareSeverityPriority(slot.severity, prevLink) > 0
        ) {
          byLink.set(slot.linkKey, slot.severity);
        }

        const prevNode = byNode.get(slot.nodeKey);
        if (
          !prevNode ||
          compareSeverityPriority(slot.severity, prevNode) > 0
        ) {
          byNode.set(slot.nodeKey, slot.severity);
        }

        const prevGw = byGateway.get(slot.gatewayId);
        if (!prevGw || compareSeverityPriority(slot.severity, prevGw) > 0) {
          byGateway.set(slot.gatewayId, slot.severity);
        }
      }

      return { byLink, byNode, byGateway };
    }, [activeSlots]);

    const isCompactPane = (frame.containerWidth || 960) < 520;

    // In dense LOD Tiers 3-4 (50-100n), cap active-flight nodeCode pills to <= 6
    // highest-severity nodes that sit >= 48 CSS px clear of Gateway hubs and mutually non-overlapping
    const denseActiveCodeKeys = useMemo<ReadonlySet<string>>(() => {
      if (lodTier < 3 || isCompactPane || activeNodeKeys.size === 0) {
        return new Set<string>();
      }
      const stageCssW = safeBaseW * safeScale;
      const stageCssH = safeBaseH * safeScale;
      const gwClearanceCssPx = 48;
      const pillHalfWCssPx = 26;
      const pillHalfHCssPx = 10;
      const pillOffsetYCssPx = 19;

      const candidates = nodes
        .filter((node) => {
          if (!activeNodeKeys.has(node.nodeKey)) return false;
          const nx = node.xNorm * stageCssW;
          const ny = node.yNorm * stageCssH;
          for (const gw of gateways) {
            const gx = gw.xNorm * stageCssW;
            const gy = gw.yNorm * stageCssH;
            if (Math.hypot(nx - gx, ny - gy) < gwClearanceCssPx) {
              return false;
            }
          }
          return true;
        })
        .sort((a, b) => {
          const sevA = activeSeverityMaps.byNode.get(a.nodeKey) ?? "P3_NORMAL";
          const sevB = activeSeverityMaps.byNode.get(b.nodeKey) ?? "P3_NORMAL";
          const diff = compareSeverityPriority(sevB, sevA);
          return diff !== 0 ? diff : a.nodeKey.localeCompare(b.nodeKey);
        });

      const accepted = new Set<string>();
      const acceptedBoxes: ScreenAabb[] = [];
      for (const node of candidates) {
        if (accepted.size >= 6) break;
        const cx = node.xNorm * stageCssW;
        const cy = node.yNorm * stageCssH + pillOffsetYCssPx;
        const box: ScreenAabb = {
          minX: cx - pillHalfWCssPx,
          maxX: cx + pillHalfWCssPx,
          minY: cy - pillHalfHCssPx,
          maxY: cy + pillHalfHCssPx,
        };
        const overlaps = acceptedBoxes.some(
          (other) =>
            !(
              box.maxX < other.minX ||
              box.minX > other.maxX ||
              box.maxY < other.minY ||
              box.minY > other.maxY
            )
        );
        if (!overlaps) {
          accepted.add(node.nodeKey);
          acceptedBoxes.push(box);
        }
      }
      return accepted;
    }, [
      lodTier,
      isCompactPane,
      activeNodeKeys,
      nodes,
      gateways,
      safeBaseW,
      safeBaseH,
      safeScale,
      activeSeverityMaps.byNode,
    ]);

    const hasFocusIsolation = Boolean(
      selection.selectedNodeKey ||
        selection.hoveredNodeKey ||
        selection.selectedGatewayId ||
        selection.hoveredGatewayId
    );

    // Re-anchor in-flight GSAP trajectories right after dragged coordinates commit to props
    useEffect(() => {
      if (lastReanchorNodeRef.current) {
        packetFlowRef?.current?.reanchorNode(lastReanchorNodeRef.current);
        lastReanchorNodeRef.current = null;
      }
    }, [nodes, packetFlowRef]);

    useEffect(() => {
      if (lastReanchorGatewayRef.current) {
        packetFlowRef?.current?.reanchorGateway(lastReanchorGatewayRef.current);
        lastReanchorGatewayRef.current = null;
      }
    }, [gateways, packetFlowRef]);

    // Cancel active drag cleanly on Escape key
    const cancelActiveDrag = useCallback(() => {
      const session = dragSessionRef.current;
      if (!session) return;
      dragSessionRef.current = null;

      try {
        if (session.targetEl.hasPointerCapture(session.pointerId)) {
          session.targetEl.releasePointerCapture(session.pointerId);
        }
      } catch {
        // Ignore if pointer capture already released
      }

      if (session.isDragging) {
        if (session.kind === "node") {
          lastReanchorNodeRef.current = session.key;
          onNodeDrag?.(session.key, session.origXNorm, session.origYNorm);
          packetFlowRef?.current?.reanchorNode(session.key);
        } else {
          lastReanchorGatewayRef.current = session.key;
          onGatewayDrag?.(session.key, session.origXNorm, session.origYNorm);
          packetFlowRef?.current?.reanchorGateway(session.key);
        }
      }
    }, [onGatewayDrag, onNodeDrag, packetFlowRef]);

    useEffect(() => {
      const handleWindowKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === "Escape" && dragSessionRef.current) {
          ev.preventDefault();
          cancelActiveDrag();
        }
      };
      window.addEventListener("keydown", handleWindowKeyDown);
      return () => {
        window.removeEventListener("keydown", handleWindowKeyDown);
        dragSessionRef.current = null;
      };
    }, [cancelActiveDrag]);

    // L03: Planar zone polygons & top-left corner tags
    const computedZones = useMemo<ComputedZoneOverlay[]>(() => {
      if (showZoneOverlay === false || !zones || zones.length === 0) {
        return [];
      }
      const list: ComputedZoneOverlay[] = [];
      for (const zone of zones) {
        if (!zone.vertices || zone.vertices.length < 3) continue;
        const pointsAttr = zone.vertices
          .map(
            (v) =>
              `${(v.x_norm * safeImageW).toFixed(2)},${(v.y_norm * safeImageH).toFixed(2)}`
          )
          .join(" ");
        const corner = pickTopLeftZoneVertex(zone);
        list.push({
          zone,
          pointsAttr,
          labelXNorm: corner.xNorm,
          labelYNorm: corner.yNorm,
        });
      }
      return list;
    }, [showZoneOverlay, zones, safeImageW, safeImageH]);

    // L04: Trimmed straight Euclidean links matching GsapPacketFlowLayer 100%
    const computedLinks = useMemo<ComputedStraightLink[]>(() => {
      const stageCssW = safeBaseW * safeScale;
      const stageCssH = safeBaseH * safeScale;
      const startTrim = NODE_LINK_TRIM_CSS_PX * vbPerCss;
      const endTrim = GATEWAY_LINK_TRIM_CSS_PX * vbPerCss;

      return links.map((link) => {
        const x1 = link.fromXNorm * safeImageW;
        const y1 = link.fromYNorm * safeImageH;
        const x2 = link.toXNorm * safeImageW;
        const y2 = link.toYNorm * safeImageH;

        const trimmed = trimLineEndpoints(x1, y1, x2, y2, startTrim, endTrim);
        const traj = computeStraightTrajectory(
          trimmed.x1,
          trimmed.y1,
          trimmed.x2,
          trimmed.y2
        );

        // Deterministic perpendicular unit normal favoring upward/rightward placement
        let nx = -traj.unitY;
        let ny = traj.unitX;
        if (ny > 0.001 || (Math.abs(ny) <= 0.001 && nx < 0)) {
          nx = -nx;
          ny = -ny;
        }
        if (traj.length <= 1e-3) {
          nx = 0;
          ny = -1;
        }

        const pillXNorm =
          (traj.midX + nx * DISTANCE_PILL_NORMAL_OFFSET_CSS_PX * vbPerCss) /
          safeImageW;
        const pillYNorm =
          (traj.midY + ny * DISTANCE_PILL_NORMAL_OFFSET_CSS_PX * vbPerCssY) /
          safeImageH;

        const chordLengthCssPx = Math.hypot(
          (link.toXNorm - link.fromXNorm) * stageCssW,
          (link.toYNorm - link.fromYNorm) * stageCssH
        );

        const isSelectedOrHovered =
          link.nodeKey === selection.selectedNodeKey ||
          link.nodeKey === selection.hoveredNodeKey ||
          link.nodeKey === selection.focusedNodeKey ||
          link.gatewayId === selection.selectedGatewayId ||
          link.gatewayId === selection.hoveredGatewayId;

        const isActivePacket = activeLinkKeys.has(link.linkKey);
        const isElevated = isSelectedOrHovered || isActivePacket;
        const isOfflineOrFault = isOfflineOrFaultStatus(link.nodeStatus);
        const isHandshakeFail = link.nodeStatus === "HANDSHAKE_FAIL";
        const hasCalibratedDistance =
          typeof link.distanceMeters === "number" &&
          Number.isFinite(link.distanceMeters);

        return {
          link,
          pathD: traj.pathD,
          isCollapsed: trimmed.isCollapsed && trimmed.chordLength <= 1e-3,
          isSelectedOrHovered,
          isActivePacket,
          isElevated,
          isOfflineOrFault,
          isHandshakeFail,
          hasCalibratedDistance,
          pillXNorm,
          pillYNorm,
          chordLengthCssPx,
          activeSeverity: activeSeverityMaps.byLink.get(link.linkKey) ?? null,
        };
      });
    }, [
      links,
      safeImageW,
      safeImageH,
      safeBaseW,
      safeBaseH,
      safeScale,
      vbPerCss,
      vbPerCssY,
      selection.selectedNodeKey,
      selection.hoveredNodeKey,
      selection.focusedNodeKey,
      selection.selectedGatewayId,
      selection.hoveredGatewayId,
      activeLinkKeys,
      activeSeverityMaps.byLink,
    ]);

    // Split idle vs elevated so elevated strokes + casings always paint cleanly on top
    const { idleLinks, elevatedLinks } = useMemo(() => {
      const idle: ComputedStraightLink[] = [];
      const elevated: ComputedStraightLink[] = [];
      for (const item of computedLinks) {
        if (item.isCollapsed) continue;
        if (item.isElevated) {
          elevated.push(item);
        } else {
          idle.push(item);
        }
      }
      return { idleLinks: idle, elevatedLinks: elevated };
    }, [computedLinks]);

    // Screen-space AABB collision suppression for distance pills
    const visibleDistancePills = useMemo<ComputedStraightLink[]>(() => {
      if (computedLinks.length === 0) return [];
      const stageCssW = safeBaseW * safeScale;
      const stageCssH = safeBaseH * safeScale;

      const occupiedBoxesCssPx: ScreenAabb[] = [];
      for (const gw of gateways) {
        const cx = gw.xNorm * stageCssW;
        const cy = gw.yNorm * stageCssH;
        occupiedBoxesCssPx.push({
          minX: cx - 26,
          maxX: cx + 26,
          minY: cy - 22,
          maxY: cy + 36,
        });
      }
      for (const node of nodes) {
        const cx = node.xNorm * stageCssW;
        const cy = node.yNorm * stageCssH;
        const halfW = lodTier === 1 ? 22 : 14;
        const padBottom = lodTier === 1 ? 26 : 14;
        occupiedBoxesCssPx.push({
          minX: cx - halfW,
          maxX: cx + halfW,
          minY: cy - 15,
          maxY: cy + padBottom,
        });
      }

      const candidates: DistanceLabelCandidate[] = [];
      for (const item of computedLinks) {
        if (item.isCollapsed) continue;
        // Never clutter map with uncalibrated "—" pills unless explicitly hovered/selected
        if (!item.hasCalibratedDistance && !item.isSelectedOrHovered) {
          continue;
        }
        candidates.push({
          linkKey: item.link.linkKey,
          label: item.link.distanceLabel,
          hasCalibratedDistance: item.hasCalibratedDistance,
          anchorCssX: item.pillXNorm * stageCssW,
          anchorCssY: item.pillYNorm * stageCssH,
          chordLengthCssPx: item.chordLengthCssPx,
          isSelectedOrHovered: item.isSelectedOrHovered,
          isActiveAnimation: item.isActivePacket,
        });
      }

      const selectedKeys = selectVisibleDistanceLinkKeys(candidates, {
        mode: distanceDisplayMode,
        lodTier,
        occupiedBoxesCssPx,
        pillHeightCssPx: 17,
        charWidthCssPx: 5.8,
        pillPadXCssPx: 6,
        collisionMarginCssPx: 4,
      });

      if (selectedKeys.size === 0) return [];
      return computedLinks.filter(
        (item) =>
          selectedKeys.has(item.link.linkKey) &&
          (item.hasCalibratedDistance || item.isSelectedOrHovered)
      );
    }, [
      computedLinks,
      gateways,
      nodes,
      safeBaseW,
      safeBaseH,
      safeScale,
      lodTier,
      distanceDisplayMode,
    ]);

    // Shared normalized pointer projection relative to stage bounding box
    const projectClientToNorm = useCallback(
      (clientX: number, clientY: number): { xNorm: number; yNorm: number } | null => {
        const el = stageRef.current;
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        return {
          xNorm: clampDragNorm((clientX - rect.left) / rect.width),
          yNorm: clampDragNorm((clientY - rect.top) / rect.height),
        };
      },
      []
    );

    // Node pointer handlers (<5px click vs >=5px drag)
    const handleNodePointerDown = useCallback(
      (node: VizNodeModel, ev: React.PointerEvent<HTMLButtonElement>) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();

        const target = ev.currentTarget;
        try {
          target.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore if synthetic test event lacks capture support
        }

        dragSessionRef.current = {
          kind: "node",
          key: node.nodeKey,
          revision: node.revision,
          pointerId: ev.pointerId,
          startClientX: ev.clientX,
          startClientY: ev.clientY,
          origXNorm: node.xNorm,
          origYNorm: node.yNorm,
          lastXNorm: node.xNorm,
          lastYNorm: node.yNorm,
          isDragging: false,
          canDrag: canDragNodes,
          targetEl: target,
        };
      },
      [canDragNodes]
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
        const dist = Math.hypot(
          ev.clientX - session.startClientX,
          ev.clientY - session.startClientY
        );
        if (!session.isDragging && dist < DRAG_THRESHOLD_CSS_PX) {
          return;
        }

        session.isDragging = true;
        const norm = projectClientToNorm(ev.clientX, ev.clientY);
        if (!norm) return;

        session.lastXNorm = norm.xNorm;
        session.lastYNorm = norm.yNorm;
        lastReanchorNodeRef.current = node.nodeKey;
        onNodeDrag?.(node.nodeKey, norm.xNorm, norm.yNorm);
        packetFlowRef?.current?.reanchorNode(node.nodeKey);
      },
      [onNodeDrag, packetFlowRef, projectClientToNorm]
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
        dragSessionRef.current = null;

        try {
          if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
            ev.currentTarget.releasePointerCapture(ev.pointerId);
          }
        } catch {
          // Ignore if already released
        }

        if (session.isDragging) {
          onNodeDragCommit?.(
            node.nodeKey,
            session.lastXNorm,
            session.lastYNorm,
            session.revision
          );
          packetFlowRef?.current?.reanchorNode(node.nodeKey);
        } else {
          const nextSelected =
            selection.selectedNodeKey === node.nodeKey ? null : node.nodeKey;
          onSelectNode?.(nextSelected);
        }
      },
      [
        onNodeDragCommit,
        onSelectNode,
        packetFlowRef,
        selection.selectedNodeKey,
      ]
    );

    // Gateway pointer handlers (<5px click vs >=5px drag)
    const handleGatewayPointerDown = useCallback(
      (gw: VizGatewayModel, ev: React.PointerEvent<HTMLButtonElement>) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();

        const target = ev.currentTarget;
        try {
          target.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore if synthetic event lacks capture support
        }

        dragSessionRef.current = {
          kind: "gateway",
          key: gw.gatewayId,
          revision: gw.revision,
          pointerId: ev.pointerId,
          startClientX: ev.clientX,
          startClientY: ev.clientY,
          origXNorm: gw.xNorm,
          origYNorm: gw.yNorm,
          lastXNorm: gw.xNorm,
          lastYNorm: gw.yNorm,
          isDragging: false,
          canDrag: canDragGateways,
          targetEl: target,
        };
      },
      [canDragGateways]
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
        const dist = Math.hypot(
          ev.clientX - session.startClientX,
          ev.clientY - session.startClientY
        );
        if (!session.isDragging && dist < DRAG_THRESHOLD_CSS_PX) {
          return;
        }

        session.isDragging = true;
        const norm = projectClientToNorm(ev.clientX, ev.clientY);
        if (!norm) return;

        session.lastXNorm = norm.xNorm;
        session.lastYNorm = norm.yNorm;
        lastReanchorGatewayRef.current = gw.gatewayId;
        onGatewayDrag?.(gw.gatewayId, norm.xNorm, norm.yNorm);
        packetFlowRef?.current?.reanchorGateway(gw.gatewayId);
      },
      [onGatewayDrag, packetFlowRef, projectClientToNorm]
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
        dragSessionRef.current = null;

        try {
          if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
            ev.currentTarget.releasePointerCapture(ev.pointerId);
          }
        } catch {
          // Ignore if already released
        }

        if (session.isDragging) {
          onGatewayDragCommit?.(
            gw.gatewayId,
            session.lastXNorm,
            session.lastYNorm,
            session.revision
          );
          packetFlowRef?.current?.reanchorGateway(gw.gatewayId);
        } else {
          const nextSelected =
            selection.selectedGatewayId === gw.gatewayId ? null : gw.gatewayId;
          onSelectGateway?.(nextSelected);
        }
      },
      [
        onGatewayDragCommit,
        onSelectGateway,
        packetFlowRef,
        selection.selectedGatewayId,
      ]
    );

    const idleOnlineWidthVb =
      (lodTier <= 2 ? 1.2 : lodProfile.idleLinkWidthCssPx) * vbPerCss;
    const idleOfflineWidthVb =
      (lodTier <= 2 ? 1.0 : Math.min(1.0, lodProfile.idleLinkWidthCssPx)) *
      vbPerCss;
    const elevatedWidthVb = 2.1 * vbPerCss;
    const elevatedCasingWidthVb = (2.1 + 2.0) * vbPerCss;
    const microDashAttr = `${(3 * vbPerCss).toFixed(2)} ${(4 * vbPerCss).toFixed(2)}`;
    const elevatedDashAttr = `${(4 * vbPerCss).toFixed(2)} ${(3 * vbPerCss).toFixed(2)}`;

    return (
      <div
        ref={stageRef}
        data-testid="viz-stage-concept-a"
        data-concept-id="concept-a"
        data-theme={theme}
        data-lod-tier={lodTier}
        className="relative w-full h-full select-none overflow-visible"
      >
        {/* L01: Base Floorplan Raster with Non-Destructive Backdrop Filter (or Blueprint Grid Fallback) */}
        <div
          data-testid="viz-concept-a-base-map"
          className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
          style={{ backgroundColor: tokens.canvasBg }}
        >
          {map.imageUrl ? (
            <>
              <img
                src={map.imageUrl}
                alt={map.name}
                draggable={false}
                className="w-full h-full block object-fill pointer-events-none"
                style={{ filter: backdropSpec.cssFilter }}
              />
              {backdropSpec.scrimOpacity > 0 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    backgroundColor: backdropSpec.scrimColor,
                    opacity: backdropSpec.scrimOpacity,
                  }}
                />
              )}
            </>
          ) : (
            <svg
              aria-hidden="true"
              className="pointer-events-none h-full w-full"
              viewBox={`0 0 ${safeImageW} ${safeImageH}`}
              preserveAspectRatio="none"
            >
              <defs>
                <pattern
                  id={blueprintPatternId}
                  width={Math.max(24, Math.round(safeImageW / 24))}
                  height={Math.max(24, Math.round(safeImageW / 24))}
                  patternUnits="userSpaceOnUse"
                >
                  <path
                    d={`M ${Math.max(24, Math.round(safeImageW / 24))} 0 L 0 0 0 ${Math.max(24, Math.round(safeImageW / 24))}`}
                    fill="none"
                    stroke={tokens.border}
                    strokeWidth={Math.max(1, 0.8 * vbPerCss)}
                    strokeOpacity={0.65}
                  />
                </pattern>
              </defs>
              <rect
                x={0}
                y={0}
                width={safeImageW}
                height={safeImageH}
                fill={tokens.canvasBg}
              />
              <rect
                x={0}
                y={0}
                width={safeImageW}
                height={safeImageH}
                fill={`url(#${blueprintPatternId})`}
              />
            </svg>
          )}
        </div>

        {/* L03: Planar Zones (0.08 fill opacity, 1px crisp dashed border, top-left corner label tags) */}
        {computedZones.length > 0 && (
          <div
            data-testid="viz-concept-a-zones"
            className="pointer-events-none absolute inset-0 z-20 overflow-visible"
          >
            <svg
              className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              viewBox={`0 0 ${safeImageW} ${safeImageH}`}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {computedZones.map(({ zone, pointsAttr }) => {
                const strokeColor = zone.color || tokens.interactive;
                return (
                  <polygon
                    key={zone.zone_id}
                    points={pointsAttr}
                    fill={strokeColor}
                    fillOpacity={0.08}
                    stroke={strokeColor}
                    strokeOpacity={0.58}
                    strokeWidth={1.0 * vbPerCss}
                    strokeDasharray={`${(5 * vbPerCss).toFixed(2)} ${(3 * vbPerCss).toFixed(2)}`}
                    strokeLinejoin="round"
                  />
                );
              })}
            </svg>
            {computedZones.map(({ zone, labelXNorm, labelYNorm }) => {
              const accentColor = zone.color || tokens.interactive;
              return (
                <div
                  key={`zone-tag-${zone.zone_id}`}
                  className="pointer-events-none absolute"
                  style={{
                    left: `${labelXNorm * 100}%`,
                    top: `${labelYNorm * 100}%`,
                    transformOrigin: "0 0",
                    transform: `translate(5px, 5px) scale(${counterScale})`,
                  }}
                >
                  <span
                    className="inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-[1px] font-sans text-[10px] font-semibold leading-tight tracking-wide uppercase whitespace-nowrap"
                    style={{
                      backgroundColor: tokens.pillBg,
                      borderColor: tokens.pillBorder,
                      color: tokens.textSecondary,
                      boxShadow: "none",
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block h-1.5 w-1.5 rounded-[1px]"
                      style={{ backgroundColor: accentColor }}
                    />
                    {zone.name}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* L04: Straight Trimmed Hairline Links + Focus Isolation + Under-Casing */}
        <svg
          data-testid="viz-concept-a-links"
          className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible"
          viewBox={`0 0 ${safeImageW} ${safeImageH}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {/* Pass 1: Resting / dimmed idle hairlines */}
          <g data-link-layer="idle">
            {idleLinks.map((item) => {
              const baseOpacity = item.isOfflineOrFault
                ? 0.24 * lodProfile.idleLinkOpacityMultiplier
                : 0.36 * lodProfile.idleLinkOpacityMultiplier;
              const strokeOpacity = hasFocusIsolation
                ? 0.15
                : Math.max(0.14, baseOpacity);
              const strokeColor =
                item.isHandshakeFail && !hasFocusIsolation
                  ? tokens.stateCritical
                  : tokens.linkIdleStroke;

              return (
                <path
                  key={item.link.linkKey}
                  d={item.pathD}
                  fill="none"
                  stroke={strokeColor}
                  strokeOpacity={strokeOpacity}
                  strokeWidth={
                    item.isOfflineOrFault
                      ? idleOfflineWidthVb
                      : idleOnlineWidthVb
                  }
                  strokeDasharray={
                    item.isOfflineOrFault ? microDashAttr : undefined
                  }
                  strokeLinecap="round"
                />
              );
            })}
          </g>

          {/* Pass 2: Elevated hovered / selected / active-packet links with +2 CSS px surface under-casing */}
          <g data-link-layer="elevated">
            {elevatedLinks.map((item) => {
              const activeStrokeColor = item.isSelectedOrHovered
                ? tokens.interactive
                : item.activeSeverity
                  ? resolvePacketSeverityTokens(item.activeSeverity, theme)
                      .strokeColor
                  : tokens.stateConnected;

              return (
                <g key={item.link.linkKey} data-elevated-link={item.link.linkKey}>
                  <path
                    d={item.pathD}
                    fill="none"
                    stroke={tokens.linkCasingStroke}
                    strokeOpacity={tokens.linkCasingOpacity}
                    strokeWidth={elevatedCasingWidthVb}
                    strokeLinecap="round"
                  />
                  <path
                    d={item.pathD}
                    fill="none"
                    stroke={activeStrokeColor}
                    strokeOpacity={0.94}
                    strokeWidth={elevatedWidthVb}
                    strokeDasharray={
                      item.isOfflineOrFault ? elevatedDashAttr : undefined
                    }
                    strokeLinecap="round"
                  />
                </g>
              );
            })}
          </g>
        </svg>

        {/* L06: Shared 24-Slot GSAP Packet Animation Layer (below distance pills & markers) */}
        <GsapPacketFlowLayer
          ref={packetFlowRef as React.Ref<VizPacketFlowHandle>}
          map={map}
          gateways={gateways}
          nodes={nodes}
          frame={frame}
          theme={theme}
          flowStyle="minimal-straight"
          animationsEnabled={animationsEnabled}
          reducedMotion={reducedMotion}
          onSlotComplete={onPacketSlotComplete}
          className="pointer-events-none absolute inset-0 z-[34] h-full w-full overflow-visible"
        />

        {/* L04b: Perpendicular-Offset Tabular Distance Pills (stacked above GsapPacketFlowLayer) */}
        {visibleDistancePills.length > 0 && (
          <div
            data-testid="viz-concept-a-distance-pills"
            className="pointer-events-none absolute inset-0 z-[40] overflow-visible"
          >
            {visibleDistancePills.map((item) => {
              const isHighPriority = item.isElevated;
              return (
                <div
                  key={`dist-${item.link.linkKey}`}
                  data-testid={`viz-dist-pill-${item.link.linkKey}`}
                  className="pointer-events-none absolute"
                  style={{
                    left: `${item.pillXNorm * 100}%`,
                    top: `${item.pillYNorm * 100}%`,
                    transform: `translate(-50%, -50%) scale(${counterScale})`,
                    zIndex: isHighPriority ? 20 : 10,
                  }}
                >
                  <span
                    className="inline-block rounded-[4px] border px-1.5 py-[2px] font-sans text-[10px] font-medium leading-none tabular-nums whitespace-nowrap"
                    style={{
                      backgroundColor: tokens.pillBg,
                      borderColor: isHighPriority
                        ? tokens.interactive
                        : tokens.pillBorder,
                      color: isHighPriority
                        ? tokens.textPrimary
                        : tokens.textSecondary,
                      boxShadow: "none",
                    }}
                  >
                    {item.link.distanceLabel}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* L05 + L07: Precision ISA-101 Node Markers & Rounded-Square Gateway Hubs */}
        <div
          data-testid="viz-concept-a-markers"
          className="pointer-events-none absolute inset-0 z-50 overflow-visible"
        >
          {/* Gateway Markers (32x32px rounded square, 6px radius, 42x42px hit-target) */}
          {gateways.map((gw) => {
            const gwTok = resolveGatewayStatusTokens(gw.mode, gw.online, theme);
            const isSelected = selection.selectedGatewayId === gw.gatewayId;
            const isHovered = selection.hoveredGatewayId === gw.gatewayId;
            const isUiActive = isSelected || isHovered;
            const isRxActive = activeGatewayIds.has(gw.gatewayId);
            const activeGwSeverity = activeSeverityMaps.byGateway.get(
              gw.gatewayId
            );
            const gwRxColor = activeGwSeverity
              ? resolvePacketSeverityTokens(activeGwSeverity, theme).strokeColor
              : tokens.interactive;

            const gwZIndex = isUiActive ? 45 : isRxActive ? 35 : 20;

            return (
              <div
                key={gw.gatewayId}
                className="pointer-events-none absolute"
                style={{
                  left: `${gw.xNorm * 100}%`,
                  top: `${gw.yNorm * 100}%`,
                  transform: `translate(-50%, -50%) scale(${counterScale})`,
                  zIndex: gwZIndex,
                }}
              >
                <button
                  type="button"
                  data-spatial-interactive="true"
                  data-testid={`viz-gw-${gw.gatewayId}`}
                  data-gateway-mode={gw.mode}
                  data-gateway-online={String(gw.online)}
                  aria-label={`Gateway ${gw.gatewayId} ${gw.name} (${gwTok.labelEn})`}
                  aria-pressed={isSelected}
                  onPointerDown={(ev) => handleGatewayPointerDown(gw, ev)}
                  onPointerMove={(ev) => handleGatewayPointerMove(gw, ev)}
                  onPointerUp={(ev) => handleGatewayPointerUp(gw, ev)}
                  onPointerCancel={cancelActiveDrag}
                  onPointerEnter={() => {
                    if (!dragSessionRef.current) {
                      onHoverGateway?.(gw.gatewayId);
                    }
                  }}
                  onPointerLeave={() => {
                    if (!dragSessionRef.current) {
                      onHoverGateway?.(null);
                    }
                  }}
                  onDoubleClick={(ev) => {
                    ev.stopPropagation();
                    onNavigateGatewayDetail?.(gw.gatewayId);
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                      ev.preventDefault();
                      ev.stopPropagation();
                      onSelectGateway?.(isSelected ? null : gw.gatewayId);
                    }
                  }}
                  className={`pointer-events-auto relative flex h-[42px] w-[42px] items-center justify-center rounded-lg bg-transparent p-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive ${
                    canDragGateways
                      ? "cursor-grab active:cursor-grabbing"
                      : "cursor-pointer"
                  }`}
                >
                  <svg
                    width={44}
                    height={44}
                    viewBox="0 0 44 44"
                    className="overflow-visible pointer-events-none"
                    aria-hidden="true"
                  >
                    {/* Channel 3: UI Selection / Hover +4px offset frame */}
                    {isUiActive && (
                      <rect
                        x={0.5}
                        y={0.5}
                        width={43}
                        height={43}
                        rx={10}
                        fill="none"
                        stroke={tokens.interactive}
                        strokeOpacity={isSelected ? 1 : 0.85}
                        strokeWidth={2}
                      />
                    )}

                    {/* Channel 2: Gateway RX Activity rim highlight */}
                    {isRxActive && (
                      <rect
                        x={3}
                        y={3}
                        width={38}
                        height={38}
                        rx={8.5}
                        fill="none"
                        stroke={gwRxColor}
                        strokeOpacity={0.9}
                        strokeWidth={1.5}
                      />
                    )}

                    {/* 2px Outer Contrast Halo */}
                    <rect
                      x={5}
                      y={5}
                      width={34}
                      height={34}
                      rx={7}
                      fill={tokens.markerHalo}
                      stroke={tokens.markerHalo}
                      strokeWidth={2}
                    />

                    {/* 32x32px Rounded-Square Gateway Frame (6px radius, 2px stroke) */}
                    <rect
                      x={6}
                      y={6}
                      width={32}
                      height={32}
                      rx={6}
                      fill={tokens.surfaceBg}
                      stroke={gwTok.frameColor}
                      strokeWidth={2}
                      strokeDasharray={gwTok.isDashedFrame ? "4 3" : undefined}
                    />

                    {/* Clean Geometric Concentrator / Tower SVG Glyph */}
                    <g
                      stroke={gwTok.frameColor}
                      strokeWidth={1.65}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                    >
                      {/* Center mast + triangular base */}
                      <line x1={22} y1={17.5} x2={22} y2={29} />
                      <path d="M 17.5 29 L 22 21.5 L 26.5 29" />
                      <line x1={16} y1={29} x2={28} y2={29} />
                      {/* Symmetric directional antenna prongs */}
                      <path d="M 18.2 19.6 A 5.2 5.2 0 0 1 18.2 13.8" />
                      <path d="M 25.8 13.8 A 5.2 5.2 0 0 1 25.8 19.6" />
                      <circle
                        cx={22}
                        cy={16.7}
                        r={1.6}
                        fill={gwTok.frameColor}
                        stroke="none"
                      />
                    </g>

                    {/* Corner Online / Operational Mode LED Dot */}
                    <circle
                      cx={32.5}
                      cy={11.5}
                      r={3.2}
                      fill={gwTok.online ? gwTok.pipColor : tokens.surfaceBg}
                      stroke={tokens.markerHalo}
                      strokeWidth={1.4}
                    />
                    {!gwTok.online && (
                      <circle
                        cx={32.5}
                        cy={11.5}
                        r={2.5}
                        fill="none"
                        stroke={gwTok.pipColor}
                        strokeWidth={1.4}
                      />
                    )}
                  </svg>
                </button>

                {/* Pinned 11px Monospace Gateway ID Plate */}
                <div
                  data-testid={`viz-gw-label-${gw.gatewayId}`}
                  className="pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap"
                  style={{ top: "calc(50% + 21px)" }}
                >
                  <span
                    className="inline-block rounded-[4px] border px-1.5 py-[1px] font-mono text-[11px] font-semibold leading-tight tabular-nums"
                    style={{
                      backgroundColor: tokens.pillBg,
                      borderColor: isUiActive
                        ? tokens.interactive
                        : tokens.pillBorder,
                      color: tokens.textPrimary,
                      boxShadow: "none",
                    }}
                  >
                    {gw.gatewayId}
                  </span>
                </div>
              </div>
            );
          })}

          {/* Node Markers (18/15/13px circular ISA-101 core inside 36x36px button) */}
          {nodes.map((node) => {
            const statusTok = resolveNodeStatusTokens(node.status, theme);
            const isSelected = selection.selectedNodeKey === node.nodeKey;
            const isHovered = selection.hoveredNodeKey === node.nodeKey;
            const isFocused = selection.focusedNodeKey === node.nodeKey;
            const isUiActive = isSelected || isHovered || isFocused;

            const isInFlight = activeNodeKeys.has(node.nodeKey);
            const isRfActive = isInFlight;

            const activeNodeSeverity = activeSeverityMaps.byNode.get(
              node.nodeKey
            );
            const rfRimColor = activeNodeSeverity
              ? resolvePacketSeverityTokens(activeNodeSeverity, theme)
                  .strokeColor
              : tokens.interactive;

            const hasRssi =
              typeof node.rssiDbm === "number" && Number.isFinite(node.rssiDbm);
            const hasSnr =
              typeof node.snrDb === "number" && Number.isFinite(node.snrDb);
            const hasRfTelemetry = hasRssi || hasSnr;

            const showCodeLabel =
              isUiActive ||
              (!isCompactPane &&
                (lodTier === 1 ||
                  (lodTier === 2 && isInFlight) ||
                  (lodTier >= 3 && denseActiveCodeKeys.has(node.nodeKey))));
            const showRfBadge =
              showRfOverlay &&
              hasRfTelemetry &&
              (isSelected ||
                isHovered ||
                (!isCompactPane &&
                  (lodTier === 1 || (lodTier === 2 && isInFlight))));

            const rssiTok = showRfBadge
              ? resolveRssiQualityTokens(node.rssiDbm, node.rfStale, theme)
              : null;

            const coreRadius = nodeCorePx / 2;
            const svgBox = 36;
            const cx = svgBox / 2;
            const cy = svgBox / 2;

            // Orthogonal ring radii: Core (R) -> Contrast Halo (R..R+2) -> RF Rim (R+3.25) -> Selection (+4px beyond halo = R+5.75)
            const haloRadius = coreRadius + 1;
            const rfRimRadius = coreRadius + 3.25;
            const selectionRadius = coreRadius + 5.75;
            const crossArm = nodeCorePx >= 18 ? 3.1 : 2.3;

            const isMutedOffline =
              node.status === "OFFLINE" ||
              node.status === "UNSYNCED" ||
              node.status === "UNKNOWN";

            const nodeZIndex = isUiActive ? 40 : isInFlight ? 30 : 10;

            return (
              <div
                key={node.nodeKey}
                className="pointer-events-none absolute"
                style={{
                  left: `${node.xNorm * 100}%`,
                  top: `${node.yNorm * 100}%`,
                  transform: `translate(-50%, -50%) scale(${counterScale})`,
                  zIndex: nodeZIndex,
                }}
              >
                {/* L07 Above Node (-15px): Tabular RF Telemetry Badge (never renders empty "—") */}
                {showRfBadge && rssiTok && (
                  <div
                    data-testid={`viz-node-rf-${node.nodeKey}`}
                    className="pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap"
                    style={{ bottom: "calc(50% + 15px)" }}
                  >
                    <span
                      className="inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-[1px] font-sans text-[10px] font-medium leading-tight tabular-nums"
                      style={{
                        backgroundColor: tokens.pillBg,
                        borderColor: rssiTok.color,
                        borderStyle: node.rfStale ? "dashed" : "solid",
                        color: tokens.textPrimary,
                        boxShadow: "none",
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: rssiTok.color }}
                      />
                      {formatRfTelemetryBadge(
                        node.rssiDbm,
                        node.snrDb,
                        node.rfStale
                      )}
                    </span>
                  </div>
                )}

                {/* L05 Interactive 36x36px Transparent Hit-Target */}
                <button
                  type="button"
                  data-spatial-interactive="true"
                  data-testid={`viz-node-${node.nodeKey}`}
                  data-node-status={node.status}
                  data-rf-active={String(isRfActive)}
                  aria-label={`${node.nodeCode} ${node.name} (${statusTok.labelEn})`}
                  aria-pressed={isSelected}
                  onPointerDown={(ev) => handleNodePointerDown(node, ev)}
                  onPointerMove={(ev) => handleNodePointerMove(node, ev)}
                  onPointerUp={(ev) => handleNodePointerUp(node, ev)}
                  onPointerCancel={cancelActiveDrag}
                  onPointerEnter={() => {
                    if (!dragSessionRef.current) {
                      onHoverNode?.(node.nodeKey);
                    }
                  }}
                  onPointerLeave={() => {
                    if (!dragSessionRef.current) {
                      onHoverNode?.(null);
                    }
                  }}
                  onDoubleClick={(ev) => {
                    ev.stopPropagation();
                    onNavigateNodeDetail?.(node.gatewayId, node.nodeId);
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                      ev.preventDefault();
                      ev.stopPropagation();
                      onSelectNode?.(isSelected ? null : node.nodeKey);
                    }
                  }}
                  className={`pointer-events-auto relative flex h-9 w-9 items-center justify-center rounded-full bg-transparent p-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive ${
                    canDragNodes
                      ? "cursor-grab active:cursor-grabbing"
                      : "cursor-pointer"
                  }`}
                >
                  <svg
                    width={svgBox}
                    height={svgBox}
                    viewBox={`0 0 ${svgBox} ${svgBox}`}
                    className="overflow-visible pointer-events-none"
                    aria-hidden="true"
                  >
                    {/* Channel 3: UI Selection / Hover / Focus (+4px offset 2px interactive ring) */}
                    {isUiActive && (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={selectionRadius}
                        fill="none"
                        stroke={tokens.interactive}
                        strokeOpacity={isSelected || isFocused ? 1 : 0.85}
                        strokeWidth={2}
                      />
                    )}

                    {/* Channel 2: Transient RF Activity outer energy rim (1.5px, never mutates core) */}
                    {isRfActive && (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={rfRimRadius}
                        fill="none"
                        stroke={rfRimColor}
                        strokeOpacity={isInFlight ? 0.94 : 0.72}
                        strokeWidth={1.5}
                      />
                    )}

                    {/* 2px Outer Surface Contrast Halo */}
                    <circle
                      cx={cx}
                      cy={cy}
                      r={haloRadius}
                      fill={tokens.markerHalo}
                      stroke={tokens.markerHalo}
                      strokeWidth={2}
                    />

                    {/* Channel 1: Persistent Connection Status (Strictly Immutable by Hover / RF) */}
                    {node.status === "ONLINE" && (
                      <g data-channel-status="ONLINE">
                        <circle
                          cx={cx}
                          cy={cy}
                          r={coreRadius}
                          fill={tokens.stateActive}
                        />
                        <circle
                          cx={cx}
                          cy={cy}
                          r={nodeCorePx >= 18 ? 2.2 : 1.75}
                          fill={tokens.markerHalo}
                        />
                      </g>
                    )}

                    {node.status === "WAITING" && (
                      <g data-channel-status="WAITING">
                        <circle
                          cx={cx}
                          cy={cy}
                          r={coreRadius - 1}
                          fill={tokens.surfaceBg}
                          stroke={tokens.stateWarning}
                          strokeWidth={2}
                        />
                        <circle
                          cx={cx}
                          cy={cy}
                          r={nodeCorePx >= 18 ? 2.6 : 2.0}
                          fill={tokens.stateWarning}
                        />
                      </g>
                    )}

                    {node.status === "HANDSHAKE_FAIL" && (
                      <g data-channel-status="HANDSHAKE_FAIL">
                        <circle
                          cx={cx}
                          cy={cy}
                          r={coreRadius}
                          fill={tokens.stateCritical}
                        />
                        <path
                          d={`M ${(cx - crossArm).toFixed(2)} ${(cy - crossArm).toFixed(2)} L ${(cx + crossArm).toFixed(2)} ${(cy + crossArm).toFixed(2)} M ${(cx + crossArm).toFixed(2)} ${(cy - crossArm).toFixed(2)} L ${(cx - crossArm).toFixed(2)} ${(cy + crossArm).toFixed(2)}`}
                          fill="none"
                          stroke={tokens.markerHalo}
                          strokeWidth={1.8}
                          strokeLinecap="round"
                        />
                      </g>
                    )}

                    {isMutedOffline && (
                      <g
                        data-channel-status={node.status}
                        opacity={0.78}
                      >
                        <circle
                          cx={cx}
                          cy={cy}
                          r={coreRadius - 0.875}
                          fill={tokens.surfaceBg}
                          stroke={tokens.stateOffline}
                          strokeWidth={1.75}
                          strokeDasharray={
                            node.status === "OFFLINE" ? undefined : "2.5 2"
                          }
                        />
                      </g>
                    )}
                  </svg>
                </button>

                {/* L07 Below Node (+13px): Compact 10.5px Monospace nodeCode Pill */}
                {showCodeLabel && (
                  <div
                    data-testid={`viz-node-label-${node.nodeKey}`}
                    className="pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap"
                    style={{ top: "calc(50% + 13px)" }}
                  >
                    <span
                      className="inline-block rounded-[4px] border px-1.5 py-[1px] font-mono text-[10.5px] font-semibold leading-tight tabular-nums"
                      style={{
                        backgroundColor: tokens.pillBg,
                        borderColor: isUiActive
                          ? tokens.interactive
                          : tokens.pillBorder,
                        color: tokens.textPrimary,
                        boxShadow: "none",
                      }}
                    >
                      {node.nodeCode}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }
);

export default ConceptAStage;
