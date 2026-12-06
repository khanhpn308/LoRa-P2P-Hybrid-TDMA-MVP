package realtime

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestAlertTriggeredPayload_Validation(t *testing.T) {
	validTime := "2026-11-08T00:50:00Z"

	tests := []struct {
		name    string
		payload AlertTriggeredPayload
		wantErr bool
	}{
		{
			name: "valid alert payload",
			payload: AlertTriggeredPayload{
				GatewayID:   "gw-01",
				NodeID:      5,
				AlertID:     "1001",
				EventRef:    42,
				EventCode:   1,
				EventValue:  100,
				Severity:    "P0_EMERGENCY",
				TriggeredAt: &validTime,
			},
			wantErr: false,
		},
		{
			name: "invalid gateway id - special chars",
			payload: AlertTriggeredPayload{
				GatewayID: "gw@invalid!",
				NodeID:    5,
				AlertID:   "1001",
				Severity:  "P1_HIGH",
			},
			wantErr: true,
		},
		{
			name: "invalid node id - zero",
			payload: AlertTriggeredPayload{
				GatewayID: "gw-01",
				NodeID:    0,
				AlertID:   "1001",
				Severity:  "P2_MEDIUM",
			},
			wantErr: true,
		},
		{
			name: "invalid node id - out of bounds",
			payload: AlertTriggeredPayload{
				GatewayID: "gw-01",
				NodeID:    255,
				AlertID:   "1001",
				Severity:  "P2_MEDIUM",
			},
			wantErr: true,
		},
		{
			name: "invalid alert id - non numeric",
			payload: AlertTriggeredPayload{
				GatewayID: "gw-01",
				NodeID:    5,
				AlertID:   "abc",
				Severity:  "P3_NORMAL",
			},
			wantErr: true,
		},
		{
			name: "invalid severity enum",
			payload: AlertTriggeredPayload{
				GatewayID: "gw-01",
				NodeID:    5,
				AlertID:   "1001",
				Severity:  "CRITICAL",
			},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := tt.payload.Validate()
			if (err != nil) != tt.wantErr {
				t.Fatalf("Validate() error = %v, wantErr %v", err, tt.wantErr)
			}
		})
	}
}

func TestScheduleStateChangedPayload_Validation(t *testing.T) {
	tests := []struct {
		name    string
		payload ScheduleStateChangedPayload
		wantErr bool
	}{
		{
			name: "valid schedule state - ACTIVE",
			payload: ScheduleStateChangedPayload{
				GatewayID:  "gw-main",
				ScheduleID: "42",
				Version:    1,
				State:      "ACTIVE",
			},
			wantErr: false,
		},
		{
			name: "valid schedule state - STAGED",
			payload: ScheduleStateChangedPayload{
				GatewayID:  "gw-main",
				ScheduleID: "42",
				Version:    1,
				State:      "STAGED",
			},
			wantErr: false,
		},
		{
			name: "invalid state enum",
			payload: ScheduleStateChangedPayload{
				GatewayID:  "gw-main",
				ScheduleID: "42",
				Version:    1,
				State:      "RUNNING",
			},
			wantErr: true,
		},
		{
			name: "invalid schedule id format",
			payload: ScheduleStateChangedPayload{
				GatewayID:  "gw-main",
				ScheduleID: "sched-42",
				Version:    1,
				State:      "ACTIVE",
			},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := tt.payload.Validate()
			if (err != nil) != tt.wantErr {
				t.Fatalf("Validate() error = %v, wantErr %v", err, tt.wantErr)
			}
		})
	}
}

func TestGatewayStatusChangedPayload_Validation(t *testing.T) {
	nowStr := "2026-11-08T00:50:00Z"

	tests := []struct {
		name    string
		payload GatewayStatusChangedPayload
		wantErr bool
	}{
		{
			name: "valid gateway mode - ACTIVE",
			payload: GatewayStatusChangedPayload{
				GatewayID:  "gw-01",
				Mode:       "ACTIVE",
				LastSeenAt: &nowStr,
			},
			wantErr: false,
		},
		{
			name: "valid gateway mode - OFFLINE",
			payload: GatewayStatusChangedPayload{
				GatewayID:  "gw-01",
				Mode:       "OFFLINE",
				LastSeenAt: nil,
			},
			wantErr: false,
		},
		{
			name: "invalid mode enum",
			payload: GatewayStatusChangedPayload{
				GatewayID:  "gw-01",
				Mode:       "SLEEPING",
				LastSeenAt: nil,
			},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := tt.payload.Validate()
			if (err != nil) != tt.wantErr {
				t.Fatalf("Validate() error = %v, wantErr %v", err, tt.wantErr)
			}
		})
	}
}

