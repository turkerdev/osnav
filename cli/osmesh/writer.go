// Package osmesh packs OSNAV01 rectangular navigation mesh archives.
package osmesh

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/turkerdev/osnav/navmesh"
)

const (
	Magic      = "OSNAV01"
	Format     = "osnav-prebaked-mesh-v1"
	FixedBytes = 24
)

type Params struct {
	CellSize      float64 `json:"cellSize"`
	Clearance     float64 `json:"clearance"`
	CaveClearance float64 `json:"caveClearance"`
}

type BaseMeta struct {
	Format       string  `json:"format"`
	ChunkSectors int     `json:"chunkSectors"`
	ChunkCols    int     `json:"chunkCols"`
	ChunkRows    int     `json:"chunkRows"`
	SectorCols   int     `json:"sectorCols"`
	SectorRows   int     `json:"sectorRows"`
	SectorX0     int     `json:"sectorX0"`
	SectorY0     int     `json:"sectorY0"`
	SectorSize   int     `json:"sectorSize"`
	OriginX      float64 `json:"originX"`
	OriginY      float64 `json:"originY"`
	TotalCells   int     `json:"totalCells"`
	TotalPortals int     `json:"totalPortals"`
	TotalChunks  int     `json:"totalChunks"`
	CaveCells    int     `json:"caveCells"`
	CavePortals  int     `json:"cavePortals"`
}

type WorldChunkMeta struct {
	Fx      int `json:"fx"`
	Fy      int `json:"fy"`
	Offset  int `json:"offset"`
	Bytes   int `json:"bytes"`
	Cells   int `json:"cells"`
	Portals int `json:"portals"`
}

type WorldMeta struct {
	Offset      int              `json:"offset"`
	StoredBytes int              `json:"storedBytes"`
	RawBytes    int              `json:"rawBytes"`
	Compressed  bool             `json:"compressed"`
	CrossCount  int              `json:"crossCount"`
	Chunks      []WorldChunkMeta `json:"chunks"`
}

type CaveLayerMeta struct {
	Floor     int     `json:"floor"`
	OriginX   float64 `json:"originX"`
	OriginY   float64 `json:"originY"`
	Manifest  string  `json:"manifest,omitempty"`
	CellCount int     `json:"cellCount"`
}

type CaveMeta struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Dungeon     string          `json:"dungeon"`
	Region      int             `json:"region"`
	Floors      int             `json:"floors"`
	CellCount   int             `json:"cellCount"`
	PortalCount int             `json:"portalCount"`
	StairCount  int             `json:"stairCount"`
	Offset      int             `json:"offset"`
	StoredBytes int             `json:"storedBytes"`
	RawBytes    int             `json:"rawBytes"`
	Compressed  bool            `json:"compressed"`
	Layers      []CaveLayerMeta `json:"layers,omitempty"`
}

type FixesMeta struct {
	World any            `json:"world,omitempty"`
	Caves map[string]any `json:"caves,omitempty"`
}

type Header struct {
	Version string     `json:"version"`
	Format  string     `json:"format"`
	Map     string     `json:"map"`
	Params  Params     `json:"params"`
	Base    BaseMeta   `json:"base"`
	World   WorldMeta  `json:"world"`
	Caves   []CaveMeta `json:"caves,omitempty"`
	Fixes   *FixesMeta `json:"fixes,omitempty"`
}

type WorldInfo struct {
	Version     string
	Map         string
	Params      Params
	Base        BaseMeta
	World       *navmesh.WorldMesh
	Caves       []*navmesh.CaveMesh
	CaveSources []CaveSourceMeta
	Fixes       *FixesMeta
}

type CaveSourceMeta struct {
	ID      string
	Name    string
	Dungeon string
	Region  int
	Floors  int
}

func dateVersion(now time.Time) string {
	year, month, day := now.UTC().Date()
	return fmt.Sprintf("%04d.%02d.%02d", year, int(month), day)
}

