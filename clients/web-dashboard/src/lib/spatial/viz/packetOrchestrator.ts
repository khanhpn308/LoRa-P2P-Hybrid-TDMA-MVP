/**
 * Pure-TypeScript LoRa Packet Domain Orchestrator (ADR-VIZ-004 Option B).
 *
 * Strictly owns Category A domain invariants without any DOM, React, GSAP,
 * or 60Hz per-frame interpolation machinery:
 * - Contract-honest `VizPacketEvent` validation (`nodeId ∈ [1..254]`, gatewayId, event keys)
 * - `60s` `observedAtIso` staleness guard
 * - 3-key FIFO deduplication (`env:`, `alert:`, `ref:`, MAX = 2000)
 * - Lossless `VizTelemetryStats` & 10s `activeRxNodeKeys` decoupled from visual slot cap
 * - `< 180 ms` rapid-repeat stagger (`+90 ms`) and 3rd+ burst severity-upgrade coalescing
 * - `MAX = 24` phase-aware visual slot eviction
 * - Surgical `handleVisibilityResume(nowMs)` partitioning expired vs surviving slots
 *
 * Pure TypeScript (100% DOM-free & JSX-free; explicit .ts relative imports).
 */

import type { AlertSeverity } from "../../../types/api.ts";
import {
  MAX_ACTIVE_ANIMATIONS,
  MAX_SEEN_EVENT_KEYS,
  RX_BADGE_TTL_MS,
} from "../realtimeQueue.ts";
import type {
  VizIngestPacketResult,
  VizPacketDirection,
  VizPacketEvent,
  VizPacketSlotDescriptor,
  VizTelemetryStats,
} from "./contracts.ts";
import { compareSeverityPriority } from "./tokens.ts";

// ==========================================
// 1. Canonical Timing & Policy Constants
// ==========================================

export const SOURCE_RIPPLE_DURATION_MS = 450;
export const SOURCE_TO_TRAVEL_LEAD_MS = 120;
export const MIN_PACKET_TRAVEL_DURATION_MS = 750;
export const MAX_PACKET_TRAVEL_DURATION_MS = 1100;
export const DESTINATION_PULSE_DURATION_MS = 480;
export const CALM_DECAY_DURATION_MS = 300;
export const DEFAULT_LINK_LENGTH_CSS_PX = 220;
export const DEFAULT_MAX_STALE_PACKET_AGE_MS = 60_000;
export const RAPID_REPEAT_WINDOW_MS = 180;
export const RAPID_REPEAT_STAGGER_STEP_MS = 90;

export function computeTravelDurationMs(
  linkLengthCssPx = DEFAULT_LINK_LENGTH_CSS_PX
): number {
  const safePx =
    Number.isFinite(linkLengthCssPx) && linkLengthCssPx > 0
      ? linkLengthCssPx
      : DEFAULT_LINK_LENGTH_CSS_PX;
  const normalized = Math.max(0, Math.min(1, (safePx - 80) / 560));
  return Math.round(
    MIN_PACKET_TRAVEL_DURATION_MS +
      normalized * (MAX_PACKET_TRAVEL_DURATION_MS - MIN_PACKET_TRAVEL_DURATION_MS)
  );
}

export function computeTotalAnimationDurationMs(travelDurationMs: number): number {
  return (
    SOURCE_TO_TRAVEL_LEAD_MS +
    travelDurationMs +
    DESTINATION_PULSE_DURATION_MS +
    CALM_DECAY_DURATION_MS
  );
}

// ==========================================
// 2. Orchestrator Options & Results
// ==========================================

export interface PacketOrchestratorOptions {
  maxConcurrent?: number;
  maxSeenKeys?: number;
  maxStalePacketAgeMs?: number;
  rxRecencyMs?: number;
  animationsEnabled?: boolean;
  /** Injectable deterministic clock for headless unit testing */
  nowFn?: () => number;
}

export interface PacketVisibilityResumeResult {
  expiredAnimationIds: string[];
  survivingSlots: VizPacketSlotDescriptor[];
}

interface InternalSlotRecord {
  animationId: string;
  eventId: string;
  alertId: string;
  eventRef: number;
  gatewayId: string;
  nodeId: number;
  nodeKey: string;
  linkKey: string;
  direction: VizPacketDirection;
  severity: AlertSeverity;
  startedAtMs: number;
  effectiveStartMs: number;
  travelDurationMs: number;
  totalDurationMs: number;
  expiresAtMs: number;
}

