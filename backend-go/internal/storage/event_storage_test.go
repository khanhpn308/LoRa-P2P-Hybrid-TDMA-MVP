package storage_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	_ "github.com/lib/pq"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

func validStorageEvent() *domain.Event {
	now := time.Date(2026, 11, 7, 12, 0, 0, 0, time.UTC)
	gwID := "gw01"
	epoch := "550e8400-e29b-41d4-a716-446655440000"
	seq := "42"
	eventID := gwID + ":" + epoch + ":" + seq

	return &domain.Event{
		SchemaVersion:      "1.0-draft",
		EventID:            eventID,
		GatewayID:          gwID,
		GatewayEpoch:       epoch,
		EventSeq:           seq,
		NodeID:             1,
		SuperframeSeq:      100,
		SeqNum:             5,
		ScheduleVersion:    1,
		Severity:           domain.SeverityP1High,
		ObservedAt:         &now,
		ObservedTimeSource: domain.TimeSourceGatewayUTC,
		RadioRxMonotonicUS: "123456789",
		Buffered:           false,
		RadioAckSent:       true,
		Data: domain.EventData{
			EventRef:   1,
			EventCode:  1,
			EventValue: 1,
		},
		Trigger: &domain.EventTrigger{
			Channel:      1,
			ObservedRaw:  2500,
			ThresholdRaw: 2000,
		},
		AckStatus: domain.AckStatusUnacknowledged,
	}
}

func TestRecordEvent_NewEvent(t *testing.T) {
	db := initMockDB("event_new")
	repo := storage.NewPostgresEventStorage(db)

	evt := validStorageEvent()
	res, err := repo.RecordEvent(context.Background(), evt)
	if err != nil {
		t.Fatalf("expected successful insert of new event, got: %v", err)
	}

	if res.IsDuplicate {
		t.Fatalf("expected IsDuplicate=false for new event")
	}
	if res.EventID != 101 {
		t.Fatalf("expected EventID=101, got: %d", res.EventID)
	}
	if res.Status != "INSERTED" {
		t.Fatalf("expected Status=INSERTED, got: %s", res.Status)
	}
}

func TestRecordEvent_IdempotentDuplicate(t *testing.T) {
	db := initMockDB("event_idempotent_duplicate")
	repo := storage.NewPostgresEventStorage(db)

	evt := validStorageEvent()
	res, err := repo.RecordEvent(context.Background(), evt)
	if err != nil {
		t.Fatalf("expected successful duplicate deduplication, got: %v", err)
	}

	if !res.IsDuplicate {
		t.Fatalf("expected IsDuplicate=true for duplicate replay")
	}
	if res.EventID != 42 {
		t.Fatalf("expected existing EventID=42, got: %d", res.EventID)
	}
	if res.Status != "DEDUPLICATED" {
		t.Fatalf("expected Status=DEDUPLICATED, got: %s", res.Status)
	}
}

func TestRecordEvent_ConflictingPayload(t *testing.T) {
	db := initMockDB("event_conflicting_payload")
	repo := storage.NewPostgresEventStorage(db)

	evt := validStorageEvent()
	res, err := repo.RecordEvent(context.Background(), evt)
	if !errors.Is(err, storage.ErrConflictingPayload) {
		t.Fatalf("expected ErrConflictingPayload, got res=%v, err=%v", res, err)
	}
}

func TestGetEvent_Success(t *testing.T) {
	db := initMockDB("event_get_ok")
	repo := storage.NewPostgresEventStorage(db)

	evt, err := repo.GetEvent(context.Background(), "gw01", "gw01:550e8400-e29b-41d4-a716-446655440000:42")
	if err != nil {
		t.Fatalf("expected successful GetEvent, got: %v", err)
	}

	if evt.EventID != "gw01:550e8400-e29b-41d4-a716-446655440000:42" {
		t.Fatalf("unexpected event_id: %s", evt.EventID)
	}
	if evt.NodeID != 1 || evt.Data.EventRef != 1 {
		t.Fatalf("unexpected node or event ref: node=%d, event_ref=%d", evt.NodeID, evt.Data.EventRef)
	}
}

func TestGetEvent_NotFound(t *testing.T) {
	db := initMockDB("event_not_found")
	repo := storage.NewPostgresEventStorage(db)

	_, err := repo.GetEvent(context.Background(), "gw01", "nonexistent")
	if !errors.Is(err, storage.ErrEventNotFound) {
		t.Fatalf("expected ErrEventNotFound, got: %v", err)
	}
}

