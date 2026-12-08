package api_test

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/api"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/presence"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

type mockMonitoringStorage struct {
	gateways map[string]*domain.GatewayStatusRecord
	nodes    []domain.NodeSummary
	gwErr    error
	nodeErr  error
}

func newMockMonitoringStorage() *mockMonitoringStorage {
	return &mockMonitoringStorage{
		gateways: make(map[string]*domain.GatewayStatusRecord),
	}
}

func (m *mockMonitoringStorage) UpsertGatewayStatus(ctx context.Context, status *domain.GatewayStatusRecord) error {
	m.gateways[status.GatewayID] = status
	return nil
}

func (m *mockMonitoringStorage) GetGatewayStatus(ctx context.Context, gatewayID string) (*domain.GatewayStatusRecord, error) {
	if m.gwErr != nil {
		return nil, m.gwErr
	}
	rec, ok := m.gateways[gatewayID]
	if !ok {
		return nil, storage.ErrGatewayStatusNotFound
	}
	return rec, nil
}

func (m *mockMonitoringStorage) ListNodes(ctx context.Context, filter domain.NodeFilter) (*domain.NodePage, error) {
	if m.nodeErr != nil {
		return nil, m.nodeErr
	}

	var filtered []domain.NodeSummary
	for _, n := range m.nodes {
		if filter.GatewayID != "" && n.GatewayID != filter.GatewayID {
			continue
		}
		if filter.Status != "" && n.Status != filter.Status {
			continue
		}
		filtered = append(filtered, n)
	}

	var nextCursor *string
	if len(filtered) > filter.Limit {
		c := "2"
		nextCursor = &c
		filtered = filtered[:filter.Limit]
	}

	return &domain.NodePage{
		Items:      filtered,
		NextCursor: nextCursor,
	}, nil
}

func (m *mockMonitoringStorage) ListGateways(ctx context.Context) ([]*domain.GatewayItem, error) {
	if m.gwErr != nil {
		return nil, m.gwErr
	}
	var res []*domain.GatewayItem
	for _, gw := range m.gateways {
		res = append(res, &domain.GatewayItem{
			GatewayID: gw.GatewayID,
			Mode:      string(gw.Mode),
			NodeCount: gw.NodeCount,
		})
	}
	return res, nil
}

func (m *mockMonitoringStorage) CreateGateway(ctx context.Context, gatewayID, name, location, ipAddress string) error {
	return nil
}

func (m *mockMonitoringStorage) DeleteGateway(ctx context.Context, gatewayID string) error {
	if m.gwErr != nil {
		return m.gwErr
	}
	delete(m.gateways, gatewayID)
	return nil
}

func (m *mockMonitoringStorage) DeleteNode(ctx context.Context, nodeID string) error {
	if m.nodeErr != nil {
		return m.nodeErr
	}
	var remaining []domain.NodeSummary
	for _, n := range m.nodes {
		if fmt.Sprintf("%d", n.NodeID) != nodeID && fmt.Sprintf("N-%03d", n.NodeID) != nodeID {
			remaining = append(remaining, n)
		}
	}
	m.nodes = remaining
	return nil
}

func TestMonitoringHandler_GetGatewayStatus_Table(t *testing.T) {
	now := time.Now().UTC()
	staleTime := now.Add(-10 * time.Minute)

	tests := []struct {
		name             string
		gatewayID        string
		storedRecord     *domain.GatewayStatusRecord
		storageErr       error
		offlineThreshold time.Duration
		expectedStatus   int
		expectedMode     string
	}{
		{
			name:      "active fresh gateway returns 200 with ACTIVE mode",
			gatewayID: "gw-active",
			storedRecord: &domain.GatewayStatusRecord{
				GatewayID:             "gw-active",
				GatewayEpoch:          "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
				Mode:                  domain.GatewayModeActive,
				ActiveScheduleVersion: 42,
				RFDutyPermille:        150,
				NodeCount:             8,
				LastSeenAt:            now,
			},
			offlineThreshold: 5 * time.Minute,
			expectedStatus:   http.StatusOK,
			expectedMode:     "ACTIVE",
		},
		{
			name:      "stale gateway past threshold returns 200 with OFFLINE mode",
			gatewayID: "gw-stale",
			storedRecord: &domain.GatewayStatusRecord{
				GatewayID:             "gw-stale",
				GatewayEpoch:          "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
				Mode:                  domain.GatewayModeActive,
				ActiveScheduleVersion: 10,
				RFDutyPermille:        0,
				NodeCount:             2,
				LastSeenAt:            staleTime,
			},
			offlineThreshold: 5 * time.Minute,
			expectedStatus:   http.StatusOK,
			expectedMode:     "OFFLINE",
		},
		{
			name:           "gateway not found returns 404",
			gatewayID:      "gw-unknown",
			expectedStatus: http.StatusNotFound,
		},
		{
			name:           "invalid gateway id format returns 422",
			gatewayID:      "gw_invalid@char",
			expectedStatus: http.StatusUnprocessableEntity,
		},
		{
			name:           "storage failure returns 500",
			gatewayID:      "gw-err",
			storageErr:     errors.New("db error"),
			expectedStatus: http.StatusInternalServerError,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store := newMockMonitoringStorage()
			if tc.storedRecord != nil {
				store.gateways[tc.storedRecord.GatewayID] = tc.storedRecord
			}
			store.gwErr = tc.storageErr

			handler := api.NewMonitoringHandler(store, tc.offlineThreshold, nil)
			mux := http.NewServeMux()
			handler.RegisterRoutes(mux)

			req := httptest.NewRequest(http.MethodGet, "/api/v1/gateways/"+tc.gatewayID+"/status", nil)
			rec := httptest.NewRecorder()

			mux.ServeHTTP(rec, req)

			if rec.Code != tc.expectedStatus {
				t.Fatalf("expected status %d, got %d: %s", tc.expectedStatus, rec.Code, rec.Body.String())
			}

			if tc.expectedStatus == http.StatusOK {
				var view domain.GatewayStatusView
				if err := json.NewDecoder(rec.Body).Decode(&view); err != nil {
					t.Fatalf("failed to decode response: %v", err)
				}
				if view.Mode != tc.expectedMode {
					t.Fatalf("expected mode %s, got %s", tc.expectedMode, view.Mode)
				}
				if view.GatewayID != tc.gatewayID {
					t.Fatalf("expected gateway_id %s, got %s", tc.gatewayID, view.GatewayID)
				}
			}
		})
	}
}

func TestMonitoringHandler_ListNodes_Table(t *testing.T) {
	nowStr := time.Now().UTC().Format(time.RFC3339)
	slot1, slot2, slot3 := 1, 2, 3

	mockNodes := []domain.NodeSummary{
		{
			NodeID:         1,
			GatewayID:      "gw-01",
			AssignedSlotID: &slot1,
			LastSeenAt:     &nowStr,
			Status:         "ONLINE",
		},
		{
			NodeID:         2,
			GatewayID:      "gw-01",
			AssignedSlotID: &slot2,
			LastSeenAt:     &nowStr,
			Status:         "OFFLINE",
		},
		{
			NodeID:         3,
			GatewayID:      "gw-02",
			AssignedSlotID: &slot3,
			LastSeenAt:     &nowStr,
			Status:         "ONLINE",
		},
	}

	tests := []struct {
		name           string
		queryURL       string
		storageErr     error
		expectedStatus int
		expectedCount  int
	}{
		{
			name:           "default query returns all nodes",
			queryURL:       "/api/v1/nodes",
			expectedStatus: http.StatusOK,
			expectedCount:  3,
		},
		{
			name:           "filter by gateway_id",
			queryURL:       "/api/v1/nodes?gateway_id=gw-01",
			expectedStatus: http.StatusOK,
			expectedCount:  2,
		},
		{
			name:           "filter by status ONLINE",
			queryURL:       "/api/v1/nodes?status=ONLINE",
			expectedStatus: http.StatusOK,
			expectedCount:  2,
		},
		{
			name:           "filter with limit and pagination",
			queryURL:       "/api/v1/nodes?limit=2&cursor=0",
			expectedStatus: http.StatusOK,
			expectedCount:  2,
		},
		{
			name:           "invalid limit 0 returns 422",
			queryURL:       "/api/v1/nodes?limit=0",
			expectedStatus: http.StatusUnprocessableEntity,
		},
		{
			name:           "invalid limit > 100 returns 422",
			queryURL:       "/api/v1/nodes?limit=101",
			expectedStatus: http.StatusUnprocessableEntity,
		},
		{
			name:           "invalid gateway_id regex returns 422",
			queryURL:       "/api/v1/nodes?gateway_id=invalid!gw",
			expectedStatus: http.StatusUnprocessableEntity,
		},
		{
			name:           "invalid status enum returns 422",
			queryURL:       "/api/v1/nodes?status=INVALID_STATUS",
			expectedStatus: http.StatusUnprocessableEntity,
		},
		{
			name:           "invalid cursor returns 422",
			queryURL:       "/api/v1/nodes?cursor=-5",
			expectedStatus: http.StatusUnprocessableEntity,
		},
		{
			name:           "storage failure returns 500",
			queryURL:       "/api/v1/nodes",
			storageErr:     errors.New("db error"),
			expectedStatus: http.StatusInternalServerError,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store := newMockMonitoringStorage()
			store.nodes = mockNodes
			store.nodeErr = tc.storageErr

			handler := api.NewMonitoringHandler(store, 5*time.Minute, nil)
			mux := http.NewServeMux()
			handler.RegisterRoutes(mux)

			req := httptest.NewRequest(http.MethodGet, tc.queryURL, nil)
			rec := httptest.NewRecorder()

			mux.ServeHTTP(rec, req)

			if rec.Code != tc.expectedStatus {
				t.Fatalf("expected status %d, got %d: %s", tc.expectedStatus, rec.Code, rec.Body.String())
			}

			if tc.expectedStatus == http.StatusOK {
				var page domain.NodePage
				if err := json.NewDecoder(rec.Body).Decode(&page); err != nil {
					t.Fatalf("failed to decode response: %v", err)
				}
				if len(page.Items) != tc.expectedCount {
					t.Fatalf("expected %d items, got %d", tc.expectedCount, len(page.Items))
				}
			}
		})
	}
}

