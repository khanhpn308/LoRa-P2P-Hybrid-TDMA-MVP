/**
 * DPR-Invariant Affine Viewport & Letterbox Fit-Frame Mathematics.
 * Pure TypeScript (DOM-free, JSX-free) with IEEE-754 float64 precision.
 */

import type { NormalizedPoint, ViewportFrame } from "../../types/spatial.ts";

export const MIN_VIEWPORT_SCALE = 0.5;
export const MAX_VIEWPORT_SCALE = 8.0;
export const RESIZE_HYSTERESIS_PX = 0.5;

export interface ContainerDimensions {
  width: number;
  height: number;
}

export interface ViewportRectLike {
  left: number;
  top: number;
  width?: number;
  height?: number;
}

export interface NormalizedBounds {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function clampScale(
  scale: number,
  minScale = MIN_VIEWPORT_SCALE,
  maxScale = MAX_VIEWPORT_SCALE
): number {
  if (!Number.isFinite(scale)) return 1;
  if (scale < minScale) return minScale;
  if (scale > maxScale) return maxScale;
  return scale;
}

/**
 * 0.5px hysteresis guard ported from ResizeObserver fitFrame pattern to avoid
 * sub-pixel layout feedback loops while preserving crisp alignment.
 */
export function shouldCommitContainerResize(
  prev: ContainerDimensions,
  next: ContainerDimensions,
  hysteresisPx = RESIZE_HYSTERESIS_PX
): boolean {
  if (!Number.isFinite(next.width) || !Number.isFinite(next.height)) {
    return false;
  }
  if (next.width <= 0 || next.height <= 0) {
    return false;
  }
  return (
    Math.abs(next.width - prev.width) >= hysteresisPx ||
    Math.abs(next.height - prev.height) >= hysteresisPx
  );
}

/**
 * Computes the aspect-preserving letterbox stage frame inside a container.
 */
export function computeFitFrame(
  containerWidth: number,
  containerHeight: number,
  imageWidthPx: number,
  imageHeightPx: number,
  scale = 1,
  panX = 0,
  panY = 0
): ViewportFrame {
  const safeCw = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 0;
  const safeCh = Number.isFinite(containerHeight) && containerHeight > 0 ? containerHeight : 0;
  const safeIw = Number.isFinite(imageWidthPx) && imageWidthPx > 0 ? imageWidthPx : 1;
  const safeIh = Number.isFinite(imageHeightPx) && imageHeightPx > 0 ? imageHeightPx : 1;

  if (safeCw === 0 || safeCh === 0) {
    return {
      containerWidth: safeCw,
      containerHeight: safeCh,
      baseWidth: 0,
      baseHeight: 0,
      offsetX: 0,
      offsetY: 0,
      scale: clampScale(scale),
      panX: Number.isFinite(panX) ? panX : 0,
      panY: Number.isFinite(panY) ? panY : 0,
    };
  }

  const imageAspect = safeIw / safeIh;
  const viewportAspect = safeCw / safeCh;

  let baseWidth: number;
  let baseHeight: number;
  if (imageAspect >= viewportAspect) {
    baseWidth = safeCw;
    baseHeight = safeCw / imageAspect;
  } else {
    baseHeight = safeCh;
    baseWidth = safeCh * imageAspect;
  }

  const offsetX = (safeCw - baseWidth) / 2;
  const offsetY = (safeCh - baseHeight) / 2;

  return {
    containerWidth: safeCw,
    containerHeight: safeCh,
    baseWidth,
    baseHeight,
    offsetX,
    offsetY,
    scale: clampScale(scale),
    panX: Number.isFinite(panX) ? panX : 0,
    panY: Number.isFinite(panY) ? panY : 0,
  };
}

/**
 * Projects a normalized [0, 1]^2 point into viewport-local CSS pixels (u, v).
 */
export function forwardProjectNormalized(
  frame: ViewportFrame,
  pt: NormalizedPoint
): { x: number; y: number } {
  return {
    x: frame.offsetX + frame.panX + frame.scale * (pt.x_norm * frame.baseWidth),
    y: frame.offsetY + frame.panY + frame.scale * (pt.y_norm * frame.baseHeight),
  };
}

/**
 * Inverse-projects viewport-local CSS pixels (u, v) back to normalized [0, 1]^2 space.
 * When clamp is false (default), returns null if the point lies outside [0, 1]^2.
 */
export function inverseProjectViewportPoint(
  frame: ViewportFrame,
  localX: number,
  localY: number,
  options?: { clamp?: boolean }
): NormalizedPoint | null {
  if (frame.baseWidth <= 0 || frame.baseHeight <= 0 || frame.scale <= 0) {
    return null;
  }
  if (!Number.isFinite(localX) || !Number.isFinite(localY)) {
    return null;
  }

  const rawX = (localX - frame.offsetX - frame.panX) / (frame.scale * frame.baseWidth);
  const rawY = (localY - frame.offsetY - frame.panY) / (frame.scale * frame.baseHeight);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
    return null;
  }

  if (options?.clamp) {
    return {
      x_norm: clamp01(rawX),
      y_norm: clamp01(rawY),
    };
  }

