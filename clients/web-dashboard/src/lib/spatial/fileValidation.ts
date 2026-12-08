/**
 * Pre-Upload Floorplan Image Header & Security Validator (REQ-MAP-01, REQ-NFR-02).
 * Exact parity with backend-go/internal/domain/spatial_image.go:
 * - Static PNG, JPEG, WebP only; <= 15 MiB; <= 8192x8192 px; <= 50 MP decompression-bomb cap.
 * - Rejects SVG/XML/HTML Stored XSS, animated WebP (ANIM/ANMF or VP8X 0x02), and 3-way mismatch.
 * - Zero pixel buffer allocation (header-only parsing).
 */

import type {
  ImageValidationResult,
  SpatialImageMimeType,
} from "../../types/spatial.ts";

export const MAX_MAP_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_MAP_DIMENSION_PX = 8192;
export const MAX_MAP_TOTAL_PIXELS = 50_000_000;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function extractExtension(filename: string): string {
  const trimmed = filename.trim().toLowerCase();
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot);
}

function isForbiddenSvgOrMarkup(
  bytes: Uint8Array,
  filename: string,
  declaredMime: string
): boolean {
  const ext = extractExtension(filename);
  if (
    ext === ".svg" ||
    ext === ".svgz" ||
    ext === ".xml" ||
    ext === ".html" ||
    ext === ".htm" ||
    ext === ".xhtml"
  ) {
    return true;
  }

  const normMime = declaredMime.split(";")[0].trim().toLowerCase();
  if (
    normMime === "image/svg+xml" ||
    normMime === "text/html" ||
    normMime === "application/xhtml+xml" ||
    normMime === "application/xml" ||
    normMime === "text/xml"
  ) {
    return true;
  }

  // Inspect leading up to 4096 bytes after stripping UTF-8 BOM and ASCII whitespace.
  const limit = Math.min(bytes.length, 4096);
  let start = 0;
  if (limit >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
  }
  while (
    start < limit &&
    (bytes[start] === 0x20 ||
      bytes[start] === 0x09 ||
      bytes[start] === 0x0a ||
      bytes[start] === 0x0d ||
      bytes[start] === 0x0c ||
      bytes[start] === 0x0b)
  ) {
    start += 1;
  }
  if (start >= limit) return false;

  const sample = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(start, limit))
    .toLowerCase();

  if (
    sample.startsWith("<svg") ||
    sample.startsWith("<?xml") ||
    sample.startsWith("<!doctype") ||
    sample.startsWith("<html")
  ) {
    return true;
  }
  if (
    sample.startsWith("<!--") &&
    (sample.includes("<svg") || sample.includes("<html") || sample.includes("<script"))
  ) {
    return true;
  }
  return false;
}

function normalizeDeclaredExtension(
  filename: string
): { mime: SpatialImageMimeType | null; unsupported: boolean } {
  const ext = extractExtension(filename);
  if (!ext) return { mime: null, unsupported: false };
  switch (ext) {
    case ".png":
      return { mime: "image/png", unsupported: false };
    case ".jpg":
    case ".jpeg":
      return { mime: "image/jpeg", unsupported: false };
    case ".webp":
      return { mime: "image/webp", unsupported: false };
    default:
      return { mime: null, unsupported: true };
  }
}