func gzipBytes(raw []byte) ([]byte, error) {
	var buf bytes.Buffer
	zw, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	if _, err := zw.Write(raw); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func packWorldRaw(w *navmesh.WorldMesh) ([]byte, []WorldChunkMeta, error) {
	var buf bytes.Buffer
	le := binary.LittleEndian
	chunks := make([]WorldChunkMeta, len(w.Chunks))
	tmp4 := make([]byte, 4)
	tmp8 := make([]byte, 8)
	for ci, ch := range w.Chunks {
		if len(ch.Cells) > math.MaxUint16 || len(ch.Portals) > math.MaxUint16 {
			return nil, nil, fmt.Errorf("chunk (%d,%d) too large: %d cells/%d portals", ch.Fx, ch.Fy, len(ch.Cells), len(ch.Portals))
		}
		off := buf.Len()
		for _, r := range ch.Cells {
			le.PutUint16(tmp8[0:2], r.X0)
			le.PutUint16(tmp8[2:4], r.Y0)
			le.PutUint16(tmp8[4:6], r.X1)
			le.PutUint16(tmp8[6:8], r.Y1)
			buf.Write(tmp8)
		}
		for _, p := range ch.Portals {
			le.PutUint16(tmp4[0:2], uint16(p.A))
			le.PutUint16(tmp4[2:4], uint16(p.B))
			buf.Write(tmp4)
		}
		chunks[ci] = WorldChunkMeta{
			Fx: ch.Fx, Fy: ch.Fy, Offset: off, Bytes: buf.Len() - off,
			Cells: len(ch.Cells), Portals: len(ch.Portals),
		}
	}
	for _, cp := range w.CrossPortal {
		le.PutUint16(tmp8[0:2], cp.ChunkA)
		le.PutUint16(tmp8[2:4], cp.CellA)
		le.PutUint16(tmp8[4:6], cp.ChunkB)
		le.PutUint16(tmp8[6:8], cp.CellB)
		buf.Write(tmp8)
	}
	return buf.Bytes(), chunks, nil
}

func PackCaveRaw(c *navmesh.CaveMesh) []byte {
	var buf bytes.Buffer
	le := binary.LittleEndian
	tmp := make([]byte, 4)
	writeU32 := func(v uint32) {
		le.PutUint32(tmp, v)
		buf.Write(tmp)
	}
	writeU32(uint32(len(c.Cells)))
	writeU32(uint32(len(c.Portals)))
	writeU32(uint32(len(c.Stairs)))
	cellBuf := make([]byte, 26)
	for _, cell := range c.Cells {
		le.PutUint16(cellBuf[0:2], cell.X0)
		le.PutUint16(cellBuf[2:4], cell.Y0)
		le.PutUint16(cellBuf[4:6], cell.X1)
		le.PutUint16(cellBuf[6:8], cell.Y1)
		for i := 0; i < 4; i++ {
			le.PutUint32(cellBuf[8+i*4:12+i*4], math.Float32bits(cell.Corners[i]))
		}
		le.PutUint16(cellBuf[24:26], cell.Layer)
		buf.Write(cellBuf)
	}
	for _, p := range c.Portals {
		writeU32(p.A)
		writeU32(p.B)
	}
	st := make([]byte, 32)
	for _, s := range c.Stairs {
		le.PutUint32(st[0:4], s.A)
		le.PutUint32(st[4:8], s.B)
		le.PutUint32(st[8:12], math.Float32bits(s.AX))
		le.PutUint32(st[12:16], math.Float32bits(s.AY))
		le.PutUint32(st[16:20], math.Float32bits(s.AZ))
		le.PutUint32(st[20:24], math.Float32bits(s.BX))
		le.PutUint32(st[24:28], math.Float32bits(s.BY))
		le.PutUint32(st[28:32], math.Float32bits(s.BZ))
		buf.Write(st)
	}
	return buf.Bytes()
}

// BuildBytes packs a world/cave mesh set into an OSNAV01 file.
func BuildBytes(info WorldInfo) ([]byte, error) {
	if info.World == nil {
		return nil, fmt.Errorf("missing world mesh")
	}
	worldRaw, chunkMetas, err := packWorldRaw(info.World)
	if err != nil {
		return nil, err
	}
	worldStored, err := gzipBytes(worldRaw)
	if err != nil {
		return nil, err
	}
	var caveStoreds [][]byte
	var caveRaws []int
	caveMetas := make([]CaveMeta, 0, len(info.Caves))
	for i, c := range info.Caves {
		raw := PackCaveRaw(c)
		stored, err := gzipBytes(raw)
		if err != nil {
			return nil, err
		}
		src := CaveSourceMeta{}
		if i < len(info.CaveSources) {
			src = info.CaveSources[i]
		}
		floors := src.Floors
		if floors == 0 {
			floors = len(c.Layers)
		}
		if floors == 0 {
			floors = 1
		}
		lm := make([]CaveLayerMeta, len(c.Layers))
		for li, l := range c.Layers {
			lm[li] = CaveLayerMeta{
				Floor: l.Floor, OriginX: l.OriginX, OriginY: l.OriginY,
				Manifest: l.Manifest, CellCount: l.CellCount,
			}
		}
		caveMetas = append(caveMetas, CaveMeta{
			ID: src.ID, Name: src.Name, Dungeon: src.Dungeon, Region: src.Region,
			Floors: floors, CellCount: len(c.Cells), PortalCount: len(c.Portals),
			StairCount: len(c.Stairs), RawBytes: len(raw), StoredBytes: len(stored),
			Compressed: true, Layers: lm,
		})
		caveStoreds = append(caveStoreds, stored)
		caveRaws = append(caveRaws, len(raw))
	}

	totalCells := 0
	totalPortals := 0
	for _, ch := range info.World.Chunks {
		totalCells += len(ch.Cells)
		totalPortals += len(ch.Portals)
	}
	totalPortals += len(info.World.CrossPortal)
	caveCells, cavePortals := 0, 0
	for _, cm := range caveMetas {
		caveCells += cm.CellCount
		cavePortals += cm.PortalCount
	}
	version := info.Version
	if version == "" {
		version = dateVersion(time.Now())
	}
	header := Header{
		Version: version,
		Format:  Format,
		Map:     info.Map,
		Params:  info.Params,
		Base: BaseMeta{
			Format:    "osnav-base-mesh-v1",
			ChunkCols: info.Base.ChunkCols, ChunkRows: info.Base.ChunkRows,
			ChunkSectors: info.Base.ChunkSectors,
			SectorCols:   info.Base.SectorCols, SectorRows: info.Base.SectorRows,
			SectorX0: info.Base.SectorX0, SectorY0: info.Base.SectorY0,
			SectorSize: info.Base.SectorSize,
			OriginX:    info.Base.OriginX, OriginY: info.Base.OriginY,
			TotalCells: totalCells, TotalPortals: totalPortals,
			TotalChunks: len(info.World.Chunks),
			CaveCells:   caveCells, CavePortals: cavePortals,
		},
		World: WorldMeta{
			Compressed: true,
			CrossCount: len(info.World.CrossPortal),
			Chunks:     chunkMetas,
		},
		Caves: caveMetas,
		Fixes: info.Fixes,
	}

	worldOff := 0
	var jsonLen int
	var rawHeader []byte
	caveOffsets := make([]int, len(caveMetas))
	for iter := 0; iter < 16; iter++ {
		header.World.Offset = worldOff
		header.World.StoredBytes = len(worldStored)
		header.World.RawBytes = len(worldRaw)
		worldEnd := worldOff + len(worldStored)
		off := worldEnd
		for i := range caveMetas {
			caveOffsets[i] = off
			caveMetas[i].Offset = off
			caveMetas[i].StoredBytes = len(caveStoreds[i])
			caveMetas[i].RawBytes = caveRaws[i]
			off += len(caveStoreds[i])
		}
		rawHeader, err = json.Marshal(header)
		if err != nil {
			return nil, err
		}
		newLen := FixedBytes + len(rawHeader)
		if newLen == jsonLen && worldOff == newLen {
			break
		}
		jsonLen = newLen
		worldOff = newLen
		header.World.Offset = worldOff
	}
	if len(rawHeader) > math.MaxUint32 {
		return nil, fmt.Errorf("header too large")
	}
	total := FixedBytes + len(rawHeader) + len(worldStored)
	for _, s := range caveStoreds {
		total += len(s)
	}
	out := make([]byte, total)
	copy(out[0:8], Magic)
	le := binary.LittleEndian
	le.PutUint32(out[8:12], uint32(len(rawHeader)))
	le.PutUint32(out[12:16], 1) // gzip flag
	le.PutUint32(out[16:20], 0)
	le.PutUint32(out[20:24], 0)
	copy(out[FixedBytes:], rawHeader)
	// Re-encode final header after convergence so offsets match actual layout.
	worldOff = FixedBytes + len(rawHeader)
	header.World.Offset = worldOff
	off := worldOff + len(worldStored)
	for i := range caveMetas {
		caveMetas[i].Offset = off
		off += len(caveStoreds[i])
	}
	rawHeader, _ = json.Marshal(header)
	copy(out[FixedBytes:], rawHeader)
	// json length unchanged by construction (fixed-width digits may change? re-check)
	if FixedBytes+len(rawHeader) != worldOff {
		return nil, fmt.Errorf("header length changed after offsets: %d != %d", FixedBytes+len(rawHeader), worldOff)
	}
	copy(out[worldOff:], worldStored)
	off = worldOff + len(worldStored)
	for i, s := range caveStoreds {
		copy(out[off:], s)
		off += len(s)
		_ = i
	}
	return out, nil
}

// WriteFile writes an OSNAV01 file to outPath.
func WriteFile(outPath string, info WorldInfo) error {
	out, err := BuildBytes(info)
	if err != nil {
		return err
	}
	if dir := filepath.Dir(outPath); dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return os.WriteFile(outPath, out, 0o644)
}

// SortChunks orders chunks deterministically by Fy then Fx.
func SortChunks(chunks []navmesh.WorldChunk) {
	sort.SliceStable(chunks, func(i, j int) bool {
		if chunks[i].Fy != chunks[j].Fy {
			return chunks[i].Fy < chunks[j].Fy
		}
		return chunks[i].Fx < chunks[j].Fx
	})
}