function buildDedupKeys(
  eventId: string,
  alertId: string,
  gatewayId: string,
  nodeId: number,
  eventRef: number
): string[] {
  const keys: string[] = [];
  if (eventId.length > 0) keys.push(`env:${eventId}`);
  if (alertId.length > 0) keys.push(`alert:${alertId}`);
  if (Number.isFinite(eventRef) && eventRef > 0) {
    keys.push(`ref:${gatewayId}:${nodeId}:${Math.trunc(eventRef)}`);
  }
  return keys;
}

function parseTimestampMs(iso: string | null): number {
  if (!iso || typeof iso !== "string") return Number.NaN;
  return Date.parse(iso);
}

function toDescriptor(
  slot: InternalSlotRecord,
  nowMs: number
): VizPacketSlotDescriptor {
  return {
    animationId: slot.animationId,
    eventId: slot.eventId,
    alertId: slot.alertId,
    eventRef: slot.eventRef,
    gatewayId: slot.gatewayId,
    nodeId: slot.nodeId,
    nodeKey: slot.nodeKey,
    linkKey: slot.linkKey,
    direction: slot.direction,
    severity: slot.severity,
    startedAtMs: slot.startedAtMs,
    effectiveStartMs: slot.effectiveStartMs,
    launchDelayMs: Math.max(0, slot.effectiveStartMs - nowMs),
    travelDurationMs: slot.travelDurationMs,
    totalDurationMs: slot.totalDurationMs,
    expiresAtMs: slot.expiresAtMs,
  };
}

// ==========================================
// 3. Domain PacketOrchestrator Class
// ==========================================

export class PacketOrchestrator {
  private readonly maxConcurrent: number;
  private readonly maxSeenKeys: number;
  private readonly maxStalePacketAgeMs: number;
  private readonly rxRecencyMs: number;
  private readonly nowFn: () => number;

  private animationsEnabled: boolean;
  private slots: InternalSlotRecord[] = [];
  private seenKeys: Map<string, number> = new Map();
  private rxExpiryByNodeKey: Map<string, number> = new Map();
  private lastAcceptedAtByNodeKey: Map<string, number> = new Map();
  private lastAcceptedAtByGatewayId: Map<string, number> = new Map();

  private totalAcceptedPackets = 0;
  private totalSpawnedAnimations = 0;
  private totalDuplicateDrops = 0;
  private totalStaleDrops = 0;
  private totalInvalidDrops = 0;
  private totalSlotEvictions = 0;
  private totalCoalescedBursts = 0;
  private seqCounter = 0;

  constructor(options?: PacketOrchestratorOptions) {
    this.maxConcurrent = Math.max(
      1,
      Math.trunc(options?.maxConcurrent ?? MAX_ACTIVE_ANIMATIONS)
    );
    this.maxSeenKeys = Math.max(
      1,
      Math.trunc(options?.maxSeenKeys ?? MAX_SEEN_EVENT_KEYS)
    );
    this.maxStalePacketAgeMs = Math.max(
      1_000,
      Math.trunc(
        options?.maxStalePacketAgeMs ?? DEFAULT_MAX_STALE_PACKET_AGE_MS
      )
    );
    this.rxRecencyMs = Math.max(
      1_000,
      Math.trunc(options?.rxRecencyMs ?? RX_BADGE_TTL_MS)
    );
    this.animationsEnabled = options?.animationsEnabled ?? true;
    this.nowFn = options?.nowFn ?? (() => Date.now());
  }

  public isAnimationsEnabled(): boolean {
    return this.animationsEnabled;
  }

  public setAnimationsEnabled(
    enabled: boolean,
    nowMs = this.nowFn()
  ): { evictedAnimationIds: string[] } {
    this.animationsEnabled = enabled;
    this.pruneExpiredState(nowMs);
    if (!enabled) {
      const evictedAnimationIds = this.slots.map((s) => s.animationId);
      this.slots = [];
      return { evictedAnimationIds };
    }
    return { evictedAnimationIds: [] };
  }

  public hasActiveSlots(nowMs = this.nowFn()): boolean {
    this.pruneExpiredState(nowMs);
    return this.slots.length > 0;
  }

  public getActiveSlotCount(nowMs = this.nowFn()): number {
    this.pruneExpiredState(nowMs);
    return this.slots.length;
  }

