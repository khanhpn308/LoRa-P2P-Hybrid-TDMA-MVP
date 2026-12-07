package domain

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// SpatialMapStatus defines the lifecycle state of a floorplan map.
type SpatialMapStatus string

const (
	SpatialMapStatusActive   SpatialMapStatus = "ACTIVE"
	SpatialMapStatusArchived SpatialMapStatus = "ARCHIVED"
)

// SpatialCalibrationStatus defines the CAD calibration validity state of a map.
type SpatialCalibrationStatus string

const (
	SpatialCalibrationStatusUnconfigured SpatialCalibrationStatus = "UNCONFIGURED"
	SpatialCalibrationStatusValid        SpatialCalibrationStatus = "VALID"
	SpatialCalibrationStatusStale        SpatialCalibrationStatus = "STALE"
)

// SpatialZoneKind defines the geometric primitive type of a spatial zone.
type SpatialZoneKind string

const (
	SpatialZoneKindRectangle SpatialZoneKind = "RECTANGLE"
	SpatialZoneKindPolygon   SpatialZoneKind = "POLYGON"
)

// PlacementState defines whether a gateway or node bound to a map has coordinates placed on the canvas.
type PlacementState string

const (
	PlacementStatePlaced   PlacementState = "PLACED"
	PlacementStateUnplaced PlacementState = "UNPLACED"
)

// Canonical Spatial HTTP Error Codes aligned with contracts/api/openapi.yaml#/components/schemas/SpatialConflictCode.
const (
	// 8 Canonical Co-Map 409 Conflict codes.
	ErrCodeMapInUseConfirmRequired             = "MAP_IN_USE_CONFIRM_REQUIRED"
	ErrCodeAspectRatioMismatchConfirmRequired  = "ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED"
	ErrCodeZoneOverlap                         = "ZONE_OVERLAP"
	ErrCodeRevisionConflict                    = "REVISION_CONFLICT"
	ErrCodeGatewayHasBoundNodesConfirmRequired = "GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED"
	ErrCodeGatewayNotAssignedToMap             = "GATEWAY_NOT_ASSIGNED_TO_MAP"
	ErrCodeNodeMapMismatchWithGateway          = "NODE_MAP_MISMATCH_WITH_GATEWAY"
	ErrCodeNodeDeviceIdentityMissing           = "NODE_DEVICE_IDENTITY_MISSING"

	// Additional domain/validation/media/lifecycle error codes.
	ErrCodeMapArchived                = "MAP_ARCHIVED"
	ErrCodeMapNotFound                = "MAP_NOT_FOUND"
	ErrCodeZoneNotFound               = "ZONE_NOT_FOUND"
	ErrCodeGatewayNotFound            = "GATEWAY_NOT_FOUND"
	ErrCodeNodeNotFound               = "NODE_NOT_FOUND"
	ErrCodeInvalidMapID               = "INVALID_MAP_ID"
	ErrCodeInvalidZoneID              = "INVALID_ZONE_ID"
	ErrCodeInvalidStatus              = "INVALID_STATUS"
	ErrCodeZoneSelfIntersecting       = "ZONE_SELF_INTERSECTING"
	ErrCodeZoneDegenerate             = "ZONE_DEGENERATE"
	ErrCodeCalibrationPointsTooClose  = "CALIBRATION_POINTS_TOO_CLOSE"
	ErrCodeInvalidCalibrationDistance = "INVALID_CALIBRATION_DISTANCE"
	ErrCodeCoordinateOutOfRange       = "COORDINATE_OUT_OF_RANGE"
	ErrCodeCoordinatePairMismatch     = "COORDINATE_PAIR_MISMATCH"
	ErrCodeSVGForbidden               = "SVG_FORBIDDEN"
	ErrCodeAnimatedImageForbidden     = "ANIMATED_IMAGE_FORBIDDEN"
	ErrCodeImageTooLarge              = "IMAGE_TOO_LARGE"
	ErrCodeImageDimensionsExceeded    = "IMAGE_DIMENSIONS_EXCEEDED"
	ErrCodeImageFormatMismatch        = "IMAGE_FORMAT_MISMATCH"
	ErrCodeUnsupportedImageFormat     = "UNSUPPORTED_IMAGE_FORMAT"
	ErrCodeCorruptImageHeader         = "CORRUPT_IMAGE_HEADER"
	ErrCodeEmptyImage                 = "EMPTY_IMAGE"
	ErrCodeValidationError            = "VALIDATION_ERROR"
)

const (
	MaxSpatialNameRunes        = 128
	MaxSpatialDescriptionRunes = 512
	MinSpatialNodeID           = 1
	MaxSpatialNodeID           = 254
)

