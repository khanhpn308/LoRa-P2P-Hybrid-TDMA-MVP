"use client";

import React, { useState, useEffect, use, useMemo, useRef, useCallback, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { getNode, deleteNode } from "@/lib/api/nodes";
import { parseGatewayIdQuery } from "@/lib/spatial/navigation";
import {
  getAlerts,
  getAllAlerts,
  reconcileAlertPageUpdates,
  buildSeenAlertIdSet,
  DEFAULT_ALERT_PAGE_LIMIT,
  DEFAULT_MAX_FETCHED_ALERTS,
  resolveAlertTimeRangeFrom,
  isAlertTimestampInRange,
  formatAlertCountLabel,
  ALERT_TIME_RANGE_LABELS,
  type AlertTimeRange,
  type ListAlertsParams,
} from "@/lib/api/alerts";
import { useAuth } from "@/lib/auth/AuthContext";
import { useRealtime } from "@/lib/realtime/RealtimeContext";
import { NodeRfQualityCard } from "@/components/rf/NodeRfQualityCard";
import { TimeSeriesChart, TimeSeriesPoint } from "@/components/charts/TimeSeriesChart";
import {
  WAITING_POLL_INTERVAL_MS,
  normalizeNodeStatus,
  getNodeStatusPresentation,
  parseNodeStatusChangedPayload,
  applyNodeStatusToDetail,
  isWaitingPollExhausted,
  shouldPollWaitingTick,
} from "@/components/nodes/nodeStatus";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Calendar,
  Cpu,
  Radio,
  Battery,
  AlertTriangle,
  CheckCircle2,
  Bell,
  Trash2,
} from "lucide-react";
import { NodeSummary, Alert, AlertSeverity, AlertAckStatus, AlertTriggeredPayload } from "@/types/api";

interface NodeDetailProps {
  params: Promise<{ id: string }>;
}

interface NodeDetailView extends NodeSummary {
  area: string;
  connected: boolean;
  operating: boolean;
  state: "NORMAL" | "FAULT" | "MAINTENANCE" | "OFFLINE";
  last_event_type: string;
  firmware_version: string;
}

interface AlertsSnapshot {
  gatewayId: string;
  timeRange: AlertTimeRange;
  totalCount: number | null;
  latestAlertId: string | null;
  loadedCount: number;
}

const MAX_CLIENT_ALERTS = DEFAULT_MAX_FETCHED_ALERTS;
const LOG_PAGE_SIZE = 50;
const MAX_SEEN_ALERT_IDS = 2500;

