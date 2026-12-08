"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PacketOrchestrator } from "@/lib/spatial/viz/packetOrchestrator";
import type {
  VizIngestPacketResult,
  VizPacketEvent,
  VizPacketFlowHandle,
  VizPacketSlotDescriptor,
  VizTelemetryStats,
} from "@/lib/spatial/viz/contracts";

export interface UseGsapPacketEngineOptions {
  /** Master visual animation toggle (telemetry acceptance stays 100% lossless when false) */
  animationsEnabled?: boolean;
  /**
   * Optional manual reduced-motion override (e.g. preview workbench toolbar).
   * When undefined or null, mirrors OS `prefers-reduced-motion: reduce`.
   */
  reducedMotionOverride?: boolean | null;
  /** Concurrent visual animation slot cap (defaults to canonical MAX = 24) */
  maxConcurrent?: number;
  /** Active map / scenario key; changing it purges active visual slots cleanly */
  scopeKey?: string;
}

interface DiscreteEngineState {
  telemetryStats: VizTelemetryStats;
  activeSlots: readonly VizPacketSlotDescriptor[];
  activeLinkKeys: ReadonlySet<string>;
  activeNodeKeys: ReadonlySet<string>;
  activeGatewayIds: ReadonlySet<string>;
}

export interface UseGsapPacketEngineResult {
  packetFlowRef: React.RefObject<VizPacketFlowHandle | null>;
  telemetryStats: VizTelemetryStats;
  activeSlots: readonly VizPacketSlotDescriptor[];
  activeLinkKeys: ReadonlySet<string>;
  activeNodeKeys: ReadonlySet<string>;
  activeGatewayIds: ReadonlySet<string>;
  reducedMotion: boolean;
  ingestPacket: (
    event: VizPacketEvent,
    linkLengthCssPx?: number
  ) => VizIngestPacketResult;
  ingestBatch: (
    events: readonly VizPacketEvent[],
    linkLengthsByNodeKey?: Readonly<Record<string, number>>
  ) => VizIngestPacketResult[];
  handleSlotComplete: (animationId: string) => void;
  reanchorNode: (nodeKey: string) => void;
  reanchorGateway: (gatewayId: string) => void;
  handleVisibilityResume: (nowMs?: number) => void;
  clearAll: (options?: {
    resetTelemetry?: boolean;
    clearSeenKeys?: boolean;
  }) => void;
}

function readDiscreteState(
  orchestrator: PacketOrchestrator,
  nowMs?: number
): DiscreteEngineState {
  const t = nowMs ?? Date.now();
  return {
    telemetryStats: orchestrator.getTelemetryStats(t),
    activeSlots: orchestrator.getActiveSlots(t),
    activeLinkKeys: orchestrator.getActiveLinkKeys(t),
    activeNodeKeys: orchestrator.getActiveNodeKeys(t),
    activeGatewayIds: orchestrator.getActiveGatewayIds(t),
  };
}

/**
 * React 19 hook wiring pure-TS `PacketOrchestrator` to the imperative 24-slot
 * `GsapPacketFlowLayer` with **0 60Hz requestAnimationFrame loops** and
 * **0 per-frame React re-renders**.
 *
 * React state updates ONLY on discrete domain lifecycle transitions (packet ingest,
 * batch ingest, slot completion, map-switch clear, tab-resume, or animation toggle).
 */
