package storage

import (
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
)

var (
	// ErrGatewayStatusNotFound indicates no operational status record was found for the gateway.
	ErrGatewayStatusNotFound = errors.New("gateway status record not found")
)

// StatusStorage defines the repository operations for Gateway status snapshots and Node monitoring.
type StatusStorage interface {
	UpsertGatewayStatus(ctx context.Context, status *domain.GatewayStatusRecord) error
	GetGatewayStatus(ctx context.Context, gatewayID string) (*domain.GatewayStatusRecord, error)
	ListGateways(ctx context.Context) ([]*domain.GatewayItem, error)
	CreateGateway(ctx context.Context, gatewayID, name, location, ipAddress string) error
	ListNodes(ctx context.Context, filter domain.NodeFilter) (*domain.NodePage, error)
}

const maxResolveNodeGatewayPairs = 254

// NodeGatewayPair identifies an authoritative (gateway_id, node_id) pair in node_health.
type NodeGatewayPair struct {
	GatewayID string
	NodeID    int
}

// NodePurgeResult reports the resolved numeric node ID and affected gateway IDs from a node purge.
type NodePurgeResult struct {
	TargetNodeID int
	GatewayIDs   []string
}

// NodePurger defines atomic multi-table deletion of a node and its associated state.
type NodePurger interface {
	PurgeNode(ctx context.Context, nodeID string, gatewayIDHint string) (*NodePurgeResult, error)
}

// PostgresStatusStorage implements StatusStorage using PostgreSQL with parameterized queries.
type PostgresStatusStorage struct {
	db *sql.DB
}

// NewPostgresStatusStorage creates a new PostgresStatusStorage instance.
func NewPostgresStatusStorage(db *sql.DB) *PostgresStatusStorage {
	return &PostgresStatusStorage{db: db}
}

// DB returns the underlying database handle.
func (s *PostgresStatusStorage) DB() *sql.DB {
	return s.db
}

// UpsertGatewayStatus idempotently stores or updates a Gateway status snapshot keyed by gateway_id.
// Authority: DB-001, DB-002, DB-003.
func (s *PostgresStatusStorage) UpsertGatewayStatus(ctx context.Context, status *domain.GatewayStatusRecord) error {
	if status == nil {
		return errors.New("gateway status record cannot be nil")
	}
	if err := status.Validate(); err != nil {
		return fmt.Errorf("gateway status validation failed: %w", err)
	}

	const query = `
		WITH ensure_gw AS (
			INSERT INTO gateways (gateway_id, name, location)
			VALUES ($1, CONCAT('Trạm điều hành ', CAST($1 AS VARCHAR)), 'Khu vực chung')
			ON CONFLICT (gateway_id) DO NOTHING
		)
		INSERT INTO gateway_status (
			gateway_id, gateway_epoch, mode, active_schedule_version,
			channel_id, rf_duty_permille, node_count, free_heap_bytes,
			offline_queue_count, pending_event_count, dropped_event_count,
			updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CURRENT_TIMESTAMP
		)
		ON CONFLICT (gateway_id) DO UPDATE SET
			gateway_epoch = EXCLUDED.gateway_epoch,
			mode = EXCLUDED.mode,
			active_schedule_version = EXCLUDED.active_schedule_version,
			channel_id = EXCLUDED.channel_id,
			rf_duty_permille = EXCLUDED.rf_duty_permille,
			node_count = EXCLUDED.node_count,
			free_heap_bytes = EXCLUDED.free_heap_bytes,
			offline_queue_count = EXCLUDED.offline_queue_count,
			pending_event_count = EXCLUDED.pending_event_count,
			dropped_event_count = EXCLUDED.dropped_event_count,
			updated_at = CURRENT_TIMESTAMP;
	`

	_, err := s.db.ExecContext(ctx, query,
		status.GatewayID,
		status.GatewayEpoch,
		string(status.Mode),
		int64(status.ActiveScheduleVersion),
		status.ChannelID,
		status.RFDutyPermille,
		status.NodeCount,
		int64(status.FreeHeapBytes),
		int64(status.OfflineQueueCount),
		int(status.PendingEventCount),
		status.DroppedEventCount,
	)
	if err != nil {
		return fmt.Errorf("failed to upsert gateway status: %w", err)
	}
	return nil
}

