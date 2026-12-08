/**
 * 18-Operation Spatial Network Monitoring REST API Client.
 * Strictly aligned with contracts/api/openapi.yaml and backend-go/internal/api/spatial_handler.go.
 * Uses explicit .ts relative imports for native node --test --experimental-strip-types execution.
 */

import {
  apiFetch,
  ApiClientError,
  fetchAuthenticatedBlobUrl,
} from "./client.ts";
import type {
  AuthenticatedBlobResult,
  GatewayPlacement,
  GatewayPlacementUpsertRequest,
  NodePlacement,
  NodePlacementUpsertRequest,
  PlacementDeleteResponse,
  SpatialCalibrationRequest,
  SpatialConflictCode,
  SpatialMap,
  SpatialMapCreateInput,
  SpatialMapDeleteResponse,
  SpatialMapListResponse,
  SpatialMapReplaceImageInput,
  SpatialMapStatus,
  SpatialMapUpdateRequest,
  SpatialMapWorkspace,
  SpatialPlacementsResponse,
  SpatialZoneCreateRequest,
  SpatialZoneDeleteResponse,
  SpatialZoneListResponse,
  SpatialZoneMutationResponse,
  SpatialZoneUpdateRequest,
} from "../../types/spatial.ts";

export interface SpatialCallOptions {
  signal?: AbortSignal;
}

/**
 * Type guard checking whether an error is an ApiClientError with HTTP 409 Conflict
 * (and optionally a specific canonical SpatialConflictCode).
 */
export function isSpatialConflictError(
  err: unknown,
  expectedCode?: SpatialConflictCode
): err is ApiClientError {
  if (!(err instanceof ApiClientError)) {
    return false;
  }
  if (err.status !== 409) {
    return false;
  }
  if (expectedCode !== undefined) {
    return err.code === expectedCode;
  }
  return true;
}

// 1. GET /api/v1/maps
export async function listMaps(
  filters?: { status?: SpatialMapStatus },
  options?: SpatialCallOptions
): Promise<SpatialMapListResponse> {
  return apiFetch<SpatialMapListResponse>("/api/v1/maps", {
    method: "GET",
    params: filters?.status ? { status: filters.status } : undefined,
    signal: options?.signal,
  });
}

// 2. POST /api/v1/maps (multipart/form-data)
export async function createMap(
  input: SpatialMapCreateInput,
  options?: SpatialCallOptions
): Promise<SpatialMap> {
  const form = new FormData();
  form.append("name", input.name);
  if (input.description !== undefined) {
    form.append("description", input.description);
  }
  if (input.filename) {
    form.append("file", input.file, input.filename);
  } else {
    form.append("file", input.file);
  }

  return apiFetch<SpatialMap>("/api/v1/maps", {
    method: "POST",
    body: form,
    signal: options?.signal,
  });
}

// 3. GET /api/v1/maps/{map_id}
export async function getMapWorkspace(
  mapId: string,
  options?: SpatialCallOptions
): Promise<SpatialMapWorkspace> {
  return apiFetch<SpatialMapWorkspace>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}`,
    {
      method: "GET",
      signal: options?.signal,
    }
  );
}

// 4. PATCH /api/v1/maps/{map_id}
export async function updateMap(
  mapId: string,
  payload: SpatialMapUpdateRequest,
  options?: SpatialCallOptions
): Promise<SpatialMap> {
  return apiFetch<SpatialMap>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }
  );
}

// 5. POST /api/v1/maps/{map_id}/image (multipart/form-data)
export async function replaceMapImage(
  mapId: string,
  input: SpatialMapReplaceImageInput,
  options?: SpatialCallOptions
): Promise<SpatialMap> {
  const form = new FormData();
  if (input.filename) {
    form.append("file", input.file, input.filename);
  } else {
    form.append("file", input.file);
  }
  form.append("expected_revision", String(input.expected_revision));
  if (input.confirm_reset !== undefined) {
    form.append("confirm_reset", input.confirm_reset ? "true" : "false");
  }

  return apiFetch<SpatialMap>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}/image`,
    {
      method: "POST",
      body: form,
      signal: options?.signal,
    }
  );
}

// 6. GET /api/v1/maps/{map_id}/image (authenticated Bearer Blob -> objectURL)
export async function fetchMapImageBlob(
  mapId: string,
  options?: SpatialCallOptions & { ifNoneMatch?: string }
): Promise<AuthenticatedBlobResult> {
  const headers: Record<string, string> = {};
  if (options?.ifNoneMatch) {
    headers["If-None-Match"] = options.ifNoneMatch;
  }
  return fetchAuthenticatedBlobUrl(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}/image`,
    {
      method: "GET",
      headers,
      signal: options?.signal,
    }
  );
}

// 7. DELETE /api/v1/maps/{map_id}
export async function deleteMap(
  mapId: string,
  opts?: { forceUnassign?: boolean; expectedRevision?: number },
  options?: SpatialCallOptions
): Promise<SpatialMapDeleteResponse> {
  return apiFetch<SpatialMapDeleteResponse>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}`,
    {
      method: "DELETE",
      params: {
        force_unassign: opts?.forceUnassign ? "true" : undefined,
        expected_revision: opts?.expectedRevision,
      },
      signal: options?.signal,
    }
  );
}

