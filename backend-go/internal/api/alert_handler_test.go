package api_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/api"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

type mockAlertRepo struct {
	alerts       []domain.AlertView
	acknowledged map[int64]bool
}

func newMockAlertRepo() *mockAlertRepo {
	now := time.Date(2026, 11, 8, 1, 0, 0, 0, time.UTC).Format(time.RFC3339)
	return &mockAlertRepo{
		acknowledged: make(map[int64]bool),
		alerts: []domain.AlertView{
			{
				AlertID:    "102",
				NodeID:     2,
				GatewayID:  "gw01",
				EventRef:   2,
				EventCode:  1,
				EventValue: 1,
				Severity:   domain.SeverityP0Emergency,
				ReceivedAt: now,
				AckStatus:  domain.AckStatusUnacknowledged,
			},
			{
				AlertID:    "101",
				NodeID:     1,
				GatewayID:  "gw01",
				EventRef:   1,
				EventCode:  1,
				EventValue: 1,
				Severity:   domain.SeverityP1High,
				ReceivedAt: now,
				AckStatus:  domain.AckStatusUnacknowledged,
			},
		},
	}
}

func (m *mockAlertRepo) ListAlerts(ctx context.Context, filter domain.AlertFilter) (*domain.AlertPage, error) {
	var filtered []domain.AlertView
	for _, a := range m.alerts {
		if filter.Severity != "" && string(a.Severity) != filter.Severity {
			continue
		}
		if filter.NodeID != nil && a.NodeID != *filter.NodeID {
			continue
		}
		if filter.GatewayID != "" && a.GatewayID != filter.GatewayID {
			continue
		}
		if filter.AckStatus != "" && string(a.AckStatus) != filter.AckStatus {
			continue
		}
		if filter.From != nil || filter.To != nil {
			tsStr := a.ReceivedAt
			if a.TriggeredAt != nil && *a.TriggeredAt != "" {
				tsStr = *a.TriggeredAt
			}
			ts, err := time.Parse(time.RFC3339, tsStr)
			if err != nil {
				continue
			}
			if filter.From != nil && ts.Before(*filter.From) {
				continue
			}
			if filter.To != nil && ts.After(*filter.To) {
				continue
			}
		}
		filtered = append(filtered, a)
	}

	totalCount := int64(len(filtered))

	paged := filtered
	if filter.Cursor != "" {
		cursorID, err := strconv.ParseInt(filter.Cursor, 10, 64)
		if err != nil {
			return nil, domain.ErrInvalidAlertFilter
		}
		var afterCursor []domain.AlertView
		for _, a := range paged {
			id, err := strconv.ParseInt(a.AlertID, 10, 64)
			if err == nil && id < cursorID {
				afterCursor = append(afterCursor, a)
			}
		}
		paged = afterCursor
	}

	limit := filter.Limit
	if limit <= 0 {
		limit = 50
	}
	var nextCursor *string
	if len(paged) > limit {
		paged = paged[:limit]
		c := paged[len(paged)-1].AlertID
		nextCursor = &c
	}
	if paged == nil {
		paged = []domain.AlertView{}
	}
	return &domain.AlertPage{
		Items:      paged,
		NextCursor: nextCursor,
		TotalCount: totalCount,
	}, nil
}

func (m *mockAlertRepo) AcknowledgeAlert(ctx context.Context, alertID int64, acknowledgedBy string) (*domain.AlertView, error) {
	if alertID == 999 {
		return nil, storage.ErrAlertNotFound
	}
	for i := range m.alerts {
		a := &m.alerts[i]
		if a.AlertID == strconv.FormatInt(alertID, 10) {
			m.acknowledged[alertID] = true
			now := time.Now().UTC().Format(time.RFC3339)
			a.AckStatus = domain.AckStatusAcknowledged
			a.AckedAt = &now
			return a, nil
		}
	}
	return nil, storage.ErrAlertNotFound
}

func setupAlertRouter(repo api.AlertRepository, auth ...api.Authenticator) http.Handler {
	var a api.Authenticator
	if len(auth) > 0 {
		a = auth[0]
	} else {
		a = api.NewStaticAuthenticator(map[string]api.Role{
			"test-tok": api.RoleOperator,
		})
	}
	handler := api.NewAlertHandler(repo, a)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)
	return mux
}