// GetGatewayStatus fetches the last-known operational status of a Gateway.
func (s *PostgresStatusStorage) GetGatewayStatus(ctx context.Context, gatewayID string) (*domain.GatewayStatusRecord, error) {
	if !domain.GatewayIDPattern.MatchString(gatewayID) {
		return nil, fmt.Errorf("%w: '%s'", domain.ErrInvalidGatewayID, gatewayID)
	}

	const query = `
		SELECT
			gateway_id, gateway_epoch, mode, active_schedule_version,
			channel_id, rf_duty_permille, node_count, free_heap_bytes,
			offline_queue_count, pending_event_count, dropped_event_count,
			updated_at
		FROM gateway_status
		WHERE gateway_id = $1;
	`

	var rec domain.GatewayStatusRecord
	var modeStr string
	var schedVer, freeHeap, offQueue int64
	var pending int
	var droppedStr string

	err := s.db.QueryRowContext(ctx, query, gatewayID).Scan(
		&rec.GatewayID,
		&rec.GatewayEpoch,
		&modeStr,
		&schedVer,
		&rec.ChannelID,
		&rec.RFDutyPermille,
		&rec.NodeCount,
		&freeHeap,
		&offQueue,
		&pending,
		&droppedStr,
		&rec.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrGatewayStatusNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("failed to query gateway status: %w", err)
	}

	rec.Mode = domain.GatewayMode(modeStr)
	rec.ActiveScheduleVersion = uint32(schedVer)
	rec.FreeHeapBytes = uint64(freeHeap)
	rec.OfflineQueueCount = uint32(offQueue)
	rec.PendingEventCount = uint8(pending)

	dropped, _ := strconv.ParseUint(droppedStr, 10, 64)
	rec.DroppedEventCount = dropped

	return &rec, nil
}

// ListGateways retrieves all gateways known from the registry and/or live reporting.
func (s *PostgresStatusStorage) ListGateways(ctx context.Context) ([]*domain.GatewayItem, error) {
	const query = `
		WITH all_gw_ids AS (
			SELECT gateway_id FROM gateways
			UNION
			SELECT gateway_id FROM gateway_status
			UNION
			SELECT gateway_id FROM gateway_channel_allocations WHERE status = 'ALLOCATED'
		)
		SELECT
			id.gateway_id AS gw_id,
			COALESCE(g.name, CONCAT('Trạm điều hành ', id.gateway_id)) AS gw_name,
			COALESCE(g.location, 'Khu vực chung') AS gw_loc,
			COALESCE(g.ip_address, '') AS gw_ip,
			COALESCE(s.mode, 'OFFLINE') AS gw_mode,
			COALESCE(s.active_schedule_version, 0) AS sched_ver,
			COALESCE(s.channel_id, a.channel_id, 'CH00') AS ch_id,
			COALESCE(c.center_frequency_hz, 920250000) AS freq_hz,
			COALESCE(s.rf_duty_permille, 0) AS duty,
			COALESCE(s.node_count, 0) AS nodes
		FROM all_gw_ids id
		LEFT JOIN gateways g ON g.gateway_id = id.gateway_id
		LEFT JOIN gateway_status s ON s.gateway_id = id.gateway_id
		LEFT JOIN gateway_channel_allocations a ON a.gateway_id = id.gateway_id AND a.status = 'ALLOCATED'
		LEFT JOIN rf_channels c ON c.channel_id = COALESCE(s.channel_id, a.channel_id, 'CH00')
		ORDER BY gw_id ASC;
	`

	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query gateways: %w", err)
	}
	defer rows.Close()

	var items []*domain.GatewayItem
	for rows.Next() {
		var item domain.GatewayItem
		var schedVer int64
		var freqHz int64

		if err := rows.Scan(
			&item.GatewayID,
			&item.Name,
			&item.Location,
			&item.IPAddress,
			&item.Mode,
			&schedVer,
			&item.ChannelID,
			&freqHz,
			&item.RFDutyPermille,
			&item.NodeCount,
		); err != nil {
			return nil, fmt.Errorf("failed to scan gateway item: %w", err)
		}

		item.ActiveScheduleVersion = uint32(schedVer)
		item.FrequencyHz = uint64(freqHz)
		item.LastSeenAt = nil

		items = append(items, &item)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("error iterating gateways: %w", err)
	}

	return items, nil
}

