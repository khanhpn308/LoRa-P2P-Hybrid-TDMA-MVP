/* global process, console, setTimeout */
/**
 * Phase 5 Comprehensive Headless Chrome CDP Performance Benchmark Matrix (AG-10).
 *
 * Benchmarks Concept A ("Minimal Signal Flow"), Concept B ("Curved Data Stream"),
 * and Concept C ("RF Radar Network") across all 5 node densities (1, 10, 25, 50, 100)
 * under:
 *   - Idle (0 tweens, 0 rAF ticker work)
 *   - Normal Event Flow (Single Packet)
 *   - Concurrent Events (6 simultaneous packets)
 *   - Packet Burst (30 packets -> capped at 24 active timelines) @ 10, 25, 50, 100 nodes
 *   - Continuous Auto Demo (220ms high-rate stream) @ 25, 50, 100 nodes
 *   - Interactive Stress @ 50 & 100 nodes: Drag / Zoom (100% -> 195%) / Pan while transmitting
 *
 * Connects to temporary production server on PORT=3107 (never touches PORT=3108).
 * Writes structured JSON evidence to `phase5_perf_results.json`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CdpDriver } from "../../../../clients/web-dashboard/e2e/cdp_driver.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BASE_URL = process.env.PREVIEW_BASE_URL || "http://127.0.0.1:3107";
const PREVIEW_URL = `${BASE_URL}/dev/network-visualization-preview`;
const OUT_JSON = path.join(__dirname, "phase5_perf_results.json");

const CONCEPTS = [
  { id: "concept-a", name: "Minimal Signal Flow", tab: '[data-testid="preview-select-concept-a"]', stage: '[data-testid="viz-stage-concept-a"]' },
  { id: "concept-b", name: "Curved Data Stream", tab: '[data-testid="preview-select-concept-b"]', stage: '[data-testid="viz-stage-concept-b"]' },
  { id: "concept-c", name: "RF Radar Network", tab: '[data-testid="preview-select-concept-c"]', stage: '[data-testid="viz-stage-concept-c"]' },
];

const DENSITIES = [1, 10, 25, 50, 100];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeFrameTimes(deltasMs) {
  if (!deltasMs || deltasMs.length === 0) {
    return { frameCount: 0, fps: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, droppedFramesOver24Ms: 0 };
  }
  const sorted = [...deltasMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const meanMs = sum / sorted.length;
  const p50Ms = sorted[Math.floor(sorted.length * 0.5)];
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const maxMs = sorted[sorted.length - 1];
  const fps = meanMs > 0 ? 1000 / meanMs : 0;
  const droppedFramesOver24Ms = sorted.filter((d) => d > 24).length;
  return {
    frameCount: sorted.length,
    fps: Number(fps.toFixed(2)),
    meanMs: Number(meanMs.toFixed(2)),
    p50Ms: Number(p50Ms.toFixed(2)),
    p95Ms: Number(p95Ms.toFixed(2)),
    maxMs: Number(maxMs.toFixed(2)),
    droppedFramesOver24Ms,
  };
}

async function setSelectValue(cdp, selector, value) {
  await cdp.evalJS(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Missing select: " + ${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
}

async function readHudMetrics(cdp) {
  return cdp.evalJS(`(() => {
    const num = (sel) => {
      const txt = document.querySelector(sel)?.textContent || "0";
      return parseInt(txt, 10) || 0;
    };
    const slotsTxt = document.querySelector('[data-testid="hud-active-slots"]')?.textContent || "0/24";
    const activeSlots = parseInt(slotsTxt.split("/")[0], 10) || 0;
    const heapBytes = typeof performance.memory !== "undefined" ? performance.memory.usedJSHeapSize : null;
    return {
      acceptedPackets: num('[data-testid="hud-accepted-packets"]'),
      activeSlots,
      duplicateDrops: num('[data-testid="hud-duplicate-drops"]'),
      evictedSlots: num('[data-testid="hud-evicted-slots"]'),
      activeTweens: num('[data-testid="hud-active-tweens"]'),
      stageRenders: num('[data-testid="hud-stage-renders"]'),
      jsHeapMB: heapBytes !== null ? Number((heapBytes / (1024 * 1024)).toFixed(2)) : null,
    };
  })()`);
}

async function readDomCounts(cdp, stageSelector) {
  return cdp.evalJS(`(() => {
    const stage = document.querySelector(${JSON.stringify(stageSelector)});
    const totalPageDomNodes = document.querySelectorAll("*").length;
    if (!stage) {
      return { totalPageDomNodes, stageDomNodes: 0, stageSvgElements: 0, stageSvgPrimitives: 0, poolActiveSlots: 0 };
    }
    const stageDomNodes = stage.querySelectorAll("*").length;
    const stageSvgElements = stage.querySelectorAll("svg").length;
    const stageSvgPrimitives = stage.querySelectorAll("svg path, svg circle, svg line, svg rect, svg polygon, svg text").length;
    const poolActiveSlots = stage.querySelectorAll('[data-packet-slot][data-active="true"]').length;
    return {
      totalPageDomNodes,
      stageDomNodes,
      stageSvgElements,
      stageSvgPrimitives,
      poolActiveSlots,
    };
  })()`);
}

/**
 * Starts in-browser rAF frame-delta + PerformanceObserver('longtask') sampling for `durationMs`,
 * while running an optional async `actionFn()` concurrently during the window.
 */