func TestMonitoringHandler_DeleteGateway_Table(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin":    api.RoleAdmin,
		"token-operator": api.RoleOperator,
		"token-viewer":   api.RoleViewer,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	tests := []struct {
		name           string
		gatewayID      string
		token          string
		storageErr     error
		expectedStatus int
	}{
		{
			name:           "missing bearer token returns 401",
			gatewayID:      "gw01",
			token:          "",
			expectedStatus: http.StatusUnauthorized,
		},
		{
			name:           "invalid bearer token returns 401",
			gatewayID:      "gw01",
			token:          "invalid-token",
			expectedStatus: http.StatusUnauthorized,
		},
		{
			name:           "role VIEWER returns 403 Forbidden",
			gatewayID:      "gw01",
			token:          "token-viewer",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "role OPERATOR returns 403 Forbidden",
			gatewayID:      "gw01",
			token:          "token-operator",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "invalid gateway ID format returns 422",
			gatewayID:      "invalid!gw!",
			token:          "token-admin",
			expectedStatus: http.StatusUnprocessableEntity,
		},
		{
			name:           "storage failure returns 500",
			gatewayID:      "gw01",
			token:          "token-admin",
			storageErr:     errors.New("db error"),
			expectedStatus: http.StatusInternalServerError,
		},
		{
			name:           "role ADMIN deletes gateway successfully returns 200",
			gatewayID:      "gw01",
			token:          "token-admin",
			expectedStatus: http.StatusOK,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store := newMockMonitoringStorage()
			store.gwErr = tc.storageErr
			store.gateways["gw01"] = &domain.GatewayStatusRecord{GatewayID: "gw01"}

			handler := api.NewMonitoringHandler(store, 5*time.Minute, nil, staticAuth)
			mux := http.NewServeMux()
			handler.RegisterRoutes(mux)

			req := httptest.NewRequest(http.MethodDelete, "/api/v1/gateways/"+tc.gatewayID, nil)
			if tc.token != "" {
				req.Header.Set("Authorization", "Bearer "+tc.token)
			}
			rec := httptest.NewRecorder()

			mux.ServeHTTP(rec, req)

			if rec.Code != tc.expectedStatus {
				t.Fatalf("expected status %d, got %d: %s", tc.expectedStatus, rec.Code, rec.Body.String())
			}

			if tc.expectedStatus == http.StatusOK {
				var resp map[string]interface{}
				if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
					t.Fatalf("failed to decode response: %v", err)
				}
				if resp["status"] != "DELETED" || resp["gateway_id"] != tc.gatewayID {
					t.Fatalf("unexpected response body: %v", resp)
				}
				if _, exists := store.gateways[tc.gatewayID]; exists {
					t.Fatalf("expected gateway to be deleted from store")
				}
			}
		})
	}
}

func TestMonitoringHandler_DeleteNode_Table(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin":    api.RoleAdmin,
		"token-operator": api.RoleOperator,
		"token-viewer":   api.RoleViewer,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	tests := []struct {
		name           string
		nodeID         string
		token          string
		storageErr     error
		expectedStatus int
	}{
		{
			name:           "missing bearer token returns 401",
			nodeID:         "12",
			token:          "",
			expectedStatus: http.StatusUnauthorized,
		},
		{
			name:           "invalid bearer token returns 401",
			nodeID:         "12",
			token:          "bad-token",
			expectedStatus: http.StatusUnauthorized,
		},
		{
			name:           "role VIEWER returns 403 Forbidden",
			nodeID:         "12",
			token:          "token-viewer",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "role OPERATOR returns 403 Forbidden",
			nodeID:         "12",
			token:          "token-operator",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "storage error returns 500",
			nodeID:         "12",
			token:          "token-admin",
			storageErr:     errors.New("db error"),
			expectedStatus: http.StatusInternalServerError,
		},
		{
			name:           "role ADMIN deletes numeric node returns 200",
			nodeID:         "1",
			token:          "token-admin",
			expectedStatus: http.StatusOK,
		},
		{
			name:           "role ADMIN deletes node by MAC returns 200",
			nodeID:         "aabbccddeeff",
			token:          "token-admin",
			expectedStatus: http.StatusOK,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store := newMockMonitoringStorage()
			store.nodeErr = tc.storageErr
			store.nodes = []domain.NodeSummary{
				{NodeID: 1, GatewayID: "gw01", Status: "ONLINE"},
				{NodeID: 2, GatewayID: "gw01", Status: "OFFLINE"},
			}

			handler := api.NewMonitoringHandler(store, 5*time.Minute, nil, staticAuth)
			mux := http.NewServeMux()
			handler.RegisterRoutes(mux)

			req := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/"+tc.nodeID, nil)
			if tc.token != "" {
				req.Header.Set("Authorization", "Bearer "+tc.token)
			}
			rec := httptest.NewRecorder()

			mux.ServeHTTP(rec, req)

			if rec.Code != tc.expectedStatus {
				t.Fatalf("expected status %d, got %d: %s", tc.expectedStatus, rec.Code, rec.Body.String())
			}

			if tc.expectedStatus == http.StatusOK {
				var resp map[string]interface{}
				if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
					t.Fatalf("failed to decode response: %v", err)
				}
				if resp["status"] != "DELETED" || resp["node_id"] != tc.nodeID {
					t.Fatalf("unexpected response body: %v", resp)
				}
			}
		})
	}
}

func TestMonitoringHandler_CreateGateway_Table(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin":    api.RoleAdmin,
		"token-operator": api.RoleOperator,
		"token-viewer":   api.RoleViewer,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	tests := []struct {
		name           string
		body           string
		token          string
		expectedStatus int
	}{
		{
			name:           "missing bearer token returns 401",
			body:           `{"gateway_id":"gw01","name":"Gateway 1"}`,
			token:          "",
			expectedStatus: http.StatusUnauthorized,
		},
		{
			name:           "empty bearer token returns 401",
			body:           `{"gateway_id":"gw01","name":"Gateway 1"}`,
			token:          " ",
			expectedStatus: http.StatusUnauthorized,
		},
		{
			name:           "invalid bearer token returns 401",
			body:           `{"gateway_id":"gw01","name":"Gateway 1"}`,
			token:          "invalid-token",
			expectedStatus: http.StatusUnauthorized,
		},
		{
			name:           "role VIEWER returns 403 Forbidden",
			body:           `{"gateway_id":"gw01","name":"Gateway 1"}`,
			token:          "token-viewer",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "role OPERATOR returns 403 Forbidden",
			body:           `{"gateway_id":"gw01","name":"Gateway 1"}`,
			token:          "token-operator",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "role ADMIN returns 201 Created",
			body:           `{"gateway_id":"gw01","name":"Gateway 1","location":"Building A","ip_address":"192.168.1.10"}`,
			token:          "token-admin",
			expectedStatus: http.StatusCreated,
		},
		{
			name:           "malformed JSON returns 400 Bad Request",
			body:           `{"gateway_id": invalid_json}`,
			token:          "token-admin",
			expectedStatus: http.StatusBadRequest,
		},
		{
			name:           "invalid gateway ID format returns 422",
			body:           `{"gateway_id":"invalid!gw!","name":"Bad Gateway"}`,
			token:          "token-admin",
			expectedStatus: http.StatusUnprocessableEntity,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store := newMockMonitoringStorage()
			handler := api.NewMonitoringHandler(store, 5*time.Minute, nil, staticAuth)
			mux := http.NewServeMux()
			handler.RegisterRoutes(mux)

			req := httptest.NewRequest(http.MethodPost, "/api/v1/gateways", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			if tc.token != "" {
				if tc.token == " " {
					req.Header.Set("Authorization", "Bearer ")
				} else {
					req.Header.Set("Authorization", "Bearer "+tc.token)
				}
			}
			rec := httptest.NewRecorder()

			mux.ServeHTTP(rec, req)

			if rec.Code != tc.expectedStatus {
				t.Fatalf("expected status %d, got %d: %s", tc.expectedStatus, rec.Code, rec.Body.String())
			}

			if tc.expectedStatus == http.StatusCreated {
				var resp map[string]interface{}
				if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
					t.Fatalf("failed to decode response: %v", err)
				}
				if resp["status"] != "CREATED" || resp["gateway_id"] != "gw01" {
					t.Fatalf("unexpected response body: %v", resp)
				}
			}
		})
	}
}

type mockRevocationPublisher struct {
	calls []struct {
		gatewayID string
		nodeID    int
	}
	err error
}

func (m *mockRevocationPublisher) PublishNodeRevoke(ctx context.Context, gatewayID string, nodeID int) error {
	if m.err != nil {
		return m.err
	}
	m.calls = append(m.calls, struct {
		gatewayID string
		nodeID    int
	}{gatewayID: gatewayID, nodeID: nodeID})
	return nil
}