func TestAlertHandler_ListAlerts_Table(t *testing.T) {
	repo := newMockAlertRepo()
	router := setupAlertRouter(repo)

	tests := []struct {
		name           string
		query          string
		wantCode       int
		wantItems      int
		wantTotalCount int64
		wantCursor     bool
	}{
		{
			name:           "positive default first page",
			query:          "",
			wantCode:       http.StatusOK,
			wantItems:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:           "positive with limit 10",
			query:          "?limit=10",
			wantCode:       http.StatusOK,
			wantItems:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:           "positive filtered by severity",
			query:          "?severity=P0_EMERGENCY",
			wantCode:       http.StatusOK,
			wantItems:      1,
			wantTotalCount: 1,
			wantCursor:     false,
		},
		{
			name:           "positive filtered by node_id",
			query:          "?node_id=2",
			wantCode:       http.StatusOK,
			wantItems:      1,
			wantTotalCount: 1,
			wantCursor:     false,
		},
		{
			name:           "positive filtered by gateway_id",
			query:          "?gateway_id=gw01",
			wantCode:       http.StatusOK,
			wantItems:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:           "positive filtered by ack_status",
			query:          "?ack_status=UNACKNOWLEDGED",
			wantCode:       http.StatusOK,
			wantItems:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:           "pagination with cursor and limit=1",
			query:          "?cursor=105&limit=1",
			wantCode:       http.StatusOK,
			wantItems:      1,
			wantTotalCount: 2,
			wantCursor:     true,
		},
		{
			name:           "positive valid from",
			query:          "?from=2026-11-08T00:00:00Z",
			wantCode:       http.StatusOK,
			wantItems:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:           "positive valid to",
			query:          "?to=2026-11-08T02:00:00Z",
			wantCode:       http.StatusOK,
			wantItems:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:           "positive from equal to",
			query:          "?from=2026-11-08T01:00:00Z&to=2026-11-08T01:00:00Z",
			wantCode:       http.StatusOK,
			wantItems:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:           "positive JS fractional-seconds RFC3339 from",
			query:          "?from=2026-11-08T01:00:00.123Z",
			wantCode:       http.StatusOK,
			wantItems:      0,
			wantTotalCount: 0,
			wantCursor:     false,
		},
		{
			name:           "positive timezone offset RFC3339 from",
			query:          "?from=2026-11-08T08:00:00%2B07:00",
			wantCode:       http.StatusOK,
			wantItems:      2,
			wantTotalCount: 2,
			wantCursor:     false,
		},
		{
			name:     "invalid from timestamp",
			query:    "?from=not-a-timestamp",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid to timestamp",
			query:    "?to=not-a-timestamp",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid date-only from",
			query:    "?from=2026-11-08",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid from after to",
			query:    "?from=2026-11-08T02:00:00Z&to=2026-11-08T01:00:00Z",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid negative limit",
			query:    "?limit=-5",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid zero limit",
			query:    "?limit=0",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid excessive limit",
			query:    "?limit=101",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid non-numeric limit",
			query:    "?limit=abc",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid negative cursor",
			query:    "?cursor=-10",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid non-numeric cursor",
			query:    "?cursor=invalid",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid severity enum",
			query:    "?severity=CRITICAL",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid node_id zero",
			query:    "?node_id=0",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid node_id 255",
			query:    "?node_id=255",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid gateway_id with special characters",
			query:    "?gateway_id=gw!@#$",
			wantCode: http.StatusUnprocessableEntity,
		},
		{
			name:     "invalid ack_status enum",
			query:    "?ack_status=UNKNOWN",
			wantCode: http.StatusUnprocessableEntity,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "/api/v1/alerts"+tc.query, nil)
			req.Header.Set("Authorization", "Bearer test-tok")
			rec := httptest.NewRecorder()

			router.ServeHTTP(rec, req)

			if rec.Code != tc.wantCode {
				t.Fatalf("expected status %d, got %d (body: %s)", tc.wantCode, rec.Code, rec.Body.String())
			}
			if tc.wantCode == http.StatusOK {
				var page domain.AlertPage
				if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
					t.Fatalf("failed to decode AlertPage: %v", err)
				}
				if len(page.Items) != tc.wantItems {
					t.Errorf("expected %d items, got %d", tc.wantItems, len(page.Items))
				}
				if page.TotalCount != tc.wantTotalCount {
					t.Errorf("expected TotalCount %d, got %d", tc.wantTotalCount, page.TotalCount)
				}
				if (page.NextCursor != nil) != tc.wantCursor {
					t.Errorf("expected NextCursor != nil to be %v, got %v", tc.wantCursor, page.NextCursor)
				}
			}
		})
	}
}

