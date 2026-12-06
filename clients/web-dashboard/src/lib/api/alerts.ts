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

export const DEFAULT_ALERT_PAGE_LIMIT = 100;
export const DEFAULT_MAX_FETCHED_ALERTS = 2000;

function hasAlertChanged(current: Alert, updated: Alert): boolean {
  if (
    current.ack_status !== updated.ack_status ||
    current.acked_at !== updated.acked_at ||
    current.severity !== updated.severity ||
    current.event_value !== updated.event_value ||
    current.event_code !== updated.event_code ||
    current.event_ref !== updated.event_ref ||
    current.triggered_at !== updated.triggered_at ||
    current.received_at !== updated.received_at
  ) {
    return true;
  }

  const curTrigger = current.trigger;
  const updTrigger = updated.trigger;
  if (curTrigger === updTrigger) {
    return false;
  }
  if (!curTrigger || !updTrigger) {
    return true;
  }
  return (
    curTrigger.channel !== updTrigger.channel ||
    curTrigger.observed_raw !== updTrigger.observed_raw ||
    curTrigger.threshold_raw !== updTrigger.threshold_raw
  );
}

/**
 * Reconciles field updates (e.g. ack_status, acked_at, severity, trigger) from a fresh page
 * into an existing alert list without altering order or touching older-page entries.
 * Preserves referential stability when no items changed.
 */
export function reconcileAlertPageUpdates(
  existing: readonly Alert[],
  pageItems: readonly Alert[]
): Alert[] {
  if (existing.length === 0 || pageItems.length === 0) {
    return existing as Alert[];
  }

  const updatesById = new Map<string, Alert>();
  for (const item of pageItems) {
    if (!item || item.alert_id === undefined || item.alert_id === null) {
      continue;
    }
    const alertKey = String(item.alert_id);
    if (!updatesById.has(alertKey)) {
      updatesById.set(alertKey, item);
    }
  }

  if (updatesById.size === 0) {
    return existing as Alert[];
  }

  let changed = false;
  const next = existing.map((current) => {
    if (!current || current.alert_id === undefined || current.alert_id === null) {
      return current;
    }
    const updated = updatesById.get(String(current.alert_id));
    if (!updated || !hasAlertChanged(current, updated)) {
      return current;
    }
    changed = true;
    return updated;
  });

  return changed ? next : (existing as Alert[]);
}

/**
 * Builds a bounded deduplication Set from newest-first alert items in oldest-to-newest
 * insertion order so FIFO Set eviction removes the oldest alerts first.
 */
