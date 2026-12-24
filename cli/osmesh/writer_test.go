package osmesh

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"io"
	"testing"
	"time"

	"github.com/turkerdev/osnav/navmesh"
)

func TestBuildBytesPacksWorldAndCaveSections(t *testing.T) {
	world := &navmesh.WorldMesh{
		Chunks: []navmesh.WorldChunk{
			{Fx: 0, Fy: 0, Cells: []navmesh.Rect{{0, 0, 4, 4}}, Portals: nil},
			{Fx: 1, Fy: 0, Cells: []navmesh.Rect{{4, 0, 8, 4}}, Portals: nil},
		},
		CrossPortal: []navmesh.CrossPortal{{ChunkA: 0, CellA: 0, ChunkB: 1, CellB: 0}},
	}
	cave := &navmesh.CaveMesh{
		Layers:  []navmesh.CaveLayer{{Floor: 0, CellCount: 1}},
		Cells:   []navmesh.CaveCell{{Rect: navmesh.Rect{X0: 0, Y0: 0, X1: 2, Y1: 2}, Layer: 0}},
		Portals: nil,
	}
	info := WorldInfo{
		Map:    "fixture",
		Params: Params{CellSize: 2, Clearance: 1, CaveClearance: 0.5},
		Base:   BaseMeta{ChunkSectors: 1, ChunkCols: 2, ChunkRows: 1, SectorCols: 2, SectorRows: 1, SectorSize: 192},
		World:  world,
		Caves:  []*navmesh.CaveMesh{cave},
		CaveSources: []CaveSourceMeta{
			{ID: "tiny_cave", Name: "Tiny Cave", Dungeon: "tiny_cave", Region: 32769, Floors: 1},
		},
	}
	out, err := BuildBytes(info)
	if err != nil {
		t.Fatal(err)
	}
	if string(out[:8]) != Magic+"\x00" {
		t.Fatalf("magic=%q", out[:8])
	}
	le := binary.LittleEndian
	headerLen := int(le.Uint32(out[8:12]))
	if le.Uint32(out[12:16])&1 != 1 {
		t.Fatal("gzip flag not set")
	}
	var hdr Header
	if err := json.Unmarshal(out[24:24+headerLen], &hdr); err != nil {
		t.Fatal(err)
	}
	if hdr.Base.TotalCells != 2 || hdr.Base.TotalPortals != 1 || len(hdr.Caves) != 1 {
		t.Fatalf("header=%+v", hdr)
	}
	if got := dateVersion(time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)); got != "2026.12.24" {
		t.Fatalf("dateVersion=%q", got)
	}
	if len(hdr.Version) != 10 || hdr.Version[4] != '.' || hdr.Version[7] != '.' {
		t.Fatalf("version=%q", hdr.Version)
	}
	if hdr.World.Offset != 24+headerLen || hdr.Caves[0].Offset != hdr.World.Offset+hdr.World.StoredBytes {
		t.Fatalf("offsets world=%d/%d cave=%d", hdr.World.Offset, 24+headerLen, hdr.Caves[0].Offset)
	}
	rawWorld := gunzipBytes(t, out[hdr.World.Offset:hdr.World.Offset+hdr.World.StoredBytes])
	if len(rawWorld) != hdr.World.RawBytes {
		t.Fatalf("world raw=%d want=%d", len(rawWorld), hdr.World.RawBytes)
	}
	if len(hdr.World.Chunks) != 2 || hdr.World.CrossCount != 1 {
		t.Fatalf("world meta=%+v", hdr.World)
	}
	rawCave := gunzipBytes(t, out[hdr.Caves[0].Offset:hdr.Caves[0].Offset+hdr.Caves[0].StoredBytes])
	wantCave := PackCaveRaw(cave)
	if !bytes.Equal(rawCave, wantCave) {
		t.Fatalf("cave raw mismatch: %d vs %d bytes", len(rawCave), len(wantCave))
	}
}

func gunzipBytes(t *testing.T, raw []byte) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	return out
}
