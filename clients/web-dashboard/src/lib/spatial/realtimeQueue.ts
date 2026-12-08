/**
 * Bounded 3-Key Deduplicated Realtime Event Queue & Contract-Honest Semantics (REQ-RT-01/02, GAP-INT-08).
 * - Deduplicates ALERT_TRIGGERED across 3 keys:
 *     1) env:${envelope.event_id}
 *     2) alert:${payload.alert_id}
 *     3) ref:${payload.gateway_id}:${payload.node_id}:${payload.event_ref} (when event_ref > 0)
 * - Caps concurrent Layer 06 animations strictly at MAX_ACTIVE_ANIMATIONS = 24.
 * - NEVER promotes persistent node status to ONLINE on ALERT_TRIGGERED.
 * - Ignores ALERT_ACKNOWLEDGED / UI alert ACK (zero fake RF waves).
 * - Purges transient animations & RX badges cleanly on Map switch / unmount.
 */

import type {
  AlertSeverity,
  AlertTriggeredPayload,
  GatewayMode,
  GatewayStatusChangedPayload,
  RealtimeEnvelope,
} from "../../types/api.ts";
import type { RealtimeWaveItem } from "../../types/spatial.ts";

export const MAX_ACTIVE_ANIMATIONS = 24;
export const MAX_SEEN_EVENT_KEYS = 2000;
export const WAVE_TTL_MS = 3200;
export const RX_BADGE_TTL_MS = 10_000;
export const RF_REFRESH_DEBOUNCE_MS = 400;

const VALID_SEVERITIES: ReadonlySet<string> = new Set<AlertSeverity>([
  "P0_EMERGENCY",
  "P1_HIGH",
  "P2_MEDIUM",
  "P3_NORMAL",
]);

const VALID_GATEWAY_MODES: ReadonlySet<string> = new Set<GatewayMode>([
  "BOOTSTRAP",
  "ACTIVE",
  "AUTONOMOUS",
  "RECOVERY",
  "FAULT",
  "OFFLINE",
]);

export function makeNodeCompositeKey(gatewayId: string, nodeId: number): string {
  return `${gatewayId.trim()}:${Math.trunc(nodeId)}`;
}

export function extractAlertTriggeredPayload(raw: unknown): AlertTriggeredPayload | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.gateway_id !== "string" || obj.gateway_id.trim() === "") {
    return null;
  }
  if (
    typeof obj.node_id !== "number" ||
    !Number.isInteger(obj.node_id) ||
    obj.node_id < 1 ||
    obj.node_id > 254
  ) {
    return null;
  }
  if (typeof obj.alert_id !== "string" || obj.alert_id.trim() === "") {
    return null;
  }
  const severity: AlertSeverity =
    typeof obj.severity === "string" && VALID_SEVERITIES.has(obj.severity)
      ? (obj.severity as AlertSeverity)
      : "P2_MEDIUM";

  const eventRef =
    typeof obj.event_ref === "number" && Number.isFinite(obj.event_ref)
      ? Math.trunc(obj.event_ref)
      : 0;
  const eventCode =
    typeof obj.event_code === "number" && Number.isFinite(obj.event_code)
      ? Math.trunc(obj.event_code)
      : 0;
  const eventValue =
    typeof obj.event_value === "number" && Number.isFinite(obj.event_value)
      ? obj.event_value
      : 0;

  return {
    gateway_id: obj.gateway_id.trim(),
    node_id: obj.node_id,
    alert_id: obj.alert_id.trim(),
    event_ref: eventRef,
    event_code: eventCode,
    event_value: eventValue,
    severity,
    triggered_at: typeof obj.triggered_at === "string" ? obj.triggered_at : null,
  };
}

export function extractGatewayStatusChangedPayload(
  raw: unknown
): GatewayStatusChangedPayload | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.gateway_id !== "string" || obj.gateway_id.trim() === "") {
    return null;
  }
  if (typeof obj.mode !== "string" || !VALID_GATEWAY_MODES.has(obj.mode)) {
    return null;
  }
  return {
    gateway_id: obj.gateway_id.trim(),
    mode: obj.mode as GatewayMode,
    last_seen_at: typeof obj.last_seen_at === "string" ? obj.last_seen_at : null,
  };
}

export interface IngestEnvelopeResult {
  enqueuedWave: RealtimeWaveItem | null;
  shouldScheduleRfRefresh: boolean;
  rxNodeKey: string | null;
  duplicate: boolean;
  ignoredReason: string | null;
}

export class SpatialRealtimeQueue {
  private readonly maxActiveAnimations: number;
  private readonly maxSeenKeys: number;
  private readonly waveTtlMs: number;
  private readonly rxBadgeTtlMs: number;

  private seenKeys: Set<string> = new Set();
  private waves: RealtimeWaveItem[] = [];
  private rxExpiryByNode: Map<string, number> = new Map();
  private seqCounter = 0;

  constructor(options?: {
    maxActiveAnimations?: number;
    maxSeenKeys?: number;
    waveTtlMs?: number;
    rxBadgeTtlMs?: number;
  }) {
    this.maxActiveAnimations = options?.maxActiveAnimations ?? MAX_ACTIVE_ANIMATIONS;
    this.maxSeenKeys = options?.maxSeenKeys ?? MAX_SEEN_EVENT_KEYS;
    this.waveTtlMs = options?.waveTtlMs ?? WAVE_TTL_MS;
    this.rxBadgeTtlMs = options?.rxBadgeTtlMs ?? RX_BADGE_TTL_MS;
  }

