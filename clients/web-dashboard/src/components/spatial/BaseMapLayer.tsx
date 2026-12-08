"use client";

import React from "react";
import { ImageOff, Loader2 } from "lucide-react";

export interface BaseMapLayerProps {
  imageObjectUrl: string | null;
  mapName: string;
  visible: boolean;
  opacity: number;
  loading?: boolean;
  error?: string | null;
}

/**
 * Layer 01 (z-10): Base Floorplan Raster rendered strictly from an authenticated
 * Bearer Blob objectURL (or synthetic in-memory Demo data URI). Never uses raw unauthenticated src.
 */
export const BaseMapLayer: React.FC<BaseMapLayerProps> = ({
  imageObjectUrl,
  mapName,
  visible,
  opacity,
  loading = false,
  error = null,
}) => {
  if (!visible) {
    return null;
  }

  return (
    <div
      data-testid="layer-01-base-map"
      className="w-full h-full pointer-events-none select-none bg-surface/40 flex items-center justify-center"
      style={{ opacity }}
    >
      {loading && !imageObjectUrl && (
        <div className="flex items-center gap-2 text-xs text-text-secondary">
          <Loader2 className="w-4 h-4 animate-spin text-interactive" />
          <span>Đang tải ảnh bản đồ...</span>
        </div>
      )}

      {!loading && error && !imageObjectUrl && (
        <div className="flex flex-col items-center gap-1.5 text-xs text-state-critical px-4 text-center">
          <ImageOff className="w-5 h-5" />
          <span>{error}</span>
        </div>
      )}

      {imageObjectUrl && (
        <img
          src={imageObjectUrl}
          alt={`Bản đồ mặt bằng ${mapName}`}
          draggable={false}
          data-testid="base-map-image"
          className="w-full h-full block object-fill select-none pointer-events-none"
        />
      )}
    </div>
  );
};
