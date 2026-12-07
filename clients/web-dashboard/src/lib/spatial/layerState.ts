/**
 * 7-Layer Visibility & Opacity State Reducer (Layer 01..Layer 07).
 * Toggling visibility or opacity is strictly non-destructive to underlying spatial data.
 */

import type { LayerConfigState, SpatialLayerId } from "../../types/spatial.ts";

export interface SpatialLayerMetadata {
  id: SpatialLayerId;
  order: number;
  label: string;
  shortLabel: string;
  supportsOpacity: boolean;
  minOpacity: number;
  maxOpacity: number;
  defaultOpacity: number;
}

export const SPATIAL_LAYER_ORDER: readonly SpatialLayerId[] = [
  "L01",
  "L02",
  "L03",
  "L04",
  "L05",
  "L06",
  "L07",
];

export const SPATIAL_LAYER_META: Record<SpatialLayerId, SpatialLayerMetadata> = {
  L01: {
    id: "L01",
    order: 1,
    label: "Lớp 01: Bản đồ nền",
    shortLabel: "Bản đồ nền",
    supportsOpacity: true,
    minOpacity: 0.2,
    maxOpacity: 1.0,
    defaultOpacity: 1.0,
  },
  L02: {
    id: "L02",
    order: 2,
    label: "Lớp 02: Lưới & Hiệu chuẩn",
    shortLabel: "Lưới/Hiệu chuẩn",
    supportsOpacity: true,
    minOpacity: 0.1,
    maxOpacity: 0.8,
    defaultOpacity: 0.35,
  },
  L03: {
    id: "L03",
    order: 3,
    label: "Lớp 03: Vùng (Zone)",
    shortLabel: "Vùng Zone",
    supportsOpacity: true,
    minOpacity: 0.05,
    maxOpacity: 0.4,
    defaultOpacity: 0.16,
  },
  L04: {
    id: "L04",
    order: 4,
    label: "Lớp 04: Liên kết mạng",
    shortLabel: "Liên kết",
    supportsOpacity: false,
    minOpacity: 1.0,
    maxOpacity: 1.0,
    defaultOpacity: 1.0,
  },
  L05: {
    id: "L05",
    order: 5,
    label: "Lớp 05: Thiết bị (Node & Gateway)",
    shortLabel: "Thiết bị",
    supportsOpacity: false,
    minOpacity: 1.0,
    maxOpacity: 1.0,
    defaultOpacity: 1.0,
  },
  L06: {
    id: "L06",
    order: 6,
    label: "Lớp 06: Sóng tín hiệu & Cảnh báo",
    shortLabel: "Sóng sự kiện",
    supportsOpacity: false,
    minOpacity: 1.0,
    maxOpacity: 1.0,
    defaultOpacity: 1.0,
  },
  L07: {
    id: "L07",
    order: 7,
    label: "Lớp 07: Chất lượng RF (RSSI/SNR)",
    shortLabel: "Chất lượng RF",
    supportsOpacity: false,
    minOpacity: 1.0,
    maxOpacity: 1.0,
    defaultOpacity: 1.0,
  },
};

export function createDefaultLayerConfig(): LayerConfigState {
  return {
    L01: { visible: true, opacity: SPATIAL_LAYER_META.L01.defaultOpacity },
    L02: { visible: true, opacity: SPATIAL_LAYER_META.L02.defaultOpacity },
    L03: { visible: true, opacity: SPATIAL_LAYER_META.L03.defaultOpacity },
    L04: { visible: true, opacity: SPATIAL_LAYER_META.L04.defaultOpacity },
    L05: { visible: true, opacity: SPATIAL_LAYER_META.L05.defaultOpacity },
    L06: { visible: true, opacity: SPATIAL_LAYER_META.L06.defaultOpacity },
    L07: { visible: true, opacity: SPATIAL_LAYER_META.L07.defaultOpacity },
  };
}

export function toggleLayerVisibility(
  state: LayerConfigState,
  layerId: SpatialLayerId
): LayerConfigState {
  const current = state[layerId];
  return {
    ...state,
    [layerId]: {
      ...current,
      visible: !current.visible,
    },
  };
}

export function setLayerOpacity(
  state: LayerConfigState,
  layerId: SpatialLayerId,
  rawOpacity: number
): LayerConfigState {
  const meta = SPATIAL_LAYER_META[layerId];
  const clamped = Number.isFinite(rawOpacity)
    ? Math.min(meta.maxOpacity, Math.max(meta.minOpacity, rawOpacity))
    : meta.defaultOpacity;

  return {
    ...state,
    [layerId]: {
      ...state[layerId],
      opacity: clamped,
    },
  };
}

export function setAllLayersVisible(
  state: LayerConfigState,
  visible: boolean
): LayerConfigState {
  const next = { ...state };
  for (const id of SPATIAL_LAYER_ORDER) {
    next[id] = { ...state[id], visible };
  }
  return next;
}

export function countVisibleLayers(state: LayerConfigState): number {
  let count = 0;
  for (const id of SPATIAL_LAYER_ORDER) {
    if (state[id].visible) count += 1;
  }
  return count;
}
