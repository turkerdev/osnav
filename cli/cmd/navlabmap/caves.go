package main

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/turkerdev/osnav/pk2"
)

// Cave / dungeon datasets. Dungeons in Silkroad are DOF layouts whose blocks
// hold BSR meshes with BMS NavMeshObj triangles. Unlike the overworld there is
// no 96x96 NVM height grid: walkable floor is the navmesh triangles, often
// multi-level, and coordinates are dungeon-local (region 0x8000 | id).
//
// We rasterize every walkable triangle into the same 2 m / 192 m sector grid as
// the whole-world dataset, so the browser and engine exporter can reuse the
// streaming terrain source. Sparse sectors are written only
// where walkable floor exists; a generated map backdrop (tiles + overview)
// shows the cave floor, and the exported nav graph uses the real dungeon
// region id with raw dungeon coordinates.

// ---------- DOF parsing ----------

type caveReader struct {
	b []byte
	o int
}

func (r *caveReader) need(n int) bool { return r.o+n <= len(r.b) }
func (r *caveReader) u8() byte {
	if !r.need(1) {
		panic("cave: eof u8")
	}
	v := r.b[r.o]
	r.o++
	return v
}
func (r *caveReader) u16() uint16 {
	if !r.need(2) {
		panic("cave: eof u16")
	}
	v := binary.LittleEndian.Uint16(r.b[r.o:])
	r.o += 2
	return v
}
func (r *caveReader) u32() uint32 {
	if !r.need(4) {
		panic("cave: eof u32")
	}
	v := binary.LittleEndian.Uint32(r.b[r.o:])
	r.o += 4
	return v
}
func (r *caveReader) f32() float32 { return math.Float32frombits(r.u32()) }
func (r *caveReader) str() string {
	n := r.u32()
	if !r.need(int(n)) {
		panic("cave: eof str")
	}
	s := string(r.b[r.o : r.o+int(n)])
	r.o += int(n)
	return s
}
func (r *caveReader) vec3() (float32, float32, float32) {
	return r.f32(), r.f32(), r.f32()
}

type caveDOFBlock struct {
	path  string
	name  string
	pos   [3]float32
	yaw   float32
	floor uint32
}

type caveDOF struct {
	region uint16
	blocks []caveDOFBlock
}

func parseCaveDOF(b []byte) (*caveDOF, error) {
	if len(b) < 44 || string(b[:12]) != "JMXVDOF 0101" {
		return nil, fmt.Errorf("not a JMXVDOF 0101 file")
	}
	r := &caveReader{b: b, o: 12}
	var offs [8]uint32
	for i := range offs {
		offs[i] = r.u32()
	}
	_ = r.u32()
	_ = r.str()
	_ = r.u32()
	_ = r.u32()
	region := r.u16()
	r.o = int(offs[0])
	bc := r.u32()
	if bc > 10000 {
		return nil, fmt.Errorf("implausible block count %d", bc)
	}
	info := &caveDOF{region: region, blocks: make([]caveDOFBlock, 0, bc)}
	for bi := uint32(0); bi < bc; bi++ {
		var bl caveDOFBlock
		bl.path = r.str()
		bl.name = r.str()
		_ = r.u32()
		bl.pos[0], bl.pos[1], bl.pos[2] = r.vec3()
		bl.yaw = r.f32()
		_ = r.u32()
		for i := 0; i < 6; i++ {
			r.f32()
		}
		_ = r.u32()
		r.f32()
		r.f32()
		r.f32()
		r.f32()
		if r.u8() != 0 {
			for i := 0; i < 4; i++ {
				r.f32()
			}
		}
		if r.u8() != 0 {
			r.vec3()
			r.vec3()
			r.u32()
		}
		_ = r.str()
		_ = r.u32() // room
		bl.floor = r.u32()
		cn := r.u32()
		if cn > 4096 {
			return nil, fmt.Errorf("implausible connection count %d", cn)
		}
		r.o += int(cn) * 4
		vn := r.u32()
		r.o += int(vn) * 4
		on := r.u32()
		_ = r.u32()
		for i := uint32(0); i < on; i++ {
			_ = r.str()
			_ = r.str()
			r.vec3()
			r.vec3()
			r.vec3()
			fl := r.u32()
			_ = r.u32()
			r.f32()
			if fl&4 != 0 {
				r.u32()
			}
		}
		ln := r.u32()
		for i := uint32(0); i < ln; i++ {
			_ = r.str()
			r.vec3()
			for k := 0; k < 9; k++ {
				r.f32()
			}
			r.f32()
			r.f32()
			r.f32()
		}
		info.blocks = append(info.blocks, bl)
	}
	return info, nil
}

// ---------- BMS navmesh triangles ----------

var caveBMSRe = regexp.MustCompile(`(?i)[a-z0-9_\\/.:-]+\.bms`)

type caveTri [3][3]float64 // vertex [x, height, z] in raw dungeon metres

// parseCaveNavTriangles reads the NavMeshObj section of a JMXVBMS file. Cells
// are 8 bytes, plus one EventZoneData byte when header.NavFlag has bit 2 set
// (many dungeon meshes carry event zones and use 9-byte cells).
func parseCaveNavTriangles(data []byte) []caveTri {
	if len(data) < 100 || string(data[:8]) != "JMXVBMS " {
		return nil
	}
	u32 := func(off int) uint32 {
		if off+4 > len(data) {
			return 0
		}
		return binary.LittleEndian.Uint32(data[off:])
	}
	offNav := int(u32(40))
	navFlag := u32(56)
	if offNav <= 0 || offNav+8 > len(data) {
		return nil
	}
	o := offNav
	nv := int(u32(o))
	o += 4
	if nv < 0 || nv > 500000 || o+nv*13+4 > len(data) {
		return nil
	}
	verts := make([][3]float64, nv)
	for i := 0; i < nv; i++ {
		verts[i] = [3]float64{
			float64(math.Float32frombits(u32(o + i*13))),
			float64(math.Float32frombits(u32(o + i*13 + 4))),
			float64(math.Float32frombits(u32(o + i*13 + 8))),
		}
	}
	o += nv * 13
	nc := int(u32(o))
	o += 4
	stride := 8
	if navFlag&2 != 0 {
		stride = 9
	}
	if nc < 0 || nc > 500000 || o+nc*stride > len(data) {
		return nil
	}
	out := make([]caveTri, 0, nc)
	for i := 0; i < nc; i++ {
		a := int(binary.LittleEndian.Uint16(data[o+i*stride:]))
		b := int(binary.LittleEndian.Uint16(data[o+i*stride+2:]))
		c := int(binary.LittleEndian.Uint16(data[o+i*stride+4:]))
		if a >= nv || b >= nv || c >= nv {
			continue
		}
		out = append(out, caveTri{verts[a], verts[b], verts[c]})
	}
	return out
}

