package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/api"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/mqtt"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/testmode"
)

type stubTestModePublisher struct {
	mu        sync.Mutex
	published []string
	failOnGW  map[string]error
}

func (p *stubTestModePublisher) PublishTestMode(_ context.Context, gatewayID string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err, exists := p.failOnGW[gatewayID]; exists {
		return err
	}
	p.published = append(p.published, gatewayID)
	return nil
}

func (p *stubTestModePublisher) Published() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]string, len(p.published))
	copy(out, p.published)
	return out
}

type stubTestModeNodeResolver struct {
	mu              sync.Mutex
	registered      map[storage.NodeGatewayPair]struct{}
	err             error
	calls           int
	lastTargets     []storage.NodeGatewayPair
	lastHadDeadline bool
}

func newStubTestModeNodeResolver(pairs ...storage.NodeGatewayPair) *stubTestModeNodeResolver {
	reg := make(map[storage.NodeGatewayPair]struct{}, len(pairs))
	for _, p := range pairs {
		reg[p] = struct{}{}
	}
	return &stubTestModeNodeResolver{registered: reg}
}

func (r *stubTestModeNodeResolver) ResolveNodeGateways(ctx context.Context, targets []storage.NodeGatewayPair) ([]storage.NodeGatewayPair, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls++
	_, r.lastHadDeadline = ctx.Deadline()
	r.lastTargets = append([]storage.NodeGatewayPair(nil), targets...)
	if r.err != nil {
		return nil, r.err
	}
	matched := make([]storage.NodeGatewayPair, 0, len(targets))
	for _, t := range targets {
		if _, ok := r.registered[t]; ok {
			matched = append(matched, t)
		}
	}
	return matched, nil
}

func (r *stubTestModeNodeResolver) Calls() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.calls
}

func (r *stubTestModeNodeResolver) LastHadDeadline() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.lastHadDeadline
}

func (r *stubTestModeNodeResolver) LastTargets() []storage.NodeGatewayPair {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]storage.NodeGatewayPair(nil), r.lastTargets...)
}

func newTestModeTestAuth() api.Authenticator {
	return api.NewStaticAuthenticator(map[string]api.Role{
		"admin-token":    api.RoleAdmin,
		"operator-token": api.RoleOperator,
		"viewer-token":   api.RoleViewer,
	})
}

func newTestModeMuxWithResolver(tracker *testmode.SessionTracker, pub api.TestModePublisher, resolver api.TestModeNodeResolver) *http.ServeMux {
	mux := http.NewServeMux()
	h := api.NewTestModeHandler(tracker, pub, newTestModeTestAuth())
	h.SetNodeResolver(resolver)
	h.RegisterRoutes(mux)
	return mux
}

func newTestModeMux(tracker *testmode.SessionTracker, pub api.TestModePublisher) *http.ServeMux {
	resolver := newStubTestModeNodeResolver(
		storage.NodeGatewayPair{GatewayID: "gw01", NodeID: 1},
		storage.NodeGatewayPair{GatewayID: "gw01", NodeID: 2},
		storage.NodeGatewayPair{GatewayID: "gw02", NodeID: 2},
		storage.NodeGatewayPair{GatewayID: "gw02", NodeID: 3},
	)
	return newTestModeMuxWithResolver(tracker, pub, resolver)
}

func assertOpenAPIErrorResponse(t *testing.T, rec *httptest.ResponseRecorder, wantStatus int, wantCode string, wantRequestID string) {
	t.Helper()
	if rec.Code != wantStatus {
		t.Fatalf("expected HTTP %d, got %d (%s)", wantStatus, rec.Code, rec.Body.String())
	}
	var raw map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode error body %q: %v", rec.Body.String(), err)
	}
	if _, hasLegacyError := raw["error"]; hasLegacyError {
		t.Errorf("error payload must not contain legacy 'error' key, got %v", raw)
	}
	if len(raw) != 3 {
		t.Errorf("expected exactly 3 OpenAPI Error keys (code, message, request_id), got %d: %v", len(raw), raw)
	}
	if gotCode, ok := raw["code"].(string); !ok || gotCode != wantCode {
		t.Errorf("expected code=%q, got %#v", wantCode, raw["code"])
	}
	if gotMsg, ok := raw["message"].(string); !ok || strings.TrimSpace(gotMsg) == "" {
		t.Errorf("expected non-empty message string, got %#v", raw["message"])
	}
	gotReqID, ok := raw["request_id"].(string)
	if !ok || strings.TrimSpace(gotReqID) == "" {
		t.Errorf("expected non-empty request_id string, got %#v", raw["request_id"])
	}
	if wantRequestID != "" && gotReqID != wantRequestID {
		t.Errorf("expected request_id=%q, got %q", wantRequestID, gotReqID)
	}
}

