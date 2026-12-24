// Regenerates the OSNAV01 mesh fixture files in spec/fixtures.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_VERSION = "2026.12.24";

// ---- OSNAV01 rectangular mesh fixture ----
function packWorldRaw(chunks, cross) {
  const parts = [];
  const metas = [];
  let off = 0;
  for (const ch of chunks) {
    const cells = Buffer.alloc(ch.cells.length * 8);
    ch.cells.forEach((r, i) => {
      cells.writeUInt16LE(r[0], i * 8);
      cells.writeUInt16LE(r[1], i * 8 + 2);
      cells.writeUInt16LE(r[2], i * 8 + 4);
      cells.writeUInt16LE(r[3], i * 8 + 6);
    });
    const portals = Buffer.alloc(ch.portals.length * 4);
    ch.portals.forEach((p, i) => {
      portals.writeUInt16LE(p[0], i * 4);
      portals.writeUInt16LE(p[1], i * 4 + 2);
    });
    const raw = Buffer.concat([cells, portals]);
    metas.push({ fx: ch.fx, fy: ch.fy, offset: off, bytes: raw.length, cells: ch.cells.length, portals: ch.portals.length });
    parts.push(raw);
    off += raw.length;
  }
  const crossBuf = Buffer.alloc(cross.length * 8);
  cross.forEach((cp, i) => {
    crossBuf.writeUInt16LE(cp[0], i * 8);
    crossBuf.writeUInt16LE(cp[1], i * 8 + 2);
    crossBuf.writeUInt16LE(cp[2], i * 8 + 4);
    crossBuf.writeUInt16LE(cp[3], i * 8 + 6);
  });
  parts.push(crossBuf);
  return { raw: Buffer.concat(parts), metas };
}
function packCaveMeshRaw(cells, portals) {
  const out = Buffer.alloc(12 + cells.length * 26 + portals.length * 8);
  out.writeUInt32LE(cells.length, 0);
  out.writeUInt32LE(portals.length, 4);
  out.writeUInt32LE(0, 8);
  let off = 12;
  for (const c of cells) {
    out.writeUInt16LE(c.r[0], off);
    out.writeUInt16LE(c.r[1], off + 2);
    out.writeUInt16LE(c.r[2], off + 4);
    out.writeUInt16LE(c.r[3], off + 6);
    for (let k = 0; k < 4; k++) out.writeFloatLE(c.z ? c.z[k] : 0, off + 8 + k * 4);
    out.writeUInt16LE(c.layer || 0, off + 24);
    off += 26;
  }
  for (const p of portals) {
    out.writeUInt32LE(p[0], off);
    out.writeUInt32LE(p[1], off + 4);
    off += 8;
  }
  return out;
}
const meshWorld = packWorldRaw(
  [
    { fx: 0, fy: 0, cells: [[0, 0, 4, 4], [4, 0, 8, 4], [4, 4, 6, 10]], portals: [[0, 1], [1, 2]] },
    { fx: 1, fy: 0, cells: [[8, 0, 12, 4], [20, 20, 24, 24]], portals: [] },
  ],
  [[0, 1, 1, 0]]
);
const meshWorldStored = gzipSync(meshWorld.raw, { level: 9 });
const meshCaveRaw = packCaveMeshRaw(
  [
    { r: [0, 0, 4, 4], layer: 0 },
    { r: [4, 0, 8, 4], layer: 0 },
    { r: [20, 20, 24, 24], layer: 0 },
  ],
  [[0, 1]]
);
const meshCaveStored = gzipSync(meshCaveRaw, { level: 9 });
const meshHeader = {
  version: FIXTURE_VERSION,
  format: "osnav-prebaked-mesh-v1",
  map: "fixture",
  params: { cellSize: 2, clearance: 1, caveClearance: 0.5 },
  base: {
    format: "osnav-base-mesh-v1",
    chunkSectors: 1, chunkCols: 2, chunkRows: 1,
    sectorCols: 2, sectorRows: 1,
    sectorX0: 0, sectorY0: 0, sectorSize: 192,
    originX: 0, originY: 0,
    totalCells: 5, totalPortals: 3, totalChunks: 2,
    caveCells: 3, cavePortals: 1,
  },
  world: {
    offset: 0, storedBytes: meshWorldStored.length, rawBytes: meshWorld.raw.length,
    compressed: true, crossCount: 1,
    chunks: meshWorld.metas,
  },
  caves: [
    {
      id: "tiny_cave", name: "Tiny Cave", dungeon: "tiny_cave", region: 32769,
      floors: 1, cellCount: 3, portalCount: 1, stairCount: 0,
      offset: 0, storedBytes: meshCaveStored.length, rawBytes: meshCaveRaw.length,
      compressed: true,
      layers: [{ floor: 0, originX: 0, originY: 0, manifest: "", cellCount: 3 }],
    },
  ],
  fixes: {
    world: {
      nodes: [{ id: "mfix", x: 4, y: 4 }],
      edges: [],
    },
    caves: {},
  },
};
function packMesh(headerObj) {
  let header = Buffer.from(JSON.stringify(headerObj));
  let worldOffset = 24 + header.length;
  headerObj.world.offset = worldOffset;
  headerObj.caves[0].offset = worldOffset + meshWorldStored.length;
  header = Buffer.from(JSON.stringify(headerObj));
  worldOffset = 24 + header.length;
  if (headerObj.world.offset !== worldOffset) {
    headerObj.world.offset = worldOffset;
    headerObj.caves[0].offset = worldOffset + meshWorldStored.length;
    header = Buffer.from(JSON.stringify(headerObj));
    worldOffset = 24 + header.length;
  }
  const out = Buffer.alloc(worldOffset + meshWorldStored.length + meshCaveStored.length);
  out.write("OSNAV01", 0, "ascii");
  out.writeUInt32LE(header.length, 8);
  out.writeUInt32LE(1, 12);
  out.writeUInt32LE(0, 16);
  out.writeUInt32LE(0, 20);
  header.copy(out, 24);
  meshWorldStored.copy(out, worldOffset);
  meshCaveStored.copy(out, worldOffset + meshWorldStored.length);
  return out;
}
const meshBytes = packMesh(meshHeader);
writeFileSync(path.join(here, "tiny_mesh.osnav"), meshBytes);
const meshFixture = {
  format: "osnav-mesh-fixture-v1",
  version: FIXTURE_VERSION,
  file: "tiny_mesh.osnav",
  bytes: meshBytes.length,
  sha256: createHash("sha256").update(meshBytes).digest("hex"),
  expectations: {
    world: {
      cells: 5,
      portals: 3,
      routeDistance: Math.hypot(6, 1) + Math.hypot(14, 1),
      bendRouteDistance: Math.hypot(8, 3) + 3 + Math.hypot(1, 11),
      disconnected: { from: { x: 2, y: 2 }, to: { x: 44, y: 44 } },
      teleports: {
        cities: [
          { id: "a", name: "City A", x: 2, y: 2 },
          { id: "b", name: "City B", x: 44, y: 44 },
        ],
        links: [["a", "b"]],
      },
      manualEdgeDistance: Math.hypot(42, 42),
    },
    cave: {
      id: "tiny_cave",
      region: 32769,
      cells: 3,
      portals: 1,
      routeDistance: Math.hypot(12, 2),
      disconnectedDistance: Math.hypot(42, 42),
    },
  },
};
writeFileSync(path.join(here, "tiny_mesh.fixture.json"), JSON.stringify(meshFixture, null, 2) + "\n");
console.log(`wrote tiny_mesh.osnav (${meshBytes.length} bytes) and tiny_mesh.fixture.json`);
