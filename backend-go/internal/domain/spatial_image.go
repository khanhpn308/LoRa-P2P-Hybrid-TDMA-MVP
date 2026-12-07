package domain

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"image/jpeg"
	"image/png"
	"path/filepath"
	"strings"
)

const (
	// MaxMapImageBytes is the maximum permitted floorplan upload size (15 MiB).
	MaxMapImageBytes = 15 * 1024 * 1024
	// MaxMapMultipartOverheadBytes allows multipart form field framing above MaxMapImageBytes.
	MaxMapMultipartOverheadBytes = 256 * 1024
	// MaxMapDimensionPx is the maximum permitted image width or height in pixels.
	MaxMapDimensionPx = 8192
	// MaxMapTotalPixels caps total pixels (width * height <= 50 MP) to block decompression bombs.
	MaxMapTotalPixels int64 = 50_000_000

	MIMETypePNG  = "image/png"
	MIMETypeJPEG = "image/jpeg"
	MIMETypeWebP = "image/webp"
)

var pngSignature = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}

// MapImageMetadata contains trusted header-derived metadata and SHA-256 checksum for a validated map image.
type MapImageMetadata struct {
	MIMEType     string
	CanonicalExt string
	WidthPx      int
	HeightPx     int
	AspectRatio  float64
	SizeBytes    int64
	SHA256       string
}

// AspectRatioReplaceClassification describes the exact aspect-ratio delta when replacing a map image.
type AspectRatioReplaceClassification struct {
	OldWidthPx           int
	OldHeightPx          int
	NewWidthPx           int
	NewHeightPx          int
	DeltaPct             float64
	RequiresConfirmReset bool
}

// InspectAndValidateMapImage enforces 3-way format verification (extension, declared MIME, magic bytes),
// SVG/XML/HTML XSS rejection, animated WebP rejection, and header-only decompression-bomb dimension caps
// without decoding pixel buffers or requiring external dependencies.
func InspectAndValidateMapImage(raw []byte, filename string, declaredContentType string) (MapImageMetadata, error) {
	if len(raw) == 0 {
		return MapImageMetadata{}, NewSpatialError(ErrEmptyImage, ErrCodeEmptyImage, 422, ErrEmptyImage.Error(), nil)
	}
	if len(raw) > MaxMapImageBytes {
		return MapImageMetadata{}, NewSpatialError(
			ErrImageTooLarge,
			ErrCodeImageTooLarge,
			413,
			fmt.Sprintf("map image size %d exceeds maximum %d bytes", len(raw), MaxMapImageBytes),
			map[string]any{
				"size_bytes": len(raw),
				"max_bytes":  MaxMapImageBytes,
			},
		)
	}

	// 1. Explicit SVG / XML / HTML Stored-XSS rejection (415 SVG_FORBIDDEN).
	if isForbiddenSVGOrMarkup(raw, filename, declaredContentType) {
		return MapImageMetadata{}, NewSpatialError(ErrSVGForbidden, ErrCodeSVGForbidden, 415, ErrSVGForbidden.Error(), nil)
	}

	// 2. Validate declared extension and Content-Type allowlists before/alongside magic-byte inspection.
	extMIME, err := normalizeDeclaredExtension(filename)
	if err != nil {
		return MapImageMetadata{}, err
	}
	headerMIME, err := normalizeDeclaredContentType(declaredContentType)
	if err != nil {
		return MapImageMetadata{}, err
	}

	// 3. Magic-byte detection + header-only dimension extraction (zero raster buffer allocation).
	detectedMIME, canonicalExt, width, height, err := inspectMagicAndHeaderDimensions(raw)
	if err != nil {
		return MapImageMetadata{}, err
	}

	// 4. 3-way format consistency cross-check.
	if extMIME != "" && extMIME != detectedMIME {
		return MapImageMetadata{}, NewSpatialError(
			ErrImageFormatMismatch,
			ErrCodeImageFormatMismatch,
			422,
			fmt.Sprintf("filename extension format %s does not match detected %s", extMIME, detectedMIME),
			map[string]any{
				"declared_extension_mime": extMIME,
				"detected_mime":           detectedMIME,
			},
		)
	}
	if headerMIME != "" && headerMIME != detectedMIME {
		return MapImageMetadata{}, NewSpatialError(
			ErrImageFormatMismatch,
			ErrCodeImageFormatMismatch,
			422,
			fmt.Sprintf("declared Content-Type %s does not match detected %s", headerMIME, detectedMIME),
			map[string]any{
				"declared_content_type": headerMIME,
				"detected_mime":         detectedMIME,
			},
		)
	}

	// 5. Dimension & decompression-bomb ceiling (1..8192 px, <= 50 MP).
	if width < 1 || height < 1 {
		return MapImageMetadata{}, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "image dimensions must be positive", nil)
	}
	totalPixels := int64(width) * int64(height)
	if width > MaxMapDimensionPx || height > MaxMapDimensionPx || totalPixels > MaxMapTotalPixels {
		return MapImageMetadata{}, NewSpatialError(
			ErrImageDimensionsExceeded,
			ErrCodeImageDimensionsExceeded,
			422,
			fmt.Sprintf("image dimensions %dx%d (%d pixels) exceed limits (%d px max side, %d max pixels)", width, height, totalPixels, MaxMapDimensionPx, MaxMapTotalPixels),
			map[string]any{
				"width_px":         width,
				"height_px":        height,
				"total_pixels":     totalPixels,
				"max_dimension_px": MaxMapDimensionPx,
				"max_total_pixels": MaxMapTotalPixels,
			},
		)
	}

	sum := sha256.Sum256(raw)
	return MapImageMetadata{
		MIMEType:     detectedMIME,
		CanonicalExt: canonicalExt,
		WidthPx:      width,
		HeightPx:     height,
		AspectRatio:  float64(width) / float64(height),
		SizeBytes:    int64(len(raw)),
		SHA256:       hex.EncodeToString(sum[:]),
	}, nil
}

