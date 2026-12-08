package storage_test

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

var statusDriverOnce sync.Once

type mockStatusDriver struct{}

func (d *mockStatusDriver) Open(name string) (driver.Conn, error) {
	return &mockStatusConn{state: name}, nil
}

type mockStatusConn struct {
	state string
}

func (c *mockStatusConn) Prepare(query string) (driver.Stmt, error) {
	return &mockStatusStmt{query: query, state: c.state}, nil
}

func (c *mockStatusConn) Close() error { return nil }
func (c *mockStatusConn) Begin() (driver.Tx, error) {
	return &mockStatusTx{}, nil
}

type mockStatusTx struct{}

func (t *mockStatusTx) Commit() error   { return nil }
func (t *mockStatusTx) Rollback() error { return nil }

type mockStatusStmt struct {
	query string
	state string
}

func (s *mockStatusStmt) Close() error  { return nil }
func (s *mockStatusStmt) NumInput() int { return -1 }

func (s *mockStatusStmt) Exec(args []driver.Value) (driver.Result, error) {
	if s.state == "exec_err" {
		return nil, errors.New("exec error")
	}
	return driver.RowsAffected(1), nil
}

func (s *mockStatusStmt) Query(args []driver.Value) (driver.Rows, error) {
	q := strings.ToLower(s.query)
	if s.state == "query_err" {
		return nil, errors.New("query error")
	}

	// 1. GetGatewayStatus
	if strings.Contains(q, "from gateway_status") && strings.Contains(q, "where gateway_id = $1") {
		if len(args) > 0 && args[0] == "gw-01" {
			ch := "CH02"
			return &mockStatusRows{
				cols: []string{
					"gateway_id", "gateway_epoch", "mode", "active_schedule_version",
					"channel_id", "rf_duty_permille", "node_count", "free_heap_bytes",
					"offline_queue_count", "pending_event_count", "dropped_event_count",
					"updated_at",
				},
				data: [][]driver.Value{
					{
						"gw-01", "a1b2c3d4-e5f6-7890-abcd-ef1234567890", "ACTIVE", int64(10),
						ch, 50, 4, int64(200000),
						int64(0), 1, "0",
						time.Now().UTC(),
					},
				},
			}, nil
		}
		// Not found
		return &mockStatusRows{cols: []string{"gateway_id"}, data: nil}, nil
	}

	// 2. ListNodes
	if strings.Contains(q, "from node_health nh") {
		if s.state == "empty_nodes" {
			return &mockStatusRows{
				cols: []string{"node_id", "gateway_id", "health_status", "device_mac"},
				data: nil,
			}, nil
		}
		if s.state == "paginated_page1" {
			// Return 3 rows when limit=2 (+1 extra to trigger next_cursor)
			return &mockStatusRows{
				cols: []string{"node_id", "gateway_id", "health_status", "device_mac"},
				data: [][]driver.Value{
					{1, "gw-01", "ONLINE", "aabbccddeeff"},
					{2, "gw-01", "ONLINE", nil},
					{3, "gw-01", "OFFLINE", "001122334455"},
				},
			}, nil
		}
		if s.state == "last_page" {
			// Return 2 rows when limit=2 (no extra row)
			return &mockStatusRows{
				cols: []string{"node_id", "gateway_id", "health_status", "device_mac"},
				data: [][]driver.Value{
					{3, "gw-01", "OFFLINE", "001122334455"},
					{4, "gw-01", "UNSYNCED", nil},
				},
			}, nil
		}

		// Default nodes
		return &mockStatusRows{
			cols: []string{"node_id", "gateway_id", "health_status", "device_mac"},
			data: [][]driver.Value{
				{1, "gw-01", "ONLINE", "aabbccddeeff"},
				{2, "gw-01", "OFFLINE", nil},
			},
		}, nil
	}

	return &mockStatusRows{cols: []string{"id"}, data: nil}, nil
}

type mockStatusRows struct {
	cols []string
	data [][]driver.Value
	idx  int
}

func (r *mockStatusRows) Columns() []string {
	return r.cols
}

func (r *mockStatusRows) Close() error {
	return nil
}

func (r *mockStatusRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	row := r.data[r.idx]
	copy(dest, row)
	r.idx++
	return nil
}

func initStatusMockDB(state string) *sql.DB {
	statusDriverOnce.Do(func() {
		sql.Register("mock_status_postgres", &mockStatusDriver{})
	})
	db, err := sql.Open("mock_status_postgres", state)
	if err != nil {
		panic(err)
	}
	return db
}

