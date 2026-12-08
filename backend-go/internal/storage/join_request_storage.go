package storage

import (
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
)

var (
	ErrRequestNotFound   = errors.New("join request not found")
	ErrNoAvailableNodeID = errors.New("no available node ID in range 1-254")
	ErrNodeIDConflict    = errors.New("requested node ID conflicts with an existing assignment")
)

// JoinRequestStorage manages device join requests and approval state.
type JoinRequestStorage interface {
	CreateOrUpdatePendingRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, error)
	ListPendingRequests(ctx context.Context) ([]*domain.DeviceJoinRequest, error)
	ApproveRequest(ctx context.Context, id int64, requestedNodeID *int) (*domain.DeviceJoinRequest, error)
	RejectRequest(ctx context.Context, id int64) error
	IsDeviceRegistered(ctx context.Context, mac string) (bool, error)
}

// NodeHandshakeStatusUpdater is an optional interface for atomic CAS transitions on node_health.health_status.
type NodeHandshakeStatusUpdater interface {
	TransitionNodeHealthStatus(ctx context.Context, gatewayID string, nodeID int, fromStatus, toStatus domain.HealthStatus, expectedUpdatedAt time.Time) (bool, error)
}

// NodeHealthStatusReader is an optional interface for querying persisted node_health.health_status.
type NodeHealthStatusReader interface {
	GetNodeHealthStatus(ctx context.Context, gatewayID string, nodeID int) (domain.HealthStatus, bool, error)
}

// NodeHandshakeRestarter is an optional interface for atomically restarting a failed handshake from HANDSHAKE_FAIL to WAITING.
type NodeHandshakeRestarter interface {
	RestartNodeHandshake(ctx context.Context, gatewayID string, nodeID int) (time.Time, bool, error)
}

// PostgresJoinRequestStorage implements JoinRequestStorage with PostgreSQL.
type PostgresJoinRequestStorage struct {
	db *sql.DB
}

// NewPostgresJoinRequestStorage constructs a new PostgresJoinRequestStorage.
func NewPostgresJoinRequestStorage(db *sql.DB) *PostgresJoinRequestStorage {
	return &PostgresJoinRequestStorage{db: db}
}

// CreateOrUpdateJoinRequest inserts a new request or updates an existing pending request for the MAC.
// Returns the saved request and a boolean isNew indicating if this is a newly created request.
// If the device already has an APPROVED request, it does not create a new record and returns isNew=false.
func (s *PostgresJoinRequestStorage) CreateOrUpdateJoinRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, bool, error) {
	if req == nil {
		return nil, false, errors.New("request cannot be nil")
	}
	cleanMAC := strings.ToLower(strings.TrimSpace(req.DeviceMAC))

	const checkQuery = `
		SELECT id, status, assigned_node_id, created_at, updated_at
		FROM device_join_requests
		WHERE device_mac = $1 AND status IN ('PENDING', 'APPROVED')
		ORDER BY id DESC
		LIMIT 1;
	`
	var existingID int64
	var status string
	var assignedNodeID *int
	var createdAt, updatedAt time.Time
	err := s.db.QueryRowContext(ctx, checkQuery, cleanMAC).Scan(&existingID, &status, &assignedNodeID, &createdAt, &updatedAt)
	if err == nil {
		if status == "APPROVED" {
			// Device is already approved: do not create a new record
			return &domain.DeviceJoinRequest{
				ID:             existingID,
				DeviceMAC:      cleanMAC,
				GatewayID:      req.GatewayID,
				RSSI:           req.RSSI,
				SNR:            req.SNR,
				RawFrameHex:    req.RawFrameHex,
				Status:         "APPROVED",
				AssignedNodeID: assignedNodeID,
				CreatedAt:      createdAt.UTC(),
				UpdatedAt:      updatedAt.UTC(),
			}, false, nil
		}

		const updateQuery = `
			UPDATE device_join_requests
			SET gateway_id = $1, rssi = $2, snr = $3, raw_frame_hex = $4, updated_at = CURRENT_TIMESTAMP
			WHERE id = $5
			RETURNING updated_at;
		`
		var newUpdatedAt time.Time
		if err := s.db.QueryRowContext(ctx, updateQuery, req.GatewayID, req.RSSI, req.SNR, req.RawFrameHex, existingID).Scan(&newUpdatedAt); err != nil {
			return nil, false, fmt.Errorf("failed to update pending join request: %w", err)
		}
		req.ID = existingID
		req.Status = "PENDING"
		req.CreatedAt = createdAt.UTC()
		req.UpdatedAt = newUpdatedAt.UTC()
		return req, false, nil
	}

	const insertQuery = `
		INSERT INTO device_join_requests (device_mac, gateway_id, rssi, snr, raw_frame_hex, status, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, 'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
		RETURNING id, created_at, updated_at;
	`
	var id int64
	var created, updated time.Time
	if err := s.db.QueryRowContext(ctx, insertQuery, cleanMAC, req.GatewayID, req.RSSI, req.SNR, req.RawFrameHex).Scan(&id, &created, &updated); err != nil {
		return nil, false, fmt.Errorf("failed to insert pending join request: %w", err)
	}

	req.ID = id
	req.DeviceMAC = cleanMAC
	req.Status = "PENDING"
	req.CreatedAt = created.UTC()
	req.UpdatedAt = updated.UTC()
	return req, true, nil
}

