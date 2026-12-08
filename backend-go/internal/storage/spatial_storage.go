package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
)

// CreateSpatialMapParams defines the validated inputs required to insert a new spatial_maps row.
type CreateSpatialMapParams struct {
	Name           string
	Description    string
	ImageRelPath   string
	ImageMIMEType  string
	ImageWidthPx   int
	ImageHeightPx  int
	ImageSizeBytes int64
	ImageSHA256    string
}

// UpdateSpatialMapParams defines partial metadata/status updates protected by optimistic revision CAS.
type UpdateSpatialMapParams struct {
	MapID                      int64
	ExpectedRevision           int64
	Name                       *string
	Description                *string
	Status                     *domain.SpatialMapStatus
	AcknowledgePlacementReview *bool
}

// ReplaceSpatialMapImageParams defines inputs for replacing a map's backing floorplan image.
type ReplaceSpatialMapImageParams struct {
	MapID            int64
	ExpectedRevision int64
	ConfirmReset     bool
	ImageRelPath     string
	ImageMIMEType    string
	ImageWidthPx     int
	ImageHeightPx    int
	ImageSizeBytes   int64
	ImageSHA256      string
}

// ReplaceSpatialMapImageResult returns the updated map and the old relative file path for post-commit cleanup.
type ReplaceSpatialMapImageResult struct {
	Map             domain.SpatialMap
	OldImageRelPath string
}

// DeleteSpatialMapResult reports deleted/unassigned counts and the old image path for post-commit cleanup.
type DeleteSpatialMapResult struct {
	MapID              string
	OldImageRelPath    string
	UnassignedGateways int
	UnassignedNodes    int
	DeletedZones       int
}

// SpatialMapImageInfo returns the authenticated image stream metadata for GET /api/v1/maps/{map_id}/image.
type SpatialMapImageInfo struct {
	MapID          int64
	ImageRelPath   string
	ImageMIMEType  string
	ImageSHA256    string
	ImageSizeBytes int64
}

// UpsertZoneParams defines validated inputs for creating or updating a planar zone.
type UpsertZoneParams struct {
	MapID            int64
	ZoneID           int64
	Name             string
	Description      string
	Kind             domain.SpatialZoneKind
	Color            string
	Vertices         []domain.NormalizedPoint
	ExpectedRevision int64
}

// SpatialZoneMutationResult returns the mutated zone and recomputed node placements for its map.
type SpatialZoneMutationResult struct {
	Zone           domain.SpatialZone     `json:"zone"`
	NodePlacements []domain.NodePlacement `json:"node_placements"`
}

// SpatialZoneDeleteResult returns the deleted zone ID and recomputed node placements for its map.
type SpatialZoneDeleteResult struct {
	ZoneID         string                 `json:"zone_id"`
	Status         string                 `json:"status"`
	NodePlacements []domain.NodePlacement `json:"node_placements"`
}

// SpatialPlacementsResult bundles gateway and node placements.
type SpatialPlacementsResult struct {
	GatewayPlacements []domain.GatewayPlacement `json:"gateway_placements"`
	NodePlacements    []domain.NodePlacement    `json:"node_placements"`
}

// UpsertGatewayPlacementParams defines inputs for binding, placing, or relocating a gateway on a map.
type UpsertGatewayPlacementParams struct {
	GatewayID            string
	MapID                int64
	XNorm                *float64
	YNorm                *float64
	ExpectedRevision     *int64
	ConfirmRelocateNodes bool
}

// DeleteGatewayPlacementResult reports how many bound child nodes were unassigned along with the gateway.
type DeleteGatewayPlacementResult struct {
	UnassignedNodes int
}

// UpsertNodePlacementParams defines inputs for placing or unplacing a node on its parent gateway's map.
type UpsertNodePlacementParams struct {
	GatewayID        string
	NodeID           int
	MapID            int64
	XNorm            *float64
	YNorm            *float64
	ExpectedRevision *int64
}

// PostgresSpatialStorage implements transactional 5-Tier Composite-FK spatial persistence on PostgreSQL 16.
type PostgresSpatialStorage struct {
	db *sql.DB
}

// NewPostgresSpatialStorage constructs a new PostgresSpatialStorage.
func NewPostgresSpatialStorage(db *sql.DB) *PostgresSpatialStorage {
	return &PostgresSpatialStorage{db: db}
}

// DB returns the underlying database handle.
func (s *PostgresSpatialStorage) DB() *sql.DB {
	return s.db
}

func (s *PostgresSpatialStorage) requireDB() error {
	if s == nil || s.db == nil {
		return errors.New("spatial storage database handle is nil")
	}
	return nil
}

