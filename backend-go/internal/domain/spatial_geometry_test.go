package domain

import (
	"errors"
	"math"
	"testing"
)

func rectPoly(x1, y1, x2, y2 float64) []NormalizedPoint {
	return []NormalizedPoint{
		{XNorm: x1, YNorm: y1},
		{XNorm: x2, YNorm: y1},
		{XNorm: x2, YNorm: y2},
		{XNorm: x1, YNorm: y2},
	}
}

func TestValidateZonePolygon(t *testing.T) {
	tooMany := make([]NormalizedPoint, 257)
	for i := range tooMany {
		angle := 2.0 * math.Pi * float64(i) / float64(len(tooMany))
		tooMany[i] = NormalizedPoint{
			XNorm: 0.5 + 0.4*math.Cos(angle),
			YNorm: 0.5 + 0.4*math.Sin(angle),
		}
	}

	maxAllowed := make([]NormalizedPoint, 256)
	for i := range maxAllowed {
		angle := 2.0 * math.Pi * float64(i) / float64(len(maxAllowed))
		maxAllowed[i] = NormalizedPoint{
			XNorm: 0.5 + 0.4*math.Cos(angle),
			YNorm: 0.5 + 0.4*math.Sin(angle),
		}
	}

	tests := []struct {
		name     string
		kind     SpatialZoneKind
		vertices []NormalizedPoint
		wantErr  error
	}{
		{
			name:     "valid rectangle",
			kind:     SpatialZoneKindRectangle,
			vertices: rectPoly(0.1, 0.1, 0.5, 0.5),
		},
		{
			name: "valid concave L-shape polygon",
			kind: SpatialZoneKindPolygon,
			vertices: []NormalizedPoint{
				{0.1, 0.1}, {0.5, 0.1}, {0.5, 0.3},
				{0.3, 0.3}, {0.3, 0.6}, {0.1, 0.6},
			},
		},
		{
			name:     "valid 256-vertex polygon",
			kind:     SpatialZoneKindPolygon,
			vertices: maxAllowed,
		},
		{
			name:     "rectangle with 3 vertices rejected",
			kind:     SpatialZoneKindRectangle,
			vertices: []NormalizedPoint{{0.1, 0.1}, {0.5, 0.1}, {0.5, 0.5}},
			wantErr:  ErrSpatialValidation,
		},
		{
			name:     "polygon with 2 vertices rejected",
			kind:     SpatialZoneKindPolygon,
			vertices: []NormalizedPoint{{0.1, 0.1}, {0.5, 0.5}},
			wantErr:  ErrSpatialValidation,
		},
		{
			name:     "polygon with 257 vertices rejected",
			kind:     SpatialZoneKindPolygon,
			vertices: tooMany,
			wantErr:  ErrSpatialValidation,
		},
		{
			name:     "out of range coordinate rejected",
			kind:     SpatialZoneKindRectangle,
			vertices: rectPoly(-0.01, 0.1, 0.5, 0.5),
			wantErr:  ErrCoordinateOutOfRange,
		},
		{
			name:     "NaN coordinate rejected",
			kind:     SpatialZoneKindPolygon,
			vertices: []NormalizedPoint{{math.NaN(), 0.1}, {0.5, 0.1}, {0.5, 0.5}},
			wantErr:  ErrCoordinateOutOfRange,
		},
		{
			name:     "collinear zero-area polygon rejected",
			kind:     SpatialZoneKindPolygon,
			vertices: []NormalizedPoint{{0.1, 0.1}, {0.3, 0.3}, {0.5, 0.5}},
			wantErr:  ErrZoneDegenerate,
		},
		{
			name:     "duplicate consecutive vertex rejected",
			kind:     SpatialZoneKindPolygon,
			vertices: []NormalizedPoint{{0.1, 0.1}, {0.1, 0.1}, {0.5, 0.1}, {0.5, 0.5}},
			wantErr:  ErrZoneDegenerate,
		},
		{
			name:     "bowtie self-intersecting polygon rejected",
			kind:     SpatialZoneKindPolygon,
			vertices: []NormalizedPoint{{0.1, 0.1}, {0.5, 0.5}, {0.5, 0.1}, {0.1, 0.5}},
			wantErr:  ErrZoneSelfIntersecting,
		},
		{
			name: "180-degree fold-back spike rejected",
			kind: SpatialZoneKindPolygon,
			vertices: []NormalizedPoint{
				{0.1, 0.1}, {0.5, 0.1}, {0.7, 0.1}, {0.5, 0.1}, {0.5, 0.5}, {0.1, 0.5},
			},
			wantErr: ErrZoneSelfIntersecting,
		},
		{
			name: "non-adjacent vertex touching edge (pinched polygon) rejected",
			kind: SpatialZoneKindPolygon,
			vertices: []NormalizedPoint{
				{0.1, 0.1}, {0.5, 0.1}, {0.5, 0.5}, {0.3, 0.1}, {0.1, 0.5},
			},
			wantErr: ErrZoneSelfIntersecting,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			area, err := ValidateZonePolygon(tc.kind, tc.vertices)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("got err=%v, want %v", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected err: %v", err)
			}
			if math.Abs(area) <= GeometryEpsilon {
				t.Fatalf("expected positive area, got %v", area)
			}
		})
	}
}