// CreateOrUpdatePendingRequest inserts a new request or updates an existing pending request for the MAC.
func (s *PostgresJoinRequestStorage) CreateOrUpdatePendingRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, error) {
	saved, _, err := s.CreateOrUpdateJoinRequest(ctx, req)
	return saved, err
}

// ListPendingRequests returns all pending join requests.
func (s *PostgresJoinRequestStorage) ListPendingRequests(ctx context.Context) ([]*domain.DeviceJoinRequest, error) {
	const query = `
		SELECT id, device_mac, gateway_id, rssi, snr, raw_frame_hex, status, assigned_node_id, created_at, updated_at
		FROM device_join_requests
		WHERE status = 'PENDING'
		ORDER BY created_at DESC;
	`
	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query pending join requests: %w", err)
	}
	defer rows.Close()

	var list []*domain.DeviceJoinRequest
	for rows.Next() {
		var r domain.DeviceJoinRequest
		var rawHex sql.NullString
		var assignedID sql.NullInt64
		var snr sql.NullFloat64

		if err := rows.Scan(
			&r.ID,
			&r.DeviceMAC,
			&r.GatewayID,
			&r.RSSI,
			&snr,
			&rawHex,
			&r.Status,
			&assignedID,
			&r.CreatedAt,
			&r.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("failed to scan join request row: %w", err)
		}

		if snr.Valid {
			r.SNR = snr.Float64
		}
		if rawHex.Valid {
			r.RawFrameHex = rawHex.String
		}
		if assignedID.Valid {
			val := int(assignedID.Int64)
			r.AssignedNodeID = &val
		}
		r.CreatedAt = r.CreatedAt.UTC()
		r.UpdatedAt = r.UpdatedAt.UTC()
		list = append(list, &r)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("error reading join requests: %w", err)
	}
	if list == nil {
		list = make([]*domain.DeviceJoinRequest, 0)
	}
	return list, nil
}