  public getActiveSlots(nowMs = this.nowFn()): VizPacketSlotDescriptor[] {
    this.pruneExpiredState(nowMs);
    return this.slots.map((slot) => toDescriptor(slot, nowMs));
  }

  public getActiveLinkKeys(nowMs = this.nowFn()): Set<string> {
    this.pruneExpiredState(nowMs);
    const out = new Set<string>();
    for (const slot of this.slots) {
      out.add(slot.linkKey);
    }
    return out;
  }

  public getActiveNodeKeys(nowMs = this.nowFn()): Set<string> {
    this.pruneExpiredState(nowMs);
    const out = new Set<string>();
    for (const slot of this.slots) {
      out.add(slot.nodeKey);
    }
    return out;
  }

  public getActiveGatewayIds(nowMs = this.nowFn()): Set<string> {
    this.pruneExpiredState(nowMs);
    const out = new Set<string>();
    for (const slot of this.slots) {
      out.add(slot.gatewayId);
    }
    return out;
  }

  public getTelemetryStats(nowMs = this.nowFn()): VizTelemetryStats {
    this.pruneExpiredState(nowMs);
    const nodeTimes: Record<string, number> = {};
    for (const [k, v] of this.lastAcceptedAtByNodeKey.entries()) {
      nodeTimes[k] = v;
    }
    const gwTimes: Record<string, number> = {};
    for (const [k, v] of this.lastAcceptedAtByGatewayId.entries()) {
      gwTimes[k] = v;
    }
    return {
      totalAcceptedPackets: this.totalAcceptedPackets,
      totalSpawnedAnimations: this.totalSpawnedAnimations,
      totalDuplicateDrops: this.totalDuplicateDrops,
      totalStaleDrops: this.totalStaleDrops,
      totalInvalidDrops: this.totalInvalidDrops,
      totalSlotEvictions: this.totalSlotEvictions,
      totalCoalescedBursts: this.totalCoalescedBursts,
      lastAcceptedAtByNodeKey: nodeTimes,
      lastAcceptedAtByGatewayId: gwTimes,
      activeRxNodeKeys: Array.from(this.rxExpiryByNodeKey.keys()),
    };
  }

  /**
   * Releases a visual slot once its GSAP timeline completes or is manually cancelled.
   * Does not alter lossless telemetry counters or RX recency windows.
   */
  public releaseSlot(animationId: string, nowMs = this.nowFn()): boolean {
    this.pruneExpiredState(nowMs);
    const idx = this.slots.findIndex((s) => s.animationId === animationId);
    if (idx === -1) return false;
    this.slots.splice(idx, 1);
    return true;
  }