function normalizeDeclaredMime(
  declaredMime: string
): { mime: SpatialImageMimeType | null; unsupported: boolean } {
  const trimmed = declaredMime.split(";")[0].trim().toLowerCase();
  if (!trimmed || trimmed === "application/octet-stream") {
    return { mime: null, unsupported: false };
  }
  const canonical = trimmed === "image/jpg" ? "image/jpeg" : trimmed;
  if (
    canonical === "image/png" ||
    canonical === "image/jpeg" ||
    canonical === "image/webp"
  ) {
    return { mime: canonical, unsupported: false };
  }
  return { mime: null, unsupported: true };
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] +
    (bytes[offset + 1] << 8) +
    (bytes[offset + 2] << 16) +
    ((bytes[offset + 3] << 24) >>> 0)
  );
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  // Minimum PNG header: 8-byte sig + 4-byte len + 4-byte 'IHDR' + 13-byte IHDR data = 29 bytes
  if (bytes.length < 24) return null;
  if (
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  if (width < 1 || height < 1) return null;
  return { width, height };
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 1 < bytes.length) {
    while (offset < bytes.length && bytes[offset] !== 0xff) {
      offset += 1;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;

    const marker = bytes[offset];
    offset += 1;

    // Standalone markers without length field (SOI, EOI, TEM, RST0..RST7)
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      if (marker === 0xd9) break;
      continue;
    }
    if (marker === 0xda) {
      // Start of Scan reached before SOF
      break;
    }

    if (offset + 2 > bytes.length) return null;
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) return null;

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof) {
      if (segLen < 7) return null;
      const height = readUint16BE(bytes, offset + 3);
      const width = readUint16BE(bytes, offset + 5);
      if (width < 1 || height < 1) return null;
      return { width, height };
    }

    offset += segLen;
  }
  return null;
}

type WebpParseResult =
  | { ok: true; width: number; height: number }
  | { ok: false; code: "ANIMATED_IMAGE_FORBIDDEN" | "CORRUPT_IMAGE_HEADER"; message: string };