type caveLoader struct {
	data     *pk2.Archive
	bsrCache map[string][]string
	bmsCache map[string][]caveTri
}

func newCaveLoader(a *pk2.Archive) *caveLoader {
	return &caveLoader{data: a, bsrCache: map[string][]string{}, bmsCache: map[string][]caveTri{}}
}

func (l *caveLoader) bmsPaths(bsrPath string) []string {
	if p, ok := l.bsrCache[bsrPath]; ok {
		return p
	}
	raw, err := l.data.ReadFile(bsrPath)
	if err != nil {
		l.bsrCache[bsrPath] = nil
		return nil
	}
	seen := map[string]bool{}
	var out []string
	for _, m := range caveBMSRe.FindAll(raw, -1) {
		p := strings.ToLower(strings.ReplaceAll(string(m), "\\", "/"))
		if !strings.HasPrefix(p, "/") {
			p = "/" + p
		}
		if seen[p] {
			continue
		}
		seen[p] = true
		out = append(out, p)
	}
	l.bsrCache[bsrPath] = out
	return out
}

func (l *caveLoader) bmsTris(path string) []caveTri {
	if t, ok := l.bmsCache[path]; ok {
		return t
	}
	raw, err := l.data.ReadFile(path)
	if err != nil {
		l.bmsCache[path] = nil
		return nil
	}
	t := parseCaveNavTriangles(raw)
	l.bmsCache[path] = t
	return t
}

// blockTriangles returns a block's walkable triangles in raw dungeon metres,
// transformed by the block position/yaw (decimetres -> metres).
func (l *caveLoader) blockTriangles(bl caveDOFBlock) []caveTri {
	bsr := "/" + strings.ToLower(strings.ReplaceAll(bl.path, "\\", "/"))
	blocks := l.bmsPaths(bsr)
	if len(blocks) == 0 {
		return nil
	}
	cos, sin := math.Cos(float64(bl.yaw)), math.Sin(float64(bl.yaw))
	px, py, pz := float64(bl.pos[0]), float64(bl.pos[1]), float64(bl.pos[2])
	var out []caveTri
	for _, p := range blocks {
		for _, t := range l.bmsTris(p) {
			var tr caveTri
			for k := 0; k < 3; k++ {
				v := t[k]
				tr[k] = [3]float64{
					(px + v[0]*cos - v[2]*sin) / 10,
					(py + v[1]) / 10,
					(pz + v[0]*sin + v[2]*cos) / 10,
				}
			}
			out = append(out, tr)
		}
	}
	return out
}

// ---------- rasterized cave map ----------

type caveMap struct {
	id, name, dungeon, dungeonName string
	region                         int
	floor                          int // 1-based floor when split, else 0
	dofPath                        string
	tris                           []caveTri
	minH, maxH                     float64
}

type caveGrid struct {
	secX0, secY0     int
	secCols, secRows int
	width, height    float64 // frame metres
	cols, rows       int     // 2 m cells
	flags            []byte  // 0 open, 2 blocked
	cellH            []float32
	cellN            []uint16
	vh               []float32 // (cols+1)*(rows+1)
	openCells        int
	minX, maxX       float64 // raw metres bounds of triangles
	minZ, maxZ       float64
	originX, originY float64
}

