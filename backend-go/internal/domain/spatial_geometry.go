package domain

import (
	"fmt"
	"math"
	"sort"
)

const (
	// GeometryEpsilon is the shared deterministic IEEE-754 float64 tolerance across Go and TypeScript.
	GeometryEpsilon = 1e-9
	MinZoneVertices = 3
	MaxZoneVertices = 256
)

// ValidateZonePolygon verifies that a zone polygon has valid vertex count for its kind,
// finite normalized [0,1] coordinates, non-zero edges, positive Shoelace area (> GeometryEpsilon),
// no 180-degree fold-back spikes, and no self-intersections.
// Returns the signed Shoelace area when valid.
func ValidateZonePolygon(kind SpatialZoneKind, vertices []NormalizedPoint) (float64, error) {
	if err := ValidateSpatialZoneKind(kind); err != nil {
		return 0, err
	}
	n := len(vertices)
	if kind == SpatialZoneKindRectangle {
		if n != 4 {
			return 0, NewSpatialError(
				ErrSpatialValidation,
				ErrCodeValidationError,
				422,
				fmt.Sprintf("RECTANGLE zone requires exactly 4 vertices, got %d", n),
				nil,
			)
		}
	} else {
		if n < MinZoneVertices || n > MaxZoneVertices {
			return 0, NewSpatialError(
				ErrSpatialValidation,
				ErrCodeValidationError,
				422,
				fmt.Sprintf("POLYGON zone requires between %d and %d vertices, got %d", MinZoneVertices, MaxZoneVertices, n),
				nil,
			)
		}
	}

	for _, pt := range vertices {
		if err := ValidateNormalizedPoint(pt); err != nil {
			return 0, err
		}
	}

	// Verify non-zero edge lengths and compute signed Shoelace area.
	var signedArea2 float64
	for i := 0; i < n; i++ {
		a := vertices[i]
		b := vertices[(i+1)%n]
		if math.Hypot(b.XNorm-a.XNorm, b.YNorm-a.YNorm) <= GeometryEpsilon {
			return 0, NewSpatialError(ErrZoneDegenerate, ErrCodeZoneDegenerate, 422, "zone contains duplicate consecutive vertices", nil)
		}
		signedArea2 += a.XNorm*b.YNorm - b.XNorm*a.YNorm
	}
	signedArea := 0.5 * signedArea2

	// Reject fully collinear polygons as degenerate before self-intersection checks.
	if allVerticesCollinear(vertices) {
		return 0, NewSpatialError(ErrZoneDegenerate, ErrCodeZoneDegenerate, 422, ErrZoneDegenerate.Error(), nil)
	}

	// Reject 180-degree fold-back spikes between adjacent edges.
	for i := 0; i < n; i++ {
		prev := vertices[(i+n-1)%n]
		curr := vertices[i]
		next := vertices[(i+1)%n]
		e1x, e1y := curr.XNorm-prev.XNorm, curr.YNorm-prev.YNorm
		e2x, e2y := next.XNorm-curr.XNorm, next.YNorm-curr.YNorm
		l1 := math.Hypot(e1x, e1y)
		l2 := math.Hypot(e2x, e2y)
		crossNorm := (e1x*e2y - e1y*e2x) / (l1 * l2)
		dotNorm := (e1x*e2x + e1y*e2y) / (l1 * l2)
		if math.Abs(crossNorm) <= GeometryEpsilon && dotNorm < 0 {
			return 0, NewSpatialError(ErrZoneSelfIntersecting, ErrCodeZoneSelfIntersecting, 422, ErrZoneSelfIntersecting.Error(), nil)
		}
	}

	// Reject any intersection (crossing, collinear overlap, or endpoint touch) between non-adjacent edges.
	// Checked before the zero-area guard so symmetric bowties (signedArea == 0) report ZONE_SELF_INTERSECTING.
	for i := 0; i < n; i++ {
		a1 := vertices[i]
		a2 := vertices[(i+1)%n]
		for j := i + 2; j < n; j++ {
			if i == 0 && j == n-1 {
				continue
			}
			b1 := vertices[j]
			b2 := vertices[(j+1)%n]
			if segmentsIntersectInclusive(a1, a2, b1, b2, GeometryEpsilon) {
				return 0, NewSpatialError(ErrZoneSelfIntersecting, ErrCodeZoneSelfIntersecting, 422, ErrZoneSelfIntersecting.Error(), nil)
			}
		}
	}

	if math.Abs(signedArea) <= GeometryEpsilon {
		return 0, NewSpatialError(ErrZoneDegenerate, ErrCodeZoneDegenerate, 422, ErrZoneDegenerate.Error(), nil)
	}

	return signedArea, nil
}

