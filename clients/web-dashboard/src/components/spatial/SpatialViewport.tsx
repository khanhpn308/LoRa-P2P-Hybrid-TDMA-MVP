"use client";

import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { ZoomIn, ZoomOut, Maximize2, RotateCcw } from "lucide-react";
import type {
  NormalizedPoint,
  SpatialToolMode,
  ViewportFrame,
} from "@/types/spatial";
import {
  computeFitFrame,
  fitViewportToView,
  inverseProjectClientPoint,
  MAX_VIEWPORT_SCALE,
  MIN_VIEWPORT_SCALE,
  panViewportBy,
  shouldCommitContainerResize,
  zoomViewportAtPoint,
} from "@/lib/spatial/viewport";

export interface SpatialViewportProps {
  imageWidthPx: number;
  imageHeightPx: number;
  toolMode: SpatialToolMode;
  frameOverride?: { scale: number; panX: number; panY: number; version: number } | null;
  onFrameChange?: (frame: ViewportFrame) => void;
  onCanvasClickNormalized?: (pt: NormalizedPoint, event: React.MouseEvent<HTMLDivElement>) => void;
  onCanvasMouseMoveNormalized?: (pt: NormalizedPoint | null) => void;
  onCanvasDropDevice?: (
    payload: { kind: "node" | "gateway"; gatewayId: string; nodeId?: number },
    pt: NormalizedPoint
  ) => void;
  armedPlacementLabel?: string | null;
  onCancelArmedPlacement?: () => void;
  layer01?: React.ReactNode;
  layer02?: React.ReactNode;
  layer03?: React.ReactNode;
  layer04?: React.ReactNode;
  layer05?: React.ReactNode;
  layer06?: React.ReactNode;
  layer07?: React.ReactNode;
  hudBottomLeft?: React.ReactNode;
  hudBottomRight?: React.ReactNode;
  heightClassName?: string;
}

