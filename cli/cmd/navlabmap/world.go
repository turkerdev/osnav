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
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/turkerdev/osnav/ddj"
	"github.com/turkerdev/osnav/pk2"
)

type worldSectorData struct {
	Format                 string           `json:"format"`
	X                      int              `json:"x"`
	Y                      int              `json:"y"`
	CellSize               int              `json:"cellSize"`
	Cols                   int              `json:"cols"`
	Rows                   int              `json:"rows"`
	HeightUnit             float64          `json:"heightUnit"`
	Heights                string           `json:"heights"`
	Flags                  string           `json:"flags"`
	ObjectMask             string           `json:"objectMask"`
	CollisionShapes        []collisionShape `json:"collisionShapes,omitempty"`
	TerrainCollisionShapes []collisionShape `json:"terrainCollisionShapes,omitempty"`
}

type worldBackground struct {
	File    string  `json:"file"`
	Dim     float64 `json:"dim"`
	LODZoom float64 `json:"lodZoom"`
}

type worldManifest struct {
	Format     string          `json:"format"`
	ID         string          `json:"id"`
	Name       string          `json:"name"`
	Subtitle   string          `json:"subtitle"`
	CellSize   int             `json:"cellSize"`
	SectorSize int             `json:"sectorSize"`
	HeightUnit float64         `json:"heightUnit"`
	SectorX0   int             `json:"sectorX0"`
	SectorY0   int             `json:"sectorY0"`
	SectorCols int             `json:"sectorCols"`
	SectorRows int             `json:"sectorRows"`
	Origin     point           `json:"origin"`
	Background worldBackground `json:"background"`
	TilesDir   string          `json:"tilesDir"`
	TileExt    string          `json:"tileExt"`
	Sectors    []string        `json:"sectors"`
	Defaults   map[string]any  `json:"defaults"`
	Stats      map[string]int  `json:"stats"`
}

type worldObject struct {
	asset  int
	gx, gz float64 // global frame decimetres
	yaw    float64
}

var (
	nvmPathRe  = regexp.MustCompile(`(?i)^/navmesh/nv_([0-9a-f]{2})([0-9a-f]{2})\.nvm$`)
	tilePathRe = regexp.MustCompile(`(?i)^/minimap/([0-9]+)x([0-9]+)\.ddj$`)
)

func worldSectorKey(sx, sy int) string {
	return fmt.Sprintf("%d_%d", sx, sy)
}

// assetFootprintBBox returns the object-local (decimetres) footprint bounds of
// everything an asset contributes to collision: kept NavMeshObj triangles (for
// blocking assets) and *pondfen* mesh hulls (for any asset).
func assetFootprintBBox(cache *assetCache, asset int) (minx, minz, maxx, maxz float64, ok bool) {
	minx, minz, maxx, maxz = math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	add := func(x, z float64) {
		minx = math.Min(minx, x)
		maxx = math.Max(maxx, x)
		minz = math.Min(minz, z)
		maxz = math.Max(maxz, z)
		ok = true
	}
	walkable := cache.isWalkableStructure(asset)
	if !walkable {
		for _, t := range cache.trianglesForAsset(asset) {
			for k := 0; k < 3; k++ {
				add(t[k].x, t[k].z)
			}
		}
	} else {
		for _, t := range cache.carveTrianglesForAsset(asset) {
			for k := 0; k < 3; k++ {
				add(t[k].x, t[k].z)
			}
		}
	}
	for _, p := range cache.pondHull(asset) {
		add(p.x, p.z)
	}
	return
}

