"use client";

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import gsap from "gsap";
import { MotionPathPlugin } from "gsap/MotionPathPlugin";
import { useGSAP } from "@gsap/react";
import type { AlertSeverity } from "@/types/api";
import type { ViewportFrame } from "@/types/spatial";
import { MAX_ACTIVE_ANIMATIONS } from "@/lib/spatial/realtimeQueue";
import {
  CALM_DECAY_DURATION_MS,
  DESTINATION_PULSE_DURATION_MS,
  SOURCE_RIPPLE_DURATION_MS,
  SOURCE_TO_TRAVEL_LEAD_MS,
} from "@/lib/spatial/viz/packetOrchestrator";
import type {
  VizFlowVisualStyle,
  VizGatewayModel,
  VizMapMeta,
  VizNodeModel,
  VizPacketDirection,
  VizPacketFlowHandle,
  VizPacketSlotDescriptor,
  VizThemeMode,
} from "@/lib/spatial/viz/contracts";
import {
  computeCssToViewBoxScale,
  computeCurvedTrajectory,
  computeStraightTrajectory,
  trimLineEndpoints,
} from "@/lib/spatial/viz/geometry";
import { resolvePacketSeverityTokens } from "@/lib/spatial/viz/tokens";

gsap.registerPlugin(MotionPathPlugin, useGSAP);

export interface GsapPacketFlowLayerProps {
  map: VizMapMeta;
  gateways: readonly VizGatewayModel[];
  nodes: readonly VizNodeModel[];
  frame: ViewportFrame;
  theme: VizThemeMode;
  flowStyle: VizFlowVisualStyle;
  animationsEnabled: boolean;
  reducedMotion: boolean;
  onSlotComplete?: (animationId: string) => void;
  className?: string;
}

interface PoolSlotRefs {
  group: SVGGElement | null;
  activeLink: SVGPathElement | null;
  trail: SVGPathElement | null;
  srcOuter: SVGCircleElement | null;
  srcInner: SVGCircleElement | null;
  srcArc: SVGPathElement | null;
  destOuter: SVGCircleElement | null;
  destRect: SVGRectElement | null;
  destHex: SVGPolygonElement | null;
  particle: SVGGElement | null;
  particleHead: SVGPathElement | null;
  particleHalo: SVGCircleElement | null;
  particleCore: SVGCircleElement | null;
}

interface ActiveSlotRuntime {
  slotIndex: number;
  slot: VizPacketSlotDescriptor;
  severityColor: string;
  strokeColor: string;
  coreColor: string;
  timeline: gsap.core.Timeline | null;
  motionTween: gsap.core.Tween | null;
  trailTween: gsap.core.Tween | null;
  motionStartProgress: number;
  extraTweens: gsap.core.Tween[];
  travelDurationSec: number;
  isStatic: boolean;
  staticTimer: ReturnType<typeof setTimeout> | null;
}

interface ResolvedSlotGeometry {
  pathD: string;
  sx: number;
  sy: number;
  dx: number;
  dy: number;
  midX: number;
  midY: number;
  bearingDeg: number;
  arcLength: number;
  vbPerCss: number;
  /** True when traversing a canonical Node->Gateway curved path in reverse (downlink) */
  reversedPath: boolean;
}

const POOL_INDICES = Array.from(
  { length: MAX_ACTIVE_ANIMATIONS },
  (_, idx) => idx
);

function buildHexPoints(cx: number, cy: number, radius: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const rad = ((i * 60 - 30) * Math.PI) / 180;
    pts.push(
      `${(cx + radius * Math.cos(rad)).toFixed(2)},${(cy + radius * Math.sin(rad)).toFixed(2)}`
    );
  }
  return pts.join(" ");
}

function buildParticleHeadPath(
  flowStyle: VizFlowVisualStyle,
  vb: number,
  isStatic: boolean
): string {
  if (isStatic) {
    // Symmetric circular indicator used for straight & RF styles (no directional arrowhead).
    // Curved-stream retains a subtle static directional chevron for curve orientation.
    if (flowStyle === "curved-stream") {
      const a = 5.2 * vb;
      const b = 4.2 * vb;
      return `M ${(-a).toFixed(2)} ${(-b).toFixed(2)} L ${a.toFixed(2)} 0 L ${(-a).toFixed(2)} ${b.toFixed(2)}`;
    }
    return "";
  }
  if (flowStyle === "curved-stream") {
    // Streamlined directional teardrop / capsule head aimed along +X
    const tip = 6.8 * vb;
    const tail = -5.4 * vb;
    const halfW = 3.4 * vb;
    return `M ${tip.toFixed(2)} 0 C ${(2.2 * vb).toFixed(2)} ${(-halfW).toFixed(2)} ${tail.toFixed(2)} ${(-halfW * 0.8).toFixed(2)} ${tail.toFixed(2)} 0 C ${tail.toFixed(2)} ${(halfW * 0.8).toFixed(2)} ${(2.2 * vb).toFixed(2)} ${halfW.toFixed(2)} ${tip.toFixed(2)} 0 Z`;
  }
  // Both "minimal-straight" and "rf-radar-wavefront" use a clean symmetric circular light particle
  return "";
}