func TestTelemetryUpdatePayload_Validation(t *testing.T) {
	tests := []struct {
		name    string
		payload TelemetryUpdatePayload
		wantErr bool
	}{
		{
			name: "valid telemetry payload",
			payload: TelemetryUpdatePayload{
				GatewayID: "gw-01",
				NodeID:    3,
				ReadingID: "12345",
				EventID:   "gw-01:12345678-1234-1234-1234-123456789abc:10",
				Data: TelemetryData{
					Ch1Raw:    100,
					Ch2Raw:    200,
					Ch3Raw:    300,
					BatteryMv: 3300,
				},
			},
			wantErr: false,
		},
		{
			name: "invalid reading id",
			payload: TelemetryUpdatePayload{
				GatewayID: "gw-01",
				NodeID:    3,
				ReadingID: "read-123",
				EventID:   "gw-01:12345678-1234-1234-1234-123456789abc:10",
			},
			wantErr: true,
		},
		{
			name: "invalid source event id format",
			payload: TelemetryUpdatePayload{
				GatewayID: "gw-01",
				NodeID:    3,
				ReadingID: "12345",
				EventID:   "invalid-event-id",
			},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := tt.payload.Validate()
			if (err != nil) != tt.wantErr {
				t.Fatalf("Validate() error = %v, wantErr %v", err, tt.wantErr)
			}
		})
	}
}

func TestEnvelopeConstruction_SchemaCompliance(t *testing.T) {
	payload := AlertTriggeredPayload{
		GatewayID:  "gw-alpha",
		NodeID:     2,
		AlertID:    "99",
		EventRef:   1,
		EventCode:  1,
		EventValue: 1,
		Severity:   "P0_EMERGENCY",
	}

	env, err := NewAlertTriggeredEvent(payload, nil)
	if err != nil {
		t.Fatalf("NewAlertTriggeredEvent failed: %v", err)
	}

	if env.SchemaVersion != "1.0-draft" {
		t.Errorf("expected schema_version 1.0-draft, got %s", env.SchemaVersion)
	}
	if env.Type != EventTypeAlertTriggered {
		t.Errorf("expected type ALERT_TRIGGERED, got %s", env.Type)
	}
	if !strings.HasSuffix(env.EmittedAt, "Z") {
		t.Errorf("expected emitted_at to end with 'Z', got %s", env.EmittedAt)
	}
	if len(env.EventID) != 36 {
		t.Errorf("expected 36-char UUID for event_id, got %s", env.EventID)
	}

	// Verify JSON marshaling produces valid JSON matching schema
	data, err := json.Marshal(env)
	if err != nil {
		t.Fatalf("json.Marshal failed: %v", err)
	}

	var parsed map[string]any
	if err := json.Unmarshal(data, &parsed); err != nil {
		t.Fatalf("json.Unmarshal failed: %v", err)
	}

	if parsed["schema_version"] != "1.0-draft" {
		t.Errorf("json missing schema_version")
	}
	if parsed["event_id"] != env.EventID {
		t.Errorf("json event_id mismatch")
	}
}

func TestFormatUTCZ(t *testing.T) {
	fixedTime := time.Date(2026, 11, 8, 3, 15, 30, 0, time.UTC)
	formatted := FormatUTCZ(fixedTime)
	expected := "2026-11-08T03:15:30Z"
	if formatted != expected {
		t.Errorf("expected %s, got %s", expected, formatted)
	}
}

