package api_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/api"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/presence"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/realtime"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

type mockJoinRequestStorage struct {
	mu                  sync.Mutex
	requests            map[int64]*domain.DeviceJoinRequest
	nodeHealth          map[string]domain.HealthStatus
	nodeHealthUpdatedAt map[string]time.Time
	transitions         []string
	nextHealthTS        time.Time
	transitionErr       error
	onTransitionEnter   func(gatewayID string, nodeID int, expectedUpdatedAt time.Time)
}

func newMockJoinRequestStorage() *mockJoinRequestStorage {
	nodeID := 10
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	return &mockJoinRequestStorage{
		requests: map[int64]*domain.DeviceJoinRequest{
			1: {
				ID:             1,
				DeviceMAC:      "001122334455",
				GatewayID:      "gw01",
				Status:         "PENDING",
				AssignedNodeID: &nodeID,
				CreatedAt:      now,
				UpdatedAt:      now,
			},
		},
		nodeHealth:          make(map[string]domain.HealthStatus),
		nodeHealthUpdatedAt: make(map[string]time.Time),
		nextHealthTS:        now,
	}
}

func (m *mockJoinRequestStorage) CreateOrUpdatePendingRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, error) {
	return req, nil
}

func (m *mockJoinRequestStorage) ListPendingRequests(ctx context.Context) ([]*domain.DeviceJoinRequest, error) {
	var list []*domain.DeviceJoinRequest
	for _, req := range m.requests {
		if req.Status == "PENDING" {
			list = append(list, req)
		}
	}
	return list, nil
}

func (m *mockJoinRequestStorage) ApproveRequest(ctx context.Context, id int64, requestedNodeID *int) (*domain.DeviceJoinRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	req, ok := m.requests[id]
	if !ok {
		return nil, storage.ErrRequestNotFound
	}
	if id == 99 {
		return nil, storage.ErrNoAvailableNodeID
	}
	if id == 98 {
		return nil, storage.ErrNodeIDConflict
	}
	if requestedNodeID != nil {
		if *requestedNodeID < 1 || *requestedNodeID > 254 {
			return nil, domain.ErrInvalidHealthNodeID
		}
		if req.AssignedNodeID != nil && *req.AssignedNodeID != *requestedNodeID {
			return nil, storage.ErrNodeIDConflict
		}
		val := *requestedNodeID
		req.AssignedNodeID = &val
	}
	req.Status = "APPROVED"
	m.nextHealthTS = m.nextHealthTS.Add(time.Millisecond)
	req.UpdatedAt = m.nextHealthTS
	if req.AssignedNodeID != nil {
		key := req.GatewayID + ":" + strconv.Itoa(*req.AssignedNodeID)
		m.nodeHealth[key] = domain.HealthStatusWaiting
		m.nodeHealthUpdatedAt[key] = m.nextHealthTS
	}
	cpy := *req
	if req.AssignedNodeID != nil {
		nid := *req.AssignedNodeID
		cpy.AssignedNodeID = &nid
	}
	return &cpy, nil
}

