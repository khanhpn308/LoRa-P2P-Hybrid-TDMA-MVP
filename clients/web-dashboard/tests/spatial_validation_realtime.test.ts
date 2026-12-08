import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { validateMapImageBytes } from "../src/lib/spatial/fileValidation.ts";
import {
  MAX_ACTIVE_ANIMATIONS,
  SpatialRealtimeQueue,
} from "../src/lib/spatial/realtimeQueue.ts";
import {
  assertNotDemoWrite,
  createDemoSimulationState,
  DemoModeReadOnlyError,
  stepDemoSimulation,
} from "../src/lib/spatial/demoSimulation.ts";
import {
  clearLayerConfig,
  createDefaultLayerConfig,
  loadLayerConfig,
  NETWORK_MAP_LAYERS_STORAGE_KEY,
  NETWORK_MAP_LAYERS_STORAGE_VERSION,
  parseLayerConfig,
  sanitizeLayerConfig,
  saveLayerConfig,
  serializeLayerConfig,
  setAllLayersVisible,
  setLayerOpacity,
  SPATIAL_LAYER_META,
  toggleLayerVisibility,
  type LayerStorageLike,
} from "../src/lib/spatial/layerState.ts";
import { fetchAuthenticatedBlobUrl, ApiClientError } from "../src/lib/api/client.ts";
import {
  createMap,
  deleteGatewayPlacement,
  deleteMap,
  isSpatialConflictError,
  listMaps,
  upsertGatewayPlacement,
  upsertNodePlacement,
} from "../src/lib/api/spatial.ts";
import type { RealtimeEnvelope } from "../src/types/api.ts";

function makeMinimalPngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(29));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR length = 13
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  // 'IHDR'
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  // width BE
  bytes[16] = (width >>> 24) & 0xff;
  bytes[17] = (width >>> 16) & 0xff;
  bytes[18] = (width >>> 8) & 0xff;
  bytes[19] = width & 0xff;
  // height BE
  bytes[20] = (height >>> 24) & 0xff;
  bytes[21] = (height >>> 16) & 0xff;
  bytes[22] = (height >>> 8) & 0xff;
  bytes[23] = height & 0xff;
  return bytes;
}

function makeAnimatedWebpVp8x(): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes[4] = 22; // riffSize
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  bytes[16] = 10; // chunkSize = 10
  bytes[20] = 0x02; // animation flag bit 1
  return bytes;
}