func TestRecordHealthUpdate_Success(t *testing.T) {
	db := initMockDB("health_ok")
	repo := storage.NewPostgresEventStorage(db)

	h := &domain.NodeHealth{
		GatewayID:         "gw01",
		NodeID:            1,
		SessionSel:        1,
		FrameCounter:      100,
		MaintSeq:          10,
		StatusFlags:       0,
		PendingEventCount: 0,
		HealthStatus:      domain.HealthStatusOnline,
	}

	if err := repo.RecordHealthUpdate(context.Background(), h); err != nil {
		t.Fatalf("expected successful RecordHealthUpdate, got: %v", err)
	}
}

func TestGetNodeHealth_Success(t *testing.T) {
	db := initMockDB("health_get_ok")
	repo := storage.NewPostgresEventStorage(db)

	h, err := repo.GetNodeHealth(context.Background(), "gw01", 1)
	if err != nil {
		t.Fatalf("expected successful GetNodeHealth, got: %v", err)
	}

	if h.GatewayID != "gw01" || h.NodeID != 1 {
		t.Fatalf("unexpected health record: %+v", h)
	}
	if h.HealthStatus != domain.HealthStatusOnline {
		t.Fatalf("unexpected health status: %s", h.HealthStatus)
	}
}

func TestGetNodeHealth_NotFound(t *testing.T) {
	db := initMockDB("health_not_found")
	repo := storage.NewPostgresEventStorage(db)

	_, err := repo.GetNodeHealth(context.Background(), "gw01", 99)
	if !errors.Is(err, storage.ErrHealthNotFound) {
		t.Fatalf("expected ErrHealthNotFound, got: %v", err)
	}
}

func TestQuarantineEvent_Success(t *testing.T) {
	db := initMockDB("quarantine_ok")
	repo := storage.NewPostgresEventStorage(db)

	q := &storage.QuarantineRecord{
		GatewayID:         "gw01",
		EventID:           "gw01:550e8400-e29b-41d4-a716-446655440000:42",
		ConflictReason:    "CONFLICTING_PAYLOAD_HASH",
		ExpectedSHA256:    []byte{1, 2, 3},
		ConflictingSHA256: []byte{4, 5, 6},
		RawPayload:        "sample invalid payload",
	}

	if err := repo.QuarantineEvent(context.Background(), q); err != nil {
		t.Fatalf("expected successful quarantine, got: %v", err)
	}
}

func TestListEvents_Success(t *testing.T) {
	db := initMockDB("events_ok")
	repo := storage.NewPostgresEventStorage(db)

	events, nextCursor, err := repo.ListEvents(context.Background(), 0, 50)
	if err != nil {
		t.Fatalf("expected successful ListEvents, got: %v", err)
	}
	if len(events) != 2 {
		t.Fatalf("expected 2 events, got %d", len(events))
	}
	if nextCursor != 0 {
		t.Fatalf("expected nextCursor=0 when less than limit, got %d", nextCursor)
	}
	if events[0].ID != 102 || events[1].ID != 101 {
		t.Fatalf("unexpected events returned: %+v", events)
	}
}

func TestAcknowledgeEvent_Success(t *testing.T) {
	db := initMockDB("ack_ok")
	repo := storage.NewPostgresEventStorage(db)

	evt, err := repo.AcknowledgeEvent(context.Background(), 101, "operator1")
	if err != nil {
		t.Fatalf("expected successful AcknowledgeEvent, got: %v", err)
	}
	if evt.AckStatus != domain.AckStatusAcknowledged {
		t.Fatalf("expected AckStatus=ACKNOWLEDGED, got %s", evt.AckStatus)
	}
	if evt.AcknowledgedBy == nil || *evt.AcknowledgedBy != "operator1" {
		t.Fatalf("expected AcknowledgedBy=operator1, got %v", evt.AcknowledgedBy)
	}
}

func TestAcknowledgeEvent_AlreadyAcknowledged(t *testing.T) {
	db := initMockDB("ack_already_acked")
	repo := storage.NewPostgresEventStorage(db)

	_, err := repo.AcknowledgeEvent(context.Background(), 101, "operator1")
	if !errors.Is(err, storage.ErrAlreadyAcknowledged) {
		t.Fatalf("expected ErrAlreadyAcknowledged, got: %v", err)
	}
}

func TestAcknowledgeEvent_NotFound(t *testing.T) {
	db := initMockDB("ack_not_found")
	repo := storage.NewPostgresEventStorage(db)

	_, err := repo.AcknowledgeEvent(context.Background(), 999, "operator1")
	if !errors.Is(err, storage.ErrEventNotFound) {
		t.Fatalf("expected ErrEventNotFound, got: %v", err)
	}
}