// ApproveRequest approves a join request, assigns an available node_id, and registers the node in node_health and devices.
// The returned DeviceJoinRequest.UpdatedAt carries the strictly monotonic node_health.updated_at ABA fence token.
func (s *PostgresJoinRequestStorage) ApproveRequest(ctx context.Context, id int64, requestedNodeID *int) (*domain.DeviceJoinRequest, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer func() {
		_ = tx.Rollback()
	}()

	const selReq = `
		SELECT id, device_mac, gateway_id, status, assigned_node_id
		FROM device_join_requests
		WHERE id = $1
		FOR UPDATE;
	`
	var r domain.DeviceJoinRequest
	var existingAssigned sql.NullInt64
	if err := tx.QueryRowContext(ctx, selReq, id).Scan(&r.ID, &r.DeviceMAC, &r.GatewayID, &r.Status, &existingAssigned); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrRequestNotFound
		}
		return nil, fmt.Errorf("query join request: %w", err)
	}

	// Serialize per-gateway slot occupancy checks and node_id assignment across concurrent approvals.
	const lockGateway = `SELECT pg_advisory_xact_lock(hashtext($1));`
	if _, err := tx.ExecContext(ctx, lockGateway, r.GatewayID); err != nil {
		return nil, fmt.Errorf("acquire gateway approval lock: %w", err)
	}

	hasExistingSlot := r.Status == "APPROVED" && existingAssigned.Valid && existingAssigned.Int64 >= 1 && existingAssigned.Int64 <= 254
	existingSlot := int(existingAssigned.Int64)

	// Determine node_id safely: reuse existing slot on re-approve, and reject conflicting/occupied requests.
	nodeID := 0
	if requestedNodeID != nil {
		if *requestedNodeID < 1 || *requestedNodeID > 254 {
			return nil, fmt.Errorf("%w: %d", domain.ErrInvalidHealthNodeID, *requestedNodeID)
		}
		if hasExistingSlot {
			if *requestedNodeID != existingSlot {
				return nil, fmt.Errorf("%w: request %d already assigned node_id %d", ErrNodeIDConflict, id, existingSlot)
			}
			nodeID = existingSlot
		} else {
			const checkSlotOccupied = `
				SELECT 1 FROM node_health WHERE gateway_id = $1 AND node_id = $2
				UNION ALL
				SELECT 1 FROM device_join_requests WHERE gateway_id = $1 AND assigned_node_id = $2 AND status = 'APPROVED' AND id <> $3
				LIMIT 1;
			`
			var occupied int
			err := tx.QueryRowContext(ctx, checkSlotOccupied, r.GatewayID, *requestedNodeID, id).Scan(&occupied)
			if err == nil {
				return nil, fmt.Errorf("%w: gateway %s node_id %d is already occupied", ErrNodeIDConflict, r.GatewayID, *requestedNodeID)
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return nil, fmt.Errorf("check requested node_id occupancy: %w", err)
			}
			nodeID = *requestedNodeID
		}
	} else if hasExistingSlot {
		nodeID = existingSlot
	} else {
		// Find smallest available node_id not yet occupied in node_health or APPROVED device_join_requests for this gateway.
		const findSlot = `
			SELECT s.id
			FROM generate_series(1, 254) AS s(id)
			WHERE s.id NOT IN (
				SELECT node_id FROM node_health WHERE gateway_id = $1
				UNION
				SELECT assigned_node_id FROM device_join_requests
				WHERE gateway_id = $1 AND status = 'APPROVED' AND assigned_node_id IS NOT NULL
			)
			ORDER BY s.id ASC
			LIMIT 1;
		`
		if err := tx.QueryRowContext(ctx, findSlot, r.GatewayID).Scan(&nodeID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrNoAvailableNodeID
			}
			return nil, fmt.Errorf("find available node_id: %w", err)
		}
	}

	// Update join request
	const updateReq = `
		UPDATE device_join_requests
		SET status = 'APPROVED', assigned_node_id = $1, updated_at = CURRENT_TIMESTAMP
		WHERE id = $2;
	`
	if _, err := tx.ExecContext(ctx, updateReq, nodeID, id); err != nil {
		return nil, fmt.Errorf("update request status: %w", err)
	}

	// Ensure canonical gateways parent row exists before writing node_health (fk_node_health_gateway).
	const ensureGateway = `
		INSERT INTO gateways (gateway_id, name, location)
		VALUES ($1, CONCAT('Trạm điều hành ', CAST($1 AS VARCHAR)), 'Khu vực chung')
		ON CONFLICT (gateway_id) DO NOTHING;
	`
	if _, err := tx.ExecContext(ctx, ensureGateway, r.GatewayID); err != nil {
		return nil, fmt.Errorf("ensure gateway registry row: %w", err)
	}

	// Write node_health in WAITING state and obtain the strictly monotonic updated_at ABA fence token.
	var healthUpdatedAt time.Time
	if hasExistingSlot {
		const upsertHealth = `
			INSERT INTO node_health (
				gateway_id, node_id, session_sel, frame_counter, maint_seq, status_flags,
				pending_event_count, health_status, updated_at
			) VALUES ($1, $2, 0, 0, 0, 0, 0, 'WAITING', clock_timestamp())
			ON CONFLICT (gateway_id, node_id) DO UPDATE SET
				health_status = 'WAITING',
				updated_at = GREATEST(clock_timestamp(), node_health.updated_at + INTERVAL '1 microsecond')
			RETURNING updated_at;
		`
		if err := tx.QueryRowContext(ctx, upsertHealth, r.GatewayID, nodeID).Scan(&healthUpdatedAt); err != nil {
			return nil, fmt.Errorf("upsert node_health: %w", err)
		}
	} else {
		const insertHealth = `
			INSERT INTO node_health (
				gateway_id, node_id, session_sel, frame_counter, maint_seq, status_flags,
				pending_event_count, health_status, updated_at
			) VALUES ($1, $2, 0, 0, 0, 0, 0, 'WAITING', clock_timestamp())
			ON CONFLICT (gateway_id, node_id) DO NOTHING
			RETURNING updated_at;
		`
		if err := tx.QueryRowContext(ctx, insertHealth, r.GatewayID, nodeID).Scan(&healthUpdatedAt); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, fmt.Errorf("%w: gateway %s node_id %d already exists in node_health", ErrNodeIDConflict, r.GatewayID, nodeID)
			}
			return nil, fmt.Errorf("insert node_health: %w", err)
		}
	}

	// Ensure device is active in devices table
	cleanMAC := strings.TrimSpace(r.DeviceMAC)
	macBytes, _ := hex.DecodeString(cleanMAC)
	if len(macBytes) == 6 {
		const upsertDev = `
			INSERT INTO devices (network_id, device_mac, status, updated_at)
			VALUES (1, $1, 'ACTIVE', CURRENT_TIMESTAMP)
			ON CONFLICT (network_id, device_mac) DO UPDATE SET
				status = 'ACTIVE',
				updated_at = CURRENT_TIMESTAMP;
		`
		_, _ = tx.ExecContext(ctx, upsertDev, macBytes)
	}

	// Purge orphan events for (gateway_id, node_id) so the newly assigned node starts with clean charts
	const deleteOrphanEvents = `DELETE FROM events WHERE gateway_id = $1 AND node_id = $2;`
	if _, err := tx.ExecContext(ctx, deleteOrphanEvents, r.GatewayID, nodeID); err != nil {
		return nil, fmt.Errorf("delete orphan events: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit approval: %w", err)
	}

	r.Status = "APPROVED"
	r.AssignedNodeID = &nodeID
	r.UpdatedAt = healthUpdatedAt.UTC()
	return &r, nil
}