func rasterizeCave(tris []caveTri) *caveGrid {
	b := [4]float64{math.Inf(1), math.Inf(-1), math.Inf(1), math.Inf(-1)}
	for _, t := range tris {
		for k := 0; k < 3; k++ {
			x, z := t[k][0], t[k][2]
			if x < b[0] {
				b[0] = x
			}
			if x > b[1] {
				b[1] = x
			}
			if z < b[2] {
				b[2] = z
			}
			if z > b[3] {
				b[3] = z
			}
		}
	}
	secX0 := int(math.Floor(b[0] / sectorMeters))
	secY0 := int(math.Floor(b[2] / sectorMeters))
	secCols := int(math.Floor(b[1]/sectorMeters)) - secX0 + 1
	secRows := int(math.Floor(b[3]/sectorMeters)) - secY0 + 1
	if secCols < 1 {
		secCols = 1
	}
	if secRows < 1 {
		secRows = 1
	}
	cols := secCols * cellsPerSector
	rows := secRows * cellsPerSector
	g := &caveGrid{
		secX0: secX0, secY0: secY0, secCols: secCols, secRows: secRows,
		width: float64(secCols * sectorMeters), height: float64(secRows * sectorMeters),
		cols: cols, rows: rows,
		flags: make([]byte, cols*rows), cellH: make([]float32, cols*rows), cellN: make([]uint16, cols*rows),
		vh:   make([]float32, (cols+1)*(rows+1)),
		minX: b[0], maxX: b[1], minZ: b[2], maxZ: b[3],
		originX: float64(secX0 * sectorMeters), originY: float64(secY0 * sectorMeters),
	}
	for i := range g.flags {
		g.flags[i] = 2 // blocked
	}
	const cell = 2.0
	for _, t := range tris {
		x0 := math.Min(t[0][0], math.Min(t[1][0], t[2][0])) - g.originX
		x1 := math.Max(t[0][0], math.Max(t[1][0], t[2][0])) - g.originX
		z0 := math.Min(t[0][2], math.Min(t[1][2], t[2][2])) - g.originY
		z1 := math.Max(t[0][2], math.Max(t[1][2], t[2][2])) - g.originY
		d := (t[1][2]-t[2][2])*(t[0][0]-t[2][0]) + (t[2][0]-t[1][0])*(t[0][2]-t[2][2])
		if math.Abs(d) < 1e-9 {
			continue
		}
		cx0 := int(math.Floor(x0 / cell))
		cx1 := int(math.Floor(x1 / cell))
		cz0 := int(math.Floor(z0 / cell))
		cz1 := int(math.Floor(z1 / cell))
		if cx0 < 0 {
			cx0 = 0
		}
		if cz0 < 0 {
			cz0 = 0
		}
		if cx1 >= cols {
			cx1 = cols - 1
		}
		if cz1 >= rows {
			cz1 = rows - 1
		}
		if (cx1-cx0+1)*(cz1-cz0+1) > 2_500_000 {
			// safety cap; huge triangles are not expected in a walkable mesh
			continue
		}
		for cz := cz0; cz <= cz1; cz++ {
			pz := (float64(cz)+0.5)*cell + g.originY
			for cx := cx0; cx <= cx1; cx++ {
				px := (float64(cx)+0.5)*cell + g.originX
				l1 := ((t[1][2]-t[2][2])*(px-t[2][0]) + (t[2][0]-t[1][0])*(pz-t[2][2])) / d
				l2 := ((t[2][2]-t[0][2])*(px-t[2][0]) + (t[0][0]-t[2][0])*(pz-t[2][2])) / d
				l3 := 1 - l1 - l2
				if l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9 {
					continue
				}
				h := l1*t[0][1] + l2*t[1][1] + l3*t[2][1]
				idx := cz*cols + cx
				if g.flags[idx] != 0 {
					g.flags[idx] = 0
					g.openCells++
				}
				n := g.cellN[idx]
				if n < 60000 {
					g.cellH[idx] = float32((float64(g.cellH[idx])*float64(n) + h) / float64(n+1))
					g.cellN[idx] = n + 1
				}
			}
		}
	}
	// Vertex heights: average of adjacent open cells (every open cell corner
	// touches at least one open cell, so all corners of walkable cells are set;
	// blocked regions get a harmless 0).
	w := cols + 1
	for iy := 0; iy <= rows; iy++ {
		for ix := 0; ix <= cols; ix++ {
			var sum float64
			var n int
			for dy := -1; dy <= 0; dy++ {
				cy := iy + dy
				if cy < 0 || cy >= rows {
					continue
				}
				for dx := -1; dx <= 0; dx++ {
					cx := ix + dx
					if cx < 0 || cx >= cols {
						continue
					}
					idx := cy*cols + cx
					if g.flags[idx] == 0 {
						sum += float64(g.cellH[idx])
						n++
					}
				}
			}
			if n > 0 {
				g.vh[iy*w+ix] = float32(sum / float64(n))
			}
		}
	}
	return g
}

// ---------- map graphics ----------

func clamp8(v float64) uint8 {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return uint8(v)
}

type cavePalette struct {
	minH, maxH float64
}

func (p cavePalette) color(h float64) (float64, float64, float64) {
	t := 0.5
	if p.maxH > p.minH {
		t = (h - p.minH) / (p.maxH - p.minH)
	}
	if t < 0 {
		t = 0
	}
	if t > 1 {
		t = 1
	}
	return 88 + 96*t, 78 + 82*t, 60 + 50*t
}

func pixelNoise(px, py, sx, sy int) float64 {
	h := uint32(px)*374761393 + uint32(py)*668265263 + uint32(sx)*144269504 + uint32(sy)*2246822519
	h ^= h >> 13
	h *= 1274126177
	h ^= h >> 16
	return float64(int(h%17)-8) * 0.9
}

func (m *caveMap) renderTiles(outDir string, g *caveGrid, sectorKeys []string) (int, error) {
	pal := cavePalette{m.minH, m.maxH}
	buckets := map[[2]int][]int{}
	for ti, t := range m.tris {
		fx0 := t[0][0]
		fx1 := t[0][0]
		fz0 := t[0][2]
		fz1 := t[0][2]
		for k := 1; k < 3; k++ {
			if t[k][0] < fx0 {
				fx0 = t[k][0]
			}
			if t[k][0] > fx1 {
				fx1 = t[k][0]
			}
			if t[k][2] < fz0 {
				fz0 = t[k][2]
			}
			if t[k][2] > fz1 {
				fz1 = t[k][2]
			}
		}
		sx0 := int(math.Floor((fx0 - g.originX) / sectorMeters))
		sx1 := int(math.Floor((fx1 - g.originX) / sectorMeters))
		sy0 := int(math.Floor((fz0 - g.originY) / sectorMeters))
		sy1 := int(math.Floor((fz1 - g.originY) / sectorMeters))
		if sx0 < 0 {
			sx0 = 0
		}
		if sy0 < 0 {
			sy0 = 0
		}
		if sx1 >= g.secCols {
			sx1 = g.secCols - 1
		}
		if sy1 >= g.secRows {
			sy1 = g.secRows - 1
		}
		for sy := sy0; sy <= sy1; sy++ {
			for sx := sx0; sx <= sx1; sx++ {
				buckets[[2]int{sx, sy}] = append(buckets[[2]int{sx, sy}], ti)
			}
		}
	}
	if err := os.MkdirAll(filepath.Join(outDir, "tiles"), 0o755); err != nil {
		return 0, err
	}
	bg := color.RGBA{15, 20, 24, 255}
	const T = 256
	written := 0
	for _, key := range sectorKeys {
		fx := int(math.Round(g.originX/sectorMeters)) - g.secX0
		_ = fx
		// parse raw sector key "<sx>_<sy>"
		var sx, sy int
		if _, err := fmt.Sscanf(key, "%d_%d", &sx, &sy); err != nil {
			continue
		}
		sfx := sx - g.secX0
		sfy := sy - g.secY0
		img := image.NewRGBA(image.Rect(0, 0, T, T))
		for i := 0; i < len(img.Pix); i += 4 {
			img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = bg.R, bg.G, bg.B, 255
		}
		bx := g.originX + float64(sfx*sectorMeters)
		by := g.originY + float64(sfy*sectorMeters)
		for _, ti := range buckets[[2]int{sfx, sfy}] {
			t := m.tris[ti]
			var px, py [3]float64
			for k := 0; k < 3; k++ {
				px[k] = (t[k][0] - bx) / sectorMeters * T
				py[k] = (1 - (t[k][2]-by)/sectorMeters) * T
			}
			d := (py[1]-py[2])*(px[0]-px[2]) + (px[2]-px[1])*(py[0]-py[2])
			if math.Abs(d) < 1e-12 {
				continue
			}
			minPX := int(math.Floor(math.Min(px[0], math.Min(px[1], px[2]))))
			maxPX := int(math.Ceil(math.Max(px[0], math.Max(px[1], px[2]))))
			minPY := int(math.Floor(math.Min(py[0], math.Min(py[1], py[2]))))
			maxPY := int(math.Ceil(math.Max(py[0], math.Max(py[1], py[2]))))
			if minPX < 0 {
				minPX = 0
			}
			if minPY < 0 {
				minPY = 0
			}
			if maxPX >= T {
				maxPX = T - 1
			}
			if maxPY >= T {
				maxPY = T - 1
			}
			for qy := minPY; qy <= maxPY; qy++ {
				cy := float64(qy) + 0.5
				for qx := minPX; qx <= maxPX; qx++ {
					cx := float64(qx) + 0.5
					l1 := ((py[1]-py[2])*(cx-px[2]) + (px[2]-px[1])*(cy-py[2])) / d
					l2 := ((py[2]-py[0])*(cx-px[2]) + (px[0]-px[2])*(cy-py[2])) / d
					l3 := 1 - l1 - l2
					if l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6 {
						continue
					}
					h := l1*t[0][1] + l2*t[1][1] + l3*t[2][1]
					r, gg, b := pal.color(h)
					n := pixelNoise(qx, qy, sx, sy)
					img.SetRGBA(qx, qy, color.RGBA{clamp8(r + n), clamp8(gg + n*0.85), clamp8(b + n*0.6), 255})
				}
			}
		}
		path := filepath.Join(outDir, "tiles", fmt.Sprintf("%dx%d.jpg", sx, sy))
		f, err := os.Create(path)
		if err != nil {
			return written, err
		}
		err = jpeg.Encode(f, img, &jpeg.Options{Quality: 82})
		f.Close()
		if err != nil {
			return written, err
		}
		written++
	}
	return written, nil
}

