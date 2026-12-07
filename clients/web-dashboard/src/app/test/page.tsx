"use client";

import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  FlaskConical,
  ShieldAlert,
  ChevronDown,
  Search,
  Play,
  Square,
  Download,
  Clock,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  X,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import type { NavItemKey } from "@/components/layout/Sidebar";
import { useAuth } from "@/lib/auth/AuthContext";
import type {
  NodeSummary,
  TestModeNodeTarget,
  TestModeStatusResponse,
} from "@/types/api";
import { getNodes } from "@/lib/api/nodes.ts";
import {
  startTestMode,
  stopTestMode,
  getTestModeStatus,
  computeTestDurationSeconds,
  filterTestNodes,
  formatSignal,
  formatCompletionRate,
  buildTestResultsCsv,
  TEST_MAX_SECONDS_PER_PACKET,
  TEST_EXPECTED_PACKETS_PER_NODE,
  TEST_SESSION_DURATION_SECONDS,
} from "@/lib/api/test_mode.ts";
import { ApiClientError } from "@/lib/api/client.ts";

function makeNodeKey(gatewayId: string, nodeId: number): string {
  return `${gatewayId}::${nodeId}`;
}

function computeClampedRemainingSeconds(
  remainingSeconds: number,
  durationSeconds: number
): number {
  const safeRemaining = Number.isFinite(remainingSeconds) ? remainingSeconds : 0;
  const safeDuration = Number.isFinite(durationSeconds) ? Math.max(0, durationSeconds) : 0;
  return Math.min(Math.max(0, safeRemaining), safeDuration);
}

function computeRemainingFromDeadline(
  deadlineMs: number | null,
  nowMs: number = Date.now()
): number {
  if (deadlineMs === null || !Number.isFinite(deadlineMs)) {
    return 0;
  }
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
}