function NodeDetailContent({ params }: { params: Promise<{ id: string }> }) {
  const unwrappedParams = use(params);
  const rawId = decodeURIComponent(unwrappedParams.id || "N-012");
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryGatewayId = parseGatewayIdQuery(searchParams.get("gateway_id"));
  const { role } = useAuth();
  const { subscribe, connectionState } = useRealtime();

  const [showDeleteModal, setShowDeleteModal] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const initialNode: NodeDetailView = {
    node_id: parseInt(rawId.replace(/\D/g, "") || "1", 10),
    gateway_id: queryGatewayId || "--",
    name: `Node ${rawId}`,
    area: "Khu vực cảm biến",
    connected: false,
    operating: false,
    state: "OFFLINE",
    last_event_type: "Chưa có sự kiện",
    last_seen_at: null,
    last_rssi_dbm: null,
    last_snr_db: null,
    last_rf_at: null,
    rf_age_seconds: null,
    rf_source: null,
    rf_stale: null,
    battery_mv: 3300,
    status: "OFFLINE",
    firmware_version: "ESP-IDF v6.1 · P2P CSMA/CAD",
  };

  const [node, setNode] = useState<NodeDetailView>(initialNode);
  const [events, setEvents] = useState<Alert[]>([]);
  const [totalEvents, setTotalEvents] = useState<number>(0);
  const [selectedTimeRange, setSelectedTimeRange] = useState<AlertTimeRange>("all");
  const [logPage, setLogPage] = useState<number>(1);

  const nodeRef = useRef<NodeDetailView>(initialNode);
  useEffect(() => {
    nodeRef.current = node;
  }, [node]);

  // Synchronize node identity immediately when ?gateway_id= changes on the same [id] route
  useEffect(() => {
    const nextGw = queryGatewayId || "--";
    if (queryGatewayId && nodeRef.current.gateway_id !== nextGw) {
      const updated = { ...nodeRef.current, gateway_id: nextGw };
      nodeRef.current = updated;
      setNode(updated);
    }
  }, [queryGatewayId]);

  const selectedTimeRangeRef = useRef<AlertTimeRange>("all");
  const prevTimeRangeRef = useRef<AlertTimeRange>("all");
  const seenAlertIdsRef = useRef<Set<string>>(new Set());
  const alertsSnapshotRef = useRef<AlertsSnapshot | null>(null);
  const alertsAbortControllerRef = useRef<AbortController | null>(null);
  const alertsRequestSeqRef = useRef<number>(0);

  const inFlightRef = useRef<boolean>(false);
  const trailingRefreshRequestedRef = useRef<boolean>(false);
  const trailingRefreshAlertsRef = useRef<boolean>(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const loadNodeAlerts = useCallback(
    async (
      resolvedGwId: string | undefined,
      timeRange: AlertTimeRange,
      options?: { silent?: boolean }
    ) => {
      const silent = options?.silent ?? false;
      alertsAbortControllerRef.current?.abort();
      const ac = new AbortController();
      alertsAbortControllerRef.current = ac;
      const reqSeq = ++alertsRequestSeqRef.current;

      const numId = parseInt(rawId.replace(/\D/g, "") || "1", 10);
      const baseParams: Omit<ListAlertsParams, "cursor"> = {
        node_id: numId,
        limit: DEFAULT_ALERT_PAGE_LIMIT,
      };
      const trimmedGwId = resolvedGwId?.trim();
      const normalizedGwId = trimmedGwId && trimmedGwId !== "--" ? trimmedGwId : "";
      if (normalizedGwId) {
        baseParams.gateway_id = normalizedGwId;
      }
      const fromIso = resolveAlertTimeRangeFrom(timeRange);
      if (fromIso) {
        baseParams.from = fromIso;
      }

      try {
        const firstPage = await getAlerts(baseParams, { signal: ac.signal });
        if (
          !isMountedRef.current ||
          ac.signal.aborted ||
          reqSeq !== alertsRequestSeqRef.current
        ) {
          return;
        }

        const firstItems = Array.isArray(firstPage?.items) ? firstPage.items : [];
        const backendTotal =
          typeof firstPage?.total_count === "number" &&
          Number.isFinite(firstPage.total_count) &&
          firstPage.total_count >= 0
            ? Math.floor(firstPage.total_count)
            : null;
        const firstLatestAlertId = firstItems[0]?.alert_id ?? null;
        const hasMorePages =
          typeof firstPage?.next_cursor === "string" &&
          firstPage.next_cursor.trim().length > 0;

        const snap = alertsSnapshotRef.current;
        if (
          silent &&
          hasMorePages &&
          snap !== null &&
          backendTotal !== null &&
          snap.gatewayId === normalizedGwId &&
          snap.timeRange === timeRange &&
          snap.totalCount === backendTotal &&
          snap.latestAlertId === firstLatestAlertId &&
          snap.loadedCount >= Math.min(backendTotal, MAX_CLIENT_ALERTS)
        ) {
          if (firstItems.length > 0) {
            setEvents((prev) => reconcileAlertPageUpdates(prev, firstItems));
          }
          return;
        }

        const collection = await getAllAlerts(baseParams, {
          signal: ac.signal,
          pageSize: DEFAULT_ALERT_PAGE_LIMIT,
          maxItems: MAX_CLIENT_ALERTS,
          firstPage,
        });
        if (
          !isMountedRef.current ||
          ac.signal.aborted ||
          reqSeq !== alertsRequestSeqRef.current
        ) {
          return;
        }

        const items = collection.items;
        const nextTotal = collection.total_count;

        seenAlertIdsRef.current = buildSeenAlertIdSet(items, MAX_SEEN_ALERT_IDS);
        alertsSnapshotRef.current = {
          gatewayId: normalizedGwId,
          timeRange,
          totalCount: backendTotal,
          latestAlertId: items[0]?.alert_id ?? null,
          loadedCount: items.length,
        };
        setEvents(items);
        setTotalEvents(nextTotal);
      } catch {
        if (
          !isMountedRef.current ||
          ac.signal.aborted ||
          reqSeq !== alertsRequestSeqRef.current
        ) {
          return;
        }
        if (!silent) {
          alertsSnapshotRef.current = null;
          seenAlertIdsRef.current = new Set();
          setEvents([]);
          setTotalEvents(0);
        }
      }
    },
    [rawId]
  );

  const loadRealNode = useCallback(
    async (options?: { silent?: boolean; refreshAlerts?: boolean }) => {
      const silent = options?.silent ?? false;
      const refreshAlerts = options?.refreshAlerts ?? true;

      if (inFlightRef.current) {
        trailingRefreshRequestedRef.current = true;
        if (refreshAlerts) {
          trailingRefreshAlertsRef.current = true;
        }
        return;
      }
      inFlightRef.current = true;

      abortControllerRef.current?.abort();
      const ac = new AbortController();
      abortControllerRef.current = ac;

      const currentGwId = queryGatewayId || nodeRef.current.gateway_id;
      const effectiveGwId = currentGwId && currentGwId !== "--" ? currentGwId.trim() : undefined;

      try {
        const realNode = await getNode(rawId, {
          gatewayId: effectiveGwId,
          signal: ac.signal,
        });

        if (!isMountedRef.current || ac.signal.aborted) return;

        let resolvedGwId = effectiveGwId || "";
        if (realNode) {
          resolvedGwId = realNode.gateway_id || resolvedGwId;
          const normalizedStatus = normalizeNodeStatus(realNode.status);
          const pres = getNodeStatusPresentation(normalizedStatus);
          setNode((prev) => ({
            ...prev,
            node_id: realNode.node_id,
            gateway_id: realNode.gateway_id,
            name: realNode.name || prev.name,
            last_seen_at: realNode.last_seen_at,
            last_rssi_dbm: realNode.last_rssi_dbm !== undefined ? realNode.last_rssi_dbm : prev.last_rssi_dbm,
            last_snr_db: realNode.last_snr_db !== undefined ? realNode.last_snr_db : prev.last_snr_db,
            last_rf_at: realNode.last_rf_at !== undefined ? realNode.last_rf_at : prev.last_rf_at,
            rf_age_seconds: realNode.rf_age_seconds !== undefined ? realNode.rf_age_seconds : prev.rf_age_seconds,
            rf_source: realNode.rf_source !== undefined ? realNode.rf_source : prev.rf_source,
            rf_stale: realNode.rf_stale !== undefined ? realNode.rf_stale : prev.rf_stale,
            status: normalizedStatus,
            connected: pres.connected,
            operating: pres.operating,
            state: pres.state,
          }));
        } else {
          // Backend returned null or failed fetch; mark stale if mounted and not aborted
          setNode((prev) => ({
            ...prev,
            rf_stale: true,
          }));
        }

        if (refreshAlerts) {
          await loadNodeAlerts(resolvedGwId, selectedTimeRangeRef.current, { silent });
        }
      } catch {
        // On network/API failure, preserve last known values as stale; do not mark online
        if (isMountedRef.current && !ac.signal.aborted) {
          setNode((prev) => ({
            ...prev,
            rf_stale: true,
          }));
        }
      } finally {
        inFlightRef.current = false;
        if (trailingRefreshRequestedRef.current && isMountedRef.current) {
          const shouldRefreshAlerts = trailingRefreshAlertsRef.current;
          trailingRefreshRequestedRef.current = false;
          trailingRefreshAlertsRef.current = false;
          loadRealNode({ silent: true, refreshAlerts: shouldRefreshAlerts });
        }
      }
    },
    [rawId, queryGatewayId, loadNodeAlerts]
  );

  // Initial load and bounded 30s polling when page is visible
  useEffect(() => {
    isMountedRef.current = true;
    loadRealNode({ silent: false, refreshAlerts: true });

    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        loadRealNode({ silent: true, refreshAlerts: true });
      }
    }, 30_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        loadRealNode({ silent: true, refreshAlerts: true });
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      isMountedRef.current = false;
      trailingRefreshRequestedRef.current = false;
      trailingRefreshAlertsRef.current = false;
      clearInterval(timer);
      abortControllerRef.current?.abort();
      alertsAbortControllerRef.current?.abort();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [loadRealNode]);

  // Reload alerts from Backend whenever the user changes the selected time range
  useEffect(() => {
    selectedTimeRangeRef.current = selectedTimeRange;
    if (prevTimeRangeRef.current === selectedTimeRange) {
      return;
    }
    prevTimeRangeRef.current = selectedTimeRange;
    const currentGwId = queryGatewayId || nodeRef.current.gateway_id;
    const effectiveGwId = currentGwId && currentGwId !== "--" ? currentGwId.trim() : undefined;
    loadNodeAlerts(effectiveGwId, selectedTimeRange, { silent: false });
  }, [selectedTimeRange, queryGatewayId, loadNodeAlerts]);

  // Reconnect reconciliation: when WebSocket reconnects, refresh node metrics and alerts
  const prevConnStateRef = useRef<string>(connectionState);
  useEffect(() => {
    if (prevConnStateRef.current !== "CONNECTED" && connectionState === "CONNECTED") {
      loadRealNode({ silent: true, refreshAlerts: true });
    }
    prevConnStateRef.current = connectionState;
  }, [connectionState, loadRealNode]);

  // Bounded WAITING fallback polling (every 2.5s while visible, capped at 40s / 16 attempts)
  const isWaiting = node.status === "WAITING";
  useEffect(() => {
    if (!isWaiting) return;

    const startedAt = Date.now();
    let attempts = 0;

    const timer = setInterval(() => {
      const elapsedMs = Date.now() - startedAt;
      if (isWaitingPollExhausted(elapsedMs, attempts)) {
        clearInterval(timer);
        return;
      }
      const isVisible = typeof document === "undefined" || document.visibilityState === "visible";
      if (!shouldPollWaitingTick({ hasWaiting: true, isVisible, elapsedMs, attempts })) {
        return;
      }
      attempts += 1;
      void loadRealNode({ silent: true, refreshAlerts: false });
    }, WAITING_POLL_INTERVAL_MS);

    return () => {
      clearInterval(timer);
    };
  }, [isWaiting, loadRealNode]);

  // Realtime subscription: strict identity match (node_id + gateway_id), trigger REST refresh
  useEffect(() => {
    const unsubscribe = subscribe((envelope) => {
      if (envelope.type === "ALERT_TRIGGERED") {
        const payload = envelope.payload as AlertTriggeredPayload;
        const currentNumId = parseInt(rawId.replace(/\D/g, "") || "1", 10);
        const currentGwId = nodeRef.current.gateway_id;
        const matchesGateway = !currentGwId || currentGwId === "--" || currentGwId === payload.gateway_id;

        if (payload.node_id === currentNumId && matchesGateway) {
          const alertId = String(payload.alert_id);
          const now = new Date();
          const nowIso = now.toISOString();
          const effectiveTimestamp =
            payload.triggered_at && !Number.isNaN(Date.parse(payload.triggered_at))
              ? payload.triggered_at
              : nowIso;
          if (
            !seenAlertIdsRef.current.has(alertId) &&
            isAlertTimestampInRange(effectiveTimestamp, selectedTimeRangeRef.current, now)
          ) {
            seenAlertIdsRef.current.add(alertId);
            while (seenAlertIdsRef.current.size > MAX_SEEN_ALERT_IDS) {
              const oldest = seenAlertIdsRef.current.values().next().value;
              if (oldest === undefined) break;
              seenAlertIdsRef.current.delete(oldest);
            }
            const newAlert: Alert = {
              alert_id: alertId,
              node_id: payload.node_id,
              gateway_id: payload.gateway_id,
              event_ref: payload.event_ref || 0,
              event_code: payload.event_code,
              event_value: payload.event_value,
              severity: payload.severity,
              ack_status: "UNACKNOWLEDGED",
              triggered_at: effectiveTimestamp,
              received_at: effectiveTimestamp,
              acked_at: null,
            };
            setEvents((prev) => [newAlert, ...prev].slice(0, MAX_CLIENT_ALERTS));
            setTotalEvents((prev) => prev + 1);
            if (
              alertsSnapshotRef.current &&
              alertsSnapshotRef.current.timeRange === selectedTimeRangeRef.current
            ) {
              const prevSnap = alertsSnapshotRef.current;
              alertsSnapshotRef.current = {
                ...prevSnap,
                totalCount:
                  prevSnap.totalCount !== null ? prevSnap.totalCount + 1 : null,
                latestAlertId: alertId,
                loadedCount: Math.min(prevSnap.loadedCount + 1, MAX_CLIENT_ALERTS),
              };
            }
          }
          setNode((prev) => ({
            ...prev,
            status: "ONLINE",
            connected: true,
            operating: true,
            state: "NORMAL",
            last_seen_at: null,
            last_event_type: `Mã ${payload.event_code} (Giá trị: ${payload.event_value})`,
          }));
          // Trigger bounded REST refresh for latest RF quality without racing optimistic +1
          loadRealNode({ silent: true, refreshAlerts: false });
        }
      } else if (envelope.type === "NODE_STATUS_CHANGED") {
        const payload = parseNodeStatusChangedPayload(envelope.payload);
        if (!payload) return;
        const matchCheck = applyNodeStatusToDetail(nodeRef.current, payload);
        if (!matchCheck.matched) return;
        setNode((prev) => applyNodeStatusToDetail(prev, payload).node);
        if (payload.status === "ONLINE") {
          void loadRealNode({ silent: true, refreshAlerts: true });
        } else if (inFlightRef.current) {
          trailingRefreshRequestedRef.current = true;
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [rawId, subscribe, loadRealNode]);

  const chartData: TimeSeriesPoint[] = useMemo(() => {
    return events.map((ev) => ({
      id: ev.alert_id,
      timestamp: ev.triggered_at || ev.received_at,
      value: ev.event_value,
      code: ev.event_code,
      name: ev.event_code === 1 ? "Báo động nút nhấn (0x01)" : `Sự kiện 0x${ev.event_code.toString(16).padStart(2, "0").toUpperCase()}`,
      severity: ev.severity,
    }));
  }, [events]);

  const totalLogPages = Math.max(1, Math.ceil(events.length / LOG_PAGE_SIZE));
  const effectiveLogPage = Math.min(logPage, totalLogPages);
  const logStartIndex = (effectiveLogPage - 1) * LOG_PAGE_SIZE;
  const paginatedEvents = useMemo(
    () => events.slice(logStartIndex, logStartIndex + LOG_PAGE_SIZE),
    [events, logStartIndex]
  );

  const getSeverityBadge = (severity: AlertSeverity) => {
    switch (severity) {
      case "P0_EMERGENCY":
        return "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/20";
      case "P1_HIGH":
        return "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20";
      case "P2_MEDIUM":
        return "bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/20";
      default:
        return "bg-slate-500/10 text-slate-700 dark:text-slate-400 border-slate-500/20";
    }
  };

  const getAckBadge = (status: AlertAckStatus) => {
    if (status === "ACKNOWLEDGED") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
          <CheckCircle2 className="w-3 h-3" />
          <span>Đã xác nhận</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20">
        <Bell className="w-3 h-3 animate-pulse" />
        <span>Chưa xác nhận</span>
      </span>
    );
  };

  const handleConfirmDelete = async () => {
    if (role !== "ADMIN") return;
    try {
      setIsDeleting(true);
      const effectiveGwId =
        queryGatewayId || (node.gateway_id && node.gateway_id !== "--" ? node.gateway_id : undefined);
      await deleteNode(node.node_id, effectiveGwId);
      setToastMessage(`Đã xóa thành công Node [${rawId}]. Đang chuyển hướng...`);
      setShowDeleteModal(false);
      setTimeout(() => {
        router.push("/nodes");
      }, 1000);
    } catch (err) {
      setToastMessage(`Lỗi khi xóa Node: ${err instanceof Error ? err.message : "Thất bại"}`);
    } finally {
      setIsDeleting(false);
    }
  };

  const statusPresentation = getNodeStatusPresentation(normalizeNodeStatus(node.status));

  return (
    <AppShell activeRoute="nodes">
      {/* Breadcrumb Navigation */}
      <div className="flex flex-col gap-1 mb-5">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-text-secondary">
          <button
            type="button"
            onClick={() => router.push("/nodes")}
            className="flex items-center gap-1 hover:text-interactive transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Quản lý</span>
          </button>
          <ChevronRight className="w-3.5 h-3.5 text-text-secondary/60" />
          <Link href="/nodes" className="hover:text-interactive transition-colors">
            Node
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-text-secondary/60" />
          <span className="font-mono font-medium text-text-primary">{rawId}</span>
        </nav>

        {/* Top Header & Identity */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold font-mono text-text-primary tracking-tight">
              Node {rawId}
            </h1>
            <span className="text-base text-text-secondary font-medium">
              — {node.name || `Node ${node.node_id}`}
            </span>

            {/* Status Badges */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="px-2.5 py-1 rounded-md bg-canvas border border-border text-text-secondary font-medium">
                Gateway: <strong className="font-mono text-text-primary">{node.gateway_id}</strong>
              </span>
              <span className="px-2.5 py-1 rounded-md bg-canvas border border-border text-text-secondary font-medium">
                Khu vực: <strong className="text-text-primary">{node.area}</strong>
              </span>

              {statusPresentation.tone === "connected" && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-state-connected font-medium">
                  <span className="w-2 h-2 rounded-full bg-state-connected" />
                  Kết nối: {statusPresentation.connectionLabel}
                </span>
              )}
              {statusPresentation.tone === "waiting" && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-400 font-medium">
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                  Kết nối: {statusPresentation.connectionLabel}
                </span>
              )}
              {statusPresentation.tone === "handshake_fail" && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-400 font-medium">
                  <span className="w-2 h-2 rounded-full bg-rose-600" />
                  Kết nối: {statusPresentation.connectionLabel}
                </span>
              )}
              {statusPresentation.tone === "disconnected" && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-state-critical font-medium">
                  <span className="w-2 h-2 rounded-full bg-state-critical" />
                  Kết nối: {statusPresentation.connectionLabel}
                </span>
              )}

              {statusPresentation.tone === "connected" && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-interactive font-medium">
                  <span className="w-2 h-2 rounded-full bg-interactive" />
                  Hoạt động: {statusPresentation.detailOperatingLabel}
                </span>
              )}
              {statusPresentation.tone === "waiting" && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-400 font-medium">
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                  Hoạt động: {statusPresentation.detailOperatingLabel}
                </span>
              )}
              {statusPresentation.tone !== "connected" && statusPresentation.tone !== "waiting" && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-canvas border border-border text-text-secondary font-medium">
                  <span className="w-2 h-2 rounded-full bg-text-secondary/60" />
                  Hoạt động: {statusPresentation.detailOperatingLabel}
                </span>
              )}
            </div>
          </div>

          {/* Action button for ADMIN (Issue #293) */}
          {role === "ADMIN" && (
            <button
              type="button"
              onClick={() => setShowDeleteModal(true)}
              title={`Xóa Node ${rawId}`}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold text-state-critical bg-state-critical/10 hover:bg-state-critical hover:text-white border border-state-critical/20 transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Xóa Node</span>
            </button>
          )}
        </div>
      </div>

      {/* 4 Standard Device Cards (Zero-Shadow Baseline, DESIGN.md §4) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {/* Card 1: Giao thức & Định danh */}
        <div className="bg-chrome rounded-lg p-5 border border-border flex flex-col justify-between">
          <div className="flex items-center justify-between text-text-secondary">
            <span className="text-xs font-medium">Giao thức MAC</span>
            <Cpu className="w-4 h-4 text-interactive" />
          </div>
          <div className="my-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-text-primary tracking-tight">
              P2P CSMA/CAD
            </span>
          </div>
          <div className="text-xs text-text-secondary font-mono">
            Node ID: #{node.node_id} (0x{node.node_id.toString(16).padStart(2, "0").toUpperCase()})
          </div>
        </div>

        {/* Card 2: Điện áp Pin */}
        <div className="bg-chrome rounded-lg p-5 border border-border flex flex-col justify-between">
          <div className="flex items-center justify-between text-text-secondary">
            <span className="text-xs font-medium">Điện áp Pin</span>
            <Battery className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="my-2">
            <span className="text-3xl font-semibold font-mono tabular-nums text-text-primary tracking-tight">
              {node.battery_mv !== null ? `${node.battery_mv}` : "N/A"}
            </span>
            <span className="text-sm font-medium text-text-secondary ml-1.5">mV</span>
          </div>
          <div className="text-xs text-text-secondary">
            {node.battery_mv && node.battery_mv > 3000 ? "Tình trạng: Tốt (>3.0V)" : "Tình trạng: Yếu (<3.0V)"}
          </div>
        </div>

        {/* Card 3: Chất lượng RF */}
        <NodeRfQualityCard
          lastRssiDbm={node.last_rssi_dbm}
          lastSnrDb={node.last_snr_db}
          rfSource={node.rf_source}
          rfAgeSeconds={node.rf_age_seconds}
          lastRfAt={node.last_rf_at}
          rfStale={node.rf_stale}
          status={node.status}
        />

        {/* Card 4: Tổng sự kiện thu nhận */}
        <div className="bg-chrome rounded-lg p-5 border border-border flex flex-col justify-between">
          <div className="flex items-center justify-between text-text-secondary">
            <span className="text-xs font-medium">Tổng sự kiện</span>
            <Radio className="w-4 h-4 text-text-secondary" />
          </div>
          <div className="my-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-text-primary">
              {totalEvents}
            </span>
          </div>
          <div className="text-xs text-text-secondary font-mono truncate">
            {totalEvents > 0
              ? `Bộ lọc: ${ALERT_TIME_RANGE_LABELS[selectedTimeRange]}`
              : `Chưa có sự kiện (${ALERT_TIME_RANGE_LABELS[selectedTimeRange]})`}
          </div>
        </div>
      </div>

      {/* Filter Toolbar for Node Events */}
      <section
        aria-label="Bộ lọc thời gian sự kiện"
        className="bg-surface border border-border rounded-lg p-3 shadow-none w-full mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded bg-interactive/10 text-interactive flex items-center justify-center shrink-0">
            <Calendar className="w-4 h-4" />
          </div>
          <div>
            <span className="text-sm font-semibold text-text-primary">Lọc thời gian</span>
            <span className="text-xs text-text-secondary ml-2">
              Khoanh vùng chuỗi sự kiện và nhật ký cảnh báo của node
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex items-center w-full sm:w-64">
            <div className="absolute left-3 text-text-secondary pointer-events-none">
              <Calendar className="w-4 h-4" />
            </div>
            <select
              id="node-filter-time"
              aria-label="Khoảng thời gian"
              value={selectedTimeRange}
              onChange={(e) => {
                setSelectedTimeRange(e.target.value as AlertTimeRange);
                setLogPage(1);
              }}
              className="w-full h-10 appearance-none bg-surface border border-border rounded-md pl-9 pr-8 text-sm text-text-primary font-medium focus:outline-none focus:border-interactive focus:ring-1 focus:ring-interactive cursor-pointer tabular-nums"
            >
              <option value="all">Tất cả thời gian</option>
              <option value="1h">1 giờ qua</option>
              <option value="4h">4 giờ qua</option>
              <option value="8h">8 giờ qua</option>
              <option value="12h">12 giờ qua</option>
              <option value="24h">24 giờ qua</option>
              <option value="today">Hôm nay</option>
              <option value="7d">7 ngày qua</option>
              <option value="30d">30 ngày qua</option>
            </select>
            <ChevronDown className="w-4 h-4 text-text-secondary absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>
        </div>
      </section>

      {/* Visual Time Series Event Chart */}
      <div className="mb-6">
        <TimeSeriesChart
          title="Biểu đồ sự kiện đo cảm biến theo thời gian"
          description={`Chuỗi dữ liệu thu nhận qua LoRa P2P từ Node #${node.node_id}`}
          data={chartData}
          totalCount={totalEvents}
          emptyMessage={
            selectedTimeRange === "all"
              ? "Chưa có dữ liệu sự kiện nào được ghi nhận cho thiết bị này."
              : "Không có dữ liệu sự kiện nào trong khoảng thời gian đã chọn."
          }
        />
      </div>

      {/* Discrete Event Logs Section (Event-Only V2 Architecture) */}
      <section className="bg-chrome rounded-lg border border-border overflow-hidden">
        <div className="p-5 pb-3 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-state-warning" />
            <div>
              <h2 className="text-base font-semibold text-text-primary">
                Nhật ký sự kiện cảnh báo (Event-Only V2 · UP_EVENT 0x41)
              </h2>
              <p className="text-xs text-text-secondary mt-0.5">
                Các sự kiện lỗi phát sinh từ nút cảm biến hiện trường, không giả định telemetry liên tục dạng sóng.
              </p>
            </div>
          </div>
          <span className="text-xs font-mono px-2 py-0.5 rounded bg-canvas border border-border text-text-secondary">
            {formatAlertCountLabel(events.length, totalEvents)}
          </span>
        </div>

        <div className="overflow-x-auto w-full">
          <table className="w-full text-left border-collapse table-fixed min-w-[720px]">
            <thead>
              <tr className="h-10 bg-canvas/60 border-b border-border text-[13px] font-medium text-text-secondary uppercase tracking-wider">
                <th scope="col" className="py-2.5 pl-6 pr-3 font-semibold" style={{ width: "15%" }}>
                  Mã sự kiện
                </th>
                <th scope="col" className="py-2.5 px-3 font-semibold" style={{ width: "20%" }}>
                  Thời điểm kích hoạt
                </th>
                <th scope="col" className="py-2.5 px-3 font-semibold" style={{ width: "20%" }}>
                  Mã vi phạm / Loại lỗi
                </th>
                <th scope="col" className="py-2.5 px-3 font-semibold" style={{ width: "15%" }}>
                  Mức độ
                </th>
                <th scope="col" className="py-2.5 px-3 font-semibold" style={{ width: "15%" }}>
                  Giá trị đo
                </th>
                <th scope="col" className="py-2.5 pr-6 pl-3 font-semibold" style={{ width: "15%" }}>
                  Trạng thái xác nhận
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-sm">
              {paginatedEvents.length === 0 ? (
                <tr>
                  <td colSpan={6} className="h-28 text-center text-text-secondary text-sm">
                    {selectedTimeRange === "all"
                      ? "Không có sự kiện cảnh báo bất thường nào được ghi nhận cho thiết bị này."
                      : "Không có sự kiện cảnh báo nào trong khoảng thời gian đã chọn."}
                  </td>
                </tr>
              ) : (
                paginatedEvents.map((ev) => (
                  <tr key={ev.alert_id} className="h-12 hover:bg-canvas/50 transition-colors">
                    <td className="pl-6 pr-3 py-2 font-mono tabular-nums text-text-primary font-medium">
                      #{ev.alert_id}
                    </td>
                    <td className="px-3 py-2 font-mono tabular-nums text-text-secondary text-xs">
                      {ev.triggered_at ? new Date(ev.triggered_at).toLocaleString("vi-VN") : "N/A"}
                    </td>
                    <td className="px-3 py-2 font-medium text-text-primary">
                      {ev.event_code === 1 ? "Báo động nút nhấn (0x01)" : `Sự kiện mã 0x${ev.event_code.toString(16).padStart(2, "0")}`}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`inline-block px-2 py-0.5 rounded text-xs font-semibold border ${getSeverityBadge(ev.severity)}`}>
                        {ev.severity}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono tabular-nums text-text-primary font-medium">
                      {ev.event_value}
                    </td>
                    <td className="pr-6 pl-3 py-2">
                      {getAckBadge(ev.ack_status)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {events.length > 0 && (
          <div className="min-h-12 border-t border-border px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-text-secondary bg-canvas/40">
            <span className="tabular-nums font-medium text-text-primary">
              {`${logStartIndex + 1}–${Math.min(
                logStartIndex + LOG_PAGE_SIZE,
                events.length
              )} / ${events.length} sự kiện`}
              {totalEvents > events.length && (
                <span className="text-text-secondary font-normal ml-1.5">
                  (tổng {totalEvents} trong bộ lọc)
                </span>
              )}
            </span>

            <div className="flex items-center gap-3">
              <span className="tabular-nums font-mono text-text-secondary">
                Trang {effectiveLogPage} / {totalLogPages}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={effectiveLogPage <= 1}
                  onClick={() =>
                    setLogPage((p) => Math.max(1, Math.min(p, totalLogPages) - 1))
                  }
                  className={`inline-flex items-center gap-1 px-2.5 h-8 rounded border border-border text-xs font-medium transition-colors ${
                    effectiveLogPage <= 1
                      ? "bg-surface opacity-40 cursor-not-allowed text-text-secondary"
                      : "bg-surface hover:bg-canvas text-text-primary cursor-pointer"
                  }`}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Trang trước</span>
                </button>
                <button
                  type="button"
                  disabled={effectiveLogPage >= totalLogPages}
                  onClick={() =>
                    setLogPage((p) =>
                      Math.min(totalLogPages, Math.min(p, totalLogPages) + 1)
                    )
                  }
                  className={`inline-flex items-center gap-1 px-2.5 h-8 rounded border border-border text-xs font-medium transition-colors ${
                    effectiveLogPage >= totalLogPages
                      ? "bg-surface opacity-40 cursor-not-allowed text-text-secondary"
                      : "bg-surface hover:bg-canvas text-text-primary cursor-pointer"
                  }`}
                >
                  <span>Trang sau</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Confirmation Modal for Safe Node Deletion (Issue #293) */}
      {showDeleteModal && role === "ADMIN" && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-node-detail-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
        >
          <div className="bg-surface border border-border rounded-xl shadow-none max-w-md w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-state-critical/10 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-state-critical" />
              </div>
              <div className="space-y-1">
                <h3 id="delete-node-detail-modal-title" className="text-base font-semibold text-text-primary">
                  Xác nhận xóa Node
                </h3>
                <p className="text-sm text-text-secondary">
                  Bạn có chắc chắn muốn xóa và gỡ bỏ node{" "}
                  <span className="font-mono text-interactive font-semibold">{rawId}</span> (Trạm{" "}
                  <span className="font-semibold text-text-primary">{node.gateway_id}</span>)?
                </p>
              </div>
            </div>

            <div className="p-3 bg-state-critical/5 border border-state-critical/20 rounded-lg text-xs text-state-critical space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> Cảnh báo rủi ro thiết bị:
              </div>
              <div>
                Hành động này sẽ ngắt kết nối, gỡ toàn bộ cấu hình node và thu hồi định danh thiết bị khỏi hệ thống.
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                onClick={() => setShowDeleteModal(false)}
                disabled={isDeleting}
                className="h-9 px-4 rounded-lg border border-border bg-canvas hover:bg-canvas/80 text-text-secondary text-xs font-medium transition-colors cursor-pointer"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                className="h-9 px-4 rounded-lg bg-state-critical hover:bg-state-critical/90 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer flex items-center gap-2 disabled:opacity-50"
              >
                {isDeleting ? "Đang xóa..." : "Xác nhận xóa"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Context-Aware Feedback Toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-3 bg-surface border border-interactive text-text-primary text-xs font-medium rounded-lg shadow-lg"
        >
          <CheckCircle2 className="w-4 h-4 text-interactive shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}
    </AppShell>
  );
}

export default function NodeDetailPage({ params }: NodeDetailProps) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-canvas">
          <div className="flex items-center gap-3 text-text-secondary text-sm">
            <div className="w-5 h-5 border-2 border-interactive border-t-transparent rounded-full animate-spin" />
            <span>Đang tải thông tin chi tiết Node...</span>
          </div>
        </div>
      }
    >
      <NodeDetailContent params={params} />
    </Suspense>
  );
}
