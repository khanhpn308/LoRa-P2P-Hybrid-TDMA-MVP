package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/auth"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/jsonboundary"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

const (
	maxSpatialJSONBytes = 256 * 1024 // 256 KiB ceiling for JSON spatial payloads (up to 256 vertices)
	spatialImageCSP     = "default-src 'none'; img-src 'self'; sandbox"
)

// SpatialRepository defines the consumer-owned storage contract required by SpatialHandler (GPL-006).
type SpatialRepository interface {
	ListMaps(ctx context.Context, statusFilter *domain.SpatialMapStatus) ([]domain.SpatialMap, error)
	CreateMap(ctx context.Context, params storage.CreateSpatialMapParams) (domain.SpatialMap, error)
	GetMapImageInfo(ctx context.Context, mapID int64) (storage.SpatialMapImageInfo, error)
	GetMapWorkspace(ctx context.Context, mapID int64) (domain.SpatialMapWorkspace, error)
	UpdateMapMetadataAndStatus(ctx context.Context, params storage.UpdateSpatialMapParams) (domain.SpatialMap, error)
	ReplaceMapImage(ctx context.Context, params storage.ReplaceSpatialMapImageParams) (storage.ReplaceSpatialMapImageResult, error)
	DeleteMap(ctx context.Context, mapID int64, forceUnassign bool, expectedRevision *int64) (storage.DeleteSpatialMapResult, error)
	UpsertCalibration(ctx context.Context, mapID int64, pointA, pointB domain.NormalizedPoint, realDistanceM float64, expectedRevision int64) (domain.SpatialMap, error)
	ResetCalibration(ctx context.Context, mapID int64, expectedRevision *int64) (domain.SpatialMap, error)
	ListZones(ctx context.Context, mapID int64) ([]domain.SpatialZone, error)
	CreateZone(ctx context.Context, params storage.UpsertZoneParams) (storage.SpatialZoneMutationResult, error)
	UpdateZone(ctx context.Context, params storage.UpsertZoneParams) (storage.SpatialZoneMutationResult, error)
	DeleteZone(ctx context.Context, mapID int64, zoneID int64, expectedRevision *int64) (storage.SpatialZoneDeleteResult, error)
	ListPlacements(ctx context.Context, mapID *int64) (storage.SpatialPlacementsResult, error)
	UpsertGatewayPlacement(ctx context.Context, params storage.UpsertGatewayPlacementParams) (domain.GatewayPlacement, error)
	DeleteGatewayPlacement(ctx context.Context, gatewayID string, forceUnassignNodes bool, expectedRevision *int64) (storage.DeleteGatewayPlacementResult, error)
	UpsertNodePlacement(ctx context.Context, params storage.UpsertNodePlacementParams) (domain.NodePlacement, error)
	DeleteNodePlacement(ctx context.Context, gatewayID string, nodeID int, expectedRevision *int64) error
}

// SpatialHandler serves all 18 Spatial Network Monitoring REST endpoints with server-side DEC-R0-07 RBAC,
// atomic local disk floorplan storage, and strict CSP/nosniff image delivery.
type SpatialHandler struct {
	repo          SpatialRepository
	mapStorageDir string
	authenticator Authenticator
}

// NewSpatialHandler constructs a SpatialHandler bound to repo and mapStorageDir.
func NewSpatialHandler(repo SpatialRepository, mapStorageDir string, auths ...Authenticator) *SpatialHandler {
	h := &SpatialHandler{
		repo:          repo,
		mapStorageDir: strings.TrimSpace(mapStorageDir),
	}
	if len(auths) > 0 {
		h.authenticator = auths[0]
	}
	return h
}