func (m *mockJoinRequestStorage) TransitionNodeHealthStatus(ctx context.Context, gatewayID string, nodeID int, fromStatus, toStatus domain.HealthStatus, expectedUpdatedAt time.Time) (bool, error) {
	m.mu.Lock()
	hook := m.onTransitionEnter
	m.mu.Unlock()
	if hook != nil {
		hook(gatewayID, nodeID, expectedUpdatedAt)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	key := gatewayID + ":" + strconv.Itoa(nodeID)
	m.transitions = append(m.transitions, key+":"+string(fromStatus)+"->"+string(toStatus))
	if m.transitionErr != nil {
		return false, m.transitionErr
	}
	cur, ok := m.nodeHealth[key]
	if !ok || cur != fromStatus {
		return false, nil
	}
	curTS, okTS := m.nodeHealthUpdatedAt[key]
	if expectedUpdatedAt.IsZero() || !okTS || !curTS.Equal(expectedUpdatedAt.UTC()) {
		return false, nil
	}
	m.nextHealthTS = m.nextHealthTS.Add(time.Millisecond)
	m.nodeHealth[key] = toStatus
	m.nodeHealthUpdatedAt[key] = m.nextHealthTS
	return true, nil
}

func (m *mockJoinRequestStorage) RejectRequestWithDetails(ctx context.Context, id int64) (*domain.DeviceJoinRequest, error) {
	req, ok := m.requests[id]
	if !ok {
		return nil, storage.ErrRequestNotFound
	}
	req.Status = "REJECTED"
	return req, nil
}

func (m *mockJoinRequestStorage) RejectRequest(ctx context.Context, id int64) error {
	_, err := m.RejectRequestWithDetails(ctx, id)
	return err
}

func (m *mockJoinRequestStorage) IsDeviceRegistered(ctx context.Context, mac string) (bool, error) {
	return true, nil
}

type mockDownlinkPublisher struct {
	published []string
}

func (p *mockDownlinkPublisher) PublishJoinGrant(ctx context.Context, gatewayID string, deviceMAC string, nodeID int) error {
	p.published = append(p.published, gatewayID+":"+deviceMAC)
	return nil
}

func (p *mockDownlinkPublisher) PublishNodeRevoke(ctx context.Context, gatewayID string, nodeID int) error {
	p.published = append(p.published, "REVOKE:"+gatewayID+":"+strconv.Itoa(nodeID))
	return nil
}

func (p *mockDownlinkPublisher) PublishJoinWait(ctx context.Context, gatewayID string, deviceMAC string) error {
	p.published = append(p.published, "WAIT:"+gatewayID+":"+deviceMAC)
	return nil
}

func (p *mockDownlinkPublisher) PublishJoinReject(ctx context.Context, gatewayID string, deviceMAC string) error {
	p.published = append(p.published, "REJECT:"+gatewayID+":"+deviceMAC)
	return nil
}

func TestJoinRequestHandler_RBAC_Table(t *testing.T) {
	store := newMockJoinRequestStorage()
	pub := &mockDownlinkPublisher{}
	auth := api.NewStaticAuthenticator(map[string]api.Role{
		"viewer-tok":   api.RoleViewer,
		"operator-tok": api.RoleOperator,
		"admin-tok":    api.RoleAdmin,
	})

	handler := api.NewJoinRequestHandler(store, pub, auth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	tests := []struct {
		name       string
		method     string
		path       string
		body       string
		authHeader string
		wantCode   int
	}{
		// GET /api/v1/devices/requests
		{
			name:       "GET requests missing token -> 401",
			method:     http.MethodGet,
			path:       "/api/v1/devices/requests",
			authHeader: "",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "GET requests empty bearer token -> 401",
			method:     http.MethodGet,
			path:       "/api/v1/devices/requests",
			authHeader: "Bearer ",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "GET requests invalid token -> 401",
			method:     http.MethodGet,
			path:       "/api/v1/devices/requests",
			authHeader: "Bearer invalid-tok",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "GET requests VIEWER token -> 200 OK",
			method:     http.MethodGet,
			path:       "/api/v1/devices/requests",
			authHeader: "Bearer viewer-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "GET requests OPERATOR token -> 200 OK",
			method:     http.MethodGet,
			path:       "/api/v1/devices/requests",
			authHeader: "Bearer operator-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "GET requests ADMIN token -> 200 OK",
			method:     http.MethodGet,
			path:       "/api/v1/devices/requests",
			authHeader: "Bearer admin-tok",
			wantCode:   http.StatusOK,
		},

		// POST /api/v1/devices/requests/{id}/approve
		{
			name:       "POST approve missing token -> 401",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/approve",
			authHeader: "",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST approve empty bearer token -> 401",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/approve",
			authHeader: "Bearer ",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST approve invalid token -> 401",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/approve",
			authHeader: "Bearer invalid-tok",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST approve VIEWER token -> 403 Forbidden",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/approve",
			authHeader: "Bearer viewer-tok",
			wantCode:   http.StatusForbidden,
		},
		{
			name:       "POST approve OPERATOR token -> 200 OK",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/approve",
			authHeader: "Bearer operator-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "POST approve ADMIN token -> 200 OK",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/approve",
			authHeader: "Bearer admin-tok",
			wantCode:   http.StatusOK,
		},

		// POST /api/v1/devices/requests/{id}/reject
		{
			name:       "POST reject missing token -> 401",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/reject",
			authHeader: "",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST reject empty bearer token -> 401",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/reject",
			authHeader: "Bearer ",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST reject invalid token -> 401",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/reject",
			authHeader: "Bearer invalid-tok",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST reject VIEWER token -> 403 Forbidden",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/reject",
			authHeader: "Bearer viewer-tok",
			wantCode:   http.StatusForbidden,
		},
		{
			name:       "POST reject OPERATOR token -> 200 OK",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/reject",
			authHeader: "Bearer operator-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "POST reject ADMIN token -> 200 OK",
			method:     http.MethodPost,
			path:       "/api/v1/devices/requests/1/reject",
			authHeader: "Bearer admin-tok",
			wantCode:   http.StatusOK,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var bodyReader = strings.NewReader(tc.body)
			req := httptest.NewRequest(tc.method, tc.path, bodyReader)
			if tc.authHeader != "" {
				req.Header.Set("Authorization", tc.authHeader)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			if rec.Code != tc.wantCode {
				t.Fatalf("expected status %d, got %d (body: %s)", tc.wantCode, rec.Code, rec.Body.String())
			}
		})
	}

	t.Run("unconfigured authenticator returns 500 INTERNAL_ERROR", func(t *testing.T) {
		unconf := api.NewJoinRequestHandler(store, pub)
		unconfMux := http.NewServeMux()
		unconf.RegisterRoutes(unconfMux)

		reqGet := httptest.NewRequest(http.MethodGet, "/api/v1/devices/requests", nil)
		recGet := httptest.NewRecorder()
		unconfMux.ServeHTTP(recGet, reqGet)
		if recGet.Code != http.StatusInternalServerError {
			t.Errorf("expected 500 for unconfigured handler on GET, got %d", recGet.Code)
		}

		reqApprove := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
		recApprove := httptest.NewRecorder()
		unconfMux.ServeHTTP(recApprove, reqApprove)
		if recApprove.Code != http.StatusInternalServerError {
			t.Errorf("expected 500 for unconfigured handler on POST approve, got %d", recApprove.Code)
		}

		reqReject := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/reject", nil)
		recReject := httptest.NewRecorder()
		unconfMux.ServeHTTP(recReject, reqReject)
		if recReject.Code != http.StatusInternalServerError {
			t.Errorf("expected 500 for unconfigured handler on POST reject, got %d", recReject.Code)
		}
	})

	t.Run("functional: approve not found returns 404", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/999/approve", nil)
		req.Header.Set("Authorization", "Bearer admin-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Errorf("expected 404, got %d", rec.Code)
		}
	})

	t.Run("functional: approve capacity exceeded returns 409", func(t *testing.T) {
		store.requests[99] = &domain.DeviceJoinRequest{ID: 99, Status: "PENDING"}
		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/99/approve", nil)
		req.Header.Set("Authorization", "Bearer admin-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusConflict {
			t.Errorf("expected 409, got %d", rec.Code)
		}
	})

	t.Run("functional: approve node_id conflict returns 409 NODE_ID_CONFLICT", func(t *testing.T) {
		store.requests[98] = &domain.DeviceJoinRequest{ID: 98, Status: "PENDING"}
		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/98/approve", strings.NewReader(`{"node_id":5}`))
		req.Header.Set("Authorization", "Bearer admin-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409, got %d (body: %s)", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "NODE_ID_CONFLICT") {
			t.Fatalf("expected NODE_ID_CONFLICT code, got %s", rec.Body.String())
		}
	})

	t.Run("functional: approve invalid node_id returns 400 INVALID_NODE_ID", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", strings.NewReader(`{"node_id":255}`))
		req.Header.Set("Authorization", "Bearer admin-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d (body: %s)", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "INVALID_NODE_ID") {
			t.Fatalf("expected INVALID_NODE_ID code, got %s", rec.Body.String())
		}
	})

	t.Run("functional: reject not found returns 404", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/999/reject", nil)
		req.Header.Set("Authorization", "Bearer admin-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Errorf("expected 404, got %d", rec.Code)
		}
	})

	t.Run("functional: invalid request ID returns 400", func(t *testing.T) {
		reqApprove := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/abc/approve", nil)
		reqApprove.Header.Set("Authorization", "Bearer admin-tok")
		recApprove := httptest.NewRecorder()
		mux.ServeHTTP(recApprove, reqApprove)
		if recApprove.Code != http.StatusBadRequest {
			t.Errorf("expected 400 for non-numeric ID on approve, got %d", recApprove.Code)
		}

		reqReject := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/-5/reject", nil)
		reqReject.Header.Set("Authorization", "Bearer admin-tok")
		recReject := httptest.NewRecorder()
		mux.ServeHTTP(recReject, reqReject)
		if recReject.Code != http.StatusBadRequest {
			t.Errorf("expected 400 for negative ID on reject, got %d", recReject.Code)
		}
	})

	t.Run("functional: reject publishes downlink join-reject", func(t *testing.T) {
		store.requests[2] = &domain.DeviceJoinRequest{
			ID:        2,
			DeviceMAC: "aabbccddeeff",
			GatewayID: "gw-test-02",
			Status:    "PENDING",
		}
		pub.published = nil

		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/2/reject", nil)
		req.Header.Set("Authorization", "Bearer admin-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d (body: %s)", rec.Code, rec.Body.String())
		}

		if len(pub.published) == 0 {
			t.Fatal("expected downlink publish on reject, got none")
		}
		expected := "REJECT:gw-test-02:aabbccddeeff"
		var found bool
		for _, p := range pub.published {
			if p == expected {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("expected downlink %q, got: %+v", expected, pub.published)
		}

		if store.requests[2].Status != "REJECTED" {
			t.Fatalf("expected status REJECTED, got %s", store.requests[2].Status)
		}
	})
}

