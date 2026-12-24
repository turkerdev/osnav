// Command navlabmap bakes a block of Silkroad NVM regions plus their minimap
// tiles into the static dataset the navlab browser prototype loads:
//
//	terrain.json  height grid (int16 cm), cell flags (water / blocked), metadata
//	tiles.png     minimap tiles of the same sectors, one PNG per 192 m sector
//
// Cell flags combine two collision sources:
//   - terrain: NVM tile map flag bit 0 (blocked) and surface planes (water)
//   - objects: NVM object placements rasterised from the NavMeshObj triangles
//     stored in each object's BMS model (buildings, walls, gates, trees, props)
//
// Usage:
//
//	go -C pk2 run ./cmd/navlabmap -data ../game/Data.pk2 -media ../game/Media.pk2 \
//	  -x 166-169 -y 95-98 -out ../web/data/jangan -id jangan -name Jangan
package main

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/turkerdev/osnav/ddj"
	"github.com/turkerdev/osnav/pk2"
)

const (
	cellsPerSector = 96
	vertsPerSector = 97
	sectorMeters   = 192
	unitsPerMeter  = 10
	unitsPerCell   = 20
	tileSize       = 256
)

type labelSpec struct {
	Kind  string  `json:"kind"`
	Text  string  `json:"text"`
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Align string  `json:"align,omitempty"`
}

type dataset struct {
	Format     string     `json:"format"`
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Subtitle   string     `json:"subtitle"`
	Source     string     `json:"source"`
	Cols       int        `json:"cols"`
	Rows       int        `json:"rows"`
	CellSize   int        `json:"cellSize"`
	Sector     sectorInfo `json:"sector"`
	Origin     point      `json:"origin"`
	HeightUnit float64    `json:"heightUnit"`
	Heights    string     `json:"heights"`
	Flags      string     `json:"flags"`
	ObjectMask string     `json:"objectMask"`
	// CollisionShapes holds the real vector footprints of blocking objects:
	// boundary loops extracted from the BMS NavMeshObj triangles, rotated and
	// placed in block-local decimetres. Even-odd fill yields outer polygons
	// with their holes (courtyards, gate passages).
	CollisionShapeList []collisionShape `json:"collisionShapes,omitempty"`
	// TerrainCollisionShapes is the vector boundary of cells blocked by the NVM
	// tile map (city walls, fences, rocks) that are not already covered by an
	// object footprint, in the same block-local decimetre format.
	TerrainCollisionShapes []collisionShape `json:"terrainCollisionShapes,omitempty"`
	Background             backgroundInfo   `json:"background"`
	Labels                 []labelSpec      `json:"labels"`
	Defaults               map[string]any   `json:"defaults"`
	Features               map[string]any   `json:"features"`
	Stats                  map[string]int   `json:"stats"`
}

type sectorInfo struct {
	X0   int `json:"x0"`
	Y0   int `json:"y0"`
	Cols int `json:"cols"`
	Rows int `json:"rows"`
	Size int `json:"size"`
}

type point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type backgroundInfo struct {
	File string  `json:"file"`
	PPM  float64 `json:"ppm"`
	Dim  float64 `json:"dim"`
}

type nvm struct {
	tilesOffset   int
	heightsOffset int
	planesOffset  int
	data          []byte
}

func openNVM(a *pk2.Archive, sx, sy int) (*nvm, error) {
	name := fmt.Sprintf("/navmesh/nv_%02x%02x.nvm", sy, sx)
	f := a.Lookup(name)
	if f == nil {
		return nil, fmt.Errorf("missing %s", name)
	}
	data, err := a.ReadFileAt(f)
	if err != nil {
		return nil, err
	}
	if len(data) < 12 || string(data[:12]) != "JMXVNVM 1000" {
		return nil, fmt.Errorf("%s: unexpected magic", name)
	}
	planes := len(data) - 180
	heights := planes - vertsPerSector*vertsPerSector*4
	tiles := heights - cellsPerSector*cellsPerSector*8
	if tiles < 12 {
		return nil, fmt.Errorf("%s: too short (%d bytes)", name, len(data))
	}
	return &nvm{tilesOffset: tiles, heightsOffset: heights, planesOffset: planes, data: data}, nil
}

func (n *nvm) height(i, j int) float64 {
	o := n.heightsOffset + (j*vertsPerSector+i)*4
	return float64(math.Float32frombits(binary.LittleEndian.Uint32(n.data[o:])))
}

func (n *nvm) tileFlag(cx, cy int) uint16 {
	o := n.tilesOffset + (cy*cellsPerSector+cx)*8
	return binary.LittleEndian.Uint16(n.data[o+4:])
}

func (n *nvm) planeType(pi, pj int) byte {
	return n.data[n.planesOffset+pj*6+pi]
}

func (n *nvm) planeHeight(pi, pj int) float64 {
	o := n.planesOffset + 36 + (pj*6+pi)*4
	return float64(math.Float32frombits(binary.LittleEndian.Uint32(n.data[o:])))
}

// ---------- object instances & object collision meshes ----------

type vec2 struct{ x, z float64 }

type tri2 [3]vec2

type objInstance struct {
	asset int
	x, z  float64 // local to the owning region (rid), world units
	yaw   float64
}

// parseObjects reads the NVM object list (section 1, right after the header).
func parseObjects(data []byte) []objInstance {
	if len(data) < 14 {
		return nil
	}
	count := int(int16(binary.LittleEndian.Uint16(data[12:])))
	o := 14
	out := make([]objInstance, 0, count)
	f32 := func(off int) float64 {
		return float64(math.Float32frombits(binary.LittleEndian.Uint32(data[off:])))
	}
	for i := 0; i < count; i++ {
		if o+32 > len(data) {
			break
		}
		asset := int(int32(binary.LittleEndian.Uint32(data[o:])))
		x, z := f32(o+4), f32(o+12)
		yaw := f32(o + 18)
		links := int(binary.LittleEndian.Uint16(data[o+30:]))
		o += 32 + links*6
		out = append(out, objInstance{asset: asset, x: x, z: z, yaw: yaw})
	}
	return out
}

// assetCache resolves object.ifo asset ids to the collision triangles stored
// in the object's BMS files (NavMeshObj section: vertices + triangle cells).
type assetCache struct {
	archive     *pk2.Archive
	ifo         map[int]string
	byAsset     map[int][]tri2
	byBMS       map[string][]tri2
	byLoops     map[int][][]vec2
	noNav       map[int]bool
	walkable    map[int]bool
	overhead    map[int]bool // asset has elevated navmesh triangles (roofs, wall-walks)
	bmsOverhead map[string]bool
	pond        map[int][]vec2 // convex hull of BMS mesh parts named *pondfen* (fountain wall)
	pondDone    map[int]bool
	carve       map[int][]tri2 // walkable structure triangles that clear base terrain blocks
}

type collisionShape struct {
	Loops [][]int `json:"loops"` // flat x,z pairs in block-local decimetres
}

