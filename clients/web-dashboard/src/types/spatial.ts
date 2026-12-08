/**
 * Canonical TypeScript DTOs & Domain Types for Real-time Spatial Network Monitoring & RF Analysis.
 * Frozen in WU-01; strictly aligned with contracts/api/openapi.yaml and 5-Tier Co-Map PostgreSQL schema.
 * Zero 'any' types permitted (@typescript-eslint/no-explicit-any: error).
 */

import type { AlertSeverity, NodeStatus } from "./api.ts";

// ==========================================
// 1. Canonical Enums & Conflict Error Codes
// ==========================================

export type SpatialMapStatus = "ACTIVE" | "ARCHIVED";

export type SpatialCalibrationStatus = "UNCONFIGURED" | "VALID" | "STALE";

export type SpatialZoneKind = "RECTANGLE" | "POLYGON";

export type PlacementState = "PLACED" | "UNPLACED";

export type SpatialImageMimeType = "image/png" | "image/jpeg" | "image/webp";

export type SpatialToolMode =
  | "VIEW_NAVIGATE"
  | "EDIT_PLACEMENT"
  | "ZONE_DRAW"
  | "ZONE_EDIT"
  | "CALIBRATE"
  | "MEASURE"
  | "PRESENTATION";

export type SpatialLayerId =
  | "L01"
  | "L02"
  | "L03"
  | "L04"
  | "L05"
  | "L06"
  | "L07";

/**
 * Canonical 8 Co-Map 409 Conflict codes defined in OpenAPI 3.0.3 & Go domain/storage.
 */
export type SpatialConflictCode =
  | "MAP_IN_USE_CONFIRM_REQUIRED"
  | "ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED"
  | "ZONE_OVERLAP"
  | "REVISION_CONFLICT"
  | "GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED"
  | "GATEWAY_NOT_ASSIGNED_TO_MAP"
  | "NODE_MAP_MISMATCH_WITH_GATEWAY"
  | "NODE_DEVICE_IDENTITY_MISSING";

export type SpatialErrorCode =
  | SpatialConflictCode
  | "MAP_ARCHIVED"
  | "MAP_NOT_FOUND"
  | "ZONE_NOT_FOUND"
  | "GATEWAY_NOT_FOUND"
  | "NODE_NOT_FOUND"
  | "INVALID_MAP_ID"
  | "INVALID_ZONE_ID"
  | "INVALID_STATUS"
  | "ZONE_SELF_INTERSECTING"
  | "ZONE_DEGENERATE"
  | "CALIBRATION_POINTS_TOO_CLOSE"
  | "INVALID_CALIBRATION_DISTANCE"
  | "COORDINATE_OUT_OF_RANGE"
  | "COORDINATE_PAIR_MISMATCH"
  | "SVG_FORBIDDEN"
  | "ANIMATED_IMAGE_FORBIDDEN"
  | "IMAGE_TOO_LARGE"
  | "IMAGE_DIMENSIONS_EXCEEDED"
  | "IMAGE_FORMAT_MISMATCH"
  | "UNSUPPORTED_IMAGE_FORMAT"
  | "CORRUPT_IMAGE_HEADER"
  | "EMPTY_IMAGE"
  | "VALIDATION_ERROR"
  | "DEMO_MODE_READ_ONLY";

// ==========================================
// 2. Geometry, Calibration & Core Entities
// ==========================================

export interface NormalizedPoint {
  x_norm: number;
  y_norm: number;
}

export interface SpatialCalibration {
  point_a: NormalizedPoint;
  point_b: NormalizedPoint;
  pixel_distance_px: number;
  real_distance_m: number;
  scale_m_per_px: number;
}