export default function AdminTestModePage() {
  const router = useRouter();
  const { role, isLoading } = useAuth();

  const [activeRoute, setActiveRoute] = useState<NavItemKey>("test");
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [loadingNodes, setLoadingNodes] = useState<boolean>(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [session, setSession] = useState<TestModeStatusResponse | null>(null);
  const [countdownSeconds, setCountdownSeconds] = useState<number>(0);
  const [isStarting, setIsStarting] = useState<boolean>(false);
  const [isStopping, setIsStopping] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const finalSyncTriggeredRef = useRef<boolean>(false);
  const deadlineMsRef = useRef<number | null>(null);
  const syncSeqRef = useRef<number>(0);
  const syncInFlightRef = useRef<boolean>(false);

  const handleRouteChange = useCallback(
    (route: NavItemKey) => {
      setActiveRoute(route);
      if (route === "overview") router.push("/");
      else if (route === "monitoring") router.push("/monitoring");
      else if (route === "gateways") router.push("/gateways");
      else if (route === "nodes") router.push("/nodes");
      else if (route === "users") router.push("/users");
      else if (route === "test") router.push("/test");
      else if (route === "settings") router.push("/settings");
    },
    [router]
  );

  // Close node picker dropdown when clicking outside
  useEffect(() => {
    if (!dropdownOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [dropdownOpen]);

  const loadNodes = useCallback(async (signal?: AbortSignal) => {
    setLoadingNodes(true);
    try {
      const collected: NodeSummary[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined = undefined;
      const maxPages = 10;

      for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
        if (signal?.aborted) return;
        const page = await getNodes({ limit: 100, cursor }, { signal });
        if (!page || !Array.isArray(page.items)) {
          break;
        }
        for (const item of page.items) {
          const key = makeNodeKey(item.gateway_id, item.node_id);
          if (!seen.has(key)) {
            seen.add(key);
            collected.push(item);
          }
        }
        if (!page.next_cursor || page.items.length === 0) {
          break;
        }
        cursor = page.next_cursor;
      }

      collected.sort((a, b) => {
        if (a.gateway_id !== b.gateway_id) {
          return a.gateway_id.localeCompare(b.gateway_id);
        }
        return a.node_id - b.node_id;
      });
      setNodes(collected);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      const msg =
        err instanceof ApiClientError
          ? err.message
          : "Không thể tải danh sách Node từ Backend.";
      setErrorMessage(msg);
    } finally {
      if (!signal?.aborted) {
        setLoadingNodes(false);
      }
    }
  }, []);

  const applySessionSnapshot = useCallback((snap: TestModeStatusResponse) => {
    setSession(snap);
    if (snap.status === "RUNNING") {
      const clamped = computeClampedRemainingSeconds(
        snap.remaining_seconds,
        snap.duration_seconds
      );
      deadlineMsRef.current = Date.now() + clamped * 1000;
      setCountdownSeconds(clamped);
    } else {
      deadlineMsRef.current = null;
      setCountdownSeconds(0);
    }
  }, []);

  const syncStatus = useCallback(
    async (signal?: AbortSignal, options?: { force?: boolean }) => {
      if (!options?.force && syncInFlightRef.current) {
        return;
      }
      const seq = ++syncSeqRef.current;
      syncInFlightRef.current = true;
      try {
        const snap = await getTestModeStatus({ signal });
        if (signal?.aborted || seq !== syncSeqRef.current) return;
        applySessionSnapshot(snap);
        setErrorMessage(null);
      } catch (err: unknown) {
        if (signal?.aborted || seq !== syncSeqRef.current) return;
        if (err instanceof ApiClientError) {
          setErrorMessage(err.message);
        }
      } finally {
        if (seq === syncSeqRef.current) {
          syncInFlightRef.current = false;
        }
      }
    },
    [applySessionSnapshot]
  );

  // Only invoke ADMIN APIs once auth is confirmed as ADMIN
  useEffect(() => {
    if (isLoading || role !== "ADMIN") {
      return;
    }
    const controller = new AbortController();
    void loadNodes(controller.signal);
    void syncStatus(controller.signal);
    return () => {
      controller.abort();
      syncInFlightRef.current = false;
      syncSeqRef.current += 1;
    };
  }, [isLoading, role, loadNodes, syncStatus]);

  const isRunning = session?.status === "RUNNING";

  // Poll status every 1s & tick countdown against local monotonic deadline anchor while RUNNING
  useEffect(() => {
    if (isLoading || role !== "ADMIN" || !isRunning) {
      finalSyncTriggeredRef.current = false;
      deadlineMsRef.current = null;
      return;
    }

    finalSyncTriggeredRef.current = false;
    const controller = new AbortController();

    const tickInterval = window.setInterval(() => {
      const remaining = computeRemainingFromDeadline(deadlineMsRef.current);
      setCountdownSeconds(remaining);
      if (remaining === 0 && !finalSyncTriggeredRef.current) {
        finalSyncTriggeredRef.current = true;
        void syncStatus(controller.signal, { force: true });
      }
    }, 250);

    const pollInterval = window.setInterval(() => {
      void syncStatus(controller.signal);
    }, 1000);

    return () => {
      controller.abort();
      syncInFlightRef.current = false;
      syncSeqRef.current += 1;
      window.clearInterval(tickInterval);
      window.clearInterval(pollInterval);
    };
  }, [isLoading, role, isRunning, session?.session_id, session?.ends_at, syncStatus]);

  const filteredNodes = useMemo(
    () => filterTestNodes(nodes, searchQuery),
    [nodes, searchQuery]
  );

  const selectedTargets = useMemo<TestModeNodeTarget[]>(() => {
    const targets: TestModeNodeTarget[] = [];
    for (const node of nodes) {
      if (selectedKeys.has(makeNodeKey(node.gateway_id, node.node_id))) {
        targets.push({ gateway_id: node.gateway_id, node_id: node.node_id });
      }
    }
    return targets;
  }, [nodes, selectedKeys]);

  const plannedDurationSeconds = useMemo(
    () => computeTestDurationSeconds(selectedTargets.length),
    [selectedTargets.length]
  );

  const toggleNodeSelection = (node: NodeSummary) => {
    if (isRunning) return;
    const key = makeNodeKey(node.gateway_id, node.node_id);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    if (isRunning) return;
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const node of filteredNodes) {
        next.add(makeNodeKey(node.gateway_id, node.node_id));
      }
      return next;
    });
  };

  const handleDeselectAll = () => {
    if (isRunning) return;
    setSelectedKeys(new Set());
  };

  const handleStartTest = async () => {
    if (selectedTargets.length === 0 || isRunning || isStarting || isStopping) {
      return;
    }
    setErrorMessage(null);
    setIsStarting(true);
    setDropdownOpen(false);
    finalSyncTriggeredRef.current = false;

    try {
      const snap = await startTestMode(selectedTargets);
      syncSeqRef.current += 1;
      syncInFlightRef.current = false;
      applySessionSnapshot(snap);
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage("Không thể bắt đầu phiên test. Vui lòng thử lại.");
      }
    } finally {
      setIsStarting(false);
    }
  };

  const handleStopTest = async () => {
    if (!isRunning || isStopping) {
      return;
    }
    setErrorMessage(null);
    setIsStopping(true);

    try {
      const snap = await stopTestMode();
      finalSyncTriggeredRef.current = true;
      syncSeqRef.current += 1;
      syncInFlightRef.current = false;
      applySessionSnapshot(snap);
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.status === 409) {
        await syncStatus(undefined, { force: true });
      } else if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage("Không thể dừng phiên test. Vui lòng thử lại.");
      }
    } finally {
      setIsStopping(false);
    }
  };

  const handleExportCsv = () => {
    if (!session || session.nodes.length === 0) {
      return;
    }
    const csvContent = buildTestResultsCsv(session.nodes, session.status);
    const blob = new Blob(["\uFEFF", csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    link.href = url;
    link.download = `lora-test-results-${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  if (isLoading) {
    return (
      <AppShell activeRoute={activeRoute} onRouteChange={handleRouteChange}>
        <div className="flex flex-col items-center justify-center min-h-[400px] text-text-secondary">
          <div className="w-6 h-6 border-2 border-interactive border-t-transparent rounded-full animate-spin mb-3" />
          <p className="text-sm">Đang xác thực quyền truy cập...</p>
        </div>
      </AppShell>
    );
  }

  if (role !== "ADMIN") {
    return (
      <AppShell activeRoute={activeRoute} onRouteChange={handleRouteChange}>
        <div className="flex flex-col items-center justify-center min-h-[460px] text-center p-6 bg-surface rounded-xl border border-border mt-4">
          <div className="w-16 h-16 rounded-full bg-state-critical/10 flex items-center justify-center text-state-critical mb-4">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-bold text-text-primary mb-2">
            403 - Bạn không có quyền truy cập trang Test RF
          </h1>
          <p className="text-sm text-text-secondary max-w-md mb-6 leading-relaxed">
            Chức năng kiểm thử gói tin RF phòng lab chỉ dành riêng cho tài khoản Quản trị viên (ADMIN).
          </p>
          <button
            type="button"
            onClick={() => router.push("/")}
            className="h-9 px-4 rounded-lg bg-interactive hover:bg-interactive-hover text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
          >
            Quay về Trang chủ
          </button>
        </div>
      </AppShell>
    );
  }

  const displayedCountdown = isRunning ? countdownSeconds : plannedDurationSeconds;
  const resultRows = session?.nodes ?? [];
  const currentStatus = session?.status ?? "IDLE";

  return (
    <AppShell activeRoute={activeRoute} onRouteChange={handleRouteChange}>
      <div className="space-y-4">
        {/* Page Header */}
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-h-[40px]">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <FlaskConical className="w-5 h-5 text-interactive shrink-0" />
              <h1 className="text-2xl font-semibold text-text-primary tracking-tight leading-8">
                Kiểm thử RF (Lab Test Mode)
              </h1>
            </div>
            <p className="text-xs text-text-secondary">
              Chọn danh sách Node, gửi lệnh kích hoạt 1-byte [0x53] xuống Gateway và thống kê tỉ lệ nhận gói (tối đa lý thuyết {TEST_MAX_SECONDS_PER_PACKET} giây × {TEST_EXPECTED_PACKETS_PER_NODE} gói = {TEST_SESSION_DURATION_SECONDS}s, mục tiêu {TEST_EXPECTED_PACKETS_PER_NODE} gói/Node).
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                void loadNodes();
                void syncStatus();
              }}
              disabled={loadingNodes}
              className="h-10 px-3 bg-surface hover:bg-canvas text-text-primary border border-border font-medium text-sm rounded-lg inline-flex items-center gap-2 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loadingNodes ? "animate-spin" : ""}`} />
              <span>Làm mới</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={resultRows.length === 0}
              className="h-10 px-4 bg-surface hover:bg-canvas text-text-primary border border-border font-medium text-sm rounded-lg inline-flex items-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Xuất CSV</span>
            </button>
          </div>
        </section>

        {/* Error Alert */}
        {errorMessage && (
          <div className="flex items-center justify-between gap-3 p-3 rounded-lg border border-state-critical/30 bg-state-critical/10 text-state-critical text-sm">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="p-1 rounded hover:bg-state-critical/15"
              aria-label="Đóng thông báo lỗi"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Control Toolbar */}
        <section className="bg-surface border border-border rounded-lg p-4 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            {/* Node Selector Dropdown */}
            <div className="relative flex-1 max-w-xl" ref={dropdownRef}>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                Danh sách Node kiểm thử ({selectedTargets.length} đã chọn)
              </label>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => setDropdownOpen((prev) => !prev)}
                className="w-full h-10 px-3 bg-surface text-text-primary border border-border rounded-lg text-sm flex items-center justify-between gap-2 hover:border-interactive focus:outline-none focus:border-interactive focus:ring-1 focus:ring-interactive transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <span className="truncate">
                  {selectedTargets.length === 0
                    ? "Chọn các Node cần test..."
                    : `Đã chọn ${selectedTargets.length} Node (${plannedDurationSeconds} giây)`}
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-text-secondary shrink-0 transition-transform ${
                    dropdownOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {dropdownOpen && !isRunning && (
                <div className="absolute left-0 right-0 mt-1.5 bg-surface border border-border rounded-lg shadow-lg z-30 overflow-hidden">
                  {/* Search input */}
                  <div className="p-2.5 border-b border-border space-y-2">
                    <div className="relative">
                      <Search className="w-4 h-4 text-text-secondary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Tìm theo Node ID, tên hoặc Gateway ID..."
                        className="w-full h-9 pl-8 pr-8 bg-canvas text-text-primary placeholder:text-text-secondary/60 border border-border rounded-md text-xs focus:outline-none focus:border-interactive"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-primary"
                          aria-label="Xóa từ khóa"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={handleSelectAll}
                        className="text-xs font-medium text-interactive hover:underline"
                      >
                        Chọn tất cả
                      </button>
                      <button
                        type="button"
                        onClick={handleDeselectAll}
                        className="text-xs font-medium text-text-secondary hover:text-text-primary hover:underline"
                      >
                        Bỏ chọn tất cả
                      </button>
                    </div>
                  </div>

                  {/* Node Checkbox List */}
                  <div className="max-h-60 overflow-y-auto divide-y divide-border/50">
                    {filteredNodes.length === 0 ? (
                      <div className="p-4 text-center text-xs text-text-secondary">
                        {loadingNodes ? "Đang tải danh sách Node..." : "Không tìm thấy Node phù hợp."}
                      </div>
                    ) : (
                      filteredNodes.map((node) => {
                        const key = makeNodeKey(node.gateway_id, node.node_id);
                        const checked = selectedKeys.has(key);
                        return (
                          <label
                            key={key}
                            className="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-canvas cursor-pointer"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={isRunning}
                                onChange={() => toggleNodeSelection(node)}
                                className="rounded border-border text-interactive focus:ring-interactive"
                              />
                              <div className="min-w-0">
                                <div className="font-medium text-text-primary truncate">
                                  Node #{node.node_id}
                                  {node.name ? ` — ${node.name}` : ""}
                                </div>
                                <div className="text-[11px] text-text-secondary truncate">
                                  Gateway: {node.gateway_id}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${
                                node.status === "ONLINE"
                                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                  : "bg-slate-500/10 text-text-secondary"
                              }`}
                            >
                              {node.status}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Countdown & Action Button */}
            <div className="flex flex-wrap items-end gap-3">
              <div className="px-4 py-2 rounded-lg bg-canvas border border-border min-w-[180px]">
                <div className="flex items-center gap-1.5 text-[11px] text-text-secondary font-medium">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{isRunning ? "Thời gian còn lại" : "Thời lượng dự kiến"}</span>
                </div>
                <div className="text-xl font-bold text-text-primary tabular-nums mt-0.5">
                  {displayedCountdown}s
                </div>
              </div>

              <button
                type="button"
                onClick={handleStartTest}
                disabled={selectedTargets.length === 0 || isRunning || isStarting || isStopping}
                className="h-11 px-5 bg-interactive hover:bg-interactive-hover active:bg-blue-700 text-white font-medium text-sm rounded-lg inline-flex items-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Play className="w-4 h-4 shrink-0" />
                <span>
                  {isStarting
                    ? "Đang gửi lệnh..."
                    : isRunning
                    ? "Đang chạy test..."
                    : "Bắt đầu test"}
                </span>
              </button>

              {isRunning && (
                <button
                  type="button"
                  onClick={handleStopTest}
                  disabled={isStopping}
                  className="h-11 px-5 bg-state-critical hover:bg-red-700 text-white font-medium text-sm rounded-lg inline-flex items-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Square className="w-4 h-4 shrink-0 fill-current" />
                  <span>{isStopping ? "Đang dừng..." : "Dừng test"}</span>
                </button>
              )}
            </div>
          </div>

          {/* Session Status Summary Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-border text-xs text-text-secondary">
            <div className="flex items-center gap-2">
              <span className="font-medium text-text-primary">Trạng thái phiên:</span>
              {currentStatus === "RUNNING" ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 font-semibold">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                  Đang đếm ngược ({countdownSeconds}s)
                </span>
              ) : currentStatus === "COMPLETED" ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Hoàn tất
                </span>
              ) : (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-slate-500/10 text-text-secondary font-medium">
                  Chưa chạy (IDLE)
                </span>
              )}
            </div>

            {session?.session_id && (
              <span className="font-mono text-[11px]">
                Session: {session.session_id.slice(0, 12)}
              </span>
            )}
          </div>
        </section>

        {/* Results Table */}
        <section className="bg-surface border border-border rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-semibold text-text-primary">
              Bảng kết quả kiểm thử RF
            </h2>
            <span className="text-xs text-text-secondary">
              {resultRows.length} Node trong phiên
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-canvas border-b border-border text-xs font-semibold text-text-secondary">
                  <th className="py-3 px-4">Node ID</th>
                  <th className="py-3 px-4">Gói đã nhận được</th>
                  <th className="py-3 px-4">Tín hiệu</th>
                  <th className="py-3 px-4">Tỉ lệ nhận gói</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-sm">
                {resultRows.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-10 px-4 text-center text-text-secondary text-sm">
                      Chọn ít nhất một Node và nhấn <strong>&ldquo;Bắt đầu test&rdquo;</strong> để bắt đầu đo kiểm.
                    </td>
                  </tr>
                ) : (
                  resultRows.map((row) => {
                    const rateText = formatCompletionRate(
                      currentStatus,
                      row.received_packets,
                      row.expected_packets,
                      row.completion_rate
                    );
                    return (
                      <tr
                        key={makeNodeKey(row.gateway_id, row.node_id)}
                        className="hover:bg-canvas/60 transition-colors"
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-text-primary">
                            Node #{row.node_id}
                          </div>
                          <div className="text-xs text-text-secondary font-mono">
                            {row.gateway_id}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-semibold text-text-primary tabular-nums">
                          {row.received_packets}
                        </td>
                        <td className="py-3 px-4 text-text-primary tabular-nums">
                          {formatSignal(row.avg_rssi_dbm, row.avg_snr_db)}
                        </td>
                        <td className="py-3 px-4 tabular-nums">
                          {currentStatus === "RUNNING" ? (
                            <span className="text-text-secondary text-xs">
                              — (Đang đếm ngược)
                            </span>
                          ) : (
                            <span className="font-semibold text-text-primary">
                              {rateText}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
