package meshbake

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestBuildChunkOverridesOpenCollisionOverridesFixedCollision(t *testing.T) {
	dir := t.TempDir()
	manifest := `{"cellSize":2,"sectorSize":192,"sectorX0":26,"sectorY0":35,"sectorCols":1,"sectorRows":1}`
	if err := os.WriteFile(filepath.Join(dir, "world.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "sectors"), 0o755); err != nil {
		t.Fatal(err)
	}
	flags := make([]byte, 96*96)
	for i := range flags {
		flags[i] = FlagBlocked
	}
	sector := map[string]any{
		"cellSize":   2,
		"heightUnit": 0.01,
		"heights":    "",
		"flags":      base64.StdEncoding.EncodeToString(flags),
	}
	raw, _ := json.Marshal(sector)
	if err := os.WriteFile(filepath.Join(dir, "sectors", "26_35.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	ws, err := LoadWorldSource(dir)
	if err != nil {
		t.Fatal(err)
	}
	opened := func(gx, gy int) bool { return gx >= 10 && gx < 14 && gy >= 20 && gy < 22 }
	chunk, any, err := ws.BuildChunkOverrides(0, 0, 32, nil, opened)
	if err != nil || !any {
		t.Fatalf("build open chunk: any=%v err=%v", any, err)
	}
	if len(chunk.Cells) != 1 || chunk.Cells[0].X0 != 10 || chunk.Cells[0].Y0 != 20 || chunk.Cells[0].X1 != 14 || chunk.Cells[0].Y1 != 22 {
		t.Fatalf("opened cells=%+v", chunk.Cells)
	}
	blocked := func(gx, gy int) bool { return gx == 11 && gy == 21 }
	chunk, any, err = ws.BuildChunkOverrides(0, 0, 32, blocked, opened)
	if err != nil || !any {
		t.Fatalf("build overridden chunk: any=%v err=%v", any, err)
	}
	area := 0
	reopened := false
	for _, r := range chunk.Cells {
		area += int(r.X1-r.X0) * int(r.Y1-r.Y0)
		for y := r.Y0; y < r.Y1; y++ {
			for x := r.X0; x < r.X1; x++ {
				if x == 11 && y == 21 {
					reopened = true
				}
			}
		}
	}
	if area != 8 || !reopened {
		t.Fatalf("free area=%d reopened=%v cells=%+v", area, reopened, chunk.Cells)
	}
}
