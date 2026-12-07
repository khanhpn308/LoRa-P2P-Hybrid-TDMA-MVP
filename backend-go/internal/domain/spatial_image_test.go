package domain

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"testing"
)

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 255, G: 0, B: 0, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode failed: %v", err)
	}
	return buf.Bytes()
}

func makeTestJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 0, G: 128, B: 255, A: 255})
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatalf("jpeg.Encode failed: %v", err)
	}
	return buf.Bytes()
}

// makeSyntheticPNGHeader crafts a header-only PNG (IHDR + IEND) with arbitrary dimensions
// without allocating a pixel raster — ideal for testing decompression bomb defenses.
func makeSyntheticPNGHeader(w, h uint32) []byte {
	var buf bytes.Buffer
	buf.Write(pngSignature)

	ihdr := make([]byte, 13)
	binary.BigEndian.PutUint32(ihdr[0:4], w)
	binary.BigEndian.PutUint32(ihdr[4:8], h)
	ihdr[8] = 8 // bit depth
	ihdr[9] = 2 // RGB color type
	writePNGChunk(&buf, "IHDR", ihdr)
	writePNGChunk(&buf, "IEND", nil)
	return buf.Bytes()
}

func writePNGChunk(buf *bytes.Buffer, chunkType string, data []byte) {
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(data)))
	buf.Write(lenBuf[:])
	buf.WriteString(chunkType)
	buf.Write(data)
	crc := crc32.NewIEEE()
	_, _ = crc.Write([]byte(chunkType))
	_, _ = crc.Write(data)
	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], crc.Sum32())
	buf.Write(crcBuf[:])
}

func makeRIFFWebP(chunks ...struct {
	fourCC string
	data   []byte
}) []byte {
	var body bytes.Buffer
	body.WriteString("WEBP")
	for _, ch := range chunks {
		body.WriteString(ch.fourCC)
		var sz [4]byte
		binary.LittleEndian.PutUint32(sz[:], uint32(len(ch.data)))
		body.Write(sz[:])
		body.Write(ch.data)
		if len(ch.data)%2 == 1 {
			body.WriteByte(0)
		}
	}
	var out bytes.Buffer
	out.WriteString("RIFF")
	var total [4]byte
	binary.LittleEndian.PutUint32(total[:], uint32(body.Len()))
	out.Write(total[:])
	out.Write(body.Bytes())
	return out.Bytes()
}

func makeStaticVP8WebP(w, h uint16) []byte {
	payload := make([]byte, 10)
	payload[0] = 0x10 // keyframe bit (bit 0) = 0
	payload[3] = 0x9d
	payload[4] = 0x01
	payload[5] = 0x2a
	binary.LittleEndian.PutUint16(payload[6:8], w&0x3fff)
	binary.LittleEndian.PutUint16(payload[8:10], h&0x3fff)
	return makeRIFFWebP(struct {
		fourCC string
		data   []byte
	}{"VP8 ", payload})
}

func makeStaticVP8LWebP(w, h uint32) []byte {
	payload := make([]byte, 5)
	payload[0] = 0x2f
	bits := ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14)
	binary.LittleEndian.PutUint32(payload[1:5], bits)
	return makeRIFFWebP(struct {
		fourCC string
		data   []byte
	}{"VP8L", payload})
}

func makeVP8XWebP(w, h uint32, flags byte, extraChunks ...struct {
	fourCC string
	data   []byte
}) []byte {
	payload := make([]byte, 10)
	payload[0] = flags
	wm1 := w - 1
	hm1 := h - 1
	payload[4] = byte(wm1)
	payload[5] = byte(wm1 >> 8)
	payload[6] = byte(wm1 >> 16)
	payload[7] = byte(hm1)
	payload[8] = byte(hm1 >> 8)
	payload[9] = byte(hm1 >> 16)
	chunks := append([]struct {
		fourCC string
		data   []byte
	}{{fourCC: "VP8X", data: payload}}, extraChunks...)
	return makeRIFFWebP(chunks...)
}