func TestPostgresStatusStorage_UpsertGatewayStatus(t *testing.T) {
	ctx := context.Background()

	t.Run("nil record error", func(t *testing.T) {
		db := initStatusMockDB("default")
		store := storage.NewPostgresStatusStorage(db)
		err := store.UpsertGatewayStatus(ctx, nil)
		if err == nil {
			t.Fatalf("expected error on nil record")
		}
	})

	t.Run("invalid record validation error", func(t *testing.T) {
		db := initStatusMockDB("default")
		store := storage.NewPostgresStatusStorage(db)
		err := store.UpsertGatewayStatus(ctx, &domain.GatewayStatusRecord{
			GatewayID: "invalid!",
		})
		if err == nil {
			t.Fatalf("expected validation error")
		}
	})

	t.Run("successful upsert", func(t *testing.T) {
		db := initStatusMockDB("default")
		store := storage.NewPostgresStatusStorage(db)
		ch := "CH01"
		rec := &domain.GatewayStatusRecord{
			GatewayID:             "gw-01",
			GatewayEpoch:          "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
			Mode:                  domain.GatewayModeActive,
			ActiveScheduleVersion: 5,
			ChannelID:             &ch,
			RFDutyPermille:        20,
			NodeCount:             2,
			FreeHeapBytes:         120000,
			OfflineQueueCount:     0,
			PendingEventCount:     0,
			DroppedEventCount:     0,
			LastSeenAt:            time.Now().UTC(),
		}
		if err := store.UpsertGatewayStatus(ctx, rec); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("exec error propagates", func(t *testing.T) {
		db := initStatusMockDB("exec_err")
		store := storage.NewPostgresStatusStorage(db)
		rec := &domain.GatewayStatusRecord{
			GatewayID:    "gw-01",
			GatewayEpoch: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
			Mode:         domain.GatewayModeActive,
		}
		if err := store.UpsertGatewayStatus(ctx, rec); err == nil {
			t.Fatalf("expected exec error")
		}
	})
}

func TestPostgresStatusStorage_GetGatewayStatus(t *testing.T) {
	ctx := context.Background()

	t.Run("invalid gateway id", func(t *testing.T) {
		db := initStatusMockDB("default")
		store := storage.NewPostgresStatusStorage(db)
		_, err := store.GetGatewayStatus(ctx, "invalid gateway!")
		if err == nil {
			t.Fatalf("expected invalid gateway id error")
		}
	})

	t.Run("found gateway status", func(t *testing.T) {
		db := initStatusMockDB("default")
		store := storage.NewPostgresStatusStorage(db)
		rec, err := store.GetGatewayStatus(ctx, "gw-01")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if rec.GatewayID != "gw-01" || rec.Mode != domain.GatewayModeActive {
			t.Fatalf("unexpected record: %+v", rec)
		}
	})

	t.Run("not found gateway status", func(t *testing.T) {
		db := initStatusMockDB("default")
		store := storage.NewPostgresStatusStorage(db)
		_, err := store.GetGatewayStatus(ctx, "gw-nonexistent")
		if !errors.Is(err, storage.ErrGatewayStatusNotFound) {
			t.Fatalf("expected ErrGatewayStatusNotFound, got: %v", err)
		}
	})
}

func TestPostgresStatusStorage_ListNodes(t *testing.T) {
	ctx := context.Background()

	t.Run("invalid filter bounds", func(t *testing.T) {
		db := initStatusMockDB("default")
		store := storage.NewPostgresStatusStorage(db)
		_, err := store.ListNodes(ctx, domain.NodeFilter{Limit: 0})
		if err == nil {
			t.Fatalf("expected limit error")
		}
	})

	t.Run("invalid cursor format", func(t *testing.T) {
		db := initStatusMockDB("default")
		store := storage.NewPostgresStatusStorage(db)
		_, err := store.ListNodes(ctx, domain.NodeFilter{Limit: 10, Cursor: "not-a-number"})
		if err == nil {
			t.Fatalf("expected cursor error")
		}
	})

	t.Run("paginated page 1 has next_cursor", func(t *testing.T) {
		db := initStatusMockDB("paginated_page1")
		store := storage.NewPostgresStatusStorage(db)
		page, err := store.ListNodes(ctx, domain.NodeFilter{Limit: 2})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(page.Items) != 2 {
			t.Fatalf("expected 2 items, got %d", len(page.Items))
		}
		if page.Items[0].DeviceMAC == nil || *page.Items[0].DeviceMAC != "aabbccddeeff" {
			t.Fatalf("expected item[0].DeviceMAC='aabbccddeeff', got %v", page.Items[0].DeviceMAC)
		}
		if page.Items[1].DeviceMAC != nil {
			t.Fatalf("expected item[1].DeviceMAC=nil, got %v", *page.Items[1].DeviceMAC)
		}
		if page.NextCursor == nil || *page.NextCursor != "2" {
			t.Fatalf("expected next_cursor='2', got: %v", page.NextCursor)
		}
	})

	t.Run("last page has nil next_cursor", func(t *testing.T) {
		db := initStatusMockDB("last_page")
		store := storage.NewPostgresStatusStorage(db)
		page, err := store.ListNodes(ctx, domain.NodeFilter{Limit: 2, Cursor: "2"})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(page.Items) != 2 {
			t.Fatalf("expected 2 items, got %d", len(page.Items))
		}
		if page.NextCursor != nil {
			t.Fatalf("expected nil next_cursor on last page, got: %v", *page.NextCursor)
		}
	})
}

type recordedSQLOp struct {
	query string
	args  []driver.Value
}

type purgeScenario struct {
	mu                    sync.Mutex
	macResolutionRows     [][]driver.Value // cols: gateway_id, assigned_node_id
	nodeHealthGateways    []string
	nodeHealthResolveRows [][]driver.Value // cols: gateway_id, node_id
	joinRequestGateways   []string
	eventsGateways        []string
	macsForAssignedNode   []string
	otherGatewayRefCount  int
	failQuerySubstring    string
	failExecSubstring     string
	commitErr             error
	execs                 []recordedSQLOp
	queries               []recordedSQLOp
	beginCount            int
	commitCount           int
	rollbackCount         int
}

func (s *purgeScenario) recordExec(query string, args []driver.Value) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	copied := append([]driver.Value(nil), args...)
	s.execs = append(s.execs, recordedSQLOp{query: query, args: copied})
	if s.failExecSubstring != "" && strings.Contains(strings.ToLower(query), strings.ToLower(s.failExecSubstring)) {
		return errors.New("simulated exec failure: sensitive_sql_detail")
	}
	return nil
}

func (s *purgeScenario) recordQuery(query string, args []driver.Value) (driver.Rows, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	copied := append([]driver.Value(nil), args...)
	s.queries = append(s.queries, recordedSQLOp{query: query, args: copied})

	q := strings.ToLower(query)
	if s.failQuerySubstring != "" && strings.Contains(q, strings.ToLower(s.failQuerySubstring)) {
		return nil, errors.New("simulated query failure: sensitive_sql_detail")
	}

	switch {
	case strings.Contains(q, "select gateway_id, assigned_node_id from device_join_requests"):
		return &mockStatusRows{
			cols: []string{"gateway_id", "assigned_node_id"},
			data: s.macResolutionRows,
		}, nil
	case strings.Contains(q, "select gateway_id, node_id from node_health"):
		return &mockStatusRows{
			cols: []string{"gateway_id", "node_id"},
			data: s.nodeHealthResolveRows,
		}, nil
	case strings.Contains(q, "select gateway_id from node_health"):
		data := make([][]driver.Value, 0, len(s.nodeHealthGateways))
		for _, g := range s.nodeHealthGateways {
			data = append(data, []driver.Value{g})
		}
		return &mockStatusRows{cols: []string{"gateway_id"}, data: data}, nil
	case strings.Contains(q, "select gateway_id from device_join_requests"):
		data := make([][]driver.Value, 0, len(s.joinRequestGateways))
		for _, g := range s.joinRequestGateways {
			data = append(data, []driver.Value{g})
		}
		return &mockStatusRows{cols: []string{"gateway_id"}, data: data}, nil
	case strings.Contains(q, "select distinct gateway_id from events"):
		data := make([][]driver.Value, 0, len(s.eventsGateways))
		for _, g := range s.eventsGateways {
			data = append(data, []driver.Value{g})
		}
		return &mockStatusRows{cols: []string{"gateway_id"}, data: data}, nil
	case strings.Contains(q, "select distinct lower(device_mac) from device_join_requests"):
		data := make([][]driver.Value, 0, len(s.macsForAssignedNode))
		for _, m := range s.macsForAssignedNode {
			data = append(data, []driver.Value{m})
		}
		return &mockStatusRows{cols: []string{"device_mac"}, data: data}, nil
	case strings.Contains(q, "select 1 from device_join_requests"):
		var data [][]driver.Value
		if s.otherGatewayRefCount > 0 {
			data = [][]driver.Value{{int64(1)}}
		}
		return &mockStatusRows{cols: []string{"one"}, data: data}, nil
	default:
		return &mockStatusRows{cols: []string{"id"}, data: nil}, nil
	}
}

var (
	purgeDriverOnce sync.Once
	purgeScenarios  sync.Map
	purgeSeq        atomic.Int64
)

type mockPurgeDriver struct{}

func (d *mockPurgeDriver) Open(name string) (driver.Conn, error) {
	val, ok := purgeScenarios.Load(name)
	if !ok {
		return nil, fmt.Errorf("unknown purge scenario: %s", name)
	}
	return &mockPurgeConn{scenario: val.(*purgeScenario)}, nil
}

type mockPurgeConn struct {
	scenario *purgeScenario
}

func (c *mockPurgeConn) Prepare(query string) (driver.Stmt, error) {
	return &mockPurgeStmt{scenario: c.scenario, query: query}, nil
}

func (c *mockPurgeConn) Close() error { return nil }

func (c *mockPurgeConn) Begin() (driver.Tx, error) {
	return c.BeginTx(context.Background(), driver.TxOptions{})
}

func (c *mockPurgeConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	c.scenario.mu.Lock()
	c.scenario.beginCount++
	c.scenario.mu.Unlock()
	return &mockPurgeTx{scenario: c.scenario}, nil
}

type mockPurgeTx struct {
	scenario *purgeScenario
}

func (t *mockPurgeTx) Commit() error {
	t.scenario.mu.Lock()
	defer t.scenario.mu.Unlock()
	t.scenario.commitCount++
	return t.scenario.commitErr
}

func (t *mockPurgeTx) Rollback() error {
	t.scenario.mu.Lock()
	defer t.scenario.mu.Unlock()
	t.scenario.rollbackCount++
	return nil
}

type mockPurgeStmt struct {
	scenario *purgeScenario
	query    string
}

func (s *mockPurgeStmt) Close() error  { return nil }
func (s *mockPurgeStmt) NumInput() int { return -1 }

func (s *mockPurgeStmt) Exec(args []driver.Value) (driver.Result, error) {
	if err := s.scenario.recordExec(s.query, args); err != nil {
		return nil, err
	}
	return driver.RowsAffected(1), nil
}

func (s *mockPurgeStmt) Query(args []driver.Value) (driver.Rows, error) {
	return s.scenario.recordQuery(s.query, args)
}

func openPurgeScenarioDB(t *testing.T, scenario *purgeScenario) *sql.DB {
	t.Helper()
	purgeDriverOnce.Do(func() {
		sql.Register("mock_purge_postgres", &mockPurgeDriver{})
	})
	id := fmt.Sprintf("scenario-%d", purgeSeq.Add(1))
	purgeScenarios.Store(id, scenario)
	t.Cleanup(func() { purgeScenarios.Delete(id) })

	db, err := sql.Open("mock_purge_postgres", id)
	if err != nil {
		t.Fatalf("failed to open mock purge db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func findExecIndex(execs []recordedSQLOp, substr string) int {
	for i, op := range execs {
		if strings.Contains(strings.ToLower(op.query), strings.ToLower(substr)) {
			return i
		}
	}
	return -1
}

func TestPostgresStatusStorage_PurgeNode_NilGuards(t *testing.T) {
	ctx := context.Background()

	var nilStore *storage.PostgresStatusStorage
	if _, err := nilStore.PurgeNode(ctx, "1", ""); err == nil {
		t.Fatalf("expected error on nil PostgresStatusStorage")
	}

	storeWithNilDB := storage.NewPostgresStatusStorage(nil)
	if _, err := storeWithNilDB.PurgeNode(ctx, "1", ""); err == nil {
		t.Fatalf("expected error on nil db handle")
	}
}

func TestPostgresStatusStorage_PurgeNode_AllIDFormatsAndExactOrder(t *testing.T) {
	ctx := context.Background()
	expectedMACBytes := []byte{0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff}

	tests := []struct {
		name           string
		inputNodeID    string
		scenario       *purgeScenario
		wantNodeID     int
		wantGatewayIDs []string
	}{
		{
			name:        "numeric id '1' resolves MAC before delete and purges all tables in order",
			inputNodeID: "1",
			scenario: &purgeScenario{
				nodeHealthGateways:  []string{"gw-01"},
				joinRequestGateways: []string{"gw-01"},
				eventsGateways:      []string{"gw-02"},
				macsForAssignedNode: []string{"aabbccddeeff"},
			},
			wantNodeID:     1,
			wantGatewayIDs: []string{"gw-01", "gw-02"},
		},
		{
			name:        "prefixed id 'N-042' resolves MAC including PENDING/REJECTED rows",
			inputNodeID: "N-042",
			scenario: &purgeScenario{
				nodeHealthGateways:  []string{"gw-01"},
				macsForAssignedNode: []string{"AA:BB:CC:DD:EE:FF"},
			},
			wantNodeID:     42,
			wantGatewayIDs: []string{"gw-01"},
		},
		{
			name:        "MAC hex 'aabbccddeeff' resolves assigned_node_id and gateways",
			inputNodeID: "aabbccddeeff",
			scenario: &purgeScenario{
				macResolutionRows:   [][]driver.Value{{"gw-mac-1", int64(17)}},
				eventsGateways:      []string{"gw-mac-1"},
				macsForAssignedNode: []string{"aabbccddeeff"},
			},
			wantNodeID:     17,
			wantGatewayIDs: []string{"gw-mac-1"},
		},
		{
			name:        "colon-separated MAC 'AA:BB:CC:DD:EE:FF' resolves assigned_node_id",
			inputNodeID: "AA:BB:CC:DD:EE:FF",
			scenario: &purgeScenario{
				macResolutionRows:   [][]driver.Value{{"gw-mac-2", int64(23)}},
				macsForAssignedNode: []string{"aabbccddeeff"},
			},
			wantNodeID:     23,
			wantGatewayIDs: []string{"gw-mac-2"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			db := openPurgeScenarioDB(t, tc.scenario)
			store := storage.NewPostgresStatusStorage(db)

			res, err := store.PurgeNode(ctx, tc.inputNodeID, "")
			if err != nil {
				t.Fatalf("unexpected PurgeNode error: %v", err)
			}
			if res.TargetNodeID != tc.wantNodeID {
				t.Fatalf("TargetNodeID = %d, want %d", res.TargetNodeID, tc.wantNodeID)
			}
			if len(res.GatewayIDs) != len(tc.wantGatewayIDs) {
				t.Fatalf("GatewayIDs = %v, want %v", res.GatewayIDs, tc.wantGatewayIDs)
			}
			for i := range tc.wantGatewayIDs {
				if res.GatewayIDs[i] != tc.wantGatewayIDs[i] {
					t.Fatalf("GatewayIDs[%d] = %q, want %q", i, res.GatewayIDs[i], tc.wantGatewayIDs[i])
				}
			}

			if tc.scenario.beginCount != 1 || tc.scenario.commitCount != 1 {
				t.Fatalf("expected 1 begin and 1 commit, got begin=%d commit=%d", tc.scenario.beginCount, tc.scenario.commitCount)
			}

			// Verify pre-delete MAC resolution happened BEFORE any delete statements.
			if len(tc.scenario.queries) == 0 {
				t.Fatalf("expected discovery queries before deletes")
			}

			idxQuarantine := findExecIndex(tc.scenario.execs, "delete from event_quarantine")
			idxEvents := findExecIndex(tc.scenario.execs, "delete from events")
			idxSpatial := findExecIndex(tc.scenario.execs, "delete from node_spatial_placements")
			idxHealth := findExecIndex(tc.scenario.execs, "delete from node_health")
			idxJoinByNode := findExecIndex(tc.scenario.execs, "delete from device_join_requests where assigned_node_id")
			idxJoinByMAC := findExecIndex(tc.scenario.execs, "delete from device_join_requests where lower(device_mac)")
			idxDevices := findExecIndex(tc.scenario.execs, "delete from devices where device_mac")

			if idxQuarantine < 0 || idxEvents < 0 || idxSpatial < 0 || idxHealth < 0 || idxJoinByNode < 0 || idxJoinByMAC < 0 || idxDevices < 0 {
				t.Fatalf("missing expected DELETE statement; execs=%+v", tc.scenario.execs)
			}
			if !(idxQuarantine < idxEvents && idxEvents < idxSpatial && idxSpatial < idxHealth && idxHealth < idxJoinByNode && idxJoinByNode < idxJoinByMAC && idxJoinByMAC < idxDevices) {
				t.Fatalf("unexpected DELETE order: quarantine=%d events=%d spatial=%d health=%d joinByNode=%d joinByMAC=%d devices=%d",
					idxQuarantine, idxEvents, idxSpatial, idxHealth, idxJoinByNode, idxJoinByMAC, idxDevices)
			}

			// Verify DELETE FROM devices passed 6-byte []byte MAC.
			devArgs := tc.scenario.execs[idxDevices].args
			if len(devArgs) != 1 {
				t.Fatalf("expected 1 arg for DELETE FROM devices, got %d", len(devArgs))
			}
			gotMAC, ok := devArgs[0].([]byte)
			if !ok || !bytes.Equal(gotMAC, expectedMACBytes) {
				t.Fatalf("DELETE FROM devices arg = %#v, want %x", devArgs[0], expectedMACBytes)
			}
		})
	}
}

func TestPostgresStatusStorage_PurgeNode_GatewayScopeAndMultiGatewayDeviceGuard(t *testing.T) {
	ctx := context.Background()

	t.Run("preserves shared devices row when another gateway still references MAC", func(t *testing.T) {
		scenario := &purgeScenario{
			macsForAssignedNode:  []string{"001122334455"},
			otherGatewayRefCount: 1, // another gateway still has device_join_requests for this MAC
		}
		db := openPurgeScenarioDB(t, scenario)
		store := storage.NewPostgresStatusStorage(db)

		res, err := store.PurgeNode(ctx, "N-005", "gw-01")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(res.GatewayIDs) != 1 || res.GatewayIDs[0] != "gw-01" {
			t.Fatalf("expected GatewayIDs=[gw-01], got %v", res.GatewayIDs)
		}
		if idx := findExecIndex(scenario.execs, "delete from devices"); idx != -1 {
			t.Fatalf("expected DELETE FROM devices NOT to run when another gateway references MAC, execs=%+v", scenario.execs)
		}
		if idx := findExecIndex(scenario.execs, "delete from device_join_requests where lower(device_mac) = $1 and gateway_id = $2"); idx == -1 {
			t.Fatalf("expected gateway-scoped DELETE FROM device_join_requests by MAC")
		}
	})

	t.Run("deletes shared devices row when no other gateway references MAC", func(t *testing.T) {
		scenario := &purgeScenario{
			macsForAssignedNode:  []string{"001122334455"},
			otherGatewayRefCount: 0,
		}
		db := openPurgeScenarioDB(t, scenario)
		store := storage.NewPostgresStatusStorage(db)

		if _, err := store.PurgeNode(ctx, "5", "gw-01"); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if idx := findExecIndex(scenario.execs, "delete from devices where device_mac = $1"); idx == -1 {
			t.Fatalf("expected DELETE FROM devices to run when no other gateway references MAC, execs=%+v", scenario.execs)
		}
	})
}

func TestPostgresStatusStorage_PurgeNode_MalformedMACSkippedSafely(t *testing.T) {
	ctx := context.Background()
	scenario := &purgeScenario{
		nodeHealthGateways:  []string{"gw-01"},
		macsForAssignedNode: []string{"bad-mac", "zzzzzzzzzzzz", "1234", "aabbccddeeff"},
	}
	db := openPurgeScenarioDB(t, scenario)
	store := storage.NewPostgresStatusStorage(db)

	if _, err := store.PurgeNode(ctx, "7", ""); err != nil {
		t.Fatalf("expected malformed MACs to be skipped without error, got: %v", err)
	}

	var deviceDeletes int
	for _, op := range scenario.execs {
		if strings.Contains(strings.ToLower(op.query), "delete from devices") {
			deviceDeletes++
		}
	}
	if deviceDeletes != 1 {
		t.Fatalf("expected exactly 1 DELETE FROM devices for the single valid MAC, got %d", deviceDeletes)
	}
}

func TestPostgresStatusStorage_PurgeNode_RollbackOnMidTransactionFailure(t *testing.T) {
	ctx := context.Background()
	scenario := &purgeScenario{
		nodeHealthGateways:  []string{"gw-01"},
		macsForAssignedNode: []string{"aabbccddeeff"},
		failExecSubstring:   "delete from node_health",
	}
	db := openPurgeScenarioDB(t, scenario)
	store := storage.NewPostgresStatusStorage(db)

	_, err := store.PurgeNode(ctx, "9", "")
	if err == nil {
		t.Fatalf("expected error on mid-transaction SQL failure")
	}
	if scenario.commitCount != 0 {
		t.Fatalf("expected 0 commits on failure, got %d", scenario.commitCount)
	}
	if scenario.rollbackCount == 0 {
		t.Fatalf("expected tx.Rollback() to be invoked on failure")
	}
}

func TestPostgresStatusStorage_PurgeNode_IdempotentOnMissingNode(t *testing.T) {
	ctx := context.Background()

	for _, id := range []string{"99", "aabbccddeeff", "unknown-id"} {
		t.Run(id, func(t *testing.T) {
			scenario := &purgeScenario{}
			db := openPurgeScenarioDB(t, scenario)
			store := storage.NewPostgresStatusStorage(db)

			if _, err := store.PurgeNode(ctx, id, ""); err != nil {
				t.Fatalf("expected idempotent nil error for %q, got: %v", id, err)
			}
			if scenario.commitCount != 1 {
				t.Fatalf("expected commit on idempotent retry, got commitCount=%d", scenario.commitCount)
			}
		})
	}
}

func TestPostgresStatusStorage_ResolveNodeGateways_NilGuards(t *testing.T) {
	ctx := context.Background()
	targets := []storage.NodeGatewayPair{{GatewayID: "gw-a", NodeID: 1}}

	var nilStore *storage.PostgresStatusStorage
	if _, err := nilStore.ResolveNodeGateways(ctx, targets); err == nil {
		t.Fatalf("expected error on nil PostgresStatusStorage")
	}

	storeWithNilDB := storage.NewPostgresStatusStorage(nil)
	if _, err := storeWithNilDB.ResolveNodeGateways(ctx, targets); err == nil {
		t.Fatalf("expected error on nil db handle")
	}
}

func TestPostgresStatusStorage_ResolveNodeGateways_EmptyTargetsSkipsDB(t *testing.T) {
	ctx := context.Background()
	scenario := &purgeScenario{}
	db := openPurgeScenarioDB(t, scenario)
	store := storage.NewPostgresStatusStorage(db)

	got, err := store.ResolveNodeGateways(ctx, nil)
	if err != nil {
		t.Fatalf("unexpected error on empty targets: %v", err)
	}
	if got == nil || len(got) != 0 {
		t.Fatalf("expected non-nil empty slice, got %#v", got)
	}
	if len(scenario.queries) != 0 {
		t.Fatalf("expected 0 SQL queries for empty targets, got %d", len(scenario.queries))
	}
}

func TestPostgresStatusStorage_ResolveNodeGateways_ValidationBeforeDB(t *testing.T) {
	ctx := context.Background()

	tooMany := make([]storage.NodeGatewayPair, 0, 255)
	for i := 1; i <= 254; i++ {
		tooMany = append(tooMany, storage.NodeGatewayPair{GatewayID: "gw-a", NodeID: i})
	}
	tooMany = append(tooMany, storage.NodeGatewayPair{GatewayID: "gw-b", NodeID: 1})

	cases := []struct {
		name    string
		targets []storage.NodeGatewayPair
	}{
		{
			name:    "empty gateway_id",
			targets: []storage.NodeGatewayPair{{GatewayID: "", NodeID: 1}},
		},
		{
			name:    "invalid gateway_id with slash",
			targets: []storage.NodeGatewayPair{{GatewayID: "gw/bad", NodeID: 1}},
		},
		{
			name:    "invalid gateway_id with wildcard",
			targets: []storage.NodeGatewayPair{{GatewayID: "gw+", NodeID: 1}},
		},
		{
			name:    "node_id zero",
			targets: []storage.NodeGatewayPair{{GatewayID: "gw-a", NodeID: 0}},
		},
		{
			name:    "node_id negative",
			targets: []storage.NodeGatewayPair{{GatewayID: "gw-a", NodeID: -2}},
		},
		{
			name:    "node_id 255",
			targets: []storage.NodeGatewayPair{{GatewayID: "gw-a", NodeID: 255}},
		},
		{
			name:    "more than 254 unique targets",
			targets: tooMany,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			scenario := &purgeScenario{}
			db := openPurgeScenarioDB(t, scenario)
			store := storage.NewPostgresStatusStorage(db)

			if _, err := store.ResolveNodeGateways(ctx, tc.targets); err == nil {
				t.Fatalf("expected validation error for %s, got nil", tc.name)
			}
			if len(scenario.queries) != 0 {
				t.Fatalf("expected 0 SQL queries on invalid input %s, got %d", tc.name, len(scenario.queries))
			}
		})
	}
}

func TestPostgresStatusStorage_ResolveNodeGateways_SingleBatchParameterizedQuery(t *testing.T) {
	ctx := context.Background()
	scenario := &purgeScenario{
		// Return intentionally unsorted rows to verify deterministic client-side sort too.
		nodeHealthResolveRows: [][]driver.Value{
			{"gw-b", int64(3)},
			{"gw-a", int64(1)},
			{"gw-b", int64(2)},
		},
	}
	db := openPurgeScenarioDB(t, scenario)
	store := storage.NewPostgresStatusStorage(db)

	targets := []storage.NodeGatewayPair{
		{GatewayID: "gw-b", NodeID: 2},
		{GatewayID: "gw-a", NodeID: 1},
		{GatewayID: "gw-b", NodeID: 2}, // duplicate must be deduplicated
		{GatewayID: "gw-b", NodeID: 3},
	}

	got, err := store.ResolveNodeGateways(ctx, targets)
	if err != nil {
		t.Fatalf("ResolveNodeGateways returned error: %v", err)
	}

	if len(scenario.queries) != 1 {
		t.Fatalf("expected exactly 1 batch SQL query, got %d", len(scenario.queries))
	}
	op := scenario.queries[0]
	wantClause := "WHERE (gateway_id, node_id) IN (($1, $2), ($3, $4), ($5, $6))"
	if !strings.Contains(op.query, wantClause) {
		t.Errorf("expected parameterized clause %q in SQL, got %q", wantClause, op.query)
	}
	if strings.Contains(op.query, "gw-a") || strings.Contains(op.query, "gw-b") {
		t.Errorf("SQL query must not interpolate gateway_id literals: %q", op.query)
	}
	wantArgs := []driver.Value{"gw-b", int64(2), "gw-a", int64(1), "gw-b", int64(3)}
	if len(op.args) != len(wantArgs) {
		t.Fatalf("expected %d SQL args, got %d (%v)", len(wantArgs), len(op.args), op.args)
	}
	for i := range wantArgs {
		if op.args[i] != wantArgs[i] {
			t.Errorf("arg[%d] = %#v, want %#v", i, op.args[i], wantArgs[i])
		}
	}

	want := []storage.NodeGatewayPair{
		{GatewayID: "gw-a", NodeID: 1},
		{GatewayID: "gw-b", NodeID: 2},
		{GatewayID: "gw-b", NodeID: 3},
	}
	if len(got) != len(want) {
		t.Fatalf("expected %d pairs, got %d (%+v)", len(want), len(got), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("got[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestPostgresStatusStorage_ResolveNodeGateways_PartialMatch(t *testing.T) {
	ctx := context.Background()
	scenario := &purgeScenario{
		nodeHealthResolveRows: [][]driver.Value{
			{"gw-b", int64(2)},
			{"gw-a", int64(1)},
		},
	}
	db := openPurgeScenarioDB(t, scenario)
	store := storage.NewPostgresStatusStorage(db)

	got, err := store.ResolveNodeGateways(ctx, []storage.NodeGatewayPair{
		{GatewayID: "gw-b", NodeID: 2},
		{GatewayID: "gw-c", NodeID: 9}, // missing from node_health
		{GatewayID: "gw-a", NodeID: 1},
	})
	if err != nil {
		t.Fatalf("ResolveNodeGateways returned error: %v", err)
	}

	want := []storage.NodeGatewayPair{
		{GatewayID: "gw-a", NodeID: 1},
		{GatewayID: "gw-b", NodeID: 2},
	}
	if len(got) != len(want) {
		t.Fatalf("expected %d existing pairs, got %d (%+v)", len(want), len(got), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("got[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestPostgresStatusStorage_ResolveNodeGateways_QueryErrorPropagates(t *testing.T) {
	ctx := context.Background()
	scenario := &purgeScenario{
		failQuerySubstring: "from node_health",
	}
	db := openPurgeScenarioDB(t, scenario)
	store := storage.NewPostgresStatusStorage(db)

	if _, err := store.ResolveNodeGateways(ctx, []storage.NodeGatewayPair{
		{GatewayID: "gw-a", NodeID: 1},
	}); err == nil {
		t.Fatalf("expected DB query error to propagate")
	}
}

func TestPostgresStatusStorage_UpsertGatewayStatus_EnsuresCanonicalGatewayCTE(t *testing.T) {
	ctx := context.Background()
	scenario := &purgeScenario{}
	db := openPurgeScenarioDB(t, scenario)
	store := storage.NewPostgresStatusStorage(db)

	rec := &domain.GatewayStatusRecord{
		GatewayID:    "gw-auto-01",
		GatewayEpoch: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
		Mode:         domain.GatewayModeActive,
		LastSeenAt:   time.Now().UTC(),
	}
	if err := store.UpsertGatewayStatus(ctx, rec); err != nil {
		t.Fatalf("UpsertGatewayStatus failed: %v", err)
	}
	if len(scenario.execs) != 1 {
		t.Fatalf("expected 1 atomic exec, got %d", len(scenario.execs))
	}
	lq := strings.ToLower(scenario.execs[0].query)
	if !strings.Contains(lq, "with ensure_gw as") || !strings.Contains(lq, "insert into gateways") || !strings.Contains(lq, "on conflict (gateway_id) do nothing") {
		t.Fatalf("expected atomic ensure_gw CTE upserting gateways, got SQL: %s", scenario.execs[0].query)
	}
}
