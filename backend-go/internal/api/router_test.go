package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/api"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/auth"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/testmode"
)

func TestCORSMiddleware_HeadersAndPreflight(t *testing.T) {
	downstreamCalled := false
	handler := api.CORSMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		downstreamCalled = true
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))

	// Test normal GET request
	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if !downstreamCalled {
		t.Errorf("expected downstream handler to be called for GET")
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Errorf("expected Access-Control-Allow-Origin: *, got %q", rec.Header().Get("Access-Control-Allow-Origin"))
	}
	if rec.Header().Get("Access-Control-Allow-Methods") != "GET, POST, PUT, PATCH, DELETE, OPTIONS" {
		t.Errorf("expected Access-Control-Allow-Methods header, got %q", rec.Header().Get("Access-Control-Allow-Methods"))
	}
	if rec.Header().Get("Access-Control-Allow-Headers") != "Content-Type, Authorization, X-Requested-With, X-Idempotency-Key" {
		t.Errorf("expected Access-Control-Allow-Headers header, got %q", rec.Header().Get("Access-Control-Allow-Headers"))
	}

	// Test OPTIONS preflight
	downstreamCalled = false
	reqOpt := httptest.NewRequest(http.MethodOptions, "/test", nil)
	recOpt := httptest.NewRecorder()
	handler.ServeHTTP(recOpt, reqOpt)

	if downstreamCalled {
		t.Errorf("downstream handler MUST NOT be called for OPTIONS preflight")
	}
	if recOpt.Code != http.StatusNoContent {
		t.Errorf("expected 204 No Content for OPTIONS preflight, got %d", recOpt.Code)
	}
}

