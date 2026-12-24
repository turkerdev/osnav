// Package terrain implements the traversability surfaces used by the Go baker:
// a dense grid (world chunks) and sparse 192 m sectors (caves).
package terrain

import (
	"math"
)

// Reason explains why a point or segment failed a traversability check.
type Reason uint8

const (
	ReasonNone Reason = iota
	ReasonWater
	ReasonBlocked
	ReasonSlope
	ReasonClearance
	ReasonStep
)

func (r Reason) String() string {
	switch r {
	case ReasonWater:
		return "water"
	case ReasonBlocked:
		return "blocked"
	case ReasonSlope:
		return "slope"
	case ReasonClearance:
		return "clearance"
	case ReasonStep:
		return "step"
	default:
		return ""
	}
}

// CheckOptions are the traversability checks derived from normalized params.
// Slopes and height steps are not blocked: the game does not reject traversable
// cells by slope/step height.
type CheckOptions struct {
	Clearance  float64
	AvoidWater bool
}

const (
	FlagWater   uint8 = 1
	FlagBlocked uint8 = 2
	FlagBridge  uint8 = 4
)

const sampleStep = 0.25

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func isFreeGrid(t interface {
	Width() float64
	Height() float64
	CellSize() float64
	CellFlagAt(cx, cy int) uint8
}, x, y, r float64, avoidWater bool) bool {
	if r < 0 {
		r = 0
	}
	if x-r < 0 || y-r < 0 || x+r > t.Width() || y+r > t.Height() {
		return false
	}
	cs := t.CellSize()
	cols := int(math.Round(t.Width() / cs))
	rows := int(math.Round(t.Height() / cs))
	cx0 := clampInt(int(math.Floor((x-r)/cs)), 0, cols-1)
	cx1 := clampInt(int(math.Floor((x+r)/cs)), 0, cols-1)
	cy0 := clampInt(int(math.Floor((y-r)/cs)), 0, rows-1)
	cy1 := clampInt(int(math.Floor((y+r)/cs)), 0, rows-1)
	r2 := r * r
	for cy := cy0; cy <= cy1; cy++ {
		for cx := cx0; cx <= cx1; cx++ {
			flag := t.CellFlagAt(cx, cy)
			if flag&FlagBlocked == 0 && (!avoidWater || flag&FlagWater == 0) {
				continue
			}
			nx := math.Min(math.Max(x, float64(cx)*cs), float64(cx+1)*cs)
			ny := math.Min(math.Max(y, float64(cy)*cs), float64(cy+1)*cs)
			dx := x - nx
			dy := y - ny
			dx2 := float64(dx * dx)
			dy2 := float64(dy * dy)
			if float64(dx2+dy2) < r2 {
				return false
			}
		}
	}
	if r == 0 {
		own := t.CellFlagAt(int(math.Floor(x/cs)), int(math.Floor(y/cs)))
		if own&FlagBlocked != 0 {
			return false
		}
		if avoidWater && own&FlagWater != 0 {
			return false
		}
	}
	return true
}

func checkSegment(t interface {
	CheckPoint(x, y float64, opts CheckOptions) (bool, Reason)
}, ax, ay, bx, by float64, opts CheckOptions) (bool, Reason) {
	length := math.Hypot(bx-ax, by-ay)
	steps := int(math.Ceil(length / sampleStep))
	if steps < 1 {
		steps = 1
	}
	// Only blocked/water cells and clearance reject a segment. Slopes and
	// height steps are not blockage in the game: steep/vertical terrain is
	// walkable as long as the cells and clearance checks pass.
	for i := 0; i <= steps; i++ {
		tt := float64(i) / float64(steps)
		x := ax + float64((bx-ax)*tt)
		y := ay + float64((by-ay)*tt)
		ok, reason := t.CheckPoint(x, y, opts)
		if !ok {
			return false, reason
		}
	}
	return true, ReasonNone
}
