/**
 * Canonical Multi-Gateway Node & Gateway Detail Navigation Helpers (DEC-R0-09, GAP-INT-01).
 * Pure TypeScript (DOM-free).
 */

export function formatNodeCode(nodeId: number): string {
  const safeId = Math.max(0, Math.trunc(nodeId));
  return `N-${String(safeId).padStart(3, "0")}`;
}

/**
 * Builds the canonical multi-gateway-safe Node Detail URL:
 * e.g. buildNodeDetailHref("GW-01", 12) -> "/nodes/N-012?gateway_id=GW-01"
 */
export function buildNodeDetailHref(gatewayId: string, nodeId: number): string {
  const trimmedGw = gatewayId.trim();
  const nodeCode = formatNodeCode(nodeId);
  if (!trimmedGw || trimmedGw === "--") {
    return `/nodes/${encodeURIComponent(nodeCode)}`;
  }
  return `/nodes/${encodeURIComponent(nodeCode)}?gateway_id=${encodeURIComponent(trimmedGw)}`;
}

/**
 * Builds the canonical Gateway Detail URL.
 */
export function buildGatewayDetailHref(gatewayId: string): string {
  return `/gateways/${encodeURIComponent(gatewayId.trim())}`;
}

/**
 * Parses route segment ("N-012", "012", "12") into numeric node_id (1..254) or null.
 */
export function parseNodeDetailNumericId(rawId: string | null | undefined): number | null {
  if (!rawId) return null;
  const trimmed = rawId.trim();
  const match = /^(?:[Nn]-?)?(\d+)$/.exec(trimmed);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 254) {
    return null;
  }
  return parsed;
}

/**
 * Normalizes optional ?gateway_id= search param.
 */
export function parseGatewayIdQuery(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "--") {
    return undefined;
  }
  return trimmed;
}