function parseWebpHeader(bytes: Uint8Array): WebpParseResult {
  if (bytes.length < 25) {
    return {
      ok: false,
      code: "CORRUPT_IMAGE_HEADER",
      message: "Header ảnh WebP bị cắt cụt.",
    };
  }
  const riffSize = readUint32LE(bytes, 4);
  if (riffSize < 12) {
    return {
      ok: false,
      code: "CORRUPT_IMAGE_HEADER",
      message: "Kích thước RIFF WebP không hợp lệ.",
    };
  }
  const riffEnd = riffSize + 8;
  if (riffEnd > bytes.length) {
    return {
      ok: false,
      code: "CORRUPT_IMAGE_HEADER",
      message: "Kích thước RIFF WebP vượt quá dung lượng tệp.",
    };
  }

  let width = 0;
  let height = 0;
  let hasDims = false;
  let offset = 12;

  while (offset < riffEnd) {
    if (offset + 8 > riffEnd) {
      return {
        ok: false,
        code: "CORRUPT_IMAGE_HEADER",
        message: "Chunk header WebP bị cắt cụt.",
      };
    }
    const fourCC = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );
    const chunkSize = readUint32LE(bytes, offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + chunkSize;
    if (payloadEnd > riffEnd || payloadEnd < payloadStart) {
      return {
        ok: false,
        code: "CORRUPT_IMAGE_HEADER",
        message: "Chunk WebP vượt quá giới hạn RIFF.",
      };
    }

    if (fourCC === "ANIM" || fourCC === "ANMF") {
      return {
        ok: false,
        code: "ANIMATED_IMAGE_FORBIDDEN",
        message: "Không hỗ trợ ảnh WebP động (animated WebP).",
      };
    }

    if (fourCC === "VP8 ") {
      if (chunkSize < 10) {
        return {
          ok: false,
          code: "CORRUPT_IMAGE_HEADER",
          message: "Chunk VP8 WebP bị cắt cụt.",
        };
      }
      if (
        (bytes[payloadStart] & 0x01) !== 0 ||
        bytes[payloadStart + 3] !== 0x9d ||
        bytes[payloadStart + 4] !== 0x01 ||
        bytes[payloadStart + 5] !== 0x2a
      ) {
        return {
          ok: false,
          code: "CORRUPT_IMAGE_HEADER",
          message: "Keyframe header VP8 WebP không hợp lệ.",
        };
      }
      if (!hasDims) {
        width = readUint16LE(bytes, payloadStart + 6) & 0x3fff;
        height = readUint16LE(bytes, payloadStart + 8) & 0x3fff;
        hasDims = true;
      }
    } else if (fourCC === "VP8L") {
      if (chunkSize < 5 || bytes[payloadStart] !== 0x2f) {
        return {
          ok: false,
          code: "CORRUPT_IMAGE_HEADER",
          message: "Header VP8L WebP không hợp lệ.",
        };
      }
      if (!hasDims) {
        const bits = readUint32LE(bytes, payloadStart + 1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
        hasDims = true;
      }
    } else if (fourCC === "VP8X") {
      if (chunkSize < 10) {
        return {
          ok: false,
          code: "CORRUPT_IMAGE_HEADER",
          message: "Chunk VP8X WebP bị cắt cụt.",
        };
      }
      if ((bytes[payloadStart] & 0x02) !== 0) {
        return {
          ok: false,
          code: "ANIMATED_IMAGE_FORBIDDEN",
          message: "Không hỗ trợ ảnh WebP động (VP8X animation flag).",
        };
      }
      if (!hasDims) {
        const wMinus1 =
          bytes[payloadStart + 4] |
          (bytes[payloadStart + 5] << 8) |
          (bytes[payloadStart + 6] << 16);
        const hMinus1 =
          bytes[payloadStart + 7] |
          (bytes[payloadStart + 8] << 8) |
          (bytes[payloadStart + 9] << 16);
        width = wMinus1 + 1;
        height = hMinus1 + 1;
        hasDims = true;
      }
    }

    const padded = chunkSize + (chunkSize & 1);
    const nextOffset = payloadStart + padded;
    if (payloadEnd === riffEnd && (chunkSize & 1) === 1) {
      break;
    }
    if (nextOffset > riffEnd) {
      return {
        ok: false,
        code: "CORRUPT_IMAGE_HEADER",
        message: "Padding chunk WebP vượt quá RIFF.",
      };
    }
    offset = nextOffset;
  }

  if (!hasDims || width < 1 || height < 1) {
    return {
      ok: false,
      code: "CORRUPT_IMAGE_HEADER",
      message: "Tệp WebP thiếu thông tin kích thước ảnh tĩnh.",
    };
  }
  return { ok: true, width, height };
}

/**
 * Pure byte-level map image pre-upload validator (compatible with Node and Browser).
 */
export function validateMapImageBytes(
  bytes: Uint8Array,
  filename = "",
  declaredMime = ""
): ImageValidationResult {
  const sizeBytes = bytes.byteLength;

  if (sizeBytes === 0) {
    return {
      valid: false,
      sizeBytes: 0,
      errorCode: "EMPTY_IMAGE",
      errorMessage: "Tệp ảnh bản đồ trống (0 byte).",
    };
  }

  if (sizeBytes > MAX_MAP_IMAGE_BYTES) {
    return {
      valid: false,
      sizeBytes,
      errorCode: "IMAGE_TOO_LARGE",
      errorMessage: `Dung lượng ảnh vượt quá giới hạn tối đa 15 MiB (${(sizeBytes / (1024 * 1024)).toFixed(2)} MiB).`,
    };
  }

  if (isForbiddenSvgOrMarkup(bytes, filename, declaredMime)) {
    return {
      valid: false,
      sizeBytes,
      errorCode: "SVG_FORBIDDEN",
      errorMessage: "Không cho phép tải lên tệp SVG/XML/HTML vì lý do bảo mật.",
    };
  }

  const extInfo = normalizeDeclaredExtension(filename);
  if (extInfo.unsupported) {
    return {
      valid: false,
      sizeBytes,
      errorCode: "UNSUPPORTED_IMAGE_FORMAT",
      errorMessage: "Chỉ hỗ trợ định dạng ảnh tĩnh PNG, JPEG hoặc WebP.",
    };
  }

  const mimeInfo = normalizeDeclaredMime(declaredMime);
  if (mimeInfo.unsupported) {
    return {
      valid: false,
      sizeBytes,
      errorCode: "UNSUPPORTED_IMAGE_FORMAT",
      errorMessage: "Chỉ hỗ trợ định dạng ảnh tĩnh PNG, JPEG hoặc WebP.",
    };
  }

  let detectedMime: SpatialImageMimeType;
  let widthPx: number;
  let heightPx: number;

  if (bytes.length >= 8 && PNG_MAGIC.every((b, i) => bytes[i] === b)) {
    const dims = parsePngDimensions(bytes);
    if (!dims) {
      return {
        valid: false,
        sizeBytes,
        errorCode: "CORRUPT_IMAGE_HEADER",
        errorMessage: "Header ảnh PNG không hợp lệ hoặc bị hỏng.",
      };
    }
    detectedMime = "image/png";
    widthPx = dims.width;
    heightPx = dims.height;
  } else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const dims = parseJpegDimensions(bytes);
    if (!dims) {
      return {
        valid: false,
        sizeBytes,
        errorCode: "CORRUPT_IMAGE_HEADER",
        errorMessage: "Header ảnh JPEG không hợp lệ hoặc bị hỏng.",
      };
    }
    detectedMime = "image/jpeg";
    widthPx = dims.width;
    heightPx = dims.height;
  } else if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const webpRes = parseWebpHeader(bytes);
    if (!webpRes.ok) {
      return {
        valid: false,
        sizeBytes,
        errorCode: webpRes.code,
        errorMessage: webpRes.message,
      };
    }
    detectedMime = "image/webp";
    widthPx = webpRes.width;
    heightPx = webpRes.height;
  } else {
    return {
      valid: false,
      sizeBytes,
      errorCode: "UNSUPPORTED_IMAGE_FORMAT",
      errorMessage: "Định dạng tệp không hợp lệ. Vui lòng chọn ảnh PNG, JPEG hoặc WebP.",
    };
  }

  if (extInfo.mime && extInfo.mime !== detectedMime) {
    return {
      valid: false,
      sizeBytes,
      detectedMime,
      errorCode: "IMAGE_FORMAT_MISMATCH",
      errorMessage: `Phần mở rộng tệp không khớp với định dạng ảnh thực tế (${detectedMime}).`,
    };
  }

  if (mimeInfo.mime && mimeInfo.mime !== detectedMime) {
    return {
      valid: false,
      sizeBytes,
      detectedMime,
      errorCode: "IMAGE_FORMAT_MISMATCH",
      errorMessage: `Kiểu MIME khai báo không khớp với định dạng ảnh thực tế (${detectedMime}).`,
    };
  }

  const totalPixels = widthPx * heightPx;
  if (
    widthPx > MAX_MAP_DIMENSION_PX ||
    heightPx > MAX_MAP_DIMENSION_PX ||
    totalPixels > MAX_MAP_TOTAL_PIXELS
  ) {
    return {
      valid: false,
      sizeBytes,
      detectedMime,
      widthPx,
      heightPx,
      errorCode: "IMAGE_DIMENSIONS_EXCEEDED",
      errorMessage: `Kích thước ảnh ${widthPx}×${heightPx} vượt quá giới hạn tối đa (8192 px mỗi cạnh, 50 triệu điểm ảnh).`,
    };
  }

  return {
    valid: true,
    detectedMime,
    widthPx,
    heightPx,
    sizeBytes,
  };
}

/**
 * Browser File/Blob helper wrapping validateMapImageBytes.
 */
export async function validateMapImageFile(
  file: File | Blob,
  filenameOverride?: string
): Promise<ImageValidationResult> {
  const filename =
    filenameOverride ?? ("name" in file && typeof file.name === "string" ? file.name : "");
  const declaredMime = file.type || "";
  if (file.size === 0) {
    return {
      valid: false,
      sizeBytes: 0,
      errorCode: "EMPTY_IMAGE",
      errorMessage: "Tệp ảnh bản đồ trống (0 byte).",
    };
  }
  if (file.size > MAX_MAP_IMAGE_BYTES) {
    return {
      valid: false,
      sizeBytes: file.size,
      errorCode: "IMAGE_TOO_LARGE",
      errorMessage: `Dung lượng ảnh vượt quá giới hạn tối đa 15 MiB (${(file.size / (1024 * 1024)).toFixed(2)} MiB).`,
    };
  }
  const buffer = await file.arrayBuffer();
  return validateMapImageBytes(new Uint8Array(buffer), filename, declaredMime);
}
