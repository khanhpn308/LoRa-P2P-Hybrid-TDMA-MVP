"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Map as MapIcon,
  Settings2,
  MousePointer2,
  Move,
  Shapes,
  Crosshair,
  Ruler,
  Focus,
  Presentation,
  FlaskConical,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Upload,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/AuthContext";
import { useRealtime } from "@/lib/realtime/RealtimeContext";
import { getGateways } from "@/lib/api/gateways";
import { getNodes } from "@/lib/api/nodes";
import {
  createZone,
  deleteGatewayPlacement,
  deleteZone,
  fetchMapImageBlob,
  getMapWorkspace,
  isSpatialConflictError,
  listMaps,
  listSpatialPlacements,
  resetCalibration,
  updateMap,
  updateZone,
  upsertCalibration,
  upsertGatewayPlacement,
  upsertNodePlacement,
} from "@/lib/api/spatial";
import { ApiClientError } from "@/lib/api/client";
import type { GatewayItem, NodeSummary } from "@/types/api";
import type {
  AuthenticatedBlobResult,
  DemoScenarioId,
  DemoSimulationState,
  GatewayPlacement,
  LayerConfigState,
  NodePlacement,
  NormalizedPoint,
  RealtimeWaveItem,
  SpatialLayerId,
  SpatialMap,
  SpatialMapWorkspace,
  SpatialToolMode,
  SpatialZone,
  SpatialZoneKind,
  ViewportFrame,
} from "@/types/spatial";
import {
  clearLayerConfig,
  createDefaultLayerConfig,
  loadLayerConfig,
  saveLayerConfig,
  setAllLayersVisible,
  setLayerOpacity,
  toggleLayerVisibility,
} from "@/lib/spatial/layerState";
import {
  buildGatewayDetailHref,
  buildNodeDetailHref,
  formatNodeCode,
} from "@/lib/spatial/navigation";
import {
  GEOMETRY_EPSILON,
  makeRectangleVertices,
} from "@/lib/spatial/geometry";
import {
  computePolygonBounds,
  focusNormalizedBox,
  focusNormalizedPoint,
} from "@/lib/spatial/viewport";
import {
  extractGatewayStatusChangedPayload,
  RF_REFRESH_DEBOUNCE_MS,
  SpatialRealtimeQueue,
} from "@/lib/spatial/realtimeQueue";
import {
  createDemoSimulationState,
  generateDemoFloorplanSvgDataUri,
  stepDemoSimulation,
} from "@/lib/spatial/demoSimulation";
import { SpatialViewport } from "@/components/spatial/SpatialViewport";
import { BaseMapLayer } from "@/components/spatial/BaseMapLayer";
import {
  GridCalibrationLayer,
  ScaleBarHud,
} from "@/components/spatial/GridCalibrationLayer";
import { CalibrationToolBar } from "@/components/spatial/CalibrationToolBar";
import { ZonePolygonLayer } from "@/components/spatial/ZonePolygonLayer";
import { ZoneEditorModal } from "@/components/spatial/ZoneEditorModal";
import { NetworkLinksLayer } from "@/components/spatial/NetworkLinksLayer";
import { DeviceMarkersLayer } from "@/components/spatial/DeviceMarkersLayer";
import { SignalAlertLayer } from "@/components/spatial/SignalAlertLayer";
import { RfQualityOverlayLayer } from "@/components/spatial/RfQualityOverlayLayer";
import { NetworkNodeListPanel } from "@/components/spatial/NetworkNodeListPanel";
import {
  PresentationOverlay,
  type PresentationModeKind,
} from "@/components/spatial/PresentationOverlay";
import { RfAnalyticsPanel } from "@/components/spatial/RfAnalyticsPanel";
import { LayerManagerPopover } from "@/components/spatial/LayerManagerPopover";
import { MapManagementModal } from "@/components/spatial/MapManagementModal";
import { UnplacedDevicesTray } from "@/components/spatial/UnplacedDevicesTray";
import {
  GatewayRelocateConfirmModal,
  type GatewayRelocateRequest,
} from "@/components/spatial/GatewayRelocateConfirmModal";
import {
  parseNodeStatusChangedPayload,
} from "@/components/nodes/nodeStatus";

const INITIAL_FRAME: ViewportFrame = {
  containerWidth: 720,
  containerHeight: 540,
  baseWidth: 720,
  baseHeight: 360,
  offsetX: 0,
  offsetY: 90,
  scale: 1,
  panX: 0,
  panY: 0,
};

