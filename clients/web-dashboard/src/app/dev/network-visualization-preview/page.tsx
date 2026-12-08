"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { notFound } from "next/navigation";
import {
  Activity,
  Columns3,
  Copy,
  Layers,
  Map as MapIcon,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Radio,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Zap,
} from "lucide-react";
import type { AlertSeverity, NodeStatus } from "@/types/api";
import type { NormalizedPoint, ViewportFrame } from "@/types/spatial";
import { clampScale } from "@/lib/spatial/viewport";
import { SpatialViewport } from "@/components/spatial/SpatialViewport";
import {
  CONCEPT_A_META,
  CONCEPT_B_META,
  CONCEPT_C_META,
  ConceptAStage,
  ConceptBStage,
  ConceptCStage,
  VIZ_NODE_DENSITY_PRESETS,
  VizRealtimeSidebar,
  buildDeterministicTopology,
  buildVizLinks,
  createConcurrentPacketBatch,
  createDemoTickEvent,
  createEmptyVizSelectionState,
  createPacketBurstSequence,
  createSinglePacketEvent,
  getVizThemeTokens,
  useGsapPacketEngine,
  type VizConceptId,
  type VizConceptStageProps,
  type VizDistanceDisplayMode,
  type VizGatewayModel,
  type VizMapBackdropMode,
  type VizNodeDensityPreset,
  type VizNodeModel,
  type VizPacketEvent,
  type VizPacketFlowHandle,
  type VizSelectionState,
  type VizThemeMode,
} from "@/components/spatial/viz";

const INITIAL_FRAME: ViewportFrame = {
  containerWidth: 960,
  containerHeight: 580,
  baseWidth: 900,
  baseHeight: 540,
  offsetX: 30,
  offsetY: 20,
  scale: 1,
  panX: 0,
  panY: 0,
};

interface ConceptCatalogEntry {
  id: VizConceptId;
  shortLabel: string;
  name: string;
  subtitle: string;
  rationale: string;
  testId: string;
}

const CONCEPT_CATALOG: readonly ConceptCatalogEntry[] = [
  {
    id: "concept-a",
    shortLabel: "Concept A",
    name: CONCEPT_A_META.name,
    subtitle: CONCEPT_A_META.subtitle,
    rationale: CONCEPT_A_META.summary,
    testId: "preview-select-concept-a",
  },
  {
    id: "concept-b",
    shortLabel: "Concept B",
    name: CONCEPT_B_META.name,
    subtitle: CONCEPT_B_META.aesthetic,
    rationale: CONCEPT_B_META.summary,
    testId: "preview-select-concept-b",
  },
  {
    id: "concept-c",
    shortLabel: "Concept C",
    name: CONCEPT_C_META.name,
    subtitle: CONCEPT_C_META.tagline,
    rationale: CONCEPT_C_META.summary,
    testId: "preview-select-concept-c",
  },
];

const FREQUENCY_OPTIONS: ReadonlyArray<{ ms: number; label: string }> = [
  { ms: 2000, label: "2000ms · Slow" },
  { ms: 1000, label: "1000ms · Normal" },
  { ms: 450, label: "450ms · Fast" },
  { ms: 220, label: "220ms · High-Rate" },
];

const NODE_STATUS_OPTIONS: readonly NodeStatus[] = [
  "ONLINE",
  "WAITING",
  "HANDSHAKE_FAIL",
  "OFFLINE",
];

interface ViewportFocusOverride {
  scale: number;
  panX: number;
  panY: number;
  version: number;
}

interface StageRenderMeterProps {
  conceptId: VizConceptId;
  stageProps: VizConceptStageProps;
  onRenderTick: () => void;
}

const ConceptStageSlot = React.memo(function ConceptStageSlot({
  conceptId,
  stageProps,
  onRenderTick,
}: StageRenderMeterProps) {
  onRenderTick();
  if (conceptId === "concept-a") {
    return <ConceptAStage {...stageProps} />;
  }
  if (conceptId === "concept-b") {
    return <ConceptBStage {...stageProps} />;
  }
  return <ConceptCStage {...stageProps} />;
});

/**
 * Isolated Phase 4 Interactive Network Visualization Preview Workbench.
 *
 * - Strictly 100% in-memory simulated fixtures (`0` API writes, `0` WSS sockets).
 * - Hot-swaps Concept A (`Minimal Signal Flow`), Concept B (`Curved Data Stream`),
 *   and Concept C (`RF Radar Network`) in either Single Full-Stage View or
 *   3-Up Synchronized Side-by-Side Comparison Grid over the shared Option B Hybrid
 *   `PacketOrchestrator` + 24-slot `GsapPacketFlowLayer` core.
 * - Zero edits to production `/network-map`.
 */
const IS_DEV_PREVIEW_ENABLED =
  process.env.NODE_ENV === "development" ||
  process.env.NEXT_PUBLIC_ENABLE_VIZ_PREVIEW === "true";

export default function NetworkVisualizationPreviewPage() {
  if (!IS_DEV_PREVIEW_ENABLED) {
    notFound();
  }
  return <NetworkVisualizationPreviewWorkbench />;
}

