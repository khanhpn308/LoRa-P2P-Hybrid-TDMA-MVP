package storage_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

func TestPostgresJoinRequestStorage_IsDeviceRegistered_Success(t *testing.T) {
	db := initMockDB("default")
	store := storage.NewPostgresJoinRequestStorage(db)

	isRegistered, err := store.IsDeviceRegistered(context.Background(), "001122334455")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !isRegistered {
		t.Fatalf("expected device to be registered, got false")
	}
}

func TestPostgresJoinRequestStorage_IsDeviceRegistered_NotFound(t *testing.T) {
	db := initMockDB("device_unregistered")
	store := storage.NewPostgresJoinRequestStorage(db)

	isRegistered, err := store.IsDeviceRegistered(context.Background(), "001122334455")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if isRegistered {
		t.Fatalf("expected device to be unregistered, got true")
	}
}

func TestPostgresJoinRequestStorage_IsDeviceRegistered_InvalidMAC(t *testing.T) {
	db := initMockDB("default")
	store := storage.NewPostgresJoinRequestStorage(db)

	tests := []struct {
		name string
		mac  string
	}{
		{name: "too short", mac: "112233"},
		{name: "invalid hex", mac: "0011223344zz"},
		{name: "too long", mac: "00112233445566"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			isRegistered, err := store.IsDeviceRegistered(context.Background(), tt.mac)
			if err == nil {
				t.Fatalf("expected error for invalid MAC %q, got nil", tt.mac)
			}
			if isRegistered {
				t.Fatalf("expected isRegistered false for invalid MAC %q", tt.mac)
			}
		})
	}
}

func TestPostgresJoinRequestStorage_ApproveRequest_PurgesOrphanEvents(t *testing.T) {
	db := initMockDB("default")
	store := storage.NewPostgresJoinRequestStorage(db)

	mockExecMu.Lock()
	mockExecQueries = nil
	mockExecMu.Unlock()

	req, err := store.ApproveRequest(context.Background(), 10, nil)
	if err != nil {
		t.Fatalf("unexpected error approving request: %v", err)
	}

	if req == nil || req.Status != "APPROVED" {
		t.Fatalf("expected status APPROVED, got %+v", req)
	}
	if req.AssignedNodeID == nil || *req.AssignedNodeID != 1 {
		t.Fatalf("expected assigned_node_id 1, got %v", req.AssignedNodeID)
	}

	mockExecMu.Lock()
	queries := make([]string, len(mockExecQueries))
	copy(queries, mockExecQueries)
	mockExecMu.Unlock()

	var foundEventPurge bool
	for _, q := range queries {
		if strings.Contains(strings.ToLower(q), "delete from events where gateway_id = $1 and node_id = $2") {
			foundEventPurge = true
			break
		}
	}

	if !foundEventPurge {
		t.Fatalf("expected orphan event purge query 'DELETE FROM events WHERE gateway_id = $1 AND node_id = $2;' to be executed, but got: %+v", queries)
	}

	var foundWaitingHealth bool
	for _, q := range queries {
		lq := strings.ToLower(q)
		if strings.Contains(lq, "insert into node_health") {
			if !strings.Contains(q, "'WAITING'") {
				t.Fatalf("expected ApproveRequest to set initial health_status = 'WAITING', got query: %s", q)
			}
			if strings.Contains(q, "'ONLINE'") {
				t.Fatalf("ApproveRequest must not set initial health_status = 'ONLINE', got query: %s", q)
			}
			foundWaitingHealth = true
		}
	}
	if !foundWaitingHealth {
		t.Fatalf("expected node_health upsert query to be executed, got: %+v", queries)
	}
}

func TestPostgresJoinRequestStorage_CreateOrUpdate_NewRequest(t *testing.T) {
	db := initMockDB("default")
	store := storage.NewPostgresJoinRequestStorage(db)

	req := &domain.DeviceJoinRequest{
		DeviceMAC: "001122334455",
		GatewayID: "gw01",
		RSSI:      -70,
		SNR:       8.5,
	}

	saved, isNew, err := store.CreateOrUpdateJoinRequest(context.Background(), req)
	if err != nil {
		t.Fatalf("unexpected error creating join request: %v", err)
	}
	if !isNew {
		t.Fatal("expected isNew=true for new join request")
	}
	if saved.ID != 101 {
		t.Fatalf("expected ID 101, got %d", saved.ID)
	}
	if saved.Status != "PENDING" {
		t.Fatalf("expected status PENDING, got %s", saved.Status)
	}
}

