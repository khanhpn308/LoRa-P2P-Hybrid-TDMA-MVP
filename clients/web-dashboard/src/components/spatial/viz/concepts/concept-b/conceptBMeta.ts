/**
 * Concept B Metadata & Geometry Constants — "Curved Data Stream".
 * Pure TypeScript metadata module (zero DOM, zero JSX, zero `any`).
 *
 * Geometry constants are locked 1:1 to `GsapPacketFlowLayer` (`flowStyle="curved-stream"`)
 * so resting Quadratic Bezier arcs and live GSAP MotionPath comet particles
 * superimpose with 0.0px geometric deviation across [0.5x, 8.0x] zoom.
 */

import type {
  VizConceptId,
  VizFlowVisualStyle,
} from "@/lib/spatial/viz/contracts";

export const CONCEPT_B_CURVATURE_FACTOR = 0.16;
export const CONCEPT_B_NODE_TRIM_CSS_PX = 11;
export const CONCEPT_B_GATEWAY_TRIM_CSS_PX = 16;
export const CONCEPT_B_APEX_PILL_OFFSET_CSS_PX = 13;

export interface VizConceptMeta {
  readonly id: VizConceptId;
  readonly flowStyle: VizFlowVisualStyle;
  readonly name: string;
  readonly shortName: string;
  readonly tagline: string;
  readonly persona: string;
  readonly aesthetic: string;
  readonly summary: string;
  readonly visualGrammar: {
    readonly nodeAnatomy: string;
    readonly gatewaySilhouette: string;
    readonly linkGeometry: string;
    readonly rfEncoding: string;
    readonly distanceAnchor: string;
  };
  readonly motionChoreography: {
    readonly phase1Source: string;
    readonly phase2Transit: string;
    readonly phase3Arrival: string;
    readonly phase4Decay: string;
    readonly reducedMotion: string;
  };
  readonly densityProfile: {
    readonly tier1: string;
    readonly tier2: string;
    readonly tier3: string;
    readonly tier4: string;
  };
  readonly strengths: readonly string[];
  readonly tradeoffs: readonly string[];
  readonly recommendedFor: readonly string[];
}

export const CONCEPT_B_META: VizConceptMeta = {
  id: "concept-b",
  flowStyle: "curved-stream",
  name: "Curved Data Stream",
  shortName: "Curved Stream",
  tagline:
    "Flowmap-inspired Quadratic Bezier arcs, layered transponder discs, and squircle network hubs for executive NOC clarity.",
  persona: "Executive NOC Wall · Live Demonstration · Multi-Gateway Overview",
  aesthetic:
    "Modern Technology · Dynamic · Flowmap.gl + deck.gl TripsLayer Cartography",
  summary:
    "Separates collinear corridor nodes along deterministic Quadratic Bezier curves (curvatureFactor = 0.16) that superimpose pixel-for-pixel with GSAP curved MotionPath comet streams. Pairs layered concentric transponder disc nodes (with tangent-aligned Gateway bearing pips) and dual-plate squircle network hubs with non-colliding curve-apex distance pills and vertical-slotted progressive disclosure.",
  visualGrammar: {
    nodeAnatomy:
      "Layered concentric transponder disc (20px Tier 1–2, 16px Tier 3, 14px Tier 4 inside 36x36px hit-target): outer surface halo, bezel ring, redundant inner status core, and directional bearing pip aligned to initial curve tangent toward parent Gateway.",
    gatewaySilhouette:
      "34x34px dual-plate Squircle Network Hub (rx=10px super-ellipse inside 42x42px hit-target) with recessed tinted well, concentric wave-hub glyph, corner operational badge dot, energized reception ring, and rounded gatewayId capsule.",
    linkGeometry:
      "Deterministic Quadratic Bezier arcs (curvatureFactor = 0.16, seeded by linkKey) trimmed to Node (11 CSS px) and Gateway (16 CSS px) perimeters with subtle tangent-aligned midpoint chevrons and focus-isolation flow chain illumination.",
    rfEncoding:
      "Top-slotted (-16px) rounded RF telemetry capsule with left vertical RSSI-tier color bar and 0.0-safe tabular dBm · dB readout (ambient at Tier 1; hover/select/focus/active-RX at Tiers 2–4).",
    distanceAnchor:
      "Exact Quadratic Bezier curve apex B(0.5) + 13 CSS px convex normal offset stacked above GSAP packet streams (z-[41] over z-[35]), naturally staggering parallel fan-in distance pills with 34px Gateway AABB obstacle suppression.",
  },
  motionChoreography: {
    phase1Source:
      "Concentric dual-ring transponder emission ripple (outer 10->28px, inner 6->19px, zero blur filter).",
    phase2Transit:
      "GSAP MotionPath auto-rotated teardrop comet head with fading 26% arc trail locked 1:1 to the Quadratic Bezier link path.",
    phase3Arrival:
      "Dual-layer squircle perimeter expansion (1.65x) + concentric gateway reception wave.",
    phase4Decay:
      "Smooth opacity settle back to calm 1.35px resting curved arc (0px idle motion).",
    reducedMotion:
      "Zero GSAP motion tweens; static high-contrast curved severity arc, apex directional chevron, and endpoint rings.",
  },
  densityProfile: {
    tier1:
      "1–15 nodes: 20px transponder discs, 1.35px curved arcs (0.38 alpha), ambient nodeCode & RF capsules, up to 12 non-colliding apex distance pills.",
    tier2:
      "16–35 nodes: 20px discs, 1.25px arcs (0.34 alpha), hover/select/active-RX nodeCode & RF disclosure, up to 6 apex distance pills.",
    tier3:
      "36–65 nodes: 16px discs (36px hit-box preserved), 1.10px arcs (0.28 alpha), zero ambient pills, instant focus-isolation dimming (0.14).",
    tier4:
      "66–100+ nodes: 14px precision discs (36px hit-box preserved), 0.95px gossamer arcs (0.22 alpha), idle chevrons suppressed, full focus-chain illumination on hover/select.",
  },
  strengths: [
    "Naturally separates overlapping star-of-stars links along narrow industrial corridors.",
    "Curve-apex B(0.5) + convex normal offset prevents midpoint distance pills from colliding on fan-in bundles.",
    "High executive visual polish and directional readability on large NOC wall displays.",
    "100.0% pixel-for-pixel trajectory alignment with shared GSAP curved-stream MotionPath comets.",
  ],
  tradeoffs: [
    "Curved arcs are ~1.7% longer visually than straight Euclidean sightlines (distances still strictly display exact 2D calibrated Euclidean meters).",
    "Slightly more visual arc sweep than Concept A straight hairlines in ultra-dense 100-node corridors without hover focus.",
  ],
  recommendedFor: [
    "Executive NOC wall monitors and live client presentations",
    "Multi-gateway facilities with collinear corridor sensor placements",
    "Operators who benefit from directional flow clarity and focus-isolated link chains",
  ],
};

export const conceptBMeta = CONCEPT_B_META;
export default CONCEPT_B_META;
