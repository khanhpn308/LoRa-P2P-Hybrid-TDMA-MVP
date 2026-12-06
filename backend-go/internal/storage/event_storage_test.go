package storage_test

import (
	"context"
	"errors"
	"testing"
	"time"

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
