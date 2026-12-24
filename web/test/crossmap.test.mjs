import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseMeshOsnav } from "../src/meshnav.js";
import { planCrossMapRoute } from "../src/crossmap.js";
import { CROSS_MAP_PORTALS } from "../src/portals.js";

const fixtureBytes = readFileSync(new URL("../../cli/spec/fixtures/tiny_mesh.osnav", import.meta.url));
const tinyPortals = [
  {
    id: "enter",
    label: "Enter tiny cave",
    from: { map: "world", x: 10, y: 2, z: 0 },
    to: { map: "cave:tiny_cave", x: 2, y: 2, z: 0 },
  },
  {
    id: "exit",
    label: "Exit to world",
    from: { map: "cave:tiny_cave", x: 6, y: 2, z: 0 },
    to: { map: "world", x: 2, y: 2, z: 0 },
  },
];

test("plans a directed cross-map route over web-only portals", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  const route = await planCrossMapRoute(g, {
    from: { map: "world", x: 2, y: 2, z: 0 },
    to: { map: "cave:tiny_cave", x: 6, y: 2, z: 0 },
    portals: tinyPortals,
  });
  assert.equal(route.error, undefined);
  assert.equal(route.crossMap, true);
  assert.equal(route.portalHops, 1);
  assert.deepEqual(route.mapChain, ["world", "cave:tiny_cave"]);
  assert.deepEqual(route.portals.map((p) => p.id), ["enter"]);
  assert.ok(Math.abs(route.distance - 12.318830507798008) < 1e-6);
  assert.equal(route.teleportHops, 0);
  assert.equal(route.ferryHops, 0);
  assert.equal(route.padHops, 0);

  const reverse = await planCrossMapRoute(g, {
    from: { map: "cave:tiny_cave", x: 6, y: 2, z: 0 },
    to: { map: "world", x: 2, y: 2, z: 0 },
    portals: tinyPortals,
  });
  assert.equal(reverse.error, undefined);
  assert.deepEqual(reverse.mapChain, ["cave:tiny_cave", "world"]);
  assert.deepEqual(reverse.portals.map((p) => p.id), ["exit"]);
  assert.ok(Math.abs(reverse.distance) < 1e-6);

  const oneWay = await planCrossMapRoute(g, {
    from: { map: "cave:tiny_cave", x: 6, y: 2, z: 0 },
    to: { map: "world", x: 2, y: 2, z: 0 },
    portals: [tinyPortals[0]],
  });
  assert.equal(oneWay.error, "unreachable");
});

test("chains active cave floor-pad teleports inside a cross-map walking leg", async () => {
  const g = await parseMeshOsnav(fixtureBytes);
  const caveTravel = (mapId) =>
    mapId === "cave:tiny_cave"
      ? {
          stops: [
            { id: "pad-a", name: "Pad A", x: 2, y: 2, z: 0 },
            { id: "pad-b", name: "Pad B", x: 44, y: 44, z: 0 },
          ],
          links: [["pad-a", "pad-b"]],
        }
      : null;
  const route = await planCrossMapRoute(g, {
    from: { map: "world", x: 2, y: 2, z: 0 },
    to: { map: "cave:tiny_cave", x: 44, y: 44, z: 0 },
    portals: [tinyPortals[0]],
    caveTravel,
  });
  assert.equal(route.error, undefined);
  assert.equal(route.padHops, 1);
  assert.deepEqual(route.padStops, ["Pad A", "Pad B"]);
  assert.equal(route.teleportHops, 0);
  assert.ok(Math.abs(route.distance - 8.318830507798008) < 1e-6);
  assert.ok(route.byMap["cave:tiny_cave"].nodes.some((n) => n.virtual));

  const walkOnly = await planCrossMapRoute(g, {
    from: { map: "world", x: 2, y: 2, z: 0 },
    to: { map: "cave:tiny_cave", x: 44, y: 44, z: 0 },
    portals: [tinyPortals[0]],
  });
  assert.equal(walkOnly.error, "unreachable");
});

test("defines cross-map portals for Jinsi Cave floors 1F-4F and Donwhang Cavern", () => {
  assert.equal(CROSS_MAP_PORTALS.length, 16);
  const ids = new Set(CROSS_MAP_PORTALS.map((p) => p.id));
  assert.equal(ids.size, 16);
  for (const p of CROSS_MAP_PORTALS) {
    assert.ok(p.id && p.label);
    assert.ok(p.from.map && p.to.map && p.from.map !== p.to.map);
    for (const side of [p.from, p.to]) {
      for (const key of ["x", "y", "z"]) assert.equal(typeof side[key], "number");
    }
  }
  const byPair = (from, to) => CROSS_MAP_PORTALS.filter((p) => p.from.map === from && p.to.map === to);
  assert.equal(byPair("world", "cave:dunhwang_cv").length, 1);
  assert.equal(byPair("cave:dunhwang_cv", "world").length, 1);
  const chain = [
    "cave:jinsi_floor01",
    "cave:jinsi_floor02",
    "cave:jinsi_floor03",
    "cave:jinsi_floor04",
  ];
  assert.equal(byPair("world", chain[0]).length, 1);
  assert.equal(byPair(chain[0], "world").length, 1);
  for (let i = 0; i < chain.length - 1; i++) {
    assert.ok(byPair(chain[i], chain[i + 1]).length >= 1);
    assert.ok(byPair(chain[i + 1], chain[i]).length >= 1);
  }
  assert.equal(byPair(chain[2], chain[3]).length, 4);
  assert.equal(byPair(chain[3], chain[2]).length, 4);
});