export function useGsapPacketEngine(
  options?: UseGsapPacketEngineOptions
): UseGsapPacketEngineResult {
  const animationsEnabled = options?.animationsEnabled ?? true;
  const reducedMotionOverride = options?.reducedMotionOverride;
  const maxConcurrent = options?.maxConcurrent;
  const scopeKey = options?.scopeKey;

  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  const effectiveReducedMotion =
    typeof reducedMotionOverride === "boolean"
      ? reducedMotionOverride
      : systemReducedMotion;

  const orchestratorRef = useRef<PacketOrchestrator | null>(null);
  if (orchestratorRef.current === null) {
    orchestratorRef.current = new PacketOrchestrator({
      maxConcurrent,
      animationsEnabled,
    });
  }

  const packetFlowRef = useRef<VizPacketFlowHandle | null>(null);

  const [discreteState, setDiscreteState] = useState<DiscreteEngineState>(() =>
    readDiscreteState(orchestratorRef.current as PacketOrchestrator)
  );

  const syncDiscreteState = useCallback((nowMs?: number) => {
    const orchestrator = orchestratorRef.current;
    if (!orchestrator) return;
    setDiscreteState(readDiscreteState(orchestrator, nowMs));
  }, []);

  // Listen to OS `prefers-reduced-motion: reduce`
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setSystemReducedMotion(mq.matches);
    const onChange = (ev: MediaQueryListEvent) => {
      setSystemReducedMotion(ev.matches);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Sync `animationsEnabled` toggle into orchestrator & GSAP pool
  useEffect(() => {
    const orchestrator = orchestratorRef.current;
    if (!orchestrator) return;
    const { evictedAnimationIds } =
      orchestrator.setAnimationsEnabled(animationsEnabled);
    if (!animationsEnabled || evictedAnimationIds.length > 0) {
      packetFlowRef.current?.clearAll();
    }
    syncDiscreteState();
  }, [animationsEnabled, syncDiscreteState]);

  // Clear visual slots automatically when map/scenario `scopeKey` changes
  const prevScopeKeyRef = useRef<string | undefined>(scopeKey);
  useEffect(() => {
    if (prevScopeKeyRef.current !== scopeKey) {
      prevScopeKeyRef.current = scopeKey;
      const orchestrator = orchestratorRef.current;
      if (!orchestrator) return;
      packetFlowRef.current?.clearAll();
      orchestrator.clearSlots();
      syncDiscreteState();
    }
  }, [scopeKey, syncDiscreteState]);

  const handleVisibilityResume = useCallback(
    (nowMs?: number) => {
      const orchestrator = orchestratorRef.current;
      if (!orchestrator) return;
      const resumeAt = nowMs ?? Date.now();
      const { expiredAnimationIds, survivingSlots } =
        orchestrator.handleVisibilityResume(resumeAt);
      packetFlowRef.current?.syncVisibilityResume(
        expiredAnimationIds,
        survivingSlots,
        resumeAt
      );
      syncDiscreteState(resumeAt);
    },
    [syncDiscreteState]
  );

  // Surgical wall-clock sync when browser tab returns to foreground
  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        handleVisibilityResume(Date.now());
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [handleVisibilityResume]);

  const dispatchResultToFlowLayer = useCallback(
    (res: VizIngestPacketResult) => {
      const flow = packetFlowRef.current;
      if (!flow) return;
      if (res.spawnedAnimation && res.slot) {
        flow.spawnSlot(res.slot, {
          evictAnimationId: res.evictedAnimationId,
        });
      } else if (res.upgradedAnimationId && res.upgradedSeverity) {
        flow.upgradeSlotSeverity(res.upgradedAnimationId, res.upgradedSeverity);
      }
    },
    []
  );

  const ingestPacket = useCallback(
    (
      event: VizPacketEvent,
      linkLengthCssPx?: number
    ): VizIngestPacketResult => {
      const orchestrator = orchestratorRef.current;
      if (!orchestrator) {
        return {
          acceptedTelemetry: false,
          spawnedAnimation: false,
          dropReason: "INVALID_EVENT",
        };
      }
      const res = orchestrator.ingestPacket(event, linkLengthCssPx);
      dispatchResultToFlowLayer(res);
      syncDiscreteState();
      return res;
    },
    [dispatchResultToFlowLayer, syncDiscreteState]
  );

  const ingestBatch = useCallback(
    (
      events: readonly VizPacketEvent[],
      linkLengthsByNodeKey?: Readonly<Record<string, number>>
    ): VizIngestPacketResult[] => {
      const orchestrator = orchestratorRef.current;
      if (!orchestrator) return [];
      const results: VizIngestPacketResult[] = [];
      for (const ev of events) {
        const nodeKey = `${ev.gatewayId.trim()}:${Math.trunc(ev.nodeId)}`;
        const len = linkLengthsByNodeKey?.[nodeKey];
        const res = orchestrator.ingestPacket(ev, len);
        dispatchResultToFlowLayer(res);
        results.push(res);
      }
      syncDiscreteState();
      return results;
    },
    [dispatchResultToFlowLayer, syncDiscreteState]
  );

  const handleSlotComplete = useCallback(
    (animationId: string) => {
      const orchestrator = orchestratorRef.current;
      if (!orchestrator) return;
      if (orchestrator.releaseSlot(animationId)) {
        syncDiscreteState();
      }
    },
    [syncDiscreteState]
  );

  const reanchorNode = useCallback((nodeKey: string) => {
    packetFlowRef.current?.reanchorNode(nodeKey);
  }, []);

  const reanchorGateway = useCallback((gatewayId: string) => {
    packetFlowRef.current?.reanchorGateway(gatewayId);
  }, []);

  const clearAll = useCallback(
    (clearOpts?: { resetTelemetry?: boolean; clearSeenKeys?: boolean }) => {
      const orchestrator = orchestratorRef.current;
      if (!orchestrator) return;
      packetFlowRef.current?.clearAll();
      orchestrator.clearSlots(clearOpts);
      syncDiscreteState();
    },
    [syncDiscreteState]
  );

  return {
    packetFlowRef,
    telemetryStats: discreteState.telemetryStats,
    activeSlots: discreteState.activeSlots,
    activeLinkKeys: discreteState.activeLinkKeys,
    activeNodeKeys: discreteState.activeNodeKeys,
    activeGatewayIds: discreteState.activeGatewayIds,
    reducedMotion: effectiveReducedMotion,
    ingestPacket,
    ingestBatch,
    handleSlotComplete,
    reanchorNode,
    reanchorGateway,
    handleVisibilityResume,
    clearAll,
  };
}