type testHandshakeTimer struct {
	mu      sync.Mutex
	stopped bool
	delay   time.Duration
	fn      func()
}

func (t *testHandshakeTimer) Stop() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	wasActive := !t.stopped
	t.stopped = true
	return wasActive
}

func (t *testHandshakeTimer) isStopped() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.stopped
}

func (t *testHandshakeTimer) fire() {
	t.mu.Lock()
	stopped := t.stopped
	fn := t.fn
	t.mu.Unlock()
	if !stopped && fn != nil {
		fn()
	}
}

func TestJoinRequestHandler_ApproveStartsWaitingAnd30sTimeout(t *testing.T) {
	store := newMockJoinRequestStorage()
	pub := &mockDownlinkPublisher{}
	auth := api.NewStaticAuthenticator(map[string]api.Role{
		"admin-tok": api.RoleAdmin,
	})

	var mu sync.Mutex
	var timers []*testHandshakeTimer
	tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
		tm := &testHandshakeTimer{delay: d, fn: f}
		mu.Lock()
		timers = append(timers, tm)
		mu.Unlock()
		return tm
	}))

	handler := api.NewJoinRequestHandler(store, pub, auth)
	handler.SetPresenceTracker(tracker)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// 1. Approve sets WAITING in DB and tracker, starts 30s timer, publishes join-grant
	req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
	req.Header.Set("Authorization", "Bearer admin-tok")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec.Code, rec.Body.String())
	}

	st, ok := tracker.GetNodeHandshakeStatus("gw01", 10)
	if !ok || st != domain.HealthStatusWaiting {
		t.Fatalf("expected tracker status (WAITING, true), got (%q, %v)", st, ok)
	}
	if tracker.IsNodeOnline("gw01", 10) {
		t.Fatalf("expected node 10 not to be online while WAITING")
	}
	if store.nodeHealth["gw01:10"] != domain.HealthStatusWaiting {
		t.Fatalf("expected DB node_health WAITING, got %q", store.nodeHealth["gw01:10"])
	}
	if len(pub.published) != 1 || pub.published[0] != "gw01:001122334455" {
		t.Fatalf("expected join-grant downlink published, got %+v", pub.published)
	}

	mu.Lock()
	if len(timers) != 1 || timers[0].delay != 30*time.Second {
		mu.Unlock()
		t.Fatalf("expected 1 timer with 30s timeout, got %d", len(timers))
	}
	firstTimer := timers[0]
	mu.Unlock()

	// 2. Fire 30s timeout -> transitions tracker and DB to HANDSHAKE_FAIL
	firstTimer.fire()

	st, ok = tracker.GetNodeHandshakeStatus("gw01", 10)
	if !ok || st != domain.HealthStatusHandshakeFail {
		t.Fatalf("expected tracker status (HANDSHAKE_FAIL, true), got (%q, %v)", st, ok)
	}
	if store.nodeHealth["gw01:10"] != domain.HealthStatusHandshakeFail {
		t.Fatalf("expected DB node_health HANDSHAKE_FAIL after timeout, got %q", store.nodeHealth["gw01:10"])
	}

	// 3. Re-approve resets to WAITING, reuses same node_id 10, schedules new 30s timer; completing handshake stops it
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
	req2.Header.Set("Authorization", "Bearer admin-tok")
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on re-approve, got %d", rec2.Code)
	}

	// Re-approve again while secondTimer is still active -> stops secondTimer and schedules thirdTimer
	req3 := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
	req3.Header.Set("Authorization", "Bearer admin-tok")
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on second re-approve, got %d", rec3.Code)
	}

	mu.Lock()
	if len(timers) != 3 {
		mu.Unlock()
		t.Fatalf("expected 3 timers after re-approves, got %d", len(timers))
	}
	secondTimer := timers[1]
	thirdTimer := timers[2]
	mu.Unlock()

	if !secondTimer.isStopped() {
		t.Fatalf("expected prior active timer to be stopped on re-approve")
	}

	if res, _ := tracker.CompleteHandshake("gw01", 10); res != presence.HandshakeCompleted {
		t.Fatalf("expected HandshakeCompleted, got %v", res)
	}
	if !thirdTimer.isStopped() {
		t.Fatalf("expected third timer stopped after CompleteHandshake")
	}
	thirdTimer.fire()
	if st, _ := tracker.GetNodeHandshakeStatus("gw01", 10); st != domain.HealthStatusOnline {
		t.Fatalf("expected node 10 to stay ONLINE after stopped timer, got %q", st)
	}
}