// Structures that are walkable surfaces rather than solid footprints: bridges,
// stairs, entrance steps, plaza plates and Hotan castle ramps. Their BMS ground
// polygons are skipped by the blocking pass so the terrain lattice can still
// route across them; everything else (buildings, walls, gates, trees, lamps,
// stalls) blocks the cells its triangles overlap.
var walkableStructureRe = regexp.MustCompile(`(?i)(brg|brid|bridge|stair|enter|jang_gate|plaza|hot_c1_castle)`)

func walkableStructureName(bsrPath string) bool {
	// Match the BSR file name only: directory names like "jangan_enter" hold
	// city wall / gate structures (solid with passage holes), not walkable
	// entrance steps.
	n := strings.ToLower(strings.ReplaceAll(bsrPath, "\\", "/"))
	if i := strings.LastIndex(n, "/"); i >= 0 {
		n = n[i+1:]
	}
	if strings.Contains(n, "wall") || strings.Contains(n, "adult_brg") {
		return false
	}
	return walkableStructureRe.MatchString(n)
}

func (c *assetCache) isWalkableStructure(asset int) bool {
	if v, ok := c.walkable[asset]; ok {
		return v
	}
	v := walkableStructureName(c.ifo[asset])
	c.walkable[asset] = v
	return v
}

// Walkable Hotan fortress surfaces sit above terrain cells that the NVM marks
// blocked; their triangles clear those cells instead of only omitting object
// collision.
func carvesWalkableTerrain(bsrPath string) bool {
	n := strings.ToLower(strings.ReplaceAll(bsrPath, "\\", "/"))
	return strings.Contains(n, "hotang/castle/")
}

var bmsRe = regexp.MustCompile(`(?i)[a-z0-9_\\/ .:-]+\.bms`)

func loadObjectIndex(a *pk2.Archive) map[int]string {
	raw, err := a.ReadFile("/navmesh/object.ifo")
	if err != nil {
		return map[int]string{}
	}
	out := map[int]string{}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		i := strings.Index(line, "\"")
		j := strings.LastIndex(line, "\"")
		if i <= 0 || j <= i {
			continue
		}
		var idx int
		if _, err := fmt.Sscanf(strings.Fields(line[:i])[0], "%d", &idx); err == nil {
			out[idx] = line[i+1 : j]
		}
	}
	return out
}

func newAssetCache(a *pk2.Archive) *assetCache {
	return &assetCache{
		archive:     a,
		ifo:         loadObjectIndex(a),
		byAsset:     map[int][]tri2{},
		byBMS:       map[string][]tri2{},
		byLoops:     map[int][][]vec2{},
		noNav:       map[int]bool{},
		walkable:    map[int]bool{},
		overhead:    map[int]bool{},
		bmsOverhead: map[string]bool{},
		pond:        map[int][]vec2{},
		pondDone:    map[int]bool{},
		carve:       map[int][]tri2{},
	}
}

func (c *assetCache) trianglesForAsset(asset int) []tri2 {
	if t, ok := c.byAsset[asset]; ok {
		return t
	}
	path := c.ifo[asset]
	var all []tri2
	if path != "" {
		bsrPath := "/" + strings.ReplaceAll(strings.ToLower(path), "\\", "/")
		if data, err := c.archive.ReadFile(bsrPath); err == nil {
			seen := map[string]bool{}
			for _, m := range bmsRe.FindAll(data, -1) {
				p := strings.ToLower(strings.ReplaceAll(string(m), "\\", "/"))
				if !strings.HasPrefix(p, "/") {
					p = "/" + p
				}
				if seen[p] {
					continue
				}
				seen[p] = true
				tris, dropped := c.trianglesForBMS(p)
				if dropped {
					c.overhead[asset] = true
				}
				all = append(all, tris...)
			}
		}
	}
	c.byAsset[asset] = all
	if len(all) == 0 {
		c.noNav[asset] = true
	}
	return all
}

func (c *assetCache) carveTrianglesForAsset(asset int) []tri2 {
	if t, ok := c.carve[asset]; ok {
		return t
	}
	var all []tri2
	path := c.ifo[asset]
	if path != "" && carvesWalkableTerrain(path) {
		lift := overheadBaseHeight
		if strings.Contains(strings.ToLower(path), "hot_c1_castle") {
			lift = hotanCastleGroundLift
		}
		bsrPath := "/" + strings.ReplaceAll(strings.ToLower(path), "\\", "/")
		if data, err := c.archive.ReadFile(bsrPath); err == nil {
			seen := map[string]bool{}
			for _, m := range bmsRe.FindAll(data, -1) {
				p := strings.ToLower(strings.ReplaceAll(string(m), "\\", "/"))
				if !strings.HasPrefix(p, "/") {
					p = "/" + p
				}
				if seen[p] {
					continue
				}
				seen[p] = true
				bms, err := c.archive.ReadFile(p)
				if err != nil {
					continue
				}
				tris, _ := parseBMSNavTrianglesLift(bms, lift)
				all = append(all, tris...)
			}
		}
	}
	c.carve[asset] = all
	return all
}

func (c *assetCache) trianglesForBMS(p string) ([]tri2, bool) {
	if t, ok := c.byBMS[p]; ok {
		return t, c.bmsOverhead[p]
	}
	data, err := c.archive.ReadFile(p)
	if err != nil {
		c.byBMS[p] = nil
		return nil, false
	}
	t, dropped := parseBMSNavTriangles(data)
	c.byBMS[p] = t
	c.bmsOverhead[p] = dropped
	return t, dropped
}

// overheadBaseHeight is the height (in decimetres, matching NVM/BMS object
// coordinates) above a navmesh's lowest vertex at which a triangle counts as
// an overhead surface - a roof, bridge deck or city-wall walk - rather than a
// ground-level obstacle. Jangan's wall/gate assets (cj_w/cj_e/cj_s in
// res\bldg\china\jangan_enter) store the wall-walk at 15-25 m over the whole
// wall band plus ground-level piers and stairs around the gates; keeping the
// elevated triangles would seal the gate passages that run underneath the
// wall-walk.
const overheadBaseHeight = 100.0

// Hotan's castle ground surfaces (entry ramps, stairs and terrace) climb about
// 22 m above the lowest ramp vertex, while its elevated wall-walks sit higher.
const hotanCastleGroundLift = 225.0

// parseBMSNavTriangles reads the JMXVBMS header (NavMeshOffset at byte 40) and
// returns the 2D NavMeshObj triangles in object-local world units, dropping
// triangles that float more than overheadBaseHeight above the lowest navmesh
// vertex.
func parseBMSNavTriangles(data []byte) ([]tri2, bool) {
	return parseBMSNavTrianglesLift(data, overheadBaseHeight)
}

