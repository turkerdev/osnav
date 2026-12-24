package navmesh

// WorldChunk is one world chunk mesh. Cells use global frame grid-cell
// coordinates; portals reference local cell indices.
type WorldChunk struct {
	Fx      int
	Fy      int
	Cells   []Rect
	Portals []Pair
}

// CrossPortal links a cell in one chunk with a cell in another chunk.
type CrossPortal struct {
	ChunkA uint16
	CellA  uint16
	ChunkB uint16
	CellB  uint16
}

// WorldMesh is the full overworld navigation mesh.
type WorldMesh struct {
	Chunks      []WorldChunk
	CrossPortal []CrossPortal
}

// CaveLayer describes one floor/layer of a cave.
type CaveLayer struct {
	Floor     int
	OriginX   float64
	OriginY   float64
	Manifest  string
	CellCount int
}

// CaveCell is a rectangle in layer-frame cell coordinates with corner heights
// (bottom-left, bottom-right, top-left, top-right) in metres.
type CaveCell struct {
	Rect
	Layer   uint16
	Corners [4]float32
}

// StairPortal connects two cave cells on different layers. Coordinates are raw
// dungeon metres.
type StairPortal struct {
	A, B       uint32
	AX, AY, AZ float32
	BX, BY, BZ float32
}

// CaveMesh is one cave navigation mesh.
type CaveMesh struct {
	Layers  []CaveLayer
	Cells   []CaveCell
	Portals []Pair
	Stairs  []StairPortal
}