export function buildSeenAlertIdSet(
  items: readonly Pick<Alert, "alert_id">[],
  maxSize: number
): Set<string> {
  const safeMax = Number.isFinite(maxSize) ? Math.max(0, Math.floor(maxSize)) : 0;
  const seen = new Set<string>();
  if (safeMax === 0 || items.length === 0) {
    return seen;
  }

  const bounded = items.slice(0, safeMax);
  for (let i = bounded.length - 1; i >= 0; i -= 1) {
    const item = bounded[i];
    if (!item || item.alert_id === undefined || item.alert_id === null) {
      continue;
    }
    seen.add(String(item.alert_id));
  }
  return seen;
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

export interface GetAllAlertsOptions {
  signal?: AbortSignal;
  pageSize?: number;
  maxItems?: number;
  firstPage?: AlertPageResponse;
}

export interface AlertCollectionResponse {
  items: Alert[];
  total_count: number;
  truncated: boolean;
  next_cursor: string | null;
  pages_fetched: number;
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error && signal.reason.name === "AbortError") {
    return signal.reason;
  }
  const err = new Error("Alert pagination aborted");
  err.name = "AbortError";
  return err;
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
 * Fetches multiple cursor-paginated pages from GET /api/v1/alerts up to a defensive client ceiling.
 * Supports optional `firstPage` reuse, AbortSignal cancellation, alert_id deduplication,
 * and duplicate-cursor cycle protection.
 */
export async function getAllAlerts(
  params?: Omit<ListAlertsParams, "cursor">,
  options?: GetAllAlertsOptions
): Promise<AlertCollectionResponse> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw createAbortError(signal);
  }

  const rawPageSize =
    typeof options?.pageSize === "number" && Number.isFinite(options.pageSize)
      ? Math.floor(options.pageSize)
      : DEFAULT_ALERT_PAGE_LIMIT;
  const limit = Math.min(DEFAULT_ALERT_PAGE_LIMIT, Math.max(1, rawPageSize));

  const rawMaxItems =
    typeof options?.maxItems === "number" && Number.isFinite(options.maxItems)
      ? Math.floor(options.maxItems)
      : DEFAULT_MAX_FETCHED_ALERTS;
  const maxItems = Math.max(1, rawMaxItems);
  const maxPages = Math.max(1, Math.ceil(maxItems / limit));

  const items: Alert[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let backendTotalCount: number | null = null;
  let pagesFetched = 0;
  let lastNextCursor: string | null = null;
  let overflowedPage = false;

  const consumePage = (page: AlertPageResponse, isFirstPage: boolean): boolean => {
    pagesFetched += 1;

    if (
      backendTotalCount === null &&
      typeof page?.total_count === "number" &&
      Number.isFinite(page.total_count) &&
      page.total_count >= 0
    ) {
      backendTotalCount = Math.floor(page.total_count);
    }

    const pageItems = Array.isArray(page?.items) ? page.items : [];
    for (const item of pageItems) {
      if (!item || item.alert_id === undefined || item.alert_id === null) {
        continue;
      }
      const alertKey = String(item.alert_id);
      if (seenIds.has(alertKey)) {
        continue;
      }
      if (items.length >= maxItems) {
        overflowedPage = true;
        break;
      }
      seenIds.add(alertKey);
      items.push(item);
    }

    const rawCursor =
      typeof page?.next_cursor === "string" && page.next_cursor.trim().length > 0
        ? page.next_cursor
        : null;
    lastNextCursor = rawCursor;

    if (!isFirstPage && pageItems.length === 0) {
      return false;
    }
    if (items.length >= maxItems) {
      return false;
    }
    if (pagesFetched >= maxPages) {
      return false;
    }
    if (lastNextCursor === null) {
      return false;
    }
    if (seenCursors.has(lastNextCursor)) {
      return false;
    }

    return true;
  };

  let shouldContinue: boolean;
  if (options?.firstPage !== undefined) {
    shouldContinue = consumePage(options.firstPage, true);
  } else {
    let firstResp: AlertPageResponse;
    try {
      firstResp = await getAlerts({ ...params, limit }, { signal });
    } catch (err) {
      if (signal?.aborted) {
        throw createAbortError(signal);
      }
      throw err;
    }
    if (signal?.aborted) {
      throw createAbortError(signal);
    }
    shouldContinue = consumePage(firstResp, true);
  }

  while (shouldContinue && lastNextCursor !== null) {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    const currentCursor = lastNextCursor;
    seenCursors.add(currentCursor);

    let nextResp: AlertPageResponse;
    try {
      nextResp = await getAlerts(
        {
          ...params,
          limit,
          cursor: currentCursor,
        },
        { signal }
      );
    } catch (err) {
      if (signal?.aborted) {
        throw createAbortError(signal);
      }
      throw err;
    }

    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    shouldContinue = consumePage(nextResp, false);
  }

  const totalCount =
    backendTotalCount !== null
      ? Math.max(backendTotalCount, items.length)
      : items.length;

  const truncated = Boolean(
    lastNextCursor !== null || overflowedPage || totalCount > items.length
  );

  return {
    items,
    total_count: totalCount,
    truncated,
    next_cursor: lastNextCursor,
    pages_fetched: pagesFetched,
  };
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
