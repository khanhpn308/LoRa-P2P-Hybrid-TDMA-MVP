import type {
  NodeSummary,
  TestModeNodeStats,
  TestModeNodeTarget,
  TestModeStartRequest,
  TestModeStatus,
  TestModeStatusResponse,
} from "../../types/api.ts";
import { apiFetch } from "./client.ts";

export const TEST_MAX_SECONDS_PER_PACKET = 5;
export const TEST_EXPECTED_PACKETS_PER_NODE = 100;
export const TEST_SESSION_DURATION_SECONDS =
  TEST_MAX_SECONDS_PER_PACKET * TEST_EXPECTED_PACKETS_PER_NODE;

/**
 * Initiates an ADMIN RF test-mode session via POST /api/v1/admin/test-mode/start.
 */
export async function startTestMode(
  nodes: TestModeNodeTarget[],
  options?: { signal?: AbortSignal }
): Promise<TestModeStatusResponse> {
  const payload: TestModeStartRequest = { nodes };
  return apiFetch<TestModeStatusResponse>("/api/v1/admin/test-mode/start", {
    method: "POST",
    body: JSON.stringify(payload),
    signal: options?.signal,
  });
}

/**
 * Stops the active ADMIN RF test-mode session early via POST /api/v1/admin/test-mode/stop.
 */
export async function stopTestMode(
  options?: { signal?: AbortSignal }
): Promise<TestModeStatusResponse> {
  return apiFetch<TestModeStatusResponse>("/api/v1/admin/test-mode/stop", {
    method: "POST",
    signal: options?.signal,
  });
}

/**
 * Fetches current or last completed ADMIN test-mode session status via GET /api/v1/admin/test-mode/status.
 */
export async function getTestModeStatus(
  options?: { signal?: AbortSignal }
): Promise<TestModeStatusResponse> {
  return apiFetch<TestModeStatusResponse>("/api/v1/admin/test-mode/status", {
    method: "GET",
    signal: options?.signal,
  });
}

/**
 * Computes test duration in seconds: fixed 500s (5s max interval × 100 packets per node)
 * whenever at least one node is selected, or 0 otherwise.
 */
export function computeTestDurationSeconds(selectedCount: number): number {
  if (!Number.isFinite(selectedCount) || Math.floor(selectedCount) < 1) {
    return 0;
  }
  return TEST_SESSION_DURATION_SECONDS;
}

/**
 * Filters selectable nodes by node_id, display name, or gateway_id (case-insensitive).
 */
export function filterTestNodes(nodes: NodeSummary[], query: string): NodeSummary[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return nodes;
  }
  return nodes.filter((node) => {
    const idText = String(node.node_id);
    const paddedId = `node-${String(node.node_id).padStart(2, "0")}`;
    const nameText = (node.name ?? "").toLowerCase();
    const gwText = (node.gateway_id ?? "").toLowerCase();
    return (
      idText.includes(trimmed) ||
      paddedId.includes(trimmed) ||
      nameText.includes(trimmed) ||
      gwText.includes(trimmed)
    );
  });
}

/**
 * Formats average RSSI (dBm) and SNR (dB) signal display, returning "—" when absent.
 */
export function formatSignal(avgRssiDbm: number | null, avgSnrDb: number | null): string {
  const hasRssi = typeof avgRssiDbm === "number" && Number.isFinite(avgRssiDbm);
  const hasSnr = typeof avgSnrDb === "number" && Number.isFinite(avgSnrDb);

  if (!hasRssi && !hasSnr) {
    return "—";
  }

  const rssiStr = hasRssi ? `${avgRssiDbm.toFixed(1)} dBm` : "—";
  const snrStr = hasSnr ? `${avgSnrDb >= 0 ? "+" : ""}${avgSnrDb.toFixed(2)} dB` : "—";
  return `${rssiStr} / ${snrStr}`;
}

/**
 * Formats packet completion rate. Always returns "—" unless the session is COMPLETED
 * and completionRate is a finite number.
 */
export function formatCompletionRate(
  status: TestModeStatus,
  receivedPackets: number,
  expectedPackets: number,
  completionRate: number | null
): string {
  if (status !== "COMPLETED" || completionRate === null || !Number.isFinite(completionRate)) {
    return "—";
  }
  const pct = (completionRate * 100).toFixed(1);
  return `${pct}% (${receivedPackets}/${expectedPackets})`;
}

const FORMULA_TRIGGER_PATTERN = /^[\t\r\n ]*[=+\-@\t\r]/;

/**
 * Escapes a CSV cell according to RFC 4180 and neutralizes spreadsheet formula injection
 * (including leading whitespace bypasses before =, +, -, @, tab, or carriage return).
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }

  let text = String(value);
  if (typeof value === "string" && FORMULA_TRIGGER_PATTERN.test(text)) {
    text = `'${text}`;
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Builds an RFC 4180 UTF-8 CSV report for the test-mode results table.
 */
export function buildTestResultsCsv(
  rows: TestModeNodeStats[],
  status: TestModeStatus
): string {
  const headers = [
    "Node ID",
    "Gateway ID",
    "Gói đã nhận được",
    "Gói kỳ vọng",
    "RSSI trung bình (dBm)",
    "SNR trung bình (dB)",
    "Tỉ lệ nhận gói",
  ];

  const lines: string[] = [headers.map((h) => escapeCsvCell(h)).join(",")];

  for (const row of rows) {
    const rssiCell: number | string =
      typeof row.avg_rssi_dbm === "number" && Number.isFinite(row.avg_rssi_dbm)
        ? Number(row.avg_rssi_dbm.toFixed(1))
        : "—";
    const snrCell: number | string =
      typeof row.avg_snr_db === "number" && Number.isFinite(row.avg_snr_db)
        ? Number(row.avg_snr_db.toFixed(2))
        : "—";
    const rateCell = formatCompletionRate(
      status,
      row.received_packets,
      row.expected_packets,
      row.completion_rate
    );

    const cells = [
      row.node_id,
      row.gateway_id,
      row.received_packets,
      row.expected_packets,
      rssiCell,
      snrCell,
      rateCell,
    ];
    lines.push(cells.map((cell) => escapeCsvCell(cell)).join(","));
  }

  return `${lines.join("\r\n")}\r\n`;
}
