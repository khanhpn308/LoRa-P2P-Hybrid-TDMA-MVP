package domain

import (
	"errors"
	"math"
	"testing"
)

func TestComputeCalibrationScale_2000x1000Fixture(t *testing.T) {
	// Canonical cross-stack fixture: 2000x1000 px, 200 px = 100 m -> 0.5 m/px -> 500 px = 250.0 m (<0.001% error).
	cal, err := ComputeCalibrationScale(
		2000,
		1000,
		NormalizedPoint{XNorm: 0.1, YNorm: 0.2}, // (200 px, 200 px)
		NormalizedPoint{XNorm: 0.2, YNorm: 0.2}, // (400 px, 200 px) => 200 px
		100.0,
	)
	if err != nil {
		t.Fatalf("ComputeCalibrationScale failed: %v", err)
	}
	if math.Abs(cal.PixelDistancePx-200.0) > 1e-9 {
		t.Fatalf("pixel_distance_px got %v, want 200.0", cal.PixelDistancePx)
	}
	if math.Abs(cal.ScaleMPerPx-0.5) > 1e-12 {
		t.Fatalf("scale_m_per_px got %v, want 0.5", cal.ScaleMPerPx)
	}

	gwX, gwY := 0.25, 0.5    // (500 px, 500 px)
	nodeX, nodeY := 0.5, 0.5 // (1000 px, 500 px) => 500 px * 0.5 m/px = 250.0 m
	m := SpatialMap{
		ID:                1,
		MapID:             "1",
		ImageWidthPx:      2000,
		ImageHeightPx:     1000,
		CalibrationStatus: SpatialCalibrationStatusValid,
		Calibration:       &cal,
	}
	gw := GatewayPlacement{
		GatewayID:      "GW-01",
		MapIDInt:       1,
		MapID:          "1",
		PlacementState: PlacementStatePlaced,
		XNorm:          &gwX,
		YNorm:          &gwY,
	}
	node := NodePlacement{
		GatewayID:      "GW-01",
		NodeID:         12,
		MapIDInt:       1,
		MapID:          "1",
		PlacementState: PlacementStatePlaced,
		XNorm:          &nodeX,
		YNorm:          &nodeY,
	}

	dist := Compute2DDistanceMeters(m, gw, node)
	if dist == nil {
		t.Fatalf("expected non-nil distance")
	}
	relErrPct := math.Abs(*dist-250.0) / 250.0 * 100.0
	if relErrPct >= 0.001 {
		t.Fatalf("distance got %v m (rel error %.6f%% >= 0.001%%)", *dist, relErrPct)
	}

	// Diagonal 3-4-5 triangle check: (0.1, 0.2)=(200,200) to (0.25, 0.6)=(500,600) => dx=300px, dy=400px => 500px => 250.0m.
	gwX2, gwY2 := 0.1, 0.2
	nodeX2, nodeY2 := 0.25, 0.6
	gw.XNorm, gw.YNorm = &gwX2, &gwY2
	node.XNorm, node.YNorm = &nodeX2, &nodeY2
	diag := Compute2DDistanceMeters(m, gw, node)
	if diag == nil || math.Abs(*diag-250.0) > 1e-9 {
		t.Fatalf("diagonal 3-4-5 distance got %v, want 250.0", diag)
	}
}

