/**
 * Shared Network Visualization Redesign Barrel Export (ADR-VIZ-004 Option B).
 *
 * Exposes the pure-TS domain core (`contracts`, `tokens`, `geometry`, `fixtures`,
 * `PacketOrchestrator`), the zero-60Hz GSAP execution layer (`GsapPacketFlowLayer`,
 * `useGsapPacketEngine`), the synchronized sidebar (`VizRealtimeSidebar`), and all
 * 3 visual concept stages (`ConceptAStage`, `ConceptBStage`, `ConceptCStage`).
 */

// Pure-TS Domain & Visualization Core
export * from "@/lib/spatial/viz/contracts";
export * from "@/lib/spatial/viz/tokens";
export * from "@/lib/spatial/viz/geometry";
export * from "@/lib/spatial/viz/fixtures";
export * from "@/lib/spatial/viz/packetOrchestrator";

// Shared GSAP Execution Layer & React Hook
export {
  GsapPacketFlowLayer,
  type GsapPacketFlowLayerProps,
} from "./GsapPacketFlowLayer";
export {
  useGsapPacketEngine,
  type UseGsapPacketEngineOptions,
  type UseGsapPacketEngineResult,
} from "./useGsapPacketEngine";

// Synchronized Operational Sidebar
export {
  VizRealtimeSidebar,
  type VizRealtimeSidebarProps,
  type VizSidebarRfFilter,
  type VizSidebarStatusFilter,
} from "./VizRealtimeSidebar";

// Concept A — Minimal Signal Flow
export { ConceptAStage } from "./concepts/concept-a/ConceptAStage";
export {
  CONCEPT_A_META,
  conceptAMeta,
  type VizConceptMeta as ConceptAMeta,
} from "./concepts/concept-a/conceptAMeta";

// Concept B — Curved Data Stream
export { ConceptBStage } from "./concepts/concept-b/ConceptBStage";
export {
  CONCEPT_B_META,
  conceptBMeta,
  CONCEPT_B_CURVATURE_FACTOR,
  CONCEPT_B_NODE_TRIM_CSS_PX,
  CONCEPT_B_GATEWAY_TRIM_CSS_PX,
  CONCEPT_B_APEX_PILL_OFFSET_CSS_PX,
  type VizConceptMeta as ConceptBMeta,
} from "./concepts/concept-b/conceptBMeta";

// Concept C — RF Radar Network
export { ConceptCStage } from "./concepts/concept-c/ConceptCStage";
export {
  CONCEPT_C_META,
  conceptCMeta,
  type ConceptCMeta,
  type ConceptCVisualGrammar,
} from "./concepts/concept-c/conceptCMeta";
