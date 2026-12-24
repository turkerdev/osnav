package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"path/filepath"
	"strings"
	"sync"

	"github.com/turkerdev/osnav/meshbake"
	"github.com/turkerdev/osnav/meshpatch"
	"github.com/turkerdev/osnav/navmesh"
	"github.com/turkerdev/osnav/osmesh"
	"github.com/turkerdev/osnav/patch"
)

const (
	meshWorldMaxSide = 32
	meshCaveMaxSide  = 16
)

type meshService struct {
	rootDir     string
	dataDir     string
	patchesPath string
	mu          sync.Mutex
	worldSrc    *meshbake.WorldSource
	caveSrc     *meshbake.CaveSource
	baseWorld   *navmesh.WorldMesh
	loadErr     map[string]error
	heights     *patch.HeightLoader
}

func newMeshService(rootDir, dataDir, patchesPath string) *meshService {
	return &meshService{
		rootDir: rootDir, dataDir: dataDir, patchesPath: patchesPath,
		loadErr: map[string]error{},
		heights: patch.NewHeightLoader(rootDir),
	}
}

func (m *meshService) sources() (*meshbake.WorldSource, *meshbake.CaveSource, error) {
	if m.worldSrc == nil && m.loadErr["world"] == nil {
		ws, err := meshbake.LoadWorldSource(filepath.Join(m.dataDir, "world"))
		if err != nil {
			m.loadErr["world"] = err
		} else {
			m.worldSrc = ws
		}
	}
	if m.caveSrc == nil && m.loadErr["caves"] == nil {
		cs, err := meshbake.LoadCaveSource(filepath.Join(m.dataDir, "caves"))
		if err != nil {
			m.loadErr["caves"] = err
		} else {
			m.caveSrc = cs
		}
	}
	if m.worldSrc == nil {
		return nil, nil, m.loadErr["world"]
	}
	if m.caveSrc == nil {
		return m.worldSrc, nil, m.loadErr["caves"]
	}
	return m.worldSrc, m.caveSrc, nil
}

func (m *meshService) worldBase() (*meshbake.WorldSource, *navmesh.WorldMesh, error) {
	ws, _, err := m.sources()
	if ws == nil {
		return nil, nil, err
	}
	if m.baseWorld == nil && m.loadErr["base"] == nil {
		base, err := ws.BuildWorld(meshWorldMaxSide, nil)
		if err != nil {
			m.loadErr["base"] = err
		} else {
			m.baseWorld = base
		}
	}
	return ws, m.baseWorld, m.loadErr["base"]
}

func (m *meshService) patchBake() json.RawMessage {
	_, doc, err := patch.LoadPatchesFile(m.patchesPath)
	if err == nil && len(doc.Bake) > 0 {
		return doc.Bake
	}
	return json.RawMessage(`{}`)
}

func (m *meshService) saveMapOps(mapKey string, ops []patch.Op) error {
	maps, doc, err := patch.LoadPatchesFile(m.patchesPath)
	if err != nil {
		return err
	}
	maps[mapKey] = ops
	_, err = patch.SavePatchesFile(m.patchesPath, maps, doc.Bake)
	return err
}

func (m *meshService) normalizeMapKey(key string) (string, string, error) {
	key = strings.TrimSpace(key)
	if key == "" || key == "world" {
		return "world", "", nil
	}
	var caveID string
	if strings.HasPrefix(key, "cave:") {
		caveID = strings.TrimPrefix(key, "cave:")
	} else {
		caveID = key
	}
	if caveID == "" {
		return "", "", fmt.Errorf("invalid cave id")
	}
	_, cs, err := m.sources()
	if err != nil {
		return "", "", fmt.Errorf("cave source unavailable: %w", err)
	}
	if cs.Entry(caveID) == nil {
		return "", "", fmt.Errorf("unknown cave %q", caveID)
	}
	return "cave:" + caveID, caveID, nil
}

func fixStatsFor(ops []patch.Op, ovManual meshpatch.ManualOverlay) patch.FixStats {
	st := patch.FixStats{Ops: len(ops)}
	for _, op := range ops {
		switch op.Op {
		case "addObstacle":
			st.Obstacles++
		case "openArea":
			st.OpenAreas++
		case "blockArea":
			st.BlockAreas++
		case "blockNode":
			st.BlockedNodes++
		case "cutPortal":
			st.CutEdges++
		}
	}
	st.ManualNodes = len(ovManual.Nodes)
	st.ManualLinks = len(ovManual.Edges)
	return st
}

