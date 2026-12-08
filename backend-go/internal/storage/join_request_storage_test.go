package storage_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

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

type approveMockCall struct {
	kind  string // "query" or "exec"
	query string
	args  []driver.Value
}

type approveMockState struct {
	mu                   sync.Mutex
	calls                []approveMockCall
	reqExists            bool
	reqID                int64
	reqMAC               string
	reqGatewayID         string
	reqStatus            string
	existingAssignedID   interface{} // nil or int64
	occupiedSlots        map[int64]bool
	nextFreeSlot         int64
	healthUpdatedAt      time.Time
	healthInsertConflict bool
	healthStatusRows     map[string]string // "gw:node" -> status
	healthStatusErr      error
	restartUpdatedAt     time.Time
	restartErr           error
	committed            bool
	rolledBack           bool
}

var (
	approveDriverOnce sync.Once
	approveMockMu     sync.Mutex
	approveMocks      = make(map[string]*approveMockState)
)

type approveMockDriver struct{}

func (d *approveMockDriver) Open(name string) (driver.Conn, error) {
	approveMockMu.Lock()
	state := approveMocks[name]
	approveMockMu.Unlock()
	if state == nil {
		return nil, errors.New("unknown approve mock state: " + name)
	}
	return &approveMockConn{state: state}, nil
}

type approveMockConn struct {
	state *approveMockState
}

func (c *approveMockConn) Prepare(query string) (driver.Stmt, error) {
	return &approveMockStmt{query: query, state: c.state}, nil
}
func (c *approveMockConn) Close() error              { return nil }
func (c *approveMockConn) Begin() (driver.Tx, error) { return &approveMockTx{state: c.state}, nil }

type approveMockTx struct {
	state *approveMockState
}

func (t *approveMockTx) Commit() error {
	t.state.mu.Lock()
	t.state.committed = true
	t.state.mu.Unlock()
	return nil
}

func (t *approveMockTx) Rollback() error {
	t.state.mu.Lock()
	t.state.rolledBack = true
	t.state.mu.Unlock()
	return nil
}

type approveMockRows struct {
	cols []string
	data [][]driver.Value
	idx  int
}

