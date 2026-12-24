# OSNAV01 rectangular mesh format

`OSNAV01` is the all-in-one rectangular navigation mesh container written by
`navbake mesh` and `GET /api/mesh/export`. It stores:

- overworld rectangular cells and shared-edge portals in 768 m chunks,
- optional cave mesh blobs with per-layer corner heights and 3D stair portals,
- optional manual link overlays compiled from human fixes.

All integers and floats are **little-endian**. Strings in the JSON header are
UTF-8.

## File layout

```text
+---------------------------+ 0
| fixed header (24 bytes)   |
+---------------------------+ 24
| header JSON (headerLen)   |
+---------------------------+ 24 + headerLen
| gzip world section        | meta.world.offset / storedBytes
+---------------------------+ ...
| gzip cave blobs           | meta.caves[i].offset / storedBytes
+---------------------------+ EOF
```

### Fixed header (24 bytes)

| offset | size | type   | field |
|--------|------|--------|-------|
| 0      | 8    | bytes  | magic `OSNAV01` (ASCII, NUL-padded to 8 bytes) |
| 8      | 4    | uint32 | `headerLen` — byte length of the JSON header |
| 12     | 4    | uint32 | `flags` — bit 0: section blobs are gzip-compressed |
| 16     | 4    | uint32 | reserved (`0`) |
| 20     | 4    | uint32 | reserved (`0`) |

### Header JSON

Current fields:

- `version`: datever `"YYYY.MM.DD"` stamped with the UTC build date at bake/export time (e.g. `"2026.12.24"`).
- `format`: `"osnav-prebaked-mesh-v1"`.
- `map`: usually `"world"`.
- `params`: `{cellSize, clearance, caveClearance}`.
- `base`: `{format, chunkSectors, chunkCols, chunkRows, sectorCols, sectorRows, sectorX0, sectorY0, sectorSize, originX, originY, totalCells, totalPortals, totalChunks, caveCells, cavePortals}`.
- `world`: `{offset, storedBytes, rawBytes, compressed, crossCount, chunks[]}`.
  - `chunks[]`: `{fx, fy, offset, bytes, cells, portals}` where `fx/fy` are
    frame sector coordinates, `offset/bytes` locate the chunk record inside the
    **decompressed** world section, and `cells/portals` are local counts.
- `caves[]`: `{id, name, dungeon, region, floors, cellCount, portalCount,
  stairCount, offset, storedBytes, rawBytes, compressed, layers[]}`.
  - `offset/storedBytes` locate the blob in the file; `rawBytes` is the
    uncompressed cave section size.
  - `layers[]`: `{floor, originX, originY, manifest, cellCount}` in cell-layer
    order. Cell rectangles use that layer's frame cell coordinates; raw dungeon
    coordinates are `frameMetres + (originX, originY)`.
- `fixes` (optional, present in exported files): `{world, caves}` manual link
  overlays. `world` is `{nodes, edges}` in world-frame metres; `caves` maps cave
  id to the same shape in raw dungeon metres. Geometry fixes (cells removed,
  chunks remeshed, portals cut) are already baked into the world/cave blobs.

Web-only teleport/ferry simulation, cross-map cave portals, the Jinsi 2F floor
pad network and collision footprint layers are never stored in this file.

## World section

After gunzip the section is a concatenation of chunks in header-chunk order
followed by cross-chunk portal records.

Chunk record:

| payload | size | layout |
|---------|------|--------|
| cells | `cells × 8` | four `uint16`: `x0, y0, x1, y1` in global 2 m frame-cell coordinates, half-open `[x0,x1) × [y0,y1)` |
| portals | `portals × 4` | two `uint16`: local cell indices `a, b` |

Cross-chunk portals follow the chunks: `crossCount` records of 8 bytes, four
`uint16`: `chunkA, cellA, chunkB, cellB` (chunk indices into the header chunk
list, local cell indices).

A portal endpoints are derived geometrically from the two cells' shared
boundary segment. Portals are undirected.

## Cave blob

Uncompressed layout:

```text
uint32 cellCount
uint32 portalCount
uint32 stairCount
cellCount × 26-byte cells
portalCount × 8-byte portals
stairCount × 32-byte stair links
```

Cell record (26 bytes):

| offset | size | type | field |
|--------|------|------|-------|
| 0 | 8 | uint16 ×4 | `x0, y0, x1, y1` in layer-frame cell coordinates |
| 8 | 16 | float32 ×4 | corner heights `z(x0,y0), z(x1,y0), z(x0,y1), z(x1,y1)` in metres |
| 24 | 2 | uint16 | layer index |

Portal record: `uint32 a`, `uint32 b` — local cell indices. Same-layer portals
share a rectangle boundary; cross-layer portals use a stair record for their
geometry.

Stair record (32 bytes): `uint32 a`, `uint32 b`, then six `float32` values
`ax, ay, az, bx, by, bz` in raw dungeon metres. `(ax,ay,az)` is the portal point
on cell `a`'s side and `(bx,by,bz)` is the portal point on cell `b`'s side.

## Fixtures

- `tiny_mesh.osnav` / `tiny_mesh.fixture.json` — synthetic two-chunk world with
  a cross-chunk portal, one disconnected island, a cave with a portal and an
  embedded manual fix node.