func TestTestModeHandler_RBAC_UnauthorizedAndForbidden(t *testing.T) {
	mux := newTestModeMux(testmode.NewSessionTracker(), &stubTestModePublisher{})

	endpoints := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/v1/admin/test-mode/start", `{"nodes":[{"gateway_id":"gw01","node_id":1}]}`},
		{http.MethodPost, "/api/v1/admin/test-mode/stop", ""},
		{http.MethodGet, "/api/v1/admin/test-mode/status", ""},
	}

	for _, ep := range endpoints {
		t.Run(ep.method+" "+ep.path+" missing token -> 401", func(t *testing.T) {
			req := httptest.NewRequest(ep.method, ep.path, bytes.NewBufferString(ep.body))
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			assertOpenAPIErrorResponse(t, rec, http.StatusUnauthorized, "UNAUTHORIZED", "")
			if got := rec.Header().Get("WWW-Authenticate"); got != `Bearer error="invalid_token"` {
				t.Errorf("expected WWW-Authenticate Bearer header, got %q", got)
			}
		})

		t.Run(ep.method+" "+ep.path+" invalid token -> 401", func(t *testing.T) {
			req := httptest.NewRequest(ep.method, ep.path, bytes.NewBufferString(ep.body))
			req.Header.Set("Authorization", "Bearer bad-token")
			req.Header.Set("X-Request-Id", "req-unauth-401")
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			assertOpenAPIErrorResponse(t, rec, http.StatusUnauthorized, "UNAUTHORIZED", "req-unauth-401")
			if got := rec.Header().Get("WWW-Authenticate"); got != `Bearer error="invalid_token"` {
				t.Errorf("expected WWW-Authenticate Bearer header, got %q", got)
			}
		})

		for _, roleToken := range []string{"operator-token", "viewer-token"} {
			t.Run(ep.method+" "+ep.path+" "+roleToken+" -> 403", func(t *testing.T) {
				req := httptest.NewRequest(ep.method, ep.path, bytes.NewBufferString(ep.body))
				req.Header.Set("Authorization", "Bearer "+roleToken)
				req.Header.Set("X-Request-Id", "req-forbid-403")
				rec := httptest.NewRecorder()
				mux.ServeHTTP(rec, req)

				assertOpenAPIErrorResponse(t, rec, http.StatusForbidden, "FORBIDDEN", "req-forbid-403")
			})
		}
	}
}

func TestTestModeHandler_Start_BadRequestCases(t *testing.T) {
	pub := &stubTestModePublisher{}
	resolver := newStubTestModeNodeResolver(storage.NodeGatewayPair{GatewayID: "gw01", NodeID: 1})
	mux := newTestModeMuxWithResolver(testmode.NewSessionTracker(), pub, resolver)

	cases := []struct {
		name     string
		body     string
		wantCode string
	}{
		{name: "empty nodes", body: `{"nodes":[]}`, wantCode: "EMPTY_NODE_SELECTION"},
		{name: "missing nodes field", body: `{}`, wantCode: "EMPTY_NODE_SELECTION"},
		{name: "node_id 0", body: `{"nodes":[{"gateway_id":"gw01","node_id":0}]}`, wantCode: "INVALID_NODE_TARGET"},
		{name: "node_id 255", body: `{"nodes":[{"gateway_id":"gw01","node_id":255}]}`, wantCode: "INVALID_NODE_TARGET"},
		{name: "invalid gateway_id slash", body: `{"nodes":[{"gateway_id":"gw/01","node_id":1}]}`, wantCode: "INVALID_NODE_TARGET"},
		{name: "unknown JSON field", body: `{"nodes":[{"gateway_id":"gw01","node_id":1}],"extra":true}`, wantCode: "MALFORMED_JSON"},
		{name: "malformed JSON", body: `{"nodes":[`, wantCode: "MALFORMED_JSON"},
		{name: "trailing JSON token", body: `{"nodes":[{"gateway_id":"gw01","node_id":1}]}{"extra":1}`, wantCode: "MALFORMED_JSON"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start", bytes.NewBufferString(tc.body))
			req.Header.Set("Authorization", "Bearer admin-token")
			req.Header.Set("X-Request-Id", "req-bad-400")
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			assertOpenAPIErrorResponse(t, rec, http.StatusBadRequest, tc.wantCode, "req-bad-400")
		})
	}
	if len(pub.Published()) != 0 {
		t.Errorf("publisher must not be called on 400 validation errors, got %v", pub.Published())
	}
	if resolver.Calls() != 0 {
		t.Errorf("node resolver must not be called on 400 syntax/bounds errors, got %d calls", resolver.Calls())
	}
}