func allVerticesCollinear(vertices []NormalizedPoint) bool {
	if len(vertices) < 3 {
		return true
	}
	origin := vertices[0]
	anchor := vertices[1]
	dx := anchor.XNorm - origin.XNorm
	dy := anchor.YNorm - origin.YNorm
	baseLen := math.Hypot(dx, dy)
	if baseLen <= GeometryEpsilon {
		return true
	}
	for i := 2; i < len(vertices); i++ {
		dist := math.Abs(cross2D(dx, dy, vertices[i].XNorm-origin.XNorm, vertices[i].YNorm-origin.YNorm)) / baseLen
		if dist > GeometryEpsilon {
			return false
		}
	}
	return true
}

// PolygonsOverlapArea returns true iff two simple polygons have strictly positive
// interior intersection area (Area(int(P) ∩ int(Q)) > 0).
// Adjacent polygons touching solely along a shared edge or corner return false.
func PolygonsOverlapArea(p, q []NormalizedPoint) bool {
	if len(p) < MinZoneVertices || len(q) < MinZoneVertices {
		return false
	}

	pMinX, pMinY, pMaxX, pMaxY := polygonBounds(p)
	qMinX, qMinY, qMaxX, qMaxY := polygonBounds(q)
	if pMaxX <= qMinX+GeometryEpsilon || qMaxX <= pMinX+GeometryEpsilon ||
		pMaxY <= qMinY+GeometryEpsilon || qMaxY <= pMinY+GeometryEpsilon {
		return false
	}

	// 1. Proper transverse interior crossing between any edge pair implies positive-area overlap.
	for i := 0; i < len(p); i++ {
		a := p[i]
		b := p[(i+1)%len(p)]
		for j := 0; j < len(q); j++ {
			c := q[j]
			d := q[(j+1)%len(q)]
			if segmentsProperCross(a, b, c, d, GeometryEpsilon) {
				return true
			}
		}
	}

	// 2. Subdivide each edge of P at all touch parameters from Q and test midpoints strictly inside Q.
	if anyEdgeSubsegmentStrictlyInside(p, q) {
		return true
	}

	// 3. Symmetrically subdivide each edge of Q at all touch parameters from P and test midpoints inside P.
	if anyEdgeSubsegmentStrictlyInside(q, p) {
		return true
	}

	// 4. Ear-clipping interior point check catches P == Q and boundary-inscribed containment.
	if interiorP, ok := findStrictInteriorPoint(p); ok && PointInPolygonStrict(interiorP, q) {
		return true
	}
	if interiorQ, ok := findStrictInteriorPoint(q); ok && PointInPolygonStrict(interiorQ, p) {
		return true
	}

	return false
}

// PointInOrOnPolygon returns true when pt lies inside the polygon or within GeometryEpsilon of any edge.
func PointInOrOnPolygon(pt NormalizedPoint, vertices []NormalizedPoint) bool {
	n := len(vertices)
	if n < MinZoneVertices {
		return false
	}
	for i := 0; i < n; i++ {
		if pointToSegmentDistance(pt, vertices[i], vertices[(i+1)%n]) <= GeometryEpsilon {
			return true
		}
	}
	return rayCastInside(pt, vertices)
}

// PointInPolygonStrict returns true iff pt lies strictly inside the polygon (more than GeometryEpsilon from edges).
func PointInPolygonStrict(pt NormalizedPoint, vertices []NormalizedPoint) bool {
	n := len(vertices)
	if n < MinZoneVertices {
		return false
	}
	for i := 0; i < n; i++ {
		if pointToSegmentDistance(pt, vertices[i], vertices[(i+1)%n]) <= GeometryEpsilon {
			return false
		}
	}
	return rayCastInside(pt, vertices)
}

// ResolveContainingZoneID deterministically resolves the single containing zone for pt
// using boundary-inclusive Point-in-Polygon with ascending zone ID tie-breaking (0..1 invariant).
func ResolveContainingZoneID(pt NormalizedPoint, zones []SpatialZone) *int64 {
	if len(zones) == 0 {
		return nil
	}
	var bestID int64
	found := false
	for i := range zones {
		z := &zones[i]
		if !PointInOrOnPolygon(pt, z.Vertices) {
			continue
		}
		if !found || z.ID < bestID {
			bestID = z.ID
			found = true
		}
	}
	if !found {
		return nil
	}
	res := bestID
	return &res
}

