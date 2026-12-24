package terrain

import (
	"math"
)

// Sector is one decoded sparse sector in the cave frame.
type Sector struct {
	Heights []float32 // (cps+1)*(cps+1)
	Flags   []uint8   // cps*cps
}

// SectorTerrain mirrors WorldTerrain for sparse 192 m cave sectors.
type SectorTerrain struct {
	width, height float64
	cellSize      float64
	cols, rows    int
	cps           int

	sectorSize int
	sectorCols int
	sectorRows int
	sectorX0   int
	sectorY0   int

	OriginX, OriginY float64
	sectors          map[[2]int]*Sector
}

func NewSectorTerrain(cellSize, sectorSize float64, sectorCols, sectorRows, sectorX0, sectorY0 int, originX, originY float64) *SectorTerrain {
	width := float64(sectorCols) * sectorSize
	height := float64(sectorRows) * sectorSize
	return &SectorTerrain{
		width: width, height: height,
		cellSize:   cellSize,
		cols:       int(math.Round(width / cellSize)),
		rows:       int(math.Round(height / cellSize)),
		cps:        int(math.Round(sectorSize / cellSize)),
		sectorSize: int(math.Round(sectorSize)),
		sectorCols: sectorCols, sectorRows: sectorRows,
		sectorX0: sectorX0, sectorY0: sectorY0,
		OriginX: originX, OriginY: originY,
		sectors: make(map[[2]int]*Sector),
	}
}

func (t *SectorTerrain) Width() float64    { return t.width }
func (t *SectorTerrain) Height() float64   { return t.height }
func (t *SectorTerrain) CellSize() float64 { return t.cellSize }

func (t *SectorTerrain) SetSector(sx, sy int, sec *Sector) {
	t.sectors[[2]int{sx, sy}] = sec
}

func (t *SectorTerrain) sectorForCell(cx, cy int) (*Sector, int, int) {
	fx := cx / t.cps
	fy := cy / t.cps
	sec := t.sectors[[2]int{t.sectorX0 + fx, t.sectorY0 + fy}]
	if sec == nil {
		return nil, fx, fy
	}
	return sec, fx, fy
}

func (t *SectorTerrain) CellFlagAt(cx, cy int) uint8 {
	if cx < 0 || cy < 0 || cx >= t.cols || cy >= t.rows {
		return FlagBlocked
	}
	sec, fx, fy := t.sectorForCell(cx, cy)
	if sec == nil {
		return FlagBlocked
	}
	lx := cx - fx*t.cps
	ly := cy - fy*t.cps
	return sec.Flags[ly*t.cps+lx]
}

func (t *SectorTerrain) HeightAt(x, y float64) float64 {
	if !(x >= 0 && y >= 0 && x <= t.width && y <= t.height) {
		return 0
	}
	S := float64(t.sectorSize)
	cs := t.cellSize
	cps := t.cps
	fx := int(math.Floor(x / S))
	fy := int(math.Floor(y / S))
	if fx >= t.sectorCols {
		fx = t.sectorCols - 1
	}
	if fy >= t.sectorRows {
		fy = t.sectorRows - 1
	}
	sec := t.sectors[[2]int{t.sectorX0 + fx, t.sectorY0 + fy}]
	if sec == nil {
		return 0
	}
	lx := math.Min(float64(cps), math.Max(0, (x-float64(fx)*S)/cs))
	ly := math.Min(float64(cps), math.Max(0, (y-float64(fy)*S)/cs))
	cx := int(math.Floor(lx))
	cy := int(math.Floor(ly))
	if cx >= cps {
		cx = cps - 1
	}
	if cy >= cps {
		cy = cps - 1
	}
	tx := lx - float64(cx)
	ty := ly - float64(cy)
	w := cps + 1
	h := sec.Heights
	h00 := float64(h[cy*w+cx])
	h10 := float64(h[cy*w+cx+1])
	h01 := float64(h[(cy+1)*w+cx])
	h11 := float64(h[(cy+1)*w+cx+1])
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

func (t *SectorTerrain) IsFree(x, y, r float64, avoidWater bool) bool {
	return isFreeGrid(t, x, y, r, avoidWater)
}

func (t *SectorTerrain) CheckPoint(x, y float64, opts CheckOptions) (bool, Reason) {
	if !(x >= 0 && y >= 0 && x < t.width && y < t.height) {
		return false, ReasonBlocked
	}
	avoidWater := opts.AvoidWater
	cs := t.cellSize
	cx := int(math.Floor(x / cs))
	cy := int(math.Floor(y / cs))
	flag := t.CellFlagAt(cx, cy)
	if flag&FlagBlocked != 0 {
		return false, ReasonBlocked
	}
	if avoidWater && flag&FlagWater != 0 {
		return false, ReasonWater
	}
	if !t.IsFree(x, y, opts.Clearance, avoidWater) {
		return false, ReasonClearance
	}
	return true, ReasonNone
}

func (t *SectorTerrain) CheckSegment(ax, ay, bx, by float64, opts CheckOptions) (bool, Reason) {
	return checkSegment(t, ax, ay, bx, by, opts)
}