// 8. PUT /api/v1/maps/{map_id}/calibration
export async function upsertCalibration(
  mapId: string,
  payload: SpatialCalibrationRequest,
  options?: SpatialCallOptions
): Promise<SpatialMap> {
  return apiFetch<SpatialMap>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}/calibration`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }
  );
}

// 9. DELETE /api/v1/maps/{map_id}/calibration
export async function resetCalibration(
  mapId: string,
  opts?: { expectedRevision?: number },
  options?: SpatialCallOptions
): Promise<SpatialMap> {
  return apiFetch<SpatialMap>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}/calibration`,
    {
      method: "DELETE",
      params: {
        expected_revision: opts?.expectedRevision,
      },
      signal: options?.signal,
    }
  );
}

// 10. GET /api/v1/maps/{map_id}/zones
export async function listZones(
  mapId: string,
  options?: SpatialCallOptions
): Promise<SpatialZoneListResponse> {
  return apiFetch<SpatialZoneListResponse>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}/zones`,
    {
      method: "GET",
      signal: options?.signal,
    }
  );
}

// 11. POST /api/v1/maps/{map_id}/zones
export async function createZone(
  mapId: string,
  payload: SpatialZoneCreateRequest,
  options?: SpatialCallOptions
): Promise<SpatialZoneMutationResponse> {
  return apiFetch<SpatialZoneMutationResponse>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}/zones`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }
  );
}

// 12. PUT /api/v1/maps/{map_id}/zones/{zone_id}
export async function updateZone(
  mapId: string,
  zoneId: string,
  payload: SpatialZoneUpdateRequest,
  options?: SpatialCallOptions
): Promise<SpatialZoneMutationResponse> {
  return apiFetch<SpatialZoneMutationResponse>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}/zones/${encodeURIComponent(zoneId.trim())}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }
  );
}

// 13. DELETE /api/v1/maps/{map_id}/zones/{zone_id}
export async function deleteZone(
  mapId: string,
  zoneId: string,
  opts?: { expectedRevision?: number },
  options?: SpatialCallOptions
): Promise<SpatialZoneDeleteResponse> {
  return apiFetch<SpatialZoneDeleteResponse>(
    `/api/v1/maps/${encodeURIComponent(mapId.trim())}/zones/${encodeURIComponent(zoneId.trim())}`,
    {
      method: "DELETE",
      params: {
        expected_revision: opts?.expectedRevision,
      },
      signal: options?.signal,
    }
  );
}

// 14. GET /api/v1/spatial/placements
export async function listSpatialPlacements(
  filters?: { mapId?: string },
  options?: SpatialCallOptions
): Promise<SpatialPlacementsResponse> {
  return apiFetch<SpatialPlacementsResponse>("/api/v1/spatial/placements", {
    method: "GET",
    params: filters?.mapId ? { map_id: filters.mapId.trim() } : undefined,
    signal: options?.signal,
  });
}

// 15. PUT /api/v1/spatial/nodes/{gw_id}/{node_id}/placement
export async function upsertNodePlacement(
  gatewayId: string,
  nodeId: number,
  payload: NodePlacementUpsertRequest,
  options?: SpatialCallOptions
): Promise<NodePlacement> {
  return apiFetch<NodePlacement>(
    `/api/v1/spatial/nodes/${encodeURIComponent(gatewayId.trim())}/${encodeURIComponent(String(Math.trunc(nodeId)))}/placement`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }
  );
}

// 16. DELETE /api/v1/spatial/nodes/{gw_id}/{node_id}/placement
export async function deleteNodePlacement(
  gatewayId: string,
  nodeId: number,
  opts?: { expectedRevision?: number },
  options?: SpatialCallOptions
): Promise<PlacementDeleteResponse> {
  return apiFetch<PlacementDeleteResponse>(
    `/api/v1/spatial/nodes/${encodeURIComponent(gatewayId.trim())}/${encodeURIComponent(String(Math.trunc(nodeId)))}/placement`,
    {
      method: "DELETE",
      params: {
        expected_revision: opts?.expectedRevision,
      },
      signal: options?.signal,
    }
  );
}

// 17. PUT /api/v1/spatial/gateways/{gw_id}/placement
export async function upsertGatewayPlacement(
  gatewayId: string,
  payload: GatewayPlacementUpsertRequest,
  options?: SpatialCallOptions
): Promise<GatewayPlacement> {
  return apiFetch<GatewayPlacement>(
    `/api/v1/spatial/gateways/${encodeURIComponent(gatewayId.trim())}/placement`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }
  );
}

// 18. DELETE /api/v1/spatial/gateways/{gw_id}/placement
export async function deleteGatewayPlacement(
  gatewayId: string,
  opts?: { forceUnassignNodes?: boolean; expectedRevision?: number },
  options?: SpatialCallOptions
): Promise<PlacementDeleteResponse> {
  return apiFetch<PlacementDeleteResponse>(
    `/api/v1/spatial/gateways/${encodeURIComponent(gatewayId.trim())}/placement`,
    {
      method: "DELETE",
      params: {
        force_unassign_nodes: opts?.forceUnassignNodes ? "true" : undefined,
        expected_revision: opts?.expectedRevision,
      },
      signal: options?.signal,
    }
  );
}