func rayCastInside(pt NormalizedPoint, vertices []NormalizedPoint) bool {
	inside := false
	n := len(vertices)
	for i, j := 0, n-1; i < n; j, i = i, i+1 {
		vi := vertices[i]
		vj := vertices[j]
		if (vi.YNorm > pt.YNorm) != (vj.YNorm > pt.YNorm) {
			intersectX := (vj.XNorm-vi.XNorm)*(pt.YNorm-vi.YNorm)/(vj.YNorm-vi.YNorm) + vi.XNorm
			if pt.XNorm < intersectX {
				inside = !inside
			}
		}
	}
	return inside
}

func polygonBounds(pts []NormalizedPoint) (minX, minY, maxX, maxY float64) {
	minX, maxX = pts[0].XNorm, pts[0].XNorm
	minY, maxY = pts[0].YNorm, pts[0].YNorm
	for _, pt := range pts[1:] {
		if pt.XNorm < minX {
			minX = pt.XNorm
		}
		if pt.XNorm > maxX {
			maxX = pt.XNorm
		}
		if pt.YNorm < minY {
			minY = pt.YNorm
		}
		if pt.YNorm > maxY {
			maxY = pt.YNorm
		}
	}
	return minX, minY, maxX, maxY
}

func cross2D(ax, ay, bx, by float64) float64 {
	return ax*by - ay*bx
}

func pointToSegmentDistance(p, a, b NormalizedPoint) float64 {
	abx := b.XNorm - a.XNorm
	aby := b.YNorm - a.YNorm
	lenSq := abx*abx + aby*aby
	if lenSq <= GeometryEpsilon*GeometryEpsilon {
		return math.Hypot(p.XNorm-a.XNorm, p.YNorm-a.YNorm)
	}
	t := ((p.XNorm-a.XNorm)*abx + (p.YNorm-a.YNorm)*aby) / lenSq
	if t < 0 {
		t = 0
	} else if t > 1 {
		t = 1
	}
	projX := a.XNorm + t*abx
	projY := a.YNorm + t*aby
	return math.Hypot(p.XNorm-projX, p.YNorm-projY)
}

func segmentsProperCross(a, b, c, d NormalizedPoint, eps float64) bool {
	rx, ry := b.XNorm-a.XNorm, b.YNorm-a.YNorm
	sx, sy := d.XNorm-c.XNorm, d.YNorm-c.YNorm
	rLen := math.Hypot(rx, ry)
	sLen := math.Hypot(sx, sy)
	if rLen <= eps || sLen <= eps {
		return false
	}
	denom := cross2D(rx, ry, sx, sy)
	if math.Abs(denom) <= eps*rLen*sLen {
		return false
	}
	qpx, qpy := c.XNorm-a.XNorm, c.YNorm-a.YNorm
	t := cross2D(qpx, qpy, sx, sy) / denom
	u := cross2D(qpx, qpy, rx, ry) / denom
	return t > eps && t < 1.0-eps && u > eps && u < 1.0-eps
}

func segmentsIntersectInclusive(a, b, c, d NormalizedPoint, eps float64) bool {
	if math.Max(a.XNorm, b.XNorm) < math.Min(c.XNorm, d.XNorm)-eps ||
		math.Max(c.XNorm, d.XNorm) < math.Min(a.XNorm, b.XNorm)-eps ||
		math.Max(a.YNorm, b.YNorm) < math.Min(c.YNorm, d.YNorm)-eps ||
		math.Max(c.YNorm, d.YNorm) < math.Min(a.YNorm, b.YNorm)-eps {
		return false
	}

	if pointToSegmentDistance(a, c, d) <= eps ||
		pointToSegmentDistance(b, c, d) <= eps ||
		pointToSegmentDistance(c, a, b) <= eps ||
		pointToSegmentDistance(d, a, b) <= eps {
		return true
	}

	return segmentsProperCross(a, b, c, d, eps)
}

