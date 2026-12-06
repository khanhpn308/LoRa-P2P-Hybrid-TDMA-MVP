/**
 * Pure Node Status presentation, WebSocket reconciliation, and bounded WAITING polling helpers (#524).
 */
import type { NodeStatus, NodeStatusChangedPayload } from "../../types/api.ts";

export const WAITING_POLL_INTERVAL_MS = 2500;
export const WAITING_POLL_MAX_DURATION_MS = 40_000;
export const WAITING_POLL_MAX_ATTEMPTS = 16;

const GATEWAY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const UTC_RFC3339_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const VALID_NODE_STATUS_SET: ReadonlySet<string> = new Set<NodeStatus>([
  "ONLINE",
  "OFFLINE",
  "UNSYNCED",
  "UNKNOWN",
  "WAITING",
  "HANDSHAKE_FAIL",
]);

export type NodeStatusTone =
  | "connected"
  | "waiting"
  | "handshake_fail"
  | "disconnected";

export type NodeLifecycleState = "NORMAL" | "FAULT" | "MAINTENANCE" | "OFFLINE";

export interface NodeStatusPresentation {
  status: NodeStatus;
  tone: NodeStatusTone;
  connectionLabel: string;
  operatingLabel: string;
  detailOperatingLabel: string;
  connected: boolean;
  operating: boolean;
  state: NodeLifecycleState;
  lastEventFallback: string;
}

export interface NodeListStatusTarget {
  gateway: string;
  node_id: number;
  status: NodeStatus;
  connected: boolean;
  operating: boolean;
  state: NodeLifecycleState;
  last_event_type: string;
}

export interface NodeDetailStatusTarget {
  gateway_id: string;
  node_id: number;
  status: NodeStatus;
  connected: boolean;
  operating: boolean;
  state: NodeLifecycleState;
  last_seen_at: string | null;
  last_event_type: string;
}

export function isValidNodeStatus(value: unknown): value is NodeStatus {
  return typeof value === "string" && VALID_NODE_STATUS_SET.has(value);
}

export function normalizeNodeStatus(value: unknown): NodeStatus {
  if (isValidNodeStatus(value)) {
    return value;
  }
  return "UNKNOWN";
}

export function getNodeStatusPresentation(
  status: NodeStatus
): NodeStatusPresentation {
  switch (status) {
    case "ONLINE":
      return {
        status: "ONLINE",
        tone: "connected",
        connectionLabel: "Đã kết nối",
        operatingLabel: "Đang hoạt động",
        detailOperatingLabel: "Đang hoạt động",
        connected: true,
        operating: true,
        state: "NORMAL",
        lastEventFallback: "P2P CSMA/CAD (Sẵn sàng)",
      };
    case "WAITING":
      return {
        status: "WAITING",
        tone: "waiting",
        connectionLabel: "Đang chờ kết nối",
        operatingLabel: "Đang bắt tay LoRa",
        detailOperatingLabel: "Đang bắt tay LoRa",
        connected: false,
        operating: false,
        state: "MAINTENANCE",
        lastEventFallback: "Đang chờ bắt tay LoRa",
      };
    case "HANDSHAKE_FAIL":
      return {
        status: "HANDSHAKE_FAIL",
        tone: "handshake_fail",
        connectionLabel: "Bắt tay thất bại",
        operatingLabel: "Không hoạt động",
        detailOperatingLabel: "Dừng hoạt động",
        connected: false,
        operating: false,
        state: "FAULT",
        lastEventFallback: "Bắt tay LoRa thất bại",
      };
    case "OFFLINE":
    case "UNSYNCED":
    case "UNKNOWN":
    default:
      return {
        status: normalizeNodeStatus(status),
        tone: "disconnected",
        connectionLabel: "Mất kết nối",
        operatingLabel: "Không hoạt động",
        detailOperatingLabel: "Dừng hoạt động",
        connected: false,
        operating: false,
        state: "OFFLINE",
        lastEventFallback: "Ngoại tuyến",
      };
  }
}

