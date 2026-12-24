package meshbake

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/turkerdev/osnav/navmesh"
)

type caveIndex struct {
	Caves []CaveEntry `json:"caves"`
}

type CaveEntry struct {
	ID      string         `json:"id"`
	Name    string         `json:"name"`
	Dungeon string         `json:"dungeon"`
	Region  int            `json:"region"`
	Floors  int            `json:"floors"`
	URL     string         `json:"url"`
	Layers  []CaveLayerRef `json:"layers"`
}

type CaveLayerRef struct {
	Floor int    `json:"floor"`
	Name  string `json:"name"`
	URL   string `json:"url"`
}

type caveManifest struct {
	CellSize   float64 `json:"cellSize"`
	SectorSize float64 `json:"sectorSize"`
	SectorX0   int     `json:"sectorX0"`
	SectorY0   int     `json:"sectorY0"`
	SectorCols int     `json:"sectorCols"`
	SectorRows int     `json:"sectorRows"`
	Origin     struct {
		X float64 `json:"x"`
		Y float64 `json:"y"`
	} `json:"origin"`
	Sectors []string `json:"sectors"`
}

// CaveSource reads extracted cave manifests/sectors on demand.
type CaveSource struct {
	DataDir string
	Index   caveIndex
	byID    map[string]*CaveEntry
}

func LoadCaveSource(dataDir string) (*CaveSource, error) {
	raw, err := os.ReadFile(filepath.Join(dataDir, "index.json"))
	if err != nil {
		return nil, err
	}
	var idx caveIndex
	if err := json.Unmarshal(raw, &idx); err != nil {
		return nil, err
	}
	s := &CaveSource{DataDir: dataDir, Index: idx, byID: make(map[string]*CaveEntry, len(idx.Caves))}
	for i := range idx.Caves {
		s.byID[idx.Caves[i].ID] = &idx.Caves[i]
	}
	return s, nil
}

func (s *CaveSource) Entry(id string) *CaveEntry { return s.byID[id] }

func (s *CaveSource) layerURLs(e CaveEntry) []struct {
	url   string
	floor int
} {
	var out []struct {
		url   string
		floor int
	}
	if len(e.Layers) > 1 {
		for i, l := range e.Layers {
			floor := l.Floor
			if floor == 0 {
				floor = i
			}
			out = append(out, struct {
				url   string
				floor int
			}{l.URL, floor})
		}
		return out
	}
	url := e.URL
	if url == "" && len(e.Layers) > 0 {
		url = e.Layers[0].URL
	}
	floor := 0
	if len(e.Layers) == 1 {
		floor = e.Layers[0].Floor
	}
	out = append(out, struct {
		url   string
		floor int
	}{url, floor})
	return out
}

func (s *CaveSource) manifestPath(url string) string {
	rel := url
	if strings.HasPrefix(rel, "data/caves/") {
		rel = strings.TrimPrefix(rel, "data/caves/")
	} else if filepath.IsAbs(rel) {
		return rel
	}
	return filepath.Join(s.DataDir, filepath.FromSlash(rel))
}

type caveLayerData struct {
	cols, rows int
	free       []bool
	heights    []float32 // (cols+1)*(rows+1)
	owner      []int32   // local cell index per cell
	ownerRows  int
	ownerCols  int
}

func (s *CaveSource) loadLayer(url string) (caveManifest, *caveLayerData, error) {
	var m caveManifest
	mpath := s.manifestPath(url)
	raw, err := os.ReadFile(mpath)
	if err != nil {
		return m, nil, err
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return m, nil, fmt.Errorf("cave manifest %s: %w", url, err)
	}
	cellSize := m.CellSize
	if cellSize <= 0 {
		cellSize = 2
	}
	sectorSize := m.SectorSize
	if sectorSize <= 0 {
		sectorSize = 192
	}
	if m.SectorCols <= 0 || m.SectorRows <= 0 {
		return m, nil, fmt.Errorf("cave manifest %s: invalid dimensions", url)
	}
	cps := int(math.Round(sectorSize / cellSize))
	cols := m.SectorCols * cps
	rows := m.SectorRows * cps
	verts := cps + 1
	data := &caveLayerData{
		cols: cols, rows: rows,
		free:    make([]bool, cols*rows),
		heights: make([]float32, (cols+1)*(rows+1)),
	}
	sectorDir := filepath.Join(filepath.Dir(mpath), "sectors")
	for _, key := range m.Sectors {
		parts := strings.Split(key, "_")
		if len(parts) != 2 {
			continue
		}
		var sx, sy int
		if _, err := fmt.Sscanf(parts[0], "%d", &sx); err != nil {
			continue
		}
		if _, err := fmt.Sscanf(parts[1], "%d", &sy); err != nil {
			continue
		}
		fx := sx - m.SectorX0
		fy := sy - m.SectorY0
		if fx < 0 || fy < 0 || fx >= m.SectorCols || fy >= m.SectorRows {
			continue
		}
		sraw, err := os.ReadFile(filepath.Join(sectorDir, key+".json"))
		if err != nil {
			return m, nil, fmt.Errorf("cave sector %s: %w", key, err)
		}
		var doc sectorJSON
		if err := json.Unmarshal(sraw, &doc); err != nil {
			return m, nil, fmt.Errorf("cave sector %s: %w", key, err)
		}
		unit := doc.HeightUnit
		if unit == 0 {
			unit = 0.01
		}
		fb, err := base64.StdEncoding.DecodeString(doc.Flags)
		if err != nil {
			return m, nil, fmt.Errorf("cave sector %s flags: %w", key, err)
		}
		hb, err := base64.StdEncoding.DecodeString(doc.Heights)
		if err != nil {
			return m, nil, fmt.Errorf("cave sector %s heights: %w", key, err)
		}
		if len(fb) < cps*cps {
			return m, nil, fmt.Errorf("cave sector %s flags too short", key)
		}
		if len(hb) < verts*verts*2 {
			return m, nil, fmt.Errorf("cave sector %s heights too short", key)
		}
		ox := fx * cps
		oy := fy * cps
		for y := 0; y < cps; y++ {
			src := y * cps
			dst := (oy+y)*cols + ox
			for x := 0; x < cps; x++ {
				if fb[src+x]&FlagBlocked == 0 {
					data.free[dst+x] = true
				}
			}
		}
		wv := cols + 1
		for y := 0; y < verts; y++ {
			for x := 0; x < verts; x++ {
				v := int16(binary.LittleEndian.Uint16(hb[(y*verts+x)*2:]))
				data.heights[(oy+y)*wv+ox+x] = float32(float64(v) * unit)
			}
		}
	}
	return m, data, nil
}