func TestListNodeHealth_Success(t *testing.T) {
	db := initMockDB("node_health_ok")
	repo := storage.NewPostgresEventStorage(db)

	nodes, err := repo.ListNodeHealth(context.Background(), "gw01", 50)
	if err != nil {
		t.Fatalf("expected successful ListNodeHealth, got: %v", err)
	}
	if len(nodes) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(nodes))
	}
	if nodes[0].NodeID != 1 || nodes[1].NodeID != 2 {
		t.Fatalf("unexpected nodes returned: %+v", nodes)
	}
}

func TestListAlerts_Table(t *testing.T) {
	nodeIDValid := uint8(2)
	nodeIDInvalid := uint8(0)
	fromLater := time.Date(2026, 11, 8, 12, 0, 0, 0, time.UTC)
	toEarlier := time.Date(2026, 11, 8, 11, 0, 0, 0, time.UTC)

	tests := []struct {
		name           string
		state          string
		filter         domain.AlertFilter
		wantErr        bool
		wantCount      int
		wantTotalCount int64
		wantCursor     bool
	}{
		{
			name:  "positive default list",
			state: "events_ok",
			filter: domain.AlertFilter{
				Limit: 50,
			},
			wantErr:        false,
			wantCount:      2,
			wantTotalCount: 2,
			wantCursor:     false, // 2 items with limit 50 -> next_cursor == nil
		},
		{
			name:  "positive filtered by severity and node_id",
			state: "events_ok",
			filter: domain.AlertFilter{
				Limit:     10,
				Severity:  "P0_EMERGENCY",
				NodeID:    &nodeIDValid,
				GatewayID: "gw01",
				AckStatus: "UNACKNOWLEDGED",
			},
			wantErr:        false,
			wantCount:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:  "empty list when no events",
			state: "events_empty",
			filter: domain.AlertFilter{
				Limit: 50,
			},
			wantErr:        false,
			wantCount:      0,
			wantTotalCount: 0,
			wantCursor:     false,
		},
		{
			name:  "invalid limit negative",
			state: "events_ok",
			filter: domain.AlertFilter{
				Limit: -1,
			},
			wantErr: true,
		},
		{
			name:  "invalid limit excessive",
			state: "events_ok",
			filter: domain.AlertFilter{
				Limit: 101,
			},
			wantErr: true,
		},
		{
			name:  "invalid severity enum",
			state: "events_ok",
			filter: domain.AlertFilter{
				Severity: "INVALID_SEV",
			},
			wantErr: true,
		},
		{
			name:  "invalid node_id zero",
			state: "events_ok",
			filter: domain.AlertFilter{
				NodeID: &nodeIDInvalid,
			},
			wantErr: true,
		},
		{
			name:  "invalid cursor non-decimal",
			state: "events_ok",
			filter: domain.AlertFilter{
				Cursor: "abc-invalid",
			},
			wantErr: true,
		},
		{
			name:  "invalid from after to",
			state: "events_ok",
			filter: domain.AlertFilter{
				From: &fromLater,
				To:   &toEarlier,
			},
			wantErr: true,
		},
		{
			name:  "valid decimal cursor",
			state: "events_ok",
			filter: domain.AlertFilter{
				Cursor: "105",
				Limit:  1,
			},
			wantErr:        false,
			wantCount:      1,
			wantTotalCount: 2,
			wantCursor:     true, // 2 items returned, limit=1 -> items[0], nextCursor = "102"
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			db := initMockDB(tc.state)
			repo := storage.NewPostgresEventStorage(db)

			resetMockTxOpts()
			page, err := repo.ListAlerts(context.Background(), tc.filter)
			if (err != nil) != tc.wantErr {
				t.Fatalf("ListAlerts() error = %v, wantErr %v", err, tc.wantErr)
			}
			if err != nil {
				if !errors.Is(err, storage.ErrInvalidAlertFilter) {
					t.Errorf("expected ErrInvalidAlertFilter, got %v", err)
				}
				return
			}
			opts, ok := getLastMockTxOpts()
			if !ok {
				t.Fatalf("expected ListAlerts to execute within a transaction")
			}
			if opts.Isolation != driver.IsolationLevel(sql.LevelRepeatableRead) {
				t.Errorf("expected RepeatableRead isolation, got %v", opts.Isolation)
			}
			if !opts.ReadOnly {
				t.Errorf("expected ReadOnly transaction, got ReadOnly=false")
			}
			if len(page.Items) != tc.wantCount {
				t.Errorf("expected %d items, got %d", tc.wantCount, len(page.Items))
			}
			if page.TotalCount != tc.wantTotalCount {
				t.Errorf("expected TotalCount %d, got %d", tc.wantTotalCount, page.TotalCount)
			}
			if (page.NextCursor != nil) != tc.wantCursor {
				t.Errorf("expected NextCursor != nil to be %v, got %v", tc.wantCursor, page.NextCursor)
			}
		})
	}
}