func TestTestModeHandler_ErrorRequestIDSanitization(t *testing.T) {
	mux := newTestModeMux(testmode.NewSessionTracker(), &stubTestModePublisher{})

	cases := []struct {
		name      string
		headerVal string
		wantEcho  string
	}{
		{name: "valid header trimmed and echoed", headerVal: "  req-abc-123  ", wantEcho: "req-abc-123"},
		{name: "control char rejected and replaced", headerVal: "req-bad\r\nid", wantEcho: ""},
		{name: "overlong header rejected and replaced", headerVal: strings.Repeat("a", 65), wantEcho: ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start", bytes.NewBufferString(`{"nodes":[]}`))
			req.Header.Set("Authorization", "Bearer admin-token")
			req.Header.Set("X-Request-Id", tc.headerVal)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			assertOpenAPIErrorResponse(t, rec, http.StatusBadRequest, "EMPTY_NODE_SELECTION", tc.wantEcho)
			if tc.wantEcho == "" {
				var raw map[string]any
				_ = json.Unmarshal(rec.Body.Bytes(), &raw)
				gotReqID := raw["request_id"].(string)
				if gotReqID == tc.headerVal || len(gotReqID) != 32 {
					t.Errorf("expected generated 32-char hex request_id, got %q", gotReqID)
				}
			}
		})
	}
}