func parseBMSNavTrianglesLift(data []byte, maxLift float64) ([]tri2, bool) {
	if len(data) < 100 || string(data[:8]) != "JMXVBMS " {
		return nil, false
	}
	u32 := func(off int) uint32 {
		if off+4 > len(data) {
			return 0
		}
		return binary.LittleEndian.Uint32(data[off:])
	}
	offNav := int(u32(40))
	if offNav <= 0 || offNav+8 > len(data) {
		return nil, false
	}
	o := offNav
	nv := int(u32(o))
	o += 4
	if nv < 0 || nv > 200000 || o+nv*13+4 > len(data) {
		return nil, false
	}
	verts := make([]vec2, nv)
	heights := make([]float64, nv)
	baseH := math.Inf(1)
	for i := 0; i < nv; i++ {
		verts[i] = vec2{
			x: float64(math.Float32frombits(u32(o + i*13))),
			z: float64(math.Float32frombits(u32(o + i*13 + 8))),
		}
		heights[i] = float64(math.Float32frombits(u32(o + i*13 + 4)))
		if heights[i] < baseH {
			baseH = heights[i]
		}
	}
	o += nv * 13
	nc := int(u32(o))
	o += 4
	if nc < 0 || nc > 200000 || o+nc*8 > len(data) {
		return nil, false
	}
	out := make([]tri2, 0, nc)
	dropped := false
	for i := 0; i < nc; i++ {
		a := int(binary.LittleEndian.Uint16(data[o+i*8:]))
		b := int(binary.LittleEndian.Uint16(data[o+i*8+2:]))
		c := int(binary.LittleEndian.Uint16(data[o+i*8+4:]))
		if a >= nv || b >= nv || c >= nv {
			continue
		}
		minH := math.Min(heights[a], math.Min(heights[b], heights[c]))
		if minH-baseH > maxLift {
			dropped = true
			continue
		}
		out = append(out, tri2{verts[a], verts[b], verts[c]})
	}
	return out, dropped
}

// convexHull returns the convex hull of pts (monotone chain, counter-clockwise),
// dropping duplicate and collinear points.
func convexHull(pts []vec2) []vec2 {
	if len(pts) < 3 {
		return nil
	}
	p := append([]vec2(nil), pts...)
	sort.Slice(p, func(i, j int) bool {
		if p[i].x != p[j].x {
			return p[i].x < p[j].x
		}
		return p[i].z < p[j].z
	})
	u := p[:1]
	for _, q := range p[1:] {
		if q.x != u[len(u)-1].x || q.z != u[len(u)-1].z {
			u = append(u, q)
		}
	}
	p = u
	if len(p) < 3 {
		return nil
	}
	cross := func(o, a, b vec2) float64 {
		return (a.x-o.x)*(b.z-o.z) - (a.z-o.z)*(b.x-o.x)
	}
	lower := make([]vec2, 0, len(p))
	for _, q := range p {
		for len(lower) >= 2 && cross(lower[len(lower)-2], lower[len(lower)-1], q) <= 0 {
			lower = lower[:len(lower)-1]
		}
		lower = append(lower, q)
	}
	upper := make([]vec2, 0, len(p))
	for i := len(p) - 1; i >= 0; i-- {
		q := p[i]
		for len(upper) >= 2 && cross(upper[len(upper)-2], upper[len(upper)-1], q) <= 0 {
			upper = upper[:len(upper)-1]
		}
		upper = append(upper, q)
	}
	hull := append(lower[:len(lower)-1], upper[:len(upper)-1]...)
	if len(hull) < 3 {
		return nil
	}
	return hull
}

// parseBMSMeshHull reads the 3D mesh vertex section of a BMS file (the header
// dword at byte 12 points at a u32 vertex count followed by 52-byte vertex
// records whose first three floats are object-local x, y, z in decimetres) and
// returns the convex hull of its top-down footprint. It covers solid parts that
// carry no NavMeshObj, such as cj_jang_gate's cj_jang_pondfen pond wall.
func parseBMSMeshHull(data []byte) []vec2 {
	if len(data) < 16 || string(data[:8]) != "JMXVBMS " {
		return nil
	}
	u32 := func(off int) uint32 {
		if off+4 > len(data) {
			return 0
		}
		return binary.LittleEndian.Uint32(data[off:])
	}
	off := int(u32(12))
	if off <= 0 || off+4 > len(data) {
		return nil
	}
	n := int(u32(off))
	if n < 3 || n > 200000 || off+4+n*52 > len(data) {
		return nil
	}
	pts := make([]vec2, 0, n)
	for i := 0; i < n; i++ {
		o := off + 4 + i*52
		pts = append(pts, vec2{
			x: float64(math.Float32frombits(u32(o))),
			z: float64(math.Float32frombits(u32(o + 8))),
		})
	}
	hull := convexHull(pts)
	if len(hull) < 3 {
		return nil
	}
	return simplifyLoop(hull)
}

// pointInLoop reports whether (x, z) lies inside a closed polygon loop
// (even-odd ray casting).
func pointInLoop(loop []vec2, x, z float64) bool {
	inside := false
	for i, j := 0, len(loop)-1; i < len(loop); j, i = i, i+1 {
		a, b := loop[i], loop[j]
		if (a.z > z) != (b.z > z) && x < (b.x-a.x)*(z-a.z)/(b.z-a.z)+a.x {
			inside = !inside
		}
	}
	return inside
}

// triangleHitsBox reports whether a 2D triangle overlaps an axis-aligned cell
// square (separating axis test on x, z and the three triangle edge normals).
// Touching only at an edge or corner does not count.
func triangleHitsBox(t tri2, minx, minz, maxx, maxz float64) bool {
	tminx := math.Min(t[0].x, math.Min(t[1].x, t[2].x))
	tmaxx := math.Max(t[0].x, math.Max(t[1].x, t[2].x))
	tminz := math.Min(t[0].z, math.Min(t[1].z, t[2].z))
	tmaxz := math.Max(t[0].z, math.Max(t[1].z, t[2].z))
	if tmaxx <= minx || tminx >= maxx || tmaxz <= minz || tminz >= maxz {
		return false
	}
	axes := [5]vec2{{1, 0}, {0, 1}}
	for i := 0; i < 3; i++ {
		a := t[i]
		b := t[(i+1)%3]
		axes[2+i] = vec2{-(b.z - a.z), b.x - a.x}
	}
	corners := [4]vec2{{minx, minz}, {maxx, minz}, {maxx, maxz}, {minx, maxz}}
	for _, ax := range axes {
		if ax.x == 0 && ax.z == 0 {
			continue
		}
		p0 := t[0].x*ax.x + t[0].z*ax.z
		p1 := t[1].x*ax.x + t[1].z*ax.z
		p2 := t[2].x*ax.x + t[2].z*ax.z
		triMin := math.Min(p0, math.Min(p1, p2))
		triMax := math.Max(p0, math.Max(p1, p2))
		b0 := corners[0].x*ax.x + corners[0].z*ax.z
		b1 := corners[1].x*ax.x + corners[1].z*ax.z
		b2 := corners[2].x*ax.x + corners[2].z*ax.z
		b3 := corners[3].x*ax.x + corners[3].z*ax.z
		boxMin := math.Min(math.Min(b0, b1), math.Min(b2, b3))
		boxMax := math.Max(math.Max(b0, b1), math.Max(b2, b3))
		if triMax <= boxMin || boxMax <= triMin {
			return false
		}
	}
	return true
}

// ---------- vector outlines of object collision footprints ----------

type edgeKey struct{ ax, az, bx, bz int64 }

type ptKey struct{ x, z int64 }