func (r *approveMockRows) Columns() []string { return r.cols }
func (r *approveMockRows) Close() error      { return nil }
func (r *approveMockRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

type approveMockStmt struct {
	query string
	state *approveMockState
}

func (s *approveMockStmt) Close() error  { return nil }
func (s *approveMockStmt) NumInput() int { return -1 }

func (s *approveMockStmt) record(kind string, args []driver.Value) {
	s.state.mu.Lock()
	defer s.state.mu.Unlock()
	s.state.calls = append(s.state.calls, approveMockCall{
		kind:  kind,
		query: s.query,
		args:  append([]driver.Value(nil), args...),
	})
}

func (s *approveMockStmt) Exec(args []driver.Value) (driver.Result, error) {
	s.record("exec", args)
	return driver.RowsAffected(1), nil
}

func (s *approveMockStmt) Query(args []driver.Value) (driver.Rows, error) {
	s.record("query", args)
	lq := strings.ToLower(s.query)

	s.state.mu.Lock()
	defer s.state.mu.Unlock()

	if strings.Contains(lq, "from device_join_requests") && strings.Contains(lq, "for update") {
		if !s.state.reqExists {
			return &approveMockRows{cols: []string{"id", "device_mac", "gateway_id", "status", "assigned_node_id"}}, nil
		}
		return &approveMockRows{
			cols: []string{"id", "device_mac", "gateway_id", "status", "assigned_node_id"},
			data: [][]driver.Value{{
				s.state.reqID,
				s.state.reqMAC,
				s.state.reqGatewayID,
				s.state.reqStatus,
				s.state.existingAssignedID,
			}},
		}, nil
	}

	if strings.Contains(lq, "union all") && strings.Contains(lq, "from node_health") {
		if len(args) >= 2 {
			if slot, ok := args[1].(int64); ok && s.state.occupiedSlots[slot] {
				return &approveMockRows{
					cols: []string{"occupied"},
					data: [][]driver.Value{{int64(1)}},
				}, nil
			}
		}
		return &approveMockRows{cols: []string{"occupied"}}, nil
	}

	if strings.Contains(lq, "generate_series") {
		if s.state.nextFreeSlot <= 0 {
			return &approveMockRows{cols: []string{"id"}}, nil
		}
		return &approveMockRows{
			cols: []string{"id"},
			data: [][]driver.Value{{s.state.nextFreeSlot}},
		}, nil
	}

	if strings.Contains(lq, "insert into node_health") && strings.Contains(lq, "returning updated_at") {
		if s.state.healthInsertConflict && strings.Contains(lq, "do nothing") {
			return &approveMockRows{cols: []string{"updated_at"}}, nil
		}
		return &approveMockRows{
			cols: []string{"updated_at"},
			data: [][]driver.Value{{s.state.healthUpdatedAt}},
		}, nil
	}

	if strings.Contains(lq, "select health_status") && strings.Contains(lq, "from node_health") {
		if s.state.healthStatusErr != nil {
			return nil, s.state.healthStatusErr
		}
		if len(args) >= 2 {
			gw, _ := args[0].(string)
			nid, _ := args[1].(int64)
			key := gw + ":" + strconv.FormatInt(nid, 10)
			if st, ok := s.state.healthStatusRows[key]; ok {
				return &approveMockRows{
					cols: []string{"health_status"},
					data: [][]driver.Value{{st}},
				}, nil
			}
		}
		return &approveMockRows{cols: []string{"health_status"}}, nil
	}

	if strings.Contains(lq, "update node_health") && strings.Contains(lq, "returning updated_at") {
		if s.state.restartErr != nil {
			return nil, s.state.restartErr
		}
		if len(args) >= 2 {
			gw, _ := args[0].(string)
			nid, _ := args[1].(int64)
			key := gw + ":" + strconv.FormatInt(nid, 10)
			if s.state.healthStatusRows[key] == string(domain.HealthStatusHandshakeFail) {
				s.state.healthStatusRows[key] = string(domain.HealthStatusWaiting)
				ts := s.state.restartUpdatedAt
				if ts.IsZero() {
					ts = s.state.healthUpdatedAt
				}
				return &approveMockRows{
					cols: []string{"updated_at"},
					data: [][]driver.Value{{ts}},
				}, nil
			}
		}
		return &approveMockRows{cols: []string{"updated_at"}}, nil
	}

	return &approveMockRows{cols: []string{"ok"}}, nil
}

func openApproveMockDB(t *testing.T, state *approveMockState) *sql.DB {
	t.Helper()
	approveDriverOnce.Do(func() {
		sql.Register("mock_approve_join_req", &approveMockDriver{})
	})
	name := t.Name()
	approveMockMu.Lock()
	approveMocks[name] = state
	approveMockMu.Unlock()
	t.Cleanup(func() {
		approveMockMu.Lock()
		delete(approveMocks, name)
		approveMockMu.Unlock()
	})
	db, err := sql.Open("mock_approve_join_req", name)
	if err != nil {
		t.Fatalf("open approve mock db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestPostgresJoinRequestStorage_ApproveRequest_PurgesOrphanEvents(t *testing.T) {
	healthTS := time.Date(2026, 12, 4, 12, 0, 0, 500000, time.UTC)
	state := &approveMockState{
		reqExists:          true,
		reqID:              10,
		reqMAC:             "001122334455",
		reqGatewayID:       "gw01",
		reqStatus:          "PENDING",
		existingAssignedID: nil,
		nextFreeSlot:       1,
		healthUpdatedAt:    healthTS,
	}
	store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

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
	if !req.UpdatedAt.Equal(healthTS) {
		t.Fatalf("expected returned UpdatedAt to match node_health RETURNING updated_at %v, got %v", healthTS, req.UpdatedAt)
	}

	selReqIdx, lockIdx, findSlotIdx := -1, -1, -1
	updateReqIdx, ensureGwIdx, waitingHealthIdx := -1, -1, -1
	var foundUpdateReqExec, foundEventPurge, foundWaitingHealth bool
	for i, c := range state.calls {
		lq := strings.ToLower(c.query)
		if strings.Contains(lq, "from device_join_requests") && strings.Contains(lq, "for update") {
			selReqIdx = i
		}
		if strings.Contains(lq, "pg_advisory_xact_lock(hashtext($1))") {
			if c.kind != "exec" {
				t.Fatalf("expected pg_advisory_xact_lock to use exec, got %s", c.kind)
			}
			if len(c.args) != 1 || c.args[0] != "gw01" {
				t.Fatalf("expected pg_advisory_xact_lock arg [gw01], got %#v", c.args)
			}
			lockIdx = i
		}
		if strings.Contains(lq, "generate_series") {
			if !strings.Contains(lq, "select node_id from node_health where gateway_id = $1") ||
				!strings.Contains(lq, "union") ||
				!strings.Contains(lq, "select assigned_node_id from device_join_requests") ||
				!strings.Contains(lq, "status = 'approved'") ||
				!strings.Contains(lq, "assigned_node_id is not null") {
				t.Fatalf("expected findSlot to exclude node_health and APPROVED device_join_requests NULL-safely, got query: %s", c.query)
			}
			findSlotIdx = i
		}
		if strings.Contains(lq, "update device_join_requests") {
			if c.kind != "exec" {
				t.Fatalf("expected updateReq to use Exec (not QueryRow), got %s", c.kind)
			}
			if strings.Contains(lq, "returning") {
				t.Fatalf("expected updateReq to omit dead RETURNING clause, got query: %s", c.query)
			}
			foundUpdateReqExec = true
			updateReqIdx = i
		}
		if strings.Contains(lq, "insert into gateways") && strings.Contains(lq, "on conflict (gateway_id) do nothing") {
			ensureGwIdx = i
		}
		if strings.Contains(lq, "delete from events where gateway_id = $1 and node_id = $2") {
			foundEventPurge = true
		}
		if strings.Contains(lq, "insert into node_health") {
			if !strings.Contains(c.query, "'WAITING'") {
				t.Fatalf("expected ApproveRequest to set initial health_status = 'WAITING', got query: %s", c.query)
			}
			if strings.Contains(c.query, "'ONLINE'") {
				t.Fatalf("ApproveRequest must not set initial health_status = 'ONLINE', got query: %s", c.query)
			}
			if !strings.Contains(lq, "on conflict (gateway_id, node_id) do nothing") ||
				strings.Contains(lq, "do update") ||
				!strings.Contains(lq, "returning updated_at") ||
				!strings.Contains(lq, "clock_timestamp()") {
				t.Fatalf("expected first-time insert into node_health to use ON CONFLICT DO NOTHING RETURNING updated_at, got query: %s", c.query)
			}
			foundWaitingHealth = true
			waitingHealthIdx = i
		}
	}
	if selReqIdx < 0 || lockIdx < 0 || findSlotIdx < 0 {
		t.Fatalf("expected selReq, pg_advisory_xact_lock, and findSlot calls; got indices selReq=%d lock=%d findSlot=%d", selReqIdx, lockIdx, findSlotIdx)
	}
	if ensureGwIdx < 0 || !(updateReqIdx < ensureGwIdx && ensureGwIdx < waitingHealthIdx) {
		t.Fatalf("expected INSERT INTO gateways ON CONFLICT DO NOTHING between updateReq (%d) and node_health (%d), got ensureGw=%d", updateReqIdx, waitingHealthIdx, ensureGwIdx)
	}
	if !(selReqIdx < lockIdx && lockIdx < findSlotIdx) {
		t.Fatalf("expected call order selReq (%d) < pg_advisory_xact_lock (%d) < findSlot (%d)", selReqIdx, lockIdx, findSlotIdx)
	}
	if !foundUpdateReqExec {
		t.Fatalf("expected updateReq Exec query to be executed, calls: %+v", state.calls)
	}
	if !foundEventPurge {
		t.Fatalf("expected orphan event purge query to be executed, calls: %+v", state.calls)
	}
	if !foundWaitingHealth {
		t.Fatalf("expected node_health insert query to be executed, calls: %+v", state.calls)
	}
}

func TestPostgresJoinRequestStorage_ApproveRequest_ReapproveAndConflictSafety(t *testing.T) {
	t.Run("re-approve with nil requestedNodeID reuses existing slot 7 with monotonic DO UPDATE upsert", func(t *testing.T) {
		healthTS := time.Date(2026, 12, 4, 13, 0, 0, 123000, time.UTC)
		state := &approveMockState{
			reqExists:          true,
			reqID:              20,
			reqMAC:             "aabbccddeeff",
			reqGatewayID:       "gw01",
			reqStatus:          "APPROVED",
			existingAssignedID: int64(7),
			nextFreeSlot:       1,
			healthUpdatedAt:    healthTS,
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		req, err := store.ApproveRequest(context.Background(), 20, nil)
		if err != nil {
			t.Fatalf("unexpected error on re-approve: %v", err)
		}
		if req.AssignedNodeID == nil || *req.AssignedNodeID != 7 {
			t.Fatalf("expected reused assigned_node_id=7, got %v", req.AssignedNodeID)
		}
		if !req.UpdatedAt.Equal(healthTS) {
			t.Fatalf("expected UpdatedAt=%v, got %v", healthTS, req.UpdatedAt)
		}
		var foundUpsertHealth, foundUpdateReqExec bool
		for _, c := range state.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "generate_series") {
				t.Fatalf("re-approve with existing slot must NOT call findSlot (generate_series)")
			}
			if strings.Contains(lq, "update device_join_requests") {
				if c.kind != "exec" || strings.Contains(lq, "returning") {
					t.Fatalf("expected updateReq Exec without RETURNING, got kind=%s query=%s", c.kind, c.query)
				}
				foundUpdateReqExec = true
			}
			if strings.Contains(lq, "insert into node_health") {
				if !strings.Contains(lq, "on conflict (gateway_id, node_id) do update") ||
					!strings.Contains(lq, "greatest(clock_timestamp(), node_health.updated_at + interval '1 microsecond')") ||
					!strings.Contains(lq, "returning updated_at") {
					t.Fatalf("expected re-approve node_health to use monotonic DO UPDATE RETURNING updated_at, got query: %s", c.query)
				}
				foundUpsertHealth = true
			}
		}
		if !foundUpsertHealth || !foundUpdateReqExec {
			t.Fatalf("expected re-approve upsertHealth=%v and updateReqExec=%v", foundUpsertHealth, foundUpdateReqExec)
		}
	})

	t.Run("re-approve with matching requestedNodeID=7 succeeds and reuses 7", func(t *testing.T) {
		healthTS := time.Date(2026, 12, 4, 13, 1, 0, 0, time.UTC)
		state := &approveMockState{
			reqExists:          true,
			reqID:              21,
			reqMAC:             "aabbccddeeff",
			reqGatewayID:       "gw01",
			reqStatus:          "APPROVED",
			existingAssignedID: int64(7),
			healthUpdatedAt:    healthTS,
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		requested := 7
		req, err := store.ApproveRequest(context.Background(), 21, &requested)
		if err != nil {
			t.Fatalf("unexpected error on matching re-approve: %v", err)
		}
		if req.AssignedNodeID == nil || *req.AssignedNodeID != 7 {
			t.Fatalf("expected assigned_node_id=7, got %v", req.AssignedNodeID)
		}
	})

	t.Run("re-approve with conflicting requestedNodeID=8 returns ErrNodeIDConflict with zero writes", func(t *testing.T) {
		state := &approveMockState{
			reqExists:          true,
			reqID:              22,
			reqMAC:             "aabbccddeeff",
			reqGatewayID:       "gw01",
			reqStatus:          "APPROVED",
			existingAssignedID: int64(7),
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		requested := 8
		req, err := store.ApproveRequest(context.Background(), 22, &requested)
		if !errors.Is(err, storage.ErrNodeIDConflict) {
			t.Fatalf("expected ErrNodeIDConflict, got req=%+v err=%v", req, err)
		}
		for _, c := range state.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "update ") || strings.Contains(lq, "insert ") || strings.Contains(lq, "delete ") {
				t.Fatalf("expected no write queries on conflict, got: %s", c.query)
			}
		}
	})

	t.Run("first-time approve with occupied requestedNodeID=5 locks gateway first and returns ErrNodeIDConflict with zero writes", func(t *testing.T) {
		state := &approveMockState{
			reqExists:          true,
			reqID:              23,
			reqMAC:             "001122334455",
			reqGatewayID:       "gw01",
			reqStatus:          "PENDING",
			existingAssignedID: nil,
			occupiedSlots:      map[int64]bool{5: true},
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		requested := 5
		req, err := store.ApproveRequest(context.Background(), 23, &requested)
		if !errors.Is(err, storage.ErrNodeIDConflict) {
			t.Fatalf("expected ErrNodeIDConflict, got req=%+v err=%v", req, err)
		}
		lockIdx, checkIdx := -1, -1
		for i, c := range state.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "pg_advisory_xact_lock(hashtext($1))") {
				if len(c.args) != 1 || c.args[0] != "gw01" {
					t.Fatalf("expected advisory lock arg gw01, got %#v", c.args)
				}
				lockIdx = i
			}
			if strings.Contains(lq, "union all") && strings.Contains(lq, "from node_health") {
				checkIdx = i
			}
			if strings.Contains(lq, "update ") || strings.Contains(lq, "insert ") || strings.Contains(lq, "delete ") {
				t.Fatalf("expected no write queries on occupied slot conflict, got: %s", c.query)
			}
		}
		if lockIdx < 0 || checkIdx < 0 || lockIdx >= checkIdx {
			t.Fatalf("expected pg_advisory_xact_lock (%d) before checkSlotOccupied (%d)", lockIdx, checkIdx)
		}
	})

	t.Run("first-time approve with free requestedNodeID=5 succeeds with DO NOTHING insert", func(t *testing.T) {
		healthTS := time.Date(2026, 12, 4, 13, 2, 0, 0, time.UTC)
		state := &approveMockState{
			reqExists:          true,
			reqID:              24,
			reqMAC:             "001122334455",
			reqGatewayID:       "gw01",
			reqStatus:          "PENDING",
			existingAssignedID: nil,
			occupiedSlots:      map[int64]bool{},
			healthUpdatedAt:    healthTS,
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		requested := 5
		req, err := store.ApproveRequest(context.Background(), 24, &requested)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if req.AssignedNodeID == nil || *req.AssignedNodeID != 5 {
			t.Fatalf("expected assigned_node_id=5, got %v", req.AssignedNodeID)
		}
		lockIdx, checkIdx := -1, -1
		var foundDoNothing bool
		for i, c := range state.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "pg_advisory_xact_lock(hashtext($1))") {
				lockIdx = i
			}
			if strings.Contains(lq, "union all") && strings.Contains(lq, "from node_health") {
				checkIdx = i
			}
			if strings.Contains(lq, "insert into node_health") {
				if !strings.Contains(lq, "on conflict (gateway_id, node_id) do nothing") || strings.Contains(lq, "do update") {
					t.Fatalf("expected first-time node_health insert to use ON CONFLICT DO NOTHING, got: %s", c.query)
				}
				foundDoNothing = true
			}
		}
		if lockIdx < 0 || checkIdx < 0 || lockIdx >= checkIdx {
			t.Fatalf("expected pg_advisory_xact_lock (%d) before checkSlotOccupied (%d)", lockIdx, checkIdx)
		}
		if !foundDoNothing {
			t.Fatalf("expected DO NOTHING node_health insert query")
		}
	})

	t.Run("first-time approve fails closed with ErrNodeIDConflict when node_health DO NOTHING returns 0 rows", func(t *testing.T) {
		state := &approveMockState{
			reqExists:            true,
			reqID:                26,
			reqMAC:               "001122334455",
			reqGatewayID:         "gw01",
			reqStatus:            "PENDING",
			existingAssignedID:   nil,
			nextFreeSlot:         5,
			healthInsertConflict: true,
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		req, err := store.ApproveRequest(context.Background(), 26, nil)
		if !errors.Is(err, storage.ErrNodeIDConflict) {
			t.Fatalf("expected ErrNodeIDConflict when node_health DO NOTHING returns 0 rows, got req=%+v err=%v", req, err)
		}
		if state.committed {
			t.Fatalf("expected transaction NOT to commit on node_health conflict")
		}
		if !state.rolledBack {
			t.Fatalf("expected transaction to roll back on node_health conflict")
		}
		for _, c := range state.calls {
			if strings.Contains(strings.ToLower(c.query), "delete from events") {
				t.Fatalf("expected no orphan event deletion after node_health conflict, got: %s", c.query)
			}
		}
	})

	t.Run("re-approve of REJECTED request with stale assigned_node_id and nil requestedNodeID allocates free slot with fail-closed DO NOTHING insert", func(t *testing.T) {
		healthTS := time.Date(2026, 12, 5, 4, 30, 0, 250000, time.UTC)
		state := &approveMockState{
			reqExists:          true,
			reqID:              27,
			reqMAC:             "aabbccddeeff",
			reqGatewayID:       "gw01",
			reqStatus:          "REJECTED",
			existingAssignedID: int64(7),
			nextFreeSlot:       8,
			healthUpdatedAt:    healthTS,
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		req, err := store.ApproveRequest(context.Background(), 27, nil)
		if err != nil {
			t.Fatalf("unexpected error approving previously rejected request: %v", err)
		}
		if req.Status != "APPROVED" {
			t.Fatalf("expected status APPROVED, got %q", req.Status)
		}
		if req.AssignedNodeID == nil || *req.AssignedNodeID != 8 {
			t.Fatalf("expected newly allocated free slot 8 (not stale slot 7), got %v", req.AssignedNodeID)
		}
		if !req.UpdatedAt.Equal(healthTS) {
			t.Fatalf("expected UpdatedAt=%v, got %v", healthTS, req.UpdatedAt)
		}
		lockIdx, findSlotIdx := -1, -1
		var foundDoNothingHealth, foundUpdateReq bool
		for i, c := range state.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "pg_advisory_xact_lock(hashtext($1))") {
				lockIdx = i
			}
			if strings.Contains(lq, "generate_series") {
				findSlotIdx = i
			}
			if strings.Contains(lq, "update device_join_requests") {
				if len(c.args) != 2 || c.args[0] != int64(8) || c.args[1] != int64(27) {
					t.Fatalf("expected updateReq args [8 27], got %#v", c.args)
				}
				foundUpdateReq = true
			}
			if strings.Contains(lq, "insert into node_health") {
				if !strings.Contains(lq, "on conflict (gateway_id, node_id) do nothing") ||
					strings.Contains(lq, "do update") ||
					!strings.Contains(lq, "returning updated_at") {
					t.Fatalf("expected fail-closed ON CONFLICT DO NOTHING RETURNING updated_at for REJECTED request, got query: %s", c.query)
				}
				if len(c.args) != 2 || c.args[0] != "gw01" || c.args[1] != int64(8) {
					t.Fatalf("expected node_health insert args [gw01 8], got %#v", c.args)
				}
				foundDoNothingHealth = true
			}
		}
		if lockIdx < 0 || findSlotIdx < 0 || lockIdx >= findSlotIdx {
			t.Fatalf("expected pg_advisory_xact_lock (%d) before findSlot (%d)", lockIdx, findSlotIdx)
		}
		if !foundUpdateReq || !foundDoNothingHealth {
			t.Fatalf("expected updateReq=%v and fail-closed insertHealth=%v", foundUpdateReq, foundDoNothingHealth)
		}
	})

	t.Run("re-approve of REJECTED request with stale assigned_node_id=7 and occupied requestedNodeID=7 checks occupancy and returns ErrNodeIDConflict", func(t *testing.T) {
		state := &approveMockState{
			reqExists:          true,
			reqID:              28,
			reqMAC:             "aabbccddeeff",
			reqGatewayID:       "gw01",
			reqStatus:          "REJECTED",
			existingAssignedID: int64(7),
			occupiedSlots:      map[int64]bool{7: true},
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		requested := 7
		req, err := store.ApproveRequest(context.Background(), 28, &requested)
		if !errors.Is(err, storage.ErrNodeIDConflict) {
			t.Fatalf("expected ErrNodeIDConflict for occupied stale slot 7, got req=%+v err=%v", req, err)
		}
		if state.committed {
			t.Fatalf("expected transaction NOT to commit on occupied stale slot conflict")
		}
		if !state.rolledBack {
			t.Fatalf("expected transaction to roll back on occupied stale slot conflict")
		}
		lockIdx, checkIdx := -1, -1
		for i, c := range state.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "pg_advisory_xact_lock(hashtext($1))") {
				lockIdx = i
			}
			if strings.Contains(lq, "union all") && strings.Contains(lq, "from node_health") {
				checkIdx = i
			}
			if strings.Contains(lq, "update ") || strings.Contains(lq, "insert ") || strings.Contains(lq, "delete ") {
				t.Fatalf("expected no write queries on occupied stale slot conflict, got: %s", c.query)
			}
		}
		if lockIdx < 0 || checkIdx < 0 || lockIdx >= checkIdx {
			t.Fatalf("expected pg_advisory_xact_lock (%d) before checkSlotOccupied (%d)", lockIdx, checkIdx)
		}
	})

	t.Run("invalid out-of-range requestedNodeID fails closed with ErrInvalidHealthNodeID", func(t *testing.T) {
		for _, bad := range []int{0, 255, -1} {
			state := &approveMockState{
				reqExists:          true,
				reqID:              25,
				reqMAC:             "001122334455",
				reqGatewayID:       "gw01",
				reqStatus:          "PENDING",
				existingAssignedID: nil,
			}
			store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

			requested := bad
			_, err := store.ApproveRequest(context.Background(), 25, &requested)
			if !errors.Is(err, domain.ErrInvalidHealthNodeID) {
				t.Fatalf("requestedNodeID=%d: expected ErrInvalidHealthNodeID, got %v", bad, err)
			}
			for _, c := range state.calls {
				lq := strings.ToLower(c.query)
				if strings.Contains(lq, "update ") || strings.Contains(lq, "insert ") || strings.Contains(lq, "delete ") {
					t.Fatalf("requestedNodeID=%d: expected no write queries, got %s", bad, c.query)
				}
			}
		}
	})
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
	fenceTS := time.Date(2026, 12, 4, 15, 30, 0, 123456000, time.UTC)

	t.Run("CAS transition WAITING -> ONLINE updates 1 row with updated_at fence", func(t *testing.T) {
		casMockMu.Lock()
		casMockCalls = nil
		casMockMu.Unlock()

		store := storage.NewPostgresJoinRequestStorage(initCASMockDB("one_row"))
		updated, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatusOnline, fenceTS)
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
			!strings.Contains(lq, "and health_status = $4") ||
			!strings.Contains(lq, "and updated_at = $5") {
			t.Fatalf("unexpected CAS SQL query: %s", casMockCalls[0].query)
		}
		args := casMockCalls[0].args
		if len(args) != 5 || args[0] != "ONLINE" || args[1] != "gw01" || args[2] != int64(5) || args[3] != "WAITING" {
			t.Fatalf("unexpected CAS args: %#v", args)
		}
		gotTS, ok := args[4].(time.Time)
		if !ok || !gotTS.Equal(fenceTS) || gotTS.Location() != time.UTC {
			t.Fatalf("expected UTC fence timestamp %v, got %#v", fenceTS, args[4])
		}
	})

	t.Run("CAS mismatch returns updated=false without error", func(t *testing.T) {
		store := storage.NewPostgresJoinRequestStorage(initCASMockDB("zero_rows"))
		updated, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatusHandshakeFail, fenceTS)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if updated {
			t.Fatalf("expected updated=false on CAS mismatch")
		}
	})

	t.Run("DB error propagates", func(t *testing.T) {
		store := storage.NewPostgresJoinRequestStorage(initCASMockDB("exec_err"))
		updated, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatusOnline, fenceTS)
		if err == nil || updated {
			t.Fatalf("expected error and updated=false, got updated=%v err=%v", updated, err)
		}
	})

	t.Run("invalid arguments and zero fence timestamp fail validation before SQL", func(t *testing.T) {
		casMockMu.Lock()
		casMockCalls = nil
		casMockMu.Unlock()

		store := storage.NewPostgresJoinRequestStorage(initCASMockDB("exec_err"))
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "bad gw!", 5, domain.HealthStatusWaiting, domain.HealthStatusOnline, fenceTS); err == nil {
			t.Fatalf("expected error for invalid gateway_id")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 0, domain.HealthStatusWaiting, domain.HealthStatusOnline, fenceTS); err == nil {
			t.Fatalf("expected error for node_id=0")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 255, domain.HealthStatusWaiting, domain.HealthStatusOnline, fenceTS); err == nil {
			t.Fatalf("expected error for node_id=255")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatus("BOGUS"), domain.HealthStatusOnline, fenceTS); err == nil {
			t.Fatalf("expected error for invalid fromStatus")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatus("BOGUS"), fenceTS); err == nil {
			t.Fatalf("expected error for invalid toStatus")
		}
		if _, err := store.TransitionNodeHealthStatus(context.Background(), "gw01", 5, domain.HealthStatusWaiting, domain.HealthStatusOnline, time.Time{}); err == nil {
			t.Fatalf("expected error for zero expectedUpdatedAt fence timestamp")
		}

		casMockMu.Lock()
		calls := len(casMockCalls)
		casMockMu.Unlock()
		if calls != 0 {
			t.Fatalf("expected 0 SQL calls when validation fails, got %d", calls)
		}
	})
}