// RegisterRoutes mounts all 18 OpenAPI 3.0.3 Spatial REST endpoints onto mux.
func (h *SpatialHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/maps", h.handleListMaps)
	mux.HandleFunc("POST /api/v1/maps", h.handleCreateMap)
	mux.HandleFunc("GET /api/v1/maps/{map_id}", h.handleGetMap)
	mux.HandleFunc("PATCH /api/v1/maps/{map_id}", h.handleUpdateMap)
	mux.HandleFunc("POST /api/v1/maps/{map_id}/image", h.handleReplaceMapImage)
	mux.HandleFunc("GET /api/v1/maps/{map_id}/image", h.handleGetMapImage)
	mux.HandleFunc("DELETE /api/v1/maps/{map_id}", h.handleDeleteMap)
	mux.HandleFunc("PUT /api/v1/maps/{map_id}/calibration", h.handleUpsertCalibration)
	mux.HandleFunc("DELETE /api/v1/maps/{map_id}/calibration", h.handleResetCalibration)
	mux.HandleFunc("GET /api/v1/maps/{map_id}/zones", h.handleListZones)
	mux.HandleFunc("POST /api/v1/maps/{map_id}/zones", h.handleCreateZone)
	mux.HandleFunc("PUT /api/v1/maps/{map_id}/zones/{zone_id}", h.handleUpdateZone)
	mux.HandleFunc("DELETE /api/v1/maps/{map_id}/zones/{zone_id}", h.handleDeleteZone)
	mux.HandleFunc("GET /api/v1/spatial/placements", h.handleListPlacements)
	mux.HandleFunc("PUT /api/v1/spatial/nodes/{gw_id}/{node_id}/placement", h.handleUpsertNodePlacement)
	mux.HandleFunc("DELETE /api/v1/spatial/nodes/{gw_id}/{node_id}/placement", h.handleDeleteNodePlacement)
	mux.HandleFunc("PUT /api/v1/spatial/gateways/{gw_id}/placement", h.handleUpsertGatewayPlacement)
	mux.HandleFunc("DELETE /api/v1/spatial/gateways/{gw_id}/placement", h.handleDeleteGatewayPlacement)
}

// --- Request & Response DTOs aligned with contracts/api/openapi.yaml ---

type spatialErrorEnvelope struct {
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	RequestID string         `json:"request_id"`
	Details   map[string]any `json:"details,omitempty"`
}

type spatialMapListResponseDTO struct {
	Items []domain.SpatialMap `json:"items"`
}

type spatialMapUpdateRequestDTO struct {
	ExpectedRevision           *int64                   `json:"expected_revision"`
	Name                       *string                  `json:"name,omitempty"`
	Description                *string                  `json:"description,omitempty"`
	Status                     *domain.SpatialMapStatus `json:"status,omitempty"`
	AcknowledgePlacementReview *bool                    `json:"acknowledge_placement_review,omitempty"`
}

type spatialMapDeleteResponseDTO struct {
	MapID              string `json:"map_id"`
	Status             string `json:"status"`
	UnassignedGateways int    `json:"unassigned_gateways"`
	UnassignedNodes    int    `json:"unassigned_nodes"`
	DeletedZones       int    `json:"deleted_zones"`
}

type spatialCalibrationRequestDTO struct {
	PointA           *domain.NormalizedPoint `json:"point_a"`
	PointB           *domain.NormalizedPoint `json:"point_b"`
	RealDistanceM    *float64                `json:"real_distance_m"`
	ExpectedRevision *int64                  `json:"expected_revision"`
}

type spatialZoneListResponseDTO struct {
	Items []domain.SpatialZone `json:"items"`
}

type spatialZoneCreateRequestDTO struct {
	Name        string                   `json:"name"`
	Description string                   `json:"description,omitempty"`
	Kind        domain.SpatialZoneKind   `json:"kind"`
	Color       string                   `json:"color"`
	Vertices    []domain.NormalizedPoint `json:"vertices"`
}

type spatialZoneUpdateRequestDTO struct {
	Name             string                   `json:"name"`
	Description      string                   `json:"description,omitempty"`
	Kind             domain.SpatialZoneKind   `json:"kind"`
	Color            string                   `json:"color"`
	Vertices         []domain.NormalizedPoint `json:"vertices"`
	ExpectedRevision *int64                   `json:"expected_revision"`
}

type nodePlacementUpsertRequestDTO struct {
	MapID            string   `json:"map_id"`
	XNorm            *float64 `json:"x_norm"`
	YNorm            *float64 `json:"y_norm"`
	ExpectedRevision *int64   `json:"expected_revision,omitempty"`
}

type gatewayPlacementUpsertRequestDTO struct {
	MapID                string   `json:"map_id"`
	XNorm                *float64 `json:"x_norm"`
	YNorm                *float64 `json:"y_norm"`
	ExpectedRevision     *int64   `json:"expected_revision,omitempty"`
	ConfirmRelocateNodes bool     `json:"confirm_relocate_nodes,omitempty"`
}

type placementDeleteResponseDTO struct {
	Status          string `json:"status"`
	UnassignedNodes *int   `json:"unassigned_nodes,omitempty"`
}

// --- Handlers ---

