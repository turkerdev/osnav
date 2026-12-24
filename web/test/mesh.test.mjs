import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseMeshOsnav } from "../src/meshnav.js";

const fixtureBytes = readFileSync(new URL("../../cli/spec/fixtures/tiny_mesh.osnav", import.meta.url));
const fixture = JSON.parse(readFileSync(new URL("../../cli/spec/fixtures/tiny_mesh.fixture.json", import.meta.url), "utf8"));
const exp = fixture.expectations;

test("parses the synthetic OSNAV01 mesh fixture and header fixes", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  assert.equal(g.kind, "mesh");
  assert.match(g.meta.version, /^\d{4}\.\d{2}\.\d{2}$/);
  assert.equal(g.meta.version, fixture.version);
  assert.equal(g.meta.format, "osnav-prebaked-mesh-v1");
  assert.equal(g.meta.base.format, "osnav-base-mesh-v1");
  assert.equal(g.caves.length, 1);
  assert.equal(g.caveEntry(32769).id, "tiny_cave");
  await g.ensureWorld();
  assert.equal(g.world.cellCount, exp.world.cells);
  assert.equal(g.world.portalCount, exp.world.portals);
  assert.equal(g.manual.nodes.length, 1);
  assert.equal(g.manual.nodes[0].id, "mfix");
});

test("plans world routes across shared portals and frame cells", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  await g.ensureWorld();
  const route = await g.planWorld({ x: 2, y: 2 }, { x: 22, y: 4 }, { maxSnap: 2 });
  assert.equal(route.error, undefined);
  assert.ok(Math.abs(route.distance - exp.world.routeDistance) < 1e-6);
  assert.deepEqual(route.nodes.map((n) => [n.x, n.y]), [[2, 2], [8, 3], [22, 4]]);

  const sameCell = await g.planWorld({ x: 1, y: 1 }, { x: 7, y: 7 }, { maxSnap: 1 });
  assert.equal(sameCell.error, undefined);
  assert.ok(Math.abs(sameCell.distance - Math.hypot(6, 6)) < 1e-6);

  const disconnected = await g.planWorld({ x: 2, y: 2 }, { x: 44, y: 44 }, { maxSnap: 2 });
  assert.equal(disconnected.error, "unreachable");
  const noStart = await g.planWorld({ x: -20, y: -20 }, { x: 2, y: 2 }, { maxSnap: 2 });
  assert.equal(noStart.error, "no-start-dot");
});

test("tightens the funnel against the goal through bending portals", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  await g.ensureWorld();
  const route = await g.planWorld({ x: 2, y: 2 }, { x: 11, y: 19 }, { maxSnap: 2 });
  assert.equal(route.error, undefined);
  assert.ok(Math.abs(route.distance - exp.world.bendRouteDistance) < 1e-6);
  assert.ok(route.distance > Math.hypot(9, 17) + 0.5);
  assert.ok(route.nodes.length >= 4);
  assert.ok(route.nodes.some((n) => Math.abs(n.x - 10) < 1e-6 && Math.abs(n.y - 5) < 1e-6));
  assert.ok(route.nodes.some((n) => Math.abs(n.x - 10) < 1e-6 && Math.abs(n.y - 8) < 1e-6));
});

test("shortcuts a portal-midpoint detour across walkable cells", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  await g.ensureWorld();
  g.applyWorldFixes({
    chunks: [
      {
        fx: 0,
        fy: 0,
        cells: [
          2, 37, 6, 56,
          6, 39, 8, 56,
          8, 39, 9, 56,
          9, 35, 40, 56,
          8, 24, 40, 35,
          9, 2, 28, 24,
          28, 3, 29, 24,
        ],
        portals: [0, 1, 2, 3, 4, 5, 4, 3, 4, 6, 5, 6, 1, 2],
      },
      { fx: 1, fy: 0, cells: [], portals: [] },
    ],
    crossPortals: [],
    manual: { nodes: [], edges: [] },
  });
  const route = await g.planWorld({ x: 5, y: 105 }, { x: 55, y: 5 }, { maxSnap: 2 });
  const direct = Math.hypot(50, 100);
  assert.equal(route.error, undefined);
  assert.ok(route.nodes.length <= 3);
  assert.ok(route.distance >= direct - 1e-6 && route.distance < direct + 0.5);
  assert.deepEqual([route.nodes[0].x, route.nodes[0].y], [5, 105]);
  assert.deepEqual([route.nodes[route.nodes.length - 1].x, route.nodes[route.nodes.length - 1].y], [55, 5]);
});

test("shortcuts past blocked local hops to a farther visible waypoint", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  await g.ensureWorld();
  const points = Array.from({ length: 7 }, (_, i) => ({ x: i * 10, y: 0 }));
  const visible = new Set([
    "0-1", "1-2", "2-3", "3-4", "4-5", "5-6", "3-6",
  ]);
  const seen = (x, y) => points.findIndex((p) => p.x === x && p.y === y);
  g._worldLineClear = (ax, ay, bx, by) => visible.has(`${seen(ax, ay)}-${seen(bx, by)}`);
  assert.deepEqual(g._simplifyWorldPath(points).map((p) => p.x), [0, 10, 20, 30, 60]);

  const long = Array.from({ length: 20 }, (_, i) => ({ x: i * 10, y: 0 }));
  const longSeen = (x, y) => long.findIndex((p) => p.x === x && p.y === y);
  g._worldLineClear = (ax, ay, bx, by) => {
    const i = longSeen(ax, ay);
    const j = longSeen(bx, by);
    return j === i + 1 || (i === 0 && j === 19);
  };
  assert.deepEqual(g._simplifyWorldPath(long).map((p) => p.x), [0, 190]);
});