func TestJoinRequestHandler_ABAFencingPreventsStaleTimeoutClobberingReapprove(t *testing.T) {
	store := newMockJoinRequestStorage()
	pub := &mockDownlinkPublisher{}
	auth := api.NewStaticAuthenticator(map[string]api.Role{
		"admin-tok": api.RoleAdmin,
	})

	var mu sync.Mutex
	var timers []*testHandshakeTimer
	tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
		tm := &testHandshakeTimer{delay: d, fn: f}
		mu.Lock()
		timers = append(timers, tm)
		mu.Unlock()
		return tm
	}))

	handler := api.NewJoinRequestHandler(store, pub, auth)
	handler.SetPresenceTracker(tracker)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// Generation 1 approve -> DB (WAITING, T1)
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
	req1.Header.Set("Authorization", "Bearer admin-tok")
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("gen1 approve failed: %d %s", rec1.Code, rec1.Body.String())
	}

	store.mu.Lock()
	t1 := store.nodeHealthUpdatedAt["gw01:10"]
	store.mu.Unlock()

	// Pause gen-1 timeout right after Tracker.mu is released, before DB update runs
	enteredDB := make(chan time.Time, 1)
	releaseDB := make(chan struct{})
	store.mu.Lock()
	store.onTransitionEnter = func(gatewayID string, nodeID int, expectedUpdatedAt time.Time) {
		enteredDB <- expectedUpdatedAt
		<-releaseDB
	}
	store.mu.Unlock()

	doneTimeout := make(chan struct{})
	go func() {
		timers[0].fire()
		close(doneTimeout)
	}()

	// Wait until gen-1 timeout callback is paused inside TransitionNodeHealthStatus
	gotFenceTS := <-enteredDB
	if !gotFenceTS.Equal(t1) {
		t.Fatalf("expected gen-1 timeout to carry fence T1=%v, got %v", t1, gotFenceTS)
	}

	// Generation 2 re-approves while gen-1 DB write is still in flight -> DB becomes (WAITING, T2)
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
	req2.Header.Set("Authorization", "Bearer admin-tok")
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("gen2 re-approve failed: %d %s", rec2.Code, rec2.Body.String())
	}

	store.mu.Lock()
	t2 := store.nodeHealthUpdatedAt["gw01:10"]
	store.mu.Unlock()
	if !t2.After(t1) {
		t.Fatalf("expected monotonic T2 (%v) > T1 (%v)", t2, t1)
	}

	// Unblock gen-1's delayed DB write: it carries T1 and must match 0 rows against T2!
	close(releaseDB)
	<-doneTimeout

	store.mu.Lock()
	finalStatus := store.nodeHealth["gw01:10"]
	finalTS := store.nodeHealthUpdatedAt["gw01:10"]
	store.mu.Unlock()

	if finalStatus != domain.HealthStatusWaiting {
		t.Fatalf("ABA race clobbered gen-2 WAITING row to %q", finalStatus)
	}
	if !finalTS.Equal(t2) {
		t.Fatalf("ABA race modified gen-2 updated_at: want %v, got %v", t2, finalTS)
	}
}