func TestPostgresJoinRequestStorage_CreateOrUpdate_PendingDuplicate(t *testing.T) {
	db := initMockDB("join_req_pending")
	store := storage.NewPostgresJoinRequestStorage(db)

	req := &domain.DeviceJoinRequest{
		DeviceMAC: "001122334455",
		GatewayID: "gw01",
		RSSI:      -65,
		SNR:       9.0,
	}

	saved, isNew, err := store.CreateOrUpdateJoinRequest(context.Background(), req)
	if err != nil {
		t.Fatalf("unexpected error updating join request: %v", err)
	}
	if isNew {
		t.Fatal("expected isNew=false for duplicate pending join request")
	}
	if saved.ID != 10 {
		t.Fatalf("expected ID 10, got %d", saved.ID)
	}
	if saved.Status != "PENDING" {
		t.Fatalf("expected status PENDING, got %s", saved.Status)
	}
}

func TestPostgresJoinRequestStorage_CreateOrUpdate_AlreadyApproved(t *testing.T) {
	db := initMockDB("join_req_approved")
	store := storage.NewPostgresJoinRequestStorage(db)

	req := &domain.DeviceJoinRequest{
		DeviceMAC: "001122334455",
		GatewayID: "gw01",
		RSSI:      -60,
		SNR:       11.0,
	}

	saved, isNew, err := store.CreateOrUpdateJoinRequest(context.Background(), req)
	if err != nil {
		t.Fatalf("unexpected error checking approved request: %v", err)
	}
	if isNew {
		t.Fatal("expected isNew=false for already approved device")
	}
	if saved.Status != "APPROVED" {
		t.Fatalf("expected status APPROVED, got %s", saved.Status)
	}
	if saved.AssignedNodeID == nil || *saved.AssignedNodeID != 5 {
		t.Fatalf("expected assigned node ID 5, got %v", saved.AssignedNodeID)
	}
}

func TestPostgresJoinRequestStorage_RejectRequestWithDetails_Success(t *testing.T) {
	db := initMockDB("default")
	store := storage.NewPostgresJoinRequestStorage(db)

	rejected, err := store.RejectRequestWithDetails(context.Background(), 10)
	if err != nil {
		t.Fatalf("unexpected error rejecting request: %v", err)
	}
	if rejected == nil || rejected.Status != "REJECTED" {
		t.Fatalf("expected status REJECTED, got %+v", rejected)
	}
	if rejected.DeviceMAC != "001122334455" {
		t.Fatalf("expected MAC 001122334455, got %s", rejected.DeviceMAC)
	}
	if rejected.GatewayID != "gw01" {
		t.Fatalf("expected GatewayID gw01, got %s", rejected.GatewayID)
	}
}

func TestPostgresJoinRequestStorage_RejectRequestWithDetails_NotFound(t *testing.T) {
	db := initMockDB("join_req_not_found")
	store := storage.NewPostgresJoinRequestStorage(db)

	_, err := store.RejectRequestWithDetails(context.Background(), 999)
	if err == nil || !strings.Contains(err.Error(), "join request not found") {
		t.Fatalf("expected ErrRequestNotFound, got %v", err)
	}
}

var (
	casDriverOnce sync.Once
	casMockMu     sync.Mutex
	casMockCalls  []casMockExecCall
)

type casMockExecCall struct {
	query string
	args  []driver.Value
}

type casMockDriver struct{}

func (d *casMockDriver) Open(name string) (driver.Conn, error) {
	return &casMockConn{mode: name}, nil
}

type casMockConn struct{ mode string }

func (c *casMockConn) Prepare(query string) (driver.Stmt, error) {
	return &casMockStmt{query: query, mode: c.mode}, nil
}
func (c *casMockConn) Close() error              { return nil }
func (c *casMockConn) Begin() (driver.Tx, error) { return &casMockTx{}, nil }