func TestListAlerts_SnapshotTransaction(t *testing.T) {
	t.Run("opens read-only repeatable read transaction", func(t *testing.T) {
		db := initMockDB("events_ok")
		repo := storage.NewPostgresEventStorage(db)

		resetMockTxOpts()
		_, err := repo.ListAlerts(context.Background(), domain.AlertFilter{Limit: 50})
		if err != nil {
			t.Fatalf("ListAlerts() unexpected error: %v", err)
		}
		opts, ok := getLastMockTxOpts()
		if !ok {
			t.Fatalf("expected BeginTx to be called")
		}
		if opts.Isolation != driver.IsolationLevel(sql.LevelRepeatableRead) {
			t.Errorf("expected Isolation=%v, got %v", driver.IsolationLevel(sql.LevelRepeatableRead), opts.Isolation)
		}
		if !opts.ReadOnly {
			t.Errorf("expected ReadOnly=true, got false")
		}
	})

	t.Run("returns wrapped error when BeginTx fails", func(t *testing.T) {
		db := initMockDB("events_tx_err")
		repo := storage.NewPostgresEventStorage(db)

		resetMockTxOpts()
		page, err := repo.ListAlerts(context.Background(), domain.AlertFilter{Limit: 50})
		if err == nil {
			t.Fatalf("expected error when BeginTx fails, got page=%+v", page)
		}
		if errors.Is(err, storage.ErrInvalidAlertFilter) {
			t.Errorf("expected BeginTx error, not ErrInvalidAlertFilter: %v", err)
		}
		if !strings.Contains(err.Error(), "failed to begin list alerts transaction") {
			t.Errorf("expected wrapped begin transaction error, got: %v", err)
		}
		opts, ok := getLastMockTxOpts()
		if !ok {
			t.Fatalf("expected BeginTx to be attempted")
		}
		if opts.Isolation != driver.IsolationLevel(sql.LevelRepeatableRead) || !opts.ReadOnly {
			t.Errorf("expected RepeatableRead ReadOnly options on failed BeginTx, got %+v", opts)
		}
	})
}