// CreateGateway registers or updates a gateway in the metadata registry.
func (s *PostgresStatusStorage) CreateGateway(ctx context.Context, gatewayID, name, location, ipAddress string) error {
	if !domain.GatewayIDPattern.MatchString(gatewayID) {
		return fmt.Errorf("%w: '%s'", domain.ErrInvalidGatewayID, gatewayID)
	}
	if name == "" {
		name = fmt.Sprintf("Trạm điều hành %s", gatewayID)
	}
	if location == "" {
		location = "Khu vực chung"
	}

	const query = `
		INSERT INTO gateways (gateway_id, name, location, ip_address, updated_at)
		VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
		ON CONFLICT (gateway_id) DO UPDATE SET
			name = EXCLUDED.name,
			location = EXCLUDED.location,
			ip_address = EXCLUDED.ip_address,
			updated_at = CURRENT_TIMESTAMP;
	`

	_, err := s.db.ExecContext(ctx, query, gatewayID, name, location, ipAddress)
	if err != nil {
		return fmt.Errorf("failed to upsert gateway registry: %w", err)
	}
	return nil
}

// ListNodes queries confirmed node health records with cursor pagination and optional gateway and status filters.
func (s *PostgresStatusStorage) ListNodes(ctx context.Context, filter domain.NodeFilter) (*domain.NodePage, error) {
	if err := filter.Validate(); err != nil {
		return nil, err
	}

	limit := filter.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 100 {
		limit = 100
	}

	cursorNodeID := 0
	if filter.Cursor != "" {
		c, err := strconv.Atoi(filter.Cursor)
		if err != nil || c < 0 {
			return nil, fmt.Errorf("%w: '%s'", domain.ErrInvalidCursor, filter.Cursor)
		}
		cursorNodeID = c
	}

	const query = `
		SELECT
			nh.node_id,
			nh.gateway_id,
			nh.health_status,
			mac_ref.device_mac
		FROM node_health nh
		LEFT JOIN LATERAL (
			SELECT LOWER(djr.device_mac) AS device_mac
			FROM device_join_requests djr
			WHERE djr.gateway_id = nh.gateway_id
			  AND djr.assigned_node_id = nh.node_id
			  AND djr.status = 'APPROVED'
			ORDER BY djr.updated_at DESC, djr.id DESC
			LIMIT 1
		) mac_ref ON TRUE
		WHERE ($1 = '' OR nh.gateway_id = $1)
		  AND ($2 = '' OR nh.health_status = $2)
		  AND nh.node_id > $3
		ORDER BY nh.node_id ASC
		LIMIT $4;
	`

	rows, err := s.db.QueryContext(ctx, query, filter.GatewayID, filter.Status, cursorNodeID, limit+1)
	if err != nil {
		return nil, fmt.Errorf("failed to query nodes list: %w", err)
	}
	defer rows.Close()

	var items []domain.NodeSummary
	for rows.Next() {
		var nID int
		var gwID, status string
		var rawMAC sql.NullString

		if err := rows.Scan(&nID, &gwID, &status, &rawMAC); err != nil {
			return nil, fmt.Errorf("failed to scan node row: %w", err)
		}

		var devMAC *string
		if rawMAC.Valid && strings.TrimSpace(rawMAC.String) != "" {
			if normMAC, _, normErr := domain.NormalizeDeviceMACHex(rawMAC.String); normErr == nil {
				devMAC = &normMAC
			}
		}

		slotID := nID
		items = append(items, domain.NodeSummary{
			NodeID:         nID,
			GatewayID:      gwID,
			DeviceMAC:      devMAC,
			AssignedSlotID: &slotID,
			LastSeenAt:     nil,
			Status:         status,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("error reading node rows: %w", err)
	}

	var nextCursor *string
	if len(items) > limit {
		cursorStr := strconv.Itoa(items[limit-1].NodeID)
		nextCursor = &cursorStr
		items = items[:limit]
	}

	return &domain.NodePage{
		Items:      items,
		NextCursor: nextCursor,
	}, nil
}

// ResolveNodeGateways verifies requested (gateway_id, node_id) pairs against node_health
// using a single bounded parameterized SQL query and returns matching pairs sorted by
// (gateway_id ASC, node_id ASC).
func (s *PostgresStatusStorage) ResolveNodeGateways(ctx context.Context, targets []NodeGatewayPair) ([]NodeGatewayPair, error) {
	if s == nil || s.db == nil {
		return nil, errors.New("database handle is nil")
	}
	if len(targets) == 0 {
		return []NodeGatewayPair{}, nil
	}

	initCap := min(len(targets), maxResolveNodeGatewayPairs)
	deduped := make([]NodeGatewayPair, 0, initCap)
	seen := make(map[NodeGatewayPair]struct{}, initCap)
	for _, t := range targets {
		if !domain.GatewayIDPattern.MatchString(t.GatewayID) {
			return nil, fmt.Errorf("%w: %q", domain.ErrInvalidGatewayID, t.GatewayID)
		}
		if t.NodeID < 1 || t.NodeID > 254 {
			return nil, fmt.Errorf("invalid node_id %d: must be between 1 and 254", t.NodeID)
		}
		if _, exists := seen[t]; exists {
			continue
		}
		if len(deduped) >= maxResolveNodeGatewayPairs {
			return nil, fmt.Errorf("target node count exceeds maximum limit of %d", maxResolveNodeGatewayPairs)
		}
		seen[t] = struct{}{}
		deduped = append(deduped, t)
	}

	var queryBuilder strings.Builder
	queryBuilder.WriteString("SELECT gateway_id, node_id FROM node_health WHERE (gateway_id, node_id) IN (")
	args := make([]any, 0, len(deduped)*2)
	for i, pair := range deduped {
		if i > 0 {
			queryBuilder.WriteString(", ")
		}
		p1 := i*2 + 1
		p2 := p1 + 1
		queryBuilder.WriteString("($")
		queryBuilder.WriteString(strconv.Itoa(p1))
		queryBuilder.WriteString(", $")
		queryBuilder.WriteString(strconv.Itoa(p2))
		queryBuilder.WriteString(")")
		args = append(args, pair.GatewayID, pair.NodeID)
	}
	queryBuilder.WriteString(") ORDER BY gateway_id ASC, node_id ASC;")

	rows, err := s.db.QueryContext(ctx, queryBuilder.String(), args...)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve node gateways: %w", err)
	}
	// Idempotent close on early return; happy path checks rows.Close() explicitly below.
	defer func() { _ = rows.Close() }()

	resolved := make([]NodeGatewayPair, 0, len(deduped))
	for rows.Next() {
		var pair NodeGatewayPair
		if scanErr := rows.Scan(&pair.GatewayID, &pair.NodeID); scanErr != nil {
			return nil, fmt.Errorf("failed to scan resolved node gateway: %w", scanErr)
		}
		resolved = append(resolved, pair)
	}
	if rowsErr := rows.Err(); rowsErr != nil {
		return nil, fmt.Errorf("error iterating resolved node gateways: %w", rowsErr)
	}
	if closeErr := rows.Close(); closeErr != nil {
		return nil, fmt.Errorf("failed to close resolved node gateway rows: %w", closeErr)
	}

	sort.Slice(resolved, func(i, j int) bool {
		if resolved[i].GatewayID != resolved[j].GatewayID {
			return resolved[i].GatewayID < resolved[j].GatewayID
		}
		return resolved[i].NodeID < resolved[j].NodeID
	})

	return resolved, nil
}

// PurgeNode atomically deletes a node's runtime, event, quarantine, join request, and device identity records
// within a single PostgreSQL transaction. When gatewayIDHint is non-empty, deletion is scoped to that gateway
// and the shared devices identity row is only removed when no other gateway references the MAC.
func (s *PostgresStatusStorage) PurgeNode(ctx context.Context, nodeID string, gatewayIDHint string) (*NodePurgeResult, error) {
	if s == nil || s.db == nil {
		return nil, errors.New("database handle is nil")
	}

	trimmedNodeID := strings.TrimSpace(nodeID)
	gwIDHint := strings.TrimSpace(gatewayIDHint)

	targetNodeID, inputMAC, inputMACBytes := parseNodeTarget(trimmedNodeID)
	macSet := make(map[string][]byte)
	if inputMAC != "" {
		macSet[inputMAC] = inputMACBytes
	}

	gwSet := make(map[string]struct{})
	if gwIDHint != "" {
		gwSet[gwIDHint] = struct{}{}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to begin node purge transaction: %w", err)
	}
	// Rollback is a safe no-op after Commit; ignore error on exit.
	defer func() { _ = tx.Rollback() }()

	if targetNodeID == 0 && inputMAC != "" {
		resolvedID, err := resolveNodeFromMACTx(ctx, tx, inputMAC, gwIDHint, gwSet)
		if err != nil {
			return nil, err
		}
		targetNodeID = resolvedID
	}

	if targetNodeID > 0 && gwIDHint == "" {
		if err := discoverGatewaysForNodeTx(ctx, tx, targetNodeID, gwSet); err != nil {
			return nil, err
		}
	}

	if targetNodeID > 0 {
		if err := collectMACsForNodeTx(ctx, tx, targetNodeID, gwIDHint, macSet); err != nil {
			return nil, err
		}
	}

	gwIDs := sortedSetKeys(gwSet)
	if targetNodeID > 0 {
		if err := deleteNodeRecordsTx(ctx, tx, targetNodeID, gwIDs); err != nil {
			return nil, err
		}
	}

	macHexes := sortedMACKeys(macSet)
	for _, macHex := range macHexes {
		if gwIDHint != "" {
			if _, err := tx.ExecContext(ctx, `DELETE FROM device_join_requests WHERE LOWER(device_mac) = $1 AND gateway_id = $2`, macHex, gwIDHint); err != nil {
				return nil, fmt.Errorf("failed to delete device_join_requests by mac and gateway: %w", err)
			}
		} else {
			if _, err := tx.ExecContext(ctx, `DELETE FROM device_join_requests WHERE LOWER(device_mac) = $1`, macHex); err != nil {
				return nil, fmt.Errorf("failed to delete device_join_requests by mac: %w", err)
			}
		}
	}

	for _, macHex := range macHexes {
		macBytes := macSet[macHex]
		if gwIDHint != "" {
			var dummy int
			err := tx.QueryRowContext(
				ctx,
				`SELECT 1 FROM device_join_requests WHERE LOWER(device_mac) = $1 AND gateway_id <> $2 LIMIT 1`,
				macHex,
				gwIDHint,
			).Scan(&dummy)
			if err == nil {
				continue
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return nil, fmt.Errorf("failed to check remaining gateway references for device mac: %w", err)
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM devices WHERE device_mac = $1`, macBytes); err != nil {
			return nil, fmt.Errorf("failed to delete device identity: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("failed to commit node purge transaction: %w", err)
	}

	return &NodePurgeResult{
		TargetNodeID: targetNodeID,
		GatewayIDs:   gwIDs,
	}, nil
}

func parseNodeTarget(rawNodeID string) (int, string, []byte) {
	cleanedID := strings.TrimPrefix(strings.TrimSpace(rawNodeID), "N-")
	if numericID, err := strconv.Atoi(cleanedID); err == nil && numericID >= 1 && numericID <= 254 {
		return numericID, "", nil
	}
	if hexMAC, macBytes, ok := normalizeHexMAC(rawNodeID); ok {
		return 0, hexMAC, macBytes
	}
	return 0, "", nil
}

func normalizeHexMAC(raw string) (string, []byte, bool) {
	cleaned := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(raw), ":", ""))
	if len(cleaned) != 12 {
		return "", nil, false
	}
	decoded, err := hex.DecodeString(cleaned)
	if err != nil || len(decoded) != 6 {
		return "", nil, false
	}
	return cleaned, decoded, true
}

func resolveNodeFromMACTx(ctx context.Context, tx *sql.Tx, hexMAC, gwIDHint string, gwSet map[string]struct{}) (int, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if gwIDHint != "" {
		rows, err = tx.QueryContext(ctx, `SELECT gateway_id, assigned_node_id FROM device_join_requests WHERE LOWER(device_mac) = $1 AND gateway_id = $2`, hexMAC, gwIDHint)
	} else {
		rows, err = tx.QueryContext(ctx, `SELECT gateway_id, assigned_node_id FROM device_join_requests WHERE LOWER(device_mac) = $1`, hexMAC)
	}
	if err != nil {
		return 0, fmt.Errorf("failed to resolve node from device_join_requests: %w", err)
	}

	targetNodeID := 0
	for rows.Next() {
		var gid sql.NullString
		var nid sql.NullInt64
		if scanErr := rows.Scan(&gid, &nid); scanErr != nil {
			_ = rows.Close()
			return 0, fmt.Errorf("failed to scan join request resolution row: %w", scanErr)
		}
		if gwIDHint == "" && gid.Valid && gid.String != "" {
			gwSet[gid.String] = struct{}{}
		}
		if nid.Valid && nid.Int64 >= 1 && nid.Int64 <= 254 && targetNodeID == 0 {
			targetNodeID = int(nid.Int64)
		}
	}
	if rowsErr := rows.Err(); rowsErr != nil {
		_ = rows.Close()
		return 0, fmt.Errorf("error iterating join request resolution rows: %w", rowsErr)
	}
	if closeErr := rows.Close(); closeErr != nil {
		return 0, fmt.Errorf("failed to close join request resolution rows: %w", closeErr)
	}
	return targetNodeID, nil
}

func discoverGatewaysForNodeTx(ctx context.Context, tx *sql.Tx, targetNodeID int, gwSet map[string]struct{}) error {
	queries := []struct {
		sql  string
		name string
	}{
		{sql: `SELECT gateway_id FROM node_health WHERE node_id = $1`, name: "node_health"},
		{sql: `SELECT gateway_id FROM device_join_requests WHERE assigned_node_id = $1`, name: "device_join_requests"},
		{sql: `SELECT DISTINCT gateway_id FROM events WHERE node_id = $1`, name: "events"},
	}

	for _, q := range queries {
		gids, err := collectStringsTx(ctx, tx, q.sql, targetNodeID)
		if err != nil {
			return fmt.Errorf("failed to discover gateways from %s: %w", q.name, err)
		}
		for _, gid := range gids {
			if gid != "" {
				gwSet[gid] = struct{}{}
			}
		}
	}
	return nil
}

func collectMACsForNodeTx(ctx context.Context, tx *sql.Tx, targetNodeID int, gwIDHint string, macSet map[string][]byte) error {
	var (
		rawMACs []string
		err     error
	)
	if gwIDHint != "" {
		rawMACs, err = collectStringsTx(ctx, tx, `SELECT DISTINCT LOWER(device_mac) FROM device_join_requests WHERE assigned_node_id = $1 AND gateway_id = $2`, targetNodeID, gwIDHint)
	} else {
		rawMACs, err = collectStringsTx(ctx, tx, `SELECT DISTINCT LOWER(device_mac) FROM device_join_requests WHERE assigned_node_id = $1`, targetNodeID)
	}
	if err != nil {
		return fmt.Errorf("failed to collect device MACs for node: %w", err)
	}

	for _, rawMAC := range rawMACs {
		if hexMAC, macBytes, ok := normalizeHexMAC(rawMAC); ok {
			macSet[hexMAC] = macBytes
		}
	}
	return nil
}

func collectStringsTx(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]string, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}

	var values []string
	for rows.Next() {
		var val sql.NullString
		if scanErr := rows.Scan(&val); scanErr != nil {
			_ = rows.Close()
			return nil, scanErr
		}
		if val.Valid && val.String != "" {
			values = append(values, val.String)
		}
	}
	if rowsErr := rows.Err(); rowsErr != nil {
		_ = rows.Close()
		return nil, rowsErr
	}
	if closeErr := rows.Close(); closeErr != nil {
		return nil, closeErr
	}
	return values, nil
}

func deleteNodeRecordsTx(ctx context.Context, tx *sql.Tx, targetNodeID int, gwIDs []string) error {
	if len(gwIDs) > 0 {
		for _, gid := range gwIDs {
			if _, err := tx.ExecContext(ctx, `DELETE FROM event_quarantine WHERE (gateway_id, event_id) IN (SELECT gateway_id, event_id FROM events WHERE node_id = $1 AND gateway_id = $2)`, targetNodeID, gid); err != nil {
				return fmt.Errorf("failed to delete event_quarantine by node_id and gateway_id: %w", err)
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM events WHERE node_id = $1 AND gateway_id = $2`, targetNodeID, gid); err != nil {
				return fmt.Errorf("failed to delete events by node_id and gateway_id: %w", err)
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM node_spatial_placements WHERE node_id = $1 AND gateway_id = $2`, targetNodeID, gid); err != nil {
				return fmt.Errorf("failed to delete node_spatial_placements by node_id and gateway_id: %w", err)
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM node_health WHERE node_id = $1 AND gateway_id = $2`, targetNodeID, gid); err != nil {
				return fmt.Errorf("failed to delete node_health by node_id and gateway_id: %w", err)
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM device_join_requests WHERE assigned_node_id = $1 AND gateway_id = $2`, targetNodeID, gid); err != nil {
				return fmt.Errorf("failed to delete device_join_requests by assigned_node_id and gateway_id: %w", err)
			}
		}
		return nil
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM event_quarantine WHERE (gateway_id, event_id) IN (SELECT gateway_id, event_id FROM events WHERE node_id = $1)`, targetNodeID); err != nil {
		return fmt.Errorf("failed to delete event_quarantine by node_id: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM events WHERE node_id = $1`, targetNodeID); err != nil {
		return fmt.Errorf("failed to delete events by node_id: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM node_spatial_placements WHERE node_id = $1`, targetNodeID); err != nil {
		return fmt.Errorf("failed to delete node_spatial_placements by node_id: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM node_health WHERE node_id = $1`, targetNodeID); err != nil {
		return fmt.Errorf("failed to delete node_health by node_id: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM device_join_requests WHERE assigned_node_id = $1`, targetNodeID); err != nil {
		return fmt.Errorf("failed to delete device_join_requests by assigned_node_id: %w", err)
	}
	return nil
}

func sortedSetKeys(set map[string]struct{}) []string {
	keys := make([]string, 0, len(set))
	for k := range set {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func sortedMACKeys(set map[string][]byte) []string {
	keys := make([]string, 0, len(set))
	for k := range set {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
