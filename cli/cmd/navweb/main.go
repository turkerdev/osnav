// Command navweb serves the static .osnav preview and the OSNAV01 mesh fix
// API: mesh overlay compilation, patch persistence and patched mesh export.
//
// Usage:
//
//	go run ./cmd/navweb --addr 127.0.0.1:4173 --dir ../web --data ../web/data
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/turkerdev/osnav/patch"
)

type fixRequest struct {
	Map string     `json:"map"`
	Ops []patch.Op `json:"ops"`
}

type fixResponse struct {
	OK       bool           `json:"ok"`
	Map      string         `json:"map,omitempty"`
	Overlay  any            `json:"overlay"`
	Stats    patch.FixStats `json:"stats"`
	Warnings []string       `json:"warnings,omitempty"`
	Error    string         `json:"error,omitempty"`
}

type patchResponse struct {
	OK      bool              `json:"ok"`
	Patches patch.PatchesFile `json:"patches"`
	Error   string            `json:"error,omitempty"`
}

func cleanOps(ops []patch.Op) []patch.Op {
	out := make([]patch.Op, 0, len(ops))
	for _, op := range ops {
		if op.Op != "" {
			out = append(out, op)
		}
	}
	return out
}

func (m *meshService) handlePatches(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		m.mu.Lock()
		maps, doc, err := patch.LoadPatchesFile(m.patchesPath)
		if err != nil {
			m.mu.Unlock()
			writeJSON(w, http.StatusInternalServerError, patchResponse{Error: err.Error()})
			return
		}
		out := patch.BuildPatchesFile(maps, doc.Bake)
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, patchResponse{OK: true, Patches: out})
	case http.MethodPost, http.MethodPut:
		raw, err := readAllLimit(r.Body, 16<<20)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, patchResponse{Error: err.Error()})
			return
		}
		maps, _, err := patch.ParsePatchesFile(raw)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, patchResponse{Error: err.Error()})
			return
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		normalized := make(map[string][]patch.Op, len(maps))
		for key, ops := range maps {
			if len(ops) == 0 && key != "world" {
				continue
			}
			mapKey, _, err := m.normalizeMapKey(key)
			if err != nil {
				writeJSON(w, http.StatusBadRequest, patchResponse{Error: err.Error()})
				return
			}
			normalized[mapKey] = cleanOps(ops)
		}
		_, curDoc, err := patch.LoadPatchesFile(m.patchesPath)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, patchResponse{Error: err.Error()})
			return
		}
		if _, err := patch.SavePatchesFile(m.patchesPath, normalized, curDoc.Bake); err != nil {
			writeJSON(w, http.StatusInternalServerError, patchResponse{Error: err.Error()})
			return
		}
		doc := patch.BuildPatchesFile(normalized, curDoc.Bake)
		writeJSON(w, http.StatusOK, patchResponse{OK: true, Patches: doc})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func readAllLimit(r io.Reader, limit int64) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > limit {
		return nil, fmt.Errorf("request body too large")
	}
	return raw, nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.Header().Set("cache-control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func main() {
	addr := flag.String("addr", "127.0.0.1:4173", "listen address")
	dir := flag.String("dir", "../web", "web demo directory to serve")
	dataDir := flag.String("data", "", "extracted data directory (default <dir>/data)")
	patchesPath := flag.String("patches", "", "persisted human-fix file (default <dir>/patches.json)")
	flag.Parse()

	root, err := filepath.Abs(*dir)
	if err != nil {
		log.Fatalf("navweb: %v", err)
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		log.Fatalf("navweb: web directory %q not found", root)
	}
	data := *dataDir
	if data == "" {
		data = filepath.Join(root, "data")
	}
	data, err = filepath.Abs(data)
	if err != nil {
		log.Fatalf("navweb: %v", err)
	}
	patches := *patchesPath
	if patches == "" {
		patches = filepath.Join(root, "patches.json")
	}
	meshAPI := newMeshService(root, data, patches)

	mux := http.NewServeMux()
	mux.HandleFunc("/api/patches", meshAPI.handlePatches)
	mux.HandleFunc("/api/mesh/fixes", meshAPI.handleFixes)
	mux.HandleFunc("/api/mesh/export", meshAPI.handleExport)
	files := http.FileServer(http.Dir(root))
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		files.ServeHTTP(w, r)
	}))
	srv := &http.Server{
		Addr:              *addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Printf("OSNAV preview: http://%s/ (serving %s, data %s, patches %s)", *addr, root, data, patches)
	log.Fatal(srv.ListenAndServe())
}
