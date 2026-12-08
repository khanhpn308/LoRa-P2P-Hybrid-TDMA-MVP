/**
 * Shared TypeScript Contracts for the Spatial Network Visualization Core.
 * Pure TypeScript (100% DOM-free & JSX-free; explicit .ts relative imports for node --test).
 * Zero `any` types permitted (@typescript-eslint/no-explicit-any: error).
 *
 * Strictly separates 4 orthogonal state planes:
 *  1. Business / Device Topology State (VizMapMeta, VizGatewayModel, VizNodeModel, VizLinkModel)
 *  2. Network / Telemetry Event Stream (VizPacketEvent + VizTelemetryStats)
 *  3. UI Selection & Viewport Interaction State (VizSelectionState, Rendering/LOD config)
 *  4. Bounded Discrete Visual Slot & GSAP Handle Contracts (VizPacketSlotDescriptor, VizPacketFlowHandle)
 */

import type {
  AlertSeverity,
  GatewayMode,
  NodeStatus,
} from "../../../types/api.ts";
import type {
  SpatialCalibration,
  SpatialCalibrationStatus,
  SpatialToolMode,
  SpatialZone,
  ViewportFrame,
} from "../../../types/spatial.ts";

// ==========================================
// 1. Concept Identifiers & Rendering Modes
// ==========================================

export type VizConceptId = "concept-a" | "concept-b" | "concept-c";

export type VizThemeMode = "light" | "dark";

export type VizDistanceDisplayMode = "smart" | "hover" | "always";

export type VizMapBackdropMode = "original" | "muted" | "dimmed";

export type VizLodTier = 1 | 2 | 3 | 4;

/**
 * Logical packet flow direction on a Node <-> Gateway link.
 * Contract Honesty Note: Under live LoRa MAC V2 (ADR-0004), WSS `ALERT_TRIGGERED`
 * represents Gateway-RX ingested uplinks ONLY (`"uplink"`). `"downlink"` is
 * supported cleanly in trajectory/engine contracts for synthetic preview drills
 * or future explicitly contracted protocol extensions (never fabricated on UI ACK).
 */
export type VizPacketDirection = "uplink" | "downlink";

export type VizRssiQualityTier =
  | "strong"
  | "moderate"
  | "weak"
  | "stale"
  | "missing";

// ==========================================
// 2. Business & Device Topology State
// ==========================================

export interface VizMapMeta {
  mapId: string;
  name: string;
  imageWidthPx: number;
  imageHeightPx: number;
  imageUrl?: string | null;
  calibrationStatus: SpatialCalibrationStatus;
  calibration: SpatialCalibration | null;
  revision?: number;
}

export interface VizGatewayModel {
  gatewayId: string;
  name: string;
  mapId: string;
  xNorm: number;
  yNorm: number;
  online: boolean;
  operating: boolean;
  mode: GatewayMode;
  channelId?: string | null;
  frequencyHz?: number | null;
  nodeCount?: number;
  lastSeenAt: string | null;
  channelRssiDbm?: number | null;
  channelRfStale?: boolean | null;
  revision?: number;
}

export interface VizNodeModel {
  /** Canonical composite key: `${gatewayId}:${nodeId}` */
  nodeKey: string;
  gatewayId: string;
  nodeId: number;
  /** Formatted technical code (e.g., "N-001") */
  nodeCode: string;
  name: string;
  deviceMac?: string | null;
  mapId: string;
  xNorm: number;
  yNorm: number;
  zoneId: string | null;
  zoneName: string | null;
  status: NodeStatus;
  rssiDbm: number | null;
  /** Preserves numeric 0.0 dB strictly */
  snrDb: number | null;
  rfStale: boolean;
  rfSource?: string | null;
  batteryMv?: number | null;
  lastSeenAt: string | null;
  revision?: number;
}

