import { test, describe, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { login, getWsTicket } from "../src/lib/api/auth.ts";
import { getNodes, getNode } from "../src/lib/api/nodes.ts";
import {
  getAlerts,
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
});