func TestNodeStatusChangedPayload_Validation(t *testing.T) {
	validUTC := "2026-12-06T12:00:00Z"
	validUTCNano := "2026-12-06T12:00:00.123456Z"
	nonUTC := "2026-12-06T19:00:00+07:00"
	malformed := "not-a-timestampZ"
	emptyStr := ""

	tests := []struct {
		name      string
		payload   NodeStatusChangedPayload
		wantErrIs error
	}{
		{
			name: "valid ONLINE with UTC updated_at",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    1,
				Status:    "ONLINE",
				UpdatedAt: &validUTC,
			},
		},
		{
			name: "valid OFFLINE with nil updated_at",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    254,
				Status:    "OFFLINE",
				UpdatedAt: nil,
			},
		},
		{
			name: "valid UNSYNCED",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw_02",
				NodeID:    10,
				Status:    "UNSYNCED",
				UpdatedAt: &validUTCNano,
			},
		},
		{
			name: "valid UNKNOWN",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    10,
				Status:    "UNKNOWN",
				UpdatedAt: nil,
			},
		},
		{
			name: "valid WAITING",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    10,
				Status:    "WAITING",
				UpdatedAt: &validUTC,
			},
		},
		{
			name: "valid HANDSHAKE_FAIL",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    10,
				Status:    "HANDSHAKE_FAIL",
				UpdatedAt: &validUTC,
			},
		},
		{
			name: "invalid gateway_id empty",
			payload: NodeStatusChangedPayload{
				GatewayID: "",
				NodeID:    5,
				Status:    "ONLINE",
				UpdatedAt: &validUTC,
			},
			wantErrIs: ErrInvalidGatewayID,
		},
		{
			name: "invalid gateway_id illegal chars",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw/01",
				NodeID:    5,
				Status:    "ONLINE",
				UpdatedAt: &validUTC,
			},
			wantErrIs: ErrInvalidGatewayID,
		},
		{
			name: "invalid node_id zero",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    0,
				Status:    "ONLINE",
				UpdatedAt: &validUTC,
			},
			wantErrIs: ErrInvalidNodeID,
		},
		{
			name: "invalid node_id 255",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    255,
				Status:    "ONLINE",
				UpdatedAt: &validUTC,
			},
			wantErrIs: ErrInvalidNodeID,
		},
		{
			name: "invalid status enum",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    5,
				Status:    "JOINING",
				UpdatedAt: &validUTC,
			},
			wantErrIs: ErrInvalidNodeStatus,
		},
		{
			name: "invalid updated_at non-UTC offset",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    5,
				Status:    "ONLINE",
				UpdatedAt: &nonUTC,
			},
			wantErrIs: ErrInvalidUpdatedAt,
		},
		{
			name: "invalid updated_at malformed",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    5,
				Status:    "ONLINE",
				UpdatedAt: &malformed,
			},
			wantErrIs: ErrInvalidUpdatedAt,
		},
		{
			name: "invalid updated_at empty string",
			payload: NodeStatusChangedPayload{
				GatewayID: "gw-01",
				NodeID:    5,
				Status:    "ONLINE",
				UpdatedAt: &emptyStr,
			},
			wantErrIs: ErrInvalidUpdatedAt,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := tt.payload.Validate()
			if tt.wantErrIs == nil {
				if err != nil {
					t.Fatalf("Validate() unexpected error = %v", err)
				}
				return
			}
			if !errors.Is(err, tt.wantErrIs) {
				t.Fatalf("Validate() error = %v, want errors.Is(%v)", err, tt.wantErrIs)
			}
		})
	}
}

func TestNewNodeStatusChangedEvent_EnvelopeStructure(t *testing.T) {
	ts := "2026-12-06T12:30:00Z"
	env, err := NewNodeStatusChangedEvent(NodeStatusChangedPayload{
		GatewayID: "gw-01",
		NodeID:    7,
		Status:    "ONLINE",
		UpdatedAt: &ts,
	}, nil)
	if err != nil {
		t.Fatalf("NewNodeStatusChangedEvent failed: %v", err)
	}
	if env.SchemaVersion != SchemaVersionDraft {
		t.Errorf("expected schema_version %q, got %q", SchemaVersionDraft, env.SchemaVersion)
	}
	if env.Type != EventTypeNodeStatusChanged {
		t.Errorf("expected type %q, got %q", EventTypeNodeStatusChanged, env.Type)
	}
	if !strings.HasSuffix(env.EmittedAt, "Z") {
		t.Errorf("expected emitted_at ending with Z, got %q", env.EmittedAt)
	}

	var decodedPayload map[string]any
	if err := json.Unmarshal(env.Payload, &decodedPayload); err != nil {
		t.Fatalf("failed to unmarshal payload: %v", err)
	}
	if decodedPayload["gateway_id"] != "gw-01" {
		t.Errorf("expected gateway_id gw-01, got %v", decodedPayload["gateway_id"])
	}
	if decodedPayload["node_id"] != float64(7) {
		t.Errorf("expected node_id 7, got %v", decodedPayload["node_id"])
	}
	if decodedPayload["status"] != "ONLINE" {
		t.Errorf("expected status ONLINE, got %v", decodedPayload["status"])
	}
	if decodedPayload["updated_at"] != ts {
		t.Errorf("expected updated_at %q, got %v", ts, decodedPayload["updated_at"])
	}

	// Null updated_at must serialize explicitly as JSON null (required field)
	envNull, err := NewNodeStatusChangedEvent(NodeStatusChangedPayload{
		GatewayID: "gw-01",
		NodeID:    7,
		Status:    "WAITING",
		UpdatedAt: nil,
	}, nil)
	if err != nil {
		t.Fatalf("NewNodeStatusChangedEvent with nil updated_at failed: %v", err)
	}
	var decodedNull map[string]any
	if err := json.Unmarshal(envNull.Payload, &decodedNull); err != nil {
		t.Fatalf("failed to unmarshal null payload: %v", err)
	}
	val, exists := decodedNull["updated_at"]
	if !exists || val != nil {
		t.Errorf("expected explicit updated_at: null in JSON payload, got exists=%v val=%v", exists, val)
	}
}