func (m *caveMap) renderOverview(g *caveGrid) *image.RGBA {
	pal := cavePalette{m.minH, m.maxH}
	maxDim := 1400.0
	scale := maxDim / math.Max(g.width, g.height)
	ovW := int(math.Round(g.width * scale))
	ovH := int(math.Round(g.height * scale))
	if ovW < 16 {
		ovW = 16
	}
	if ovH < 16 {
		ovH = 16
	}
	img := image.NewRGBA(image.Rect(0, 0, ovW, ovH))
	for py := 0; py < ovH; py++ {
		fz := g.height - (float64(py)+0.5)*g.height/float64(ovH)
		cy := int(fz / 2)
		for px := 0; px < ovW; px++ {
			fx := (float64(px) + 0.5) * g.width / float64(ovW)
			cx := int(fx / 2)
			var c color.RGBA
			c = color.RGBA{15, 20, 24, 255}
			if cx >= 0 && cx < g.cols && cy >= 0 && cy < g.rows {
				idx := cy*g.cols + cx
				if g.flags[idx] == 0 {
					r, gg, b := pal.color(float64(g.cellH[idx]))
					n := pixelNoise(px, py, 17, 29) * 0.8
					c = color.RGBA{clamp8(r + n), clamp8(gg + n*0.85), clamp8(b + n*0.6), 255}
				}
			}
			img.SetRGBA(px, py, c)
		}
	}
	return img
}

// ---------- routing defaults (largest component, BFS start/goal) ----------

func caveDefaults(g *caveGrid) (startX, startY, goalX, goalY float64) {
	n := g.cols * g.rows
	visited := make([]bool, n)
	type cell struct{ x, y int }
	queue := make([]int, 0, 1024)
	var bestComp []int
	for i := 0; i < n; i++ {
		if g.flags[i] != 0 || visited[i] {
			continue
		}
		visited[i] = true
		queue = queue[:0]
		queue = append(queue, i)
		comp := []int{i}
		for q := 0; q < len(queue); q++ {
			cur := queue[q]
			cx, cy := cur%g.cols, cur/g.cols
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					if dx == 0 && dy == 0 {
						continue
					}
					nx, ny := cx+dx, cy+dy
					if nx < 0 || ny < 0 || nx >= g.cols || ny >= g.rows {
						continue
					}
					j := ny*g.cols + nx
					if g.flags[j] != 0 || visited[j] {
						continue
					}
					visited[j] = true
					queue = append(queue, j)
					comp = append(comp, j)
				}
			}
		}
		if len(comp) > len(bestComp) {
			bestComp = append(bestComp[:0:0], comp...)
		}
	}
	if len(bestComp) == 0 {
		return g.width / 2, g.height / 2, g.width / 2, g.height / 2
	}
	var mx, my float64
	for _, idx := range bestComp {
		mx += float64(idx%g.cols) + 0.5
		my += float64(idx/g.cols) + 0.5
	}
	mx /= float64(len(bestComp))
	my /= float64(len(bestComp))
	interior := func(idx int) bool {
		cx, cy := idx%g.cols, idx/g.cols
		for dy := -1; dy <= 1; dy++ {
			for dx := -1; dx <= 1; dx++ {
				nx, ny := cx+dx, cy+dy
				if nx < 0 || ny < 0 || nx >= g.cols || ny >= g.rows || g.flags[ny*g.cols+nx] != 0 {
					return false
				}
			}
		}
		return true
	}
	startIdx := bestComp[0]
	bestScore := math.Inf(1)
	for _, idx := range bestComp {
		cx, cy := float64(idx%g.cols)+0.5, float64(idx/g.cols)+0.5
		score := math.Hypot(cx-mx, cy-my)
		if !interior(idx) {
			score += 1000
		}
		// prefer low local height variation (flat floors)
		var hmin, hmax float64 = math.Inf(1), math.Inf(-1)
		for dy := -1; dy <= 1; dy++ {
			for dx := -1; dx <= 1; dx++ {
				j := (idx/g.cols+dy)*g.cols + idx%g.cols + dx
				h := float64(g.cellH[j])
				if h < hmin {
					hmin = h
				}
				if h > hmax {
					hmax = h
				}
			}
		}
		score += (hmax - hmin) * 5
		if score < bestScore {
			bestScore = score
			startIdx = idx
		}
	}
	// BFS from start for a goal ~80-140 m away (inside the 3x3 bake window).
	dist := make(map[int]int, len(bestComp))
	dist[startIdx] = 0
	queue = queue[:0]
	queue = append(queue, startIdx)
	goalIdx := startIdx
	bestGoal := -1
	for q := 0; q < len(queue); q++ {
		cur := queue[q]
		cd := dist[cur]
		cx, cy := cur%g.cols, cur/g.cols
		cand := interior(cur) && cd <= 72 && cd > bestGoal
		if cand {
			bestGoal = cd
			goalIdx = cur
		} else if bestGoal < 0 && cd > bestGoal {
			bestGoal = cd
			goalIdx = cur
		}
		for dy := -1; dy <= 1; dy++ {
			for dx := -1; dx <= 1; dx++ {
				if dx == 0 && dy == 0 {
					continue
				}
				nx, ny := cx+dx, cy+dy
				if nx < 0 || ny < 0 || nx >= g.cols || ny >= g.rows {
					continue
				}
				j := ny*g.cols + nx
				if g.flags[j] != 0 {
					continue
				}
				if _, ok := dist[j]; ok {
					continue
				}
				dist[j] = cd + 1
				queue = append(queue, j)
			}
		}
	}
	toXY := func(idx int) (float64, float64) {
		return (float64(idx%g.cols) + 0.5) * 2, (float64(idx/g.cols) + 0.5) * 2
	}
	startX, startY = toXY(startIdx)
	goalX, goalY = toXY(goalIdx)
	return
}