export function matchesNodeConnectionFilter(
  status: NodeStatus,
  filter: string
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "connected":
      return status === "ONLINE";
    case "waiting":
      return status === "WAITING";
    case "handshake_fail":
      return status === "HANDSHAKE_FAIL";
    case "disconnected":
      return (
        status === "OFFLINE" ||
        status === "UNSYNCED" ||
        status === "UNKNOWN" ||
        status === "HANDSHAKE_FAIL"
      );
    default:
      return true;
  }
}

export function parseNodeStatusChangedPayload(
  raw: unknown
): NodeStatusChangedPayload | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;

  if (
    typeof obj.gateway_id !== "string" ||
    !GATEWAY_ID_PATTERN.test(obj.gateway_id)
  ) {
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

  if (!isValidNodeStatus(obj.status)) {
    return null;
  }

  if (obj.updated_at !== null) {
    if (
      typeof obj.updated_at !== "string" ||
      !UTC_RFC3339_PATTERN.test(obj.updated_at) ||
      Number.isNaN(Date.parse(obj.updated_at))
    ) {
      return null;
    }
  }

  return {
    gateway_id: obj.gateway_id,
    node_id: obj.node_id,
    status: obj.status,
    updated_at: obj.updated_at as string | null,
  };
}

export function applyNodeStatusToList<T extends NodeListStatusTarget>(
  nodes: readonly T[],
  payload: NodeStatusChangedPayload
): { nodes: T[]; matched: boolean } {
  let matched = false;
  const presentation = getNodeStatusPresentation(payload.status);

  const nextNodes = nodes.map((item) => {
    if (
      item.gateway === payload.gateway_id &&
      item.node_id === payload.node_id
    ) {
      matched = true;
      return {
        ...item,
        status: presentation.status,
        connected: presentation.connected,
        operating: presentation.operating,
        state: presentation.state,
        last_event_type: presentation.lastEventFallback,
      };
    }
    return item;
  });

  return { nodes: nextNodes, matched };
}

export function applyNodeStatusToDetail<T extends NodeDetailStatusTarget>(
  node: T,
  payload: NodeStatusChangedPayload
): { node: T; matched: boolean } {
  const currentGw = node.gateway_id ? node.gateway_id.trim() : "";
  if (currentGw === "" || currentGw === "--") {
    return { node, matched: false };
  }
  if (currentGw !== payload.gateway_id || node.node_id !== payload.node_id) {
    return { node, matched: false };
  }

  const presentation = getNodeStatusPresentation(payload.status);
  return {
    matched: true,
    node: {
      ...node,
      status: presentation.status,
      connected: presentation.connected,
      operating: presentation.operating,
      state: presentation.state,
      last_seen_at:
        payload.status === "ONLINE" && payload.updated_at !== null
          ? payload.updated_at
          : node.last_seen_at,
      last_event_type: presentation.lastEventFallback,
    },
  };
}

export function hasWaitingNodes(
  nodes: ReadonlyArray<{ status: NodeStatus }>
): boolean {
  return nodes.some((n) => n.status === "WAITING");
}

export function getWaitingNodesKey(
  nodes: ReadonlyArray<{ gateway: string; node_id: number; status: NodeStatus }>
): string {
  const keys = new Set<string>();
  for (const n of nodes) {
    if (n.status === "WAITING") {
      keys.add(`${n.gateway}:${n.node_id}`);
    }
  }
  return Array.from(keys).sort().join(",");
}

export function isWaitingPollExhausted(
  elapsedMs: number,
  attempts: number
): boolean {
  return (
    elapsedMs >= WAITING_POLL_MAX_DURATION_MS ||
    attempts >= WAITING_POLL_MAX_ATTEMPTS
  );
}

export function shouldPollWaitingTick(params: {
  hasWaiting: boolean;
  isVisible: boolean;
  elapsedMs: number;
  attempts: number;
}): boolean {
  if (!params.hasWaiting || !params.isVisible) {
    return false;
  }
  return !isWaitingPollExhausted(params.elapsedMs, params.attempts);
}