// ValidateAspectRatioReplace classifies the aspect-ratio change between an existing map image
// and a replacement image using exact integer cross-multiplication:
// |W_new * H_old - W_old * H_new| * 200 <= W_old * H_new  (0.5% threshold).
func ValidateAspectRatioReplace(oldW, oldH, newW, newH int) (AspectRatioReplaceClassification, error) {
	if oldW <= 0 || oldH <= 0 || newW <= 0 || newH <= 0 {
		return AspectRatioReplaceClassification{}, NewSpatialError(
			ErrSpatialValidation,
			ErrCodeValidationError,
			422,
			"image dimensions must be positive integers",
			nil,
		)
	}

	lhs := int64(newW)*int64(oldH) - int64(oldW)*int64(newH)
	if lhs < 0 {
		lhs = -lhs
	}
	rhs := int64(oldW) * int64(newH)
	deltaPct := (float64(lhs) / float64(rhs)) * 100.0
	requiresReset := lhs*200 > rhs

	return AspectRatioReplaceClassification{
		OldWidthPx:           oldW,
		OldHeightPx:          oldH,
		NewWidthPx:           newW,
		NewHeightPx:          newH,
		DeltaPct:             deltaPct,
		RequiresConfirmReset: requiresReset,
	}, nil
}

func isForbiddenSVGOrMarkup(raw []byte, filename string, declaredContentType string) bool {
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(filename)))
	if ext == ".svg" || ext == ".svgz" || ext == ".xml" || ext == ".html" || ext == ".htm" || ext == ".xhtml" {
		return true
	}

	if declaredContentType != "" {
		normCT := strings.ToLower(strings.TrimSpace(strings.SplitN(declaredContentType, ";", 2)[0]))
		switch normCT {
		case "image/svg+xml", "text/html", "application/xhtml+xml", "application/xml", "text/xml":
			return true
		}
	}

	// Inspect leading bytes after stripping optional UTF-8 BOM and ASCII whitespace.
	sample := raw
	if len(sample) > 4096 {
		sample = sample[:4096]
	}
	sample = bytes.TrimPrefix(sample, []byte{0xef, 0xbb, 0xbf})
	sample = bytes.TrimLeft(sample, " \t\r\n\f\v")
	if len(sample) == 0 {
		return false
	}
	lower := strings.ToLower(string(sample))
	if strings.HasPrefix(lower, "<svg") ||
		strings.HasPrefix(lower, "<?xml") ||
		strings.HasPrefix(lower, "<!doctype") ||
		strings.HasPrefix(lower, "<html") {
		return true
	}
	if strings.HasPrefix(lower, "<!--") &&
		(strings.Contains(lower, "<svg") || strings.Contains(lower, "<html") || strings.Contains(lower, "<script")) {
		return true
	}
	return false
}