func anyEdgeSubsegmentStrictlyInside(src, target []NormalizedPoint) bool {
	for i := 0; i < len(src); i++ {
		a := src[i]
		b := src[(i+1)%len(src)]
		rx, ry := b.XNorm-a.XNorm, b.YNorm-a.YNorm
		rLenSq := rx*rx + ry*ry
		if rLenSq <= GeometryEpsilon*GeometryEpsilon {
			continue
		}
		rLen := math.Sqrt(rLenSq)
		ts := []float64{0.0, 1.0}

		for j := 0; j < len(target); j++ {
			c := target[j]
			d := target[(j+1)%len(target)]

			// Vertex c lying on segment (a, b).
			if pointToSegmentDistance(c, a, b) <= GeometryEpsilon {
				t := ((c.XNorm-a.XNorm)*rx + (c.YNorm-a.YNorm)*ry) / rLenSq
				if t > GeometryEpsilon && t < 1.0-GeometryEpsilon {
					ts = append(ts, t)
				}
			}

			// Edge-edge intersection parameter t along (a, b).
			sx, sy := d.XNorm-c.XNorm, d.YNorm-c.YNorm
			sLen := math.Hypot(sx, sy)
			if sLen <= GeometryEpsilon {
				continue
			}
			denom := cross2D(rx, ry, sx, sy)
			if math.Abs(denom) > GeometryEpsilon*rLen*sLen {
				qpx, qpy := c.XNorm-a.XNorm, c.YNorm-a.YNorm
				t := cross2D(qpx, qpy, sx, sy) / denom
				u := cross2D(qpx, qpy, rx, ry) / denom
				if t > GeometryEpsilon && t < 1.0-GeometryEpsilon &&
					u >= -GeometryEpsilon && u <= 1.0+GeometryEpsilon {
					ts = append(ts, t)
				}
			}
		}

		sort.Float64s(ts)
		for k := 0; k+1 < len(ts); k++ {
			if ts[k+1]-ts[k] <= GeometryEpsilon {
				continue
			}
			tMid := 0.5 * (ts[k] + ts[k+1])
			mid := NormalizedPoint{
				XNorm: a.XNorm + tMid*rx,
				YNorm: a.YNorm + tMid*ry,
			}
			if PointInPolygonStrict(mid, target) {
				return true
			}
		}
	}
	return false
}

// findStrictInteriorPoint extracts a strictly interior point of a simple polygon using
// ear-triangle selection (guaranteed to exist for every simple polygon with n >= 3).
func findStrictInteriorPoint(vertices []NormalizedPoint) (NormalizedPoint, bool) {
	n := len(vertices)
	if n < MinZoneVertices {
		return NormalizedPoint{}, false
	}

	// Copy vertices oriented CCW (positive signed area).
	pts := make([]NormalizedPoint, n)
	copy(pts, vertices)
	var area2 float64
	for i := 0; i < n; i++ {
		a := pts[i]
		b := pts[(i+1)%n]
		area2 += a.XNorm*b.YNorm - b.XNorm*a.YNorm
	}
	if area2 < 0 {
		for l, r := 0, n-1; l < r; l, r = l+1, r-1 {
			pts[l], pts[r] = pts[r], pts[l]
		}
	}

	for i := 0; i < n; i++ {
		prev := pts[(i+n-1)%n]
		curr := pts[i]
		next := pts[(i+1)%n]
		// Convex ear in CCW orientation has positive cross product.
		orient := cross2D(curr.XNorm-prev.XNorm, curr.YNorm-prev.YNorm, next.XNorm-curr.XNorm, next.YNorm-curr.YNorm)
		if orient <= GeometryEpsilon*GeometryEpsilon {
			continue
		}
		isEar := true
		for j := 0; j < n; j++ {
			if j == (i+n-1)%n || j == i || j == (i+1)%n {
				continue
			}
			if pointInTriangleInclusive(pts[j], prev, curr, next) {
				isEar = false
				break
			}
		}
		if !isEar {
			continue
		}
		centroid := NormalizedPoint{
			XNorm: (prev.XNorm + curr.XNorm + next.XNorm) / 3.0,
			YNorm: (prev.YNorm + curr.YNorm + next.YNorm) / 3.0,
		}
		if PointInPolygonStrict(centroid, vertices) {
			return centroid, true
		}
	}

	return NormalizedPoint{}, false
}

func pointInTriangleInclusive(p, a, b, c NormalizedPoint) bool {
	c1 := cross2D(b.XNorm-a.XNorm, b.YNorm-a.YNorm, p.XNorm-a.XNorm, p.YNorm-a.YNorm)
	c2 := cross2D(c.XNorm-b.XNorm, c.YNorm-b.YNorm, p.XNorm-b.XNorm, p.YNorm-b.YNorm)
	c3 := cross2D(a.XNorm-c.XNorm, a.YNorm-c.YNorm, p.XNorm-c.XNorm, p.YNorm-c.YNorm)
	return c1 >= -GeometryEpsilon && c2 >= -GeometryEpsilon && c3 >= -GeometryEpsilon
}