export interface VizLinkModel {
  /** Canonical composite key: `${gatewayId}:${nodeId}` */
  linkKey: string;
  gatewayId: string;
  nodeId: number;
  nodeKey: string;
  /** Uplink logical origin (Node normalized X in [0, 1]) */
  fromXNorm: number;
  /** Uplink logical origin (Node normalized Y in [0, 1]) */
  fromYNorm: number;
  /** Uplink logical destination (Gateway normalized X in [0, 1]) */
  toXNorm: number;
  /** Uplink logical destination (Gateway normalized Y in [0, 1]) */
  toYNorm: number;
  /** 4-gate 2D Euclidean distance in meters (`null` when uncalibrated/invalid) */
  distanceMeters: number | null;
  /** Formatted tabular distance label (e.g., "42.5 m" or "—") */
  distanceLabel: string;
  nodeStatus: NodeStatus;
  gatewayOnline: boolean;
  rssiDbm: number | null;
  snrDb: number | null;
  rfStale: boolean;
  rssiQuality: VizRssiQualityTier;
}

// ==========================================
// 3. Network & Telemetry Event Contract
// ==========================================

export interface VizPacketEvent {
  eventId: string;
  alertId: string;
  eventRef: number;
  gatewayId: string;
  nodeId: number;
  direction: VizPacketDirection;
  severity: AlertSeverity;
  observedAtIso: string | null;
  rssiDbm?: number | null;
  snrDb?: number | null;
  eventCode?: number;
  eventValue?: number;
}

// ==========================================
// 4. UI Interaction & Selection State
// ==========================================

export interface VizSelectionState {
  selectedNodeKey: string | null;
  selectedGatewayId: string | null;
  hoveredNodeKey: string | null;
  hoveredGatewayId: string | null;
  focusedNodeKey: string | null;
}

export function createEmptyVizSelectionState(): VizSelectionState {
  return {
    selectedNodeKey: null,
    selectedGatewayId: null,
    hoveredNodeKey: null,
    hoveredGatewayId: null,
    focusedNodeKey: null,
  };
}

// ==========================================
// 5. Packet Orchestrator & GSAP Flow Layer Contracts
// ==========================================

/**
 * Distinct geometric animation vocabularies supported by the shared
 * 24-slot `GsapPacketFlowLayer` across Concept A, B, and C stages.
 */
export type VizFlowVisualStyle =
  | "minimal-straight"
  | "curved-stream"
  | "rf-radar-wavefront";

export type VizPacketDropReason =
  | "INVALID_EVENT"
  | "DUPLICATE_EVENT"
  | "STALE_TIMESTAMP"
  | "ANIMATIONS_DISABLED"
  | "COALESCED_RAPID_REPEAT";

/**
 * Discrete, frame-independent packet animation descriptor produced by
 * `PacketOrchestrator` and executed imperatively by `GsapPacketFlowLayer`.
 */
export interface VizPacketSlotDescriptor {
  animationId: string;
  eventId: string;
  alertId: string;
  eventRef: number;
  gatewayId: string;
  nodeId: number;
  nodeKey: string;
  linkKey: string;
  direction: VizPacketDirection;
  severity: AlertSeverity;
  startedAtMs: number;
  effectiveStartMs: number;
  /** Non-negative launch delay relative to ingest/query clock (ms) for rapid-repeat staggering */
  launchDelayMs: number;
  travelDurationMs: number;
  totalDurationMs: number;
  expiresAtMs: number;
}

export interface VizIngestPacketResult {
  acceptedTelemetry: boolean;
  spawnedAnimation: boolean;
  coalesced?: boolean;
  animationId?: string;
  slot?: VizPacketSlotDescriptor;
  evictedAnimationId?: string;
  /** Populated when a 3rd+ rapid-repeat burst upgrades an active slot's severity */
  upgradedAnimationId?: string;
  upgradedSeverity?: AlertSeverity;
  dropReason?: VizPacketDropReason;
}

export interface VizTelemetryStats {
  totalAcceptedPackets: number;
  totalSpawnedAnimations: number;
  totalDuplicateDrops: number;
  totalStaleDrops: number;
  totalInvalidDrops: number;
  totalSlotEvictions: number;
  totalCoalescedBursts: number;
  lastAcceptedAtByNodeKey: Readonly<Record<string, number>>;
  lastAcceptedAtByGatewayId: Readonly<Record<string, number>>;
  /** Node keys active within the 10s RX recency badge window (tracked even if slots overflow) */
  activeRxNodeKeys: readonly string[];
}