func (h *SpatialHandler) handleListMaps(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator, RoleViewer) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	var statusFilter *domain.SpatialMapStatus
	if rawStatus := strings.TrimSpace(r.URL.Query().Get("status")); rawStatus != "" {
		st := domain.SpatialMapStatus(rawStatus)
		if err := domain.ValidateSpatialMapStatus(st); err != nil {
			h.writeDomainOrInternalError(w, reqID, err)
			return
		}
		statusFilter = &st
	}

	items, err := h.repo.ListMaps(r.Context(), statusFilter)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	if items == nil {
		items = make([]domain.SpatialMap, 0)
	}
	writeSpatialJSON(w, reqID, http.StatusOK, spatialMapListResponseDTO{Items: items})
}

func (h *SpatialHandler) handleCreateMap(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	raw, meta, formVals, ok := h.parseAndValidateMultipartImage(w, r, reqID)
	if !ok {
		return
	}
	name, err := domain.ValidateSpatialName(formVals.Get("name"))
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	desc, err := domain.ValidateSpatialDescription(formVals.Get("description"))
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	relPath, absPath, err := h.persistMapImageAtomically(raw, meta)
	if err != nil {
		log.Printf("[SpatialHandler] persistMapImageAtomically error (req=%s): %v", reqID, err)
		writeSpatialError(w, reqID, http.StatusInternalServerError, "INTERNAL_ERROR", "failed to store map image", nil)
		return
	}

	created, err := h.repo.CreateMap(r.Context(), storage.CreateSpatialMapParams{
		Name:           name,
		Description:    desc,
		ImageRelPath:   relPath,
		ImageMIMEType:  meta.MIMEType,
		ImageWidthPx:   meta.WidthPx,
		ImageHeightPx:  meta.HeightPx,
		ImageSizeBytes: meta.SizeBytes,
		ImageSHA256:    meta.SHA256,
	})
	if err != nil {
		_ = os.Remove(absPath)
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	writeSpatialJSON(w, reqID, http.StatusCreated, created)
}

func (h *SpatialHandler) handleGetMap(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator, RoleViewer) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	ws, err := h.repo.GetMapWorkspace(r.Context(), mapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	writeSpatialJSON(w, reqID, http.StatusOK, ws)
}

func (h *SpatialHandler) handleUpdateMap(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	var dto spatialMapUpdateRequestDTO
	if !decodeSpatialJSON(w, r, reqID, &dto) {
		return
	}
	if dto.ExpectedRevision == nil || *dto.ExpectedRevision < 1 {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, "expected_revision must be >= 1", nil)
		return
	}

	updated, err := h.repo.UpdateMapMetadataAndStatus(r.Context(), storage.UpdateSpatialMapParams{
		MapID:                      mapID,
		ExpectedRevision:           *dto.ExpectedRevision,
		Name:                       dto.Name,
		Description:                dto.Description,
		Status:                     dto.Status,
		AcknowledgePlacementReview: dto.AcknowledgePlacementReview,
	})
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	writeSpatialJSON(w, reqID, http.StatusOK, updated)
}

func (h *SpatialHandler) handleReplaceMapImage(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	raw, meta, formVals, ok := h.parseAndValidateMultipartImage(w, r, reqID)
	if !ok {
		return
	}

	revStr := strings.TrimSpace(formVals.Get("expected_revision"))
	expectedRev, err := strconv.ParseInt(revStr, 10, 64)
	if err != nil || expectedRev < 1 {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, "expected_revision must be an integer >= 1", nil)
		return
	}
	confirmReset := false
	if rawConfirm := strings.TrimSpace(formVals.Get("confirm_reset")); rawConfirm != "" {
		parsedConfirm, cErr := strconv.ParseBool(rawConfirm)
		if cErr != nil {
			writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, "confirm_reset must be a boolean", nil)
			return
		}
		confirmReset = parsedConfirm
	}

	relPath, absPath, err := h.persistMapImageAtomically(raw, meta)
	if err != nil {
		log.Printf("[SpatialHandler] persistMapImageAtomically replace error (req=%s): %v", reqID, err)
		writeSpatialError(w, reqID, http.StatusInternalServerError, "INTERNAL_ERROR", "failed to store replacement map image", nil)
		return
	}

	res, err := h.repo.ReplaceMapImage(r.Context(), storage.ReplaceSpatialMapImageParams{
		MapID:            mapID,
		ExpectedRevision: expectedRev,
		ConfirmReset:     confirmReset,
		ImageRelPath:     relPath,
		ImageMIMEType:    meta.MIMEType,
		ImageWidthPx:     meta.WidthPx,
		ImageHeightPx:    meta.HeightPx,
		ImageSizeBytes:   meta.SizeBytes,
		ImageSHA256:      meta.SHA256,
	})
	if err != nil {
		_ = os.Remove(absPath)
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	// Post-commit cleanup of superseded image file (live old image was untouched until SQL commit).
	if res.OldImageRelPath != "" && res.OldImageRelPath != relPath {
		h.removeStoredImageBestEffort(res.OldImageRelPath, reqID)
	}

	writeSpatialJSON(w, reqID, http.StatusOK, res.Map)
}