func TestMonitoringHandler_DeleteNode_PublishesDownlinkRevoke(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin": api.RoleAdmin,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	store := newMockMonitoringStorage()
	store.nodes = []domain.NodeSummary{
		{NodeID: 42, GatewayID: "gw-test-01", Status: "ONLINE"},
	}

	handler := api.NewMonitoringHandler(store, 5*time.Minute, nil, staticAuth)
	pub := &mockRevocationPublisher{}
	handler.SetRevocationPublisher(pub)

	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	req := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/42", nil)
	req.Header.Set("Authorization", "Bearer token-admin")
	rec := httptest.NewRecorder()

	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec.Code, rec.Body.String())
	}

	if len(pub.calls) != 1 {
		t.Fatalf("expected 1 call to PublishNodeRevoke, got %d", len(pub.calls))
	}

	if pub.calls[0].gatewayID != "gw-test-01" {
		t.Fatalf("expected gatewayID gw-test-01, got %s", pub.calls[0].gatewayID)
	}

	if pub.calls[0].nodeID != 42 {
		t.Fatalf("expected nodeID 42, got %d", pub.calls[0].nodeID)
	}
}

func TestMonitoringHandler_DeleteNode_WithGatewayQueryHint(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin": api.RoleAdmin,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	store := newMockMonitoringStorage()
	handler := api.NewMonitoringHandler(store, 5*time.Minute, nil, staticAuth)
	pub := &mockRevocationPublisher{}
	handler.SetRevocationPublisher(pub)

	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	req := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/N-15?gateway_id=gw-custom", nil)
	req.Header.Set("Authorization", "Bearer token-admin")
	rec := httptest.NewRecorder()

	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec.Code, rec.Body.String())
	}

	if len(pub.calls) != 1 {
		t.Fatalf("expected 1 call to PublishNodeRevoke, got %d", len(pub.calls))
	}

	if pub.calls[0].gatewayID != "gw-custom" {
		t.Fatalf("expected gatewayID gw-custom, got %s", pub.calls[0].gatewayID)
	}

	if pub.calls[0].nodeID != 15 {
		t.Fatalf("expected nodeID 15, got %d", pub.calls[0].nodeID)
	}
}

var deleteDriverOnce sync.Once

type mockDeleteExec struct {
	query string
	args  []driver.Value
}

type mockDeleteQuery struct {
	query string
	args  []driver.Value
}

type mockDeleteTracker struct {
	mu             sync.Mutex
	execs          []mockDeleteExec
	queries        []mockDeleteQuery
	assignedNodeID int
	assignedGwID   string
}

func (t *mockDeleteTracker) reset() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.execs = nil
	t.queries = nil
	t.assignedNodeID = 1
	t.assignedGwID = "gw-test-01"
}

func (t *mockDeleteTracker) addExec(q string, args []driver.Value) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.execs = append(t.execs, mockDeleteExec{query: q, args: args})
}

func (t *mockDeleteTracker) addQuery(q string, args []driver.Value) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.queries = append(t.queries, mockDeleteQuery{query: q, args: args})
}

func (t *mockDeleteTracker) getExecs() []mockDeleteExec {
	t.mu.Lock()
	defer t.mu.Unlock()
	res := make([]mockDeleteExec, len(t.execs))
	copy(res, t.execs)
	return res
}

var globalDeleteTracker = &mockDeleteTracker{
	assignedNodeID: 1,
	assignedGwID:   "gw-test-01",
}

type mockDeleteDriver struct{}

func (d *mockDeleteDriver) Open(name string) (driver.Conn, error) {
	return &mockDeleteConn{}, nil
}

type mockDeleteConn struct{}

func (c *mockDeleteConn) Prepare(query string) (driver.Stmt, error) {
	return &mockDeleteStmt{query: query}, nil
}

func (c *mockDeleteConn) Close() error { return nil }
func (c *mockDeleteConn) Begin() (driver.Tx, error) {
	return &mockDeleteTx{}, nil
}
func (c *mockDeleteConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	return &mockDeleteTx{}, nil
}

type mockDeleteTx struct{}

func (t *mockDeleteTx) Commit() error   { return nil }
func (t *mockDeleteTx) Rollback() error { return nil }

type mockDeleteStmt struct {
	query string
}

func (s *mockDeleteStmt) Close() error  { return nil }
func (s *mockDeleteStmt) NumInput() int { return -1 }

func (s *mockDeleteStmt) Exec(args []driver.Value) (driver.Result, error) {
	globalDeleteTracker.addExec(s.query, args)
	return driver.RowsAffected(1), nil
}

func (s *mockDeleteStmt) Query(args []driver.Value) (driver.Rows, error) {
	globalDeleteTracker.addQuery(s.query, args)
	q := strings.ToLower(s.query)

	if strings.Contains(q, "select 1 from device_join_requests") {
		return &mockDeleteRows{cols: []string{"one"}, data: nil}, nil
	}

	if strings.Contains(q, "select distinct lower(device_mac) from device_join_requests") {
		return &mockDeleteRows{cols: []string{"device_mac"}, data: nil}, nil
	}

	if strings.Contains(q, "select gateway_id, assigned_node_id from device_join_requests where lower(device_mac) = $1") {
		globalDeleteTracker.mu.Lock()
		nid := int64(globalDeleteTracker.assignedNodeID)
		gid := globalDeleteTracker.assignedGwID
		globalDeleteTracker.mu.Unlock()
		return &mockDeleteRows{
			cols: []string{"gateway_id", "assigned_node_id"},
			data: [][]driver.Value{{gid, nid}},
		}, nil
	}

	if strings.Contains(q, "from node_health where node_id = $1") {
		globalDeleteTracker.mu.Lock()
		gid := globalDeleteTracker.assignedGwID
		globalDeleteTracker.mu.Unlock()
		return &mockDeleteRows{
			cols: []string{"gateway_id"},
			data: [][]driver.Value{{gid}},
		}, nil
	}

	if strings.Contains(q, "from device_join_requests where assigned_node_id = $1") {
		globalDeleteTracker.mu.Lock()
		gid := globalDeleteTracker.assignedGwID
		globalDeleteTracker.mu.Unlock()
		return &mockDeleteRows{
			cols: []string{"gateway_id"},
			data: [][]driver.Value{{gid}},
		}, nil
	}

	if strings.Contains(q, "select distinct gateway_id from events where node_id = $1") {
		globalDeleteTracker.mu.Lock()
		gid := globalDeleteTracker.assignedGwID
		globalDeleteTracker.mu.Unlock()
		return &mockDeleteRows{
			cols: []string{"gateway_id"},
			data: [][]driver.Value{{gid}},
		}, nil
	}

	return &mockDeleteRows{cols: []string{"id"}, data: nil}, nil
}

type mockDeleteRows struct {
	cols []string
	data [][]driver.Value
	idx  int
}

func (r *mockDeleteRows) Columns() []string {
	return r.cols
}

func (r *mockDeleteRows) Close() error {
	return nil
}

func (r *mockDeleteRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	row := r.data[r.idx]
	for i, val := range row {
		if i < len(dest) {
			dest[i] = val
		}
	}
	r.idx++
	return nil
}

func initMockDeleteDB() *sql.DB {
	deleteDriverOnce.Do(func() {
		sql.Register("mock_delete_postgres", &mockDeleteDriver{})
	})
	db, err := sql.Open("mock_delete_postgres", "default")
	if err != nil {
		panic(err)
	}
	return db
}

