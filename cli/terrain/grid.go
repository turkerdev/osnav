package terrain

import (
	"math"
)

// Grid is a dense height/flag raster (used for padded world chunks).
type Grid struct {
	width, height float64
	cellSize      float64
	cols, rows    int
	heights       []float32 // (cols+1)*(rows+1)
	flags         []uint8   // cols*rows
}

func NewGrid(width, height, cellSize float64, cols, rows int, heights []float32, flags []uint8) *Grid {
	return &Grid{
		width: width, height: height, cellSize: cellSize,
		cols: cols, rows: rows, heights: heights, flags: flags,
	}
}

func (g *Grid) Width() float64    { return g.width }
func (g *Grid) Height() float64   { return g.height }
func (g *Grid) CellSize() float64 { return g.cellSize }

func (g *Grid) CellFlagAt(cx, cy int) uint8 {
	if cx < 0 || cy < 0 || cx >= g.cols || cy >= g.rows {
		return FlagBlocked
	}
	return g.flags[cy*g.cols+cx]
}

func (g *Grid) HeightAt(x, y float64) float64 {
	cs := g.cellSize
	gx := x / cs
	gy := y / cs
	if gx < 0 {
		gx = 0
	}
	if gy < 0 {
		gy = 0
	}
	if gx > float64(g.cols) {
		gx = float64(g.cols)
	}
	if gy > float64(g.rows) {
		gy = float64(g.rows)
	}
	cx := int(math.Floor(gx))
	cy := int(math.Floor(gy))
	if cx >= g.cols {
		cx = g.cols - 1
	}
	if cy >= g.rows {
		cy = g.rows - 1
	}
	tx := gx - float64(cx)
	ty := gy - float64(cy)
	w := g.cols + 1
	h00 := float64(g.heights[cy*w+cx])
	h10 := float64(g.heights[cy*w+cx+1])
	h01 := float64(g.heights[(cy+1)*w+cx])
	h11 := float64(g.heights[(cy+1)*w+cx+1])
	a0 := float64(h00 * float64(1-tx))
	a1 := float64(h10 * tx)
	top := float64(a0 + a1)
	b0 := float64(h01 * float64(1-tx))
	b1 := float64(h11 * tx)
	bot := float64(b0 + b1)
	r0 := float64(top * float64(1-ty))
	r1 := float64(bot * ty)
	return float64(r0 + r1)
}

func (g *Grid) IsFree(x, y, r float64, avoidWater bool) bool {
	return isFreeGrid(g, x, y, r, avoidWater)
}

func (g *Grid) CheckPoint(x, y float64, opts CheckOptions) (bool, Reason) {
	if !(x >= 0 && y >= 0 && x < g.width && y < g.height) {
		return false, ReasonBlocked
	}
	avoidWater := opts.AvoidWater
	cs := g.cellSize
	cx := int(math.Floor(x / cs))
	cy := int(math.Floor(y / cs))
	flag := g.flags[cy*g.cols+cx]
	if flag&FlagBlocked != 0 {
		return false, ReasonBlocked
	}
	if avoidWater && flag&FlagWater != 0 {
		return false, ReasonWater
	}
	if !g.IsFree(x, y, opts.Clearance, avoidWater) {
		return false, ReasonClearance
	}
	return true, ReasonNone
}

func (g *Grid) CheckSegment(ax, ay, bx, by float64, opts CheckOptions) (bool, Reason) {
	return checkSegment(g, ax, ay, bx, by, opts)
}