function NetworkVisualizationPreviewWorkbench() {
  // Concept & Layout controls (default to owner-selected Concept C: RF Radar Network)
  const [activeConcept, setActiveConcept] = useState<VizConceptId>("concept-c");
  const [compareMode, setCompareMode] = useState<boolean>(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);

  // Topology, Visual & Accessibility controls
  const [density, setDensity] = useState<VizNodeDensityPreset>(25);
  const [mapVariant, setMapVariant] = useState<"light-map" | "dark-map">(
    "light-map"
  );
  const [uiTheme, setUiTheme] = useState<VizThemeMode>("light");
  const [mapBackdropMode, setMapBackdropMode] =
    useState<VizMapBackdropMode>("original");
  const [distanceDisplayMode, setDistanceDisplayMode] =
    useState<VizDistanceDisplayMode>("smart");
  const [showRfOverlay, setShowRfOverlay] = useState<boolean>(true);
  const [showZoneOverlay, setShowZoneOverlay] = useState<boolean>(true);
  const [animationsEnabled, setAnimationsEnabled] = useState<boolean>(true);
  const [reducedMotionOverride, setReducedMotionOverride] = useState<
    boolean | null
  >(null);

  // Simulation controls
  const [autoDemo, setAutoDemo] = useState<boolean>(false);
  const [frequencyMs, setFrequencyMs] = useState<number>(1000);

  // Mutable in-memory overrides (100% isolated from production DB/API)
  const [nodePositionOverrides, setNodePositionOverrides] = useState<
    Record<string, NormalizedPoint>
  >({});
  const [gatewayPositionOverrides, setGatewayPositionOverrides] = useState<
    Record<string, NormalizedPoint>
  >({});
  const [nodeStatusOverrides, setNodeStatusOverrides] = useState<
    Record<string, NodeStatus>
  >({});
  const [selection, setSelection] = useState<VizSelectionState>(() =>
    createEmptyVizSelectionState()
  );
  const [lastNavNotice, setLastNavNotice] = useState<string | null>(null);

  // Viewport frames & focus override per concept slot
  const [frames, setFrames] = useState<Record<VizConceptId, ViewportFrame>>({
    "concept-a": INITIAL_FRAME,
    "concept-b": INITIAL_FRAME,
    "concept-c": INITIAL_FRAME,
  });
  const framesRef = useRef<Record<VizConceptId, ViewportFrame>>(frames);
  framesRef.current = frames;

  const [focusOverrides, setFocusOverrides] = useState<
    Record<VizConceptId, ViewportFocusOverride | null>
  >({
    "concept-a": null,
    "concept-b": null,
    "concept-c": null,
  });
  const focusVersionRef = useRef<number>(0);

  // Synchronized multi-stage GSAP flow handle refs
  const flowRefA = useRef<VizPacketFlowHandle | null>(null);
  const flowRefB = useRef<VizPacketFlowHandle | null>(null);
  const flowRefC = useRef<VizPacketFlowHandle | null>(null);

  // Imperative HUD counters (0 React re-renders during flight)
  const stageRenderCountRef = useRef<number>(0);
  const stageRenderDomRef = useRef<HTMLSpanElement | null>(null);
  const activeTweensDomRef = useRef<HTMLSpanElement | null>(null);

  const packetSeqRef = useRef<number>(1);
  const singleCycleRef = useRef<number>(0);
  const demoTickRef = useRef<number>(0);
  const lastPacketEventRef = useRef<VizPacketEvent | null>(null);

  const tokens = useMemo(() => getVizThemeTokens(uiTheme), [uiTheme]);

  // Deterministic base topology
  const baseTopology = useMemo(
    () => buildDeterministicTopology(density, mapVariant),
    [density, mapVariant]
  );

  // Apply live in-memory drags & status overrides
  const gateways = useMemo<VizGatewayModel[]>(() => {
    if (Object.keys(gatewayPositionOverrides).length === 0) {
      return baseTopology.gateways;
    }
    return baseTopology.gateways.map((gw) => {
      const ov = gatewayPositionOverrides[gw.gatewayId];
      if (!ov) return gw;
      return { ...gw, xNorm: ov.x_norm, yNorm: ov.y_norm };
    });
  }, [baseTopology.gateways, gatewayPositionOverrides]);

  const nodes = useMemo<VizNodeModel[]>(() => {
    const hasPos = Object.keys(nodePositionOverrides).length > 0;
    const hasStatus = Object.keys(nodeStatusOverrides).length > 0;
    if (!hasPos && !hasStatus) return baseTopology.nodes;
    return baseTopology.nodes.map((node) => {
      const posOv = nodePositionOverrides[node.nodeKey];
      const statusOv = nodeStatusOverrides[node.nodeKey];
      if (!posOv && !statusOv) return node;
      return {
        ...node,
        ...(posOv ? { xNorm: posOv.x_norm, yNorm: posOv.y_norm } : {}),
        ...(statusOv ? { status: statusOv } : {}),
      };
    });
  }, [baseTopology.nodes, nodePositionOverrides, nodeStatusOverrides]);

  const links = useMemo(
    () => buildVizLinks(baseTopology.map, gateways, nodes),
    [baseTopology.map, gateways, nodes]
  );

  const scopeKey = `${baseTopology.map.mapId}:${density}:${compareMode ? "compare" : activeConcept}`;
  const {
    packetFlowRef,
    telemetryStats,
    activeSlots,
    activeLinkKeys,
    activeNodeKeys,
    activeGatewayIds,
    reducedMotion,
    ingestPacket,
    ingestBatch,
    handleSlotComplete,
    reanchorNode,
    reanchorGateway,
    clearAll,
  } = useGsapPacketEngine({
    animationsEnabled,
    reducedMotionOverride,
    scopeKey,
  });

  // Wire broadcast VizPacketFlowHandle into useGsapPacketEngine's packetFlowRef
  // so 3-Up Compare Mode animates Concept A, B, and C in strict lockstep.
  const broadcastFlowHandle = useMemo<VizPacketFlowHandle>(() => {
    const getMountedRefs = (): VizPacketFlowHandle[] => {
      const list: VizPacketFlowHandle[] = [];
      if (flowRefA.current) list.push(flowRefA.current);
      if (flowRefB.current) list.push(flowRefB.current);
      if (flowRefC.current) list.push(flowRefC.current);
      return list;
    };

    return {
      spawnSlot: (slot, opts) => {
        for (const handle of getMountedRefs()) {
          handle.spawnSlot(slot, opts);
        }
      },
      releaseSlot: (animationId) => {
        for (const handle of getMountedRefs()) {
          handle.releaseSlot(animationId);
        }
      },
      upgradeSlotSeverity: (animationId, severity) => {
        for (const handle of getMountedRefs()) {
          handle.upgradeSlotSeverity(animationId, severity);
        }
      },
      reanchorNode: (nodeKey) => {
        for (const handle of getMountedRefs()) {
          handle.reanchorNode(nodeKey);
        }
      },
      reanchorGateway: (gatewayId) => {
        for (const handle of getMountedRefs()) {
          handle.reanchorGateway(gatewayId);
        }
      },
      syncVisibilityResume: (expiredIds, survivingSlots, nowMs) => {
        for (const handle of getMountedRefs()) {
          handle.syncVisibilityResume(expiredIds, survivingSlots, nowMs);
        }
      },
      clearAll: () => {
        for (const handle of getMountedRefs()) {
          handle.clearAll();
        }
      },
      getActiveSlotCount: () => {
        let maxCount = 0;
        for (const handle of getMountedRefs()) {
          maxCount = Math.max(maxCount, handle.getActiveSlotCount());
        }
        return maxCount;
      },
      getActiveTweenCount: () => {
        const mounted = getMountedRefs();
        return mounted.length > 0 ? mounted[0].getActiveTweenCount() : 0;
      },
      getActiveParticleCoords: (nodeKey) => {
        for (const handle of getMountedRefs()) {
          const coords = handle.getActiveParticleCoords(nodeKey);
          if (coords) return coords;
        }
        return null;
      },
    };
  }, []);

  useEffect(() => {
    packetFlowRef.current = broadcastFlowHandle;
    return () => {
      if (packetFlowRef.current === broadcastFlowHandle) {
        packetFlowRef.current = null;
      }
    };
  }, [packetFlowRef, broadcastFlowHandle]);

  // Keep HUD's Active GSAP Tweens DOM text synchronized without React re-renders
  const updateHudTweensDom = useCallback(() => {
    if (activeTweensDomRef.current) {
      activeTweensDomRef.current.textContent = String(
        broadcastFlowHandle.getActiveTweenCount()
      );
    }
    if (stageRenderDomRef.current) {
      stageRenderDomRef.current.textContent = String(
        stageRenderCountRef.current
      );
    }
  }, [broadcastFlowHandle]);

  useEffect(() => {
    updateHudTweensDom();
    if (activeSlots.length === 0) return;
    const id = window.setInterval(updateHudTweensDom, 220);
    return () => window.clearInterval(id);
  }, [activeSlots.length, updateHudTweensDom]);

  const handleStageRenderTick = useCallback(() => {
    stageRenderCountRef.current += 1;
    if (stageRenderDomRef.current) {
      stageRenderDomRef.current.textContent = String(
        stageRenderCountRef.current
      );
    }
  }, []);

  // Re-anchor in-flight GSAP trajectories cleanly after React commits dragged coords
  const pendingReanchorNodeRef = useRef<string | null>(null);
  const pendingReanchorGatewayRef = useRef<string | null>(null);

  useEffect(() => {
    if (pendingReanchorNodeRef.current) {
      reanchorNode(pendingReanchorNodeRef.current);
      pendingReanchorNodeRef.current = null;
    }
  }, [nodePositionOverrides, reanchorNode]);

  useEffect(() => {
    if (pendingReanchorGatewayRef.current) {
      reanchorGateway(pendingReanchorGatewayRef.current);
      pendingReanchorGatewayRef.current = null;
    }
  }, [gatewayPositionOverrides, reanchorGateway]);

  // Selection, Hover, Focus & Drag handlers
  const handleSelectNode = useCallback((nodeKey: string | null) => {
    setSelection((prev) => ({
      ...prev,
      selectedNodeKey: nodeKey,
      selectedGatewayId: nodeKey ? null : prev.selectedGatewayId,
      focusedNodeKey: nodeKey ?? prev.focusedNodeKey,
    }));
  }, []);

  const handleSelectGateway = useCallback((gatewayId: string | null) => {
    setSelection((prev) => ({
      ...prev,
      selectedGatewayId: gatewayId,
      selectedNodeKey: gatewayId ? null : prev.selectedNodeKey,
    }));
  }, []);

  const handleHoverNode = useCallback((nodeKey: string | null) => {
    setSelection((prev) =>
      prev.hoveredNodeKey === nodeKey ? prev : { ...prev, hoveredNodeKey: nodeKey }
    );
  }, []);

  const handleHoverGateway = useCallback((gatewayId: string | null) => {
    setSelection((prev) =>
      prev.hoveredGatewayId === gatewayId
        ? prev
        : { ...prev, hoveredGatewayId: gatewayId }
    );
  }, []);

  const handleFocusNode = useCallback(
    (nodeKey: string | null) => {
      if (!nodeKey) {
        setSelection((prev) => ({ ...prev, focusedNodeKey: null }));
        return;
      }
      const target = nodes.find((n) => n.nodeKey === nodeKey);
      if (!target) return;

      setSelection((prev) => ({
        ...prev,
        selectedNodeKey: nodeKey,
        selectedGatewayId: null,
        focusedNodeKey: nodeKey,
      }));

      focusVersionRef.current += 1;
      const version = focusVersionRef.current;
      const currentFrames = framesRef.current;

      const buildOverride = (f: ViewportFrame): ViewportFocusOverride => {
        const targetScale = clampScale(Math.max(f.scale, 1.85));
        const panX =
          f.containerWidth / 2 - f.offsetX - targetScale * (target.xNorm * f.baseWidth);
        const panY =
          f.containerHeight / 2 - f.offsetY - targetScale * (target.yNorm * f.baseHeight);
        return { scale: targetScale, panX, panY, version };
      };

      setFocusOverrides({
        "concept-a": buildOverride(currentFrames["concept-a"]),
        "concept-b": buildOverride(currentFrames["concept-b"]),
        "concept-c": buildOverride(currentFrames["concept-c"]),
      });
    },
    [nodes]
  );

  const handleNodeDrag = useCallback(
    (nodeKey: string, xNorm: number, yNorm: number) => {
      pendingReanchorNodeRef.current = nodeKey;
      setNodePositionOverrides((prev) => ({
        ...prev,
        [nodeKey]: { x_norm: xNorm, y_norm: yNorm },
      }));
      reanchorNode(nodeKey);
    },
    [reanchorNode]
  );

  const handleNodeDragCommit = useCallback(
    (nodeKey: string, xNorm: number, yNorm: number) => {
      pendingReanchorNodeRef.current = nodeKey;
      setNodePositionOverrides((prev) => ({
        ...prev,
        [nodeKey]: { x_norm: xNorm, y_norm: yNorm },
      }));
      reanchorNode(nodeKey);
    },
    [reanchorNode]
  );

  const handleGatewayDrag = useCallback(
    (gatewayId: string, xNorm: number, yNorm: number) => {
      pendingReanchorGatewayRef.current = gatewayId;
      setGatewayPositionOverrides((prev) => ({
        ...prev,
        [gatewayId]: { x_norm: xNorm, y_norm: yNorm },
      }));
      reanchorGateway(gatewayId);
    },
    [reanchorGateway]
  );

  const handleGatewayDragCommit = useCallback(
    (gatewayId: string, xNorm: number, yNorm: number) => {
      pendingReanchorGatewayRef.current = gatewayId;
      setGatewayPositionOverrides((prev) => ({
        ...prev,
        [gatewayId]: { x_norm: xNorm, y_norm: yNorm },
      }));
      reanchorGateway(gatewayId);
    },
    [reanchorGateway]
  );

  const handleChangeNodeStatus = useCallback(
    (nodeKey: string, nextStatus: NodeStatus) => {
      setNodeStatusOverrides((prev) => ({ ...prev, [nodeKey]: nextStatus }));
    },
    []
  );

  const handleNavigateNodeDetail = useCallback(
    (gatewayId: string, nodeId: number) => {
      setLastNavNotice(
        `Preview route intercepted: /nodes/${nodeId}?gateway_id=${gatewayId} (0 production navigation)`
      );
    },
    []
  );

  const handleNavigateGatewayDetail = useCallback((gatewayId: string) => {
    setLastNavNotice(
      `Preview route intercepted: /gateways/${gatewayId} (0 production navigation)`
    );
  }, []);

  // Compute CSS link length lookup for accurate travel duration scaling
  const linkLengthCssByNodeKey = useMemo(() => {
    const activeFrame = frames[activeConcept] ?? INITIAL_FRAME;
    const out: Record<string, number> = {};
    for (const link of links) {
      const dxPx = (link.toXNorm - link.fromXNorm) * activeFrame.baseWidth * activeFrame.scale;
      const dyPx = (link.toYNorm - link.fromYNorm) * activeFrame.baseHeight * activeFrame.scale;
      out[link.nodeKey] = Math.hypot(dxPx, dyPx);
    }
    return out;
  }, [links, frames, activeConcept]);

  // Packet Trigger Actions
  const handleTriggerSingle = useCallback(() => {
    if (nodes.length === 0) return;
    const selectedNode = selection.selectedNodeKey
      ? nodes.find((n) => n.nodeKey === selection.selectedNodeKey)
      : undefined;

    let targetNode: VizNodeModel;
    if (selectedNode && selectedNode.status !== "OFFLINE") {
      targetNode = selectedNode;
    } else {
      const activePool = nodes.filter((n) => n.status !== "OFFLINE");
      const pool = activePool.length > 0 ? activePool : nodes;
      targetNode = pool[singleCycleRef.current % pool.length];
      singleCycleRef.current += 1;
    }

    const severities: readonly AlertSeverity[] = [
      "P1_HIGH",
      "P0_EMERGENCY",
      "P2_MEDIUM",
      "P3_NORMAL",
    ];
    packetSeqRef.current += 1;
    const severity = severities[packetSeqRef.current % severities.length];
    const evt = createSinglePacketEvent(
      targetNode,
      packetSeqRef.current,
      severity,
      "uplink"
    );
    lastPacketEventRef.current = evt;
    ingestPacket(evt, linkLengthCssByNodeKey[evt.gatewayId + ":" + evt.nodeId]);
    updateHudTweensDom();
  }, [
    nodes,
    selection.selectedNodeKey,
    ingestPacket,
    linkLengthCssByNodeKey,
    updateHudTweensDom,
  ]);

  const handleTriggerMulti = useCallback(() => {
    if (nodes.length === 0) return;
    const baseSeq = packetSeqRef.current;
    packetSeqRef.current += 16;
    const batch = createConcurrentPacketBatch(nodes, 6, baseSeq);
    if (batch.length > 0) {
      lastPacketEventRef.current = batch[batch.length - 1];
    }
    ingestBatch(batch, linkLengthCssByNodeKey);
    updateHudTweensDom();
  }, [nodes, ingestBatch, linkLengthCssByNodeKey, updateHudTweensDom]);

  const handleTriggerBurst = useCallback(() => {
    if (nodes.length === 0) return;
    const baseSeq = packetSeqRef.current;
    packetSeqRef.current += 64;
    const burst = createPacketBurstSequence(nodes, 30, baseSeq);
    if (burst.length > 0) {
      lastPacketEventRef.current = burst[burst.length - 1];
    }
    ingestBatch(burst, linkLengthCssByNodeKey);
    updateHudTweensDom();
  }, [nodes, ingestBatch, linkLengthCssByNodeKey, updateHudTweensDom]);

  const handleTriggerDuplicate = useCallback(() => {
    if (nodes.length === 0) return;
    let duplicateCandidate = lastPacketEventRef.current;
    if (!duplicateCandidate) {
      packetSeqRef.current += 1;
      duplicateCandidate = createSinglePacketEvent(
        nodes[0],
        packetSeqRef.current,
        "P1_HIGH",
        "uplink"
      );
      lastPacketEventRef.current = duplicateCandidate;
      ingestPacket(
        duplicateCandidate,
        linkLengthCssByNodeKey[
          `${duplicateCandidate.gatewayId}:${duplicateCandidate.nodeId}`
        ]
      );
    }
    ingestPacket(
      duplicateCandidate,
      linkLengthCssByNodeKey[
        `${duplicateCandidate.gatewayId}:${duplicateCandidate.nodeId}`
      ]
    );
    updateHudTweensDom();
  }, [nodes, ingestPacket, linkLengthCssByNodeKey, updateHudTweensDom]);

  const handleResetDemo = useCallback(() => {
    setAutoDemo(false);
    setNodePositionOverrides({});
    setGatewayPositionOverrides({});
    setNodeStatusOverrides({});
    setSelection(createEmptyVizSelectionState());
    setLastNavNotice(null);
    lastPacketEventRef.current = null;
    clearAll({ resetTelemetry: true, clearSeenKeys: true });
    focusVersionRef.current += 1;
    const resetOverride: ViewportFocusOverride = {
      scale: 1,
      panX: 0,
      panY: 0,
      version: focusVersionRef.current,
    };
    setFocusOverrides({
      "concept-a": resetOverride,
      "concept-b": resetOverride,
      "concept-c": resetOverride,
    });
    updateHudTweensDom();
  }, [clearAll, updateHudTweensDom]);

  // Auto Demo interval honoring `frequencyMs`
  useEffect(() => {
    if (!autoDemo) return;
    const id = window.setInterval(() => {
      demoTickRef.current += 1;
      const evt = createDemoTickEvent(nodes, demoTickRef.current);
      if (evt) {
        lastPacketEventRef.current = evt;
        ingestPacket(
          evt,
          linkLengthCssByNodeKey[`${evt.gatewayId}:${evt.nodeId}`]
        );
      }
    }, frequencyMs);
    return () => window.clearInterval(id);
  }, [autoDemo, frequencyMs, nodes, ingestPacket, linkLengthCssByNodeKey]);

  const activeCatalog = useMemo(
    () =>
      CONCEPT_CATALOG.find((c) => c.id === activeConcept) ?? CONCEPT_CATALOG[0],
    [activeConcept]
  );

  // Target node for toolbar Node Status Switcher (selected node or first node)
  const statusTargetNode = useMemo(() => {
    if (selection.selectedNodeKey) {
      const found = nodes.find((n) => n.nodeKey === selection.selectedNodeKey);
      if (found) return found;
    }
    return nodes[0] ?? null;
  }, [nodes, selection.selectedNodeKey]);

  const handleFrameChangeFor = useCallback(
    (conceptId: VizConceptId) => (nextFrame: ViewportFrame) => {
      setFrames((prev) => {
        const cur = prev[conceptId];
        if (
          cur &&
          cur.containerWidth === nextFrame.containerWidth &&
          cur.containerHeight === nextFrame.containerHeight &&
          cur.baseWidth === nextFrame.baseWidth &&
          cur.baseHeight === nextFrame.baseHeight &&
          cur.offsetX === nextFrame.offsetX &&
          cur.offsetY === nextFrame.offsetY &&
          cur.scale === nextFrame.scale &&
          cur.panX === nextFrame.panX &&
          cur.panY === nextFrame.panY
        ) {
          return prev;
        }
        return { ...prev, [conceptId]: nextFrame };
      });
    },
    []
  );

  const onFrameChangeA = useMemo(
    () => handleFrameChangeFor("concept-a"),
    [handleFrameChangeFor]
  );
  const onFrameChangeB = useMemo(
    () => handleFrameChangeFor("concept-b"),
    [handleFrameChangeFor]
  );
  const onFrameChangeC = useMemo(
    () => handleFrameChangeFor("concept-c"),
    [handleFrameChangeFor]
  );

  const buildStageProps = useCallback(
    (
      conceptId: VizConceptId,
      flowRef: React.RefObject<VizPacketFlowHandle | null>
    ): VizConceptStageProps => ({
      conceptId,
      map: baseTopology.map,
      zones: baseTopology.zones,
      gateways,
      nodes,
      links,
      telemetryStats,
      activeSlots,
      activeLinkKeys,
      activeNodeKeys,
      activeGatewayIds,
      packetFlowRef: flowRef,
      onPacketSlotComplete:
        !compareMode || conceptId === "concept-a"
          ? handleSlotComplete
          : undefined,
      selection,
      frame: frames[conceptId] ?? INITIAL_FRAME,
      theme: uiTheme,
      mapBackdropMode,
      distanceDisplayMode,
      showRfOverlay,
      showZoneOverlay,
      animationsEnabled,
      reducedMotion,
      toolMode: "VIEW_NAVIGATE",
      canDragNodes: true,
      canDragGateways: true,
      onSelectNode: handleSelectNode,
      onSelectGateway: handleSelectGateway,
      onHoverNode: handleHoverNode,
      onHoverGateway: handleHoverGateway,
      onFocusNode: handleFocusNode,
      onNavigateNodeDetail: handleNavigateNodeDetail,
      onNavigateGatewayDetail: handleNavigateGatewayDetail,
      onNodeDrag: handleNodeDrag,
      onNodeDragCommit: handleNodeDragCommit,
      onGatewayDrag: handleGatewayDrag,
      onGatewayDragCommit: handleGatewayDragCommit,
    }),
    [
      baseTopology.map,
      baseTopology.zones,
      gateways,
      nodes,
      links,
      telemetryStats,
      activeSlots,
      activeLinkKeys,
      activeNodeKeys,
      activeGatewayIds,
      compareMode,
      handleSlotComplete,
      selection,
      frames,
      uiTheme,
      mapBackdropMode,
      distanceDisplayMode,
      showRfOverlay,
      showZoneOverlay,
      animationsEnabled,
      reducedMotion,
      handleSelectNode,
      handleSelectGateway,
      handleHoverNode,
      handleHoverGateway,
      handleFocusNode,
      handleNavigateNodeDetail,
      handleNavigateGatewayDetail,
      handleNodeDrag,
      handleNodeDragCommit,
      handleGatewayDrag,
      handleGatewayDragCommit,
    ]
  );

  const stagePropsA = useMemo(
    () => buildStageProps("concept-a", flowRefA),
    [buildStageProps]
  );
  const stagePropsB = useMemo(
    () => buildStageProps("concept-b", flowRefB),
    [buildStageProps]
  );
  const stagePropsC = useMemo(
    () => buildStageProps("concept-c", flowRefC),
    [buildStageProps]
  );

  const renderViewportForConcept = (
    entry: ConceptCatalogEntry,
    isCompareCell: boolean
  ) => {
    const stageProps =
      entry.id === "concept-a"
        ? stagePropsA
        : entry.id === "concept-b"
          ? stagePropsB
          : stagePropsC;
    const onFrameChange =
      entry.id === "concept-a"
        ? onFrameChangeA
        : entry.id === "concept-b"
          ? onFrameChangeB
          : onFrameChangeC;

    return (
      <div
        key={entry.id}
        data-testid={`preview-viewport-cell-${entry.id}`}
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border"
        style={{
          backgroundColor: tokens.surfaceBg,
          borderColor:
            !isCompareCell || activeConcept === entry.id
              ? tokens.border
              : tokens.border,
        }}
      >
        {isCompareCell && (
          <div
            className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
            style={{
              backgroundColor: tokens.chromeBg,
              borderColor: tokens.border,
            }}
          >
            <div className="min-w-0">
              <span
                className="font-semibold"
                style={{ color: tokens.textPrimary }}
              >
                {entry.shortLabel} · {entry.name}
              </span>
              <span
                className="ml-2 hidden text-[11px] xl:inline"
                style={{ color: tokens.textSecondary }}
              >
                {entry.subtitle}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveConcept(entry.id);
                setCompareMode(false);
              }}
              className="shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium cursor-pointer"
              style={{
                borderColor: tokens.border,
                color: tokens.interactive,
              }}
            >
              Expand
            </button>
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          <SpatialViewport
            imageWidthPx={baseTopology.map.imageWidthPx}
            imageHeightPx={baseTopology.map.imageHeightPx}
            toolMode="VIEW_NAVIGATE"
            frameOverride={focusOverrides[entry.id]}
            onFrameChange={onFrameChange}
            heightClassName="h-full"
            layer01={
              <ConceptStageSlot
                conceptId={entry.id}
                stageProps={stageProps}
                onRenderTick={handleStageRenderTick}
              />
            }
          />
        </div>
      </div>
    );
  };

  return (
    <div
      className={`${uiTheme === "dark" ? "dark " : ""}flex h-screen w-screen flex-col overflow-hidden`}
      style={{ backgroundColor: tokens.canvasBg, color: tokens.textPrimary }}
      data-testid="viz-preview-workbench"
      data-theme={uiTheme}
    >
      {/* Top Row: Concept Switcher, 3-Up Compare Mode, Theme & Sidebar Toggle */}
      <header
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs"
        style={{
          backgroundColor: tokens.chromeBg,
          borderColor: tokens.border,
        }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center gap-1.5 font-semibold tracking-tight">
            <Activity
              className="h-4 w-4"
              style={{ color: tokens.interactive }}
            />
            <span>LoRa Network Visualization Workbench</span>
          </div>

          {/* Concept Tabs */}
          <div
            className="inline-flex rounded-md border p-0.5"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.canvasBg,
            }}
            role="tablist"
            aria-label="Visualization Concepts"
          >
            {CONCEPT_CATALOG.map((c) => {
              const isSelected = !compareMode && activeConcept === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={c.testId}
                  onClick={() => {
                    setActiveConcept(c.id);
                    setCompareMode(false);
                  }}
                  className="rounded px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: isSelected
                      ? tokens.selectionTint
                      : "transparent",
                    color: isSelected
                      ? tokens.interactive
                      : tokens.textSecondary,
                  }}
                >
                  {c.shortLabel}: {c.name}
                </button>
              );
            })}
          </div>

          {/* 3-Up Synchronized Side-by-Side Compare Toggle */}
          <button
            type="button"
            data-testid="preview-toggle-compare"
            aria-pressed={compareMode}
            onClick={() => {
              setCompareMode((prev) => {
                const next = !prev;
                if (next) setSidebarOpen(false);
                else setSidebarOpen(true);
                return next;
              });
            }}
            className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: compareMode ? tokens.interactive : tokens.border,
              backgroundColor: compareMode
                ? tokens.selectionTint
                : tokens.surfaceBg,
              color: compareMode ? tokens.interactive : tokens.textPrimary,
            }}
          >
            <Columns3 className="h-3.5 w-3.5" />
            {compareMode ? "3-Up Compare: ON" : "Compare 3-Up"}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Map Image Variant: Light CAD vs Dark Operations */}
          <button
            type="button"
            data-testid="preview-toggle-map-variant"
            onClick={() =>
              setMapVariant((prev) =>
                prev === "light-map" ? "dark-map" : "light-map"
              )
            }
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
          >
            <MapIcon className="h-3.5 w-3.5" />
            {mapVariant === "light-map"
              ? "Map: Light CAD"
              : "Map: Dark Schematic"}
          </button>

          {/* UI Theme: Light vs Dark */}
          <button
            type="button"
            data-testid="preview-toggle-theme"
            onClick={() =>
              setUiTheme((prev) => (prev === "light" ? "dark" : "light"))
            }
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
          >
            {uiTheme === "dark" ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
            UI: {uiTheme === "dark" ? "Dark" : "Light"}
          </button>

          {/* Sidebar Drawer Toggle */}
          <button
            type="button"
            data-testid="preview-toggle-sidebar"
            onClick={() => setSidebarOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
            title={sidebarOpen ? "Collapse Sidebar" : "Expand Sidebar"}
          >
            {sidebarOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
            Sidebar
          </button>
        </div>
      </header>

      {/* Concept Rationale Subtitle Strip */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 text-[11px]"
        style={{
          backgroundColor: tokens.surfaceBg,
          borderColor: tokens.border,
          color: tokens.textSecondary,
        }}
        data-testid="preview-concept-rationale"
      >
        <div className="min-w-0 truncate">
          {compareMode ? (
            <span>
              <strong style={{ color: tokens.textPrimary }}>
                3-Up Synchronized Comparison:
              </strong>{" "}
              Concept A (Minimal Signal Flow) · Concept B (Curved Data Stream) ·
              Concept C (RF Radar Network) locked to identical topology,
              selection, live drags, and GSAP packet bursts.
            </span>
          ) : (
            <span>
              <strong style={{ color: tokens.textPrimary }}>
                {activeCatalog.shortLabel} — {activeCatalog.name}:
              </strong>{" "}
              {activeCatalog.rationale}
            </span>
          )}
        </div>
        {lastNavNotice && (
          <span
            className="shrink-0 rounded border px-2 py-0.5 font-mono text-[10px]"
            style={{
              borderColor: tokens.border,
              color: tokens.interactive,
            }}
          >
            {lastNavNotice}
          </span>
        )}
      </div>

      {/* Interactive Controls Toolbar (Packets, Density, Status, Backdrop, Distance, Layers, A11y) */}
      <section
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs"
        style={{
          backgroundColor: tokens.chromeBg,
          borderColor: tokens.border,
        }}
        aria-label="Simulation and Visualization Controls"
      >
        {/* Left Group: Packet Simulation Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="preview-trigger-single"
            onClick={handleTriggerSingle}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: tokens.interactive,
              backgroundColor: tokens.selectionTint,
              color: tokens.interactive,
            }}
          >
            <Zap className="h-3.5 w-3.5" />
            Trigger Packet
          </button>

          <button
            type="button"
            data-testid="preview-trigger-multi"
            onClick={handleTriggerMulti}
            className="rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
          >
            Multi-Node (6)
          </button>

          <button
            type="button"
            data-testid="preview-trigger-burst"
            onClick={handleTriggerBurst}
            className="rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
          >
            Burst (30 / Cap 24)
          </button>

          <button
            type="button"
            data-testid="preview-trigger-duplicate"
            onClick={handleTriggerDuplicate}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
          >
            <Copy className="h-3 w-3" />
            Replay Duplicate
          </button>

          <button
            type="button"
            data-testid="preview-toggle-autodemo"
            aria-pressed={autoDemo}
            onClick={() => setAutoDemo((v) => !v)}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: autoDemo ? tokens.stateActive : tokens.border,
              backgroundColor: autoDemo
                ? tokens.selectionTint
                : tokens.surfaceBg,
              color: autoDemo ? tokens.interactive : tokens.textPrimary,
            }}
          >
            {autoDemo ? (
              <Pause className="h-3 w-3" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            Auto Demo
          </button>

          <select
            aria-label="Auto Demo Packet Frequency"
            data-testid="preview-select-frequency"
            value={frequencyMs}
            onChange={(e) => setFrequencyMs(Number(e.target.value))}
            className="rounded border px-2 py-1 font-mono text-[11px]"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
          >
            {FREQUENCY_OPTIONS.map((opt) => (
              <option key={opt.ms} value={opt.ms}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Right Group: Topology Density, Node Status, Backdrop, Distance, Toggles, Reset */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Density Selector */}
          <label className="inline-flex items-center gap-1 text-[11px]">
            <Layers
              className="h-3.5 w-3.5"
              style={{ color: tokens.textSecondary }}
            />
            <select
              aria-label="Node Density"
              data-testid="preview-select-density"
              value={density}
              onChange={(e) => {
                const nextDensity = Number(
                  e.target.value
                ) as VizNodeDensityPreset;
                setNodePositionOverrides({});
                setGatewayPositionOverrides({});
                setNodeStatusOverrides({});
                setSelection(createEmptyVizSelectionState());
                setDensity(nextDensity);
              }}
              className="rounded border px-1.5 py-1 font-mono text-[11px]"
              style={{
                borderColor: tokens.border,
                backgroundColor: tokens.surfaceBg,
                color: tokens.textPrimary,
              }}
            >
              {VIZ_NODE_DENSITY_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {preset} {preset === 1 ? "Node" : "Nodes"}
                </option>
              ))}
            </select>
          </label>

          {/* Live Node Status Switcher */}
          <label className="inline-flex items-center gap-1 text-[11px]">
            <Radio
              className="h-3.5 w-3.5"
              style={{ color: tokens.textSecondary }}
            />
            <select
              aria-label="Target Node Status"
              data-testid="preview-select-node-status"
              value={statusTargetNode?.status ?? "ONLINE"}
              disabled={!statusTargetNode}
              onChange={(e) => {
                if (!statusTargetNode) return;
                handleChangeNodeStatus(
                  statusTargetNode.nodeKey,
                  e.target.value as NodeStatus
                );
              }}
              className="rounded border px-1.5 py-1 font-mono text-[11px]"
              style={{
                borderColor: tokens.border,
                backgroundColor: tokens.surfaceBg,
                color: tokens.textPrimary,
              }}
            >
              {NODE_STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {statusTargetNode ? `${statusTargetNode.nodeCode}: ${st}` : st}
                </option>
              ))}
            </select>
          </label>

          {/* Map Backdrop Contrast */}
          <label className="inline-flex items-center gap-1 text-[11px]">
            <SlidersHorizontal
              className="h-3.5 w-3.5"
              style={{ color: tokens.textSecondary }}
            />
            <select
              aria-label="Map Backdrop Contrast"
              data-testid="preview-select-backdrop"
              value={mapBackdropMode}
              onChange={(e) =>
                setMapBackdropMode(e.target.value as VizMapBackdropMode)
              }
              className="rounded border px-1.5 py-1 text-[11px]"
              style={{
                borderColor: tokens.border,
                backgroundColor: tokens.surfaceBg,
                color: tokens.textPrimary,
              }}
            >
              <option value="original">Backdrop: Original</option>
              <option value="muted">Backdrop: Muted</option>
              <option value="dimmed">Backdrop: Dimmed</option>
            </select>
          </label>

          {/* Distance Label Mode */}
          <select
            aria-label="Distance Label Display Mode"
            data-testid="preview-select-distance-mode"
            value={distanceDisplayMode}
            onChange={(e) =>
              setDistanceDisplayMode(e.target.value as VizDistanceDisplayMode)
            }
            className="rounded border px-1.5 py-1 text-[11px]"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
          >
            <option value="smart">Dist: Smart</option>
            <option value="hover">Dist: Hover</option>
            <option value="always">Dist: Always</option>
          </select>

          {/* RF Overlay Toggle */}
          <button
            type="button"
            data-testid="preview-toggle-rf"
            aria-pressed={showRfOverlay}
            onClick={() => setShowRfOverlay((v) => !v)}
            className="rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: showRfOverlay ? tokens.interactive : tokens.border,
              backgroundColor: showRfOverlay
                ? tokens.selectionTint
                : tokens.surfaceBg,
              color: showRfOverlay ? tokens.interactive : tokens.textSecondary,
            }}
          >
            RF {showRfOverlay ? "ON" : "OFF"}
          </button>

          {/* Zones Overlay Toggle */}
          <button
            type="button"
            data-testid="preview-toggle-zones"
            aria-pressed={showZoneOverlay}
            onClick={() => setShowZoneOverlay((v) => !v)}
            className="rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: showZoneOverlay ? tokens.interactive : tokens.border,
              backgroundColor: showZoneOverlay
                ? tokens.selectionTint
                : tokens.surfaceBg,
              color: showZoneOverlay
                ? tokens.interactive
                : tokens.textSecondary,
            }}
          >
            Zones {showZoneOverlay ? "ON" : "OFF"}
          </button>

          {/* Animations Toggle */}
          <button
            type="button"
            data-testid="preview-toggle-animations"
            aria-pressed={animationsEnabled}
            onClick={() => setAnimationsEnabled((v) => !v)}
            className="rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: animationsEnabled
                ? tokens.interactive
                : tokens.border,
              backgroundColor: animationsEnabled
                ? tokens.selectionTint
                : tokens.surfaceBg,
              color: animationsEnabled
                ? tokens.interactive
                : tokens.textSecondary,
            }}
          >
            Anim {animationsEnabled ? "ON" : "OFF"}
          </button>

          {/* Reduced Motion Toggle */}
          <button
            type="button"
            data-testid="preview-toggle-reduced-motion"
            aria-pressed={reducedMotion}
            onClick={() => setReducedMotionOverride(!reducedMotion)}
            className="rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: reducedMotion ? tokens.stateWarning : tokens.border,
              backgroundColor: reducedMotion
                ? tokens.selectionTint
                : tokens.surfaceBg,
              color: reducedMotion ? tokens.interactive : tokens.textSecondary,
            }}
          >
            Reduced {reducedMotion ? "ON" : "OFF"}
          </button>

          {/* Reset Demo */}
          <button
            type="button"
            data-testid="preview-reset"
            onClick={handleResetDemo}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium cursor-pointer"
            style={{
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceBg,
              color: tokens.textPrimary,
            }}
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
        </div>
      </section>

      {/* Main Content Area: Single Full-Stage or 3-Up Grid + Synchronized Right Sidebar */}
      <main className="flex min-h-0 flex-1 gap-3 overflow-hidden p-3">
        <div
          className={
            compareMode
              ? "grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-3"
              : "flex min-h-0 flex-1 flex-col"
          }
          data-testid={
            compareMode
              ? "preview-stage-compare-grid"
              : "preview-stage-single-container"
          }
        >
          {compareMode
            ? CONCEPT_CATALOG.map((entry) =>
                renderViewportForConcept(entry, true)
              )
            : renderViewportForConcept(activeCatalog, false)}
        </div>

        {sidebarOpen && (
          <aside className="hidden w-[360px] shrink-0 overflow-hidden md:flex xl:w-[390px]">
            <VizRealtimeSidebar
              nodes={nodes}
              gateways={gateways}
              links={links}
              selection={selection}
              telemetryStats={telemetryStats}
              theme={uiTheme}
              onHoverNode={handleHoverNode}
              onSelectNode={handleSelectNode}
              onFocusNode={handleFocusNode}
              onChangeNodeStatus={handleChangeNodeStatus}
              onNavigateNodeDetail={handleNavigateNodeDetail}
              className="w-full"
              maxHeightClassName="h-full"
            />
          </aside>
        )}
      </main>

      {/* Bottom Zero-Shadow Telemetry & Performance HUD */}
      <footer
        data-testid="preview-telemetry-hud"
        className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-1.5 font-mono text-[11px] tabular-nums"
        style={{
          backgroundColor: tokens.chromeBg,
          borderColor: tokens.border,
          color: tokens.textSecondary,
        }}
      >
        <div className="flex flex-wrap items-center gap-4">
          <span>
            Accepted Packets:{" "}
            <strong
              data-testid="hud-accepted-packets"
              style={{ color: tokens.textPrimary }}
            >
              {telemetryStats.totalAcceptedPackets}
            </strong>
          </span>
          <span>
            Active Slots:{" "}
            <strong
              data-testid="hud-active-slots"
              style={{ color: tokens.textPrimary }}
            >
              {activeSlots.length}/24
            </strong>
          </span>
          <span>
            Duplicate Drops:{" "}
            <strong
              data-testid="hud-duplicate-drops"
              style={{ color: tokens.textPrimary }}
            >
              {telemetryStats.totalDuplicateDrops}
            </strong>
          </span>
          <span>
            Evicted:{" "}
            <strong
              data-testid="hud-evicted-slots"
              style={{ color: tokens.textPrimary }}
            >
              {telemetryStats.totalSlotEvictions}
            </strong>
          </span>
          <span>
            Active GSAP Tweens:{" "}
            <strong
              ref={activeTweensDomRef}
              data-testid="hud-active-tweens"
              style={{ color: tokens.textPrimary }}
            >
              0
            </strong>
          </span>
          <span>
            Stage React Renders:{" "}
            <strong
              ref={stageRenderDomRef}
              data-testid="hud-stage-renders"
              style={{ color: tokens.textPrimary }}
            >
              0
            </strong>
          </span>
        </div>

        <div
          className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10px] font-semibold tracking-wide"
          style={{
            borderColor: tokens.border,
            backgroundColor: tokens.surfaceBg,
            color: tokens.stateActive,
          }}
          data-testid="hud-isolation-badge"
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          ISOLATED PREVIEW · 0 PRODUCTION API/DB WRITES
        </div>
      </footer>
    </div>
  );
}