func (h *SpatialHandler) handleGetMapImage(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator, RoleViewer) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	info, err := h.repo.GetMapImageInfo(r.Context(), mapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	etag := fmt.Sprintf("%q", info.ImageSHA256)
	w.Header().Set("X-Request-ID", reqID)
	w.Header().Set("Content-Security-Policy", spatialImageCSP)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=0, must-revalidate")
	w.Header().Set("ETag", etag)

	if matchHeader := strings.TrimSpace(r.Header.Get("If-None-Match")); matchHeader != "" && etagMatches(matchHeader, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	absPath, err := h.resolveStoredImagePath(info.ImageRelPath)
	if err != nil {
		log.Printf("[SpatialHandler] invalid stored image path (req=%s, map=%d): %v", reqID, mapID, err)
		writeSpatialError(w, reqID, http.StatusNotFound, domain.ErrCodeMapNotFound, "map image binary not found", nil)
		return
	}
	f, err := os.Open(absPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeSpatialError(w, reqID, http.StatusNotFound, domain.ErrCodeMapNotFound, "map image binary not found", nil)
			return
		}
		log.Printf("[SpatialHandler] open map image failed (req=%s, map=%d): %v", reqID, mapID, err)
		writeSpatialError(w, reqID, http.StatusInternalServerError, "INTERNAL_ERROR", "failed to read map image", nil)
		return
	}
	defer func() { _ = f.Close() }()

	w.Header().Set("Content-Type", info.ImageMIMEType)
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, io.LimitReader(f, domain.MaxMapImageBytes))
}

func (h *SpatialHandler) handleDeleteMap(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	forceUnassign, ok := parseOptionalBoolQuery(w, r, reqID, "force_unassign")
	if !ok {
		return
	}
	expectedRev, ok := parseOptionalExpectedRevisionQuery(w, r, reqID)
	if !ok {
		return
	}

	res, err := h.repo.DeleteMap(r.Context(), mapID, forceUnassign, expectedRev)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	// Post-commit file removal only after SQL transaction commits.
	if res.OldImageRelPath != "" {
		h.removeStoredImageBestEffort(res.OldImageRelPath, reqID)
	}

	writeSpatialJSON(w, reqID, http.StatusOK, spatialMapDeleteResponseDTO{
		MapID:              res.MapID,
		Status:             "DELETED",
		UnassignedGateways: res.UnassignedGateways,
		UnassignedNodes:    res.UnassignedNodes,
		DeletedZones:       res.DeletedZones,
	})
}

func (h *SpatialHandler) handleUpsertCalibration(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	var dto spatialCalibrationRequestDTO
	if !decodeSpatialJSON(w, r, reqID, &dto) {
		return
	}
	if dto.PointA == nil || dto.PointB == nil || dto.RealDistanceM == nil || dto.ExpectedRevision == nil {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, "point_a, point_b, real_distance_m, and expected_revision are required", nil)
		return
	}

	updated, err := h.repo.UpsertCalibration(r.Context(), mapID, *dto.PointA, *dto.PointB, *dto.RealDistanceM, *dto.ExpectedRevision)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	writeSpatialJSON(w, reqID, http.StatusOK, updated)
}

func (h *SpatialHandler) handleResetCalibration(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	expectedRev, ok := parseOptionalExpectedRevisionQuery(w, r, reqID)
	if !ok {
		return
	}

	updated, err := h.repo.ResetCalibration(r.Context(), mapID, expectedRev)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	writeSpatialJSON(w, reqID, http.StatusOK, updated)
}

func (h *SpatialHandler) handleListZones(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator, RoleViewer) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	zones, err := h.repo.ListZones(r.Context(), mapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	if zones == nil {
		zones = make([]domain.SpatialZone, 0)
	}
	writeSpatialJSON(w, reqID, http.StatusOK, spatialZoneListResponseDTO{Items: zones})
}

func (h *SpatialHandler) handleCreateZone(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	var dto spatialZoneCreateRequestDTO
	if !decodeSpatialJSON(w, r, reqID, &dto) {
		return
	}

	res, err := h.repo.CreateZone(r.Context(), storage.UpsertZoneParams{
		MapID:       mapID,
		Name:        dto.Name,
		Description: dto.Description,
		Kind:        dto.Kind,
		Color:       dto.Color,
		Vertices:    dto.Vertices,
	})
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	if res.NodePlacements == nil {
		res.NodePlacements = make([]domain.NodePlacement, 0)
	}
	writeSpatialJSON(w, reqID, http.StatusCreated, res)
}

