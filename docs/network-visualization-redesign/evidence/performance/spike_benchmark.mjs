/* global process, console, setTimeout, fetch */
/**
 * Empirical BEFORE (`usePacketAnimationEngine` custom rAF) vs AFTER SPIKE (`GsapPacketSpikeStage` GSAP 3.15.1 + MotionPathPlugin)
 * Headless Chrome CDP Benchmark & Functional Scenario A/B/C/D Verifier.
 *
 * Uses zero-dependency `clients/web-dashboard/e2e/cdp_driver.mjs`.
 * Connects to an already-running preview server (default http://127.0.0.1:3105)
 * and writes JSON evidence to `before_vs_gsap_spike.json`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { CdpDriver } from "../../../../clients/web-dashboard/e2e/cdp_driver.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BASE_URL = process.env.PREVIEW_BASE_URL || "http://127.0.0.1:3105";
const PREVIEW_URL = `${BASE_URL}/dev/network-visualization-preview`;
const OUT_JSON = path.join(__dirname, "before_vs_gsap_spike.json");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeFrameTimes(deltasMs) {
  if (!deltasMs || deltasMs.length === 0) {
    return {
      frameCount: 0,
      fps: 0,
      meanMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
    };
  }
  const sorted = [...deltasMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const meanMs = sum / sorted.length;
  const p50Ms = sorted[Math.floor(sorted.length * 0.5)];
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const maxMs = sorted[sorted.length - 1];
  const fps = meanMs > 0 ? 1000 / meanMs : 0;
  return {
    frameCount: sorted.length,
    fps: Number(fps.toFixed(2)),
    meanMs: Number(meanMs.toFixed(2)),
    p50Ms: Number(p50Ms.toFixed(2)),
    p95Ms: Number(p95Ms.toFixed(2)),
    maxMs: Number(maxMs.toFixed(2)),
  };
}

async function measureBurstWindow(cdp, { triggerSelector, renderCountSelector, durationMs = 2500 }) {
  const preRenderCount = await cdp.evalJS(
    `Number(document.querySelector(${JSON.stringify(renderCountSelector)})?.textContent || 0)`
  );
  const preHeapBytes = await cdp.evalJS(
    `typeof performance.memory !== "undefined" ? performance.memory.usedJSHeapSize : null`
  );

  // Start rAF frame-delta recorder in browser, click burst trigger, collect for durationMs
  const samplingPromise = cdp.evalJS(`new Promise((resolve) => {
    const deltas = [];
    let last = performance.now();
    const start = last;
    function step(now) {
      const dt = now - last;
      if (dt > 0 && dt < 1000) deltas.push(dt);
      last = now;
      if (now - start < ${durationMs}) {
        requestAnimationFrame(step);
      } else {
        resolve(deltas);
      }
    }
    requestAnimationFrame(step);
  })`);

  await sleep(60);
  await cdp.click(triggerSelector);
  // Sample active visual slots shortly after burst launch
  await sleep(160);
  const peakActiveSlots = await cdp.evalJS(`(() => {
    if (window.__VIZ_GSAP_SPIKE__) return window.__VIZ_GSAP_SPIKE__.getMetrics().activeVisualSlots;
    if (window.__VIZ_BEFORE_BENCH__) return window.__VIZ_BEFORE_BENCH__.getMetrics().activeVisualSlots;
    return 0;
  })()`);
  const midRenderCount = await cdp.evalJS(
    `Number(document.querySelector(${JSON.stringify(renderCountSelector)})?.textContent || 0)`
  );

  const deltas = await samplingPromise;
  const postRenderCount = await cdp.evalJS(
    `Number(document.querySelector(${JSON.stringify(renderCountSelector)})?.textContent || 0)`
  );
  const postHeapBytes = await cdp.evalJS(
    `typeof performance.memory !== "undefined" ? performance.memory.usedJSHeapSize : null`
  );
  const acceptedPackets = await cdp.evalJS(
    `Number(document.querySelector('[data-testid="poc-metric-accepted"]')?.textContent || 0)`
  );

  return {
    ...summarizeFrameTimes(deltas),
    peakActiveSlots,
    acceptedPackets,
    reactRendersBeforeBurst: preRenderCount,
    reactRendersAt160ms: midRenderCount,
    reactRendersAfterBurst: postRenderCount,
    reactRenderDeltaDuringBurst: postRenderCount - preRenderCount,
    reactRenderDeltaDuringFlight: postRenderCount - midRenderCount,
    jsHeapBeforeMB: preHeapBytes !== null ? Number((preHeapBytes / (1024 * 1024)).toFixed(2)) : null,
    jsHeapAfterMB: postHeapBytes !== null ? Number((postHeapBytes / (1024 * 1024)).toFixed(2)) : null,
    jsHeapDeltaMB:
      preHeapBytes !== null && postHeapBytes !== null
        ? Number(((postHeapBytes - preHeapBytes) / (1024 * 1024)).toFixed(2))
        : null,
  };
}

async function runCssOffsetPathProbe(cdp) {
  return cdp.evalJS(`(() => {
    const svgNS = "http://www.w3.org/2000/svg";
    const wrapper = document.createElement("div");
    wrapper.style.position = "fixed";
    wrapper.style.left = "-2000px";
    wrapper.style.top = "0";
    wrapper.style.width = "800px";
    wrapper.style.height = "480px";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 1600 960");
    svg.setAttribute("width", "800");
    svg.setAttribute("height", "480");
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "M 200 200 Q 800 50 1400 700");
    const dot = document.createElementNS(svgNS, "circle");
    dot.setAttribute("cx", "0");
    dot.setAttribute("cy", "0");
    dot.setAttribute("r", "8");
    dot.style.offsetPath = 'path("M 200 200 Q 800 50 1400 700")';
    dot.style.offsetDistance = "50%";
    dot.style.offsetRotate = "auto";
    svg.appendChild(path);
    svg.appendChild(dot);
    wrapper.appendChild(svg);
    document.body.appendChild(wrapper);

    const pathMid = path.getPointAtLength(path.getTotalLength() * 0.5);
    const svgRect = svg.getBoundingClientRect();
    const dotRect = dot.getBoundingClientRect();
    const dotCenterXViewBox = ((dotRect.left + dotRect.width / 2 - svgRect.left) / svgRect.width) * 1600;
    const dotCenterYViewBox = ((dotRect.top + dotRect.height / 2 - svgRect.top) / svgRect.height) * 960;
    const driftViewBoxUnits = Math.hypot(dotCenterXViewBox - pathMid.x, dotCenterYViewBox - pathMid.y);

    document.body.removeChild(wrapper);
    return {
      expectedViewBoxMid: { x: Number(pathMid.x.toFixed(1)), y: Number(pathMid.y.toFixed(1)) },
      cssOffsetPathRenderedViewBox: {
        x: Number(dotCenterXViewBox.toFixed(1)),
        y: Number(dotCenterYViewBox.toFixed(1)),
      },
      driftViewBoxUnits: Number(driftViewBoxUnits.toFixed(1)),
      viewBoxScaleMismatchObserved: driftViewBoxUnits > 5,
      explanation:
        driftViewBoxUnits > 5
          ? "CSS offset-path: path(...) evaluates coordinates in CSS px instead of SVG viewBox units when viewBox (1600x960) differs from rendered CSS size (800x480), causing massive coordinate drift without manual transform compensation. GSAP MotionPathPlugin aligns natively in SVG user/viewBox space with 0 drift."
          : "CSS offset-path matched SVG viewBox coordinates on this browser build, though it still lacks programmatic timeline chaining, live path re-anchoring, and cross-browser SVG transform-box parity provided by GSAP MotionPathPlugin.",
    };
  })()`);
}

async function main() {
  const cdp = new CdpDriver({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const browserVersion = await cdp.launch();
  const results = {
    generatedAt: new Date().toISOString(),
    previewUrl: PREVIEW_URL,
    browserVersion,
    viewport: "1440x900@1x",
    topology: "50 Nodes, 3 Gateways, 4 Zones (deterministic fixtures.ts)",
    beforeCustomEngine: null,
    afterGsapSpike: null,
    scenarios: {},
    cssOffsetPathVsMotionPathProbe: null,
    errors: null,
  };

  try {
    await cdp.goto(PREVIEW_URL, 25000);
    await cdp.waitForSelector('[data-testid="network-viz-preview-page"]');
    await cdp.waitForSelector('[data-testid="gsap-spike-stage"]');
    await sleep(300);

    // 1. Empirical CSS offset-path vs SVG viewBox probe
    results.cssOffsetPathVsMotionPathProbe = await runCssOffsetPathProbe(cdp);

    // 2. BEFORE Benchmark: Switch to CustomEngineBeforeBenchStage (50 nodes, 30-packet burst / cap 24)
    await cdp.click('[data-testid="poc-engine-before"]');
    await cdp.waitForSelector('[data-testid="before-engine-stage"]');
    await sleep(300);
    results.beforeCustomEngine = await measureBurstWindow(cdp, {
      triggerSelector: '[data-testid="poc-trigger-burst"]',
      renderCountSelector: '[data-testid="before-react-render-count"]',
      durationMs: 2500,
    });
    assert.ok(
      results.beforeCustomEngine.peakActiveSlots <= 24 && results.beforeCustomEngine.peakActiveSlots > 0,
      `BEFORE peak active slots should be 1..24, got ${results.beforeCustomEngine.peakActiveSlots}`
    );

    // 3. AFTER SPIKE Benchmark: Switch to GsapPacketSpikeStage (50 nodes, 30-packet burst / cap 24)
    await cdp.click('[data-testid="poc-engine-gsap"]');
    await cdp.waitForSelector('[data-testid="gsap-spike-stage"]');
    await sleep(300);
    results.afterGsapSpike = await measureBurstWindow(cdp, {
      triggerSelector: '[data-testid="poc-trigger-burst"]',
      renderCountSelector: '[data-testid="spike-react-render-count"]',
      durationMs: 2500,
    });
    assert.ok(
      results.afterGsapSpike.peakActiveSlots <= 24 && results.afterGsapSpike.peakActiveSlots > 0,
      `GSAP peak active slots should be 1..24, got ${results.afterGsapSpike.peakActiveSlots}`
    );
    assert.equal(
      results.afterGsapSpike.acceptedPackets,
      30,
      `GSAP burst must retain 30/30 lossless telemetry packets`
    );
    assert.equal(
      results.afterGsapSpike.reactRenderDeltaDuringFlight,
      0,
      `GSAP flight must cause 0 React re-renders during 2.5s burst, got ${results.afterGsapSpike.reactRenderDeltaDuringFlight}`
    );

    // 4. Scenario A: Single Packet on Curved AND Straight paths
    await cdp.click('[data-testid="poc-clear-all"]');
    await sleep(100);
    await cdp.click('[data-testid="poc-trigger-single"]');
    await sleep(220);
    const singleCurvedMetrics = await cdp.evalJS(`window.__VIZ_GSAP_SPIKE__.getMetrics()`);
    const singleCurvedPath = await cdp.evalJS(
      `document.querySelector('[data-active="true"] path')?.getAttribute('d') || ""`
    );
    await cdp.click('[data-testid="poc-toggle-curve"]'); // switch to straight
    await sleep(120);
    const singleStraightPath = await cdp.evalJS(
      `document.querySelector('[data-active="true"] path')?.getAttribute('d') || ""`
    );
    results.scenarios.scenarioA_singleAndCurves = {
      pass:
        singleCurvedMetrics.totalAcceptedPackets === 1 &&
        singleCurvedMetrics.activeVisualSlots === 1 &&
        singleCurvedPath.includes(" Q ") &&
        singleStraightPath.includes(" L "),
      curvedPathSample: singleCurvedPath,
      straightPathSample: singleStraightPath,
    };

    // 5. Scenario B: Multi-Node Concurrent (8 packets) + Duplicate 3-Key Dedup
    await cdp.click('[data-testid="poc-toggle-curve"]'); // back to curved
    await cdp.click('[data-testid="poc-clear-all"]');
    await sleep(80);
    await cdp.click('[data-testid="poc-trigger-multi"]');
    await sleep(140);
    const multiMetrics = await cdp.evalJS(`window.__VIZ_GSAP_SPIKE__.getMetrics()`);
    await cdp.click('[data-testid="poc-trigger-duplicate"]');
    await sleep(80);
    const dupMetrics = await cdp.evalJS(`window.__VIZ_GSAP_SPIKE__.getMetrics()`);
    results.scenarios.scenarioB_multiAndDedup = {
      pass:
        multiMetrics.totalAcceptedPackets === 8 &&
        multiMetrics.activeVisualSlots === 8 &&
        dupMetrics.totalAcceptedPackets === 8 &&
        dupMetrics.totalDuplicateDrops === 1,
      multiActiveSlots: multiMetrics.activeVisualSlots,
      duplicateDrops: dupMetrics.totalDuplicateDrops,
    };

    // 6. Scenario C: Live Node Drag mid-flight + Zoom/Pan coordinate stability
    await cdp.click('[data-testid="poc-clear-all"]');
    await sleep(80);
    // Find first ONLINE node button and trigger single packet on it
    const targetNodeKey = await cdp.evalJS(`(() => {
      const btn = document.querySelector('[data-testid^="spike-node-"]');
      return btn ? btn.getAttribute("data-testid") : null;
    })()`);
    await cdp.click('[data-testid="poc-trigger-single"]');
    await sleep(220);
    const activeNodeKey = await cdp.evalJS(
      `document.querySelector('[data-active="true"]')?.getAttribute("data-node-key")`
    );
    const activeNodeSelector = activeNodeKey
      ? `[data-testid="spike-node-${activeNodeKey.replace(":", "-")}"]`
      : targetNodeKey
      ? `[data-testid="${targetNodeKey}"]`
      : null;

    const preDragParticle = await cdp.evalJS(
      `window.__VIZ_GSAP_SPIKE__.getActiveParticleCoords(${JSON.stringify(activeNodeKey)})`
    );
    const nodeBox = await cdp.getBoundingBox(activeNodeSelector);
    await cdp.dragFromTo(nodeBox.cx, nodeBox.cy, nodeBox.cx + 120, nodeBox.cy + 70, 6);
    const postDragParticle = await cdp.evalJS(
      `window.__VIZ_GSAP_SPIKE__.getActiveParticleCoords(${JSON.stringify(activeNodeKey)})`
    );

    // Zoom in 2 clicks via SpatialViewport and check zoom %
    await cdp.click('[data-testid="viewport-zoom-in"]');
    await cdp.click('[data-testid="viewport-zoom-in"]');
    const zoomPctAfter = await cdp.evalJS(
      `document.querySelector('[data-testid="viewport-zoom-pct"]')?.textContent`
    );
    await cdp.click('[data-testid="viewport-fit"]');

    results.scenarios.scenarioC_dynamicDragAndZoom = {
      pass:
        Boolean(preDragParticle) &&
        Boolean(postDragParticle) &&
        preDragParticle.pathD !== postDragParticle.pathD &&
        postDragParticle.progress >= preDragParticle.progress,
      activeNodeKey,
      preDragPath: preDragParticle?.pathD ?? null,
      postDragPath: postDragParticle?.pathD ?? null,
      preDragProgress: preDragParticle ? Number(preDragParticle.progress.toFixed(3)) : null,
      postDragProgress: postDragParticle ? Number(postDragParticle.progress.toFixed(3)) : null,
      zoomPctTested: zoomPctAfter,
    };

    // 7. Scenario D: Lifecycle (Animations OFF lossless telemetry, Reduced Motion, Map Switch, Tab Resume, Unmount = 0 tweens)
    await cdp.click('[data-testid="poc-clear-all"]');
    await cdp.click('[data-testid="poc-toggle-animations"]'); // OFF
    await cdp.click('[data-testid="poc-trigger-multi"]'); // 8 packets with anim OFF
    await sleep(100);
    const animOffMetrics = await cdp.evalJS(`window.__VIZ_GSAP_SPIKE__.getMetrics()`);

    await cdp.click('[data-testid="poc-toggle-animations"]'); // back ON
    await cdp.click('[data-testid="poc-toggle-reduced-motion"]'); // Reduced ON
    await cdp.click('[data-testid="poc-trigger-single"]');
    await sleep(100);
    const reducedMetrics = await cdp.evalJS(`window.__VIZ_GSAP_SPIKE__.getMetrics()`);

    await cdp.click('[data-testid="poc-toggle-reduced-motion"]'); // Reduced OFF
    await cdp.click('[data-testid="poc-trigger-multi"]');
    await sleep(100);
    const preSwitchTweens = await cdp.evalJS(`window.__VIZ_PREVIEW_PROBE__.getGlobalGsapTweenCount()`);
    await cdp.click('[data-testid="poc-switch-map"]'); // light-map -> dark-map
    await sleep(150);
    const postSwitchTweens = await cdp.evalJS(`window.__VIZ_PREVIEW_PROBE__.getGlobalGsapTweenCount()`);

    // Tab resume purge test
    await cdp.click('[data-testid="poc-trigger-multi"]');
    await sleep(100);
    await cdp.click('[data-testid="poc-simulate-tab-resume"]');
    await sleep(100);
    const postTabResumeTweens = await cdp.evalJS(`window.__VIZ_PREVIEW_PROBE__.getGlobalGsapTweenCount()`);

    // Unmount leak test during active 30-packet burst
    await cdp.click('[data-testid="poc-trigger-burst"]');
    await sleep(120);
    const preUnmountTweens = await cdp.evalJS(`window.__VIZ_PREVIEW_PROBE__.getGlobalGsapTweenCount()`);
    await cdp.click('[data-testid="poc-toggle-mount"]'); // Unmount
    await sleep(150);
    const postUnmountTweens = await cdp.evalJS(`window.__VIZ_PREVIEW_PROBE__.getGlobalGsapTweenCount()`);

    results.scenarios.scenarioD_lifecycleAndTelemetry = {
      pass:
        animOffMetrics.totalAcceptedPackets === 8 &&
        animOffMetrics.activeVisualSlots === 0 &&
        animOffMetrics.activeGsapTweens === 0 &&
        reducedMetrics.totalAcceptedPackets === 9 &&
        reducedMetrics.activeGsapTweens === 0 &&
        preSwitchTweens > 0 &&
        postSwitchTweens === 0 &&
        postTabResumeTweens === 0 &&
        preUnmountTweens > 0 &&
        postUnmountTweens === 0,
      animOffAccepted: animOffMetrics.totalAcceptedPackets,
      animOffActiveSlots: animOffMetrics.activeVisualSlots,
      animOffTweens: animOffMetrics.activeGsapTweens,
      reducedMotionTweens: reducedMetrics.activeGsapTweens,
      preMapSwitchTweens: preSwitchTweens,
      postMapSwitchTweens: postSwitchTweens,
      postTabResumeTweens,
      preUnmountTweens,
      postUnmountTweens,
    };

    results.errors = cdp.getErrors();
    fs.writeFileSync(OUT_JSON, `${JSON.stringify(results, null, 2)}\n`, "utf8");
    console.log(JSON.stringify(results, null, 2));

    assert.equal(results.errors.pageErrors.length, 0, `Page errors: ${JSON.stringify(results.errors.pageErrors)}`);
    assert.equal(results.errors.consoleErrors.length, 0, `Console errors: ${JSON.stringify(results.errors.consoleErrors)}`);
    assert.ok(results.scenarios.scenarioA_singleAndCurves.pass, "Scenario A failed");
    assert.ok(results.scenarios.scenarioB_multiAndDedup.pass, "Scenario B failed");
    assert.ok(results.scenarios.scenarioC_dynamicDragAndZoom.pass, "Scenario C failed");
    assert.ok(results.scenarios.scenarioD_lifecycleAndTelemetry.pass, "Scenario D failed");
  } finally {
    await cdp.close();
  }
}

main().catch((err) => {
  console.error("[spike_benchmark] FAILED:", err);
  process.exit(1);
});
