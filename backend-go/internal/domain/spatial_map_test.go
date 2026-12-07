package domain

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
	"time"
)

func TestCanonicalCoMapConflictCodesAndErrors(t *testing.T) {
	cases := []struct {
		sentinel error
		code     string
	}{
		{ErrMapInUseConfirmRequired, ErrCodeMapInUseConfirmRequired},
		{ErrAspectRatioMismatchConfirmRequired, ErrCodeAspectRatioMismatchConfirmRequired},
		{ErrZoneOverlap, ErrCodeZoneOverlap},
		{ErrRevisionConflict, ErrCodeRevisionConflict},
		{ErrGatewayHasBoundNodesConfirmRequired, ErrCodeGatewayHasBoundNodesConfirmRequired},
		{ErrGatewayNotAssignedToMap, ErrCodeGatewayNotAssignedToMap},
		{ErrNodeMapMismatchWithGateway, ErrCodeNodeMapMismatchWithGateway},
		{ErrNodeDeviceIdentityMissing, ErrCodeNodeDeviceIdentityMissing},
	}

	expectedCodes := map[string]bool{
		"MAP_IN_USE_CONFIRM_REQUIRED":              true,
		"ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED":   true,
		"ZONE_OVERLAP":                             true,
		"REVISION_CONFLICT":                        true,
		"GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED": true,
		"GATEWAY_NOT_ASSIGNED_TO_MAP":              true,
		"NODE_MAP_MISMATCH_WITH_GATEWAY":           true,
		"NODE_DEVICE_IDENTITY_MISSING":             true,
	}

	for _, tc := range cases {
		if !expectedCodes[tc.code] {
			t.Fatalf("unexpected conflict code %q", tc.code)
		}
		spErr := NewSpatialError(tc.sentinel, tc.code, 409, "", map[string]any{"key": "val"})
		if !errors.Is(spErr, tc.sentinel) {
			t.Fatalf("SpatialError(%s) must unwrap to sentinel %v", tc.code, tc.sentinel)
		}
		var asErr *SpatialError
		if !errors.As(spErr, &asErr) || asErr.Code != tc.code || asErr.HTTPStatus != 409 {
			t.Fatalf("errors.As mismatch for %s: %+v", tc.code, asErr)
		}
		if !strings.Contains(spErr.Error(), tc.code) {
			t.Fatalf("Error() should contain code %s, got %q", tc.code, spErr.Error())
		}
	}
}

func TestParseSpatialID(t *testing.T) {
	valid := []struct {
		raw  string
		want int64
	}{
		{"1", 1},
		{"42", 42},
		{"9223372036854775807", 9223372036854775807},
	}
	for _, tc := range valid {
		got, err := ParseSpatialID(tc.raw, ErrInvalidMapID, ErrCodeInvalidMapID)
		if err != nil || got != tc.want {
			t.Fatalf("ParseSpatialID(%q) = (%d, %v), want (%d, nil)", tc.raw, got, err, tc.want)
		}
		if FormatSpatialID(got) != tc.raw {
			t.Fatalf("FormatSpatialID(%d) = %q, want %q", got, FormatSpatialID(got), tc.raw)
		}
	}

	invalid := []string{"", "0", "-1", "01", "abc", "1.5", "99999999999999999999"}
	for _, raw := range invalid {
		_, err := ParseSpatialID(raw, ErrInvalidMapID, ErrCodeInvalidMapID)
		if !errors.Is(err, ErrInvalidMapID) {
			t.Fatalf("ParseSpatialID(%q) expected ErrInvalidMapID, got %v", raw, err)
		}
	}
}

func TestValidateNormalizedCoordPair(t *testing.T) {
	p0 := 0.0
	p05 := 0.5
	p1 := 1.0
	neg := -0.001
	over := 1.001
	nan := math.NaN()
	inf := math.Inf(1)

	tests := []struct {
		name      string
		x, y      *float64
		wantState PlacementState
		wantErr   error
	}{
		{"both nil => UNPLACED", nil, nil, PlacementStateUnplaced, nil},
		{"corners 0,0 => PLACED", &p0, &p0, PlacementStatePlaced, nil},
		{"corners 1,1 => PLACED", &p1, &p1, PlacementStatePlaced, nil},
		{"interior => PLACED", &p05, &p05, PlacementStatePlaced, nil},
		{"x set y nil => pair mismatch", &p05, nil, "", ErrCoordinatePairMismatch},
		{"x nil y set => pair mismatch", nil, &p05, "", ErrCoordinatePairMismatch},
		{"negative x => out of range", &neg, &p05, "", ErrCoordinateOutOfRange},
		{"over 1 y => out of range", &p05, &over, "", ErrCoordinateOutOfRange},
		{"NaN => out of range", &nan, &p05, "", ErrCoordinateOutOfRange},
		{"Inf => out of range", &p05, &inf, "", ErrCoordinateOutOfRange},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			state, err := ValidateNormalizedCoordPair(tc.x, tc.y)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("got err=%v, want %v", err, tc.wantErr)
				}
				return
			}
			if err != nil || state != tc.wantState {
				t.Fatalf("got (%q, %v), want (%q, nil)", state, err, tc.wantState)
			}
		})
	}
}