func TestPostgresJoinRequestStorage_GetNodeHealthStatus(t *testing.T) {
	t.Run("returns persisted HANDSHAKE_FAIL status when row exists", func(t *testing.T) {
		state := &approveMockState{
			healthStatusRows: map[string]string{
				"gw01:5": string(domain.HealthStatusHandshakeFail),
			},
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		st, found, err := store.GetNodeHealthStatus(context.Background(), "gw01", 5)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !found || st != domain.HealthStatusHandshakeFail {
			t.Fatalf("expected (HANDSHAKE_FAIL, true), got (%q, %v)", st, found)
		}
	})

	t.Run("returns not found cleanly when row missing", func(t *testing.T) {
		state := &approveMockState{healthStatusRows: map[string]string{}}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		st, found, err := store.GetNodeHealthStatus(context.Background(), "gw01", 5)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if found || st != "" {
			t.Fatalf("expected (\"\", false), got (%q, %v)", st, found)
		}
	})

	t.Run("propagates DB error", func(t *testing.T) {
		state := &approveMockState{healthStatusErr: errors.New("db unavailable")}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		_, found, err := store.GetNodeHealthStatus(context.Background(), "gw01", 5)
		if err == nil || found {
			t.Fatalf("expected DB error and found=false, got found=%v err=%v", found, err)
		}
	})

	t.Run("rejects invalid gateway_id or node_id before SQL", func(t *testing.T) {
		state := &approveMockState{healthStatusErr: errors.New("should not query")}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		if _, _, err := store.GetNodeHealthStatus(context.Background(), "bad gw!", 5); err == nil {
			t.Fatalf("expected error for invalid gateway_id")
		}
		if _, _, err := store.GetNodeHealthStatus(context.Background(), "gw01", 0); err == nil {
			t.Fatalf("expected error for node_id=0")
		}
		if _, _, err := store.GetNodeHealthStatus(context.Background(), "gw01", 255); err == nil {
			t.Fatalf("expected error for node_id=255")
		}
		if len(state.calls) != 0 {
			t.Fatalf("expected 0 SQL calls on validation error, got %d", len(state.calls))
		}
	})
}

func TestPostgresJoinRequestStorage_RestartNodeHandshake(t *testing.T) {
	t.Run("atomic CAS HANDSHAKE_FAIL -> WAITING returns UTC updated_at fence token without deleting events", func(t *testing.T) {
		loc := time.FixedZone("UTC+7", 7*3600)
		dbTS := time.Date(2026, 12, 8, 13, 0, 0, 456000, loc)
		wantUTC := dbTS.UTC()
		state := &approveMockState{
			healthStatusRows: map[string]string{
				"gw01:5": string(domain.HealthStatusHandshakeFail),
			},
			restartUpdatedAt: dbTS,
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		var restarter storage.NodeHandshakeRestarter = store
		updatedAt, restarted, err := restarter.RestartNodeHandshake(context.Background(), "gw01", 5)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !restarted {
			t.Fatalf("expected restarted=true, got false")
		}
		if !updatedAt.Equal(wantUTC) || updatedAt.Location() != time.UTC {
			t.Fatalf("expected UTC timestamp %v, got %v (loc=%v)", wantUTC, updatedAt, updatedAt.Location())
		}
		if state.healthStatusRows["gw01:5"] != string(domain.HealthStatusWaiting) {
			t.Fatalf("expected node_health status WAITING, got %q", state.healthStatusRows["gw01:5"])
		}

		if len(state.calls) != 1 {
			t.Fatalf("expected exactly 1 SQL call, got %d", len(state.calls))
		}
		c := state.calls[0]
		lq := strings.ToLower(c.query)
		if !strings.Contains(lq, "update node_health") ||
			!strings.Contains(lq, "set health_status = 'waiting'") ||
			!strings.Contains(lq, "greatest(clock_timestamp(), updated_at + interval '1 microsecond')") ||
			!strings.Contains(lq, "where gateway_id = $1") ||
			!strings.Contains(lq, "and node_id = $2") ||
			!strings.Contains(lq, "and health_status = 'handshake_fail'") ||
			!strings.Contains(lq, "returning updated_at") {
			t.Fatalf("unexpected RestartNodeHandshake SQL query: %s", c.query)
		}
		if len(c.args) != 2 || c.args[0] != "gw01" || c.args[1] != int64(5) {
			t.Fatalf("expected SQL args [gw01 5], got %#v", c.args)
		}
		for _, call := range state.calls {
			if strings.Contains(strings.ToLower(call.query), "delete from events") {
				t.Fatalf("RestartNodeHandshake must not delete events, got: %s", call.query)
			}
		}
	})

	t.Run("CAS mismatch (sql.ErrNoRows) returns zero time, false, nil", func(t *testing.T) {
		for _, st := range []domain.HealthStatus{domain.HealthStatusWaiting, domain.HealthStatusOnline, ""} {
			rows := map[string]string{}
			if st != "" {
				rows["gw01:5"] = string(st)
			}
			state := &approveMockState{
				healthStatusRows: rows,
				restartUpdatedAt: time.Now().UTC(),
			}
			store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

			updatedAt, restarted, err := store.RestartNodeHandshake(context.Background(), "gw01", 5)
			if err != nil {
				t.Fatalf("status=%q: unexpected error: %v", st, err)
			}
			if restarted || !updatedAt.IsZero() {
				t.Fatalf("status=%q: expected (zero, false), got (%v, %v)", st, updatedAt, restarted)
			}
		}
	})

	t.Run("propagates wrapped DB error", func(t *testing.T) {
		state := &approveMockState{
			healthStatusRows: map[string]string{
				"gw01:5": string(domain.HealthStatusHandshakeFail),
			},
			restartErr: errors.New("connection reset"),
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		updatedAt, restarted, err := store.RestartNodeHandshake(context.Background(), "gw01", 5)
		if err == nil || restarted || !updatedAt.IsZero() {
			t.Fatalf("expected DB error and (zero, false), got (%v, %v, %v)", updatedAt, restarted, err)
		}
		if !strings.Contains(err.Error(), "restart node handshake") {
			t.Fatalf("expected wrapped error context, got: %v", err)
		}
	})

	t.Run("rejects invalid gateway_id or node_id before SQL", func(t *testing.T) {
		state := &approveMockState{
			restartErr: errors.New("should not execute SQL"),
		}
		store := storage.NewPostgresJoinRequestStorage(openApproveMockDB(t, state))

		if _, _, err := store.RestartNodeHandshake(context.Background(), "bad gw!", 5); !errors.Is(err, domain.ErrInvalidGatewayID) {
			t.Fatalf("expected ErrInvalidGatewayID, got %v", err)
		}
		for _, badNodeID := range []int{0, -1, 255} {
			if _, _, err := store.RestartNodeHandshake(context.Background(), "gw01", badNodeID); !errors.Is(err, domain.ErrInvalidHealthNodeID) {
				t.Fatalf("nodeID=%d: expected ErrInvalidHealthNodeID, got %v", badNodeID, err)
			}
		}
		if len(state.calls) != 0 {
			t.Fatalf("expected 0 SQL calls on validation error, got %d", len(state.calls))
		}
	})
}
