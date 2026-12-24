// Package meshbake loads extracted world/cave datasets and builds OSNAV01
// navigation meshes with Go.
package meshbake

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"github.com/turkerdev/osnav/navmesh"
)

const (
	FlagWater   uint8 = 1
	FlagBlocked uint8 = 2
	FlagBridge  uint8 = 4
)

type worldManifest struct {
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

type sectorJSON struct {
	HeightUnit float64 `json:"heightUnit"`
	Heights    string  `json:"heights"`
	Flags      string  `json:"flags"`
}

// WorldSource reads the extracted world sectors on demand.
type WorldSource struct {
	DataDir   string
	Manifest  worldManifest
	CellSize  int
	CellCells int // 2 m grid cells per sector side
	Verts     int // heights per sector side
	mu        sync.Mutex
	flags     map[[2]int][]uint8
	missing   map[[2]int]bool
}

func LoadWorldSource(dataDir string) (*WorldSource, error) {
	raw, err := os.ReadFile(filepath.Join(dataDir, "world.json"))
	if err != nil {
		return nil, err
	}
	var m worldManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, fmt.Errorf("world.json: %w", err)
	}
	if m.CellSize <= 0 || m.SectorSize <= 0 {
		return nil, fmt.Errorf("world.json: invalid cell/sector size")
	}
	cells := int(math.Round(m.SectorSize / m.CellSize))
	if cells <= 0 {
		return nil, fmt.Errorf("world.json: invalid grid")
	}
	return &WorldSource{
		DataDir: dataDir, Manifest: m,
		CellSize: int(math.Round(m.CellSize)), CellCells: cells, Verts: cells + 1,
		flags:   make(map[[2]int][]uint8),
		missing: make(map[[2]int]bool),
	}, nil
}

func (s *WorldSource) SectorFlags(fx, fy int) ([]uint8, error) {
	key := [2]int{fx, fy}
	s.mu.Lock()
	if f, ok := s.flags[key]; ok {
		s.mu.Unlock()
		return f, nil
	}
	if s.missing[key] {
		s.mu.Unlock()
		return nil, nil
	}
	s.mu.Unlock()

	secKey := fmt.Sprintf("%d_%d", s.Manifest.SectorX0+fx, s.Manifest.SectorY0+fy)
	path := filepath.Join(s.DataDir, "sectors", secKey+".json")
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			s.mu.Lock()
			s.missing[key] = true
			s.mu.Unlock()
			return nil, nil
		}
		return nil, err
	}
	var doc sectorJSON
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("world sector %s: %w", secKey, err)
	}
	fb, err := base64.StdEncoding.DecodeString(doc.Flags)
	if err != nil {
		return nil, fmt.Errorf("world sector %s flags: %w", secKey, err)
	}
	want := s.CellCells * s.CellCells
	if len(fb) < want {
		return nil, fmt.Errorf("world sector %s flags too short: %d < %d", secKey, len(fb), want)
	}
	flags := make([]uint8, want)
	copy(flags, fb[:want])
	s.mu.Lock()
	s.flags[key] = flags
	s.mu.Unlock()
	return flags, nil
}

func (s *WorldSource) chunkExtent(cx, cy int) (fx0, fy0, fx1, fy1 int) {
	fx0 = cx * 4
	fy0 = cy * 4
	fx1 = fx0 + 4
	if fx1 > s.Manifest.SectorCols {
		fx1 = s.Manifest.SectorCols
	}
	fy1 = fy0 + 4
	if fy1 > s.Manifest.SectorRows {
		fy1 = s.Manifest.SectorRows
	}
	return
}

