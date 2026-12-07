package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/api"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

type stubSpatialRepo struct {
	maps                []domain.SpatialMap
	createErr           error
	createdMap          domain.SpatialMap
	lastCreateParams    storage.CreateSpatialMapParams
	imageInfo           storage.SpatialMapImageInfo
	imageInfoErr        error
	workspace           domain.SpatialMapWorkspace
	workspaceErr        error
	updateMapRes        domain.SpatialMap
	updateMapErr        error
	replaceRes          storage.ReplaceSpatialMapImageResult
	replaceErr          error
	deleteMapRes        storage.DeleteSpatialMapResult
	deleteMapErr        error
	calRes              domain.SpatialMap
	calErr              error
	zones               []domain.SpatialZone
	zoneMutRes          storage.SpatialZoneMutationResult
	zoneMutErr          error
	zoneDelRes          storage.SpatialZoneDeleteResult
	zoneDelErr          error
	placementsRes       storage.SpatialPlacementsResult
	gwPlacementRes      domain.GatewayPlacement
	gwPlacementErr      error
	gwDeleteRes         storage.DeleteGatewayPlacementResult
	gwDeleteErr         error
	nodePlacementRes    domain.NodePlacement
	nodePlacementErr    error
	nodeDeleteErr       error
	lastNodeUpsert      storage.UpsertNodePlacementParams
	lastGWUpsert        storage.UpsertGatewayPlacementParams
	lastDeleteMapForce  bool
	lastDeleteGWForce   bool
	lastReplaceConfirm  bool
	lastReplaceExpected int64
}

func (s *stubSpatialRepo) ListMaps(ctx context.Context, statusFilter *domain.SpatialMapStatus) ([]domain.SpatialMap, error) {
	return s.maps, nil
}
func (s *stubSpatialRepo) CreateMap(ctx context.Context, params storage.CreateSpatialMapParams) (domain.SpatialMap, error) {
	s.lastCreateParams = params
	if s.createErr != nil {
		return domain.SpatialMap{}, s.createErr
	}
	res := s.createdMap
	if res.MapID == "" {
		res = domain.SpatialMap{
			ID:                1,
			MapID:             "1",
			Name:              params.Name,
			Description:       params.Description,
			Status:            domain.SpatialMapStatusActive,
			ImageRelPath:      params.ImageRelPath,
			ImageMIMEType:     params.ImageMIMEType,
			ImageWidthPx:      params.ImageWidthPx,
			ImageHeightPx:     params.ImageHeightPx,
			AspectRatio:       float64(params.ImageWidthPx) / float64(params.ImageHeightPx),
			ImageSizeBytes:    params.ImageSizeBytes,
			ImageSHA256:       params.ImageSHA256,
			ImageURL:          "/api/v1/maps/1/image",
			CalibrationStatus: domain.SpatialCalibrationStatusUnconfigured,
			Revision:          1,
			CreatedAt:         time.Now().UTC(),
			UpdatedAt:         time.Now().UTC(),
		}
	}
	return res, nil
}
func (s *stubSpatialRepo) GetMapImageInfo(ctx context.Context, mapID int64) (storage.SpatialMapImageInfo, error) {
	return s.imageInfo, s.imageInfoErr
}
func (s *stubSpatialRepo) GetMapWorkspace(ctx context.Context, mapID int64) (domain.SpatialMapWorkspace, error) {
	return s.workspace, s.workspaceErr
}
func (s *stubSpatialRepo) UpdateMapMetadataAndStatus(ctx context.Context, params storage.UpdateSpatialMapParams) (domain.SpatialMap, error) {
	return s.updateMapRes, s.updateMapErr
}
func (s *stubSpatialRepo) ReplaceMapImage(ctx context.Context, params storage.ReplaceSpatialMapImageParams) (storage.ReplaceSpatialMapImageResult, error) {
	s.lastReplaceConfirm = params.ConfirmReset
	s.lastReplaceExpected = params.ExpectedRevision
	return s.replaceRes, s.replaceErr
}
func (s *stubSpatialRepo) DeleteMap(ctx context.Context, mapID int64, forceUnassign bool, expectedRevision *int64) (storage.DeleteSpatialMapResult, error) {
	s.lastDeleteMapForce = forceUnassign
	return s.deleteMapRes, s.deleteMapErr
}
func (s *stubSpatialRepo) UpsertCalibration(ctx context.Context, mapID int64, pointA, pointB domain.NormalizedPoint, realDistanceM float64, expectedRevision int64) (domain.SpatialMap, error) {
	return s.calRes, s.calErr
}
func (s *stubSpatialRepo) ResetCalibration(ctx context.Context, mapID int64, expectedRevision *int64) (domain.SpatialMap, error) {
	return s.calRes, s.calErr
}
func (s *stubSpatialRepo) ListZones(ctx context.Context, mapID int64) ([]domain.SpatialZone, error) {
	return s.zones, nil
}
func (s *stubSpatialRepo) CreateZone(ctx context.Context, params storage.UpsertZoneParams) (storage.SpatialZoneMutationResult, error) {
	return s.zoneMutRes, s.zoneMutErr
}
func (s *stubSpatialRepo) UpdateZone(ctx context.Context, params storage.UpsertZoneParams) (storage.SpatialZoneMutationResult, error) {
	return s.zoneMutRes, s.zoneMutErr
}
func (s *stubSpatialRepo) DeleteZone(ctx context.Context, mapID int64, zoneID int64, expectedRevision *int64) (storage.SpatialZoneDeleteResult, error) {
	return s.zoneDelRes, s.zoneDelErr
}
func (s *stubSpatialRepo) ListPlacements(ctx context.Context, mapID *int64) (storage.SpatialPlacementsResult, error) {
	return s.placementsRes, nil
}
func (s *stubSpatialRepo) UpsertGatewayPlacement(ctx context.Context, params storage.UpsertGatewayPlacementParams) (domain.GatewayPlacement, error) {
	s.lastGWUpsert = params
	return s.gwPlacementRes, s.gwPlacementErr
}
func (s *stubSpatialRepo) DeleteGatewayPlacement(ctx context.Context, gatewayID string, forceUnassignNodes bool, expectedRevision *int64) (storage.DeleteGatewayPlacementResult, error) {
	s.lastDeleteGWForce = forceUnassignNodes
	return s.gwDeleteRes, s.gwDeleteErr
}
func (s *stubSpatialRepo) UpsertNodePlacement(ctx context.Context, params storage.UpsertNodePlacementParams) (domain.NodePlacement, error) {
	s.lastNodeUpsert = params
	return s.nodePlacementRes, s.nodePlacementErr
}
func (s *stubSpatialRepo) DeleteNodePlacement(ctx context.Context, gatewayID string, nodeID int, expectedRevision *int64) error {
	return s.nodeDeleteErr
}

func makeSmallPNGBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 10, G: 20, B: 30, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	return buf.Bytes()
}

func makeMultipartMapRequest(t *testing.T, method, target, filename, contentType string, fileBytes []byte, fields map[string]string, token string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for k, v := range fields {
		if err := mw.WriteField(k, v); err != nil {
			t.Fatalf("WriteField %s: %v", k, err)
		}
	}
	h := make(textproto.MIMEHeader)
	h.Set("Content-Disposition", `form-data; name="file"; filename="`+filename+`"`)
	if contentType != "" {
		h.Set("Content-Type", contentType)
	}
	part, err := mw.CreatePart(h)
	if err != nil {
		t.Fatalf("CreatePart: %v", err)
	}
	if _, err := part.Write(fileBytes); err != nil {
		t.Fatalf("Write file part: %v", err)
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("Close multipart writer: %v", err)
	}

	req := httptest.NewRequest(method, target, &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	return req
}

func TestSpatialHandler_RBACMatrix_DEC_R0_07(t *testing.T) {
	mapDir := t.TempDir()
	repo := &stubSpatialRepo{
		workspace:      domain.SpatialMapWorkspace{Map: domain.SpatialMap{MapID: "1"}},
		updateMapRes:   domain.SpatialMap{MapID: "1", Revision: 2},
		calRes:         domain.SpatialMap{MapID: "1", CalibrationStatus: domain.SpatialCalibrationStatusValid},
		zoneMutRes:     storage.SpatialZoneMutationResult{Zone: domain.SpatialZone{ZoneID: "1", MapID: "1"}},
		zoneDelRes:     storage.SpatialZoneDeleteResult{ZoneID: "1", Status: "DELETED"},
		gwPlacementRes: domain.GatewayPlacement{GatewayID: "GW-01", MapID: "1", PlacementState: domain.PlacementStateUnplaced},
		nodePlacementRes: domain.NodePlacement{
			GatewayID: "GW-01", NodeID: 1, MapID: "1", DeviceMAC: "aabbccddeeff", PlacementState: domain.PlacementStateUnplaced,
		},
		deleteMapRes: storage.DeleteSpatialMapResult{MapID: "1"},
	}
	staticAuth := api.NewStaticAuthenticator(map[string]api.Role{
		"tok-admin":    api.RoleAdmin,
		"tok-operator": api.RoleOperator,
		"tok-viewer":   api.RoleViewer,
	})
	handler := api.NewSpatialHandler(repo, mapDir, staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	adminOnlyRoutes := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodDelete, "/api/v1/maps/1", ""},
		{http.MethodPut, "/api/v1/spatial/gateways/GW-01/placement", `{"map_id":"1","x_norm":null,"y_norm":null}`},
		{http.MethodDelete, "/api/v1/spatial/gateways/GW-01/placement", ""},
	}
	for _, rt := range adminOnlyRoutes {
		// Unauthenticated -> 401
		req401 := httptest.NewRequest(rt.method, rt.path, strings.NewReader(rt.body))
		rec401 := httptest.NewRecorder()
		mux.ServeHTTP(rec401, req401)
		if rec401.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s unauth: got %d, want 401", rt.method, rt.path, rec401.Code)
		}

		// VIEWER & OPERATOR -> 403
		for _, tok := range []string{"tok-viewer", "tok-operator"} {
			req403 := httptest.NewRequest(rt.method, rt.path, strings.NewReader(rt.body))
			req403.Header.Set("Authorization", "Bearer "+tok)
			rec403 := httptest.NewRecorder()
			mux.ServeHTTP(rec403, req403)
			if rec403.Code != http.StatusForbidden {
				t.Fatalf("%s %s (%s): got %d, want 403", rt.method, rt.path, tok, rec403.Code)
			}
		}

		// ADMIN -> 200
		req200 := httptest.NewRequest(rt.method, rt.path, strings.NewReader(rt.body))
		req200.Header.Set("Authorization", "Bearer tok-admin")
		rec200 := httptest.NewRecorder()
		mux.ServeHTTP(rec200, req200)
		if rec200.Code != http.StatusOK {
			t.Fatalf("%s %s (ADMIN): got %d (%s), want 200", rt.method, rt.path, rec200.Code, rec200.Body.String())
		}
	}

	// Operational write routes: VIEWER -> 403, OPERATOR -> 200/201
	opWriteRoutes := []struct {
		method   string
		path     string
		body     string
		wantCode int
	}{
		{http.MethodPatch, "/api/v1/maps/1", `{"expected_revision":1,"name":"Updated"}`, http.StatusOK},
		{http.MethodPut, "/api/v1/maps/1/calibration", `{"point_a":{"x_norm":0.1,"y_norm":0.1},"point_b":{"x_norm":0.5,"y_norm":0.1},"real_distance_m":50,"expected_revision":1}`, http.StatusOK},
		{http.MethodDelete, "/api/v1/maps/1/calibration", "", http.StatusOK},
		{http.MethodPost, "/api/v1/maps/1/zones", `{"name":"Z1","kind":"RECTANGLE","color":"#2563EB","vertices":[{"x_norm":0.1,"y_norm":0.1},{"x_norm":0.4,"y_norm":0.1},{"x_norm":0.4,"y_norm":0.4},{"x_norm":0.1,"y_norm":0.4}]}`, http.StatusCreated},
		{http.MethodPut, "/api/v1/maps/1/zones/1", `{"name":"Z1","kind":"RECTANGLE","color":"#2563EB","vertices":[{"x_norm":0.1,"y_norm":0.1},{"x_norm":0.4,"y_norm":0.1},{"x_norm":0.4,"y_norm":0.4},{"x_norm":0.1,"y_norm":0.4}],"expected_revision":1}`, http.StatusOK},
		{http.MethodDelete, "/api/v1/maps/1/zones/1", "", http.StatusOK},
		{http.MethodPut, "/api/v1/spatial/nodes/GW-01/1/placement", `{"map_id":"1","x_norm":null,"y_norm":null}`, http.StatusOK},
		{http.MethodDelete, "/api/v1/spatial/nodes/GW-01/1/placement", "", http.StatusOK},
	}
	for _, rt := range opWriteRoutes {
		reqV := httptest.NewRequest(rt.method, rt.path, strings.NewReader(rt.body))
		reqV.Header.Set("Authorization", "Bearer tok-viewer")
		recV := httptest.NewRecorder()
		mux.ServeHTTP(recV, reqV)
		if recV.Code != http.StatusForbidden {
			t.Fatalf("%s %s VIEWER: got %d, want 403", rt.method, rt.path, recV.Code)
		}

		reqO := httptest.NewRequest(rt.method, rt.path, strings.NewReader(rt.body))
		reqO.Header.Set("Authorization", "Bearer tok-operator")
		recO := httptest.NewRecorder()
		mux.ServeHTTP(recO, reqO)
		if recO.Code != rt.wantCode {
			t.Fatalf("%s %s OPERATOR: got %d (%s), want %d", rt.method, rt.path, recO.Code, recO.Body.String(), rt.wantCode)
		}
	}

	// Read routes: VIEWER -> 200
	for _, path := range []string{"/api/v1/maps", "/api/v1/maps/1", "/api/v1/maps/1/zones", "/api/v1/spatial/placements"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Authorization", "Bearer tok-viewer")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s VIEWER: got %d (%s), want 200", path, rec.Code, rec.Body.String())
		}
	}
}