func TestMonitoringHandler_DeleteNode_PurgesEventsAndFormats(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin": api.RoleAdmin,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)
	db := initMockDeleteDB()

	tests := []struct {
		name                 string
		nodeIDPath           string
		configuredNodeID     int
		configuredGwID       string
		expectedTargetNodeID int
		expectedEventsTarget int
		expectedGatewayScope string
	}{
		{
			name:                 "numeric ID '1'",
			nodeIDPath:           "1",
			configuredNodeID:     1,
			configuredGwID:       "gw-test-01",
			expectedTargetNodeID: 1,
			expectedEventsTarget: 1,
			expectedGatewayScope: "gw-test-01",
		},
		{
			name:                 "prefixed ID 'N-042'",
			nodeIDPath:           "N-042",
			configuredNodeID:     42,
			configuredGwID:       "gw-test-01",
			expectedTargetNodeID: 42,
			expectedEventsTarget: 42,
			expectedGatewayScope: "gw-test-01",
		},
		{
			name:                 "MAC hex '001122334455' resolves assigned node id",
			nodeIDPath:           "001122334455",
			configuredNodeID:     10,
			configuredGwID:       "gw-test-mac",
			expectedTargetNodeID: 10,
			expectedEventsTarget: 10,
			expectedGatewayScope: "gw-test-mac",
		},
		{
			name:                 "prefixed ID with gateway hint 'N-005?gateway_id=gw-custom-scope'",
			nodeIDPath:           "N-005?gateway_id=gw-custom-scope",
			configuredNodeID:     5,
			configuredGwID:       "gw-test-01",
			expectedTargetNodeID: 5,
			expectedEventsTarget: 5,
			expectedGatewayScope: "gw-custom-scope",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			globalDeleteTracker.reset()
			globalDeleteTracker.assignedNodeID = tc.configuredNodeID
			globalDeleteTracker.assignedGwID = tc.configuredGwID

			tracker := presence.NewTracker()
			tracker.SetNodeStatus(tc.expectedGatewayScope, tc.expectedTargetNodeID, true)
			if !tracker.IsNodeOnline(tc.expectedGatewayScope, tc.expectedTargetNodeID) {
				t.Fatalf("expected node %d on %s to be online before delete", tc.expectedTargetNodeID, tc.expectedGatewayScope)
			}

			store := newMockMonitoringStorage()
			handler := api.NewMonitoringHandler(store, 5*time.Minute, tracker, staticAuth)
			handler.SetDB(db)

			pub := &mockRevocationPublisher{}
			handler.SetRevocationPublisher(pub)

			mux := http.NewServeMux()
			handler.RegisterRoutes(mux)

			req := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/"+tc.nodeIDPath, nil)
			req.Header.Set("Authorization", "Bearer token-admin")
			rec := httptest.NewRecorder()

			mux.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected status 200 OK, got %d: %s", rec.Code, rec.Body.String())
			}

			// Verify presenceTracker was cleared for (expectedGatewayScope, targetNodeID)
			if tracker.IsNodeOnline(tc.expectedGatewayScope, tc.expectedTargetNodeID) {
				t.Fatalf("expected presenceTracker to mark node %d on %s offline after delete", tc.expectedTargetNodeID, tc.expectedGatewayScope)
			}

			// Verify revocation downlink was published
			if len(pub.calls) != 1 {
				t.Fatalf("expected 1 revocation downlink call, got %d", len(pub.calls))
			}
			if pub.calls[0].nodeID != tc.expectedTargetNodeID {
				t.Fatalf("expected revocation call for nodeID %d, got %d", tc.expectedTargetNodeID, pub.calls[0].nodeID)
			}
			if pub.calls[0].gatewayID != tc.expectedGatewayScope {
				t.Fatalf("expected revocation call for gatewayID %s, got %s", tc.expectedGatewayScope, pub.calls[0].gatewayID)
			}

			// Verify database statements executed
			execs := globalDeleteTracker.getExecs()
			var foundEventsDelete, foundHealthDelete, foundRequestsDelete bool
			for _, e := range execs {
				lower := strings.ToLower(e.query)
				if strings.Contains(lower, "delete from events") {
					foundEventsDelete = true
					if len(e.args) < 1 || e.args[0] != int64(tc.expectedEventsTarget) && e.args[0] != tc.expectedEventsTarget {
						t.Errorf("events delete arg 0 expected %d, got %v", tc.expectedEventsTarget, e.args[0])
					}
					if len(e.args) >= 2 && e.args[1] != tc.expectedGatewayScope {
						t.Errorf("events delete arg 1 expected gateway %s, got %v", tc.expectedGatewayScope, e.args[1])
					}
				}
				if strings.Contains(lower, "delete from node_health") {
					foundHealthDelete = true
				}
				if strings.Contains(lower, "delete from device_join_requests") {
					foundRequestsDelete = true
				}
			}

			if !foundEventsDelete {
				t.Fatalf("expected DELETE FROM events to be executed, but not found in execs: %+v", execs)
			}
			if !foundHealthDelete {
				t.Fatalf("expected DELETE FROM node_health to be executed, but not found in execs: %+v", execs)
			}
			if !foundRequestsDelete {
				t.Fatalf("expected DELETE FROM device_join_requests to be executed, but not found in execs: %+v", execs)
			}
		})
	}
}

func TestMonitoringHandler_RFMetrics_NodeListOverlay(t *testing.T) {
	store := newMockMonitoringStorage()
	store.nodes = []domain.NodeSummary{
		{
			NodeID:    12,
			GatewayID: "gw01",
			Status:    "ONLINE",
		},
		{
			NodeID:    13,
			GatewayID: "gw01",
			Status:    "ONLINE",
		},
	}

	tracker := presence.NewTracker()
	rfTracker := tracker.RF()
	chIdx := 4
	rfTracker.UpdateNodeRF("gw01", 12, -88, -7.75, &chIdx, "UP_EVENT", "VERIFIED", "550e8400-e29b-41d4-a716-446655440000", 1001, 123456, 15)

	handler := api.NewMonitoringHandler(store, 5*time.Minute, tracker)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec.Code, rec.Body.String())
	}

	var page domain.NodePage
	if err := json.NewDecoder(rec.Body).Decode(&page); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if len(page.Items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(page.Items))
	}

	var node12, node13 *domain.NodeSummary
	for i := range page.Items {
		if page.Items[i].NodeID == 12 {
			node12 = &page.Items[i]
		}
		if page.Items[i].NodeID == 13 {
			node13 = &page.Items[i]
		}
	}

	if node12 == nil || node13 == nil {
		t.Fatalf("missing expected nodes in response")
	}

	// Verify node 12 overlay
	if node12.LastRssiDbm == nil || *node12.LastRssiDbm != -88 {
		t.Errorf("expected node 12 last_rssi_dbm -88, got %v", node12.LastRssiDbm)
	}
	if node12.LastSnrDb == nil || *node12.LastSnrDb != -7.75 {
		t.Errorf("expected node 12 last_snr_db -7.75, got %v", node12.LastSnrDb)
	}
	if node12.ChannelIdx == nil || *node12.ChannelIdx != 4 {
		t.Errorf("expected node 12 channel_idx 4, got %v", node12.ChannelIdx)
	}
	if node12.RfSource == nil || *node12.RfSource != "UP_EVENT" {
		t.Errorf("expected node 12 rf_source UP_EVENT, got %v", node12.RfSource)
	}
	if node12.RfStale == nil || *node12.RfStale != false {
		t.Errorf("expected node 12 rf_stale false, got %v", node12.RfStale)
	}
	if node12.LastRfAt == nil || *node12.LastRfAt == "" {
		t.Errorf("expected node 12 last_rf_at non-empty")
	}
	if node12.RfAgeSeconds == nil || *node12.RfAgeSeconds < 0 {
		t.Errorf("expected node 12 rf_age_seconds non-negative")
	}

	// Verify node 13 without RF remains nil (never substituted with zero!)
	if node13.LastRssiDbm != nil {
		t.Errorf("expected node 13 last_rssi_dbm nil, got %v", node13.LastRssiDbm)
	}
	if node13.LastSnrDb != nil {
		t.Errorf("expected node 13 last_snr_db nil, got %v", node13.LastSnrDb)
	}
	if node13.LastRfAt != nil {
		t.Errorf("expected node 13 last_rf_at nil, got %v", node13.LastRfAt)
	}
	if node13.RfAgeSeconds != nil {
		t.Errorf("expected node 13 rf_age_seconds nil, got %v", node13.RfAgeSeconds)
	}
	if node13.RfSource != nil {
		t.Errorf("expected node 13 rf_source nil, got %v", node13.RfSource)
	}
	if node13.RfStale != nil {
		t.Errorf("expected node 13 rf_stale nil, got %v", node13.RfStale)
	}
	if node13.ChannelIdx != nil {
		t.Errorf("expected node 13 channel_idx nil, got %v", node13.ChannelIdx)
	}
}

func TestMonitoringHandler_RFMetrics_GatewayStatusOverlay(t *testing.T) {
	store := newMockMonitoringStorage()
	store.gateways["gw01"] = &domain.GatewayStatusRecord{
		GatewayID: "gw01",
		Mode:      domain.GatewayModeActive,
		NodeCount: 5,
	}

	tracker := presence.NewTracker()
	rfTracker := tracker.RF()
	rfTracker.UpdateChannelRF("gw01", 0, -108, "RX_IDLE", "550e8400-e29b-41d4-a716-446655440000", 1002, 123457, 20)

	handler := api.NewMonitoringHandler(store, 5*time.Minute, tracker)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// 1. Test GET /api/v1/gateways/gw01/status
	reqStatus := httptest.NewRequest(http.MethodGet, "/api/v1/gateways/gw01/status", nil)
	recStatus := httptest.NewRecorder()
	mux.ServeHTTP(recStatus, reqStatus)

	if recStatus.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", recStatus.Code, recStatus.Body.String())
	}

	var statusView domain.GatewayStatusView
	if err := json.NewDecoder(recStatus.Body).Decode(&statusView); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if statusView.ChannelRssiDbm == nil || *statusView.ChannelRssiDbm != -108 {
		t.Errorf("expected channel_rssi_dbm -108, got %v", statusView.ChannelRssiDbm)
	}
	if statusView.ChannelSampleContext == nil || *statusView.ChannelSampleContext != "RX_IDLE" {
		t.Errorf("expected channel_sample_context RX_IDLE, got %v", statusView.ChannelSampleContext)
	}
	if statusView.ChannelIdx == nil || *statusView.ChannelIdx != 0 {
		t.Errorf("expected channel_idx 0, got %v", statusView.ChannelIdx)
	}
	if statusView.ChannelRfStale == nil || *statusView.ChannelRfStale != false {
		t.Errorf("expected channel_rf_stale false, got %v", statusView.ChannelRfStale)
	}
	if statusView.ChannelRfAt == nil || *statusView.ChannelRfAt == "" {
		t.Errorf("expected channel_rf_at non-empty")
	}

	// 2. Test GET /api/v1/gateways list overlay
	reqList := httptest.NewRequest(http.MethodGet, "/api/v1/gateways", nil)
	recList := httptest.NewRecorder()
	mux.ServeHTTP(recList, reqList)

	if recList.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", recList.Code, recList.Body.String())
	}

	var gwList []*domain.GatewayItem
	if err := json.NewDecoder(recList.Body).Decode(&gwList); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if len(gwList) != 1 {
		t.Fatalf("expected 1 gateway item, got %d", len(gwList))
	}
	if gwList[0].ChannelRssiDbm == nil || *gwList[0].ChannelRssiDbm != -108 {
		t.Errorf("expected list gateway channel_rssi_dbm -108, got %v", gwList[0].ChannelRssiDbm)
	}
	if gwList[0].ChannelSampleContext == nil || *gwList[0].ChannelSampleContext != "RX_IDLE" {
		t.Errorf("expected list gateway channel_sample_context RX_IDLE, got %v", gwList[0].ChannelSampleContext)
	}
}