describe("Spatial Image Validation, Authenticated Blob, Realtime Queue & Demo Isolation", () => {
  test("validates static PNG header and rejects SVG XSS, format mismatch, animated WebP, and 20000x20000 bomb", () => {
    const validPng = makeMinimalPngHeader(2000, 1000);
    const ok = validateMapImageBytes(validPng, "factory.png", "image/png");
    assert.strictEqual(ok.valid, true);
    assert.strictEqual(ok.detectedMime, "image/png");
    assert.strictEqual(ok.widthPx, 2000);
    assert.strictEqual(ok.heightPx, 1000);

    // SVG disguised as .png
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const svgRes = validateMapImageBytes(svgBytes, "evil.png", "image/png");
    assert.strictEqual(svgRes.valid, false);
    assert.strictEqual(svgRes.errorCode, "SVG_FORBIDDEN");

    // Format mismatch: PNG bytes named .webp
    const mismatch = validateMapImageBytes(validPng, "spoof.webp", "image/webp");
    assert.strictEqual(mismatch.valid, false);
    assert.strictEqual(mismatch.errorCode, "IMAGE_FORMAT_MISMATCH");

    // Animated WebP rejected
    const animWebp = makeAnimatedWebpVp8x();
    const animRes = validateMapImageBytes(animWebp, "anim.webp", "image/webp");
    assert.strictEqual(animRes.valid, false);
    assert.strictEqual(animRes.errorCode, "ANIMATED_IMAGE_FORBIDDEN");

    // Decompression bomb (20000x20000 header) rejected with zero raster allocation
    const bombPng = makeMinimalPngHeader(20000, 20000);
    const bombRes = validateMapImageBytes(bombPng, "bomb.png", "image/png");
    assert.strictEqual(bombRes.valid, false);
    assert.strictEqual(bombRes.errorCode, "IMAGE_DIMENSIONS_EXCEEDED");
  });

  test("fetchAuthenticatedBlobUrl sends Authorization: Bearer header, rejects SVG, and revokes objectURL once", async () => {
    let capturedAuth: string | null = null;
    const revokedUrls: string[] = [];

    (globalThis as unknown as { window: unknown }).window = {
      location: { pathname: "/network-map", href: "/network-map" },
      dispatchEvent: () => true,
    };
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (k: string) => (k === "access_token" ? "spatial-jwt-token" : null),
      setItem: () => {},
      removeItem: () => {},
    };

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => "blob:http://localhost/map-image-1";
    URL.revokeObjectURL = (u: string) => {
      revokedUrls.push(u);
    };

    try {
      globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        capturedAuth = headers.get("Authorization");
        return new Response(makeMinimalPngHeader(100, 100), {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            ETag: '"abc123"',
          },
        });
      };

      const res = await fetchAuthenticatedBlobUrl("/api/v1/maps/1/image");
      assert.strictEqual(capturedAuth, "Bearer spatial-jwt-token");
      assert.strictEqual(res.objectUrl, "blob:http://localhost/map-image-1");
      assert.strictEqual(res.etag, '"abc123"');
      res.revoke();
      res.revoke(); // idempotent
      assert.deepStrictEqual(revokedUrls, ["blob:http://localhost/map-image-1"]);

      // Reject SVG Content-Type defense-in-depth
      globalThis.fetch = async () =>
        new Response("<svg/>", {
          status: 200,
          headers: { "Content-Type": "image/svg+xml" },
        });
      await assert.rejects(
        () => fetchAuthenticatedBlobUrl("/api/v1/maps/1/image"),
        (err: unknown) => err instanceof ApiClientError && err.code === "SVG_FORBIDDEN"
      );
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  test("SpatialRealtimeQueue 3-key dedup, MAX_ACTIVE_ANIMATIONS=24 cap, zero waves on ACK, and map-switch reset", () => {
    const queue = new SpatialRealtimeQueue();
    const baseMs = 10_000;

    const env1: RealtimeEnvelope = {
      schema_version: "1.0",
      event_id: "evt-1",
      type: "ALERT_TRIGGERED",
      emitted_at: "2026-01-01T00:00:00Z",
      payload: {
        gateway_id: "GW-01",
        node_id: 1,
        alert_id: "alt-1",
        event_ref: 501,
        event_code: 1,
        event_value: 820,
        severity: "P0_EMERGENCY",
        triggered_at: "2026-01-01T00:00:00Z",
      },
    };
    const r1 = queue.ingestEnvelope(env1, baseMs);
    assert.ok(r1.enqueuedWave !== null);
    assert.strictEqual(r1.shouldScheduleRfRefresh, true);

    // Duplicate by event_id
    assert.strictEqual(queue.ingestEnvelope(env1, baseMs + 10).duplicate, true);
    // Duplicate by alert_id with new event_id
    assert.strictEqual(
      queue.ingestEnvelope({ ...env1, event_id: "evt-2" }, baseMs + 20).duplicate,
      true
    );
    // Duplicate by ref:gw:node:event_ref with new event_id AND new alert_id (MQTT redelivery)
    assert.strictEqual(
      queue.ingestEnvelope(
        {
          ...env1,
          event_id: "evt-3",
          payload: { ...(env1.payload as Record<string, unknown>), alert_id: "alt-new-nano" },
        },
        baseMs + 30
      ).duplicate,
      true
    );

    // Non-alert event types (including UI ALERT_ACKNOWLEDGED or NODE_STATUS_CHANGED) emit 0 waves
    const nonAlert = queue.ingestEnvelope(
      {
        schema_version: "1.0",
        event_id: "evt-ack",
        type: "ALERT_ACKNOWLEDGED" as RealtimeEnvelope["type"],
        emitted_at: "2026-01-01T00:00:00Z",
        payload: { alert_id: "alt-1" },
      },
      baseMs + 40
    );
    assert.strictEqual(nonAlert.enqueuedWave, null);
    assert.strictEqual(nonAlert.shouldScheduleRfRefresh, false);

    // Burst of 40 distinct alerts caps active animations at MAX_ACTIVE_ANIMATIONS = 24
    for (let i = 1; i <= 40; i += 1) {
      queue.ingestEnvelope(
        {
          schema_version: "1.0",
          event_id: `burst-evt-${i}`,
          type: "ALERT_TRIGGERED",
          emitted_at: "2026-01-01T00:00:01Z",
          payload: {
            gateway_id: "GW-01",
            node_id: (i % 20) + 1,
            alert_id: `burst-alt-${i}`,
            event_ref: 1000 + i,
            event_code: 1,
            event_value: 700 + i,
            severity: "P1_HIGH",
            triggered_at: "2026-01-01T00:00:01Z",
          },
        },
        baseMs + 100 + i
      );
    }
    assert.strictEqual(queue.getActiveWaves(baseMs + 200).length, MAX_ACTIVE_ANIMATIONS);

    // Map switch reset clears active animations & RX flags immediately
    queue.reset();
    assert.strictEqual(queue.getActiveWaves(baseMs + 200).length, 0);
    assert.strictEqual(queue.isNodeRxActive("GW-01", 1, baseMs + 200), false);
  });

  test("DemoSimulation blocks all writes and layerState toggles non-destructively", () => {
    assert.throws(() => assertNotDemoWrite(true, "upsertNodePlacement"), DemoModeReadOnlyError);
    assert.doesNotThrow(() => assertNotDemoWrite(false, "upsertNodePlacement"));

    let sim = createDemoSimulationState("BURST_TRAFFIC", null, 50_000);
    assert.strictEqual(sim.active, true);
    assert.ok(sim.banner_message.includes("MÔ PHỎNG DEMO"));
    for (let i = 1; i <= 10; i += 1) {
      sim = stepDemoSimulation(sim, 50_000 + i * 200);
    }
    assert.ok(sim.active_waves.length > 0 && sim.active_waves.length <= MAX_ACTIVE_ANIMATIONS);

    const layers = createDefaultLayerConfig();
    const toggled = toggleLayerVisibility(layers, "L03");
    assert.strictEqual(toggled.L03.visible, false);
    assert.strictEqual(toggled.L03.opacity, layers.L03.opacity);
    const clamped = setLayerOpacity(toggled, "L01", 0.05);
    assert.strictEqual(clamped.L01.opacity, 0.2);
  });

  test("spatial REST client serializes Co-Map endpoints, FormData uploads, query flags, and 409 conflict checks", async () => {
    const calls: Array<{ url: string; method: string; body: BodyInit | null | undefined }> = [];
    (globalThis as unknown as { window: unknown }).window = {
      location: { pathname: "/network-map", href: "/network-map" },
      dispatchEvent: () => true,
    };
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => "jwt-token",
      setItem: () => {},
      removeItem: () => {},
    };

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method || "GET", body: init?.body });
      if (url.includes("/gateways/GW-01/placement") && init?.method === "PUT") {
        return new Response(
          JSON.stringify({
            code: "GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED",
            message: "confirm relocate required",
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ items: [], status: "OK" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    await listMaps({ status: "ACTIVE" });
    await createMap({
      name: "Map 1",
      file: new Blob([makeMinimalPngHeader(100, 100)], { type: "image/png" }),
      filename: "map1.png",
    });
    await upsertNodePlacement("GW-01", 7, { map_id: "1", x_norm: 0.2, y_norm: 0.3, expected_revision: 1 });
    await deleteMap("1", { forceUnassign: true, expectedRevision: 2 });
    await deleteGatewayPlacement("GW-01", { forceUnassignNodes: true });

    assert.ok(calls[0].url.endsWith("/api/v1/maps?status=ACTIVE"));
    assert.strictEqual(calls[1].method, "POST");
    assert.ok(calls[1].body instanceof FormData);
    assert.ok(calls[2].url.endsWith("/api/v1/spatial/nodes/GW-01/7/placement"));
    assert.ok(calls[3].url.includes("force_unassign=true") && calls[3].url.includes("expected_revision=2"));
    assert.ok(calls[4].url.includes("force_unassign_nodes=true"));

    await assert.rejects(
      () => upsertGatewayPlacement("GW-01", { map_id: "2", x_norm: 0.5, y_norm: 0.5 }),
      (err: unknown) => isSpatialConflictError(err, "GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED")
    );
  });

  test("layerState persistence round-trips visibility, opacity, and toggle-all cleanly", () => {
    const store = new Map<string, string>();
    const memoryStorage: LayerStorageLike = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };

    let state = createDefaultLayerConfig();
    state = toggleLayerVisibility(state, "L02");
    state = setLayerOpacity(state, "L01", 0.65);
    state = setLayerOpacity(state, "L03", 0.25);

    const raw = serializeLayerConfig(state);
    const parsedPayload = JSON.parse(raw) as { version: number; layers: Record<string, unknown> };
    assert.strictEqual(parsedPayload.version, NETWORK_MAP_LAYERS_STORAGE_VERSION);
    assert.deepStrictEqual(parseLayerConfig(raw), state);

    assert.strictEqual(saveLayerConfig(state, memoryStorage), true);
    assert.ok(store.has(NETWORK_MAP_LAYERS_STORAGE_KEY));
    assert.deepStrictEqual(loadLayerConfig(memoryStorage), state);

    const allHidden = setAllLayersVisible(state, false);
    assert.strictEqual(saveLayerConfig(allHidden, memoryStorage), true);
    const restoredAllHidden = loadLayerConfig(memoryStorage);
    assert.deepStrictEqual(restoredAllHidden, allHidden);
    assert.strictEqual(restoredAllHidden.L01.visible, false);
    assert.strictEqual(restoredAllHidden.L01.opacity, 0.65);
    assert.strictEqual(restoredAllHidden.L07.visible, false);

    assert.strictEqual(clearLayerConfig(memoryStorage), true);
    assert.strictEqual(store.has(NETWORK_MAP_LAYERS_STORAGE_KEY), false);
    assert.deepStrictEqual(loadLayerConfig(memoryStorage), createDefaultLayerConfig());
  });

  test("layerState sanitization merges partial payloads, clamps L01..L03, forces L04..L07 opacity to 1.0, and rejects corrupt inputs", () => {
    const defaults = createDefaultLayerConfig();

    // Partial versioned payload merges with defaults
    const partialVersioned = parseLayerConfig(
      JSON.stringify({
        version: NETWORK_MAP_LAYERS_STORAGE_VERSION,
        layers: {
          L02: { visible: false },
          L03: { opacity: 0.3 },
        },
      })
    );
    assert.strictEqual(partialVersioned.L02.visible, false);
    assert.strictEqual(partialVersioned.L02.opacity, defaults.L02.opacity);
    assert.strictEqual(partialVersioned.L03.visible, true);
    assert.strictEqual(partialVersioned.L03.opacity, 0.3);
    assert.deepStrictEqual(partialVersioned.L01, defaults.L01);
    assert.deepStrictEqual(partialVersioned.L07, defaults.L07);

    // Partial plain record payload (unversioned) also merges cleanly
    const partialPlain = sanitizeLayerConfig({
      L01: { visible: false, opacity: 0.5 },
    });
    assert.strictEqual(partialPlain.L01.visible, false);
    assert.strictEqual(partialPlain.L01.opacity, 0.5);
    assert.deepStrictEqual(partialPlain.L02, defaults.L02);

    // Out-of-range opacity clamping for L01..L03 and forced 1.0 for L04..L07
    const clampedAndForced = parseLayerConfig(
      JSON.stringify({
        version: NETWORK_MAP_LAYERS_STORAGE_VERSION,
        layers: {
          L01: { visible: true, opacity: -0.5 },
          L02: { visible: true, opacity: 99 },
          L03: { visible: true, opacity: 0.01 },
          L04: { visible: false, opacity: 0.25 },
          L05: { visible: true, opacity: 0.1 },
          L06: { visible: false, opacity: 0.5 },
          L07: { visible: true, opacity: 0.0 },
        },
      })
    );
    assert.strictEqual(clampedAndForced.L01.opacity, SPATIAL_LAYER_META.L01.minOpacity);
    assert.strictEqual(clampedAndForced.L02.opacity, SPATIAL_LAYER_META.L02.maxOpacity);
    assert.strictEqual(clampedAndForced.L03.opacity, SPATIAL_LAYER_META.L03.minOpacity);
    assert.strictEqual(clampedAndForced.L04.visible, false);
    assert.strictEqual(clampedAndForced.L04.opacity, 1.0);
    assert.strictEqual(clampedAndForced.L05.opacity, 1.0);
    assert.strictEqual(clampedAndForced.L06.visible, false);
    assert.strictEqual(clampedAndForced.L06.opacity, 1.0);
    assert.strictEqual(clampedAndForced.L07.opacity, 1.0);

    // Corrupt JSON, non-object JSON, wrong version, and invalid field types fall back safely
    assert.deepStrictEqual(parseLayerConfig(null), defaults);
    assert.deepStrictEqual(parseLayerConfig(undefined), defaults);
    assert.deepStrictEqual(parseLayerConfig(""), defaults);
    assert.deepStrictEqual(parseLayerConfig("{bad"), defaults);
    assert.deepStrictEqual(parseLayerConfig("null"), defaults);
    assert.deepStrictEqual(parseLayerConfig("[]"), defaults);
    assert.deepStrictEqual(
      parseLayerConfig(JSON.stringify({ version: 2, layers: { L01: { visible: false, opacity: 0.5 } } })),
      defaults
    );
    assert.deepStrictEqual(
      parseLayerConfig(JSON.stringify({ version: 1, layers: null })),
      defaults
    );

    const invalidTypes = sanitizeLayerConfig({
      version: NETWORK_MAP_LAYERS_STORAGE_VERSION,
      layers: {
        L01: { visible: "false", opacity: "0.5" },
        L02: { visible: 0, opacity: Number.NaN },
        L03: { visible: null, opacity: Number.POSITIVE_INFINITY },
        L04: "invalid-entry",
      },
    });
    assert.deepStrictEqual(invalidTypes, defaults);
  });

  test("layerState persistence handles storage exceptions and SSR without throwing", () => {
    const defaults = createDefaultLayerConfig();
    const customState = toggleLayerVisibility(defaults, "L02");

    // Explicit null storage (SSR / unavailable)
    assert.deepStrictEqual(loadLayerConfig(null), defaults);
    assert.strictEqual(saveLayerConfig(customState, null), false);
    assert.strictEqual(clearLayerConfig(null), false);

    // Storage throwing SecurityError / QuotaExceededError
    const throwingStorage: LayerStorageLike = {
      getItem: () => {
        throw new Error("SecurityError: storage denied");
      },
      setItem: () => {
        throw new Error("QuotaExceededError: storage full");
      },
      removeItem: () => {
        throw new Error("SecurityError: remove denied");
      },
    };
    assert.deepStrictEqual(loadLayerConfig(throwingStorage), defaults);
    assert.strictEqual(saveLayerConfig(customState, throwingStorage), false);
    assert.strictEqual(clearLayerConfig(throwingStorage), false);

    // Global window SSR and window.localStorage getter SecurityError checks (restored in finally)
    const g = globalThis as unknown as Record<string, unknown>;
    const hadWindow = Object.prototype.hasOwnProperty.call(g, "window");
    const origWindowDesc = Object.getOwnPropertyDescriptor(g, "window");
    try {
      // Simulate SSR (window === undefined)
      delete g.window;
      assert.strictEqual(typeof window, "undefined");
      assert.deepStrictEqual(loadLayerConfig(), defaults);
      assert.strictEqual(saveLayerConfig(customState), false);
      assert.strictEqual(clearLayerConfig(), false);

      // Simulate browser with window.localStorage getter throwing SecurityError
      const restrictedWindow: Record<string, unknown> = {};
      Object.defineProperty(restrictedWindow, "localStorage", {
        configurable: true,
        get() {
          throw new Error("SecurityError: localStorage disabled");
        },
      });
      g.window = restrictedWindow;
      assert.deepStrictEqual(loadLayerConfig(), defaults);
      assert.strictEqual(saveLayerConfig(customState), false);
      assert.strictEqual(clearLayerConfig(), false);

      // Simulate browser with working window.localStorage
      const browserMap = new Map<string, string>();
      g.window = {
        localStorage: {
          getItem: (key: string) => browserMap.get(key) ?? null,
          setItem: (key: string, value: string) => {
            browserMap.set(key, value);
          },
          removeItem: (key: string) => {
            browserMap.delete(key);
          },
        },
      };
      assert.strictEqual(saveLayerConfig(customState), true);
      assert.deepStrictEqual(loadLayerConfig(), customState);
      assert.strictEqual(clearLayerConfig(), true);
      assert.deepStrictEqual(loadLayerConfig(), defaults);
    } finally {
      if (hadWindow && origWindowDesc) {
        Object.defineProperty(g, "window", origWindowDesc);
      } else {
        delete g.window;
      }
    }
  });
});