test("uses web-only city/ferry teleports without modifying the mesh graph", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  await g.ensureWorld();
  const teleports = exp.world.teleports;
  const route = await g.planWorld({ x: 2, y: 2 }, { x: 44, y: 44 }, { maxSnap: 2, teleports });
  assert.equal(route.error, undefined);
  assert.equal(route.teleportHops, 1);
  assert.equal(route.ferryHops, 0);
  assert.equal(route.nodes.filter((n) => n.virtual).length, 2);
  assert.ok(route.distance < 1e-9);

  const ferries = {
    cities: teleports.cities.map((c) => ({ ...c, kind: "ferry" })),
    links: teleports.links,
  };
  const ferryRoute = await g.planWorld({ x: 2, y: 2 }, { x: 44, y: 44 }, { maxSnap: 2, teleports: ferries });
  assert.equal(ferryRoute.error, undefined);
  assert.equal(ferryRoute.ferryHops, 1);
  assert.equal(ferryRoute.teleportHops, 0);
  assert.deepEqual(ferryRoute.ferryStops, ["City A", "City B"]);

  const walking = await g.planWorld(
    { x: 2, y: 2 },
    { x: 44, y: 44 },
    { maxSnap: 2, teleports, useTeleports: false }
  );
  assert.equal(walking.error, "unreachable");
  assert.equal(g.world.cellCount, exp.world.cells);
});

test("applies manual fix overlays across disconnected mesh cells", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  await g.ensureWorld();
  g.applyWorldFixes({
    manual: {
      nodes: [
        { id: "m1", x: 4, y: 4 },
        { id: "m2", x: 44, y: 44 },
      ],
      edges: [
        {
          a: { id: "m1", x: 4, y: 4, manual: true },
          b: { id: "m2", x: 44, y: 44, manual: true },
        },
      ],
    },
  });
  const route = await g.planWorld({ x: 2, y: 2 }, { x: 44, y: 44 }, { maxSnap: 2 });
  assert.equal(route.error, undefined);
  assert.ok(Math.abs(route.distance - exp.world.manualEdgeDistance) < 1e-6);
  assert.ok(route.nodes.some((n) => n.x === 4 && n.y === 4));
  g.applyWorldFixes({});
  const again = await g.planWorld({ x: 2, y: 2 }, { x: 44, y: 44 }, { maxSnap: 2 });
  assert.equal(again.error, "unreachable");
});

test("plans cave mesh routes with 3D z snapping", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  const route = await g.planCave("tiny_cave", { x: 2, y: 2, z: 0 }, { x: 14, y: 4, z: 0 }, { maxSnap: 2 });
  assert.equal(route.error, undefined);
  assert.ok(Math.abs(route.distance - exp.cave.routeDistance) < 1e-6);
  assert.ok(route.nodes.every((n) => n.layer === 0));
  assert.equal(route.cave.id, "tiny_cave");

  const unreachable = await g.planCave("tiny_cave", { x: 2, y: 2, z: 0 }, { x: 44, y: 44, z: 0 }, { maxSnap: 2 });
  assert.equal(unreachable.error, "unreachable");
  const wrongZ = await g.planCave("tiny_cave", { x: 2, y: 2, z: 30 }, { x: 14, y: 4, z: 0 }, { maxSnap: 2 });
  assert.equal(wrongZ.error, "no-start-dot");
});

test("applies cave manual/teleport overlays and uses the floor-pad network", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  await g.applyCaveFixes("tiny_cave", {
    manual: {
      nodes: [
        { id: "m1", x: 4, y: 4, z: 0, layer: 0 },
        { id: "m2", x: 44, y: 44, z: 0, layer: 0 },
      ],
      edges: [
        {
          a: { id: "m1", x: 4, y: 4, z: 0, layer: 0, manual: true },
          b: { id: "m2", x: 44, y: 44, z: 0, layer: 0, manual: true },
        },
      ],
    },
  });
  const manual = await g.planCave("tiny_cave", { x: 2, y: 2, z: 0 }, { x: 44, y: 44, z: 0 }, { maxSnap: 2 });
  assert.equal(manual.error, undefined);
  assert.ok(Math.abs(manual.distance - exp.cave.disconnectedDistance) < 1e-6);

  const pads = {
    stops: [
      { id: 1, name: "Pad A", x: 2, y: 2, z: 0 },
      { id: 2, name: "Pad B", x: 44, y: 44, z: 0 },
    ],
    links: [[1, 2]],
  };
  const tele = await g.planCave(
    "tiny_cave",
    { x: 2, y: 2, z: 0 },
    { x: 44, y: 44, z: 0 },
    { maxSnap: 2, teleports: pads }
  );
  assert.equal(tele.error, undefined);
  assert.equal(tele.teleportHops, 1);
  assert.deepEqual(tele.teleportCities, ["Pad A", "Pad B"]);
  assert.ok(tele.distance < 1e-9);
  assert.equal(tele.nodes.filter((n) => n.virtual).length, 2);
});
