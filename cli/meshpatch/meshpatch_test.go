package meshpatch

import (
	"testing"

	"github.com/turkerdev/osnav/navmesh"
	"github.com/turkerdev/osnav/patch"
)

func TestFilterPortalCutsRemovesMatchingBoundaryOnly(t *testing.T) {
	cells := []navmesh.Rect{
		{X0: 0, Y0: 0, X1: 4, Y1: 4},
		{X0: 4, Y0: 0, X1: 8, Y1: 4},
		{X0: 0, Y0: 4, X1: 4, Y1: 8},
	}
	portals := []navmesh.Pair{{A: 0, B: 1}, {A: 0, B: 2}}
	// Cut the vertical portal between cell 0 and cell 1 at x = 8 m.
	cuts := []cutSeg{{layer: -1, x1: 8, y1: 0, x2: 8, y2: 8}}
	kept := filterPortalCuts(cells, portals, cuts, 0)
	if len(kept) != 1 || kept[0].A != 0 || kept[0].B != 2 {
		t.Fatalf("kept=%+v", kept)
	}
	// A different layer cut must not remove same-layer portals.
	kept = filterPortalCuts(cells, portals, []cutSeg{{layer: 1, x1: 8, y1: 0, x2: 8, y2: 8}}, 0)
	if len(kept) != 2 {
		t.Fatalf("layer-specific cut removed %d portals", 2-len(kept))
	}
}

func TestOpenAreaOverridesBaseBlocks(t *testing.T) {
	ops := []patch.Op{
		{Op: "openArea", ID: "w1", Points: [][2]float64{{0, 0}, {10, 0}, {10, 10}, {0, 10}}},
		{Op: "openArea", ID: "w2", X: 20, Y: 20, Radius: 4},
		{Op: "addObstacle", ID: "o1", Points: [][2]float64{{2, 2}, {6, 2}, {6, 6}, {2, 6}}},
	}
	b := buildWorldBlocker(ops)
	if !b.openCell(1, 1) {
		t.Fatal("polygon openArea missed cell center 3,3")
	}
	if !b.openCell(10, 10) {
		t.Fatal("circle openArea missed cell center 21,21")
	}
	if b.openCell(0, 10) {
		t.Fatal("openArea matched a cell outside its bounds")
	}
	if !b.hitCell(1, 1) {
		t.Fatal("addObstacle did not block cell inside obstacle")
	}
	if b.hitCell(0, 0) {
		t.Fatal("addObstacle blocked a cell outside its bounds")
	}
	ok, minX, minY, maxX, maxY := opBoundsCells(ops[0], 1)
	if !ok || minX > 0 || minY > 0 || maxX < 5 || maxY < 5 {
		t.Fatalf("openArea bounds=%v %d..%d %d..%d", ok, minX, maxX, minY, maxY)
	}
	ok, minX, minY, maxX, maxY = opBoundsCells(ops[1], 1)
	if !ok || minX > 8 || maxX < 12 || minY > 8 || maxY < 12 {
		t.Fatalf("circle openArea bounds=%v %d..%d %d..%d", ok, minX, maxX, minY, maxY)
	}
}

func TestParseCutsAndCoordKeys(t *testing.T) {
	layer := 1
	ops := []patch.Op{
		{Op: "cutPortal", Layer: &layer, Points: [][2]float64{{4, 4}, {4, 8}}},
		{Op: "addEdge", A: "p:10:20", B: "p:3:30:40"},
	}
	cuts := parseCuts(ops)
	if len(cuts) != 1 || cuts[0].layer != 1 || cuts[0].y2 != 8 {
		t.Fatalf("cuts=%+v", cuts)
	}
	if x, y, ok := parseCoordKey("p:10:20", 0); !ok || x != 10 || y != 20 {
		t.Fatalf("coord key=%v %v %v", x, y, ok)
	}
	if x, y, ok := parseCoordKey("p:3:30:40", 3); !ok || x != 30 || y != 40 {
		t.Fatalf("layer coord key=%v %v %v", x, y, ok)
	}
	if _, _, ok := parseCoordKey("p:3:30:40", 2); ok {
		t.Fatal("layer coordinate key matched wrong layer")
	}
	if cx, cy, ok := meshCellKey("m:12:34"); !ok || cx != 12 || cy != 34 {
		t.Fatalf("mesh key=%v %v %v", cx, cy, ok)
	}
	if ml, cx, cy, ok := caveMeshCellKey("m:2:7:9"); !ok || ml != 2 || cx != 7 || cy != 9 {
		t.Fatalf("cave mesh key=%v %v %v %v", ml, cx, cy, ok)
	}
}