type mockNodeStatusBroadcaster struct {
	mu       sync.Mutex
	payloads []realtime.NodeStatusChangedPayload
	err      error
}

func (m *mockNodeStatusBroadcaster) BroadcastNodeStatus(ctx context.Context, payload realtime.NodeStatusChangedPayload) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.payloads = append(m.payloads, payload)
	return nil
}

func (m *mockNodeStatusBroadcaster) snapshot() []realtime.NodeStatusChangedPayload {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]realtime.NodeStatusChangedPayload, len(m.payloads))
	copy(out, m.payloads)
	return out
}

func TestJoinRequestHandler_BroadcastsWaitingAndHandshakeFail(t *testing.T) {
	store := newMockJoinRequestStorage()
	pub := &mockDownlinkPublisher{}
	broadcaster := &mockNodeStatusBroadcaster{}
	auth := api.NewStaticAuthenticator(map[string]api.Role{
		"admin-tok": api.RoleAdmin,
	})

	var mu sync.Mutex
	var timers []*testHandshakeTimer
	tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
		tm := &testHandshakeTimer{delay: d, fn: f}
		mu.Lock()
		timers = append(timers, tm)
		mu.Unlock()
		return tm
	}))

	handler := api.NewJoinRequestHandler(store, pub, auth)
	handler.SetPresenceTracker(tracker)
	handler.SetNodeStatusBroadcaster(broadcaster)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// 1. Approve broadcasts WAITING
	req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
	req.Header.Set("Authorization", "Bearer admin-tok")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec.Code, rec.Body.String())
	}

	got := broadcaster.snapshot()
	if len(got) != 1 {
		t.Fatalf("expected 1 WAITING broadcast after approve, got %d", len(got))
	}
	if got[0].GatewayID != "gw01" || got[0].NodeID != 10 || got[0].Status != string(domain.HealthStatusWaiting) {
		t.Fatalf("unexpected WAITING payload: %+v", got[0])
	}
	if got[0].UpdatedAt == nil || !strings.HasSuffix(*got[0].UpdatedAt, "Z") {
		t.Fatalf("expected UTC Z updated_at in WAITING payload, got %v", got[0].UpdatedAt)
	}

	// 2. 30s timeout with CAS updated=true broadcasts HANDSHAKE_FAIL
	mu.Lock()
	tm := timers[0]
	mu.Unlock()
	tm.fire()

	got = broadcaster.snapshot()
	if len(got) != 2 {
		t.Fatalf("expected 2 broadcasts (WAITING + HANDSHAKE_FAIL), got %d: %+v", len(got), got)
	}
	if got[1].GatewayID != "gw01" || got[1].NodeID != 10 || got[1].Status != string(domain.HealthStatusHandshakeFail) {
		t.Fatalf("unexpected HANDSHAKE_FAIL payload: %+v", got[1])
	}
	if got[1].UpdatedAt == nil || !strings.HasSuffix(*got[1].UpdatedAt, "Z") {
		t.Fatalf("expected UTC Z updated_at in HANDSHAKE_FAIL payload, got %v", got[1].UpdatedAt)
	}
}

