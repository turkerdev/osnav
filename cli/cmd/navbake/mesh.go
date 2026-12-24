package main

import (
	"flag"
	"fmt"
	"math"
	"path/filepath"
	"time"

	"github.com/turkerdev/osnav/meshbake"
	"github.com/turkerdev/osnav/navmesh"
	"github.com/turkerdev/osnav/osmesh"
)

func runMesh(args []string) error {
	fs := flag.NewFlagSet("mesh", flag.ContinueOnError)
	dataDir := fs.String("data", "../web/data", "extracted dataset root (world/ and caves/)")
	outPath := fs.String("out", "../web/data/navigation_mesh.osnav", "output OSNAV01 file")
	worldMax := fs.Int("world-max-side", 32, "max world rectangle side in 2 m cells (0 = unlimited)")
	caveMax := fs.Int("cave-max-side", 16, "max cave rectangle side in 2 m cells (0 = unlimited)")
	version := fs.String("version", "", "archive version datever (default current UTC date YYYY.MM.DD)")
	statsOnly := fs.Bool("stats", false, "bake and print counts without writing a file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	started := time.Now()
	ws, err := meshbake.LoadWorldSource(filepath.Join(*dataDir, "world"))
	if err != nil {
		return err
	}
	cs, err := meshbake.LoadCaveSource(filepath.Join(*dataDir, "caves"))
	if err != nil {
		return err
	}
	world, err := ws.BuildWorld(*worldMax, nil)
	if err != nil {
		return err
	}
	cellCount, portalCount := 0, 0
	for _, ch := range world.Chunks {
		cellCount += len(ch.Cells)
		portalCount += len(ch.Portals)
	}
	portalCount += len(world.CrossPortal)
	fmt.Printf("world chunks=%d cells=%d portals=%d in %.2fs\n",
		len(world.Chunks), cellCount, portalCount, time.Since(started).Seconds())

	caveSources := make([]osmesh.CaveSourceMeta, len(cs.Index.Caves))
	caves := make([]*navmesh.CaveMesh, 0, len(cs.Index.Caves))
	totalCaveCells, totalCavePortals := 0, 0
	for i := range cs.Index.Caves {
		e := &cs.Index.Caves[i]
		caveSources[i] = osmesh.CaveSourceMeta{
			ID: e.ID, Name: e.Name, Dungeon: e.Dungeon, Region: e.Region, Floors: e.Floors,
		}
		c, err := cs.BuildCave(e, *caveMax)
		if err != nil {
			return fmt.Errorf("cave %s: %w", e.ID, err)
		}
		caves = append(caves, c)
		totalCaveCells += len(c.Cells)
		totalCavePortals += len(c.Portals)
		if len(e.Layers) > 1 || len(c.Stairs) > 0 {
			fmt.Printf("cave %-18s cells=%d portals=%d stairs=%d layers=%d\n",
				e.ID, len(c.Cells), len(c.Portals), len(c.Stairs), len(c.Layers))
		}
	}
	fmt.Printf("caves=%d cells=%d portals=%d in %.2fs\n",
		len(caves), totalCaveCells, totalCavePortals, time.Since(started).Seconds())

	manifest := ws.Manifest
	cellSize := manifest.CellSize
	if cellSize <= 0 {
		cellSize = 2
	}
	params := osmesh.Params{
		CellSize:      cellSize,
		Clearance:     1,
		CaveClearance: 0.5,
	}
	base := osmesh.BaseMeta{
		ChunkSectors: 4,
		ChunkCols:    (manifest.SectorCols + 3) / 4,
		ChunkRows:    (manifest.SectorRows + 3) / 4,
		SectorCols:   manifest.SectorCols,
		SectorRows:   manifest.SectorRows,
		SectorX0:     manifest.SectorX0,
		SectorY0:     manifest.SectorY0,
		SectorSize:   int(math.Round(manifest.SectorSize)),
		OriginX:      manifest.Origin.X,
		OriginY:      manifest.Origin.Y,
	}
	info := osmesh.WorldInfo{
		Version: *version, Map: "world", Params: params, Base: base,
		World: world, Caves: caves, CaveSources: caveSources,
	}
	if *statsOnly {
		fmt.Printf("done (stats only) in %.2fs\n", time.Since(started).Seconds())
		return nil
	}
	if err := osmesh.WriteFile(*outPath, info); err != nil {
		return err
	}
	fmt.Printf("wrote %s in %.2fs\n", *outPath, time.Since(started).Seconds())
	return nil
}