// ---------- dataset writer ----------

type caveLayerRef struct {
	Floor int    `json:"floor"`
	Name  string `json:"name"`
	URL   string `json:"url"`
}

type caveIndexEntry struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Dungeon     string         `json:"dungeon"`
	DungeonName string         `json:"dungeonName"`
	Region      int            `json:"region"`
	Floor       int            `json:"floor,omitempty"`
	Floors      int            `json:"floors,omitempty"`
	Subtitle    string         `json:"subtitle"`
	URL         string         `json:"url,omitempty"`
	Layers      []caveLayerRef `json:"layers,omitempty"`
	Width       float64        `json:"width"`
	Height      float64        `json:"height"`
	OpenCells   int            `json:"openCells"`
	Triangles   int            `json:"triangles"`
	Sectors     int            `json:"sectors"`
}

type caveIndex struct {
	Format string           `json:"format"`
	Caves  []caveIndexEntry `json:"caves"`
}

type caveManifest struct {
	Format      string          `json:"format"`
	Kind        string          `json:"kind"`
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Subtitle    string          `json:"subtitle"`
	RegionID    int             `json:"regionId"`
	Dungeon     string          `json:"dungeon"`
	DungeonName string          `json:"dungeonName"`
	Floor       int             `json:"floor,omitempty"`
	CellSize    int             `json:"cellSize"`
	SectorSize  int             `json:"sectorSize"`
	HeightUnit  float64         `json:"heightUnit"`
	SectorX0    int             `json:"sectorX0"`
	SectorY0    int             `json:"sectorY0"`
	SectorCols  int             `json:"sectorCols"`
	SectorRows  int             `json:"sectorRows"`
	Width       int             `json:"width"`
	Height      int             `json:"height"`
	Origin      point           `json:"origin"`
	Background  worldBackground `json:"background"`
	TilesDir    string          `json:"tilesDir"`
	TileExt     string          `json:"tileExt"`
	Sectors     []string        `json:"sectors"`
	Tiles       []string        `json:"tiles"`
	Defaults    map[string]any  `json:"defaults"`
	Stats       map[string]int  `json:"stats"`
}

var dungeonInfoRe = regexp.MustCompile(`(\d+)\s+(\d+)\s+"([^"]+)"`)

type caveDungeonDef struct {
	enabled bool
	idx     int
	dofPath string
}

func parseCaveDungeonInfo(raw []byte) []caveDungeonDef {
	var out []caveDungeonDef
	for _, line := range strings.Split(string(raw), "\n") {
		m := dungeonInfoRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		var en, idx int
		fmt.Sscanf(m[1], "%d", &en)
		fmt.Sscanf(m[2], "%d", &idx)
		out = append(out, caveDungeonDef{
			enabled: en != 0,
			idx:     idx,
			dofPath: strings.ReplaceAll(m[3], "\\", "/"),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].idx < out[j].idx })
	return out
}

func caveDungeonDisplay(dofBase string) (dungeon, name string) {
	b := strings.ToLower(strings.TrimSuffix(dofBase, filepath.Ext(dofBase)))
	switch {
	case b == "dunhwang_cv":
		return "dunhwang_cv", "Dunhwang Cavern"
	case b == "fortress_dungeon":
		return b, "Fortress Dungeon"
	case b == "flame":
		return b, "Flame Dungeon"
	case b == "gm_event":
		return b, "GM Event Dungeon"
	case b == "prison":
		return b, "Prison"
	case b == "event":
		return b, "Event Dungeon"
	case b == "boss_dungeon":
		return b, "Boss Dungeon"
	case b == "bagh_mong_boss":
		return b, "Bagh Mong Boss"
	case b == "secret_tomb_top":
		return b, "Secret Tomb · Top"
	case b == "secret_tomb_bottom":
		return b, "Secret Tomb · Bottom"
	case b == "hide":
		return b, "Jupiter Hide"
	case strings.HasPrefix(b, "piety_boss_"):
		return b, "Piety Boss · " + strings.ToUpper(strings.TrimPrefix(b, "piety_boss_"))
	case b == "pha_cv":
		return b, "Pharaoh's Tomb"
	case strings.HasPrefix(b, "pha_cv_"):
		n := strings.TrimPrefix(b, "pha_cv_")
		return b, "Pharaoh's Tomb · " + strings.ToUpper(n[:1]) + n[1:]
	case b == "st_seth":
		return b, "Pharaoh's Tomb · Seth"
	case strings.HasPrefix(b, "jinsi_floor"):
		f := strings.TrimPrefix(b, "jinsi_floor")
		return "jinsi", "Jinsi Cave " + strings.TrimLeft(f, "0") + "F"
	}
	// fallback: title-cased words
	words := strings.Fields(strings.ReplaceAll(b, "_", " "))
	for i, w := range words {
		if len(w) > 0 {
			words[i] = strings.ToUpper(w[:1]) + w[1:]
		}
	}
	return b, strings.Join(words, " ")
}