  /**
   * Ingests a real-time LoRa gateway RX packet event.
   * Telemetry counters and 10s RX recency are ALWAYS recorded even when
   * `animationsEnabled === false` or concurrent bursts exceed `MAX = 24`.
   */
  public ingestPacket(
    event: VizPacketEvent,
    linkLengthCssPx?: number
  ): VizIngestPacketResult {
    const nowMs = this.nowFn();
    this.pruneExpiredState(nowMs);

    const gatewayId =
      typeof event.gatewayId === "string" ? event.gatewayId.trim() : "";
    const nodeId = Math.trunc(event.nodeId);
    const eventId =
      typeof event.eventId === "string" ? event.eventId.trim() : "";
    const alertId =
      typeof event.alertId === "string" ? event.alertId.trim() : "";
    const eventRef =
      Number.isFinite(event.eventRef) && event.eventRef > 0
        ? Math.trunc(event.eventRef)
        : 0;
    const direction: VizPacketDirection =
      event.direction === "downlink" ? "downlink" : "uplink";
    const severity: AlertSeverity = event.severity ?? "P3_NORMAL";

    if (
      gatewayId.length === 0 ||
      !Number.isFinite(nodeId) ||
      nodeId < 1 ||
      nodeId > 254 ||
      (eventId.length === 0 && alertId.length === 0 && eventRef === 0)
    ) {
      this.totalInvalidDrops += 1;
      return {
        acceptedTelemetry: false,
        spawnedAnimation: false,
        dropReason: "INVALID_EVENT",
      };
    }

    const observedMs = parseTimestampMs(event.observedAtIso);
    if (
      Number.isFinite(observedMs) &&
      nowMs - observedMs > this.maxStalePacketAgeMs
    ) {
      this.totalStaleDrops += 1;
      return {
        acceptedTelemetry: false,
        spawnedAnimation: false,
        dropReason: "STALE_TIMESTAMP",
      };
    }

    const dedupKeys = buildDedupKeys(
      eventId,
      alertId,
      gatewayId,
      nodeId,
      eventRef
    );
    for (const k of dedupKeys) {
      if (this.seenKeys.has(k)) {
        this.totalDuplicateDrops += 1;
        return {
          acceptedTelemetry: false,
          spawnedAnimation: false,
          dropReason: "DUPLICATE_EVENT",
        };
      }
    }
    this.recordSeenKeys(dedupKeys, nowMs);

    // Lossless telemetry ledger update (always runs when validated & deduplicated)
    const nodeKey = `${gatewayId}:${nodeId}`;
    this.totalAcceptedPackets += 1;
    this.lastAcceptedAtByNodeKey.set(nodeKey, nowMs);
    this.lastAcceptedAtByGatewayId.set(gatewayId, nowMs);
    this.rxExpiryByNodeKey.set(nodeKey, nowMs + this.rxRecencyMs);

    if (!this.animationsEnabled) {
      return {
        acceptedTelemetry: true,
        spawnedAnimation: false,
        dropReason: "ANIMATIONS_DISABLED",
      };
    }

    // Rapid-repeat < 180ms handling for the same node
    const recentSameNode = this.slots.filter(
      (s) =>
        s.nodeKey === nodeKey && nowMs - s.startedAtMs < RAPID_REPEAT_WINDOW_MS
    );

    let effectiveStartMs = nowMs;
    if (recentSameNode.length >= 2) {
      // Coalesce 3rd+ burst within 180ms into the most recent active slot
      const latest = recentSameNode[recentSameNode.length - 1];
      let upgraded = false;
      if (compareSeverityPriority(severity, latest.severity) > 0) {
        latest.severity = severity;
        upgraded = true;
      }
      latest.expiresAtMs = Math.max(
        latest.expiresAtMs,
        nowMs + latest.totalDurationMs
      );
      this.totalCoalescedBursts += 1;
      return {
        acceptedTelemetry: true,
        spawnedAnimation: false,
        coalesced: true,
        animationId: latest.animationId,
        ...(upgraded
          ? {
              upgradedAnimationId: latest.animationId,
              upgradedSeverity: latest.severity,
            }
          : {}),
        dropReason: "COALESCED_RAPID_REPEAT",
      };
    } else if (recentSameNode.length === 1) {
      const prev = recentSameNode[0];
      effectiveStartMs = Math.max(
        nowMs,
        prev.effectiveStartMs + RAPID_REPEAT_STAGGER_STEP_MS
      );
    }

    // Enforce MAX = 24 concurrent visual slots with phase-aware eviction
    let evictedAnimationId: string | undefined;
    if (this.slots.length >= this.maxConcurrent) {
      const evictIdx = this.pickEvictionIndex(nowMs);
      const [evicted] = this.slots.splice(evictIdx, 1);
      if (evicted) {
        evictedAnimationId = evicted.animationId;
        this.totalSlotEvictions += 1;
      }
    }

    const travelDurationMs = computeTravelDurationMs(linkLengthCssPx);
    const totalDurationMs = computeTotalAnimationDurationMs(travelDurationMs);

    this.seqCounter += 1;
    const animationId = `viz-pkt-${nowMs}-${this.seqCounter}`;
    const record: InternalSlotRecord = {
      animationId,
      eventId: eventId || alertId,
      alertId: alertId || eventId,
      eventRef,
      gatewayId,
      nodeId,
      nodeKey,
      linkKey: nodeKey,
      direction,
      severity,
      startedAtMs: nowMs,
      effectiveStartMs,
      travelDurationMs,
      totalDurationMs,
      expiresAtMs: effectiveStartMs + totalDurationMs,
    };

    this.slots.push(record);
    this.totalSpawnedAnimations += 1;

    return {
      acceptedTelemetry: true,
      spawnedAnimation: true,
      animationId,
      slot: toDescriptor(record, nowMs),
      ...(evictedAnimationId !== undefined ? { evictedAnimationId } : {}),
    };
  }

