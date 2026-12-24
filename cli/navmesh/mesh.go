// Package navmesh decomposes walkable navigation grids into axis-aligned
// rectangles and shared-edge portals.
package navmesh

import "sort"

const (
	CellSize = 2.0
)

// Rect is an axis-aligned rectangle in grid-cell coordinates (half-open:
// [X0,X1) x [Y0,Y1)).
type Rect struct {
	X0, Y0, X1, Y1 uint16
}

func (r Rect) Width() int  { return int(r.X1 - r.X0) }
func (r Rect) Height() int { return int(r.Y1 - r.Y0) }

// Pair links two local cells inside one chunk/layer/portal table.
type Pair struct {
	A, B uint32
}

// Grid is a flat walkability raster.
type Grid struct {
	Cols, Rows int
	Free       []bool
}

// Decompose partitions all free cells into non-overlapping rectangles. When
// maxSide > 0 it packs each aligned maxSide tile with the better of its
// horizontal/vertical greedy decompositions, then merges aligned neighbours
// across tile borders while keeping every side at most maxSide. maxSide == 0
// keeps the unbounded whole-grid horizontal/vertical greedy result.
func Decompose(cols, rows int, free []bool, maxSide int) []Rect {
	if cols <= 0 || rows <= 0 || len(free) != cols*rows {
		return nil
	}
	if maxSide > 0 {
		return decomposeTiled(cols, rows, free, maxSide)
	}
	h := decomposeGreedy(cols, rows, free, false)
	v := decomposeGreedy(cols, rows, free, true)
	if len(v) < len(h) {
		return v
	}
	return h
}

// decomposeTiled packs each aligned maxSide tile with the better of
// horizontal/vertical greedy decompositions, then merges aligned neighbours
// across tile borders while keeping both sides within maxSide.
func decomposeTiled(cols, rows int, free []bool, maxSide int) []Rect {
	tileCap := maxSide * maxSide
	sub := make([]bool, tileCap)
	used := make([]bool, tileCap)
	var out []Rect
	var ha, hb []Rect
	for ty := 0; ty < rows; ty += maxSide {
		th := maxSide
		if ty+th > rows {
			th = rows - ty
		}
		for tx := 0; tx < cols; tx += maxSide {
			tw := maxSide
			if tx+tw > cols {
				tw = cols - tx
			}
			n := tw * th
			any, all := false, true
			for y := 0; y < th; y++ {
				src := (ty+y)*cols + tx
				dst := y * tw
				for x := 0; x < tw; x++ {
					v := free[src+x]
					sub[dst+x] = v
					if v {
						any = true
					} else {
						all = false
					}
				}
			}
			if !any {
				continue
			}
			if all {
				out = append(out, Rect{
					X0: uint16(tx), Y0: uint16(ty),
					X1: uint16(tx + tw), Y1: uint16(ty + th),
				})
				continue
			}
			clear(used[:n])
			ha = greedyTileRects(sub, used, tw, th, false, tx, ty, ha[:0])
			clear(used[:n])
			hb = greedyTileRects(sub, used, tw, th, true, tx, ty, hb[:0])
			if len(hb) < len(ha) {
				out = append(out, hb...)
			} else {
				out = append(out, ha...)
			}
		}
	}
	return mergeRects(out, maxSide)
}

func greedyTileRects(free, used []bool, w, h int, vertical bool, ox, oy int, out []Rect) []Rect {
	if !vertical {
		for y := 0; y < h; y++ {
			for x := 0; x < w; {
				idx := y*w + x
				if !free[idx] || used[idx] {
					x++
					continue
				}
				x1 := x + 1
				for x1 < w && free[y*w+x1] && !used[y*w+x1] {
					x1++
				}
				y1 := y + 1
				for y1 < h {
					ok := true
					row := y1 * w
					for xx := x; xx < x1; xx++ {
						i := row + xx
						if !free[i] || used[i] {
							ok = false
							break
						}
					}
					if !ok {
						break
					}
					y1++
				}
				for yy := y; yy < y1; yy++ {
					row := yy * w
					for xx := x; xx < x1; xx++ {
						used[row+xx] = true
					}
				}
				out = append(out, Rect{
					X0: uint16(ox + x), Y0: uint16(oy + y),
					X1: uint16(ox + x1), Y1: uint16(oy + y1),
				})
				x = x1
			}
		}
		return out
	}
	for x := 0; x < w; x++ {
		for y := 0; y < h; {
			idx := y*w + x
			if !free[idx] || used[idx] {
				y++
				continue
			}
			y1 := y + 1
			for y1 < h && free[y1*w+x] && !used[y1*w+x] {
				y1++
			}
			x1 := x + 1
			for x1 < w {
				ok := true
				for yy := y; yy < y1; yy++ {
					i := yy*w + x1
					if !free[i] || used[i] {
						ok = false
						break
					}
				}
				if !ok {
					break
				}
				x1++
			}
			for yy := y; yy < y1; yy++ {
				row := yy * w
				for xx := x; xx < x1; xx++ {
					used[row+xx] = true
				}
			}
			out = append(out, Rect{
				X0: uint16(ox + x), Y0: uint16(oy + y),
				X1: uint16(ox + x1), Y1: uint16(oy + y1),
			})
			y = y1
		}
	}
	return out
}