export const SpatialViewport: React.FC<SpatialViewportProps> = ({
  imageWidthPx,
  imageHeightPx,
  toolMode,
  frameOverride,
  onFrameChange,
  onCanvasClickNormalized,
  onCanvasMouseMoveNormalized,
  onCanvasDropDevice,
  armedPlacementLabel,
  onCancelArmedPlacement,
  layer01,
  layer02,
  layer03,
  layer04,
  layer05,
  layer06,
  layer07,
  hudBottomLeft,
  hudBottomRight,
  heightClassName = "h-[540px] xl:h-[600px]",
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({
    width: 720,
    height: 540,
  });
  const [transform, setTransform] = useState<{ scale: number; panX: number; panY: number }>({
    scale: 1,
    panX: 0,
    panY: 0,
  });
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const panStateRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
    moved: boolean;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    origPanX: 0,
    origPanY: 0,
    moved: false,
  });

  // ResizeObserver with 0.5px hysteresis (ported from fitFrame pattern)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = (w: number, h: number) => {
      setContainerSize((prev) =>
        shouldCommitContainerResize(prev, { width: w, height: h }) ? { width: w, height: h } : prev
      );
    };

    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      updateSize(rect.width, rect.height);
    }

    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        updateSize(cr.width, cr.height);
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  // Apply external imperative focus/zoom commands (e.g. Focus-to-Zone, Focus-to-Node)
  const lastOverrideVersionRef = useRef<number>(-1);
  useEffect(() => {
    if (!frameOverride) return;
    if (frameOverride.version === lastOverrideVersionRef.current) return;
    lastOverrideVersionRef.current = frameOverride.version;
    setTransform({
      scale: frameOverride.scale,
      panX: frameOverride.panX,
      panY: frameOverride.panY,
    });
  }, [frameOverride]);

  // Reset zoom/pan when map intrinsic dimensions change
  const prevDimsRef = useRef<string>(`${imageWidthPx}x${imageHeightPx}`);
  useEffect(() => {
    const key = `${imageWidthPx}x${imageHeightPx}`;
    if (prevDimsRef.current !== key) {
      prevDimsRef.current = key;
      setTransform({ scale: 1, panX: 0, panY: 0 });
    }
  }, [imageWidthPx, imageHeightPx]);

  const frame: ViewportFrame = useMemo(
    () =>
      computeFitFrame(
        containerSize.width,
        containerSize.height,
        imageWidthPx,
        imageHeightPx,
        transform.scale,
        transform.panX,
        transform.panY
      ),
    [containerSize.width, containerSize.height, imageWidthPx, imageHeightPx, transform.scale, transform.panX, transform.panY]
  );

  useEffect(() => {
    onFrameChange?.(frame);
  }, [frame, onFrameChange]);

  const handleZoomByFactor = useCallback(
    (factor: number, anchorX?: number, anchorY?: number) => {
      setTransform((prev) => {
        const current = computeFitFrame(
          containerSize.width,
          containerSize.height,
          imageWidthPx,
          imageHeightPx,
          prev.scale,
          prev.panX,
          prev.panY
        );
        const ax = anchorX ?? current.containerWidth / 2;
        const ay = anchorY ?? current.containerHeight / 2;
        const next = zoomViewportAtPoint(current, prev.scale * factor, ax, ay);
        return { scale: next.scale, panX: next.panX, panY: next.panY };
      });
    },
    [containerSize.width, containerSize.height, imageWidthPx, imageHeightPx]
  );

  const handleFitToView = useCallback(() => {
    const reset = fitViewportToView(frame);
    setTransform({ scale: reset.scale, panX: reset.panX, panY: reset.panY });
  }, [frame]);

  // Wheel zoom anchored at cursor
  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      e.preventDefault();
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const anchorX = e.clientX - rect.left;
      const anchorY = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      handleZoomByFactor(factor, anchorX, anchorY);
    },
    [handleZoomByFactor]
  );

  const allowCanvasPan =
    !armedPlacementLabel &&
    (toolMode === "VIEW_NAVIGATE" ||
      toolMode === "EDIT_PLACEMENT" ||
      toolMode === "PRESENTATION");

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !allowCanvasPan) return;
    // Only start pan if target is viewport container or stage background (not a marker/button)
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-spatial-interactive='true']")) {
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    panStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: transform.panX,
      origPanY: transform.panY,
      moved: false,
    };
    setIsPanning(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (el && onCanvasMouseMoveNormalized) {
      const rect = el.getBoundingClientRect();
      const pt = inverseProjectClientPoint(frame, rect, e.clientX, e.clientY, { clamp: false });
      onCanvasMouseMoveNormalized(pt);
    }

    const st = panStateRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (Math.hypot(dx, dy) >= 3) {
      st.moved = true;
    }
    const next = panViewportBy(
      { ...frame, panX: st.origPanX, panY: st.origPanY },
      dx,
      dy
    );
    setTransform((prev) => ({ ...prev, panX: next.panX, panY: next.panY }));
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = panStateRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    panStateRef.current = {
      active: false,
      pointerId: null,
      startX: 0,
      startY: 0,
      origPanX: 0,
      origPanY: 0,
      moved: st.moved,
    };
    setIsPanning(false);
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (panStateRef.current.moved) {
      panStateRef.current.moved = false;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-spatial-interactive='true']")) {
      return;
    }
    const el = containerRef.current;
    if (!el || !onCanvasClickNormalized) return;
    const rect = el.getBoundingClientRect();
    const pt = inverseProjectClientPoint(frame, rect, e.clientX, e.clientY, { clamp: false });
    if (pt) {
      onCanvasClickNormalized(pt, e);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!onCanvasDropDevice) return;
    if (e.dataTransfer.types.includes("application/x-spatial-device")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!onCanvasDropDevice) return;
    const raw = e.dataTransfer.getData("application/x-spatial-device");
    if (!raw) return;
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pt = inverseProjectClientPoint(frame, rect, e.clientX, e.clientY, { clamp: true });
    if (!pt) return;
    try {
      const parsed = JSON.parse(raw) as {
        kind: "node" | "gateway";
        gatewayId: string;
        nodeId?: number;
      };
      if (parsed && (parsed.kind === "node" || parsed.kind === "gateway") && parsed.gatewayId) {
        onCanvasDropDevice(parsed, pt);
      }
    } catch {
      // ignore malformed drop payload
    }
  };

  const cursorClass = armedPlacementLabel
    ? "cursor-crosshair"
    : toolMode === "CALIBRATE" || toolMode === "MEASURE" || toolMode === "ZONE_DRAW"
    ? "cursor-crosshair"
    : isPanning
    ? "cursor-grabbing"
    : allowCanvasPan
    ? "cursor-grab"
    : "cursor-default";

  return (
    <div
      ref={containerRef}
      data-testid="spatial-viewport"
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
      onPointerLeave={() => onCanvasMouseMoveNormalized?.(null)}
      onClick={handleStageClick}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className={`relative w-full ${heightClassName} overflow-hidden rounded-lg border border-border bg-canvas select-none ${cursorClass}`}
    >
      {/* Armed Click-to-Place Helper Banner */}
      {armedPlacementLabel && (
        <div
          data-spatial-interactive="true"
          className="absolute top-3 left-1/2 -translate-x-1/2 z-[80] flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface border border-interactive text-xs font-medium text-text-primary"
        >
          <span>Nhấp lên bản đồ để đặt:</span>
          <strong className="font-mono text-interactive">{armedPlacementLabel}</strong>
          {onCancelArmedPlacement && (
            <button
              type="button"
              onClick={onCancelArmedPlacement}
              className="ml-1 px-2 py-0.5 rounded border border-border bg-canvas hover:bg-surface text-text-secondary hover:text-text-primary cursor-pointer"
            >
              Hủy
            </button>
          )}
        </div>
      )}

      {/* Top-Left Zoom & Fit Controls (Zero-Shadow 1px chrome) */}
      <div
        data-spatial-interactive="true"
        className="absolute top-3 left-3 z-[80] flex items-center gap-1 p-1 rounded-lg bg-surface border border-border"
      >
        <button
          type="button"
          data-testid="viewport-zoom-in"
          onClick={() => handleZoomByFactor(1.25)}
          disabled={transform.scale >= MAX_VIEWPORT_SCALE}
          title="Phóng to (+)"
          aria-label="Phóng to"
          className="w-8 h-8 rounded flex items-center justify-center text-text-primary hover:bg-canvas disabled:opacity-40 cursor-pointer"
        >
          <ZoomIn className="w-4 h-4" />
        </button>
        <button
          type="button"
          data-testid="viewport-zoom-out"
          onClick={() => handleZoomByFactor(1 / 1.25)}
          disabled={transform.scale <= MIN_VIEWPORT_SCALE}
          title="Thu nhỏ (-)"
          aria-label="Thu nhỏ"
          className="w-8 h-8 rounded flex items-center justify-center text-text-primary hover:bg-canvas disabled:opacity-40 cursor-pointer"
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <button
          type="button"
          data-testid="viewport-fit"
          onClick={handleFitToView}
          title="Vừa khung nhìn (Fit-to-View)"
          aria-label="Vừa khung nhìn"
          className="w-8 h-8 rounded flex items-center justify-center text-text-primary hover:bg-canvas cursor-pointer"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => setTransform({ scale: 1, panX: 0, panY: 0 })}
          title="Đặt lại 100%"
          aria-label="Đặt lại 100%"
          className="h-8 px-2 rounded flex items-center gap-1 text-xs font-mono tabular-nums text-text-secondary hover:text-text-primary hover:bg-canvas cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span data-testid="viewport-zoom-pct">{Math.round(transform.scale * 100)}%</span>
        </button>
      </div>

      {/* Shared Co-Registered 7-Layer Affine Stage (0.0px inter-layer drift) */}
      <div
        data-testid="spatial-stage"
        style={{
          position: "absolute",
          left: `${frame.offsetX}px`,
          top: `${frame.offsetY}px`,
          width: `${frame.baseWidth}px`,
          height: `${frame.baseHeight}px`,
          transformOrigin: "0 0",
          transform: `translate3d(${frame.panX}px, ${frame.panY}px, 0) scale(${frame.scale})`,
        }}
      >
        <div className="absolute inset-0 z-10 pointer-events-none">{layer01}</div>
        <div className="absolute inset-0 z-20 pointer-events-none">{layer02}</div>
        <div className="absolute inset-0 z-30 pointer-events-none">{layer03}</div>
        <div className="absolute inset-0 z-40 pointer-events-none">{layer04}</div>
        <div className="absolute inset-0 z-50 pointer-events-none">{layer05}</div>
        <div className="absolute inset-0 z-[60] pointer-events-none">{layer06}</div>
        <div className="absolute inset-0 z-[70] pointer-events-none">{layer07}</div>
      </div>

      {/* Bottom-Left Viewport HUD Slot (Scale Bar) */}
      {hudBottomLeft && (
        <div
          data-spatial-interactive="true"
          className="absolute bottom-3 left-3 z-[80] pointer-events-auto"
        >
          {hudBottomLeft}
        </div>
      )}

      {/* Bottom-Right Viewport HUD Slot (Ruler / Mode Readout) */}
      {hudBottomRight && (
        <div
          data-spatial-interactive="true"
          className="absolute bottom-3 right-3 z-[80] pointer-events-auto"
        >
          {hudBottomRight}
        </div>
      )}
    </div>
  );
};