func normalizeDeclaredExtension(filename string) (string, error) {
	trimmed := strings.TrimSpace(filename)
	if trimmed == "" {
		return "", nil
	}
	ext := strings.ToLower(filepath.Ext(trimmed))
	if ext == "" {
		return "", nil
	}
	switch ext {
	case ".png":
		return MIMETypePNG, nil
	case ".jpg", ".jpeg":
		return MIMETypeJPEG, nil
	case ".webp":
		return MIMETypeWebP, nil
	default:
		return "", NewSpatialError(
			ErrUnsupportedImageFormat,
			ErrCodeUnsupportedImageFormat,
			415,
			fmt.Sprintf("unsupported filename extension %q", ext),
			nil,
		)
	}
}

func normalizeDeclaredContentType(declared string) (string, error) {
	trimmed := strings.TrimSpace(declared)
	if trimmed == "" {
		return "", nil
	}
	norm := strings.ToLower(strings.TrimSpace(strings.SplitN(trimmed, ";", 2)[0]))
	if norm == "" || norm == "application/octet-stream" {
		return "", nil
	}
	if norm == "image/jpg" {
		norm = MIMETypeJPEG
	}
	switch norm {
	case MIMETypePNG, MIMETypeJPEG, MIMETypeWebP:
		return norm, nil
	default:
		return "", NewSpatialError(
			ErrUnsupportedImageFormat,
			ErrCodeUnsupportedImageFormat,
			415,
			fmt.Sprintf("unsupported Content-Type %q", norm),
			nil,
		)
	}
}

func inspectMagicAndHeaderDimensions(raw []byte) (mimeType string, ext string, width int, height int, err error) {
	// PNG magic: \x89PNG\r\n\x1a\n
	if len(raw) >= 8 && bytes.Equal(raw[:8], pngSignature) {
		cfg, decodeErr := png.DecodeConfig(bytes.NewReader(raw))
		if decodeErr != nil {
			return "", "", 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "invalid or truncated PNG header", nil)
		}
		return MIMETypePNG, ".png", cfg.Width, cfg.Height, nil
	}

	// JPEG magic: \xff\xd8\xff
	if len(raw) >= 3 && raw[0] == 0xff && raw[1] == 0xd8 && raw[2] == 0xff {
		cfg, decodeErr := jpeg.DecodeConfig(bytes.NewReader(raw))
		if decodeErr != nil {
			return "", "", 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "invalid or truncated JPEG header", nil)
		}
		return MIMETypeJPEG, ".jpg", cfg.Width, cfg.Height, nil
	}

	// WebP magic: RIFF....WEBP
	if len(raw) >= 12 && bytes.Equal(raw[0:4], []byte("RIFF")) && bytes.Equal(raw[8:12], []byte("WEBP")) {
		w, h, webpErr := parseWebPHeader(raw)
		if webpErr != nil {
			return "", "", 0, 0, webpErr
		}
		return MIMETypeWebP, ".webp", w, h, nil
	}

	return "", "", 0, 0, NewSpatialError(ErrUnsupportedImageFormat, ErrCodeUnsupportedImageFormat, 415, ErrUnsupportedImageFormat.Error(), nil)
}