func TestBuildServeMux_NilDependencies_HealthCheck(t *testing.T) {
	mux := api.BuildServeMux(nil, 5*time.Minute, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	if mux == nil {
		t.Fatal("expected non-nil ServeMux")
	}

	// /healthz and /api/v1/health should work unauthenticated even with all optional dependencies nil
	for _, healthPath := range []string{"/healthz", "/api/v1/health"} {
		req := httptest.NewRequest(http.MethodGet, healthPath, nil)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Errorf("expected 200 OK for %s, got %d", healthPath, rec.Code)
		}
	}

	// Unauthenticated request under /api/v1/ with nil jwtService returns 401 Unauthorized
	reqAPI := httptest.NewRequest(http.MethodGet, "/api/v1/gateways", nil)
	recAPI := httptest.NewRecorder()
	mux.ServeHTTP(recAPI, reqAPI)

	if recAPI.Code != http.StatusUnauthorized {
		t.Errorf("expected 401 for /api/v1/gateways, got %d", recAPI.Code)
	}
	if recAPI.Header().Get("WWW-Authenticate") != `Bearer error="invalid_token"` {
		t.Errorf("expected WWW-Authenticate header, got %q", recAPI.Header().Get("WWW-Authenticate"))
	}

	var errResp map[string]string
	if err := json.Unmarshal(recAPI.Body.Bytes(), &errResp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if errResp["error"] != "UNAUTHORIZED" {
		t.Errorf("expected error UNAUTHORIZED, got %q", errResp["error"])
	}

	// Preflight OPTIONS on /api/v1/ returns 204
	reqPreflight := httptest.NewRequest(http.MethodOptions, "/api/v1/gateways", nil)
	recPreflight := httptest.NewRecorder()
	mux.ServeHTTP(recPreflight, reqPreflight)

	if recPreflight.Code != http.StatusNoContent {
		t.Errorf("expected 204 for OPTIONS /api/v1/gateways, got %d", recPreflight.Code)
	}
}

func TestBuildServeMux_JWTAuthenticatorExtraction(t *testing.T) {
	jwtSecret := "test-secret-key-minimum-32-bytes!!"
	jwtService, err := auth.NewJWTService([]byte(jwtSecret))
	if err != nil {
		t.Fatalf("failed to create JWT service: %v", err)
	}

	jwtAuth := api.NewJWTAuthenticator(jwtService)
	// Pass nil jwtService but pass jwtAuth in authenticators slice -> should extract jwtService
	mux := api.BuildServeMux(nil, 5*time.Minute, nil, nil, nil, nil, nil, nil, nil, nil, nil, jwtAuth)
	if mux == nil {
		t.Fatal("expected non-nil ServeMux")
	}

	// OPTIONS preflight on /api/v1/ should succeed
	reqPreflight := httptest.NewRequest(http.MethodOptions, "/api/v1/test", nil)
	recPreflight := httptest.NewRecorder()
	mux.ServeHTTP(recPreflight, reqPreflight)
	if recPreflight.Code != http.StatusNoContent {
		t.Errorf("expected 204 for OPTIONS, got %d", recPreflight.Code)
	}
}

func TestBuildServeMuxWithTestMode_AuthMiddlewareAndRBAC(t *testing.T) {
	jwtService, err := auth.NewJWTService([]byte("test-secret-key-minimum-32-bytes!!"))
	if err != nil {
		t.Fatalf("failed to create JWT service: %v", err)
	}
	jwtAuth := api.NewJWTAuthenticator(jwtService)
	tracker := testmode.NewSessionTracker()
	pub := &stubTestModePublisher{}
	testModeHandler := api.NewTestModeHandler(tracker, pub, jwtAuth)
	testModeHandler.SetNodeResolver(newStubTestModeNodeResolver(
		storage.NodeGatewayPair{GatewayID: "gw01", NodeID: 1},
	))

	mux := api.BuildServeMuxWithTestMode(nil, 5*time.Minute, nil, nil, nil, nil, nil, nil, nil, nil, testModeHandler, jwtService, jwtAuth)

	adminToken, err := jwtService.GenerateToken(&auth.User{ID: "u-admin", Username: "admin", Role: auth.RoleAdmin}, time.Hour)
	if err != nil {
		t.Fatalf("generate admin token: %v", err)
	}
	operatorToken, err := jwtService.GenerateToken(&auth.User{ID: "u-op", Username: "operator01", Role: auth.RoleOperator}, time.Hour)
	if err != nil {
		t.Fatalf("generate operator token: %v", err)
	}
	viewerToken, err := jwtService.GenerateToken(&auth.User{ID: "u-view", Username: "viewer01", Role: auth.RoleViewer}, time.Hour)
	if err != nil {
		t.Fatalf("generate viewer token: %v", err)
	}

	// 1. No JWT -> 401 on status, start, and stop
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/v1/admin/test-mode/status", ""},
		{http.MethodPost, "/api/v1/admin/test-mode/start", `{"nodes":[{"gateway_id":"gw01","node_id":1}]}`},
		{http.MethodPost, "/api/v1/admin/test-mode/stop", ""},
	} {
		req := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(tc.body))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s without token: expected 401, got %d", tc.method, tc.path, rec.Code)
		}
	}

	// 2. OPERATOR & VIEWER -> 403 on status, start, and stop
	for _, tok := range []string{operatorToken, viewerToken} {
		reqStatus := httptest.NewRequest(http.MethodGet, "/api/v1/admin/test-mode/status", nil)
		reqStatus.Header.Set("Authorization", "Bearer "+tok)
		recStatus := httptest.NewRecorder()
		mux.ServeHTTP(recStatus, reqStatus)
		if recStatus.Code != http.StatusForbidden {
			t.Errorf("GET status non-admin: expected 403, got %d", recStatus.Code)
		}

		reqStart := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
			bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1}]}`))
		reqStart.Header.Set("Authorization", "Bearer "+tok)
		recStart := httptest.NewRecorder()
		mux.ServeHTTP(recStart, reqStart)
		if recStart.Code != http.StatusForbidden {
			t.Errorf("POST start non-admin: expected 403, got %d", recStart.Code)
		}

		reqStop := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/stop", nil)
		reqStop.Header.Set("Authorization", "Bearer "+tok)
		recStop := httptest.NewRecorder()
		mux.ServeHTTP(recStop, reqStop)
		if recStop.Code != http.StatusForbidden {
			t.Errorf("POST stop non-admin: expected 403, got %d", recStop.Code)
		}
	}

	// 3. ADMIN -> 409 on stop when IDLE, 200 on status (IDLE), 200 on start (RUNNING), 200 on stop (COMPLETED), 409 on 2nd stop
	reqAdminStopIdle := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/stop", nil)
	reqAdminStopIdle.Header.Set("Authorization", "Bearer "+adminToken)
	reqAdminStopIdle.Header.Set("X-Request-Id", "req-router-stop-idle")
	recAdminStopIdle := httptest.NewRecorder()
	mux.ServeHTTP(recAdminStopIdle, reqAdminStopIdle)
	assertOpenAPIErrorResponse(t, recAdminStopIdle, http.StatusConflict, "NO_ACTIVE_SESSION", "req-router-stop-idle")

	reqAdminStatus := httptest.NewRequest(http.MethodGet, "/api/v1/admin/test-mode/status", nil)
	reqAdminStatus.Header.Set("Authorization", "Bearer "+adminToken)
	recAdminStatus := httptest.NewRecorder()
	mux.ServeHTTP(recAdminStatus, reqAdminStatus)
	if recAdminStatus.Code != http.StatusOK {
		t.Fatalf("ADMIN GET status: expected 200, got %d (%s)", recAdminStatus.Code, recAdminStatus.Body.String())
	}

	reqAdminStart := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
		bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1}]}`))
	reqAdminStart.Header.Set("Authorization", "Bearer "+adminToken)
	recAdminStart := httptest.NewRecorder()
	mux.ServeHTTP(recAdminStart, reqAdminStart)
	if recAdminStart.Code != http.StatusOK {
		t.Fatalf("ADMIN POST start: expected 200, got %d (%s)", recAdminStart.Code, recAdminStart.Body.String())
	}

	reqAdminStop := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/stop", nil)
	reqAdminStop.Header.Set("Authorization", "Bearer "+adminToken)
	recAdminStop := httptest.NewRecorder()
	mux.ServeHTTP(recAdminStop, reqAdminStop)
	if recAdminStop.Code != http.StatusOK {
		t.Fatalf("ADMIN POST stop while RUNNING: expected 200, got %d (%s)", recAdminStop.Code, recAdminStop.Body.String())
	}
	var stopSnap testmode.StatusSnapshot
	if err := json.Unmarshal(recAdminStop.Body.Bytes(), &stopSnap); err != nil {
		t.Fatalf("decode stop snapshot: %v", err)
	}
	if stopSnap.Status != testmode.StatusCompleted || stopSnap.RemainingSeconds != 0 {
		t.Errorf("expected COMPLETED with 0s remaining, got status=%q rem=%d", stopSnap.Status, stopSnap.RemainingSeconds)
	}

	reqAdminStopAgain := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/stop", nil)
	reqAdminStopAgain.Header.Set("Authorization", "Bearer "+adminToken)
	reqAdminStopAgain.Header.Set("X-Request-Id", "req-router-stop-again")
	recAdminStopAgain := httptest.NewRecorder()
	mux.ServeHTTP(recAdminStopAgain, reqAdminStopAgain)
	assertOpenAPIErrorResponse(t, recAdminStopAgain, http.StatusConflict, "NO_ACTIVE_SESSION", "req-router-stop-again")
}

