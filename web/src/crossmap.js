// Cross-map route planner over web-only portal links. Walking legs inside each
// map are planned by the prebaked OSNAV01 mesh planners.

const START_STATE = 0;
const FIRST_PORTAL_STATE = 1;

function caveIdForMap(mapId) {
  return typeof mapId === "string" && mapId.startsWith("cave:") ? mapId.slice(5) : null;
}

function normalizePoint(point) {
  if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) return null;
  return {
    map: point.map,
    x: Number(point.x),
    y: Number(point.y),
    z: Number.isFinite(Number(point.z)) ? Number(point.z) : 0,
  };
}

function validPortal(portal) {
  if (!portal || !portal.from || !portal.to) return false;
  if (typeof portal.from.map !== "string" || typeof portal.to.map !== "string") return false;
  if (!portal.from.map || !portal.to.map) return false;
  if (portal.from.map === portal.to.map) return false;
  return Boolean(normalizePoint(portal.from) && normalizePoint(portal.to));
}

export async function planCrossMapRoute(osnav, {
  from,
  to,
  portals = [],
  worldTravel = null,
  caveTravel = null,
  worldSnap = 6,
  caveSnap = 4,
  teleportSnap = 40,
} = {}) {
  const startPoint = normalizePoint(from);
  const goalPoint = normalizePoint(to);
  if (!osnav || !startPoint || !goalPoint) return { error: "invalid-endpoint" };
  if (!startPoint.map || !goalPoint.map) return { error: "invalid-endpoint" };

  const entries = [];
  for (const portal of portals) {
    if (!validPortal(portal)) continue;
    entries.push({
      portal: { ...portal, from: normalizePoint(portal.from), to: normalizePoint(portal.to) },
      stateId: FIRST_PORTAL_STATE + entries.length,
    });
  }

  const contexts = new Map();
  const contextFor = (mapId) => {
    if (contexts.has(mapId)) return contexts.get(mapId);
    let ctx;
    if (mapId === "world") {
      const travel = worldTravel && Array.isArray(worldTravel.cities) && worldTravel.cities.length ? worldTravel : null;
      ctx = { kind: "world", travel, snap: worldSnap };
    } else {
      const caveId = caveIdForMap(mapId);
      const travel = caveId && typeof caveTravel === "function" ? caveTravel(mapId) : null;
      const hasStops = Boolean(
        travel && (Array.isArray(travel.stops) ? travel.stops.length : travel.cities?.length)
      );
      ctx = caveId
        ? { kind: "cave", caveId, travel: hasStops ? travel : null, snap: caveSnap }
        : { kind: "invalid" };
    }
    contexts.set(mapId, ctx);
    return ctx;
  };

  const planLeg = async (ctx, a, b) => {
    if (ctx.kind === "invalid") return { error: "invalid-map" };
    try {
      if (ctx.kind === "world") {
        return await osnav.planWorld(
          { x: a.x, y: a.y },
          { x: b.x, y: b.y },
          { maxSnap: ctx.snap, teleports: ctx.travel, useTeleports: Boolean(ctx.travel) }
        );
      }
      return await osnav.planCave(
        ctx.caveId,
        { x: a.x, y: a.y, z: a.z || 0 },
        { x: b.x, y: b.y, z: b.z || 0 },
        {
          maxSnap: ctx.snap,
          teleports: ctx.travel,
          useTeleports: Boolean(ctx.travel),
          teleportSnap,
        }
      );
    } catch {
      return { error: "unreachable" };
    }
  };

  const lowerBound = (ctx, a, b) => {
    if (ctx.kind === "invalid") return Infinity;
    if (ctx.travel) return 0;
    const dz = ctx.kind === "cave" ? (a.z || 0) - (b.z || 0) : 0;
    const straight = Math.hypot(b.x - a.x, b.y - a.y, dz);
    return Math.max(0, straight - 2 * ctx.snap);
  };

  const points = [startPoint, ...entries.map((e) => normalizePoint(e.portal.to))];
  const stateMaps = [startPoint.map, ...entries.map((e) => e.portal.to.map)];
  const portalsFrom = new Map();
  for (const entry of entries) {
    const mapId = entry.portal.from.map;
    if (!portalsFrom.has(mapId)) portalsFrom.set(mapId, []);
    portalsFrom.get(mapId).push(entry);
  }

  const visitKey = (id, visited) => `${id}|${[...visited].sort().join("|")}`;
  const startKey = visitKey(START_STATE, new Set([startPoint.map]));
  const states = new Map([[startKey, { id: START_STATE, visited: new Set([startPoint.map]) }]]);
  const dist = new Map([[startKey, 0]]);
  const came = new Map();
  const closed = new Set();
  let goalCost = Infinity;
  let goalEdge = null;

  for (;;) {
    let curKey = null;
    let curCost = Infinity;
    for (const [key, cost] of dist) {
      if (closed.has(key) || cost >= curCost) continue;
      curKey = key;
      curCost = cost;
    }
    if (!curKey || curCost >= goalCost - 1e-9) break;
    closed.add(curKey);

    const cur = states.get(curKey);
    const mapId = stateMaps[cur.id];
    const point = points[cur.id];
    const ctx = contextFor(mapId);
    if (ctx.kind === "invalid") continue;

    if (mapId === goalPoint.map) {
      const bound = lowerBound(ctx, point, goalPoint);
      if (curCost + bound < goalCost - 1e-9) {
        const leg = await planLeg(ctx, point, goalPoint);
        if (!leg.error) {
          const total = curCost + leg.distance;
          if (total < goalCost - 1e-9) {
            goalCost = total;
            goalEdge = { prevKey: curKey, leg, portal: null, mapId };
          }
        }
      }
    }

    for (const entry of portalsFrom.get(mapId) || []) {
      const nextMap = entry.portal.to.map;
      if (cur.visited.has(nextMap)) continue;
      const visited = new Set(cur.visited);
      visited.add(nextMap);
      const targetKey = visitKey(entry.stateId, visited);
      if (closed.has(targetKey)) continue;
      const known = dist.get(targetKey) ?? Infinity;
      if (curCost >= known - 1e-9) continue;
      const bound = lowerBound(ctx, point, entry.portal.from);
      if (curCost + bound >= Math.min(goalCost, known) - 1e-9) continue;
      const leg = await planLeg(ctx, point, entry.portal.from);
      if (leg.error) continue;
      const total = curCost + leg.distance;
      if (total >= Math.min(goalCost, known) - 1e-9) continue;
      dist.set(targetKey, total);
      states.set(targetKey, { id: entry.stateId, visited });
      came.set(targetKey, { prevKey: curKey, leg, portal: entry.portal, mapId });
    }
  }

  if (!goalEdge) return { error: "unreachable" };

  const transitions = [];
  for (let at = goalEdge.prevKey; at !== startKey; ) {
    const edge = came.get(at);
    if (!edge) return { error: "unreachable" };
    transitions.push(edge);
    at = edge.prevKey;
  }
  transitions.reverse();

  const stats = {
    distance: 0,
    portalHops: 0,
    teleportHops: 0,
    ferryHops: 0,
    padHops: 0,
    teleportCities: [],
    ferryStops: [],
    padStops: [],
  };
  const byMap = {};
  const mapChain = [];
  const portalsUsed = [];
  const legs = [];
  let dots = 0;

  const addLeg = (map, leg) => {
    const entry = {
      map,
      nodes: leg.nodes || [],
      distance: leg.distance || 0,
      teleportHops: leg.teleportHops || 0,
      ferryHops: leg.ferryHops || 0,
      teleportCities: leg.teleportCities || [],
      ferryStops: leg.ferryStops || [],
      snapStart: leg.snapStart ?? 0,
      snapGoal: leg.snapGoal ?? 0,
    };
    legs.push(entry);
    if (mapChain[mapChain.length - 1] !== map) mapChain.push(map);
    if (!byMap[map]) byMap[map] = { nodes: [], distance: 0 };
    byMap[map].nodes.push(...entry.nodes);
    byMap[map].distance += entry.distance;
    stats.distance += entry.distance;
    dots += entry.nodes.length;
    const ctx = contextFor(map);
    if (ctx.kind === "cave" && entry.teleportHops) {
      stats.padHops += entry.teleportHops;
      stats.padStops.push(...entry.teleportCities);
    } else {
      stats.teleportHops += entry.teleportHops;
      stats.teleportCities.push(...entry.teleportCities);
      stats.ferryHops += entry.ferryHops;
      stats.ferryStops.push(...entry.ferryStops);
    }
  };

  for (const edge of transitions) {
    addLeg(edge.mapId, edge.leg);
    portalsUsed.push(edge.portal);
  }
  addLeg(goalEdge.mapId, goalEdge.leg);
  stats.portalHops = portalsUsed.length;

  return {
    crossMap: true,
    byMap,
    legs,
    mapChain,
    portals: portalsUsed,
    distance: stats.distance,
    portalHops: stats.portalHops,
    teleportHops: stats.teleportHops,
    ferryHops: stats.ferryHops,
    padHops: stats.padHops,
    teleportCities: stats.teleportCities,
    ferryStops: stats.ferryStops,
    padStops: stats.padStops,
    dots,
    snapStart: legs[0]?.snapStart ?? 0,
    snapGoal: legs[legs.length - 1]?.snapGoal ?? 0,
  };
}
