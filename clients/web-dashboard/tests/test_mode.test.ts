import { test, describe, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { ApiClientError } from "../src/lib/api/client.ts";
import {
  startTestMode,
  stopTestMode,
  getTestModeStatus,
  computeTestDurationSeconds,
  filterTestNodes,
  formatSignal,
  formatCompletionRate,
  escapeCsvCell,
  buildTestResultsCsv,
  TEST_MAX_SECONDS_PER_PACKET,
  TEST_EXPECTED_PACKETS_PER_NODE,
  TEST_SESSION_DURATION_SECONDS,
} from "../src/lib/api/test_mode.ts";
import type {
  NodeSummary,
  TestModeNodeStats,
  TestModeStatusResponse,
} from "../src/types/api.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

describe("ADMIN RF Test Mode API & Helpers (#491)", () => {
  beforeEach(() => {
    mock.restoreAll();
    (globalThis as unknown as { window: unknown }).window = {
      location: { pathname: "/test", href: "/test" },
      dispatchEvent: () => true,
    };
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (key: string) => (key === "access_token" ? "mock-admin-jwt" : null),
      setItem: () => {},
      removeItem: () => {},
    };
  });

  describe("1. API Client Endpoints & Error Handling", () => {
    test("startTestMode sends POST /api/v1/admin/test-mode/start with Bearer token and nodes payload", async () => {
      let capturedUrl = "";
      let capturedMethod = "";
      let capturedBody = "";
      let capturedAuth: string | null = null;

      const mockSnapshot: TestModeStatusResponse = {
        session_id: "sess-1234",
        status: "RUNNING",
        duration_seconds: 500,
        remaining_seconds: 500,
        expected_packets_per_node: 100,
        started_at: "2026-12-04T20:00:00Z",
        ends_at: "2026-12-04T20:08:20Z",
        nodes: [
          {
            gateway_id: "gw01",
            node_id: 1,
            received_packets: 0,
            expected_packets: 100,
            avg_rssi_dbm: null,
            avg_snr_db: null,
            completion_rate: null,
          },
          {
            gateway_id: "gw01",
            node_id: 2,
            received_packets: 0,
            expected_packets: 100,
            avg_rssi_dbm: null,
            avg_snr_db: null,
            completion_rate: null,
          },
        ],
      };

      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedMethod = init?.method ?? "";
        capturedBody = String(init?.body ?? "");
        capturedAuth = new Headers(init?.headers).get("Authorization");
        return new Response(JSON.stringify(mockSnapshot), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };

      const res = await startTestMode([
        { gateway_id: "gw01", node_id: 1 },
        { gateway_id: "gw01", node_id: 2 },
      ]);

      assert.ok(capturedUrl.endsWith("/api/v1/admin/test-mode/start"));
      assert.strictEqual(capturedMethod, "POST");
      assert.strictEqual(capturedAuth, "Bearer mock-admin-jwt");
      assert.deepStrictEqual(JSON.parse(capturedBody), {
        nodes: [
          { gateway_id: "gw01", node_id: 1 },
          { gateway_id: "gw01", node_id: 2 },
        ],
      });
      assert.strictEqual(res.status, "RUNNING");
      assert.strictEqual(res.duration_seconds, 500);
    });

    test("getTestModeStatus calls GET /api/v1/admin/test-mode/status", async () => {
      let capturedUrl = "";
      let capturedMethod = "";

      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedMethod = init?.method ?? "";
        return new Response(
          JSON.stringify({
            session_id: null,
            status: "IDLE",
            duration_seconds: 0,
            remaining_seconds: 0,
            expected_packets_per_node: 100,
            started_at: null,
            ends_at: null,
            nodes: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };

      const res = await getTestModeStatus();
      assert.ok(capturedUrl.endsWith("/api/v1/admin/test-mode/status"));
      assert.strictEqual(capturedMethod, "GET");
      assert.strictEqual(res.status, "IDLE");
    });

    test("stopTestMode sends POST /api/v1/admin/test-mode/stop with Bearer token, no body, and AbortSignal passthrough", async () => {
      let capturedUrl = "";
      let capturedMethod = "";
      let capturedBody: BodyInit | null | undefined = "sentinel";
      let capturedAuth: string | null = null;
      let capturedSignal: AbortSignal | null | undefined = null;

      const controller = new AbortController();
      const mockStopped: TestModeStatusResponse = {
        session_id: "sess-1234",
        status: "COMPLETED",
        duration_seconds: 500,
        remaining_seconds: 0,
        expected_packets_per_node: 100,
        started_at: "2026-12-07T14:00:00Z",
        ends_at: "2026-12-07T14:01:00Z",
        nodes: [
          {
            gateway_id: "gw01",
            node_id: 1,
            received_packets: 42,
            expected_packets: 100,
            avg_rssi_dbm: -78.5,
            avg_snr_db: 9.25,
            completion_rate: 0.42,
          },
        ],
      };

      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedMethod = init?.method ?? "";
        capturedBody = init?.body;
        capturedAuth = new Headers(init?.headers).get("Authorization");
        capturedSignal = init?.signal;
        return new Response(JSON.stringify(mockStopped), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };

      const res = await stopTestMode({ signal: controller.signal });

      assert.ok(capturedUrl.endsWith("/api/v1/admin/test-mode/stop"));
      assert.strictEqual(capturedMethod, "POST");
      assert.strictEqual(capturedAuth, "Bearer mock-admin-jwt");
      assert.strictEqual(capturedBody, undefined);
      assert.strictEqual(capturedSignal, controller.signal);
      assert.strictEqual(res.status, "COMPLETED");
      assert.strictEqual(res.remaining_seconds, 0);
      assert.strictEqual(res.nodes[0].completion_rate, 0.42);
    });

    test("stopTestMode propagates 401, 403, and 409 via ApiClientError", async () => {
      for (const status of [401, 403, 409]) {
        globalThis.fetch = async () =>
          new Response(
            JSON.stringify({ code: `ERR_${status}`, message: `Error ${status}` }),
            { status, headers: { "Content-Type": "application/json" } }
          );

        await assert.rejects(
          async () => {
            await stopTestMode();
          },
          (err: unknown) => {
            assert.ok(err instanceof ApiClientError);
            assert.strictEqual(err.status, status);
            return true;
          }
        );
      }
    });

    test("propagates 401, 403, 409, and 503 via ApiClientError", async () => {
      for (const status of [401, 403, 409, 503]) {
        globalThis.fetch = async () =>
          new Response(
            JSON.stringify({ code: `ERR_${status}`, message: `Error ${status}` }),
            { status, headers: { "Content-Type": "application/json" } }
          );

        await assert.rejects(
          async () => {
            await startTestMode([{ gateway_id: "gw01", node_id: 1 }]);
          },
          (err: unknown) => {
            assert.ok(err instanceof ApiClientError);
            assert.strictEqual(err.status, status);
            return true;
          }
        );
      }
    });
  });

  describe("2. Pure UI Helpers", () => {
    test("computeTestDurationSeconds returns fixed 500s for >= 1 node and 0 otherwise", () => {
      assert.strictEqual(TEST_MAX_SECONDS_PER_PACKET, 5);
      assert.strictEqual(TEST_EXPECTED_PACKETS_PER_NODE, 100);
      assert.strictEqual(TEST_SESSION_DURATION_SECONDS, 500);

      assert.strictEqual(computeTestDurationSeconds(0), 0);
      assert.strictEqual(computeTestDurationSeconds(-3), 0);
      assert.strictEqual(computeTestDurationSeconds(Number.NaN), 0);
      assert.strictEqual(computeTestDurationSeconds(Number.POSITIVE_INFINITY), 0);
      assert.strictEqual(computeTestDurationSeconds(Number.NEGATIVE_INFINITY), 0);
      assert.strictEqual(computeTestDurationSeconds(0.5), 0);
      assert.strictEqual(computeTestDurationSeconds(1), 500);
      assert.strictEqual(computeTestDurationSeconds(2), 500);
      assert.strictEqual(computeTestDurationSeconds(3), 500);
      assert.strictEqual(computeTestDurationSeconds(4), 500);
      assert.strictEqual(computeTestDurationSeconds(10), 500);
      assert.strictEqual(computeTestDurationSeconds(254), 500);
    });

    test("filterTestNodes filters by node_id, name, and gateway_id", () => {
      const sample: NodeSummary[] = [
        {
          node_id: 1,
          gateway_id: "gw-north",
          name: "Temp Sensor A",
          last_seen_at: null,
          last_rssi_dbm: null,
          last_snr_db: null,
          battery_mv: null,
          status: "ONLINE",
        },
        {
          node_id: 12,
          gateway_id: "gw-south",
          name: "Pump Monitor",
          last_seen_at: null,
          last_rssi_dbm: null,
          last_snr_db: null,
          battery_mv: null,
          status: "OFFLINE",
        },
      ];

      assert.strictEqual(filterTestNodes(sample, "").length, 2);
      assert.strictEqual(filterTestNodes(sample, "gw-south").length, 1);
      assert.strictEqual(filterTestNodes(sample, "gw-south")[0].node_id, 12);
      assert.strictEqual(filterTestNodes(sample, "temp").length, 1);
      assert.strictEqual(filterTestNodes(sample, "temp")[0].node_id, 1);
      assert.strictEqual(filterTestNodes(sample, "12").length, 1);
      assert.strictEqual(filterTestNodes(sample, "unknown").length, 0);
    });

    test("formatSignal formats average RSSI/SNR or returns em-dash when absent", () => {
      assert.strictEqual(formatSignal(null, null), "—");
      assert.strictEqual(formatSignal(-82.5, 9.25), "-82.5 dBm / +9.25 dB");
      assert.strictEqual(formatSignal(-95, -4.5), "-95.0 dBm / -4.50 dB");
      assert.strictEqual(formatSignal(-70, null), "-70.0 dBm / —");
      assert.strictEqual(formatSignal(null, 0), "— / +0.00 dB");
    });

    test("formatCompletionRate hides rate while RUNNING and displays percentage + received/100 when COMPLETED", () => {
      // Even if a non-null rate is passed while RUNNING, MUST display em-dash
      assert.strictEqual(formatCompletionRate("RUNNING", 42, 100, 0.42), "—");
      assert.strictEqual(formatCompletionRate("IDLE", 0, 100, null), "—");
      assert.strictEqual(formatCompletionRate("COMPLETED", 85, 100, null), "—");
      assert.strictEqual(
        formatCompletionRate("COMPLETED", 85, 100, 0.85),
        "85.0% (85/100)"
      );
      assert.strictEqual(
        formatCompletionRate("COMPLETED", 0, 100, 0),
        "0.0% (0/100)"
      );
    });
  });

  describe("3. RFC 4180 CSV Escaping & Formula Injection Neutralization", () => {
    test("escapeCsvCell neutralizes leading =, +, -, @, tab, CR, and leading-whitespace bypasses", () => {
      assert.strictEqual(escapeCsvCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
      assert.strictEqual(escapeCsvCell("+1+1"), "'+1+1");
      assert.strictEqual(escapeCsvCell("-2+3"), "'-2+3");
      assert.strictEqual(escapeCsvCell("@HYPERLINK(1)"), "'@HYPERLINK(1)");
      assert.strictEqual(escapeCsvCell("\t=cmd"), "'\t=cmd");
      assert.strictEqual(escapeCsvCell("\r=cmd"), "\"'\r=cmd\"");
      assert.strictEqual(escapeCsvCell(" =1+1"), "' =1+1");
      assert.strictEqual(escapeCsvCell("   +cmd|' /C calc'!A0"), "'   +cmd|' /C calc'!A0");

      // RFC 4180 quoting for commas, double quotes, and newlines
      assert.strictEqual(escapeCsvCell('gw,"01"'), '"gw,""01"""');
      assert.strictEqual(escapeCsvCell("line1\nline2"), '"line1\nline2"');

      // Safe numeric values remain clean numbers
      assert.strictEqual(escapeCsvCell(-82.5), "-82.5");
      assert.strictEqual(escapeCsvCell(100), "100");
      assert.strictEqual(escapeCsvCell(null), "");
    });

    test("buildTestResultsCsv formats header and rows safely for RUNNING and COMPLETED", () => {
      const rows: TestModeNodeStats[] = [
        {
          gateway_id: "=gw01",
          node_id: 3,
          received_packets: 92,
          expected_packets: 100,
          avg_rssi_dbm: -78.25,
          avg_snr_db: 9.5,
          completion_rate: 0.92,
        },
      ];

      const completedCsv = buildTestResultsCsv(rows, "COMPLETED");
      const lines = completedCsv.trimEnd().split("\r\n");
      assert.strictEqual(lines.length, 2);
      assert.ok(lines[0].includes("Node ID,Gateway ID,Gói đã nhận được"));
      assert.strictEqual(lines[1], "3,'=gw01,92,100,-78.3,9.5,92.0% (92/100)");

      const runningCsv = buildTestResultsCsv(rows, "RUNNING");
      const runLines = runningCsv.trimEnd().split("\r\n");
      assert.ok(runLines[1].endsWith(",—"));

      const earlyStoppedRows: TestModeNodeStats[] = [
        {
          gateway_id: "gw01",
          node_id: 1,
          received_packets: 42,
          expected_packets: 100,
          avg_rssi_dbm: -80.4,
          avg_snr_db: 8.75,
          completion_rate: 0.42,
        },
      ];
      const earlyStoppedCsv = buildTestResultsCsv(earlyStoppedRows, "COMPLETED");
      const earlyLines = earlyStoppedCsv.trimEnd().split("\r\n");
      assert.strictEqual(earlyLines.length, 2);
      assert.strictEqual(earlyLines[1], "1,gw01,42,100,-80.4,8.75,42.0% (42/100)");
    });
  });

  describe("4. Source-level ADMIN RBAC Gate Verification", () => {
    test("Sidebar.tsx gates the Test navigation tab strictly under role === ADMIN", () => {
      const sidebarPath = resolve(__dirname, "../src/components/layout/Sidebar.tsx");
      const src = readFileSync(sidebarPath, "utf-8");

      assert.ok(src.includes('| "test"'), "NavItemKey must include 'test'");
      assert.ok(src.includes('pathname === "/test"'), "Sidebar must detect /test pathname");
      assert.match(
        src,
        /role === "ADMIN"[\s\S]{0,200}handleNavigate\("test",\s*"\/test"\)/,
        "Test navigation entry must be gated behind role === 'ADMIN'"
      );
    });

    test("src/app/test/page.tsx gates non-ADMIN users with 403 view and avoids API calls", () => {
      const pagePath = resolve(__dirname, "../src/app/test/page.tsx");
      const src = readFileSync(pagePath, "utf-8");

      assert.ok(src.includes('role !== "ADMIN"'), "Test page must guard non-ADMIN users");
      assert.ok(src.includes("403"), "Test page must render 403 Forbidden view for non-ADMIN");
      assert.ok(src.includes("Quay về Trang chủ"), "Test page must provide return home button");
      assert.ok(src.includes("Bắt đầu test"), "Test page must include start test action");
      assert.ok(src.includes("Xuất CSV"), "Test page must include CSV export action");
    });

    test("src/app/test/page.tsx uses clock-skew-safe local deadline anchor and stable polling deps", () => {
      const pagePath = resolve(__dirname, "../src/app/test/page.tsx");
      const src = readFileSync(pagePath, "utf-8");

      assert.ok(src.includes("deadlineMsRef"), "Test page must anchor countdown in deadlineMsRef");
      assert.ok(
        !src.includes("Date.parse("),
        "Test page must not subtract Date.now() from raw server ends_at timestamp"
      );
      assert.ok(
        src.includes("[isLoading, role, isRunning, session?.session_id, session?.ends_at, syncStatus]"),
        "Polling useEffect must depend on stable session_id/ends_at and exclude session?.remaining_seconds"
      );
    });

    test("src/app/test/page.tsx guards status polling with monotonic sequence, in-flight lock, forced final sync, and error clearing", () => {
      const pagePath = resolve(__dirname, "../src/app/test/page.tsx");
      const src = readFileSync(pagePath, "utf-8");

      assert.ok(src.includes("syncSeqRef"), "Test page must track monotonic sync sequence in syncSeqRef");
      assert.ok(src.includes("syncInFlightRef"), "Test page must prevent overlapping polls with syncInFlightRef");
      assert.ok(
        src.includes("seq !== syncSeqRef.current"),
        "Test page must discard stale out-of-order status responses"
      );
      assert.ok(
        src.includes("void syncStatus(controller.signal, { force: true })"),
        "Final sync at countdown zero must bypass in-flight guard with { force: true }"
      );
      assert.match(
        src,
        /const syncStatus = useCallback\([\s\S]*?applySessionSnapshot\(snap\);\s*setErrorMessage\(null\);/,
        "syncStatus must clear transient poll errorMessage on successful status sync"
      );
    });

    test("src/app/test/page.tsx header describes fixed 5s x 100 packets = 500s duration instead of N x 5s", () => {
      const pagePath = resolve(__dirname, "../src/app/test/page.tsx");
      const src = readFileSync(pagePath, "utf-8");

      assert.ok(
        !src.includes("N × 5 giây"),
        "Test page must no longer describe duration as N × 5 giây"
      );
      assert.ok(
        src.includes("TEST_MAX_SECONDS_PER_PACKET"),
        "Test page must reference TEST_MAX_SECONDS_PER_PACKET"
      );
      assert.ok(
        src.includes("TEST_SESSION_DURATION_SECONDS"),
        "Test page must reference TEST_SESSION_DURATION_SECONDS"
      );
      assert.ok(
        src.includes("giây ×"),
        "Test page must describe the 5 giây × 100 gói duration formula"
      );
    });

    test("src/app/test/page.tsx supports early stop with loading guard, stale-sync invalidation, and 409 resync", () => {
      const pagePath = resolve(__dirname, "../src/app/test/page.tsx");
      const src = readFileSync(pagePath, "utf-8");

      assert.ok(src.includes("stopTestMode"), "Test page must import and call stopTestMode");
      assert.ok(src.includes("isStopping"), "Test page must track isStopping loading state");
      assert.ok(src.includes("Dừng test"), "Test page must render 'Dừng test' button");
      assert.ok(src.includes("Đang dừng..."), "Test page must render 'Đang dừng...' loading label");
      assert.match(
        src,
        /\{isRunning\s*&&\s*\([\s\S]*?onClick=\{handleStopTest\}[\s\S]*?disabled=\{isStopping\}[\s\S]*?Dừng test/,
        "Stop button must only render while isRunning and be disabled while isStopping"
      );
      assert.match(
        src,
        /const handleStopTest = async \(\) => \{[\s\S]*?const snap = await stopTestMode\(\);[\s\S]*?syncSeqRef\.current \+= 1;[\s\S]*?syncInFlightRef\.current = false;[\s\S]*?applySessionSnapshot\(snap\);/,
        "handleStopTest must invalidate in-flight polls via syncSeqRef/syncInFlightRef before applying stopped snapshot"
      );
      assert.match(
        src,
        /err instanceof ApiClientError && err\.status === 409[\s\S]*?await syncStatus\(undefined,\s*\{\s*force:\s*true\s*\}\);/,
        "handleStopTest must force-sync status on 409 conflict"
      );
    });
  });
});