func (m *meshService) handleFixes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req fixRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20))
	if err := dec.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, fixResponse{Error: "invalid JSON: " + err.Error()})
		return
	}
	req.Ops = cleanOps(req.Ops)
	m.mu.Lock()
	defer m.mu.Unlock()
	mapKey, caveID, err := m.normalizeMapKey(req.Map)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, fixResponse{Error: err.Error()})
		return
	}
	if mapKey == "world" {
		ws, base, err := m.worldBase()
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, fixResponse{Error: "load world source: " + err.Error()})
			return
		}
		ov, _, err := meshpatch.CompileWorld(ws, base, meshWorldMaxSide, req.Ops)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, fixResponse{Error: "compile world mesh fixes: " + err.Error()})
			return
		}
		if err := m.saveMapOps(mapKey, req.Ops); err != nil {
			writeJSON(w, http.StatusInternalServerError, fixResponse{Error: "save patches: " + err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "map": mapKey, "overlay": ov,
			"stats": fixStatsFor(req.Ops, ov.Manual),
		})
		return
	}
	_, cs, err := m.sources()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, fixResponse{Error: "load cave source: " + err.Error()})
		return
	}
	entry := cs.Entry(caveID)
	heightAt := func(l navmesh.CaveLayer, x, y float64) float64 {
		return m.heights.HeightAt(patch.CaveLayer{
			Floor: l.Floor, OriginX: l.OriginX, OriginY: l.OriginY,
			Manifest: l.Manifest, NodeCount: l.CellCount,
		}, x, y)
	}
	_, ov, err := meshpatch.CompileCave(cs, entry, meshCaveMaxSide, req.Ops, heightAt)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, fixResponse{Error: "compile cave mesh fixes: " + err.Error()})
		return
	}
	if err := m.saveMapOps(mapKey, req.Ops); err != nil {
		writeJSON(w, http.StatusInternalServerError, fixResponse{Error: "save patches: " + err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "map": mapKey, "overlay": ov,
		"stats": fixStatsFor(req.Ops, ov.Manual),
	})
}

func caveOpsForMesh(maps map[string][]patch.Op, id string) []patch.Op {
	if ops, ok := maps["cave:"+id]; ok {
		return ops
	}
	if ops, ok := maps[id]; ok {
		return ops
	}
	return nil
}

func (m *meshService) handleExport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ws, base, err := m.worldBase()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	_, cs, _ := m.sources()
	maps, _, err := patch.LoadPatchesFile(m.patchesPath)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	worldOv, worldCur, err := meshpatch.CompileWorld(ws, base, meshWorldMaxSide, maps["world"])
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	caveManuals := map[string]any{}
	heightAt := func(l navmesh.CaveLayer, x, y float64) float64 {
		return m.heights.HeightAt(patch.CaveLayer{
			Floor: l.Floor, OriginX: l.OriginX, OriginY: l.OriginY,
			Manifest: l.Manifest, NodeCount: l.CellCount,
		}, x, y)
	}
	caveCount := 0
	if cs != nil {
		caveCount = len(cs.Index.Caves)
	}
	caveSources := make([]osmesh.CaveSourceMeta, caveCount)
	caves := make([]*navmesh.CaveMesh, 0, caveCount)
	for i := 0; i < caveCount; i++ {
		e := &cs.Index.Caves[i]
		caveSources[i] = osmesh.CaveSourceMeta{
			ID: e.ID, Name: e.Name, Dungeon: e.Dungeon, Region: e.Region, Floors: e.Floors,
		}
		ops := caveOpsForMesh(maps, e.ID)
		var mesh *navmesh.CaveMesh
		if len(ops) > 0 {
			var caveOv *meshpatch.CaveOverlay
			mesh, caveOv, err = meshpatch.CompileCave(cs, e, meshCaveMaxSide, ops, heightAt)
			if caveOv != nil && (len(caveOv.Manual.Nodes) > 0 || len(caveOv.Manual.Edges) > 0) {
				caveManuals[e.ID] = caveOv.Manual
			}
		} else {
			mesh, err = cs.BuildCave(e, meshCaveMaxSide)
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		caves = append(caves, mesh)
	}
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
	baseMeta := osmesh.BaseMeta{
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
	fixes := &osmesh.FixesMeta{World: worldOv.Manual, Caves: caveManuals}
	out, err := osmesh.BuildBytes(osmesh.WorldInfo{
		Map: "world", Params: params, Base: baseMeta,
		World: worldCur, Caves: caves, CaveSources: caveSources, Fixes: fixes,
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", `attachment; filename="navigation_mesh.osnav"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(out)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(out)
}