func (h *SpatialHandler) handleUpdateZone(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	zoneID, err := domain.ParseSpatialID(r.PathValue("zone_id"), domain.ErrInvalidZoneID, domain.ErrCodeInvalidZoneID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	var dto spatialZoneUpdateRequestDTO
	if !decodeSpatialJSON(w, r, reqID, &dto) {
		return
	}
	if dto.ExpectedRevision == nil || *dto.ExpectedRevision < 1 {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, "expected_revision must be >= 1", nil)
		return
	}

	res, err := h.repo.UpdateZone(r.Context(), storage.UpsertZoneParams{
		MapID:            mapID,
		ZoneID:           zoneID,
		Name:             dto.Name,
		Description:      dto.Description,
		Kind:             dto.Kind,
		Color:            dto.Color,
		Vertices:         dto.Vertices,
		ExpectedRevision: *dto.ExpectedRevision,
	})
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	if res.NodePlacements == nil {
		res.NodePlacements = make([]domain.NodePlacement, 0)
	}
	writeSpatialJSON(w, reqID, http.StatusOK, res)
}

func (h *SpatialHandler) handleDeleteZone(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	mapID, err := domain.ParseSpatialID(r.PathValue("map_id"), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	zoneID, err := domain.ParseSpatialID(r.PathValue("zone_id"), domain.ErrInvalidZoneID, domain.ErrCodeInvalidZoneID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	expectedRev, ok := parseOptionalExpectedRevisionQuery(w, r, reqID)
	if !ok {
		return
	}

	res, err := h.repo.DeleteZone(r.Context(), mapID, zoneID, expectedRev)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	if res.NodePlacements == nil {
		res.NodePlacements = make([]domain.NodePlacement, 0)
	}
	writeSpatialJSON(w, reqID, http.StatusOK, res)
}

func (h *SpatialHandler) handleListPlacements(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator, RoleViewer) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	var mapID *int64
	if rawMapID := strings.TrimSpace(r.URL.Query().Get("map_id")); rawMapID != "" {
		parsed, err := domain.ParseSpatialID(rawMapID, domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
		if err != nil {
			h.writeDomainOrInternalError(w, reqID, err)
			return
		}
		mapID = &parsed
	}

	res, err := h.repo.ListPlacements(r.Context(), mapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	if res.GatewayPlacements == nil {
		res.GatewayPlacements = make([]domain.GatewayPlacement, 0)
	}
	if res.NodePlacements == nil {
		res.NodePlacements = make([]domain.NodePlacement, 0)
	}
	writeSpatialJSON(w, reqID, http.StatusOK, res)
}

func (h *SpatialHandler) handleUpsertNodePlacement(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	gwID := strings.TrimSpace(r.PathValue("gw_id"))
	if err := domain.ValidatePlacementGatewayID(gwID); err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	nodeID, err := strconv.Atoi(strings.TrimSpace(r.PathValue("node_id")))
	if err != nil || domain.ValidatePlacementNodeID(nodeID) != nil {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, domain.ErrInvalidNodeID.Error(), nil)
		return
	}

	var dto nodePlacementUpsertRequestDTO
	if !decodeSpatialJSON(w, r, reqID, &dto) {
		return
	}
	mapID, err := domain.ParseSpatialID(strings.TrimSpace(dto.MapID), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	if dto.ExpectedRevision != nil && *dto.ExpectedRevision < 1 {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, "expected_revision must be >= 1", nil)
		return
	}

	np, err := h.repo.UpsertNodePlacement(r.Context(), storage.UpsertNodePlacementParams{
		GatewayID:        gwID,
		NodeID:           nodeID,
		MapID:            mapID,
		XNorm:            dto.XNorm,
		YNorm:            dto.YNorm,
		ExpectedRevision: dto.ExpectedRevision,
	})
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	writeSpatialJSON(w, reqID, http.StatusOK, np)
}

func (h *SpatialHandler) handleDeleteNodePlacement(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin, RoleOperator) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	gwID := strings.TrimSpace(r.PathValue("gw_id"))
	if err := domain.ValidatePlacementGatewayID(gwID); err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	nodeID, err := strconv.Atoi(strings.TrimSpace(r.PathValue("node_id")))
	if err != nil || domain.ValidatePlacementNodeID(nodeID) != nil {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, domain.ErrInvalidNodeID.Error(), nil)
		return
	}
	expectedRev, ok := parseOptionalExpectedRevisionQuery(w, r, reqID)
	if !ok {
		return
	}

	if err := h.repo.DeleteNodePlacement(r.Context(), gwID, nodeID, expectedRev); err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	writeSpatialJSON(w, reqID, http.StatusOK, placementDeleteResponseDTO{Status: "UNASSIGNED"})
}