// RejectRequestWithDetails marks a request as REJECTED and returns the updated request record.
func (s *PostgresJoinRequestStorage) RejectRequestWithDetails(ctx context.Context, id int64) (*domain.DeviceJoinRequest, error) {
	const query = `
		UPDATE device_join_requests
		SET status = 'REJECTED', updated_at = CURRENT_TIMESTAMP
		WHERE id = $1
		RETURNING id, device_mac, gateway_id, rssi, snr, raw_frame_hex, status, assigned_node_id, created_at, updated_at;
	`
	var r domain.DeviceJoinRequest
	var createdAt, updatedAt time.Time
	err := s.db.QueryRowContext(ctx, query, id).Scan(
		&r.ID,
		&r.DeviceMAC,
		&r.GatewayID,
		&r.RSSI,
		&r.SNR,
		&r.RawFrameHex,
		&r.Status,
		&r.AssignedNodeID,
		&createdAt,
		&updatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrRequestNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("reject request: %w", err)
	}
	r.CreatedAt = createdAt.UTC()
	r.UpdatedAt = updatedAt.UTC()
	return &r, nil
}

// RejectRequest marks a request as REJECTED.
func (s *PostgresJoinRequestStorage) RejectRequest(ctx context.Context, id int64) error {
	_, err := s.RejectRequestWithDetails(ctx, id)
	return err
}

// IsDeviceRegistered verifies if a device exists with ACTIVE status and has an active K_join generation.
func (s *PostgresJoinRequestStorage) IsDeviceRegistered(ctx context.Context, mac string) (bool, error) {
	cleanMAC := strings.ToLower(strings.TrimSpace(mac))
	macBytes, err := hex.DecodeString(cleanMAC)
	if err != nil || len(macBytes) != 6 {
		return false, fmt.Errorf("invalid MAC address: %s", mac)
	}

	const query = `
		SELECT 1
		FROM devices d
		JOIN device_generations g
		  ON d.network_id = g.network_id AND d.device_mac = g.device_mac
		WHERE d.device_mac = $1 AND d.status = 'ACTIVE' AND g.is_active = TRUE
		LIMIT 1;
	`
	var exists int
	err = s.db.QueryRowContext(ctx, query, macBytes).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("failed to query device registration: %w", err)
	}
	return true, nil
}