// caveBlockGeo is one DOF block's walkable triangles plus the 2 m raw cells
// they cover, used to keep vertically stacked surfaces out of the same storey
// layer (a heightfield layer can only hold one height per cell).
type caveBlockGeo struct {
	bl    caveDOFBlock
	tris  []caveTri
	minH  float64
	maxH  float64
	cells map[uint64][2]float64
}

func caveBlockCells(tris []caveTri) map[uint64][2]float64 {
	const cell = 2.0
	out := map[uint64][2]float64{}
	for _, t := range tris {
		x0 := math.Min(t[0][0], math.Min(t[1][0], t[2][0]))
		x1 := math.Max(t[0][0], math.Max(t[1][0], t[2][0]))
		z0 := math.Min(t[0][2], math.Min(t[1][2], t[2][2]))
		z1 := math.Max(t[0][2], math.Max(t[1][2], t[2][2]))
		d := (t[1][2]-t[2][2])*(t[0][0]-t[2][0]) + (t[2][0]-t[1][0])*(t[0][2]-t[2][2])
		if math.Abs(d) < 1e-9 {
			continue
		}
		cx0 := int(math.Floor(x0 / cell))
		cx1 := int(math.Floor(x1 / cell))
		cz0 := int(math.Floor(z0 / cell))
		cz1 := int(math.Floor(z1 / cell))
		if (cx1-cx0+1)*(cz1-cz0+1) > 2_500_000 {
			continue
		}
		for cz := cz0; cz <= cz1; cz++ {
			pz := (float64(cz) + 0.5) * cell
			for cx := cx0; cx <= cx1; cx++ {
				px := (float64(cx) + 0.5) * cell
				l1 := ((t[1][2]-t[2][2])*(px-t[2][0]) + (t[2][0]-t[1][0])*(pz-t[2][2])) / d
				l2 := ((t[2][2]-t[0][2])*(px-t[2][0]) + (t[0][0]-t[2][0])*(pz-t[2][2])) / d
				l3 := 1 - l1 - l2
				if l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9 {
					continue
				}
				h := l1*t[0][1] + l2*t[1][1] + l3*t[2][1]
				key := uint64(uint32(cx))<<32 | uint64(uint32(cz))
				span, ok := out[key]
				if !ok {
					out[key] = [2]float64{h, h}
				} else {
					if h < span[0] {
						span[0] = h
					}
					if h > span[1] {
						span[1] = h
					}
					out[key] = span
				}
			}
		}
	}
	return out
}

// assignCaveBlockLayers maps each block to a storey layer index. The base
// assignment follows each block's DOF floor tag, but when a block from one
// storey passes directly above another in the same layer (stacked stair
// flights in Dunhwang), the heightfield would blend the two surfaces. In that
// case the higher block moves up one layer; the floor graphs are still joined
// at the seam by stair portal edges.
func assignCaveBlockLayers(blocks []*caveBlockGeo) ([]int, []string) {
	floors := make([]uint32, 0)
	seen := map[uint32]bool{}
	for _, b := range blocks {
		if !seen[b.bl.floor] {
			seen[b.bl.floor] = true
			floors = append(floors, b.bl.floor)
		}
	}
	sort.Slice(floors, func(i, j int) bool { return floors[i] < floors[j] })
	rankOf := map[uint32]int{}
	for i, f := range floors {
		rankOf[f] = i
	}
	layer := make([]int, len(blocks))
	for i, b := range blocks {
		layer[i] = rankOf[b.bl.floor]
	}
	var warnings []string
	const stackGap = 1.5 // metres of vertical separation that means "stacked"
	type cellEntry struct {
		block  int
		lo, hi float64
	}
	for iter := 0; iter < len(floors)*4+8; iter++ {
		perLayer := make([]map[uint64][]cellEntry, len(floors))
		for i, b := range blocks {
			li := layer[i]
			m := perLayer[li]
			if m == nil {
				m = map[uint64][]cellEntry{}
				perLayer[li] = m
			}
			for key, span := range b.cells {
				m[key] = append(m[key], cellEntry{block: i, lo: span[0], hi: span[1]})
			}
		}
		moves := map[int]int{}
		for li, cells := range perLayer {
			for _, list := range cells {
				for i := 0; i < len(list); i++ {
					for j := i + 1; j < len(list); j++ {
						a, b := list[i], list[j]
						lo := math.Max(a.lo, b.lo)
						hi := math.Min(a.hi, b.hi)
						if lo-hi <= stackGap {
							continue
						}
						higher, lower := a, b
						if (b.lo + b.hi) > (a.lo + a.hi) {
							higher, lower = b, a
						}
						if moves[higher.block] != 0 {
							continue
						}
						switch {
						case li+1 < len(floors):
							moves[higher.block] = li + 1
						case li > 0:
							moves[lower.block] = li - 1
						default:
							warnings = append(warnings, fmt.Sprintf("cave: block %s stacks over another in floor %d", blocks[higher.block].bl.name, li+1))
						}
					}
				}
			}
		}
		if len(moves) == 0 {
			break
		}
		for bi, to := range moves {
			layer[bi] = to
		}
	}
	return layer, warnings
}