func TestMonitoringHandler_RFMetrics_CleanupOnDelete(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin": api.RoleAdmin,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	store := newMockMonitoringStorage()
	store.gateways["gw01"] = &domain.GatewayStatusRecord{GatewayID: "gw01"}
	store.nodes = []domain.NodeSummary{
		{NodeID: 12, GatewayID: "gw01"},
	}

	tracker := presence.NewTracker()
	rfTracker := tracker.RF()
	chIdx := 2
	rfTracker.UpdateNodeRF("gw01", 12, -75, 4.5, &chIdx, "UP_EVENT", "VERIFIED", "550e8400-e29b-41d4-a716-446655440000", 10, 100, 0)
	rfTracker.UpdateChannelRF("gw01", 0, -105, "RX_IDLE", "550e8400-e29b-41d4-a716-446655440000", 11, 101, 0)

	handler := api.NewMonitoringHandler(store, 5*time.Minute, tracker, staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// 1. Delete Node 12
	reqNodeDel := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/12", nil)
	reqNodeDel.Header.Set("Authorization", "Bearer token-admin")
	recNodeDel := httptest.NewRecorder()
	mux.ServeHTTP(recNodeDel, reqNodeDel)

	if recNodeDel.Code != http.StatusOK {
		t.Fatalf("expected node delete 200 OK, got %d: %s", recNodeDel.Code, recNodeDel.Body.String())
	}
	if view := rfTracker.GetNodeRFView("gw01", 12); view != nil {
		t.Fatalf("expected node 12 RF view to be purged after delete, got %+v", view)
	}

	// 2. Delete Gateway gw01
	reqGwDel := httptest.NewRequest(http.MethodDelete, "/api/v1/gateways/gw01", nil)
	reqGwDel.Header.Set("Authorization", "Bearer token-admin")
	recGwDel := httptest.NewRecorder()
	mux.ServeHTTP(recGwDel, reqGwDel)

	if recGwDel.Code != http.StatusOK {
		t.Fatalf("expected gateway delete 200 OK, got %d: %s", recGwDel.Code, recGwDel.Body.String())
	}
	if chView := rfTracker.GetChannelRFView("gw01", 0); chView != nil {
		t.Fatalf("expected gateway gw01 channel RF view to be purged after delete, got %+v", chView)
	}
}

func TestMonitoringHandler_RFMetrics_GatewayRebootAndRESTOverlay(t *testing.T) {
	authMap := map[string]api.Role{
		"token-viewer": api.RoleViewer,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	store := newMockMonitoringStorage()
	store.gateways["gw-a"] = &domain.GatewayStatusRecord{GatewayID: "gw-a"}
	store.nodes = []domain.NodeSummary{
		{NodeID: 3, GatewayID: "gw-a", Status: "ACTIVE"},
	}

	tracker := presence.NewTracker()
	rfTracker := tracker.RF()
	handler := api.NewMonitoringHandler(store, 5*time.Minute, tracker, staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	epoch1 := "550e8400-e29b-41d4-a716-446655440001"
	epoch2 := "550e8400-e29b-41d4-a716-446655440002"
	chIdx := 2

	// Pre-reboot: sample from epoch1 with seq 62
	rfTracker.UpdateNodeRF("gw-a", 3, -20, 6.5, &chIdx, "UP_EVENT", "VERIFIED", epoch1, 62, 62000, 0)

	// Query REST GET /api/v1/nodes?gateway_id=gw-a
	req1 := httptest.NewRequest(http.MethodGet, "/api/v1/nodes?gateway_id=gw-a", nil)
	req1.Header.Set("Authorization", "Bearer token-viewer")
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, req1)

	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec1.Code, rec1.Body.String())
	}
	var page1 domain.NodePage
	if err := json.Unmarshal(rec1.Body.Bytes(), &page1); err != nil {
		t.Fatalf("failed to decode JSON: %v", err)
	}
	if len(page1.Items) != 1 || *page1.Items[0].LastRssiDbm != -20 || *page1.Items[0].LastSnrDb != 6.5 {
		t.Fatalf("unexpected pre-reboot REST values: %+v", page1.Items)
	}

	// Reboot: Gateway restarts, epoch2 arrives with reset seq = 1 and fresh metrics (-72 dBm, 9.25 dB)
	rfTracker.UpdateNodeRF("gw-a", 3, -72, 9.25, &chIdx, "UP_EVENT", "VERIFIED", epoch2, 1, 1000, 0)

	// Query REST GET /api/v1/nodes?gateway_id=gw-a
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/nodes?gateway_id=gw-a", nil)
	req2.Header.Set("Authorization", "Bearer token-viewer")
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)

	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var page2 domain.NodePage
	if err := json.Unmarshal(rec2.Body.Bytes(), &page2); err != nil {
		t.Fatalf("failed to decode JSON: %v", err)
	}
	if len(page2.Items) != 1 || *page2.Items[0].LastRssiDbm != -72 || *page2.Items[0].LastSnrDb != 9.25 {
		t.Fatalf("REST overlay did not reflect post-reboot epoch2 metrics: %+v", page2.Items)
	}
	if *page2.Items[0].RfStale != false {
		t.Fatalf("expected rf_stale=false for fresh packet, got true")
	}

	// Late packet from retired epoch1: rejected
	ok := rfTracker.UpdateNodeRF("gw-a", 3, -20, 6.5, &chIdx, "UP_EVENT", "VERIFIED", epoch1, 63, 63000, 0)
	if ok {
		t.Fatalf("expected late packet from retired epoch1 to be rejected")
	}

	// REST still returns epoch2 metrics
	req3 := httptest.NewRequest(http.MethodGet, "/api/v1/nodes?gateway_id=gw-a", nil)
	req3.Header.Set("Authorization", "Bearer token-viewer")
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, req3)
	var page3 domain.NodePage
	if err := json.Unmarshal(rec3.Body.Bytes(), &page3); err != nil {
		t.Fatalf("failed to decode JSON: %v", err)
	}
	if len(page3.Items) != 1 || *page3.Items[0].LastRssiDbm != -72 || *page3.Items[0].LastSnrDb != 9.25 {
		t.Fatalf("REST overlay was corrupted by retired epoch1: %+v", page3.Items)
	}
}

type fakeMonitorTimer struct {
	mu      sync.Mutex
	stopped bool
	fn      func()
}

func (f *fakeMonitorTimer) Stop() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	was := !f.stopped
	f.stopped = true
	return was
}

func (f *fakeMonitorTimer) isStopped() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stopped
}

func (f *fakeMonitorTimer) fireRaw() {
	if f.fn != nil {
		f.fn()
	}
}

