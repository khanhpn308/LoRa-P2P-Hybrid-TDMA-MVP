/**
 * Deterministic Pointer Gesture State Machine (< 5.0 CSS px click vs >= 5.0 CSS px drag).
 * Pure TypeScript (DOM-free) enforcing DEC-R0-09 and DEC-R0-07 role/mode drag locks.
 */

import type { UserRole } from "../../types/api.ts";
import type {
  NormalizedPoint,
  PointerGesturePhase,
  SpatialToolMode,
} from "../../types/spatial.ts";

export const POINTER_DRAG_THRESHOLD_PX = 5.0;

export type SpatialDeviceKind = "node" | "gateway";

export interface GestureTarget {
  kind: SpatialDeviceKind;
  gatewayId: string;
  nodeId?: number;
  origin: NormalizedPoint;
  revision?: number;
}

export interface PointerGestureState {
  phase: PointerGesturePhase;
  pointerId: number | null;
  target: GestureTarget | null;
  canDrag: boolean;
  startClientX: number;
  startClientY: number;
  currentClientX: number;
  currentClientY: number;
  maxDisplacementPx: number;
}

export type PointerGestureAction =
  | { type: "NONE" }
  | { type: "START_DRAG"; target: GestureTarget }
  | { type: "UPDATE_DRAG"; target: GestureTarget; clientX: number; clientY: number }
  | { type: "NAVIGATE_DETAIL"; target: GestureTarget }
  | { type: "COMMIT_DRAG"; target: GestureTarget; clientX: number; clientY: number }
  | { type: "ROLLBACK_DRAG"; target: GestureTarget };

export function createInitialGestureState(): PointerGestureState {
  return {
    phase: "IDLE",
    pointerId: null,
    target: null,
    canDrag: false,
    startClientX: 0,
    startClientY: 0,
    currentClientX: 0,
    currentClientY: 0,
    maxDisplacementPx: 0,
  };
}

/**
 * Determines whether the current user role and active tool mode permit dragging a marker.
 * - Demo Mode & Presentation Mode: always locked (false).
 * - VIEWER: always false.
 * - OPERATOR: Node placement only in EDIT_PLACEMENT mode (never Gateway).
 * - ADMIN: Both Node and Gateway placement in EDIT_PLACEMENT mode.
 */
export function canDragDevice(
  role: UserRole | null | undefined,
  deviceKind: SpatialDeviceKind,
  toolMode: SpatialToolMode,
  isDemoMode: boolean
): boolean {
  if (isDemoMode || toolMode !== "EDIT_PLACEMENT") {
    return false;
  }
  if (role === "ADMIN") {
    return true;
  }
  if (role === "OPERATOR") {
    return deviceKind === "node";
  }
  return false;
}

export function beginPointerGesture(
  pointerId: number,
  clientX: number,
  clientY: number,
  target: GestureTarget,
  canDrag: boolean
): PointerGestureState {
  return {
    phase: "PENDING",
    pointerId,
    target,
    canDrag,
    startClientX: clientX,
    startClientY: clientY,
    currentClientX: clientX,
    currentClientY: clientY,
    maxDisplacementPx: 0,
  };
}

export function movePointerGesture(
  state: PointerGestureState,
  pointerId: number,
  clientX: number,
  clientY: number,
  thresholdPx = POINTER_DRAG_THRESHOLD_PX
): { state: PointerGestureState; action: PointerGestureAction } {
  if (state.phase === "IDLE" || state.pointerId !== pointerId || !state.target) {
    return { state, action: { type: "NONE" } };
  }

  const dx = clientX - state.startClientX;
  const dy = clientY - state.startClientY;
  const displacement = Math.hypot(dx, dy);
  const maxDisplacementPx = Math.max(state.maxDisplacementPx, displacement);

  if (state.phase === "PENDING") {
    if (displacement < thresholdPx) {
      return {
        state: {
          ...state,
          currentClientX: clientX,
          currentClientY: clientY,
          maxDisplacementPx,
        },
        action: { type: "NONE" },
      };
    }

    if (state.canDrag) {
      return {
        state: {
          ...state,
          phase: "DRAGGING",
          currentClientX: clientX,
          currentClientY: clientY,
          maxDisplacementPx,
        },
        action: { type: "START_DRAG", target: state.target },
      };
    }

    return {
      state: {
        ...state,
        phase: "SUPPRESS_CLICK",
        currentClientX: clientX,
        currentClientY: clientY,
        maxDisplacementPx,
      },
      action: { type: "NONE" },
    };
  }

  if (state.phase === "DRAGGING") {
    return {
      state: {
        ...state,
        currentClientX: clientX,
        currentClientY: clientY,
        maxDisplacementPx,
      },
      action: {
        type: "UPDATE_DRAG",
        target: state.target,
        clientX,
        clientY,
      },
    };
  }

  return {
    state: {
      ...state,
      currentClientX: clientX,
      currentClientY: clientY,
      maxDisplacementPx,
    },
    action: { type: "NONE" },
  };
}

export function endPointerGesture(
  state: PointerGestureState,
  pointerId: number,
  clientX: number,
  clientY: number,
  thresholdPx = POINTER_DRAG_THRESHOLD_PX
): { state: PointerGestureState; action: PointerGestureAction } {
  if (state.phase === "IDLE" || state.pointerId !== pointerId || !state.target) {
    return { state: createInitialGestureState(), action: { type: "NONE" } };
  }

  const target = state.target;
  const dx = clientX - state.startClientX;
  const dy = clientY - state.startClientY;
  const finalDisplacement = Math.max(state.maxDisplacementPx, Math.hypot(dx, dy));

  if (state.phase === "PENDING") {
    if (finalDisplacement < thresholdPx) {
      return {
        state: createInitialGestureState(),
        action: { type: "NAVIGATE_DETAIL", target },
      };
    }
    return {
      state: createInitialGestureState(),
      action: { type: "NONE" },
    };
  }

  if (state.phase === "DRAGGING") {
    return {
      state: createInitialGestureState(),
      action: { type: "COMMIT_DRAG", target, clientX, clientY },
    };
  }

  return {
    state: createInitialGestureState(),
    action: { type: "NONE" },
  };
}

export function cancelPointerGesture(
  state: PointerGestureState
): { state: PointerGestureState; action: PointerGestureAction } {
  if (state.phase === "DRAGGING" && state.target) {
    return {
      state: createInitialGestureState(),
      action: { type: "ROLLBACK_DRAG", target: state.target },
    };
  }
  return {
    state: createInitialGestureState(),
    action: { type: "NONE" },
  };
}
