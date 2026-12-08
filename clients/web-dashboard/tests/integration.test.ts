import { test, describe, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { login, getWsTicket } from "../src/lib/api/auth.ts";
import {
  getNodes,
  getNode,
  approveDeviceJoinRequest,
  deleteNode,
} from "../src/lib/api/nodes.ts";
import {
  getAlerts,
  getAllAlerts,
  reconcileAlertPageUpdates,
  buildSeenAlertIdSet,
  DEFAULT_ALERT_PAGE_LIMIT,
  DEFAULT_MAX_FETCHED_ALERTS,
  acknowledgeAlert,
  resolveAlertTimeRangeFrom,
  isAlertTimestampInRange,
  formatAlertCountLabel,
} from "../src/lib/api/alerts.ts";
import { getGatewayStatus, getChannels, getGateways } from "../src/lib/api/gateways.ts";
import { provisionDevice } from "../src/lib/api/provisioning.ts";
import { getUsers, getUser, createUser } from "../src/lib/api/users.ts";
import { getWsBaseUrl } from "../src/lib/realtime/useWebSocketHub.ts";

describe("Web Integration Services & Realtime Contracts", () => {
  beforeEach(() => {
    mock.restoreAll();
    (globalThis as unknown as { window: unknown }).window = {
      location: { pathname: "/monitoring", href: "/monitoring" },
      dispatchEvent: () => true,
    };
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (k: string) => (k === "access_token" ? "valid-jwt-token" : null),
      setItem: () => {},
      removeItem: () => {},
    };
  });

  test("POST /api/v1/auth/login handles valid credentials (ADR-0005)", async () => {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      assert.strictEqual(init?.method, "POST");
      assert.ok(String(input).includes("/api/v1/auth/login"));
      return new Response(
        JSON.stringify({
          access_token: "REPLACE_WITH_TEST_ACCESS_TOKEN",
          token_type: "Bearer",
          expires_in: 3600,
          role: "ADMIN",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const resp = await login({ username: "admin01", password: "REPLACE_WITH_TEST_PASSWORD" });
    assert.strictEqual(resp.access_token, "REPLACE_WITH_TEST_ACCESS_TOKEN");
    assert.strictEqual(resp.role, "ADMIN");
    assert.strictEqual(resp.expires_in, 3600);
  });

  test("POST /api/v1/auth/ws-ticket requests single-use handshake ticket", async () => {
    let capturedAuth: string | null = null;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      assert.strictEqual(init?.method, "POST");
      assert.ok(String(input).includes("/api/v1/auth/ws-ticket"));
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("Authorization");
      return new Response(
        JSON.stringify({
          ticket: "f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2",
          expires_in: 30,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const ticketResp = await getWsTicket();
    assert.strictEqual(capturedAuth, "Bearer valid-jwt-token");
    assert.strictEqual(ticketResp.ticket.length, 64);
    assert.strictEqual(ticketResp.expires_in, 30);
  });

  test("getWsBaseUrl correctly converts http to ws", () => {
    const wsUrl = getWsBaseUrl();
    assert.ok(wsUrl.startsWith("ws://") || wsUrl.startsWith("wss://"));
  });

  test("GET /api/v1/nodes returns confirmed nodes list", async () => {
    globalThis.fetch = async (input: RequestInfo | URL) => {
      assert.ok(String(input).includes("/api/v1/nodes"));
      return new Response(
        JSON.stringify({
          items: [
            {
              node_id: 12,
              gateway_id: "GW-01",
              name: "Node-12",
              last_seen_at: "2026-11-08T03:00:00Z",
              status: "ONLINE",
            },
          ],
          next_cursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const page = await getNodes({ limit: 10 });
    assert.strictEqual(page.items.length, 1);
    assert.strictEqual(page.items[0].node_id, 12);
    assert.strictEqual(page.items[0].status, "ONLINE");

    const single = await getNode(12);
    assert.ok(single);
    assert.strictEqual(single?.node_id, 12);
  });

  test("GET /api/v1/alerts and POST /api/v1/alerts/{id}/acknowledge flow", async () => {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.includes("/acknowledge")) {
        assert.strictEqual(init?.method, "POST");
        return new Response(
          JSON.stringify({
            alert_id: "101",
            node_id: 12,
            gateway_id: "GW-01",
            event_ref: 1,
            event_code: 1,
            event_value: 850,
            severity: "P0_EMERGENCY",
            triggered_at: "2026-11-08T03:00:00Z",
            received_at: "2026-11-08T03:00:01Z",
            ack_status: "ACKNOWLEDGED",
            acked_at: "2026-11-08T03:05:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              alert_id: "101",
              node_id: 12,
              gateway_id: "GW-01",
              event_ref: 1,
              event_code: 1,
              event_value: 850,
              severity: "P0_EMERGENCY",
              triggered_at: "2026-11-08T03:00:00Z",
              received_at: "2026-11-08T03:00:01Z",
              ack_status: "UNACKNOWLEDGED",
              acked_at: null,
            },
          ],
          next_cursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const alerts = await getAlerts();
    assert.strictEqual(alerts.items.length, 1);
    assert.strictEqual(alerts.items[0].ack_status, "UNACKNOWLEDGED");

    const acked = await acknowledgeAlert("101", "operator");
    assert.strictEqual(acked.ack_status, "ACKNOWLEDGED");
  });

  test("GET /api/v1/alerts forwards from/to query params, omits when absent, and parses total_count", async () => {
    const capturedUrls: string[] = [];
    let capturedSignal: AbortSignal | null | undefined;
    const fiftyItems = Array.from({ length: 50 }, (_, idx) => ({
      alert_id: String(1000 - idx),
      node_id: 12,
      gateway_id: "GW-01",
      event_ref: idx + 1,
      event_code: 1,
      event_value: 1,
      severity: "P1_HIGH",
      triggered_at: "2026-11-08T03:00:00Z",
      received_at: "2026-11-08T03:00:01Z",
      ack_status: "UNACKNOWLEDGED",
      acked_at: null,
    }));

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrls.push(String(input));
      capturedSignal = init?.signal;
      return new Response(
        JSON.stringify({
          items: fiftyItems,
          next_cursor: "951",
          total_count: 195,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const ac = new AbortController();
    const withRange = await getAlerts(
      {
        node_id: 12,
        gateway_id: "GW-01",
        limit: 50,
        from: "2026-11-07T03:00:00.000Z",
        to: "2026-11-08T03:00:00.000Z",
      },
      { signal: ac.signal }
    );
    assert.strictEqual(withRange.items.length, 50);
    assert.strictEqual(withRange.total_count, 195);
    assert.strictEqual(withRange.next_cursor, "951");
    assert.strictEqual(capturedSignal, ac.signal);

    const parsedWithRange = new URL(capturedUrls[0]);
    assert.strictEqual(parsedWithRange.searchParams.get("from"), "2026-11-07T03:00:00.000Z");
    assert.strictEqual(parsedWithRange.searchParams.get("to"), "2026-11-08T03:00:00.000Z");
    assert.strictEqual(parsedWithRange.searchParams.get("limit"), "50");

    await getAlerts({ node_id: 12, limit: 50 });
    const parsedWithoutRange = new URL(capturedUrls[1]);
    assert.strictEqual(parsedWithoutRange.searchParams.has("from"), false);
    assert.strictEqual(parsedWithoutRange.searchParams.has("to"), false);
  });

  test("resolveAlertTimeRangeFrom computes exact UTC ISO bounds for all presets", () => {
    const fixedNow = new Date("2026-11-08T15:30:45.500Z");
    const expectedTodayStart = new Date(fixedNow);
    expectedTodayStart.setHours(0, 0, 0, 0);

    assert.strictEqual(resolveAlertTimeRangeFrom("all", fixedNow), undefined);
    assert.strictEqual(resolveAlertTimeRangeFrom("1h", fixedNow), "2026-11-08T14:30:45.500Z");
    assert.strictEqual(resolveAlertTimeRangeFrom("4h", fixedNow), "2026-11-08T11:30:45.500Z");
    assert.strictEqual(resolveAlertTimeRangeFrom("8h", fixedNow), "2026-11-08T07:30:45.500Z");
    assert.strictEqual(resolveAlertTimeRangeFrom("12h", fixedNow), "2026-11-08T03:30:45.500Z");
    assert.strictEqual(resolveAlertTimeRangeFrom("24h", fixedNow), "2026-11-07T15:30:45.500Z");
    assert.strictEqual(resolveAlertTimeRangeFrom("today", fixedNow), expectedTodayStart.toISOString());
    assert.strictEqual(resolveAlertTimeRangeFrom("7d", fixedNow), "2026-11-01T15:30:45.500Z");
    assert.strictEqual(resolveAlertTimeRangeFrom("30d", fixedNow), "2026-10-09T15:30:45.500Z");
    assert.strictEqual(resolveAlertTimeRangeFrom("unknown-preset", fixedNow), undefined);
  });

  test("formatAlertCountLabel formats truncated, exact, and clamped event counts", () => {
    assert.strictEqual(
      formatAlertCountLabel(50, 195),
      "Hiển thị 50 / 195 sự kiện gần nhất"
    );
    assert.strictEqual(formatAlertCountLabel(12, 12), "12 sự kiện");
    assert.strictEqual(formatAlertCountLabel(0, 0), "0 sự kiện");
    assert.strictEqual(formatAlertCountLabel(5, 3), "5 sự kiện");
    assert.strictEqual(formatAlertCountLabel(5, 0), "5 sự kiện");
    assert.strictEqual(formatAlertCountLabel(0, -1), "0 sự kiện");
    assert.strictEqual(formatAlertCountLabel(-2, -1), "0 sự kiện");
  });

  test("isAlertTimestampInRange validates active time-range presets and edge cases", () => {
    const fixedNow = new Date("2026-11-08T15:30:45.500Z");
    const todayStart = new Date(fixedNow);
    todayStart.setHours(0, 0, 0, 0);

    // "all" accepts any event (no lower bound)
    assert.strictEqual(isAlertTimestampInRange("2025-01-01T00:00:00.000Z", "all", fixedNow), true);
    assert.strictEqual(isAlertTimestampInRange(null, "all", fixedNow), true);
    assert.strictEqual(isAlertTimestampInRange(undefined, "all", fixedNow), true);

    // "1h" exact boundary, in-window, and delayed/buffered out-of-window historical alert
    const from1h = resolveAlertTimeRangeFrom("1h", fixedNow)!;
    assert.strictEqual(isAlertTimestampInRange(from1h, "1h", fixedNow), true);
    assert.strictEqual(isAlertTimestampInRange("2026-11-08T15:00:00.000Z", "1h", fixedNow), true);
    assert.strictEqual(
      isAlertTimestampInRange(new Date(Date.parse(from1h) - 1).toISOString(), "1h", fixedNow),
      false
    );
    assert.strictEqual(isAlertTimestampInRange("2026-11-08T13:00:00.000Z", "1h", fixedNow), false);

    // "24h"
    const from24h = resolveAlertTimeRangeFrom("24h", fixedNow)!;
    assert.strictEqual(isAlertTimestampInRange(from24h, "24h", fixedNow), true);
    assert.strictEqual(isAlertTimestampInRange("2026-11-08T00:00:00.000Z", "24h", fixedNow), true);
    assert.strictEqual(
      isAlertTimestampInRange(new Date(Date.parse(from24h) - 1000).toISOString(), "24h", fixedNow),
      false
    );

    // "today"
    assert.strictEqual(isAlertTimestampInRange(todayStart.toISOString(), "today", fixedNow), true);
    assert.strictEqual(isAlertTimestampInRange(fixedNow.toISOString(), "today", fixedNow), true);
    assert.strictEqual(
      isAlertTimestampInRange(new Date(todayStart.getTime() - 1).toISOString(), "today", fixedNow),
      false
    );

    // "30d"
    const from30d = resolveAlertTimeRangeFrom("30d", fixedNow)!;
    assert.strictEqual(isAlertTimestampInRange(from30d, "30d", fixedNow), true);
    assert.strictEqual(isAlertTimestampInRange("2026-10-20T00:00:00.000Z", "30d", fixedNow), true);
    assert.strictEqual(
      isAlertTimestampInRange(new Date(Date.parse(from30d) - 1).toISOString(), "30d", fixedNow),
      false
    );

    // Missing or invalid timestamps under bounded preset
    assert.strictEqual(isAlertTimestampInRange(null, "1h", fixedNow), false);
    assert.strictEqual(isAlertTimestampInRange(undefined, "1h", fixedNow), false);
    assert.strictEqual(isAlertTimestampInRange("", "1h", fixedNow), false);
    assert.strictEqual(isAlertTimestampInRange("not-a-timestamp", "1h", fixedNow), false);
  });

  test("getAllAlerts paginates across multiple cursors (>100 items, e.g. 255 across 3 pages)", async () => {
    assert.strictEqual(DEFAULT_ALERT_PAGE_LIMIT, 100);
    assert.strictEqual(DEFAULT_MAX_FETCHED_ALERTS, 2000);

    const makeAlert = (idx: number) => ({
      alert_id: String(255 - idx),
      node_id: 12,
      gateway_id: "GW-01",
      event_ref: idx + 1,
      event_code: 1,
      event_value: 400 + (idx % 50),
      severity: "P1_HIGH" as const,
      triggered_at: new Date(Date.parse("2026-11-08T03:00:00Z") - idx * 60_000).toISOString(),
      received_at: new Date(Date.parse("2026-11-08T03:00:01Z") - idx * 60_000).toISOString(),
      ack_status: "UNACKNOWLEDGED" as const,
      acked_at: null,
    });

    const pages: Record<string, { items: ReturnType<typeof makeAlert>[]; next_cursor: string | null; total_count: number }> = {
      "": {
        items: Array.from({ length: 100 }, (_, i) => makeAlert(i)),
        next_cursor: "cursor-page-2",
        total_count: 255,
      },
      "cursor-page-2": {
        items: Array.from({ length: 100 }, (_, i) => makeAlert(100 + i)),
        next_cursor: "cursor-page-3",
        total_count: 255,
      },
      "cursor-page-3": {
        items: Array.from({ length: 55 }, (_, i) => makeAlert(200 + i)),
        next_cursor: null,
        total_count: 255,
      },
    };

    const capturedUrls: URL[] = [];
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      capturedUrls.push(url);
      const cursor = url.searchParams.get("cursor") ?? "";
      const payload = pages[cursor];
      assert.ok(payload, `unexpected cursor ${cursor}`);
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const result = await getAllAlerts({
      node_id: 12,
      gateway_id: "GW-01",
      from: "2026-11-01T00:00:00.000Z",
    });

    assert.strictEqual(result.items.length, 255);
    assert.strictEqual(result.total_count, 255);
    assert.strictEqual(result.truncated, false);
    assert.strictEqual(result.next_cursor, null);
    assert.strictEqual(result.pages_fetched, 3);
    assert.strictEqual(capturedUrls.length, 3);
    assert.strictEqual(capturedUrls[0].searchParams.get("limit"), "100");
    assert.strictEqual(capturedUrls[0].searchParams.get("cursor"), null);
    assert.strictEqual(capturedUrls[1].searchParams.get("cursor"), "cursor-page-2");
    assert.strictEqual(capturedUrls[2].searchParams.get("cursor"), "cursor-page-3");
    assert.strictEqual(capturedUrls[2].searchParams.get("from"), "2026-11-01T00:00:00.000Z");
  });

  test("getAllAlerts enforces defensive maxItems ceiling, marks truncated, and preserves total_count", async () => {
    let fetchCount = 0;
    globalThis.fetch = async (input: RequestInfo | URL) => {
      fetchCount += 1;
      const url = new URL(String(input));
      const limit = Number(url.searchParams.get("limit") || "100");
      const pageIdx = fetchCount - 1;
      const items = Array.from({ length: limit }, (_, i) => ({
        alert_id: String(5000 - (pageIdx * limit + i)),
        node_id: 12,
        gateway_id: "GW-01",
        event_ref: i + 1,
        event_code: 1,
        event_value: 100,
        severity: "P2_MEDIUM",
        triggered_at: "2026-11-08T03:00:00Z",
        received_at: "2026-11-08T03:00:01Z",
        ack_status: "UNACKNOWLEDGED",
        acked_at: null,
      }));
      return new Response(
        JSON.stringify({
          items,
          next_cursor: `c-${fetchCount + 1}`,
          total_count: 500,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const result = await getAllAlerts(
      { node_id: 12 },
      { pageSize: 100, maxItems: 250 }
    );

    assert.strictEqual(result.items.length, 250);
    assert.strictEqual(result.total_count, 500);
    assert.strictEqual(result.truncated, true);
    assert.strictEqual(result.pages_fetched, 3);
    assert.strictEqual(fetchCount, 3);
  });

  test("getAllAlerts cancels immediately on pre-aborted and mid-pagination AbortSignal", async () => {
    // 1. Pre-aborted signal -> 0 HTTP requests
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify({ items: [], next_cursor: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      () => getAllAlerts({ node_id: 12 }, { signal: preAborted.signal }),
      (err: unknown) => err instanceof Error && err.name === "AbortError"
    );
    assert.strictEqual(calls, 0);

    // 2. Aborted mid-pagination (right after page 1 returns) -> never fetches page 2
    const midAc = new AbortController();
    let midCalls = 0;
    globalThis.fetch = async () => {
      midCalls += 1;
      midAc.abort();
      return new Response(
        JSON.stringify({
          items: [
            {
              alert_id: "901",
              node_id: 12,
              gateway_id: "GW-01",
              event_ref: 1,
              event_code: 1,
              event_value: 50,
              severity: "P1_HIGH",
              triggered_at: "2026-11-08T03:00:00Z",
              received_at: "2026-11-08T03:00:01Z",
              ack_status: "UNACKNOWLEDGED",
              acked_at: null,
            },
          ],
          next_cursor: "next-after-abort",
          total_count: 100,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    await assert.rejects(
      () => getAllAlerts({ node_id: 12 }, { signal: midAc.signal }),
      (err: unknown) => err instanceof Error && err.name === "AbortError"
    );
    assert.strictEqual(midCalls, 1);
  });

  test("getAllAlerts deduplicates alert_id across pages, reuses firstPage, and guards cursor cycles", async () => {
    const makeItem = (id: string) => ({
      alert_id: id,
      node_id: 12,
      gateway_id: "GW-01",
      event_ref: 1,
      event_code: 1,
      event_value: 10,
      severity: "P2_MEDIUM" as const,
      triggered_at: "2026-11-08T03:00:00Z",
      received_at: "2026-11-08T03:00:01Z",
      ack_status: "UNACKNOWLEDGED" as const,
      acked_at: null,
    });

    // 1. firstPage reuse + cross-page deduplication
    const requestedCursors: (string | null)[] = [];
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      requestedCursors.push(url.searchParams.get("cursor"));
      return new Response(
        JSON.stringify({
          items: [makeItem("A2"), makeItem("A3"), makeItem("A4")],
          next_cursor: null,
          total_count: 4,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const dedupResult = await getAllAlerts(
      { node_id: 12 },
      {
        firstPage: {
          items: [makeItem("A1"), makeItem("A2")],
          next_cursor: "c-2",
          total_count: 4,
        },
      }
    );

    assert.deepStrictEqual(requestedCursors, ["c-2"]);
    assert.deepStrictEqual(
      dedupResult.items.map((a) => a.alert_id),
      ["A1", "A2", "A3", "A4"]
    );
    assert.strictEqual(dedupResult.pages_fetched, 2);
    assert.strictEqual(dedupResult.truncated, false);
    assert.strictEqual(dedupResult.total_count, 4);

    // 2. Duplicate cursor cycle guard prevents infinite loop
    let cycleCalls = 0;
    globalThis.fetch = async () => {
      cycleCalls += 1;
      return new Response(
        JSON.stringify({
          items: [makeItem(`C-${cycleCalls}`)],
          next_cursor: "stuck-cursor",
          total_count: 99,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const cycleResult = await getAllAlerts({ node_id: 12 }, { pageSize: 10, maxItems: 500 });
    assert.strictEqual(cycleCalls, 2);
    assert.strictEqual(cycleResult.pages_fetched, 2);
    assert.strictEqual(cycleResult.truncated, true);
    assert.strictEqual(cycleResult.next_cursor, "stuck-cursor");

    // 3. Subsequent empty page stops pagination even with non-null cursor
    let emptyPageCalls = 0;
    globalThis.fetch = async () => {
      emptyPageCalls += 1;
      return new Response(
        JSON.stringify({
          items: [],
          next_cursor: "phantom-cursor",
          total_count: 2,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const emptyFollowup = await getAllAlerts(
      { node_id: 12 },
      {
        firstPage: {
          items: [makeItem("E1"), makeItem("E2")],
          next_cursor: "c-empty",
          total_count: 2,
        },
      }
    );
    assert.strictEqual(emptyPageCalls, 1);
    assert.strictEqual(emptyFollowup.items.length, 2);
    assert.strictEqual(emptyFollowup.pages_fetched, 2);
  });

  test("reconcileAlertPageUpdates applies page-1 field changes, preserves older alerts, and keeps reference when unchanged", () => {
    const baseAlerts = [
      {
        alert_id: "300",
        node_id: 12,
        gateway_id: "GW-01",
        event_ref: 3,
        event_code: 1,
        event_value: 850,
        severity: "P0_EMERGENCY" as const,
        triggered_at: "2026-11-08T03:02:00Z",
        received_at: "2026-11-08T03:02:01Z",
        ack_status: "UNACKNOWLEDGED" as const,
        acked_at: null,
        trigger: { channel: 1, observed_raw: 850, threshold_raw: 800 },
      },
      {
        alert_id: "299",
        node_id: 12,
        gateway_id: "GW-01",
        event_ref: 2,
        event_code: 1,
        event_value: 620,
        severity: "P1_HIGH" as const,
        triggered_at: "2026-11-08T03:01:00Z",
        received_at: "2026-11-08T03:01:01Z",
        ack_status: "UNACKNOWLEDGED" as const,
        acked_at: null,
      },
      {
        alert_id: "150",
        node_id: 12,
        gateway_id: "GW-01",
        event_ref: 1,
        event_code: 1,
        event_value: 410,
        severity: "P2_MEDIUM" as const,
        triggered_at: "2026-11-08T02:00:00Z",
        received_at: "2026-11-08T02:00:01Z",
        ack_status: "UNACKNOWLEDGED" as const,
        acked_at: null,
      },
    ];

    // Empty inputs preserve reference safely
    const emptyArr: typeof baseAlerts = [];
    assert.strictEqual(reconcileAlertPageUpdates(emptyArr, baseAlerts), emptyArr);
    assert.strictEqual(reconcileAlertPageUpdates(baseAlerts, []), baseAlerts);

    // Identical page-1 items return exact same array reference (no unnecessary re-render)
    const unchangedPage1 = [
      { ...baseAlerts[0], trigger: { channel: 1, observed_raw: 850, threshold_raw: 800 } },
      { ...baseAlerts[1] },
    ];
    assert.strictEqual(reconcileAlertPageUpdates(baseAlerts, unchangedPage1), baseAlerts);

    // Ack update on page 1 reconciles matching alert while preserving order and untouched page-2 alert
    const updatedPage1 = [
      {
        ...baseAlerts[0],
        ack_status: "ACKNOWLEDGED" as const,
        acked_at: "2026-11-08T03:05:00Z",
      },
      { ...baseAlerts[1] },
    ];
    const reconciled = reconcileAlertPageUpdates(baseAlerts, updatedPage1);
    assert.notStrictEqual(reconciled, baseAlerts);
    assert.deepStrictEqual(
      reconciled.map((a) => a.alert_id),
      ["300", "299", "150"]
    );
    assert.strictEqual(reconciled[0].ack_status, "ACKNOWLEDGED");
    assert.strictEqual(reconciled[0].acked_at, "2026-11-08T03:05:00Z");
    assert.strictEqual(reconciled[1], baseAlerts[1]);
    assert.strictEqual(reconciled[2], baseAlerts[2]);

    // Trigger field change is detected
    const triggerUpdatedPage1 = [
      {
        ...baseAlerts[0],
        trigger: { channel: 1, observed_raw: 860, threshold_raw: 800 },
      },
    ];
    const triggerReconciled = reconcileAlertPageUpdates(baseAlerts, triggerUpdatedPage1);
    assert.notStrictEqual(triggerReconciled, baseAlerts);
    assert.strictEqual(triggerReconciled[0].trigger?.observed_raw, 860);
  });

  test("buildSeenAlertIdSet inserts newest-first items oldest-to-newest and preserves FIFO eviction order", () => {
    // Edge cases: empty items, 0 / negative / NaN maxSize
    assert.strictEqual(buildSeenAlertIdSet([], 10).size, 0);
    assert.strictEqual(buildSeenAlertIdSet([{ alert_id: "1" }], 0).size, 0);
    assert.strictEqual(buildSeenAlertIdSet([{ alert_id: "1" }], -5).size, 0);
    assert.strictEqual(buildSeenAlertIdSet([{ alert_id: "1" }], Number.NaN).size, 0);

    // Backend order is newest-first: A5 (newest) -> A1 (oldest)
    const backendNewestFirst = [
      { alert_id: "A5" },
      { alert_id: "A4" },
      { alert_id: "A3" },
      { alert_id: "A2" },
      { alert_id: "A1" },
    ];

    const maxSize = 3;
    const seen = buildSeenAlertIdSet(backendNewestFirst, maxSize);

    // Capped to newest 3 items (A5, A4, A3), stored oldest -> newest: A3, A4, A5
    assert.deepStrictEqual(Array.from(seen), ["A3", "A4", "A5"]);

    // Subsequent WS arrivals + FIFO eviction evict oldest REST alerts first and retain newest REST alert (A5)
    for (const incomingWsId of ["A6", "A7"]) {
      seen.add(incomingWsId);
      while (seen.size > maxSize) {
        const oldest = seen.values().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
    }

    assert.deepStrictEqual(Array.from(seen), ["A5", "A6", "A7"]);
    assert.strictEqual(seen.has("A5"), true);
    assert.strictEqual(seen.has("A3"), false);
    assert.strictEqual(seen.has("A4"), false);
  });

  test("POST /api/v1/devices/provision submits key registration payload", async () => {
    let capturedBody = "";
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      assert.strictEqual(init?.method, "POST");
      assert.ok(String(input).includes("/api/v1/devices/provision"));
      capturedBody = String(init?.body);
      return new Response(
        JSON.stringify({
          device_mac: "e45f0134bc09",
          network_id: 1,
          generation: 1,
          status: "PROVISIONED",
          created_at: "2026-11-08T03:00:00Z",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const res = await provisionDevice({
      network_id: 1,
      device_mac: "e45f0134bc09",
      k_join: "0102030405060708090a0b0c0d0e0f10",
      generation: 1,
    });

    assert.strictEqual(res.status, "PROVISIONED");
    assert.strictEqual(res.device_mac, "e45f0134bc09");
    assert.ok(capturedBody.includes('"device_mac":"e45f0134bc09"'));
  });

  test("GET /api/v1/gateways/{id}/status and channels aggregation", async () => {
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/channels")) {
        return new Response(
          JSON.stringify([
            {
              channel_id: "CH01",
              frequency_hz: 920500000,
              bandwidth_hz: 125000,
              status: "ALLOCATED",
              assigned_gateway_id: "GW-01",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          gateway_id: "GW-01",
          mode: "ACTIVE",
          active_schedule_version: 3,
          last_seen_at: "2026-11-08T03:00:00Z",
          rf_duty_permille: 12,
          node_count: 5,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const status = await getGatewayStatus("GW-01");
    assert.strictEqual(status.mode, "ACTIVE");
    assert.strictEqual(status.active_schedule_version, 3);

    const channels = await getChannels();
    assert.strictEqual(channels.length, 1);
    assert.strictEqual(channels[0].channel_id, "CH01");

    const gws = await getGateways();
    assert.ok(gws.length > 0);
    const gw01 = gws.find((g) => g.gateway_id === "GW-01");
    assert.ok(gw01);
    assert.strictEqual(gw01?.online, true);
    assert.strictEqual(gw01?.operating, true);
  });

  test("GET /api/v1/users and POST /api/v1/users user management lifecycle", async () => {
    let capturedMethod = "";
    let capturedBody: Record<string, string> | null = null;

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      capturedMethod = init?.method || "GET";

      if (capturedMethod === "POST" && url.includes("/api/v1/users")) {
        capturedBody = JSON.parse(init?.body as string);
        return new Response(
          JSON.stringify({
            id: "uuid-new-op",
            username: capturedBody?.username,
            full_name: capturedBody?.full_name,
            email: capturedBody?.email,
            role: capturedBody?.role,
            is_active: true,
            created_at: "2026-11-08T07:00:00Z",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("/api/v1/users/newoperator")) {
        return new Response(
          JSON.stringify({
            id: "uuid-new-op",
            username: "newoperator",
            full_name: "Nguyen Van New",
            email: "new@lora.vn",
            role: "OPERATOR",
            is_active: true,
            created_at: "2026-11-08T07:00:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify([
          {
            id: "uuid-admin",
            username: "admin",
            full_name: "Quản trị viên Hệ thống",
            role: "ADMIN",
            is_active: true,
            created_at: "2026-11-08T03:00:00Z",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    // 1. List users
    const userList = await getUsers();
    assert.strictEqual(userList.length, 1);
    assert.strictEqual(userList[0].username, "admin");

    // 2. Create user with password
    const created = await createUser({
      username: "newoperator",
      full_name: "Nguyen Van New",
      email: "new@lora.vn",
      password: "REPLACE_WITH_TEST_PASSWORD",
      role: "OPERATOR",
    });
    assert.strictEqual(capturedMethod, "POST");
    assert.strictEqual((capturedBody as Record<string, string> | null)?.username, "newoperator");
    assert.strictEqual((capturedBody as Record<string, string> | null)?.password, "REPLACE_WITH_TEST_PASSWORD");
    assert.strictEqual(created.username, "newoperator");

    // 3. Get user details
    const fetched = await getUser("newoperator");
    assert.strictEqual(fetched.username, "newoperator");
    assert.strictEqual(fetched.full_name, "Nguyen Van New");
  });

  test("WU-06: approveDeviceJoinRequest sends optional map_id, preserves map_assignment_warning, and deleteNode scopes ?gateway_id=", async () => {
    const captured: Array<{ url: string; method: string; body?: string }> = [];
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || "GET";
      captured.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

      if (url.includes("/devices/requests/42/approve")) {
        const parsed = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            id: 42,
            device_mac: "e45f0134bc09",
            gateway_id: "GW-01",
            rssi: -78,
            snr: 8.5,
            status: "APPROVED",
            assigned_node_id: 1,
            map_id: parsed.map_id ?? null,
            map_assignment_warning: parsed.map_id === "999" ? "MAP_NOT_FOUND: approved without spatial assignment" : null,
            created_at: "2026-11-08T03:00:00Z",
            updated_at: "2026-11-08T03:00:01Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/v1/nodes/1") && method === "DELETE") {
        return new Response(JSON.stringify({ status: "DELETED", node_id: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/v1/nodes")) {
        const parsedUrl = new URL(url);
        const gw = parsedUrl.searchParams.get("gateway_id");
        return new Response(
          JSON.stringify({
            items: [
              {
                node_id: 1,
                gateway_id: gw || "GW-01",
                name: `Node-${gw || "GW-01"}`,
                last_seen_at: "2026-11-08T03:00:00Z",
                last_rssi_dbm: -80,
                last_snr_db: 7.5,
                battery_mv: 3300,
                status: "ONLINE",
              },
            ],
            next_cursor: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    };

    const withMap = await approveDeviceJoinRequest(42, { mapId: "1" });
    assert.strictEqual(withMap.map_id, "1");
    assert.strictEqual(withMap.map_assignment_warning, null);

    const withWarning = await approveDeviceJoinRequest(42, { mapId: "999" });
    assert.strictEqual(withWarning.status, "APPROVED");
    assert.ok(withWarning.map_assignment_warning?.includes("MAP_NOT_FOUND"));

    const withoutMap = await approveDeviceJoinRequest(42);
    assert.strictEqual(withoutMap.map_id, null);

    await deleteNode(1, "GW-02");
    const deleteCall = captured.find((c) => c.method === "DELETE");
    assert.ok(deleteCall);
    assert.ok(deleteCall.url.includes("/api/v1/nodes/1?gateway_id=GW-02"));

    const gw2Node = await getNode("N-001", { gatewayId: "GW-02" });
    assert.ok(gw2Node);
    assert.strictEqual(gw2Node.gateway_id, "GW-02");
  });
});

// Register all 4 pure-TS Spatial unit suites inside integration.test.ts so check.py web-unit executes them automatically.
import "./spatial_geometry.test.ts";
import "./spatial_viewport_calibration.test.ts";
import "./spatial_validation_realtime.test.ts";
import "./spatial_rf_analytics.test.ts";