  /**
   * Called on `document.visibilitychange` ("visible"):
   * partitions elapsed slots (which must be killed immediately so stale bursts
   * never replay from frame 0) from still-valid sub-second slots (which GSAP can
   * surgically seek via `tl.time((nowMs - slot.effectiveStartMs) / 1000)`).
   */
  public handleVisibilityResume(
    nowMs = this.nowFn()
  ): PacketVisibilityResumeResult {
    const expiredAnimationIds: string[] = [];
    const survivingRecords: InternalSlotRecord[] = [];
    for (const slot of this.slots) {
      if (slot.expiresAtMs <= nowMs) {
        expiredAnimationIds.push(slot.animationId);
      } else {
        survivingRecords.push(slot);
      }
    }
    this.slots = survivingRecords;
    this.pruneExpiredRxRecency(nowMs);
    return {
      expiredAnimationIds,
      survivingSlots: survivingRecords.map((slot) => toDescriptor(slot, nowMs)),
    };
  }

  /**
   * Purges all active visual slot descriptors (e.g. on map switch or scenario reset).
   */
  public clearSlots(options?: {
    resetTelemetry?: boolean;
    clearSeenKeys?: boolean;
    nowMs?: number;
  }): { clearedAnimationIds: string[] } {
    const clearedAnimationIds = this.slots.map((s) => s.animationId);
    this.slots = [];
    this.rxExpiryByNodeKey.clear();

    if (options?.clearSeenKeys) {
      this.seenKeys.clear();
    }

    if (options?.resetTelemetry) {
      this.totalAcceptedPackets = 0;
      this.totalSpawnedAnimations = 0;
      this.totalDuplicateDrops = 0;
      this.totalStaleDrops = 0;
      this.totalInvalidDrops = 0;
      this.totalSlotEvictions = 0;
      this.totalCoalescedBursts = 0;
      this.lastAcceptedAtByNodeKey.clear();
      this.lastAcceptedAtByGatewayId.clear();
    }

    return { clearedAnimationIds };
  }

  private recordSeenKeys(keys: readonly string[], nowMs: number): void {
    for (const k of keys) {
      if (this.seenKeys.has(k)) {
        this.seenKeys.delete(k);
      }
      this.seenKeys.set(k, nowMs);
    }
    while (this.seenKeys.size > this.maxSeenKeys) {
      const oldestKey = this.seenKeys.keys().next().value;
      if (oldestKey === undefined) break;
      this.seenKeys.delete(oldestKey);
    }
  }

  private pruneExpiredRxRecency(nowMs: number): void {
    for (const [nodeKey, expiresAt] of this.rxExpiryByNodeKey.entries()) {
      if (expiresAt <= nowMs) {
        this.rxExpiryByNodeKey.delete(nodeKey);
      }
    }
  }

  private pruneExpiredState(nowMs: number): void {
    if (this.slots.length > 0) {
      this.slots = this.slots.filter((s) => s.expiresAtMs > nowMs);
    }
    this.pruneExpiredRxRecency(nowMs);
  }

  private slotEvictionTier(slot: InternalSlotRecord, nowMs: number): number {
    const elapsed = nowMs - slot.effectiveStartMs;
    const travelEnd = SOURCE_TO_TRAVEL_LEAD_MS + slot.travelDurationMs;
    const pulseEnd = travelEnd + DESTINATION_PULSE_DURATION_MS;
    if (elapsed >= pulseEnd) return 0; // decay (evict first)
    if (elapsed >= travelEnd) return 1; // gateway-pulse
    if (elapsed >= SOURCE_TO_TRAVEL_LEAD_MS) return 2; // packet-travel
    return 3; // source-ripple / staggered pending (evict last)
  }

  private pickEvictionIndex(nowMs: number): number {
    let bestIdx = 0;
    let bestTier = Number.POSITIVE_INFINITY;
    let bestSev = Number.POSITIVE_INFINITY;
    let bestStart = Number.POSITIVE_INFINITY;

    for (let i = 0; i < this.slots.length; i += 1) {
      const s = this.slots[i];
      const tier = this.slotEvictionTier(s, nowMs);
      const sev = compareSeverityPriority(s.severity, "P3_NORMAL");
      const start = s.effectiveStartMs;

      if (
        tier < bestTier ||
        (tier === bestTier && sev < bestSev) ||
        (tier === bestTier && sev === bestSev && start < bestStart)
      ) {
        bestIdx = i;
        bestTier = tier;
        bestSev = sev;
        bestStart = start;
      }
    }
    return bestIdx;
  }
}