  private recordSeenKey(key: string): void {
    this.seenKeys.add(key);
    while (this.seenKeys.size > this.maxSeenKeys) {
      const oldest = this.seenKeys.values().next().value;
      if (oldest === undefined) break;
      this.seenKeys.delete(oldest);
    }
  }

  /**
   * Ingests a raw WebSocket RealtimeEnvelope.
   * Only ALERT_TRIGGERED produces Layer 06 waves and triggers debounced RF refresh.
   * ALERT_ACKNOWLEDGED or unknown types emit zero waves.
   */
  public ingestEnvelope(
    envelope: RealtimeEnvelope<unknown>,
    nowMs = Date.now()
  ): IngestEnvelopeResult {
    this.pruneExpired(nowMs);

    if (!envelope || typeof envelope.type !== "string") {
      return {
        enqueuedWave: null,
        shouldScheduleRfRefresh: false,
        rxNodeKey: null,
        duplicate: false,
        ignoredReason: "INVALID_ENVELOPE",
      };
    }

    if (envelope.type !== "ALERT_TRIGGERED") {
      return {
        enqueuedWave: null,
        shouldScheduleRfRefresh: false,
        rxNodeKey: null,
        duplicate: false,
        ignoredReason: `NON_ALERT_TYPE:${envelope.type}`,
      };
    }

    const payload = extractAlertTriggeredPayload(envelope.payload);
    if (!payload) {
      return {
        enqueuedWave: null,
        shouldScheduleRfRefresh: false,
        rxNodeKey: null,
        duplicate: false,
        ignoredReason: "INVALID_ALERT_PAYLOAD",
      };
    }

    const dedupKeys: string[] = [];
    if (typeof envelope.event_id === "string" && envelope.event_id.trim() !== "") {
      dedupKeys.push(`env:${envelope.event_id.trim()}`);
    }
    dedupKeys.push(`alert:${payload.alert_id}`);
    if (payload.event_ref > 0) {
      dedupKeys.push(`ref:${payload.gateway_id}:${payload.node_id}:${payload.event_ref}`);
    }

    for (const key of dedupKeys) {
      if (this.seenKeys.has(key)) {
        for (const k of dedupKeys) {
          this.recordSeenKey(k);
        }
        return {
          enqueuedWave: null,
          shouldScheduleRfRefresh: false,
          rxNodeKey: null,
          duplicate: true,
          ignoredReason: "DUPLICATE_ALERT",
        };
      }
    }

    for (const key of dedupKeys) {
      this.recordSeenKey(key);
    }

    this.seqCounter += 1;
    const wave: RealtimeWaveItem = {
      id: `wave-${nowMs}-${this.seqCounter}`,
      eventId: typeof envelope.event_id === "string" ? envelope.event_id : payload.alert_id,
      alertId: payload.alert_id,
      eventRef: payload.event_ref,
      gatewayId: payload.gateway_id,
      nodeId: payload.node_id,
      severity: payload.severity,
      eventCode: payload.event_code,
      eventValue: payload.event_value,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.waveTtlMs,
    };

    this.waves.push(wave);
    if (this.waves.length > this.maxActiveAnimations) {
      this.waves.splice(0, this.waves.length - this.maxActiveAnimations);
    }

    const rxNodeKey = makeNodeCompositeKey(payload.gateway_id, payload.node_id);
    this.rxExpiryByNode.set(rxNodeKey, nowMs + this.rxBadgeTtlMs);

    return {
      enqueuedWave: wave,
      shouldScheduleRfRefresh: true,
      rxNodeKey,
      duplicate: false,
      ignoredReason: null,
    };
  }

  public pruneExpired(nowMs = Date.now()): boolean {
    let changed = false;
    const prevWaveLen = this.waves.length;
    if (prevWaveLen > 0) {
      this.waves = this.waves.filter((w) => w.expiresAtMs > nowMs);
      if (this.waves.length !== prevWaveLen) {
        changed = true;
      }
    }

    for (const [key, exp] of this.rxExpiryByNode.entries()) {
      if (exp <= nowMs) {
        this.rxExpiryByNode.delete(key);
        changed = true;
      }
    }
    return changed;
  }

  public getActiveWaves(nowMs = Date.now()): RealtimeWaveItem[] {
    this.pruneExpired(nowMs);
    return [...this.waves];
  }

  public isNodeRxActive(gatewayId: string, nodeId: number, nowMs = Date.now()): boolean {
    const key = makeNodeCompositeKey(gatewayId, nodeId);
    const exp = this.rxExpiryByNode.get(key);
    if (exp === undefined) return false;
    if (exp <= nowMs) {
      this.rxExpiryByNode.delete(key);
      return false;
    }
    return true;
  }

  public getActiveRxNodeKeys(nowMs = Date.now()): Set<string> {
    this.pruneExpired(nowMs);
    return new Set(this.rxExpiryByNode.keys());
  }

  public getSeenKeyCount(): number {
    return this.seenKeys.size;
  }

  /**
   * Purges transient animations and RX indicators (e.g., on Map switch or unmount)
   * while optionally clearing seen keys if full reset is requested.
   */
  public reset(options?: { clearSeenKeys?: boolean }): void {
    this.waves = [];
    this.rxExpiryByNode.clear();
    if (options?.clearSeenKeys) {
      this.seenKeys.clear();
    }
  }
}