func mergeHorizontalPass(rs []Rect, maxSide int) []Rect {
	sort.SliceStable(rs, func(i, j int) bool {
		if rs[i].Y0 != rs[j].Y0 {
			return rs[i].Y0 < rs[j].Y0
		}
		if rs[i].Y1 != rs[j].Y1 {
			return rs[i].Y1 < rs[j].Y1
		}
		return rs[i].X0 < rs[j].X0
	})
	out := rs[:0]
	for _, r := range rs {
		if len(out) > 0 {
			last := &out[len(out)-1]
			if last.Y0 == r.Y0 && last.Y1 == r.Y1 && last.X1 == r.X0 && int(r.X1)-int(last.X0) <= maxSide {
				last.X1 = r.X1
				continue
			}
		}
		out = append(out, r)
	}
	return out
}

func mergeVerticalPass(rs []Rect, maxSide int) []Rect {
	sort.SliceStable(rs, func(i, j int) bool {
		if rs[i].X0 != rs[j].X0 {
			return rs[i].X0 < rs[j].X0
		}
		if rs[i].X1 != rs[j].X1 {
			return rs[i].X1 < rs[j].X1
		}
		return rs[i].Y0 < rs[j].Y0
	})
	out := rs[:0]
	for _, r := range rs {
		if len(out) > 0 {
			last := &out[len(out)-1]
			if last.X0 == r.X0 && last.X1 == r.X1 && last.Y1 == r.Y0 && int(r.Y1)-int(last.Y0) <= maxSide {
				last.Y1 = r.Y1
				continue
			}
		}
		out = append(out, r)
	}
	return out
}

func mergeRects(rs []Rect, maxSide int) []Rect {
	for pass := 0; pass < 8; pass++ {
		before := len(rs)
		rs = mergeHorizontalPass(rs, maxSide)
		rs = mergeVerticalPass(rs, maxSide)
		if len(rs) == before {
			break
		}
	}
	return rs
}

func decomposeGreedy(cols, rows int, free []bool, vertical bool) []Rect {
	used := make([]bool, cols*rows)
	out := make([]Rect, 0, cols*rows/16)
	if !vertical {
		for y := 0; y < rows; y++ {
			for x := 0; x < cols; {
				idx := y*cols + x
				if !free[idx] || used[idx] {
					x++
					continue
				}
				x1 := x + 1
				for x1 < cols {
					i := y*cols + x1
					if !free[i] || used[i] {
						break
					}
					x1++
				}
				y1 := y + 1
				for y1 < rows {
					ok := true
					row := y1 * cols
					for xx := x; xx < x1; xx++ {
						i := row + xx
						if !free[i] || used[i] {
							ok = false
							break
						}
					}
					if !ok {
						break
					}
					y1++
				}
				for yy := y; yy < y1; yy++ {
					row := yy * cols
					for xx := x; xx < x1; xx++ {
						used[row+xx] = true
					}
				}
				out = append(out, Rect{X0: uint16(x), Y0: uint16(y), X1: uint16(x1), Y1: uint16(y1)})
				x = x1
			}
		}
		return out
	}
	for x := 0; x < cols; x++ {
		for y := 0; y < rows; {
			idx := y*cols + x
			if !free[idx] || used[idx] {
				y++
				continue
			}
			y1 := y + 1
			for y1 < rows {
				i := y1*cols + x
				if !free[i] || used[i] {
					break
				}
				y1++
			}
			x1 := x + 1
			for x1 < cols {
				ok := true
				for yy := y; yy < y1; yy++ {
					i := yy*cols + x1
					if !free[i] || used[i] {
						ok = false
						break
					}
				}
				if !ok {
					break
				}
				x1++
			}
			for yy := y; yy < y1; yy++ {
				row := yy * cols
				for xx := x; xx < x1; xx++ {
					used[row+xx] = true
				}
			}
			out = append(out, Rect{X0: uint16(x), Y0: uint16(y), X1: uint16(x1), Y1: uint16(y1)})
			y = y1
		}
	}
	return out
}

// BuildPortals scans a grid partitioned by rects and returns each pair of
// rectangles that shares at least one cell edge. Rectangles must be inside the
// cols x rows grid.
func BuildPortals(cols, rows int, rects []Rect) ([]Pair, error) {
	owner := make([]int32, cols*rows)
	for i := range owner {
		owner[i] = -1
	}
	for ri, r := range rects {
		for y := int(r.Y0); y < int(r.Y1); y++ {
			row := y * cols
			for x := int(r.X0); x < int(r.X1); x++ {
				owner[row+x] = int32(ri)
			}
		}
	}
	seen := make(map[uint64]struct{}, len(rects)*2)
	out := make([]Pair, 0, len(rects)*2)
	add := func(a, b int32) {
		if a == b || a < 0 || b < 0 {
			return
		}
		lo, hi := uint32(a), uint32(b)
		if lo > hi {
			lo, hi = hi, lo
		}
		key := uint64(lo)<<32 | uint64(hi)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		out = append(out, Pair{A: lo, B: hi})
	}
	for y := 0; y < rows; y++ {
		row := y * cols
		for x := 1; x < cols; x++ {
			add(owner[row+x-1], owner[row+x])
		}
	}
	for y := 1; y < rows; y++ {
		prev := (y - 1) * cols
		row := y * cols
		for x := 0; x < cols; x++ {
			add(owner[prev+x], owner[row+x])
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].A != out[j].A {
			return out[i].A < out[j].A
		}
		return out[i].B < out[j].B
	})
	return out, nil
}

// FillOwner writes local rectangle indices into owner for cells covered by
// rects. Cells outside all rects remain -1.
func FillOwner(owner []int32, cols int, rects []Rect) {
	for i := range owner {
		owner[i] = -1
	}
	for ri, r := range rects {
		for y := int(r.Y0); y < int(r.Y1); y++ {
			row := y * cols
			for x := int(r.X0); x < int(r.X1); x++ {
				owner[row+x] = int32(ri)
			}
		}
	}
}