async function sampleWindow(cdp, durationMs, actionFn = null) {
  const before = await readHudMetrics(cdp);
  let midSnapshot = null;

  const samplingPromise = cdp.evalJS(`new Promise((resolve) => {
    const deltas = [];
    const longTasks = [];
    let obs = null;
    try {
      if (typeof PerformanceObserver !== "undefined") {
        obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTasks.push(Number(entry.duration.toFixed(2)));
          }
        });
        obs.observe({ entryTypes: ["longtask"] });
      }
    } catch {
      // longtask observer unsupported
    }

    let last = performance.now();
    const start = last;
    let peakSlots = 0;
    let peakTweens = 0;

    function tick(now) {
      const dt = now - last;
      if (dt > 0 && dt < 1500) deltas.push(dt);
      last = now;

      const activePool = document.querySelectorAll('[data-packet-slot][data-active="true"]').length;
      if (activePool > peakSlots) peakSlots = activePool;
      const twTxt = document.querySelector('[data-testid="hud-active-tweens"]')?.textContent || "0";
      const tw = parseInt(twTxt, 10) || 0;
      if (tw > peakTweens) peakTweens = tw;

      if (now - start < ${durationMs}) {
        requestAnimationFrame(tick);
      } else {
        if (obs) {
          try { obs.disconnect(); } catch {}
        }
        resolve({ deltas, longTasks, peakSlots, peakTweens });
      }
    }
    requestAnimationFrame(tick);
  })`);

  if (actionFn) {
    midSnapshot = await actionFn();
  }

  const raw = await samplingPromise;
  const after = await readHudMetrics(cdp);

  const longTaskCount = raw.longTasks.length;
  const maxLongTaskMs = longTaskCount > 0 ? Math.max(...raw.longTasks) : 0;
  const totalLongTaskMs = Number(raw.longTasks.reduce((a, b) => a + b, 0).toFixed(2));

  return {
    windowMs: durationMs,
    ...summarizeFrameTimes(raw.deltas),
    longTaskCount,
    maxLongTaskMs,
    totalLongTaskMs,
    peakActiveSlots: raw.peakSlots,
    peakActiveTweens: raw.peakTweens,
    acceptedDelta: after.acceptedPackets - before.acceptedPackets,
    evictedDelta: after.evictedSlots - before.evictedSlots,
    stageRenderBefore: before.stageRenders,
    stageRenderAtMid: midSnapshot?.stageRenders ?? null,
    stageRenderAfter: after.stageRenders,
    stageRenderDeltaTotal: after.stageRenders - before.stageRenders,
    stageRenderDeltaDuringFlight:
      midSnapshot !== null ? after.stageRenders - midSnapshot.stageRenders : null,
    jsHeapBeforeMB: before.jsHeapMB,
    jsHeapAfterMB: after.jsHeapMB,
    jsHeapDeltaMB:
      before.jsHeapMB !== null && after.jsHeapMB !== null
        ? Number((after.jsHeapMB - before.jsHeapMB).toFixed(2))
        : null,
  };
}