func TestTestModeHandler_Start_PublisherUnavailableAndPartialFailure(t *testing.T) {
	t.Run("nil publisher -> 503 and session stays IDLE", func(t *testing.T) {
		tracker := testmode.NewSessionTracker()
		mux := newTestModeMux(tracker, nil)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
			bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1}]}`))
		req.Header.Set("Authorization", "Bearer admin-token")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		assertOpenAPIErrorResponse(t, rec, http.StatusServiceUnavailable, "MQTT_UNAVAILABLE", "")
		if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
			t.Fatalf("expected session to remain IDLE, got %q", snap.Status)
		}
	})

	t.Run("disconnected MQTT -> 503 and session stays IDLE", func(t *testing.T) {
		tracker := testmode.NewSessionTracker()
		pub := &stubTestModePublisher{
			failOnGW: map[string]error{"gw01": mqtt.ErrMQTTNotConnected},
		}
		mux := newTestModeMux(tracker, pub)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
			bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1}]}`))
		req.Header.Set("Authorization", "Bearer admin-token")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		assertOpenAPIErrorResponse(t, rec, http.StatusServiceUnavailable, "MQTT_UNAVAILABLE", "")
		if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
			t.Fatalf("expected session to remain IDLE, got %q", snap.Status)
		}
	})

	t.Run("partial failure on 2nd gateway -> 502 and session NOT moved to RUNNING", func(t *testing.T) {
		tracker := testmode.NewSessionTracker()
		pub := &stubTestModePublisher{
			failOnGW: map[string]error{"gw02": errors.New("broker timeout")},
		}
		mux := newTestModeMux(tracker, pub)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
			bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1},{"gateway_id":"gw02","node_id":2}]}`))
		req.Header.Set("Authorization", "Bearer admin-token")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		assertOpenAPIErrorResponse(t, rec, http.StatusBadGateway, "MQTT_PUBLISH_FAILED", "")
		if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
			t.Fatalf("expected session NOT to move to RUNNING after partial failure, got %q", snap.Status)
		}
	})
}

type blockingOncePublisher struct {
	calls atomic.Int32
}

func (p *blockingOncePublisher) PublishTestMode(ctx context.Context, _ string) error {
	if p.calls.Add(1) == 1 {
		<-ctx.Done()
		return ctx.Err()
	}
	return nil
}

func TestTestModeHandler_Start_PublishTimeoutReleasesGuard(t *testing.T) {
	tracker := testmode.NewSessionTracker()
	pub := &blockingOncePublisher{}

	mux := http.NewServeMux()
	h := api.NewTestModeHandler(tracker, pub, newTestModeTestAuth())
	h.SetNodeResolver(newStubTestModeNodeResolver(storage.NodeGatewayPair{GatewayID: "gw01", NodeID: 1}))
	h.SetPublishTimeout(20 * time.Millisecond)
	h.RegisterRoutes(mux)

	body := `{"nodes":[{"gateway_id":"gw01","node_id":1}]}`

	// First call stalls in publisher until bounded timeout expires -> 502 MQTT_PUBLISH_FAILED
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start", bytes.NewBufferString(body))
	req1.Header.Set("Authorization", "Bearer admin-token")
	req1.Header.Set("X-Request-Id", "req-timeout-502")
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, req1)

	assertOpenAPIErrorResponse(t, rec1, http.StatusBadGateway, "MQTT_PUBLISH_FAILED", "req-timeout-502")
	if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
		t.Fatalf("expected session to stay IDLE after publish timeout, got %q", snap.Status)
	}

	// Immediate subsequent valid start MUST succeed (starting flag was cleanly reset)
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start", bytes.NewBufferString(body))
	req2.Header.Set("Authorization", "Bearer admin-token")
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)

	if rec2.Code != http.StatusOK {
		t.Fatalf("expected immediate retry after timeout to return 200 OK, got %d (%s)", rec2.Code, rec2.Body.String())
	}
	if snap := tracker.Snapshot(); snap.Status != testmode.StatusRunning {
		t.Fatalf("expected session to be RUNNING after retry, got %q", snap.Status)
	}
}

func TestTestModeHandler_StartConflictAndLifecycleStatus(t *testing.T) {
	now := time.Date(2026, 12, 4, 18, 0, 0, 0, time.UTC)
	tracker := testmode.NewSessionTracker(testmode.WithClock(func() time.Time { return now }))
	pub := &stubTestModePublisher{}
	mux := newTestModeMux(tracker, pub)

	// Start with 3 unique nodes across 2 unique gateways (with duplicate node included)
	startBody := `{"nodes":[
		{"gateway_id":"gw01","node_id":1},
		{"gateway_id":"gw01","node_id":2},
		{"gateway_id":"gw01","node_id":1},
		{"gateway_id":"gw02","node_id":3}
	]}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start", bytes.NewBufferString(startBody))
	req.Header.Set("Authorization", "Bearer admin-token")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on start, got %d (%s)", rec.Code, rec.Body.String())
	}

	var startSnap testmode.StatusSnapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &startSnap); err != nil {
		t.Fatalf("decode start snapshot: %v", err)
	}
	if startSnap.Status != testmode.StatusRunning {
		t.Errorf("expected RUNNING, got %q", startSnap.Status)
	}
	if startSnap.DurationSeconds != 500 {
		t.Errorf("expected duration 500s (5s*100), got %d", startSnap.DurationSeconds)
	}
	if len(startSnap.Nodes) != 3 {
		t.Fatalf("expected 3 deduplicated nodes, got %d", len(startSnap.Nodes))
	}
	for _, n := range startSnap.Nodes {
		if n.CompletionRate != nil {
			t.Errorf("expected nil completion_rate on start while RUNNING, got %v", *n.CompletionRate)
		}
	}

	// Each unique gateway published once
	published := pub.Published()
	if len(published) != 2 || published[0] != "gw01" || published[1] != "gw02" {
		t.Errorf("expected unique gateways [gw01 gw02], got %v", published)
	}

	// Second start while RUNNING -> 409 Conflict
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
		bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1}]}`))
	req2.Header.Set("Authorization", "Bearer admin-token")
	req2.Header.Set("X-Request-Id", "req-conflict-409")
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	assertOpenAPIErrorResponse(t, rec2, http.StatusConflict, "SESSION_ALREADY_RUNNING", "req-conflict-409")

	// Record 25 packets for gw01/node 1 inside window
	rssi := -72.0
	snr := 8.5
	for i := 0; i < 25; i++ {
		tracker.RecordPacket("gw01", 1, &rssi, &snr, now.Add(2*time.Second))
	}

	// Poll status while RUNNING -> completion_rate must still be null
	now = now.Add(5 * time.Second)
	reqStatus1 := httptest.NewRequest(http.MethodGet, "/api/v1/admin/test-mode/status", nil)
	reqStatus1.Header.Set("Authorization", "Bearer admin-token")
	recStatus1 := httptest.NewRecorder()
	mux.ServeHTTP(recStatus1, reqStatus1)
	if recStatus1.Code != http.StatusOK {
		t.Fatalf("expected 200 on status, got %d", recStatus1.Code)
	}
	var runSnap testmode.StatusSnapshot
	if err := json.Unmarshal(recStatus1.Body.Bytes(), &runSnap); err != nil {
		t.Fatalf("decode running snapshot: %v", err)
	}
	if runSnap.Status != testmode.StatusRunning || runSnap.RemainingSeconds != 495 {
		t.Errorf("expected RUNNING with 495s remaining, got status=%q rem=%d", runSnap.Status, runSnap.RemainingSeconds)
	}
	if runSnap.Nodes[0].CompletionRate != nil {
		t.Errorf("expected completion_rate=nil while RUNNING")
	}

	// Advance past ends_at -> COMPLETED with completion_rate = 25 / 100.0 = 0.25
	now = now.Add(495 * time.Second)
	reqStatus2 := httptest.NewRequest(http.MethodGet, "/api/v1/admin/test-mode/status", nil)
	reqStatus2.Header.Set("Authorization", "Bearer admin-token")
	recStatus2 := httptest.NewRecorder()
	mux.ServeHTTP(recStatus2, reqStatus2)
	if recStatus2.Code != http.StatusOK {
		t.Fatalf("expected 200 on completed status, got %d", recStatus2.Code)
	}
	var doneSnap testmode.StatusSnapshot
	if err := json.Unmarshal(recStatus2.Body.Bytes(), &doneSnap); err != nil {
		t.Fatalf("decode completed snapshot: %v", err)
	}
	if doneSnap.Status != testmode.StatusCompleted || doneSnap.RemainingSeconds != 0 {
		t.Errorf("expected COMPLETED with 0s remaining, got status=%q rem=%d", doneSnap.Status, doneSnap.RemainingSeconds)
	}
	if doneSnap.Nodes[0].CompletionRate == nil || math.Abs(*doneSnap.Nodes[0].CompletionRate-0.25) > 1e-9 {
		t.Errorf("expected completion_rate=0.25, got %v", doneSnap.Nodes[0].CompletionRate)
	}
	if doneSnap.Nodes[1].CompletionRate == nil || *doneSnap.Nodes[1].CompletionRate != 0 {
		t.Errorf("expected completion_rate=0 for node with 0 packets, got %v", doneSnap.Nodes[1].CompletionRate)
	}
}

func TestTestModeHandler_Start_LogCorrelationAndPartialPublishAuditTrail(t *testing.T) {
	t.Run("success log includes request_id and session_id", func(t *testing.T) {
		var logBuf bytes.Buffer
		origOut := log.Writer()
		log.SetOutput(&logBuf)
		t.Cleanup(func() { log.SetOutput(origOut) })

		tracker := testmode.NewSessionTracker()
		pub := &stubTestModePublisher{}
		mux := newTestModeMux(tracker, pub)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
			bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1}]}`))
		req.Header.Set("Authorization", "Bearer admin-token")
		req.Header.Set("X-Request-Id", "req-audit-ok-01")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d (%s)", rec.Code, rec.Body.String())
		}
		var snap testmode.StatusSnapshot
		if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
			t.Fatalf("decode start snapshot: %v", err)
		}
		if snap.SessionID == nil || *snap.SessionID == "" {
			t.Fatalf("expected non-empty session_id in response")
		}

		logged := logBuf.String()
		if !strings.Contains(logged, "request_id=req-audit-ok-01") {
			t.Errorf("expected success log to include request_id=req-audit-ok-01, got: %s", logged)
		}
		if !strings.Contains(logged, "session_id="+*snap.SessionID) {
			t.Errorf("expected success log to include session_id=%s, got: %s", *snap.SessionID, logged)
		}
	})

	t.Run("partial publish failure logs matching response request_id and already_published_gateways", func(t *testing.T) {
		var logBuf bytes.Buffer
		origOut := log.Writer()
		log.SetOutput(&logBuf)
		t.Cleanup(func() { log.SetOutput(origOut) })

		tracker := testmode.NewSessionTracker()
		pub := &stubTestModePublisher{
			failOnGW: map[string]error{"gw02": errors.New("broker timeout")},
		}
		mux := newTestModeMux(tracker, pub)

		// Omit X-Request-Id to verify the single generated request_id matches between response and log
		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
			bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1},{"gateway_id":"gw02","node_id":2}]}`))
		req.Header.Set("Authorization", "Bearer admin-token")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		assertOpenAPIErrorResponse(t, rec, http.StatusBadGateway, "MQTT_PUBLISH_FAILED", "")

		var errBody struct {
			RequestID string `json:"request_id"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &errBody); err != nil {
			t.Fatalf("decode error body: %v", err)
		}

		logged := logBuf.String()
		wantReqID := "request_id=" + errBody.RequestID
		if !strings.Contains(logged, wantReqID) {
			t.Errorf("expected partial failure log to contain %q matching response request_id, got: %s", wantReqID, logged)
		}
		if !strings.Contains(logged, "already_published_gateways=[gw01]") {
			t.Errorf("expected partial failure log to contain already_published_gateways=[gw01], got: %s", logged)
		}
	})
}

