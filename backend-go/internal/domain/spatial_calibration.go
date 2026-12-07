package domain

import (
	"fmt"
	"math"
)

const (
	// MinCalibrationPixelDistance is the minimum pixel length between calibration points A and B.
	MinCalibrationPixelDistance = 10.0
	// MaxCalibrationRealDistanceM is the upper bound for real-world calibration segment distance in meters.
	MaxCalibrationRealDistanceM = 100000.0
)

// ComputeCalibrationScale validates 2-point CAD calibration inputs on intrinsic image pixel space
// and computes pixel_distance_px and scale_m_per_px.
func ComputeCalibrationScale(
	widthPx int,
	heightPx int,
	pointA NormalizedPoint,
	pointB NormalizedPoint,
	realDistanceM float64,
) (SpatialCalibration, error) {
	if widthPx < 1 || widthPx > MaxMapDimensionPx || heightPx < 1 || heightPx > MaxMapDimensionPx {
		return SpatialCalibration{}, NewSpatialError(
			ErrSpatialValidation,
			ErrCodeValidationError,
			422,
			"map image dimensions are out of valid bounds",
			nil,
		)
	}
	if err := ValidateNormalizedPoint(pointA); err != nil {
		return SpatialCalibration{}, err
	}
	if err := ValidateNormalizedPoint(pointB); err != nil {
		return SpatialCalibration{}, err
	}
	if math.IsNaN(realDistanceM) || math.IsInf(realDistanceM, 0) || realDistanceM <= 0 || realDistanceM > MaxCalibrationRealDistanceM {
		return SpatialCalibration{}, NewSpatialError(
			ErrInvalidCalibrationDistance,
			ErrCodeInvalidCalibrationDistance,
			422,
			ErrInvalidCalibrationDistance.Error(),
			nil,
		)
	}

	dxPx := (pointB.XNorm - pointA.XNorm) * float64(widthPx)
	dyPx := (pointB.YNorm - pointA.YNorm) * float64(heightPx)
	pixelDist := math.Hypot(dxPx, dyPx)
	if pixelDist < MinCalibrationPixelDistance {
		return SpatialCalibration{}, NewSpatialError(
			ErrCalibrationPointsTooClose,
			ErrCodeCalibrationPointsTooClose,
			422,
			fmt.Sprintf("calibration points are %.2f px apart; minimum is %.1f px", pixelDist, MinCalibrationPixelDistance),
			map[string]any{
				"pixel_distance_px": pixelDist,
				"min_distance_px":   MinCalibrationPixelDistance,
			},
		)
	}

	scale := realDistanceM / pixelDist
	return SpatialCalibration{
		PointA:          pointA,
		PointB:          pointB,
		PixelDistancePx: pixelDist,
		RealDistanceM:   realDistanceM,
		ScaleMPerPx:     scale,
	}, nil
}

// Compute2DDistanceMeters computes the 2D Euclidean distance in meters between a placed gateway
// and a placed node on the same validly calibrated map.
// Returns nil whenever any of the 4 gates fails:
// 1. Gateway and node are on the same map as m.
// 2. Gateway has non-null valid [0,1] coordinates (PLACED).
// 3. Node has non-null valid [0,1] coordinates (PLACED).
// 4. Map calibration_status == VALID with positive scale_m_per_px and positive image dimensions.
func Compute2DDistanceMeters(m SpatialMap, gw GatewayPlacement, node NodePlacement) *float64 {
	if m.CalibrationStatus != SpatialCalibrationStatusValid || m.Calibration == nil {
		return nil
	}
	if m.Calibration.ScaleMPerPx <= 0 || math.IsNaN(m.Calibration.ScaleMPerPx) || math.IsInf(m.Calibration.ScaleMPerPx, 0) {
		return nil
	}
	if m.ImageWidthPx < 1 || m.ImageHeightPx < 1 {
		return nil
	}

	if m.ID > 0 {
		if gw.MapIDInt != m.ID || node.MapIDInt != m.ID {
			return nil
		}
	} else {
		if m.MapID == "" || gw.MapID != m.MapID || node.MapID != m.MapID {
			return nil
		}
	}

	if gw.XNorm == nil || gw.YNorm == nil || node.XNorm == nil || node.YNorm == nil {
		return nil
	}
	if ValidateNormalizedPoint(NormalizedPoint{XNorm: *gw.XNorm, YNorm: *gw.YNorm}) != nil {
		return nil
	}
	if ValidateNormalizedPoint(NormalizedPoint{XNorm: *node.XNorm, YNorm: *node.YNorm}) != nil {
		return nil
	}

	dxPx := (*node.XNorm - *gw.XNorm) * float64(m.ImageWidthPx)
	dyPx := (*node.YNorm - *gw.YNorm) * float64(m.ImageHeightPx)
	distM := math.Hypot(dxPx, dyPx) * m.Calibration.ScaleMPerPx
	return &distM
}