func TestAlertHandler_ListAlerts_Over50TotalCountByTimeRange(t *testing.T) {
	base := time.Date(2026, 11, 8, 12, 0, 0, 0, time.UTC)
	alerts := make([]domain.AlertView, 0, 120)

	// 40 alerts within 1h (IDs 1120..1081)
	for i := 0; i < 40; i++ {
		ts := base.Add(-time.Duration(i+1) * time.Minute).Format(time.RFC3339)
		var trig *string
		if i%5 != 0 {
			s := ts
			trig = &s
		}
		alerts = append(alerts, domain.AlertView{
			AlertID:     strconv.Itoa(1120 - i),
			NodeID:      1,
			GatewayID:   "gw01",
			EventRef:    uint32(1120 - i),
			EventCode:   1,
			EventValue:  1,
			Severity:    domain.SeverityP1High,
			TriggeredAt: trig,
			ReceivedAt:  ts,
			AckStatus:   domain.AckStatusUnacknowledged,
		})
	}
	// 45 alerts between 1h and 24h (IDs 1080..1036) -> 85 total within 24h
	for i := 0; i < 45; i++ {
		ts := base.Add(-2*time.Hour - time.Duration(i)*25*time.Minute).Format(time.RFC3339)
		s := ts
		alerts = append(alerts, domain.AlertView{
			AlertID:     strconv.Itoa(1080 - i),
			NodeID:      1,
			GatewayID:   "gw01",
			EventRef:    uint32(1080 - i),
			EventCode:   1,
			EventValue:  1,
			Severity:    domain.SeverityP1High,
			TriggeredAt: &s,
			ReceivedAt:  ts,
			AckStatus:   domain.AckStatusUnacknowledged,
		})
	}
	// 35 alerts between 24h and 30d (IDs 1035..1001) -> 120 total across 30d
	for i := 0; i < 35; i++ {
		ts := base.Add(-time.Duration(26+i*18) * time.Hour).Format(time.RFC3339)
		s := ts
		alerts = append(alerts, domain.AlertView{
			AlertID:     strconv.Itoa(1035 - i),
			NodeID:      1,
			GatewayID:   "gw01",
			EventRef:    uint32(1035 - i),
			EventCode:   1,
			EventValue:  1,
			Severity:    domain.SeverityP1High,
			TriggeredAt: &s,
			ReceivedAt:  ts,
			AckStatus:   domain.AckStatusUnacknowledged,
		})
	}

	repo := &mockAlertRepo{
		alerts:       alerts,
		acknowledged: make(map[int64]bool),
	}
	router := setupAlertRouter(repo)

	doGet := func(query string) (*httptest.ResponseRecorder, domain.AlertPage) {
		t.Helper()
		req := httptest.NewRequest("GET", "/api/v1/alerts"+query, nil)
		req.Header.Set("Authorization", "Bearer test-tok")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s: expected 200, got %d (%s)", query, rec.Code, rec.Body.String())
		}
		var page domain.AlertPage
		if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
			t.Fatalf("GET %s: failed to decode AlertPage: %v", query, err)
		}
		return rec, page
	}

	// 1. All time, limit 50 -> 50 items, total_count 120
	_, allPage := doGet("?node_id=1&gateway_id=gw01&limit=50")
	if len(allPage.Items) != 50 {
		t.Fatalf("all-time: expected 50 items, got %d", len(allPage.Items))
	}
	if allPage.NextCursor == nil {
		t.Fatalf("all-time: expected non-nil next_cursor")
	}
	if allPage.TotalCount != 120 {
		t.Fatalf("all-time: expected total_count 120, got %d", allPage.TotalCount)
	}

	// 2. Page 2 with cursor -> still total_count 120
	_, page2 := doGet("?node_id=1&gateway_id=gw01&limit=50&cursor=" + *allPage.NextCursor)
	if len(page2.Items) != 50 {
		t.Fatalf("page2: expected 50 items, got %d", len(page2.Items))
	}
	if page2.TotalCount != 120 {
		t.Fatalf("page2: expected cursor-independent total_count 120, got %d", page2.TotalCount)
	}

	// 3. Last 24h -> 50 items, total_count 85
	from24h := base.Add(-24 * time.Hour).Format(time.RFC3339)
	_, page24h := doGet("?node_id=1&gateway_id=gw01&limit=50&from=" + from24h)
	if len(page24h.Items) != 50 {
		t.Fatalf("24h: expected 50 items, got %d", len(page24h.Items))
	}
	if page24h.NextCursor == nil {
		t.Fatalf("24h: expected non-nil next_cursor")
	}
	if page24h.TotalCount != 85 {
		t.Fatalf("24h: expected total_count 85, got %d", page24h.TotalCount)
	}

	// 4. Last 1h -> 40 items, total_count 40, nil next_cursor
	from1h := base.Add(-1 * time.Hour).Format(time.RFC3339)
	_, page1h := doGet("?node_id=1&gateway_id=gw01&limit=50&from=" + from1h)
	if len(page1h.Items) != 40 {
		t.Fatalf("1h: expected 40 items, got %d", len(page1h.Items))
	}
	if page1h.NextCursor != nil {
		t.Fatalf("1h: expected nil next_cursor, got %v", *page1h.NextCursor)
	}
	if page1h.TotalCount != 40 {
		t.Fatalf("1h: expected total_count 40, got %d", page1h.TotalCount)
	}

	// 5. Empty window -> 0 items, total_count 0, JSON explicitly includes "total_count":0
	fromFuture := base.Add(1 * time.Hour).Format(time.RFC3339)
	recEmpty, pageEmpty := doGet("?node_id=1&gateway_id=gw01&limit=50&from=" + fromFuture)
	if len(pageEmpty.Items) != 0 {
		t.Fatalf("empty: expected 0 items, got %d", len(pageEmpty.Items))
	}
	if pageEmpty.TotalCount != 0 {
		t.Fatalf("empty: expected total_count 0, got %d", pageEmpty.TotalCount)
	}
	if !strings.Contains(recEmpty.Body.String(), `"total_count":0`) {
		t.Fatalf("empty: expected JSON body to explicitly serialize \"total_count\":0, got %s", recEmpty.Body.String())
	}
}