export interface SpatialMap {
  map_id: string;
  name: string;
  description: string;
  status: SpatialMapStatus;
  image_mime_type: SpatialImageMimeType;
  image_width_px: number;
  image_height_px: number;
  aspect_ratio: number;
  image_size_bytes: number;
  image_sha256: string;
  image_url: string;
  calibration_status: SpatialCalibrationStatus;
  calibration: SpatialCalibration | null;
  placement_review_required: boolean;
  zone_count: number;
  gateway_count: number;
  placed_node_count: number;
  unplaced_node_count: number;
  revision: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface SpatialZone {
  zone_id: string;
  map_id: string;
  name: string;
  description: string;
  kind: SpatialZoneKind;
  color: string;
  vertices: NormalizedPoint[];
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface GatewayPlacement {
  gateway_id: string;
  map_id: string;
  placement_state: PlacementState;
  x_norm: number | null;
  y_norm: number | null;
  revision: number;
  updated_at: string;
}

export interface NodePlacement {
  gateway_id: string;
  node_id: number;
  device_mac: string;
  map_id: string;
  placement_state: PlacementState;
  x_norm: number | null;
  y_norm: number | null;
  zone_id: string | null;
  zone_name: string | null;
  revision: number;
  updated_at: string;
}

export interface SpatialMapWorkspace {
  map: SpatialMap;
  zones: SpatialZone[];
  gateway_placements: GatewayPlacement[];
  node_placements: NodePlacement[];
}

// ==========================================
// 3. REST Request & Response Payloads
// ==========================================

export interface SpatialMapListResponse {
  items: SpatialMap[];
}

export interface SpatialMapCreateInput {
  name: string;
  description?: string;
  file: File | Blob;
  filename?: string;
}

export interface SpatialMapUpdateRequest {
  expected_revision: number;
  name?: string;
  description?: string;
  status?: SpatialMapStatus;
  acknowledge_placement_review?: boolean;
}

export interface SpatialMapReplaceImageInput {
  file: File | Blob;
  filename?: string;
  expected_revision: number;
  confirm_reset?: boolean;
}

export interface SpatialMapDeleteResponse {
  map_id: string;
  status: "DELETED";
  unassigned_gateways: number;
  unassigned_nodes: number;
  deleted_zones: number;
}

export interface SpatialCalibrationRequest {
  point_a: NormalizedPoint;
  point_b: NormalizedPoint;
  real_distance_m: number;
  expected_revision: number;
}

export interface SpatialZoneListResponse {
  items: SpatialZone[];
}

export interface SpatialZoneCreateRequest {
  name: string;
  description?: string;
  kind: SpatialZoneKind;
  color: string;
  vertices: NormalizedPoint[];
}

export interface SpatialZoneUpdateRequest {
  name: string;
  description?: string;
  kind: SpatialZoneKind;
  color: string;
  vertices: NormalizedPoint[];
  expected_revision: number;
}

export interface SpatialZoneMutationResponse {
  zone: SpatialZone;
  node_placements: NodePlacement[];
}

export interface SpatialZoneDeleteResponse {
  zone_id: string;
  status: "DELETED";
  node_placements: NodePlacement[];
}

export interface SpatialPlacementsResponse {
  gateway_placements: GatewayPlacement[];
  node_placements: NodePlacement[];
}

export interface NodePlacementUpsertRequest {
  map_id: string;
  x_norm: number | null;
  y_norm: number | null;
  expected_revision?: number;
}

export interface GatewayPlacementUpsertRequest {
  map_id: string;
  x_norm: number | null;
  y_norm: number | null;
  expected_revision?: number;
  confirm_relocate_nodes?: boolean;
}

export interface PlacementDeleteResponse {
  status: "UNASSIGNED";
  unassigned_nodes?: number;
}

// ==========================================
// 4. Viewport, Layer, Gesture & Validation
// ==========================================

export interface LayerVisibilityEntry {
  visible: boolean;
  opacity: number;
}

export type LayerConfigState = Record<SpatialLayerId, LayerVisibilityEntry>;

export interface ViewportFrame {
  containerWidth: number;
  containerHeight: number;
  baseWidth: number;
  baseHeight: number;
  offsetX: number;
  offsetY: number;
  scale: number;
  panX: number;
  panY: number;
}

export interface AspectRatioClassification {
  deltaPct: number;
  requiresConfirmReset: boolean;
}

export interface ScaleBarSpec {
  widthPx: number;
  label: string;
  unit: "m" | "cm" | "px";
  value: number;
  isStale: boolean;
  isUncalibrated: boolean;
}

export interface RulerMeasurement {
  pointA: NormalizedPoint;
  pointB: NormalizedPoint;
  pixelDistance: number;
  metersDistance: number | null;
}

export interface PolygonValidationResult {
  valid: boolean;
  code?:
    | "ZONE_TOO_FEW_VERTICES"
    | "ZONE_TOO_MANY_VERTICES"
    | "COORDINATE_OUT_OF_RANGE"
    | "ZONE_DEGENERATE"
    | "ZONE_SELF_INTERSECTING";
  message?: string;
  signedArea?: number;
}

export type PointerGesturePhase =
  | "IDLE"
  | "PENDING"
  | "DRAGGING"
  | "SUPPRESS_CLICK";

export interface ImageValidationResult {
  valid: boolean;
  detectedMime?: SpatialImageMimeType;
  widthPx?: number;
  heightPx?: number;
  sizeBytes: number;
  errorCode?: SpatialErrorCode;
  errorMessage?: string;
}

export interface AuthenticatedBlobResult {
  objectUrl: string;
  mimeType: string;
  etag: string | null;
  revoke: () => void;
}

// ==========================================
// 5. Realtime Queue, RF Analytics & Demo Mode
// ==========================================

export interface RealtimeWaveItem {
  id: string;
  eventId: string;
  alertId: string;
  eventRef: number;
  gatewayId: string;
  nodeId: number;
  severity: AlertSeverity;
  eventCode: number;
  eventValue: number;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface RfScatterPoint {
  gateway_id: string;
  node_id: number;
  device_mac: string | null;
  name: string;
  zone_id: string | null;
  zone_name: string | null;
  distance_2d_m: number;
  rssi_dbm: number | null;
  snr_db: number | null;
  rf_source: string | null;
  rf_stale: boolean;
  href: string;
}

export interface ZoneRfStatsRow {
  zone_id: string | null;
  zone_name: string;
  total_nodes: number;
  valid_count: number;
  stale_count: number;
  missing_count: number;
  rssi_min_dbm: number | null;
  rssi_avg_dbm: number | null;
  rssi_median_dbm: number | null;
  snr_min_db: number | null;
  snr_avg_db: number | null;
  snr_median_db: number | null;
}

export interface RfSpatialSampleRow {
  timestamp: string;
  gateway_id: string;
  node_id: number;
  device_mac: string | null;
  map_id: string;
  zone_name: string | null;
  calibration_scale_m_per_px: number | null;
  distance_2d_m: number | null;
  rssi_dbm: number | null;
  snr_db: number | null;
  rf_source: string | null;
  rf_stale: boolean | null;
}

export type DemoScenarioId =
  | "SPARSE_ALERTS"
  | "BURST_TRAFFIC"
  | "GATEWAY_FAILOVER";

export interface DemoSimulationNode {
  gateway_id: string;
  node_id: number;
  name: string;
  status: NodeStatus;
  last_rssi_dbm: number | null;
  last_snr_db: number | null;
  rf_source: string | null;
  rf_stale: boolean;
  last_seen_at: string | null;
}

export interface DemoSimulationState {
  active: boolean;
  scenario: DemoScenarioId;
  running: boolean;
  tick: number;
  map: SpatialMap;
  zones: SpatialZone[];
  gateway_placements: GatewayPlacement[];
  node_placements: NodePlacement[];
  nodes: DemoSimulationNode[];
  active_waves: RealtimeWaveItem[];
  banner_message: string;
}