func (h *SpatialHandler) handleUpsertGatewayPlacement(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	gwID := strings.TrimSpace(r.PathValue("gw_id"))
	if err := domain.ValidatePlacementGatewayID(gwID); err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}

	var dto gatewayPlacementUpsertRequestDTO
	if !decodeSpatialJSON(w, r, reqID, &dto) {
		return
	}
	mapID, err := domain.ParseSpatialID(strings.TrimSpace(dto.MapID), domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	if dto.ExpectedRevision != nil && *dto.ExpectedRevision < 1 {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, "expected_revision must be >= 1", nil)
		return
	}

	gp, err := h.repo.UpsertGatewayPlacement(r.Context(), storage.UpsertGatewayPlacementParams{
		GatewayID:            gwID,
		MapID:                mapID,
		XNorm:                dto.XNorm,
		YNorm:                dto.YNorm,
		ExpectedRevision:     dto.ExpectedRevision,
		ConfirmRelocateNodes: dto.ConfirmRelocateNodes,
	})
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	writeSpatialJSON(w, reqID, http.StatusOK, gp)
}

func (h *SpatialHandler) handleDeleteGatewayPlacement(w http.ResponseWriter, r *http.Request) {
	reqID := spatialRequestID(r)
	if !h.authorize(w, r, reqID, RoleAdmin) {
		return
	}
	if !h.requireRepo(w, reqID) {
		return
	}

	gwID := strings.TrimSpace(r.PathValue("gw_id"))
	if err := domain.ValidatePlacementGatewayID(gwID); err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	forceUnassignNodes, ok := parseOptionalBoolQuery(w, r, reqID, "force_unassign_nodes")
	if !ok {
		return
	}
	expectedRev, ok := parseOptionalExpectedRevisionQuery(w, r, reqID)
	if !ok {
		return
	}

	res, err := h.repo.DeleteGatewayPlacement(r.Context(), gwID, forceUnassignNodes, expectedRev)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return
	}
	count := res.UnassignedNodes
	writeSpatialJSON(w, reqID, http.StatusOK, placementDeleteResponseDTO{
		Status:          "UNASSIGNED",
		UnassignedNodes: &count,
	})
}

// --- Auth, Multipart, Filesystem & Serialization Helpers ---

func (h *SpatialHandler) authorize(w http.ResponseWriter, r *http.Request, reqID string, allowedRoles ...Role) bool {
	if claims, ok := auth.ClaimsFromContext(r.Context()); ok && claims != nil {
		for _, allowed := range allowedRoles {
			if Role(claims.Role) == allowed {
				return true
			}
		}
		writeSpatialError(w, reqID, http.StatusForbidden, "FORBIDDEN", "insufficient permissions for spatial operation", nil)
		return false
	}

	if h.authenticator == nil {
		w.Header().Set("WWW-Authenticate", `Bearer realm="api", error="invalid_token"`)
		writeSpatialError(w, reqID, http.StatusUnauthorized, "UNAUTHORIZED", "authentication required", nil)
		return false
	}

	authHeader := r.Header.Get("Authorization")
	if !strings.HasPrefix(authHeader, "Bearer ") {
		w.Header().Set("WWW-Authenticate", `Bearer realm="api", error="invalid_token"`)
		writeSpatialError(w, reqID, http.StatusUnauthorized, "UNAUTHORIZED", "bearer token required", nil)
		return false
	}
	token := strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	if token == "" {
		w.Header().Set("WWW-Authenticate", `Bearer realm="api", error="invalid_token"`)
		writeSpatialError(w, reqID, http.StatusUnauthorized, "UNAUTHORIZED", "bearer token empty", nil)
		return false
	}
	role, err := h.authenticator.Authenticate(token)
	if err != nil {
		w.Header().Set("WWW-Authenticate", `Bearer realm="api", error="invalid_token"`)
		writeSpatialError(w, reqID, http.StatusUnauthorized, "UNAUTHORIZED", "invalid or expired bearer token", nil)
		return false
	}
	for _, allowed := range allowedRoles {
		if role == allowed {
			return true
		}
	}
	writeSpatialError(w, reqID, http.StatusForbidden, "FORBIDDEN", "insufficient permissions for spatial operation", nil)
	return false
}