var (
	// SpatialIDPattern matches canonical positive int64 decimal string IDs.
	SpatialIDPattern = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
	// ZoneColorPattern matches 6-digit hexadecimal RGB colors (#RRGGBB).
	ZoneColorPattern = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

	// Canonical Co-Map 409 sentinel errors.
	ErrMapInUseConfirmRequired             = errors.New("map has zones or bound placements; confirm force_unassign to delete")
	ErrAspectRatioMismatchConfirmRequired  = errors.New("replacement image aspect ratio differs by more than 0.5%; confirm_reset required")
	ErrZoneOverlap                         = errors.New("zone polygon overlaps an existing zone on this map")
	ErrRevisionConflict                    = errors.New("expected_revision does not match current resource revision")
	ErrGatewayHasBoundNodesConfirmRequired = errors.New("gateway has bound nodes; explicit confirmation is required")
	ErrGatewayNotAssignedToMap             = errors.New("parent gateway is not assigned to any spatial map")
	ErrNodeMapMismatchWithGateway          = errors.New("node map_id must match its parent gateway's assigned map")
	ErrNodeDeviceIdentityMissing           = errors.New("node has no registered hardware device_mac identity")

	// Additional domain sentinel errors.
	ErrMapArchived                = errors.New("archived map does not accept new placements or zones")
	ErrMapNotFound                = errors.New("spatial map not found")
	ErrZoneNotFound               = errors.New("spatial zone not found")
	ErrGatewayNotFound            = errors.New("gateway not found")
	ErrNodeNotFound               = errors.New("node not found")
	ErrInvalidMapID               = errors.New("map_id must be a positive decimal integer")
	ErrInvalidZoneID              = errors.New("zone_id must be a positive decimal integer")
	ErrInvalidSpatialStatus       = errors.New("status must be ACTIVE or ARCHIVED")
	ErrZoneSelfIntersecting       = errors.New("zone polygon must not self-intersect or fold back")
	ErrZoneDegenerate             = errors.New("zone polygon must have positive area and non-zero edges")
	ErrCalibrationPointsTooClose  = errors.New("calibration points must be at least 10 pixels apart")
	ErrInvalidCalibrationDistance = errors.New("real_distance_m must be finite and within (0, 100000]")
	ErrCoordinateOutOfRange       = errors.New("normalized coordinates must be finite values within [0.0, 1.0]")
	ErrCoordinatePairMismatch     = errors.New("x_norm and y_norm must either both be null or both be provided")
	ErrSVGForbidden               = errors.New("SVG, XML, and HTML payloads are forbidden for map images")
	ErrAnimatedImageForbidden     = errors.New("animated images are forbidden for map images")
	ErrImageTooLarge              = errors.New("map image exceeds 15 MiB maximum size")
	ErrImageDimensionsExceeded    = errors.New("map image exceeds 8192 px dimension or 50 MP pixel limit")
	ErrImageFormatMismatch        = errors.New("detected image format does not match filename extension or Content-Type")
	ErrUnsupportedImageFormat     = errors.New("unsupported image format; only static PNG, JPEG, and WebP are allowed")
	ErrCorruptImageHeader         = errors.New("corrupt or truncated image header")
	ErrEmptyImage                 = errors.New("map image payload must not be empty")
	ErrSpatialValidation          = errors.New("spatial validation error")
)

// SpatialError carries a stable contract error code, HTTP status code, safe user message,
// optional structured details, and an underlying sentinel error for errors.Is matching.
type SpatialError struct {
	Code       string
	HTTPStatus int
	Message    string
	Details    map[string]any
	Cause      error
}

// Error implements the error interface.
func (e *SpatialError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return fmt.Sprintf("%s: %s", e.Code, e.Message)
	}
	return e.Code
}