func TestComputeCalibrationScale_ValidationErrors(t *testing.T) {
	tests := []struct {
		name    string
		w, h    int
		a, b    NormalizedPoint
		realM   float64
		wantErr error
	}{
		{
			name:    "points too close (<10 px)",
			w:       1000,
			h:       1000,
			a:       NormalizedPoint{0.5, 0.5},
			b:       NormalizedPoint{0.509, 0.5}, // 9 px
			realM:   10.0,
			wantErr: ErrCalibrationPointsTooClose,
		},
		{
			name:    "zero real distance",
			w:       1000,
			h:       1000,
			a:       NormalizedPoint{0.1, 0.1},
			b:       NormalizedPoint{0.5, 0.1},
			realM:   0.0,
			wantErr: ErrInvalidCalibrationDistance,
		},
		{
			name:    "negative real distance",
			w:       1000,
			h:       1000,
			a:       NormalizedPoint{0.1, 0.1},
			b:       NormalizedPoint{0.5, 0.1},
			realM:   -5.0,
			wantErr: ErrInvalidCalibrationDistance,
		},
		{
			name:    "exceeds 100000 m",
			w:       1000,
			h:       1000,
			a:       NormalizedPoint{0.1, 0.1},
			b:       NormalizedPoint{0.5, 0.1},
			realM:   100000.1,
			wantErr: ErrInvalidCalibrationDistance,
		},
		{
			name:    "NaN distance",
			w:       1000,
			h:       1000,
			a:       NormalizedPoint{0.1, 0.1},
			b:       NormalizedPoint{0.5, 0.1},
			realM:   math.NaN(),
			wantErr: ErrInvalidCalibrationDistance,
		},
		{
			name:    "coordinate out of [0,1]",
			w:       1000,
			h:       1000,
			a:       NormalizedPoint{-0.1, 0.1},
			b:       NormalizedPoint{0.5, 0.1},
			realM:   10.0,
			wantErr: ErrCoordinateOutOfRange,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ComputeCalibrationScale(tc.w, tc.h, tc.a, tc.b, tc.realM)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("got err=%v, want %v", err, tc.wantErr)
			}
		})
	}
}

func TestCompute2DDistanceMeters_FourGates(t *testing.T) {
	cal := SpatialCalibration{
		PointA:          NormalizedPoint{0.1, 0.1},
		PointB:          NormalizedPoint{0.2, 0.1},
		PixelDistancePx: 200,
		RealDistanceM:   100,
		ScaleMPerPx:     0.5,
	}
	x1, y1 := 0.2, 0.2
	x2, y2 := 0.4, 0.2

	baseMap := SpatialMap{
		ID:                1,
		MapID:             "1",
		ImageWidthPx:      2000,
		ImageHeightPx:     1000,
		CalibrationStatus: SpatialCalibrationStatusValid,
		Calibration:       &cal,
	}
	baseGW := GatewayPlacement{MapIDInt: 1, MapID: "1", XNorm: &x1, YNorm: &y1}
	baseNode := NodePlacement{MapIDInt: 1, MapID: "1", XNorm: &x2, YNorm: &y2}

	// Gate 1: different map IDs -> nil
	otherNode := baseNode
	otherNode.MapIDInt = 2
	otherNode.MapID = "2"
	if got := Compute2DDistanceMeters(baseMap, baseGW, otherNode); got != nil {
		t.Fatalf("gate 1 (different map) expected nil, got %v", *got)
	}

	// Gate 2: gateway UNPLACED -> nil
	unplacedGW := baseGW
	unplacedGW.XNorm, unplacedGW.YNorm = nil, nil
	if got := Compute2DDistanceMeters(baseMap, unplacedGW, baseNode); got != nil {
		t.Fatalf("gate 2 (unplaced gw) expected nil, got %v", *got)
	}

	// Gate 3: node UNPLACED -> nil
	unplacedNode := baseNode
	unplacedNode.XNorm, unplacedNode.YNorm = nil, nil
	if got := Compute2DDistanceMeters(baseMap, baseGW, unplacedNode); got != nil {
		t.Fatalf("gate 3 (unplaced node) expected nil, got %v", *got)
	}

	// Gate 4a: calibration STALE -> nil
	staleMap := baseMap
	staleMap.CalibrationStatus = SpatialCalibrationStatusStale
	if got := Compute2DDistanceMeters(staleMap, baseGW, baseNode); got != nil {
		t.Fatalf("gate 4a (STALE) expected nil, got %v", *got)
	}

	// Gate 4b: calibration UNCONFIGURED -> nil
	unconfMap := baseMap
	unconfMap.CalibrationStatus = SpatialCalibrationStatusUnconfigured
	unconfMap.Calibration = nil
	if got := Compute2DDistanceMeters(unconfMap, baseGW, baseNode); got != nil {
		t.Fatalf("gate 4b (UNCONFIGURED) expected nil, got %v", *got)
	}
}