func (h *SpatialHandler) requireRepo(w http.ResponseWriter, reqID string) bool {
	if h == nil || h.repo == nil {
		writeSpatialError(w, reqID, http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "spatial storage is unavailable", nil)
		return false
	}
	return true
}

func (h *SpatialHandler) parseAndValidateMultipartImage(w http.ResponseWriter, r *http.Request, reqID string) ([]byte, domain.MapImageMetadata, url.Values, bool) {
	maxBody := int64(domain.MaxMapImageBytes + domain.MaxMapMultipartOverheadBytes)
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	if err := r.ParseMultipartForm(4 << 20); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeSpatialError(w, reqID, http.StatusRequestEntityTooLarge, domain.ErrCodeImageTooLarge, domain.ErrImageTooLarge.Error(), nil)
			return nil, domain.MapImageMetadata{}, nil, false
		}
		writeSpatialError(w, reqID, http.StatusBadRequest, "BAD_REQUEST", "invalid multipart/form-data payload", nil)
		return nil, domain.MapImageMetadata{}, nil, false
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	file, header, err := r.FormFile("file")
	if err != nil {
		writeSpatialError(w, reqID, http.StatusBadRequest, "BAD_REQUEST", "multipart field 'file' is required", nil)
		return nil, domain.MapImageMetadata{}, nil, false
	}
	defer func() { _ = file.Close() }()

	raw, err := io.ReadAll(io.LimitReader(file, int64(domain.MaxMapImageBytes)+1))
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeSpatialError(w, reqID, http.StatusRequestEntityTooLarge, domain.ErrCodeImageTooLarge, domain.ErrImageTooLarge.Error(), nil)
			return nil, domain.MapImageMetadata{}, nil, false
		}
		writeSpatialError(w, reqID, http.StatusBadRequest, "BAD_REQUEST", "failed to read uploaded file", nil)
		return nil, domain.MapImageMetadata{}, nil, false
	}

	filename := ""
	declaredCT := ""
	if header != nil {
		filename = header.Filename
		declaredCT = header.Header.Get("Content-Type")
	}

	meta, err := domain.InspectAndValidateMapImage(raw, filename, declaredCT)
	if err != nil {
		h.writeDomainOrInternalError(w, reqID, err)
		return nil, domain.MapImageMetadata{}, nil, false
	}

	return raw, meta, url.Values(r.MultipartForm.Value), true
}

func (h *SpatialHandler) absStorageDir() (string, error) {
	dir := h.mapStorageDir
	if dir == "" {
		dir = "./data/maps"
	}
	return filepath.Abs(filepath.Clean(dir))
}

func (h *SpatialHandler) resolveStoredImagePath(relPath string) (string, error) {
	if relPath == "" || strings.ContainsRune(relPath, 0) || filepath.IsAbs(relPath) {
		return "", errors.New("invalid relative image path")
	}
	absBase, err := h.absStorageDir()
	if err != nil {
		return "", err
	}
	absTarget := filepath.Clean(filepath.Join(absBase, relPath))
	rel, err := filepath.Rel(absBase, absTarget)
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		return "", errors.New("image path escapes map storage directory")
	}
	return absTarget, nil
}