func (d *caveLayerData) heightAtCellCenter(cx, cy int) float32 {
	wv := d.cols + 1
	if cx < 0 || cy < 0 || cx >= d.cols || cy >= d.rows {
		return 0
	}
	h00 := d.heights[cy*wv+cx]
	h10 := d.heights[cy*wv+cx+1]
	h01 := d.heights[(cy+1)*wv+cx]
	h11 := d.heights[(cy+1)*wv+cx+1]
	return (h00 + h10 + h01 + h11) * 0.25
}

func (d *caveLayerData) cornerHeights(r navmesh.Rect) [4]float32 {
	wv := d.cols + 1
	h := func(x, y int) float32 {
		if x < 0 || y < 0 || x > d.cols || y > d.rows {
			return 0
		}
		return d.heights[y*wv+x]
	}
	return [4]float32{
		h(int(r.X0), int(r.Y0)),
		h(int(r.X1), int(r.Y0)),
		h(int(r.X0), int(r.Y1)),
		h(int(r.X1), int(r.Y1)),
	}
}

// BuildCave builds one cave navigation mesh. maxSide is in 2 m cells.
func (s *CaveSource) BuildCave(e *CaveEntry, maxSide int) (*navmesh.CaveMesh, error) {
	return s.buildCave(e, maxSide, nil, nil)
}

// BuildCaveBlocked rebuilds a cave with a frame-cell blocker per layer.
func (s *CaveSource) BuildCaveBlocked(e *CaveEntry, maxSide int, blocked func(layer, fxCell, fyCell int) bool) (*navmesh.CaveMesh, error) {
	return s.buildCave(e, maxSide, blocked, nil)
}

// BuildCaveOverrides rebuilds a cave with per-layer open and blocked
// overrides; open-collision cells override blocked cells.
func (s *CaveSource) BuildCaveOverrides(e *CaveEntry, maxSide int, blocked, opened func(layer, fxCell, fyCell int) bool) (*navmesh.CaveMesh, error) {
	return s.buildCave(e, maxSide, blocked, opened)
}