func quantize(v vec2) ptKey {
	return ptKey{int64(math.Round(v.x * 10)), int64(math.Round(v.z * 10))}
}

func makeEdgeKey(a, b ptKey) edgeKey {
	if a.x < b.x || (a.x == b.x && a.z < b.z) {
		return edgeKey{a.x, a.z, b.x, b.z}
	}
	return edgeKey{b.x, b.z, a.x, a.z}
}

// sortedEdgeKeys returns the open boundary edges in a stable order so loop
// chaining is deterministic when several loops meet at one vertex.
func sortedEdgeKeys(open map[edgeKey]bool) []edgeKey {
	keys := make([]edgeKey, 0, len(open))
	for k := range open {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		a, b := keys[i], keys[j]
		if a.ax != b.ax {
			return a.ax < b.ax
		}
		if a.az != b.az {
			return a.az < b.az
		}
		if a.bx != b.bx {
			return a.bx < b.bx
		}
		return a.bz < b.bz
	})
	return keys
}

// outlineLoops extracts the boundary loops of a triangle soup: shared triangle
// edges cancel, the remaining edges are chained into closed loops and
// collinear vertices are dropped. Coordinates stay in object-local units.
func outlineLoops(tris []tri2) [][]vec2 {
	// Toggle edges: interior edges appear twice and cancel.
	open := map[edgeKey]bool{}
	for _, t := range tris {
		for k := 0; k < 3; k++ {
			a := quantize(t[k])
			b := quantize(t[(k+1)%3])
			if a == b {
				continue
			}
			ek := makeEdgeKey(a, b)
			if open[ek] {
				delete(open, ek)
			} else {
				open[ek] = true
			}
		}
	}
	if len(open) < 3 {
		return nil
	}
	coords := map[ptKey]vec2{}
	adj := map[ptKey][]ptKey{}
	add := func(a, b ptKey, va, vb vec2) {
		if _, ok := coords[a]; !ok {
			coords[a] = va
		}
		if _, ok := coords[b]; !ok {
			coords[b] = vb
		}
		adj[a] = append(adj[a], b)
		adj[b] = append(adj[b], a)
	}
	edgeList := sortedEdgeKeys(open)
	for _, ek := range edgeList {
		add(ptKey{ek.ax, ek.az}, ptKey{ek.bx, ek.bz}, vec2{float64(ek.ax) / 10, float64(ek.az) / 10}, vec2{float64(ek.bx) / 10, float64(ek.bz) / 10})
	}
	used := map[edgeKey]bool{}
	var loops [][]vec2
	for _, ek := range edgeList {
		if used[ek] {
			continue
		}
		a := ptKey{ek.ax, ek.az}
		b := ptKey{ek.bx, ek.bz}
		used[ek] = true
		loop := []ptKey{a}
		cur, prev := b, a
		closed := false
		for steps := 0; steps < len(open)+2; steps++ {
			if cur == a {
				closed = true
				break
			}
			loop = append(loop, cur)
			var next ptKey
			found := false
			for _, nb := range adj[cur] {
				if nb == prev {
					continue
				}
				k := makeEdgeKey(cur, nb)
				if !used[k] {
					next = nb
					found = true
					break
				}
			}
			if !found {
				break
			}
			used[makeEdgeKey(cur, next)] = true
			prev, cur = cur, next
		}
		if !closed || len(loop) < 3 {
			continue
		}
		pts := make([]vec2, len(loop))
		for i, p := range loop {
			pts[i] = coords[p]
		}
		pts = simplifyLoop(pts)
		if len(pts) >= 3 && math.Abs(loopArea(pts)) > 4 { // > 0.04 m2
			loops = append(loops, pts)
		}
	}
	return loops
}

func loopArea(pts []vec2) float64 {
	var a float64
	for i := range pts {
		p := pts[i]
		q := pts[(i+1)%len(pts)]
		a += p.x*q.z - q.x*p.z
	}
	return a / 2
}

func simplifyLoop(pts []vec2) []vec2 {
	for pass := 0; pass < 6 && len(pts) >= 3; pass++ {
		changed := false
		out := make([]vec2, 0, len(pts))
		n := len(pts)
		for i := 0; i < n; i++ {
			a := pts[(i-1+n)%n]
			b := pts[i]
			c := pts[(i+1)%n]
			abx, abz := b.x-a.x, b.z-a.z
			bcx, bcz := c.x-b.x, c.z-b.z
			cross := abx*bcz - abz*bcx
			dot := abx*bcx + abz*bcz
			if dot > 0 && math.Abs(cross) <= 1e-3*math.Hypot(abx, abz)*math.Hypot(bcx, bcz)+1e-6 {
				changed = true
				continue
			}
			out = append(out, b)
		}
		pts = out
		if !changed {
			break
		}
	}
	return pts
}

func (c *assetCache) loopsForAsset(asset int) [][]vec2 {
	if l, ok := c.byLoops[asset]; ok {
		return l
	}
	var loops [][]vec2
	// Collect loops per source BMS so vertex quantisation stays per mesh.
	path := c.ifo[asset]
	if path != "" {
		bsrPath := "/" + strings.ReplaceAll(strings.ToLower(path), "\\", "/")
		if data, err := c.archive.ReadFile(bsrPath); err == nil {
			seen := map[string]bool{}
			for _, m := range bmsRe.FindAll(data, -1) {
				p := strings.ToLower(strings.ReplaceAll(string(m), "\\", "/"))
				if !strings.HasPrefix(p, "/") {
					p = "/" + p
				}
				if seen[p] {
					continue
				}
				seen[p] = true
				tris, _ := c.trianglesForBMS(p)
				loops = append(loops, outlineLoops(tris)...)
			}
		}
	}
	c.byLoops[asset] = loops
	return loops
}

// pondHull returns the convex hull (object-local decimetres) of an asset's BMS
// parts whose file name contains "pondfen", or nil. cj_jang_gate is skipped as a
// walkable plaza platform, but its cj_jang_pondfen.bms holds the octagonal
// fountain pool wall without a NavMeshObj; its mesh vertices become an obstacle.
func (c *assetCache) pondHull(asset int) []vec2 {
	if c.pondDone[asset] {
		return c.pond[asset]
	}
	c.pondDone[asset] = true
	path := c.ifo[asset]
	if path == "" {
		return nil
	}
	bsrPath := "/" + strings.ReplaceAll(strings.ToLower(path), "\\", "/")
	data, err := c.archive.ReadFile(bsrPath)
	if err != nil {
		return nil
	}
	seen := map[string]bool{}
	var all []vec2
	for _, m := range bmsRe.FindAll(data, -1) {
		p := strings.ToLower(strings.ReplaceAll(string(m), "\\", "/"))
		if !strings.HasPrefix(p, "/") {
			p = "/" + p
		}
		if seen[p] || !strings.Contains(p, "pondfen") {
			continue
		}
		seen[p] = true
		bms, err := c.archive.ReadFile(p)
		if err != nil {
			continue
		}
		all = append(all, parseBMSMeshHull(bms)...)
	}
	if len(all) >= 3 {
		c.pond[asset] = convexHull(all)
	}
	return c.pond[asset]
}

