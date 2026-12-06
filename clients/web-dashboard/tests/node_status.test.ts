import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  WAITING_POLL_INTERVAL_MS,
  WAITING_POLL_MAX_DURATION_MS,
  WAITING_POLL_MAX_ATTEMPTS,
  isValidNodeStatus,
  normalizeNodeStatus,
  getNodeStatusPresentation,
  matchesNodeConnectionFilter,
  parseNodeStatusChangedPayload,
  applyNodeStatusToList,
  applyNodeStatusToDetail,
  hasWaitingNodes,
  getWaitingNodesKey,
  isWaitingPollExhausted,
  shouldPollWaitingTick,
  type NodeListStatusTarget,
  type NodeDetailStatusTarget,
} from "../src/components/nodes/nodeStatus.ts";
import type { NodeStatus } from "../src/types/api.ts";

describe("Node Status Presentation, WS Reconciliation & Bounded WAITING Polling (#524)", () => {
  describe("1. Status validation, normalization & presentation", () => {
    test("validates all 6 NodeStatus enum values and falls back safely to UNKNOWN", () => {
      const validStatuses: NodeStatus[] = [
        "ONLINE",
        "OFFLINE",
        "UNSYNCED",
        "UNKNOWN",
        "WAITING",
        "HANDSHAKE_FAIL",
      ];
      for (const s of validStatuses) {
        assert.strictEqual(isValidNodeStatus(s), true, `expected ${s} to be valid`);
        assert.strictEqual(normalizeNodeStatus(s), s);
      }

      for (const invalid of ["JOINING", "", null, undefined, 123, "online"]) {
        assert.strictEqual(isValidNodeStatus(invalid), false);
        assert.strictEqual(normalizeNodeStatus(invalid), "UNKNOWN");
      }
    });

    test("maps distinct presentations for ONLINE, WAITING, HANDSHAKE_FAIL, and disconnected states", () => {
      const online = getNodeStatusPresentation("ONLINE");
      assert.strictEqual(online.tone, "connected");
      assert.strictEqual(online.connectionLabel, "Đã kết nối");
      assert.strictEqual(online.operatingLabel, "Đang hoạt động");
      assert.strictEqual(online.detailOperatingLabel, "Đang hoạt động");
      assert.strictEqual(online.connected, true);
      assert.strictEqual(online.operating, true);
      assert.strictEqual(online.state, "NORMAL");

      const waiting = getNodeStatusPresentation("WAITING");
      assert.strictEqual(waiting.tone, "waiting");
      assert.strictEqual(waiting.connectionLabel, "Đang chờ kết nối");
      assert.strictEqual(waiting.operatingLabel, "Đang bắt tay LoRa");
      assert.strictEqual(waiting.detailOperatingLabel, "Đang bắt tay LoRa");
      assert.strictEqual(waiting.connected, false);
      assert.strictEqual(waiting.operating, false);
      assert.strictEqual(waiting.state, "MAINTENANCE");

      const fail = getNodeStatusPresentation("HANDSHAKE_FAIL");
      assert.strictEqual(fail.tone, "handshake_fail");
      assert.strictEqual(fail.connectionLabel, "Bắt tay thất bại");
      assert.strictEqual(fail.operatingLabel, "Không hoạt động");
      assert.strictEqual(fail.detailOperatingLabel, "Dừng hoạt động");
      assert.strictEqual(fail.connected, false);
      assert.strictEqual(fail.operating, false);
      assert.strictEqual(fail.state, "FAULT");

      for (const discStatus of ["OFFLINE", "UNSYNCED", "UNKNOWN"] as const) {
        const disc = getNodeStatusPresentation(discStatus);
        assert.strictEqual(disc.tone, "disconnected");
        assert.strictEqual(disc.connectionLabel, "Mất kết nối");
        assert.strictEqual(disc.operatingLabel, "Không hoạt động");
        assert.strictEqual(disc.detailOperatingLabel, "Dừng hoạt động");
        assert.strictEqual(disc.connected, false);
        assert.strictEqual(disc.operating, false);
        assert.strictEqual(disc.state, "OFFLINE");
      }
    });
  });

  describe("2. Connection filter matching", () => {
    test("matches all, connected, waiting, handshake_fail, and disconnected filters", () => {
      const allStatuses: NodeStatus[] = [
        "ONLINE",
        "OFFLINE",
        "UNSYNCED",
        "UNKNOWN",
        "WAITING",
        "HANDSHAKE_FAIL",
      ];

      for (const s of allStatuses) {
        assert.strictEqual(matchesNodeConnectionFilter(s, "all"), true);
      }

      assert.strictEqual(matchesNodeConnectionFilter("ONLINE", "connected"), true);
      assert.strictEqual(matchesNodeConnectionFilter("WAITING", "connected"), false);
      assert.strictEqual(matchesNodeConnectionFilter("HANDSHAKE_FAIL", "connected"), false);
      assert.strictEqual(matchesNodeConnectionFilter("OFFLINE", "connected"), false);

      assert.strictEqual(matchesNodeConnectionFilter("WAITING", "waiting"), true);
      assert.strictEqual(matchesNodeConnectionFilter("ONLINE", "waiting"), false);
      assert.strictEqual(matchesNodeConnectionFilter("HANDSHAKE_FAIL", "waiting"), false);

      assert.strictEqual(matchesNodeConnectionFilter("HANDSHAKE_FAIL", "handshake_fail"), true);
      assert.strictEqual(matchesNodeConnectionFilter("WAITING", "handshake_fail"), false);
      assert.strictEqual(matchesNodeConnectionFilter("OFFLINE", "handshake_fail"), false);

      assert.strictEqual(matchesNodeConnectionFilter("OFFLINE", "disconnected"), true);
      assert.strictEqual(matchesNodeConnectionFilter("UNSYNCED", "disconnected"), true);
      assert.strictEqual(matchesNodeConnectionFilter("UNKNOWN", "disconnected"), true);
      assert.strictEqual(matchesNodeConnectionFilter("HANDSHAKE_FAIL", "disconnected"), true);
      assert.strictEqual(matchesNodeConnectionFilter("ONLINE", "disconnected"), false);
      assert.strictEqual(matchesNodeConnectionFilter("WAITING", "disconnected"), false);
    });
  });

  describe("3. WebSocket NODE_STATUS_CHANGED payload parsing", () => {
    test("parses valid payloads with UTC Z timestamp or null updated_at", () => {
      const validWithTime = parseNodeStatusChangedPayload({
        gateway_id: "gw-01",
        node_id: 5,
        status: "ONLINE",
        updated_at: "2026-12-06T12:00:00Z",
      });
      assert.deepStrictEqual(validWithTime, {
        gateway_id: "gw-01",
        node_id: 5,
        status: "ONLINE",
        updated_at: "2026-12-06T12:00:00Z",
      });

      const validWithNull = parseNodeStatusChangedPayload({
        gateway_id: "gw_02",
        node_id: 254,
        status: "WAITING",
        updated_at: null,
      });
      assert.deepStrictEqual(validWithNull, {
        gateway_id: "gw_02",
        node_id: 254,
        status: "WAITING",
        updated_at: null,
      });

      const validWithFraction = parseNodeStatusChangedPayload({
        gateway_id: "gw-01",
        node_id: 5,
        status: "HANDSHAKE_FAIL",
        updated_at: "2026-12-06T12:00:00.123456Z",
      });
      assert.deepStrictEqual(validWithFraction, {
        gateway_id: "gw-01",
        node_id: 5,
        status: "HANDSHAKE_FAIL",
        updated_at: "2026-12-06T12:00:00.123456Z",
      });
    });

    test("rejects malformed or out-of-range payloads", () => {
      const invalidCases: unknown[] = [
        null,
        undefined,
        "string",
        [],
        { gateway_id: "", node_id: 1, status: "ONLINE", updated_at: null },
        { gateway_id: "gw/invalid", node_id: 1, status: "ONLINE", updated_at: null },
        { gateway_id: "gw-01", node_id: 0, status: "ONLINE", updated_at: null },
        { gateway_id: "gw-01", node_id: 255, status: "ONLINE", updated_at: null },
        { gateway_id: "gw-01", node_id: 1.5, status: "ONLINE", updated_at: null },
        { gateway_id: "gw-01", node_id: "5", status: "ONLINE", updated_at: null },
        { gateway_id: "gw-01", node_id: 5, status: "JOINING", updated_at: null },
        { gateway_id: "gw-01", node_id: 5, status: "ONLINE" }, // missing updated_at
        { gateway_id: "gw-01", node_id: 5, status: "ONLINE", updated_at: 12345 },
        { gateway_id: "gw-01", node_id: 5, status: "ONLINE", updated_at: "2026-12-06T19:00:00+07:00" },
        { gateway_id: "gw-01", node_id: 5, status: "ONLINE", updated_at: "not-a-dateZ" },
        { gateway_id: "gw-01", node_id: 5, status: "ONLINE", updated_at: " 2026-12-06T12:00:00Z" },
        { gateway_id: "gw-01", node_id: 5, status: "ONLINE", updated_at: "2026-12-06 12:00:00Z" },
        { gateway_id: "gw-01", node_id: 5, status: "ONLINE", updated_at: "2026-12-06T12:00:00.Z" },
        { gateway_id: "gw-01", node_id: 5, status: "ONLINE", updated_at: "2026-13-01T00:00:00Z" },
      ];

      for (const raw of invalidCases) {
        assert.strictEqual(
          parseNodeStatusChangedPayload(raw),
          null,
          `expected null for payload ${JSON.stringify(raw)}`
        );
      }
    });
  });

  describe("4. List and detail reconciliation (strict (gateway_id, node_id) keying)", () => {
    test("applyNodeStatusToList updates only matching (gateway_id, node_id) without cross-gateway collision", () => {
      const initial: NodeListStatusTarget[] = [
        {
          gateway: "gw-01",
          node_id: 1,
          status: "WAITING",
          connected: false,
          operating: false,
          state: "MAINTENANCE",
          last_event_type: "Đang chờ bắt tay LoRa",
        },
        {
          gateway: "gw-02",
          node_id: 1,
          status: "WAITING",
          connected: false,
          operating: false,
          state: "MAINTENANCE",
          last_event_type: "Đang chờ bắt tay LoRa",
        },
      ];

      const res = applyNodeStatusToList(initial, {
        gateway_id: "gw-01",
        node_id: 1,
        status: "ONLINE",
        updated_at: "2026-12-06T12:00:00Z",
      });

      assert.strictEqual(res.matched, true);
      assert.strictEqual(res.nodes[0].status, "ONLINE");
      assert.strictEqual(res.nodes[0].connected, true);
      assert.strictEqual(res.nodes[0].operating, true);
      assert.strictEqual(res.nodes[0].state, "NORMAL");

      // gw-02 node 1 MUST NOT be touched
      assert.strictEqual(res.nodes[1].status, "WAITING");
      assert.strictEqual(res.nodes[1].connected, false);
      assert.strictEqual(res.nodes[1].state, "MAINTENANCE");

      // Immutability check
      assert.strictEqual(initial[0].status, "WAITING");

      // Unmatched node returns matched=false
      const unmatched = applyNodeStatusToList(res.nodes, {
        gateway_id: "gw-03",
        node_id: 9,
        status: "WAITING",
        updated_at: null,
      });
      assert.strictEqual(unmatched.matched, false);
    });

    test("applyNodeStatusToDetail rejects unknown/placeholder gateway '--' and mismatched gateways", () => {
      const placeholderNode: NodeDetailStatusTarget = {
        gateway_id: "--",
        node_id: 5,
        status: "OFFLINE",
        connected: false,
        operating: false,
        state: "OFFLINE",
        last_seen_at: null,
        last_event_type: "Chưa có sự kiện",
      };

      const resPlaceholder = applyNodeStatusToDetail(placeholderNode, {
        gateway_id: "gw-01",
        node_id: 5,
        status: "ONLINE",
        updated_at: "2026-12-06T12:00:00Z",
      });
      assert.strictEqual(resPlaceholder.matched, false);
      assert.strictEqual(resPlaceholder.node.status, "OFFLINE");

      const knownNode: NodeDetailStatusTarget = {
        gateway_id: "gw-01",
        node_id: 5,
        status: "WAITING",
        connected: false,
        operating: false,
        state: "MAINTENANCE",
        last_seen_at: null,
        last_event_type: "Đang chờ bắt tay LoRa",
      };

      // Wrong gateway must not match
      const resWrongGw = applyNodeStatusToDetail(knownNode, {
        gateway_id: "gw-02",
        node_id: 5,
        status: "ONLINE",
        updated_at: "2026-12-06T12:00:00Z",
      });
      assert.strictEqual(resWrongGw.matched, false);
      assert.strictEqual(resWrongGw.node.status, "WAITING");

      // Exact match WAITING -> ONLINE updates last_seen_at
      const resOnline = applyNodeStatusToDetail(knownNode, {
        gateway_id: "gw-01",
        node_id: 5,
        status: "ONLINE",
        updated_at: "2026-12-06T12:01:00Z",
      });
      assert.strictEqual(resOnline.matched, true);
      assert.strictEqual(resOnline.node.status, "ONLINE");
      assert.strictEqual(resOnline.node.connected, true);
      assert.strictEqual(resOnline.node.operating, true);
      assert.strictEqual(resOnline.node.state, "NORMAL");
      assert.strictEqual(resOnline.node.last_seen_at, "2026-12-06T12:01:00Z");

      // Exact match WAITING -> HANDSHAKE_FAIL preserves last_seen_at and sets FAULT
      const resFail = applyNodeStatusToDetail(knownNode, {
        gateway_id: "gw-01",
        node_id: 5,
        status: "HANDSHAKE_FAIL",
        updated_at: "2026-12-06T12:01:30Z",
      });
      assert.strictEqual(resFail.matched, true);
      assert.strictEqual(resFail.node.status, "HANDSHAKE_FAIL");
      assert.strictEqual(resFail.node.connected, false);
      assert.strictEqual(resFail.node.operating, false);
      assert.strictEqual(resFail.node.state, "FAULT");
      assert.strictEqual(resFail.node.last_seen_at, null);
    });
  });

  describe("5. Bounded WAITING fallback polling guards", () => {
    test("enforces interval, visibility, max duration (40s), and max attempts (16)", () => {
      assert.strictEqual(WAITING_POLL_INTERVAL_MS, 2500);
      assert.strictEqual(WAITING_POLL_MAX_DURATION_MS, 40_000);
      assert.strictEqual(WAITING_POLL_MAX_ATTEMPTS, 16);

      assert.strictEqual(hasWaitingNodes([]), false);
      assert.strictEqual(hasWaitingNodes([{ status: "ONLINE" }, { status: "HANDSHAKE_FAIL" }]), false);
      assert.strictEqual(hasWaitingNodes([{ status: "ONLINE" }, { status: "WAITING" }]), true);

      assert.strictEqual(isWaitingPollExhausted(39_999, 15), false);
      assert.strictEqual(isWaitingPollExhausted(40_000, 1), true);
      assert.strictEqual(isWaitingPollExhausted(5_000, 16), true);

      // Active tick
      assert.strictEqual(
        shouldPollWaitingTick({ hasWaiting: true, isVisible: true, elapsedMs: 5000, attempts: 2 }),
        true
      );
      // Hidden tab must not poll
      assert.strictEqual(
        shouldPollWaitingTick({ hasWaiting: true, isVisible: false, elapsedMs: 5000, attempts: 2 }),
        false
      );
      // No waiting nodes must not poll
      assert.strictEqual(
        shouldPollWaitingTick({ hasWaiting: false, isVisible: true, elapsedMs: 5000, attempts: 2 }),
        false
      );
      // Elapsed >= 40s must not poll
      assert.strictEqual(
        shouldPollWaitingTick({ hasWaiting: true, isVisible: true, elapsedMs: 40_000, attempts: 5 }),
        false
      );
      // Attempts >= 16 must not poll
      assert.strictEqual(
        shouldPollWaitingTick({ hasWaiting: true, isVisible: true, elapsedMs: 10_000, attempts: 16 }),
        false
      );
    });

    test("getWaitingNodesKey builds deterministic sorted key and changes when waiting set changes", () => {
      // No waiting nodes -> ""
      assert.strictEqual(getWaitingNodesKey([]), "");
      assert.strictEqual(
        getWaitingNodesKey([
          { gateway: "gw-01", node_id: 1, status: "ONLINE" },
          { gateway: "gw-01", node_id: 2, status: "HANDSHAKE_FAIL" },
          { gateway: "gw-02", node_id: 3, status: "OFFLINE" },
        ]),
        ""
      );

      // Single waiting node
      const singleKey = getWaitingNodesKey([
        { gateway: "gw-01", node_id: 1, status: "ONLINE" },
        { gateway: "gw-01", node_id: 5, status: "WAITING" },
      ]);
      assert.strictEqual(singleKey, "gw-01:5");

      // Multiple unsorted waiting nodes (with duplicate) -> deterministic lexicographically sorted key
      const multiKey = getWaitingNodesKey([
        { gateway: "gw-02", node_id: 1, status: "WAITING" },
        { gateway: "gw-01", node_id: 10, status: "WAITING" },
        { gateway: "gw-01", node_id: 2, status: "WAITING" },
        { gateway: "gw-01", node_id: 2, status: "WAITING" },
        { gateway: "gw-01", node_id: 3, status: "ONLINE" },
      ]);
      assert.strictEqual(multiKey, "gw-01:10,gw-01:2,gw-02:1");

      // Key changes when a second node enters WAITING while an earlier node is still WAITING
      const expandedKey = getWaitingNodesKey([
        { gateway: "gw-01", node_id: 5, status: "WAITING" },
        { gateway: "gw-02", node_id: 8, status: "WAITING" },
      ]);
      assert.notStrictEqual(expandedKey, singleKey);
      assert.strictEqual(expandedKey, "gw-01:5,gw-02:8");

      // Key returns to "" when all leave WAITING
      const clearedKey = getWaitingNodesKey([
        { gateway: "gw-01", node_id: 5, status: "ONLINE" },
        { gateway: "gw-02", node_id: 8, status: "HANDSHAKE_FAIL" },
      ]);
      assert.strictEqual(clearedKey, "");
    });
  });
});
