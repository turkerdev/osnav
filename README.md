<p align="center">
  <a href="https://osnav.turker.dev">
    <img src="site/og-image.jpg" alt="OSNAV — navigation graph format for Silkroad Online" width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://osnav.turker.dev">Website</a> ·
  <a href="https://github.com/turkerdev/osnav">Source on GitHub</a>
</p>

<p align="center">
  <img alt="Go 1.24+" src="https://img.shields.io/badge/Go-1.24%2B-00ADD8?style=flat-square&logo=go&logoColor=white" />
  <img alt="OSNAV01" src="https://img.shields.io/badge/format-OSNAV01-e1263a?style=flat-square" />
  <img alt="Node 24+" src="https://img.shields.io/badge/Node-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" />
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-3fb950?style=flat-square" />
</p>

Open-source map extraction, Go navigation mesh baking, and the [`OSNAV01`](cli/spec/OSNAV01.md) binary format for Silkroad Online, with a local browser preview, A* + funnel pathfinding, and a static project site.

> No game client or game-derived data is included in this repository. Supply your own `Data.pk2` and `Media.pk2` to extract maps. Silkroad Online and its assets belong to their respective owners.

## Highlights

- **One archive format** — `OSNAV01` stores rectangular walkable cells, shared-edge portals, cave corner heights, stair portals, and manual link overlays.
- **Go baking pipeline** — extract world and dungeon sectors from PK2 archives, bake routing meshes, and compile human fixes into patched chunks.
- **Browser preview** — inspect cells and portals, edit collision and links, switch cave floors, test routes, and export a patched `.osnav` archive.
- **Routing** — portal-state A* with sampled crossings, clearance-aware funnel reconstruction, and world teleport/ferry overlays.

## Repository layout

- `cli/` — Go module: PK2/terrain extraction, world/cave mesh baking, fix compilation, `OSNAV01` packaging, preview server, and format spec.
- `web/` — static browser preview and human-fix editor; served locally by `navweb`.
- `site/` — static project landing page, deployed to Cloudflare at [osnav.turker.dev](https://osnav.turker.dev).

More implementation details are in [cli/README.md](cli/README.md) and the format specification in [cli/spec/OSNAV01.md](cli/spec/OSNAV01.md).

## Preview

The full preview is a developer tool that runs locally; it is not hosted on the public site.

```bash
cd cli
go run ./cmd/navweb --addr 127.0.0.1:4173 --dir ../web --data ../web/data
# open http://127.0.0.1:4173/
```

The preview reads `web/data/navigation_mesh.osnav` and supports mesh inspection, portal and cell fixes, multi-floor caves, route playback, and patched archive export. Go is always the source of truth for baking and fix compilation.

## Extract and bake

Extraction and baking require your own local `Data.pk2` and `Media.pk2`. See [cli/README.md](cli/README.md) for all flags.

```bash
cd cli
go build -o bin/navlabmap ./cmd/navlabmap

./bin/navlabmap -world -data /path/to/Data.pk2 -media /path/to/Media.pk2 \
  -out ../web/data/world -dim 0.14 -jobs 8
./bin/navlabmap -caves -data /path/to/Data.pk2 -out ../web/data/caves

go run ./cmd/navbake mesh
```

The resulting archive is written to `web/data/navigation_mesh.osnav`.

## Tests and fixture

```bash
(cd cli && go test ./...)
(cd web && npm test)                 # Node 24+
node cli/spec/fixtures/generate.mjs  # regenerate synthetic OSNAV01 fixture
```

## Site

The static site lives in `site/` and is deployed with the Cloudflare CLI:

```bash
cd site
cf deploy .
```

Cloudflare project settings and the `osnav.turker.dev` custom domain are in [site/cloudflare.config.ts](site/cloudflare.config.ts). Build output in `site/.cloudflare/` is ignored.

## License

MIT — see [cli/LICENSE](cli/LICENSE).
