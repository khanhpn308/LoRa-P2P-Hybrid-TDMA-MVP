package storage_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	_ "github.com/lib/pq"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

type spatialMockCall struct {
	kind  string
	query string
	args  []driver.Value
}

type spatialMockState struct {
	mu                sync.Mutex
	calls             []spatialMockCall
	committed         bool
	rolledBack        bool
	mapRow            []driver.Value // 22 columns (without counts)
	mapCounts         [4]int64       // zones, gws, placed, unplaced
	zones             [][]driver.Value
	placedNodesForPiP [][]driver.Value // gateway_id, node_id, x_norm, y_norm, zone_id
	gwExists          bool
	gwPlacementExists bool
	gwPlacementMapID  int64
	gwPlacementRev    int64
	boundNodeCount    int64
	nodeHealthExists  bool
	deviceIdentityOK  bool
	deviceNetworkID   int64
	deviceMACHex      string
	deviceMACBytes    []byte
	nodePlaceExists   bool
	nodePlaceMapID    int64
	nodePlaceRev      int64
	zoneRev           int64
	zoneExists        bool
	failExecSubstr    string
}

var (
	spatialDriverOnce sync.Once
	spatialMockMu     sync.Mutex
	spatialMocks      = make(map[string]*spatialMockState)
)

type spatialMockDriver struct{}

func (d *spatialMockDriver) Open(name string) (driver.Conn, error) {
	spatialMockMu.Lock()
	st := spatialMocks[name]
	spatialMockMu.Unlock()
	if st == nil {
		return nil, errors.New("unknown spatial mock state: " + name)
	}
	return &spatialMockConn{state: st}, nil
}

type spatialMockConn struct{ state *spatialMockState }

func (c *spatialMockConn) Prepare(query string) (driver.Stmt, error) {
	return &spatialMockStmt{query: query, state: c.state}, nil
}
func (c *spatialMockConn) Close() error { return nil }
func (c *spatialMockConn) Begin() (driver.Tx, error) {
	return &spatialMockTx{state: c.state}, nil
}
func (c *spatialMockConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	return &spatialMockTx{state: c.state}, nil
}

type spatialMockTx struct{ state *spatialMockState }

func (t *spatialMockTx) Commit() error {
	t.state.mu.Lock()
	t.state.committed = true
	t.state.mu.Unlock()
	return nil
}
func (t *spatialMockTx) Rollback() error {
	t.state.mu.Lock()
	t.state.rolledBack = true
	t.state.mu.Unlock()
	return nil
}

type spatialMockRows struct {
	cols []string
	data [][]driver.Value
	idx  int
}