function resolveSlotGeometry(
  node: VizNodeModel,
  gw: VizGatewayModel,
  direction: VizPacketDirection,
  linkKey: string,
  flowStyle: VizFlowVisualStyle,
  map: VizMapMeta,
  frame: ViewportFrame
): ResolvedSlotGeometry {
  const w = map.imageWidthPx;
  const h = map.imageHeightPx;
  const vbPerCss = computeCssToViewBoxScale(
    w,
    frame.baseWidth || 900,
    frame.scale || 1
  );

  const isUplink = direction === "uplink";
  const nodeX = node.xNorm * w;
  const nodeY = node.yNorm * h;
  const gwX = gw.xNorm * w;
  const gwY = gw.yNorm * h;
  const sx = isUplink ? nodeX : gwX;
  const sy = isUplink ? nodeY : gwY;
  const dx = isUplink ? gwX : nodeX;
  const dy = isUplink ? gwY : nodeY;

  if (flowStyle === "curved-stream") {
    // Always compute the quadratic Bezier in canonical Node -> Gateway orientation
    // so synthetic downlinks follow the exact same curve (0.0px chord-normal flip)
    // and traverse in reverse via GSAP MotionPath `start: 1 -> end: 0`.
    const canonicalTrim = trimLineEndpoints(
      nodeX,
      nodeY,
      gwX,
      gwY,
      11 * vbPerCss,
      16 * vbPerCss
    );
    const curved = computeCurvedTrajectory(
      canonicalTrim.x1,
      canonicalTrim.y1,
      canonicalTrim.x2,
      canonicalTrim.y2,
      linkKey,
      0.16
    );
    const bearingDeg = isUplink
      ? canonicalTrim.angleDeg
      : ((canonicalTrim.angleDeg + 180 + 540) % 360) - 180;
    return {
      pathD: curved.pathD,
      sx,
      sy,
      dx,
      dy,
      midX: curved.apexX,
      midY: curved.apexY,
      bearingDeg,
      arcLength: Math.max(1, curved.approxArcLength),
      vbPerCss,
      reversedPath: !isUplink,
    };
  }

  const startTrim = (isUplink ? 11 : 16) * vbPerCss;
  const endTrim = (isUplink ? 16 : 11) * vbPerCss;
  const trimmed = trimLineEndpoints(sx, sy, dx, dy, startTrim, endTrim);
  const straight = computeStraightTrajectory(
    trimmed.x1,
    trimmed.y1,
    trimmed.x2,
    trimmed.y2
  );
  return {
    pathD: straight.pathD,
    sx,
    sy,
    dx,
    dy,
    midX: straight.midX,
    midY: straight.midY,
    bearingDeg: straight.angleDeg,
    arcLength: Math.max(1, straight.length),
    vbPerCss,
    reversedPath: false,
  };
}

/**
 * Shared 24-Slot GSAP SVG Packet Flow Layer (ADR-VIZ-004 Option B).
 *
 * - Pre-allocates 24 `<g data-packet-slot="0..23">` SVG subtrees and mutates them
 *   imperatively via GSAP (`gsap.timeline` + `MotionPathPlugin` + `useGSAP` +
 *   `gsap.matchMedia`) with **0 React re-renders per frame**.
 * - Supports 3 distinct geometric vocabularies via `flowStyle`:
 *   `"minimal-straight"` (Concept A), `"curved-stream"` (Concept B), and
 *   `"rf-radar-wavefront"` (Concept C).
 * - Zero `getTotalLength()` layout flushes (uses pure-math `arcLength`).
 * - Monotonic mid-flight live drag re-anchoring (`reanchorNode`, `reanchorGateway`)
 *   scoped inside `useGSAP` `contextSafe` for guaranteed `0`-leak unmount cleanup.
 */