func TestInspectAndValidateMapImage_SupportedStaticFormats(t *testing.T) {
	tests := []struct {
		name        string
		raw         []byte
		filename    string
		contentType string
		wantMIME    string
		wantExt     string
		wantW       int
		wantH       int
	}{
		{
			name:        "valid PNG",
			raw:         makeTestPNG(t, 321, 987),
			filename:    "Floor_1.png",
			contentType: "image/png",
			wantMIME:    MIMETypePNG,
			wantExt:     ".png",
			wantW:       321,
			wantH:       987,
		},
		{
			name:        "valid JPEG .jpg",
			raw:         makeTestJPEG(t, 640, 480),
			filename:    "Floor_1.jpg",
			contentType: "image/jpeg",
			wantMIME:    MIMETypeJPEG,
			wantExt:     ".jpg",
			wantW:       640,
			wantH:       480,
		},
		{
			name:        "valid JPEG .jpeg with image/jpg alias",
			raw:         makeTestJPEG(t, 800, 600),
			filename:    "Floor_1.jpeg",
			contentType: "image/jpg; charset=binary",
			wantMIME:    MIMETypeJPEG,
			wantExt:     ".jpg",
			wantW:       800,
			wantH:       600,
		},
		{
			name:        "valid static lossy WebP (VP8)",
			raw:         makeStaticVP8WebP(1234, 418),
			filename:    "Floor_1.webp",
			contentType: "image/webp",
			wantMIME:    MIMETypeWebP,
			wantExt:     ".webp",
			wantW:       1234,
			wantH:       418,
		},
		{
			name:        "valid static lossless WebP (VP8L)",
			raw:         makeStaticVP8LWebP(2000, 1000),
			filename:    "floor.webp",
			contentType: "application/octet-stream",
			wantMIME:    MIMETypeWebP,
			wantExt:     ".webp",
			wantW:       2000,
			wantH:       1000,
		},
		{
			name:        "valid static extended WebP (VP8X no anim bit)",
			raw:         makeVP8XWebP(1920, 1080, 0x10), // ICC profile bit only
			filename:    "extended.webp",
			contentType: "image/webp",
			wantMIME:    MIMETypeWebP,
			wantExt:     ".webp",
			wantW:       1920,
			wantH:       1080,
		},
		{
			name:        "boundary 1x1 PNG",
			raw:         makeTestPNG(t, 1, 1),
			filename:    "tiny.png",
			contentType: "image/png",
			wantMIME:    MIMETypePNG,
			wantExt:     ".png",
			wantW:       1,
			wantH:       1,
		},
		{
			name:        "boundary exact 50 MP (8000x6250) header",
			raw:         makeSyntheticPNGHeader(8000, 6250),
			filename:    "max_pixels.png",
			contentType: "image/png",
			wantMIME:    MIMETypePNG,
			wantExt:     ".png",
			wantW:       8000,
			wantH:       6250,
		},
		{
			name:        "boundary max side 8192x6000 (49.152 MP)",
			raw:         makeSyntheticPNGHeader(8192, 6000),
			filename:    "max_side.png",
			contentType: "image/png",
			wantMIME:    MIMETypePNG,
			wantExt:     ".png",
			wantW:       8192,
			wantH:       6000,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			meta, err := InspectAndValidateMapImage(tc.raw, tc.filename, tc.contentType)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			wantHash := sha256.Sum256(tc.raw)
			if meta.MIMEType != tc.wantMIME || meta.CanonicalExt != tc.wantExt {
				t.Fatalf("format got (%s, %s), want (%s, %s)", meta.MIMEType, meta.CanonicalExt, tc.wantMIME, tc.wantExt)
			}
			if meta.WidthPx != tc.wantW || meta.HeightPx != tc.wantH {
				t.Fatalf("dims got %dx%d, want %dx%d", meta.WidthPx, meta.HeightPx, tc.wantW, tc.wantH)
			}
			if meta.SizeBytes != int64(len(tc.raw)) {
				t.Fatalf("size got %d, want %d", meta.SizeBytes, len(tc.raw))
			}
			if meta.SHA256 != hex.EncodeToString(wantHash[:]) {
				t.Fatalf("sha256 mismatch: got %s", meta.SHA256)
			}
			wantAR := float64(tc.wantW) / float64(tc.wantH)
			if math.Abs(meta.AspectRatio-wantAR) > 1e-12 {
				t.Fatalf("aspect_ratio got %v, want %v", meta.AspectRatio, wantAR)
			}
		})
	}
}