/**
 * Imperative handle exposed by the shared 24-slot `GsapPacketFlowLayer`.
 * Allows `useGsapPacketEngine` and concept stages to drive GSAP timelines
 * directly with 0 React re-renders per animation frame.
 */
export interface VizPacketFlowHandle {
  spawnSlot: (
    slot: VizPacketSlotDescriptor,
    options?: { evictAnimationId?: string }
  ) => void;
  releaseSlot: (animationId: string) => void;
  upgradeSlotSeverity: (animationId: string, severity: AlertSeverity) => void;
  reanchorNode: (nodeKey: string) => void;
  reanchorGateway: (gatewayId: string) => void;
  syncVisibilityResume: (
    expiredAnimationIds: readonly string[],
    survivingSlots: readonly VizPacketSlotDescriptor[],
    nowMs: number
  ) => void;
  clearAll: () => void;
  getActiveSlotCount: () => number;
  getActiveTweenCount: () => number;
  getActiveParticleCoords: (nodeKey: string) => {
    x: number;
    y: number;
    progress: number;
    pathD: string;
  } | null;
}

/** Structural React RefObject equivalent keeping `contracts.ts` 100% React-free */
export interface VizRefLike<T> {
  current: T;
}

// ==========================================
// 6. Unified Concept A / B / C Stage Props
// ==========================================

export interface VizConceptStageProps {
  conceptId?: VizConceptId;
  map: VizMapMeta;
  zones?: readonly SpatialZone[];
  gateways: readonly VizGatewayModel[];
  nodes: readonly VizNodeModel[];
  links: readonly VizLinkModel[];
  /** Lossless telemetry counters & 10s RX recency state (updated on discrete events only) */
  telemetryStats: VizTelemetryStats;
  /** Currently active discrete visual slot descriptors (<= 24) */
  activeSlots: readonly VizPacketSlotDescriptor[];
  activeLinkKeys: ReadonlySet<string>;
  activeNodeKeys: ReadonlySet<string>;
  activeGatewayIds: ReadonlySet<string>;
  /** Shared imperative handle ref wired to the stage's `GsapPacketFlowLayer` */
  packetFlowRef?: VizRefLike<VizPacketFlowHandle | null>;
  /** Callback invoked when a GSAP slot finishes its timeline so the orchestrator releases it */
  onPacketSlotComplete?: (animationId: string) => void;
  selection: VizSelectionState;
  frame: ViewportFrame;
  theme: VizThemeMode;
  mapBackdropMode?: VizMapBackdropMode;
  distanceDisplayMode: VizDistanceDisplayMode;
  showRfOverlay: boolean;
  showZoneOverlay?: boolean;
  animationsEnabled: boolean;
  reducedMotion: boolean;
  toolMode?: SpatialToolMode;
  canDragNodes?: boolean;
  canDragGateways?: boolean;
  lodTierOverride?: VizLodTier | null;
  // Selection, hover, focus & navigation callbacks
  onSelectNode?: (nodeKey: string | null) => void;
  onSelectGateway?: (gatewayId: string | null) => void;
  onHoverNode?: (nodeKey: string | null) => void;
  onHoverGateway?: (gatewayId: string | null) => void;
  onFocusNode?: (nodeKey: string | null) => void;
  onNavigateNodeDetail?: (gatewayId: string, nodeId: number) => void;
  onNavigateGatewayDetail?: (gatewayId: string) => void;
  // Normalized [0, 1] drag callbacks
  onNodeDrag?: (nodeKey: string, xNorm: number, yNorm: number) => void;
  onNodeDragCommit?: (
    nodeKey: string,
    xNorm: number,
    yNorm: number,
    expectedRevision?: number
  ) => void;
  onGatewayDrag?: (gatewayId: string, xNorm: number, yNorm: number) => void;
  onGatewayDragCommit?: (
    gatewayId: string,
    xNorm: number,
    yNorm: number,
    expectedRevision?: number
  ) => void;
}