func (s *WorldSource) chunkGrid(cx, cy int) (*navmesh.Grid, int, int, bool, error) {
	fx0, fy0, fx1, fy1 := s.chunkExtent(cx, cy)
	w := (fx1 - fx0) * s.CellCells
	h := (fy1 - fy0) * s.CellCells
	free := make([]bool, w*h)
	any := false
	cc := s.CellCells
	for fy := fy0; fy < fy1; fy++ {
		for fx := fx0; fx < fx1; fx++ {
			flags, err := s.SectorFlags(fx, fy)
			if err != nil {
				return nil, 0, 0, false, err
			}
			if flags == nil {
				continue
			}
			any = true
			ox := (fx - fx0) * cc
			oy := (fy - fy0) * cc
			for y := 0; y < cc; y++ {
				src := y * cc
				dst := (oy+y)*w + ox
				for x := 0; x < cc; x++ {
					if flags[src+x]&FlagBlocked == 0 {
						free[dst+x] = true
					}
				}
			}
		}
	}
	return &navmesh.Grid{Cols: w, Rows: h, Free: free}, fx0 * cc, fy0 * cc, any, nil
}

// BuildChunk bakes one world chunk grid with optional overrides: blocked cells
// are removed before opened cells are forced free, so open collision wins.
func (s *WorldSource) BuildChunk(cx, cy, maxSide int, blocked func(globalCellX, globalCellY int) bool) (navmesh.WorldChunk, bool, error) {
	return s.BuildChunkOverrides(cx, cy, maxSide, blocked, nil)
}

func (s *WorldSource) BuildChunkOverrides(cx, cy, maxSide int, blocked, opened func(globalCellX, globalCellY int) bool) (navmesh.WorldChunk, bool, error) {
	grid, gx0, gy0, any, err := s.chunkGrid(cx, cy)
	if err != nil {
		return navmesh.WorldChunk{}, false, err
	}
	if !any {
		return navmesh.WorldChunk{}, false, nil
	}
	if blocked != nil {
		for y := 0; y < grid.Rows; y++ {
			row := y * grid.Cols
			for x := 0; x < grid.Cols; x++ {
				if grid.Free[row+x] && blocked(gx0+x, gy0+y) {
					grid.Free[row+x] = false
				}
			}
		}
	}
	if opened != nil {
		for y := 0; y < grid.Rows; y++ {
			row := y * grid.Cols
			for x := 0; x < grid.Cols; x++ {
				if !grid.Free[row+x] && opened(gx0+x, gy0+y) {
					grid.Free[row+x] = true
				}
			}
		}
	}
	local := navmesh.Decompose(grid.Cols, grid.Rows, grid.Free, maxSide)
	if len(local) == 0 {
		fx0, fy0, _, _ := s.chunkExtent(cx, cy)
		return navmesh.WorldChunk{Fx: fx0, Fy: fy0}, true, nil
	}
	portals, err := navmesh.BuildPortals(grid.Cols, grid.Rows, local)
	if err != nil {
		return navmesh.WorldChunk{}, false, err
	}
	cells := make([]navmesh.Rect, len(local))
	for i, r := range local {
		cells[i] = navmesh.Rect{
			X0: uint16(int(r.X0) + gx0),
			Y0: uint16(int(r.Y0) + gy0),
			X1: uint16(int(r.X1) + gx0),
			Y1: uint16(int(r.Y1) + gy0),
		}
	}
	fx0, fy0, _, _ := s.chunkExtent(cx, cy)
	return navmesh.WorldChunk{Fx: fx0, Fy: fy0, Cells: cells, Portals: portals}, true, nil
}