func TestSpatialHandler_UploadServeReplaceDeleteImage_AtomicAndSecurityHeaders(t *testing.T) {
	mapDir := t.TempDir()
	pngBytes := makeSmallPNGBytes(t, 400, 200)
	repo := &stubSpatialRepo{}
	staticAuth := api.NewStaticAuthenticator(map[string]api.Role{
		"tok-admin":    api.RoleAdmin,
		"tok-operator": api.RoleOperator,
		"tok-viewer":   api.RoleViewer,
	})
	handler := api.NewSpatialHandler(repo, mapDir, staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// 1. SVG disguised as PNG -> 415 SVG_FORBIDDEN and 0 files written to disk.
	svgReq := makeMultipartMapRequest(t, http.MethodPost, "/api/v1/maps", "../../evil.png", "image/png",
		[]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`),
		map[string]string{"name": "Evil"}, "tok-operator")
	svgRec := httptest.NewRecorder()
	mux.ServeHTTP(svgRec, svgReq)
	if svgRec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("SVG upload got %d (%s), want 415", svgRec.Code, svgRec.Body.String())
	}
	var errEnv map[string]any
	if err := json.Unmarshal(svgRec.Body.Bytes(), &errEnv); err != nil || errEnv["code"] != domain.ErrCodeSVGForbidden || errEnv["request_id"] == "" {
		t.Fatalf("expected OpenAPI Error envelope with SVG_FORBIDDEN, got %s", svgRec.Body.String())
	}
	if entries, _ := os.ReadDir(mapDir); len(entries) != 0 {
		t.Fatalf("expected 0 files in mapDir after rejected SVG, found %d", len(entries))
	}

	// 2. DB error on CreateMap cleans up newly persisted image (zero orphan files).
	repo.createErr = errors.New("simulated db failure")
	failReq := makeMultipartMapRequest(t, http.MethodPost, "/api/v1/maps", "floor.png", "image/png",
		pngBytes, map[string]string{"name": "Floor Fail"}, "tok-operator")
	failRec := httptest.NewRecorder()
	mux.ServeHTTP(failRec, failReq)
	if failRec.Code != http.StatusInternalServerError {
		t.Fatalf("DB failure expected 500, got %d", failRec.Code)
	}
	if entries, _ := os.ReadDir(mapDir); len(entries) != 0 {
		t.Fatalf("expected orphan image cleaned up on DB rollback, found %d files", len(entries))
	}
	repo.createErr = nil

	// 3. Valid upload persists server-owned filename (ignoring ../../ traversal filename) and returns 201.
	okReq := makeMultipartMapRequest(t, http.MethodPost, "/api/v1/maps", "../../traversal_attempt.png", "image/png",
		pngBytes, map[string]string{"name": "Floor 1", "description": "Main"}, "tok-operator")
	okRec := httptest.NewRecorder()
	mux.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusCreated {
		t.Fatalf("valid map create got %d (%s), want 201", okRec.Code, okRec.Body.String())
	}
	firstRelPath := repo.lastCreateParams.ImageRelPath
	if strings.Contains(firstRelPath, "..") || !strings.HasPrefix(firstRelPath, "map_") || !strings.HasSuffix(firstRelPath, ".png") {
		t.Fatalf("expected safe server-owned filename, got %q", firstRelPath)
	}

	// 4. GET /api/v1/maps/1/image returns exact bytes + CSP + nosniff + ETag, and 304 on If-None-Match.
	repo.imageInfo = storage.SpatialMapImageInfo{
		MapID:          1,
		ImageRelPath:   firstRelPath,
		ImageMIMEType:  "image/png",
		ImageSHA256:    repo.lastCreateParams.ImageSHA256,
		ImageSizeBytes: int64(len(pngBytes)),
	}
	getImgReq := httptest.NewRequest(http.MethodGet, "/api/v1/maps/1/image", nil)
	getImgReq.Header.Set("Authorization", "Bearer tok-viewer")
	getImgRec := httptest.NewRecorder()
	mux.ServeHTTP(getImgRec, getImgReq)
	if getImgRec.Code != http.StatusOK {
		t.Fatalf("GET image got %d, want 200", getImgRec.Code)
	}
	if !bytes.Equal(getImgRec.Body.Bytes(), pngBytes) {
		t.Fatalf("GET image byte parity mismatch")
	}
	if got := getImgRec.Header().Get("Content-Security-Policy"); got != "default-src 'none'; img-src 'self'; sandbox" {
		t.Fatalf("unexpected CSP header: %q", got)
	}
	if got := getImgRec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("unexpected nosniff header: %q", got)
	}
	etag := getImgRec.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected ETag header")
	}

	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/maps/1/image", nil)
	req304.Header.Set("Authorization", "Bearer tok-viewer")
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	mux.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("If-None-Match got %d, want 304", rec304.Code)
	}

	// 5. Replace image: OPERATOR forbidden (403); ADMIN succeeds and removes old image post-commit.
	opReplaceReq := makeMultipartMapRequest(t, http.MethodPost, "/api/v1/maps/1/image", "v2.png", "image/png",
		pngBytes, map[string]string{"expected_revision": "1"}, "tok-operator")
	opReplaceRec := httptest.NewRecorder()
	mux.ServeHTTP(opReplaceRec, opReplaceReq)
	if opReplaceRec.Code != http.StatusForbidden {
		t.Fatalf("OPERATOR replace image got %d, want 403", opReplaceRec.Code)
	}

	repo.replaceRes = storage.ReplaceSpatialMapImageResult{
		Map:             domain.SpatialMap{MapID: "1", Revision: 2, CalibrationStatus: domain.SpatialCalibrationStatusStale},
		OldImageRelPath: firstRelPath,
	}
	adminReplaceReq := makeMultipartMapRequest(t, http.MethodPost, "/api/v1/maps/1/image", "v2.png", "image/png",
		pngBytes, map[string]string{"expected_revision": "1", "confirm_reset": "true"}, "tok-admin")
	adminReplaceRec := httptest.NewRecorder()
	mux.ServeHTTP(adminReplaceRec, adminReplaceReq)
	if adminReplaceRec.Code != http.StatusOK {
		t.Fatalf("ADMIN replace image got %d (%s), want 200", adminReplaceRec.Code, adminReplaceRec.Body.String())
	}
	if _, err := os.Stat(filepath.Join(mapDir, firstRelPath)); !os.IsNotExist(err) {
		t.Fatalf("expected old image %q deleted post-commit, stat err=%v", firstRelPath, err)
	}
}

func TestSpatialHandler_UnknownJSONFieldsAndCoMap409Envelope(t *testing.T) {
	repo := &stubSpatialRepo{
		nodePlacementErr: domain.NewSpatialError(
			domain.ErrNodeMapMismatchWithGateway,
			domain.ErrCodeNodeMapMismatchWithGateway,
			409,
			domain.ErrNodeMapMismatchWithGateway.Error(),
			map[string]any{"gateway_map_id": "1", "requested_map_id": "2"},
		),
	}
	staticAuth := api.NewStaticAuthenticator(map[string]api.Role{"tok-op": api.RoleOperator})
	handler := api.NewSpatialHandler(repo, t.TempDir(), staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// Unknown JSON member rejected fail-closed with 400 BAD_REQUEST via jsonboundary.DecodeObject.
	reqBad := httptest.NewRequest(http.MethodPut, "/api/v1/spatial/nodes/GW-01/12/placement",
		strings.NewReader(`{"map_id":"2","x_norm":0.5,"y_norm":0.5,"sneaky_field":true}`))
	reqBad.Header.Set("Authorization", "Bearer tok-op")
	recBad := httptest.NewRecorder()
	mux.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("unknown JSON member got %d, want 400", recBad.Code)
	}

	// Co-Map 409 conflict returns exact OpenAPI Error envelope.
	req409 := httptest.NewRequest(http.MethodPut, "/api/v1/spatial/nodes/GW-01/12/placement",
		strings.NewReader(`{"map_id":"2","x_norm":0.5,"y_norm":0.5}`))
	req409.Header.Set("Authorization", "Bearer tok-op")
	req409.Header.Set("X-Request-ID", "req-comap-409")
	rec409 := httptest.NewRecorder()
	mux.ServeHTTP(rec409, req409)
	if rec409.Code != http.StatusConflict {
		t.Fatalf("Co-Map conflict got %d, want 409", rec409.Code)
	}
	var env map[string]any
	if err := json.Unmarshal(rec409.Body.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal error envelope: %v", err)
	}
	if env["code"] != domain.ErrCodeNodeMapMismatchWithGateway || env["request_id"] != "req-comap-409" {
		t.Fatalf("unexpected 409 error envelope: %+v", env)
	}
}
