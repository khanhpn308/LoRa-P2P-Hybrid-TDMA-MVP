/* global Buffer */
/**
 * Deterministic PNG floorplan generators, invalid/bomb test assets, calibration constants,
 * and boundary-true uplink payload builders for Full-Stack Spatial E2E verification.
 * Zero third-party dependencies (Node.js built-ins only).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// Precomputed IEEE 802.3 CRC32 table for valid PNG chunks
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

/**
 * Generates a real, spec-compliant RGB PNG floorplan with architectural CAD gridlines
 * and room walls so visual acceptance screenshots clearly depict the factory layout.
 */
export function generateFloorplanPng(width, height, accentRgb = [226, 232, 240]) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  const majorStep = Math.max(50, Math.round(width / 10));
  const minorStep = Math.max(25, Math.round(majorStep / 2));

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // Filter None
    const isOuterWall = y < 12 || y >= height - 12;
    const isMidWall = Math.abs(y - Math.round(height * 0.48)) < 3;
    const isMajorY = y % majorStep === 0;
    const isMinorY = y % minorStep === 0;

    for (let x = 0; x < width; x += 1) {
      const px = rowOff + 1 + x * 3;
      const isSideWall = x < 12 || x >= width - 12;
      const isDivWall = Math.abs(x - Math.round(width * 0.45)) < 3 && y > height * 0.15;
      const isMajorX = x % majorStep === 0;
      const isMinorX = x % minorStep === 0;

      if (isOuterWall || isSideWall || isMidWall || isDivWall) {
        raw[px] = 100;
        raw[px + 1] = 116;
        raw[px + 2] = 139;
      } else if (isMajorX || isMajorY) {
        raw[px] = 203;
        raw[px + 1] = 213;
        raw[px + 2] = 225;
      } else if (isMinorX || isMinorY) {
        raw[px] = accentRgb[0];
        raw[px + 1] = accentRgb[1];
        raw[px + 2] = accentRgb[2];
      } else {
        raw[px] = 248;
        raw[px + 1] = 250;
        raw[px + 2] = 252;
      }
    }
  }

  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Generates a tiny (< 200 bytes) synthetic PNG whose IHDR claims 20000x20000 pixels
 * to verify header-first decompression bomb rejection (422) without allocating a 1.6 GB raster.
 */
export function generateBombHeaderPng(width = 20000, height = 20000) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const tinyIdat = zlib.deflateSync(Buffer.from([0, 0, 0, 0]));
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", tinyIdat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Writes all deterministic E2E test image assets to disk in a temporary directory.
 */
export function writeImageFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = {
    mapA: path.join(dir, "factory_zone_a_2000x1000.png"),
    mapB: path.join(dir, "factory_zone_b_1600x800.png"),
    mapSameAr: path.join(dir, "factory_same_ar_4000x2008.png"),
    mapDiffAr: path.join(dir, "factory_diff_ar_2000x1200.png"),
    invalidSvg: path.join(dir, "malicious_floorplan.svg"),
    bombPng: path.join(dir, "decompression_bomb_20000x20000.png"),
  };

  fs.writeFileSync(files.mapA, generateFloorplanPng(2000, 1000, [226, 232, 240]));
  fs.writeFileSync(files.mapB, generateFloorplanPng(1600, 800, [224, 242, 254]));
  fs.writeFileSync(files.mapSameAr, generateFloorplanPng(4000, 2008, [220, 252, 231]));
  fs.writeFileSync(files.mapDiffAr, generateFloorplanPng(2000, 1200, [254, 243, 199]));
  fs.writeFileSync(
    files.invalidSvg,
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><script>alert('xss')</script><rect width="400" height="200" fill="red"/></svg>`,
    "utf8"
  );
  fs.writeFileSync(files.bombPng, generateBombHeaderPng(20000, 20000));
  return files;
}

/**
 * Fixture A: Deterministic Calibration & 2D Distance Invariance Fixture.
 * Map: 2000 x 1000 px (AR = 2.0)
 * Point A = (0.10, 0.20) -> (200, 200) px
 * Point B = (0.20, 0.20) -> (400, 200) px -> L_px = 200.0 px, L_real = 100.0 m -> scale = 0.5 m/px
 * GW-01   = (0.10, 0.20) -> (200, 200) px
 * N-001   = (0.25, 0.60) -> (500, 600) px -> d_px = hypot(300, 400) = 500.0 px -> d_m = 250.0 m
 */
export const CALIBRATION_FIXTURE = Object.freeze({
  widthPx: 2000,
  heightPx: 1000,
  pointA: { x_norm: 0.10, y_norm: 0.20 },
  pointB: { x_norm: 0.20, y_norm: 0.20 },
  realDistanceM: 100.0,
  expectedScaleMPerPx: 0.5,
  gatewayPos: { x_norm: 0.10, y_norm: 0.20 },
  nodePos: { x_norm: 0.25, y_norm: 0.60 },
  expectedDistanceM: 250.0,
});

/**
 * Fixture B: Boundary-true uplink payloads for broker publication.
 */
export function buildGatewayStatusEnvelope(gatewayId, status = "online", mode = "ACTIVE") {
  return JSON.stringify({
    gateway_id: gatewayId,
    status,
    mode,
    channel_id: "CH01",
    rf_duty_permille: 12,
    node_count: 2,
    free_heap_bytes: 164000,
  });
}

export function buildJoinRelayEnvelope(gatewayId, deviceMac, rssi = -78, snr = 8.5) {
  return JSON.stringify({
    gateway_id: gatewayId,
    device_mac: deviceMac,
    rssi,
    snr,
    raw_frame_hex: "",
  });
}

export function buildAlertUplinkEnvelope({
  gatewayId,
  nodeId,
  eventSeq,
  severity = "P0_EMERGENCY",
  eventRef = 501,
  eventCode = 1,
  eventValue = 850,
  rssiDbm = -74,
  snrDb = 9.25,
  gatewayEpoch = "550e8400-e29b-41d4-a716-446655440000",
}) {
  return JSON.stringify({
    gateway_id: gatewayId,
    gateway_epoch: gatewayEpoch,
    event_seq: String(eventSeq),
    node_id: nodeId,
    severity,
    data: {
      event_ref: eventRef,
      event_code: eventCode,
      event_value: eventValue,
    },
    rf: {
      rssi_dbm: rssiDbm,
      snr_db: snrDb,
      source: "UP_EVENT",
      validation: "VALID",
    },
  });
}

export function buildHandshakeDoneHex(nodeId) {
  return Buffer.from([0x03, nodeId & 0xff]).toString("hex");
}