func TestInspectAndValidateMapImage_NegativeSecurityVectors(t *testing.T) {
	validPNG := makeTestPNG(t, 120, 80)
	validWebP := makeStaticVP8WebP(120, 80)

	// Ported from app_service/backend/tests/test_map_image_validator.py + hardened decompression bomb & XSS vectors.
	tests := []struct {
		name        string
		raw         []byte
		filename    string
		contentType string
		wantErr     error
		wantCode    string
		wantStatus  int
	}{
		{
			name:        "empty file",
			raw:         nil,
			filename:    "floor.webp",
			contentType: "image/webp",
			wantErr:     ErrEmptyImage,
			wantCode:    ErrCodeEmptyImage,
			wantStatus:  422,
		},
		{
			name:        "exceeds 15 MiB ceiling by 1 byte",
			raw:         make([]byte, MaxMapImageBytes+1),
			filename:    "huge.png",
			contentType: "image/png",
			wantErr:     ErrImageTooLarge,
			wantCode:    ErrCodeImageTooLarge,
			wantStatus:  413,
		},
		{
			name:        "SVG extension and MIME with valid raster bytes",
			raw:         validWebP,
			filename:    "Floor_1.svg",
			contentType: "image/svg+xml",
			wantErr:     ErrSVGForbidden,
			wantCode:    ErrCodeSVGForbidden,
			wantStatus:  415,
		},
		{
			name:        "SVG payload disguised as PNG",
			raw:         []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`),
			filename:    "floor.png",
			contentType: "image/png",
			wantErr:     ErrSVGForbidden,
			wantCode:    ErrCodeSVGForbidden,
			wantStatus:  415,
		},
		{
			name:        "UTF-8 BOM + XML SVG payload disguised as WebP",
			raw:         append([]byte{0xef, 0xbb, 0xbf}, []byte("  <?xml version=\"1.0\"?><svg></svg>")...),
			filename:    "floor.webp",
			contentType: "image/webp",
			wantErr:     ErrSVGForbidden,
			wantCode:    ErrCodeSVGForbidden,
			wantStatus:  415,
		},
		{
			name:        "HTML comment polyglot with SVG disguised as JPEG",
			raw:         []byte(`<!-- harmless --><svg onload="alert(1)"></svg>`),
			filename:    "floor.jpg",
			contentType: "image/jpeg",
			wantErr:     ErrSVGForbidden,
			wantCode:    ErrCodeSVGForbidden,
			wantStatus:  415,
		},
		{
			name:        "GIF extension rejected",
			raw:         validWebP,
			filename:    "Floor_1.gif",
			contentType: "image/gif",
			wantErr:     ErrUnsupportedImageFormat,
			wantCode:    ErrCodeUnsupportedImageFormat,
			wantStatus:  415,
		},
		{
			name:        "GIF magic bytes disguised as PNG",
			raw:         []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;"),
			filename:    "floor.png",
			contentType: "image/png",
			wantErr:     ErrUnsupportedImageFormat,
			wantCode:    ErrCodeUnsupportedImageFormat,
			wantStatus:  415,
		},
		{
			name:        "arbitrary non-image text bytes",
			raw:         []byte("not-an-image"),
			filename:    "floor.png",
			contentType: "image/png",
			wantErr:     ErrUnsupportedImageFormat,
			wantCode:    ErrCodeUnsupportedImageFormat,
			wantStatus:  415,
		},
		{
			name:        "PNG disguised as WebP (format mismatch)",
			raw:         validPNG,
			filename:    "fake.webp",
			contentType: "image/webp",
			wantErr:     ErrImageFormatMismatch,
			wantCode:    ErrCodeImageFormatMismatch,
			wantStatus:  422,
		},
		{
			name:        "WebP with mismatched Content-Type image/png",
			raw:         validWebP,
			filename:    "Floor_1.webp",
			contentType: "image/png",
			wantErr:     ErrImageFormatMismatch,
			wantCode:    ErrCodeImageFormatMismatch,
			wantStatus:  422,
		},
		{
			name:        "animated WebP via VP8X animation flag",
			raw:         makeVP8XWebP(800, 10, 0x02),
			filename:    "anim.webp",
			contentType: "image/webp",
			wantErr:     ErrAnimatedImageForbidden,
			wantCode:    ErrCodeAnimatedImageForbidden,
			wantStatus:  422,
		},
		{
			name: "animated WebP via disguised ANIM chunk (VP8X flag cleared)",
			raw: makeVP8XWebP(800, 10, 0x00, struct {
				fourCC string
				data   []byte
			}{"ANIM", []byte{0, 0, 0, 0, 0, 0}}),
			filename:    "sneaky_anim.webp",
			contentType: "image/webp",
			wantErr:     ErrAnimatedImageForbidden,
			wantCode:    ErrCodeAnimatedImageForbidden,
			wantStatus:  422,
		},
		{
			name: "animated WebP via disguised ANMF chunk",
			raw: makeVP8XWebP(800, 10, 0x00, struct {
				fourCC string
				data   []byte
			}{"ANMF", make([]byte, 16)}),
			filename:    "sneaky_anmf.webp",
			contentType: "image/webp",
			wantErr:     ErrAnimatedImageForbidden,
			wantCode:    ErrCodeAnimatedImageForbidden,
			wantStatus:  422,
		},
		{
			name:        "decompression bomb 20000x20000 PNG header rejected before pixel decode",
			raw:         makeSyntheticPNGHeader(20000, 20000),
			filename:    "bomb.png",
			contentType: "image/png",
			wantErr:     ErrImageDimensionsExceeded,
			wantCode:    ErrCodeImageDimensionsExceeded,
			wantStatus:  422,
		},
		{
			name:        "decompression bomb 8000x8000 PNG exceeds 50 MP cap",
			raw:         makeSyntheticPNGHeader(8000, 8000),
			filename:    "bomb_64mp.png",
			contentType: "image/png",
			wantErr:     ErrImageDimensionsExceeded,
			wantCode:    ErrCodeImageDimensionsExceeded,
			wantStatus:  422,
		},
		{
			name:        "decompression bomb 20000x20000 WebP VP8X header",
			raw:         makeVP8XWebP(20000, 20000, 0x00),
			filename:    "bomb.webp",
			contentType: "image/webp",
			wantErr:     ErrImageDimensionsExceeded,
			wantCode:    ErrCodeImageDimensionsExceeded,
			wantStatus:  422,
		},
		{
			name:        "side exceeds 8192 px (8193x100)",
			raw:         makeSyntheticPNGHeader(8193, 100),
			filename:    "wide.png",
			contentType: "image/png",
			wantErr:     ErrImageDimensionsExceeded,
			wantCode:    ErrCodeImageDimensionsExceeded,
			wantStatus:  422,
		},
		{
			name:        "truncated PNG header",
			raw:         append([]byte{}, pngSignature...),
			filename:    "trunc.png",
			contentType: "image/png",
			wantErr:     ErrCorruptImageHeader,
			wantCode:    ErrCodeCorruptImageHeader,
			wantStatus:  422,
		},
		{
			name:        "truncated JPEG header",
			raw:         []byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10},
			filename:    "trunc.jpg",
			contentType: "image/jpeg",
			wantErr:     ErrCorruptImageHeader,
			wantCode:    ErrCodeCorruptImageHeader,
			wantStatus:  422,
		},
		{
			name:        "truncated WebP RIFF container",
			raw:         []byte("RIFF\x20\x00\x00\x00WEBPVP8 "),
			filename:    "trunc.webp",
			contentType: "image/webp",
			wantErr:     ErrCorruptImageHeader,
			wantCode:    ErrCodeCorruptImageHeader,
			wantStatus:  422,
		},
		{
			name: "WebP VP8 bad start code",
			raw: makeRIFFWebP(struct {
				fourCC string
				data   []byte
			}{"VP8 ", make([]byte, 12)}),
			filename:    "corrupt_vp8.webp",
			contentType: "image/webp",
			wantErr:     ErrCorruptImageHeader,
			wantCode:    ErrCodeCorruptImageHeader,
			wantStatus:  422,
		},
		{
			name: "WebP container missing image chunk",
			raw: makeRIFFWebP(struct {
				fourCC string
				data   []byte
			}{"ICCP", make([]byte, 20)}),
			filename:    "no_image_chunk.webp",
			contentType: "image/webp",
			wantErr:     ErrCorruptImageHeader,
			wantCode:    ErrCodeCorruptImageHeader,
			wantStatus:  422,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := InspectAndValidateMapImage(tc.raw, tc.filename, tc.contentType)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("got err=%v, want %v", err, tc.wantErr)
			}
			var spErr *SpatialError
			if !errors.As(err, &spErr) {
				t.Fatalf("expected *SpatialError, got %T", err)
			}
			if spErr.Code != tc.wantCode || spErr.HTTPStatus != tc.wantStatus {
				t.Fatalf("got (%s, %d), want (%s, %d)", spErr.Code, spErr.HTTPStatus, tc.wantCode, tc.wantStatus)
			}
		})
	}
}

func TestValidateAspectRatioReplace_ExactHalfPercentBoundary(t *testing.T) {
	// 2000x1000 (AR = 2.0) -> 2010x1000 (AR = 2.01, delta = exact 0.5%) => STALE (no confirm_reset needed).
	resExact, err := ValidateAspectRatioReplace(2000, 1000, 2010, 1000)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if resExact.RequiresConfirmReset {
		t.Fatalf("exact 0.5%% delta must NOT require confirm_reset: %+v", resExact)
	}
	if math.Abs(resExact.DeltaPct-0.5) > 1e-12 {
		t.Fatalf("expected 0.5%%, got %v", resExact.DeltaPct)
	}

	// 2000x1000 -> 2011x1000 (delta = 0.55%) => requires confirm_reset=true.
	resOver, err := ValidateAspectRatioReplace(2000, 1000, 2011, 1000)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !resOver.RequiresConfirmReset {
		t.Fatalf("0.55%% delta MUST require confirm_reset: %+v", resOver)
	}

	// Same AR scaled 2x (1000x500 -> 2000x1000) => 0% delta.
	resSame, err := ValidateAspectRatioReplace(1000, 500, 2000, 1000)
	if err != nil || resSame.RequiresConfirmReset || resSame.DeltaPct != 0 {
		t.Fatalf("scaled identical AR failed: %+v, %v", resSame, err)
	}

	if _, err := ValidateAspectRatioReplace(0, 100, 100, 100); !errors.Is(err, ErrSpatialValidation) {
		t.Fatalf("zero dimension must fail, got %v", err)
	}
}
