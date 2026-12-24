// Package meshpatch compiles human fix operations into rectangular navigation
// mesh overlays and rebuilt cave meshes.
package meshpatch

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"math"
	"strconv"
	"strings"

	"github.com/turkerdev/osnav/meshbake"
	"github.com/turkerdev/osnav/navmesh"
	"github.com/turkerdev/osnav/osmesh"
	"github.com/turkerdev/osnav/patch"
)

type ChunkOverlay struct {
	Fx      int      `json:"fx"`
	Fy      int      `json:"fy"`
	Cells   []uint16 `json:"cells"`
	Portals []uint16 `json:"portals"`
}

type ManualNodeOverlay struct {
	ID    string  `json:"id"`
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Z     float64 `json:"z,omitempty"`
	Layer int     `json:"layer,omitempty"`
}

type ManualPoint struct {
	ID     string  `json:"id,omitempty"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Z      float64 `json:"z,omitempty"`
	Layer  int     `json:"layer,omitempty"`
	Manual bool    `json:"manual,omitempty"`
}

type ManualEdgeOverlay struct {
	A ManualPoint `json:"a"`
	B ManualPoint `json:"b"`
}

type ManualOverlay struct {
	Nodes []ManualNodeOverlay `json:"nodes"`
	Edges []ManualEdgeOverlay `json:"edges"`
}

type WorldOverlay struct {
	Chunks       []ChunkOverlay `json:"chunks"`
	CrossPortals []uint16       `json:"crossPortals"`
	Manual       ManualOverlay  `json:"manual"`
}

type CaveOverlay struct {
	Data       []byte        `json:"data"`
	Compressed bool          `json:"compressed"`
	Manual     ManualOverlay `json:"manual"`
}

type shape struct {
	isPoly bool
	x, y   float64
	radius float64
	points [][2]float64
	minX   float64
	minY   float64
	maxX   float64
	maxY   float64
}

type area struct {
	x, y, radius float64
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

func normalizeShapes(ops []patch.Op) []shape {
	return normalizeShapesOf(ops, "addObstacle")
}

func normalizeShapesOf(ops []patch.Op, opName string) []shape {
	var out []shape
	for _, op := range ops {
		if op.Op != opName {
			continue
		}
		if len(op.Points) > 0 {
			pts := make([][2]float64, 0, len(op.Points))
			for _, p := range op.Points {
				if !finite(p[0]) || !finite(p[1]) {
					pts = pts[:0]
					break
				}
				if len(pts) > 0 {
					last := pts[len(pts)-1]
					if math.Hypot(last[0]-p[0], last[1]-p[1]) <= 1e-9 {
						continue
					}
				}
				pts = append(pts, p)
			}
			if len(pts) > 1 {
				first, last := pts[0], pts[len(pts)-1]
				if math.Hypot(first[0]-last[0], first[1]-last[1]) <= 1e-9 {
					pts = pts[:len(pts)-1]
				}
			}
			if len(pts) >= 3 {
				area2 := 0.0
				for i := range pts {
					a, b := pts[i], pts[(i+1)%len(pts)]
					area2 += a[0]*b[1] - b[0]*a[1]
				}
				if math.Abs(area2) > 1e-6 {
					sh := shape{isPoly: true, points: pts, minX: math.Inf(1), minY: math.Inf(1), maxX: math.Inf(-1), maxY: math.Inf(-1)}
					for _, p := range pts {
						sh.minX = math.Min(sh.minX, p[0])
						sh.maxX = math.Max(sh.maxX, p[0])
						sh.minY = math.Min(sh.minY, p[1])
						sh.maxY = math.Max(sh.maxY, p[1])
					}
					out = append(out, sh)
				}
			}
			continue
		}
		if finite(op.X) && finite(op.Y) && op.Radius > 0 {
			out = append(out, shape{
				x: op.X, y: op.Y, radius: op.Radius,
				minX: op.X - op.Radius, maxX: op.X + op.Radius,
				minY: op.Y - op.Radius, maxY: op.Y + op.Radius,
			})
		}
	}
	return out
}

func pointInPolygon(pts [][2]float64, x, y float64) bool {
	inside := false
	for i, j := 0, len(pts)-1; i < len(pts); j, i = i, i+1 {
		a, b := pts[i], pts[j]
		if (a[1] > y) != (b[1] > y) && x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0] {
			inside = !inside
		}
	}
	return inside
}

func distToSegment(px, py, ax, ay, bx, by float64) float64 {
	dx, dy := bx-ax, by-ay
	len2 := dx*dx + dy*dy
	t := 0.0
	if len2 > 0 {
		t = math.Max(0, math.Min(1, ((px-ax)*dx+(py-ay)*dy)/len2))
	}
	return math.Hypot(px-(ax+dx*t), py-(ay+dy*t))
}

func shapeDistance(o shape, x, y float64) float64 {
	if o.isPoly {
		if pointInPolygon(o.points, x, y) {
			return 0
		}
		best := math.Inf(1)
		for i := range o.points {
			a := o.points[i]
			b := o.points[(i+1)%len(o.points)]
			d := distToSegment(x, y, a[0], a[1], b[0], b[1])
			if d < best {
				best = d
			}
		}
		return best
	}
	return math.Max(0, math.Hypot(x-o.x, y-o.y)-o.radius)
}

func shapeHits(o shape, x, y, clearance float64) bool {
	if o.isPoly {
		if pointInPolygon(o.points, x, y) {
			return true
		}
	} else if math.Hypot(x-o.x, y-o.y) < o.radius {
		return true
	}
	if clearance <= 0 {
		return false
	}
	return shapeDistance(o, x, y) < clearance
}

func parseHexKey(key string) (q, r float64, ok bool) {
	// Accept optional fN: layer prefix, ignored here.
	if strings.HasPrefix(key, "f") {
		if i := strings.IndexByte(key, ':'); i > 1 {
			key = key[i+1:]
		}
	}
	if !strings.HasPrefix(key, "h:") {
		return 0, 0, false
	}
	parts := strings.Split(key, ":")
	if len(parts) != 3 {
		return 0, 0, false
	}
	qv, err1 := strconv.Atoi(parts[1])
	rv, err2 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil {
		return 0, 0, false
	}
	return float64(qv), float64(rv), true
}

func keyLayer(key string) (int, bool) {
	if strings.HasPrefix(key, "f") {
		if i := strings.IndexByte(key, ':'); i > 1 {
			if n, err := strconv.Atoi(key[1:i]); err == nil {
				return n, true
			}
		}
	}
	return 0, false
}

func meshCellKey(key string) (cx, cy int, ok bool) {
	if !strings.HasPrefix(key, "m:") {
		return 0, 0, false
	}
	parts := strings.Split(key, ":")
	if len(parts) != 3 {
		return 0, 0, false
	}
	x, err1 := strconv.Atoi(parts[1])
	y, err2 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil {
		return 0, 0, false
	}
	return x, y, true
}

func caveMeshCellKey(key string) (layer, fx, fy int, ok bool) {
	if !strings.HasPrefix(key, "m:") {
		return 0, 0, 0, false
	}
	parts := strings.Split(key, ":")
	if len(parts) != 4 {
		return 0, 0, 0, false
	}
	l, err0 := strconv.Atoi(parts[1])
	x, err1 := strconv.Atoi(parts[2])
	y, err2 := strconv.Atoi(parts[3])
	if err0 != nil || err1 != nil || err2 != nil {
		return 0, 0, 0, false
	}
	return l, x, y, true
}

func parseCoordKey(key string, layer int) (x, y float64, ok bool) {
	parts := strings.Split(key, ":")
	if len(parts) == 3 && parts[0] == "p" {
		x, err1 := strconv.ParseFloat(parts[1], 64)
		y, err2 := strconv.ParseFloat(parts[2], 64)
		if err1 == nil && err2 == nil {
			return x, y, true
		}
	}
	if len(parts) == 4 && parts[0] == "p" {
		li, err0 := strconv.Atoi(parts[1])
		x, err1 := strconv.ParseFloat(parts[2], 64)
		y, err2 := strconv.ParseFloat(parts[3], 64)
		if err0 == nil && err1 == nil && err2 == nil && li == layer {
			return x, y, true
		}
	}
	return 0, 0, false
}

type cutSeg struct {
	layer          int
	x1, y1, x2, y2 float64
}

func parseCuts(ops []patch.Op) []cutSeg {
	var out []cutSeg
	for _, op := range ops {
		if op.Op != "cutPortal" || len(op.Points) < 2 {
			continue
		}
		a, b := op.Points[0], op.Points[1]
		if !finite(a[0]) || !finite(a[1]) || !finite(b[0]) || !finite(b[1]) {
			continue
		}
		layer := -1
		if op.Layer != nil {
			layer = *op.Layer
		}
		out = append(out, cutSeg{layer: layer, x1: a[0], y1: a[1], x2: b[0], y2: b[1]})
	}
	return out
}

func segmentsMatch(ax, ay, bx, by, cx, cy, dx, dy float64) bool {
	const eps = 0.01
	d1 := math.Hypot(ax-cx, ay-cy) + math.Hypot(bx-dx, by-dy)
	d2 := math.Hypot(ax-dx, ay-dy) + math.Hypot(bx-cx, by-cy)
	return d1 < eps || d2 < eps
}

func portalSegmentRects(a, b navmesh.Rect) (x1, y1, x2, y2 float64) {
	ax0, ay0, ax1, ay1 := float64(a.X0)*2, float64(a.Y0)*2, float64(a.X1)*2, float64(a.Y1)*2
	bx0, by0, bx1, by1 := float64(b.X0)*2, float64(b.Y0)*2, float64(b.X1)*2, float64(b.Y1)*2
	if ax1 == bx0 || bx1 == ax0 {
		x := math.Max(ax0, bx0)
		return x, math.Max(ay0, by0), x, math.Min(ay1, by1)
	}
	y := math.Max(ay0, by0)
	return math.Max(ax0, bx0), y, math.Min(ax1, bx1), y
}

func segCut(seg cutSeg, layer int, x1, y1, x2, y2 float64) bool {
	if seg.layer >= 0 && seg.layer != layer {
		return false
	}
	return segmentsMatch(seg.x1, seg.y1, seg.x2, seg.y2, x1, y1, x2, y2)
}

func filterPortalCuts(cells []navmesh.Rect, portals []navmesh.Pair, cuts []cutSeg, layer int) []navmesh.Pair {
	if len(cuts) == 0 {
		return portals
	}
	out := portals[:0]
	for _, p := range portals {
		if int(p.A) >= len(cells) || int(p.B) >= len(cells) {
			continue
		}
		x1, y1, x2, y2 := portalSegmentRects(cells[p.A], cells[p.B])
		cut := false
		for _, cs := range cuts {
			if segCut(cs, layer, x1, y1, x2, y2) {
				cut = true
				break
			}
		}
		if !cut {
			out = append(out, p)
		}
	}
	return out
}

func worldHexPoint(key string) (x, y float64, ok bool) {
	q, r, ok := parseHexKey(key)
	if !ok {
		return 0, 0, false
	}
	return 5 * (q + r/2), 5 * math.Sqrt(3) / 2 * r, true
}

func caveHexPoint(key string) (x, y float64, ok bool) {
	q, r, ok := parseHexKey(key)
	if !ok {
		return 0, 0, false
	}
	return 3 * (q + r/2), 3 * math.Sqrt(3) / 2 * r, true
}

func jsRound2(v float64) float64 {
	if v == 0 {
		return v
	}
	scaled := v * 100
	if scaled < 0 && scaled >= -0.5 {
		return math.Copysign(0, -1)
	}
	return math.Floor(scaled+0.5) / 100
}

type worldBlocker struct {
	clearance  float64
	blocked    map[[2]int]bool
	areas      []area
	shapes     []shape
	openShapes []shape
}

func (b *worldBlocker) hitCell(cx, cy int) bool {
	if b == nil {
		return false
	}
	if b.blocked[[2]int{cx, cy}] {
		return true
	}
	x := (float64(cx) + 0.5) * 2
	y := (float64(cy) + 0.5) * 2
	for _, a := range b.areas {
		if math.Hypot(x-a.x, y-a.y) <= a.radius+1e-9 {
			return true
		}
	}
	for _, sh := range b.shapes {
		if x < sh.minX-b.clearance-1 || x > sh.maxX+b.clearance+1 ||
			y < sh.minY-b.clearance-1 || y > sh.maxY+b.clearance+1 {
			continue
		}
		if shapeHits(sh, x, y, b.clearance) {
			return true
		}
	}
	return false
}

func (b *worldBlocker) openCell(cx, cy int) bool {
	if b == nil || len(b.openShapes) == 0 {
		return false
	}
	x := (float64(cx) + 0.5) * 2
	y := (float64(cy) + 0.5) * 2
	for _, sh := range b.openShapes {
		if x < sh.minX-1 || x > sh.maxX+1 || y < sh.minY-1 || y > sh.maxY+1 {
			continue
		}
		if shapeHits(sh, x, y, 0) {
			return true
		}
	}
	return false
}

func buildWorldBlocker(ops []patch.Op) *worldBlocker {
	b := &worldBlocker{
		clearance:  1,
		blocked:    map[[2]int]bool{},
		shapes:     normalizeShapes(ops),
		openShapes: normalizeShapesOf(ops, "openArea"),
	}
	for _, op := range ops {
		switch op.Op {
		case "blockNode":
			if mx, my, ok := meshCellKey(op.Key); ok {
				b.blocked[[2]int{mx, my}] = true
			} else if x, y, ok := worldHexPoint(op.Key); ok {
				b.blocked[[2]int{int(math.Floor(x / 2)), int(math.Floor(y / 2))}] = true
			}
		case "blockArea":
			if op.Radius > 0 && finite(op.X) && finite(op.Y) {
				b.areas = append(b.areas, area{x: op.X, y: op.Y, radius: op.Radius})
			}
		}
	}
	return b
}

func chunkCellBox(s *meshbake.WorldSource, ch *navmesh.WorldChunk) (x0, y0, x1, y1 int) {
	cc := s.CellCells
	x0, y0 = ch.Fx*cc, ch.Fy*cc
	fx1 := ch.Fx + 4
	if fx1 > s.Manifest.SectorCols {
		fx1 = s.Manifest.SectorCols
	}
	fy1 := ch.Fy + 4
	if fy1 > s.Manifest.SectorRows {
		fy1 = s.Manifest.SectorRows
	}
	return x0, y0, fx1 * cc, fy1 * cc
}

func opBoundsCells(op patch.Op, clearance float64) (ok bool, minX, minY, maxX, maxY int) {
	bounds := func(x0, y0, x1, y1 float64) {
		minX = int(math.Floor(x0/2)) - 1
		minY = int(math.Floor(y0/2)) - 1
		maxX = int(math.Floor(x1/2)) + 1
		maxY = int(math.Floor(y1/2)) + 1
		ok = true
	}
	switch op.Op {
	case "blockNode":
		if mx, my, yes := meshCellKey(op.Key); yes {
			return true, mx, my, mx, my
		}
		x, y, yes := worldHexPoint(op.Key)
		if !yes {
			return false, 0, 0, 0, 0
		}
		cx, cy := int(math.Floor(x/2)), int(math.Floor(y/2))
		return true, cx, cy, cx, cy
	case "cutPortal":
		if len(op.Points) < 2 {
			return false, 0, 0, 0, 0
		}
		a, b := op.Points[0], op.Points[1]
		minX := math.Floor(math.Min(a[0], b[0]) / 2)
		maxX := math.Floor(math.Max(a[0], b[0]) / 2)
		minY := math.Floor(math.Min(a[1], b[1]) / 2)
		maxY := math.Floor(math.Max(a[1], b[1]) / 2)
		return true, int(minX) - 1, int(minY) - 1, int(maxX) + 1, int(maxY) + 1
	case "blockArea":
		if op.Radius <= 0 {
			return false, 0, 0, 0, 0
		}
		bounds(op.X-op.Radius, op.Y-op.Radius, op.X+op.Radius, op.Y+op.Radius)
		return
	case "addObstacle", "openArea":
		shapes := normalizeShapesOf([]patch.Op{op}, op.Op)
		if len(shapes) == 0 {
			return false, 0, 0, 0, 0
		}
		sh := shapes[0]
		bounds(sh.minX-clearance, sh.minY-clearance, sh.maxX+clearance, sh.maxY+clearance)
		return
	}
	return false, 0, 0, 0, 0
}

// CompileWorld compiles world ops into a patch overlay against base, rebuilding
// only affected chunks and returning the updated full mesh as well.
func CompileWorld(ws *meshbake.WorldSource, base *navmesh.WorldMesh, maxSide int, ops []patch.Op) (*WorldOverlay, *navmesh.WorldMesh, error) {
	blocker := buildWorldBlocker(ops)
	cuts := parseCuts(ops)
	affected := map[int]bool{}
	addOpRange := func(op patch.Op) {
		ok, x0, y0, x1, y1 := opBoundsCells(op, blocker.clearance)
		if !ok {
			return
		}
		for i := range base.Chunks {
			bx0, by0, bx1, by1 := chunkCellBox(ws, &base.Chunks[i])
			if x1 < bx0 || x0 >= bx1 || y1 < by0 || y0 >= by1 {
				continue
			}
			affected[i] = true
		}
	}
	for _, op := range ops {
		if op.Op == "blockNode" || op.Op == "blockArea" || op.Op == "addObstacle" || op.Op == "openArea" || op.Op == "cutPortal" {
			addOpRange(op)
		}
	}
	current := make([]navmesh.WorldChunk, len(base.Chunks))
	copy(current, base.Chunks)
	var ovChunks []ChunkOverlay
	for ci := range base.Chunks {
		if !affected[ci] {
			continue
		}
		ch := base.Chunks[ci]
		cx, cy := ch.Fx/4, ch.Fy/4
		rebuilt, _, err := ws.BuildChunkOverrides(cx, cy, maxSide, blocker.hitCell, blocker.openCell)
		if err != nil {
			return nil, nil, err
		}
		rebuilt.Portals = filterPortalCuts(rebuilt.Cells, rebuilt.Portals, cuts, 0)
		current[ci] = rebuilt
		flatCells := make([]uint16, 0, len(rebuilt.Cells)*4)
		for _, r := range rebuilt.Cells {
			flatCells = append(flatCells, r.X0, r.Y0, r.X1, r.Y1)
		}
		flatPortals := make([]uint16, 0, len(rebuilt.Portals)*2)
		for _, p := range rebuilt.Portals {
			if len(rebuilt.Cells) > 0xffff {
				continue
			}
			flatPortals = append(flatPortals, uint16(p.A), uint16(p.B))
		}
		ovChunks = append(ovChunks, ChunkOverlay{
			Fx: ch.Fx, Fy: ch.Fy, Cells: flatCells, Portals: flatPortals,
		})
	}
	// Recompute cross portals for the current full chunk list.
	cross := ws.CrossPortals(current)
	if len(cuts) > 0 {
		filtered := cross[:0]
		for _, cp := range cross {
			ca := current[cp.ChunkA]
			cb := current[cp.ChunkB]
			if int(cp.CellA) >= len(ca.Cells) || int(cp.CellB) >= len(cb.Cells) {
				continue
			}
			x1, y1, x2, y2 := portalSegmentRects(ca.Cells[cp.CellA], cb.Cells[cp.CellB])
			cut := false
			for _, cs := range cuts {
				if segCut(cs, 0, x1, y1, x2, y2) {
					cut = true
					break
				}
			}
			if !cut {
				filtered = append(filtered, cp)
			}
		}
		cross = filtered
	}
	flatCross := make([]uint16, 0, len(cross)*4)
	for _, cp := range cross {
		flatCross = append(flatCross, cp.ChunkA, cp.CellA, cp.ChunkB, cp.CellB)
	}
	manual := compileWorldManual(ops)
	if manual.Nodes == nil {
		manual.Nodes = []ManualNodeOverlay{}
	}
	if manual.Edges == nil {
		manual.Edges = []ManualEdgeOverlay{}
	}
	if ovChunks == nil {
		ovChunks = []ChunkOverlay{}
	}
	overlay := &WorldOverlay{Chunks: ovChunks, CrossPortals: flatCross, Manual: manual}
	return overlay, &navmesh.WorldMesh{Chunks: current, CrossPortal: cross}, nil
}

func compileWorldManual(ops []patch.Op) ManualOverlay {
	var out ManualOverlay
	nodeById := map[string]ManualNodeOverlay{}
	for _, op := range ops {
		if op.Op != "addNode" || op.ID == "" {
			continue
		}
		if _, exists := nodeById[op.ID]; exists {
			continue
		}
		n := ManualNodeOverlay{ID: op.ID, X: op.X, Y: op.Y}
		nodeById[op.ID] = n
		out.Nodes = append(out.Nodes, n)
	}
	seen := map[string]bool{}
	for _, op := range ops {
		if op.Op != "addEdge" {
			continue
		}
		resolve := func(key string) (ManualPoint, bool) {
			if n, ok := nodeById[key]; ok {
				return ManualPoint{ID: n.ID, X: n.X, Y: n.Y, Z: n.Z, Layer: n.Layer, Manual: true}, true
			}
			if x, y, ok := parseCoordKey(key, 0); ok {
				return ManualPoint{ID: key, X: x, Y: y}, true
			}
			x, y, ok := worldHexPoint(key)
			if !ok {
				return ManualPoint{}, false
			}
			return ManualPoint{ID: key, X: x, Y: y}, true
		}
		a, okA := resolve(op.A)
		b, okB := resolve(op.B)
		if !okA || !okB || (a.X == b.X && a.Y == b.Y && a.ID == b.ID) {
			continue
		}
		k1, k2 := a.ID, b.ID
		if k1 > k2 {
			k1, k2 = k2, k1
		}
		key := k1 + "|" + k2
		if seen[key] {
			continue
		}
		seen[key] = true
		out.Edges = append(out.Edges, ManualEdgeOverlay{A: a, B: b})
	}
	return out
}

type caveBlocker struct {
	layers    []*worldBlocker
	clearance float64
}

func compileCaveBlockers(ops []patch.Op, layerCount int) *caveBlocker {
	cb := &caveBlocker{clearance: 0.5}
	if layerCount < 1 {
		layerCount = 1
	}
	cb.layers = make([]*worldBlocker, layerCount)
	for li := 0; li < layerCount; li++ {
		b := &worldBlocker{clearance: 0.5, blocked: map[[2]int]bool{}}
		for _, op := range ops {
			if op.Layer != nil && *op.Layer != li {
				continue
			}
			if kl, ok := keyLayer(op.Key); ok && kl != li {
				continue
			}
			switch op.Op {
			case "blockNode":
				if ml, mx, my, ok := caveMeshCellKey(op.Key); ok {
					if ml == li {
						b.blocked[[2]int{mx, my}] = true
					}
				} else if x, y, ok := caveHexPoint(op.Key); ok {
					b.blocked[[2]int{int(math.Floor(x / 2)), int(math.Floor(y / 2))}] = true
				}
			case "blockArea":
				if op.Radius > 0 && finite(op.X) && finite(op.Y) {
					b.areas = append(b.areas, area{x: op.X, y: op.Y, radius: op.Radius})
				}
			}
		}
		// Obstacles are layer-filtered too.
		var layerOps []patch.Op
		for _, op := range ops {
			if op.Op != "addObstacle" {
				continue
			}
			if op.Layer != nil && *op.Layer != li {
				continue
			}
			layerOps = append(layerOps, op)
		}
		b.shapes = normalizeShapes(layerOps)
		var openOps []patch.Op
		for _, op := range ops {
			if op.Op != "openArea" {
				continue
			}
			if op.Layer != nil && *op.Layer != li {
				continue
			}
			openOps = append(openOps, op)
		}
		b.openShapes = normalizeShapesOf(openOps, "openArea")
		cb.layers[li] = b
	}
	return cb
}

func (c *caveBlocker) hit(layer, fx, fy int) bool {
	if c == nil || layer < 0 || layer >= len(c.layers) {
		return false
	}
	return c.layers[layer].hitCell(fx, fy)
}

func (c *caveBlocker) open(layer, fx, fy int) bool {
	if c == nil || layer < 0 || layer >= len(c.layers) {
		return false
	}
	return c.layers[layer].openCell(fx, fy)
}

// CompileCave rebuilds a cave with ops applied, returning the mesh (for
// export/tests) and the gzip-compressed overlay payload.
func CompileCave(cs *meshbake.CaveSource, entry *meshbake.CaveEntry, maxSide int, ops []patch.Op,
	heightAt func(navmesh.CaveLayer, float64, float64) float64) (*navmesh.CaveMesh, *CaveOverlay, error) {
	layerCount := 1
	if len(entry.Layers) > 1 {
		layerCount = len(entry.Layers)
	}
	blocker := compileCaveBlockers(ops, layerCount)
	mesh, err := cs.BuildCaveOverrides(entry, maxSide, blocker.hit, blocker.open)
	if err != nil {
		return nil, nil, err
	}
	cuts := parseCuts(ops)
	if len(cuts) > 0 {
		kept := make([]navmesh.Pair, 0, len(mesh.Portals))
		for _, p := range mesh.Portals {
			if int(p.A) >= len(mesh.Cells) || int(p.B) >= len(mesh.Cells) {
				continue
			}
			ca, cb := mesh.Cells[p.A], mesh.Cells[p.B]
			la, lb := int(ca.Layer), int(cb.Layer)
			if la != lb {
				kept = append(kept, p)
				continue
			}
			x1, y1, x2, y2 := portalSegmentRects(ca.Rect, cb.Rect)
			cut := false
			for _, cs := range cuts {
				if segCut(cs, la, x1, y1, x2, y2) {
					cut = true
					break
				}
			}
			if !cut {
				kept = append(kept, p)
			}
		}
		mesh.Portals = kept
	}
	manual := compileCaveManual(ops, mesh.Layers, heightAt)
	if manual.Nodes == nil {
		manual.Nodes = []ManualNodeOverlay{}
	}
	if manual.Edges == nil {
		manual.Edges = []ManualEdgeOverlay{}
	}
	raw := osmesh.PackCaveRaw(mesh)
	var gz bytes.Buffer
	zw, err := gzip.NewWriterLevel(&gz, gzip.BestCompression)
	if err != nil {
		return nil, nil, err
	}
	if _, err := zw.Write(raw); err != nil {
		return nil, nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, nil, err
	}
	ov := &CaveOverlay{Data: gz.Bytes(), Compressed: true, Manual: manual}
	return mesh, ov, nil
}

func compileCaveManual(ops []patch.Op, layers []navmesh.CaveLayer, heightAt func(navmesh.CaveLayer, float64, float64) float64) ManualOverlay {
	var out ManualOverlay
	type key struct {
		id    string
		layer int
	}
	nodes := map[key]ManualNodeOverlay{}
	layerCount := len(layers)
	if layerCount == 0 {
		layerCount = 1
	}
	originOf := func(li int) (float64, float64) {
		if li >= 0 && li < len(layers) {
			return layers[li].OriginX, layers[li].OriginY
		}
		return 0, 0
	}
	heightOf := func(li int, x, y float64) float64 {
		if heightAt != nil && li >= 0 && li < len(layers) {
			if v := heightAt(layers[li], x, y); finite(v) {
				return v
			}
		}
		return 0
	}
	for li := 0; li < layerCount; li++ {
		ox, oy := originOf(li)
		for _, op := range ops {
			if op.Op != "addNode" || op.ID == "" {
				continue
			}
			if op.Layer != nil && *op.Layer != li {
				continue
			}
			if kl, ok := keyLayer(op.ID); ok && kl != li {
				continue
			}
			k := key{id: op.ID, layer: li}
			if _, exists := nodes[k]; exists {
				continue
			}
			z := heightOf(li, op.X, op.Y)
			n := ManualNodeOverlay{
				ID: op.ID, Layer: li,
				X: jsRound2(op.X + ox), Y: jsRound2(op.Y + oy), Z: jsRound2(z),
			}
			nodes[k] = n
			out.Nodes = append(out.Nodes, n)
		}
	}
	seen := map[string]bool{}
	for li := 0; li < layerCount; li++ {
		ox, oy := originOf(li)
		resolve := func(op patch.Op, rawKey string) (ManualPoint, bool) {
			if kl, ok := keyLayer(rawKey); ok && kl != li {
				return ManualPoint{}, false
			}
			if n, ok := nodes[key{id: rawKey, layer: li}]; ok {
				return ManualPoint{ID: n.ID, X: n.X, Y: n.Y, Z: n.Z, Layer: li, Manual: true}, true
			}
			if x, y, ok := parseCoordKey(rawKey, li); ok {
				z := heightOf(li, x, y)
				return ManualPoint{
					ID: rawKey, Layer: li,
					X: jsRound2(x + ox), Y: jsRound2(y + oy), Z: jsRound2(z),
				}, true
			}
			x, y, ok := caveHexPoint(rawKey)
			if !ok {
				return ManualPoint{}, false
			}
			z := heightOf(li, x, y)
			return ManualPoint{
				ID: rawKey, Layer: li,
				X: jsRound2(x + ox), Y: jsRound2(y + oy), Z: jsRound2(z),
			}, true
		}
		for _, op := range ops {
			if op.Op != "addEdge" {
				continue
			}
			if op.Layer != nil && *op.Layer != li {
				continue
			}
			a, okA := resolve(op, op.A)
			b, okB := resolve(op, op.B)
			if !okA || !okB || (a.X == b.X && a.Y == b.Y && a.Z == b.Z) {
				continue
			}
			k1, k2 := a.ID, b.ID
			if k1 > k2 {
				k1, k2 = k2, k1
			}
			key := strconv.Itoa(li) + "|" + k1 + "|" + k2
			if seen[key] {
				continue
			}
			seen[key] = true
			out.Edges = append(out.Edges, ManualEdgeOverlay{A: a, B: b})
		}
	}
	return out
}

// MarshalWorldOverlay returns the JSON payload used by the mesh fix endpoint.
func MarshalWorldOverlay(ov *WorldOverlay) ([]byte, error) {
	return json.Marshal(ov)
}