func TestMonitoringHandler_NodeHandshakeStatusesAndFilterAndDeleteCancel(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin":  api.RoleAdmin,
		"token-viewer": api.RoleViewer,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	store := newMockMonitoringStorage()
	store.gateways["gw01"] = &domain.GatewayStatusRecord{GatewayID: "gw01", Mode: domain.GatewayModeActive}
	store.nodes = []domain.NodeSummary{
		{NodeID: 1, GatewayID: "gw01", Status: "WAITING"},
		{NodeID: 2, GatewayID: "gw01", Status: "HANDSHAKE_FAIL"},
		{NodeID: 3, GatewayID: "gw01", Status: "ONLINE"},
		{NodeID: 4, GatewayID: "gw01", Status: "ONLINE"},         // no tracker online -> becomes OFFLINE
		{NodeID: 5, GatewayID: "gw01", Status: "WAITING"},        // DB-only WAITING -> preserved
		{NodeID: 6, GatewayID: "gw01", Status: "HANDSHAKE_FAIL"}, // DB-only HANDSHAKE_FAIL -> preserved
	}

	var mu sync.Mutex
	var timers []*fakeMonitorTimer
	tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
		tm := &fakeMonitorTimer{fn: f}
		mu.Lock()
		timers = append(timers, tm)
		mu.Unlock()
		return tm
	}))

	var timeoutCalls int
	ts := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	tracker.StartHandshake("gw01", 1, 30*time.Second, ts, func(string, int, time.Time) { timeoutCalls++ })
	tracker.StartHandshake("gw01", 2, 30*time.Second, ts, func(string, int, time.Time) { timeoutCalls++ })
	timers[1].fn() // node 2 times out -> HANDSHAKE_FAIL
	tracker.StartHandshake("gw01", 3, 30*time.Second, ts, func(string, int, time.Time) { timeoutCalls++ })
	tracker.CompleteHandshake("gw01", 3) // node 3 -> ONLINE

	handler := api.NewMonitoringHandler(store, 5*time.Minute, tracker, staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// 1. Unfiltered GET /api/v1/nodes preserves WAITING & HANDSHAKE_FAIL (not overwritten to OFFLINE)
	reqAll := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	reqAll.Header.Set("Authorization", "Bearer token-viewer")
	recAll := httptest.NewRecorder()
	mux.ServeHTTP(recAll, reqAll)
	if recAll.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", recAll.Code, recAll.Body.String())
	}
	var allPage domain.NodePage
	if err := json.Unmarshal(recAll.Body.Bytes(), &allPage); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	gotStatuses := make(map[int]string)
	for _, it := range allPage.Items {
		gotStatuses[it.NodeID] = it.Status
	}
	wantStatuses := map[int]string{
		1: "WAITING",
		2: "HANDSHAKE_FAIL",
		3: "ONLINE",
		4: "OFFLINE",
		5: "WAITING",
		6: "HANDSHAKE_FAIL",
	}
	for id, want := range wantStatuses {
		if gotStatuses[id] != want {
			t.Fatalf("node %d: expected status %q, got %q", id, want, gotStatuses[id])
		}
	}

	// 2. Filter ?status=WAITING
	reqWait := httptest.NewRequest(http.MethodGet, "/api/v1/nodes?status=WAITING", nil)
	reqWait.Header.Set("Authorization", "Bearer token-viewer")
	recWait := httptest.NewRecorder()
	mux.ServeHTTP(recWait, reqWait)
	if recWait.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for status=WAITING, got %d: %s", recWait.Code, recWait.Body.String())
	}
	var waitPage domain.NodePage
	if err := json.Unmarshal(recWait.Body.Bytes(), &waitPage); err != nil {
		t.Fatalf("decode waitPage failed: %v", err)
	}
	if len(waitPage.Items) != 2 || waitPage.Items[0].Status != "WAITING" || waitPage.Items[1].Status != "WAITING" {
		t.Fatalf("unexpected WAITING filter result: %+v", waitPage.Items)
	}

	// 3. Filter ?status=HANDSHAKE_FAIL
	reqFail := httptest.NewRequest(http.MethodGet, "/api/v1/nodes?status=HANDSHAKE_FAIL", nil)
	reqFail.Header.Set("Authorization", "Bearer token-viewer")
	recFail := httptest.NewRecorder()
	mux.ServeHTTP(recFail, reqFail)
	if recFail.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for status=HANDSHAKE_FAIL, got %d: %s", recFail.Code, recFail.Body.String())
	}
	var failPage domain.NodePage
	if err := json.Unmarshal(recFail.Body.Bytes(), &failPage); err != nil {
		t.Fatalf("decode failPage failed: %v", err)
	}
	if len(failPage.Items) != 2 || failPage.Items[0].Status != "HANDSHAKE_FAIL" || failPage.Items[1].Status != "HANDSHAKE_FAIL" {
		t.Fatalf("unexpected HANDSHAKE_FAIL filter result: %+v", failPage.Items)
	}

	// 4. DELETE /api/v1/nodes/1 cancels node 1's active handshake timer
	reqDelNode := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/1", nil)
	reqDelNode.Header.Set("Authorization", "Bearer token-admin")
	recDelNode := httptest.NewRecorder()
	mux.ServeHTTP(recDelNode, reqDelNode)
	if recDelNode.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on node delete, got %d: %s", recDelNode.Code, recDelNode.Body.String())
	}
	if !timers[0].isStopped() {
		t.Fatalf("expected node 1 handshake timer to be stopped on delete")
	}
	prevTimeoutCalls := timeoutCalls
	timers[0].fireRaw()
	if timeoutCalls != prevTimeoutCalls {
		t.Fatalf("expected deleted node 1 timer callback to be no-op")
	}

	// 5. DELETE /api/v1/gateways/gw01 cancels remaining handshake timers on gw01
	tracker.StartHandshake("gw01", 9, 30*time.Second, ts, func(string, int, time.Time) { timeoutCalls++ })
	reqDelGw := httptest.NewRequest(http.MethodDelete, "/api/v1/gateways/gw01", nil)
	reqDelGw.Header.Set("Authorization", "Bearer token-admin")
	recDelGw := httptest.NewRecorder()
	mux.ServeHTTP(recDelGw, reqDelGw)
	if recDelGw.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on gateway delete, got %d: %s", recDelGw.Code, recDelGw.Body.String())
	}
	if !timers[3].isStopped() {
		t.Fatalf("expected gw01 node 9 handshake timer to be stopped on gateway delete")
	}
	timers[3].fireRaw()
	if timeoutCalls != prevTimeoutCalls {
		t.Fatalf("expected deleted gateway timer callback to be no-op")
	}
}

func TestMonitoringHandler_MultiGatewayNodeIDIsolation(t *testing.T) {
	authMap := map[string]api.Role{
		"token-admin":  api.RoleAdmin,
		"token-viewer": api.RoleViewer,
	}
	staticAuth := api.NewStaticAuthenticator(authMap)

	store := newMockMonitoringStorage()
	store.gateways["gw-01"] = &domain.GatewayStatusRecord{GatewayID: "gw-01", Mode: domain.GatewayModeActive}
	store.gateways["gw-02"] = &domain.GatewayStatusRecord{GatewayID: "gw-02", Mode: domain.GatewayModeActive}
	store.nodes = []domain.NodeSummary{
		{NodeID: 1, GatewayID: "gw-01", Status: "OFFLINE"},
		{NodeID: 1, GatewayID: "gw-02", Status: "OFFLINE"},
	}

	var mu sync.Mutex
	var timers []*fakeMonitorTimer
	tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
		tm := &fakeMonitorTimer{fn: f}
		mu.Lock()
		timers = append(timers, tm)
		mu.Unlock()
		return tm
	}))
	ts := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

	// (gw-01, 1) is ONLINE via bitmap, while (gw-02, 1) is WAITING
	tracker.SetNodeStatus("gw-01", 1, true)
	tracker.StartHandshake("gw-02", 1, 30*time.Second, ts, nil)

	handler := api.NewMonitoringHandler(store, 5*time.Minute, tracker, staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// 1. GET /api/v1/nodes must show (gw-01, 1) = ONLINE and (gw-02, 1) = WAITING independently
	reqList := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	reqList.Header.Set("Authorization", "Bearer token-viewer")
	recList := httptest.NewRecorder()
	mux.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", recList.Code, recList.Body.String())
	}
	var page domain.NodePage
	if err := json.Unmarshal(recList.Body.Bytes(), &page); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	statuses := make(map[string]string)
	for _, it := range page.Items {
		statuses[it.GatewayID] = it.Status
	}
	if statuses["gw-01"] != "ONLINE" || statuses["gw-02"] != "WAITING" {
		t.Fatalf("expected gw-01=ONLINE and gw-02=WAITING, got %+v", statuses)
	}

	// 2. DELETE /api/v1/nodes/1?gateway_id=gw-02 clears only gw-02, leaving (gw-01, 1) ONLINE
	reqDelNode := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/1?gateway_id=gw-02", nil)
	reqDelNode.Header.Set("Authorization", "Bearer token-admin")
	recDelNode := httptest.NewRecorder()
	mux.ServeHTTP(recDelNode, reqDelNode)
	if recDelNode.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on node delete, got %d: %s", recDelNode.Code, recDelNode.Body.String())
	}
	if !tracker.IsNodeOnline("gw-01", 1) {
		t.Fatalf("DELETE /api/v1/nodes/1?gateway_id=gw-02 clobbered (gw-01, 1) online state")
	}
	if !timers[0].isStopped() {
		t.Fatalf("expected (gw-02, 1) handshake timer to be stopped")
	}

	// 3. Bring (gw-02, 1) and (gw-02, 2) online, then DELETE /api/v1/gateways/gw-02
	tracker.SetNodeStatus("gw-02", 1, true)
	tracker.SetNodeStatus("gw-02", 2, true)
	reqDelGw := httptest.NewRequest(http.MethodDelete, "/api/v1/gateways/gw-02", nil)
	reqDelGw.Header.Set("Authorization", "Bearer token-admin")
	recDelGw := httptest.NewRecorder()
	mux.ServeHTTP(recDelGw, reqDelGw)
	if recDelGw.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on gw-02 delete, got %d: %s", recDelGw.Code, recDelGw.Body.String())
	}
	if tracker.IsNodeOnline("gw-02", 1) || tracker.IsNodeOnline("gw-02", 2) {
		t.Fatalf("expected all gw-02 nodes cleared after DELETE /api/v1/gateways/gw-02")
	}
	if !tracker.IsNodeOnline("gw-01", 1) {
		t.Fatalf("DELETE /api/v1/gateways/gw-02 clobbered (gw-01, 1)")
	}
}

type apiPurgeExec struct {
	query string
	args  []driver.Value
}

type apiPurgeScenario struct {
	mu                  sync.Mutex
	macResolutionRows   [][]driver.Value
	nodeHealthGateways  []string
	joinRequestGateways []string
	eventsGateways      []string
	macsForAssignedNode []string
	otherGatewayRefsMAC bool
	failExecSubstring   string
	failExecErr         error
	execs               []apiPurgeExec
	beginCount          int
	commitCount         int
	rollbackCount       int
}

var (
	apiPurgeDriverOnce sync.Once
	apiPurgeScenarios  sync.Map
	apiPurgeSeq        atomic.Int64
)

type apiPurgeDriver struct{}

func (d *apiPurgeDriver) Open(name string) (driver.Conn, error) {
	v, ok := apiPurgeScenarios.Load(name)
	if !ok {
		return nil, fmt.Errorf("missing api purge scenario: %s", name)
	}
	return &apiPurgeConn{scenario: v.(*apiPurgeScenario)}, nil
}

type apiPurgeConn struct {
	scenario *apiPurgeScenario
}

func (c *apiPurgeConn) Prepare(query string) (driver.Stmt, error) {
	return &apiPurgeStmt{scenario: c.scenario, query: query}, nil
}
func (c *apiPurgeConn) Close() error { return nil }
func (c *apiPurgeConn) Begin() (driver.Tx, error) {
	return c.BeginTx(context.Background(), driver.TxOptions{})
}
func (c *apiPurgeConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	c.scenario.mu.Lock()
	c.scenario.beginCount++
	c.scenario.mu.Unlock()
	return &apiPurgeTx{scenario: c.scenario}, nil
}

type apiPurgeTx struct {
	scenario *apiPurgeScenario
}

func (t *apiPurgeTx) Commit() error {
	t.scenario.mu.Lock()
	t.scenario.commitCount++
	t.scenario.mu.Unlock()
	return nil
}

func (t *apiPurgeTx) Rollback() error {
	t.scenario.mu.Lock()
	t.scenario.rollbackCount++
	t.scenario.mu.Unlock()
	return nil
}