func TestPolygonsOverlapArea(t *testing.T) {
	cShape := []NormalizedPoint{
		{0.1, 0.1}, {0.6, 0.1}, {0.6, 0.25},
		{0.25, 0.25}, {0.25, 0.45}, {0.6, 0.45},
		{0.6, 0.6}, {0.1, 0.6},
	}

	tests := []struct {
		name string
		p, q []NormalizedPoint
		want bool
	}{
		{
			name: "disjoint rectangles",
			p:    rectPoly(0.0, 0.0, 0.2, 0.2),
			q:    rectPoly(0.4, 0.4, 0.6, 0.6),
			want: false,
		},
		{
			name: "adjacent edge-sharing rectangles allowed (area = 0)",
			p:    rectPoly(0.1, 0.1, 0.4, 0.5),
			q:    rectPoly(0.4, 0.1, 0.7, 0.5),
			want: false,
		},
		{
			name: "corner-touching rectangles allowed (area = 0)",
			p:    rectPoly(0.1, 0.1, 0.4, 0.4),
			q:    rectPoly(0.4, 0.4, 0.7, 0.7),
			want: false,
		},
		{
			name: "adjacent triangles sharing diagonal edge allowed",
			p:    []NormalizedPoint{{0.1, 0.1}, {0.5, 0.1}, {0.5, 0.5}},
			q:    []NormalizedPoint{{0.1, 0.1}, {0.5, 0.5}, {0.1, 0.5}},
			want: false,
		},
		{
			name: "rectangle snugly filling concave C-shape cavity allowed (area = 0)",
			p:    cShape,
			q:    rectPoly(0.25, 0.25, 0.6, 0.45),
			want: false,
		},
		{
			name: "plus-shaped crossing rectangles overlap (no vertex inside other)",
			p:    rectPoly(0.2, 0.4, 0.8, 0.6),
			q:    rectPoly(0.4, 0.2, 0.6, 0.8),
			want: true,
		},
		{
			name: "identical rectangles overlap",
			p:    rectPoly(0.1, 0.1, 0.5, 0.5),
			q:    rectPoly(0.1, 0.1, 0.5, 0.5),
			want: true,
		},
		{
			name: "contained rectangle overlaps",
			p:    rectPoly(0.1, 0.1, 0.8, 0.8),
			q:    rectPoly(0.2, 0.2, 0.4, 0.4),
			want: true,
		},
		{
			name: "inscribed diamond touching all 4 edges overlaps",
			p:    rectPoly(0.1, 0.1, 0.5, 0.5),
			q:    []NormalizedPoint{{0.3, 0.1}, {0.5, 0.3}, {0.3, 0.5}, {0.1, 0.3}},
			want: true,
		},
		{
			name: "partial corner overlap",
			p:    rectPoly(0.1, 0.1, 0.5, 0.5),
			q:    rectPoly(0.4, 0.4, 0.8, 0.8),
			want: true,
		},
		{
			name: "rectangle encroaching concave C-shape arm overlaps",
			p:    cShape,
			q:    rectPoly(0.2, 0.2, 0.6, 0.45),
			want: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := PolygonsOverlapArea(tc.p, tc.q); got != tc.want {
				t.Fatalf("PolygonsOverlapArea(P, Q) = %v, want %v", got, tc.want)
			}
			if got := PolygonsOverlapArea(tc.q, tc.p); got != tc.want {
				t.Fatalf("PolygonsOverlapArea(Q, P) = %v, want %v (symmetry violated)", got, tc.want)
			}
		})
	}
}

func TestPointInOrOnPolygonAndDeterministicZoneTieBreak(t *testing.T) {
	zoneLow := SpatialZone{
		ID:       10,
		ZoneID:   "10",
		Vertices: rectPoly(0.1, 0.1, 0.5, 0.5),
	}
	zoneHigh := SpatialZone{
		ID:       25,
		ZoneID:   "25",
		Vertices: rectPoly(0.5, 0.1, 0.9, 0.5),
	}

	// Pass unsorted slice to prove deterministic ascending ID tie-break regardless of slice order.
	zones := []SpatialZone{zoneHigh, zoneLow}

	// Interior of low zone.
	got := ResolveContainingZoneID(NormalizedPoint{0.25, 0.25}, zones)
	if got == nil || *got != 10 {
		t.Fatalf("expected zone 10, got %v", got)
	}

	// Interior of high zone.
	got = ResolveContainingZoneID(NormalizedPoint{0.75, 0.25}, zones)
	if got == nil || *got != 25 {
		t.Fatalf("expected zone 25, got %v", got)
	}

	// Shared boundary edge x=0.5 -> must deterministically resolve to lowest ID (10).
	got = ResolveContainingZoneID(NormalizedPoint{0.5, 0.3}, zones)
	if got == nil || *got != 10 {
		t.Fatalf("shared edge tie-break expected lowest ID 10, got %v", got)
	}

	// Shared corner vertex (0.5, 0.1) -> must deterministically resolve to lowest ID (10).
	got = ResolveContainingZoneID(NormalizedPoint{0.5, 0.1}, zones)
	if got == nil || *got != 10 {
		t.Fatalf("shared corner tie-break expected lowest ID 10, got %v", got)
	}

	// Outer boundary of high zone -> resolves to 25.
	got = ResolveContainingZoneID(NormalizedPoint{0.9, 0.3}, zones)
	if got == nil || *got != 25 {
		t.Fatalf("outer edge of zone 25 expected 25, got %v", got)
	}

	// Outside all zones -> nil.
	got = ResolveContainingZoneID(NormalizedPoint{0.95, 0.95}, zones)
	if got != nil {
		t.Fatalf("outside point expected nil, got %d", *got)
	}
}
