# OSNAV

[osnav.turker.dev](https://osnav.turker.dev) · [GitHub source](https://github.com/turkerdev/osnav)

Open-source map extraction, Go navigation mesh baking and the `OSNAV01` binary
format for Silkroad Online, with a lightweight preview / simple pathfinding web
app and a landing page.

> No game client or game-derived data is included in this repository. You must
> supply your own `Data.pk2` / `Media.pk2` to extract maps. Silkroad Online and
> its assets belong to their respective owners.

## Repository layout

- `cli/` — Go module: extraction tools, mesh baking, preview server, packages and format spec.
- `web/` — static `.osnav` preview and live human-fix UI.
- `site/` — landing page for the project.

## Pipeline

- **Go (`cli/`)**
  - `navmesh` decomposes the 2 m walkable raster into bounded rectangles
    (per-tile greedy packing + aligned cross-tile merge) and shared-edge
    portals; `meshbake` loads extracted world/cave sectors, builds the mesh,
    and `osmesh` packs `OSNAV01` archives.
  - `meshpatch` compiles human fix ops into remeshed chunks/caves, portal cuts
    and manual link overlays; the preview server exposes `/api/mesh/fixes` and
    `/api/mesh/export`.
  - The rectangular mesh planner uses portal states + A*, funnel
    reconstruction with three times the baked clearance, and line-of-sight
    shortcutting on world walking legs; `web/src/meshnav.js` decodes and routes
    the Go-baked `OSNAV01` data.
  - `cmd/navlabmap` extracts world/cave datasets from `Data.pk2` / `Media.pk2`
    (NVM heights/flags/objects + minimap tiles; DOF/BMS cave navmesh sectors).
  - `cmd/navbake mesh` bakes the world/cave rectangular mesh into
    `web/data/navigation_mesh.osnav`.
  - `cmd/navweb` serves the preview page (`web/`) and the live fix API
    (`POST /api/mesh/fixes`).
  - Go is the source of truth for baking and fix overlays; JS baking is not
    part of the preview.
- **Web preview (`web/`)**
  - Static page: reads `data/navigation_mesh.osnav` and renders mesh cells,
    portals, cave layers and routes. World mesh chunks and cave blobs are
    decoded lazily from the `.osnav` binary.
  - Full editing/preview toolset: inspect + hover tooltips, Set A/B, Add node,
    Block/restore cell, Cut/restore portal, Link chain, Clear area,
    fixed-obstacle and open-area polygon drafting, Undo/Redo, fix list with
    delete, layer toggles (including a default-on `Collisions` layer drawing
    coral object-collision footprints and blue terrain-collision outlines from
    streamed world sectors), route Play/Stop, fix JSON import/export and patched
    `.osnav` download.
  - World and cave fix tools send the op list to `POST /api/mesh/fixes` (cave
    ops carry a floor `layer` tag). Go compiles the overlay, persists the ops in
    `../web/patches.json`, and the page applies the overlay to its
    in-memory `.osnav` mesh.
  - World mesh renders in a circular focus area around the cursor; cave meshes
    use a spatial bucket index so large floors stay responsive. Dunhwang Cavern
    has a floor picker that swaps backdrop/manifest per floor; routes merge all
    floors through stair portals from the baked cave mesh.
  - `.osnav` download requests `GET /api/mesh/export`, which compiles saved
    fixes with Go and packs the patched `OSNAV01` archive.
  - Web-only teleport + ferry simulation (`Teleports` and `Ferries` chips):
    12 city/Egypt-local teleport points / 14 teleport links plus 19
    ferry/airship stops / 16 links extracted from the normal PK2 `TeleportData.txt` /
    `TeleportLink.txt` tables and converted to world-frame coordinates in
    `web/src/teleports.js`. Ferries include the river/sea boat links, the
    Pirate/harbor network, and the airship (flyship) docks including Hotan
    North/South <-> Roc Mountain NE/SE plus Roc NW <-> Asia Minor and Central
    Asia links. Egypt/Alexandria local Delta gates (Abundance Ground <->
    Storm and Cloud Desert, Forbidden Plain <-> Kings Valley) are included in
    the teleport network. The route planner can use both networks, shows walking
    distance separately, and the map draws teleport links/jumps in violet and
    ferry links/jumps in blue. This data is never written into `.osnav`.
  - Jinsi Cave 2F floor-pad teleports: 60 pads / 46 directed intra-floor links
    from `TeleportData.txt` / `TeleportLink.txt`, positioned by the BMS
    `NavMeshObj` event zones (`gate_jinsi_*`). The preview draws them on the
    Jinsi Cave 2F cave map and `planCave` can route through them when the
    `Teleports` chip is enabled; this is a web-only overlay.
  - Cross-map cave portals for Jinsi Cave 1F-4F and Donwhang Cavern
    entrance/exit in `web/src/portals.js`: directed web-only transitions from
    `TeleportData.txt` / `TeleportLink.txt`, with cave trigger points from BMS
    `NavMeshObj` event zones where present and the Jinsi world-side entrance
    anchored at the accessible bridge approach. A/B markers persist across map
    switches; `web/src/crossmap.js` chains the per-map world/cave walking legs
    (using city/ferry and cave floor-pad overlays when enabled), and the preview
    draws portal markers plus the current map's route segment. Cross-map routes
    disable single-map playback and are never stored in `.osnav`.
- **Format spec + fixtures (`spec/`)**
  - [`spec/OSNAV01.md`](spec/OSNAV01.md): rectangular mesh container, chunk
    cells/portals, cave corner heights/stairs and manual overlay metadata.
  - `spec/fixtures/tiny_mesh.osnav` / `tiny_mesh.fixture.json` and standalone
    `spec/fixtures/generate.mjs`.

## Quick start

Run from this directory (`cli/`). The browser preview and its data live in the
sibling `../web/` directory. Drop `GOWORK=off` once this folder is a standalone
Go module checkout; it is only needed while nested in a parent Go workspace.

```bash
GOWORK=off go build -o bin/navlabmap ./cmd/navlabmap
```

Extract with your local game files:

```bash
# whole world + minimap tiles
./bin/navlabmap -world -data /path/to/Data.pk2 -media /path/to/Media.pk2 \
  -out ../web/data/world -dim 0.14 -jobs 8

# all dungeons/caves
./bin/navlabmap -caves -data /path/to/Data.pk2 -out ../web/data/caves

# optional Jangan block
./bin/navlabmap -data /path/to/Data.pk2 -media /path/to/Media.pk2 \
  -x 166-169 -y 95-98 -out ../web/data/jangan -id jangan -name Jangan
```

Bake the rectangular mesh archive with Go:

```bash
GOWORK=off go run ./cmd/navbake mesh     # packs ../web/data/navigation_mesh.osnav (~11 MB)
# optional: -world-max-side 32 -cave-max-side 16 (in 2 m cells), -version YYYY.MM.DD, -stats
```

Run the preview server:

```bash
GOWORK=off go run ./cmd/navweb --addr 127.0.0.1:4173 --dir ../web --data ../web/data
# open http://127.0.0.1:4173/
```

The server defaults to `--dir ../web` and `<dir>/data`, so only `--addr` is
required when running from `cli/`.

Tests:

```bash
GOWORK=off go test ./...
(cd ../web && npm test)         # JS OSNAV01 mesh + cross-map tests (Node 24+)
node spec/fixtures/generate.mjs
```

## Live fixes API (`cmd/navweb`)

```http
POST /api/mesh/fixes
Content-Type: application/json

{ "map": "world", "ops": [
  { "op": "addNode", "id": "m1", "x": 27360, "y": 11572 },
  { "op": "addEdge", "a": "p:0:27360:11572", "b": "p:0:27380:11572" },
  { "op": "cutPortal", "points": [[27360, 11572], [27380, 11572]] },
  { "op": "blockNode", "key": "p:0:..." },
  { "op": "blockArea", "id": "a1", "x": 27360, "y": 11572, "radius": 8 },
  { "op": "addObstacle", "id": "o1", "points": [[27352, 11564], [27368, 11564], [27360, 11580]] },
  { "op": "openArea", "id": "w1", "points": [[27352, 11564], [27368, 11564], [27360, 11580]] }
] }
```

World fixes return `{ "ok": true, "map": "world", "overlay":
{ chunks, crossPortals, manual }, "stats": { ... } }` with remeshed chunks,
cut cross-chunk portals and manual link overlays. Open-collision (`openArea`)
cells override overlapping base collision and fixed `blockNode`, `blockArea`
and `addObstacle` cells.

Cave fixes use `"map": "cave:<cave-id>"`; layer-tagged ops compile against the
baked cave mesh and return a remeshed/compressed cave overlay with manual
links and floor-tagged points. The server computes manual-node heights from the
cave sector data and packs patched caves on export.

Every successful `/api/mesh/fixes` call persists the map's ops to
`<web>/patches.json` (default `../web/patches.json`), which is loaded on
startup.

- `POST /api/mesh/fixes` — compile and persist fixes for one map (`world` or `cave:<id>`).
- `GET /api/mesh/export` — full patched `OSNAV01` binary with saved fixes baked in.
- `GET /api/patches` — canonical multi-map patch file (`maps` + world `ops`).
- `POST /api/patches` — replace saved maps from a patch JSON document.

## Go packages

- `pk2` — standalone PK2 archive reader.
- `ddj` — DDJ texture decoder.
- `terrain` — dense grid / sparse sector height+flag terrain and traversal checks
  (blocked/water cells + clearance; no slope or height-step blockage).
- `navmesh` — rectangular mesh decomposition, shared-edge portals and mesh types.
- `meshbake` — builds world chunks and cave meshes from extracted datasets.
- `meshpatch` — compiles human fix ops into remeshed chunks, cave meshes,
  portal cuts and manual link overlays.
- `osmesh` — `OSNAV01` writer (world chunks, gzip cave blobs and fix metadata).
- `patch` — fix op types, patch-file persistence and cave sector height lookup.

## Web JS modules

- `web/src/meshnav.js` — `OSNAV01` reader, lazy world/cave decoder,
  portal-state A* + funnel planner and fix overlay handling.
- `web/src/teleports.js` — web-only city teleport + ferry points/links
  extracted from normal PK2 teleport tables (never baked into `.osnav`).
- `web/src/portals.js` — web-only cross-map cave portals for Jinsi Cave
  floors 1F-4F and Donwhang Cavern entrance/exit.
- `web/src/crossmap.js` — high-level cross-map route planner chaining
  per-map walking legs over the mesh planners and web-only portals.
- `web/src/preview.js` — canvas preview/pathfinding/edit UI (no baking).

## Status / roadmap

- [x] Extract world/cave datasets to the browser data format (Go).
- [x] `OSNAV01` rectangular mesh writer, spec and synthetic fixture.
- [x] Multi-floor cave meshes with stair portals and corner heights.
- [x] Web preview + portal-state A* with funnel routing over `.osnav`.
- [x] Go mesh fix compiler + `POST /api/mesh/fixes` live preview editing.
- [x] Restore full preview toolset (inspect/hover, undo/redo, fix list, clear
      area, obstacle/open-area polygons, route playback, patch JSON
      import/export, layer toggles, Dunhwang floor picker/backdrop).
- [x] Cave live fixes and Dunhwang floor-specific editing.
- [x] Server-side patch persistence (`patches.json`) with reload on
      startup and multi-map JSON import/export.
- [x] `GET /api/mesh/export` full patched `.osnav` download.
- [ ] Public neutral Go `osnav` reader/planner package (for Go consumers).
