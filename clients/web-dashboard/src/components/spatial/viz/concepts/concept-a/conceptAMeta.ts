/**
 * Concept A — "Minimal Signal Flow" Metadata Registry Entry.
 * Industrial · Minimal · 24/7 Operational Control Room (ANSI/ISA-101 HPHMI).
 * Built on the shared Hybrid GSAP Core (`PacketOrchestrator` + `GsapPacketFlowLayer`).
 */

import type {
  VizConceptId,
  VizFlowVisualStyle,
} from "@/lib/spatial/viz/contracts";

export interface VizConceptMeta {
  readonly id: VizConceptId;
  readonly code: string;
  readonly name: string;
  readonly nameVi: string;
  readonly subtitle: string;
  readonly subtitleVi: string;
  readonly persona: string;
  readonly flowStyle: VizFlowVisualStyle;
  readonly designStandard: string;
  readonly summary: string;
  readonly summaryVi: string;
  readonly highlights: readonly string[];
  readonly markerSpec: {
    readonly nodeShape: string;
    readonly nodeCorePx: readonly [number, number, number, number];
    readonly nodeHitTargetPx: number;
    readonly gatewayShape: string;
    readonly gatewayBodyPx: number;
    readonly gatewayHitTargetPx: number;
    readonly linkGeometry: string;
    readonly nodeTrimCssPx: number;
    readonly gatewayTrimCssPx: number;
  };
  readonly supportsThemes: readonly ("light" | "dark")[];
  readonly supportsReducedMotion: boolean;
  readonly maxConcurrentSlots: number;
}

export const CONCEPT_A_META: VizConceptMeta = {
  id: "concept-a",
  code: "CONCEPT-A",
  name: "Minimal Signal Flow",
  nameVi: "Luồng Tín Hiệu Tối Giản",
  subtitle: "Industrial · Minimal · 24/7 Control Room (ANSI/ISA-101 HPHMI)",
  subtitleVi: "Công nghiệp · Tối giản · Trực vận hành 24/7 (ANSI/ISA-101)",
  persona: "24/7 Shift Operator & Control-Room Incident Triage",
  flowStyle: "minimal-straight",
  designStandard: "ANSI/ISA-101 HPHMI + clients/DESIGN.md v2.0 Zero-Shadow",
  summary:
    "Maximum signal-to-noise ratio for continuous shift monitoring: quiet straight Euclidean hairlines, orthogonal 3-channel ISA-101 node encoding, rounded-square concentrator hubs, perpendicular-offset distance pills, and pixel-aligned 4-phase GSAP packet beads.",
  summaryVi:
    "Tỷ lệ tín hiệu trên nhiễu tối đa cho trực ca 24/7: đường nối thẳng tối giản, mã hóa 3 kênh độc lập theo ISA-101, biểu tượng Gateway vuông bo góc chính xác, nhãn khoảng cách lệch vuông góc không che dây và luồng gói tin GSAP 4 pha.",
  highlights: [
    "Calm idle topology (0 px motion at idle) with focus-isolation dimming (0.15 opacity) and +2px surface under-casing on active/selected links.",
    "Strictly orthogonal 3-channel node encoding: Connection Status (core geometry + color) never overwritten by RF Activity rim or UI Selection ring.",
    "100.0% pixel-aligned trimmed straight links (11px node trim, 16px gateway trim) matching shared GsapPacketFlowLayer minimal-straight trajectories.",
    "Perpendicular-offset tabular distance pills with screen-space AABB collision suppression and 4-tier density LOD (1 to 100+ nodes).",
    "Zero-overlap vertical label slotting: RF telemetry badge above (-15px) and monospace node code below (+13px).",
  ],
  markerSpec: {
    nodeShape: "Precision circular core with 2px contrast halo",
    nodeCorePx: [18, 18, 15, 13],
    nodeHitTargetPx: 36,
    gatewayShape: "Rounded square (6px radius) with geometric tower glyph & corner mode LED",
    gatewayBodyPx: 32,
    gatewayHitTargetPx: 42,
    linkGeometry: "Trimmed straight Euclidean hairline",
    nodeTrimCssPx: 11,
    gatewayTrimCssPx: 16,
  },
  supportsThemes: ["light", "dark"],
  supportsReducedMotion: true,
  maxConcurrentSlots: 24,
} as const;

export const conceptAMeta = CONCEPT_A_META;

export default CONCEPT_A_META;