func TestTestModeHandler_Start_AuthoritativeDBGatewayResolution(t *testing.T) {
	t.Run("multiple nodes on 1 gateway publishes once only to that gateway with bounded deadline", func(t *testing.T) {
		tracker := testmode.NewSessionTracker()
		pub := &stubTestModePublisher{}
		resolver := newStubTestModeNodeResolver(
			storage.NodeGatewayPair{GatewayID: "gw-a", NodeID: 1},
			storage.NodeGatewayPair{GatewayID: "gw-a", NodeID: 2},
			storage.NodeGatewayPair{GatewayID: "gw-a", NodeID: 3},
			storage.NodeGatewayPair{GatewayID: "gw-b", NodeID: 1},
		)
		mux := newTestModeMuxWithResolver(tracker, pub, resolver)

		body := `{"nodes":[
			{"gateway_id":"gw-a","node_id":1},
			{"gateway_id":"gw-a","node_id":2},
			{"gateway_id":"gw-a","node_id":3}
		]}`
		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start", bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer admin-token")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d (%s)", rec.Code, rec.Body.String())
		}
		published := pub.Published()
		if len(published) != 1 || published[0] != "gw-a" {
			t.Fatalf("expected single publish to [gw-a], got %v", published)
		}
		if resolver.Calls() != 1 {
			t.Errorf("expected 1 DB resolver call, got %d", resolver.Calls())
		}
		if !resolver.LastHadDeadline() {
			t.Errorf("expected bounded deadline on context passed to ResolveNodeGateways")
		}
	})

	t.Run("multi-gateway selection publishes ascending only to selected gateways and deduplicates", func(t *testing.T) {
		tracker := testmode.NewSessionTracker()
		pub := &stubTestModePublisher{}
		resolver := newStubTestModeNodeResolver(
			storage.NodeGatewayPair{GatewayID: "gw-a", NodeID: 1},
			storage.NodeGatewayPair{GatewayID: "gw-b", NodeID: 2},
			storage.NodeGatewayPair{GatewayID: "gw-b", NodeID: 3},
			storage.NodeGatewayPair{GatewayID: "gw-c", NodeID: 4}, // registered in DB, not selected
		)
		mux := newTestModeMuxWithResolver(tracker, pub, resolver)

		body := `{"nodes":[
			{"gateway_id":"gw-b","node_id":2},
			{"gateway_id":"gw-a","node_id":1},
			{"gateway_id":"gw-b","node_id":2},
			{"gateway_id":"gw-b","node_id":3}
		]}`
		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start", bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer admin-token")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d (%s)", rec.Code, rec.Body.String())
		}
		published := pub.Published()
		if len(published) != 2 || published[0] != "gw-a" || published[1] != "gw-b" {
			t.Fatalf("expected ascending unique gateways [gw-a gw-b] (never gw-c), got %v", published)
		}
		if gotTargets := resolver.LastTargets(); len(gotTargets) != 3 {
			t.Errorf("expected 3 deduplicated pairs passed to resolver, got %d (%+v)", len(gotTargets), gotTargets)
		}
		var snap testmode.StatusSnapshot
		if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
			t.Fatalf("decode snapshot: %v", err)
		}
		if len(snap.Nodes) != 3 {
			t.Errorf("expected 3 deduplicated nodes in snapshot, got %d", len(snap.Nodes))
		}
	})

	t.Run("unknown node or mismatched gateway returns 400 UNKNOWN_NODE_TARGET with 0 publishes", func(t *testing.T) {
		cases := []struct {
			name string
			body string
		}{
			{
				name: "unknown node_id",
				body: `{"nodes":[{"gateway_id":"gw-a","node_id":99}]}`,
			},
			{
				name: "node belongs to different gateway",
				body: `{"nodes":[{"gateway_id":"gw-a","node_id":2}]}`,
			},
			{
				name: "one valid node and one unknown node",
				body: `{"nodes":[{"gateway_id":"gw-a","node_id":1},{"gateway_id":"gw-b","node_id":99}]}`,
			},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				tracker := testmode.NewSessionTracker()
				pub := &stubTestModePublisher{}
				resolver := newStubTestModeNodeResolver(
					storage.NodeGatewayPair{GatewayID: "gw-a", NodeID: 1},
					storage.NodeGatewayPair{GatewayID: "gw-b", NodeID: 2},
				)
				mux := newTestModeMuxWithResolver(tracker, pub, resolver)

				req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start", bytes.NewBufferString(tc.body))
				req.Header.Set("Authorization", "Bearer admin-token")
				req.Header.Set("X-Request-Id", "req-unknown-400")
				rec := httptest.NewRecorder()
				mux.ServeHTTP(rec, req)

				assertOpenAPIErrorResponse(t, rec, http.StatusBadRequest, "UNKNOWN_NODE_TARGET", "req-unknown-400")
				if len(pub.Published()) != 0 {
					t.Errorf("expected 0 publishes on UNKNOWN_NODE_TARGET, got %v", pub.Published())
				}
				if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
					t.Errorf("expected session to remain IDLE, got %q", snap.Status)
				}
			})
		}
	})

	t.Run("DB lookup error returns 503 NODE_REGISTRY_UNAVAILABLE without leaking raw DB error", func(t *testing.T) {
		var logBuf bytes.Buffer
		origOut := log.Writer()
		log.SetOutput(&logBuf)
		t.Cleanup(func() { log.SetOutput(origOut) })

		tracker := testmode.NewSessionTracker()
		pub := &stubTestModePublisher{}
		resolver := &stubTestModeNodeResolver{
			err: errors.New("pq: password authentication failed for user secret_db_user"),
		}
		mux := newTestModeMuxWithResolver(tracker, pub, resolver)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
			bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw-a","node_id":1}]}`))
		req.Header.Set("Authorization", "Bearer admin-token")
		req.Header.Set("X-Request-Id", "req-db-err-503")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		assertOpenAPIErrorResponse(t, rec, http.StatusServiceUnavailable, "NODE_REGISTRY_UNAVAILABLE", "req-db-err-503")
		bodyStr := rec.Body.String()
		if strings.Contains(bodyStr, "pq:") || strings.Contains(bodyStr, "secret_db_user") {
			t.Errorf("HTTP response leaked raw DB error details: %s", bodyStr)
		}
		if len(pub.Published()) != 0 {
			t.Errorf("expected 0 publishes on DB lookup error, got %v", pub.Published())
		}
		if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
			t.Errorf("expected session to remain IDLE, got %q", snap.Status)
		}
		logged := logBuf.String()
		if !strings.Contains(logged, "request_id=req-db-err-503") || !strings.Contains(logged, "DB lookup failed") {
			t.Errorf("expected server log with request_id and DB lookup failure, got: %s", logged)
		}
	})

	t.Run("nil nodeResolver fails closed with 503 NODE_REGISTRY_UNAVAILABLE", func(t *testing.T) {
		var logBuf bytes.Buffer
		origOut := log.Writer()
		log.SetOutput(&logBuf)
		t.Cleanup(func() { log.SetOutput(origOut) })

		tracker := testmode.NewSessionTracker()
		pub := &stubTestModePublisher{}
		mux := newTestModeMuxWithResolver(tracker, pub, nil)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
			bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw-a","node_id":1}]}`))
		req.Header.Set("Authorization", "Bearer admin-token")
		req.Header.Set("X-Request-Id", "req-nil-resolver-503")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		assertOpenAPIErrorResponse(t, rec, http.StatusServiceUnavailable, "NODE_REGISTRY_UNAVAILABLE", "req-nil-resolver-503")
		if len(pub.Published()) != 0 {
			t.Errorf("expected 0 publishes when nodeResolver is nil, got %v", pub.Published())
		}
		if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
			t.Errorf("expected session to remain IDLE, got %q", snap.Status)
		}
		logged := logBuf.String()
		if !strings.Contains(logged, "request_id=req-nil-resolver-503") || !strings.Contains(logged, "nil/unconfigured") {
			t.Errorf("expected server log with request_id and nil/unconfigured cause, got: %s", logged)
		}
	})
}