// buildCollisionShapes turns the blocking object instances into vector loops in
// block-local decimetres. Walkable structures are skipped (their pond walls,
// when present, are still exported) and repeated listings of the same instance
// are de-duplicated.
func buildCollisionShapes(cache *assetCache, sectors [][2]int, x0, y0, cols, rows int) []collisionShape {
	shapes := []collisionShape{}
	seen := map[string]bool{}
	for _, sc := range sectors {
		sx, sy := sc[0], sc[1]
		sec, err := openNVM(cache.archive, sx, sy)
		if err != nil {
			continue
		}
		for _, ob := range parseObjects(sec.data) {
			cos, sin := math.Cos(ob.yaw), math.Sin(ob.yaw)
			baseX := float64((sx-x0)*cellsPerSector*unitsPerCell) + ob.x
			baseZ := float64((sy-y0)*cellsPerSector*unitsPerCell) + ob.z
			key := fmt.Sprintf("%d|%d|%d|%d", ob.asset, int(math.Round(baseX)), int(math.Round(baseZ)), int(math.Round(ob.yaw*1000)))
			if hull := cache.pondHull(ob.asset); len(hull) >= 3 {
				pk := "pond|" + key
				if !seen[pk] {
					seen[pk] = true
					flat := make([]int, 0, len(hull)*2)
					for _, p := range hull {
						// NVM yaw is counter-clockwise in the map's (x, z) plane.
						wx := baseX + p.x*cos - p.z*sin
						wz := baseZ + p.x*sin + p.z*cos
						flat = append(flat, int(math.Round(wx)), int(math.Round(wz)))
					}
					if len(flat) >= 6 {
						shapes = append(shapes, collisionShape{Loops: [][]int{flat}})
					}
				}
			}
			if cache.isWalkableStructure(ob.asset) {
				continue
			}
			loops := cache.loopsForAsset(ob.asset)
			if len(loops) == 0 {
				continue
			}
			if seen[key] {
				continue
			}
			seen[key] = true
			shape := collisionShape{Loops: make([][]int, 0, len(loops))}
			for _, loop := range loops {
				flat := make([]int, 0, len(loop)*2)
				for _, p := range loop {
					// NVM yaw is counter-clockwise in the map's (x, z) plane:
					// local +x swings toward +z as yaw grows.
					wx := baseX + p.x*cos - p.z*sin
					wz := baseZ + p.x*sin + p.z*cos
					ix := int(math.Round(wx))
					iz := int(math.Round(wz))
					if ix < 0 || iz < 0 || ix > cols*unitsPerCell || iz > rows*unitsPerCell {
						// keep shapes that extend past the block border; the
						// renderer clips them to the map rectangle
					}
					flat = append(flat, ix, iz)
				}
				if len(flat) >= 6 {
					shape.Loops = append(shape.Loops, flat)
				}
			}
			if len(shape.Loops) > 0 {
				shapes = append(shapes, shape)
			}
		}
	}
	return shapes
}

// terrainCollisionShapes traces the boundary of cells blocked by the terrain
// tile map (flags == 2) that are not already covered by an object collision
// mask, merging collinear runs. Coordinates are block-local decimetres.
func terrainCollisionShapes(flags []byte, objectMask []bool, cols, rows int) []collisionShape {
	open := map[edgeKey]bool{}
	toggle := func(ax, az, bx, bz int64) {
		k := makeEdgeKey(ptKey{ax, az}, ptKey{bx, bz})
		if open[k] {
			delete(open, k)
		} else {
			open[k] = true
		}
	}
	for cy := 0; cy < rows; cy++ {
		for cx := 0; cx < cols; cx++ {
			i := cy*cols + cx
			if flags[i] != 2 || objectMask[i] {
				continue
			}
			x0, x1 := int64(cx), int64(cx+1)
			y0, y1 := int64(cy), int64(cy+1)
			toggle(x0, y0, x1, y0)
			toggle(x1, y0, x1, y1)
			toggle(x1, y1, x0, y1)
			toggle(x0, y1, x0, y0)
		}
	}
	if len(open) == 0 {
		return nil
	}
	adj := map[ptKey][]ptKey{}
	edgeList := sortedEdgeKeys(open)
	for _, k := range edgeList {
		a := ptKey{k.ax, k.az}
		b := ptKey{k.bx, k.bz}
		adj[a] = append(adj[a], b)
		adj[b] = append(adj[b], a)
	}
	used := map[edgeKey]bool{}
	shape := collisionShape{}
	for _, k := range edgeList {
		if used[k] {
			continue
		}
		a := ptKey{k.ax, k.az}
		b := ptKey{k.bx, k.bz}
		used[k] = true
		loop := []ptKey{a}
		prev, cur := a, b
		closed := false
		for steps := 0; steps < len(open)+2; steps++ {
			if cur == a {
				closed = true
				break
			}
			loop = append(loop, cur)
			var next ptKey
			found := false
			for _, nb := range adj[cur] {
				if nb == prev {
					continue
				}
				ek := makeEdgeKey(cur, nb)
				if !used[ek] {
					next = nb
					found = true
					break
				}
			}
			if !found {
				break
			}
			used[makeEdgeKey(cur, next)] = true
			prev, cur = cur, next
		}
		if !closed || len(loop) < 3 {
			continue
		}
		pts := make([]vec2, len(loop))
		for i, p := range loop {
			pts[i] = vec2{float64(p.x), float64(p.z)}
		}
		pts = simplifyLoop(pts)
		if len(pts) < 3 || math.Abs(loopArea(pts)) < 0.5 {
			continue
		}
		flat := make([]int, 0, len(pts)*2)
		for _, p := range pts {
			flat = append(flat, int(math.Round(p.x))*unitsPerCell, int(math.Round(p.z))*unitsPerCell)
		}
		shape.Loops = append(shape.Loops, flat)
	}
	if len(shape.Loops) == 0 {
		return nil
	}
	return []collisionShape{shape}
}

// pointInTriangle reports whether (x, z) lies inside a 2D triangle, edges
// included.
func pointInTriangle(t tri2, x, z float64) bool {
	d1 := (x-t[1].x)*(t[0].z-t[1].z) - (t[0].x-t[1].x)*(z-t[1].z)
	d2 := (x-t[2].x)*(t[1].z-t[2].z) - (t[1].x-t[2].x)*(z-t[2].z)
	d3 := (x-t[0].x)*(t[2].z-t[0].z) - (t[2].x-t[0].x)*(z-t[0].z)
	hasNeg := d1 < 0 || d2 < 0 || d3 < 0
	hasPos := d1 > 0 || d2 > 0 || d3 > 0
	return !(hasNeg && hasPos)
}