// parseWebPHeader parses a RIFF/WEBP container header in pure Go without decoding pixel data.
// Supports static VP8 (lossy), VP8L (lossless), and VP8X (extended), and rejects ANIM/ANMF or VP8X animation flag.
func parseWebPHeader(raw []byte) (int, int, error) {
	if len(raw) < 25 {
		return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "truncated WebP RIFF container", nil)
	}
	riffSize := binary.LittleEndian.Uint32(raw[4:8])
	if riffSize < 12 {
		return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "invalid WebP RIFF payload size", nil)
	}
	riffEnd := uint64(riffSize) + 8
	if riffEnd > uint64(len(raw)) {
		return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "WebP RIFF size exceeds payload length", nil)
	}

	var width, height int
	hasDims := false
	offset := uint64(12)

	for offset < riffEnd {
		if offset+8 > riffEnd {
			return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "truncated WebP chunk header", nil)
		}
		fourCC := string(raw[offset : offset+4])
		chunkSize := uint64(binary.LittleEndian.Uint32(raw[offset+4 : offset+8]))
		payloadStart := offset + 8
		payloadEnd := payloadStart + chunkSize
		if payloadEnd > riffEnd || payloadEnd < payloadStart {
			return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "WebP chunk exceeds RIFF container bounds", nil)
		}
		payload := raw[payloadStart:payloadEnd]

		switch fourCC {
		case "ANIM", "ANMF":
			return 0, 0, NewSpatialError(ErrAnimatedImageForbidden, ErrCodeAnimatedImageForbidden, 422, ErrAnimatedImageForbidden.Error(), nil)
		case "VP8 ":
			if chunkSize < 10 {
				return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "truncated WebP VP8 chunk", nil)
			}
			// RFC 6386 §9.1: bit 0 of frame tag must be 0 (keyframe) and start code must be 0x9d 0x01 0x2a.
			if (payload[0]&0x01) != 0 || payload[3] != 0x9d || payload[4] != 0x01 || payload[5] != 0x2a {
				return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "invalid WebP VP8 keyframe header", nil)
			}
			if !hasDims {
				width = int(binary.LittleEndian.Uint16(payload[6:8]) & 0x3fff)
				height = int(binary.LittleEndian.Uint16(payload[8:10]) & 0x3fff)
				hasDims = true
			}
		case "VP8L":
			if chunkSize < 5 || payload[0] != 0x2f {
				return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "invalid WebP VP8L header", nil)
			}
			if !hasDims {
				bits := binary.LittleEndian.Uint32(payload[1:5])
				width = int(bits&0x3fff) + 1
				height = int((bits>>14)&0x3fff) + 1
				hasDims = true
			}
		case "VP8X":
			if chunkSize < 10 {
				return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "truncated WebP VP8X chunk", nil)
			}
			// VP8X animation flag is bit 1 (0x02).
			if (payload[0] & 0x02) != 0 {
				return 0, 0, NewSpatialError(ErrAnimatedImageForbidden, ErrCodeAnimatedImageForbidden, 422, ErrAnimatedImageForbidden.Error(), nil)
			}
			if !hasDims {
				wMinus1 := uint32(payload[4]) | uint32(payload[5])<<8 | uint32(payload[6])<<16
				hMinus1 := uint32(payload[7]) | uint32(payload[8])<<8 | uint32(payload[9])<<16
				width = int(wMinus1) + 1
				height = int(hMinus1) + 1
				hasDims = true
			}
		}

		padded := chunkSize + (chunkSize & 1)
		nextOffset := payloadStart + padded
		if nextOffset < payloadStart {
			return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "WebP chunk offset overflow", nil)
		}
		if payloadEnd == riffEnd && (chunkSize&1) == 1 {
			break
		}
		if nextOffset > riffEnd {
			return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "WebP chunk padding exceeds RIFF bounds", nil)
		}
		offset = nextOffset
	}

	if !hasDims {
		return 0, 0, NewSpatialError(ErrCorruptImageHeader, ErrCodeCorruptImageHeader, 422, "WebP container missing VP8/VP8L/VP8X header", nil)
	}
	return width, height, nil
}