func TestListAlerts_TimeRangeAndTotalCountOver50(t *testing.T) {
	db := initMockDB("events_over_50_time_filtered")
	repo := storage.NewPostgresEventStorage(db)
	nodeID := uint8(2)

	t.Run("all time with limit 50 returns 50 items and TotalCount 120", func(t *testing.T) {
		page, err := repo.ListAlerts(context.Background(), domain.AlertFilter{
			NodeID:    &nodeID,
			GatewayID: "gw01",
			Limit:     50,
		})
		if err != nil {
			t.Fatalf("ListAlerts() unexpected error: %v", err)
		}
		if len(page.Items) != 50 {
			t.Errorf("expected 50 items, got %d", len(page.Items))
		}
		if page.NextCursor == nil {
			t.Fatalf("expected non-nil NextCursor when total exceeds limit")
		}
		if page.TotalCount != 120 {
			t.Errorf("expected TotalCount 120, got %d", page.TotalCount)
		}

		// Page 2 with cursor MUST keep TotalCount cursor-independent (still 120)
		page2, err := repo.ListAlerts(context.Background(), domain.AlertFilter{
			NodeID:    &nodeID,
			GatewayID: "gw01",
			Limit:     50,
			Cursor:    *page.NextCursor,
		})
		if err != nil {
			t.Fatalf("ListAlerts() page 2 unexpected error: %v", err)
		}
		if len(page2.Items) != 50 {
			t.Errorf("expected 50 items on page 2, got %d", len(page2.Items))
		}
		if page2.NextCursor == nil {
			t.Errorf("expected non-nil NextCursor on page 2")
		}
		if page2.TotalCount != 120 {
			t.Errorf("expected cursor-independent TotalCount 120 on page 2, got %d", page2.TotalCount)
		}
	})

	t.Run("from 24h ago returns 50 items and TotalCount 85", func(t *testing.T) {
		from24h := mockEventsBaseTime.Add(-24 * time.Hour)
		page, err := repo.ListAlerts(context.Background(), domain.AlertFilter{
			NodeID:    &nodeID,
			GatewayID: "gw01",
			Limit:     50,
			From:      &from24h,
		})
		if err != nil {
			t.Fatalf("ListAlerts() unexpected error: %v", err)
		}
		if len(page.Items) != 50 {
			t.Errorf("expected 50 items, got %d", len(page.Items))
		}
		if page.NextCursor == nil {
			t.Errorf("expected non-nil NextCursor when 85 items match limit 50")
		}
		if page.TotalCount != 85 {
			t.Errorf("expected TotalCount 85, got %d", page.TotalCount)
		}
	})

	t.Run("from 1h ago returns 40 items, nil NextCursor, and TotalCount 40", func(t *testing.T) {
		from1h := mockEventsBaseTime.Add(-1 * time.Hour)
		page, err := repo.ListAlerts(context.Background(), domain.AlertFilter{
			NodeID:    &nodeID,
			GatewayID: "gw01",
			Limit:     50,
			From:      &from1h,
		})
		if err != nil {
			t.Fatalf("ListAlerts() unexpected error: %v", err)
		}
		if len(page.Items) != 40 {
			t.Errorf("expected 40 items, got %d", len(page.Items))
		}
		if page.NextCursor != nil {
			t.Errorf("expected nil NextCursor, got %v", *page.NextCursor)
		}
		if page.TotalCount != 40 {
			t.Errorf("expected TotalCount 40, got %d", page.TotalCount)
		}
	})

	t.Run("bounded from..to window returns accurate TotalCount including NULL observed_at fallback", func(t *testing.T) {
		from24h := mockEventsBaseTime.Add(-24 * time.Hour)
		to1h := mockEventsBaseTime.Add(-1 * time.Hour)
		page, err := repo.ListAlerts(context.Background(), domain.AlertFilter{
			NodeID:    &nodeID,
			GatewayID: "gw01",
			Limit:     50,
			From:      &from24h,
			To:        &to1h,
		})
		if err != nil {
			t.Fatalf("ListAlerts() unexpected error: %v", err)
		}
		if len(page.Items) != 45 {
			t.Errorf("expected 45 items, got %d", len(page.Items))
		}
		if page.NextCursor != nil {
			t.Errorf("expected nil NextCursor, got %v", *page.NextCursor)
		}
		if page.TotalCount != 45 {
			t.Errorf("expected TotalCount 45, got %d", page.TotalCount)
		}
		nullObservedCount := 0
		for _, item := range page.Items {
			if item.TriggeredAt == nil {
				nullObservedCount++
			}
		}
		if nullObservedCount == 0 {
			t.Errorf("expected at least one event with NULL observed_at matched via ingested_at fallback")
		}
	})

	t.Run("empty future window returns 0 items and TotalCount 0", func(t *testing.T) {
		fromFuture := mockEventsBaseTime.Add(1 * time.Hour)
		page, err := repo.ListAlerts(context.Background(), domain.AlertFilter{
			NodeID:    &nodeID,
			GatewayID: "gw01",
			Limit:     50,
			From:      &fromFuture,
		})
		if err != nil {
			t.Fatalf("ListAlerts() unexpected error: %v", err)
		}
		if len(page.Items) != 0 {
			t.Errorf("expected 0 items, got %d", len(page.Items))
		}
		if page.NextCursor != nil {
			t.Errorf("expected nil NextCursor, got %v", *page.NextCursor)
		}
		if page.TotalCount != 0 {
			t.Errorf("expected TotalCount 0, got %d", page.TotalCount)
		}
	})
}

func TestAcknowledgeAlert_Table(t *testing.T) {
	tests := []struct {
		name           string
		state          string
		alertID        int64
		acknowledgedBy string
		wantErr        error
		wantStatus     domain.AckStatus
		wantActor      string
	}{
		{
			name:           "positive initial acknowledgment",
			state:          "ack_ok",
			alertID:        101,
			acknowledgedBy: "operator1",
			wantErr:        nil,
			wantStatus:     domain.AckStatusAcknowledged,
			wantActor:      "operator1",
		},
		{
			name:           "idempotent re-acknowledgment on already acknowledged alert",
			state:          "ack_already_acked",
			alertID:        101,
			acknowledgedBy: "operator2",
			wantErr:        nil,
			wantStatus:     domain.AckStatusAcknowledged,
			wantActor:      "operator1",
		},
		{
			name:           "alert not found returns ErrAlertNotFound",
			state:          "ack_not_found",
			alertID:        999,
			acknowledgedBy: "operator1",
			wantErr:        storage.ErrAlertNotFound,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			db := initMockDB(tc.state)
			repo := storage.NewPostgresEventStorage(db)

			view, err := repo.AcknowledgeAlert(context.Background(), tc.alertID, tc.acknowledgedBy)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("expected error %v, got %v", tc.wantErr, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if view.AckStatus != tc.wantStatus {
				t.Errorf("expected status %s, got %s", tc.wantStatus, view.AckStatus)
			}
		})
	}
}