// CrossPortals recomputes all cross-chunk portals for the given chunk list.
func (s *WorldSource) CrossPortals(chunks []navmesh.WorldChunk) []navmesh.CrossPortal {
	byKey := make(map[[2]int]int, len(chunks))
	for i := range chunks {
		byKey[[2]int{chunks[i].Fx, chunks[i].Fy}] = i
	}
	chunkW := func(ch *navmesh.WorldChunk) (int, int) {
		fx1 := ch.Fx + 4
		if fx1 > s.Manifest.SectorCols {
			fx1 = s.Manifest.SectorCols
		}
		fy1 := ch.Fy + 4
		if fy1 > s.Manifest.SectorRows {
			fy1 = s.Manifest.SectorRows
		}
		return (fx1 - ch.Fx) * s.CellCells, (fy1 - ch.Fy) * s.CellCells
	}
	var out []navmesh.CrossPortal
	addVertical := func(ai, bi int) {
		a := &chunks[ai]
		b := &chunks[bi]
		aw, _ := chunkW(a)
		aStartX := a.Fx * s.CellCells
		var ra, rb []int
		for i, r := range a.Cells {
			if int(r.X1) == aStartX+aw {
				ra = append(ra, i)
			}
		}
		bsx := b.Fx * s.CellCells
		for i, r := range b.Cells {
			if int(r.X0) == bsx {
				rb = append(rb, i)
			}
		}
		sort.Slice(ra, func(i, j int) bool { return a.Cells[ra[i]].Y0 < a.Cells[ra[j]].Y0 })
		sort.Slice(rb, func(i, j int) bool { return b.Cells[rb[i]].Y0 < b.Cells[rb[j]].Y0 })
		i, j := 0, 0
		for i < len(ra) && j < len(rb) {
			ca := a.Cells[ra[i]]
			cb := b.Cells[rb[j]]
			if int(ca.Y1) > int(cb.Y0) && int(cb.Y1) > int(ca.Y0) {
				out = append(out, navmesh.CrossPortal{
					ChunkA: uint16(ai), CellA: uint16(ra[i]),
					ChunkB: uint16(bi), CellB: uint16(rb[j]),
				})
			}
			if ca.Y1 < cb.Y1 {
				i++
			} else if cb.Y1 < ca.Y1 {
				j++
			} else {
				i++
				j++
			}
		}
	}
	addHorizontal := func(ai, bi int) {
		a := &chunks[ai]
		b := &chunks[bi]
		_, ah := chunkW(a)
		aStartY := a.Fy * s.CellCells
		bStartY := b.Fy * s.CellCells
		var ra, rb []int
		for i, r := range a.Cells {
			if int(r.Y1) == aStartY+ah {
				ra = append(ra, i)
			}
		}
		for i, r := range b.Cells {
			if int(r.Y0) == bStartY {
				rb = append(rb, i)
			}
		}
		sort.Slice(ra, func(i, j int) bool { return a.Cells[ra[i]].X0 < a.Cells[ra[j]].X0 })
		sort.Slice(rb, func(i, j int) bool { return b.Cells[rb[i]].X0 < b.Cells[rb[j]].X0 })
		i, j := 0, 0
		for i < len(ra) && j < len(rb) {
			ca := a.Cells[ra[i]]
			cb := b.Cells[rb[j]]
			if int(ca.X1) > int(cb.X0) && int(cb.X1) > int(ca.X0) {
				out = append(out, navmesh.CrossPortal{
					ChunkA: uint16(ai), CellA: uint16(ra[i]),
					ChunkB: uint16(bi), CellB: uint16(rb[j]),
				})
			}
			if ca.X1 < cb.X1 {
				i++
			} else if cb.X1 < ca.X1 {
				j++
			} else {
				i++
				j++
			}
		}
	}
	for i := range chunks {
		ch := &chunks[i]
		if j, ok := byKey[[2]int{ch.Fx + 4, ch.Fy}]; ok {
			addVertical(i, j)
		}
		if j, ok := byKey[[2]int{ch.Fx, ch.Fy + 4}]; ok {
			addHorizontal(i, j)
		}
	}
	return out
}

// BuildWorld bakes every populated world chunk. maxSide is in 2 m cells
// (0 = unlimited rectangles).
func (s *WorldSource) BuildWorld(maxSide int, blocked func(globalCellX, globalCellY int) bool) (*navmesh.WorldMesh, error) {
	chunkCols := (s.Manifest.SectorCols + 3) / 4
	chunkRows := (s.Manifest.SectorRows + 3) / 4
	out := &navmesh.WorldMesh{}
	for cy := 0; cy < chunkRows; cy++ {
		for cx := 0; cx < chunkCols; cx++ {
			ch, any, err := s.BuildChunk(cx, cy, maxSide, blocked)
			if err != nil {
				return nil, err
			}
			if !any {
				continue
			}
			out.Chunks = append(out.Chunks, ch)
		}
	}
	out.CrossPortal = s.CrossPortals(out.Chunks)
	return out, nil
}
