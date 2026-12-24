package patch

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// PatchesFile is the on-disk/exported human fix file. The canonical form keeps
// per-map ops under Maps, while World/Bake/Ops stay compatible with the older
// single-map patches.json format.
type PatchesFile struct {
	Version int             `json:"version"`
	World   string          `json:"world,omitempty"`
	Bake    json.RawMessage `json:"bake,omitempty"`
	Ops     []Op            `json:"ops"`
	Map     string          `json:"map,omitempty"`
	Maps    map[string][]Op `json:"maps,omitempty"`
}

func normalizeOpList(ops []Op) []Op {
	out := make([]Op, 0, len(ops))
	for _, op := range ops {
		if op.Op == "" {
			continue
		}
		out = append(out, op)
	}
	return out
}

// NormalizeMaps filters empty ops and ensures non-nil maps.
func NormalizeMaps(maps map[string][]Op) map[string][]Op {
	out := make(map[string][]Op, len(maps))
	for key, ops := range maps {
		key = strings.TrimSpace(key)
		if key == "" {
			continue
		}
		list := normalizeOpList(ops)
		if len(list) == 0 && key != "world" {
			continue
		}
		out[key] = list
	}
	return out
}

// ParsePatchesFile parses either the canonical multi-map format or the older
// single-map {version, world, bake, ops} format.
func ParsePatchesFile(raw []byte) (map[string][]Op, PatchesFile, error) {
	var doc PatchesFile
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, doc, fmt.Errorf("invalid patches JSON: %w", err)
	}
	if doc.Version == 0 {
		doc.Version = 1
	}
	if doc.Version != 1 {
		return nil, doc, fmt.Errorf("unsupported patch version: %d", doc.Version)
	}
	maps := make(map[string][]Op)
	if doc.Maps != nil {
		for key, ops := range doc.Maps {
			key = strings.TrimSpace(key)
			if key == "" {
				continue
			}
			maps[key] = normalizeOpList(ops)
		}
	}
	if len(doc.Ops) > 0 || (doc.Maps == nil && doc.Ops != nil) {
		target := strings.TrimSpace(doc.Map)
		if target == "" {
			if strings.HasPrefix(doc.World, "cave:") {
				target = doc.World
			} else {
				target = "world"
			}
		}
		// In multi-map files Ops mirrors maps["world"]; only fill it when absent.
		if doc.Maps == nil || (target == "world" && len(maps["world"]) == 0) {
			maps[target] = normalizeOpList(doc.Ops)
		}
	}
	if _, ok := maps["world"]; !ok {
		maps["world"] = []Op{}
	}
	// Ensure deterministic non-nil ops lists.
	for key, ops := range maps {
		if ops == nil {
			maps[key] = []Op{}
		}
	}
	doc.Version = 1
	return maps, doc, nil
}

// BuildPatchesFile creates the canonical file document for persistence/export.
func BuildPatchesFile(maps map[string][]Op, bake json.RawMessage) PatchesFile {
	clean := NormalizeMaps(maps)
	if _, ok := clean["world"]; !ok {
		clean["world"] = []Op{}
	}
	world := clean["world"]
	if world == nil {
		world = []Op{}
	}
	if len(bake) == 0 {
		bake = json.RawMessage(`{}`)
	}
	return PatchesFile{
		Version: 1,
		World:   "world",
		Bake:    bake,
		Ops:     world,
		Maps:    clean,
	}
}

// MarshalPatchesFile serializes the canonical document with stable formatting.
func MarshalPatchesFile(doc PatchesFile) ([]byte, error) {
	// JSON object keys in maps are sorted by encoding/json; Ops/Maps slices keep
	// their stored order.
	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(out, '\n'), nil
}

// LoadPatchesFile loads a patch file; a missing file yields empty maps.
func LoadPatchesFile(path string) (map[string][]Op, PatchesFile, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string][]Op{"world": {}}, PatchesFile{Version: 1, World: "world", Ops: []Op{}, Maps: map[string][]Op{"world": {}}}, nil
	}
	if err != nil {
		return nil, PatchesFile{}, err
	}
	return ParsePatchesFile(raw)
}

// SavePatchesFile atomically writes the canonical patch document.
func SavePatchesFile(path string, maps map[string][]Op, bake json.RawMessage) (PatchesFile, error) {
	doc := BuildPatchesFile(maps, bake)
	raw, err := MarshalPatchesFile(doc)
	if err != nil {
		return doc, err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return doc, err
	}
	tmp, err := os.CreateTemp(dir, ".patches-*.json")
	if err != nil {
		return doc, err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(raw); err != nil {
		_ = tmp.Close()
		return doc, err
	}
	if err := tmp.Close(); err != nil {
		return doc, err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return doc, err
	}
	return doc, nil
}

// SortMapKeys returns sorted map ids (for diagnostics/tests).
func SortMapKeys(maps map[string][]Op) []string {
	out := make([]string, 0, len(maps))
	for key := range maps {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}