func TestListAlerts_PostgresIntegration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_POSTGRES_DSN"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	}
	if dsn == "" {
		t.Skip("TEST_POSTGRES_DSN / TEST_DATABASE_URL not set; skipping live PostgreSQL integration test")
	}

	db, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatalf("failed to open postgres connection: %v", err)
	}
	t.Cleanup(func() {
		_ = db.Close()
	})

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := db.PingContext(ctx); err != nil {
		t.Fatalf("failed to ping postgres: %v", err)
	}

	const (
		testGatewayID = "gw-pg-test-525"
		testEpoch     = "550e8400-e29b-41d4-a716-446655440525"
	)

	cleanup := func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cleanCancel()
		if _, delErr := db.ExecContext(cleanCtx, "DELETE FROM events WHERE gateway_id = $1", testGatewayID); delErr != nil {
			t.Errorf("failed to clean up test events for %s: %v", testGatewayID, delErr)
		}
	}
	if _, err := db.ExecContext(ctx, "DELETE FROM events WHERE gateway_id = $1", testGatewayID); err != nil {
		t.Fatalf("failed to clean pre-existing test events: %v", err)
	}
	t.Cleanup(cleanup)

	const insertSQL = `
		INSERT INTO events (
			event_id, gateway_id, gateway_epoch, event_seq, node_id, superframe_seq,
			seq_num, schedule_version, severity, observed_at, observed_time_source,
			radio_rx_monotonic_us, buffered, radio_ack_sent, event_ref, event_code, event_value,
			raw_payload_sha256, ingested_at, ack_status
		) VALUES (
			$1, $2, $3, $4, $5, $6,
			$7, $8, $9, $10, $11,
			$12, $13, $14, $15, $16, $17,
			$18, $19, $20
		);
	`

	base := time.Date(2026, 11, 8, 12, 0, 0, 0, time.UTC)
	type seedSpec struct {
		ts time.Time
	}
	specs := make([]seedSpec, 0, 120)
	// 35 rows in 24h..30d: [base-638h, base-26h]
	for i := 34; i >= 0; i-- {
		specs = append(specs, seedSpec{ts: base.Add(-time.Duration(26+i*18) * time.Hour)})
	}
	// 45 rows in 1h..24h: [base-20h20m, base-2h] -> 85 total within 24h
	for i := 44; i >= 0; i-- {
		specs = append(specs, seedSpec{ts: base.Add(-2*time.Hour - time.Duration(i)*25*time.Minute)})
	}
	// 40 rows in 1h: [base-40m, base-1m]
	for i := 39; i >= 0; i-- {
		specs = append(specs, seedSpec{ts: base.Add(-time.Duration(i+1) * time.Minute)})
	}

	for idx, sp := range specs {
		seq := idx + 1
		sha := make([]byte, 32)
		sha[0] = byte(seq)
		sha[31] = byte(seq >> 8)

		var obsAt any
		timeSource := "gateway_utc"
		ingestedAt := sp.ts.Add(time.Second)
		if idx%5 == 0 {
			obsAt = nil
			timeSource = "unknown"
			ingestedAt = sp.ts
		} else {
			obsAt = sp.ts
		}

		eventID := fmt.Sprintf("%s:%s:%d", testGatewayID, testEpoch, seq)
		if _, err := db.ExecContext(
			ctx,
			insertSQL,
			eventID,
			testGatewayID,
			testEpoch,
			seq,
			2,
			int64(seq),
			seq%256,
			int64(1),
			"P1_HIGH",
			obsAt,
			timeSource,
			int64(123456789+seq),
			false,
			true,
			int64(seq),
			1,
			100,
			sha,
			ingestedAt,
			"UNACKNOWLEDGED",
		); err != nil {
			t.Fatalf("failed to seed row %d: %v", seq, err)
		}
	}

	repo := storage.NewPostgresEventStorage(db)
	nodeID := uint8(2)

	// 1. All-time with Limit: 50 returns 50 items, non-nil NextCursor, TotalCount == 120.
	page1, err := repo.ListAlerts(ctx, domain.AlertFilter{
		GatewayID: testGatewayID,
		NodeID:    &nodeID,
		Limit:     50,
	})
	if err != nil {
		t.Fatalf("ListAlerts(all-time page 1) failed: %v", err)
	}
	if len(page1.Items) != 50 {
		t.Fatalf("expected 50 items on page 1, got %d", len(page1.Items))
	}
	if page1.NextCursor == nil {
		t.Fatalf("expected non-nil NextCursor on page 1")
	}
	if page1.TotalCount != 120 {
		t.Fatalf("expected TotalCount 120 on page 1, got %d", page1.TotalCount)
	}

	// 2. Page 2 with Cursor: *page1.NextCursor returns 50 items and cursor-independent TotalCount == 120.
	page2, err := repo.ListAlerts(ctx, domain.AlertFilter{
		GatewayID: testGatewayID,
		NodeID:    &nodeID,
		Limit:     50,
		Cursor:    *page1.NextCursor,
	})
	if err != nil {
		t.Fatalf("ListAlerts(all-time page 2) failed: %v", err)
	}
	if len(page2.Items) != 50 {
		t.Fatalf("expected 50 items on page 2, got %d", len(page2.Items))
	}
	if page2.NextCursor == nil {
		t.Fatalf("expected non-nil NextCursor on page 2")
	}
	if page2.TotalCount != 120 {
		t.Fatalf("expected cursor-independent TotalCount 120 on page 2, got %d", page2.TotalCount)
	}

	// 3. From = base - 24h returns 50 items and TotalCount == 85.
	from24h := base.Add(-24 * time.Hour)
	page24h, err := repo.ListAlerts(ctx, domain.AlertFilter{
		GatewayID: testGatewayID,
		NodeID:    &nodeID,
		Limit:     50,
		From:      &from24h,
	})
	if err != nil {
		t.Fatalf("ListAlerts(24h) failed: %v", err)
	}
	if len(page24h.Items) != 50 {
		t.Fatalf("expected 50 items for 24h window, got %d", len(page24h.Items))
	}
	if page24h.NextCursor == nil {
		t.Fatalf("expected non-nil NextCursor for 24h window")
	}
	if page24h.TotalCount != 85 {
		t.Fatalf("expected TotalCount 85 for 24h window, got %d", page24h.TotalCount)
	}

	// 4. From = base - 1h returns 40 items, NextCursor == nil, TotalCount == 40.
	from1h := base.Add(-1 * time.Hour)
	page1h, err := repo.ListAlerts(ctx, domain.AlertFilter{
		GatewayID: testGatewayID,
		NodeID:    &nodeID,
		Limit:     50,
		From:      &from1h,
	})
	if err != nil {
		t.Fatalf("ListAlerts(1h) failed: %v", err)
	}
	if len(page1h.Items) != 40 {
		t.Fatalf("expected 40 items for 1h window, got %d", len(page1h.Items))
	}
	if page1h.NextCursor != nil {
		t.Fatalf("expected nil NextCursor for 1h window, got %v", *page1h.NextCursor)
	}
	if page1h.TotalCount != 40 {
		t.Fatalf("expected TotalCount 40 for 1h window, got %d", page1h.TotalCount)
	}
	nullObserved := 0
	for _, item := range page1h.Items {
		if item.TriggeredAt == nil {
			nullObserved++
		}
	}
	if nullObserved == 0 {
		t.Fatalf("expected COALESCE(observed_at, ingested_at) to include rows with NULL observed_at")
	}

	// 5. Timezone offset +07:00 boundary matches identical UTC instant (COALESCE(observed_at, ingested_at) >= $N).
	tzPlus7 := time.FixedZone("UTC+7", 7*3600)
	exactBoundaryUTC := base.Add(-40 * time.Minute)
	exactBoundaryPlus7 := exactBoundaryUTC.In(tzPlus7)
	pageUTC, err := repo.ListAlerts(ctx, domain.AlertFilter{
		GatewayID: testGatewayID,
		NodeID:    &nodeID,
		Limit:     50,
		From:      &exactBoundaryUTC,
	})
	if err != nil {
		t.Fatalf("ListAlerts(exact UTC boundary) failed: %v", err)
	}
	pagePlus7, err := repo.ListAlerts(ctx, domain.AlertFilter{
		GatewayID: testGatewayID,
		NodeID:    &nodeID,
		Limit:     50,
		From:      &exactBoundaryPlus7,
	})
	if err != nil {
		t.Fatalf("ListAlerts(exact +07:00 boundary) failed: %v", err)
	}
	if pageUTC.TotalCount != 40 || pagePlus7.TotalCount != pageUTC.TotalCount || len(pagePlus7.Items) != len(pageUTC.Items) {
		t.Fatalf("expected +07:00 boundary (items=%d, total=%d) to match UTC boundary (items=%d, total=%d)",
			len(pagePlus7.Items), pagePlus7.TotalCount, len(pageUTC.Items), pageUTC.TotalCount)
	}

	// 6. Empty future window returns 0 items and TotalCount == 0.
	fromFuture := base.Add(1 * time.Hour)
	pageFuture, err := repo.ListAlerts(ctx, domain.AlertFilter{
		GatewayID: testGatewayID,
		NodeID:    &nodeID,
		Limit:     50,
		From:      &fromFuture,
	})
	if err != nil {
		t.Fatalf("ListAlerts(future window) failed: %v", err)
	}
	if len(pageFuture.Items) != 0 {
		t.Fatalf("expected 0 items in future window, got %d", len(pageFuture.Items))
	}
	if pageFuture.NextCursor != nil {
		t.Fatalf("expected nil NextCursor in future window, got %v", *pageFuture.NextCursor)
	}
	if pageFuture.TotalCount != 0 {
		t.Fatalf("expected TotalCount 0 in future window, got %d", pageFuture.TotalCount)
	}

	// 7. Concurrent writer inserting new rows while ListAlerts runs repeatedly asserts TotalCount >= len(Items).
	concurrentNodeID := uint8(3)
	writerDone := make(chan struct{})
	writerErrCh := make(chan error, 1)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer close(writerDone)
		for i := 0; i < 40; i++ {
			seq := 1000 + i
			sha := make([]byte, 32)
			sha[0] = byte(seq)
			sha[1] = byte(seq >> 8)
			ts := base.Add(time.Duration(i) * time.Second)
			eventID := fmt.Sprintf("%s:%s:conc:%d", testGatewayID, testEpoch, seq)
			if _, insErr := db.ExecContext(
				ctx,
				insertSQL,
				eventID,
				testGatewayID,
				testEpoch,
				seq,
				int(concurrentNodeID),
				int64(seq),
				seq%256,
				int64(1),
				"P1_HIGH",
				ts,
				"gateway_utc",
				int64(223456789+seq),
				false,
				true,
				int64(seq),
				1,
				200,
				sha,
				ts,
				"UNACKNOWLEDGED",
			); insErr != nil {
				writerErrCh <- insErr
				return
			}
		}
	}()

	reads := 0
	for done := false; !done; {
		page, readErr := repo.ListAlerts(ctx, domain.AlertFilter{
			GatewayID: testGatewayID,
			NodeID:    &concurrentNodeID,
			Limit:     100,
		})
		if readErr != nil {
			wg.Wait()
			t.Fatalf("concurrent ListAlerts() failed on read %d: %v", reads, readErr)
		}
		if page.TotalCount < int64(len(page.Items)) {
			wg.Wait()
			t.Fatalf("snapshot invariant violated on read %d: TotalCount (%d) < len(Items) (%d)",
				reads, page.TotalCount, len(page.Items))
		}
		reads++
		select {
		case <-writerDone:
			if reads >= 5 {
				done = true
			}
		default:
			if reads >= 200 {
				done = true
			}
		}
	}

	wg.Wait()
	select {
	case writeErr := <-writerErrCh:
		t.Fatalf("concurrent writer failed: %v", writeErr)
	default:
	}
}

func TestRecordHealthUpdate_EnsuresCanonicalGatewayCTE(t *testing.T) {
	scenario := &purgeScenario{}
	db := openPurgeScenarioDB(t, scenario)
	repo := storage.NewPostgresEventStorage(db)

	h := &domain.NodeHealth{
		GatewayID:         "gw-health-01",
		NodeID:            3,
		SessionSel:        1,
		FrameCounter:      10,
		MaintSeq:          2,
		StatusFlags:       0,
		PendingEventCount: 0,
		HealthStatus:      domain.HealthStatusOnline,
	}
	if err := repo.RecordHealthUpdate(context.Background(), h); err != nil {
		t.Fatalf("RecordHealthUpdate failed: %v", err)
	}
	if len(scenario.execs) != 1 {
		t.Fatalf("expected 1 atomic exec, got %d", len(scenario.execs))
	}
	lq := strings.ToLower(scenario.execs[0].query)
	if !strings.Contains(lq, "with ensure_gw as") || !strings.Contains(lq, "insert into gateways") || !strings.Contains(lq, "insert into node_health") {
		t.Fatalf("expected ensure_gw CTE before node_health upsert, got SQL: %s", scenario.execs[0].query)
	}
}