// Unwrap returns the wrapped sentinel or cause error so errors.Is matches cleanly.
func (e *SpatialError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

// NewSpatialError constructs a typed SpatialError wrapping a domain sentinel error.
func NewSpatialError(sentinel error, code string, httpStatus int, message string, details map[string]any) *SpatialError {
	if message == "" && sentinel != nil {
		message = sentinel.Error()
	}
	return &SpatialError{
		Code:       code,
		HTTPStatus: httpStatus,
		Message:    message,
		Details:    details,
		Cause:      sentinel,
	}
}

// NormalizedPoint represents a top-left origin normalized [0, 1]^2 coordinate on a map image.
type NormalizedPoint struct {
	XNorm float64 `json:"x_norm"`
	YNorm float64 `json:"y_norm"`
}

// SpatialCalibration stores the 2-point CAD calibration segment and computed m/px scale.
type SpatialCalibration struct {
	PointA          NormalizedPoint `json:"point_a"`
	PointB          NormalizedPoint `json:"point_b"`
	PixelDistancePx float64         `json:"pixel_distance_px"`
	RealDistanceM   float64         `json:"real_distance_m"`
	ScaleMPerPx     float64         `json:"scale_m_per_px"`
}

// SpatialMap represents a floorplan map entity aligned with components.schemas.SpatialMap.
type SpatialMap struct {
	ID                      int64                    `json:"-"`
	MapID                   string                   `json:"map_id"`
	Name                    string                   `json:"name"`
	Description             string                   `json:"description"`
	Status                  SpatialMapStatus         `json:"status"`
	ImageRelPath            string                   `json:"-"`
	ImageMIMEType           string                   `json:"image_mime_type"`
	ImageWidthPx            int                      `json:"image_width_px"`
	ImageHeightPx           int                      `json:"image_height_px"`
	AspectRatio             float64                  `json:"aspect_ratio"`
	ImageSizeBytes          int64                    `json:"image_size_bytes"`
	ImageSHA256             string                   `json:"image_sha256"`
	ImageURL                string                   `json:"image_url"`
	CalibrationStatus       SpatialCalibrationStatus `json:"calibration_status"`
	Calibration             *SpatialCalibration      `json:"calibration"`
	PlacementReviewRequired bool                     `json:"placement_review_required"`
	ZoneCount               int                      `json:"zone_count"`
	GatewayCount            int                      `json:"gateway_count"`
	PlacedNodeCount         int                      `json:"placed_node_count"`
	UnplacedNodeCount       int                      `json:"unplaced_node_count"`
	Revision                int64                    `json:"revision"`
	CreatedAt               time.Time                `json:"created_at"`
	UpdatedAt               time.Time                `json:"updated_at"`
	ArchivedAt              *time.Time               `json:"archived_at"`
}

// SpatialZone represents a non-overlapping planar zone on a spatial map.
type SpatialZone struct {
	ID          int64             `json:"-"`
	ZoneID      string            `json:"zone_id"`
	MapIDInt    int64             `json:"-"`
	MapID       string            `json:"map_id"`
	Name        string            `json:"name"`
	Description string            `json:"description"`
	Kind        SpatialZoneKind   `json:"kind"`
	Color       string            `json:"color"`
	Vertices    []NormalizedPoint `json:"vertices"`
	Revision    int64             `json:"revision"`
	CreatedAt   time.Time         `json:"created_at"`
	UpdatedAt   time.Time         `json:"updated_at"`
}

// GatewayPlacement represents a gateway's binding and optional canvas coordinates on a spatial map.
type GatewayPlacement struct {
	GatewayID      string         `json:"gateway_id"`
	MapIDInt       int64          `json:"-"`
	MapID          string         `json:"map_id"`
	PlacementState PlacementState `json:"placement_state"`
	XNorm          *float64       `json:"x_norm"`
	YNorm          *float64       `json:"y_norm"`
	Revision       int64          `json:"revision"`
	UpdatedAt      time.Time      `json:"updated_at"`
}

// NodePlacement represents a node's hardware-bound placement and optional canvas coordinates on its gateway's map.
type NodePlacement struct {
	GatewayID      string         `json:"gateway_id"`
	NodeID         int            `json:"node_id"`
	NetworkID      int64          `json:"-"`
	DeviceMACBytes [6]byte        `json:"-"`
	DeviceMAC      string         `json:"device_mac"`
	MapIDInt       int64          `json:"-"`
	MapID          string         `json:"map_id"`
	PlacementState PlacementState `json:"placement_state"`
	XNorm          *float64       `json:"x_norm"`
	YNorm          *float64       `json:"y_norm"`
	ZoneIDInt      *int64         `json:"-"`
	ZoneID         *string        `json:"zone_id"`
	ZoneName       *string        `json:"zone_name"`
	Revision       int64          `json:"revision"`
	UpdatedAt      time.Time      `json:"updated_at"`
}

// SpatialMapWorkspace aggregates a map, its zones, and all gateway/node placements on that map.
type SpatialMapWorkspace struct {
	Map               SpatialMap         `json:"map"`
	Zones             []SpatialZone      `json:"zones"`
	GatewayPlacements []GatewayPlacement `json:"gateway_placements"`
	NodePlacements    []NodePlacement    `json:"node_placements"`
}

// ParseSpatialID parses a canonical positive decimal string ID (^[1-9][0-9]{0,18}$) to int64.
func ParseSpatialID(raw string, sentinel error, code string) (int64, error) {
	if !SpatialIDPattern.MatchString(raw) {
		return 0, NewSpatialError(sentinel, code, 422, fmt.Sprintf("invalid identifier %q", raw), nil)
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, NewSpatialError(sentinel, code, 422, fmt.Sprintf("invalid identifier %q", raw), nil)
	}
	return id, nil
}

// FormatSpatialID formats a positive int64 database ID to its canonical decimal string representation.
func FormatSpatialID(id int64) string {
	return strconv.FormatInt(id, 10)
}

// SpatialMapImageURL returns the canonical authenticated image download route for a map ID.
func SpatialMapImageURL(mapID int64) string {
	return fmt.Sprintf("/api/v1/maps/%d/image", mapID)
}

// ValidateSpatialName trims and validates a map or zone name (1..128 runes).
func ValidateSpatialName(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	n := utf8.RuneCountInString(trimmed)
	if n < 1 || n > MaxSpatialNameRunes {
		return "", NewSpatialError(
			ErrSpatialValidation,
			ErrCodeValidationError,
			422,
			fmt.Sprintf("name must be between 1 and %d characters", MaxSpatialNameRunes),
			nil,
		)
	}
	return trimmed, nil
}

// ValidateSpatialDescription validates a map or zone description (0..512 runes).
func ValidateSpatialDescription(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > MaxSpatialDescriptionRunes {
		return "", NewSpatialError(
			ErrSpatialValidation,
			ErrCodeValidationError,
			422,
			fmt.Sprintf("description must not exceed %d characters", MaxSpatialDescriptionRunes),
			nil,
		)
	}
	return trimmed, nil
}

// ValidateSpatialMapStatus checks that status is ACTIVE or ARCHIVED.
func ValidateSpatialMapStatus(status SpatialMapStatus) error {
	switch status {
	case SpatialMapStatusActive, SpatialMapStatusArchived:
		return nil
	default:
		return NewSpatialError(ErrInvalidSpatialStatus, ErrCodeInvalidStatus, 422, ErrInvalidSpatialStatus.Error(), nil)
	}
}

// ValidateSpatialZoneKind checks that kind is RECTANGLE or POLYGON.
func ValidateSpatialZoneKind(kind SpatialZoneKind) error {
	switch kind {
	case SpatialZoneKindRectangle, SpatialZoneKindPolygon:
		return nil
	default:
		return NewSpatialError(ErrSpatialValidation, ErrCodeValidationError, 422, "kind must be RECTANGLE or POLYGON", nil)
	}
}

// ValidateZoneColor checks that color matches ^#[0-9A-Fa-f]{6}$.
func ValidateZoneColor(color string) error {
	if !ZoneColorPattern.MatchString(color) {
		return NewSpatialError(ErrSpatialValidation, ErrCodeValidationError, 422, "color must match #RRGGBB", nil)
	}
	return nil
}

// ValidateNormalizedPoint verifies that x_norm and y_norm are finite numbers in [0.0, 1.0].
func ValidateNormalizedPoint(pt NormalizedPoint) error {
	if math.IsNaN(pt.XNorm) || math.IsInf(pt.XNorm, 0) || math.IsNaN(pt.YNorm) || math.IsInf(pt.YNorm, 0) {
		return NewSpatialError(ErrCoordinateOutOfRange, ErrCodeCoordinateOutOfRange, 422, ErrCoordinateOutOfRange.Error(), nil)
	}
	if pt.XNorm < 0.0 || pt.XNorm > 1.0 || pt.YNorm < 0.0 || pt.YNorm > 1.0 {
		return NewSpatialError(ErrCoordinateOutOfRange, ErrCodeCoordinateOutOfRange, 422, ErrCoordinateOutOfRange.Error(), nil)
	}
	return nil
}

// ValidateNormalizedCoordPair validates nullable (x_norm, y_norm) coordinates and returns
// the resulting PlacementState (UNPLACED when both are nil, PLACED when both are valid [0,1]).
func ValidateNormalizedCoordPair(xNorm, yNorm *float64) (PlacementState, error) {
	if xNorm == nil && yNorm == nil {
		return PlacementStateUnplaced, nil
	}
	if (xNorm == nil) != (yNorm == nil) {
		return "", NewSpatialError(ErrCoordinatePairMismatch, ErrCodeCoordinatePairMismatch, 422, ErrCoordinatePairMismatch.Error(), nil)
	}
	if err := ValidateNormalizedPoint(NormalizedPoint{XNorm: *xNorm, YNorm: *yNorm}); err != nil {
		return "", err
	}
	return PlacementStatePlaced, nil
}

// ValidatePlacementGatewayID validates a gateway_id against the canonical pattern.
func ValidatePlacementGatewayID(gwID string) error {
	if !GatewayIDPattern.MatchString(gwID) {
		return NewSpatialError(ErrInvalidGatewayID, ErrCodeValidationError, 422, "invalid gateway_id format", nil)
	}
	return nil
}

// ValidatePlacementNodeID validates a node_id within [1, 254].
func ValidatePlacementNodeID(nodeID int) error {
	if nodeID < MinSpatialNodeID || nodeID > MaxSpatialNodeID {
		return NewSpatialError(ErrInvalidNodeID, ErrCodeValidationError, 422, ErrInvalidNodeID.Error(), nil)
	}
	return nil
}