func TestAlertHandler_AcknowledgeAlert_Table(t *testing.T) {
	tests := []struct {
		name       string
		alertID    string
		body       string
		wantCode   int
		wantStatus domain.AckStatus
	}{
		{
			name:       "positive initial acknowledgment",
			alertID:    "101",
			body:       `{"acknowledged_by":"ops_lead"}`,
			wantCode:   http.StatusOK,
			wantStatus: domain.AckStatusAcknowledged,
		},
		{
			name:       "idempotent re-acknowledgment on already acknowledged alert",
			alertID:    "101",
			body:       "",
			wantCode:   http.StatusOK,
			wantStatus: domain.AckStatusAcknowledged,
		},
		{
			name:     "alert not found returns 404",
			alertID:  "999",
			body:     "",
			wantCode: http.StatusNotFound,
		},
		{
			name:     "malformed alert_id alphabetic",
			alertID:  "invalid_id",
			body:     "",
			wantCode: http.StatusBadRequest,
		},
		{
			name:     "malformed alert_id with leading zero",
			alertID:  "0123",
			body:     "",
			wantCode: http.StatusBadRequest,
		},
		{
			name:     "malformed alert_id negative",
			alertID:  "-1",
			body:     "",
			wantCode: http.StatusBadRequest,
		},
		{
			name:     "malformed JSON body returns 400",
			alertID:  "102",
			body:     `{"acknowledged_by": invalid_json}`,
			wantCode: http.StatusBadRequest,
		},
	}

	repo := newMockAlertRepo()
	router := setupAlertRouter(repo)

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var bodyReader = strings.NewReader(tc.body)
			req := httptest.NewRequest("POST", "/api/v1/alerts/"+tc.alertID+"/acknowledge", bodyReader)
			req.Header.Set("Authorization", "Bearer test-tok")
			if tc.body != "" {
				req.Header.Set("Content-Type", "application/json")
			}
			rec := httptest.NewRecorder()

			router.ServeHTTP(rec, req)

			if rec.Code != tc.wantCode {
				t.Fatalf("expected status %d, got %d (body: %s)", tc.wantCode, rec.Code, rec.Body.String())
			}
			if tc.wantCode == http.StatusOK {
				var view domain.AlertView
				if err := json.Unmarshal(rec.Body.Bytes(), &view); err != nil {
					t.Fatalf("failed to decode AlertView: %v", err)
				}
				if view.AckStatus != tc.wantStatus {
					t.Errorf("expected AckStatus %s, got %s", tc.wantStatus, view.AckStatus)
				}
				if view.AckedAt == nil {
					t.Errorf("expected AckedAt to be populated")
				}
			}
		})
	}
}