type apiPurgeStmt struct {
	scenario *apiPurgeScenario
	query    string
}

func (s *apiPurgeStmt) Close() error  { return nil }
func (s *apiPurgeStmt) NumInput() int { return -1 }

func (s *apiPurgeStmt) Exec(args []driver.Value) (driver.Result, error) {
	s.scenario.mu.Lock()
	defer s.scenario.mu.Unlock()
	s.scenario.execs = append(s.scenario.execs, apiPurgeExec{
		query: s.query,
		args:  append([]driver.Value(nil), args...),
	})
	if s.scenario.failExecSubstring != "" && strings.Contains(strings.ToLower(s.query), strings.ToLower(s.scenario.failExecSubstring)) {
		if s.scenario.failExecErr != nil {
			return nil, s.scenario.failExecErr
		}
		return nil, errors.New("simulated exec error")
	}
	return driver.RowsAffected(1), nil
}

func (s *apiPurgeStmt) Query(args []driver.Value) (driver.Rows, error) {
	s.scenario.mu.Lock()
	defer s.scenario.mu.Unlock()
	q := strings.ToLower(s.query)

	switch {
	case strings.Contains(q, "select gateway_id, assigned_node_id from device_join_requests"):
		return &mockDeleteRows{cols: []string{"gateway_id", "assigned_node_id"}, data: s.scenario.macResolutionRows}, nil
	case strings.Contains(q, "select gateway_id from node_health"):
		rows := make([][]driver.Value, 0, len(s.scenario.nodeHealthGateways))
		for _, g := range s.scenario.nodeHealthGateways {
			rows = append(rows, []driver.Value{g})
		}
		return &mockDeleteRows{cols: []string{"gateway_id"}, data: rows}, nil
	case strings.Contains(q, "select gateway_id from device_join_requests"):
		rows := make([][]driver.Value, 0, len(s.scenario.joinRequestGateways))
		for _, g := range s.scenario.joinRequestGateways {
			rows = append(rows, []driver.Value{g})
		}
		return &mockDeleteRows{cols: []string{"gateway_id"}, data: rows}, nil
	case strings.Contains(q, "select distinct gateway_id from events"):
		rows := make([][]driver.Value, 0, len(s.scenario.eventsGateways))
		for _, g := range s.scenario.eventsGateways {
			rows = append(rows, []driver.Value{g})
		}
		return &mockDeleteRows{cols: []string{"gateway_id"}, data: rows}, nil
	case strings.Contains(q, "select distinct lower(device_mac) from device_join_requests"):
		rows := make([][]driver.Value, 0, len(s.scenario.macsForAssignedNode))
		for _, m := range s.scenario.macsForAssignedNode {
			rows = append(rows, []driver.Value{m})
		}
		return &mockDeleteRows{cols: []string{"device_mac"}, data: rows}, nil
	case strings.Contains(q, "select 1 from device_join_requests"):
		var rows [][]driver.Value
		if s.scenario.otherGatewayRefsMAC {
			rows = [][]driver.Value{{int64(1)}}
		}
		return &mockDeleteRows{cols: []string{"one"}, data: rows}, nil
	default:
		return &mockDeleteRows{cols: []string{"id"}, data: nil}, nil
	}
}

func openAPIPurgeScenarioDB(t *testing.T, scenario *apiPurgeScenario) *sql.DB {
	t.Helper()
	apiPurgeDriverOnce.Do(func() {
		sql.Register("mock_api_purge_postgres", &apiPurgeDriver{})
	})
	id := fmt.Sprintf("api-purge-%d", apiPurgeSeq.Add(1))
	apiPurgeScenarios.Store(id, scenario)
	t.Cleanup(func() { apiPurgeScenarios.Delete(id) })

	db, err := sql.Open("mock_api_purge_postgres", id)
	if err != nil {
		t.Fatalf("failed to open mock api purge db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func hasAPIPurgeExec(execs []apiPurgeExec, substr string) int {
	for i, e := range execs {
		if strings.Contains(strings.ToLower(e.query), strings.ToLower(substr)) {
			return i
		}
	}
	return -1
}

func TestMonitoringHandler_DeleteNode_PostgresStatusStoragePurge(t *testing.T) {
	staticAuth := api.NewStaticAuthenticator(map[string]api.Role{"token-admin": api.RoleAdmin})
	expectedMACBytes := []byte{0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff}

	tests := []struct {
		name              string
		useSetDB          bool
		deletePath        string
		scenario          *apiPurgeScenario
		wantNodeID        int
		wantRevokeGWs     []string
		wantDeviceDeleted bool
	}{
		{
			name:       "NodePurger store path (h.db == nil) numeric id '1'",
			useSetDB:   false,
			deletePath: "/api/v1/nodes/1",
			scenario: &apiPurgeScenario{
				nodeHealthGateways:  []string{"gw-01"},
				macsForAssignedNode: []string{"aabbccddeeff"},
			},
			wantNodeID:        1,
			wantRevokeGWs:     []string{"gw-01"},
			wantDeviceDeleted: true,
		},
		{
			name:       "SetDB path (h.db != nil) prefixed id 'N-042'",
			useSetDB:   true,
			deletePath: "/api/v1/nodes/N-042",
			scenario: &apiPurgeScenario{
				eventsGateways:      []string{"gw-02"},
				macsForAssignedNode: []string{"aabbccddeeff"},
			},
			wantNodeID:        42,
			wantRevokeGWs:     []string{"gw-02"},
			wantDeviceDeleted: true,
		},
		{
			name:       "NodePurger store path MAC hex 'aabbccddeeff'",
			useSetDB:   false,
			deletePath: "/api/v1/nodes/aabbccddeeff",
			scenario: &apiPurgeScenario{
				macResolutionRows:   [][]driver.Value{{"gw-mac", int64(18)}},
				macsForAssignedNode: []string{"aabbccddeeff"},
			},
			wantNodeID:        18,
			wantRevokeGWs:     []string{"gw-mac"},
			wantDeviceDeleted: true,
		},
		{
			name:       "gateway_id scope with multi-gateway guard skips DELETE FROM devices",
			useSetDB:   false,
			deletePath: "/api/v1/nodes/1?gateway_id=gw-01",
			scenario: &apiPurgeScenario{
				macsForAssignedNode: []string{"aabbccddeeff"},
				otherGatewayRefsMAC: true,
			},
			wantNodeID:        1,
			wantRevokeGWs:     []string{"gw-01"},
			wantDeviceDeleted: false,
		},
		{
			name:       "gateway_id scope without other gateway deletes devices row",
			useSetDB:   false,
			deletePath: "/api/v1/nodes/1?gateway_id=gw-01",
			scenario: &apiPurgeScenario{
				macsForAssignedNode: []string{"aabbccddeeff"},
				otherGatewayRefsMAC: false,
			},
			wantNodeID:        1,
			wantRevokeGWs:     []string{"gw-01"},
			wantDeviceDeleted: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			db := openAPIPurgeScenarioDB(t, tc.scenario)
			tracker := presence.NewTracker()
			tracker.SetNodeStatus(tc.wantRevokeGWs[0], tc.wantNodeID, true)
			if tc.deletePath == "/api/v1/nodes/1?gateway_id=gw-01" {
				tracker.SetNodeStatus("gw-02", tc.wantNodeID, true)
			}
			chIdx := 1
			tracker.RF().UpdateNodeRF(tc.wantRevokeGWs[0], tc.wantNodeID, -80, 5.0, &chIdx, "UP_EVENT", "VERIFIED", "550e8400-e29b-41d4-a716-446655440000", 1, 100, 0)

			var handler *api.MonitoringHandler
			if tc.useSetDB {
				handler = api.NewMonitoringHandler(newMockMonitoringStorage(), 5*time.Minute, tracker, staticAuth)
				handler.SetDB(db)
			} else {
				handler = api.NewMonitoringHandler(storage.NewPostgresStatusStorage(db), 5*time.Minute, tracker, staticAuth)
			}
			pub := &mockRevocationPublisher{}
			handler.SetRevocationPublisher(pub)

			mux := http.NewServeMux()
			handler.RegisterRoutes(mux)

			req := httptest.NewRequest(http.MethodDelete, tc.deletePath, nil)
			req.Header.Set("Authorization", "Bearer token-admin")
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200 OK, got %d: %s", rec.Code, rec.Body.String())
			}
			if tc.scenario.commitCount != 1 {
				t.Fatalf("expected 1 commit, got %d", tc.scenario.commitCount)
			}

			idxQuarantine := hasAPIPurgeExec(tc.scenario.execs, "delete from event_quarantine")
			idxEvents := hasAPIPurgeExec(tc.scenario.execs, "delete from events")
			idxHealth := hasAPIPurgeExec(tc.scenario.execs, "delete from node_health")
			idxJoinReq := hasAPIPurgeExec(tc.scenario.execs, "delete from device_join_requests")
			idxDevices := hasAPIPurgeExec(tc.scenario.execs, "delete from devices")

			if idxQuarantine < 0 || idxEvents < 0 || idxHealth < 0 || idxJoinReq < 0 {
				t.Fatalf("missing expected delete statements: %+v", tc.scenario.execs)
			}
			if idxQuarantine >= idxEvents {
				t.Fatalf("expected event_quarantine delete (%d) before events delete (%d)", idxQuarantine, idxEvents)
			}
			if tc.wantDeviceDeleted {
				if idxDevices < 0 {
					t.Fatalf("expected DELETE FROM devices to execute")
				}
				gotMAC, ok := tc.scenario.execs[idxDevices].args[0].([]byte)
				if !ok || !bytes.Equal(gotMAC, expectedMACBytes) {
					t.Fatalf("expected 6-byte MAC %x, got %#v", expectedMACBytes, tc.scenario.execs[idxDevices].args[0])
				}
			} else if idxDevices != -1 {
				t.Fatalf("expected DELETE FROM devices NOT to execute when another gateway holds MAC")
			}

			if tracker.IsNodeOnline(tc.wantRevokeGWs[0], tc.wantNodeID) {
				t.Fatalf("expected node %d on %s offline after delete", tc.wantNodeID, tc.wantRevokeGWs[0])
			}
			if tc.deletePath == "/api/v1/nodes/1?gateway_id=gw-01" && !tracker.IsNodeOnline("gw-02", tc.wantNodeID) {
				t.Fatalf("expected gw-02 node %d to remain online during gateway-scoped delete", tc.wantNodeID)
			}
			if tracker.RF().GetNodeRFView(tc.wantRevokeGWs[0], tc.wantNodeID) != nil {
				t.Fatalf("expected RF view cleared after node delete")
			}
			if len(pub.calls) != len(tc.wantRevokeGWs) {
				t.Fatalf("expected %d revoke publish calls, got %d", len(tc.wantRevokeGWs), len(pub.calls))
			}
			for i, gw := range tc.wantRevokeGWs {
				if pub.calls[i].gatewayID != gw || pub.calls[i].nodeID != tc.wantNodeID {
					t.Fatalf("revoke call[%d] = %+v, want gw=%s node=%d", i, pub.calls[i], gw, tc.wantNodeID)
				}
			}
		})
	}
}