func isValidHealthStatus(status domain.HealthStatus) bool {
	switch status {
	case domain.HealthStatusOnline, domain.HealthStatusOffline, domain.HealthStatusUnknown,
		domain.HealthStatusWaiting, domain.HealthStatusHandshakeFail:
		return true
	default:
		return false
	}
}

// TransitionNodeHealthStatus atomically transitions node_health.health_status from fromStatus to toStatus via SQL CAS
// fenced by the exact expectedUpdatedAt timestamp of the handshake attempt to prevent ABA races.
func (s *PostgresJoinRequestStorage) TransitionNodeHealthStatus(ctx context.Context, gatewayID string, nodeID int, fromStatus, toStatus domain.HealthStatus, expectedUpdatedAt time.Time) (bool, error) {
	if !domain.GatewayIDPattern.MatchString(gatewayID) {
		return false, fmt.Errorf("%w: '%s'", domain.ErrInvalidGatewayID, gatewayID)
	}
	if nodeID < 1 || nodeID > 254 {
		return false, fmt.Errorf("%w: %d", domain.ErrInvalidHealthNodeID, nodeID)
	}
	if !isValidHealthStatus(fromStatus) {
		return false, fmt.Errorf("%w: '%s'", domain.ErrInvalidHealthStatus, fromStatus)
	}
	if !isValidHealthStatus(toStatus) {
		return false, fmt.Errorf("%w: '%s'", domain.ErrInvalidHealthStatus, toStatus)
	}
	if expectedUpdatedAt.IsZero() {
		return false, errors.New("expected updated_at fence timestamp is required")
	}

	const query = `
		UPDATE node_health
		SET health_status = $1,
		    updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 microsecond')
		WHERE gateway_id = $2
		  AND node_id = $3
		  AND health_status = $4
		  AND updated_at = $5;
	`
	res, err := s.db.ExecContext(ctx, query, string(toStatus), gatewayID, nodeID, string(fromStatus), expectedUpdatedAt.UTC())
	if err != nil {
		return false, fmt.Errorf("transition node health status: %w", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("transition node health status rows affected: %w", err)
	}
	return rows > 0, nil
}

// GetNodeHealthStatus queries the persisted node_health.health_status for (gatewayID, nodeID).
func (s *PostgresJoinRequestStorage) GetNodeHealthStatus(ctx context.Context, gatewayID string, nodeID int) (domain.HealthStatus, bool, error) {
	if !domain.GatewayIDPattern.MatchString(gatewayID) {
		return "", false, fmt.Errorf("%w: '%s'", domain.ErrInvalidGatewayID, gatewayID)
	}
	if nodeID < 1 || nodeID > 254 {
		return "", false, fmt.Errorf("%w: %d", domain.ErrInvalidHealthNodeID, nodeID)
	}

	const query = `
		SELECT health_status
		FROM node_health
		WHERE gateway_id = $1 AND node_id = $2;
	`
	var status string
	err := s.db.QueryRowContext(ctx, query, gatewayID, nodeID).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("query node health status: %w", err)
	}
	return domain.HealthStatus(status), true, nil
}

// RestartNodeHandshake atomically transitions node_health from HANDSHAKE_FAIL to WAITING via SQL CAS
// and returns the strictly monotonic updated_at UTC ABA fence token.
func (s *PostgresJoinRequestStorage) RestartNodeHandshake(ctx context.Context, gatewayID string, nodeID int) (time.Time, bool, error) {
	if !domain.GatewayIDPattern.MatchString(gatewayID) {
		return time.Time{}, false, fmt.Errorf("%w: '%s'", domain.ErrInvalidGatewayID, gatewayID)
	}
	if nodeID < 1 || nodeID > 254 {
		return time.Time{}, false, fmt.Errorf("%w: %d", domain.ErrInvalidHealthNodeID, nodeID)
	}

	const query = `
		UPDATE node_health
		SET health_status = 'WAITING',
		    updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 microsecond')
		WHERE gateway_id = $1
		  AND node_id = $2
		  AND health_status = 'HANDSHAKE_FAIL'
		RETURNING updated_at;
	`
	var updatedAt time.Time
	err := s.db.QueryRowContext(ctx, query, gatewayID, nodeID).Scan(&updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, fmt.Errorf("restart node handshake: %w", err)
	}
	return updatedAt.UTC(), true, nil
}
