// Package patch stores human fix operations and cave height lookups for the
// navigation mesh.
package patch

// Op is one persisted human fix operation.
type Op struct {
	Op     string       `json:"op"`
	ID     string       `json:"id,omitempty"`
	Key    string       `json:"key,omitempty"`
	A      string       `json:"a,omitempty"`
	B      string       `json:"b,omitempty"`
	X      float64      `json:"x,omitempty"`
	Y      float64      `json:"y,omitempty"`
	Radius float64      `json:"radius,omitempty"`
	Points [][2]float64 `json:"points,omitempty"`
	Layer  *int         `json:"layer,omitempty"`
}

// CaveLayer is one floor layer in the baked cave metadata.
type CaveLayer struct {
	Floor     int     `json:"floor"`
	OriginX   float64 `json:"originX"`
	OriginY   float64 `json:"originY"`
	Manifest  string  `json:"manifest,omitempty"`
	NodeCount int     `json:"nodeCount"`
}

// FixStats summarizes the compiled fix overlay for a map.
type FixStats struct {
	Ops          int `json:"ops"`
	Obstacles    int `json:"obstacles"`
	OpenAreas    int `json:"openAreas"`
	BlockAreas   int `json:"blockAreas"`
	BlockedNodes int `json:"blockedNodes"`
	CutEdges     int `json:"cutEdges"`
	ManualNodes  int `json:"manualNodes"`
	ManualLinks  int `json:"manualLinks"`
}