func TestBuildServeMuxWithSpatial_MountsProtectedSpatialRoutes(t *testing.T) {
	jwtSecret := "router-spatial-jwt-secret-minimum-32-bytes!"
	jwtService, err := auth.NewJWTService([]byte(jwtSecret))
	if err != nil {
		t.Fatalf("create jwt service: %v", err)
	}
	jwtAuth := api.NewJWTAuthenticator(jwtService)
	spatialHandler := api.NewSpatialHandler(&stubSpatialRepo{}, t.TempDir(), jwtAuth)

	mux := api.BuildServeMuxWithSpatial(
		nil, 5*time.Minute, nil, nil, nil, nil, nil, nil, nil, nil, nil, spatialHandler, jwtService, jwtAuth,
	)

	// Unauthenticated GET /api/v1/maps -> 401
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/v1/maps", nil)
	recUnauth := httptest.NewRecorder()
	mux.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated GET /api/v1/maps got %d, want 401", recUnauth.Code)
	}

	// Authenticated VIEWER GET /api/v1/maps -> 200
	viewerTok, err := jwtService.GenerateToken(&auth.User{ID: "u-v", Username: "viewer01", Role: auth.RoleViewer}, time.Hour)
	if err != nil {
		t.Fatalf("generate viewer token: %v", err)
	}
	reqViewer := httptest.NewRequest(http.MethodGet, "/api/v1/maps", nil)
	reqViewer.Header.Set("Authorization", "Bearer "+viewerTok)
	recViewer := httptest.NewRecorder()
	mux.ServeHTTP(recViewer, reqViewer)
	if recViewer.Code != http.StatusOK {
		t.Fatalf("VIEWER GET /api/v1/maps got %d (%s), want 200", recViewer.Code, recViewer.Body.String())
	}

	// Authenticated VIEWER DELETE /api/v1/maps/1 -> 403
	reqDel := httptest.NewRequest(http.MethodDelete, "/api/v1/maps/1", nil)
	reqDel.Header.Set("Authorization", "Bearer "+viewerTok)
	recDel := httptest.NewRecorder()
	mux.ServeHTTP(recDel, reqDel)
	if recDel.Code != http.StatusForbidden {
		t.Fatalf("VIEWER DELETE /api/v1/maps/1 got %d, want 403", recDel.Code)
	}
}