func TestMonitoringHandler_DeleteNode_RollbackReturnsSafe500(t *testing.T) {
	staticAuth := api.NewStaticAuthenticator(map[string]api.Role{"token-admin": api.RoleAdmin})
	scenario := &apiPurgeScenario{
		nodeHealthGateways:  []string{"gw-01"},
		macsForAssignedNode: []string{"aabbccddeeff"},
		failExecSubstring:   "delete from events",
		failExecErr:         errors.New("pq: DELETE FROM events WHERE node_id = 12 internal_secret_table_detail"),
	}
	db := openAPIPurgeScenarioDB(t, scenario)
	tracker := presence.NewTracker()
	tracker.SetNodeStatus("gw-01", 12, true)
	pub := &mockRevocationPublisher{}

	handler := api.NewMonitoringHandler(storage.NewPostgresStatusStorage(db), 5*time.Minute, tracker, staticAuth)
	handler.SetRevocationPublisher(pub)

	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	req := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/12", nil)
	req.Header.Set("Authorization", "Bearer token-admin")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 Internal Server Error, got %d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if strings.Contains(body, "internal_secret_table_detail") || strings.Contains(body, "DELETE FROM") {
		t.Fatalf("HTTP error response leaked internal SQL details: %s", body)
	}
	if scenario.commitCount != 0 || scenario.rollbackCount == 0 {
		t.Fatalf("expected rollback and 0 commits, got commit=%d rollback=%d", scenario.commitCount, scenario.rollbackCount)
	}
	if !tracker.IsNodeOnline("gw-01", 12) {
		t.Fatalf("expected presenceTracker NOT to clear node on DB rollback")
	}
	if len(pub.calls) != 0 {
		t.Fatalf("expected 0 revocation calls on DB rollback, got %d", len(pub.calls))
	}
}

func TestMonitoringHandler_DeleteNode_IdempotentAndPublishFailurePreserves200(t *testing.T) {
	staticAuth := api.NewStaticAuthenticator(map[string]api.Role{"token-admin": api.RoleAdmin})
	scenario := &apiPurgeScenario{
		nodeHealthGateways:  []string{"gw-01"},
		macsForAssignedNode: []string{"aabbccddeeff"},
	}
	db := openAPIPurgeScenarioDB(t, scenario)
	tracker := presence.NewTracker()
	tracker.SetNodeStatus("gw-01", 12, true)
	pub := &mockRevocationPublisher{err: errors.New("mqtt broker unavailable")}

	handler := api.NewMonitoringHandler(storage.NewPostgresStatusStorage(db), 5*time.Minute, tracker, staticAuth)
	handler.SetRevocationPublisher(pub)

	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	// 1. Delete when PublishNodeRevoke fails -> still returns 200 DELETED.
	req1 := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/12", nil)
	req1.Header.Set("Authorization", "Bearer token-admin")
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200 OK even when PublishNodeRevoke fails, got %d: %s", rec1.Code, rec1.Body.String())
	}
	if tracker.IsNodeOnline("gw-01", 12) {
		t.Fatalf("expected presenceTracker cleared despite PublishNodeRevoke error")
	}

	// 2. Repeated DELETE on already-purged node -> idempotent 200 DELETED.
	scenario.mu.Lock()
	scenario.nodeHealthGateways = nil
	scenario.macsForAssignedNode = nil
	scenario.mu.Unlock()

	req2 := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/12", nil)
	req2.Header.Set("Authorization", "Bearer token-admin")
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected idempotent 200 OK on repeated delete, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var resp map[string]interface{}
	if err := json.NewDecoder(rec2.Body).Decode(&resp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if resp["status"] != "DELETED" || resp["node_id"] != "12" {
		t.Fatalf("unexpected idempotent response body: %+v", resp)
	}
}

func TestMonitoringHandler_DeleteNode_RBACWithPostgresStore(t *testing.T) {
	staticAuth := api.NewStaticAuthenticator(map[string]api.Role{
		"token-operator": api.RoleOperator,
		"token-viewer":   api.RoleViewer,
	})
	scenario := &apiPurgeScenario{}
	db := openAPIPurgeScenarioDB(t, scenario)

	handler := api.NewMonitoringHandler(storage.NewPostgresStatusStorage(db), 5*time.Minute, nil, staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	for _, tc := range []struct {
		name       string
		token      string
		wantStatus int
	}{
		{name: "missing token returns 401", token: "", wantStatus: http.StatusUnauthorized},
		{name: "viewer role returns 403", token: "token-viewer", wantStatus: http.StatusForbidden},
		{name: "operator role returns 403", token: "token-operator", wantStatus: http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/12", nil)
			if tc.token != "" {
				req.Header.Set("Authorization", "Bearer "+tc.token)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != tc.wantStatus {
				t.Fatalf("expected status %d, got %d: %s", tc.wantStatus, rec.Code, rec.Body.String())
			}
			if scenario.beginCount != 0 {
				t.Fatalf("expected 0 DB transactions when RBAC rejects request, got %d", scenario.beginCount)
			}
		})
	}
}

func TestMonitoringHandler_MultiGatewayRFIsolation(t *testing.T) {
	store := &mockMonitoringStorage{
		nodes: []domain.NodeSummary{
			{NodeID: 12, GatewayID: "GW-01", Status: "ONLINE"},
			{NodeID: 12, GatewayID: "GW-02", Status: "ONLINE"},
		},
	}
	rfTracker := presence.NewRFTracker()
	// Only GW-02 has RF telemetry for node 12; GW-01 MUST NOT inherit GW-02's RSSI/SNR (GAP-INT-03).
	rfTracker.UpdateNodeRF("GW-02", 12, -88, 6.5, nil, "UP_EVENT", "550e8400-e29b-41d4-a716-446655440002", "evt-gw2-12", 1, 1000, 1)

	handler := api.NewMonitoringHandler(store, 5*time.Minute, nil)
	handler.SetRFTracker(rfTracker)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/nodes got %d, want 200", rec.Code)
	}

	var page domain.NodePage
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("unmarshal NodePage: %v", err)
	}
	if len(page.Items) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(page.Items))
	}
	for _, item := range page.Items {
		if item.GatewayID == "GW-01" && item.LastRssiDbm != nil {
			t.Fatalf("RF cross-gateway bleed detected: GW-01 node 12 inherited RSSI %d from GW-02", *item.LastRssiDbm)
		}
		if item.GatewayID == "GW-02" && (item.LastRssiDbm == nil || *item.LastRssiDbm != -88) {
			t.Fatalf("expected GW-02 node 12 RSSI -88, got %v", item.LastRssiDbm)
		}
	}
}

func TestMonitoringHandler_DeleteGateway_CleansSpatialPlacementsChildFirst(t *testing.T) {
	staticAuth := api.NewStaticAuthenticator(map[string]api.Role{"token-admin": api.RoleAdmin})
	scenario := &apiPurgeScenario{}
	db := openAPIPurgeScenarioDB(t, scenario)

	handler := api.NewMonitoringHandler(storage.NewPostgresStatusStorage(db), 5*time.Minute, nil, staticAuth)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	req := httptest.NewRequest(http.MethodDelete, "/api/v1/gateways/GW-01", nil)
	req.Header.Set("Authorization", "Bearer token-admin")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/v1/gateways/GW-01 got %d (%s), want 200", rec.Code, rec.Body.String())
	}

	idxNodeSp, idxGWSp, idxGW := -1, -1, -1
	for i, op := range scenario.execs {
		lq := strings.ToLower(op.query)
		if strings.Contains(lq, "delete from node_spatial_placements") {
			idxNodeSp = i
		}
		if strings.Contains(lq, "delete from gateway_spatial_placements") {
			idxGWSp = i
		}
		if strings.Contains(lq, "delete from gateways where gateway_id") {
			idxGW = i
		}
	}
	if !(idxNodeSp >= 0 && idxGWSp >= 0 && idxGW >= 0 && idxNodeSp < idxGWSp && idxGWSp < idxGW) {
		t.Fatalf("expected child-first spatial delete order node_spatial(%d) < gw_spatial(%d) < gateways(%d)", idxNodeSp, idxGWSp, idxGW)
	}
}
