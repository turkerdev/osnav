package navmesh

import "testing"

func TestDecomposeCoversFreeCellsExactly(t *testing.T) {
	const cols, rows = 12, 9
	free := make([]bool, cols*rows)
	for y := 0; y < rows; y++ {
		for x := 0; x < cols; x++ {
			free[y*cols+x] = x >= 1 && x < 11 && y >= 1 && y < 8
		}
	}
	// Carve a hole in the rectangle.
	for y := 3; y < 6; y++ {
		for x := 4; x < 8; x++ {
			free[y*cols+x] = false
		}
	}
	for _, maxSide := range []int{0, 4, 2} {
		rects := Decompose(cols, rows, free, maxSide)
		if len(rects) == 0 {
			t.Fatalf("maxSide %d: no rectangles", maxSide)
		}
		seen := make([]uint8, cols*rows)
		for _, r := range rects {
			if r.X0 >= r.X1 || r.Y0 >= r.Y1 {
				t.Fatalf("invalid rect %+v", r)
			}
			if maxSide > 0 && (r.Width() > maxSide || r.Height() > maxSide) {
				t.Fatalf("rect %+v exceeds maxSide %d", r, maxSide)
			}
			for y := int(r.Y0); y < int(r.Y1); y++ {
				for x := int(r.X0); x < int(r.X1); x++ {
					idx := y*cols + x
					if !free[idx] {
						t.Fatalf("rect %+v covers blocked cell %d,%d", r, x, y)
					}
					if seen[idx] != 0 {
						t.Fatalf("cell %d,%d covered twice", x, y)
					}
					seen[idx] = 1
				}
			}
		}
		for y := 0; y < rows; y++ {
			for x := 0; x < cols; x++ {
				want := free[y*cols+x]
				if (seen[y*cols+x] == 1) != want {
					t.Fatalf("maxSide %d: cell %d,%d covered=%v want=%v", maxSide, x, y, seen[y*cols+x] == 1, want)
				}
			}
		}
	}
}

func TestDecomposeTilesAndMergesWithinCap(t *testing.T) {
	const cols, rows, maxSide = 8, 8, 4
	free := make([]bool, cols*rows)
	for i := range free {
		free[i] = true
	}
	rects := Decompose(cols, rows, free, maxSide)
	if len(rects) != 4 {
		t.Fatalf("8x8 free grid at cap 4 decomposed into %d rects, want 4", len(rects))
	}
	for _, r := range rects {
		if r.Width() > maxSide || r.Height() > maxSide {
			t.Fatalf("rect %+v exceeds cap %d", r, maxSide)
		}
	}
}

func TestBuildPortalsFindsSharedEdges(t *testing.T) {
	// Two cells in a 4x2 grid: left [0,2)x[0,2), right [2,4)x[0,2).
	rects := []Rect{{0, 0, 2, 2}, {2, 0, 4, 2}}
	portals, err := BuildPortals(4, 2, rects)
	if err != nil {
		t.Fatal(err)
	}
	if len(portals) != 1 || portals[0].A != 0 || portals[0].B != 1 {
		t.Fatalf("portals=%+v", portals)
	}
	// A cell below the left one shares only the left edge; the right cell only
	// touches it at a corner and must not become a portal.
	rects = append(rects, Rect{0, 2, 2, 4})
	portals, err = BuildPortals(4, 4, rects)
	if err != nil {
		t.Fatal(err)
	}
	if len(portals) != 2 {
		t.Fatalf("expected 2 portal pairs, got %+v", portals)
	}
}
