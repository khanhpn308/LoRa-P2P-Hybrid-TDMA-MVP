"use client";

import React, { useEffect } from "react";
import {
  X,
  Maximize,
  Play,
  Pause,
  AlertTriangle,
  Wifi,
  Presentation,
  FlaskConical,
} from "lucide-react";
import type { WsConnectionState } from "@/types/api";
import type { DemoScenarioId } from "@/types/spatial";
import { DEMO_MODE_BANNER_MESSAGE } from "@/lib/spatial/demoSimulation";

export type PresentationModeKind = "LIVE" | "DEMO";

export interface PresentationOverlayProps {
  isOpen: boolean;
  mode: PresentationModeKind;
  mapName: string;
  connectionState: WsConnectionState;
  demoScenario: DemoScenarioId;
  demoRunning: boolean;
  onChangeMode: (mode: PresentationModeKind) => void;
  onChangeDemoScenario: (scenario: DemoScenarioId) => void;
  onToggleDemoRunning: () => void;
  onClose: () => void;
  viewportNode: React.ReactNode;
  nodeListNode: React.ReactNode;
}

/**
 * Fullscreen Live Presentation & Isolated Client-Side Demo Overlay (REQ-PRE-01, DEC-R0-08).
 * - Hides admin/edit toolbars and locks all marker drag-and-drop.
 * - Displays non-dismissible high-contrast warning banner whenever Demo Simulation Mode is active.
 * - Exits cleanly on Escape key or Exit button.
 */
export const PresentationOverlay: React.FC<PresentationOverlayProps> = ({
  isOpen,
  mode,
  mapName,
  connectionState,
  demoScenario,
  demoRunning,
  onChangeMode,
  onChangeDemoScenario,
  onToggleDemoRunning,
  onClose,
  viewportNode,
  nodeListNode,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const toggleBrowserFullscreen = () => {
    if (typeof document === "undefined") return;
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      void document.exitFullscreen?.().catch(() => {});
    }
  };

  const isDemo = mode === "DEMO";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chế độ trình chiếu Bản đồ mạng"
      data-testid="presentation-overlay"
      data-presentation-mode={mode}
      className="fixed inset-0 z-[95] bg-canvas flex flex-col overflow-hidden"
    >
      {/* Non-Dismissible High-Contrast Demo Simulation Warning Banner */}
      {isDemo && (
        <div
          role="alert"
          data-testid="demo-mode-banner"
          className="px-4 py-2.5 bg-amber-500/20 border-b border-state-warning text-text-primary text-xs font-semibold flex items-center justify-center gap-2 shrink-0"
        >
          <AlertTriangle className="w-4 h-4 text-state-warning shrink-0" />
          <span>{DEMO_MODE_BANNER_MESSAGE}</span>
        </div>
      )}

      {/* Command Bar (Zero-Shadow 1px border) */}
      <header className="h-14 px-4 bg-chrome border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            data-testid="exit-presentation-btn"
            onClick={onClose}
            className="h-9 px-3 rounded-lg border border-border bg-surface hover:bg-canvas text-xs font-medium text-text-primary inline-flex items-center gap-1.5 cursor-pointer"
          >
            <X className="w-4 h-4" />
            <span>Thoát trình chiếu</span>
          </button>

          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold text-text-primary truncate">
              {mapName}
            </span>
            <span className="px-2 py-0.5 rounded border border-border bg-canvas text-[11px] font-mono text-text-secondary shrink-0">
              {isDemo ? "DEMO · READ-ONLY" : "LIVE · KHÓA KÉO THẢ"}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Live vs Demo Mode Switch */}
          <div className="inline-flex items-center rounded-lg border border-border bg-canvas p-0.5">
            <button
              type="button"
              data-testid="presentation-switch-live"
              onClick={() => onChangeMode("LIVE")}
              className={`h-8 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                !isDemo
                  ? "bg-surface text-interactive font-semibold border border-border"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              <Presentation className="w-3.5 h-3.5" />
              <span>Trực tiếp (Live)</span>
            </button>
            <button
              type="button"
              data-testid="presentation-switch-demo"
              onClick={() => onChangeMode("DEMO")}
              className={`h-8 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                isDemo
                  ? "bg-surface text-state-warning font-semibold border border-border"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>Mô phỏng Demo</span>
            </button>
          </div>

          {/* Demo Controls */}
          {isDemo ? (
            <>
              <select
                data-testid="demo-scenario-select"
                aria-label="Kịch bản mô phỏng Demo"
                value={demoScenario}
                onChange={(e) => onChangeDemoScenario(e.target.value as DemoScenarioId)}
                className="h-9 px-2.5 rounded-lg bg-surface border border-border text-xs font-medium text-text-primary cursor-pointer"
              >
                <option value="SPARSE_ALERTS">Cảnh báo thưa (Sparse)</option>
                <option value="BURST_TRAFFIC">Đột biến đa Node (Burst)</option>
                <option value="GATEWAY_FAILOVER">Mất kết nối Gateway</option>
              </select>
              <button
                type="button"
                data-testid="demo-play-pause-btn"
                onClick={onToggleDemoRunning}
                className="h-9 px-3 rounded-lg border border-border bg-surface hover:bg-canvas text-xs font-medium text-text-primary inline-flex items-center gap-1.5 cursor-pointer"
              >
                {demoRunning ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    <span>Tạm dừng</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>Chạy tiếp</span>
                  </>
                )}
              </button>
            </>
          ) : (
            <span
              data-testid="presentation-ws-status"
              className={`h-9 px-3 rounded-lg border border-border bg-surface text-xs font-medium inline-flex items-center gap-1.5 ${
                connectionState === "CONNECTED"
                  ? "text-state-active"
                  : connectionState === "RECONNECTING"
                  ? "text-state-warning"
                  : "text-state-offline"
              }`}
            >
              <Wifi className="w-3.5 h-3.5" />
              <span>WSS: {connectionState}</span>
            </span>
          )}

          <button
            type="button"
            onClick={toggleBrowserFullscreen}
            title="Toàn màn hình trình duyệt"
            aria-label="Toàn màn hình trình duyệt"
            className="w-9 h-9 rounded-lg border border-border bg-surface hover:bg-canvas text-text-primary flex items-center justify-center cursor-pointer"
          >
            <Maximize className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Full-Bleed Split Stage */}
      <div className="flex-1 min-h-0 p-4 flex flex-col lg:flex-row gap-4 overflow-hidden">
        <div className="flex-1 min-w-0 min-h-0 card-zero-shadow p-2 flex flex-col">
          {viewportNode}
        </div>
        {nodeListNode}
      </div>
    </div>
  );
};