func TestAlertHandler_RBAC_Table(t *testing.T) {
	auth := api.NewStaticAuthenticator(map[string]api.Role{
		"viewer-tok":   api.RoleViewer,
		"operator-tok": api.RoleOperator,
		"admin-tok":    api.RoleAdmin,
	})

	repo := newMockAlertRepo()
	router := setupAlertRouter(repo, auth)

	tests := []struct {
		name       string
		method     string
		path       string
		authHeader string
		wantCode   int
	}{
		{
			name:       "GET /alerts missing token -> 401",
			method:     "GET",
			path:       "/api/v1/alerts",
			authHeader: "",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "GET /alerts invalid token -> 401",
			method:     "GET",
			path:       "/api/v1/alerts",
			authHeader: "Bearer bad-token",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "GET /alerts VIEWER token -> 200",
			method:     "GET",
			path:       "/api/v1/alerts",
			authHeader: "Bearer viewer-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "GET /alerts OPERATOR token -> 200",
			method:     "GET",
			path:       "/api/v1/alerts",
			authHeader: "Bearer operator-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "GET /alerts ADMIN token -> 200",
			method:     "GET",
			path:       "/api/v1/alerts",
			authHeader: "Bearer admin-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "POST /alerts/{id}/ack missing token -> 401",
			method:     "POST",
			path:       "/api/v1/alerts/101/acknowledge",
			authHeader: "",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST /alerts/{id}/ack invalid token -> 401",
			method:     "POST",
			path:       "/api/v1/alerts/101/acknowledge",
			authHeader: "Bearer bad-token",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST /alerts/{id}/ack VIEWER token -> 403 Forbidden",
			method:     "POST",
			path:       "/api/v1/alerts/101/acknowledge",
			authHeader: "Bearer viewer-tok",
			wantCode:   http.StatusForbidden,
		},
		{
			name:       "POST /alerts/{id}/ack OPERATOR token -> 200 OK",
			method:     "POST",
			path:       "/api/v1/alerts/101/acknowledge",
			authHeader: "Bearer operator-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "POST /alerts/{id}/ack ADMIN token -> 200 OK",
			method:     "POST",
			path:       "/api/v1/alerts/101/acknowledge",
			authHeader: "Bearer admin-tok",
			wantCode:   http.StatusOK,
		},
		{
			name:       "GET /alerts empty bearer token -> 401",
			method:     "GET",
			path:       "/api/v1/alerts",
			authHeader: "Bearer ",
			wantCode:   http.StatusUnauthorized,
		},
		{
			name:       "POST /alerts/{id}/ack empty bearer token -> 401",
			method:     "POST",
			path:       "/api/v1/alerts/101/acknowledge",
			authHeader: "Bearer ",
			wantCode:   http.StatusUnauthorized,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			if tc.authHeader != "" {
				req.Header.Set("Authorization", tc.authHeader)
			}
			rec := httptest.NewRecorder()

			router.ServeHTTP(rec, req)

			if rec.Code != tc.wantCode {
				t.Fatalf("expected status %d, got %d (body: %s)", tc.wantCode, rec.Code, rec.Body.String())
			}
		})
	}

	t.Run("unconfigured authenticator returns 500 INTERNAL_ERROR", func(t *testing.T) {
		unconfiguredHandler := api.NewAlertHandler(repo)
		unconfiguredMux := http.NewServeMux()
		unconfiguredHandler.RegisterRoutes(unconfiguredMux)

		reqGet := httptest.NewRequest("GET", "/api/v1/alerts", nil)
		recGet := httptest.NewRecorder()
		unconfiguredMux.ServeHTTP(recGet, reqGet)
		if recGet.Code != http.StatusInternalServerError {
			t.Errorf("expected 500 for unconfigured handler on GET, got %d", recGet.Code)
		}

		reqAck := httptest.NewRequest("POST", "/api/v1/alerts/101/acknowledge", nil)
		recAck := httptest.NewRecorder()
		unconfiguredMux.ServeHTTP(recAck, reqAck)
		if recAck.Code != http.StatusInternalServerError {
			t.Errorf("expected 500 for unconfigured handler on POST ack, got %d", recAck.Code)
		}
	})
}