// sectorCollisionShapes mirrors buildCollisionShapes for a single sector whose
// objects have already been translated to sector-local decimetres.
func sectorCollisionShapes(cache *assetCache, objects []objInstance) []collisionShape {
	shapes := []collisionShape{}
	seen := map[string]bool{}
	for _, ob := range objects {
		cos, sin := math.Cos(ob.yaw), math.Sin(ob.yaw)
		baseX, baseZ := ob.x, ob.z
		key := fmt.Sprintf("%d|%d|%d|%d", ob.asset, int(math.Round(baseX)), int(math.Round(baseZ)), int(math.Round(ob.yaw*1000)))
		if hull := cache.pondHull(ob.asset); len(hull) >= 3 {
			pk := "pond|" + key
			if !seen[pk] {
				seen[pk] = true
				flat := make([]int, 0, len(hull)*2)
				for _, p := range hull {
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
		if len(loops) == 0 || seen[key] {
			continue
		}
		seen[key] = true
		shape := collisionShape{Loops: make([][]int, 0, len(loops))}
		for _, loop := range loops {
			flat := make([]int, 0, len(loop)*2)
			for _, p := range loop {
				wx := baseX + p.x*cos - p.z*sin
				wz := baseZ + p.x*sin + p.z*cos
				flat = append(flat, int(math.Round(wx)), int(math.Round(wz)))
			}
			if len(flat) >= 6 {
				shape.Loops = append(shape.Loops, flat)
			}
		}
		if len(shape.Loops) > 0 {
			shapes = append(shapes, shape)
		}
	}
	return shapes
}

// runWorld builds the whole-game dataset: one manifest, one JPEG per minimap
// tile, an overview JPEG and one JSON chunk per NVM sector.
func runWorld(dataArchive, mediaArchive *pk2.Archive, outDir string, dim float64, noObjects bool, jobs int) error {
	started := time.Now()
	if jobs <= 0 {
		jobs = 4
	}
	// 1. Discover NVM sectors and minimap tiles.
	nvmSet := map[[2]int]bool{}
	var nvmSectors [][2]int
	for _, f := range dataArchive.Files() {
		m := nvmPathRe.FindStringSubmatch(strings.ReplaceAll(f.Path, "\\", "/"))
		if m == nil {
			continue
		}
		sy, _ := strconv.ParseInt(m[1], 16, 32)
		sx, _ := strconv.ParseInt(m[2], 16, 32)
		sc := [2]int{int(sx), int(sy)}
		if !nvmSet[sc] {
			nvmSet[sc] = true
			nvmSectors = append(nvmSectors, sc)
		}
	}
	type tileRef struct {
		sx, sy int
		f      *pk2.File
	}
	var tiles []tileRef
	tileSet := map[[2]int]bool{}
	for _, f := range mediaArchive.Files() {
		m := tilePathRe.FindStringSubmatch(strings.ReplaceAll(f.Path, "\\", "/"))
		if m == nil {
			continue
		}
		sx, err1 := strconv.Atoi(m[1])
		sy, err2 := strconv.Atoi(m[2])
		if err1 != nil || err2 != nil || tileSet[[2]int{sx, sy}] {
			continue
		}
		tileSet[[2]int{sx, sy}] = true
		tiles = append(tiles, tileRef{sx, sy, f})
	}
	if len(nvmSectors) == 0 {
		return fmt.Errorf("no NVM sectors found in Data.pk2")
	}
	minSX, minSY := 1<<30, 1<<30
	maxSX, maxSY := -(1 << 30), -(1 << 30)
	for sc := range nvmSet {
		if sc[0] < minSX {
			minSX = sc[0]
		}
		if sc[0] > maxSX {
			maxSX = sc[0]
		}
		if sc[1] < minSY {
			minSY = sc[1]
		}
		if sc[1] > maxSY {
			maxSY = sc[1]
		}
	}
	for _, t := range tiles {
		if t.sx < minSX {
			minSX = t.sx
		}
		if t.sx > maxSX {
			maxSX = t.sx
		}
		if t.sy < minSY {
			minSY = t.sy
		}
		if t.sy > maxSY {
			maxSY = t.sy
		}
	}
	frameCols := maxSX - minSX + 1
	frameRows := maxSY - minSY + 1
	sort.Slice(nvmSectors, func(i, j int) bool {
		if nvmSectors[i][1] != nvmSectors[j][1] {
			return nvmSectors[i][1] < nvmSectors[j][1]
		}
		return nvmSectors[i][0] < nvmSectors[j][0]
	})
	sort.Slice(tiles, func(i, j int) bool {
		if tiles[i].sy != tiles[j].sy {
			return tiles[i].sy < tiles[j].sy
		}
		return tiles[i].sx < tiles[j].sx
	})
	if err := os.MkdirAll(filepath.Join(outDir, "sectors"), 0o755); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(outDir, "tiles"), 0o755); err != nil {
		return err
	}
	fmt.Printf("world: %d NVM sectors, %d minimap tiles, frame %d x %d sectors (x %d..%d, y %d..%d)\n", len(nvmSectors), len(tiles), frameCols, frameRows, minSX, maxSX, minSY, maxSY)

	// 2. Decode minimap tiles -> individual JPEGs + overview JPEG.
	ovW := 4096
	ovH := int(math.Round(float64(ovW) * float64(frameRows) / float64(frameCols)))
	overview := image.NewRGBA(image.Rect(0, 0, ovW, ovH))
	bg := color.RGBA{14, 20, 24, 255}
	for y := 0; y < ovH; y++ {
		for x := 0; x < ovW; x++ {
			overview.SetRGBA(x, y, bg)
		}
	}
	tileErrors, tileWritten := 0, 0
	for _, t := range tiles {
		raw, err := mediaArchive.ReadFileAt(t.f)
		if err != nil {
			tileErrors++
			continue
		}
		img, err := ddj.Decode(raw)
		if err != nil {
			tileErrors++
			continue
		}
		path := filepath.Join(outDir, "tiles", fmt.Sprintf("%dx%d.jpg", t.sx, t.sy))
		f, err := os.Create(path)
		if err == nil {
			if err := jpeg.Encode(f, img.Pix, &jpeg.Options{Quality: 82}); err == nil {
				tileWritten++
			} else {
				tileErrors++
			}
			f.Close()
		} else {
			tileErrors++
		}
		// paste into overview (nearest-neighbour downscale)
		dx0 := (t.sx - minSX) * ovW / frameCols
		dx1 := (t.sx - minSX + 1) * ovW / frameCols
		rowFromTop := frameRows - 1 - (t.sy - minSY)
		dy0 := rowFromTop * ovH / frameRows
		dy1 := (rowFromTop + 1) * ovH / frameRows
		if dx1 <= dx0 {
			dx1 = dx0 + 1
		}
		if dy1 <= dy0 {
			dy1 = dy0 + 1
		}
		sw, sh := img.Width, img.Height
		for dy := dy0; dy < dy1 && dy < ovH; dy++ {
			sy := (dy - dy0) * sh / (dy1 - dy0)
			for dx := dx0; dx < dx1 && dx < ovW; dx++ {
				sx := (dx - dx0) * sw / (dx1 - dx0)
				o := sy*img.Pix.Stride + sx*4
				c := color.RGBA{img.Pix.Pix[o], img.Pix.Pix[o+1], img.Pix.Pix[o+2], 255}
				overview.SetRGBA(dx, dy, c)
			}
		}
	}
	if f, err := os.Create(filepath.Join(outDir, "overview.jpg")); err == nil {
		_ = jpeg.Encode(f, overview, &jpeg.Options{Quality: 84})
		f.Close()
	}
	fmt.Printf("  tiles: wrote %d JPEGs (%d errors), overview %dx%d (%s)\n", tileWritten, tileErrors, ovW, ovH, time.Since(started))

	// 3. Collect unique objects in frame decimetres and assign each to the
	// sectors its footprint can touch.
	cache := newAssetCache(dataArchive)
	seenObj := map[string]bool{}
	var uniqueObjects []worldObject
	for _, sc := range nvmSectors {
		sec, err := openNVM(dataArchive, sc[0], sc[1])
		if err != nil {
			continue
		}
		for _, ob := range parseObjects(sec.data) {
			gx := float64((sc[0]-minSX)*cellsPerSector*unitsPerCell) + ob.x
			gz := float64((sc[1]-minSY)*cellsPerSector*unitsPerCell) + ob.z
			key := fmt.Sprintf("%d|%d|%d|%d", ob.asset, int(math.Round(gx)), int(math.Round(gz)), int(math.Round(ob.yaw*1000)))
			if seenObj[key] {
				continue
			}
			seenObj[key] = true
			uniqueObjects = append(uniqueObjects, worldObject{asset: ob.asset, gx: gx, gz: gz, yaw: ob.yaw})
		}
	}
	// Preload every asset's geometry once (sequential, reads archive); workers
	// below only read the populated cache.
	assets := map[int]bool{}
	for _, o := range uniqueObjects {
		assets[o.asset] = true
	}
	type assetBox struct {
		minx, minz, maxx, maxz float64
		ok                     bool
	}
	boxes := map[int]assetBox{}
	for asset := range assets {
		cache.isWalkableStructure(asset)
		cache.pondHull(asset)
		cache.loopsForAsset(asset)
		cache.trianglesForAsset(asset)
		cache.carveTrianglesForAsset(asset)
		mnx, mnz, mxx, mxz, ok := assetFootprintBBox(cache, asset)
		boxes[asset] = assetBox{mnx, mnz, mxx, mxz, ok}
	}
	sectorObjects := make([][]objInstance, frameCols*frameRows)
	for _, o := range uniqueObjects {
		b, ok := boxes[o.asset]
		if !ok {
			continue
		}
		cos, sin := math.Cos(o.yaw), math.Sin(o.yaw)
		minx, maxx, minz, maxz := math.Inf(1), math.Inf(-1), math.Inf(1), math.Inf(-1)
		for _, corner := range [4][2]float64{{b.minx, b.minz}, {b.maxx, b.minz}, {b.maxx, b.maxz}, {b.minx, b.maxz}} {
			wx := o.gx + corner[0]*cos - corner[1]*sin
			wz := o.gz + corner[0]*sin + corner[1]*cos
			minx = math.Min(minx, wx)
			maxx = math.Max(maxx, wx)
			minz = math.Min(minz, wz)
			maxz = math.Max(maxz, wz)
		}
		const margin = 25.0 // decimetres, covers rounding at sector edges
		sx0 := int(math.Floor((minx - margin) / (cellsPerSector * unitsPerCell)))
		sx1 := int(math.Floor((maxx + margin) / (cellsPerSector * unitsPerCell)))
		sy0 := int(math.Floor((minz - margin) / (cellsPerSector * unitsPerCell)))
		sy1 := int(math.Floor((maxz + margin) / (cellsPerSector * unitsPerCell)))
		if sx0 < 0 {
			sx0 = 0
		}
		if sy0 < 0 {
			sy0 = 0
		}
		if sx1 >= frameCols {
			sx1 = frameCols - 1
		}
		if sy1 >= frameRows {
			sy1 = frameRows - 1
		}
		for syo := sy0; syo <= sy1; syo++ {
			for sxo := sx0; sxo <= sx1; sxo++ {
				sx, sy := minSX+sxo, minSY+syo
				if !nvmSet[[2]int{sx, sy}] {
					continue
				}
				idx := syo*frameCols + sxo
				sectorObjects[idx] = append(sectorObjects[idx], objInstance{
					asset: o.asset,
					x:     o.gx - float64(sxo*cellsPerSector*unitsPerCell),
					z:     o.gz - float64(syo*cellsPerSector*unitsPerCell),
					yaw:   o.yaw,
				})
			}
		}
	}
	fmt.Printf("  objects: %d unique (%d assets) assigned across %d sectors (%s)\n", len(uniqueObjects), len(assets), len(nvmSectors), time.Since(started))

	// 4. Process sectors in parallel: terrain grids + object collision + shapes.
	type job struct{ sx, sy int }
	jobsCh := make(chan job)
	var done, failed int64
	var wg sync.WaitGroup
	for w := 0; w < jobs; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobsCh {
				sx, sy := j.sx, j.sy
				sec, err := openNVM(dataArchive, sx, sy)
				if err != nil {
					atomic.AddInt64(&failed, 1)
					continue
				}
				heights := make([]int16, vertsPerSector*vertsPerSector)
				for jj := 0; jj < vertsPerSector; jj++ {
					for ii := 0; ii < vertsPerSector; ii++ {
						cm := math.Round(sec.height(ii, jj) * 10)
						if cm > 32767 {
							cm = 32767
						} else if cm < -32768 {
							cm = -32768
						}
						heights[jj*vertsPerSector+ii] = int16(cm)
					}
				}
				flags := make([]byte, cellsPerSector*cellsPerSector)
				for cy := 0; cy < cellsPerSector; cy++ {
					for cx := 0; cx < cellsPerSector; cx++ {
						flag := sec.tileFlag(cx, cy)
						h := (sec.height(cx, cy) + sec.height(cx+1, cy) + sec.height(cx, cy+1) + sec.height(cx+1, cy+1)) / 4
						pi, pj := cx/16, cy/16
						water := sec.planeType(pi, pj) == 1 && h < sec.planeHeight(pi, pj)+1.0
						var cell byte
						switch {
						case flag&1 != 0:
							cell = 2
						case water:
							cell = 1
						}
						flags[cy*cellsPerSector+cx] = cell
					}
				}
				objectMask := make([]bool, cellsPerSector*cellsPerSector)
				sxo, syo := sx-minSX, sy-minSY
				objs := sectorObjects[syo*frameCols+sxo]
				if !noObjects && len(objs) > 0 {
					rasterizeObjects(cache, objs, 0, 0, 0, 0, cellsPerSector, cellsPerSector, flags, objectMask)
				}
				var shapes []collisionShape
				if !noObjects && len(objs) > 0 {
					shapes = sectorCollisionShapes(cache, objs)
				}
				tShapes := terrainCollisionShapes(flags, objectMask, cellsPerSector, cellsPerSector)
				hb := make([]byte, len(heights)*2)
				for i, v := range heights {
					binary.LittleEndian.PutUint16(hb[i*2:], uint16(v))
				}
				maskBytes := make([]byte, (len(objectMask)+7)/8)
				for i, hit := range objectMask {
					if hit {
						maskBytes[i>>3] |= 1 << uint(i&7)
					}
				}
				ds := worldSectorData{
					Format: "navlab-sector-v1", X: sx, Y: sy, CellSize: 2, Cols: cellsPerSector, Rows: cellsPerSector,
					HeightUnit:             0.01,
					Heights:                base64.StdEncoding.EncodeToString(hb),
					Flags:                  base64.StdEncoding.EncodeToString(flags),
					ObjectMask:             base64.StdEncoding.EncodeToString(maskBytes),
					CollisionShapes:        shapes,
					TerrainCollisionShapes: tShapes,
				}
				js, err := json.Marshal(ds)
				if err != nil {
					atomic.AddInt64(&failed, 1)
					continue
				}
				if err := os.WriteFile(filepath.Join(outDir, "sectors", worldSectorKey(sx, sy)+".json"), append(js, '\n'), 0o644); err != nil {
					atomic.AddInt64(&failed, 1)
					continue
				}
				atomic.AddInt64(&done, 1)
			}
		}()
	}
	for _, sc := range nvmSectors {
		jobsCh <- job{sc[0], sc[1]}
	}
	close(jobsCh)
	wg.Wait()
	fmt.Printf("  sectors: wrote %d JSON chunks (%d failed) (%s)\n", done, failed, time.Since(started))

	// 5. Manifest.
	originX := float64((minSX - 135) * sectorMeters)
	originY := float64((minSY - 92) * sectorMeters)
	sectorKeys := make([]string, 0, len(nvmSectors))
	for _, sc := range nvmSectors {
		sectorKeys = append(sectorKeys, worldSectorKey(sc[0], sc[1]))
	}
	// Default start/goal/view: Jangan's south gate route if present, else frame centre.
	startX, startY := float64(frameCols*sectorMeters)/2, float64(frameRows*sectorMeters)/2-40
	goalX, goalY := startX, float64(frameRows*sectorMeters)/2+40
	viewX, viewY, viewZoom := startX, startY, 0.6
	if nvmSet[[2]int{166, 95}] {
		startX = float64((166-minSX)*sectorMeters) + 480
		startY = float64((95-minSY)*sectorMeters) + 52
		goalX = startX
		goalY = float64((95-minSY)*sectorMeters) + 442
		viewX = float64((166-minSX)*sectorMeters) + 480
		viewY = float64((95-minSY)*sectorMeters) + 290
		viewZoom = 0.92
	}
	manifest := worldManifest{
		Format: "navlab-world-v1", ID: "world", Name: "Silkroad", Subtitle: fmt.Sprintf("whole game map · %d NVM sectors", len(nvmSectors)),
		CellSize: 2, SectorSize: sectorMeters, HeightUnit: 0.01,
		SectorX0: minSX, SectorY0: minSY, SectorCols: frameCols, SectorRows: frameRows,
		Origin:     point{X: originX, Y: originY},
		Background: worldBackground{File: "overview.jpg", Dim: dim, LODZoom: 0.45},
		TilesDir:   "tiles", TileExt: "jpg",
		Sectors: sectorKeys,
		Defaults: map[string]any{
			"start": point{X: startX, Y: startY},
			"goal":  point{X: goalX, Y: goalY},
			"view":  map[string]float64{"x": viewX, "y": viewY, "zoom": viewZoom},
		},
		Stats: map[string]int{
			"nvmSectors":     len(nvmSectors),
			"tiles":          tileWritten,
			"objects":        len(uniqueObjects),
			"sectorsWritten": int(done),
		},
	}
	js, err := json.MarshalIndent(manifest, "", " ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(outDir, "world.json"), append(js, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Printf("wrote world dataset to %s in %s\n", outDir, time.Since(started))
	return nil
}
