package terrain_test

import (
	"testing"

	"github.com/turkerdev/osnav/terrain"
)

func TestTerrainAllowsSteepAndVerticalSlopes(t *testing.T) {
	const cols, rows = 8, 8
	const cell = 2.0
	// A ramp with 100 m rise per 2 m cell is effectively vertical; neither dots
	// nor segments should be rejected for slope/step height.
	heights := make([]float32, (cols+1)*(rows+1))
	for y := 0; y <= rows; y++ {
		for x := 0; x <= cols; x++ {
			heights[y*(cols+1)+x] = float32(x * 100)
		}
	}
	flags := make([]uint8, cols*rows)
	g := terrain.NewGrid(cols*cell, rows*cell, cell, cols, rows, heights, flags)
	opts := terrain.CheckOptions{Clearance: 1}
	if ok, reason := g.CheckPoint(8, 8, opts); !ok {
		t.Fatalf("steep point rejected: %v", reason)
	}
	if ok, reason := g.CheckSegment(4, 4, 12, 4, opts); !ok {
		t.Fatalf("steep segment rejected: %v", reason)
	}
	// Blocked flags still reject as before.
	flags[0] = terrain.FlagBlocked
	g2 := terrain.NewGrid(cols*cell, rows*cell, cell, cols, rows, heights, flags)
	if ok, reason := g2.CheckPoint(1, 1, opts); ok || reason != terrain.ReasonBlocked {
		t.Fatalf("blocked point = ok:%v reason:%v, want blocked", ok, reason)
	}
}