// runCaves builds every enabled dungeon as its own streaming cave dataset under
// outDir, plus outDir/index.json used by the browser.
func runCaves(dataArchive *pk2.Archive, outDir, only string) error {
	started := time.Now()
	rawInfo, err := dataArchive.ReadFile("/dungeon/dungeoninfo.txt")
	if err != nil {
		return fmt.Errorf("dungeoninfo.txt: %w", err)
	}
	defs := parseCaveDungeonInfo(rawInfo)
	loader := newCaveLoader(dataArchive)
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return err
	}
	zeroMask := make([]byte, (cellsPerSector*cellsPerSector+7)/8)
	zeroMaskB64 := base64.StdEncoding.EncodeToString(zeroMask)
	var index []caveIndexEntry

	for _, d := range defs {
		if !d.enabled {
			continue
		}
		dofPath := "/" + strings.ToLower(d.dofPath)
		if only != "" && !strings.Contains(strings.ToLower(dofPath), strings.ToLower(only)) {
			continue
		}
		rawDOF, err := dataArchive.ReadFile(dofPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "warning: cave %s: %v\n", d.dofPath, err)
			continue
		}
		dof, err := parseCaveDOF(rawDOF)
		if err != nil {
			fmt.Fprintf(os.Stderr, "warning: cave %s: %v\n", d.dofPath, err)
			continue
		}
		region := 32768 + d.idx
		base := strings.TrimSuffix(filepath.Base(d.dofPath), filepath.Ext(d.dofPath))
		dungeonKey, dungeonName := caveDungeonDisplay(base)
		// Gather each block's walkable triangles and assign storey layers;
		// multi-storey dungeons (Dunhwang) become one cave with per-floor layers.
		var geos []*caveBlockGeo
		totalTris := 0
		for _, bl := range dof.blocks {
			tris := loader.blockTriangles(bl)
			if len(tris) == 0 {
				continue
			}
			g := &caveBlockGeo{bl: bl, tris: tris, minH: math.Inf(1), maxH: math.Inf(-1)}
			for _, t := range tris {
				for k := 0; k < 3; k++ {
					if t[k][1] < g.minH {
						g.minH = t[k][1]
					}
					if t[k][1] > g.maxH {
						g.maxH = t[k][1]
					}
				}
			}
			g.cells = caveBlockCells(tris)
			geos = append(geos, g)
			totalTris += len(tris)
		}
		if totalTris == 0 {
			fmt.Fprintf(os.Stderr, "warning: cave %s has no navmesh triangles\n", d.dofPath)
			continue
		}
		blockLayer, layerWarnings := assignCaveBlockLayers(geos)
		for _, w := range layerWarnings {
			fmt.Fprintf(os.Stderr, "warning: %s: %s\n", d.dofPath, w)
		}
		nLayers := 0
		for _, li := range blockLayer {
			if li+1 > nLayers {
				nLayers = li + 1
			}
		}
		layerTris := make([][]caveTri, nLayers)
		for i, g := range geos {
			layerTris[blockLayer[i]] = append(layerTris[blockLayer[i]], g.tris...)
		}
		split := false
		if nLayers > 1 {
			for _, tris := range layerTris {
				if len(tris)*20 >= totalTris { // >= 5% of triangles
					split = true
					break
				}
			}
		}
		type caveUnit struct {
			floor int // 0-based storey rank
			tris  []caveTri
		}
		var units []caveUnit
		if split {
			for li, tris := range layerTris {
				if len(tris) > 0 {
					units = append(units, caveUnit{floor: li, tris: tris})
				}
			}
		} else {
			var all []caveTri
			for _, tris := range layerTris {
				all = append(all, tris...)
			}
			units = append(units, caveUnit{tris: all})
		}
		var layerRefs []caveLayerRef
		compositeOpen, compositeTris, compositeSectors := 0, 0, 0
		compositeWidth, compositeHeight := 0.0, 0.0
		for _, unit := range units {
			id := strings.ToLower(base)
			name := dungeonName
			floorNum := 0
			if split {
				floorNum = unit.floor + 1
				id = fmt.Sprintf("%s_f%d", id, floorNum)
				name = fmt.Sprintf("%s · %dF", name, floorNum)
			}
			m := &caveMap{
				id: id, name: name, dungeon: dungeonKey, dungeonName: dungeonName,
				region: region, floor: floorNum, dofPath: dofPath, tris: unit.tris,
			}
			for _, t := range unit.tris {
				for k := 0; k < 3; k++ {
					h := t[k][1]
					if h < m.minH {
						m.minH = h
					}
					if h > m.maxH {
						m.maxH = h
					}
				}
			}
			// clamp wildly out-of-range heights so int16 centimetres fit
			if m.minH < -327 || m.maxH > 327 {
				// keep raw heights; sector writer clamps individual values
			}
			g := rasterizeCave(unit.tris)
			if g.openCells == 0 {
				continue
			}
			caveDir := filepath.Join(outDir, id)
			if err := os.MkdirAll(filepath.Join(caveDir, "sectors"), 0o755); err != nil {
				return err
			}
			startX, startY, goalX, goalY := caveDefaults(g)
			// Collect sectors with walkable cells.
			var keys []string
			for fy := 0; fy < g.secRows; fy++ {
				for fx := 0; fx < g.secCols; fx++ {
					open := false
					for cy := 0; cy < cellsPerSector && !open; cy++ {
						row := (fy*cellsPerSector + cy) * g.cols
						for cx := 0; cx < cellsPerSector; cx++ {
							if g.flags[row+fx*cellsPerSector+cx] == 0 {
								open = true
								break
							}
						}
					}
					if open {
						keys = append(keys, worldSectorKey(g.secX0+fx, g.secY0+fy))
					}
				}
			}
			sort.Strings(keys)
			// Write sector JSON files.
			w := g.cols + 1
			for _, key := range keys {
				var sx, sy int
				fmt.Sscanf(key, "%d_%d", &sx, &sy)
				fx := sx - g.secX0
				fy := sy - g.secY0
				heights := make([]int16, vertsPerSector*vertsPerSector)
				for j := 0; j < vertsPerSector; j++ {
					gy := fy*cellsPerSector + j
					for i := 0; i < vertsPerSector; i++ {
						gx := fx*cellsPerSector + i
						cm := math.Round(float64(g.vh[gy*w+gx]) * 100)
						if cm > 32767 {
							cm = 32767
						} else if cm < -32768 {
							cm = -32768
						}
						heights[j*vertsPerSector+i] = int16(cm)
					}
				}
				flags := make([]byte, cellsPerSector*cellsPerSector)
				for cy := 0; cy < cellsPerSector; cy++ {
					src := (fy*cellsPerSector+cy)*g.cols + fx*cellsPerSector
					copy(flags[cy*cellsPerSector:(cy+1)*cellsPerSector], g.flags[src:src+cellsPerSector])
				}
				hb := make([]byte, len(heights)*2)
				for i, v := range heights {
					binary.LittleEndian.PutUint16(hb[i*2:], uint16(v))
				}
				ds := worldSectorData{
					Format: "navlab-sector-v1", X: sx, Y: sy,
					CellSize: 2, Cols: cellsPerSector, Rows: cellsPerSector,
					HeightUnit: 0.01,
					Heights:    base64.StdEncoding.EncodeToString(hb),
					Flags:      base64.StdEncoding.EncodeToString(flags),
					ObjectMask: zeroMaskB64,
				}
				js, err := json.Marshal(ds)
				if err != nil {
					return err
				}
				if err := os.WriteFile(filepath.Join(caveDir, "sectors", key+".json"), append(js, '\n'), 0o644); err != nil {
					return err
				}
			}
			tileCount, err := m.renderTiles(caveDir, g, keys)
			if err != nil {
				return err
			}
			ov := m.renderOverview(g)
			if f, err := os.Create(filepath.Join(caveDir, "overview.jpg")); err == nil {
				_ = jpeg.Encode(f, ov, &jpeg.Options{Quality: 84})
				f.Close()
			} else {
				return err
			}
			// Fit zoom for a ~1000x720 view; capped so tiny rooms are not absurdly zoomed.
			fitZoom := math.Min(1000/g.width, 720/g.height)
			if fitZoom > 2.6 {
				fitZoom = 2.6
			}
			if fitZoom < 0.06 {
				fitZoom = 0.06
			}
			subtitle := fmt.Sprintf("cave navmesh · region %d · %d triangles", region, len(unit.tris))
			manifest := caveManifest{
				Format: "navlab-world-v1", Kind: "cave", ID: id, Name: name, Subtitle: subtitle,
				RegionID: region, Dungeon: dungeonKey, DungeonName: dungeonName, Floor: floorNum,
				CellSize: 2, SectorSize: sectorMeters, HeightUnit: 0.01,
				SectorX0: g.secX0, SectorY0: g.secY0, SectorCols: g.secCols, SectorRows: g.secRows,
				Width: int(g.width), Height: int(g.height),
				Origin:     point{X: g.originX, Y: g.originY},
				Background: worldBackground{File: "overview.jpg", Dim: 0.06, LODZoom: 0.42},
				TilesDir:   "tiles", TileExt: "jpg",
				Sectors: keys, Tiles: keys,
				Defaults: map[string]any{
					"start": point{X: startX, Y: startY},
					"goal":  point{X: goalX, Y: goalY},
					"view":  map[string]float64{"x": startX, "y": startY, "zoom": fitZoom},
				},
				Stats: map[string]int{
					"triangles": len(unit.tris),
					"openCells": g.openCells,
					"sectors":   len(keys),
					"tiles":     tileCount,
					"width":     int(g.width),
					"height":    int(g.height),
					"floor":     floorNum,
					"region":    region,
				},
			}
			js, err := json.MarshalIndent(manifest, "", " ")
			if err != nil {
				return err
			}
			if err := os.WriteFile(filepath.Join(caveDir, "world.json"), append(js, '\n'), 0o644); err != nil {
				return err
			}
			entry := caveIndexEntry{
				ID: id, Name: name, Dungeon: dungeonKey, DungeonName: dungeonName,
				Region: region, Floor: floorNum, Subtitle: subtitle,
				URL:   "data/caves/" + id + "/world.json",
				Width: g.width, Height: g.height,
				OpenCells: g.openCells, Triangles: len(unit.tris), Sectors: len(keys),
			}
			if split {
				// Multi-storey dungeons (Dunhwang) are layers inside one cave:
				// staircases connect the floors by walking, so the browser keeps
				// them under a single map entry with a floor selector and merges
				// their graphs with cross-floor stair edges.
				layerRefs = append(layerRefs, caveLayerRef{Floor: floorNum, Name: fmt.Sprintf("%dF", floorNum), URL: entry.URL})
				compositeOpen += entry.OpenCells
				compositeTris += entry.Triangles
				compositeSectors += entry.Sectors
				compositeWidth, compositeHeight = g.width, g.height
			} else {
				index = append(index, entry)
			}
			fmt.Printf("  cave %-20s region=%d blocks=%d tris=%6d openCells=%7d sectors=%3d size=%.0fx%.0fm\n",
				id, region, len(dof.blocks), len(unit.tris), g.openCells, len(keys), g.width, g.height)
		}
		if len(layerRefs) > 1 {
			index = append(index, caveIndexEntry{
				ID: dungeonKey, Name: dungeonName, Dungeon: dungeonKey, DungeonName: dungeonName,
				Region: region, Floors: len(layerRefs),
				Subtitle: fmt.Sprintf("%d-floor dungeon · walking stairs · region %d", len(layerRefs), region),
				Layers:   layerRefs,
				Width:    compositeWidth, Height: compositeHeight,
				OpenCells: compositeOpen, Triangles: compositeTris, Sectors: compositeSectors,
			})
		}
	}
	// Sort index: Jinsi cave floors ascending first, then by name? Keep
	// dungeon order from dungeoninfo (Dunhwang, Jinsi 6F..1F...), but UI groups
	// by Dungeon so it reads naturally.
	sort.SliceStable(index, func(i, j int) bool {
		if index[i].Dungeon != index[j].Dungeon {
			return index[i].Dungeon < index[j].Dungeon
		}
		return index[i].Floor < index[j].Floor
	})
	entryCount := len(index)
	_ = entryCount
	js, err := json.MarshalIndent(caveIndex{Format: "navlab-caves-v1", Caves: index}, "", " ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(outDir, "index.json"), append(js, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Printf("wrote %d cave maps (%d sectors) to %s in %s\n", len(index), totalCaveSectors(index), outDir, time.Since(started))
	return nil
}

func totalCaveSectors(idx []caveIndexEntry) int {
	n := 0
	for _, c := range idx {
		n += c.Sectors
	}
	return n
}