// ListMaps lists spatial maps optionally filtered by status (ACTIVE | ARCHIVED) with live counts.
func (s *PostgresSpatialStorage) ListMaps(ctx context.Context, statusFilter *domain.SpatialMapStatus) ([]domain.SpatialMap, error) {
	if err := s.requireDB(); err != nil {
		return nil, err
	}
	statusStr := ""
	if statusFilter != nil {
		if err := domain.ValidateSpatialMapStatus(*statusFilter); err != nil {
			return nil, err
		}
		statusStr = string(*statusFilter)
	}

	const query = `
		SELECT
			m.id, m.name, m.description, m.status, m.image_rel_path, m.image_mime_type,
			m.image_width_px, m.image_height_px, m.image_size_bytes, m.image_sha256,
			m.calibration_status,
			m.cal_point_a_x_norm, m.cal_point_a_y_norm,
			m.cal_point_b_x_norm, m.cal_point_b_y_norm,
			m.cal_real_distance_m, m.cal_scale_m_per_px,
			m.placement_review_required, m.revision, m.created_at, m.updated_at, m.archived_at,
			(SELECT COUNT(*) FROM spatial_zones z WHERE z.map_id = m.id) AS zone_count,
			(SELECT COUNT(*) FROM gateway_spatial_placements g WHERE g.map_id = m.id) AS gateway_count,
			(SELECT COUNT(*) FROM node_spatial_placements n WHERE n.map_id = m.id AND n.x_norm IS NOT NULL) AS placed_node_count,
			(SELECT COUNT(*) FROM node_spatial_placements n WHERE n.map_id = m.id AND n.x_norm IS NULL) AS unplaced_node_count
		FROM spatial_maps m
		WHERE ($1 = '' OR m.status = $1)
		ORDER BY m.updated_at DESC, m.id ASC;
	`

	rows, err := s.db.QueryContext(ctx, query, statusStr)
	if err != nil {
		return nil, fmt.Errorf("list spatial maps: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]domain.SpatialMap, 0)
	for rows.Next() {
		m, scanErr := scanSpatialMapRow(rows, true)
		if scanErr != nil {
			return nil, fmt.Errorf("scan spatial map: %w", scanErr)
		}
		items = append(items, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate spatial maps: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close spatial maps rows: %w", err)
	}
	return items, nil
}

// CreateMap inserts a validated floorplan map row in ACTIVE/UNCONFIGURED state.
func (s *PostgresSpatialStorage) CreateMap(ctx context.Context, params CreateSpatialMapParams) (domain.SpatialMap, error) {
	if err := s.requireDB(); err != nil {
		return domain.SpatialMap{}, err
	}
	name, err := domain.ValidateSpatialName(params.Name)
	if err != nil {
		return domain.SpatialMap{}, err
	}
	desc, err := domain.ValidateSpatialDescription(params.Description)
	if err != nil {
		return domain.SpatialMap{}, err
	}

	const query = `
		INSERT INTO spatial_maps (
			name, description, status, image_rel_path, image_mime_type,
			image_width_px, image_height_px, image_size_bytes, image_sha256
		) VALUES (
			$1, $2, 'ACTIVE', $3, $4, $5, $6, $7, $8
		)
		RETURNING
			id, name, description, status, image_rel_path, image_mime_type,
			image_width_px, image_height_px, image_size_bytes, image_sha256,
			calibration_status,
			cal_point_a_x_norm, cal_point_a_y_norm,
			cal_point_b_x_norm, cal_point_b_y_norm,
			cal_real_distance_m, cal_scale_m_per_px,
			placement_review_required, revision, created_at, updated_at, archived_at;
	`

	row := s.db.QueryRowContext(
		ctx,
		query,
		name,
		desc,
		params.ImageRelPath,
		params.ImageMIMEType,
		params.ImageWidthPx,
		params.ImageHeightPx,
		params.ImageSizeBytes,
		params.ImageSHA256,
	)
	m, err := scanSpatialMapRow(row, false)
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("create spatial map: %w", err)
	}
	return m, nil
}

// GetMapImageInfo returns the backing file path, MIME type, and SHA-256 checksum for a map.
func (s *PostgresSpatialStorage) GetMapImageInfo(ctx context.Context, mapID int64) (SpatialMapImageInfo, error) {
	if err := s.requireDB(); err != nil {
		return SpatialMapImageInfo{}, err
	}
	const query = `
		SELECT id, image_rel_path, image_mime_type, image_sha256, image_size_bytes
		FROM spatial_maps
		WHERE id = $1;
	`
	var info SpatialMapImageInfo
	err := s.db.QueryRowContext(ctx, query, mapID).Scan(
		&info.MapID,
		&info.ImageRelPath,
		&info.ImageMIMEType,
		&info.ImageSHA256,
		&info.ImageSizeBytes,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return SpatialMapImageInfo{}, domain.NewSpatialError(domain.ErrMapNotFound, domain.ErrCodeMapNotFound, 404, domain.ErrMapNotFound.Error(), nil)
	}
	if err != nil {
		return SpatialMapImageInfo{}, fmt.Errorf("query map image info: %w", err)
	}
	info.ImageSHA256 = strings.TrimSpace(info.ImageSHA256)
	return info, nil
}

// GetMapWorkspace loads a complete map workspace after reconciling stale hardware MAC placements.
func (s *PostgresSpatialStorage) GetMapWorkspace(ctx context.Context, mapID int64) (domain.SpatialMapWorkspace, error) {
	if err := s.requireDB(); err != nil {
		return domain.SpatialMapWorkspace{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.SpatialMapWorkspace{}, fmt.Errorf("begin map workspace tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	m, err := loadSpatialMapWithCountsTx(ctx, tx, mapID)
	if err != nil {
		return domain.SpatialMapWorkspace{}, err
	}

	if err := reconcileNodePlacementsTx(ctx, tx, &mapID); err != nil {
		return domain.SpatialMapWorkspace{}, err
	}

	zones, err := listZonesTx(ctx, tx, mapID)
	if err != nil {
		return domain.SpatialMapWorkspace{}, err
	}
	gwPlacements, err := listGatewayPlacementsTx(ctx, tx, &mapID)
	if err != nil {
		return domain.SpatialMapWorkspace{}, err
	}
	nodePlacements, err := listNodePlacementsTx(ctx, tx, &mapID)
	if err != nil {
		return domain.SpatialMapWorkspace{}, err
	}

	// Refresh counts from live slices in case stale MAC reconciliation reset a placed node to UNPLACED.
	m.ZoneCount = len(zones)
	m.GatewayCount = len(gwPlacements)
	placed, unplaced := 0, 0
	for i := range nodePlacements {
		if nodePlacements[i].PlacementState == domain.PlacementStatePlaced {
			placed++
		} else {
			unplaced++
		}
	}
	m.PlacedNodeCount = placed
	m.UnplacedNodeCount = unplaced

	if err := tx.Commit(); err != nil {
		return domain.SpatialMapWorkspace{}, fmt.Errorf("commit map workspace tx: %w", err)
	}

	return domain.SpatialMapWorkspace{
		Map:               m,
		Zones:             zones,
		GatewayPlacements: gwPlacements,
		NodePlacements:    nodePlacements,
	}, nil
}

// UpdateMapMetadataAndStatus updates name, description, ACTIVE/ARCHIVED status, or placement_review_required
// with SELECT ... FOR UPDATE row locking and optimistic revision CAS.
func (s *PostgresSpatialStorage) UpdateMapMetadataAndStatus(ctx context.Context, params UpdateSpatialMapParams) (domain.SpatialMap, error) {
	if err := s.requireDB(); err != nil {
		return domain.SpatialMap{}, err
	}
	if params.ExpectedRevision < 1 {
		return domain.SpatialMap{}, domain.NewSpatialError(domain.ErrSpatialValidation, domain.ErrCodeValidationError, 422, "expected_revision must be >= 1", nil)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("begin update map tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	current, err := lockSpatialMapTx(ctx, tx, params.MapID)
	if err != nil {
		return domain.SpatialMap{}, err
	}
	if current.Revision != params.ExpectedRevision {
		return domain.SpatialMap{}, revisionConflictError(current.Revision, params.ExpectedRevision)
	}

	newName := current.Name
	if params.Name != nil {
		validated, valErr := domain.ValidateSpatialName(*params.Name)
		if valErr != nil {
			return domain.SpatialMap{}, valErr
		}
		newName = validated
	}
	newDesc := current.Description
	if params.Description != nil {
		validated, valErr := domain.ValidateSpatialDescription(*params.Description)
		if valErr != nil {
			return domain.SpatialMap{}, valErr
		}
		newDesc = validated
	}
	newStatus := current.Status
	archiveAction := "KEEP"
	if params.Status != nil {
		if valErr := domain.ValidateSpatialMapStatus(*params.Status); valErr != nil {
			return domain.SpatialMap{}, valErr
		}
		newStatus = *params.Status
		if current.Status != domain.SpatialMapStatusArchived && newStatus == domain.SpatialMapStatusArchived {
			archiveAction = "ARCHIVE"
		} else if current.Status == domain.SpatialMapStatusArchived && newStatus == domain.SpatialMapStatusActive {
			archiveAction = "UNARCHIVE"
		}
	}
	newReviewReq := current.PlacementReviewRequired
	if params.AcknowledgePlacementReview != nil && *params.AcknowledgePlacementReview {
		newReviewReq = false
	}

	const updateSQL = `
		UPDATE spatial_maps
		SET name = $1,
		    description = $2,
		    status = $3,
		    placement_review_required = $4,
		    archived_at = CASE
		        WHEN $5 = 'ARCHIVE' THEN CURRENT_TIMESTAMP
		        WHEN $5 = 'UNARCHIVE' THEN NULL
		        ELSE archived_at
		    END,
		    revision = revision + 1,
		    updated_at = CURRENT_TIMESTAMP
		WHERE id = $6
		RETURNING
			id, name, description, status, image_rel_path, image_mime_type,
			image_width_px, image_height_px, image_size_bytes, image_sha256,
			calibration_status,
			cal_point_a_x_norm, cal_point_a_y_norm,
			cal_point_b_x_norm, cal_point_b_y_norm,
			cal_real_distance_m, cal_scale_m_per_px,
			placement_review_required, revision, created_at, updated_at, archived_at;
	`
	updated, err := scanSpatialMapRow(
		tx.QueryRowContext(ctx, updateSQL, newName, newDesc, string(newStatus), newReviewReq, archiveAction, params.MapID),
		false,
	)
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("update spatial map: %w", err)
	}
	if err := populateMapCountsTx(ctx, tx, &updated); err != nil {
		return domain.SpatialMap{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.SpatialMap{}, fmt.Errorf("commit update spatial map: %w", err)
	}
	return updated, nil
}

// ReplaceMapImage atomically swaps a map's image metadata enforcing the 0.5% aspect-ratio threshold:
// <= 0.5% marks VALID calibration as STALE; > 0.5% returns 409 ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED
// unless confirm_reset=true, in which case calibration resets to UNCONFIGURED and placement_review_required=true.
func (s *PostgresSpatialStorage) ReplaceMapImage(ctx context.Context, params ReplaceSpatialMapImageParams) (ReplaceSpatialMapImageResult, error) {
	if err := s.requireDB(); err != nil {
		return ReplaceSpatialMapImageResult{}, err
	}
	if params.ExpectedRevision < 1 {
		return ReplaceSpatialMapImageResult{}, domain.NewSpatialError(domain.ErrSpatialValidation, domain.ErrCodeValidationError, 422, "expected_revision must be >= 1", nil)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ReplaceSpatialMapImageResult{}, fmt.Errorf("begin replace map image tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	current, err := lockSpatialMapTx(ctx, tx, params.MapID)
	if err != nil {
		return ReplaceSpatialMapImageResult{}, err
	}
	if current.Revision != params.ExpectedRevision {
		return ReplaceSpatialMapImageResult{}, revisionConflictError(current.Revision, params.ExpectedRevision)
	}

	arClass, err := domain.ValidateAspectRatioReplace(
		current.ImageWidthPx,
		current.ImageHeightPx,
		params.ImageWidthPx,
		params.ImageHeightPx,
	)
	if err != nil {
		return ReplaceSpatialMapImageResult{}, err
	}

	if arClass.RequiresConfirmReset && !params.ConfirmReset {
		return ReplaceSpatialMapImageResult{}, domain.NewSpatialError(
			domain.ErrAspectRatioMismatchConfirmRequired,
			domain.ErrCodeAspectRatioMismatchConfirmRequired,
			409,
			domain.ErrAspectRatioMismatchConfirmRequired.Error(),
			map[string]any{
				"old_width_px":           arClass.OldWidthPx,
				"old_height_px":          arClass.OldHeightPx,
				"new_width_px":           arClass.NewWidthPx,
				"new_height_px":          arClass.NewHeightPx,
				"aspect_ratio_delta_pct": math.Round(arClass.DeltaPct*1000) / 1000,
			},
		)
	}

	var updated domain.SpatialMap
	if arClass.RequiresConfirmReset {
		const resetSQL = `
			UPDATE spatial_maps
			SET image_rel_path = $1,
			    image_mime_type = $2,
			    image_width_px = $3,
			    image_height_px = $4,
			    image_size_bytes = $5,
			    image_sha256 = $6,
			    calibration_status = 'UNCONFIGURED',
			    cal_point_a_x_norm = NULL,
			    cal_point_a_y_norm = NULL,
			    cal_point_b_x_norm = NULL,
			    cal_point_b_y_norm = NULL,
			    cal_real_distance_m = NULL,
			    cal_scale_m_per_px = NULL,
			    placement_review_required = TRUE,
			    revision = revision + 1,
			    updated_at = CURRENT_TIMESTAMP
			WHERE id = $7
			RETURNING
				id, name, description, status, image_rel_path, image_mime_type,
				image_width_px, image_height_px, image_size_bytes, image_sha256,
				calibration_status,
				cal_point_a_x_norm, cal_point_a_y_norm,
				cal_point_b_x_norm, cal_point_b_y_norm,
				cal_real_distance_m, cal_scale_m_per_px,
				placement_review_required, revision, created_at, updated_at, archived_at;
		`
		updated, err = scanSpatialMapRow(
			tx.QueryRowContext(
				ctx,
				resetSQL,
				params.ImageRelPath,
				params.ImageMIMEType,
				params.ImageWidthPx,
				params.ImageHeightPx,
				params.ImageSizeBytes,
				params.ImageSHA256,
				params.MapID,
			),
			false,
		)
	} else {
		nextCalStatus := current.CalibrationStatus
		if nextCalStatus == domain.SpatialCalibrationStatusValid {
			nextCalStatus = domain.SpatialCalibrationStatusStale
		}
		const staleSQL = `
			UPDATE spatial_maps
			SET image_rel_path = $1,
			    image_mime_type = $2,
			    image_width_px = $3,
			    image_height_px = $4,
			    image_size_bytes = $5,
			    image_sha256 = $6,
			    calibration_status = $7,
			    revision = revision + 1,
			    updated_at = CURRENT_TIMESTAMP
			WHERE id = $8
			RETURNING
				id, name, description, status, image_rel_path, image_mime_type,
				image_width_px, image_height_px, image_size_bytes, image_sha256,
				calibration_status,
				cal_point_a_x_norm, cal_point_a_y_norm,
				cal_point_b_x_norm, cal_point_b_y_norm,
				cal_real_distance_m, cal_scale_m_per_px,
				placement_review_required, revision, created_at, updated_at, archived_at;
		`
		updated, err = scanSpatialMapRow(
			tx.QueryRowContext(
				ctx,
				staleSQL,
				params.ImageRelPath,
				params.ImageMIMEType,
				params.ImageWidthPx,
				params.ImageHeightPx,
				params.ImageSizeBytes,
				params.ImageSHA256,
				string(nextCalStatus),
				params.MapID,
			),
			false,
		)
	}
	if err != nil {
		return ReplaceSpatialMapImageResult{}, fmt.Errorf("replace spatial map image: %w", err)
	}
	if err := populateMapCountsTx(ctx, tx, &updated); err != nil {
		return ReplaceSpatialMapImageResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return ReplaceSpatialMapImageResult{}, fmt.Errorf("commit replace map image: %w", err)
	}

	return ReplaceSpatialMapImageResult{
		Map:             updated,
		OldImageRelPath: current.ImageRelPath,
	}, nil
}

// DeleteMap deletes a spatial map using child-first ordering to satisfy ON DELETE RESTRICT FKs.
// When zones or placements exist and forceUnassign is false, returns 409 MAP_IN_USE_CONFIRM_REQUIRED.
func (s *PostgresSpatialStorage) DeleteMap(ctx context.Context, mapID int64, forceUnassign bool, expectedRevision *int64) (DeleteSpatialMapResult, error) {
	if err := s.requireDB(); err != nil {
		return DeleteSpatialMapResult{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return DeleteSpatialMapResult{}, fmt.Errorf("begin delete map tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	current, err := lockSpatialMapTx(ctx, tx, mapID)
	if err != nil {
		return DeleteSpatialMapResult{}, err
	}
	if expectedRevision != nil && current.Revision != *expectedRevision {
		return DeleteSpatialMapResult{}, revisionConflictError(current.Revision, *expectedRevision)
	}

	if err := populateMapCountsTx(ctx, tx, &current); err != nil {
		return DeleteSpatialMapResult{}, err
	}
	totalNodes := current.PlacedNodeCount + current.UnplacedNodeCount
	if (current.ZoneCount+current.GatewayCount+totalNodes) > 0 && !forceUnassign {
		return DeleteSpatialMapResult{}, domain.NewSpatialError(
			domain.ErrMapInUseConfirmRequired,
			domain.ErrCodeMapInUseConfirmRequired,
			409,
			domain.ErrMapInUseConfirmRequired.Error(),
			map[string]any{
				"zone_count":    current.ZoneCount,
				"gateway_count": current.GatewayCount,
				"node_count":    totalNodes,
			},
		)
	}

	// Child-first deletion respects fk_node_spatial_gateway_map / fk_node_spatial_map / fk_gw_spatial_map ON DELETE RESTRICT.
	if _, err := tx.ExecContext(ctx, `DELETE FROM node_spatial_placements WHERE map_id = $1;`, mapID); err != nil {
		return DeleteSpatialMapResult{}, fmt.Errorf("delete map node placements: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM gateway_spatial_placements WHERE map_id = $1;`, mapID); err != nil {
		return DeleteSpatialMapResult{}, fmt.Errorf("delete map gateway placements: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM spatial_zones WHERE map_id = $1;`, mapID); err != nil {
		return DeleteSpatialMapResult{}, fmt.Errorf("delete map zones: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM spatial_maps WHERE id = $1;`, mapID); err != nil {
		return DeleteSpatialMapResult{}, fmt.Errorf("delete spatial map: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return DeleteSpatialMapResult{}, fmt.Errorf("commit delete map: %w", err)
	}

	return DeleteSpatialMapResult{
		MapID:              domain.FormatSpatialID(mapID),
		OldImageRelPath:    current.ImageRelPath,
		UnassignedGateways: current.GatewayCount,
		UnassignedNodes:    totalNodes,
		DeletedZones:       current.ZoneCount,
	}, nil
}

// UpsertCalibration validates and persists 2-point CAD calibration (calibration_status = VALID).
func (s *PostgresSpatialStorage) UpsertCalibration(
	ctx context.Context,
	mapID int64,
	pointA domain.NormalizedPoint,
	pointB domain.NormalizedPoint,
	realDistanceM float64,
	expectedRevision int64,
) (domain.SpatialMap, error) {
	if err := s.requireDB(); err != nil {
		return domain.SpatialMap{}, err
	}
	if expectedRevision < 1 {
		return domain.SpatialMap{}, domain.NewSpatialError(domain.ErrSpatialValidation, domain.ErrCodeValidationError, 422, "expected_revision must be >= 1", nil)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("begin upsert calibration tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	current, err := lockSpatialMapTx(ctx, tx, mapID)
	if err != nil {
		return domain.SpatialMap{}, err
	}
	if current.Revision != expectedRevision {
		return domain.SpatialMap{}, revisionConflictError(current.Revision, expectedRevision)
	}

	cal, err := domain.ComputeCalibrationScale(current.ImageWidthPx, current.ImageHeightPx, pointA, pointB, realDistanceM)
	if err != nil {
		return domain.SpatialMap{}, err
	}

	const updateSQL = `
		UPDATE spatial_maps
		SET calibration_status = 'VALID',
		    cal_point_a_x_norm = $1,
		    cal_point_a_y_norm = $2,
		    cal_point_b_x_norm = $3,
		    cal_point_b_y_norm = $4,
		    cal_real_distance_m = $5,
		    cal_scale_m_per_px = $6,
		    revision = revision + 1,
		    updated_at = CURRENT_TIMESTAMP
		WHERE id = $7
		RETURNING
			id, name, description, status, image_rel_path, image_mime_type,
			image_width_px, image_height_px, image_size_bytes, image_sha256,
			calibration_status,
			cal_point_a_x_norm, cal_point_a_y_norm,
			cal_point_b_x_norm, cal_point_b_y_norm,
			cal_real_distance_m, cal_scale_m_per_px,
			placement_review_required, revision, created_at, updated_at, archived_at;
	`
	updated, err := scanSpatialMapRow(
		tx.QueryRowContext(ctx, updateSQL, cal.PointA.XNorm, cal.PointA.YNorm, cal.PointB.XNorm, cal.PointB.YNorm, cal.RealDistanceM, cal.ScaleMPerPx, mapID),
		false,
	)
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("update map calibration: %w", err)
	}
	if err := populateMapCountsTx(ctx, tx, &updated); err != nil {
		return domain.SpatialMap{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.SpatialMap{}, fmt.Errorf("commit upsert calibration: %w", err)
	}
	return updated, nil
}

// ResetCalibration resets map calibration back to UNCONFIGURED.
func (s *PostgresSpatialStorage) ResetCalibration(ctx context.Context, mapID int64, expectedRevision *int64) (domain.SpatialMap, error) {
	if err := s.requireDB(); err != nil {
		return domain.SpatialMap{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("begin reset calibration tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	current, err := lockSpatialMapTx(ctx, tx, mapID)
	if err != nil {
		return domain.SpatialMap{}, err
	}
	if expectedRevision != nil && current.Revision != *expectedRevision {
		return domain.SpatialMap{}, revisionConflictError(current.Revision, *expectedRevision)
	}

	const updateSQL = `
		UPDATE spatial_maps
		SET calibration_status = 'UNCONFIGURED',
		    cal_point_a_x_norm = NULL,
		    cal_point_a_y_norm = NULL,
		    cal_point_b_x_norm = NULL,
		    cal_point_b_y_norm = NULL,
		    cal_real_distance_m = NULL,
		    cal_scale_m_per_px = NULL,
		    revision = revision + 1,
		    updated_at = CURRENT_TIMESTAMP
		WHERE id = $1
		RETURNING
			id, name, description, status, image_rel_path, image_mime_type,
			image_width_px, image_height_px, image_size_bytes, image_sha256,
			calibration_status,
			cal_point_a_x_norm, cal_point_a_y_norm,
			cal_point_b_x_norm, cal_point_b_y_norm,
			cal_real_distance_m, cal_scale_m_per_px,
			placement_review_required, revision, created_at, updated_at, archived_at;
	`
	updated, err := scanSpatialMapRow(tx.QueryRowContext(ctx, updateSQL, mapID), false)
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("reset map calibration: %w", err)
	}
	if err := populateMapCountsTx(ctx, tx, &updated); err != nil {
		return domain.SpatialMap{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.SpatialMap{}, fmt.Errorf("commit reset calibration: %w", err)
	}
	return updated, nil
}

// ListZones lists all planar zones for mapID ordered by id ASC.
func (s *PostgresSpatialStorage) ListZones(ctx context.Context, mapID int64) ([]domain.SpatialZone, error) {
	if err := s.requireDB(); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, fmt.Errorf("begin list zones tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM spatial_maps WHERE id = $1;`, mapID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, domain.NewSpatialError(domain.ErrMapNotFound, domain.ErrCodeMapNotFound, 404, domain.ErrMapNotFound.Error(), nil)
		}
		return nil, fmt.Errorf("check map existence: %w", err)
	}
	zones, err := listZonesTx(ctx, tx, mapID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit list zones tx: %w", err)
	}
	return zones, nil
}

// CreateZone validates non-overlapping planar geometry, inserts a zone, and atomically recomputes node zone_ids.
func (s *PostgresSpatialStorage) CreateZone(ctx context.Context, params UpsertZoneParams) (SpatialZoneMutationResult, error) {
	if err := s.requireDB(); err != nil {
		return SpatialZoneMutationResult{}, err
	}
	name, desc, verticesRaw, err := validateZoneMutationParams(params)
	if err != nil {
		return SpatialZoneMutationResult{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SpatialZoneMutationResult{}, fmt.Errorf("begin create zone tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	m, err := lockSpatialMapTx(ctx, tx, params.MapID)
	if err != nil {
		return SpatialZoneMutationResult{}, err
	}
	if m.Status == domain.SpatialMapStatusArchived {
		return SpatialZoneMutationResult{}, domain.NewSpatialError(domain.ErrMapArchived, domain.ErrCodeMapArchived, 409, domain.ErrMapArchived.Error(), nil)
	}

	existingZones, err := listZonesTx(ctx, tx, params.MapID)
	if err != nil {
		return SpatialZoneMutationResult{}, err
	}
	for _, z := range existingZones {
		if domain.PolygonsOverlapArea(params.Vertices, z.Vertices) {
			return SpatialZoneMutationResult{}, domain.NewSpatialError(
				domain.ErrZoneOverlap,
				domain.ErrCodeZoneOverlap,
				409,
				domain.ErrZoneOverlap.Error(),
				map[string]any{"conflicting_zone_id": z.ZoneID},
			)
		}
	}

	const insertSQL = `
		INSERT INTO spatial_zones (map_id, name, description, kind, color, vertices_json)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb)
		RETURNING id, map_id, name, description, kind, color, vertices_json, revision, created_at, updated_at;
	`
	created, err := scanSpatialZoneRow(tx.QueryRowContext(ctx, insertSQL, params.MapID, name, desc, string(params.Kind), params.Color, string(verticesRaw)))
	if err != nil {
		return SpatialZoneMutationResult{}, fmt.Errorf("insert spatial zone: %w", err)
	}

	allZones := append(existingZones, created)
	if err := recomputeNodeZonesTx(ctx, tx, params.MapID, allZones); err != nil {
		return SpatialZoneMutationResult{}, err
	}
	nodePlacements, err := listNodePlacementsTx(ctx, tx, &params.MapID)
	if err != nil {
		return SpatialZoneMutationResult{}, err
	}

	if err := tx.Commit(); err != nil {
		return SpatialZoneMutationResult{}, fmt.Errorf("commit create zone: %w", err)
	}
	return SpatialZoneMutationResult{
		Zone:           created,
		NodePlacements: nodePlacements,
	}, nil
}

// UpdateZone validates non-overlapping planar geometry and revision CAS, updates a zone, and recomputes node zone_ids.
func (s *PostgresSpatialStorage) UpdateZone(ctx context.Context, params UpsertZoneParams) (SpatialZoneMutationResult, error) {
	if err := s.requireDB(); err != nil {
		return SpatialZoneMutationResult{}, err
	}
	if params.ExpectedRevision < 1 {
		return SpatialZoneMutationResult{}, domain.NewSpatialError(domain.ErrSpatialValidation, domain.ErrCodeValidationError, 422, "expected_revision must be >= 1", nil)
	}
	name, desc, verticesRaw, err := validateZoneMutationParams(params)
	if err != nil {
		return SpatialZoneMutationResult{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SpatialZoneMutationResult{}, fmt.Errorf("begin update zone tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := lockSpatialMapTx(ctx, tx, params.MapID); err != nil {
		return SpatialZoneMutationResult{}, err
	}

	existingZones, err := listZonesTx(ctx, tx, params.MapID)
	if err != nil {
		return SpatialZoneMutationResult{}, err
	}
	targetIdx := -1
	for i := range existingZones {
		if existingZones[i].ID == params.ZoneID {
			targetIdx = i
			break
		}
	}
	if targetIdx < 0 {
		return SpatialZoneMutationResult{}, domain.NewSpatialError(domain.ErrZoneNotFound, domain.ErrCodeZoneNotFound, 404, domain.ErrZoneNotFound.Error(), nil)
	}
	if existingZones[targetIdx].Revision != params.ExpectedRevision {
		return SpatialZoneMutationResult{}, revisionConflictError(existingZones[targetIdx].Revision, params.ExpectedRevision)
	}
	for i := range existingZones {
		if existingZones[i].ID == params.ZoneID {
			continue
		}
		if domain.PolygonsOverlapArea(params.Vertices, existingZones[i].Vertices) {
			return SpatialZoneMutationResult{}, domain.NewSpatialError(
				domain.ErrZoneOverlap,
				domain.ErrCodeZoneOverlap,
				409,
				domain.ErrZoneOverlap.Error(),
				map[string]any{"conflicting_zone_id": existingZones[i].ZoneID},
			)
		}
	}

	const updateSQL = `
		UPDATE spatial_zones
		SET name = $1,
		    description = $2,
		    kind = $3,
		    color = $4,
		    vertices_json = $5::jsonb,
		    revision = revision + 1,
		    updated_at = CURRENT_TIMESTAMP
		WHERE id = $6 AND map_id = $7
		RETURNING id, map_id, name, description, kind, color, vertices_json, revision, created_at, updated_at;
	`
	updated, err := scanSpatialZoneRow(tx.QueryRowContext(ctx, updateSQL, name, desc, string(params.Kind), params.Color, string(verticesRaw), params.ZoneID, params.MapID))
	if err != nil {
		return SpatialZoneMutationResult{}, fmt.Errorf("update spatial zone: %w", err)
	}

	existingZones[targetIdx] = updated
	if err := recomputeNodeZonesTx(ctx, tx, params.MapID, existingZones); err != nil {
		return SpatialZoneMutationResult{}, err
	}
	nodePlacements, err := listNodePlacementsTx(ctx, tx, &params.MapID)
	if err != nil {
		return SpatialZoneMutationResult{}, err
	}

	if err := tx.Commit(); err != nil {
		return SpatialZoneMutationResult{}, fmt.Errorf("commit update zone: %w", err)
	}
	return SpatialZoneMutationResult{
		Zone:           updated,
		NodePlacements: nodePlacements,
	}, nil
}

// DeleteZone deletes a zone (triggering PG16 ON DELETE SET NULL (zone_id)) and recomputes remaining shared-boundary zones.
func (s *PostgresSpatialStorage) DeleteZone(ctx context.Context, mapID int64, zoneID int64, expectedRevision *int64) (SpatialZoneDeleteResult, error) {
	if err := s.requireDB(); err != nil {
		return SpatialZoneDeleteResult{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SpatialZoneDeleteResult{}, fmt.Errorf("begin delete zone tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := lockSpatialMapTx(ctx, tx, mapID); err != nil {
		return SpatialZoneDeleteResult{}, err
	}

	var currentRev int64
	err = tx.QueryRowContext(ctx, `SELECT revision FROM spatial_zones WHERE id = $1 AND map_id = $2;`, zoneID, mapID).Scan(&currentRev)
	if errors.Is(err, sql.ErrNoRows) {
		return SpatialZoneDeleteResult{}, domain.NewSpatialError(domain.ErrZoneNotFound, domain.ErrCodeZoneNotFound, 404, domain.ErrZoneNotFound.Error(), nil)
	}
	if err != nil {
		return SpatialZoneDeleteResult{}, fmt.Errorf("query zone for delete: %w", err)
	}
	if expectedRevision != nil && currentRev != *expectedRevision {
		return SpatialZoneDeleteResult{}, revisionConflictError(currentRev, *expectedRevision)
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM spatial_zones WHERE id = $1 AND map_id = $2;`, zoneID, mapID); err != nil {
		return SpatialZoneDeleteResult{}, fmt.Errorf("delete spatial zone: %w", err)
	}

	remainingZones, err := listZonesTx(ctx, tx, mapID)
	if err != nil {
		return SpatialZoneDeleteResult{}, err
	}
	if err := recomputeNodeZonesTx(ctx, tx, mapID, remainingZones); err != nil {
		return SpatialZoneDeleteResult{}, err
	}
	nodePlacements, err := listNodePlacementsTx(ctx, tx, &mapID)
	if err != nil {
		return SpatialZoneDeleteResult{}, err
	}

	if err := tx.Commit(); err != nil {
		return SpatialZoneDeleteResult{}, fmt.Errorf("commit delete zone: %w", err)
	}

	return SpatialZoneDeleteResult{
		ZoneID:         domain.FormatSpatialID(zoneID),
		Status:         "DELETED",
		NodePlacements: nodePlacements,
	}, nil
}

// ListPlacements returns gateway and node placements (optionally filtered by mapID)
// after reconciling any reused node_id whose hardware device_mac changed.
func (s *PostgresSpatialStorage) ListPlacements(ctx context.Context, mapID *int64) (SpatialPlacementsResult, error) {
	if err := s.requireDB(); err != nil {
		return SpatialPlacementsResult{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SpatialPlacementsResult{}, fmt.Errorf("begin list placements tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := reconcileNodePlacementsTx(ctx, tx, mapID); err != nil {
		return SpatialPlacementsResult{}, err
	}
	gwPlacements, err := listGatewayPlacementsTx(ctx, tx, mapID)
	if err != nil {
		return SpatialPlacementsResult{}, err
	}
	nodePlacements, err := listNodePlacementsTx(ctx, tx, mapID)
	if err != nil {
		return SpatialPlacementsResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return SpatialPlacementsResult{}, fmt.Errorf("commit list placements tx: %w", err)
	}
	return SpatialPlacementsResult{
		GatewayPlacements: gwPlacements,
		NodePlacements:    nodePlacements,
	}, nil
}

// UpsertGatewayPlacement binds, places, or relocates a gateway on a spatial map.
// Relocating a gateway with bound nodes across maps requires confirm_relocate_nodes=true
// (else 409 GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED); when confirmed, child nodes are reset
// to UNPLACED (zone_id = NULL) before the parent map_id UPDATE cascades via fk_node_spatial_gateway_map.
func (s *PostgresSpatialStorage) UpsertGatewayPlacement(ctx context.Context, params UpsertGatewayPlacementParams) (domain.GatewayPlacement, error) {
	if err := s.requireDB(); err != nil {
		return domain.GatewayPlacement{}, err
	}
	if err := domain.ValidatePlacementGatewayID(params.GatewayID); err != nil {
		return domain.GatewayPlacement{}, err
	}
	if _, err := domain.ValidateNormalizedCoordPair(params.XNorm, params.YNorm); err != nil {
		return domain.GatewayPlacement{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.GatewayPlacement{}, fmt.Errorf("begin upsert gateway placement tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	targetMap, err := lockSpatialMapTx(ctx, tx, params.MapID)
	if err != nil {
		return domain.GatewayPlacement{}, err
	}

	// Verify gateway exists in canonical or operational tables and ensure parent row in gateways.
	var gwExists int
	err = tx.QueryRowContext(ctx, `
		SELECT 1 FROM (
			SELECT gateway_id FROM gateways WHERE gateway_id = $1
			UNION
			SELECT gateway_id FROM gateway_status WHERE gateway_id = $1
			UNION
			SELECT gateway_id FROM gateway_channel_allocations WHERE gateway_id = $1
		) g LIMIT 1;
	`, params.GatewayID).Scan(&gwExists)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.GatewayPlacement{}, domain.NewSpatialError(domain.ErrGatewayNotFound, domain.ErrCodeGatewayNotFound, 404, domain.ErrGatewayNotFound.Error(), nil)
	}
	if err != nil {
		return domain.GatewayPlacement{}, fmt.Errorf("verify gateway existence: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO gateways (gateway_id, name, location)
		VALUES ($1, CONCAT('Trạm điều hành ', CAST($1 AS VARCHAR)), 'Khu vực chung')
		ON CONFLICT (gateway_id) DO NOTHING;
	`, params.GatewayID); err != nil {
		return domain.GatewayPlacement{}, fmt.Errorf("ensure gateway row: %w", err)
	}

	var existingMapID int64
	var existingRev int64
	err = tx.QueryRowContext(ctx, `
		SELECT map_id, revision
		FROM gateway_spatial_placements
		WHERE gateway_id = $1
		FOR UPDATE;
	`, params.GatewayID).Scan(&existingMapID, &existingRev)

	exists := true
	if errors.Is(err, sql.ErrNoRows) {
		exists = false
	} else if err != nil {
		return domain.GatewayPlacement{}, fmt.Errorf("lock gateway placement: %w", err)
	}

	if exists {
		if params.ExpectedRevision != nil && existingRev != *params.ExpectedRevision {
			return domain.GatewayPlacement{}, revisionConflictError(existingRev, *params.ExpectedRevision)
		}
		if existingMapID != params.MapID {
			if targetMap.Status == domain.SpatialMapStatusArchived {
				return domain.GatewayPlacement{}, domain.NewSpatialError(domain.ErrMapArchived, domain.ErrCodeMapArchived, 409, domain.ErrMapArchived.Error(), nil)
			}
			var boundNodes int
			if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM node_spatial_placements WHERE gateway_id = $1;`, params.GatewayID).Scan(&boundNodes); err != nil {
				return domain.GatewayPlacement{}, fmt.Errorf("count gateway bound nodes: %w", err)
			}
			if boundNodes > 0 && !params.ConfirmRelocateNodes {
				return domain.GatewayPlacement{}, domain.NewSpatialError(
					domain.ErrGatewayHasBoundNodesConfirmRequired,
					domain.ErrCodeGatewayHasBoundNodesConfirmRequired,
					409,
					domain.ErrGatewayHasBoundNodesConfirmRequired.Error(),
					map[string]any{
						"bound_node_count": boundNodes,
						"current_map_id":   domain.FormatSpatialID(existingMapID),
						"target_map_id":    domain.FormatSpatialID(params.MapID),
					},
				)
			}
			// Reset child nodes to UNPLACED (zone_id = NULL) BEFORE updating parent map_id so
			// fk_node_spatial_map_zone is satisfied when fk_node_spatial_gateway_map cascades map_id.
			if boundNodes > 0 {
				if _, err := tx.ExecContext(ctx, `
					UPDATE node_spatial_placements
					SET x_norm = NULL,
					    y_norm = NULL,
					    zone_id = NULL,
					    revision = revision + 1,
					    updated_at = CURRENT_TIMESTAMP
					WHERE gateway_id = $1;
				`, params.GatewayID); err != nil {
					return domain.GatewayPlacement{}, fmt.Errorf("reset bound nodes before gateway relocation: %w", err)
				}
			}
		}

		const updateSQL = `
			UPDATE gateway_spatial_placements
			SET map_id = $1,
			    x_norm = $2,
			    y_norm = $3,
			    revision = revision + 1,
			    updated_at = CURRENT_TIMESTAMP
			WHERE gateway_id = $4
			RETURNING gateway_id, map_id, x_norm, y_norm, revision, updated_at;
		`
		gp, err := scanGatewayPlacementRow(tx.QueryRowContext(ctx, updateSQL, params.MapID, nullableFloat64(params.XNorm), nullableFloat64(params.YNorm), params.GatewayID))
		if err != nil {
			return domain.GatewayPlacement{}, fmt.Errorf("update gateway placement: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return domain.GatewayPlacement{}, fmt.Errorf("commit update gateway placement: %w", err)
		}
		return gp, nil
	}

	if params.ExpectedRevision != nil {
		return domain.GatewayPlacement{}, revisionConflictError(0, *params.ExpectedRevision)
	}
	if targetMap.Status == domain.SpatialMapStatusArchived {
		return domain.GatewayPlacement{}, domain.NewSpatialError(domain.ErrMapArchived, domain.ErrCodeMapArchived, 409, domain.ErrMapArchived.Error(), nil)
	}

	const insertSQL = `
		INSERT INTO gateway_spatial_placements (gateway_id, map_id, x_norm, y_norm)
		VALUES ($1, $2, $3, $4)
		RETURNING gateway_id, map_id, x_norm, y_norm, revision, updated_at;
	`
	gp, err := scanGatewayPlacementRow(tx.QueryRowContext(ctx, insertSQL, params.GatewayID, params.MapID, nullableFloat64(params.XNorm), nullableFloat64(params.YNorm)))
	if err != nil {
		return domain.GatewayPlacement{}, fmt.Errorf("insert gateway placement: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return domain.GatewayPlacement{}, fmt.Errorf("commit insert gateway placement: %w", err)
	}
	return gp, nil
}

// DeleteGatewayPlacement unassigns a gateway from its map.
// Returns 409 GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED when child nodes are bound unless forceUnassignNodes=true.
func (s *PostgresSpatialStorage) DeleteGatewayPlacement(ctx context.Context, gatewayID string, forceUnassignNodes bool, expectedRevision *int64) (DeleteGatewayPlacementResult, error) {
	if err := s.requireDB(); err != nil {
		return DeleteGatewayPlacementResult{}, err
	}
	if err := domain.ValidatePlacementGatewayID(gatewayID); err != nil {
		return DeleteGatewayPlacementResult{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return DeleteGatewayPlacementResult{}, fmt.Errorf("begin delete gateway placement tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var mapID, rev int64
	err = tx.QueryRowContext(ctx, `
		SELECT map_id, revision
		FROM gateway_spatial_placements
		WHERE gateway_id = $1
		FOR UPDATE;
	`, gatewayID).Scan(&mapID, &rev)
	if errors.Is(err, sql.ErrNoRows) {
		return DeleteGatewayPlacementResult{}, domain.NewSpatialError(domain.ErrGatewayNotFound, domain.ErrCodeGatewayNotFound, 404, "gateway placement not found", nil)
	}
	if err != nil {
		return DeleteGatewayPlacementResult{}, fmt.Errorf("lock gateway placement for delete: %w", err)
	}
	if expectedRevision != nil && rev != *expectedRevision {
		return DeleteGatewayPlacementResult{}, revisionConflictError(rev, *expectedRevision)
	}

	var boundNodes int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM node_spatial_placements WHERE gateway_id = $1;`, gatewayID).Scan(&boundNodes); err != nil {
		return DeleteGatewayPlacementResult{}, fmt.Errorf("count gateway bound nodes: %w", err)
	}
	if boundNodes > 0 && !forceUnassignNodes {
		return DeleteGatewayPlacementResult{}, domain.NewSpatialError(
			domain.ErrGatewayHasBoundNodesConfirmRequired,
			domain.ErrCodeGatewayHasBoundNodesConfirmRequired,
			409,
			domain.ErrGatewayHasBoundNodesConfirmRequired.Error(),
			map[string]any{
				"bound_node_count": boundNodes,
				"map_id":           domain.FormatSpatialID(mapID),
			},
		)
	}

	if boundNodes > 0 {
		if _, err := tx.ExecContext(ctx, `DELETE FROM node_spatial_placements WHERE gateway_id = $1;`, gatewayID); err != nil {
			return DeleteGatewayPlacementResult{}, fmt.Errorf("delete child node placements before gateway delete: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM gateway_spatial_placements WHERE gateway_id = $1;`, gatewayID); err != nil {
		return DeleteGatewayPlacementResult{}, fmt.Errorf("delete gateway placement: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return DeleteGatewayPlacementResult{}, fmt.Errorf("commit delete gateway placement: %w", err)
	}
	return DeleteGatewayPlacementResult{UnassignedNodes: boundNodes}, nil
}

// UpsertNodePlacement assigns or moves a node on its parent gateway's map, enforcing:
// - 404 NODE_NOT_FOUND when (gateway_id, node_id) is absent from node_health
// - 409 NODE_DEVICE_IDENTITY_MISSING when no devices(network_id, device_mac) hardware identity exists
// - 409 GATEWAY_NOT_ASSIGNED_TO_MAP when parent gateway is unassigned
// - 409 NODE_MAP_MISMATCH_WITH_GATEWAY when map_id != parent gateway's map_id
// - 409 REVISION_CONFLICT on stale expected_revision
// - Deterministic boundary-inclusive Point-in-Polygon zone_id assignment
func (s *PostgresSpatialStorage) UpsertNodePlacement(ctx context.Context, params UpsertNodePlacementParams) (domain.NodePlacement, error) {
	if err := s.requireDB(); err != nil {
		return domain.NodePlacement{}, err
	}
	if err := domain.ValidatePlacementGatewayID(params.GatewayID); err != nil {
		return domain.NodePlacement{}, err
	}
	if err := domain.ValidatePlacementNodeID(params.NodeID); err != nil {
		return domain.NodePlacement{}, err
	}
	state, err := domain.ValidateNormalizedCoordPair(params.XNorm, params.YNorm)
	if err != nil {
		return domain.NodePlacement{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.NodePlacement{}, fmt.Errorf("begin upsert node placement tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	targetMap, err := lockSpatialMapTx(ctx, tx, params.MapID)
	if err != nil {
		return domain.NodePlacement{}, err
	}

	// 1. Verify node exists in node_health (fk_node_spatial_node_health).
	var nodeExists int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM node_health WHERE gateway_id = $1 AND node_id = $2;`, params.GatewayID, params.NodeID).Scan(&nodeExists)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.NodePlacement{}, domain.NewSpatialError(domain.ErrNodeNotFound, domain.ErrCodeNodeNotFound, 404, domain.ErrNodeNotFound.Error(), nil)
	}
	if err != nil {
		return domain.NodePlacement{}, fmt.Errorf("verify node_health row: %w", err)
	}

	// 2. Pre-check hardware MAC identity in devices (fk_node_spatial_device -> 409 NODE_DEVICE_IDENTITY_MISSING).
	var networkID int64
	var macBytes []byte
	var rawMAC string
	err = tx.QueryRowContext(ctx, `
		SELECT d.network_id, d.device_mac, LOWER(djr.device_mac)
		FROM device_join_requests djr
		JOIN devices d
		  ON d.device_mac = decode(LOWER(djr.device_mac), 'hex')
		WHERE djr.gateway_id = $1
		  AND djr.assigned_node_id = $2
		  AND djr.status = 'APPROVED'
		ORDER BY djr.updated_at DESC, djr.id DESC
		LIMIT 1;
	`, params.GatewayID, params.NodeID).Scan(&networkID, &macBytes, &rawMAC)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.NodePlacement{}, domain.NewSpatialError(
			domain.ErrNodeDeviceIdentityMissing,
			domain.ErrCodeNodeDeviceIdentityMissing,
			409,
			domain.ErrNodeDeviceIdentityMissing.Error(),
			map[string]any{"gateway_id": params.GatewayID, "node_id": params.NodeID},
		)
	}
	if err != nil {
		return domain.NodePlacement{}, fmt.Errorf("resolve node device identity: %w", err)
	}
	normMAC, macArr, err := domain.NormalizeDeviceMACHex(rawMAC)
	if err != nil || len(macBytes) != 6 {
		return domain.NodePlacement{}, domain.NewSpatialError(
			domain.ErrNodeDeviceIdentityMissing,
			domain.ErrCodeNodeDeviceIdentityMissing,
			409,
			domain.ErrNodeDeviceIdentityMissing.Error(),
			nil,
		)
	}

	// 3. Enforce parent gateway Co-Map binding (fk_node_spatial_gateway_map).
	var gwMapID int64
	err = tx.QueryRowContext(ctx, `SELECT map_id FROM gateway_spatial_placements WHERE gateway_id = $1 FOR SHARE;`, params.GatewayID).Scan(&gwMapID)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.NodePlacement{}, domain.NewSpatialError(
			domain.ErrGatewayNotAssignedToMap,
			domain.ErrCodeGatewayNotAssignedToMap,
			409,
			domain.ErrGatewayNotAssignedToMap.Error(),
			map[string]any{"gateway_id": params.GatewayID},
		)
	}
	if err != nil {
		return domain.NodePlacement{}, fmt.Errorf("query gateway map binding: %w", err)
	}
	if gwMapID != params.MapID {
		return domain.NodePlacement{}, domain.NewSpatialError(
			domain.ErrNodeMapMismatchWithGateway,
			domain.ErrCodeNodeMapMismatchWithGateway,
			409,
			domain.ErrNodeMapMismatchWithGateway.Error(),
			map[string]any{
				"gateway_id":       params.GatewayID,
				"gateway_map_id":   domain.FormatSpatialID(gwMapID),
				"requested_map_id": domain.FormatSpatialID(params.MapID),
			},
		)
	}

	// 4. Lock existing node placement row for optimistic revision CAS.
	var existingMapID, existingRev int64
	err = tx.QueryRowContext(ctx, `
		SELECT map_id, revision
		FROM node_spatial_placements
		WHERE gateway_id = $1 AND node_id = $2
		FOR UPDATE;
	`, params.GatewayID, params.NodeID).Scan(&existingMapID, &existingRev)
	rowExists := true
	if errors.Is(err, sql.ErrNoRows) {
		rowExists = false
	} else if err != nil {
		return domain.NodePlacement{}, fmt.Errorf("lock node placement: %w", err)
	}

	if rowExists {
		if params.ExpectedRevision != nil && existingRev != *params.ExpectedRevision {
			return domain.NodePlacement{}, revisionConflictError(existingRev, *params.ExpectedRevision)
		}
		if targetMap.Status == domain.SpatialMapStatusArchived && existingMapID != params.MapID {
			return domain.NodePlacement{}, domain.NewSpatialError(domain.ErrMapArchived, domain.ErrCodeMapArchived, 409, domain.ErrMapArchived.Error(), nil)
		}
	} else {
		if params.ExpectedRevision != nil {
			return domain.NodePlacement{}, revisionConflictError(0, *params.ExpectedRevision)
		}
		if targetMap.Status == domain.SpatialMapStatusArchived {
			return domain.NodePlacement{}, domain.NewSpatialError(domain.ErrMapArchived, domain.ErrCodeMapArchived, 409, domain.ErrMapArchived.Error(), nil)
		}
	}

	// 5. Resolve containing zone_id deterministically when PLACED.
	var resolvedZoneID *int64
	var resolvedZoneName *string
	if state == domain.PlacementStatePlaced {
		zones, zErr := listZonesTx(ctx, tx, params.MapID)
		if zErr != nil {
			return domain.NodePlacement{}, zErr
		}
		resolvedZoneID = domain.ResolveContainingZoneID(domain.NormalizedPoint{XNorm: *params.XNorm, YNorm: *params.YNorm}, zones)
		if resolvedZoneID != nil {
			for i := range zones {
				if zones[i].ID == *resolvedZoneID {
					nameCopy := zones[i].Name
					resolvedZoneName = &nameCopy
					break
				}
			}
		}
	}

	const upsertSQL = `
		INSERT INTO node_spatial_placements (
			gateway_id, node_id, network_id, device_mac_bytes, device_mac,
			map_id, x_norm, y_norm, zone_id
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7, $8, $9
		)
		ON CONFLICT (gateway_id, node_id) DO UPDATE SET
			network_id = EXCLUDED.network_id,
			device_mac_bytes = EXCLUDED.device_mac_bytes,
			device_mac = EXCLUDED.device_mac,
			map_id = EXCLUDED.map_id,
			x_norm = EXCLUDED.x_norm,
			y_norm = EXCLUDED.y_norm,
			zone_id = EXCLUDED.zone_id,
			revision = node_spatial_placements.revision + 1,
			updated_at = CURRENT_TIMESTAMP
		RETURNING gateway_id, node_id, network_id, device_mac, map_id, x_norm, y_norm, zone_id, revision, updated_at;
	`
	var np domain.NodePlacement
	var xNull, yNull sql.NullFloat64
	var zNull sql.NullInt64
	var updatedAt time.Time
	err = tx.QueryRowContext(
		ctx,
		upsertSQL,
		params.GatewayID,
		params.NodeID,
		networkID,
		macArr[:],
		normMAC,
		params.MapID,
		nullableFloat64(params.XNorm),
		nullableFloat64(params.YNorm),
		nullableInt64(resolvedZoneID),
	).Scan(
		&np.GatewayID,
		&np.NodeID,
		&np.NetworkID,
		&np.DeviceMAC,
		&np.MapIDInt,
		&xNull,
		&yNull,
		&zNull,
		&np.Revision,
		&updatedAt,
	)
	if err != nil {
		return domain.NodePlacement{}, fmt.Errorf("upsert node placement: %w", err)
	}

	np.DeviceMAC = strings.TrimSpace(np.DeviceMAC)
	np.DeviceMACBytes = macArr
	np.MapID = domain.FormatSpatialID(np.MapIDInt)
	if xNull.Valid && yNull.Valid {
		xv, yv := xNull.Float64, yNull.Float64
		np.XNorm = &xv
		np.YNorm = &yv
		np.PlacementState = domain.PlacementStatePlaced
	} else {
		np.PlacementState = domain.PlacementStateUnplaced
	}
	if zNull.Valid {
		zv := zNull.Int64
		zs := domain.FormatSpatialID(zv)
		np.ZoneIDInt = &zv
		np.ZoneID = &zs
		np.ZoneName = resolvedZoneName
	}
	np.UpdatedAt = updatedAt.UTC()

	if err := tx.Commit(); err != nil {
		return domain.NodePlacement{}, fmt.Errorf("commit upsert node placement: %w", err)
	}
	return np, nil
}

// DeleteNodePlacement removes a node's spatial placement assignment (returning it to UNASSIGNED).
func (s *PostgresSpatialStorage) DeleteNodePlacement(ctx context.Context, gatewayID string, nodeID int, expectedRevision *int64) error {
	if err := s.requireDB(); err != nil {
		return err
	}
	if err := domain.ValidatePlacementGatewayID(gatewayID); err != nil {
		return err
	}
	if err := domain.ValidatePlacementNodeID(nodeID); err != nil {
		return err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin delete node placement tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var rev int64
	err = tx.QueryRowContext(ctx, `
		SELECT revision
		FROM node_spatial_placements
		WHERE gateway_id = $1 AND node_id = $2
		FOR UPDATE;
	`, gatewayID, nodeID).Scan(&rev)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.NewSpatialError(domain.ErrNodeNotFound, domain.ErrCodeNodeNotFound, 404, "node placement not found", nil)
	}
	if err != nil {
		return fmt.Errorf("lock node placement for delete: %w", err)
	}
	if expectedRevision != nil && rev != *expectedRevision {
		return revisionConflictError(rev, *expectedRevision)
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM node_spatial_placements WHERE gateway_id = $1 AND node_id = $2;`, gatewayID, nodeID); err != nil {
		return fmt.Errorf("delete node placement: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit delete node placement: %w", err)
	}
	return nil
}

// AssignApprovedNodeToMap handles the post-commit non-rollback Co-Map Join Approval hook (GAP-INT-05):
//   - mapID == nil: clears any stale placement on (gatewayID, nodeID) belonging to a different hardware device_mac.
//   - mapID != nil: validates ACTIVE map + devices identity; if parent gateway is unassigned and isAdmin is true,
//     auto-binds the gateway to *mapID as UNPLACED; if isAdmin is false, returns 409 GATEWAY_NOT_ASSIGNED_TO_MAP;
//     if parent gateway is assigned to a different map, returns 409 NODE_MAP_MISMATCH_WITH_GATEWAY;
//     otherwise inserts/resets the node on *mapID as UNPLACED.
func (s *PostgresSpatialStorage) AssignApprovedNodeToMap(ctx context.Context, gatewayID string, nodeID int, deviceMAC string, mapID *int64, isAdmin bool) error {
	if err := s.requireDB(); err != nil {
		return err
	}
	if err := domain.ValidatePlacementGatewayID(gatewayID); err != nil {
		return err
	}
	if err := domain.ValidatePlacementNodeID(nodeID); err != nil {
		return err
	}
	normMAC, macArr, err := domain.NormalizeDeviceMACHex(deviceMAC)
	if err != nil {
		return domain.NewSpatialError(domain.ErrNodeDeviceIdentityMissing, domain.ErrCodeNodeDeviceIdentityMissing, 409, domain.ErrNodeDeviceIdentityMissing.Error(), nil)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin assign approved node tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if mapID == nil {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM node_spatial_placements
			WHERE gateway_id = $1 AND node_id = $2 AND device_mac <> $3;
		`, gatewayID, nodeID, normMAC); err != nil {
			return fmt.Errorf("clear stale node placement on approve: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit stale node placement cleanup: %w", err)
		}
		return nil
	}

	targetMap, err := lockSpatialMapTx(ctx, tx, *mapID)
	if err != nil {
		return err
	}
	if targetMap.Status != domain.SpatialMapStatusActive {
		return domain.NewSpatialError(domain.ErrMapArchived, domain.ErrCodeMapArchived, 409, domain.ErrMapArchived.Error(), nil)
	}

	var networkID int64
	err = tx.QueryRowContext(ctx, `
		SELECT network_id
		FROM devices
		WHERE device_mac = $1
		ORDER BY network_id ASC
		LIMIT 1;
	`, macArr[:]).Scan(&networkID)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.NewSpatialError(domain.ErrNodeDeviceIdentityMissing, domain.ErrCodeNodeDeviceIdentityMissing, 409, domain.ErrNodeDeviceIdentityMissing.Error(), nil)
	}
	if err != nil {
		return fmt.Errorf("verify device identity for approve hook: %w", err)
	}

	var gwMapID int64
	err = tx.QueryRowContext(ctx, `
		SELECT map_id
		FROM gateway_spatial_placements
		WHERE gateway_id = $1
		FOR UPDATE;
	`, gatewayID).Scan(&gwMapID)
	if errors.Is(err, sql.ErrNoRows) {
		if !isAdmin {
			return domain.NewSpatialError(domain.ErrGatewayNotAssignedToMap, domain.ErrCodeGatewayNotAssignedToMap, 409, domain.ErrGatewayNotAssignedToMap.Error(), nil)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO gateways (gateway_id, name, location)
			VALUES ($1, CONCAT('Trạm điều hành ', CAST($1 AS VARCHAR)), 'Khu vực chung')
			ON CONFLICT (gateway_id) DO NOTHING;
		`, gatewayID); err != nil {
			return fmt.Errorf("ensure gateway for admin auto-bind: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO gateway_spatial_placements (gateway_id, map_id, x_norm, y_norm)
			VALUES ($1, $2, NULL, NULL);
		`, gatewayID, *mapID); err != nil {
			return fmt.Errorf("auto-bind unmapped gateway on approve: %w", err)
		}
	} else if err != nil {
		return fmt.Errorf("lock gateway placement for approve hook: %w", err)
	} else if gwMapID != *mapID {
		return domain.NewSpatialError(
			domain.ErrNodeMapMismatchWithGateway,
			domain.ErrCodeNodeMapMismatchWithGateway,
			409,
			domain.ErrNodeMapMismatchWithGateway.Error(),
			map[string]any{
				"gateway_map_id":   domain.FormatSpatialID(gwMapID),
				"requested_map_id": domain.FormatSpatialID(*mapID),
			},
		)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO node_spatial_placements (
			gateway_id, node_id, network_id, device_mac_bytes, device_mac,
			map_id, x_norm, y_norm, zone_id
		) VALUES (
			$1, $2, $3, $4, $5, $6, NULL, NULL, NULL
		)
		ON CONFLICT (gateway_id, node_id) DO UPDATE SET
			network_id = EXCLUDED.network_id,
			device_mac_bytes = EXCLUDED.device_mac_bytes,
			device_mac = EXCLUDED.device_mac,
			map_id = EXCLUDED.map_id,
			x_norm = NULL,
			y_norm = NULL,
			zone_id = NULL,
			revision = node_spatial_placements.revision + 1,
			updated_at = CURRENT_TIMESTAMP;
	`, gatewayID, nodeID, networkID, macArr[:], normMAC, *mapID); err != nil {
		return fmt.Errorf("upsert unplaced node placement on approve: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit assign approved node tx: %w", err)
	}
	return nil
}

// --- Internal SQL helpers ---

type rowScanner interface {
	Scan(dest ...any) error
}

func scanSpatialMapRow(scanner rowScanner, withCounts bool) (domain.SpatialMap, error) {
	var m domain.SpatialMap
	var statusStr, calStatusStr string
	var calAX, calAY, calBX, calBY, calRealM, calScale sql.NullFloat64
	var archivedAt sql.NullTime
	var createdAt, updatedAt time.Time

	dest := []any{
		&m.ID, &m.Name, &m.Description, &statusStr, &m.ImageRelPath, &m.ImageMIMEType,
		&m.ImageWidthPx, &m.ImageHeightPx, &m.ImageSizeBytes, &m.ImageSHA256,
		&calStatusStr,
		&calAX, &calAY, &calBX, &calBY, &calRealM, &calScale,
		&m.PlacementReviewRequired, &m.Revision, &createdAt, &updatedAt, &archivedAt,
	}
	if withCounts {
		dest = append(dest, &m.ZoneCount, &m.GatewayCount, &m.PlacedNodeCount, &m.UnplacedNodeCount)
	}
	if err := scanner.Scan(dest...); err != nil {
		return domain.SpatialMap{}, err
	}

	m.MapID = domain.FormatSpatialID(m.ID)
	m.Status = domain.SpatialMapStatus(statusStr)
	m.ImageSHA256 = strings.TrimSpace(m.ImageSHA256)
	m.ImageURL = domain.SpatialMapImageURL(m.ID)
	if m.ImageHeightPx > 0 {
		m.AspectRatio = float64(m.ImageWidthPx) / float64(m.ImageHeightPx)
	}
	m.CalibrationStatus = domain.SpatialCalibrationStatus(calStatusStr)
	if m.CalibrationStatus != domain.SpatialCalibrationStatusUnconfigured &&
		calAX.Valid && calAY.Valid && calBX.Valid && calBY.Valid && calRealM.Valid && calScale.Valid {
		pxDist := math.Hypot(
			(calBX.Float64-calAX.Float64)*float64(m.ImageWidthPx),
			(calBY.Float64-calAY.Float64)*float64(m.ImageHeightPx),
		)
		m.Calibration = &domain.SpatialCalibration{
			PointA:          domain.NormalizedPoint{XNorm: calAX.Float64, YNorm: calAY.Float64},
			PointB:          domain.NormalizedPoint{XNorm: calBX.Float64, YNorm: calBY.Float64},
			PixelDistancePx: pxDist,
			RealDistanceM:   calRealM.Float64,
			ScaleMPerPx:     calScale.Float64,
		}
	}
	m.CreatedAt = createdAt.UTC()
	m.UpdatedAt = updatedAt.UTC()
	if archivedAt.Valid {
		ts := archivedAt.Time.UTC()
		m.ArchivedAt = &ts
	}
	return m, nil
}

func lockSpatialMapTx(ctx context.Context, tx *sql.Tx, mapID int64) (domain.SpatialMap, error) {
	const query = `
		SELECT
			id, name, description, status, image_rel_path, image_mime_type,
			image_width_px, image_height_px, image_size_bytes, image_sha256,
			calibration_status,
			cal_point_a_x_norm, cal_point_a_y_norm,
			cal_point_b_x_norm, cal_point_b_y_norm,
			cal_real_distance_m, cal_scale_m_per_px,
			placement_review_required, revision, created_at, updated_at, archived_at
		FROM spatial_maps
		WHERE id = $1
		FOR UPDATE;
	`
	m, err := scanSpatialMapRow(tx.QueryRowContext(ctx, query, mapID), false)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.SpatialMap{}, domain.NewSpatialError(domain.ErrMapNotFound, domain.ErrCodeMapNotFound, 404, domain.ErrMapNotFound.Error(), nil)
	}
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("lock spatial map: %w", err)
	}
	return m, nil
}

func loadSpatialMapWithCountsTx(ctx context.Context, tx *sql.Tx, mapID int64) (domain.SpatialMap, error) {
	const query = `
		SELECT
			m.id, m.name, m.description, m.status, m.image_rel_path, m.image_mime_type,
			m.image_width_px, m.image_height_px, m.image_size_bytes, m.image_sha256,
			m.calibration_status,
			m.cal_point_a_x_norm, m.cal_point_a_y_norm,
			m.cal_point_b_x_norm, m.cal_point_b_y_norm,
			m.cal_real_distance_m, m.cal_scale_m_per_px,
			m.placement_review_required, m.revision, m.created_at, m.updated_at, m.archived_at,
			(SELECT COUNT(*) FROM spatial_zones z WHERE z.map_id = m.id) AS zone_count,
			(SELECT COUNT(*) FROM gateway_spatial_placements g WHERE g.map_id = m.id) AS gateway_count,
			(SELECT COUNT(*) FROM node_spatial_placements n WHERE n.map_id = m.id AND n.x_norm IS NOT NULL) AS placed_node_count,
			(SELECT COUNT(*) FROM node_spatial_placements n WHERE n.map_id = m.id AND n.x_norm IS NULL) AS unplaced_node_count
		FROM spatial_maps m
		WHERE m.id = $1;
	`
	m, err := scanSpatialMapRow(tx.QueryRowContext(ctx, query, mapID), true)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.SpatialMap{}, domain.NewSpatialError(domain.ErrMapNotFound, domain.ErrCodeMapNotFound, 404, domain.ErrMapNotFound.Error(), nil)
	}
	if err != nil {
		return domain.SpatialMap{}, fmt.Errorf("load spatial map: %w", err)
	}
	return m, nil
}

func populateMapCountsTx(ctx context.Context, tx *sql.Tx, m *domain.SpatialMap) error {
	const query = `
		SELECT
			(SELECT COUNT(*) FROM spatial_zones WHERE map_id = $1),
			(SELECT COUNT(*) FROM gateway_spatial_placements WHERE map_id = $1),
			(SELECT COUNT(*) FROM node_spatial_placements WHERE map_id = $1 AND x_norm IS NOT NULL),
			(SELECT COUNT(*) FROM node_spatial_placements WHERE map_id = $1 AND x_norm IS NULL);
	`
	if err := tx.QueryRowContext(ctx, query, m.ID).Scan(&m.ZoneCount, &m.GatewayCount, &m.PlacedNodeCount, &m.UnplacedNodeCount); err != nil {
		return fmt.Errorf("count map children: %w", err)
	}
	return nil
}

func scanSpatialZoneRow(scanner rowScanner) (domain.SpatialZone, error) {
	var z domain.SpatialZone
	var kindStr string
	var verticesRaw []byte
	var createdAt, updatedAt time.Time
	if err := scanner.Scan(
		&z.ID, &z.MapIDInt, &z.Name, &z.Description, &kindStr, &z.Color,
		&verticesRaw, &z.Revision, &createdAt, &updatedAt,
	); err != nil {
		return domain.SpatialZone{}, err
	}
	if err := json.Unmarshal(verticesRaw, &z.Vertices); err != nil {
		return domain.SpatialZone{}, fmt.Errorf("unmarshal zone vertices: %w", err)
	}
	z.ZoneID = domain.FormatSpatialID(z.ID)
	z.MapID = domain.FormatSpatialID(z.MapIDInt)
	z.Kind = domain.SpatialZoneKind(kindStr)
	z.CreatedAt = createdAt.UTC()
	z.UpdatedAt = updatedAt.UTC()
	return z, nil
}

func listZonesTx(ctx context.Context, tx *sql.Tx, mapID int64) ([]domain.SpatialZone, error) {
	const query = `
		SELECT id, map_id, name, description, kind, color, vertices_json, revision, created_at, updated_at
		FROM spatial_zones
		WHERE map_id = $1
		ORDER BY id ASC;
	`
	rows, err := tx.QueryContext(ctx, query, mapID)
	if err != nil {
		return nil, fmt.Errorf("query spatial zones: %w", err)
	}
	defer func() { _ = rows.Close() }()

	zones := make([]domain.SpatialZone, 0)
	for rows.Next() {
		z, scanErr := scanSpatialZoneRow(rows)
		if scanErr != nil {
			return nil, fmt.Errorf("scan spatial zone: %w", scanErr)
		}
		zones = append(zones, z)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate spatial zones: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close spatial zones rows: %w", err)
	}
	return zones, nil
}

func scanGatewayPlacementRow(scanner rowScanner) (domain.GatewayPlacement, error) {
	var gp domain.GatewayPlacement
	var xNull, yNull sql.NullFloat64
	var updatedAt time.Time
	if err := scanner.Scan(&gp.GatewayID, &gp.MapIDInt, &xNull, &yNull, &gp.Revision, &updatedAt); err != nil {
		return domain.GatewayPlacement{}, err
	}
	gp.MapID = domain.FormatSpatialID(gp.MapIDInt)
	if xNull.Valid && yNull.Valid {
		xv, yv := xNull.Float64, yNull.Float64
		gp.XNorm = &xv
		gp.YNorm = &yv
		gp.PlacementState = domain.PlacementStatePlaced
	} else {
		gp.PlacementState = domain.PlacementStateUnplaced
	}
	gp.UpdatedAt = updatedAt.UTC()
	return gp, nil
}

func listGatewayPlacementsTx(ctx context.Context, tx *sql.Tx, mapID *int64) ([]domain.GatewayPlacement, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if mapID != nil {
		rows, err = tx.QueryContext(ctx, `
			SELECT gateway_id, map_id, x_norm, y_norm, revision, updated_at
			FROM gateway_spatial_placements
			WHERE map_id = $1
			ORDER BY gateway_id ASC;
		`, *mapID)
	} else {
		rows, err = tx.QueryContext(ctx, `
			SELECT gateway_id, map_id, x_norm, y_norm, revision, updated_at
			FROM gateway_spatial_placements
			ORDER BY map_id ASC, gateway_id ASC;
		`)
	}
	if err != nil {
		return nil, fmt.Errorf("query gateway placements: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]domain.GatewayPlacement, 0)
	for rows.Next() {
		gp, scanErr := scanGatewayPlacementRow(rows)
		if scanErr != nil {
			return nil, fmt.Errorf("scan gateway placement: %w", scanErr)
		}
		items = append(items, gp)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate gateway placements: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close gateway placement rows: %w", err)
	}
	return items, nil
}

func listNodePlacementsTx(ctx context.Context, tx *sql.Tx, mapID *int64) ([]domain.NodePlacement, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if mapID != nil {
		rows, err = tx.QueryContext(ctx, `
			SELECT
				p.gateway_id, p.node_id, p.network_id, p.device_mac, p.map_id,
				p.x_norm, p.y_norm, p.zone_id, z.name, p.revision, p.updated_at
			FROM node_spatial_placements p
			LEFT JOIN spatial_zones z ON z.map_id = p.map_id AND z.id = p.zone_id
			WHERE p.map_id = $1
			ORDER BY p.gateway_id ASC, p.node_id ASC;
		`, *mapID)
	} else {
		rows, err = tx.QueryContext(ctx, `
			SELECT
				p.gateway_id, p.node_id, p.network_id, p.device_mac, p.map_id,
				p.x_norm, p.y_norm, p.zone_id, z.name, p.revision, p.updated_at
			FROM node_spatial_placements p
			LEFT JOIN spatial_zones z ON z.map_id = p.map_id AND z.id = p.zone_id
			ORDER BY p.map_id ASC, p.gateway_id ASC, p.node_id ASC;
		`)
	}
	if err != nil {
		return nil, fmt.Errorf("query node placements: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]domain.NodePlacement, 0)
	for rows.Next() {
		var np domain.NodePlacement
		var xNull, yNull sql.NullFloat64
		var zIDNull sql.NullInt64
		var zNameNull sql.NullString
		var updatedAt time.Time
		if scanErr := rows.Scan(
			&np.GatewayID, &np.NodeID, &np.NetworkID, &np.DeviceMAC, &np.MapIDInt,
			&xNull, &yNull, &zIDNull, &zNameNull, &np.Revision, &updatedAt,
		); scanErr != nil {
			return nil, fmt.Errorf("scan node placement: %w", scanErr)
		}
		np.DeviceMAC = strings.TrimSpace(np.DeviceMAC)
		if _, macArr, normErr := domain.NormalizeDeviceMACHex(np.DeviceMAC); normErr == nil {
			np.DeviceMACBytes = macArr
		}
		np.MapID = domain.FormatSpatialID(np.MapIDInt)
		if xNull.Valid && yNull.Valid {
			xv, yv := xNull.Float64, yNull.Float64
			np.XNorm = &xv
			np.YNorm = &yv
			np.PlacementState = domain.PlacementStatePlaced
		} else {
			np.PlacementState = domain.PlacementStateUnplaced
		}
		if zIDNull.Valid {
			zv := zIDNull.Int64
			zs := domain.FormatSpatialID(zv)
			np.ZoneIDInt = &zv
			np.ZoneID = &zs
		}
		if zNameNull.Valid {
			zn := zNameNull.String
			np.ZoneName = &zn
		}
		np.UpdatedAt = updatedAt.UTC()
		items = append(items, np)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate node placements: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close node placement rows: %w", err)
	}
	return items, nil
}

// reconcileNodePlacementsTx resets coordinates and zone_id to UNPLACED whenever a node_id
// has been reassigned to replacement hardware with a different approved device_mac (DEC-R0-03).
func reconcileNodePlacementsTx(ctx context.Context, tx *sql.Tx, mapID *int64) error {
	if mapID != nil {
		const resetForMapSQL = `
			UPDATE node_spatial_placements p
			SET network_id = latest.network_id,
			    device_mac_bytes = latest.device_mac_bytes,
			    device_mac = latest.device_mac_hex,
			    x_norm = NULL,
			    y_norm = NULL,
			    zone_id = NULL,
			    revision = p.revision + 1,
			    updated_at = CURRENT_TIMESTAMP
			FROM (
				SELECT
					p2.gateway_id,
					p2.node_id,
					d.network_id,
					d.device_mac AS device_mac_bytes,
					LOWER(djr.device_mac) AS device_mac_hex
				FROM node_spatial_placements p2
				JOIN LATERAL (
					SELECT djr_inner.device_mac
					FROM device_join_requests djr_inner
					WHERE djr_inner.gateway_id = p2.gateway_id
					  AND djr_inner.assigned_node_id = p2.node_id
					  AND djr_inner.status = 'APPROVED'
					ORDER BY djr_inner.updated_at DESC, djr_inner.id DESC
					LIMIT 1
				) djr ON TRUE
				JOIN devices d ON d.device_mac = decode(LOWER(djr.device_mac), 'hex')
				WHERE p2.map_id = $1
				  AND LOWER(djr.device_mac) <> p2.device_mac
			) latest
			WHERE p.gateway_id = latest.gateway_id
			  AND p.node_id = latest.node_id;
		`
		if _, err := tx.ExecContext(ctx, resetForMapSQL, *mapID); err != nil {
			return fmt.Errorf("reconcile stale node device_mac for map: %w", err)
		}
		return nil
	}

	const resetAllSQL = `
		UPDATE node_spatial_placements p
		SET network_id = latest.network_id,
		    device_mac_bytes = latest.device_mac_bytes,
		    device_mac = latest.device_mac_hex,
		    x_norm = NULL,
		    y_norm = NULL,
		    zone_id = NULL,
		    revision = p.revision + 1,
		    updated_at = CURRENT_TIMESTAMP
		FROM (
			SELECT
				p2.gateway_id,
				p2.node_id,
				d.network_id,
				d.device_mac AS device_mac_bytes,
				LOWER(djr.device_mac) AS device_mac_hex
			FROM node_spatial_placements p2
			JOIN LATERAL (
				SELECT djr_inner.device_mac
				FROM device_join_requests djr_inner
				WHERE djr_inner.gateway_id = p2.gateway_id
				  AND djr_inner.assigned_node_id = p2.node_id
				  AND djr_inner.status = 'APPROVED'
				ORDER BY djr_inner.updated_at DESC, djr_inner.id DESC
				LIMIT 1
			) djr ON TRUE
			JOIN devices d ON d.device_mac = decode(LOWER(djr.device_mac), 'hex')
			WHERE LOWER(djr.device_mac) <> p2.device_mac
		) latest
		WHERE p.gateway_id = latest.gateway_id
		  AND p.node_id = latest.node_id;
	`
	if _, err := tx.ExecContext(ctx, resetAllSQL); err != nil {
		return fmt.Errorf("reconcile stale node device_mac: %w", err)
	}
	return nil
}

func recomputeNodeZonesTx(ctx context.Context, tx *sql.Tx, mapID int64, zones []domain.SpatialZone) error {
	rows, err := tx.QueryContext(ctx, `
		SELECT gateway_id, node_id, x_norm, y_norm, zone_id
		FROM node_spatial_placements
		WHERE map_id = $1 AND x_norm IS NOT NULL AND y_norm IS NOT NULL
		ORDER BY gateway_id ASC, node_id ASC;
	`, mapID)
	if err != nil {
		return fmt.Errorf("query placed nodes for zone recomputation: %w", err)
	}

	type pendingUpdate struct {
		gatewayID string
		nodeID    int
		newZoneID *int64
	}
	var updates []pendingUpdate

	for rows.Next() {
		var gwID string
		var nodeID int
		var xNorm, yNorm float64
		var curZone sql.NullInt64
		if scanErr := rows.Scan(&gwID, &nodeID, &xNorm, &yNorm, &curZone); scanErr != nil {
			_ = rows.Close()
			return fmt.Errorf("scan placed node for zone recomputation: %w", scanErr)
		}
		resolved := domain.ResolveContainingZoneID(domain.NormalizedPoint{XNorm: xNorm, YNorm: yNorm}, zones)
		changed := false
		if !curZone.Valid && resolved != nil {
			changed = true
		} else if curZone.Valid && resolved == nil {
			changed = true
		} else if curZone.Valid && resolved != nil && curZone.Int64 != *resolved {
			changed = true
		}
		if changed {
			updates = append(updates, pendingUpdate{
				gatewayID: gwID,
				nodeID:    nodeID,
				newZoneID: resolved,
			})
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("iterate placed nodes for zone recomputation: %w", err)
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close placed node rows: %w", err)
	}

	for _, upd := range updates {
		if _, err := tx.ExecContext(ctx, `
			UPDATE node_spatial_placements
			SET zone_id = $1,
			    revision = revision + 1,
			    updated_at = CURRENT_TIMESTAMP
			WHERE gateway_id = $2 AND node_id = $3;
		`, nullableInt64(upd.newZoneID), upd.gatewayID, upd.nodeID); err != nil {
			return fmt.Errorf("update recomputed node zone_id: %w", err)
		}
	}
	return nil
}

func validateZoneMutationParams(params UpsertZoneParams) (string, string, []byte, error) {
	name, err := domain.ValidateSpatialName(params.Name)
	if err != nil {
		return "", "", nil, err
	}
	desc, err := domain.ValidateSpatialDescription(params.Description)
	if err != nil {
		return "", "", nil, err
	}
	if err := domain.ValidateZoneColor(params.Color); err != nil {
		return "", "", nil, err
	}
	if _, err := domain.ValidateZonePolygon(params.Kind, params.Vertices); err != nil {
		return "", "", nil, err
	}
	verticesRaw, err := json.Marshal(params.Vertices)
	if err != nil {
		return "", "", nil, fmt.Errorf("marshal zone vertices: %w", err)
	}
	return name, desc, verticesRaw, nil
}

func revisionConflictError(actual, expected int64) error {
	return domain.NewSpatialError(
		domain.ErrRevisionConflict,
		domain.ErrCodeRevisionConflict,
		409,
		domain.ErrRevisionConflict.Error(),
		map[string]any{
			"current_revision":  actual,
			"expected_revision": expected,
		},
	)
}

func nullableFloat64(v *float64) sql.NullFloat64 {
	if v == nil {
		return sql.NullFloat64{}
	}
	return sql.NullFloat64{Float64: *v, Valid: true}
}

func nullableInt64(v *int64) sql.NullInt64 {
	if v == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: *v, Valid: true}
}