func TestTestModeHandler_Stop_LifecycleAndErrors(t *testing.T) {
	var logBuf bytes.Buffer
	origOut := log.Writer()
	log.SetOutput(&logBuf)
	t.Cleanup(func() { log.SetOutput(origOut) })

	now := time.Date(2026, 12, 7, 14, 0, 0, 0, time.UTC)
	tracker := testmode.NewSessionTracker(testmode.WithClock(func() time.Time { return now }))
	pub := &stubTestModePublisher{}
	mux := newTestModeMux(tracker, pub)

	// 1. Stop when IDLE -> 409 NO_ACTIVE_SESSION
	reqIdle := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/stop", nil)
	reqIdle.Header.Set("Authorization", "Bearer admin-token")
	reqIdle.Header.Set("X-Request-Id", "req-stop-idle-409")
	recIdle := httptest.NewRecorder()
	mux.ServeHTTP(recIdle, reqIdle)
	assertOpenAPIErrorResponse(t, recIdle, http.StatusConflict, "NO_ACTIVE_SESSION", "req-stop-idle-409")

	// 2. Start session with 2 nodes
	reqStart := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
		bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1},{"gateway_id":"gw01","node_id":2}]}`))
	reqStart.Header.Set("Authorization", "Bearer admin-token")
	recStart := httptest.NewRecorder()
	mux.ServeHTTP(recStart, reqStart)
	if recStart.Code != http.StatusOK {
		t.Fatalf("expected 200 on start, got %d (%s)", recStart.Code, recStart.Body.String())
	}
	var startSnap testmode.StatusSnapshot
	if err := json.Unmarshal(recStart.Body.Bytes(), &startSnap); err != nil {
		t.Fatalf("decode start snapshot: %v", err)
	}
	if startSnap.SessionID == nil || *startSnap.SessionID == "" {
		t.Fatal("expected non-empty session_id on start")
	}
	pubCountAfterStart := len(pub.Published())

	// Record 42 packets for node 1, 0 packets for node 2
	rssi := -76.5
	snr := 9.25
	for i := 0; i < 42; i++ {
		if !tracker.RecordPacket("gw01", 1, &rssi, &snr, now.Add(time.Duration(i+1)*time.Second)) {
			t.Fatalf("expected packet %d to be recorded", i+1)
		}
	}

	// 3. Stop while RUNNING with nil body -> 200 OK COMPLETED snapshot + audit log
	now = now.Add(60 * time.Second)
	stopTime := now
	logBuf.Reset()

	reqStop := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/stop", nil)
	reqStop.Header.Set("Authorization", "Bearer admin-token")
	reqStop.Header.Set("X-Request-Id", "req-stop-ok-01")
	recStop := httptest.NewRecorder()
	mux.ServeHTTP(recStop, reqStop)
	if recStop.Code != http.StatusOK {
		t.Fatalf("expected 200 on stop, got %d (%s)", recStop.Code, recStop.Body.String())
	}

	var stopSnap testmode.StatusSnapshot
	if err := json.Unmarshal(recStop.Body.Bytes(), &stopSnap); err != nil {
		t.Fatalf("decode stop snapshot: %v", err)
	}
	if stopSnap.Status != testmode.StatusCompleted {
		t.Errorf("expected COMPLETED, got %q", stopSnap.Status)
	}
	if stopSnap.RemainingSeconds != 0 {
		t.Errorf("expected remaining_seconds=0, got %d", stopSnap.RemainingSeconds)
	}
	if stopSnap.DurationSeconds != testmode.SessionDurationSeconds {
		t.Errorf("expected duration_seconds=%d, got %d", testmode.SessionDurationSeconds, stopSnap.DurationSeconds)
	}
	if stopSnap.EndsAt == nil || !stopSnap.EndsAt.Equal(stopTime) {
		t.Errorf("expected ends_at=%v, got %v", stopTime, stopSnap.EndsAt)
	}
	if len(stopSnap.Nodes) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(stopSnap.Nodes))
	}
	if stopSnap.Nodes[0].CompletionRate == nil || math.Abs(*stopSnap.Nodes[0].CompletionRate-0.42) > 1e-9 {
		t.Errorf("expected node 1 completion_rate=0.42, got %v", stopSnap.Nodes[0].CompletionRate)
	}
	if stopSnap.Nodes[1].CompletionRate == nil || *stopSnap.Nodes[1].CompletionRate != 0.0 {
		t.Errorf("expected node 2 completion_rate=0.0, got %v", stopSnap.Nodes[1].CompletionRate)
	}
	if len(pub.Published()) != pubCountAfterStart {
		t.Errorf("expected 0 extra MQTT publishes on /stop, before=%d after=%d", pubCountAfterStart, len(pub.Published()))
	}

	logged := logBuf.String()
	for _, want := range []string{
		"request_id=req-stop-ok-01",
		"actor=ADMIN",
		"session_id=" + *startSnap.SessionID,
	} {
		if !strings.Contains(logged, want) {
			t.Errorf("expected stop audit log to contain %q, got: %s", want, logged)
		}
	}

	// 4. Calling /stop again after already stopped -> 409 NO_ACTIVE_SESSION
	reqStopAgain := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/stop", nil)
	reqStopAgain.Header.Set("Authorization", "Bearer admin-token")
	reqStopAgain.Header.Set("X-Request-Id", "req-stop-twice-409")
	recStopAgain := httptest.NewRecorder()
	mux.ServeHTTP(recStopAgain, reqStopAgain)
	assertOpenAPIErrorResponse(t, recStopAgain, http.StatusConflict, "NO_ACTIVE_SESSION", "req-stop-twice-409")

	// 5. Calling /start immediately after /stop (same timestamp) -> 200 OK RUNNING new session
	reqRestart := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
		bytes.NewBufferString(`{"nodes":[{"gateway_id":"gw01","node_id":1}]}`))
	reqRestart.Header.Set("Authorization", "Bearer admin-token")
	recRestart := httptest.NewRecorder()
	mux.ServeHTTP(recRestart, reqRestart)
	if recRestart.Code != http.StatusOK {
		t.Fatalf("expected 200 on immediate restart after /stop, got %d (%s)", recRestart.Code, recRestart.Body.String())
	}
	var restartSnap testmode.StatusSnapshot
	if err := json.Unmarshal(recRestart.Body.Bytes(), &restartSnap); err != nil {
		t.Fatalf("decode restart snapshot: %v", err)
	}
	if restartSnap.Status != testmode.StatusRunning {
		t.Errorf("expected RUNNING on restart, got %q", restartSnap.Status)
	}
	if restartSnap.SessionID == nil || *restartSnap.SessionID == *startSnap.SessionID {
		t.Errorf("expected distinct new session_id on restart")
	}

	// 6. Calling /stop after natural expiry -> 409 NO_ACTIVE_SESSION
	now = now.Add(time.Duration(testmode.SessionDurationSeconds) * time.Second)
	reqStopExpired := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/stop", nil)
	reqStopExpired.Header.Set("Authorization", "Bearer admin-token")
	reqStopExpired.Header.Set("X-Request-Id", "req-stop-expired-409")
	recStopExpired := httptest.NewRecorder()
	mux.ServeHTTP(recStopExpired, reqStopExpired)
	assertOpenAPIErrorResponse(t, recStopExpired, http.StatusConflict, "NO_ACTIVE_SESSION", "req-stop-expired-409")
}