func TestJoinRequestHandler_ABAFencedTimeoutAndDBErrorDoNotBroadcastHandshakeFail(t *testing.T) {
	t.Run("ABA-fenced stale timeout does not broadcast HANDSHAKE_FAIL", func(t *testing.T) {
		store := newMockJoinRequestStorage()
		pub := &mockDownlinkPublisher{}
		broadcaster := &mockNodeStatusBroadcaster{}
		auth := api.NewStaticAuthenticator(map[string]api.Role{
			"admin-tok": api.RoleAdmin,
		})

		var mu sync.Mutex
		var timers []*testHandshakeTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &testHandshakeTimer{delay: d, fn: f}
			mu.Lock()
			timers = append(timers, tm)
			mu.Unlock()
			return tm
		}))

		handler := api.NewJoinRequestHandler(store, pub, auth)
		handler.SetPresenceTracker(tracker)
		handler.SetNodeStatusBroadcaster(broadcaster)
		mux := http.NewServeMux()
		handler.RegisterRoutes(mux)

		// Gen-1 approve -> WAITING (T1)
		req1 := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
		req1.Header.Set("Authorization", "Bearer admin-tok")
		rec1 := httptest.NewRecorder()
		mux.ServeHTTP(rec1, req1)
		if rec1.Code != http.StatusOK {
			t.Fatalf("gen1 approve failed: %d", rec1.Code)
		}

		enteredDB := make(chan struct{}, 1)
		releaseDB := make(chan struct{})
		store.mu.Lock()
		store.onTransitionEnter = func(gatewayID string, nodeID int, expectedUpdatedAt time.Time) {
			enteredDB <- struct{}{}
			<-releaseDB
		}
		store.mu.Unlock()

		doneTimeout := make(chan struct{})
		go func() {
			timers[0].fire()
			close(doneTimeout)
		}()

		<-enteredDB

		// Gen-2 re-approve -> WAITING (T2)
		req2 := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
		req2.Header.Set("Authorization", "Bearer admin-tok")
		rec2 := httptest.NewRecorder()
		mux.ServeHTTP(rec2, req2)
		if rec2.Code != http.StatusOK {
			t.Fatalf("gen2 approve failed: %d", rec2.Code)
		}

		close(releaseDB)
		<-doneTimeout

		got := broadcaster.snapshot()
		if len(got) != 2 {
			t.Fatalf("expected only 2 WAITING broadcasts and 0 HANDSHAKE_FAIL broadcasts, got %+v", got)
		}
		for i, p := range got {
			if p.Status != string(domain.HealthStatusWaiting) {
				t.Fatalf("broadcast[%d] unexpected status %q (expected WAITING only)", i, p.Status)
			}
		}
	})

	t.Run("DB error on timeout suppresses HANDSHAKE_FAIL broadcast", func(t *testing.T) {
		store := newMockJoinRequestStorage()
		store.transitionErr = errors.New("db write timeout")
		pub := &mockDownlinkPublisher{}
		broadcaster := &mockNodeStatusBroadcaster{}
		auth := api.NewStaticAuthenticator(map[string]api.Role{
			"admin-tok": api.RoleAdmin,
		})

		var mu sync.Mutex
		var timers []*testHandshakeTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &testHandshakeTimer{delay: d, fn: f}
			mu.Lock()
			timers = append(timers, tm)
			mu.Unlock()
			return tm
		}))

		handler := api.NewJoinRequestHandler(store, pub, auth)
		handler.SetPresenceTracker(tracker)
		handler.SetNodeStatusBroadcaster(broadcaster)
		mux := http.NewServeMux()
		handler.RegisterRoutes(mux)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
		req.Header.Set("Authorization", "Bearer admin-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("approve failed: %d", rec.Code)
		}

		mu.Lock()
		tm := timers[0]
		mu.Unlock()
		tm.fire()

		got := broadcaster.snapshot()
		if len(got) != 1 || got[0].Status != string(domain.HealthStatusWaiting) {
			t.Fatalf("expected only initial WAITING broadcast when timeout DB CAS fails, got %+v", got)
		}
	})
}

