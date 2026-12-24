package patch

// Cave layer terrain height lookup for manual fix dots. Reads the extracted
// cave layer manifest/sector JSON used by the preview (web root relative).

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sync"

	"github.com/turkerdev/osnav/terrain"
)

type caveHeightManifest struct {
	SectorSize int `json:"sectorSize"`
	CellSize   int `json:"cellSize"`
	SectorX0   int `json:"sectorX0"`
	SectorY0   int `json:"sectorY0"`
	SectorCols int `json:"sectorCols"`
	SectorRows int `json:"sectorRows"`
}

type caveHeightSector struct {
	HeightUnit float64 `json:"heightUnit"`
	Heights    string  `json:"heights"`
}

type caveHeightEntry struct {
	manifest caveHeightManifest
	terrain  *terrain.SectorTerrain
	dir      string
	loaded   map[string]bool
}

// HeightLoader computes cave terrain heights from extracted sector files.
type HeightLoader struct {
	Root  string
	mu    sync.Mutex
	items map[string]*caveHeightEntry
}

// NewHeightLoader creates a cave height lookup rooted at the web directory
// (the directory that contains data/caves/... manifests).
func NewHeightLoader(root string) *HeightLoader {
	return &HeightLoader{Root: root, items: make(map[string]*caveHeightEntry)}
}

// HeightAt returns the terrain height at layer-frame x/y, or 0 when the
// manifest/sector data are unavailable.
func (h *HeightLoader) HeightAt(layer CaveLayer, x, y float64) float64 {
	if h == nil || layer.Manifest == "" {
		return 0
	}
	rel := filepath.FromSlash(layer.Manifest)
	manifestPath := filepath.Join(h.Root, rel)

	h.mu.Lock()
	defer h.mu.Unlock()
	entry := h.items[manifestPath]
	if entry == nil {
		raw, err := os.ReadFile(manifestPath)
		if err != nil {
			return 0
		}
		var manifest caveHeightManifest
		if err := json.Unmarshal(raw, &manifest); err != nil {
			return 0
		}
		if manifest.SectorSize <= 0 {
			manifest.SectorSize = 192
		}
		if manifest.CellSize <= 0 {
			manifest.CellSize = 2
		}
		if manifest.SectorCols <= 0 || manifest.SectorRows <= 0 {
			return 0
		}
		entry = &caveHeightEntry{
			manifest: manifest,
			terrain: terrain.NewSectorTerrain(
				float64(manifest.CellSize), float64(manifest.SectorSize),
				manifest.SectorCols, manifest.SectorRows,
				manifest.SectorX0, manifest.SectorY0, 0, 0,
			),
			dir:    filepath.Dir(manifestPath),
			loaded: make(map[string]bool),
		}
		h.items[manifestPath] = entry
	}
	S := float64(entry.manifest.SectorSize)
	fx := int(math.Floor(x / S))
	fy := int(math.Floor(y / S))
	if fx < 0 || fy < 0 || fx >= entry.manifest.SectorCols || fy >= entry.manifest.SectorRows {
		return 0
	}
	sx := entry.manifest.SectorX0 + fx
	sy := entry.manifest.SectorY0 + fy
	key := fmt.Sprintf("%d_%d", sx, sy)
	if !entry.loaded[key] {
		entry.loaded[key] = true
		sectorPath := filepath.Join(entry.dir, "sectors", key+".json")
		raw, err := os.ReadFile(sectorPath)
		if err != nil {
			return 0
		}
		var doc caveHeightSector
		if err := json.Unmarshal(raw, &doc); err != nil {
			return 0
		}
		hb, err := base64.StdEncoding.DecodeString(doc.Heights)
		if err != nil {
			return 0
		}
		cps := int(math.Round(S / float64(entry.manifest.CellSize)))
		w := cps + 1
		if len(hb) < w*w*2 {
			return 0
		}
		unit := doc.HeightUnit
		if unit == 0 {
			unit = 0.01
		}
		heights := make([]float32, w*w)
		for i := range heights {
			v := int16(binary.LittleEndian.Uint16(hb[i*2 : i*2+2]))
			heights[i] = float32(float64(v) * unit)
		}
		entry.terrain.SetSector(sx, sy, &terrain.Sector{Heights: heights})
	}
	return entry.terrain.HeightAt(x, y)
}