func markObjectTriangles(mark []bool, tris []tri2, baseX, baseZ, yaw float64, cols, rows int, centerSample bool) {
	cos, sin := math.Cos(yaw), math.Sin(yaw)
	for _, tri := range tris {
		var w tri2
		for k := 0; k < 3; k++ {
			vx, vz := tri[k].x, tri[k].z
			// NVM yaw is counter-clockwise in the map's (x, z) plane.
			w[k] = vec2{
				x: baseX + vx*cos - vz*sin,
				z: baseZ + vx*sin + vz*cos,
			}
		}
		minx := math.Min(w[0].x, math.Min(w[1].x, w[2].x))
		maxx := math.Max(w[0].x, math.Max(w[1].x, w[2].x))
		minz := math.Min(w[0].z, math.Min(w[1].z, w[2].z))
		maxz := math.Max(w[0].z, math.Max(w[1].z, w[2].z))
		cx0 := int(math.Floor(minx / unitsPerCell))
		cx1 := int(math.Floor(maxx / unitsPerCell))
		cy0 := int(math.Floor(minz / unitsPerCell))
		cy1 := int(math.Floor(maxz / unitsPerCell))
		if cx0 < 0 {
			cx0 = 0
		}
		if cy0 < 0 {
			cy0 = 0
		}
		if cx1 >= cols {
			cx1 = cols - 1
		}
		if cy1 >= rows {
			cy1 = rows - 1
		}
		for cy := cy0; cy <= cy1; cy++ {
			for cx := cx0; cx <= cx1; cx++ {
				var hit bool
				if centerSample {
					cxm := float64(cx*unitsPerCell) + unitsPerCell/2
					cym := float64(cy*unitsPerCell) + unitsPerCell/2
					hit = pointInTriangle(w, cxm, cym)
				} else {
					hit = triangleHitsBox(w, float64(cx*unitsPerCell), float64(cy*unitsPerCell), float64((cx+1)*unitsPerCell), float64((cy+1)*unitsPerCell))
				}
				if hit {
					mark[cy*cols+cx] = true
				}
			}
		}
	}
}

// rasterizeObjects marks every 2 m cell overlapped by an object's collision
// triangles. Triangle vertices are in object-local world units; objects are
// placed in region-local units (1/10 m) and rotated by yaw around the Y axis.
// Assets that also carry elevated surfaces (city walls, gatehouses) are sampled
// at cell centres instead, so narrow passages under the wall-walk keep their
// full width rather than being closed by conservative cell overlap.
// Walkable Hotan fortress surfaces clear base terrain blocks on their footprint.
func rasterizeObjects(cache *assetCache, objects []objInstance, secX, secY, x0, y0, cols, rows int, flags []byte, objectMask []bool) (touched, newlyBlocked, withNav, withoutNav, walkable int) {
	blockedMark := make([]bool, cols*rows)
	clearMark := make([]bool, cols*rows)
	for _, ob := range objects {
		cos, sin := math.Cos(ob.yaw), math.Sin(ob.yaw)
		// LocalPosition is relative to the region file that lists the object;
		// an instance repeated in a neighbouring sector carries that sector's
		// local coordinates, so the same offset lands on the same world spot.
		baseX := float64((secX-x0)*cellsPerSector*unitsPerCell) + ob.x
		baseZ := float64((secY-y0)*cellsPerSector*unitsPerCell) + ob.z
		// Walkable platforms can still carry solid parts without a NavMeshObj
		// (cj_jang_gate's octagonal pond wall): block their mesh footprint.
		if hull := cache.pondHull(ob.asset); len(hull) >= 3 {
			world := make([]vec2, len(hull))
			minx, maxx, minz, maxz := math.Inf(1), math.Inf(-1), math.Inf(1), math.Inf(-1)
			for i, p := range hull {
				wx := baseX + p.x*cos - p.z*sin
				wz := baseZ + p.x*sin + p.z*cos
				world[i] = vec2{x: wx, z: wz}
				minx = math.Min(minx, wx)
				maxx = math.Max(maxx, wx)
				minz = math.Min(minz, wz)
				maxz = math.Max(maxz, wz)
			}
			cx0 := int(math.Floor(minx / unitsPerCell))
			cx1 := int(math.Floor(maxx / unitsPerCell))
			cy0 := int(math.Floor(minz / unitsPerCell))
			cy1 := int(math.Floor(maxz / unitsPerCell))
			if cx0 < 0 {
				cx0 = 0
			}
			if cy0 < 0 {
				cy0 = 0
			}
			if cx1 >= cols {
				cx1 = cols - 1
			}
			if cy1 >= rows {
				cy1 = rows - 1
			}
			for cy := cy0; cy <= cy1; cy++ {
				for cx := cx0; cx <= cx1; cx++ {
					cxm := float64(cx*unitsPerCell) + unitsPerCell/2
					cym := float64(cy*unitsPerCell) + unitsPerCell/2
					if pointInLoop(world, cxm, cym) {
						blockedMark[cy*cols+cx] = true
					}
				}
			}
		}
		if cache.isWalkableStructure(ob.asset) {
			walkable++
			if tris := cache.carveTrianglesForAsset(ob.asset); len(tris) > 0 {
				markObjectTriangles(clearMark, tris, baseX, baseZ, ob.yaw, cols, rows, false)
			}
			continue
		}
		tris := cache.trianglesForAsset(ob.asset)
		if len(tris) == 0 {
			withoutNav++
			continue
		}
		withNav++
		markObjectTriangles(blockedMark, tris, baseX, baseZ, ob.yaw, cols, rows, cache.overhead[ob.asset])
	}
	for i, hit := range blockedMark {
		if !hit {
			continue
		}
		touched++
		objectMask[i] = true
		if flags[i] != 2 {
			newlyBlocked++
		}
		flags[i] = 2
	}
	for i, clear := range clearMark {
		if !clear || blockedMark[i] {
			continue
		}
		flags[i] &^= 2
	}
	return touched, newlyBlocked, withNav, withoutNav, walkable
}

// ---------- flags ----------

func parseRange(s string) (int, int, error) {
	a, b, ok := strings.Cut(s, "-")
	if !ok {
		v, err := strconv.Atoi(s)
		return v, v, err
	}
	lo, err := strconv.Atoi(a)
	if err != nil {
		return 0, 0, err
	}
	hi, err := strconv.Atoi(b)
	if err != nil {
		return 0, 0, err
	}
	return lo, hi, nil
}

func parseXY(s string) (point, error) {
	a, b, ok := strings.Cut(s, ",")
	if !ok {
		return point{}, errors.New("expected x,y")
	}
	x, err := strconv.ParseFloat(strings.TrimSpace(a), 64)
	if err != nil {
		return point{}, err
	}
	y, err := strconv.ParseFloat(strings.TrimSpace(b), 64)
	if err != nil {
		return point{}, err
	}
	return point{X: x, Y: y}, nil
}

func parseLabels(s string) ([]labelSpec, error) {
	out := []labelSpec{}
	if strings.TrimSpace(s) == "" {
		return out, nil
	}
	for _, part := range strings.Split(s, ";") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		fields := strings.Split(part, "|")
		if len(fields) < 3 {
			return nil, fmt.Errorf("label %q: expected kind|text|x,y[|align]", part)
		}
		pt, err := parseXY(fields[2])
		if err != nil {
			return nil, fmt.Errorf("label %q: %w", part, err)
		}
		ls := labelSpec{Kind: fields[0], Text: fields[1], X: pt.X, Y: pt.Y}
		if len(fields) >= 4 {
			ls.Align = fields[3]
		}
		out = append(out, ls)
	}
	return out, nil
}