func (s *CaveSource) buildCave(e *CaveEntry, maxSide int, blocked, opened func(layer, fxCell, fyCell int) bool) (*navmesh.CaveMesh, error) {
	urls := s.layerURLs(*e)
	mesh := &navmesh.CaveMesh{}
	layerData := make([]*caveLayerData, len(urls))
	layerBases := make([]uint32, len(urls))
	for li, u := range urls {
		m, data, err := s.loadLayer(u.url)
		if err != nil {
			return nil, fmt.Errorf("cave %s: %w", e.ID, err)
		}
		if blocked != nil {
			for y := 0; y < data.rows; y++ {
				row := y * data.cols
				for x := 0; x < data.cols; x++ {
					if data.free[row+x] && blocked(li, x, y) {
						data.free[row+x] = false
					}
				}
			}
		}
		if opened != nil {
			for y := 0; y < data.rows; y++ {
				row := y * data.cols
				for x := 0; x < data.cols; x++ {
					if !data.free[row+x] && opened(li, x, y) {
						data.free[row+x] = true
					}
				}
			}
		}
		local := navmesh.Decompose(data.cols, data.rows, data.free, maxSide)
		if len(local) > 0 {
			ports, err := navmesh.BuildPortals(data.cols, data.rows, local)
			if err != nil {
				return nil, err
			}
			base := uint32(len(mesh.Cells))
			layerBases[li] = base
			for _, r := range local {
				mesh.Cells = append(mesh.Cells, navmesh.CaveCell{
					Rect: r, Layer: uint16(li), Corners: data.cornerHeights(r),
				})
			}
			for _, p := range ports {
				mesh.Portals = append(mesh.Portals, navmesh.Pair{A: base + p.A, B: base + p.B})
			}
			mesh.Layers = append(mesh.Layers, navmesh.CaveLayer{
				Floor: u.floor, OriginX: m.Origin.X, OriginY: m.Origin.Y,
				Manifest: u.url, CellCount: len(local),
			})
			if len(urls) > 1 {
				owner := make([]int32, data.cols*data.rows)
				navmesh.FillOwner(owner, data.cols, local)
				data.owner = owner
			}
			layerData[li] = data
		} else {
			mesh.Layers = append(mesh.Layers, navmesh.CaveLayer{
				Floor: u.floor, OriginX: m.Origin.X, OriginY: m.Origin.Y,
				Manifest: u.url,
			})
		}
	}
	if len(urls) > 1 {
		const maxHoriz = 5.45
		const maxVert = 2.5
		type stairAcc struct {
			a, b                                     uint32
			sumXA, sumYA, sumZA, sumXB, sumYB, sumZB float64
			n                                        int
		}
		for li := 0; li+1 < len(urls); li++ {
			da, db := layerData[li], layerData[li+1]
			if da == nil || db == nil {
				continue
			}
			acc := map[[2]uint32]*stairAcc{}
			for ay := 0; ay < da.rows; ay++ {
				for ax := 0; ax < da.cols; ax++ {
					ai := ay*da.cols + ax
					oa := da.owner[ai]
					if oa < 0 || !da.free[ai] {
						continue
					}
					ha := da.heightAtCellCenter(ax, ay)
					xa := (float64(ax) + 0.5) * 2
					ya := (float64(ay) + 0.5) * 2
					for dy := -2; dy <= 2; dy++ {
						by := ay + dy
						if by < 0 || by >= db.rows {
							continue
						}
						for dx := -2; dx <= 2; dx++ {
							bx := ax + dx
							if bx < 0 || bx >= db.cols {
								continue
							}
							bi := by*db.cols + bx
							ob := db.owner[bi]
							if ob < 0 || !db.free[bi] {
								continue
							}
							distH := math.Hypot(float64(dx)*2, float64(dy)*2)
							if distH > maxHoriz {
								continue
							}
							hb := db.heightAtCellCenter(bx, by)
							if math.Abs(float64(hb-ha)) > maxVert {
								continue
							}
							key := [2]uint32{uint32(oa), uint32(ob)}
							st := acc[key]
							if st == nil {
								st = &stairAcc{a: layerBases[li] + uint32(oa), b: layerBases[li+1] + uint32(ob)}
								acc[key] = st
							}
							st.sumXA += xa
							st.sumYA += ya
							st.sumZA += float64(ha)
							st.sumXB += (float64(bx) + 0.5) * 2
							st.sumYB += (float64(by) + 0.5) * 2
							st.sumZB += float64(hb)
							st.n++
						}
					}
				}
			}
			keys := make([][2]uint32, 0, len(acc))
			for k := range acc {
				keys = append(keys, k)
			}
			sort.Slice(keys, func(i, j int) bool {
				if keys[i][0] != keys[j][0] {
					return keys[i][0] < keys[j][0]
				}
				return keys[i][1] < keys[j][1]
			})
			ax0, ay0 := mesh.Layers[li].OriginX, mesh.Layers[li].OriginY
			bx0, by0 := mesh.Layers[li+1].OriginX, mesh.Layers[li+1].OriginY
			for _, k := range keys {
				st := acc[k]
				n := float64(st.n)
				mesh.Stairs = append(mesh.Stairs, navmesh.StairPortal{
					A: st.a, B: st.b,
					AX: float32(st.sumXA/n + ax0), AY: float32(st.sumYA/n + ay0),
					AZ: float32(st.sumZA / n),
					BX: float32(st.sumXB/n + bx0), BY: float32(st.sumYB/n + by0),
					BZ: float32(st.sumZB / n),
				})
				mesh.Portals = append(mesh.Portals, navmesh.Pair{A: st.a, B: st.b})
			}
		}
	}
	// Ensure deterministic portal order after appending stairs.
	return mesh, nil
}

// BuildAllCaves builds every cave in index order.
func (s *CaveSource) BuildAllCaves(maxSide int) ([]*navmesh.CaveMesh, []string, error) {
	out := make([]*navmesh.CaveMesh, 0, len(s.Index.Caves))
	ids := make([]string, 0, len(s.Index.Caves))
	for i := range s.Index.Caves {
		e := &s.Index.Caves[i]
		c, err := s.BuildCave(e, maxSide)
		if err != nil {
			return nil, nil, err
		}
		out = append(out, c)
		ids = append(ids, e.ID)
	}
	return out, ids, nil
}
