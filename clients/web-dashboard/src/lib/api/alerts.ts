import type { Alert, AlertSeverity, AlertAckStatus, AlertPageResponse } from "@/types/api";
import { apiFetch } from "./client.ts";

export type AlertTimeRange =
  | "all"
  | "1h"
  | "4h"
  | "8h"
  | "12h"
  | "24h"
  | "today"
  | "7d"
  | "30d";

export const ALERT_TIME_RANGE_LABELS: Record<AlertTimeRange, string> = {
  all: "Tất cả thời gian",
  "1h": "1 giờ qua",
  "4h": "4 giờ qua",
  "8h": "8 giờ qua",
  "12h": "12 giờ qua",
  "24h": "24 giờ qua",
  today: "Hôm nay",
  "7d": "7 ngày qua",
  "30d": "30 ngày qua",
};

/**
 * Resolves the lower-bound UTC RFC3339 timestamp (`from`) for an alert time-range preset.
 * Returns undefined for "all" or unknown presets.
 */
export function resolveAlertTimeRangeFrom(
  range: AlertTimeRange | string,
  now: Date = new Date()
): string | undefined {
  const nowMs = now.getTime();
  switch (range) {
    case "all":
      return undefined;
    case "1h":
      return new Date(nowMs - 1 * 60 * 60 * 1000).toISOString();
    case "4h":
      return new Date(nowMs - 4 * 60 * 60 * 1000).toISOString();
    case "8h":
      return new Date(nowMs - 8 * 60 * 60 * 1000).toISOString();
    case "12h":
      return new Date(nowMs - 12 * 60 * 60 * 1000).toISOString();
    case "24h":
      return new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    case "today": {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      return start.toISOString();
    }
    case "7d":
      return new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
    case "30d":
      return new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
    default:
      return undefined;
  }
}

/**
 * Checks whether an alert ISO timestamp falls within the active time-range preset.
 */
export function isAlertTimestampInRange(
  timestampIso: string | null | undefined,
  range: AlertTimeRange | string,
  now: Date = new Date()
): boolean {
  const fromIso = resolveAlertTimeRangeFrom(range, now);
  if (!fromIso) {
    return true;
  }
  if (!timestampIso) {
    return false;
  }
  const tsMs = Date.parse(timestampIso);
  const fromMs = Date.parse(fromIso);
  if (Number.isNaN(tsMs) || Number.isNaN(fromMs)) {
    return false;
  }
  return tsMs >= fromMs;
}

/**
 * Formats the displayed vs total event count label for charts and event logs.
 */
export function formatAlertCountLabel(
  displayedCount: number,
  totalCount: number
): string {
  const safeDisplayed = Math.max(0, displayedCount);
  const safeTotal = Math.max(safeDisplayed, totalCount);
  if (safeTotal > safeDisplayed) {
    return `Hiển thị ${safeDisplayed} / ${safeTotal} sự kiện gần nhất`;
  }
  return `${safeTotal} sự kiện`;
}

export interface ListAlertsParams {
  limit?: number;
  cursor?: string;
  severity?: AlertSeverity;
  node_id?: number;
  gateway_id?: string;
  ack_status?: AlertAckStatus;
  from?: string;
  to?: string;
}

/**
 * Lists triggered edge violation alerts via GET /api/v1/alerts.
 * Supports pagination, severity filtering, status filtering, and UTC time-range filtering.
 */
export async function getAlerts(
  params?: ListAlertsParams,
  options?: { signal?: AbortSignal }
): Promise<AlertPageResponse> {
  return apiFetch<AlertPageResponse>("/api/v1/alerts", {
    method: "GET",
    signal: options?.signal,
    params: params
      ? {
          limit: params.limit,
          cursor: params.cursor,
          severity: params.severity,
          node_id: params.node_id,
          gateway_id: params.gateway_id,
          ack_status: params.ack_status,
          from: params.from,
          to: params.to,
        }
      : undefined,
  });
}

/**
 * Acknowledges a triggered alert via POST /api/v1/alerts/{alert_id}/acknowledge.
 * Falls back to /api/v1/alerts/{alert_id}/ack if needed.
 * Strictly enforced by backend RBAC (OPERATOR and ADMIN only).
 */
export async function acknowledgeAlert(
  alertId: string,
  acknowledgedBy?: string
): Promise<Alert> {
  const payload = acknowledgedBy ? { acknowledged_by: acknowledgedBy } : {};
  try {
    return await apiFetch<Alert>(`/api/v1/alerts/${alertId}/acknowledge`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (err) {
    // If backend uses /ack instead of /acknowledge
    if (err && typeof err === "object" && "status" in err && (err as { status: number }).status === 404) {
      return await apiFetch<Alert>(`/api/v1/alerts/${alertId}/ack`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }
    throw err;
  }
}