func main() {
	dataPath := flag.String("data", "", "path to Data.pk2 (navmesh archive)")
	mediaPath := flag.String("media", "", "path to Media.pk2 (minimap tiles archive)")
	outDir := flag.String("out", "", "output directory")
	xRange := flag.String("x", "", "sector x range, e.g. 166-169")
	yRange := flag.String("y", "", "sector y range, e.g. 95-98")
	id := flag.String("id", "jangan", "dataset id")
	name := flag.String("name", "Jangan", "display name")
	subtitle := flag.String("subtitle", "", "display subtitle")
	start := flag.String("start", "", "default start in local metres: x,y")
	goal := flag.String("goal", "", "default goal in local metres: x,y")
	labelsArg := flag.String("labels", "", "labels: kind|text|x,y[|align] separated by ';' (local metres)")
	viewArg := flag.String("view", "", "default camera center in local metres: x,y,zoom")
	dim := flag.Float64("dim", 0.2, "darkening overlay applied to the minimap backdrop (0..0.6)")
	noObjects := flag.Bool("no-objects", false, "skip BMS object collision rasterisation")
	world := flag.Bool("world", false, "build the whole-game world dataset (all NVM sectors + minimap tiles)")
	caves := flag.Bool("caves", false, "build all dungeon/cave datasets (DOF + BMS navmesh) into -out")
	caveOnly := flag.String("cave-only", "", "with -caves: only build dungeons whose DOF path matches this substring")
	jobs := flag.Int("jobs", 4, "parallel sector workers in -world mode")
	flag.Parse()
	if *caves {
		if *dataPath == "" || *outDir == "" {
			fatal(errors.New("-caves requires -data and -out"))
		}
		da, err := pk2.Open(*dataPath, "")
		if err != nil {
			fatal(err)
		}
		defer da.Close()
		if err := runCaves(da, *outDir, *caveOnly); err != nil {
			fatal(err)
		}
		return
	}
	if *world {
		if *dataPath == "" || *mediaPath == "" || *outDir == "" {
			fatal(errors.New("-world requires -data, -media and -out"))
		}
		da, err := pk2.Open(*dataPath, "")
		if err != nil {
			fatal(err)
		}
		defer da.Close()
		ma, err := pk2.Open(*mediaPath, "")
		if err != nil {
			fatal(err)
		}
		defer ma.Close()
		if err := runWorld(da, ma, *outDir, *dim, *noObjects, *jobs); err != nil {
			fatal(err)
		}
		return
	}

	if *dataPath == "" || *mediaPath == "" || *outDir == "" || *xRange == "" || *yRange == "" {
		flag.Usage()
		os.Exit(2)
	}
	x0, x1, err := parseRange(*xRange)
	if err != nil {
		fatal(err)
	}
	y0, y1, err := parseRange(*yRange)
	if err != nil {
		fatal(err)
	}
	nx, ny := x1-x0+1, y1-y0+1
	if nx <= 0 || ny <= 0 || nx*ny > 64 {
		fatal(errors.New("block must be 1..64 sectors"))
	}

	dataArchive, err := pk2.Open(*dataPath, "")
	if err != nil {
		fatal(err)
	}
	defer dataArchive.Close()
	mediaArchive, err := pk2.Open(*mediaPath, "")
	if err != nil {
		fatal(err)
	}
	defer mediaArchive.Close()

	cols := nx * cellsPerSector
	rows := ny * cellsPerSector
	heights := make([]int16, (cols+1)*(rows+1))
	flags := make([]byte, cols*rows)
	objectMask := make([]bool, cols*rows)

	// Minimap background: 256 px per 192 m sector, north at the top.
	bg := image.NewRGBA(image.Rect(0, 0, nx*tileSize, ny*tileSize))
	for py := 0; py < bg.Bounds().Dy(); py++ {
		for px := 0; px < bg.Bounds().Dx(); px++ {
			bg.SetRGBA(px, py, color.RGBA{14, 20, 24, 255})
		}
	}

	missing := 0
	counts := map[string]int{}
	for ly := 0; ly < ny; ly++ {
		sy := y0 + ly
		for lx := 0; lx < nx; lx++ {
			sx := x0 + lx
			sec, err := openNVM(dataArchive, sx, sy)
			if err != nil {
				missing++
				fmt.Fprintln(os.Stderr, "warning:", err)
				for cy := 0; cy < cellsPerSector; cy++ {
					for cx := 0; cx < cellsPerSector; cx++ {
						flags[(ly*cellsPerSector+cy)*cols+lx*cellsPerSector+cx] = 2
					}
				}
				continue
			}
			// Heights: NVM units are 0.1 m, stored here as int16 centimetres.
			for j := 0; j < vertsPerSector; j++ {
				for i := 0; i < vertsPerSector; i++ {
					cm := math.Round(sec.height(i, j) * 10)
					if cm > 32767 {
						cm = 32767
					} else if cm < -32768 {
						cm = -32768
					}
					heights[(ly*cellsPerSector+j)*(cols+1)+lx*cellsPerSector+i] = int16(cm)
				}
			}
			// Terrain cells: bit0 = blocked, bit1 = water below a surface plane.
			for cy := 0; cy < cellsPerSector; cy++ {
				for cx := 0; cx < cellsPerSector; cx++ {
					flag := sec.tileFlag(cx, cy)
					h := (sec.height(cx, cy) + sec.height(cx+1, cy) + sec.height(cx, cy+1) + sec.height(cx+1, cy+1)) / 4
					pi, pj := cx/16, cy/16
					water := sec.planeType(pi, pj) == 1 && h < sec.planeHeight(pi, pj)+1.0
					var cell byte
					switch {
					case flag&1 != 0:
						cell = 2 // blocked
						counts["terrainBlocked"]++
					case water:
						cell = 1 // water
						counts["water"]++
					default:
						counts["open"]++
					}
					flags[(ly*cellsPerSector+cy)*cols+lx*cellsPerSector+cx] = cell
				}
			}
			// Minimap tile.
			tileName := fmt.Sprintf("/minimap/%dx%d.ddj", sx, sy)
			tf := mediaArchive.Lookup(tileName)
			if tf == nil {
				fmt.Fprintln(os.Stderr, "warning: missing tile", tileName)
				continue
			}
			raw, err := mediaArchive.ReadFileAt(tf)
			if err != nil {
				fmt.Fprintln(os.Stderr, "warning: tile read", tileName, err)
				continue
			}
			img, err := ddj.Decode(raw)
			if err != nil {
				fmt.Fprintln(os.Stderr, "warning: tile decode", tileName, err)
				continue
			}
			ox := lx * tileSize
			oy := (ny - 1 - ly) * tileSize
			for py := 0; py < tileSize; py++ {
				for px := 0; px < tileSize; px++ {
					bg.Set(ox+px, oy+py, img.Pix.NRGBAAt(px*img.Width/tileSize, py*img.Height/tileSize))
				}
			}
		}
	}

	// Object collision: every object instance listed in any sector of the block.
	// Object positions are region-local world units; adding the sector offset
	// places them in block-local units even if they are anchored in a neighbour.
	objTouched, objNewlyBlocked, objWithNav, objWithoutNav, objWalkable, objInstances := 0, 0, 0, 0, 0, 0
	if !*noObjects {
		cache := newAssetCache(dataArchive)
		for ly := 0; ly < ny; ly++ {
			for lx := 0; lx < nx; lx++ {
				sx, sy := x0+lx, y0+ly
				sec, err := openNVM(dataArchive, sx, sy)
				if err != nil {
					continue
				}
				objs := parseObjects(sec.data)
				objInstances += len(objs)
				t, n, w, wo, wk := rasterizeObjects(cache, objs, sx, sy, x0, y0, cols, rows, flags, objectMask)
				objTouched += t
				objNewlyBlocked += n
				objWithNav += w
				objWithoutNav += wo
				objWalkable += wk
			}
		}
	}

	// Real vector footprints of the blocking objects (for the map overlay).
	var collisionShapes []collisionShape
	if !*noObjects {
		sectors := make([][2]int, 0, nx*ny)
		for ly := 0; ly < ny; ly++ {
			for lx := 0; lx < nx; lx++ {
				sectors = append(sectors, [2]int{x0 + lx, y0 + ly})
			}
		}
		collisionShapes = buildCollisionShapes(newAssetCache(dataArchive), sectors, x0, y0, cols, rows)
	}

	// Vector boundary of terrain-only collision cells (city walls, fences,
	// rocks) so the map can draw wall collisions next to object footprints.
	terrainShapes := terrainCollisionShapes(flags, objectMask, cols, rows)

	// Final flag totals after object rasterisation.
	waterCells, blockedCells, openCells := 0, 0, 0
	for _, f := range flags {
		switch f {
		case 1:
			waterCells++
		case 2:
			blockedCells++
		default:
			openCells++
		}
	}

	if err := os.MkdirAll(*outDir, 0o755); err != nil {
		fatal(err)
	}
	bgFile, err := os.Create(filepath.Join(*outDir, "tiles.png"))
	if err != nil {
		fatal(err)
	}
	enc := png.Encoder{CompressionLevel: png.BestCompression}
	if err := enc.Encode(bgFile, bg); err != nil {
		fatal(err)
	}
	bgFile.Close()

	hb := make([]byte, len(heights)*2)
	for i, v := range heights {
		binary.LittleEndian.PutUint16(hb[i*2:], uint16(v))
	}
	// Object collision mask: one bit per cell (LSB first), set when a blocking
	// object's BMS navmesh triangles overlap the cell.
	maskBytes := make([]byte, (len(objectMask)+7)/8)
	objectMaskCells := 0
	for i, hit := range objectMask {
		if hit {
			maskBytes[i>>3] |= 1 << uint(i&7)
			objectMaskCells++
		}
	}

	ds := dataset{
		Format:                 "navlab-terrain-v1",
		ID:                     *id,
		Name:                   *name,
		Subtitle:               *subtitle,
		Source:                 "Silkroad NVM navmesh + BMS object navmeshes + minimap tiles (PK2 extraction)",
		Cols:                   cols,
		Rows:                   rows,
		CellSize:               2,
		Sector:                 sectorInfo{X0: x0, Y0: y0, Cols: nx, Rows: ny, Size: sectorMeters},
		Origin:                 point{X: float64(x0-135) * sectorMeters, Y: float64(y0-92) * sectorMeters},
		HeightUnit:             0.01,
		Heights:                base64.StdEncoding.EncodeToString(hb),
		Flags:                  base64.StdEncoding.EncodeToString(flags),
		ObjectMask:             base64.StdEncoding.EncodeToString(maskBytes),
		CollisionShapeList:     collisionShapes,
		TerrainCollisionShapes: terrainShapes,
		Background:             backgroundInfo{File: "tiles.png", PPM: float64(tileSize) / float64(sectorMeters), Dim: *dim},
		Defaults:               map[string]any{},
		Features: map[string]any{
			"sectorSize":      sectorMeters,
			"waterRule":       "flood plane below terrain",
			"objectCollision": "NVM object list + BMS NavMeshObj triangles",
		},
		Stats: map[string]int{
			"open":              openCells,
			"water":             waterCells,
			"blocked":           blockedCells,
			"terrainBlocked":    counts["terrainBlocked"],
			"objectBlocked":     objNewlyBlocked,
			"objectCells":       objectMaskCells,
			"objectInstances":   objInstances,
			"objectsBlocking":   objWithNav,
			"objectsWalkable":   objWalkable,
			"objectsWithoutNav": objWithoutNav,
		},
	}
	if *start != "" {
		pt, err := parseXY(*start)
		if err != nil {
			fatal(err)
		}
		ds.Defaults["start"] = pt
	}
	if *goal != "" {
		pt, err := parseXY(*goal)
		if err != nil {
			fatal(err)
		}
		ds.Defaults["goal"] = pt
	}
	labels, err := parseLabels(*labelsArg)
	if err != nil {
		fatal(err)
	}
	ds.Labels = labels
	if *viewArg != "" {
		parts := strings.Split(*viewArg, ",")
		if len(parts) != 3 {
			fatal(errors.New("view: expected x,y,zoom"))
		}
		fx, errX := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
		fy, errY := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
		fz, errZ := strconv.ParseFloat(strings.TrimSpace(parts[2]), 64)
		if errX != nil || errY != nil || errZ != nil {
			fatal(errors.New("view: expected numeric x,y,zoom"))
		}
		ds.Defaults["view"] = map[string]float64{"x": fx, "y": fy, "zoom": fz}
	}
	js, err := json.MarshalIndent(ds, "", " ")
	if err != nil {
		fatal(err)
	}
	if err := os.WriteFile(filepath.Join(*outDir, "terrain.json"), append(js, '\n'), 0o644); err != nil {
		fatal(err)
	}
	fmt.Printf("wrote %s: %d sectors (%d missing), %dx%d cells\n", *outDir, nx*ny, missing, cols, rows)
	fmt.Printf("  cells: open=%d water=%d blocked=%d (terrain=%d, objects added=%d)\n", openCells, waterCells, blockedCells, counts["terrainBlocked"], objNewlyBlocked)
	fmt.Printf("  objects: %d listed (%d blocking, %d walkable structures, %d without navmesh), %d cells touched\n", objInstances, objWithNav, objWalkable, objWithoutNav, objTouched)
	loopCount, pointCount := 0, 0
	for _, sh := range collisionShapes {
		loopCount += len(sh.Loops)
		for _, l := range sh.Loops {
			pointCount += len(l) / 2
		}
	}
	fmt.Printf("  collision shapes: %d objects, %d loops, %d points\n", len(collisionShapes), loopCount, pointCount)
	tLoopCount, tPointCount := 0, 0
	for _, sh := range terrainShapes {
		tLoopCount += len(sh.Loops)
		for _, l := range sh.Loops {
			tPointCount += len(l) / 2
		}
	}
	fmt.Printf("  terrain collision shapes: %d loops, %d points\n", tLoopCount, tPointCount)
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "navlabmap:", err)
	os.Exit(1)
}
