import type {
  VizConceptId,
  VizFlowVisualStyle,
} from "@/lib/spatial/viz/contracts";

export interface ConceptCVisualGrammar {
  readonly nodeAnatomy: string;
  readonly gatewayAnatomy: string;
  readonly linkGeometry: string;
  readonly packetWavefront: string;
  readonly rfEncoding: string;
  readonly selectionChannel: string;
  readonly reducedMotionFallback: string;
}

export interface ConceptCMeta {
  readonly id: VizConceptId;
  readonly flowStyle: VizFlowVisualStyle;
  readonly name: string;
  readonly shortName: string;
  readonly tagline: string;
  readonly persona: string;
  readonly summary: string;
  readonly visualGrammar: ConceptCVisualGrammar;
  readonly strengths: readonly string[];
  readonly tradeoffs: readonly string[];
  readonly invariants: readonly string[];
}

export const CONCEPT_C_META: ConceptCMeta = {
  id: "concept-c",
  flowStyle: "rf-radar-wavefront",
  name: "RF Radar Network",
  shortName: "RF Radar",
  tagline: "RF Engineering · Spectrum Telemetry · Tactical Network Operations",
  persona: "RF Field Engineer / Commissioning & Fault Triage",
  summary:
    "Precision RF engineering network stage pairing 3-segment circular RSSI arc reticles and pointy-top hexagonal RF concentrator hubs with range-gated bearing vectors and directional GSAP wavefront bursts—strictly free of fake omnidirectional coverage circles.",
  visualGrammar: {
    nodeAnatomy:
      "22px inline-SVG RF Telemetry Reticle (17px Tier 3, 15px Tier 4) inside a 36×36px hit target: inner 4.5px connection-status core surrounded by a 3-segment 96° RSSI quality ring (24° azimuth gaps).",
    gatewayAnatomy:
      "36×36px pointy-top Precision Hexagon RF Concentrator Hub inside a 44×44px hit target with outer contrast casing, 4 cardinal azimuth ticks, dipole antenna transceiver core, mode micro-tag (ACT/AUT/FLT/OFF), and active hexagonal energy rim.",
    linkGeometry:
      "Straight bearing vectors trimmed cleanly to Node reticle (11 CSS px) and Gateway hexagon (16 CSS px) perimeters with perpendicular 3 CSS px range-gate tick notches 14 CSS px from each endpoint and chamfered monospace telemetry callouts.",
    packetWavefront:
      "Shared 24-slot GsapPacketFlowLayer (flowStyle='rf-radar-wavefront'): directional 80° azimuth emission arc -> dual forward-curved RF wavefront crest '((' with dashed bearing trace -> vertex-locked hexagonal arrival pulse -> calm decay.",
    rfEncoding:
      "Zero-text ambient RSSI margin via 3/3 (strong >= -85 dBm), 2/3 (moderate -105..-86 dBm), 1/3 (weak < -105 dBm), or hairline muted (stale/missing) node segments; optional RF-tinted vectors over +2px contrast casings and 0.0 dB-safe top telemetry tags.",
    selectionChannel:
      "Orthogonal 4-corner tactical reticle target brackets (⌜ ⌝ ⌞ ⌟) at +4px offset in --color-interactive with focus-isolation dimming of unrelated vectors to 0.14 opacity.",
    reducedMotionFallback:
      "Zero GSAP motion tweens via gsap.matchMedia(); static high-contrast directional chevron aligned to bearing midpoint with static source/destination locks.",
  },
  strengths: [
    "Reads link margin across 50–100 nodes at a glance via 3-segment RSSI arcs with zero text overlap.",
    "100% vertex-aligned Gateway hexagon and 11px/16px trimmed vectors co-registered with GsapPacketFlowLayer.",
    "Strictly honest RF instrumentation: zero fake omnidirectional coverage circles or idle sweeping animations.",
    "3 orthogonal visual channels keep persistent connection status, live packet severity, and UI selection completely legible.",
  ],
  tradeoffs: [
    "Straight bearing vectors can visually bunch more tightly than Concept B's curved arcs in dense collinear corridors.",
    "Higher geometric detail per marker favors technical commissioning and RF triage over ultra-minimal executive dashboards.",
  ],
  invariants: [
    "ZERO fake radar range rings, propagation heatmaps, or idle ambient motion.",
    "ZERO React 60Hz animation re-renders (24-slot imperative GsapPacketFlowLayer).",
    "Strict preservation of numeric 0.0 dB SNR and STALE telemetry flags.",
    "Exact <5.0 CSS px click-to-select vs >=5.0 CSS px live drag with Escape cancel.",
  ],
} as const;

export const conceptCMeta: ConceptCMeta = CONCEPT_C_META;