  if (rawX < 0 || rawX > 1 || rawY < 0 || rawY > 1) {
    return null;
  }

  return { x_norm: rawX, y_norm: rawY };
}

/**
 * Inverse-projects browser PointerEvent (clientX, clientY) using viewport rect.
 */
export function inverseProjectClientPoint(
  frame: ViewportFrame,
  viewportRect: ViewportRectLike,
  clientX: number,
  clientY: number,
  options?: { clamp?: boolean }
): NormalizedPoint | null {
  return inverseProjectViewportPoint(
    frame,
    clientX - viewportRect.left,
    clientY - viewportRect.top,
    options
  );
}

/**
 * Cursor-anchored zoom keeping the normalized point underneath (anchorX, anchorY) stationary.
 */
export function zoomViewportAtPoint(
  frame: ViewportFrame,
  nextScaleRaw: number,
  anchorX: number,
  anchorY: number
): ViewportFrame {
  const nextScale = clampScale(nextScaleRaw);
  if (frame.scale <= 0 || nextScale === frame.scale) {
    return { ...frame, scale: nextScale };
  }
  const ratio = nextScale / frame.scale;
  const nextPanX = (anchorX - frame.offsetX) - ratio * (anchorX - frame.offsetX - frame.panX);
  const nextPanY = (anchorY - frame.offsetY) - ratio * (anchorY - frame.offsetY - frame.panY);

  return {
    ...frame,
    scale: nextScale,
    panX: nextPanX,
    panY: nextPanY,
  };
}

export function panViewportBy(
  frame: ViewportFrame,
  deltaX: number,
  deltaY: number
): ViewportFrame {
  return {
    ...frame,
    panX: frame.panX + (Number.isFinite(deltaX) ? deltaX : 0),
    panY: frame.panY + (Number.isFinite(deltaY) ? deltaY : 0),
  };
}

export function fitViewportToView(frame: ViewportFrame): ViewportFrame {
  return {
    ...frame,
    scale: 1,
    panX: 0,
    panY: 0,
  };
}

export function computePolygonBounds(
  vertices: readonly NormalizedPoint[]
): NormalizedBounds | null {
  if (vertices.length === 0) return null;
  let xMin = vertices[0].x_norm;
  let xMax = vertices[0].x_norm;
  let yMin = vertices[0].y_norm;
  let yMax = vertices[0].y_norm;
  for (let i = 1; i < vertices.length; i += 1) {
    const pt = vertices[i];
    if (pt.x_norm < xMin) xMin = pt.x_norm;
    if (pt.x_norm > xMax) xMax = pt.x_norm;
    if (pt.y_norm < yMin) yMin = pt.y_norm;
    if (pt.y_norm > yMax) yMax = pt.y_norm;
  }
  return { xMin, yMin, xMax, yMax };
}

/**
 * Focuses and zooms the viewport onto a normalized bounding box (e.g., a Spatial Zone)
 * with configurable margin padding, centering the box midpoint inside the container.
 */
export function focusNormalizedBox(
  frame: ViewportFrame,
  bounds: NormalizedBounds,
  paddingRatio = 0.15
): ViewportFrame {
  if (frame.baseWidth <= 0 || frame.baseHeight <= 0) {
    return frame;
  }
  const spanX = Math.max(bounds.xMax - bounds.xMin, 0.02);
  const spanY = Math.max(bounds.yMax - bounds.yMin, 0.02);
  const factor = 1 + 2 * Math.max(0, paddingRatio);

  const scaleX = frame.containerWidth / (spanX * frame.baseWidth * factor);
  const scaleY = frame.containerHeight / (spanY * frame.baseHeight * factor);
  const targetScale = clampScale(Math.min(scaleX, scaleY), 1.0, 6.0);

  const centerX = 0.5 * (bounds.xMin + bounds.xMax);
  const centerY = 0.5 * (bounds.yMin + bounds.yMax);

  const targetPanX =
    frame.containerWidth / 2 - frame.offsetX - targetScale * (centerX * frame.baseWidth);
  const targetPanY =
    frame.containerHeight / 2 - frame.offsetY - targetScale * (centerY * frame.baseHeight);

  return {
    ...frame,
    scale: targetScale,
    panX: targetPanX,
    panY: targetPanY,
  };
}

/**
 * Focuses and centers the viewport on a single normalized point (e.g., Node/Gateway Focus button).
 */
export function focusNormalizedPoint(
  frame: ViewportFrame,
  pt: NormalizedPoint,
  minScale = 2.0
): ViewportFrame {
  if (frame.baseWidth <= 0 || frame.baseHeight <= 0) {
    return frame;
  }
  const targetScale = clampScale(Math.max(frame.scale, minScale), MIN_VIEWPORT_SCALE, MAX_VIEWPORT_SCALE);
  const targetPanX =
    frame.containerWidth / 2 - frame.offsetX - targetScale * (pt.x_norm * frame.baseWidth);
  const targetPanY =
    frame.containerHeight / 2 - frame.offsetY - targetScale * (pt.y_norm * frame.baseHeight);

  return {
    ...frame,
    scale: targetScale,
    panX: targetPanX,
    panY: targetPanY,
  };
}