func TestValidateSpatialMetadataFields(t *testing.T) {
	if got, err := ValidateSpatialName("  Floor A  "); err != nil || got != "Floor A" {
		t.Fatalf("ValidateSpatialName valid failed: %q, %v", got, err)
	}
	if _, err := ValidateSpatialName("   "); !errors.Is(err, ErrSpatialValidation) {
		t.Fatalf("expected empty name rejected, got %v", err)
	}
	if _, err := ValidateSpatialName(strings.Repeat("a", 129)); !errors.Is(err, ErrSpatialValidation) {
		t.Fatalf("expected 129-char name rejected, got %v", err)
	}
	if _, err := ValidateSpatialDescription(strings.Repeat("b", 513)); !errors.Is(err, ErrSpatialValidation) {
		t.Fatalf("expected 513-char description rejected, got %v", err)
	}
	if err := ValidateSpatialMapStatus(SpatialMapStatusActive); err != nil {
		t.Fatalf("ACTIVE status failed: %v", err)
	}
	if err := ValidateSpatialMapStatus("DELETED"); !errors.Is(err, ErrInvalidSpatialStatus) {
		t.Fatalf("invalid status should fail, got %v", err)
	}
	if err := ValidateZoneColor("#2563EB"); err != nil {
		t.Fatalf("valid color failed: %v", err)
	}
	if err := ValidateZoneColor("red"); !errors.Is(err, ErrSpatialValidation) {
		t.Fatalf("invalid color should fail, got %v", err)
	}
	if err := ValidatePlacementGatewayID("GW-01"); err != nil {
		t.Fatalf("valid gateway id failed: %v", err)
	}
	if err := ValidatePlacementGatewayID("bad gw!"); !errors.Is(err, ErrInvalidGatewayID) {
		t.Fatalf("invalid gateway id should fail, got %v", err)
	}
	if err := ValidatePlacementNodeID(1); err != nil {
		t.Fatalf("node_id=1 failed: %v", err)
	}
	if err := ValidatePlacementNodeID(0); !errors.Is(err, ErrInvalidNodeID) {
		t.Fatalf("node_id=0 should fail, got %v", err)
	}
	if err := ValidatePlacementNodeID(255); !errors.Is(err, ErrInvalidNodeID) {
		t.Fatalf("node_id=255 should fail, got %v", err)
	}
}

func TestSpatialMapJSONHidesInternalPathAndIncludesRequiredNulls(t *testing.T) {
	now := time.Date(2026, 12, 8, 6, 0, 0, 0, time.UTC)
	m := SpatialMap{
		ID:                1,
		MapID:             FormatSpatialID(1),
		Name:              "Factory A",
		Description:       "",
		Status:            SpatialMapStatusActive,
		ImageRelPath:      "secret_internal_dir/map_abc.png",
		ImageMIMEType:     MIMETypePNG,
		ImageWidthPx:      2000,
		ImageHeightPx:     1000,
		AspectRatio:       2.0,
		ImageSizeBytes:    1024,
		ImageSHA256:       strings.Repeat("a", 64),
		ImageURL:          SpatialMapImageURL(1),
		CalibrationStatus: SpatialCalibrationStatusUnconfigured,
		Revision:          1,
		CreatedAt:         now,
		UpdatedAt:         now,
	}

	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatalf("marshal SpatialMap failed: %v", err)
	}
	body := string(raw)
	if strings.Contains(body, "secret_internal_dir") || strings.Contains(body, "image_rel_path") {
		t.Fatalf("ImageRelPath must never leak in JSON: %s", body)
	}
	if !strings.Contains(body, `"calibration":null`) || !strings.Contains(body, `"archived_at":null`) {
		t.Fatalf("required nullable fields must serialize as null: %s", body)
	}
	if !strings.Contains(body, `"image_url":"/api/v1/maps/1/image"`) {
		t.Fatalf("expected canonical image_url, got %s", body)
	}
}