type mockSpatialAssigner struct {
	called    bool
	gatewayID string
	nodeID    int
	deviceMAC string
	mapID     *int64
	isAdmin   bool
	err       error
}

func (m *mockSpatialAssigner) AssignApprovedNodeToMap(ctx context.Context, gatewayID string, nodeID int, deviceMAC string, mapID *int64, isAdmin bool) error {
	m.called = true
	m.gatewayID = gatewayID
	m.nodeID = nodeID
	m.deviceMAC = deviceMAC
	m.mapID = mapID
	m.isAdmin = isAdmin
	return m.err
}

func TestJoinRequestHandler_Approve_PostCommitSpatialHookNonRollback(t *testing.T) {
	t.Run("ADMIN approve with map_id passes isAdmin=true and returns map_id", func(t *testing.T) {
		store := newMockJoinRequestStorage()
		pub := &mockDownlinkPublisher{}
		assigner := &mockSpatialAssigner{}
		staticAuth := api.NewStaticAuthenticator(map[string]api.Role{"admin-tok": api.RoleAdmin})

		handler := api.NewJoinRequestHandler(store, pub, staticAuth)
		handler.SetSpatialAssigner(assigner)
		mux := http.NewServeMux()
		handler.RegisterRoutes(mux)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", strings.NewReader(`{"map_id":"3"}`))
		req.Header.Set("Authorization", "Bearer admin-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d (%s)", rec.Code, rec.Body.String())
		}
		if !assigner.called || !assigner.isAdmin || assigner.mapID == nil || *assigner.mapID != 3 {
			t.Fatalf("unexpected assigner invocation: %+v", assigner)
		}
		var resp map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		if resp["map_id"] != "3" {
			t.Fatalf("expected map_id=3 in response, got %+v", resp)
		}
	})

	t.Run("OPERATOR approve with unmapped gateway returns 200 OK with map_assignment_warning and never rolls back", func(t *testing.T) {
		store := newMockJoinRequestStorage()
		pub := &mockDownlinkPublisher{}
		assigner := &mockSpatialAssigner{
			err: domain.NewSpatialError(domain.ErrGatewayNotAssignedToMap, domain.ErrCodeGatewayNotAssignedToMap, 409, domain.ErrGatewayNotAssignedToMap.Error(), nil),
		}
		staticAuth := api.NewStaticAuthenticator(map[string]api.Role{"op-tok": api.RoleOperator})

		handler := api.NewJoinRequestHandler(store, pub, staticAuth)
		handler.SetSpatialAssigner(assigner)
		mux := http.NewServeMux()
		handler.RegisterRoutes(mux)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", strings.NewReader(`{"map_id":"3"}`))
		req.Header.Set("Authorization", "Bearer op-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("post-commit spatial warning must NOT fail approve: got %d (%s)", rec.Code, rec.Body.String())
		}
		if assigner.isAdmin {
			t.Fatalf("expected isAdmin=false for OPERATOR")
		}
		var resp map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		warn, _ := resp["map_assignment_warning"].(string)
		if !strings.Contains(warn, domain.ErrCodeGatewayNotAssignedToMap) {
			t.Fatalf("expected map_assignment_warning with GATEWAY_NOT_ASSIGNED_TO_MAP, got %+v", resp)
		}
	})
}