export default function NetworkMapPage() {
  const router = useRouter();
  const { role } = useAuth();
  const { subscribe, connectionState } = useRealtime();
  const canEditSpatial = role === "ADMIN" || role === "OPERATOR";

  // Spatial data state
  const [maps, setMaps] = useState<SpatialMap[]>([]);
  const [showArchivedMaps, setShowArchivedMaps] = useState<boolean>(false);
  const [selectedMapId, setSelectedMapId] = useState<string>("");
  const [workspace, setWorkspace] = useState<SpatialMapWorkspace | null>(null);
  const [allGatewayPlacements, setAllGatewayPlacements] = useState<GatewayPlacement[]>([]);
  const [gateways, setGateways] = useState<GatewayItem[]>([]);
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [isLoadingWorkspace, setIsLoadingWorkspace] = useState<boolean>(true);

  // Authenticated Bearer Blob state (Layer 01)
  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(null);
  const [imageLoading, setImageLoading] = useState<boolean>(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const activeBlobRef = useRef<AuthenticatedBlobResult | null>(null);

  // UI & Viewport interaction state
  const [layers, setLayers] = useState<LayerConfigState>(() => createDefaultLayerConfig());
  const layersRef = useRef<LayerConfigState>(createDefaultLayerConfig());
  const userMutatedLayersRef = useRef<boolean>(false);
  const [toolMode, setToolMode] = useState<SpatialToolMode>("VIEW_NAVIGATE");
  const [viewportFrame, setViewportFrame] = useState<ViewportFrame>(INITIAL_FRAME);
  const [frameOverride, setFrameOverride] = useState<{
    scale: number;
    panX: number;
    panY: number;
    version: number;
  } | null>(null);
  const [selectedGatewayFilter, setSelectedGatewayFilter] = useState<string>("ALL");
  const [selectedZoneFilter, setSelectedZoneFilter] = useState<string>("ALL");
  const [hoveredNodeKey, setHoveredNodeKey] = useState<string | null>(null);
  const [cursorNormalized, setCursorNormalized] = useState<NormalizedPoint | null>(null);
  const [armedPlacement, setArmedPlacement] = useState<{
    kind: "node" | "gateway";
    gatewayId: string;
    nodeId?: number;
  } | null>(null);

  // Layer 02 Calibration & Ephemeral Ruler state (WU-08)
  const [calibPointA, setCalibPointA] = useState<NormalizedPoint | null>(null);
  const [calibPointB, setCalibPointB] = useState<NormalizedPoint | null>(null);
  const [rulerPointA, setRulerPointA] = useState<NormalizedPoint | null>(null);
  const [rulerPointB, setRulerPointB] = useState<NormalizedPoint | null>(null);

  // Layer 03 Zone Editor state (WU-08)
  const [editingZone, setEditingZone] = useState<SpatialZone | null>(null);
  const [draftZoneKind, setDraftZoneKind] = useState<SpatialZoneKind>("RECTANGLE");
  const [draftZoneVertices, setDraftZoneVertices] = useState<NormalizedPoint[]>([]);
  const [draftZoneColor, setDraftZoneColor] = useState<string>("#2563EB");

  // Layer 06 Realtime Queue & Debounced RF Refresh state (WU-09)
  const realtimeQueueRef = useRef<SpatialRealtimeQueue>(new SpatialRealtimeQueue());
  const rfDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rfRefreshAbortRef = useRef<AbortController | null>(null);
  const [activeWaves, setActiveWaves] = useState<RealtimeWaveItem[]>([]);
  const [activeRxNodeKeys, setActiveRxNodeKeys] = useState<Set<string>>(() => new Set());
  const [dragPreview, setDragPreview] = useState<{
    key: string;
    point: NormalizedPoint;
  } | null>(null);

  // Presentation & Isolated Client-Side Demo Mode state (WU-09)
  const [presentationOpen, setPresentationOpen] = useState<boolean>(false);
  const [presentationMode, setPresentationMode] = useState<PresentationModeKind>("LIVE");
  const [demoState, setDemoState] = useState<DemoSimulationState | null>(null);
  const demoFloorplanUri = useMemo(() => generateDemoFloorplanSvgDataUri(), []);
  const isDemoActive = presentationOpen && presentationMode === "DEMO";

  // Modals & Notifications
  const [mapModalOpen, setMapModalOpen] = useState<boolean>(false);
  const [relocateRequest, setRelocateRequest] = useState<GatewayRelocateRequest | null>(null);
  const [relocateBusy, setRelocateBusy] = useState<boolean>(false);
  const [toast, setToast] = useState<{ kind: "info" | "error"; message: string } | null>(null);

  const notify = useCallback((message: string, kind: "info" | "error" = "info") => {
    setToast({ kind, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  // Derived lookup maps
  const visibleMaps = useMemo(
    () => (showArchivedMaps ? maps : maps.filter((m) => m.status === "ACTIVE")),
    [maps, showArchivedMaps]
  );

  const mapsById = useMemo(() => {
    const m = new Map<string, SpatialMap>();
    for (const item of maps) m.set(item.map_id, item);
    return m;
  }, [maps]);

  const gatewaysById = useMemo(() => {
    const m = new Map<string, GatewayItem>();
    for (const gw of gateways) m.set(gw.gateway_id, gw);
    return m;
  }, [gateways]);

  const nodesByKey = useMemo(() => {
    const m = new Map<string, NodeSummary>();
    for (const n of nodes) m.set(`${n.gateway_id}:${n.node_id}`, n);
    return m;
  }, [nodes]);

  const activeMap = workspace?.map ?? null;

  // Load maps, gateways, nodes, and global gateway placements
  const loadCatalogAndDevices = useCallback(async (signal?: AbortSignal) => {
    const [mapsResp, placementsResp, gwList, nodesResp] = await Promise.all([
      listMaps(undefined, { signal }),
      listSpatialPlacements(undefined, { signal }),
      getGateways(),
      getNodes({ limit: 100 }, { signal }),
    ]);

    if (signal?.aborted) return null;
    const loadedMaps = Array.isArray(mapsResp?.items) ? mapsResp.items : [];
    setMaps(loadedMaps);
    setAllGatewayPlacements(
      Array.isArray(placementsResp?.gateway_placements) ? placementsResp.gateway_placements : []
    );
    setGateways(Array.isArray(gwList) ? gwList : []);
    setNodes(Array.isArray(nodesResp?.items) ? nodesResp.items : []);
    return loadedMaps;
  }, []);

  const loadWorkspaceForMap = useCallback(async (mapId: string, signal?: AbortSignal) => {
    if (!mapId) {
      setWorkspace(null);
      return;
    }
    const ws = await getMapWorkspace(mapId, { signal });
    if (signal?.aborted) return;
    setWorkspace(ws);
    setMaps((prev) => prev.map((m) => (m.map_id === ws.map.map_id ? ws.map : m)));
  }, []);

  const refreshAll = useCallback(
    async (preferredMapId?: string) => {
      setIsLoadingWorkspace(true);
      try {
        const loadedMaps = await loadCatalogAndDevices();
        if (!loadedMaps) return;
        const targetId =
          preferredMapId ||
          (selectedMapId && loadedMaps.some((m) => m.map_id === selectedMapId)
            ? selectedMapId
            : loadedMaps.find((m) => m.status === "ACTIVE")?.map_id || loadedMaps[0]?.map_id || "");

        if (targetId !== selectedMapId) {
          setSelectedMapId(targetId);
        }
        if (targetId) {
          await loadWorkspaceForMap(targetId);
        } else {
          setWorkspace(null);
        }
      } catch (err) {
        notify(
          err instanceof Error ? err.message : "Không thể tải dữ liệu bản đồ mạng.",
          "error"
        );
      } finally {
        setIsLoadingWorkspace(false);
      }
    },
    [loadCatalogAndDevices, loadWorkspaceForMap, notify, selectedMapId]
  );

  // Initial load
  useEffect(() => {
    const ac = new AbortController();
    let cancelled = false;
    (async () => {
      setIsLoadingWorkspace(true);
      try {
        const loadedMaps = await loadCatalogAndDevices(ac.signal);
        if (cancelled || !loadedMaps) return;
        const firstActive =
          loadedMaps.find((m) => m.status === "ACTIVE") ?? loadedMaps[0] ?? null;
        if (firstActive) {
          setSelectedMapId(firstActive.map_id);
          await loadWorkspaceForMap(firstActive.map_id, ac.signal);
        } else {
          setWorkspace(null);
        }
      } catch (err) {
        if (!cancelled && !(err instanceof Error && err.name === "AbortError")) {
          notify(
            err instanceof Error ? err.message : "Không thể tải danh sách bản đồ.",
            "error"
          );
        }
      } finally {
        if (!cancelled) setIsLoadingWorkspace(false);
      }
    })();
    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [loadCatalogAndDevices, loadWorkspaceForMap, notify]);

  // Reload workspace when selectedMapId changes
  useEffect(() => {
    if (!selectedMapId) {
      setWorkspace(null);
      return;
    }
    if (workspace?.map.map_id === selectedMapId) {
      return;
    }
    const ac = new AbortController();
    let cancelled = false;
    setArmedPlacement(null);
    setSelectedGatewayFilter("ALL");
    setSelectedZoneFilter("ALL");
    setCalibPointA(null);
    setCalibPointB(null);
    setRulerPointA(null);
    setRulerPointB(null);
    setEditingZone(null);
    setDraftZoneVertices([]);
    // Purge Layer 06 waves, RX flags, and pending RF refresh timers on map switch (REQ-RT-01)
    realtimeQueueRef.current.reset();
    setActiveWaves([]);
    setActiveRxNodeKeys(new Set());
    if (rfDebounceTimerRef.current) {
      clearTimeout(rfDebounceTimerRef.current);
      rfDebounceTimerRef.current = null;
    }
    rfRefreshAbortRef.current?.abort();

    (async () => {
      setIsLoadingWorkspace(true);
      try {
        await loadWorkspaceForMap(selectedMapId, ac.signal);
      } catch (err) {
        if (!cancelled && !(err instanceof Error && err.name === "AbortError")) {
          notify(
            err instanceof Error ? err.message : "Không thể tải không gian bản đồ.",
            "error"
          );
        }
      } finally {
        if (!cancelled) setIsLoadingWorkspace(false);
      }
    })();

    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [selectedMapId, workspace?.map.map_id, loadWorkspaceForMap, notify]);

  // Authenticated Bearer Blob image fetch with AbortController & URL.revokeObjectURL cleanup
  const activeImageKey = activeMap ? `${activeMap.map_id}:${activeMap.image_sha256}` : "";
  useEffect(() => {
    const revokePrevious = () => {
      if (activeBlobRef.current) {
        activeBlobRef.current.revoke();
        activeBlobRef.current = null;
      }
    };

    if (!activeMap) {
      revokePrevious();
      setImageObjectUrl(null);
      setImageError(null);
      setImageLoading(false);
      return;
    }

    const ac = new AbortController();
    let cancelled = false;
    setImageLoading(true);
    setImageError(null);

    fetchMapImageBlob(activeMap.map_id, { signal: ac.signal })
      .then((blobRes) => {
        if (cancelled) {
          blobRes.revoke();
          return;
        }
        revokePrevious();
        activeBlobRef.current = blobRes;
        setImageObjectUrl(blobRes.objectUrl);
        setImageLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) {
          return;
        }
        revokePrevious();
        setImageObjectUrl(null);
        setImageError(
          err instanceof Error ? err.message : "Không thể tải ảnh nền bản đồ."
        );
        setImageLoading(false);
      });

    return () => {
      cancelled = true;
      ac.abort();
      revokePrevious();
    };
  }, [activeImageKey, activeMap]);

  // Debounced 400ms GET /api/v1/nodes RF refresh triggered by ALERT_TRIGGERED (WU-09, GAP-INT-08)
  const scheduleDebouncedNodesRfRefresh = useCallback(() => {
    if (rfDebounceTimerRef.current) {
      clearTimeout(rfDebounceTimerRef.current);
    }
    rfDebounceTimerRef.current = setTimeout(() => {
      rfDebounceTimerRef.current = null;
      rfRefreshAbortRef.current?.abort();
      const ac = new AbortController();
      rfRefreshAbortRef.current = ac;
      getNodes({ limit: 100 }, { signal: ac.signal })
        .then((resp) => {
          if (ac.signal.aborted || !Array.isArray(resp?.items)) return;
          setNodes(resp.items);
        })
        .catch(() => {
          // Keep last known RF snapshot on transient failure
        });
    }, RF_REFRESH_DEBOUNCE_MS);
  }, []);

  // Cleanup debounced RF timer & in-flight request on unmount
  useEffect(() => {
    const queue = realtimeQueueRef.current;
    return () => {
      if (rfDebounceTimerRef.current) {
        clearTimeout(rfDebounceTimerRef.current);
      }
      rfRefreshAbortRef.current?.abort();
      queue.reset();
    };
  }, []);

  // Unmodified WebSocket subscription (DEC-R0-06, REQ-RT-01/02)
  useEffect(() => {
    if (isDemoActive) {
      return;
    }
    const unsubscribe = subscribe((envelope) => {
      if (envelope.type === "ALERT_TRIGGERED") {
        const nowMs = Date.now();
        const res = realtimeQueueRef.current.ingestEnvelope(envelope, nowMs);
        if (res.enqueuedWave) {
          setActiveWaves(realtimeQueueRef.current.getActiveWaves(nowMs));
          setActiveRxNodeKeys(realtimeQueueRef.current.getActiveRxNodeKeys(nowMs));
        }
        if (res.shouldScheduleRfRefresh) {
          scheduleDebouncedNodesRfRefresh();
        }
        // Contract-honest invariant (REQ-RT-02): NEVER mutate persistent node.status to ONLINE here!
      } else if (envelope.type === "NODE_STATUS_CHANGED") {
        const payload = parseNodeStatusChangedPayload(envelope.payload);
        if (!payload) return;
        setNodes((prev) =>
          prev.map((n) =>
            n.gateway_id === payload.gateway_id && n.node_id === payload.node_id
              ? {
                  ...n,
                  status: payload.status,
                  last_seen_at:
                    payload.status === "ONLINE" && payload.updated_at !== null
                      ? payload.updated_at
                      : n.last_seen_at,
                }
              : n
          )
        );
      } else if (envelope.type === "GATEWAY_STATUS_CHANGED") {
        const payload = extractGatewayStatusChangedPayload(envelope.payload);
        if (!payload) return;
        const isOnline = payload.mode !== "OFFLINE";
        const isOperating = payload.mode === "ACTIVE" || payload.mode === "AUTONOMOUS";
        setGateways((prev) =>
          prev.map((gw) =>
            gw.gateway_id === payload.gateway_id
              ? {
                  ...gw,
                  mode: payload.mode,
                  online: isOnline,
                  operating: isOperating,
                  last_seen_at: payload.last_seen_at ?? gw.last_seen_at,
                }
              : gw
          )
        );
      }
    });

    return () => {
      unsubscribe();
    };
  }, [isDemoActive, scheduleDebouncedNodesRfRefresh, subscribe]);

  // Prune expired Layer 06 animations & RX flags cleanly
  useEffect(() => {
    if (activeWaves.length === 0 && activeRxNodeKeys.size === 0) {
      return;
    }
    const timer = setInterval(() => {
      const nowMs = Date.now();
      if (realtimeQueueRef.current.pruneExpired(nowMs)) {
        setActiveWaves(realtimeQueueRef.current.getActiveWaves(nowMs));
        setActiveRxNodeKeys(realtimeQueueRef.current.getActiveRxNodeKeys(nowMs));
      }
    }, 500);
    return () => clearInterval(timer);
  }, [activeWaves.length, activeRxNodeKeys.size]);

  // Reconnect reconciliation: full REST refresh on RECONNECTING -> CONNECTED
  const prevConnRef = useRef<string>(connectionState);
  useEffect(() => {
    if (
      !isDemoActive &&
      prevConnRef.current !== "CONNECTED" &&
      connectionState === "CONNECTED"
    ) {
      void refreshAll(selectedMapId || undefined);
    }
    prevConnRef.current = connectionState;
  }, [connectionState, isDemoActive, refreshAll, selectedMapId]);

  // Isolated Client-Side Demo Simulation loop (zero network requests!)
  useEffect(() => {
    if (!isDemoActive || !demoState?.running) {
      return;
    }
    const timer = setInterval(() => {
      setDemoState((prev) => (prev ? stepDemoSimulation(prev, Date.now()) : prev));
    }, 750);
    return () => clearInterval(timer);
  }, [isDemoActive, demoState?.running]);

  // Node & Gateway Placement Upsert with optimistic CAS + Co-Map 409 handling
  const commitNodePlacement = useCallback(
    async (
      gatewayId: string,
      nodeId: number,
      pt: NormalizedPoint,
      expectedRevision?: number
    ) => {
      if (!activeMap) return;
      const prevNodePlacements = workspace?.node_placements ?? [];

      // Optimistic update
      setWorkspace((prev) => {
        if (!prev) return prev;
        const idx = prev.node_placements.findIndex(
          (n) => n.gateway_id === gatewayId && n.node_id === nodeId
        );
        if (idx >= 0) {
          const next = [...prev.node_placements];
          next[idx] = {
            ...next[idx],
            placement_state: "PLACED",
            x_norm: pt.x_norm,
            y_norm: pt.y_norm,
          };
          return { ...prev, node_placements: next };
        }
        return prev;
      });

      try {
        const updated = await upsertNodePlacement(gatewayId, nodeId, {
          map_id: activeMap.map_id,
          x_norm: pt.x_norm,
          y_norm: pt.y_norm,
          expected_revision: expectedRevision,
        });
        setWorkspace((prev) => {
          if (!prev) return prev;
          const exists = prev.node_placements.some(
            (n) => n.gateway_id === updated.gateway_id && n.node_id === updated.node_id
          );
          const next = exists
            ? prev.node_placements.map((n) =>
                n.gateway_id === updated.gateway_id && n.node_id === updated.node_id ? updated : n
              )
            : [...prev.node_placements, updated];
          return { ...prev, node_placements: next };
        });
        notify(
          `Đã cập nhật vị trí ${gatewayId} · ${formatNodeCode(nodeId)}${updated.zone_name ? ` (Zone: ${updated.zone_name})` : ""}.`
        );
      } catch (err) {
        // Revert optimistic update on any error
        setWorkspace((prev) =>
          prev ? { ...prev, node_placements: prevNodePlacements } : prev
        );
        if (isSpatialConflictError(err, "REVISION_CONFLICT")) {
          notify("Xung đột phiên bản vị trí Node (409). Đang đồng bộ lại dữ liệu mới nhất...", "error");
          await loadWorkspaceForMap(activeMap.map_id);
        } else if (
          isSpatialConflictError(err, "NODE_MAP_MISMATCH_WITH_GATEWAY") ||
          isSpatialConflictError(err, "GATEWAY_NOT_ASSIGNED_TO_MAP")
        ) {
          notify(
            `Ràng buộc Co-Map: Gateway chủ quản (${gatewayId}) phải được gán vào cùng bản đồ này trước khi đặt Node.`,
            "error"
          );
        } else {
          notify(err instanceof Error ? err.message : "Lưu vị trí Node thất bại.", "error");
        }
      }
    },
    [activeMap, loadWorkspaceForMap, notify, workspace?.node_placements]
  );

  const commitGatewayPlacement = useCallback(
    async (
      gatewayId: string,
      pt: NormalizedPoint,
      expectedRevision?: number,
      confirmRelocateNodes = false
    ) => {
      if (!activeMap) return;
      const prevGwPlacements = workspace?.gateway_placements ?? [];

      setWorkspace((prev) => {
        if (!prev) return prev;
        const idx = prev.gateway_placements.findIndex((g) => g.gateway_id === gatewayId);
        if (idx >= 0) {
          const next = [...prev.gateway_placements];
          next[idx] = {
            ...next[idx],
            placement_state: "PLACED",
            x_norm: pt.x_norm,
            y_norm: pt.y_norm,
          };
          return { ...prev, gateway_placements: next };
        }
        return prev;
      });

      try {
        const updated = await upsertGatewayPlacement(gatewayId, {
          map_id: activeMap.map_id,
          x_norm: pt.x_norm,
          y_norm: pt.y_norm,
          expected_revision: expectedRevision,
          confirm_relocate_nodes: confirmRelocateNodes,
        });
        setAllGatewayPlacements((prev) => {
          const exists = prev.some((g) => g.gateway_id === updated.gateway_id);
          return exists
            ? prev.map((g) => (g.gateway_id === updated.gateway_id ? updated : g))
            : [...prev, updated];
        });
        await loadWorkspaceForMap(activeMap.map_id);
        notify(`Đã cập nhật vị trí Gateway ${gatewayId} trên bản đồ [${activeMap.name}].`);
      } catch (err) {
        setWorkspace((prev) =>
          prev ? { ...prev, gateway_placements: prevGwPlacements } : prev
        );
        if (isSpatialConflictError(err, "GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED")) {
          const details = err instanceof ApiClientError ? err.details : undefined;
          const boundCount =
            details && typeof details.bound_node_count === "number"
              ? details.bound_node_count
              : undefined;
          setRelocateRequest({
            mode: "relocate",
            gatewayId,
            targetMapId: activeMap.map_id,
            targetMapName: activeMap.name,
            xNorm: pt.x_norm,
            yNorm: pt.y_norm,
            expectedRevision,
            boundNodeCount: boundCount,
            message: err.message,
          });
        } else if (isSpatialConflictError(err, "REVISION_CONFLICT")) {
          notify("Xung đột phiên bản vị trí Gateway (409). Đang đồng bộ lại...", "error");
          await loadWorkspaceForMap(activeMap.map_id);
        } else {
          notify(err instanceof Error ? err.message : "Lưu vị trí Gateway thất bại.", "error");
        }
      }
    },
    [activeMap, loadWorkspaceForMap, notify, workspace?.gateway_placements]
  );

  const handleConfirmRelocateOrUnassign = async () => {
    if (!relocateRequest || !activeMap) return;
    setRelocateBusy(true);
    try {
      if (
        relocateRequest.mode === "relocate" &&
        relocateRequest.xNorm !== undefined &&
        relocateRequest.yNorm !== undefined &&
        relocateRequest.xNorm !== null &&
        relocateRequest.yNorm !== null
      ) {
        await commitGatewayPlacement(
          relocateRequest.gatewayId,
          { x_norm: relocateRequest.xNorm, y_norm: relocateRequest.yNorm },
          relocateRequest.expectedRevision,
          true
        );
      } else if (relocateRequest.mode === "unassign") {
        await deleteGatewayPlacement(relocateRequest.gatewayId, {
          forceUnassignNodes: true,
          expectedRevision: relocateRequest.expectedRevision,
        });
        await refreshAll(activeMap.map_id);
        notify(`Đã gỡ Gateway ${relocateRequest.gatewayId} và các Node liên kết khỏi bản đồ.`);
      }
      setRelocateRequest(null);
    } finally {
      setRelocateBusy(false);
    }
  };

  const handleDropOrClickPlace = useCallback(
    (
      payload: { kind: "node" | "gateway"; gatewayId: string; nodeId?: number },
      pt: NormalizedPoint
    ) => {
      if (!activeMap) return;
      if (payload.kind === "node" && payload.nodeId !== undefined) {
        const existing = workspace?.node_placements.find(
          (n) => n.gateway_id === payload.gatewayId && n.node_id === payload.nodeId
        );
        void commitNodePlacement(payload.gatewayId, payload.nodeId, pt, existing?.revision);
      } else if (payload.kind === "gateway") {
        const existing = allGatewayPlacements.find((g) => g.gateway_id === payload.gatewayId);
        void commitGatewayPlacement(payload.gatewayId, pt, existing?.revision, false);
      }
      setArmedPlacement(null);
    },
    [
      activeMap,
      allGatewayPlacements,
      commitGatewayPlacement,
      commitNodePlacement,
      workspace?.node_placements,
    ]
  );

  const handleAcknowledgePlacementReview = async () => {
    if (!activeMap || !canEditSpatial) return;
    try {
      const updated = await updateMap(activeMap.map_id, {
        expected_revision: activeMap.revision,
        acknowledge_placement_review: true,
      });
      setWorkspace((prev) => (prev ? { ...prev, map: updated } : prev));
      setMaps((prev) => prev.map((m) => (m.map_id === updated.map_id ? updated : m)));
      notify("Đã xác nhận hoàn tất rà soát vị trí thiết bị.");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Không thể xác nhận rà soát.", "error");
    }
  };

  const handleNodeNavigate = useCallback(
    (gatewayId: string, nodeId: number) => {
      router.push(buildNodeDetailHref(gatewayId, nodeId));
    },
    [router]
  );

  const handleGatewayNavigate = useCallback(
    (gatewayId: string) => {
      router.push(buildGatewayDetailHref(gatewayId));
    },
    [router]
  );

  // Restore persisted 7-layer visibility & opacity preferences on client mount (SSR-safe, no writes on mount)
  useEffect(() => {
    if (userMutatedLayersRef.current) {
      return;
    }
    const restored = loadLayerConfig();
    layersRef.current = restored;
    setLayers(restored);
  }, []);

  // Layer handlers
  const handleToggleLayer = useCallback((id: SpatialLayerId) => {
    userMutatedLayersRef.current = true;
    const next = toggleLayerVisibility(layersRef.current, id);
    layersRef.current = next;
    setLayers(next);
    saveLayerConfig(next);
  }, []);

  const handleOpacityChange = useCallback((id: SpatialLayerId, op: number) => {
    userMutatedLayersRef.current = true;
    const next = setLayerOpacity(layersRef.current, id, op);
    layersRef.current = next;
    setLayers(next);
    saveLayerConfig(next);
  }, []);

  const handleResetLayers = useCallback(() => {
    userMutatedLayersRef.current = true;
    const next = createDefaultLayerConfig();
    layersRef.current = next;
    setLayers(next);
    clearLayerConfig();
  }, []);

  const handleToggleAllLayers = useCallback((visible: boolean) => {
    userMutatedLayersRef.current = true;
    const next = setAllLayersVisible(layersRef.current, visible);
    layersRef.current = next;
    setLayers(next);
    saveLayerConfig(next);
  }, []);

  // Focus / Zoom-to-Zone (WU-08)
  const handleFocusSelectedZone = useCallback(() => {
    if (!workspace || selectedZoneFilter === "ALL" || selectedZoneFilter === "__UNZONED__") {
      return;
    }
    const zone = workspace.zones.find((z) => z.zone_id === selectedZoneFilter);
    if (!zone) return;
    const bounds = computePolygonBounds(zone.vertices);
    if (!bounds) return;
    const focused = focusNormalizedBox(viewportFrame, bounds, 0.15);
    setFrameOverride((prev) => ({
      scale: focused.scale,
      panX: focused.panX,
      panY: focused.panY,
      version: (prev?.version ?? 0) + 1,
    }));
  }, [selectedZoneFilter, viewportFrame, workspace]);

  // Calibration save/reset handlers (WU-08)
  const handleSaveCalibration = useCallback(
    async (pointA: NormalizedPoint, pointB: NormalizedPoint, realDistanceM: number) => {
      if (!activeMap) return;
      const updated = await upsertCalibration(activeMap.map_id, {
        point_a: pointA,
        point_b: pointB,
        real_distance_m: realDistanceM,
        expected_revision: activeMap.revision,
      });
      setWorkspace((prev) => (prev ? { ...prev, map: updated } : prev));
      setMaps((prev) => prev.map((m) => (m.map_id === updated.map_id ? updated : m)));
      setToolMode("VIEW_NAVIGATE");
      notify(
        `Đã lưu hiệu chuẩn bản đồ [${updated.name}] (scale = ${updated.calibration?.scale_m_per_px.toFixed(4)} m/px, VALID).`
      );
    },
    [activeMap, notify]
  );

  const handleResetCalibration = useCallback(async () => {
    if (!activeMap) return;
    const updated = await resetCalibration(activeMap.map_id, {
      expectedRevision: activeMap.revision,
    });
    setWorkspace((prev) => (prev ? { ...prev, map: updated } : prev));
    setMaps((prev) => prev.map((m) => (m.map_id === updated.map_id ? updated : m)));
    notify(`Đã xóa hiệu chuẩn bản đồ [${updated.name}].`);
  }, [activeMap, notify]);

  // Zone CRUD handlers (WU-08) updating both zones & atomic PiP node_placements
  const handleSaveZone = useCallback(
    async (payload: {
      zoneId?: string;
      expectedRevision?: number;
      name: string;
      description: string;
      kind: SpatialZoneKind;
      color: string;
      vertices: NormalizedPoint[];
    }) => {
      if (!activeMap) return;
      if (payload.zoneId && payload.expectedRevision !== undefined) {
        const res = await updateZone(activeMap.map_id, payload.zoneId, {
          name: payload.name,
          description: payload.description,
          kind: payload.kind,
          color: payload.color,
          vertices: payload.vertices,
          expected_revision: payload.expectedRevision,
        });
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                zones: prev.zones.map((z) =>
                  z.zone_id === res.zone.zone_id ? res.zone : z
                ),
                node_placements: res.node_placements,
              }
            : prev
        );
        notify(`Đã cập nhật Zone [${res.zone.name}] và đồng bộ vị trí Node.`);
      } else {
        const res = await createZone(activeMap.map_id, {
          name: payload.name,
          description: payload.description,
          kind: payload.kind,
          color: payload.color,
          vertices: payload.vertices,
        });
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                zones: [...prev.zones, res.zone],
                node_placements: res.node_placements,
              }
            : prev
        );
        notify(`Đã tạo Zone [${res.zone.name}] thành công.`);
      }
      setEditingZone(null);
      setDraftZoneVertices([]);
      setToolMode("VIEW_NAVIGATE");
    },
    [activeMap, notify]
  );

  const handleDeleteZone = useCallback(
    async (zone: SpatialZone) => {
      if (!activeMap) return;
      const res = await deleteZone(activeMap.map_id, zone.zone_id, {
        expectedRevision: zone.revision,
      });
      setWorkspace((prev) =>
        prev
          ? {
              ...prev,
              zones: prev.zones.filter((z) => z.zone_id !== zone.zone_id),
              node_placements: res.node_placements,
            }
          : prev
      );
      if (selectedZoneFilter === zone.zone_id) {
        setSelectedZoneFilter("ALL");
      }
      setEditingZone(null);
      setDraftZoneVertices([]);
      setToolMode("VIEW_NAVIGATE");
      notify(
        `Đã xóa Zone [${zone.name}]. Các Node bên trong giữ nguyên tọa độ và chuyển sang Chưa thuộc Zone.`
      );
    },
    [activeMap, notify, selectedZoneFilter]
  );

  // Canvas click dispatch across armed placement, Calibration, Measurement Ruler, and Zone drawing
  const handleCanvasClickNormalized = useCallback(
    (pt: NormalizedPoint) => {
      if (armedPlacement) {
        handleDropOrClickPlace(armedPlacement, pt);
        return;
      }

      if (toolMode === "CALIBRATE") {
        if (!calibPointA || (calibPointA && calibPointB)) {
          setCalibPointA(pt);
          setCalibPointB(null);
        } else {
          setCalibPointB(pt);
        }
        return;
      }

      if (toolMode === "MEASURE") {
        if (!rulerPointA || (rulerPointA && rulerPointB)) {
          setRulerPointA(pt);
          setRulerPointB(null);
        } else {
          setRulerPointB(pt);
        }
        return;
      }

      if (toolMode === "ZONE_DRAW" || toolMode === "ZONE_EDIT") {
        if (draftZoneKind === "RECTANGLE") {
          setDraftZoneVertices((prev) => {
            if (prev.length === 0 || prev.length === 4) {
              return [pt];
            }
            return makeRectangleVertices(prev[0], pt);
          });
        } else {
          setDraftZoneVertices((prev) => {
            const last = prev[prev.length - 1];
            if (
              last &&
              Math.hypot(pt.x_norm - last.x_norm, pt.y_norm - last.y_norm) <= GEOMETRY_EPSILON * 100
            ) {
              return prev;
            }
            return [...prev, pt];
          });
        }
      }
    },
    [
      armedPlacement,
      calibPointA,
      calibPointB,
      draftZoneKind,
      handleDropOrClickPlace,
      rulerPointA,
      rulerPointB,
      toolMode,
    ]
  );

  const armedLabel = armedPlacement
    ? armedPlacement.kind === "gateway"
      ? `Gateway ${armedPlacement.gatewayId}`
      : `${armedPlacement.gatewayId} · ${formatNodeCode(armedPlacement.nodeId ?? 0)}`
    : null;

  // Focus / Center viewport onto a specific Node marker from NetworkNodeListPanel
  const handleFocusNode = useCallback(
    (np: NodePlacement) => {
      if (np.x_norm === null || np.y_norm === null) return;
      const focused = focusNormalizedPoint(
        viewportFrame,
        { x_norm: np.x_norm, y_norm: np.y_norm },
        2.0
      );
      setFrameOverride((prev) => ({
        scale: focused.scale,
        panX: focused.panX,
        panY: focused.panY,
        version: (prev?.version ?? 0) + 1,
      }));
      setHoveredNodeKey(`${np.gateway_id}:${np.node_id}`);
    },
    [viewportFrame]
  );

  // Active link & gateway lookup sets derived from Layer 06 waves
  const liveActiveLinkKeys = useMemo(
    () => new Set(activeWaves.map((w) => `${w.gatewayId}:${w.nodeId}`)),
    [activeWaves]
  );
  const liveActiveGatewayIds = useMemo(
    () => new Set(activeWaves.map((w) => w.gatewayId)),
    [activeWaves]
  );

  // Zones currently hosting an active Layer 06 alert wave (for Zone border highlight)
  const liveAlertZoneIds = useMemo(() => {
    const ids = new Set<string>();
    if (!workspace || activeWaves.length === 0) return ids;
    const waveKeys = new Set(activeWaves.map((w) => `${w.gatewayId}:${w.nodeId}`));
    for (const np of workspace.node_placements) {
      if (np.zone_id && waveKeys.has(`${np.gateway_id}:${np.node_id}`)) {
        ids.add(np.zone_id);
      }
    }
    return ids;
  }, [activeWaves, workspace]);

  // Presentation / Demo Mode launch & switching (zero backend writes in Demo!)
  const openPresentation = useCallback(
    (mode: PresentationModeKind) => {
      setPresentationMode(mode);
      if (mode === "DEMO") {
        setDemoState(createDemoSimulationState("SPARSE_ALERTS", workspace, Date.now()));
      }
      setPresentationOpen(true);
    },
    [workspace]
  );

  const handleChangePresentationMode = useCallback(
    (mode: PresentationModeKind) => {
      setPresentationMode(mode);
      if (mode === "DEMO") {
        setDemoState((prev) =>
          prev ?? createDemoSimulationState("SPARSE_ALERTS", workspace, Date.now())
        );
      }
    },
    [workspace]
  );

  const demoNodesByKey = useMemo(() => {
    const m = new Map<string, NodeSummary>();
    if (!demoState) return m;
    for (const dn of demoState.nodes) {
      m.set(`${dn.gateway_id}:${dn.node_id}`, {
        node_id: dn.node_id,
        gateway_id: dn.gateway_id,
        name: dn.name,
        status: dn.status,
        last_rssi_dbm: dn.last_rssi_dbm,
        last_snr_db: dn.last_snr_db,
        rf_source: dn.rf_source,
        rf_stale: dn.rf_stale,
        last_seen_at: dn.last_seen_at,
        battery_mv: 3300,
      });
    }
    return m;
  }, [demoState]);

  const demoRxNodeKeys = useMemo(() => {
    const s = new Set<string>();
    if (!demoState) return s;
    for (const w of demoState.active_waves) {
      s.add(`${w.gatewayId}:${w.nodeId}`);
    }
    return s;
  }, [demoState]);

  const demoAlertZoneIds = useMemo(() => {
    const ids = new Set<string>();
    if (!demoState) return ids;
    for (const np of demoState.node_placements) {
      if (np.zone_id && demoRxNodeKeys.has(`${np.gateway_id}:${np.node_id}`)) {
        ids.add(np.zone_id);
      }
    }
    return ids;
  }, [demoRxNodeKeys, demoState]);

  return (
    <AppShell activeRoute="network-map" fullWidth>
      <div className="space-y-4 w-full min-w-0">
        {/* Page Header */}
        <section
          aria-label="Tiêu đề Bản đồ mạng"
          className="flex flex-wrap items-center justify-between gap-3 min-h-[40px]"
        >
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold text-text-primary tracking-tight leading-8">
              Bản đồ mạng
            </h1>
            {isLoadingWorkspace && (
              <RefreshCw className="w-4 h-4 text-interactive animate-spin" />
            )}
            <span className="text-[13px] font-medium text-text-secondary">
              Giám sát không gian 7 lớp & phân tích RF LoRa P2P
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeMap && (
              <button
                type="button"
                data-testid="open-presentation-live-btn"
                onClick={() => openPresentation("LIVE")}
                className="h-10 px-3.5 rounded-lg bg-surface border border-border hover:bg-canvas text-xs font-medium text-text-primary inline-flex items-center gap-2 cursor-pointer"
              >
                <Presentation className="w-4 h-4 text-interactive" />
                <span>Trình chiếu</span>
              </button>
            )}
            <button
              type="button"
              data-testid="open-presentation-demo-btn"
              onClick={() => openPresentation("DEMO")}
              className="h-10 px-3.5 rounded-lg bg-surface border border-border hover:bg-canvas text-xs font-medium text-text-primary inline-flex items-center gap-2 cursor-pointer"
            >
              <FlaskConical className="w-4 h-4 text-state-warning" />
              <span>Mô phỏng Demo</span>
            </button>
            <button
              type="button"
              data-testid="open-map-management-btn"
              onClick={() => setMapModalOpen(true)}
              className="h-10 px-3.5 rounded-lg bg-surface border border-border hover:bg-canvas text-xs font-medium text-text-primary inline-flex items-center gap-2 cursor-pointer"
            >
              <Settings2 className="w-4 h-4 text-interactive" />
              <span>Quản lý Bản đồ</span>
            </button>
          </div>
        </section>

        {/* Contextual Engineering Toolbar (Zero-Shadow 1px border, 40px controls) */}
        <section
          aria-label="Thanh công cụ Bản đồ mạng"
          className="card-zero-shadow p-3 flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {/* Map Selector */}
            <div className="flex items-center gap-2">
              <MapIcon className="w-4 h-4 text-interactive shrink-0" />
              <select
                data-testid="map-selector"
                aria-label="Chọn bản đồ mạng"
                value={selectedMapId}
                onChange={(e) => setSelectedMapId(e.target.value)}
                className="h-10 px-3 rounded-lg bg-surface border border-border text-sm font-medium text-text-primary min-w-[200px] max-w-[280px] cursor-pointer"
              >
                {visibleMaps.length === 0 ? (
                  <option value="">Chưa có bản đồ</option>
                ) : (
                  visibleMaps.map((m) => (
                    <option key={m.map_id} value={m.map_id}>
                      {m.name}
                      {m.status === "ARCHIVED" ? " [Lưu trữ]" : ""}
                      {m.calibration_status === "VALID"
                        ? " · VALID"
                        : m.calibration_status === "STALE"
                        ? " · STALE"
                        : ""}
                    </option>
                  ))
                )}
              </select>
            </div>

            <label className="inline-flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer select-none px-1">
              <input
                type="checkbox"
                data-testid="show-archived-maps-checkbox"
                checked={showArchivedMaps}
                onChange={(e) => setShowArchivedMaps(e.target.checked)}
              />
              <span>Hiện bản đồ lưu trữ</span>
            </label>

            {/* Zone Filter + Focus-to-Zone (WU-08) */}
            <div className="flex items-center gap-1.5">
              <select
                data-testid="spatial-zone-filter"
                aria-label="Lọc theo Zone"
                value={selectedZoneFilter}
                onChange={(e) => setSelectedZoneFilter(e.target.value)}
                className="h-10 px-3 rounded-lg bg-surface border border-border text-xs font-medium text-text-primary cursor-pointer"
              >
                <option value="ALL">Zone: Tất cả ({workspace?.zones.length ?? 0})</option>
                {workspace?.zones.map((z) => (
                  <option key={z.zone_id} value={z.zone_id}>
                    {z.name}
                  </option>
                ))}
                <option value="__UNZONED__">Chưa thuộc Zone</option>
              </select>
              {selectedZoneFilter !== "ALL" && selectedZoneFilter !== "__UNZONED__" && (
                <button
                  type="button"
                  data-testid="focus-zone-btn"
                  onClick={handleFocusSelectedZone}
                  title="Phóng to vào Zone đã chọn"
                  className="h-10 px-2.5 rounded-lg bg-surface border border-border hover:bg-canvas text-xs font-medium text-interactive inline-flex items-center gap-1 cursor-pointer"
                >
                  <Focus className="w-3.5 h-3.5" />
                  <span>Zoom Zone</span>
                </button>
              )}
            </div>

            {/* Gateway Filter */}
            <select
              data-testid="spatial-gateway-filter"
              aria-label="Lọc theo Gateway"
              value={selectedGatewayFilter}
              onChange={(e) => setSelectedGatewayFilter(e.target.value)}
              className="h-10 px-3 rounded-lg bg-surface border border-border text-xs font-medium text-text-primary cursor-pointer"
            >
              <option value="ALL">Gateway: Tất cả</option>
              {workspace?.gateway_placements.map((gp) => (
                <option key={gp.gateway_id} value={gp.gateway_id}>
                  {gp.gateway_id}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Tool Mode Switcher */}
            <div
              role="group"
              aria-label="Chế độ thao tác bản đồ"
              className="inline-flex flex-wrap items-center rounded-lg border border-border bg-canvas p-0.5"
            >
              <button
                type="button"
                data-testid="tool-mode-view"
                onClick={() => setToolMode("VIEW_NAVIGATE")}
                className={`h-9 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                  toolMode === "VIEW_NAVIGATE"
                    ? "bg-surface text-interactive font-semibold border border-border"
                    : "text-text-secondary hover:text-text-primary"
                }`}
              >
                <MousePointer2 className="w-3.5 h-3.5" />
                <span>Xem</span>
              </button>
              {canEditSpatial && (
                <>
                  <button
                    type="button"
                    data-testid="tool-mode-placement"
                    onClick={() => setToolMode("EDIT_PLACEMENT")}
                    className={`h-9 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                      toolMode === "EDIT_PLACEMENT"
                        ? "bg-surface text-interactive font-semibold border border-border"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    <Move className="w-3.5 h-3.5" />
                    <span>Đặt vị trí</span>
                  </button>
                  <button
                    type="button"
                    data-testid="tool-mode-zone"
                    onClick={() => {
                      setEditingZone(null);
                      setDraftZoneVertices([]);
                      setToolMode("ZONE_DRAW");
                    }}
                    className={`h-9 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                      toolMode === "ZONE_DRAW" || toolMode === "ZONE_EDIT"
                        ? "bg-surface text-interactive font-semibold border border-border"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    <Shapes className="w-3.5 h-3.5" />
                    <span>Vẽ/Sửa Zone</span>
                  </button>
                  <button
                    type="button"
                    data-testid="tool-mode-calibrate"
                    onClick={() => {
                      if (activeMap?.calibration && !calibPointA && !calibPointB) {
                        setCalibPointA(activeMap.calibration.point_a);
                        setCalibPointB(activeMap.calibration.point_b);
                      }
                      setToolMode("CALIBRATE");
                    }}
                    className={`h-9 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                      toolMode === "CALIBRATE"
                        ? "bg-surface text-interactive font-semibold border border-border"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    <span>Hiệu chuẩn</span>
                  </button>
                </>
              )}
              <button
                type="button"
                data-testid="tool-mode-measure"
                onClick={() => setToolMode("MEASURE")}
                className={`h-9 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                  toolMode === "MEASURE"
                    ? "bg-surface text-interactive font-semibold border border-border"
                    : "text-text-secondary hover:text-text-primary"
                }`}
              >
                <Ruler className="w-3.5 h-3.5" />
                <span>Thước đo</span>
              </button>
            </div>

            {/* Layer Manager Popover */}
            <LayerManagerPopover
              layers={layers}
              onToggleLayer={handleToggleLayer}
              onChangeOpacity={handleOpacityChange}
              onResetDefault={handleResetLayers}
              onToggleAll={handleToggleAllLayers}
            />
          </div>
        </section>

        {/* Placement Review Required Banner (after >0.5% AR Replace Image) */}
        {activeMap?.placement_review_required && (
          <div
            role="status"
            data-testid="placement-review-banner"
            className="p-3 rounded-lg border border-state-warning/50 bg-state-warning/10 flex flex-wrap items-center justify-between gap-2 text-xs text-text-primary"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-state-warning shrink-0" />
              <span>
                Ảnh nền bản đồ đã thay đổi tỷ lệ khung hình (&gt; 0.5%). Vui lòng rà soát lại vị trí
                Gateway/Node và hiệu chuẩn lại bản đồ.
              </span>
            </div>
            {canEditSpatial && (
              <button
                type="button"
                data-testid="ack-placement-review-btn"
                onClick={handleAcknowledgePlacementReview}
                className="h-8 px-3 rounded-md border border-border bg-surface hover:bg-canvas text-xs font-medium text-text-primary cursor-pointer"
              >
                Đã rà soát xong
              </button>
            )}
          </div>
        )}

        {/* STALE Calibration Warning Banner */}
        {activeMap?.calibration_status === "STALE" && (
          <div
            role="status"
            data-testid="stale-calibration-banner"
            className="p-3 rounded-lg border border-state-warning/50 bg-state-warning/10 flex flex-wrap items-center justify-between gap-2 text-xs text-text-primary"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-state-warning shrink-0" />
              <span>
                Hiệu chuẩn bản đồ đang ở trạng thái <strong>STALE</strong> sau khi thay ảnh nền.
                Khoảng cách 2D tạm ẩn (<code>—</code>) cho đến khi hiệu chuẩn lại.
              </span>
            </div>
            {canEditSpatial && (
              <button
                type="button"
                data-testid="stale-recalibrate-btn"
                onClick={() => setToolMode("CALIBRATE")}
                className="h-8 px-3 rounded-md bg-surface border border-border hover:bg-canvas text-xs font-medium text-interactive cursor-pointer"
              >
                Hiệu chuẩn lại ngay
              </button>
            )}
          </div>
        )}

        {/* Main Workspace: Empty State vs Active 7-Layer Split-Pane */}
        {!activeMap ? (
          <section className="card-zero-shadow p-10 text-center space-y-3">
            <MapIcon className="w-10 h-10 text-text-secondary mx-auto" />
            <h2 className="text-base font-semibold text-text-primary">
              Chưa có bản đồ mặt bằng nào
            </h2>
            <p className="text-xs text-text-secondary max-w-md mx-auto">
              Tải lên ảnh mặt bằng nhà máy/khu vực (PNG, JPEG hoặc WebP ≤ 15 MiB) để bắt đầu đặt
              Gateway, Node, vẽ Zone và phân tích tín hiệu RF.
            </p>
            {canEditSpatial && (
              <button
                type="button"
                data-testid="empty-upload-map-btn"
                onClick={() => setMapModalOpen(true)}
                className="h-10 px-4 rounded-lg bg-interactive text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>Tải lên bản đồ đầu tiên</span>
              </button>
            )}
          </section>
        ) : (
          <>
            {/* Contextual Calibration / Measurement Toolbar (WU-08) */}
            <CalibrationToolBar
              map={activeMap}
              toolMode={toolMode}
              role={role}
              isDemoMode={false}
              calibPointA={calibPointA}
              calibPointB={calibPointB}
              onChangeCalibPoints={(a, b) => {
                setCalibPointA(a);
                setCalibPointB(b);
              }}
              onSaveCalibration={handleSaveCalibration}
              onResetCalibration={handleResetCalibration}
              rulerPointA={rulerPointA}
              rulerPointB={rulerPointB}
              onClearRuler={() => {
                setRulerPointA(null);
                setRulerPointB(null);
              }}
              onExitTool={() => setToolMode("VIEW_NAVIGATE")}
            />

            {/* Contextual Zone Editor Panel (WU-08) */}
            <ZoneEditorModal
              isOpen={canEditSpatial && (toolMode === "ZONE_DRAW" || toolMode === "ZONE_EDIT")}
              editingZone={editingZone}
              existingZones={workspace?.zones ?? []}
              draftKind={draftZoneKind}
              draftVertices={draftZoneVertices}
              draftColor={draftZoneColor}
              onChangeDraftKind={setDraftZoneKind}
              onChangeDraftVertices={setDraftZoneVertices}
              onChangeDraftColor={setDraftZoneColor}
              onSaveZone={handleSaveZone}
              onDeleteZone={handleDeleteZone}
              onClose={() => {
                setEditingZone(null);
                setDraftZoneVertices([]);
                setToolMode("VIEW_NAVIGATE");
              }}
            />

            {/* Collapsible Co-Map Unplaced Devices Tray */}
            <UnplacedDevicesTray
              activeMap={activeMap}
              mapsById={mapsById}
              role={role}
              isDemoMode={false}
              allGateways={gateways}
              allNodes={nodes}
              allGatewayPlacements={allGatewayPlacements}
              activeMapNodePlacements={workspace?.node_placements ?? []}
              armedPlacement={armedPlacement}
              onArmPlacement={(target) => {
                setArmedPlacement(target);
                setToolMode("EDIT_PLACEMENT");
              }}
              onNodeClick={handleNodeNavigate}
              onSwitchMap={(mapId) => setSelectedMapId(mapId)}
            />

            {/* Split-Pane Core: 600px+16px+360px=976px @1280px | 720px+16px+400px=1136px @1440px */}
            <div className="flex flex-col lg:flex-row gap-4 w-full min-w-0 items-stretch">
              {/* Left/Center 7-Layer Map Canvas */}
              <div className="flex-1 min-w-0 card-zero-shadow p-2">
                <SpatialViewport
                  imageWidthPx={activeMap.image_width_px}
                  imageHeightPx={activeMap.image_height_px}
                  toolMode={toolMode}
                  frameOverride={frameOverride}
                  onFrameChange={setViewportFrame}
                  armedPlacementLabel={armedLabel}
                  onCancelArmedPlacement={() => setArmedPlacement(null)}
                  onCanvasClickNormalized={handleCanvasClickNormalized}
                  onCanvasMouseMoveNormalized={setCursorNormalized}
                  onCanvasDropDevice={(payload, pt) => {
                    handleDropOrClickPlace(payload, pt);
                  }}
                  hudBottomLeft={<ScaleBarHud frame={viewportFrame} map={activeMap} />}
                  layer01={
                    <BaseMapLayer
                      imageObjectUrl={imageObjectUrl}
                      mapName={activeMap.name}
                      visible={layers.L01.visible}
                      opacity={layers.L01.opacity}
                      loading={imageLoading}
                      error={imageError}
                    />
                  }
                  layer02={
                    <GridCalibrationLayer
                      map={activeMap}
                      visible={layers.L02.visible}
                      opacity={layers.L02.opacity}
                      viewportScale={viewportFrame.scale}
                      isCalibrating={toolMode === "CALIBRATE"}
                      calibPointA={calibPointA}
                      calibPointB={calibPointB}
                      isMeasuring={toolMode === "MEASURE"}
                      rulerPointA={rulerPointA}
                      rulerPointB={rulerPointB}
                      cursorNormalized={cursorNormalized}
                    />
                  }
                  layer03={
                    <ZonePolygonLayer
                      map={activeMap}
                      zones={workspace?.zones ?? []}
                      nodePlacements={workspace?.node_placements ?? []}
                      visible={layers.L03.visible}
                      opacity={layers.L03.opacity}
                      viewportScale={viewportFrame.scale}
                      toolMode={toolMode}
                      selectedZoneFilter={selectedZoneFilter}
                      editingZoneId={editingZone?.zone_id ?? null}
                      draftKind={draftZoneKind}
                      draftVertices={draftZoneVertices}
                      draftColor={draftZoneColor}
                      cursorNormalized={cursorNormalized}
                      alertZoneIds={liveAlertZoneIds}
                      onSelectZoneForEdit={(zone) => {
                        if (!canEditSpatial) return;
                        setEditingZone(zone);
                        setDraftZoneKind(zone.kind);
                        setDraftZoneColor(zone.color);
                        setDraftZoneVertices(zone.vertices.map((v) => ({ ...v })));
                        setToolMode("ZONE_EDIT");
                      }}
                    />
                  }
                  layer04={
                    <NetworkLinksLayer
                      map={activeMap}
                      gatewayPlacements={workspace?.gateway_placements ?? []}
                      nodePlacements={workspace?.node_placements ?? []}
                      visible={layers.L04.visible}
                      viewportScale={viewportFrame.scale}
                      frame={viewportFrame}
                      nodesByKey={nodesByKey}
                      showRfOverlay={layers.L07.visible}
                      activeLinkKeys={liveActiveLinkKeys}
                      dragPreview={dragPreview}
                      hoveredNodeKey={hoveredNodeKey}
                      selectedGatewayFilter={selectedGatewayFilter}
                      selectedZoneFilter={selectedZoneFilter}
                    />
                  }
                  layer05={
                    <DeviceMarkersLayer
                      mapId={activeMap.map_id}
                      frame={viewportFrame}
                      toolMode={toolMode}
                      role={role}
                      isDemoMode={false}
                      visible={layers.L05.visible}
                      gatewayPlacements={workspace?.gateway_placements ?? []}
                      nodePlacements={workspace?.node_placements ?? []}
                      gatewaysById={gatewaysById}
                      nodesByKey={nodesByKey}
                      hoveredNodeKey={hoveredNodeKey}
                      activeRxNodeKeys={activeRxNodeKeys}
                      activeGatewayIds={liveActiveGatewayIds}
                      selectedGatewayFilter={selectedGatewayFilter}
                      selectedZoneFilter={selectedZoneFilter}
                      onHoverNode={setHoveredNodeKey}
                      onDragPreviewChange={setDragPreview}
                      onNodeClick={handleNodeNavigate}
                      onGatewayClick={handleGatewayNavigate}
                      onCommitNodeDrag={(gwId, nodeId, pt, rev) => {
                        void commitNodePlacement(gwId, nodeId, pt, rev);
                      }}
                      onCommitGatewayDrag={(gwId, pt, rev) => {
                        void commitGatewayPlacement(gwId, pt, rev, false);
                      }}
                    />
                  }
                  layer06={
                    <SignalAlertLayer
                      map={activeMap}
                      visible={layers.L06.visible}
                      viewportScale={viewportFrame.scale}
                      frame={viewportFrame}
                      gatewayPlacements={workspace?.gateway_placements ?? []}
                      nodePlacements={workspace?.node_placements ?? []}
                      activeWaves={activeWaves}
                      dragPreview={dragPreview}
                    />
                  }
                  layer07={
                    <RfQualityOverlayLayer
                      mapId={activeMap.map_id}
                      frame={viewportFrame}
                      visible={layers.L07.visible}
                      nodePlacements={workspace?.node_placements ?? []}
                      nodesByKey={nodesByKey}
                      hoveredNodeKey={hoveredNodeKey}
                      dragPreview={dragPreview}
                      selectedGatewayFilter={selectedGatewayFilter}
                      selectedZoneFilter={selectedZoneFilter}
                    />
                  }
                />
              </div>

              {/* Right-Hand 2-Line Network Node List Panel (360px @ 1280px / 400px @ 1440px) */}
              <NetworkNodeListPanel
                map={activeMap}
                gatewayPlacements={workspace?.gateway_placements ?? []}
                nodePlacements={workspace?.node_placements ?? []}
                nodesByKey={nodesByKey}
                selectedGatewayFilter={selectedGatewayFilter}
                selectedZoneFilter={selectedZoneFilter}
                hoveredNodeKey={hoveredNodeKey}
                activeRxNodeKeys={activeRxNodeKeys}
                onHoverNode={setHoveredNodeKey}
                onFocusNode={handleFocusNode}
                onNodeClick={handleNodeNavigate}
              />
            </div>

            {/* Collapsible Pure-SVG RF Analytics & Provenance Export Card (WU-09) */}
            <RfAnalyticsPanel
              map={activeMap}
              zones={workspace?.zones ?? []}
              gatewayPlacements={workspace?.gateway_placements ?? []}
              nodePlacements={workspace?.node_placements ?? []}
              nodes={nodes}
              selectedGatewayFilter={selectedGatewayFilter}
              selectedZoneFilter={selectedZoneFilter}
              isDemoMode={false}
              onNodeClick={handleNodeNavigate}
            />
          </>
        )}

        {/* Fullscreen Live Presentation & Isolated Client-Side Demo Overlay (WU-09) */}
        {(() => {
          const presMap = isDemoActive && demoState ? demoState.map : activeMap;
          if (!presentationOpen || !presMap) return null;
          const presZones = isDemoActive && demoState ? demoState.zones : workspace?.zones ?? [];
          const presGws =
            isDemoActive && demoState
              ? demoState.gateway_placements
              : workspace?.gateway_placements ?? [];
          const presNodePlacements =
            isDemoActive && demoState
              ? demoState.node_placements
              : workspace?.node_placements ?? [];
          const presNodesByKey = isDemoActive ? demoNodesByKey : nodesByKey;
          const presWaves = isDemoActive && demoState ? demoState.active_waves : activeWaves;
          const presRxKeys = isDemoActive ? demoRxNodeKeys : activeRxNodeKeys;
          const presActiveLinkKeys = new Set(
            presWaves.map((w) => `${w.gatewayId}:${w.nodeId}`)
          );
          const presActiveGatewayIds = new Set(presWaves.map((w) => w.gatewayId));
          const presAlertZones = isDemoActive ? demoAlertZoneIds : liveAlertZoneIds;
          const presImgUrl =
            isDemoActive && (!imageObjectUrl || presMap.map_id === "demo-map-1")
              ? demoFloorplanUri
              : imageObjectUrl;

          return (
            <PresentationOverlay
              isOpen={presentationOpen}
              mode={presentationMode}
              mapName={presMap.name}
              connectionState={connectionState}
              demoScenario={demoState?.scenario ?? "SPARSE_ALERTS"}
              demoRunning={demoState?.running ?? false}
              onChangeMode={handleChangePresentationMode}
              onChangeDemoScenario={(scenario: DemoScenarioId) =>
                setDemoState(createDemoSimulationState(scenario, workspace, Date.now()))
              }
              onToggleDemoRunning={() =>
                setDemoState((prev) => (prev ? { ...prev, running: !prev.running } : prev))
              }
              onClose={() => {
                setPresentationOpen(false);
                if (typeof document !== "undefined" && document.fullscreenElement) {
                  void document.exitFullscreen?.().catch(() => {});
                }
              }}
              viewportNode={
                <SpatialViewport
                  imageWidthPx={presMap.image_width_px}
                  imageHeightPx={presMap.image_height_px}
                  toolMode="PRESENTATION"
                  frameOverride={frameOverride}
                  onFrameChange={setViewportFrame}
                  heightClassName="h-full min-h-[480px]"
                  hudBottomLeft={<ScaleBarHud frame={viewportFrame} map={presMap} />}
                  layer01={
                    <BaseMapLayer
                      imageObjectUrl={presImgUrl}
                      mapName={presMap.name}
                      visible={layers.L01.visible}
                      opacity={layers.L01.opacity}
                    />
                  }
                  layer02={
                    <GridCalibrationLayer
                      map={presMap}
                      visible={layers.L02.visible}
                      opacity={layers.L02.opacity}
                      viewportScale={viewportFrame.scale}
                      isCalibrating={false}
                      calibPointA={null}
                      calibPointB={null}
                      isMeasuring={false}
                      rulerPointA={null}
                      rulerPointB={null}
                      cursorNormalized={null}
                    />
                  }
                  layer03={
                    <ZonePolygonLayer
                      map={presMap}
                      zones={presZones}
                      nodePlacements={presNodePlacements}
                      visible={layers.L03.visible}
                      opacity={layers.L03.opacity}
                      viewportScale={viewportFrame.scale}
                      toolMode="PRESENTATION"
                      selectedZoneFilter="ALL"
                      editingZoneId={null}
                      draftKind="RECTANGLE"
                      draftVertices={[]}
                      draftColor="#2563EB"
                      cursorNormalized={null}
                      alertZoneIds={presAlertZones}
                    />
                  }
                  layer04={
                    <NetworkLinksLayer
                      map={presMap}
                      gatewayPlacements={presGws}
                      nodePlacements={presNodePlacements}
                      visible={layers.L04.visible}
                      viewportScale={viewportFrame.scale}
                      frame={viewportFrame}
                      nodesByKey={presNodesByKey}
                      showRfOverlay={layers.L07.visible}
                      activeLinkKeys={presActiveLinkKeys}
                      hoveredNodeKey={hoveredNodeKey}
                    />
                  }
                  layer05={
                    <DeviceMarkersLayer
                      mapId={presMap.map_id}
                      frame={viewportFrame}
                      toolMode="PRESENTATION"
                      role={role}
                      isDemoMode={isDemoActive}
                      visible={layers.L05.visible}
                      gatewayPlacements={presGws}
                      nodePlacements={presNodePlacements}
                      gatewaysById={gatewaysById}
                      nodesByKey={presNodesByKey}
                      hoveredNodeKey={hoveredNodeKey}
                      activeRxNodeKeys={presRxKeys}
                      activeGatewayIds={presActiveGatewayIds}
                      onHoverNode={setHoveredNodeKey}
                      onNodeClick={(gwId, nodeId) => {
                        if (isDemoActive) {
                          notify(
                            `[Demo] Node ${gwId} · ${formatNodeCode(nodeId)} (chế độ mô phỏng chỉ đọc)`
                          );
                          return;
                        }
                        setPresentationOpen(false);
                        handleNodeNavigate(gwId, nodeId);
                      }}
                      onGatewayClick={(gwId) => {
                        if (isDemoActive) return;
                        setPresentationOpen(false);
                        handleGatewayNavigate(gwId);
                      }}
                      onCommitNodeDrag={() => {}}
                      onCommitGatewayDrag={() => {}}
                    />
                  }
                  layer06={
                    <SignalAlertLayer
                      map={presMap}
                      visible={layers.L06.visible}
                      viewportScale={viewportFrame.scale}
                      frame={viewportFrame}
                      gatewayPlacements={presGws}
                      nodePlacements={presNodePlacements}
                      activeWaves={presWaves}
                    />
                  }
                  layer07={
                    <RfQualityOverlayLayer
                      mapId={presMap.map_id}
                      frame={viewportFrame}
                      visible={layers.L07.visible}
                      nodePlacements={presNodePlacements}
                      nodesByKey={presNodesByKey}
                      hoveredNodeKey={hoveredNodeKey}
                    />
                  }
                />
              }
              nodeListNode={
                <NetworkNodeListPanel
                  map={presMap}
                  gatewayPlacements={presGws}
                  nodePlacements={presNodePlacements}
                  nodesByKey={presNodesByKey}
                  selectedGatewayFilter="ALL"
                  selectedZoneFilter="ALL"
                  hoveredNodeKey={hoveredNodeKey}
                  activeRxNodeKeys={presRxKeys}
                  onHoverNode={setHoveredNodeKey}
                  onFocusNode={handleFocusNode}
                  maxHeightClassName="h-full"
                  onNodeClick={(gwId, nodeId) => {
                    if (isDemoActive) {
                      notify(
                        `[Demo] Node ${gwId} · ${formatNodeCode(nodeId)} (chế độ mô phỏng chỉ đọc)`
                      );
                      return;
                    }
                    setPresentationOpen(false);
                    handleNodeNavigate(gwId, nodeId);
                  }}
                />
              }
            />
          );
        })()}

        {/* Modals */}
        <MapManagementModal
          isOpen={mapModalOpen}
          onClose={() => setMapModalOpen(false)}
          role={role}
          isDemoMode={false}
          maps={maps}
          activeMap={activeMap}
          onMapCreated={(created) => {
            setMaps((prev) => [created, ...prev]);
            setSelectedMapId(created.map_id);
            void refreshAll(created.map_id);
          }}
          onMapUpdated={(updated) => {
            setMaps((prev) => prev.map((m) => (m.map_id === updated.map_id ? updated : m)));
            if (activeMap?.map_id === updated.map_id) {
              setWorkspace((prev) => (prev ? { ...prev, map: updated } : prev));
            }
          }}
          onMapDeleted={(deletedId) => {
            const remaining = maps.filter((m) => m.map_id !== deletedId);
            setMaps(remaining);
            const nextId = remaining.find((m) => m.status === "ACTIVE")?.map_id ?? remaining[0]?.map_id ?? "";
            setSelectedMapId(nextId);
            void refreshAll(nextId);
          }}
          onNotify={(msg) => notify(msg, "info")}
        />

        <GatewayRelocateConfirmModal
          request={relocateRequest}
          busy={relocateBusy}
          onCancel={() => setRelocateRequest(null)}
          onConfirm={() => {
            void handleConfirmRelocateOrUnassign();
          }}
        />

        {/* Floating Zero-Shadow Toast */}
        {toast && (
          <div
            role="status"
            aria-live="polite"
            data-testid="spatial-toast"
            className={`fixed bottom-6 right-6 z-[120] card-zero-shadow px-4 py-3 text-xs font-medium flex items-center gap-2 max-w-md ${
              toast.kind === "error"
                ? "border-state-critical text-state-critical"
                : "border-interactive text-text-primary"
            }`}
          >
            {toast.kind === "error" ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-interactive shrink-0" />
            )}
            <span>{toast.message}</span>
          </div>
        )}
      </div>
    </AppShell>
  );
}