func (h *SpatialHandler) persistMapImageAtomically(raw []byte, meta domain.MapImageMetadata) (relPath string, absPath string, err error) {
	absBase, err := h.absStorageDir()
	if err != nil {
		return "", "", err
	}
	if err := os.MkdirAll(absBase, 0o750); err != nil {
		return "", "", fmt.Errorf("create map storage dir: %w", err)
	}

	var randBuf [16]byte
	if _, err := rand.Read(randBuf[:]); err != nil {
		return "", "", fmt.Errorf("generate random image filename: %w", err)
	}
	shaPrefix := meta.SHA256
	if len(shaPrefix) > 12 {
		shaPrefix = shaPrefix[:12]
	}
	// Server-owned filename prevents path traversal regardless of client-supplied filename (REQ-NFR-02).
	relPath = fmt.Sprintf("map_%s_%s%s", hex.EncodeToString(randBuf[:]), shaPrefix, meta.CanonicalExt)
	absPath, err = h.resolveStoredImagePath(relPath)
	if err != nil {
		return "", "", err
	}

	tmpFile, err := os.CreateTemp(absBase, ".upload-*.tmp")
	if err != nil {
		return "", "", fmt.Errorf("create temp map file: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(raw); err != nil {
		_ = tmpFile.Close()
		return "", "", fmt.Errorf("write temp map file: %w", err)
	}
	if err := tmpFile.Chmod(0o640); err != nil {
		_ = tmpFile.Close()
		return "", "", fmt.Errorf("chmod temp map file: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return "", "", fmt.Errorf("sync temp map file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return "", "", fmt.Errorf("close temp map file: %w", err)
	}
	if err := os.Rename(tmpPath, absPath); err != nil {
		return "", "", fmt.Errorf("rename temp map file: %w", err)
	}
	cleanupTmp = false
	return relPath, absPath, nil
}

func (h *SpatialHandler) removeStoredImageBestEffort(relPath, reqID string) {
	absPath, err := h.resolveStoredImagePath(relPath)
	if err != nil {
		log.Printf("[SpatialHandler] Warning: refused unsafe image cleanup path (req=%s): %v", reqID, err)
		return
	}
	if err := os.Remove(absPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("[SpatialHandler] Warning: failed to remove superseded map image (req=%s): %v", reqID, err)
	}
}

func (h *SpatialHandler) writeDomainOrInternalError(w http.ResponseWriter, reqID string, err error) {
	var spErr *domain.SpatialError
	if errors.As(err, &spErr) {
		status := spErr.HTTPStatus
		if status < 400 || status > 599 {
			status = http.StatusUnprocessableEntity
		}
		writeSpatialError(w, reqID, status, spErr.Code, spErr.Message, spErr.Details)
		return
	}
	log.Printf("[SpatialHandler] internal error (req=%s): %v", reqID, err)
	writeSpatialError(w, reqID, http.StatusInternalServerError, "INTERNAL_ERROR", "internal spatial processing error", nil)
}

func decodeSpatialJSON[T any](w http.ResponseWriter, r *http.Request, reqID string, dst *T) bool {
	if r.Body == nil {
		writeSpatialError(w, reqID, http.StatusBadRequest, "BAD_REQUEST", "request body is required", nil)
		return false
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, int64(maxSpatialJSONBytes)+1))
	if err != nil {
		writeSpatialError(w, reqID, http.StatusBadRequest, "BAD_REQUEST", "failed to read request body", nil)
		return false
	}
	if err := jsonboundary.DecodeObject(raw, maxSpatialJSONBytes, dst); err != nil {
		if errors.Is(err, jsonboundary.ErrTooLarge) {
			writeSpatialError(w, reqID, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "JSON payload exceeds maximum size", nil)
			return false
		}
		writeSpatialError(w, reqID, http.StatusBadRequest, "BAD_REQUEST", "malformed JSON or unknown fields in request body", nil)
		return false
	}
	return true
}

func parseOptionalExpectedRevisionQuery(w http.ResponseWriter, r *http.Request, reqID string) (*int64, bool) {
	raw := strings.TrimSpace(r.URL.Query().Get("expected_revision"))
	if raw == "" {
		return nil, true
	}
	val, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || val < 1 {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, "expected_revision must be an integer >= 1", nil)
		return nil, false
	}
	return &val, true
}

func parseOptionalBoolQuery(w http.ResponseWriter, r *http.Request, reqID string, key string) (bool, bool) {
	raw := strings.TrimSpace(r.URL.Query().Get(key))
	if raw == "" {
		return false, true
	}
	val, err := strconv.ParseBool(raw)
	if err != nil {
		writeSpatialError(w, reqID, http.StatusUnprocessableEntity, domain.ErrCodeValidationError, fmt.Sprintf("%s must be a boolean", key), nil)
		return false, false
	}
	return val, true
}

func etagMatches(headerValue, targetETag string) bool {
	for _, part := range strings.Split(headerValue, ",") {
		cand := strings.TrimSpace(part)
		if cand == "*" || cand == targetETag || strings.TrimPrefix(cand, "W/") == targetETag {
			return true
		}
	}
	return false
}

func spatialRequestID(r *http.Request) string {
	if r != nil {
		if v := strings.TrimSpace(r.Header.Get("X-Request-ID")); len(v) >= 1 && len(v) <= 128 {
			return v
		}
	}
	var buf [12]byte
	if _, err := rand.Read(buf[:]); err == nil {
		return "req-" + hex.EncodeToString(buf[:])
	}
	return "req-spatial"
}

func writeSpatialJSON(w http.ResponseWriter, reqID string, status int, data any) {
	w.Header().Set("X-Request-ID", reqID)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeSpatialError(w http.ResponseWriter, reqID string, status int, code, message string, details map[string]any) {
	writeSpatialJSON(w, reqID, status, spatialErrorEnvelope{
		Code:      code,
		Message:   message,
		RequestID: reqID,
		Details:   details,
	})
}