async function resetAndSettle(cdp, settleMs = 220) {
  await cdp.click('[data-testid="preview-reset"]');
  await sleep(settleMs);
}

async function main() {
  const cpus = os.cpus();
  const cdp = new CdpDriver({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const browserVersion = await cdp.launch();

  const results = {
    generatedAt: new Date().toISOString(),
    previewUrl: PREVIEW_URL,
    environment: {
      browserVersion,
      viewport: "1440x900@1x",
      nodeVersion: process.version,
      osPlatform: os.platform(),
      osRelease: os.release(),
      osArch: os.arch(),
      cpuModel: cpus[0]?.model ?? "unknown",
      cpuLogicalCores: cpus.length,
      totalMemoryGB: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
      serverMode: "Next.js 16.4.5 production (`next start -p 3107`)",
      unmeasuredMetrics: {
        processCpuPct:
          "NOT MEASURED — headless Chrome JS / CDP runtime does not expose isolated OS per-process CPU% directly; main-thread FPS, frame times (mean/p50/p95/max), dropped frames (>24ms), and PerformanceObserver('longtask') durations are measured instead.",
      },
    },
    matrix: {},
    interactiveStress: {},
    errors: {
      pageErrors: [],
      consoleErrors: [],
    },
  };

  try {
    await cdp.goto(PREVIEW_URL, 30000);
    await cdp.waitForSelector('[data-testid="viz-preview-workbench"]');
    await cdp.waitForSelector('[data-testid="viz-stage-concept-a"]');
    await sleep(300);

    for (const concept of CONCEPTS) {
      results.matrix[concept.id] = {};
      results.interactiveStress[concept.id] = {};

      await cdp.click(concept.tab);
      await cdp.waitForSelector(concept.stage);
      await sleep(200);

      for (const density of DENSITIES) {
        console.log(`[perf] Benchmarking ${concept.id} @ ${density} nodes...`);
        await setSelectValue(cdp, '[data-testid="preview-select-density"]', density);
        await resetAndSettle(cdp, 260);

        const domSnapshot = await readDomCounts(cdp, concept.stage);

        // 1. Idle (600ms)
        const idle = await sampleWindow(cdp, 600);
        const idlePostHud = await readHudMetrics(cdp);

        // 2. Normal event flow (Single packet, 1200ms)
        const single = await sampleWindow(cdp, 1200, async () => {
          await sleep(50);
          await cdp.click('[data-testid="preview-trigger-single"]');
          await sleep(160);
          return readHudMetrics(cdp);
        });
        await resetAndSettle(cdp, 180);

        // 3. Concurrent events (6 simultaneous packets, 1500ms)
        const concurrent6 = await sampleWindow(cdp, 1500, async () => {
          await sleep(50);
          await cdp.click('[data-testid="preview-trigger-multi"]');
          await sleep(160);
          return readHudMetrics(cdp);
        });
        await resetAndSettle(cdp, 180);

        // 4. Packet burst (30 packets -> 24 active concurrent timelines, 2200ms) @ 10, 25, 50, 100 nodes
        let burst30 = null;
        if (density >= 10) {
          burst30 = await sampleWindow(cdp, 2200, async () => {
            await sleep(50);
            await cdp.click('[data-testid="preview-trigger-burst"]');
            await sleep(180);
            return readHudMetrics(cdp);
          });
          await resetAndSettle(cdp, 220);
        }

        // 5. Continuous Auto Demo (220ms high-rate stream, 2000ms) @ 25, 50, 100 nodes
        let autoDemo220ms = null;
        if (density >= 25) {
          await setSelectValue(cdp, '[data-testid="preview-select-frequency"]', 220);
          await sleep(60);
          autoDemo220ms = await sampleWindow(cdp, 2000, async () => {
            await sleep(50);
            await cdp.click('[data-testid="preview-toggle-autodemo"]');
            await sleep(250);
            return readHudMetrics(cdp);
          });
          await cdp.click('[data-testid="preview-toggle-autodemo"]'); // stop auto demo
          await resetAndSettle(cdp, 240);
        }

        results.matrix[concept.id][String(density)] = {
          density,
          domSnapshot,
          idle: {
            ...idle,
            idleActiveSlots: idlePostHud.activeSlots,
            idleActiveTweens: idlePostHud.activeTweens,
          },
          normalSingle: single,
          concurrent6,
          burst30,
          autoDemo220ms,
        };

        // 6. Interactive Stress @ 50 & 100 nodes: Drag, Zoom, Pan while transmitting
        if (density === 50 || density === 100) {
          console.log(`[perf] Interactive stress ${concept.id} @ ${density} nodes...`);

          // 6a. Drag node while transmitting burst
          await resetAndSettle(cdp, 180);
          const dragNodeSelector = await cdp.evalJS(`(() => {
            const btn = document.querySelector('${concept.stage} [data-testid^="viz-node-"]');
            return btn ? '[data-testid="' + btn.getAttribute("data-testid") + '"]' : null;
          })()`);
          let dragWhileTransmitting = null;
          if (dragNodeSelector) {
            const box = await cdp.getBoundingBox(dragNodeSelector);
            dragWhileTransmitting = await sampleWindow(cdp, 1400, async () => {
              await sleep(40);
              await cdp.click('[data-testid="preview-trigger-burst"]');
              await sleep(140);
              const mid = await readHudMetrics(cdp);
              await cdp.dragFromTo(box.cx, box.cy, box.cx + 120, box.cy + 70, 12);
              return mid;
            });
          }
          await resetAndSettle(cdp, 180);

          // 6b. Zoom (100% -> 195%) while transmitting burst
          let zoomPctAfter = null;
          const zoomWhileTransmitting = await sampleWindow(cdp, 1400, async () => {
            await sleep(40);
            await cdp.click('[data-testid="preview-trigger-burst"]');
            await sleep(120);
            const mid = await readHudMetrics(cdp);
            await cdp.click('[data-testid="viewport-zoom-in"]');
            await sleep(120);
            await cdp.click('[data-testid="viewport-zoom-in"]');
            await sleep(120);
            await cdp.click('[data-testid="viewport-zoom-in"]');
            await sleep(100);
            zoomPctAfter = await cdp.evalJS(
              `document.querySelector('[data-testid="viewport-zoom-pct"]')?.textContent || ""`
            );
            return mid;
          });
          await cdp.click('[data-testid="viewport-fit"]');
          await resetAndSettle(cdp, 180);

          // 6c. Pan while transmitting burst
          const vpBox = await cdp.getBoundingBox('[data-testid="spatial-viewport"]');
          const panWhileTransmitting = await sampleWindow(cdp, 1400, async () => {
            await sleep(40);
            await cdp.click('[data-testid="preview-trigger-burst"]');
            await sleep(120);
            const mid = await readHudMetrics(cdp);
            // Drag from near-corner empty space of SpatialViewport
            const startX = vpBox.x + vpBox.width - 60;
            const startY = vpBox.y + 60;
            await cdp.dragFromTo(startX, startY, startX - 140, startY + 80, 12);
            return mid;
          });
          await cdp.click('[data-testid="viewport-fit"]');
          await resetAndSettle(cdp, 200);

          results.interactiveStress[concept.id][String(density)] = {
            dragWhileTransmitting,
            zoomWhileTransmitting: {
              ...zoomWhileTransmitting,
              zoomPctAfter,
            },
            panWhileTransmitting,
          };
        }
      }
    }

    results.errors.pageErrors = [...cdp.pageErrors];
    results.errors.consoleErrors = [...cdp.consoleErrors];
  } finally {
    await cdp.close();
  }

  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2), "utf8");
  console.log(`[perf] Wrote ${OUT_JSON}`);
  console.log(
    `[perf] Page errors: ${results.errors.pageErrors.length}, Console errors: ${results.errors.consoleErrors.length}`
  );
}

main().catch((err) => {
  console.error("[perf] Benchmark failed:", err);
  process.exit(1);
});