func (r *spatialMockRows) Columns() []string { return r.cols }
func (r *spatialMockRows) Close() error      { return nil }
func (r *spatialMockRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

type spatialMockStmt struct {
	query string
	state *spatialMockState
}

func (s *spatialMockStmt) Close() error  { return nil }
func (s *spatialMockStmt) NumInput() int { return -1 }

func (s *spatialMockStmt) record(kind string, args []driver.Value) {
	s.state.mu.Lock()
	defer s.state.mu.Unlock()
	s.state.calls = append(s.state.calls, spatialMockCall{
		kind:  kind,
		query: s.query,
		args:  append([]driver.Value(nil), args...),
	})
}

func (s *spatialMockStmt) Exec(args []driver.Value) (driver.Result, error) {
	s.record("exec", args)
	s.state.mu.Lock()
	failSub := s.state.failExecSubstr
	s.state.mu.Unlock()
	if failSub != "" && strings.Contains(strings.ToLower(s.query), strings.ToLower(failSub)) {
		return nil, errors.New("simulated spatial exec error")
	}
	return driver.RowsAffected(1), nil
}

func makeDefaultMapRow(id int64, status, calStatus string, w, h, rev int64) []driver.Value {
	now := time.Date(2026, 12, 8, 6, 0, 0, 0, time.UTC)
	var calAX, calAY, calBX, calBY, calReal, calScale any
	if calStatus == "VALID" || calStatus == "STALE" {
		calAX, calAY, calBX, calBY, calReal, calScale = 0.1, 0.2, 0.2, 0.2, 100.0, 0.5
	}
	return []driver.Value{
		id, "Factory A", "Floor 1", status, "map_1.png", "image/png",
		w, h, int64(2048), strings.Repeat("a", 64),
		calStatus,
		calAX, calAY, calBX, calBY, calReal, calScale,
		false, rev, now, now, nil,
	}
}

func (s *spatialMockStmt) Query(args []driver.Value) (driver.Rows, error) {
	s.record("query", args)
	lq := strings.ToLower(s.query)
	now := time.Date(2026, 12, 8, 6, 0, 0, 0, time.UTC)

	s.state.mu.Lock()
	defer s.state.mu.Unlock()

	mapCols22 := []string{
		"id", "name", "description", "status", "image_rel_path", "image_mime_type",
		"image_width_px", "image_height_px", "image_size_bytes", "image_sha256",
		"calibration_status", "cal_ax", "cal_ay", "cal_bx", "cal_by", "cal_real", "cal_scale",
		"placement_review_required", "revision", "created_at", "updated_at", "archived_at",
	}

	// Lock or update/insert spatial_maps
	if (strings.Contains(lq, "from spatial_maps") && strings.Contains(lq, "for update")) ||
		strings.Contains(lq, "insert into spatial_maps") ||
		strings.Contains(lq, "update spatial_maps") {
		if s.state.mapRow == nil {
			return &spatialMockRows{cols: mapCols22}, nil
		}
		row := append([]driver.Value(nil), s.state.mapRow...)
		if strings.Contains(lq, "update spatial_maps") {
			if strings.Contains(lq, "calibration_status = 'unconfigured'") {
				row[10] = "UNCONFIGURED"
				row[11], row[12], row[13], row[14], row[15], row[16] = nil, nil, nil, nil, nil, nil
				if strings.Contains(lq, "placement_review_required = true") {
					row[17] = true
				}
			} else if strings.Contains(lq, "calibration_status = 'valid'") {
				row[10] = "VALID"
				row[11], row[12], row[13], row[14], row[15], row[16] = args[0], args[1], args[2], args[3], args[4], args[5]
			} else if strings.Contains(lq, "calibration_status = $7") && len(args) >= 7 {
				row[10] = args[6]
			}
			row[18] = row[18].(int64) + 1
		}
		return &spatialMockRows{cols: mapCols22, data: [][]driver.Value{row}}, nil
	}

	// populateMapCountsTx
	if strings.Contains(lq, "select count(*) from spatial_zones where map_id = $1") &&
		strings.Contains(lq, "from gateway_spatial_placements where map_id = $1") &&
		!strings.Contains(lq, "from spatial_maps") {
		return &spatialMockRows{
			cols: []string{"z", "g", "p", "u"},
			data: [][]driver.Value{{s.state.mapCounts[0], s.state.mapCounts[1], s.state.mapCounts[2], s.state.mapCounts[3]}},
		}, nil
	}

	// ListZones
	if strings.Contains(lq, "from spatial_zones") && strings.Contains(lq, "order by id asc") {
		return &spatialMockRows{
			cols: []string{"id", "map_id", "name", "description", "kind", "color", "vertices_json", "revision", "created_at", "updated_at"},
			data: s.state.zones,
		}, nil
	}

	// Insert/Update spatial_zones
	if strings.Contains(lq, "insert into spatial_zones") || strings.Contains(lq, "update spatial_zones") {
		id := int64(10)
		mapID := int64(1)
		rev := int64(1)
		verts := []byte(`[{"x_norm":0.1,"y_norm":0.1},{"x_norm":0.5,"y_norm":0.1},{"x_norm":0.5,"y_norm":0.5},{"x_norm":0.1,"y_norm":0.5}]`)
		if strings.Contains(lq, "insert into spatial_zones") && len(args) >= 6 {
			verts = []byte(args[5].(string))
		}
		return &spatialMockRows{
			cols: []string{"id", "map_id", "name", "description", "kind", "color", "vertices_json", "revision", "created_at", "updated_at"},
			data: [][]driver.Value{{id, mapID, "Zone A", "", "RECTANGLE", "#2563EB", verts, rev, now, now}},
		}, nil
	}

	// Query placed nodes for zone recomputation
	if strings.Contains(lq, "select gateway_id, node_id, x_norm, y_norm, zone_id") {
		return &spatialMockRows{
			cols: []string{"gateway_id", "node_id", "x_norm", "y_norm", "zone_id"},
			data: s.state.placedNodesForPiP,
		}, nil
	}

	// listNodePlacementsTx
	if strings.Contains(lq, "from node_spatial_placements p") && strings.Contains(lq, "left join spatial_zones z") {
		return &spatialMockRows{
			cols: []string{"gateway_id", "node_id", "network_id", "device_mac", "map_id", "x_norm", "y_norm", "zone_id", "name", "revision", "updated_at"},
		}, nil
	}

	// Gateway existence UNION
	if strings.Contains(lq, "from gateways where gateway_id = $1") && strings.Contains(lq, "union") {
		if !s.state.gwExists {
			return &spatialMockRows{cols: []string{"exists"}}, nil
		}
		return &spatialMockRows{cols: []string{"exists"}, data: [][]driver.Value{{int64(1)}}}, nil
	}

	// Lock gateway_spatial_placements
	if strings.Contains(lq, "from gateway_spatial_placements") && strings.Contains(lq, "for update") {
		if !s.state.gwPlacementExists {
			return &spatialMockRows{cols: []string{"map_id", "revision"}}, nil
		}
		if strings.Contains(lq, "select map_id, revision") {
			return &spatialMockRows{
				cols: []string{"map_id", "revision"},
				data: [][]driver.Value{{s.state.gwPlacementMapID, s.state.gwPlacementRev}},
			}, nil
		}
		return &spatialMockRows{
			cols: []string{"map_id"},
			data: [][]driver.Value{{s.state.gwPlacementMapID}},
		}, nil
	}

	// Share-lock gateway_spatial_placements (from UpsertNodePlacement)
	if strings.Contains(lq, "from gateway_spatial_placements") && strings.Contains(lq, "for share") {
		if !s.state.gwPlacementExists {
			return &spatialMockRows{cols: []string{"map_id"}}, nil
		}
		return &spatialMockRows{cols: []string{"map_id"}, data: [][]driver.Value{{s.state.gwPlacementMapID}}}, nil
	}

	// Count bound nodes for gateway
	if strings.Contains(lq, "select count(*) from node_spatial_placements where gateway_id = $1") {
		return &spatialMockRows{cols: []string{"count"}, data: [][]driver.Value{{s.state.boundNodeCount}}}, nil
	}

	// Update/Insert gateway_spatial_placements RETURNING
	if strings.Contains(lq, "update gateway_spatial_placements") || strings.Contains(lq, "insert into gateway_spatial_placements") {
		gwID := "GW-01"
		mapID := int64(2)
		var xVal, yVal any = 0.5, 0.5
		if strings.Contains(lq, "update gateway_spatial_placements") && len(args) >= 4 {
			mapID = args[0].(int64)
			xVal, yVal = args[1], args[2]
			gwID = args[3].(string)
		} else if len(args) >= 4 {
			gwID = args[0].(string)
			mapID = args[1].(int64)
			xVal, yVal = args[2], args[3]
		}
		return &spatialMockRows{
			cols: []string{"gateway_id", "map_id", "x_norm", "y_norm", "revision", "updated_at"},
			data: [][]driver.Value{{gwID, mapID, xVal, yVal, s.state.gwPlacementRev + 1, now}},
		}, nil
	}

	// Node existence in node_health
	if strings.Contains(lq, "select 1 from node_health where gateway_id = $1 and node_id = $2") {
		if !s.state.nodeHealthExists {
			return &spatialMockRows{cols: []string{"exists"}}, nil
		}
		return &spatialMockRows{cols: []string{"exists"}, data: [][]driver.Value{{int64(1)}}}, nil
	}

	// Resolve node device identity (devices + device_join_requests)
	if strings.Contains(lq, "from device_join_requests djr") && strings.Contains(lq, "join devices d") {
		if !s.state.deviceIdentityOK {
			return &spatialMockRows{cols: []string{"network_id", "device_mac", "hex"}}, nil
		}
		return &spatialMockRows{
			cols: []string{"network_id", "device_mac", "hex"},
			data: [][]driver.Value{{s.state.deviceNetworkID, s.state.deviceMACBytes, s.state.deviceMACHex}},
		}, nil
	}

	// Verify devices identity in AssignApprovedNodeToMap
	if strings.Contains(lq, "select network_id") && strings.Contains(lq, "from devices") {
		if !s.state.deviceIdentityOK {
			return &spatialMockRows{cols: []string{"network_id"}}, nil
		}
		return &spatialMockRows{cols: []string{"network_id"}, data: [][]driver.Value{{s.state.deviceNetworkID}}}, nil
	}

	// Lock node_spatial_placements
	if strings.Contains(lq, "from node_spatial_placements") && strings.Contains(lq, "for update") {
		if !s.state.nodePlaceExists {
			return &spatialMockRows{cols: []string{"map_id", "revision"}}, nil
		}
		return &spatialMockRows{
			cols: []string{"map_id", "revision"},
			data: [][]driver.Value{{s.state.nodePlaceMapID, s.state.nodePlaceRev}},
		}, nil
	}

	// Upsert node_spatial_placements RETURNING
	if strings.Contains(lq, "insert into node_spatial_placements") && strings.Contains(lq, "returning") {
		return &spatialMockRows{
			cols: []string{"gateway_id", "node_id", "network_id", "device_mac", "map_id", "x_norm", "y_norm", "zone_id", "revision", "updated_at"},
			data: [][]driver.Value{{args[0], args[1], args[2], args[4], args[5], args[6], args[7], args[8], int64(1), now}},
		}, nil
	}

	// Zone revision lookup for DeleteZone
	if strings.Contains(lq, "select revision from spatial_zones") {
		if !s.state.zoneExists {
			return &spatialMockRows{cols: []string{"revision"}}, nil
		}
		return &spatialMockRows{cols: []string{"revision"}, data: [][]driver.Value{{s.state.zoneRev}}}, nil
	}

	return &spatialMockRows{cols: []string{"ok"}}, nil
}

func openSpatialMockDB(t *testing.T, st *spatialMockState) *sql.DB {
	t.Helper()
	spatialDriverOnce.Do(func() {
		sql.Register("mock_spatial_pg", &spatialMockDriver{})
	})
	name := t.Name()
	spatialMockMu.Lock()
	spatialMocks[name] = st
	spatialMockMu.Unlock()
	t.Cleanup(func() {
		spatialMockMu.Lock()
		delete(spatialMocks, name)
		spatialMockMu.Unlock()
	})
	db, err := sql.Open("mock_spatial_pg", name)
	if err != nil {
		t.Fatalf("open spatial mock db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestPostgresSpatialStorage_ReplaceMapImage_AspectRatioThresholds(t *testing.T) {
	ctx := context.Background()

	t.Run("<= 0.5% delta transitions VALID calibration to STALE", func(t *testing.T) {
		st := &spatialMockState{mapRow: makeDefaultMapRow(1, "ACTIVE", "VALID", 2000, 1000, 2)}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		res, err := repo.ReplaceMapImage(ctx, storage.ReplaceSpatialMapImageParams{
			MapID:            1,
			ExpectedRevision: 2,
			ConfirmReset:     false,
			ImageRelPath:     "map_new.png",
			ImageMIMEType:    "image/png",
			ImageWidthPx:     2010, // exact 0.5%
			ImageHeightPx:    1000,
			ImageSizeBytes:   4096,
			ImageSHA256:      strings.Repeat("b", 64),
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if res.Map.CalibrationStatus != domain.SpatialCalibrationStatusStale {
			t.Fatalf("expected STALE, got %s", res.Map.CalibrationStatus)
		}
		if res.OldImageRelPath != "map_1.png" || !st.committed {
			t.Fatalf("expected old path map_1.png and committed=true, got %q %v", res.OldImageRelPath, st.committed)
		}
	})

	t.Run("> 0.5% delta without confirm_reset returns 409 ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED", func(t *testing.T) {
		st := &spatialMockState{mapRow: makeDefaultMapRow(1, "ACTIVE", "VALID", 2000, 1000, 2)}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		_, err := repo.ReplaceMapImage(ctx, storage.ReplaceSpatialMapImageParams{
			MapID:            1,
			ExpectedRevision: 2,
			ConfirmReset:     false,
			ImageRelPath:     "map_new.png",
			ImageMIMEType:    "image/png",
			ImageWidthPx:     2011, // 0.55%
			ImageHeightPx:    1000,
			ImageSizeBytes:   4096,
			ImageSHA256:      strings.Repeat("b", 64),
		})
		if !errors.Is(err, domain.ErrAspectRatioMismatchConfirmRequired) {
			t.Fatalf("expected ErrAspectRatioMismatchConfirmRequired, got %v", err)
		}
		if st.committed || !st.rolledBack {
			t.Fatalf("expected rollback on 409, committed=%v rolledBack=%v", st.committed, st.rolledBack)
		}
	})

	t.Run("> 0.5% delta with confirm_reset=true resets calibration to UNCONFIGURED and sets placement_review_required", func(t *testing.T) {
		st := &spatialMockState{mapRow: makeDefaultMapRow(1, "ACTIVE", "VALID", 2000, 1000, 2)}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		res, err := repo.ReplaceMapImage(ctx, storage.ReplaceSpatialMapImageParams{
			MapID:            1,
			ExpectedRevision: 2,
			ConfirmReset:     true,
			ImageRelPath:     "map_new.png",
			ImageMIMEType:    "image/png",
			ImageWidthPx:     1000,
			ImageHeightPx:    1000,
			ImageSizeBytes:   4096,
			ImageSHA256:      strings.Repeat("b", 64),
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if res.Map.CalibrationStatus != domain.SpatialCalibrationStatusUnconfigured || !res.Map.PlacementReviewRequired {
			t.Fatalf("expected UNCONFIGURED + placement_review_required=true, got %+v", res.Map)
		}
	})
}

func TestPostgresSpatialStorage_DeleteMap_ChildFirstOrderingAnd409Guard(t *testing.T) {
	ctx := context.Background()

	t.Run("map in use without force_unassign returns 409 MAP_IN_USE_CONFIRM_REQUIRED", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:    makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			mapCounts: [4]int64{1, 1, 2, 0},
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		_, err := repo.DeleteMap(ctx, 1, false, nil)
		if !errors.Is(err, domain.ErrMapInUseConfirmRequired) {
			t.Fatalf("expected ErrMapInUseConfirmRequired, got %v", err)
		}
		if st.committed {
			t.Fatalf("expected rollback when force_unassign=false")
		}
	})

	t.Run("force_unassign deletes children before parents to satisfy ON DELETE RESTRICT", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:    makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			mapCounts: [4]int64{2, 1, 3, 1},
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		res, err := repo.DeleteMap(ctx, 1, true, nil)
		if err != nil {
			t.Fatalf("DeleteMap force_unassign failed: %v", err)
		}
		if res.DeletedZones != 2 || res.UnassignedGateways != 1 || res.UnassignedNodes != 4 {
			t.Fatalf("unexpected delete counts: %+v", res)
		}

		idxNode, idxGW, idxZone, idxMap := -1, -1, -1, -1
		for i, c := range st.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "delete from node_spatial_placements") {
				idxNode = i
			}
			if strings.Contains(lq, "delete from gateway_spatial_placements") {
				idxGW = i
			}
			if strings.Contains(lq, "delete from spatial_zones") {
				idxZone = i
			}
			if strings.Contains(lq, "delete from spatial_maps") {
				idxMap = i
			}
		}
		if !(idxNode >= 0 && idxNode < idxGW && idxGW < idxZone && idxZone < idxMap) {
			t.Fatalf("expected child-first delete order node(%d) < gw(%d) < zone(%d) < map(%d)", idxNode, idxGW, idxZone, idxMap)
		}
	})
}

func TestPostgresSpatialStorage_GatewayRelocationAndUnassign_409AndOrder(t *testing.T) {
	ctx := context.Background()
	x, y := 0.5, 0.5

	t.Run("cross-map relocate with bound nodes requires confirm_relocate_nodes=true", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:            makeDefaultMapRow(2, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			gwExists:          true,
			gwPlacementExists: true,
			gwPlacementMapID:  1,
			gwPlacementRev:    3,
			boundNodeCount:    2,
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		_, err := repo.UpsertGatewayPlacement(ctx, storage.UpsertGatewayPlacementParams{
			GatewayID:            "GW-01",
			MapID:                2,
			XNorm:                &x,
			YNorm:                &y,
			ConfirmRelocateNodes: false,
		})
		if !errors.Is(err, domain.ErrGatewayHasBoundNodesConfirmRequired) {
			t.Fatalf("expected ErrGatewayHasBoundNodesConfirmRequired, got %v", err)
		}
	})

	t.Run("confirmed cross-map relocate resets child nodes UNPLACED+zone_id=NULL BEFORE parent map_id UPDATE", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:            makeDefaultMapRow(2, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			gwExists:          true,
			gwPlacementExists: true,
			gwPlacementMapID:  1,
			gwPlacementRev:    3,
			boundNodeCount:    2,
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		gp, err := repo.UpsertGatewayPlacement(ctx, storage.UpsertGatewayPlacementParams{
			GatewayID:            "GW-01",
			MapID:                2,
			XNorm:                &x,
			YNorm:                &y,
			ConfirmRelocateNodes: true,
		})
		if err != nil {
			t.Fatalf("confirmed relocate failed: %v", err)
		}
		if gp.MapID != "2" || gp.PlacementState != domain.PlacementStatePlaced {
			t.Fatalf("unexpected gateway placement: %+v", gp)
		}

		resetIdx, updateGWIdx := -1, -1
		for i, c := range st.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "update node_spatial_placements") && strings.Contains(lq, "zone_id = null") {
				resetIdx = i
			}
			if strings.Contains(lq, "update gateway_spatial_placements") {
				updateGWIdx = i
			}
		}
		if resetIdx < 0 || updateGWIdx < 0 || resetIdx >= updateGWIdx {
			t.Fatalf("child nodes MUST reset zone_id=NULL before parent map_id UPDATE cascades: reset=%d updateGW=%d", resetIdx, updateGWIdx)
		}
	})

	t.Run("delete gateway placement with bound nodes returns 409 unless force_unassign_nodes=true", func(t *testing.T) {
		st := &spatialMockState{
			gwPlacementExists: true,
			gwPlacementMapID:  1,
			gwPlacementRev:    2,
			boundNodeCount:    3,
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		_, err := repo.DeleteGatewayPlacement(ctx, "GW-01", false, nil)
		if !errors.Is(err, domain.ErrGatewayHasBoundNodesConfirmRequired) {
			t.Fatalf("expected ErrGatewayHasBoundNodesConfirmRequired, got %v", err)
		}

		res, err := repo.DeleteGatewayPlacement(ctx, "GW-01", true, nil)
		if err != nil {
			t.Fatalf("force delete gateway placement failed: %v", err)
		}
		if res.UnassignedNodes != 3 {
			t.Fatalf("expected UnassignedNodes=3, got %d", res.UnassignedNodes)
		}
	})
}

func TestPostgresSpatialStorage_UpsertNodePlacement_CoMapAndIdentity409s(t *testing.T) {
	ctx := context.Background()
	x, y := 0.25, 0.25

	t.Run("missing devices identity returns 409 NODE_DEVICE_IDENTITY_MISSING", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:           makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			nodeHealthExists: true,
			deviceIdentityOK: false,
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		_, err := repo.UpsertNodePlacement(ctx, storage.UpsertNodePlacementParams{
			GatewayID: "GW-01",
			NodeID:    12,
			MapID:     1,
			XNorm:     &x,
			YNorm:     &y,
		})
		if !errors.Is(err, domain.ErrNodeDeviceIdentityMissing) {
			t.Fatalf("expected ErrNodeDeviceIdentityMissing, got %v", err)
		}
	})

	t.Run("unassigned parent gateway returns 409 GATEWAY_NOT_ASSIGNED_TO_MAP", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:            makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			nodeHealthExists:  true,
			deviceIdentityOK:  true,
			deviceNetworkID:   1,
			deviceMACHex:      "aabbccddeeff",
			deviceMACBytes:    []byte{0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff},
			gwPlacementExists: false,
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		_, err := repo.UpsertNodePlacement(ctx, storage.UpsertNodePlacementParams{
			GatewayID: "GW-01",
			NodeID:    12,
			MapID:     1,
			XNorm:     &x,
			YNorm:     &y,
		})
		if !errors.Is(err, domain.ErrGatewayNotAssignedToMap) {
			t.Fatalf("expected ErrGatewayNotAssignedToMap, got %v", err)
		}
	})

	t.Run("different parent gateway map returns 409 NODE_MAP_MISMATCH_WITH_GATEWAY", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:            makeDefaultMapRow(2, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			nodeHealthExists:  true,
			deviceIdentityOK:  true,
			deviceNetworkID:   1,
			deviceMACHex:      "aabbccddeeff",
			deviceMACBytes:    []byte{0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff},
			gwPlacementExists: true,
			gwPlacementMapID:  1,
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		_, err := repo.UpsertNodePlacement(ctx, storage.UpsertNodePlacementParams{
			GatewayID: "GW-01",
			NodeID:    12,
			MapID:     2,
			XNorm:     &x,
			YNorm:     &y,
		})
		if !errors.Is(err, domain.ErrNodeMapMismatchWithGateway) {
			t.Fatalf("expected ErrNodeMapMismatchWithGateway, got %v", err)
		}
	})

	t.Run("matching gateway map resolves containing zone_id deterministically", func(t *testing.T) {
		now := time.Now().UTC()
		st := &spatialMockState{
			mapRow:            makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			nodeHealthExists:  true,
			deviceIdentityOK:  true,
			deviceNetworkID:   1,
			deviceMACHex:      "aabbccddeeff",
			deviceMACBytes:    []byte{0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff},
			gwPlacementExists: true,
			gwPlacementMapID:  1,
			zones: [][]driver.Value{{
				int64(7), int64(1), "Zone Alpha", "", "RECTANGLE", "#2563EB",
				[]byte(`[{"x_norm":0.1,"y_norm":0.1},{"x_norm":0.5,"y_norm":0.1},{"x_norm":0.5,"y_norm":0.5},{"x_norm":0.1,"y_norm":0.5}]`),
				int64(1), now, now,
			}},
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		np, err := repo.UpsertNodePlacement(ctx, storage.UpsertNodePlacementParams{
			GatewayID: "GW-01",
			NodeID:    12,
			MapID:     1,
			XNorm:     &x,
			YNorm:     &y,
		})
		if err != nil {
			t.Fatalf("UpsertNodePlacement failed: %v", err)
		}
		if np.ZoneID == nil || *np.ZoneID != "7" || np.ZoneName == nil || *np.ZoneName != "Zone Alpha" {
			t.Fatalf("expected Zone 7 (Zone Alpha), got id=%v name=%v", np.ZoneID, np.ZoneName)
		}
	})
}

func TestPostgresSpatialStorage_CreateZone_OverlapAndPiPRecompute(t *testing.T) {
	ctx := context.Background()
	now := time.Now().UTC()
	existingRect := []byte(`[{"x_norm":0.1,"y_norm":0.1},{"x_norm":0.5,"y_norm":0.1},{"x_norm":0.5,"y_norm":0.5},{"x_norm":0.1,"y_norm":0.5}]`)

	t.Run("overlapping zone returns 409 ZONE_OVERLAP", func(t *testing.T) {
		st := &spatialMockState{
			mapRow: makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			zones: [][]driver.Value{{
				int64(1), int64(1), "Existing", "", "RECTANGLE", "#2563EB", existingRect, int64(1), now, now,
			}},
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		_, err := repo.CreateZone(ctx, storage.UpsertZoneParams{
			MapID: 1,
			Name:  "Overlapping",
			Kind:  domain.SpatialZoneKindRectangle,
			Color: "#16A34A",
			Vertices: []domain.NormalizedPoint{
				{XNorm: 0.4, YNorm: 0.4}, {XNorm: 0.8, YNorm: 0.4},
				{XNorm: 0.8, YNorm: 0.8}, {XNorm: 0.4, YNorm: 0.8},
			},
		})
		if !errors.Is(err, domain.ErrZoneOverlap) {
			t.Fatalf("expected ErrZoneOverlap, got %v", err)
		}
	})

	t.Run("adjacent non-overlapping zone creates and updates placed node zone_id", func(t *testing.T) {
		st := &spatialMockState{
			mapRow: makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			zones: [][]driver.Value{{
				int64(1), int64(1), "Left", "", "RECTANGLE", "#2563EB", existingRect, int64(1), now, now,
			}},
			placedNodesForPiP: [][]driver.Value{
				{"GW-01", int64(5), 0.7, 0.3, nil},
			},
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		res, err := repo.CreateZone(ctx, storage.UpsertZoneParams{
			MapID: 1,
			Name:  "Right",
			Kind:  domain.SpatialZoneKindRectangle,
			Color: "#16A34A",
			Vertices: []domain.NormalizedPoint{
				{XNorm: 0.5, YNorm: 0.1}, {XNorm: 0.9, YNorm: 0.1},
				{XNorm: 0.9, YNorm: 0.5}, {XNorm: 0.5, YNorm: 0.5},
			},
		})
		if err != nil {
			t.Fatalf("adjacent CreateZone failed: %v", err)
		}
		if res.Zone.ZoneID != "10" {
			t.Fatalf("expected zone_id 10, got %s", res.Zone.ZoneID)
		}
		foundRecompute := false
		for _, c := range st.calls {
			if strings.Contains(strings.ToLower(c.query), "update node_spatial_placements") && strings.Contains(strings.ToLower(c.query), "set zone_id = $1") {
				foundRecompute = true
			}
		}
		if !foundRecompute {
			t.Fatalf("expected PiP zone_id recomputation UPDATE for placed node")
		}
	})
}

func TestPostgresSpatialStorage_AssignApprovedNodeToMap_AdminVsOperator(t *testing.T) {
	ctx := context.Background()
	mapID := int64(1)

	t.Run("ADMIN auto-binds unmapped gateway + node UNPLACED", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:            makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			deviceIdentityOK:  true,
			deviceNetworkID:   1,
			gwPlacementExists: false,
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		if err := repo.AssignApprovedNodeToMap(ctx, "GW-01", 12, "aabbccddeeff", &mapID, true); err != nil {
			t.Fatalf("ADMIN auto-bind failed: %v", err)
		}
		var insertedGW, insertedNode bool
		for _, c := range st.calls {
			lq := strings.ToLower(c.query)
			if strings.Contains(lq, "insert into gateway_spatial_placements") {
				insertedGW = true
			}
			if strings.Contains(lq, "insert into node_spatial_placements") {
				insertedNode = true
			}
		}
		if !insertedGW || !insertedNode {
			t.Fatalf("expected ADMIN auto-bind to insert both gateway (%v) and node (%v)", insertedGW, insertedNode)
		}
	})

	t.Run("OPERATOR returns 409 GATEWAY_NOT_ASSIGNED_TO_MAP when gateway is unmapped", func(t *testing.T) {
		st := &spatialMockState{
			mapRow:            makeDefaultMapRow(1, "ACTIVE", "UNCONFIGURED", 1000, 1000, 1),
			deviceIdentityOK:  true,
			deviceNetworkID:   1,
			gwPlacementExists: false,
		}
		repo := storage.NewPostgresSpatialStorage(openSpatialMockDB(t, st))

		err := repo.AssignApprovedNodeToMap(ctx, "GW-01", 12, "aabbccddeeff", &mapID, false)
		if !errors.Is(err, domain.ErrGatewayNotAssignedToMap) {
			t.Fatalf("expected ErrGatewayNotAssignedToMap, got %v", err)
		}
	})
}

// TestSpatialStorage_Postgres16_CompositeFKsAndMigrations exercises 000011 up -> down -> up
// and kernel-level enforcement of all 5 Composite FKs on a live PostgreSQL 16 instance.
func TestSpatialStorage_Postgres16_CompositeFKsAndMigrations(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_POSTGRES_DSN"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	}
	if dsn == "" {
		t.Skip("TEST_POSTGRES_DSN / TEST_DATABASE_URL not set; skipping live PostgreSQL 16 integration test")
	}

	db, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatalf("open postgres: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := db.PingContext(ctx); err != nil {
		t.Fatalf("ping postgres: %v", err)
	}

	migDir := filepath.Join("..", "..", "migrations")
	upBytes, err := os.ReadFile(filepath.Join(migDir, "000011_spatial_network_monitoring.up.sql"))
	if err != nil {
		t.Fatalf("read 000011.up.sql: %v", err)
	}
	downBytes, err := os.ReadFile(filepath.Join(migDir, "000011_spatial_network_monitoring.down.sql"))
	if err != nil {
		t.Fatalf("read 000011.down.sql: %v", err)
	}

	// Prove 000011 up -> down -> up idempotency.
	if _, err := db.ExecContext(ctx, string(upBytes)); err != nil {
		t.Fatalf("000011 up #1 failed: %v", err)
	}
	if _, err := db.ExecContext(ctx, string(downBytes)); err != nil {
		t.Fatalf("000011 down failed: %v", err)
	}
	if _, err := db.ExecContext(ctx, string(upBytes)); err != nil {
		t.Fatalf("000011 up #2 failed: %v", err)
	}

	const gwID = "gw-fk-test-542"
	const macHex = "a1b2c3d4e5f6"
	macBytes := []byte{0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6}

	repo := storage.NewPostgresSpatialStorage(db)

	// Cleanup before/after.
	cleanup := func() {
		cctx, ccancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer ccancel()
		_, _ = db.ExecContext(cctx, `DELETE FROM node_spatial_placements WHERE gateway_id = $1`, gwID)
		_, _ = db.ExecContext(cctx, `DELETE FROM gateway_spatial_placements WHERE gateway_id = $1`, gwID)
		_, _ = db.ExecContext(cctx, `DELETE FROM device_join_requests WHERE gateway_id = $1`, gwID)
		_, _ = db.ExecContext(cctx, `DELETE FROM node_health WHERE gateway_id = $1`, gwID)
		_, _ = db.ExecContext(cctx, `DELETE FROM devices WHERE device_mac = $1`, macBytes)
		_, _ = db.ExecContext(cctx, `DELETE FROM gateways WHERE gateway_id = $1`, gwID)
		_, _ = db.ExecContext(cctx, `DELETE FROM spatial_maps WHERE name LIKE 'FKTest542%'`)
	}
	cleanup()
	t.Cleanup(cleanup)

	// Seed gateway + node_health + devices + APPROVED join request.
	if _, err := db.ExecContext(ctx, `INSERT INTO gateways (gateway_id, name, location) VALUES ($1, 'Test GW', 'Lab') ON CONFLICT DO NOTHING`, gwID); err != nil {
		t.Fatalf("seed gateway: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO node_health (gateway_id, node_id, session_sel, frame_counter, maint_seq, status_flags, pending_event_count, health_status) VALUES ($1, 12, 0, 0, 0, 0, 0, 'ONLINE')`, gwID); err != nil {
		t.Fatalf("seed node_health: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO devices (network_id, device_mac, status) VALUES (1, $1, 'ACTIVE') ON CONFLICT DO NOTHING`, macBytes); err != nil {
		t.Fatalf("seed devices: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO device_join_requests (device_mac, gateway_id, status, assigned_node_id) VALUES ($1, $2, 'APPROVED', 12)`, macHex, gwID); err != nil {
		t.Fatalf("seed device_join_requests: %v", err)
	}

	m1, err := repo.CreateMap(ctx, storage.CreateSpatialMapParams{
		Name: "FKTest542 Map 1", ImageRelPath: "fk1.png", ImageMIMEType: "image/png",
		ImageWidthPx: 2000, ImageHeightPx: 1000, ImageSizeBytes: 1024, ImageSHA256: strings.Repeat("1", 64),
	})
	if err != nil {
		t.Fatalf("CreateMap 1: %v", err)
	}
	m2, err := repo.CreateMap(ctx, storage.CreateSpatialMapParams{
		Name: "FKTest542 Map 2", ImageRelPath: "fk2.png", ImageMIMEType: "image/png",
		ImageWidthPx: 2000, ImageHeightPx: 1000, ImageSizeBytes: 1024, ImageSHA256: strings.Repeat("2", 64),
	})
	if err != nil {
		t.Fatalf("CreateMap 2: %v", err)
	}

	// Bind gateway to Map 1 and create Zone 1 on Map 1.
	x, y := 0.25, 0.25
	if _, err := repo.UpsertGatewayPlacement(ctx, storage.UpsertGatewayPlacementParams{
		GatewayID: gwID, MapID: m1.ID, XNorm: &x, YNorm: &y,
	}); err != nil {
		t.Fatalf("UpsertGatewayPlacement m1: %v", err)
	}
	zRes, err := repo.CreateZone(ctx, storage.UpsertZoneParams{
		MapID: m1.ID, Name: "Zone 1", Kind: domain.SpatialZoneKindRectangle, Color: "#2563EB",
		Vertices: []domain.NormalizedPoint{
			{XNorm: 0.1, YNorm: 0.1},
			{XNorm: 0.5, YNorm: 0.1},
			{XNorm: 0.5, YNorm: 0.5},
			{XNorm: 0.1, YNorm: 0.5},
		},
	})
	if err != nil {
		t.Fatalf("CreateZone m1: %v", err)
	}

	// Place node on Map 1 inside Zone 1.
	np, err := repo.UpsertNodePlacement(ctx, storage.UpsertNodePlacementParams{
		GatewayID: gwID, NodeID: 12, MapID: m1.ID, XNorm: &x, YNorm: &y,
	})
	if err != nil {
		t.Fatalf("UpsertNodePlacement m1: %v", err)
	}
	if np.ZoneID == nil || *np.ZoneID != zRes.Zone.ZoneID {
		t.Fatalf("expected node assigned to zone %s, got %v", zRes.Zone.ZoneID, np.ZoneID)
	}

	// Kernel-level FK 5 test: deleting Zone 1 sets ONLY zone_id=NULL via PG16 ON DELETE SET NULL (zone_id), preserving map_id & coords.
	if _, err := repo.DeleteZone(ctx, m1.ID, zRes.Zone.ID, nil); err != nil {
		t.Fatalf("DeleteZone: %v", err)
	}
	ws1, err := repo.GetMapWorkspace(ctx, m1.ID)
	if err != nil {
		t.Fatalf("GetMapWorkspace m1: %v", err)
	}
	if len(ws1.NodePlacements) != 1 || ws1.NodePlacements[0].ZoneID != nil || ws1.NodePlacements[0].XNorm == nil {
		t.Fatalf("expected node still placed on m1 with zone_id=nil, got %+v", ws1.NodePlacements)
	}

	// Kernel-level FK 4 test: cross-map relocation cascades map_id to child node and resets it UNPLACED.
	if _, err := repo.UpsertGatewayPlacement(ctx, storage.UpsertGatewayPlacementParams{
		GatewayID: gwID, MapID: m2.ID, XNorm: &x, YNorm: &y, ConfirmRelocateNodes: true,
	}); err != nil {
		t.Fatalf("relocate gateway m1->m2: %v", err)
	}
	ws2, err := repo.GetMapWorkspace(ctx, m2.ID)
	if err != nil {
		t.Fatalf("GetMapWorkspace m2: %v", err)
	}
	if len(ws2.NodePlacements) != 1 || ws2.NodePlacements[0].MapID != m2.MapID || ws2.NodePlacements[0].PlacementState != domain.PlacementStateUnplaced {
		t.Fatalf("expected child node cascaded to m2 as UNPLACED, got %+v", ws2.NodePlacements)
	}
}
