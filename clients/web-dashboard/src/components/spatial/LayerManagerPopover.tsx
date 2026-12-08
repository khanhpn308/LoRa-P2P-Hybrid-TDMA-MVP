"use client";

import React, { useEffect, useRef, useState } from "react";
import { Layers, Eye, EyeOff, RotateCcw } from "lucide-react";
import type { LayerConfigState, SpatialLayerId } from "@/types/spatial";
import {
  countVisibleLayers,
  SPATIAL_LAYER_META,
  SPATIAL_LAYER_ORDER,
} from "@/lib/spatial/layerState";

export interface LayerManagerPopoverProps {
  layers: LayerConfigState;
  onToggleLayer: (id: SpatialLayerId) => void;
  onChangeOpacity: (id: SpatialLayerId, opacity: number) => void;
  onResetDefault: () => void;
  onToggleAll: (visible: boolean) => void;
}

export const LayerManagerPopover: React.FC<LayerManagerPopoverProps> = ({
  layers,
  onToggleLayer,
  onChangeOpacity,
  onResetDefault,
  onToggleAll,
}) => {
  const [open, setOpen] = useState<boolean>(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onOutsideClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onOutsideClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onOutsideClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const visibleCount = countVisibleLayers(layers);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        data-testid="layer-manager-trigger"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="h-10 px-3 rounded-lg bg-surface border border-border hover:bg-canvas text-text-primary text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
      >
        <Layers className="w-4 h-4 text-interactive shrink-0" />
        <span className="tabular-nums">Lớp ({visibleCount}/7)</span>
      </button>

      {open && (
        <div
          data-testid="layer-manager-popover"
          className="absolute right-0 mt-1.5 w-72 z-[90] card-zero-shadow p-3 space-y-2.5"
        >
          <div className="flex items-center justify-between pb-2 border-b border-border">
            <span className="text-xs font-semibold text-text-primary">
              Quản lý 7 lớp hiển thị
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onToggleAll(visibleCount < 7)}
                className="text-[11px] font-medium text-interactive hover:underline cursor-pointer"
              >
                {visibleCount < 7 ? "Hiện tất cả" : "Ẩn tất cả"}
              </button>
              <button
                type="button"
                onClick={onResetDefault}
                title="Đặt lại mặc định"
                className="p-1 rounded hover:bg-canvas text-text-secondary hover:text-text-primary cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="space-y-2">
            {[...SPATIAL_LAYER_ORDER].reverse().map((id) => {
              const meta = SPATIAL_LAYER_META[id];
              const entry = layers[id];
              return (
                <div
                  key={id}
                  className="p-2 rounded-md border border-border bg-canvas/50 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      data-testid={`layer-toggle-${id}`}
                      aria-pressed={entry.visible}
                      onClick={() => onToggleLayer(id)}
                      className="flex items-center gap-2 text-xs font-medium text-text-primary hover:text-interactive cursor-pointer text-left min-w-0"
                    >
                      {entry.visible ? (
                        <Eye className="w-3.5 h-3.5 text-interactive shrink-0" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-text-secondary shrink-0" />
                      )}
                      <span className="truncate">{meta.label}</span>
                    </button>
                    <span className="text-[10px] font-mono text-text-secondary shrink-0">
                      {entry.visible ? "Bật" : "Tắt"}
                    </span>
                  </div>

                  {meta.supportsOpacity && entry.visible && (
                    <div className="flex items-center gap-2 pl-5">
                      <span className="text-[11px] text-text-secondary">Độ mờ</span>
                      <input
                        type="range"
                        data-testid={`layer-opacity-${id}`}
                        min={Math.round(meta.minOpacity * 100)}
                        max={Math.round(meta.maxOpacity * 100)}
                        value={Math.round(entry.opacity * 100)}
                        onChange={(e) => onChangeOpacity(id, Number(e.target.value) / 100)}
                        className="flex-1 h-1.5 accent-interactive cursor-pointer"
                      />
                      <span className="text-[11px] font-mono tabular-nums text-text-secondary w-8 text-right">
                        {Math.round(entry.opacity * 100)}%
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