type casMockTx struct{}

func (t *casMockTx) Commit() error   { return nil }
func (t *casMockTx) Rollback() error { return nil }

type casMockStmt struct {
	query string
	mode  string
}

func (s *casMockStmt) Close() error                              { return nil }
func (s *casMockStmt) NumInput() int                             { return -1 }
func (s *casMockStmt) Query([]driver.Value) (driver.Rows, error) { return nil, errors.New("unused") }
func (s *casMockStmt) Exec(args []driver.Value) (driver.Result, error) {
	casMockMu.Lock()
	casMockCalls = append(casMockCalls, casMockExecCall{query: s.query, args: append([]driver.Value(nil), args...)})
	casMockMu.Unlock()
	switch s.mode {
	case "zero_rows":
		return driver.RowsAffected(0), nil
	case "exec_err":
		return nil, errors.New("db error")
	default:
		return driver.RowsAffected(1), nil
	}
}

func initCASMockDB(mode string) *sql.DB {
	casDriverOnce.Do(func() {
		sql.Register("mock_cas_join_req", &casMockDriver{})
	})
	db, err := sql.Open("mock_cas_join_req", mode)
	if err != nil {
		panic(err)
	}
	return db
}

func TestPostgresJoinRequestStorage_TransitionNodeHealthStatus(t *testing.T) {
	t.Run("CAS transition WAITING -> ONLINE updates 1 row", func(t *testing.T) {
		casMockMu.Lock()
		casMockCalls = nil
		casMockMu.Unlock()

		store := storage.NewPostgresJoinRequestStorage(initCASMockDB("one_row"))
		updated, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatusOnline)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !updated {
			t.Fatalf("expected updated=true, got false")
		}

		casMockMu.Lock()
		defer casMockMu.Unlock()
		if len(casMockCalls) != 1 {
			t.Fatalf("expected 1 SQL exec, got %d", len(casMockCalls))
		}
		lq := strings.ToLower(casMockCalls[0].query)
		if !strings.Contains(lq, "update node_health") ||
			!strings.Contains(lq, "where gateway_id = $2") ||
			!strings.Contains(lq, "and node_id = $3") ||
			!strings.Contains(lq, "and health_status = $4") {
			t.Fatalf("unexpected CAS SQL query: %s", casMockCalls[0].query)
		}
		args := casMockCalls[0].args
		if len(args) != 4 || args[0] != "ONLINE" || args[1] != "gw01" || args[2] != int64(5) || args[3] != "WAITING" {
			t.Fatalf("unexpected CAS args: %#v", args)
		}
	})

	t.Run("CAS mismatch returns updated=false without error", func(t *testing.T) {
		store := storage.NewPostgresJoinRequestStorage(initCASMockDB("zero_rows"))
		updated, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatusHandshakeFail)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if updated {
			t.Fatalf("expected updated=false on CAS mismatch")
		}
	})

	t.Run("DB error propagates", func(t *testing.T) {
		store := storage.NewPostgresJoinRequestStorage(initCASMockDB("exec_err"))
		updated, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatusOnline)
		if err == nil || updated {
			t.Fatalf("expected error and updated=false, got updated=%v err=%v", updated, err)
		}
	})

	t.Run("invalid arguments fail validation before SQL", func(t *testing.T) {
		store := storage.NewPostgresJoinRequestStorage(initCASMockDB("exec_err"))
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "bad gw!", 5, domain.HealthStatusWaiting, domain.HealthStatusOnline); err == nil {
			t.Fatalf("expected error for invalid gateway_id")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 0, domain.HealthStatusWaiting, domain.HealthStatusOnline); err == nil {
			t.Fatalf("expected error for node_id=0")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 255, domain.HealthStatusWaiting, domain.HealthStatusOnline); err == nil {
			t.Fatalf("expected error for node_id=255")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatus("BOGUS"), domain.HealthStatusOnline); err == nil {
			t.Fatalf("expected error for invalid fromStatus")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatus("BOGUS")); err == nil {
			t.Fatalf("expected error for invalid toStatus")
		}
	})
}