export const GsapPacketFlowLayer = React.memo(
  forwardRef<VizPacketFlowHandle, GsapPacketFlowLayerProps>(
    function GsapPacketFlowLayer(
      {
        map,
        gateways,
        nodes,
        frame,
        theme,
        flowStyle,
        animationsEnabled,
        reducedMotion,
        onSlotComplete,
        className = "pointer-events-none absolute inset-0 h-full w-full overflow-visible",
      },
      ref
    ) {
      const svgRef = useRef<SVGSVGElement | null>(null);
      const [osReducedMotion, setOsReducedMotion] = useState<boolean>(false);
      const effectiveReducedMotion = reducedMotion || osReducedMotion;

      const poolDomRefs = useRef<PoolSlotRefs[]>(
        POOL_INDICES.map(() => ({
          group: null,
          activeLink: null,
          trail: null,
          srcOuter: null,
          srcInner: null,
          srcArc: null,
          destOuter: null,
          destRect: null,
          destHex: null,
          particle: null,
          particleHead: null,
          particleHalo: null,
          particleCore: null,
        }))
      );

      const activeSlotsRef = useRef<Map<number, ActiveSlotRuntime>>(new Map());
      const slotByAnimIdRef = useRef<Map<string, number>>(new Map());
      const nextSlotCursorRef = useRef<number>(0);

      // Mutable refs keep GSAP imperative callbacks free of stale closures & re-renders
      const mapRef = useRef<VizMapMeta>(map);
      mapRef.current = map;
      const frameRef = useRef<ViewportFrame>(frame);
      frameRef.current = frame;
      const themeRef = useRef<VizThemeMode>(theme);
      themeRef.current = theme;
      const flowStyleRef = useRef<VizFlowVisualStyle>(flowStyle);
      flowStyleRef.current = flowStyle;
      const animationsEnabledRef = useRef<boolean>(animationsEnabled);
      animationsEnabledRef.current = animationsEnabled;
      const reducedMotionRef = useRef<boolean>(effectiveReducedMotion);
      reducedMotionRef.current = effectiveReducedMotion;
      const onSlotCompleteRef = useRef<((animationId: string) => void) | undefined>(
        onSlotComplete
      );
      onSlotCompleteRef.current = onSlotComplete;

      const nodesByKey = useMemo(() => {
        const m = new Map<string, VizNodeModel>();
        for (const n of nodes) {
          m.set(n.nodeKey, n);
        }
        return m;
      }, [nodes]);
      const nodesByKeyRef = useRef<Map<string, VizNodeModel>>(nodesByKey);
      nodesByKeyRef.current = nodesByKey;

      const gatewaysById = useMemo(() => {
        const m = new Map<string, VizGatewayModel>();
        for (const gw of gateways) {
          m.set(gw.gatewayId, gw);
        }
        return m;
      }, [gateways]);
      const gatewaysByIdRef = useRef<Map<string, VizGatewayModel>>(gatewaysById);
      gatewaysByIdRef.current = gatewaysById;

      const hidePoolSlotDom = useCallback((slotIndex: number) => {
        const dom = poolDomRefs.current[slotIndex];
        if (!dom) return;
        if (dom.group) {
          dom.group.setAttribute("visibility", "hidden");
          dom.group.setAttribute("data-active", "false");
          dom.group.setAttribute("data-node-key", "");
          dom.group.setAttribute("data-animation-id", "");
          dom.group.style.opacity = "0";
        }
        if (dom.activeLink) dom.activeLink.style.opacity = "0";
        if (dom.trail) dom.trail.style.opacity = "0";
        if (dom.srcOuter) dom.srcOuter.style.opacity = "0";
        if (dom.srcInner) dom.srcInner.style.opacity = "0";
        if (dom.srcArc) dom.srcArc.style.opacity = "0";
        if (dom.destOuter) dom.destOuter.style.opacity = "0";
        if (dom.destRect) dom.destRect.style.opacity = "0";
        if (dom.destHex) dom.destHex.style.opacity = "0";
        if (dom.particle) dom.particle.style.opacity = "0";
      }, []);

      const releaseSlotByIndex = useCallback(
        (slotIndex: number, notifyOwner: boolean) => {
          const runtime = activeSlotsRef.current.get(slotIndex);
          let completedAnimId: string | null = null;
          if (runtime) {
            completedAnimId = runtime.slot.animationId;
            if (runtime.staticTimer !== null) {
              clearTimeout(runtime.staticTimer);
            }
            runtime.motionTween?.kill();
            runtime.trailTween?.kill();
            for (const tw of runtime.extraTweens) {
              tw.kill();
            }
            runtime.timeline?.kill();
            slotByAnimIdRef.current.delete(runtime.slot.animationId);
            activeSlotsRef.current.delete(slotIndex);
          }
          hidePoolSlotDom(slotIndex);
          if (notifyOwner && completedAnimId) {
            onSlotCompleteRef.current?.(completedAnimId);
          }
        },
        [hidePoolSlotDom]
      );

      const clearAllInternal = useCallback(() => {
        const indices = Array.from(activeSlotsRef.current.keys());
        for (const idx of indices) {
          releaseSlotByIndex(idx, false);
        }
        slotByAnimIdRef.current.clear();
      }, [releaseSlotByIndex]);

      const { contextSafe } = useGSAP(
        () => {
          const mm = gsap.matchMedia();
          mm.add("(prefers-reduced-motion: reduce)", () => {
            setOsReducedMotion(true);
            return () => {
              setOsReducedMotion(false);
            };
          });
          return () => {
            clearAllInternal();
            mm.revert();
          };
        },
        { scope: svgRef }
      );

      // Clear active slots immediately when animationsEnabled turns false
      useEffect(() => {
        if (!animationsEnabled) {
          clearAllInternal();
        }
      }, [animationsEnabled, clearAllInternal]);

      const applySlotColors = useCallback(
        (
          dom: PoolSlotRefs,
          severity: AlertSeverity,
          style: VizFlowVisualStyle,
          isStatic: boolean
        ) => {
          const sev = resolvePacketSeverityTokens(severity, themeRef.current);
          const stroke = sev.strokeColor;
          const halo = themeRef.current === "dark" ? "#0B1220" : "#FFFFFF";
          const core = themeRef.current === "dark" ? "#F8FAFC" : "#FFFFFF";

          if (dom.activeLink) dom.activeLink.setAttribute("stroke", stroke);
          if (dom.trail) dom.trail.setAttribute("stroke", stroke);
          if (dom.srcOuter) dom.srcOuter.setAttribute("stroke", stroke);
          if (dom.srcInner) dom.srcInner.setAttribute("stroke", stroke);
          if (dom.srcArc) dom.srcArc.setAttribute("stroke", stroke);
          if (dom.destOuter) dom.destOuter.setAttribute("stroke", stroke);
          if (dom.destRect) dom.destRect.setAttribute("stroke", stroke);
          if (dom.destHex) dom.destHex.setAttribute("stroke", stroke);

          if (dom.particleHalo) {
            dom.particleHalo.setAttribute("fill", halo);
            dom.particleHalo.setAttribute("stroke", stroke);
          }
          if (dom.particleHead) {
            if (isStatic) {
              dom.particleHead.setAttribute("fill", "none");
              dom.particleHead.setAttribute("stroke", stroke);
            } else {
              dom.particleHead.setAttribute("fill", stroke);
              dom.particleHead.setAttribute("stroke", core);
            }
          }
          if (dom.particleCore) {
            dom.particleCore.setAttribute(
              "fill",
              style === "curved-stream" ? core : stroke
            );
          }
          return { stroke, halo, core };
        },
        []
      );

      const configureSlotEndpointsDom = useCallback(
        (
          dom: PoolSlotRefs,
          geom: ResolvedSlotGeometry,
          style: VizFlowVisualStyle,
          isStatic: boolean
        ) => {
          const vb = geom.vbPerCss;

          if (dom.activeLink) {
            dom.activeLink.setAttribute("d", geom.pathD);
            dom.activeLink.setAttribute(
              "stroke-width",
              String((style === "curved-stream" ? 2.0 : 1.7) * vb)
            );
            // Pure solid straight line highlight (zero dashes/symbols on rf-radar-wavefront)
            dom.activeLink.removeAttribute("stroke-dasharray");
          }

          if (dom.trail) {
            dom.trail.setAttribute("d", geom.pathD);
            dom.trail.setAttribute(
              "stroke-width",
              String(
                (style === "curved-stream"
                  ? 3.4
                  : style === "rf-radar-wavefront"
                    ? 2.8
                    : 2.5) * vb
              )
            );
          }

          // Source emitters
          if (dom.srcOuter) {
            dom.srcOuter.setAttribute("cx", String(geom.sx));
            dom.srcOuter.setAttribute("cy", String(geom.sy));
            dom.srcOuter.setAttribute("stroke-width", String(1.6 * vb));
          }
          if (dom.srcInner) {
            dom.srcInner.setAttribute("cx", String(geom.sx));
            dom.srcInner.setAttribute("cy", String(geom.sy));
            dom.srcInner.setAttribute("stroke-width", String(1.2 * vb));
          }
          if (dom.srcArc) {
            dom.srcArc.setAttribute("d", "");
            dom.srcArc.style.display = "none";
          }

          // Destination pulses
          if (dom.destOuter) {
            dom.destOuter.setAttribute("cx", String(geom.dx));
            dom.destOuter.setAttribute("cy", String(geom.dy));
            dom.destOuter.setAttribute("stroke-width", String(1.6 * vb));
          }
          if (dom.destRect) {
            const boxSize = 26 * vb;
            dom.destRect.setAttribute("x", String(geom.dx - boxSize / 2));
            dom.destRect.setAttribute("y", String(geom.dy - boxSize / 2));
            dom.destRect.setAttribute("width", String(boxSize));
            dom.destRect.setAttribute("height", String(boxSize));
            dom.destRect.setAttribute(
              "rx",
              String((style === "curved-stream" ? 8 : 6) * vb)
            );
            dom.destRect.setAttribute("stroke-width", String(1.7 * vb));
          }
          if (dom.destHex) {
            dom.destHex.setAttribute(
              "points",
              buildHexPoints(geom.dx, geom.dy, 18 * vb)
            );
            dom.destHex.setAttribute("stroke-width", String(1.8 * vb));
          }

          // Travelling particle geometry:
          // "rf-radar-wavefront" (Concept C) is strictly pure-line-only (0 particle, 0 arrowhead)
          const isLineOnlyStyle = style === "rf-radar-wavefront";
          const useCircularParticle = style === "minimal-straight";
          if (dom.particle) {
            dom.particle.style.display = isLineOnlyStyle ? "none" : "";
            if (isLineOnlyStyle) {
              dom.particle.style.opacity = "0";
            }
          }
          if (dom.particleHead) {
            const headD = isLineOnlyStyle
              ? ""
              : buildParticleHeadPath(style, vb, isStatic);
            dom.particleHead.setAttribute("d", headD);
            dom.particleHead.setAttribute(
              "stroke-width",
              String((isStatic ? 2.4 : 1.0) * vb)
            );
            dom.particleHead.style.display = headD ? "" : "none";
          }
          if (dom.particleHalo) {
            const haloR = useCircularParticle ? 6.2 * vb : 0;
            dom.particleHalo.setAttribute("r", String(haloR));
            dom.particleHalo.setAttribute("stroke-width", String(1.4 * vb));
            dom.particleHalo.style.display = haloR > 0 ? "" : "none";
          }
          if (dom.particleCore) {
            const coreR = isLineOnlyStyle
              ? 0
              : useCircularParticle
                ? 4.4 * vb
                : isStatic
                  ? 0
                  : 2.4 * vb;
            dom.particleCore.setAttribute("r", String(coreR));
            dom.particleCore.style.display = coreR > 0 ? "" : "none";
          }
        },
        []
      );

      const allocatePoolSlot = useCallback(
        (evictAnimationId?: string): number => {
          if (evictAnimationId) {
            const evictIdx = slotByAnimIdRef.current.get(evictAnimationId);
            if (evictIdx !== undefined) {
              releaseSlotByIndex(evictIdx, false);
              return evictIdx;
            }
          }
          for (let i = 0; i < MAX_ACTIVE_ANIMATIONS; i += 1) {
            const idx = (nextSlotCursorRef.current + i) % MAX_ACTIVE_ANIMATIONS;
            if (!activeSlotsRef.current.has(idx)) {
              nextSlotCursorRef.current = (idx + 1) % MAX_ACTIVE_ANIMATIONS;
              return idx;
            }
          }
          const fallbackIdx = nextSlotCursorRef.current % MAX_ACTIVE_ANIMATIONS;
          nextSlotCursorRef.current = (fallbackIdx + 1) % MAX_ACTIVE_ANIMATIONS;
          releaseSlotByIndex(fallbackIdx, false);
          return fallbackIdx;
        },
        [releaseSlotByIndex]
      );

      const spawnSlotScoped = useCallback(
        (
          slot: VizPacketSlotDescriptor,
          options?: { evictAnimationId?: string }
        ) => {
          if (!animationsEnabledRef.current) return;

          const node = nodesByKeyRef.current.get(slot.nodeKey);
          const gw = gatewaysByIdRef.current.get(slot.gatewayId);
          if (!node || !gw) return;

          const slotIndex = allocatePoolSlot(options?.evictAnimationId);
          const dom = poolDomRefs.current[slotIndex];
          if (!dom || !dom.group || !dom.activeLink || !dom.trail || !dom.particle) {
            return;
          }

          const style = flowStyleRef.current;
          const isStatic = reducedMotionRef.current;
          const geom = resolveSlotGeometry(
            node,
            gw,
            slot.direction,
            slot.linkKey,
            style,
            mapRef.current,
            frameRef.current
          );
          const vb = geom.vbPerCss;

          dom.group.setAttribute("visibility", "visible");
          dom.group.setAttribute("data-active", "true");
          dom.group.setAttribute("data-node-key", slot.nodeKey);
          dom.group.setAttribute("data-animation-id", slot.animationId);
          dom.group.setAttribute("data-flow-style", style);
          dom.group.style.opacity = "1";

          const sev = applySlotColors(dom, slot.severity, style, isStatic);
          configureSlotEndpointsDom(dom, geom, style, isStatic);

          // Reset all sub-element opacities cleanly
          if (dom.srcOuter) dom.srcOuter.style.opacity = "0";
          if (dom.srcInner) dom.srcInner.style.opacity = "0";
          if (dom.srcArc) dom.srcArc.style.opacity = "0";
          if (dom.destOuter) dom.destOuter.style.opacity = "0";
          if (dom.destRect) dom.destRect.style.opacity = "0";
          if (dom.destHex) dom.destHex.style.opacity = "0";
          dom.trail.style.opacity = "0";

          // Reduced-motion mode: 0 GSAP motion tweens, static high-contrast line + endpoint rings
          if (isStatic) {
            dom.activeLink.style.opacity = "0.85";
            if (dom.srcOuter) {
              dom.srcOuter.setAttribute("r", String(14 * vb));
              dom.srcOuter.style.opacity = "0.72";
            }
            if (style === "rf-radar-wavefront") {
              if (dom.destHex) {
                gsap.set(dom.destHex, { clearProps: "transform" });
                dom.destHex.style.opacity = "0.82";
              } else if (dom.destOuter) {
                dom.destOuter.setAttribute("r", String(18 * vb));
                dom.destOuter.style.opacity = "0.72";
              }
              dom.particle.style.display = "none";
              dom.particle.style.opacity = "0";
            } else {
              if (dom.destOuter) {
                dom.destOuter.setAttribute("r", String(18 * vb));
                dom.destOuter.style.opacity = "0.72";
              }
              dom.particle.style.display = "";
              dom.particle.style.opacity = "0.95";
              dom.particle.setAttribute(
                "transform",
                `translate(${geom.midX.toFixed(2)}, ${geom.midY.toFixed(2)}) rotate(${geom.bearingDeg.toFixed(2)})`
              );
            }

            const remainingMs = Math.max(120, slot.expiresAtMs - Date.now());
            const timer = setTimeout(() => {
              releaseSlotByIndex(slotIndex, true);
            }, remainingMs);

            activeSlotsRef.current.set(slotIndex, {
              slotIndex,
              slot,
              severityColor: sev.stroke,
              strokeColor: sev.stroke,
              coreColor: sev.core,
              timeline: null,
              motionTween: null,
              trailTween: null,
              motionStartProgress: 0.5,
              extraTweens: [],
              travelDurationSec: slot.travelDurationMs / 1000,
              isStatic: true,
              staticTimer: timer,
            });
            slotByAnimIdRef.current.set(slot.animationId, slotIndex);
            return;
          }

          // Animated GSAP 4-phase causal timeline
          dom.particle.removeAttribute("transform");
          gsap.set(dom.particle, { clearProps: "transform", opacity: 0 });
          if (dom.srcArc) gsap.set(dom.srcArc, { clearProps: "transform" });
          if (dom.destRect) gsap.set(dom.destRect, { clearProps: "transform" });
          if (dom.destHex) gsap.set(dom.destHex, { clearProps: "transform" });

          const delaySec = Math.max(0, slot.launchDelayMs / 1000);
          const srcDurSec = SOURCE_RIPPLE_DURATION_MS / 1000;
          const travelLeadSec = SOURCE_TO_TRAVEL_LEAD_MS / 1000;
          const travelDurSec = slot.travelDurationMs / 1000;
          const destDurSec = DESTINATION_PULSE_DURATION_MS / 1000;
          const decayDurSec = CALM_DECAY_DURATION_MS / 1000;
          const arrivalSec = travelLeadSec + travelDurSec;
          const decayStartSec = arrivalSec + destDurSec;

          const pathLen = geom.arcLength;
          const trailRatio =
            style === "curved-stream"
              ? 0.26
              : style === "rf-radar-wavefront"
                ? 0.24
                : 0.22;
          const trailLen = Math.max(20, pathLen * trailRatio);
          const trailStartOffset = geom.reversedPath ? -pathLen : trailLen;
          const trailEndOffset = geom.reversedPath ? trailLen : -pathLen;
          dom.trail.setAttribute("stroke-dasharray", `${trailLen} ${pathLen + trailLen}`);
          dom.trail.setAttribute("stroke-dashoffset", String(trailStartOffset));

          const tl = gsap.timeline({
            delay: delaySec,
            onComplete: () => {
              releaseSlotByIndex(slotIndex, true);
            },
          });

          // Phase 1: Source Emission (symmetric concentric ripple — zero directional wedge)
          if (dom.srcOuter) {
            tl.fromTo(
              dom.srcOuter,
              { attr: { r: 10 * vb }, opacity: 0.92 },
              {
                attr: {
                  r:
                    (style === "curved-stream"
                      ? 28
                      : style === "rf-radar-wavefront"
                        ? 26
                        : 24) * vb,
                },
                opacity: 0,
                duration: srcDurSec,
                ease: "power2.out",
              },
              0
            );
            if (
              (style === "curved-stream" || style === "rf-radar-wavefront") &&
              dom.srcInner
            ) {
              tl.fromTo(
                dom.srcInner,
                { attr: { r: 6 * vb }, opacity: 0.78 },
                {
                  attr: { r: (style === "curved-stream" ? 19 : 18) * vb },
                  opacity: 0,
                  duration: srcDurSec * 0.85,
                  ease: "power2.out",
                },
                0.05
              );
            }
          }

          // Active link highlight rises during emission and decays calmly after arrival
          tl.fromTo(
            dom.activeLink,
            { opacity: 0.16 },
            { opacity: 0.56, duration: travelLeadSec, ease: "power1.out" },
            0
          );

          // Phase 2: Directional Packet Travel + Fading Trail
          // For "rf-radar-wavefront" (Concept C), animate ONLY the pure straight line energy beam (0 particle).
          let motionTween: gsap.core.Tween | null = null;
          if (style !== "rf-radar-wavefront") {
            motionTween = gsap.to(dom.particle, {
              duration: travelDurSec,
              ease: "sine.inOut",
              motionPath: {
                path: dom.activeLink,
                align: dom.activeLink,
                alignOrigin: [0.5, 0.5],
                autoRotate: style === "curved-stream",
                start: geom.reversedPath ? 1 : 0,
                end: geom.reversedPath ? 0 : 1,
              },
            });
            tl.add(motionTween, travelLeadSec);

            tl.fromTo(
              dom.particle,
              { opacity: 0 },
              { opacity: 1, duration: 0.08, ease: "power1.out" },
              travelLeadSec
            );
            tl.to(
              dom.particle,
              { opacity: 0, duration: 0.08, ease: "power1.in" },
              Math.max(travelLeadSec + 0.08, arrivalSec - 0.06)
            );
          } else {
            dom.particle.style.display = "none";
            dom.particle.style.opacity = "0";
          }

          const trailTween = gsap.fromTo(
            dom.trail,
            {
              attr: { "stroke-dashoffset": trailStartOffset },
              opacity: style === "rf-radar-wavefront" ? 0.94 : 0.9,
            },
            {
              attr: { "stroke-dashoffset": trailEndOffset },
              opacity: style === "rf-radar-wavefront" ? 0.24 : 0.12,
              duration: travelDurSec,
              ease: "sine.inOut",
            }
          );
          tl.add(trailTween, travelLeadSec);

          // Phase 3: Destination Arrival Pulse (distinct per flowStyle)
          if (style === "rf-radar-wavefront" && dom.destHex) {
            tl.fromTo(
              dom.destHex,
              {
                scale: 0.9,
                opacity: 0.95,
                transformOrigin: "50% 50%",
              },
              {
                scale: 1.72,
                opacity: 0,
                duration: destDurSec,
                ease: "power2.out",
                transformOrigin: "50% 50%",
              },
              arrivalSec
            );
          } else if (dom.destRect) {
            tl.fromTo(
              dom.destRect,
              {
                scale: 0.92,
                opacity: 0.94,
                transformOrigin: "50% 50%",
              },
              {
                scale: style === "curved-stream" ? 1.65 : 1.55,
                opacity: 0,
                duration: destDurSec,
                ease: "power2.out",
                transformOrigin: "50% 50%",
              },
              arrivalSec
            );
            if (style === "curved-stream" && dom.destOuter) {
              tl.fromTo(
                dom.destOuter,
                { attr: { r: 13 * vb }, opacity: 0.72 },
                {
                  attr: { r: 30 * vb },
                  opacity: 0,
                  duration: destDurSec * 0.9,
                  ease: "power2.out",
                },
                arrivalSec + 0.04
              );
            }
          }

          // Phase 4: Calm Decay
          tl.to(
            dom.activeLink,
            { opacity: 0, duration: decayDurSec, ease: "power1.out" },
            decayStartSec
          );
          tl.to(
            dom.trail,
            { opacity: 0, duration: decayDurSec * 0.6, ease: "power1.out" },
            arrivalSec
          );

          activeSlotsRef.current.set(slotIndex, {
            slotIndex,
            slot,
            severityColor: sev.stroke,
            strokeColor: sev.stroke,
            coreColor: sev.core,
            timeline: tl,
            motionTween,
            trailTween,
            motionStartProgress: 0,
            extraTweens: [],
            travelDurationSec: travelDurSec,
            isStatic: false,
            staticTimer: null,
          });
          slotByAnimIdRef.current.set(slot.animationId, slotIndex);
        },
        [
          allocatePoolSlot,
          applySlotColors,
          configureSlotEndpointsDom,
          releaseSlotByIndex,
        ]
      );

      const reanchorMatchingSlotsScoped = useCallback(
        (predicate: (slot: VizPacketSlotDescriptor) => boolean) => {
          const style = flowStyleRef.current;
          const curMap = mapRef.current;
          const curFrame = frameRef.current;

          for (const runtime of activeSlotsRef.current.values()) {
            if (!predicate(runtime.slot)) continue;

            const node = nodesByKeyRef.current.get(runtime.slot.nodeKey);
            const gw = gatewaysByIdRef.current.get(runtime.slot.gatewayId);
            const dom = poolDomRefs.current[runtime.slotIndex];
            if (!node || !gw || !dom || !dom.activeLink || !dom.trail || !dom.particle) {
              continue;
            }

            const geom = resolveSlotGeometry(
              node,
              gw,
              runtime.slot.direction,
              runtime.slot.linkKey,
              style,
              curMap,
              curFrame
            );

            configureSlotEndpointsDom(dom, geom, style, runtime.isStatic);

            if (runtime.isStatic) {
              if (style === "rf-radar-wavefront") {
                dom.particle.style.display = "none";
                dom.particle.style.opacity = "0";
              } else {
                dom.particle.style.display = "";
                dom.particle.setAttribute(
                  "transform",
                  `translate(${geom.midX.toFixed(2)}, ${geom.midY.toFixed(2)}) rotate(${geom.bearingDeg.toFixed(2)})`
                );
              }
              continue;
            }

            const leadSec = SOURCE_TO_TRAVEL_LEAD_MS / 1000;
            const arrivalSec = leadSec + runtime.travelDurationSec;
            const tlTime = runtime.timeline ? runtime.timeline.time() : leadSec;
            const pathLen = geom.arcLength;
            const trailRatio =
              style === "curved-stream"
                ? 0.26
                : style === "rf-radar-wavefront"
                  ? 0.24
                  : 0.22;
            const trailLen = Math.max(20, pathLen * trailRatio);
            const trailStartOffset = geom.reversedPath ? -pathLen : trailLen;
            const trailEndOffset = geom.reversedPath ? trailLen : -pathLen;

            const activeTransitTween =
              runtime.motionTween && runtime.motionTween.isActive()
                ? runtime.motionTween
                : runtime.trailTween && runtime.trailTween.isActive()
                  ? runtime.trailTween
                  : null;

            if (activeTransitTween) {
              const localProg = activeTransitTween.progress();
              const globalProg = Math.max(
                0,
                Math.min(
                  0.98,
                  runtime.motionStartProgress +
                    (1 - runtime.motionStartProgress) * localProg
                )
              );
              const remDur = Math.max(0.05, arrivalSec - tlTime);

              runtime.motionTween?.kill();
              runtime.trailTween?.kill();
              runtime.motionStartProgress = globalProg;

              if (style !== "rf-radar-wavefront") {
                const nextMotion = gsap.to(dom.particle, {
                  duration: remDur,
                  ease: "none",
                  motionPath: {
                    path: dom.activeLink,
                    align: dom.activeLink,
                    alignOrigin: [0.5, 0.5],
                    autoRotate: style === "curved-stream",
                    start: geom.reversedPath ? 1 - globalProg : globalProg,
                    end: geom.reversedPath ? 0 : 1,
                  },
                });
                // Synchronously evaluate progress(0) so DOM transform snaps to moved path
                nextMotion.progress(0);
                runtime.motionTween = nextMotion;
              } else {
                runtime.motionTween = null;
                dom.particle.style.display = "none";
                dom.particle.style.opacity = "0";
              }

              const currentOffset =
                trailStartOffset +
                globalProg * (trailEndOffset - trailStartOffset);
              dom.trail.setAttribute(
                "stroke-dasharray",
                `${trailLen} ${pathLen + trailLen}`
              );
              dom.trail.setAttribute("stroke-dashoffset", String(currentOffset));

              const nextTrail = gsap.to(dom.trail, {
                attr: { "stroke-dashoffset": trailEndOffset },
                opacity: style === "rf-radar-wavefront" ? 0.24 : 0.12,
                duration: remDur,
                ease: "none",
              });
              runtime.trailTween = nextTrail;
            } else if (runtime.timeline && tlTime < leadSec) {
              // Refresh unstarted motion & trail tweens when dragged during initial 0..120ms ripple lead
              dom.trail.setAttribute(
                "stroke-dasharray",
                `${trailLen} ${pathLen + trailLen}`
              );
              dom.trail.setAttribute("stroke-dashoffset", String(trailStartOffset));

              runtime.motionTween?.kill();
              runtime.trailTween?.kill();
              runtime.motionStartProgress = 0;

              let refreshedMotion: gsap.core.Tween | null = null;
              if (style !== "rf-radar-wavefront") {
                refreshedMotion = gsap.to(dom.particle, {
                  duration: runtime.travelDurationSec,
                  ease: "sine.inOut",
                  motionPath: {
                    path: dom.activeLink,
                    align: dom.activeLink,
                    alignOrigin: [0.5, 0.5],
                    autoRotate: style === "curved-stream",
                    start: geom.reversedPath ? 1 : 0,
                    end: geom.reversedPath ? 0 : 1,
                  },
                });
                runtime.timeline.add(refreshedMotion, leadSec);
              } else {
                dom.particle.style.display = "none";
                dom.particle.style.opacity = "0";
              }
              const refreshedTrail = gsap.fromTo(
                dom.trail,
                {
                  attr: { "stroke-dashoffset": trailStartOffset },
                  opacity: style === "rf-radar-wavefront" ? 0.94 : 0.9,
                },
                {
                  attr: { "stroke-dashoffset": trailEndOffset },
                  opacity: style === "rf-radar-wavefront" ? 0.24 : 0.12,
                  duration: runtime.travelDurationSec,
                  ease: "sine.inOut",
                }
              );
              runtime.timeline.add(refreshedTrail, leadSec);
              runtime.motionTween = refreshedMotion;
              runtime.trailTween = refreshedTrail;
            }
          }
        },
        [configureSlotEndpointsDom]
      );

      // Wrap imperative GSAP spawn & re-anchor mutations inside `useGSAP` contextSafe
      const safeSpawnSlot = useMemo(
        () => contextSafe(spawnSlotScoped),
        [contextSafe, spawnSlotScoped]
      );
      const safeReanchorMatchingSlots = useMemo(
        () => contextSafe(reanchorMatchingSlotsScoped),
        [contextSafe, reanchorMatchingSlotsScoped]
      );

      // Re-anchor in-flight slots smoothly when flowStyle switches live
      const prevFlowStyleRef = useRef<VizFlowVisualStyle>(flowStyle);
      useEffect(() => {
        if (prevFlowStyleRef.current !== flowStyle) {
          prevFlowStyleRef.current = flowStyle;
          safeReanchorMatchingSlots(() => true);
        }
      }, [flowStyle, safeReanchorMatchingSlots]);

      useImperativeHandle(
        ref,
        () => ({
          spawnSlot: (slot, options) => {
            safeSpawnSlot(slot, options);
          },
          releaseSlot: (animationId) => {
            const idx = slotByAnimIdRef.current.get(animationId);
            if (idx !== undefined) {
              releaseSlotByIndex(idx, false);
            }
          },
          upgradeSlotSeverity: (animationId, severity) => {
            const idx = slotByAnimIdRef.current.get(animationId);
            if (idx === undefined) return;
            const runtime = activeSlotsRef.current.get(idx);
            const dom = poolDomRefs.current[idx];
            if (!runtime || !dom) return;
            runtime.slot = { ...runtime.slot, severity };
            const sev = applySlotColors(
              dom,
              severity,
              flowStyleRef.current,
              runtime.isStatic
            );
            runtime.severityColor = sev.stroke;
            runtime.strokeColor = sev.stroke;
            runtime.coreColor = sev.core;
          },
          reanchorNode: (nodeKey) => {
            safeReanchorMatchingSlots((s) => s.nodeKey === nodeKey);
          },
          reanchorGateway: (gatewayId) => {
            safeReanchorMatchingSlots((s) => s.gatewayId === gatewayId);
          },
          syncVisibilityResume: (expiredAnimationIds, survivingSlots, nowMs) => {
            for (const expiredId of expiredAnimationIds) {
              const idx = slotByAnimIdRef.current.get(expiredId);
              if (idx !== undefined) {
                releaseSlotByIndex(idx, false);
              }
            }
            for (const slot of survivingSlots) {
              const idx = slotByAnimIdRef.current.get(slot.animationId);
              if (idx === undefined) continue;
              const runtime = activeSlotsRef.current.get(idx);
              if (!runtime) continue;
              if (runtime.isStatic) {
                if (runtime.staticTimer !== null) {
                  clearTimeout(runtime.staticTimer);
                }
                const remMs = Math.max(50, slot.expiresAtMs - nowMs);
                runtime.staticTimer = setTimeout(() => {
                  releaseSlotByIndex(idx, true);
                }, remMs);
              } else if (runtime.timeline) {
                const elapsedSec = Math.max(
                  0,
                  (nowMs - slot.effectiveStartMs) / 1000
                );
                runtime.timeline.time(elapsedSec);
              }
            }
          },
          clearAll: () => {
            clearAllInternal();
          },
          getActiveSlotCount: () => activeSlotsRef.current.size,
          getActiveTweenCount: () =>
            gsap.globalTimeline.getChildren(true, true, true).length,
          getActiveParticleCoords: (nodeKey) => {
            for (const runtime of activeSlotsRef.current.values()) {
              if (runtime.slot.nodeKey !== nodeKey) continue;
              const dom = poolDomRefs.current[runtime.slotIndex];
              if (!dom?.particle || !dom?.activeLink) continue;
              const x = Number(gsap.getProperty(dom.particle, "x")) || 0;
              const y = Number(gsap.getProperty(dom.particle, "y")) || 0;
              const localProg = runtime.motionTween
                ? runtime.motionTween.progress()
                : runtime.trailTween
                  ? runtime.trailTween.progress()
                  : 0;
              const globalProg =
                runtime.motionStartProgress +
                (1 - runtime.motionStartProgress) * localProg;
              return {
                x,
                y,
                progress: globalProg,
                pathD: dom.activeLink.getAttribute("d") ?? "",
              };
            }
            return null;
          },
        }),
        [
          applySlotColors,
          clearAllInternal,
          releaseSlotByIndex,
          safeReanchorMatchingSlots,
          safeSpawnSlot,
        ]
      );

      return (
        <svg
          ref={svgRef}
          className={className}
          viewBox={`0 0 ${map.imageWidthPx} ${map.imageHeightPx}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          data-testid="viz-gsap-packet-flow-layer"
          data-flow-style={flowStyle}
        >
          <g data-testid="viz-gsap-packet-pool">
            {POOL_INDICES.map((slotIdx) => (
              <g
                key={slotIdx}
                ref={(el) => {
                  poolDomRefs.current[slotIdx].group = el;
                }}
                data-packet-slot={slotIdx}
                data-active="false"
                visibility="hidden"
                style={{ opacity: 0 }}
              >
                <path
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].activeLink = el;
                  }}
                  fill="none"
                  strokeLinecap="round"
                  style={{ opacity: 0 }}
                />
                <path
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].trail = el;
                  }}
                  fill="none"
                  strokeLinecap="round"
                  style={{ opacity: 0 }}
                />
                <circle
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].srcOuter = el;
                  }}
                  fill="none"
                  style={{ opacity: 0 }}
                />
                <circle
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].srcInner = el;
                  }}
                  fill="none"
                  style={{ opacity: 0 }}
                />
                <path
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].srcArc = el;
                  }}
                  fill="none"
                  strokeLinecap="round"
                  style={{ opacity: 0 }}
                />
                <circle
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].destOuter = el;
                  }}
                  fill="none"
                  style={{ opacity: 0 }}
                />
                <rect
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].destRect = el;
                  }}
                  fill="none"
                  style={{ opacity: 0 }}
                />
                <polygon
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].destHex = el;
                  }}
                  fill="none"
                  style={{ opacity: 0 }}
                />
                <g
                  ref={(el) => {
                    poolDomRefs.current[slotIdx].particle = el;
                  }}
                  style={{ opacity: 0 }}
                >
                  <circle
                    ref={(el) => {
                      poolDomRefs.current[slotIdx].particleHalo = el;
                    }}
                    cx={0}
                    cy={0}
                    r={0}
                  />
                  <path
                    ref={(el) => {
                      poolDomRefs.current[slotIdx].particleHead = el;
                    }}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle
                    ref={(el) => {
                      poolDomRefs.current[slotIdx].particleCore = el;
                    }}
                    cx={0}
                    cy={0}
                    r={0}
                  />
                </g>
              </g>
            ))}
          </g>
        </svg>
      );
    }
  )
);
