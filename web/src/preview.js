// Simple .osnav preview + pathfinder page. No baking happens here: graphs come
// from the Go-generated OSNAV01 binary.
import { parseMeshOsnav } from "./meshnav.js";
import {
  TELEPORT_CITIES,
  TELEPORT_LINKS,
  FERRY_STOPS,
  FERRY_LINKS,
  CAVE_TELEPORT_NETWORKS,
} from "./teleports.js";
import { CROSS_MAP_PORTALS } from "./portals.js";
import { planCrossMapRoute } from "./crossmap.js";

const OSN_AV_URL = "data/navigation_mesh.osnav";
const $ = (id) => document.getElementById(id);
const canvas = $("map");
const ctx = canvas.getContext("2d");
const el = {
  badge: $("fileBadge"),
  mapSelect: $("mapSelect"),
  mapNote: $("mapNote"),
  formatInfo: $("formatInfo"),
  routeInfo: $("routeInfo"),
  routeStats: $("routeStats"),
  toolInspect: $("toolInspect"),
  toolA: $("toolA"),
  toolB: $("toolB"),
  toolAddDot: $("toolAddDot"),
  toolBlockDot: $("toolBlockDot"),
  toolLink: $("toolLink"),
  toolCut: $("toolCut"),
  toolClearArea: $("toolClearArea"),
  toolObstacle: $("toolObstacle"),
  toolOpenArea: $("toolOpenArea"),
  undoBtn: $("undoBtn"),
  redoBtn: $("redoBtn"),
  playBtn: $("playBtn"),
  clearBtn: $("clearBtn"),
  resetFixesBtn: $("resetFixesBtn"),
  fitBtn: $("fitBtn"),
  fixInfo: $("fixInfo"),
  fixStats: $("fixStats"),
  fixList: $("fixList"),
  hint: $("hint"),
  hintText: $("hintText"),
  cursorReadout: $("cursorReadout"),
  stage: $("stage"),
  tooltip: $("tooltip"),
  toast: $("toast"),
  showDots: $("showDots"),
  showEdges: $("showEdges"),
  showCollisions: $("showCollisions"),
  collisionChip: $("collisionChip"),
  showEdits: $("showEdits"),
  showDraft: $("showDraft"),
  showTeleports: $("showTeleports"),
  showFerries: $("showFerries"),
  areaRadius: $("areaRadius"),
  floorPicker: $("floorPicker"),
  floorButtons: $("floorButtons"),
  exportFixesBtn: $("exportFixesBtn"),
  exportFixesBtn2: $("exportFixesBtn2"),
  importFixesBtn: $("importFixesBtn"),
  fixFile: $("fixFile"),
  downloadOsnavBtn: $("downloadOsnavBtn"),
  exportNote: $("exportNote"),
  exportMeta: $("exportMeta"),
  worldChip: $("worldChip"),
  caveBadge: $("caveBadge"),
  routeBadge: $("routeBadge"),
  startBtn: $("startBtn"),
  goalBtn: $("goalBtn"),
  startCoord: $("startCoord"),
  goalCoord: $("goalCoord"),
  swapBtn: $("swapBtn"),
  fixCount: $("fixCount"),
  zoomInBtn: $("zoomInBtn"),
  zoomOutBtn: $("zoomOutBtn"),
  zoomReadout: $("zoomReadout"),
  topFitBtn: $("topFitBtn"),
  areaWrap: $("areaWrap"),
  areaRadiusOut: $("areaRadiusOut"),
  worldBtns: [],
};

const state = {
  osnav: null,
  maps: [],
  map: null,
  manifest: null,
  manifestUrl: null,
  origin: { x: 0, y: 0 },
  overview: null,
  tiles: new Map(),
  collisionSectors: new Map(),
  sectorSet: null,
  view: { cx: 0, cy: 0, zoom: 1 },
  size: { width: 0, height: 0, dpr: 1 },
  tool: "inspect",
  a: null,
  b: null,
  route: null,
  routeError: null,
  routeToken: 0,
  routeTiming: null,
  pointer: null,
  dragging: null,
  worldWindow: null,
  worldWindowKey: "",
  worldWindowData: null,
  worldWindowToken: 0,
  loadedWorldChunks: new Map(),
  cave: null,
  caveSpatial: null,
  drawQueued: false,
  hoverQueued: false,
  toastTimer: 0,
  ops: [],
  opsByMap: new Map(),
  redoOps: [],
  pendingNode: null,
  fixStats: null,
  fixToken: 0,
  manualEdgeSegments: [],
  areaRadius: 16,
  polyDraft: [],
  hover: null,
  show: { dots: true, edges: true, collisions: true, edits: true, draft: true, teleports: true, ferries: true },
  play: null,
  playRaf: 0,
  playPos: null,
  floorLayers: null,
  floorIndex: 0,
  floorToken: 0,
  lastCaveId: null,
  mapSpec: null,
  portalLayerCache: new Map(),
};
window.__preview = state;

function toast(text, ms = 2600) {
  el.toast.textContent = text;
  el.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, ms);
}

function fmt(n) {
  return Number(n).toLocaleString("en-US");
}

const TRAVEL_STOPS = [...TELEPORT_CITIES, ...FERRY_STOPS];
const TRAVEL_STOP_BY_ID = new Map(TRAVEL_STOPS.map((c) => [c.id, c]));
const CAVE_TRAVEL_NETWORKS = new Map(
  Object.entries(CAVE_TELEPORT_NETWORKS).map(([id, net]) => [
    id,
    { ...net, byId: new Map(net.stops.map((stop) => [String(stop.id), stop])) },
  ])
);

function activeTravelNetwork() {
  const cities = [];
  const links = [];
  if (state.show.teleports) {
    cities.push(...TELEPORT_CITIES);
    links.push(...TELEPORT_LINKS);
  }
  if (state.show.ferries) {
    cities.push(...FERRY_STOPS);
    links.push(...FERRY_LINKS);
  }
  return cities.length ? { cities, links } : null;
}

function caveTravelNetwork(caveId = state.map?.kind === "cave" ? state.map.caveId : null) {
  return caveId ? CAVE_TRAVEL_NETWORKS.get(caveId) || null : null;
}

function activeCaveTeleportNetwork(caveId = state.map?.kind === "cave" ? state.map.caveId : null) {
  if (!state.show.teleports) return null;
  return caveTravelNetwork(caveId);
}

function mapSpecById(mapId) {
  return state.maps.find((m) => m.id === mapId) || null;
}

function mapDisplayName(mapId) {
  if (!mapId || mapId === "world") return "World";
  const spec = mapSpecById(mapId);
  if (spec?.label) return spec.label;
  return mapId.replace(/^cave:/, "");
}

function mapCaveId(mapId) {
  if (!mapId || mapId === "world") return null;
  const spec = mapSpecById(mapId);
  if (spec?.caveId) return spec.caveId;
  return mapId.startsWith("cave:") ? mapId.slice(5) : mapId;
}

function markerMapId(marker) {
  return marker?.mapId || "world";
}

function markerNativePoint(marker, mapId = markerMapId(marker)) {
  if (!marker) return null;
  if (!mapId || mapId === "world" || marker.rawX == null) {
    return { x: Number(marker.frameX) || 0, y: Number(marker.frameY) || 0, z: 0 };
  }
  return { x: Number(marker.rawX) || 0, y: Number(marker.rawY) || 0, z: Number(marker.rawZ) || 0 };
}

function portalLayerForCave(caveId, portal) {
  if (!state.osnav || !state.cave || state.map?.caveId !== caveId) return 0;
  const cacheKey = `${caveId}:${portal.id}`;
  if (state.portalLayerCache.has(cacheKey)) return state.portalLayerCache.get(cacheKey);
  const hit = state.osnav._caveNearest(state.cave, portal.from, 8);
  const layer = hit ? hit.layer : 0;
  if (hit) state.portalLayerCache.set(cacheKey, layer);
  return layer;
}

function activeCrossMapPortals(mapId = state.map?.id) {
  if (!mapId) return [];
  const layered = state.map?.kind === "cave" && isLayeredCave();
  const out = [];
  for (const portal of CROSS_MAP_PORTALS) {
    if (portal.from.map !== mapId) continue;
    if (layered) {
      const layer = portalLayerForCave(state.map.caveId, portal);
      if (layer !== state.floorIndex) continue;
    }
    out.push(portal);
  }
  return out;
}

function markerCoord(marker) {
  if (!marker) return "—";
  const cross = Boolean(state.a && state.b && state.a.mapId && state.b.mapId && state.a.mapId !== state.b.mapId);
  const showMap = Boolean(marker.mapId && (cross || marker.mapId !== state.map?.id));
  const prefix = showMap ? `${mapDisplayName(marker.mapId)} · ` : "";
  if (marker.rawX != null) {
    const floor = marker.layerLabel ? ` · ${marker.layerLabel}` : "";
    return `${prefix}${marker.rawX.toFixed(1)}, ${marker.rawY.toFixed(1)}${floor}`;
  }
  const x = marker.frameX ?? marker.rawX ?? 0;
  const y = marker.frameY ?? marker.rawY ?? 0;
  return `${prefix}${x.toFixed(1)}, ${y.toFixed(1)}`;
}

function caveStopLinks(caveId, stopId) {
  const net = caveTravelNetwork(caveId);
  if (!net) return [];
  const key = String(stopId);
  const out = [];
  for (const [a, b] of net.links) {
    if (String(a) !== key) continue;
    const target = net.byId.get(String(b));
    if (target) out.push(target);
  }
  return out;
}

function travelStopLinks(stopId) {
  const stop = TRAVEL_STOP_BY_ID.get(stopId);
  if (!stop) return [];
  const pairs = stop.kind === "ferry" ? FERRY_LINKS : TELEPORT_LINKS;
  const out = [];
  for (const [a, b] of pairs) {
    if (a === stopId) out.push(TRAVEL_STOP_BY_ID.get(b));
    else if (b === stopId) out.push(TRAVEL_STOP_BY_ID.get(a));
  }
  return out.filter(Boolean);
}

function syncActiveOps() {
  if (state.map) state.opsByMap.set(state.map.id, state.ops);
}

function setActiveOps(ops) {
  state.ops = ops;
  syncActiveOps();
}

function setBadge(node, text, kind = null) {
  if (!node) return;
  node.textContent = text;
  node.className = "badge" + (kind ? ` ${kind}` : "");
}

function setRouteBadge(text, kind = null) {
  setBadge(el.routeBadge, text, kind);
}

function setRouteNote(html, mood = null) {
  if (!el.routeInfo) return;
  el.routeInfo.innerHTML = html;
  el.routeInfo.classList.toggle("good", mood === "good");
  el.routeInfo.classList.toggle("bad", mood === "bad");
}



function updateEndpoints() {
  if (el.startCoord) el.startCoord.textContent = markerCoord(state.a);
  if (el.goalCoord) el.goalCoord.textContent = markerCoord(state.b);
  if (el.startBtn) el.startBtn.classList.toggle("picking", state.tool === "A");
  if (el.goalBtn) el.goalBtn.classList.toggle("picking", state.tool === "B");
}

function updateWorldChrome() {
  const isCave = state.map?.kind === "cave";
  if (el.collisionChip) el.collisionChip.hidden = isCave;
  if (el.caveBadge) {
    if (!state.map) el.caveBadge.textContent = "—";
    else if (isCave) {
      const entry = state.osnav?.caveEntry(state.map.caveId);
      const floor = isLayeredCave() ? `${floorLabel(state.floorIndex)} · ` : "";
      el.caveBadge.textContent = `${floor}region ${entry?.region ?? state.manifest?.regionId ?? ""}`;
    } else {
      el.caveBadge.textContent = "whole world";
    }
  }
  if (el.worldChip) {
    if (!state.manifest) {
      el.worldChip.textContent = "Loading .osnav…";
    } else if (isCave) {
      const t = state.manifest;
      const entry = state.osnav?.caveEntry(state.map.caveId);
      const floor = isLayeredCave() ? ` · ${floorLabel(state.floorIndex)}` : "";
      el.worldChip.textContent = `${t.dungeonName || state.map.label}${floor} · dungeon region ${entry?.region ?? t.regionId ?? ""} · ${fmt(Math.round(t.width ?? mapWidth()))} × ${fmt(Math.round(t.height ?? mapHeight()))} m`;
    } else {
      const base = state.osnav?.meta?.base;
      const count = base?.totalCells || 0;
      const unit = "cells";
      el.worldChip.textContent = `${state.manifest.name || "Silkroad"} · whole map · ${fmt(count)} ${unit} · ${fmt(Math.round(mapWidth()))} × ${fmt(Math.round(mapHeight()))} m`;
    }
  }
  if (el.worldBtns) {
    for (const btn of el.worldBtns) {
      const on = btn.dataset.world === (isCave ? "caves" : "world");
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    }
  }
}

function makeProjector() {
  const { cx, cy, zoom } = state.view;
  const { width, height } = state.size;
  return {
    zoom,
    sx: (x) => (x - cx) * zoom + width / 2,
    sy: (y) => (cy - y) * zoom + height / 2,
    wx: (sx) => (sx - width / 2) / zoom + cx,
    wy: (sy) => cy - (sy - height / 2) / zoom,
  };
}

function mapWidth() {
  return state.manifest.sectorCols * state.manifest.sectorSize;
}
function mapHeight() {
  return state.manifest.sectorRows * state.manifest.sectorSize;
}

function scheduleDraw() {
  if (state.drawQueued) return;
  state.drawQueued = true;
  requestAnimationFrame(() => {
    state.drawQueued = false;
    render();
  });
}

function resize() {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  state.size = { width: rect.width, height: rect.height, dpr };
  const cw = Math.max(1, Math.round(rect.width * dpr));
  const ch = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;
  scheduleDraw();
}

function clampView() {
  if (!state.manifest) return;
  const W = mapWidth();
  const H = mapHeight();
  state.view.cx = Math.max(0, Math.min(W, state.view.cx));
  state.view.cy = Math.max(0, Math.min(H, state.view.cy));
  const minZoom = Math.min(0.03, Math.min(state.size.width / W, state.size.height / H) * 0.8);
  state.view.zoom = Math.max(minZoom, Math.min(30, state.view.zoom));
}

function fitView() {
  if (!state.manifest) return;
  const W = mapWidth();
  const H = mapHeight();
  const w = Math.max(10, state.size.width);
  const h = Math.max(10, state.size.height);
  state.view.zoom = Math.min(6, Math.min((w * 0.9) / W, (h * 0.9) / H));
  state.view.cx = W / 2;
  state.view.cy = H / 2;
  clampView();
  if (state.pointer) refreshHover();
  scheduleDraw();
}

function tileUrl(fx, fy) {
  const m = state.manifest;
  const sx = m.sectorX0 + fx;
  const sy = m.sectorY0 + fy;
  const base = new URL((m.tilesDir || "tiles") + "/", new URL(state.manifestUrl, location.href));
  return new URL(`${sx}x${sy}.${m.tileExt || "jpg"}`, base).href;
}

function loadTile(fx, fy) {
  const key = `${fx}_${fy}`;
  let entry = state.tiles.get(key);
  if (entry) return entry;
  entry = { img: null, failed: false };
  state.tiles.set(key, entry);
  const img = new Image();
  img.decoding = "async";
  img.onload = () => {
    entry.img = img;
    scheduleDraw();
  };
  img.onerror = () => {
    entry.failed = true;
  };
  img.src = tileUrl(fx, fy);
  return entry;
}

function drawBackdrop(p) {
  const m = state.manifest;
  const W = mapWidth();
  const H = mapHeight();
  const zoom = state.view.zoom;
  ctx.fillStyle = "#0b1014";
  ctx.fillRect(0, 0, state.size.width, state.size.height);
  if (state.overview && state.overview.complete && state.overview.naturalWidth) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "low";
    const dx = p.sx(0);
    const dy = p.sy(H);
    ctx.drawImage(state.overview, dx, dy, W * zoom, H * zoom);
  }
  const lod = m.background?.lodZoom ?? 0.45;
  if (zoom >= lod) {
    const S = m.sectorSize;
    const vx0 = state.view.cx - state.size.width / (2 * zoom);
    const vx1 = state.view.cx + state.size.width / (2 * zoom);
    const vy0 = state.view.cy - state.size.height / (2 * zoom);
    const vy1 = state.view.cy + state.size.height / (2 * zoom);
    const fx0 = Math.max(0, Math.floor(vx0 / S));
    const fx1 = Math.min(m.sectorCols - 1, Math.floor(vx1 / S));
    const fy0 = Math.max(0, Math.floor(vy0 / S));
    const fy1 = Math.min(m.sectorRows - 1, Math.floor(vy1 / S));
    const tiles = [];
    for (let fy = fy0; fy <= fy1; fy++) {
      for (let fx = fx0; fx <= fx1; fx++) {
        const t = loadTile(fx, fy);
        tiles.push({ fx, fy, t });
      }
    }
    // Tiles are optional local data; draw loaded ones over the overview.
    for (const { fx, fy, t } of tiles) {
      if (!t.img) continue;
      ctx.drawImage(t.img, p.sx(fx * S), p.sy((fy + 1) * S), S * zoom, S * zoom);
    }
  }
  const dim = m.background?.dim ?? 0.14;
  if (dim > 0) {
    ctx.fillStyle = `rgba(8, 12, 16, ${dim})`;
    ctx.fillRect(p.sx(0), p.sy(H), W * zoom, H * zoom);
  }
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(p.sx(0), p.sy(H), W * zoom, H * zoom);
}

function decodeCollisionShapes(list, ox, oy) {
  if (!Array.isArray(list)) return [];
  const shapes = [];
  for (const shape of list) {
    const loops = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const flat of shape?.loops || []) {
      if (!Array.isArray(flat) || flat.length < 6) continue;
      const arr = new Float32Array(flat.length);
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const x = ox + Number(flat[i]) * 0.1;
        const y = oy + Number(flat[i + 1]) * 0.1;
        arr[i] = x;
        arr[i + 1] = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      loops.push(arr);
    }
    if (loops.length) shapes.push({ loops, minX, minY, maxX, maxY });
  }
  return shapes;
}

function loadCollisionSector(sx, sy, fx, fy) {
  const key = `${sx}_${sy}`;
  let entry = state.collisionSectors.get(key);
  if (entry) return entry;
  entry = { status: "loading", objectShapes: [], terrainShapes: [] };
  state.collisionSectors.set(key, entry);
  const base = new URL((state.manifest?.sectorsDir || "sectors") + "/", new URL(state.manifestUrl, location.href));
  fetch(new URL(`${sx}_${sy}.json`, base).href)
    .then((res) => {
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    })
    .then((json) => {
      if (state.collisionSectors.get(key) !== entry || state.map?.kind !== "world") return;
      const S = state.manifest.sectorSize;
      const ox = fx * S;
      const oy = fy * S;
      entry.objectShapes = decodeCollisionShapes(json.collisionShapes, ox, oy);
      entry.terrainShapes = decodeCollisionShapes(json.terrainCollisionShapes, ox, oy);
      entry.status = "ok";
      scheduleDraw();
    })
    .catch((err) => {
      if (state.collisionSectors.get(key) === entry) entry.status = "failed";
      console.warn("collision sector load failed", key, err);
    });
  return entry;
}

function drawCollisions(p) {
  if (!state.show.collisions || state.map?.kind !== "world" || !state.manifest) return;
  const zoom = state.view.zoom;
  if (zoom < 0.08) return;
  const m = state.manifest;
  const S = m.sectorSize;
  const W = mapWidth();
  const H = mapHeight();
  const cols = m.sectorCols;
  const rows = m.sectorRows;
  let ax = state.view.cx;
  let ay = state.view.cy;
  if (state.pointer && state.pointer.inside) {
    ax = p.wx(state.pointer.x);
    ay = p.wy(state.pointer.y);
  }
  const sx = Math.floor(Math.max(0, Math.min(W - 1, ax)) / S);
  const sy = Math.floor(Math.max(0, Math.min(H - 1, ay)) / S);
  const n = Math.min(3, cols, rows);
  const half = Math.floor(n / 2);
  const fx0 = Math.max(0, Math.min(cols - n, sx - half));
  const fy0 = Math.max(0, Math.min(rows - n, sy - half));
  const loaded = [];
  for (let fy = fy0; fy < fy0 + n; fy++) {
    for (let fx = fx0; fx < fx0 + n; fx++) {
      const msx = m.sectorX0 + fx;
      const msy = m.sectorY0 + fy;
      const key = `${msx}_${msy}`;
      if (state.sectorSet && !state.sectorSet.has(key)) continue;
      const entry = loadCollisionSector(msx, msy, fx, fy);
      if (entry.status === "ok") loaded.push(entry);
    }
  }
  if (!loaded.length) return;
  const halfW = state.size.width / (2 * zoom);
  const halfH = state.size.height / (2 * zoom);
  const vx0 = state.view.cx - halfW - 4;
  const vx1 = state.view.cx + halfW + 4;
  const vy0 = state.view.cy - halfH - 4;
  const vy1 = state.view.cy + halfH + 4;
  const drawShapes = (shapes, fill, stroke) => {
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    for (const shape of shapes) {
      if (shape.maxX < vx0 || shape.minX > vx1 || shape.maxY < vy0 || shape.minY > vy1) continue;
      ctx.beginPath();
      for (const loop of shape.loops) {
        for (let i = 0; i + 1 < loop.length; i += 2) {
          const px = p.sx(loop[i]);
          const py = p.sy(loop[i + 1]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
      ctx.fill("evenodd");
      ctx.stroke();
    }
  };
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineWidth = zoom >= 4 ? 1.6 : 1.1;
  const openOps = (state.ops || []).filter((op) => op.op === "openArea");
  for (const op of openOps) {
    ctx.beginPath();
    ctx.rect(-1e6, -1e6, 2e6, 2e6);
    if (Array.isArray(op.points) && op.points.length >= 3) {
      op.points.forEach((pt, i) => {
        const x = p.sx(pt[0]);
        const y = p.sy(pt[1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
    } else if (Number(op.radius) > 0) {
      const x = p.sx(op.x);
      const y = p.sy(op.y);
      const r = Math.max(1, Number(op.radius) * zoom);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    } else {
      continue;
    }
    ctx.clip("evenodd");
  }
  for (const entry of loaded) {
    if (entry.terrainShapes.length) {
      drawShapes(entry.terrainShapes, "rgba(116, 150, 208, 0.32)", "rgba(176, 202, 240, 0.9)");
    }
  }
  for (const entry of loaded) {
    if (entry.objectShapes.length) {
      drawShapes(entry.objectShapes, "rgba(255, 104, 80, 0.32)", "rgba(255, 178, 158, 0.92)");
    }
  }
  ctx.restore();
}

function drawOpObstacles(p) {
  if (!state.show.edits) return;
  const layeredCave = state.map?.kind === "cave" && isLayeredCave();
  for (const op of state.ops) {
    if (layeredCave && Number.isInteger(op.layer) && op.layer !== state.floorIndex) continue;
    if (op.op === "cutPortal" && Array.isArray(op.points) && op.points.length >= 2) {
      const a = op.points[0];
      const b = op.points[1];
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p.sx(a[0]), p.sy(a[1]));
      ctx.lineTo(p.sx(b[0]), p.sy(b[1]));
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = "rgba(255, 143, 143, 0.9)";
      ctx.stroke();
      ctx.restore();
      continue;
    }
    if (op.op === "blockArea") {
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.sx(op.x), p.sy(op.y), Math.max(2, op.radius * state.view.zoom), 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 118, 86, 0.08)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 143, 143, 0.72)";
      ctx.lineWidth = 1.3;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.restore();
      continue;
    }
    if (op.op === "openArea") {
      ctx.save();
      ctx.beginPath();
      if (Array.isArray(op.points) && op.points.length >= 3) {
        op.points.forEach((pt, i) => {
          const x = p.sx(pt[0]);
          const y = p.sy(pt[1]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.closePath();
      } else {
        ctx.arc(p.sx(op.x), p.sy(op.y), Math.max(2, op.radius * state.view.zoom), 0, Math.PI * 2);
      }
      ctx.fillStyle = "rgba(104, 255, 160, 0.16)";
      ctx.fill("evenodd");
      ctx.strokeStyle = "rgba(150, 255, 190, 0.92)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.restore();
      continue;
    }
    if (op.op !== "addObstacle") continue;
    ctx.save();
    ctx.beginPath();
    if (Array.isArray(op.points)) {
      op.points.forEach((pt, i) => {
        const x = p.sx(pt[0]);
        const y = p.sy(pt[1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
    } else {
      ctx.arc(p.sx(op.x), p.sy(op.y), Math.max(2, op.radius * state.view.zoom), 0, Math.PI * 2);
    }
    ctx.fillStyle = "rgba(255, 118, 86, 0.18)";
    ctx.fill("evenodd");
    ctx.strokeStyle = "rgba(255, 160, 130, 0.9)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }
}

function drawPolygonDraft(p) {
  if (!state.show.draft || state.polyDraft.length === 0) return;
  const isOpen = state.tool === "openArea";
  ctx.save();
  ctx.beginPath();
  state.polyDraft.forEach(([x, y], i) => {
    const px = p.sx(x);
    const py = p.sy(y);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  if (state.polyDraft.length >= 3) ctx.closePath();
  ctx.fillStyle = isOpen ? "rgba(104, 255, 160, 0.14)" : "rgba(255, 118, 86, 0.14)";
  ctx.fill();
  ctx.strokeStyle = isOpen ? "rgba(160, 255, 200, 0.95)" : "rgba(255, 170, 140, 0.95)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  for (let i = 0; i < state.polyDraft.length; i++) {
    const [x, y] = state.polyDraft[i];
    ctx.beginPath();
    ctx.arc(p.sx(x), p.sy(y), i === 0 && state.polyDraft.length >= 3 ? 5 : 3, 0, Math.PI * 2);
    ctx.fillStyle = i === 0 ? (isOpen ? "#b7ffd8" : "#ffb454") : isOpen ? "#7cf0b0" : "#ff8a70";
    ctx.fill();
  }
  if (state.pointer && state.pointer.inside) {
    const last = state.polyDraft[state.polyDraft.length - 1];
    ctx.beginPath();
    ctx.moveTo(p.sx(last[0]), p.sy(last[1]));
    ctx.lineTo(state.pointer.x, state.pointer.y);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = "rgba(255, 170, 140, 0.65)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

// Circular focus render window around the cursor (or view center when the
// pointer is off-canvas): screen radius ~21% of the smaller viewport side,
// capped to ~1 sector radius (~180 m) so it always fits the loaded 3x3 window.
function worldFocusCircle() {
  const w = state.size.width;
  const h = state.size.height;
  const overCanvas = state.pointer && state.pointer.inside;
  const p = makeProjector();
  const cx = p.wx(overCanvas ? state.pointer.x : w / 2);
  const cy = p.wy(overCanvas ? state.pointer.y : h / 2);
  const focusPx = Math.max(130, Math.min(w, h) * 0.21);
  const radius = Math.min(focusPx / state.view.zoom, 180);
  return { cx, cy, radius, radiusPx: radius * state.view.zoom };
}

function drawWorldGraph(p) {
  const os = state.osnav;
  if (!os || !state.manifest) return;
  return drawWorldMesh(p);
  const m = state.manifest;
  const S = m.sectorSize;
  const W = mapWidth();
  const H = mapHeight();
  const zoom = state.view.zoom;
  const halfW = state.size.width / (2 * zoom);
  const halfH = state.size.height / (2 * zoom);
  const vx0 = state.view.cx - halfW;
  const vx1 = state.view.cx + halfW;
  const vy0 = state.view.cy - halfH;
  const vy1 = state.view.cy + halfH;

  // Cursor-centered 3x3-sector graph window with hysteresis; reads chunks
  // directly from the .osnav (no live bake).
  const N = 3;
  const cols = m.sectorCols;
  const rows = m.sectorRows;
  const n = Math.min(N, cols, rows);
  const half = Math.floor(n / 2);
  let ax = state.view.cx;
  let ay = state.view.cy;
  if (state.pointer && state.pointer.inside) {
    ax = p.wx(state.pointer.x);
    ay = p.wy(state.pointer.y);
  }
  const sx = Math.floor(Math.max(0, Math.min(W - 1, ax)) / S);
  const sy = Math.floor(Math.max(0, Math.min(H - 1, ay)) / S);
  let win = state.worldWindow;
  const margin = Math.floor(n / 4);
  if (
    !win ||
    state.map !== win.map ||
    sx < win.fx0 + margin || sx > win.fx0 + n - 1 - margin ||
    sy < win.fy0 + margin || sy > win.fy0 + n - 1 - margin
  ) {
    const fx0 = Math.max(0, Math.min(cols - n, sx - half));
    const fy0 = Math.max(0, Math.min(rows - n, sy - half));
    win = {
      map: state.map,
      fx0, fy0,
      minX: fx0 * S, maxX: Math.min(W, (fx0 + n) * S),
      minY: fy0 * S, maxY: Math.min(H, (fy0 + n) * S),
      key: `${state.map.id}:${fx0}:${fy0}`,
    };
    state.worldWindow = win;
  }
  if (state.worldWindowKey !== win.key || !state.worldWindowData) {
    state.worldWindowKey = win.key;
    state.worldWindowData = null;
    const token = ++state.worldWindowToken;
    os.worldWindow(win.minX, win.minY, win.maxX, win.maxY)
      .then((chunks) => {
        if (token !== state.worldWindowToken) return;
        const loaded = new Map();
        for (const ch of chunks) loaded.set(`${ch.entry.fx / os.chunkSectors},${ch.entry.fy / os.chunkSectors}`, ch);
        state.loadedWorldChunks = loaded;
        state.worldWindowData = { key: win.key, chunks };
        refreshHover();
        scheduleDraw();
      })
      .catch((err) => console.warn("world window load failed", err));
  }
  const chunks = state.worldWindowData ? state.worldWindowData.chunks : [];
  const loaded = state.loadedWorldChunks;
  const focus = worldFocusCircle();
  const fcx = focus.cx;
  const fcy = focus.cy;
  const fr = focus.radius;
  const fr2 = fr * fr;
  const inFocus = (x, y) => {
    const dx = x - fcx;
    const dy = y - fcy;
    return dx * dx + dy * dy <= fr2;
  };
  const edgeReach = os.spacing * 1.25;
  // Edges first, clipped to a circular focus region around the cursor.
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.sx(fcx), p.sy(fcy), Math.max(1, focus.radiusPx), 0, Math.PI * 2);
  ctx.clip();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(105, 190, 185, 0.38)";
  const nodeR = Math.max(0.55, Math.min(2.4, os.spacing * zoom * 0.18));
  const ghostEdges = [];
  if (state.show.edges) {
  ctx.beginPath();
  for (const chunk of chunks) {
    const entry = chunk.entry;
    for (let i = 0; i < chunk.qs.length; i++) {
      const id = entry.firstNode + i;
      if (os.blocked.has(id)) continue;
      const q = chunk.qs[i];
      const r = chunk.rs[i];
      const x = os.spacing * (q + r / 2);
      const y = os.rowH * r;
      if (x < vx0 - 20 || x > vx1 + 20 || y < vy0 - 20 || y > vy1 + 20) continue;
      if (x < fcx - fr - edgeReach || x > fcx + fr + edgeReach || y < fcy - fr - edgeReach || y > fcy + fr + edgeReach) continue;
      const rawMask = chunk.masks[i];
      if (!rawMask) continue;
      const mask = rawMask & ~(os.removedBits.get(id) || 0);
      for (let bit = 0; bit < 6; bit++) {
        if ((rawMask & (1 << bit)) === 0) continue;
        const [dq, dr] = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]][bit];
        const nq = q + dq;
        const nr = r + dr;
        const nx = os.spacing * (nq + nr / 2);
        const ny = os.rowH * nr;
        if (!inFocus(x, y) && !inFocus(nx, ny)) continue;
        const cellx = Math.floor(nx / os.chunkSpan);
        const celly = Math.floor(ny / os.chunkSpan);
        const nchunk = loaded.get(`${cellx},${celly}`);
        if (!nchunk) continue;
        const nidx = nchunk.byAxial.get((nq + 32768) * 65536 + (nr + 32768));
        if (nidx === undefined) continue;
        const nid = nchunk.entry.firstNode + nidx;
        if (nid <= id || os.blocked.has(nid)) continue;
        if ((mask & (1 << bit)) === 0) {
          if (state.show.edits) ghostEdges.push([x, y, nx, ny]);
          continue;
        }
        ctx.moveTo(p.sx(x), p.sy(y));
        ctx.lineTo(p.sx(nx), p.sy(ny));
      }
    }
  }
  ctx.stroke();
  }
  if (state.show.edits && ghostEdges.length) {
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "rgba(255, 143, 143, 0.7)";
    for (const [x1, y1, x2, y2] of ghostEdges) {
      ctx.moveTo(p.sx(x1), p.sy(y1));
      ctx.lineTo(p.sx(x2), p.sy(y2));
    }
    ctx.stroke();
    ctx.restore();
  }
  // Manual fix links (compiled by the Go fix API).
  if (state.show.edits && state.manualEdgeSegments.length) {
    ctx.beginPath();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "rgba(255, 211, 107, 0.85)";
    for (const seg of state.manualEdgeSegments) {
      ctx.moveTo(p.sx(seg.x1), p.sy(seg.y1));
      ctx.lineTo(p.sx(seg.x2), p.sy(seg.y2));
    }
    ctx.stroke();
  }
  // Nodes.
  if (state.show.dots) {
  ctx.beginPath();
  ctx.fillStyle = "rgba(166, 232, 208, 0.86)";
  for (const chunk of chunks) {
    const entry = chunk.entry;
    for (let i = 0; i < chunk.qs.length; i++) {
      const id = entry.firstNode + i;
      if (os.blocked.has(id)) continue;
      const q = chunk.qs[i];
      const r = chunk.rs[i];
      const x = os.spacing * (q + r / 2);
      const y = os.rowH * r;
      if (!inFocus(x, y)) continue;
      const px = p.sx(x);
      const py = p.sy(y);
      if (px < -4 || py < -4 || px > state.size.width + 4 || py > state.size.height + 4) continue;
      ctx.moveTo(px + nodeR, py);
      ctx.arc(px, py, nodeR, 0, Math.PI * 2);
    }
  }
  ctx.fill();
  }
  // Blocked dots (ghosts) when edits are visible.
  if (state.show.edits) {
    const ghostR = Math.max(1.4, nodeR + 1.5);
    const ghosts = [];
    for (const chunk of chunks) {
      const entry = chunk.entry;
      for (let i = 0; i < chunk.qs.length; i++) {
        const id = entry.firstNode + i;
        if (!os.blocked.has(id)) continue;
        const q = chunk.qs[i];
        const r = chunk.rs[i];
        const x = os.spacing * (q + r / 2);
        const y = os.rowH * r;
        if (!inFocus(x, y)) continue;
        const px = p.sx(x);
        const py = p.sy(y);
        if (px < -4 || py < -4 || px > state.size.width + 4 || py > state.size.height + 4) continue;
        ghosts.push([px, py]);
      }
    }
    if (ghosts.length) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 143, 143, 0.82)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (const [px, py] of ghosts) {
        ctx.moveTo(px + ghostR, py);
        ctx.arc(px, py, ghostR, 0, Math.PI * 2);
      }
      ctx.stroke();
      ctx.beginPath();
      const d = ghostR * 0.7;
      for (const [px, py] of ghosts) {
        ctx.moveTo(px - d, py + d);
        ctx.lineTo(px + d, py - d);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  // Manual fix dots + links that can be resolved from loaded chunks.
  if (state.show.edits) for (const mnode of os.manualNodes) {
    if (!inFocus(mnode.x, mnode.y)) continue;
    const px = p.sx(mnode.x);
    const py = p.sy(mnode.y);
    if (px < -4 || py < -4 || px > state.size.width + 4 || py > state.size.height + 4) continue;
    ctx.beginPath();
    ctx.fillStyle = "#ffd36b";
    ctx.arc(px, py, nodeR + 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
  if (state.show.edits && state.pendingNode) {
    const px = p.sx(state.pendingNode.x);
    const py = p.sy(state.pendingNode.y);
    ctx.beginPath();
    ctx.arc(px, py, 8, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 211, 107, 0.95)";
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }
  ctx.restore();
}

function meshCellsInBoxCSR(w, minX, minY, maxX, maxY) {
  const cs = w.cs;
  const bucketM = w.bucketCells * cs;
  const bx0 = Math.max(0, Math.min(w.bucketsX - 1, Math.floor(minX / bucketM)));
  const bx1 = Math.max(0, Math.min(w.bucketsX - 1, Math.floor(maxX / bucketM)));
  const by0 = Math.max(0, Math.min(w.bucketsY - 1, Math.floor(minY / bucketM)));
  const by1 = Math.max(0, Math.min(w.bucketsY - 1, Math.floor(maxY / bucketM)));
  const seen = new Set();
  const out = [];
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const b = by * w.bucketsX + bx;
      for (let k = w.spatialOffsets[b]; k < w.spatialOffsets[b + 1]; k++) {
        const i = w.spatialCells[k];
        if (seen.has(i)) continue;
        seen.add(i);
        out.push(i);
      }
    }
  }
  return out;
}

function meshCaveCellsInBox(cave, minX, minY, maxX, maxY) {
  const B = cave.bucketSize;
  const bx0 = Math.floor(minX / B);
  const bx1 = Math.floor(maxX / B);
  const by0 = Math.floor(minY / B);
  const by1 = Math.floor(maxY / B);
  const seen = new Set();
  const out = [];
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const arr = cave.buckets.get((bx + 32768) * 65536 + (by + 32768));
      if (!arr) continue;
      for (const i of arr) {
        if (seen.has(i)) continue;
        seen.add(i);
        out.push(i);
      }
    }
  }
  return out;
}

function drawWorldMesh(p) {
  const os = state.osnav;
  const w = os?.world;
  if (!w) return;
  const focus = worldFocusCircle();
  const cs = w.cs;
  const fx0 = focus.cx - focus.radius;
  const fx1 = focus.cx + focus.radius;
  const fy0 = focus.cy - focus.radius;
  const fy1 = focus.cy + focus.radius;
  const cells = meshCellsInBoxCSR(w, fx0, fy0, fx1, fy1);
  const rectOf = (i) => ({
    x0: w.x0[i] * cs, y0: w.y0[i] * cs, x1: w.x1[i] * cs, y1: w.y1[i] * cs,
  });
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.sx(focus.cx), p.sy(focus.cy), Math.max(1, focus.radiusPx), 0, Math.PI * 2);
  ctx.clip();
  const portalSegAt = (i) => {
    const out = [];
    for (let k = w.cellOffsets[i]; k < w.cellOffsets[i + 1]; k++) {
      const inc = w.cellInc[k];
      const pidx = inc >> 1;
      const nb = (inc & 1) ? w.pa[pidx] : w.pb[pidx];
      if (i > nb) continue;
      const lr = os._portalLRWorld(i, nb);
      out.push({ x1: lr.left.x, y1: lr.left.y, x2: lr.right.x, y2: lr.right.y });
    }
    return out;
  };
  // Draw cells + portals.
  if (state.show.dots) {
    ctx.beginPath();
    for (const i of cells) {
      const r = rectOf(i);
      if (r.x1 < fx0 || r.x0 > fx1 || r.y1 < fy0 || r.y0 > fy1) continue;
      ctx.rect(p.sx(r.x0), p.sy(r.y1), (r.x1 - r.x0) * state.view.zoom, (r.y1 - r.y0) * state.view.zoom);
    }
    ctx.fillStyle = "rgba(105, 190, 185, 0.06)";
    ctx.fill();
  }
  if (state.show.edges) {
    ctx.beginPath();
    for (const i of cells) {
      const r = rectOf(i);
      ctx.rect(p.sx(r.x0), p.sy(r.y1), (r.x1 - r.x0) * state.view.zoom, (r.y1 - r.y0) * state.view.zoom);
    }
    ctx.lineWidth = Math.max(0.7, Math.min(1.4, state.view.zoom * 0.45));
    ctx.strokeStyle = "rgba(105, 190, 185, 0.36)";
    ctx.stroke();
    ctx.beginPath();
    for (const i of cells) {
      for (const seg of portalSegAt(i)) {
        ctx.moveTo(p.sx(seg.x1), p.sy(seg.y1));
        ctx.lineTo(p.sx(seg.x2), p.sy(seg.y2));
      }
    }
    ctx.lineWidth = Math.max(0.8, Math.min(1.8, state.view.zoom * 0.55));
    ctx.strokeStyle = "rgba(255, 211, 107, 0.42)";
    ctx.stroke();
  }
  if (state.show.edits && os.manual) {
    if (os.manual.edges?.length) {
      ctx.beginPath();
      for (const e of os.manual.edges) {
        ctx.moveTo(p.sx(e.a.x), p.sy(e.a.y));
        ctx.lineTo(p.sx(e.b.x), p.sy(e.b.y));
      }
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = "rgba(255, 211, 107, 0.85)";
      ctx.stroke();
    }
    for (const n of os.manual.nodes || []) {
      const px = p.sx(n.x);
      const py = p.sy(n.y);
      if (px < -6 || py < -6 || px > state.size.width + 6 || py > state.size.height + 6) continue;
      ctx.beginPath();
      ctx.fillStyle = "#ffd36b";
      ctx.arc(px, py, Math.max(2, Math.min(4.2, state.view.zoom * 2 + 1.2)), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (state.show.edits && state.pendingNode) {
    const px = p.sx(state.pendingNode.x);
    const py = p.sy(state.pendingNode.y);
    ctx.beginPath();
    ctx.arc(px, py, 8, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 211, 107, 0.95)";
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }
  ctx.restore();
}

function drawCaveMesh(p) {
  const os = state.osnav;
  const cave = state.cave;
  if (!os || !cave) return;
  const origin = state.origin;
  const layered = isLayeredCave();
  const activeLayer = layered ? state.floorIndex : null;
  const focus = caveFocusCircle();
  const rawCx = focus.cx + origin.x;
  const rawCy = focus.cy + origin.y;
  const cells = meshCaveCellsInBox(
    cave,
    rawCx - focus.radius, rawCy - focus.radius,
    rawCx + focus.radius, rawCy + focus.radius
  );
  const rectOf = (i) => ({
    x0: cave.x0[i] - origin.x,
    y0: cave.y0[i] - origin.y,
    x1: cave.x1[i] - origin.x,
    y1: cave.y1[i] - origin.y,
  });
  const activeCells = layered ? cells.filter((i) => cave.layer[i] === activeLayer) : cells;
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.sx(focus.cx), p.sy(focus.cy), Math.max(1, focus.radiusPx), 0, Math.PI * 2);
  ctx.clip();
  if (state.show.dots) {
    ctx.beginPath();
    for (const i of activeCells) {
      const r = rectOf(i);
      ctx.rect(p.sx(r.x0), p.sy(r.y1), (r.x1 - r.x0) * state.view.zoom, (r.y1 - r.y0) * state.view.zoom);
    }
    ctx.fillStyle = "rgba(105, 190, 185, 0.06)";
    ctx.fill();
  }
  if (state.show.edges) {
    ctx.beginPath();
    for (const i of activeCells) {
      const r = rectOf(i);
      ctx.rect(p.sx(r.x0), p.sy(r.y1), (r.x1 - r.x0) * state.view.zoom, (r.y1 - r.y0) * state.view.zoom);
    }
    ctx.lineWidth = Math.max(0.7, Math.min(1.4, state.view.zoom * 0.45));
    ctx.strokeStyle = "rgba(105, 190, 185, 0.36)";
    ctx.stroke();
    ctx.beginPath();
    for (const i of activeCells) {
      for (let k = cave.cellOffsets[i]; k < cave.cellOffsets[i + 1]; k++) {
        const inc = cave.cellInc[k];
        const pidx = inc >> 1;
        const nb = (inc & 1) ? cave.pa[pidx] : cave.pb[pidx];
        if (nb <= i) continue;
        if (cave.layer[nb] !== cave.layer[i] || cave.isStairPortal[pidx]) continue;
        const lr = os._cavePortalLRLocal(cave, i, nb);
        ctx.moveTo(p.sx(lr.left.x - origin.x), p.sy(lr.left.y - origin.y));
        ctx.lineTo(p.sx(lr.right.x - origin.x), p.sy(lr.right.y - origin.y));
      }
    }
    ctx.lineWidth = Math.max(0.8, Math.min(1.8, state.view.zoom * 0.55));
    ctx.strokeStyle = "rgba(255, 211, 107, 0.42)";
    ctx.stroke();
  }
  if (state.show.edits && cave.manual) {
    if (cave.manual.edges?.length) {
      ctx.beginPath();
      for (const e of cave.manual.edges) {
        if (layered && e.a.layer !== activeLayer && e.b.layer !== activeLayer) continue;
        ctx.moveTo(p.sx(e.a.x - origin.x), p.sy(e.a.y - origin.y));
        ctx.lineTo(p.sx(e.b.x - origin.x), p.sy(e.b.y - origin.y));
      }
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = "rgba(255, 211, 107, 0.85)";
      ctx.stroke();
    }
    for (const n of cave.manual.nodes || []) {
      if (layered && n.layer !== activeLayer) continue;
      const px = p.sx(n.x - origin.x);
      const py = p.sy(n.y - origin.y);
      if (px < -6 || py < -6 || px > state.size.width + 6 || py > state.size.height + 6) continue;
      ctx.beginPath();
      ctx.fillStyle = "#ffd36b";
      ctx.arc(px, py, Math.max(2, Math.min(4.2, state.view.zoom * 2 + 1.2)), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (state.show.edits && state.pendingNode) {
    if (!layered || state.pendingNode.layer == null || state.pendingNode.layer === activeLayer) {
      const px = p.sx(state.pendingNode.x);
      const py = p.sy(state.pendingNode.y);
      ctx.beginPath();
      ctx.arc(px, py, 8, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255, 211, 107, 0.95)";
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }
  }
  ctx.restore();
}

const CAVE_GRAPH_CELL = 32;

function buildCaveSpatial(cave, origin, cellSize) {
  const { xs, ys, count } = cave;
  const buckets = new Map();
  const S = cellSize || CAVE_GRAPH_CELL;
  for (let i = 0; i < count; i++) {
    const fx = Math.floor((xs[i] - origin.x) / S);
    const fy = Math.floor((ys[i] - origin.y) / S);
    const key = `${fx},${fy}`;
    let b = buckets.get(key);
    if (!b) {
      b = [];
      buckets.set(key, b);
    }
    b.push(i);
  }
  return buckets;
}

function ensureCaveSpatial() {
  const cave = state.cave;
  const m = state.manifest;
  if (!cave || !m) return null;
  const origin = state.origin;
  const S = CAVE_GRAPH_CELL;
  const cur = state.caveSpatial;
  if (
    !cur ||
    cur.region !== cave.entry.region ||
    cur.origin.x !== origin.x ||
    cur.origin.y !== origin.y ||
    cur.S !== S
  ) {
    state.caveSpatial = {
      region: cave.entry.region,
      origin: { x: origin.x, y: origin.y },
      S,
      buckets: buildCaveSpatial(cave, origin, S),
    };
  }
  return state.caveSpatial;
}

// Circular cave render window around the cursor (or view centre when the
// pointer is off-canvas), sized to stay within a dense 3 m cave lattice.
function caveFocusCircle() {
  const w = state.size.width;
  const h = state.size.height;
  const overCanvas = state.pointer && state.pointer.inside;
  const p = makeProjector();
  const cx = p.wx(overCanvas ? state.pointer.x : w / 2);
  const cy = p.wy(overCanvas ? state.pointer.y : h / 2);
  const focusPx = Math.max(120, Math.min(w, h) * 0.24);
  const radius = Math.min(focusPx / state.view.zoom, 125);
  return { cx, cy, radius, radiusPx: radius * state.view.zoom };
}

function drawCaveGraph(p) {
  const os = state.osnav;
  const cave = state.cave;
  const m = state.manifest;
  if (!os || !cave || !m) return;
  return drawCaveMesh(p);
  const origin = state.origin;
  const zoom = state.view.zoom;
  const spatial = ensureCaveSpatial();
  const S = spatial.S;
  const focus = caveFocusCircle();
  const focusR2 = focus.radius * focus.radius;
  const inFocus = (x, y) => {
    const dx = x - focus.cx;
    const dy = y - focus.cy;
    return dx * dx + dy * dy <= focusR2;
  };
  const fx0 = Math.floor((focus.cx - focus.radius - S) / S);
  const fx1 = Math.floor((focus.cx + focus.radius + S) / S);
  const fy0 = Math.floor((focus.cy - focus.radius - S) / S);
  const fy1 = Math.floor((focus.cy + focus.radius + S) / S);
  const layered = isLayeredCave();
  const ov = os.caveOverlay(cave.entry);
  const activeBase = [];
  for (let fy = fy0; fy <= fy1; fy++) {
    for (let fx = fx0; fx <= fx1; fx++) {
      const b = spatial.buckets.get(`${fx},${fy}`);
      if (!b) continue;
      for (const i of b) {
        const x = cave.xs[i] - origin.x;
        const y = cave.ys[i] - origin.y;
        if (!inFocus(x, y)) continue;
        if (!layered || caveLayerOf(i) === state.floorIndex) activeBase.push(i);
      }
    }
  }
  const visible = activeBase.filter((i) => !ov.blocked.has(i));
  const { xs, ys, offsets, targets } = cave;
  const fxOf = (i) => xs[i] - origin.x;
  const fyOf = (i) => ys[i] - origin.y;
  const nr = Math.max(0.5, Math.min(2.4, 3 * zoom * 0.18));
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.sx(focus.cx), p.sy(focus.cy), Math.max(1, focus.radiusPx), 0, Math.PI * 2);
  ctx.clip();

  // Base edges + ghost (cut) edges among live nodes.
  const ghostEdges = [];
  if (state.show.edges) {
    ctx.beginPath();
    ctx.lineWidth = Math.max(0.7, Math.min(1.3, zoom * 0.5));
    ctx.strokeStyle = "rgba(105, 190, 185, 0.32)";
    for (const i of visible) {
      const x1 = fxOf(i);
      const y1 = fyOf(i);
      for (let k = offsets[i]; k < offsets[i + 1]; k++) {
        const j = targets[k];
        if (j <= i) continue;
        if (ov.blocked.has(j)) continue;
        if (layered && caveLayerOf(j) !== state.floorIndex) continue;
        const x2 = fxOf(j);
        const y2 = fyOf(j);
        if (!inFocus(x2, y2)) {
          if (ov.removed.has(cavePairKey(i, j)) && state.show.edits) ghostEdges.push([x1, y1, x2, y2]);
          continue;
        }
        if (ov.removed.has(cavePairKey(i, j))) {
          if (state.show.edits) ghostEdges.push([x1, y1, x2, y2]);
          continue;
        }
        ctx.moveTo(p.sx(x1), p.sy(y1));
        ctx.lineTo(p.sx(x2), p.sy(y2));
      }
    }
    ctx.stroke();
  }
  if (state.show.edits && ghostEdges.length) {
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "rgba(255, 143, 143, 0.7)";
    for (const [x1, y1, x2, y2] of ghostEdges) {
      ctx.moveTo(p.sx(x1), p.sy(y1));
      ctx.lineTo(p.sx(x2), p.sy(y2));
    }
    ctx.stroke();
    ctx.restore();
  }
  // Manual fix links (compiled by Go).
  if (state.show.edits && ov.manualEdges.length) {
    ctx.beginPath();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "rgba(255, 211, 107, 0.85)";
    for (const [a, b] of ov.manualEdges) {
      if (a < cave.count && ov.blocked.has(a)) continue;
      if (b < cave.count && ov.blocked.has(b)) continue;
      if (layered && (caveLayerOf(a) !== state.floorIndex || caveLayerOf(b) !== state.floorIndex)) continue;
      const pa = caveFramePos(a);
      const pb = caveFramePos(b);
      if (!pa || !pb) continue;
      ctx.moveTo(p.sx(pa.x), p.sy(pa.y));
      ctx.lineTo(p.sx(pb.x), p.sy(pb.y));
    }
    ctx.stroke();
  }

  // Base dots.
  if (state.show.dots) {
    ctx.beginPath();
    ctx.fillStyle = "rgba(166, 232, 208, 0.84)";
    for (const i of visible) {
      const px = p.sx(fxOf(i));
      const py = p.sy(fyOf(i));
      if (px < -4 || py < -4 || px > state.size.width + 4 || py > state.size.height + 4) continue;
      ctx.moveTo(px + nr, py);
      ctx.arc(px, py, nr, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  // Blocked dots as ghosts when edits are visible.
  if (state.show.edits) {
    const ghostR = Math.max(1.4, nr + 1.5);
    const ghosts = [];
    for (const i of activeBase) {
      if (!ov.blocked.has(i)) continue;
      const px = p.sx(fxOf(i));
      const py = p.sy(fyOf(i));
      if (px < -4 || py < -4 || px > state.size.width + 4 || py > state.size.height + 4) continue;
      ghosts.push([px, py]);
    }
    if (ghosts.length) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 143, 143, 0.82)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (const [px, py] of ghosts) {
        ctx.moveTo(px + ghostR, py);
        ctx.arc(px, py, ghostR, 0, Math.PI * 2);
      }
      ctx.stroke();
      ctx.beginPath();
      const d = ghostR * 0.7;
      for (const [px, py] of ghosts) {
        ctx.moveTo(px - d, py + d);
        ctx.lineTo(px + d, py - d);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // Manual fix dots.
  if (state.show.edits) {
    for (const mnode of ov.manualNodes) {
      if (layered && mnode.layer !== state.floorIndex) continue;
      const px = p.sx(mnode.x - origin.x);
      const py = p.sy(mnode.y - origin.y);
      if (px < -4 || py < -4 || px > state.size.width + 4 || py > state.size.height + 4) continue;
      ctx.beginPath();
      ctx.fillStyle = "#ffd36b";
      ctx.arc(px, py, nr + 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (state.show.edits && state.pendingNode) {
    const px = p.sx(state.pendingNode.x);
    const py = p.sy(state.pendingNode.y);
    ctx.beginPath();
    ctx.arc(px, py, 8, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 211, 107, 0.95)";
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }
  ctx.restore();
}

function drawCaveTeleports(p) {
  const net = activeCaveTeleportNetwork();
  if (!net) return;
  const origin = state.origin;
  const zoom = state.view.zoom;
  ctx.save();
  ctx.beginPath();
  let drewLink = false;
  for (const [a, b] of net.links) {
    const ca = net.byId.get(String(a));
    const cb = net.byId.get(String(b));
    if (!ca || !cb) continue;
    const x1 = ca.x - origin.x;
    const y1 = ca.y - origin.y;
    const x2 = cb.x - origin.x;
    const y2 = cb.y - origin.y;
    const sx1 = p.sx(x1);
    const sy1 = p.sy(y1);
    const sx2 = p.sx(x2);
    const sy2 = p.sy(y2);
    if (
      (sx1 < 0 && sx2 < 0) || (sx1 > state.size.width && sx2 > state.size.width) ||
      (sy1 < 0 && sy2 < 0) || (sy1 > state.size.height && sy2 > state.size.height)
    ) continue;
    ctx.moveTo(sx1, sy1);
    ctx.lineTo(sx2, sy2);
    drewLink = true;
  }
  if (drewLink) {
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.0;
    ctx.strokeStyle = "rgba(179, 162, 236, 0.34)";
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const r = zoom >= 0.25 ? 4.8 : 3.6;
  for (const stop of net.stops) {
    const px = p.sx(stop.x - origin.x);
    const py = p.sy(stop.y - origin.y);
    if (px < -12 || py < -12 || px > state.size.width + 12 || py > state.size.height + 12) continue;
    ctx.beginPath();
    ctx.arc(px, py, r * 0.85, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(179, 162, 236, 0.94)";
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = "rgba(8, 11, 15, 0.9)";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(px, py, r * 0.32, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(20, 16, 36, 0.86)";
    ctx.fill();
    if (zoom >= 0.5) {
      ctx.font = "600 10px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(8, 11, 15, 0.82)";
      ctx.strokeText(stop.name, px + 7, py - 1);
      ctx.fillStyle = "#ddd5ff";
      ctx.fillText(stop.name, px + 7, py - 1);
    }
  }
  ctx.restore();
}

function drawTeleports(p) {
  if (state.map?.kind !== "world") return;
  const networks = [];
  if (state.show.teleports) {
    networks.push({
      stops: TELEPORT_CITIES, links: TELEPORT_LINKS,
      line: "rgba(179, 162, 236, 0.38)", fill: "rgba(179, 162, 236, 0.92)",
      label: "#ddd5ff", dash: [6, 5],
    });
  }
  if (state.show.ferries) {
    networks.push({
      stops: FERRY_STOPS, links: FERRY_LINKS,
      line: "rgba(127, 180, 255, 0.44)", fill: "rgba(127, 180, 255, 0.94)",
      label: "#d9e9ff", dash: [3, 5],
    });
  }
  if (!networks.length) return;
  const zoom = state.view.zoom;
  ctx.save();
  for (const net of networks) {
    const byId = new Map(net.stops.map((c) => [c.id, c]));
    ctx.beginPath();
    for (const [a, b] of net.links) {
      const ca = byId.get(a);
      const cb = byId.get(b);
      if (!ca || !cb) continue;
      ctx.moveTo(p.sx(ca.x), p.sy(ca.y));
      ctx.lineTo(p.sx(cb.x), p.sy(cb.y));
    }
    ctx.setLineDash(net.dash);
    ctx.lineWidth = 1.15;
    ctx.strokeStyle = net.line;
    ctx.stroke();
    ctx.setLineDash([]);
    for (const stop of net.stops) {
      const px = p.sx(stop.x);
      const py = p.sy(stop.y);
      if (px < -60 || py < -20 || px > state.size.width + 60 || py > state.size.height + 20) continue;
      const r = zoom >= 0.25 ? 4.8 : 3.6;
      ctx.beginPath();
      if (stop.kind === "ferry") {
        ctx.arc(px, py, r * 0.9, 0, Math.PI * 2);
      } else {
        ctx.moveTo(px, py - r);
        ctx.lineTo(px + r, py);
        ctx.lineTo(px, py + r);
        ctx.lineTo(px - r, py);
        ctx.closePath();
      }
      ctx.fillStyle = net.fill;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgba(8, 11, 15, 0.9)";
      ctx.stroke();
      if (zoom >= 0.1) {
        ctx.font = "600 10px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(8, 11, 15, 0.82)";
        ctx.strokeText(stop.name, px + 8, py - 1);
        ctx.fillStyle = net.label;
        ctx.fillText(stop.name, px + 8, py - 1);
      }
    }
  }
  ctx.restore();
}

function portalMarkerPoint(portal, mapId = state.map?.id) {
  if (!portal || portal.from.map !== mapId) return null;
  if (mapId === "world") {
    return { x: portal.from.x, y: portal.from.y, z: portal.from.z || 0 };
  }
  const o = state.origin;
  return { x: portal.from.x - o.x, y: portal.from.y - o.y, z: portal.from.z || 0 };
}

function drawCrossMapPortals(p) {
  const portals = activeCrossMapPortals();
  if (!portals.length) return;
  const zoom = state.view.zoom;
  const r = zoom >= 0.25 ? 5.6 : zoom >= 0.08 ? 4.4 : 3.2;
  ctx.save();
  for (const portal of portals) {
    const pt = portalMarkerPoint(portal);
    if (!pt) continue;
    const px = p.sx(pt.x);
    const py = p.sy(pt.y);
    if (px < -20 || py < -20 || px > state.size.width + 20 || py > state.size.height + 20) continue;
    ctx.beginPath();
    ctx.moveTo(px, py - r);
    ctx.lineTo(px + r, py);
    ctx.lineTo(px, py + r);
    ctx.lineTo(px - r, py);
    ctx.closePath();
    ctx.fillStyle = "rgba(255, 186, 108, 0.94)";
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = "rgba(8, 11, 15, 0.92)";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(px, py, Math.max(1.2, r * 0.32), 0, Math.PI * 2);
    ctx.fillStyle = "rgba(34, 22, 10, 0.88)";
    ctx.fill();
    if (zoom >= 0.1) {
      ctx.font = "600 10px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(8, 11, 15, 0.84)";
      ctx.strokeText(portal.label, px + 8, py - 1);
      ctx.fillStyle = "#ffe4c4";
      ctx.fillText(portal.label, px + 8, py - 1);
    }
  }
  ctx.restore();
}

function routePoints() {
  const r = state.route;
  if (!r || !state.map) return [];
  let nodes;
  if (r.crossMap) {
    const seg = r.byMap?.[state.map.id];
    if (!seg || !Array.isArray(seg.nodes)) return [];
    nodes = seg.nodes;
  } else {
    if (r.mapId && r.mapId !== state.map.id) return [];
    if (!Array.isArray(r.nodes)) return [];
    nodes = r.nodes;
  }
  if (state.map.kind === "cave") {
    const o = state.origin;
    const layered = isLayeredCave();
    return nodes.map((n) => ({
      x: n.x - o.x,
      y: n.y - o.y,
      layer: layered ? (n.layer ?? null) : null,
      virtual: Boolean(n.virtual),
      kind: n.kind,
      cityId: n.cityId,
      cityName: n.cityName,
      region: n.region,
    }));
  }
  return nodes.map((n) => ({
    x: n.x,
    y: n.y,
    virtual: Boolean(n.virtual),
    kind: n.kind,
    cityId: n.cityId,
    cityName: n.cityName,
    region: n.region,
  }));
}

function drawRoute(p) {
  const pts = routePoints();
  const layered = state.map?.kind === "cave" && isLayeredCave();
  if (pts.length > 0) {
    const trace = () => {
      ctx.beginPath();
      let drawing = false;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        if (layered && pt.layer !== state.floorIndex) {
          drawing = false;
          continue;
        }
        const px = p.sx(pt.x);
        const py = p.sy(pt.y);
        // Teleport jumps are drawn separately; restart the walk polyline at
        // the arrival city so the approach/departure walks stay connected.
        if (i > 0 && pt.virtual && pts[i - 1].virtual) {
          ctx.moveTo(px, py);
          drawing = true;
          continue;
        }
        if (!drawing) {
          ctx.moveTo(px, py);
          drawing = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
    };
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    trace();
    ctx.strokeStyle = "rgba(8, 12, 16, 0.65)";
    ctx.lineWidth = 5.5;
    ctx.stroke();
    trace();
    ctx.strokeStyle = "rgba(255, 233, 166, 0.28)";
    ctx.lineWidth = 9;
    ctx.stroke();
    trace();
    ctx.strokeStyle = "rgba(255, 233, 166, 0.95)";
    ctx.lineWidth = 2.4;
    ctx.stroke();
    // Teleport / ferry jumps: dashed overlays, colored by travel kind.
    const jumpGroups = [
      { segs: [], color: "rgba(193, 178, 255, 0.98)", dash: [8, 5] },
      { segs: [], color: "rgba(127, 180, 255, 0.98)", dash: [4, 4] },
    ];
    for (let i = 1; i < pts.length; i++) {
      if (!(pts[i].virtual && pts[i - 1].virtual)) continue;
      const group = pts[i].kind === "ferry" ? jumpGroups[1] : jumpGroups[0];
      group.segs.push([pts[i - 1], pts[i]]);
    }
    for (const group of jumpGroups) {
      if (!group.segs.length) continue;
      const traceJump = () => {
        ctx.beginPath();
        for (const [a, b] of group.segs) {
          ctx.moveTo(p.sx(a.x), p.sy(a.y));
          ctx.lineTo(p.sx(b.x), p.sy(b.y));
        }
      };
      ctx.setLineDash([]);
      traceJump();
      ctx.strokeStyle = "rgba(8, 12, 16, 0.65)";
      ctx.lineWidth = 6;
      ctx.stroke();
      traceJump();
      ctx.setLineDash(group.dash);
      ctx.strokeStyle = group.color;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Endpoints of the exact snapped nodes.
    if (pts.length > 1) {
      ctx.beginPath();
      ctx.fillStyle = "rgba(255, 233, 166, 0.95)";
      const rNode = 2.3;
      for (let i = 1; i < pts.length - 1; i++) {
        if (pts[i].virtual) continue;
        if (layered && pts[i].layer !== state.floorIndex) continue;
        const px = p.sx(pts[i].x);
        const py = p.sy(pts[i].y);
        if (px < 0 || py < 0 || px > state.size.width || py > state.size.height) continue;
        ctx.moveTo(px + rNode, py);
        ctx.arc(px, py, rNode, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    ctx.restore();
  }
  const drawMarker = (marker, color, label) => {
    if (!marker) return;
    if (marker.mapId && marker.mapId !== state.map?.id) return;
    if (state.map?.kind === "cave" && isLayeredCave() && marker.layer != null && marker.layer !== state.floorIndex) return;
    const px = p.sx(marker.frameX);
    const py = p.sy(marker.frameY);
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, 10, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(12,16,20,0.9)";
    ctx.stroke();
    ctx.fillStyle = "#0b1014";
    ctx.font = "700 12px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, px, py + 0.5);
    ctx.restore();
  };
  drawMarker(state.a, "rgba(76, 212, 160, 0.96)", "A");
  drawMarker(state.b, "rgba(255, 107, 94, 0.96)", "B");
  if (state.playPos && pts.length > 1) {
    const total = Math.max(0, Number(state.route?.distance) || 0);
    let remain = Math.max(0, Math.min(total, state.playPos));
    let x = null;
    let y = null;
    let segLayer = null;
    for (let i = 1; i < pts.length; i++) {
      // Teleport jumps cost no walking distance; the walker reappears at the
      // arrival city on the next walking segment.
      if (pts[i].virtual && pts[i - 1].virtual) continue;
      const segLen = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      const lastSeg = i === pts.length - 1;
      if (remain <= segLen + 1e-9 || lastSeg) {
        const tt = segLen > 0 ? Math.max(0, Math.min(1, remain / segLen)) : 1;
        x = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * tt;
        y = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * tt;
        segLayer = pts[i].layer !== undefined ? pts[i].layer : pts[i - 1].layer;
        break;
      }
      remain -= segLen;
    }
    if (x != null && (!layered || segLayer === state.floorIndex)) {
      const px = p.sx(x);
      const py = p.sy(y);
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = "#ffe9a6";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "rgba(8,12,16,0.9)";
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawHover(p) {
  const h = state.hover;
  if (!h) return;
  if (h.type === "meshPortal") {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p.sx(h.x1), p.sy(h.y1));
    ctx.lineTo(p.sx(h.x2), p.sy(h.y2));
    if (h.cut) {
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = "rgba(255, 155, 155, 0.98)";
    } else {
      ctx.strokeStyle = "rgba(255, 211, 107, 0.98)";
    }
    ctx.lineWidth = 2.8;
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (h.type === "cell") {
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      p.sx(h.frameX0),
      p.sy(h.frameY1),
      Math.max(2, (h.frameX1 - h.frameX0) * state.view.zoom),
      Math.max(2, (h.frameY1 - h.frameY0) * state.view.zoom)
    );
    ctx.fillStyle = "rgba(255, 211, 107, 0.1)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 211, 107, 0.9)";
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (h.type === "node") {
    const px = p.sx(h.frameX);
    const py = p.sy(h.frameY);
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, h.nodeType === "cave" ? 7 : 9, 0, Math.PI * 2);
    ctx.strokeStyle = h.color || "#ffd36b";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  } else if (h.type === "teleport") {
    const px = p.sx(h.frameX);
    const py = p.sy(h.frameY);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(px, py - 11);
    ctx.lineTo(px + 11, py);
    ctx.lineTo(px, py + 11);
    ctx.lineTo(px - 11, py);
    ctx.closePath();
    ctx.strokeStyle = h.kind === "ferry" ? "rgba(157, 205, 255, 0.98)" : "rgba(213, 201, 255, 0.98)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  } else if (h.type === "portal") {
    const px = p.sx(h.frameX);
    const py = p.sy(h.frameY);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(px, py - 12);
    ctx.lineTo(px + 12, py);
    ctx.lineTo(px, py + 12);
    ctx.lineTo(px - 12, py);
    ctx.closePath();
    ctx.strokeStyle = "rgba(255, 207, 154, 0.98)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  } else if (h.type === "edge") {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p.sx(h.x1), p.sy(h.y1));
    ctx.lineTo(p.sx(h.x2), p.sy(h.y2));
    if (h.status === "cut") {
      ctx.strokeStyle = "rgba(255, 155, 155, 0.95)";
      ctx.lineWidth = 2.4;
      ctx.setLineDash([5, 4]);
    } else if (h.manual) {
      ctx.strokeStyle = "rgba(255, 215, 155, 0.98)";
      ctx.lineWidth = 3;
    } else {
      ctx.strokeStyle = "rgba(234, 255, 251, 0.95)";
      ctx.lineWidth = 2.4;
    }
    ctx.stroke();
    ctx.restore();
  }
}

function render() {
  if (el.zoomReadout && state.manifest) {
    el.zoomReadout.textContent = `${state.view.zoom.toFixed(2)} px/m`;
  }
  if (!state.osnav || !state.manifest) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#0b1014";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const { width, height, dpr } = state.size;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const p = makeProjector();
  drawBackdrop(p);
  if (state.map.kind === "cave") {
    drawOpObstacles(p);
    drawCaveGraph(p);
    drawCaveTeleports(p);
    drawCrossMapPortals(p);
  } else {
    drawCollisions(p);
    drawOpObstacles(p);
    drawWorldGraph(p);
    drawTeleports(p);
    drawCrossMapPortals(p);
    drawPolygonDraft(p);
  }
  drawHover(p);
  drawRoute(p);
}

async function loadMap(id) {
  const spec = state.maps.find((m) => m.id === id) || state.maps[0];
  if (!spec) return;
  if (state.map) state.opsByMap.set(state.map.id, state.ops);
  stopPlay();
  state.floorToken++;
  state.fixToken++;
  state.map = spec;
  state.ops = state.opsByMap.get(spec.id) || [];
  if (!state.opsByMap.has(spec.id)) state.opsByMap.set(spec.id, state.ops);
  state.redoOps = [];
  state.fixStats = null;
  state.floorLayers =
    spec.kind === "cave" && Array.isArray(spec.layers) && spec.layers.length > 1 ? spec.layers : null;
  state.floorIndex = 0;
  const manifestUrl = spec.manifestUrl || state.floorLayers?.[0]?.url;
  state.manifestUrl = manifestUrl;
  state.manifest = null;
  state.overview = null;
  state.tiles = new Map();
  state.collisionSectors = new Map();
  state.sectorSet = null;
  state.pendingNode = null;
  state.polyDraft = [];
  state.hover = null;
  state.play = null;
  state.playPos = null;
  state.route = null;
  state.routeError = null;
  state.routeTiming = null;
  state.routeToken++;
  state.worldWindow = null;
  state.worldWindowKey = "";
  state.worldWindowData = null;
  state.loadedWorldChunks = new Map();
  state.cave = null;
  state.caveSpatial = null;
  state.portalLayerCache = new Map();
  el.tooltip.hidden = true;
  setRouteBadge("idle");
  setRouteNote("Pick A and B on the map to run a simple path search over the OSNAV01 mesh.");
  el.routeStats.innerHTML = "";
  updateEndpoints();
  updateWorldChrome();
  renderFloorPicker();
  try {
    const res = await fetch(manifestUrl);
    if (!res.ok) throw new Error(`${res.status}`);
    const manifest = await res.json();
    state.manifest = manifest;
    state.origin = { x: manifest.origin?.x || 0, y: manifest.origin?.y || 0 };
    state.sectorSet =
      spec.kind === "world" && Array.isArray(manifest.sectors) ? new Set(manifest.sectors) : null;
    const bg = manifest.background?.file;
    if (bg) {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => scheduleDraw();
      img.src = new URL(bg, new URL(manifestUrl, location.href)).href;
      state.overview = img;
    }
    const defaults = manifest.defaults || {};
    if (defaults.view && Number.isFinite(defaults.view.x)) {
      state.view = {
        cx: defaults.view.x,
        cy: defaults.view.y,
        zoom: defaults.view.zoom ?? 1.25,
      };
    } else {
      state.view = { cx: mapWidth() / 2, cy: mapHeight() / 2, zoom: 1 };
      fitView();
    }
    clampView();
    if (spec.kind === "cave" && state.osnav) {
      const caveEntry = state.osnav.caveEntry(spec.caveId);
      if (!caveEntry) throw new Error(`No cave graph in .osnav for ${spec.caveId}`);
      state.cave = await state.osnav.loadCave(caveEntry);
      state.lastCaveId = spec.caveId;
    } else if (spec.kind === "world" && state.osnav) {
      await state.osnav.ensureWorld();
    }
    updateCaveNote();
    updateEndpoints();
    renderFloorPicker();
    renderFixInfo();
    updateExportNote();
    setTool("inspect");
    el.mapSelect.value = spec.id;
    refreshHover();
    scheduleDraw();
    if (state.ops.length) {
      await applyFixes({ recompute: false });
    } else {
      if (state.osnav) {
        if (spec.kind === "world") {
          state.osnav.applyWorldFixes({});
          state.manualEdgeSegments = [];
        } else if (state.osnav.caveEntry(spec.caveId)) {
          state.cave = await state.osnav.applyCaveFixes(spec.caveId, {});
          state.caveSpatial = null;
        }
      }
      renderFixInfo();
      scheduleDraw();
    }
    updatePlayBtn();
    if (state.a && state.b) await recomputeRoute();
  } catch (err) {
    el.mapNote.textContent = `Could not load map: ${err && err.message ? err.message : err}`;
    updateWorldChrome();
    toast(`Map load failed: ${err && err.message ? err.message : err}`, 4000);
  }
}

async function loadOsnavFile() {
  let res;
  try {
    res = await fetch(OSN_AV_URL);
  } catch (err) {
    throw new Error(`OSNAV01 mesh fetch failed: ${err && err.message ? err.message : err}`);
  }
  if (!res.ok) throw new Error(`OSNAV01 mesh fetch failed: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const osnav = await parseMeshOsnav(bytes);
  state.osnav = osnav;
  osnav._bytesLength = bytes.length;
  el.badge.textContent = `${fmt(osnav.meta.world?.chunks?.length || 0)} world chunks · ${osnav.caves.length} caves`;
  el.formatInfo.innerHTML = [
    ["magic", "OSNAV01"],
    ["version", osnav.meta.version || "—"],
    ["world cells", fmt(osnav.meta.base?.totalCells || 0)],
    ["world portals", fmt(osnav.meta.base?.totalPortals || 0)],
    ["caves", fmt(osnav.caves.length)],
    ["cave cells", fmt(osnav.meta.base?.caveCells || 0)],
    ["chunks", fmt(osnav.meta.world?.chunks?.length || 0)],
  ].map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join("");
  return osnav;
}

async function recomputeRoute(startedAt = performance.now()) {
  const started = startedAt;
  stopPlay();
  updateEndpoints();
  state.routeTiming = null;
  if (!state.a || !state.b) {
    state.route = null;
    state.routeError = null;
    setRouteBadge("idle");
    setRouteNote("Pick A and B on the map to run a simple path search over the OSNAV01 mesh.");
    el.routeStats.innerHTML = "";
    updatePlayBtn();
    scheduleDraw();
    return;
  }
  const token = ++state.routeToken;
  state.routeError = null;
  state.route = null;
  setRouteBadge("searching");
  setRouteNote("Searching the OSNAV01 mesh…");
  updatePlayBtn();
  scheduleDraw();
  const mapA = markerMapId(state.a);
  const mapB = markerMapId(state.b);
  const pointA = { map: mapA, ...markerNativePoint(state.a, mapA) };
  const pointB = { map: mapB, ...markerNativePoint(state.b, mapB) };
  try {
    let result;
    if (mapA !== mapB) {
      result = await planCrossMapRoute(state.osnav, {
        from: pointA,
        to: pointB,
        portals: CROSS_MAP_PORTALS,
        worldTravel: activeTravelNetwork(),
        caveTravel: (mapId) => activeCaveTeleportNetwork(mapCaveId(mapId)),
      });
    } else if (mapA === "world") {
      result = await state.osnav.planWorld(pointA, pointB, {
        maxSnap: 2,
        teleports: activeTravelNetwork(),
        useTeleports: Boolean(state.show.teleports || state.show.ferries),
      });
    } else {
      const caveId = mapCaveId(mapA);
      const caveEntry = state.osnav.caveEntry(caveId);
      if (!caveEntry) {
        result = { error: "unknown-cave" };
      } else {
        const tele = activeCaveTeleportNetwork(caveId);
        result = await state.osnav.planCave(caveEntry, pointA, pointB, {
          maxSnap: 1,
          teleports: tele,
          useTeleports: Boolean(tele),
          teleportSnap: 40,
        });
      }
    }
    const searchMs = performance.now() - started;
    if (token !== state.routeToken) return;
    if (result.error) {
      state.routeError = result.error;
      state.route = null;
      setRouteBadge("no route", "bad");
      setRouteNote(`<span class="route-bad">No route: ${result.error.replaceAll("-", " ")}</span>`, "bad");
      el.routeStats.innerHTML = "";
    } else {
      const crossMap = Boolean(result.crossMap);
      state.route = crossMap ? result : { ...result, mapId: mapA };
      const no = crossMap ? result.dots : result.nodes.length;
      const pointUnit = "points";
      const portalHops = result.portalHops || 0;
      const caveRoute = mapA !== "world" && mapA === mapB;
      const teleHops = crossMap || !caveRoute ? result.teleportHops || 0 : 0;
      const ferryHops = result.ferryHops || 0;
      const padHops = crossMap ? result.padHops || 0 : caveRoute ? result.teleportHops || 0 : 0;
      const hops = portalHops + teleHops + ferryHops + padHops;
      setRouteBadge("route found", "ok");
      const travelParts = [];
      if (portalHops > 0) {
        travelParts.push(`${portalHops} portal${portalHops === 1 ? "" : "s"}`);
      }
      if (teleHops > 0) {
        travelParts.push(`${teleHops} teleport${teleHops === 1 ? "" : "s"}${result.teleportCities?.length ? ` via ${result.teleportCities.join(" → ")}` : ""}`);
      }
      if (ferryHops > 0) {
        travelParts.push(`${ferryHops} ${ferryHops === 1 ? "ferry" : "ferries"}${result.ferryStops?.length ? ` via ${result.ferryStops.join(" → ")}` : ""}`);
      }
      if (padHops > 0) {
        travelParts.push(`${padHops} cave pad${padHops === 1 ? "" : "s"}`);
      }
      const travelNote = travelParts.length ? ` · ${travelParts.join(" · ")}` : "";
      if (crossMap) {
        const chain = result.mapChain.map(mapDisplayName).join(" → ");
        setRouteNote(`<span class="route-good">Route found</span> · ${no} ${pointUnit} · ${chain}${travelNote}`, "good");
      } else {
        setRouteNote(`<span class="route-good">Route found</span> · ${no} ${pointUnit} · simple A*${travelNote}`, "good");
      }
      const timing = { token, searchMs, endMs: null };
      state.routeTiming = timing;
      const routeStats = [
        [hops > 0 ? "walk distance" : "distance", `${result.distance.toFixed(1)} m`],
        [pointUnit, fmt(no)],
      ];
      if (crossMap) routeStats.push(["maps", String(result.mapChain.length)]);
      if (portalHops > 0) routeStats.push(["portals", String(portalHops)]);
      if (teleHops > 0) routeStats.push(["teleports", String(teleHops)]);
      if (ferryHops > 0) routeStats.push(["ferries", String(ferryHops)]);
      if (padHops > 0) routeStats.push(["cave pads", String(padHops)]);
      routeStats.push(["A snap", `${result.snapStart.toFixed(1)} m`], ["B snap", `${result.snapGoal.toFixed(1)} m`]);
      routeStats.push(["route time", `<span id="routeTimeValue">${searchMs.toFixed(1)} ms</span>`]);
      el.routeStats.innerHTML = routeStats
        .map(([small, b]) => `<div class="stat"><span class="stat-label">${small}</span><span class="stat-value">${b}</span></div>`)
        .join("");
    }
  } catch (err) {
    if (token !== state.routeToken) return;
    state.routeError = String(err && err.message ? err.message : err);
    state.route = null;
    setRouteBadge("error", "bad");
    setRouteNote(`<span class="route-bad">Route failed: ${state.routeError}</span>`, "bad");
    el.routeStats.innerHTML = "";
  }
  updateEndpoints();
  updatePlayBtn();
  scheduleDraw();
  if (state.routeTiming && state.routeTiming.token === token) {
    const timing = state.routeTiming;
    requestAnimationFrame(() => {
      if (state.routeToken !== token || state.routeTiming !== timing) return;
      timing.endMs = performance.now() - started;
      const value = document.getElementById("routeTimeValue");
      if (value) value.textContent = `${timing.endMs.toFixed(1)} ms`;
      const stat = value?.closest(".stat");
      if (stat) stat.title = `search ${timing.searchMs.toFixed(1)} ms · search + draw ${timing.endMs.toFixed(1)} ms`;
    });
  }
}

const TOOL_BUTTONS = {
  inspect: "toolInspect",
  A: "toolA",
  B: "toolB",
  addDot: "toolAddDot",
  blockDot: "toolBlockDot",
  link: "toolLink",
  cut: "toolCut",
  clearArea: "toolClearArea",
  obstacle: "toolObstacle",
  openArea: "toolOpenArea",
};
const TOOL_KEYS = {
  v: "inspect",
  s: "A",
  g: "B",
  m: "addDot",
  n: "blockDot",
  e: "cut",
  l: "link",
  c: "clearArea",
  o: "obstacle",
  u: "openArea",
};
const TOOL_HINTS = {
  inspect: "<b>Inspect</b> — hover dots and links for detail · drag to pan · wheel to zoom · tools: <kbd>V</kbd> <kbd>S</kbd> <kbd>G</kbd> <kbd>M</kbd> <kbd>N</kbd> <kbd>E</kbd> <kbd>L</kbd> <kbd>C</kbd> <kbd>O</kbd> <kbd>U</kbd>",
  A: "<b>Pick start</b> — click the map to place A; it snaps to the nearest live dot · pick A and B on different maps for cross-map cave routes",
  B: "<b>Pick goal</b> — click the map to place B; it snaps to the nearest live dot · pick A and B on different maps for cross-map cave routes",
  addDot: "<b>Add fix point</b> — click anywhere on the map to drop an amber manual point · Go compiles the overlay",
  blockDot: "<b>Block / restore dot</b> — click a live dot to hide it · click a red ghost dot to restore it",
  cut: "<b>Cut / restore link</b> — click a link to cut it · click a red ghost link to restore · click an amber fix link to remove it",
  link: "<b>Link dots</b> — click a live dot, then click more live dots to chain fix links · <kbd>Esc</kbd> ends the chain",
  clearArea: "<b>Clear area</b> — click to block every live dot inside the chosen radius",
  obstacle: "<b>Fixed obstacle</b> — click corners · click the first corner or <kbd>Enter</kbd> closes · <kbd>Backspace</kbd> removes a corner · <kbd>Esc</kbd> cancels",
  openArea: "<b>Open collision</b> — draw a walkable override polygon over base or fixed collision · click the first corner or <kbd>Enter</kbd> closes · <kbd>Backspace</kbd> removes a corner · <kbd>Esc</kbd> cancels",
};

function round2(v) {
  return Math.round(v * 100) / 100;
}

function isLayeredCave() {
  return state.map?.kind === "cave" && Array.isArray(state.floorLayers) && state.floorLayers.length > 1;
}

function caveLayerOf(index) {
  if (state.map?.kind !== "cave" || !state.osnav) return 0;
  if (state.cave && index >= state.cave.count) {
    const ov = state.osnav.caveOverlay(state.map.caveId);
    const m = ov?.manualNodes?.[index - state.cave.count];
    return m && Number.isInteger(m.layer) ? m.layer : 0;
  }
  const entry = state.osnav.caveEntry(state.map.caveId);
  const layers = entry?.layers;
  if (!Array.isArray(layers) || layers.length <= 1) return 0;
  let acc = 0;
  for (let li = 0; li < layers.length; li++) {
    acc += layers[li].nodeCount || 0;
    if (index < acc) return li;
  }
  return layers.length - 1;
}

function floorLabel(index) {
  const layer = state.floorLayers?.[index];
  return layer?.name || (layer?.floor != null ? `${layer.floor}F` : `${index + 1}F`);
}

// Cave layer coordinates use the 3 m dungeon lattice with 0.5 m clearance.
const CAVE_SPACING = 3;
const CAVE_CLEARANCE = 0.5;
const CAVE_ROW_H = CAVE_SPACING * Math.sqrt(3) / 2;

function cavePairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function caveAxialForFrame(fx, fy) {
  const rf = fy / CAVE_ROW_H;
  const qf = fx / CAVE_SPACING - rf / 2;
  const sf = -qf - rf;
  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(sf);
  const dq = Math.abs(q - qf);
  const dr = Math.abs(r - rf);
  const ds = Math.abs(s - sf);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return { q, r };
}

function caveOverlayData() {
  if (state.map?.kind !== "cave" || !state.osnav) return null;
  return state.osnav.caveOverlay(state.map.caveId);
}

function caveNodePos(i) {
  if (!state.cave || !state.osnav) return null;
  return state.osnav.caveNodePos(state.cave, i);
}

function caveFramePos(i) {
  const pos = caveNodePos(i);
  if (!pos) return null;
  return { x: pos.x - state.origin.x, y: pos.y - state.origin.y, z: pos.z };
}

function caveNodeKeyAt(i) {
  if (!state.cave) return "";
  if (i >= state.cave.count) {
    const ov = caveOverlayData();
    return ov?.manualNodes?.[i - state.cave.count]?.id || `#${i}`;
  }
  const pos = caveNodePos(i);
  if (!pos) return `#${i}`;
  const li = caveLayerOf(i);
  const entry = state.osnav?.caveEntry(state.map.caveId);
  const layerMeta = entry?.layers?.[li];
  const originX = Number.isFinite(layerMeta?.originX) ? layerMeta.originX : state.origin.x;
  const originY = Number.isFinite(layerMeta?.originY) ? layerMeta.originY : state.origin.y;
  const { q, r } = caveAxialForFrame(pos.x - originX, pos.y - originY);
  return `h:${q}:${r}`;
}

function opMatchesLayer(op, layer) {
  return op.layer == null || op.layer === layer;
}

function caveOpKeyMatches(opKey, layer, key) {
  if (typeof opKey !== "string") return false;
  const m = /^f(\d+):(.*)$/.exec(opKey);
  if (m) return Number(m[1]) === layer && m[2] === key;
  return opKey === key;
}

function caveBlockedReason(key, layer, fx, fy) {
  const ops = (state.ops || []).filter((op) => opMatchesLayer(op, layer));
  if (openAreaCovers(ops, fx, fy)) return null;
  for (const op of ops) {
    if (op.op === "blockNode" && caveOpKeyMatches(op.key, layer, key)) return { kind: "blockNode", op };
  }
  for (const op of ops) {
    if (op.op === "blockArea" && Number(op.radius) > 0 && Math.hypot(fx - op.x, fy - op.y) <= op.radius + 1e-9) {
      return { kind: "blockArea", op };
    }
  }
  for (const op of ops) {
    if (op.op === "addObstacle" && obstacleBlocksPoint(op, fx, fy, CAVE_CLEARANCE)) return { kind: "obstacle", op };
  }
  return null;
}

function tagCaveLayer(op) {
  if (state.map?.kind === "cave" && op.layer == null) {
    return { ...op, layer: isLayeredCave() ? state.floorIndex : 0 };
  }
  return op;
}

function renderFloorPicker() {
  const layered = isLayeredCave();
  el.floorPicker.hidden = !layered;
  el.floorButtons.replaceChildren();
  if (!layered) return;
  state.floorLayers.forEach((layer, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "floor-btn";
    btn.dataset.floor = String(i);
    btn.textContent = layer.name || `${layer.floor ?? i + 1}F`;
    btn.classList.toggle("active", i === state.floorIndex);
    btn.setAttribute("aria-pressed", i === state.floorIndex ? "true" : "false");
    el.floorButtons.append(btn);
  });
}

function syncFloorPicker() {
  for (const btn of el.floorButtons.children) {
    const on = Number(btn.dataset.floor) === state.floorIndex;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  }
}

function updateCaveNote() {
  if (!state.map || !state.manifest) return;
  updateWorldChrome();
  if (state.map.kind === "cave") {
    const entry = state.osnav?.caveEntry(state.map.caveId);
    const name = state.manifest.dungeonName || state.map.group || state.manifest.name || state.map.label;
    const floor = isLayeredCave()
      ? ` · ${state.floorLayers.length} floors walking stairs · viewing ${floorLabel(state.floorIndex)}`
      : "";
    el.mapNote.textContent = `Cave preview · ${name}${floor} · region ${entry?.region ?? state.manifest.regionId ?? ""} · active floor mesh (cursor focus); routes merge all floors`;
  } else {
    el.mapNote.textContent = "Whole world · circular cursor focus · Go-baked rectangular cells + shared-edge portals";
  }
}

function updateExportNote() {
  const totalOps = [...state.opsByMap.values()].reduce((sum, list) => sum + (list?.length || 0), 0);
  if (totalOps > 0) {
    el.exportNote.textContent = `${totalOps} saved fix op${totalOps === 1 ? "" : "s"} across maps (compiled by Go and persisted). Download .osnav packs remeshed chunks/caves + manual links; Export saves patches.json for all maps.`;
  } else {
    el.exportNote.textContent = "Download .osnav (Go-baked rectangular mesh + caves, with any saved fixes embedded) or export patches.json for Go.";
  }
  if (el.exportMeta) {
    el.exportMeta.textContent = "Live fixes auto-save in web/patches.json; /api/mesh/fixes rebuilds affected mesh chunks/caves, and /api/mesh/export packs the OSNAV01 file with fixes baked in.";
  }
}

async function selectCaveFloor(index) {
  if (!isLayeredCave() || index < 0 || index >= state.floorLayers.length || index === state.floorIndex) return;
  const layer = state.floorLayers[index];
  if (!layer?.url) return;
  const token = ++state.floorToken;
  try {
    const res = await fetch(layer.url);
    if (!res.ok) throw new Error(`${res.status}`);
    const manifest = await res.json();
    if (token !== state.floorToken) return;
    state.floorIndex = index;
    state.manifest = manifest;
    state.manifestUrl = layer.url;
    state.origin = { x: manifest.origin?.x || 0, y: manifest.origin?.y || 0 };
    state.overview = null;
    const bg = manifest.background?.file;
    if (bg) {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => scheduleDraw();
      img.src = new URL(bg, new URL(layer.url, location.href)).href;
      state.overview = img;
    }
    state.tiles = new Map();
    for (const marker of [state.a, state.b]) {
      if (!marker || marker.rawX == null) continue;
      if (marker.mapId && marker.mapId !== state.map.id) continue;
      marker.frameX = marker.rawX - state.origin.x;
      marker.frameY = marker.rawY - state.origin.y;
    }
    state.caveSpatial = null;
    state.pendingNode = null;
    state.polyDraft = [];
    state.hover = null;
    el.tooltip.hidden = true;
    stopPlay();
    updateCaveNote();
    updateWorldChrome();
    updateEndpoints();
    syncFloorPicker();
    refreshHover();
    scheduleDraw();
    toast(`Viewing ${floorLabel(index)} of ${state.manifest.dungeonName || state.map.label}.`, 2200);
  } catch (err) {
    if (token === state.floorToken) toast(`Could not load floor: ${err && err.message ? err.message : err}`, 3600);
  }
}

const TOOL_HINTS_MESH = {
  inspect: "<b>Inspect</b> — hover mesh cells and portals for detail · drag to pan · wheel to zoom",
  A: "<b>Pick start</b> — click any free mesh cell; A stays at the exact point on the navmesh",
  B: "<b>Pick goal</b> — click any free mesh cell; pick A and B on different maps for cross-map routes",
  addDot: "<b>Add fix point</b> — click the map to place an amber manual point · Go compiles the overlay",
  blockDot: "<b>Block / restore cell</b> — click a live cell to remove its 2 m grid cell · click again to restore",
  cut: "<b>Cut / restore portal</b> — click a gold portal boundary to cut it · click a red dashed cut to restore",
  link: "<b>Link points</b> — click a fix point or free mesh point, then click another to add a forced link · <kbd>Esc</kbd> ends the chain",
  clearArea: "<b>Clear area</b> — click to remove mesh cells inside the chosen radius",
  obstacle: "<b>Fixed obstacle</b> — click corners · click the first corner or <kbd>Enter</kbd> closes · <kbd>Backspace</kbd> removes a corner · <kbd>Esc</kbd> cancels",
  openArea: "<b>Open collision</b> — draw a walkable override polygon over base or fixed collision · click the first corner or <kbd>Enter</kbd> closes · <kbd>Backspace</kbd> removes a corner · <kbd>Esc</kbd> cancels",
};

function toolHint(tool) {
  return TOOL_HINTS_MESH[tool] || "";
}

function setTool(tool) {
  if (!TOOL_BUTTONS[tool]) tool = "inspect";
  if (state.tool !== tool) state.pendingNode = null;
  state.tool = tool;
  if (tool !== "obstacle" && tool !== "openArea") state.polyDraft = [];
  for (const [name, id] of Object.entries(TOOL_BUTTONS)) {
    const btn = el[id];
    if (!btn) continue;
    const on = name === tool;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  }
  if (el.stage) el.stage.dataset.tool = tool;
  canvas.classList.toggle("picking", tool !== "inspect");
  if (el.hintText) el.hintText.innerHTML = toolHint(tool);
  if (el.areaWrap) el.areaWrap.hidden = tool !== "clearArea";
  if (el.startBtn) el.startBtn.classList.toggle("picking", tool === "A");
  if (el.goalBtn) el.goalBtn.classList.toggle("picking", tool === "B");
  state.hover = null;
  el.tooltip.hidden = true;
  if (state.pointer) refreshHover();
  scheduleDraw();
}

function nextOpId(prefix) {
  let max = 0;
  const re = new RegExp(`^${prefix}(\\d+)$`);
  for (const op of state.ops) {
    const m = op.id && re.exec(op.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}

function formatNodeRef(key) {
  const raw = String(key ?? "").replace(/^f\d+:/, "");
  if (raw.startsWith("h:")) {
    const [, q, r] = raw.split(":");
    return `hex ${q},${r}`;
  }
  if (raw.startsWith("p:")) {
    const parts = raw.split(":");
    if (parts.length === 3) return `point ${parts[1]}, ${parts[2]}`;
    if (parts.length === 4) return `point ${parts[2]}, ${parts[3]} (layer ${parts[1]})`;
  }
  if (raw.startsWith("m:")) {
    const parts = raw.split(":");
    if (parts.length === 3) return `cell ${parts[1]}, ${parts[2]}`;
    if (parts.length === 4) return `cell ${parts[2]}, ${parts[3]} (layer ${parts[1]})`;
  }
  return raw;
}

function canonicalPair(a, b) {
  return a < b ? [a, b] : [b, a];
}

function samePair(a, b, c, d) {
  return (a === c && b === d) || (a === d && b === c);
}

function opPairKey(a, b) {
  const [x, y] = canonicalPair(a, b);
  return `${x}|${y}`;
}

function describeOp(op) {
  switch (op.op) {
    case "blockNode":
      return `Block dot ${formatNodeRef(op.key)}`;
    case "blockArea":
      return `Clear area r ${Number(op.radius).toFixed(0)} m at ${Number(op.x).toFixed(0)}, ${Number(op.y).toFixed(0)}`;
    case "openArea": {
      if (Array.isArray(op.points)) {
        let cx = 0;
        let cy = 0;
        for (const [x, y] of op.points) {
          cx += x;
          cy += y;
        }
        cx /= op.points.length;
        cy /= op.points.length;
        return `Open collision polygon (${op.points.length} pts) at ${cx.toFixed(0)}, ${cy.toFixed(0)}`;
      }
      return `Open collision r ${Number(op.radius).toFixed(0)} m at ${Number(op.x).toFixed(0)}, ${Number(op.y).toFixed(0)}`;
    }
    case "addObstacle": {
      if (Array.isArray(op.points)) {
        let cx = 0;
        let cy = 0;
        for (const [x, y] of op.points) {
          cx += x;
          cy += y;
        }
        cx /= op.points.length;
        cy /= op.points.length;
        return `Fix obstacle polygon (${op.points.length} pts) at ${cx.toFixed(0)}, ${cy.toFixed(0)}`;
      }
      return `Fix obstacle r ${Number(op.radius).toFixed(0)} m at ${Number(op.x).toFixed(0)}, ${Number(op.y).toFixed(0)}`;
    }
    case "addNode":
      return `Add fix dot ${op.id} at ${Number(op.x).toFixed(1)}, ${Number(op.y).toFixed(1)}`;
    case "blockEdge":
      return `Cut link ${formatNodeRef(op.a)} - ${formatNodeRef(op.b)}`;
    case "addEdge":
      return `Link ${formatNodeRef(op.a)} - ${formatNodeRef(op.b)}`;
    case "cutPortal": {
      const a = op.points?.[0] || [0, 0];
      const b = op.points?.[1] || [0, 0];
      return `Cut mesh portal ${Number(a[0]).toFixed(0)}, ${Number(a[1]).toFixed(0)} → ${Number(b[0]).toFixed(0)}, ${Number(b[1]).toFixed(0)}`;
    }
    default:
      return op.op;
  }
}

function stripOp(ops, target) {
  if (target.op === "addNode") {
    const id = target.id;
    return ops.filter(
      (o) => o !== target && !((o.op === "addEdge" || o.op === "blockEdge") && (o.a === id || o.b === id))
    );
  }
  return ops.filter((o) => o !== target);
}

function normalizeImportedOp(raw) {
  if (!raw || typeof raw !== "object") return null;
  const layer = Number.isInteger(raw.layer) && raw.layer >= 0 ? raw.layer : null;
  const tag = (op) => {
    if (layer != null) op.layer = layer;
    return op;
  };
  switch (raw.op) {
    case "blockNode":
      return typeof raw.key === "string" && raw.key ? tag({ op: "blockNode", key: raw.key }) : null;
    case "blockArea": {
      const x = Number(raw.x);
      const y = Number(raw.y);
      const radius = Number(raw.radius);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !(radius > 0)) return null;
      return tag({ op: "blockArea", id: String(raw.id || "a0"), x, y, radius });
    }
    case "addObstacle":
    case "openArea": {
      const id = String(raw.id || (raw.op === "openArea" ? "w0" : "o0"));
      if (Array.isArray(raw.points)) {
        const points = [];
        for (const p of raw.points) {
          const x = Number(Array.isArray(p) ? p[0] : p && p.x);
          const y = Number(Array.isArray(p) ? p[1] : p && p.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
          const last = points[points.length - 1];
          if (!last || Math.hypot(last[0] - x, last[1] - y) > 1e-9) points.push([x, y]);
        }
        if (points.length > 1) {
          const first = points[0];
          const last = points[points.length - 1];
          if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9) points.pop();
        }
        if (points.length < 3) return null;
        let area2 = 0;
        for (let i = 0; i < points.length; i++) {
          const a = points[i];
          const b = points[(i + 1) % points.length];
          area2 += a[0] * b[1] - b[0] * a[1];
        }
        if (Math.abs(area2) <= 1e-6) return null;
        return tag({ op: raw.op, id, points });
      }
      const x = Number(raw.x);
      const y = Number(raw.y);
      const radius = Number(raw.radius);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !(radius > 0)) return null;
      return tag({ op: raw.op, id, x, y, radius });
    }
    case "addNode": {
      const x = Number(raw.x);
      const y = Number(raw.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !raw.id) return null;
      return tag({ op: "addNode", id: String(raw.id), x, y });
    }
    case "cutPortal": {
      if (!Array.isArray(raw.points) || raw.points.length < 2) return null;
      const a = raw.points[0];
      const b = raw.points[1];
      const x1 = Number(Array.isArray(a) ? a[0] : a && a.x);
      const y1 = Number(Array.isArray(a) ? a[1] : a && a.y);
      const x2 = Number(Array.isArray(b) ? b[0] : b && b.x);
      const y2 = Number(Array.isArray(b) ? b[1] : b && b.y);
      if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
      return tag({ op: "cutPortal", points: [[x1, y1], [x2, y2]] });
    }
    case "blockEdge":
    case "addEdge": {
      if (typeof raw.a !== "string" || typeof raw.b !== "string" || raw.a === raw.b) return null;
      const [a, b] = canonicalPair(raw.a, raw.b);
      return tag({ op: raw.op, a, b });
    }
    default:
      return null;
  }
}

function parsePatchDoc(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("Patch file must be a JSON object");
  if (doc.version !== 1) throw new Error(`Unsupported patch version: ${doc.version}`);
  const maps = new Map();
  let skipped = 0;
  const addList = (key, list) => {
    const ops = [];
    for (const raw of list) {
      const op = normalizeImportedOp(raw);
      if (op) ops.push(op);
      else skipped++;
    }
    maps.set(key, ops);
  };
  if (doc.maps && typeof doc.maps === "object" && !Array.isArray(doc.maps)) {
    for (const [key, list] of Object.entries(doc.maps)) {
      if (!key || !Array.isArray(list)) continue;
      addList(key, list);
    }
    if (!maps.has("world")) {
      if (Array.isArray(doc.ops)) addList("world", doc.ops);
      else maps.set("world", []);
    }
    return {
      maps,
      multi: true,
      mapKey: null,
      world: typeof doc.world === "string" ? doc.world : "",
      bake: doc.bake && typeof doc.bake === "object" ? doc.bake : null,
      skipped,
    };
  }
  if (!Array.isArray(doc.ops)) throw new Error("Patch file has no ops array");
  let mapKey = typeof doc.map === "string" && doc.map ? doc.map : "";
  if (!mapKey) {
    mapKey = typeof doc.world === "string" && doc.world.startsWith("cave:") ? doc.world : "world";
  }
  addList(mapKey, doc.ops);
  if (!maps.has("world")) maps.set("world", []);
  return {
    maps,
    multi: false,
    mapKey,
    world: typeof doc.world === "string" ? doc.world : "",
    bake: doc.bake && typeof doc.bake === "object" ? doc.bake : null,
    skipped,
  };
}

function parsePatches(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error("Not valid JSON");
  }
  return parsePatchDoc(doc);
}

function buildPatchesDoc() {
  const maps = {};
  for (const [key, ops] of state.opsByMap) {
    if (!Array.isArray(ops)) continue;
    if (key !== "world" && !ops.length) continue;
    maps[key] = ops;
  }
  const worldOps = maps.world || [];
  maps.world = worldOps;
  return {
    version: 1,
    world: "world",
    bake: state.osnav?.meta?.params || {},
    ops: worldOps,
    maps,
  };
}

async function loadSavedPatches() {
  try {
    const res = await fetch("/api/patches");
    if (!res.ok) return;
    const json = await res.json();
    if (!json.ok || !json.patches) return;
    const parsed = parsePatchDoc(json.patches);
    const valid = new Set(["world", ...state.maps.map((m) => m.id)]);
    const next = new Map();
    for (const [key, ops] of parsed.maps) {
      if (valid.has(key)) next.set(key, ops);
    }
    if (!next.has("world")) next.set("world", []);
    state.opsByMap = next;
    for (const key of next.keys()) {
      if (key.startsWith("cave:") && (next.get(key) || []).length) {
        state.lastCaveId = key.slice(5);
        break;
      }
    }
  } catch (err) {
    console.warn("could not load saved patches", err);
  }
}

async function saveAllPatchesToServer() {
  const doc = buildPatchesDoc();
  const res = await fetch("/api/patches", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(doc),
  });
  let json;
  try {
    json = await res.json();
  } catch {
    throw new Error(`HTTP ${res.status}`);
  }
  if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json.patches || doc;
}

function renderFixInfo(error = null, status = null) {
  const ops = state.ops;
  const isCave = state.map?.kind === "cave";
  const canEdit = state.map?.kind === "world" || isCave;
  if (el.fixCount) el.fixCount.textContent = String(ops.length);
  el.fixList.replaceChildren();
  if (!ops.length) {
    const empty = document.createElement("li");
    empty.className = "patch-empty";
    empty.textContent = "No fixes yet. Try O to add collision, U to open collision over base or fixed collision, C to remove cells, N to block a cell, A to add a manual point, E to cut a portal, or L to link free points.";
    el.fixList.append(empty);
  } else {
    ops.forEach((op, index) => {
      const row = document.createElement("li");
      row.className = "patch-item";
      const glyph = document.createElement("span");
      const cut = op.op === "blockNode" || op.op === "blockEdge" || op.op === "blockArea" || op.op === "addObstacle" || op.op === "cutPortal";
      glyph.className = "patch-glyph" + (cut ? " glyph-cut" : "");
      glyph.textContent =
        op.op === "addNode" ? "◆" : op.op === "addEdge" ? "↔" : op.op === "blockNode" ? "⊘" : op.op === "blockEdge" || op.op === "cutPortal" ? "✕" : op.op === "addObstacle" ? "⬢" : op.op === "openArea" ? "✓" : "◌";
      const text = document.createElement("span");
      text.className = "patch-text";
      text.textContent = describeOp(op);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "patch-remove";
      remove.textContent = "×";
      remove.disabled = !canEdit;
      remove.title = canEdit ? "Remove this fix" : "Map not loaded";
      remove.setAttribute("aria-label", `Remove fix: ${describeOp(op)}`);
      remove.addEventListener("click", () => removeFixAt(index));
      row.append(glyph, text, remove);
      el.fixList.append(row);
    });
  }

  if (error) {
    const span = document.createElement("span");
    span.className = "route-bad";
    span.textContent = `Fix bake failed: ${String(error)}`;
    el.fixInfo.replaceChildren(span);
  } else if (status) {
    el.fixInfo.textContent = status;
  } else if (!ops.length) {
    el.fixInfo.textContent = "";
  } else if (isCave) {
    const where = isLayeredCave() ? ` ${floorLabel(state.floorIndex)}` : "";
    el.fixInfo.textContent = `${ops.length} fix op${ops.length === 1 ? "" : "s"} baked by Go (cave ${state.map.label || state.map.caveId}${where}).`;
  } else {
    el.fixInfo.textContent = `${ops.length} fix op${ops.length === 1 ? "" : "s"} baked by Go (world map).`;
  }

  el.fixInfo.hidden = !error && !status && !el.fixInfo.textContent;
  el.fixStats.innerHTML = "";
  if (state.fixStats && ops.length) {
    const st = state.fixStats;
    el.fixStats.innerHTML = [
      ["opened areas", st.openAreas || 0],
      ["blocked cells", st.blockedNodes || 0],
      ["cut portals", st.cutEdges || 0],
      ["fix points", st.manualNodes || 0],
      ["fix links", st.manualLinks || 0],
    ]
      .map(([small, b]) => `<div class="stat"><span class="stat-label">${small}</span><span class="stat-value">${fmt(b)}</span></div>`)
      .join("");
  }

  el.undoBtn.disabled = !canEdit || ops.length === 0;
  el.redoBtn.disabled = !canEdit || state.redoOps.length === 0;
  el.resetFixesBtn.disabled = ops.length === 0 && state.redoOps.length === 0;
  updateExportNote();
}

async function runtimeNodeInfo(id) {
  const os = state.osnav;
  if (id >= os.totalNodes) {
    const m = os.manualNodes[id - os.totalNodes];
    return m ? { x: m.x, y: m.y, key: m.fixId, manual: true } : null;
  }
  const n = await os._worldNodeById(id);
  if (!n) return null;
  return {
    x: n.x,
    y: n.y,
    key: n.q != null && n.r != null ? `h:${n.q}:${n.r}` : `#${id}`,
    manual: false,
  };
}

async function resolveManualEdgeSegments() {
  const os = state.osnav;
  const segs = [];
  for (const [a, b] of os.manualEdges || []) {
    const pa = await runtimeNodeInfo(a);
    const pb = await runtimeNodeInfo(b);
    if (!pa || !pb) continue;
    segs.push({ a, b, aKey: pa.key, bKey: pb.key, x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y });
  }
  state.manualEdgeSegments = segs;
}

async function applyFixes({ recompute = true } = {}) {
  if (!state.osnav || !state.map) return;
  const mapKey = state.map.id;
  const token = ++state.fixToken;
  stopPlay();
  el.fixInfo.textContent = "Baking fixes in Go…";
  state.fixStats = null;
  try {
    const res = await fetch("/api/mesh/fixes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ map: mapKey, ops: state.ops }),
    });
    let json;
    try {
      json = await res.json();
    } catch {
      throw new Error(`HTTP ${res.status}`);
    }
    if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
    if (token !== state.fixToken) return;
    state.fixStats = json.stats || null;
    if (state.map.kind === "world") {
      state.osnav.applyWorldFixes(json.overlay || {});
      state.manualEdgeSegments = [];
    } else if (state.map.kind === "cave") {
      state.cave = await state.osnav.applyCaveFixes(state.map.caveId, json.overlay || {});
      state.caveSpatial = null;
    }
    if (token !== state.fixToken) return;
    renderFixInfo();
    if (recompute && state.a && state.b) await recomputeRoute();
    scheduleDraw();
    refreshHover();
  } catch (err) {
    if (token !== state.fixToken) return;
    renderFixInfo(err && err.message ? err.message : String(err));
    toast(`Go fix bake failed: ${err && err.message ? err.message : err}`, 4000);
  }
}

async function undo() {
  if (!state.map) return;
  if (state.ops.length === 0) return;
  state.pendingNode = null;
  state.redoOps.push(state.ops.pop());
  syncActiveOps();
  state.fixStats = null;
  renderFixInfo(null, "Baking fixes in Go…");
  scheduleDraw();
  await applyFixes();
}

async function redo() {
  if (!state.map) return;
  if (state.redoOps.length === 0) return;
  state.pendingNode = null;
  state.ops.push(state.redoOps.pop());
  syncActiveOps();
  state.fixStats = null;
  renderFixInfo(null, "Baking fixes in Go…");
  scheduleDraw();
  await applyFixes();
}

async function removeFixAt(index) {
  const target = state.ops[index];
  if (!target) return;
  state.pendingNode = null;
  setActiveOps(stripOp(state.ops, target));
  state.redoOps = [];
  state.fixStats = null;
  renderFixInfo(null, "Baking fixes in Go…");
  scheduleDraw();
  await applyFixes();
}

async function resetFixes() {
  if (!state.osnav || !state.map) return;
  setActiveOps([]);
  state.redoOps = [];
  state.pendingNode = null;
  state.polyDraft = [];
  state.fixStats = null;
  renderFixInfo(null, "Baking fixes in Go…");
  scheduleDraw();
  await applyFixes();
}

async function pushFixOp(op) {
  if (!state.osnav || !state.map) return false;
  op = tagCaveLayer(op);
  state.ops.push(op);
  syncActiveOps();
  state.redoOps = [];
  state.fixStats = null;
  state.pendingNode = null;
  renderFixInfo(null, "Baking fixes in Go…");
  scheduleDraw();
  await applyFixes();
  return true;
}

async function finishPolygonTool(tool) {
  const draft = state.polyDraft;
  const isOpen = tool === "openArea";
  if (!draft || draft.length < 3) {
    toast(
      isOpen
        ? "A walkable override needs at least 3 corners — keep clicking the map to add corners."
        : "A fixed obstacle needs at least 3 corners — keep clicking the map to add corners.",
      2800
    );
    return false;
  }
  const points = draft.map(([x, y]) => [round2(x), round2(y)]);
  state.polyDraft = [];
  state.pendingNode = null;
  scheduleDraw();
  const op = isOpen
    ? { op: "openArea", id: nextOpId("w"), points }
    : { op: "addObstacle", id: nextOpId("o"), points };
  const ok = await pushFixOp(op);
  if (ok && state.fixStats != null) {
    toast(
      isOpen
        ? `Open collision polygon placed (${points.length} corners) — Go reopens affected mesh cells over base and fixed collision.`
        : `Fixed obstacle polygon placed (${points.length} corners) — Go blocks affected dots/links.`,
      2600
    );
  }
  return ok;
}

// ---------- picking / hover / tooltip ----------

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 0) t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function pointInPolygon(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

function obstacleBlocksPoint(op, x, y, clearance) {
  if (Array.isArray(op.points)) {
    if (op.points.length < 3) return false;
    if (pointInPolygon(op.points, x, y)) return true;
    let best = Infinity;
    for (let i = 0; i < op.points.length; i++) {
      const a = op.points[i];
      const b = op.points[(i + 1) % op.points.length];
      best = Math.min(best, distToSegment(x, y, a[0], a[1], b[0], b[1]));
    }
    return best < clearance;
  }
  const d = Math.hypot(x - op.x, y - op.y);
  return d < op.radius || d - op.radius < clearance;
}

function openAreaCovers(ops, x, y) {
  for (const op of ops) {
    if (op.op === "openArea" && obstacleBlocksPoint(op, x, y, 0)) return true;
  }
  return false;
}

function blockedReason(os, key, x, y) {
  if (openAreaCovers(state.ops, x, y)) return null;
  for (const op of state.ops) {
    if (op.op === "blockNode" && op.key === key) return { kind: "blockNode", op };
  }
  for (const op of state.ops) {
    if (op.op === "blockArea" && Math.hypot(x - op.x, y - op.y) <= op.radius + 1e-9) {
      return { kind: "blockArea", op };
    }
  }
  const clearance = Number(os.meta?.params?.clearance) || 1;
  for (const op of state.ops) {
    if (op.op === "addObstacle" && obstacleBlocksPoint(op, x, y, clearance)) {
      return { kind: "obstacle", op };
    }
  }
  return null;
}

function isWorldNodeBlocked(os, id) {
  return os.blocked && os.blocked.has(id);
}

function pickWorldNodeWorld(os, fx, fy, maxDist, opts = {}) {
  const includeBlocked = opts.includeBlocked !== false;
  const includeManual = opts.includeManual !== false;
  const liveOnly = Boolean(opts.liveOnly);
  const blockedOnly = Boolean(opts.blockedOnly);
  let best = null;
  let bestDist = maxDist;
  for (const chunk of state.worldWindowData?.chunks || []) {
    const entry = chunk.entry;
    const qs = chunk.qs;
    const rs = chunk.rs;
    for (let i = 0; i < qs.length; i++) {
      const id = entry.firstNode + i;
      const blocked = isWorldNodeBlocked(os, id);
      if (liveOnly && blocked) continue;
      if (blockedOnly && !blocked) continue;
      if (blocked && !includeBlocked) continue;
      const q = qs[i];
      const r = rs[i];
      const x = os.spacing * (q + r / 2);
      const y = os.rowH * r;
      if (Math.abs(x - fx) > bestDist || Math.abs(y - fy) > bestDist) continue;
      const d = Math.hypot(x - fx, y - fy);
      if (d > bestDist) continue;
      bestDist = d;
      const key = `h:${q}:${r}`;
      const reason = blocked ? blockedReason(os, key, x, y) : null;
      best = {
        type: "node",
        nodeType: "world",
        id,
        key,
        q,
        r,
        x,
        y,
        frameX: x,
        frameY: y,
        status: blocked ? "blocked" : "live",
        manual: false,
        reason,
        chunk,
        idx: i,
        color: blocked ? "#ff8f8f" : "#9fe0d1",
        dist: d,
      };
    }
  }
  if (includeManual && !blockedOnly) {
    for (const m of os.manualNodes || []) {
      const d = Math.hypot(m.x - fx, m.y - fy);
      if (d > maxDist || d > bestDist) continue;
      if (d === bestDist && best && !best.manual) {
        // prefer a manual dot on ties
      } else if (d > bestDist) continue;
      bestDist = d;
      best = {
        type: "node",
        nodeType: "world",
        id: m.id,
        key: m.fixId,
        q: null,
        r: null,
        x: m.x,
        y: m.y,
        frameX: m.x,
        frameY: m.y,
        status: "live",
        manual: true,
        reason: null,
        color: "#ffd36b",
        dist: d,
      };
    }
  }
  return best;
}

function pickWorldEdgeWorld(os, fx, fy, maxDist) {
  let best = null;
  let bestDist = maxDist;
  const reach = os.spacing * 1.25 + maxDist;
  const chunks = state.worldWindowData?.chunks || [];
  const loaded = state.loadedWorldChunks;
  for (const chunk of chunks) {
    const entry = chunk.entry;
    for (let i = 0; i < chunk.qs.length; i++) {
      const id = entry.firstNode + i;
      if (isWorldNodeBlocked(os, id)) continue;
      const q = chunk.qs[i];
      const r = chunk.rs[i];
      const x = os.spacing * (q + r / 2);
      const y = os.rowH * r;
      if (Math.abs(x - fx) > reach || Math.abs(y - fy) > reach) continue;
      const baseMask = chunk.masks[i];
      if (!baseMask) continue;
      const curMask = baseMask & ~(os.removedBits.get(id) || 0);
      for (let bit = 0; bit < 6; bit++) {
        if ((baseMask & (1 << bit)) === 0) continue;
        const [dq, dr] = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]][bit];
        const nq = q + dq;
        const nr = r + dr;
        const nx = os.spacing * (nq + nr / 2);
        const ny = os.rowH * nr;
        if (Math.abs(nx - fx) > reach || Math.abs(ny - fy) > reach) continue;
        const cellx = Math.floor(nx / os.chunkSpan);
        const celly = Math.floor(ny / os.chunkSpan);
        const nchunk = loaded.get(`${cellx},${celly}`);
        if (!nchunk) continue;
        const nidx = nchunk.byAxial.get((nq + 32768) * 65536 + (nr + 32768));
        if (nidx === undefined) continue;
        const nid = nchunk.entry.firstNode + nidx;
        if (nid <= id || isWorldNodeBlocked(os, nid)) continue;
        const d = distToSegment(fx, fy, x, y, nx, ny);
        if (d >= bestDist) continue;
        bestDist = d;
        const cut = (curMask & (1 << bit)) === 0;
        best = {
          type: "edge",
          nodeType: "world",
          status: cut ? "cut" : "auto",
          manual: false,
          a: id,
          b: nid,
          aKey: `h:${q}:${r}`,
          bKey: `h:${nq}:${nr}`,
          x1: x,
          y1: y,
          x2: nx,
          y2: ny,
          length: Math.hypot(nx - x, ny - y),
          color: cut ? "#ff8f8f" : "#9fe0d1",
          dist: d,
        };
      }
    }
  }
  for (const seg of state.manualEdgeSegments || []) {
    const d = distToSegment(fx, fy, seg.x1, seg.y1, seg.x2, seg.y2);
    if (d > bestDist) continue;
    if (d === bestDist && best && !best.manual) {
      // prefer manual links on ties
    } else if (d >= bestDist) continue;
    bestDist = d;
    best = {
      type: "edge",
      nodeType: "world",
      status: "manual",
      manual: true,
      a: seg.a,
      b: seg.b,
      aKey: seg.aKey,
      bKey: seg.bKey,
      x1: seg.x1,
      y1: seg.y1,
      x2: seg.x2,
      y2: seg.y2,
      length: Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1),
      color: "#ffd36b",
      dist: d,
    };
  }
  return best;
}

function pickCaveNodeWorld(fx, fy, maxDist, opts = {}) {
  const cave = state.cave;
  const spatial = ensureCaveSpatial();
  if (!cave || !spatial) return null;
  const origin = state.origin;
  const S = spatial.S;
  const layer = opts.layer != null ? opts.layer : null;
  const includeBlocked = Boolean(opts.includeBlocked);
  const layered = isLayeredCave();
  const ov = state.osnav.caveOverlay(cave.entry);
  const minFx = Math.floor((fx - maxDist) / S);
  const maxFx = Math.floor((fx + maxDist) / S);
  const minFy = Math.floor((fy - maxDist) / S);
  const maxFy = Math.floor((fy + maxDist) / S);
  let best = null;
  let bestDist = maxDist;
  for (let by = minFy; by <= maxFy; by++) {
    for (let bx = minFx; bx <= maxFx; bx++) {
      const bucket = spatial.buckets.get(`${bx},${by}`);
      if (!bucket) continue;
      for (const i of bucket) {
        if (layered && layer != null && caveLayerOf(i) !== layer) continue;
        const blocked = ov.blocked.has(i);
        if (blocked && !includeBlocked) continue;
        const x = cave.xs[i] - origin.x;
        const y = cave.ys[i] - origin.y;
        if (Math.abs(x - fx) > bestDist || Math.abs(y - fy) > bestDist) continue;
        const d = Math.hypot(x - fx, y - fy);
        if (d > bestDist) continue;
        bestDist = d;
        const key = caveNodeKeyAt(i);
        const li = caveLayerOf(i);
        best = {
          type: "node",
          nodeType: "cave",
          id: i,
          key,
          x,
          y,
          frameX: x,
          frameY: y,
          rawX: cave.xs[i],
          rawY: cave.ys[i],
          rawZ: cave.zs[i],
          z: cave.zs[i],
          layer: li,
          status: blocked ? "blocked" : "live",
          reason: blocked ? caveBlockedReason(key, li, x, y) : null,
          manual: false,
          color: blocked ? "#ff8f8f" : "#9fe0d1",
          dist: d,
        };
      }
    }
  }
  for (let mi = 0; mi < ov.manualNodes.length; mi++) {
    const m = ov.manualNodes[mi];
    const idx = cave.count + mi;
    if (layered && layer != null && m.layer !== layer) continue;
    const x = m.x - origin.x;
    const y = m.y - origin.y;
    if (Math.abs(x - fx) > bestDist || Math.abs(y - fy) > bestDist) continue;
    const d = Math.hypot(x - fx, y - fy);
    if (d > bestDist) continue;
    bestDist = d;
    best = {
      type: "node",
      nodeType: "cave",
      id: idx,
      key: m.id,
      x,
      y,
      frameX: x,
      frameY: y,
      rawX: m.x,
      rawY: m.y,
      rawZ: m.z,
      z: m.z,
      layer: m.layer,
      status: "live",
      reason: null,
      manual: true,
      color: "#ffd36b",
      dist: d,
    };
  }
  return best;
}

function pickCaveEdgeWorld(fx, fy, maxDist, opts = {}) {
  const cave = state.cave;
  const spatial = ensureCaveSpatial();
  if (!cave || !spatial) return null;
  const origin = state.origin;
  const S = spatial.S;
  const layer = opts.layer != null ? opts.layer : null;
  const layered = isLayeredCave();
  const ov = state.osnav.caveOverlay(cave.entry);
  const reach = maxDist + 3;
  const minFx = Math.floor((fx - reach) / S);
  const maxFx = Math.floor((fx + reach) / S);
  const minFy = Math.floor((fy - reach) / S);
  const maxFy = Math.floor((fy + reach) / S);
  let best = null;
  let bestDist = maxDist;
  for (let by = minFy; by <= maxFy; by++) {
    for (let bx = minFx; bx <= maxFx; bx++) {
      const bucket = spatial.buckets.get(`${bx},${by}`);
      if (!bucket) continue;
      for (const i of bucket) {
        if (ov.blocked.has(i)) continue;
        if (layered && layer != null && caveLayerOf(i) !== layer) continue;
        const x1 = cave.xs[i] - origin.x;
        const y1 = cave.ys[i] - origin.y;
        if (Math.abs(x1 - fx) > reach || Math.abs(y1 - fy) > reach) continue;
        for (let k = cave.offsets[i]; k < cave.offsets[i + 1]; k++) {
          const j = cave.targets[k];
          if (j <= i) continue;
          if (ov.blocked.has(j)) continue;
          if (layered && layer != null && caveLayerOf(j) !== layer) continue;
          const cut = ov.removed.has(cavePairKey(i, j));
          const x2 = cave.xs[j] - origin.x;
          const y2 = cave.ys[j] - origin.y;
          const d = distToSegment(fx, fy, x1, y1, x2, y2);
          if (d >= bestDist) continue;
          bestDist = d;
          best = {
            type: "edge",
            nodeType: "cave",
            status: cut ? "cut" : "auto",
            manual: false,
            a: i,
            b: j,
            x1,
            y1,
            x2,
            y2,
            length: Math.hypot(x2 - x1, y2 - y1, cave.zs[j] - cave.zs[i]),
            layer: caveLayerOf(i),
            color: cut ? "#ff8f8f" : "#9fe0d1",
            dist: d,
          };
        }
      }
    }
  }
  for (const [a, b] of ov.manualEdges) {
    if (a < cave.count && ov.blocked.has(a)) continue;
    if (b < cave.count && ov.blocked.has(b)) continue;
    const la = caveLayerOf(a);
    const lb = caveLayerOf(b);
    if (layered && layer != null && (la !== layer || lb !== layer)) continue;
    const pa = caveFramePos(a);
    const pb = caveFramePos(b);
    if (!pa || !pb) continue;
    const d = distToSegment(fx, fy, pa.x, pa.y, pb.x, pb.y);
    if (d > bestDist) continue;
    bestDist = d;
    best = {
      type: "edge",
      nodeType: "cave",
      status: "manual",
      manual: true,
      a,
      b,
      x1: pa.x,
      y1: pa.y,
      x2: pb.x,
      y2: pb.y,
      length: Math.hypot(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z),
      layer: la,
      color: "#ffd36b",
      dist: d,
    };
  }
  return best;
}

function pickCaveTeleportStop(fx, fy, maxDist) {
  const net = activeCaveTeleportNetwork();
  if (!net) return null;
  const origin = state.origin;
  let best = null;
  let bestDist = maxDist;
  for (const stop of net.stops) {
    const x = stop.x - origin.x;
    const y = stop.y - origin.y;
    const d = Math.hypot(x - fx, y - fy);
    if (d > bestDist) continue;
    bestDist = d;
    const region = state.osnav?.caveEntry(state.map.caveId)?.region ?? state.manifest?.regionId ?? 0;
    best = {
      type: "teleport",
      nodeType: "cave",
      kind: "teleport",
      caveId: state.map.caveId,
      cityId: String(stop.id),
      id: stop.id,
      name: stop.name,
      region,
      x,
      y,
      frameX: x,
      frameY: y,
      rawX: stop.x,
      rawY: stop.y,
      rawZ: stop.z ?? 0,
      z: stop.z ?? 0,
      dist: d,
    };
  }
  return best;
}

function pickTeleportCity(fx, fy, maxDist) {
  let best = null;
  let bestDist = maxDist;
  const stops = [];
  if (state.show.teleports) stops.push(...TELEPORT_CITIES);
  if (state.show.ferries) stops.push(...FERRY_STOPS);
  for (const city of stops) {
    const d = Math.hypot(city.x - fx, city.y - fy);
    if (d > bestDist) continue;
    bestDist = d;
    best = {
      type: "teleport",
      kind: city.kind === "ferry" ? "ferry" : "teleport",
      cityId: city.id,
      name: city.name,
      region: city.region,
      x: city.x,
      y: city.y,
      frameX: city.x,
      frameY: city.y,
      z: city.z,
      dist: d,
    };
  }
  return best;
}

function worldNodeDegree(os, hit) {
  if (hit.manual) {
    let n = 0;
    for (const other of os.manualEdgeAdj?.get(hit.id) || []) if (!isWorldNodeBlocked(os, other)) n++;
    return n;
  }
  let n = 0;
  const mask = hit.chunk.masks[hit.idx] & ~(os.removedBits.get(hit.id) || 0);
  for (let bit = 0; bit < 6; bit++) {
    if ((mask & (1 << bit)) === 0) continue;
    const [dq, dr] = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]][bit];
    const nq = hit.q + dq;
    const nr = hit.r + dr;
    const nx = os.spacing * (nq + nr / 2);
    const ny = os.rowH * nr;
    const nchunk = state.loadedWorldChunks.get(
      `${Math.floor(nx / os.chunkSpan)},${Math.floor(ny / os.chunkSpan)}`
    );
    if (!nchunk) continue;
    const nidx = nchunk.byAxial.get((nq + 32768) * 65536 + (nr + 32768));
    if (nidx === undefined) continue;
    const nid = nchunk.entry.firstNode + nidx;
    if (!isWorldNodeBlocked(os, nid)) n++;
  }
  for (const other of os.manualEdgeAdj?.get(hit.id) || []) {
    if (!isWorldNodeBlocked(os, other)) n++;
  }
  return n;
}

function edgeCutByOp(aKey, bKey) {
  return state.ops.some((op) => op.op === "blockEdge" && samePair(op.a, op.b, aKey, bKey));
}

function pickCrossMapPortal(fx, fy, maxDist) {
  if (!state.map) return null;
  let best = null;
  let bestDist = maxDist;
  for (const portal of activeCrossMapPortals()) {
    const pt = portalMarkerPoint(portal);
    if (!pt) continue;
    const d = Math.hypot(pt.x - fx, pt.y - fy);
    if (d > bestDist) continue;
    bestDist = d;
    best = {
      type: "portal",
      kind: "portal",
      nodeType: state.map.kind,
      portalId: portal.id,
      label: portal.label,
      mapId: portal.from.map,
      toMapId: portal.to.map,
      from: portal.from,
      to: portal.to,
      x: pt.x,
      y: pt.y,
      frameX: pt.x,
      frameY: pt.y,
      dist: d,
    };
  }
  return best;
}

function pickMeshCutOpAt(fx, fy, maxDist) {
  const layeredCave = state.map?.kind === "cave" && isLayeredCave();
  let best = null;
  let bestD = maxDist;
  for (const op of state.ops) {
    if (op.op !== "cutPortal" || !Array.isArray(op.points) || op.points.length < 2) continue;
    if (layeredCave && Number.isInteger(op.layer) && op.layer !== state.floorIndex) continue;
    const a = op.points[0];
    const b = op.points[1];
    const d = distToSegment(fx, fy, a[0], a[1], b[0], b[1]);
    if (d > bestD) continue;
    bestD = d;
    best = {
      type: "meshPortal",
      nodeType: state.map.kind === "cave" ? "cave" : "world",
      cut: true,
      op,
      layer: Number.isInteger(op.layer) ? op.layer : 0,
      x1: a[0], y1: a[1], x2: b[0], y2: b[1],
      x: (a[0] + b[0]) / 2,
      y: (a[1] + b[1]) / 2,
      length: Math.hypot(b[0] - a[0], b[1] - a[1]),
      dist: d,
    };
  }
  return best;
}

function pickMeshPortalAt(fx, fy, maxDist) {
  const os = state.osnav;
  if (!os) return null;
  if (state.map?.kind === "cave") {
    const cave = state.cave;
    if (!cave) return null;
    const origin = state.origin;
    const rawCx = fx + origin.x;
    const rawCy = fy + origin.y;
    const pad = maxDist + 2;
    const cells = meshCaveCellsInBox(cave, rawCx - pad, rawCy - pad, rawCx + pad, rawCy + pad);
    const layered = isLayeredCave();
    const activeLayer = layered ? state.floorIndex : null;
    const seen = new Set();
    let best = null;
    let bestD = maxDist;
    for (const i of cells) {
      if (activeLayer != null && cave.layer[i] !== activeLayer) continue;
      for (let k = cave.cellOffsets[i]; k < cave.cellOffsets[i + 1]; k++) {
        const inc = cave.cellInc[k];
        const pidx = inc >> 1;
        if (seen.has(pidx)) continue;
        seen.add(pidx);
        if (cave.isStairPortal[pidx]) continue;
        const nb = (inc & 1) ? cave.pa[pidx] : cave.pb[pidx];
        if (cave.layer[nb] !== cave.layer[i]) continue;
        const lr = os._cavePortalLRLocal(cave, i, nb);
        const x1 = lr.left.x - origin.x;
        const y1 = lr.left.y - origin.y;
        const x2 = lr.right.x - origin.x;
        const y2 = lr.right.y - origin.y;
        const d = distToSegment(fx, fy, x1, y1, x2, y2);
        if (d > bestD) continue;
        bestD = d;
        best = {
          type: "meshPortal",
          nodeType: "cave",
          cut: false,
          portal: pidx,
          a: i,
          b: nb,
          layer: cave.layer[i],
          x1, y1, x2, y2,
          x: (x1 + x2) / 2,
          y: (y1 + y2) / 2,
          length: Math.hypot(x2 - x1, y2 - y1),
          dist: d,
        };
      }
    }
    return best;
  }
  const w = os.world;
  if (!w) return null;
  const pad = maxDist + 2;
  const cells = meshCellsInBoxCSR(w, fx - pad, fy - pad, fx + pad, fy + pad);
  const seen = new Set();
  let best = null;
  let bestD = maxDist;
  for (const i of cells) {
    for (let k = w.cellOffsets[i]; k < w.cellOffsets[i + 1]; k++) {
      const inc = w.cellInc[k];
      const pidx = inc >> 1;
      if (seen.has(pidx)) continue;
      seen.add(pidx);
      const nb = (inc & 1) ? w.pa[pidx] : w.pb[pidx];
      const lr = os._portalLRWorld(i, nb);
      const d = distToSegment(fx, fy, lr.left.x, lr.left.y, lr.right.x, lr.right.y);
      if (d > bestD) continue;
      bestD = d;
      best = {
        type: "meshPortal",
        nodeType: "world",
        cut: false,
        portal: pidx,
        a: i,
        b: nb,
        layer: 0,
        x1: lr.left.x, y1: lr.left.y, x2: lr.right.x, y2: lr.right.y,
        x: (lr.left.x + lr.right.x) / 2,
        y: (lr.left.y + lr.right.y) / 2,
        length: Math.hypot(lr.right.x - lr.left.x, lr.right.y - lr.left.y),
        dist: d,
      };
    }
  }
  return best;
}

function pickMeshManualNode(fx, fy, maxDist, layer = null) {
  const isCave = state.map?.kind === "cave";
  const nodes = isCave ? state.cave?.manual?.nodes || [] : state.osnav?.manual?.nodes || [];
  const origin = state.origin;
  let best = null;
  let bestDist = maxDist;
  for (const n of nodes) {
    const nLayer = isCave && Number.isInteger(n.layer) ? n.layer : 0;
    if (isCave && layer != null && nLayer !== layer) continue;
    const x = isCave ? n.x - origin.x : n.x;
    const y = isCave ? n.y - origin.y : n.y;
    if (Math.abs(x - fx) > bestDist || Math.abs(y - fy) > bestDist) continue;
    const d = Math.hypot(x - fx, y - fy);
    if (d > bestDist) continue;
    bestDist = d;
    best = {
      id: String(n.id),
      key: String(n.id),
      x,
      y,
      z: isCave ? Number(n.z) || 0 : 0,
      layer: nLayer,
      dist: d,
    };
  }
  return best;
}

function computeMeshHoverAt(pt) {
  const os = state.osnav;
  const p = makeProjector();
  const fx = p.wx(pt.x);
  const fy = p.wy(pt.y);
  const zoom = state.view.zoom;
  const nodeMax = Math.max(1, 9 / zoom);
  const markerMax = Math.max(6, 7 / zoom);
  const tool = state.tool;
  const edgeMax = Math.max(6, 6.5 / zoom);
  if (tool === "link") {
    const layer = state.map.kind === "cave" && isLayeredCave() ? state.floorIndex : null;
    const manual = pickMeshManualNode(fx, fy, nodeMax, layer);
    if (manual) {
      return {
        type: "node",
        nodeType: "mesh",
        id: manual.id,
        key: manual.key,
        x: manual.x,
        y: manual.y,
        frameX: manual.x,
        frameY: manual.y,
        layer: manual.layer,
        status: "live",
        manual: true,
        color: "#ffd36b",
        dist: manual.dist,
      };
    }
  }
  if (tool === "cut") {
    const cutOp = pickMeshCutOpAt(fx, fy, edgeMax);
    if (cutOp) return cutOp;
    const live = pickMeshPortalAt(fx, fy, edgeMax);
    if (live) return live;
  }
  if (state.map.kind === "cave") {
    const layer = isLayeredCave() ? state.floorIndex : null;
    if (tool === "inspect") {
      const stop = pickCaveTeleportStop(fx, fy, markerMax);
      if (stop) return stop;
      const portal = pickCrossMapPortal(fx, fy, markerMax);
      if (portal) return portal;
    }
    const ox = state.origin.x;
    const oy = state.origin.y;
    const hit = os._caveNearest(
      state.cave,
      { x: fx + ox, y: fy + oy, z: 0 },
      nodeMax,
      { ignoreZ: true, layer }
    );
    if (!hit) return null;
    const cave = state.cave;
    return {
      type: "cell",
      nodeType: "cave",
      id: hit.id,
      cellId: hit.id,
      x: fx,
      y: fy,
      frameX: hit.x - ox,
      frameY: hit.y - oy,
      frameX0: cave.x0[hit.id] - ox,
      frameY0: cave.y0[hit.id] - oy,
      frameX1: cave.x1[hit.id] - ox,
      frameY1: cave.y1[hit.id] - oy,
      rawX: hit.x,
      rawY: hit.y,
      rawZ: hit.z,
      z: hit.z,
      layer: hit.layer,
      degree: cave.cellOffsets[hit.id + 1] - cave.cellOffsets[hit.id],
      status: "live",
      color: "#9fe0d1",
      dist: hit.dist,
    };
  }
  if (tool === "inspect") {
    if (state.show.teleports || state.show.ferries) {
      const city = pickTeleportCity(fx, fy, markerMax);
      if (city) return city;
    }
    const portal = pickCrossMapPortal(fx, fy, markerMax);
    if (portal) return portal;
  }
  if (!os.world) return null;
  const hit = os._nearestWorld(fx, fy, nodeMax);
  if (!hit) return null;
  const w = os.world;
  const cs = w.cs;
  return {
    type: "cell",
    nodeType: "world",
    id: hit.cell,
    cellId: hit.cell,
    x: hit.x,
    y: hit.y,
    frameX: hit.x,
    frameY: hit.y,
    frameX0: w.x0[hit.cell] * cs,
    frameY0: w.y0[hit.cell] * cs,
    frameX1: w.x1[hit.cell] * cs,
    frameY1: w.y1[hit.cell] * cs,
    layer: 0,
    degree: w.cellOffsets[hit.cell + 1] - w.cellOffsets[hit.cell],
    status: "live",
    color: "#9fe0d1",
    dist: hit.dist,
  };
}

function computeHoverAt(pt) {
  if (!state.osnav || !state.manifest || !state.map) return null;
  return computeMeshHoverAt(pt);
  const p = makeProjector();
  const fx = p.wx(pt.x);
  const fy = p.wy(pt.y);
  const zoom = state.view.zoom;
  const nodeMax = Math.max(8, 9 / zoom);
  const edgeMax = Math.max(6.5, 6.5 / zoom);
  const markerMax = Math.max(6, 7 / zoom);
  const tool = state.tool;
  if (state.map.kind === "cave") {
    const layer = isLayeredCave() ? state.floorIndex : null;
    if (tool === "inspect") {
      const node = pickCaveNodeWorld(fx, fy, nodeMax, { layer, includeBlocked: true });
      const edge = pickCaveEdgeWorld(fx, fy, edgeMax, { layer });
      let chosen = node && edge ? (node.dist <= edge.dist + 1e-6 ? node : edge) : node || edge;
      const stop = pickCaveTeleportStop(fx, fy, markerMax);
      if (stop && (!chosen || stop.dist < chosen.dist - 0.01)) chosen = stop;
      const portal = pickCrossMapPortal(fx, fy, markerMax);
      if (portal && (!chosen || portal.dist <= chosen.dist + 1e-6)) chosen = portal;
      return chosen;
    }
    if (tool === "cut") return pickCaveEdgeWorld(fx, fy, edgeMax, { layer });
    if (tool === "link") return pickCaveNodeWorld(fx, fy, nodeMax, { layer, includeBlocked: false });
    if (tool === "blockDot") return pickCaveNodeWorld(fx, fy, nodeMax, { layer, includeBlocked: true });
    if (tool === "A" || tool === "B") return pickCaveNodeWorld(fx, fy, nodeMax, { layer, includeBlocked: false });
    return null;
  }
  const os = state.osnav;
  if (tool === "inspect") {
    const node = pickWorldNodeWorld(os, fx, fy, nodeMax, { includeBlocked: true, includeManual: true });
    const edge = pickWorldEdgeWorld(os, fx, fy, edgeMax);
    let chosen = node && edge ? (node.dist <= edge.dist + 1e-6 ? node : edge) : node || edge;
    if (state.show.teleports || state.show.ferries) {
      const city = pickTeleportCity(fx, fy, markerMax);
      if (city && (!chosen || city.dist < chosen.dist - 0.01)) chosen = city;
    }
    const portal = pickCrossMapPortal(fx, fy, markerMax);
    if (portal && (!chosen || portal.dist <= chosen.dist + 1e-6)) chosen = portal;
    return chosen;
  }
  if (tool === "cut") return pickWorldEdgeWorld(os, fx, fy, edgeMax);
  if (tool === "link") {
    return pickWorldNodeWorld(os, fx, fy, nodeMax, { includeBlocked: false, includeManual: true, liveOnly: true });
  }
  if (tool === "blockDot") {
    return pickWorldNodeWorld(os, fx, fy, nodeMax, { includeBlocked: true, includeManual: true });
  }
  if (tool === "A" || tool === "B") {
    return pickWorldNodeWorld(os, fx, fy, nodeMax, { includeBlocked: false, includeManual: true });
  }
  return null;
}

function renderTooltip() {
  const h = state.hover;
  if (!h || !state.pointer) {
    el.tooltip.hidden = true;
    return;
  }
  const parts = [];
  const title = (color, text) => {
    const d = document.createElement("div");
    d.className = "tooltip-title";
    const dot = document.createElement("span");
    dot.className = "tip-dot";
    dot.style.background = color;
    const b = document.createElement("b");
    b.textContent = text;
    b.style.color = "var(--text)";
    d.append(dot, b);
    parts.push(d);
  };
  const row = (label, value) => {
    const d = document.createElement("div");
    const span = document.createElement("span");
    span.style.color = "var(--muted)";
    span.textContent = `${label} `;
    const b = document.createElement("b");
    b.textContent = value;
    b.style.color = "var(--text)";
    b.style.fontWeight = "600";
    d.append(span, b);
    parts.push(d);
  };
  const note = (text) => {
    const d = document.createElement("div");
    d.style.color = "var(--muted)";
    d.style.marginTop = "2px";
    d.textContent = text;
    parts.push(d);
  };

  if (h.type === "meshPortal") {
    const floor = h.nodeType === "cave" && isLayeredCave() ? ` · ${floorLabel(h.layer)}` : "";
    if (h.cut) {
      title("#ff8f8f", `Cut portal${floor}`);
      row("length", `${Number(h.length).toFixed(1)} m`);
      note("Cut by a human fix — click with Cut link (E) to restore.");
    } else {
      title("#ffd36b", `Mesh portal${floor}`);
      row("length", `${Number(h.length).toFixed(1)} m`);
      note("Click with Cut link (E) to cut this portal.");
    }
    return;
  }
  if (h.type === "cell") {
    if (h.nodeType === "world") {
      title("#9fe0d1", `Mesh cell #${h.id}`);
      row("bounds", `${h.frameX0.toFixed(0)}, ${h.frameY0.toFixed(0)} → ${h.frameX1.toFixed(0)}, ${h.frameY1.toFixed(0)}`);
      row("portals", `${h.degree}`);
      note("Rectangular cell — click with A/B to route from any free point inside it.");
    } else {
      const floor = isLayeredCave() ? ` · ${floorLabel(h.layer)}` : "";
      title("#9fe0d1", `Cave mesh cell #${h.id}${floor}`);
      row("bounds", `${h.frameX0.toFixed(0)}, ${h.frameY0.toFixed(0)} → ${h.frameX1.toFixed(0)}, ${h.frameY1.toFixed(0)}`);
      row("z", `${Number(h.rawZ || 0).toFixed(1)} m`);
      row("portals", `${h.degree}`);
      note("Rectangular cave cell — A/B snaps to terrain height at the click.");
    }
    return;
  }
  if (h.type === "node" && h.nodeType === "mesh") {
    title("#ffd36b", `Fix point ${h.key}`);
    row("position", `${h.x.toFixed(1)}, ${h.y.toFixed(1)}`);
    if (state.pendingNode && state.pendingNode.key !== h.key) {
      note("Click to link with the pending point.");
    } else {
      note("Manual fix point — click with Link free points (L) to start or continue a link.");
    }
  } else if (h.type === "node") {
    if (h.nodeType === "world") {
      if (h.status === "live") {
        title(h.manual ? "#ffd36b" : "#9fe0d1", h.manual ? `Fix dot ${h.key}` : `Auto dot ${h.key}`);
        row("position", `${h.x.toFixed(1)}, ${h.y.toFixed(1)}`);
        row("links", `${worldNodeDegree(state.osnav, h)} live`);
        if (h.manual) note("Manual fix dot — click with Block dot to remove this fix.");
        if (state.pendingNode && state.pendingNode.key !== h.key) {
          note("Click to link with the pending dot.");
        }
      } else {
        title("#ff8f8f", `Blocked dot ${h.key}`);
        row("position", `${h.x.toFixed(1)}, ${h.y.toFixed(1)}`);
        const r = h.reason;
        if (r?.kind === "blockNode") note("Hidden by a single-dot fix — click with Block dot to restore.");
        else if (r?.kind === "blockArea") {
          note(`Inside a cleared area (r ${Number(r.op.radius).toFixed(0)} m) — remove that area fix to restore.`);
        } else if (r?.kind === "obstacle") {
          note("Inside a fixed obstacle — remove that obstacle fix to restore.");
        } else note("Blocked by a human fix.");
      }
    } else {
      const floor = isLayeredCave() ? ` · ${floorLabel(h.layer)}` : "";
      const degree = state.cave ? state.osnav.caveNeighbors(state.cave, h.id).length : 0;
      if (h.status === "blocked") {
        title("#ff8f8f", `Blocked cave dot ${formatNodeRef(h.key)}${floor}`);
        row("position", `${h.x.toFixed(1)}, ${h.y.toFixed(1)} · z ${h.z.toFixed(1)} m`);
        const r = h.reason;
        if (r?.kind === "blockNode") note("Hidden by a single-dot fix — click with Block dot to restore.");
        else if (r?.kind === "blockArea") {
          note(`Inside a cleared area (r ${Number(r.op.radius).toFixed(0)} m) — remove that area fix to restore.`);
        } else if (r?.kind === "obstacle") {
          note("Inside a fixed obstacle — remove that obstacle fix to restore.");
        } else note("Blocked by a human fix.");
      } else if (h.manual) {
        title("#ffd36b", `Fix dot ${h.key}${floor}`);
        row("position", `${h.x.toFixed(1)}, ${h.y.toFixed(1)} · z ${h.z.toFixed(1)} m`);
        row("raw", `${h.rawX.toFixed(1)}, ${h.rawY.toFixed(1)}, ${h.rawZ.toFixed(1)}`);
        row("links", `${degree} live`);
        note("Manual fix dot — click with Block dot to remove this fix.");
        if (state.pendingNode && state.pendingNode.key !== h.key) note("Click to link with the pending dot.");
      } else {
        title("#9fe0d1", `Cave dot #${h.id}${floor}`);
        row("position", `${h.x.toFixed(1)}, ${h.y.toFixed(1)} · z ${h.z.toFixed(1)} m`);
        row("raw", `${h.rawX.toFixed(1)}, ${h.rawY.toFixed(1)}, ${h.rawZ.toFixed(1)}`);
        row("links", `${degree} live`);
        if (state.pendingNode && state.pendingNode.key !== h.key) note("Click to link with the pending dot.");
      }
    }
  } else if (h.type === "edge") {
    if (h.nodeType === "world") {
      if (h.manual) {
        title("#ffd36b", h.manual ? "Fix link" : "Hex link");
        row("length", `${h.length.toFixed(1)} m`);
        row("ends", `${formatNodeRef(h.aKey)} ↔ ${formatNodeRef(h.bKey)}`);
        note("Forced by hand — click with Cut link (E) to remove this fix link.");
      } else if (h.status === "cut") {
        title("#ff8f8f", "Cut link");
        row("length", `${h.length.toFixed(1)} m`);
        row("ends", `${formatNodeRef(h.aKey)} ↔ ${formatNodeRef(h.bKey)}`);
        if (edgeCutByOp(h.aKey, h.bKey)) {
          note("Hidden by a cut fix — click with Cut link (E) to restore.");
        } else {
          note("Cut by a fixed obstacle or cleared area — remove that fix to restore.");
        }
      } else {
        title("#9fe0d1", "Hex link");
        row("length", `${h.length.toFixed(1)} m`);
        row("ends", `${formatNodeRef(h.aKey)} ↔ ${formatNodeRef(h.bKey)}`);
        note("Click with Cut link (E) to cut this link.");
      }
    } else {
      const floor = isLayeredCave() && h.layer != null ? ` · ${floorLabel(h.layer)}` : "";
      if (h.manual) {
        title("#ffd36b", "Fix link");
        row("length", `${h.length.toFixed(1)} m`);
        row("ends", `${formatNodeRef(caveNodeKeyAt(h.a))} ↔ ${formatNodeRef(caveNodeKeyAt(h.b))}`);
        note("Forced by hand — click with Cut link (E) to remove this fix link.");
      } else if (h.status === "cut") {
        title("#ff8f8f", `Cut link${floor}`);
        row("length", `${h.length.toFixed(1)} m`);
        row("ends", `${formatNodeRef(caveNodeKeyAt(h.a))} ↔ ${formatNodeRef(caveNodeKeyAt(h.b))}`);
        note("Hidden by a cut or obstacle fix — click with Cut link (E) to restore a cut fix.");
      } else {
        title("#9fe0d1", `Cave link${floor}`);
        row("length", `${h.length.toFixed(1)} m`);
        row("ends", `${formatNodeRef(caveNodeKeyAt(h.a))} ↔ ${formatNodeRef(caveNodeKeyAt(h.b))}`);
        note("Click with Cut link (E) to cut this link.");
      }
    }
  } else if (h.type === "teleport") {
    const isCave = h.nodeType === "cave";
    const isFerry = h.kind === "ferry";
    if (isCave) {
      const caveName = state.manifest?.dungeonName || state.map.label || "Cave";
      title("#b3a2ec", `${caveName} pad ${h.name}`);
      row("cave", `${caveName} · region ${h.region}`);
      row("raw", `${h.rawX.toFixed(1)}, ${h.rawY.toFixed(1)} · z ${Number(h.rawZ || 0).toFixed(1)} m`);
      const links = caveStopLinks(h.caveId, h.id).map((c) => c.name);
      if (links.length) row("teleports to", links.join(", "));
      note("Web-only simulated cave floor-pad teleport — not stored in .osnav.");
    } else {
      title(isFerry ? "#7fb4ff" : "#b3a2ec", `${h.name} ${isFerry ? "ferry" : "teleport"}`);
      row("region", `${h.region}`);
      row("frame", `${h.x.toFixed(1)}, ${h.y.toFixed(1)} · z ${Number(h.z || 0).toFixed(1)} m`);
      const links = travelStopLinks(h.cityId).map((c) => c.name);
      if (links.length) row(isFerry ? "ferry links" : "teleports to", links.join(", "));
      note(isFerry
        ? "Web-only simulated ferry stop — not stored in .osnav."
        : "Web-only simulated city teleport point — not stored in .osnav.");
    }
  } else if (h.type === "portal") {
    const fromText = `${mapDisplayName(h.mapId)} · ${Number(h.from.x).toFixed(1)}, ${Number(h.from.y).toFixed(1)}${h.mapId === "world" ? "" : ` · z ${Number(h.from.z || 0).toFixed(1)} m`}`;
    const toText = `${mapDisplayName(h.toMapId)} · ${Number(h.to.x).toFixed(1)}, ${Number(h.to.y).toFixed(1)}${h.toMapId === "world" ? "" : ` · z ${Number(h.to.z || 0).toFixed(1)} m`}`;
    title("#ffba6c", h.label);
    row("from", fromText);
    row("to", toText);
    note("Web-only cross-map cave portal — routes chain it automatically.");
  }

  el.tooltip.replaceChildren(...parts);
  el.tooltip.hidden = false;
  const pt = state.pointer;
  const stageRect = el.stage.getBoundingClientRect();
  const tw = el.tooltip.offsetWidth;
  const th = el.tooltip.offsetHeight;
  let left = pt.x + 16;
  let top = pt.y + 16;
  if (left + tw > stageRect.width - 8) left = pt.x - tw - 14;
  if (top + th > stageRect.height - 8) top = pt.y - th - 12;
  el.tooltip.style.left = `${Math.max(8, left)}px`;
  el.tooltip.style.top = `${Math.max(8, top)}px`;
}

function refreshHover() {
  if (!state.pointer || state.pointer.inside === false || state.dragging?.moved) {
    state.hover = null;
    el.tooltip.hidden = true;
    return;
  }
  state.hover = computeHoverAt(state.pointer);
  renderTooltip();
}

function scheduleHover() {
  if (state.hoverQueued) return;
  state.hoverQueued = true;
  requestAnimationFrame(() => {
    state.hoverQueued = false;
    refreshHover();
    scheduleDraw();
  });
}

function updateCursorReadout(pt) {
  if (!el.cursorReadout) return;
  if (!pt || !state.manifest) {
    el.cursorReadout.textContent = "move over the map";
    return;
  }
  const p = makeProjector();
  const fx = p.wx(pt.x);
  const fy = p.wy(pt.y);
  el.cursorReadout.textContent = `x ${fx.toFixed(1)} · y ${fy.toFixed(1)}`;
}

function canvasPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function autoSnapRadius() {
  const worldPerPx = 1 / state.view.zoom;
  return Math.max(15, Math.min(120, worldPerPx * 38));
}

function zoomAtCenter(factor) {
  if (!state.manifest) return;
  state.view.zoom = Math.max(0.015, Math.min(30, state.view.zoom * factor));
  clampView();
  if (state.pointer) refreshHover();
  scheduleDraw();
}

function normalizedCaveKey(key, layer) {
  if (typeof key !== "string") return null;
  const m = /^f(\d+):(.*)$/.exec(key);
  if (m) return Number(m[1]) === layer ? m[2] : null;
  return key;
}

function opPairMatchesCave(op, aKey, bKey, layer) {
  if (!opMatchesLayer(op, layer)) return false;
  const a = normalizedCaveKey(op.a, layer);
  const b = normalizedCaveKey(op.b, layer);
  if (a == null || b == null) return false;
  return samePair(a, b, aKey, bKey);
}

async function handleClick(pt) {
  const clickStarted = performance.now();
  if (!state.osnav || !state.manifest || !state.map) return;
  const p = makeProjector();
  const fx = p.wx(pt.x);
  const fy = p.wy(pt.y);
  const W = mapWidth();
  const H = mapHeight();
  if (fx < 0 || fy < 0 || fx > W || fy > H) return;
  const tool = state.tool;
  if (tool === "inspect") return;
  {
    if (tool === "A" || tool === "B") {
      if (state.map.kind === "world") {
        const hit = await state.osnav.nearestWorld(fx, fy, autoSnapRadius());
        if (!hit) {
          toast("No world mesh cell close enough to the click.", 2500);
          return;
        }
        const marker = {
          frameX: hit.x,
          frameY: hit.y,
          mapId: state.map.id,
          mapLabel: mapDisplayName(state.map.id),
        };
        if (tool === "A") state.a = marker;
        else state.b = marker;
        await recomputeRoute(clickStarted);
        return;
      }
      const ox = state.origin.x;
      const oy = state.origin.y;
      const layer = isLayeredCave() ? state.floorIndex : null;
      const hit = state.osnav._caveNearest(
        state.cave,
        { x: fx + ox, y: fy + oy, z: 0 },
        autoSnapRadius(),
        { ignoreZ: true, layer }
      );
      if (!hit) {
        toast("No cave mesh cell close enough on this floor.", 2500);
        return;
      }
      const marker = {
        frameX: hit.x - ox,
        frameY: hit.y - oy,
        rawX: hit.x,
        rawY: hit.y,
        rawZ: hit.z,
        layer: hit.layer,
        layerLabel: isLayeredCave() ? floorLabel(hit.layer) : null,
        mapId: state.map.id,
        mapLabel: mapDisplayName(state.map.id),
      };
      if (tool === "A") state.a = marker;
      else state.b = marker;
      await recomputeRoute(clickStarted);
      return;
    }
    if (tool === "addDot") {
      await pushFixOp({ op: "addNode", id: nextOpId("m"), x: round2(fx), y: round2(fy) });
      return;
    }
    if (tool === "cut") {
      const edgeMax = Math.max(6, 6.5 / state.view.zoom);
      const cutOp = pickMeshCutOpAt(fx, fy, edgeMax);
      if (cutOp) {
        setActiveOps(state.ops.filter((o) => o !== cutOp.op));
        state.pendingNode = null;
        state.fixStats = null;
        renderFixInfo(null, "Baking fixes in Go…");
        scheduleDraw();
        await applyFixes();
        toast("Mesh portal restored.", 2200);
        return;
      }
      const hit = pickMeshPortalAt(fx, fy, edgeMax);
      if (!hit) {
        toast("Click a mesh portal (gold boundary) to cut it, or a cut portal to restore.", 2600);
        return;
      }
      await pushFixOp({
        op: "cutPortal",
        points: [
          [round2(hit.x1), round2(hit.y1)],
          [round2(hit.x2), round2(hit.y2)],
        ],
      });
      return;
    }
    if (tool === "link") {
      const ox = state.map.kind === "cave" ? state.origin.x : 0;
      const oy = state.map.kind === "cave" ? state.origin.y : 0;
      const linkLayer = state.map.kind === "cave" ? (isLayeredCave() ? state.floorIndex : 0) : null;
      let pt = null;
      const manual = pickMeshManualNode(fx, fy, Math.max(2.5, 12 / state.view.zoom), linkLayer);
      if (manual) {
        pt = { key: manual.key, x: manual.x, y: manual.y, layer: manual.layer, manual: true };
      } else if (state.map.kind === "world") {
        const hit = await state.osnav.nearestWorld(fx, fy, autoSnapRadius());
        if (!hit) {
          toast("Click a fix point or free world mesh cell to place a link point.", 2400);
          return;
        }
        const x = round2(hit.x);
        const y = round2(hit.y);
        pt = { key: `p:${x}:${y}`, x, y, layer: 0 };
      } else {
        const hit = state.osnav._caveNearest(
          state.cave,
          { x: fx + ox, y: fy + oy, z: 0 },
          autoSnapRadius(),
          { ignoreZ: true, layer: isLayeredCave() ? state.floorIndex : null }
        );
        if (!hit) {
          toast("Click a fix point or free cave mesh cell on this floor to place a link point.", 2400);
          return;
        }
        const x = round2(hit.x - ox);
        const y = round2(hit.y - oy);
        pt = { key: `p:${hit.layer}:${x}:${y}`, x, y, layer: hit.layer };
      }
      const prev = state.pendingNode;
      if (!prev) {
        state.pendingNode = { ...pt, layer: pt.layer };
        scheduleDraw();
        toast(`Link: ${formatNodeRef(pt.key)} selected — click another fix point or free point; Esc ends the chain.`, 2800);
        return;
      }
      if (prev.key === pt.key) {
        state.pendingNode = null;
        scheduleDraw();
        return;
      }
      state.pendingNode = null;
      const [a, b] = canonicalPair(prev.key, pt.key);
      await pushFixOp({ op: "addEdge", a, b });
      state.pendingNode = { ...pt, layer: pt.layer };
      scheduleDraw();
      return;
    }
    if (tool === "blockDot") {
      if (state.map.kind === "world") {
        const gx = Math.floor(fx / 2);
        const gy = Math.floor(fy / 2);
        const key = `m:${gx}:${gy}`;
        const idx = state.ops.findIndex((o) => o.op === "blockNode" && o.key === key);
        if (idx >= 0) {
          state.pendingNode = null;
          state.ops.splice(idx, 1);
          syncActiveOps();
          state.fixStats = null;
          renderFixInfo(null, "Baking fixes in Go…");
          scheduleDraw();
          await applyFixes();
          toast(`Mesh cell restored (${gx}, ${gy}).`, 2200);
          return;
        }
        const hit = state.osnav._nearestWorld(fx, fy, 0.01);
        if (!hit || hit.dist > 1e-6) {
          toast("Click a live mesh cell to block it (or a blocked cell fix to restore).", 2600);
          return;
        }
        await pushFixOp({ op: "blockNode", key });
        return;
      }
      const layer = isLayeredCave() ? state.floorIndex : 0;
      const gx = Math.floor(fx / 2);
      const gy = Math.floor(fy / 2);
      const key = `m:${layer}:${gx}:${gy}`;
      const idx = state.ops.findIndex((o) => o.op === "blockNode" && o.key === key && opMatchesLayer(o, layer));
      if (idx >= 0) {
        state.pendingNode = null;
        state.ops.splice(idx, 1);
        syncActiveOps();
        state.fixStats = null;
        renderFixInfo(null, "Baking fixes in Go…");
        scheduleDraw();
        await applyFixes();
        toast(`Cave mesh cell restored (${gx}, ${gy}).`, 2200);
        return;
      }
      const ox = state.origin.x;
      const oy = state.origin.y;
      const hit = state.osnav._caveNearest(
        state.cave,
        { x: fx + ox, y: fy + oy, z: 0 },
        0.01,
        { ignoreZ: true, layer: isLayeredCave() ? state.floorIndex : null }
      );
      if (!hit || hit.dist > 1e-6) {
        toast("Click a live cave mesh cell to block it (or a blocked cell fix to restore).", 2600);
        return;
      }
      await pushFixOp({ op: "blockNode", key });
      return;
    }
  }
  const isCave = state.map.kind === "cave";
  const layer = isCave ? (isLayeredCave() ? state.floorIndex : 0) : null;
  const pickLayer = isCave && isLayeredCave() ? state.floorIndex : null;

  const pickNode = (maxDist, opts = {}) => {
    if (isCave) {
      return pickCaveNodeWorld(fx, fy, maxDist, { layer: pickLayer, ...opts });
    }
    return pickWorldNodeWorld(state.osnav, fx, fy, maxDist, opts);
  };
  const pickEdge = (maxDist) => {
    if (isCave) return pickCaveEdgeWorld(fx, fy, maxDist, { layer: pickLayer });
    return pickWorldEdgeWorld(state.osnav, fx, fy, maxDist);
  };
  const refreshFixes = async (status = "Baking fixes in Go…") => {
    state.pendingNode = null;
    state.redoOps = [];
    state.fixStats = null;
    renderFixInfo(null, status);
    scheduleDraw();
    await applyFixes();
  };
  const keyForNode = (hit) => (isCave ? hit.key : hit.key);

  if (tool === "addDot") {
    const near = pickNode(1, { includeBlocked: false, includeManual: true });
    if (near) {
      toast("A live dot is already this close. Drop fix dots in gaps, or zoom in for finer placement.", 3000);
      return;
    }
    await pushFixOp({ op: "addNode", id: nextOpId("m"), x: round2(fx), y: round2(fy) });
    return;
  }
  if (tool === "clearArea") {
    const radius = Math.max(6, Math.min(40, Number(state.areaRadius) || 16));
    await pushFixOp({ op: "blockArea", id: nextOpId("a"), x: round2(fx), y: round2(fy), radius });
    return;
  }
  if (tool === "obstacle" || tool === "openArea") {
    const draft = state.polyDraft;
    const x = round2(fx);
    const y = round2(fy);
    if (draft.length >= 3) {
      const first = draft[0];
      if (Math.hypot(p.sx(first[0]) - pt.x, p.sy(first[1]) - pt.y) <= 12) {
        await finishPolygonTool(tool);
        return;
      }
    }
    const last = draft[draft.length - 1];
    if (last && Math.hypot(last[0] - x, last[1] - y) < 0.5) return;
    draft.push([x, y]);
    scheduleDraw();
    return;
  }
  if (tool === "A" || tool === "B") {
    if (isCave) {
      const hit = pickCaveNodeWorld(fx, fy, autoSnapRadius(), {
        layer: pickLayer,
        includeBlocked: false,
      });
      if (!hit) {
        toast("No cave dot close enough on this floor.", 2500);
        return;
      }
      const markerLayer = hit.layer != null ? hit.layer : pickLayer != null ? pickLayer : 0;
      const marker = {
        frameX: hit.x,
        frameY: hit.y,
        rawX: hit.rawX,
        rawY: hit.rawY,
        rawZ: hit.rawZ,
        layer: markerLayer,
        layerLabel: isLayeredCave() ? floorLabel(markerLayer) : null,
        mapId: state.map.id,
        mapLabel: mapDisplayName(state.map.id),
      };
      if (tool === "A") state.a = marker;
      else state.b = marker;
      await recomputeRoute(clickStarted);
      return;
    }
    const hit = await state.osnav.nearestWorld(fx, fy, autoSnapRadius());
    if (!hit) {
      toast("No world dot close enough to the click.", 2500);
      return;
    }
    const marker = {
      frameX: hit.x,
      frameY: hit.y,
      mapId: state.map.id,
      mapLabel: mapDisplayName(state.map.id),
    };
    if (tool === "A") state.a = marker;
    else state.b = marker;
    await recomputeRoute(clickStarted);
    return;
  }
  if (tool === "blockDot") {
    const maxD = Math.max(8, 9 / state.view.zoom);
    const hit = pickNode(maxD, { includeBlocked: true, includeManual: true });
    if (!hit) {
      toast("Click a live dot to block it, or a blocked dot to restore it.", 2400);
      return;
    }
    const key = keyForNode(hit);
    const onLayer = (op) => !isCave || opMatchesLayer(op, hit.layer != null ? hit.layer : layer);
    if (hit.manual && hit.status === "live") {
      const op = state.ops.find((o) => o.op === "addNode" && o.id === key && onLayer(o));
      if (!op) return;
      setActiveOps(stripOp(state.ops, op));
      await refreshFixes();
      return;
    }
    if (hit.status === "live") {
      await pushFixOp({ op: "blockNode", key });
      return;
    }
    const reason = hit.reason || (isCave
      ? caveBlockedReason(key, hit.layer, hit.x, hit.y)
      : blockedReason(state.osnav, key, hit.x, hit.y));
    if (reason?.kind === "blockNode") {
      const matches = (o) => {
        if (o.op !== "blockNode" || !onLayer(o)) return false;
        return isCave ? caveOpKeyMatches(o.key, hit.layer, key) : o.key === key;
      };
      setActiveOps(state.ops.filter((o) => !matches(o)));
      await refreshFixes();
      toast(`Dot restored (${formatNodeRef(key)}).`, 2200);
    } else if (reason?.kind === "blockArea") {
      toast("This dot sits inside a cleared area. Remove the area fix in Human fixes to restore it.", 3200);
    } else if (reason?.kind === "obstacle") {
      toast("This dot sits inside a fixed obstacle. Remove the obstacle fix in Human fixes to restore it.", 3200);
    } else {
      toast("This dot is blocked by a human fix. Remove that fix to restore it.", 2800);
    }
    return;
  }
  if (tool === "cut") {
    const hit = pickEdge(Math.max(6.5, 6.5 / state.view.zoom));
    if (!hit) {
      toast("Click a link to cut it, or a cut/fix link to restore/remove it.", 2400);
      return;
    }
    const aKey = isCave ? caveNodeKeyAt(hit.a) : hit.aKey;
    const bKey = isCave ? caveNodeKeyAt(hit.b) : hit.bKey;
    const hitLayer = isCave ? (hit.layer != null ? hit.layer : layer) : null;
    if (hit.manual) {
      const idx = state.ops.findIndex((o) =>
        o.op === "addEdge" && (isCave ? opPairMatchesCave(o, aKey, bKey, hitLayer) : samePair(o.a, o.b, aKey, bKey))
      );
      if (idx < 0) return;
      state.pendingNode = null;
      state.ops.splice(idx, 1);
      syncActiveOps();
      await refreshFixes();
      toast(`Fix link removed (${formatNodeRef(aKey)} ↔ ${formatNodeRef(bKey)}).`, 2200);
      return;
    }
    if (hit.status === "cut") {
      const idx = state.ops.findIndex((o) =>
        o.op === "blockEdge" && (isCave ? opPairMatchesCave(o, aKey, bKey, hitLayer) : samePair(o.a, o.b, aKey, bKey))
      );
      if (idx < 0) {
        toast("This link is cut by a fixed obstacle or cleared area; remove that fix in Human fixes.", 3200);
        return;
      }
      state.pendingNode = null;
      state.ops.splice(idx, 1);
      syncActiveOps();
      await refreshFixes();
      toast(`Link restored (${formatNodeRef(aKey)} ↔ ${formatNodeRef(bKey)}).`, 2200);
      return;
    }
    const [a, b] = canonicalPair(aKey, bKey);
    await pushFixOp({ op: "blockEdge", a, b });
    return;
  }
  if (tool === "link") {
    const maxD = Math.max(8, 9 / state.view.zoom);
    const hit = pickNode(maxD, { includeBlocked: false, includeManual: true, liveOnly: true });
    if (!hit) {
      if (state.pendingNode) {
        state.pendingNode = null;
        scheduleDraw();
      }
      toast("Click a live dot to start or continue a fix-link chain.", 2200);
      return;
    }
    const key = keyForNode(hit);
    const hitLayer = isCave ? (hit.layer != null ? hit.layer : layer) : null;
    if (!state.pendingNode) {
      state.pendingNode = { key, x: hit.x, y: hit.y, layer: hitLayer };
      scheduleDraw();
      toast(`Link: ${formatNodeRef(key)} selected — click another live dot; Esc ends the chain.`, 2400);
      return;
    }
    if (state.pendingNode.key === key && state.pendingNode.layer === hitLayer) {
      state.pendingNode = null;
      scheduleDraw();
      return;
    }
    const from = state.pendingNode.key;
    const to = key;
    const exists = state.ops.some((o) =>
      o.op === "addEdge" && (isCave ? opPairMatchesCave(o, from, to, hitLayer) : samePair(o.a, o.b, from, to))
    );
    if (exists) {
      toast("Those dots already have a fix link — pick another dot or press Esc to end the chain.", 2600);
      state.pendingNode = { key, x: hit.x, y: hit.y, layer: hitLayer };
      scheduleDraw();
      return;
    }
    const [a, b] = canonicalPair(from, to);
    state.pendingNode = { key, x: hit.x, y: hit.y, layer: hitLayer };
    const op = tagCaveLayer({ op: "addEdge", a, b });
    state.ops.push(op);
    syncActiveOps();
    state.redoOps = [];
    state.fixStats = null;
    renderFixInfo(null, "Baking fixes in Go…");
    scheduleDraw();
    await applyFixes();
  }
}

function bindCanvas() {
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !state.manifest) return;
    canvas.setPointerCapture(e.pointerId);
    const pt = canvasPos(e);
    state.dragging = { id: e.pointerId, start: pt, cx: state.view.cx, cy: state.view.cy, moved: false };
    state.pointer = { x: pt.x, y: pt.y, inside: true };
    canvas.classList.add("dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    const pt = canvasPos(e);
    state.pointer = { x: pt.x, y: pt.y, inside: true };
    updateCursorReadout(pt);
    if (state.dragging && state.dragging.id === e.pointerId) {
      const dx = pt.x - state.dragging.start.x;
      const dy = pt.y - state.dragging.start.y;
      if (!state.dragging.moved && Math.hypot(dx, dy) > 4) {
        state.dragging.moved = true;
        state.hover = null;
        el.tooltip.hidden = true;
      }
      if (state.dragging.moved) {
        state.view.cx = state.dragging.cx - dx / state.view.zoom;
        state.view.cy = state.dragging.cy + dy / state.view.zoom;
        clampView();
        scheduleDraw();
      }
      return;
    }
    const hadHover = Boolean(state.hover);
    scheduleHover();
    if (
      state.map?.kind === "world" ||
      hadHover ||
      state.hover ||
      state.pendingNode ||
      state.polyDraft.length
    ) {
      scheduleDraw();
    }
  });
  const finish = (e) => {
    if (!state.dragging || state.dragging.id !== e.pointerId) return;
    const drag = state.dragging;
    state.dragging = null;
    canvas.classList.remove("dragging");
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {}
    if (!drag.moved && e.type === "pointerup") {
      updateCursorReadout(canvasPos(e));
      handleClick(canvasPos(e));
    }
    if (e.type === "pointerup" && state.pointer) {
      state.pointer = { ...canvasPos(e), inside: true };
      refreshHover();
      scheduleDraw();
    }
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  canvas.addEventListener("pointerleave", () => {
    if (state.dragging) return;
    const hadHover = Boolean(state.hover);
    state.pointer = null;
    state.hover = null;
    el.tooltip.hidden = true;
    updateCursorReadout(null);
    if (state.map?.kind === "world" || hadHover || state.pendingNode || state.polyDraft.length) scheduleDraw();
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (!state.manifest) return;
      const pt = canvasPos(e);
      const p = makeProjector();
      const wx = p.wx(pt.x);
      const wy = p.wy(pt.y);
      const factor = Math.exp(-e.deltaY * 0.0015);
      const oldZoom = state.view.zoom;
      state.view.zoom = Math.max(0.015, Math.min(30, oldZoom * factor));
      state.view.cx = wx - (pt.x - state.size.width / 2) / state.view.zoom;
      state.view.cy = wy + (pt.y - state.size.height / 2) / state.view.zoom;
      clampView();
      state.pointer = { x: pt.x, y: pt.y, inside: true };
      refreshHover();
      scheduleDraw();
    },
    { passive: false }
  );
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (state.pendingNode) {
      state.pendingNode = null;
      scheduleDraw();
    } else if (state.polyDraft.length) {
      state.polyDraft = [];
      scheduleDraw();
    } else if (state.tool !== "inspect") {
      setTool("inspect");
    }
  });
}

// ---------- route playback ----------

function updatePlayBtn() {
  if (!el.playBtn) return;
  const r = state.route;
  const visible = Boolean(!r?.mapId || r.mapId === state.map?.id);
  const ok = Boolean(r && !r.crossMap && visible && r.nodes && r.distance > 0.05);
  el.playBtn.disabled = !ok;
  el.playBtn.title = r?.crossMap ? "Route playback is available for single-map routes." : "";
  el.playBtn.innerHTML = state.play
    ? '<span class="btn-glyph">■</span> Stop'
    : '<span class="btn-glyph">▶</span> Play route';
}

function stopPlay() {
  if (state.playRaf) cancelAnimationFrame(state.playRaf);
  state.play = null;
  state.playRaf = 0;
  state.playPos = null;
  updatePlayBtn();
}

function togglePlay() {
  if (state.play) {
    stopPlay();
    scheduleDraw();
    return;
  }
  const route = state.route;
  if (!route || route.crossMap || !route.nodes || !(route.distance > 0.05)) return;
  if (route.mapId && route.mapId !== state.map?.id) return;
  const duration = Math.max(1500, (route.distance / 32) * 1000);
  const play = { start: performance.now(), duration, dist: route.distance };
  state.play = play;
  updatePlayBtn();
  const tick = (now) => {
    if (state.play !== play) return;
    const k = Math.min(1, (now - play.start) / play.duration);
    state.playPos = play.dist * k;
    scheduleDraw();
    if (k < 1) {
      state.playRaf = requestAnimationFrame(tick);
    } else {
      state.play = null;
      state.playPos = null;
      state.playRaf = 0;
      updatePlayBtn();
      scheduleDraw();
    }
  };
  state.playRaf = requestAnimationFrame(tick);
}

function clearRoute() {
  stopPlay();
  state.a = null;
  state.b = null;
  state.pendingNode = null;
  state.route = null;
  state.routeError = null;
  state.routeTiming = null;
  state.routeToken++;
  setRouteBadge("idle");
  setRouteNote("Pick A and B on the map to run a simple path search over the OSNAV01 mesh.");
  el.routeStats.innerHTML = "";
  updateEndpoints();
  updatePlayBtn();
  refreshHover();
  scheduleDraw();
}

// ---------- export / import ----------

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function exportFixes() {
  syncActiveOps();
  const doc = buildPatchesDoc();
  const total = Object.values(doc.maps).reduce((sum, list) => sum + list.length, 0);
  const text = JSON.stringify(doc, null, 2);
  triggerDownload(new Blob([text], { type: "application/json" }), "patches.json");
  toast(`Exported ${total} fix op${total === 1 ? "" : "s"} across maps to patches.json.`, 2600);
}

async function importFixFile() {
  const file = el.fixFile.files && el.fixFile.files[0];
  el.fixFile.value = "";
  if (!file) return;
  try {
    syncActiveOps();
    const text = await file.text();
    const parsed = parsePatches(text);
    const valid = new Set(["world", ...state.maps.map((m) => m.id)]);
    const next = new Map(parsed.multi ? [] : state.opsByMap);
    let applied = 0;
    let dropped = 0;
    for (const [key, ops] of parsed.maps) {
      const normalizedKey = key === "world" || key.startsWith("cave:") ? key : `cave:${key}`;
      if (!valid.has(normalizedKey)) {
        dropped += ops.length;
        continue;
      }
      next.set(normalizedKey, ops);
      applied += ops.length;
    }
    if (!next.has("world")) next.set("world", []);
    state.opsByMap = next;
    if (state.map) state.ops = next.get(state.map.id) || [];
    await saveAllPatchesToServer();
    const activeId = state.map?.id || state.maps[0].id;
    const targetId = !parsed.multi && parsed.mapKey && valid.has(parsed.mapKey) ? parsed.mapKey : activeId;
    await loadMap(targetId);
    const parts = [`Imported ${applied} fix op${applied === 1 ? "" : "s"}`];
    if (parsed.skipped) parts.push(`${parsed.skipped} invalid entr${parsed.skipped === 1 ? "y" : "ies"} skipped`);
    if (dropped) parts.push(`${dropped} op${dropped === 1 ? "" : "s"} for unknown maps skipped`);
    toast(parts.join(" · "), 3400);
  } catch (err) {
    toast(`Import failed: ${err && err.message ? err.message : err}`, 4200);
  }
}

async function downloadOsnav() {
  try {
    const res = await fetch("/api/mesh/export");
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        msg = (await res.json()).error || msg;
      } catch {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    const fname = "navigation_mesh.osnav";
    triggerDownload(blob, fname);
    toast(`Downloaded Go-baked ${fname} with saved fixes embedded (${(blob.size / 1048576).toFixed(2)} MB).`, 3600);
  } catch (err) {
    toast(`Download failed: ${err && err.message ? err.message : err}`, 3600);
  }
}

function onKeyDown(e) {
  const target = e.target;
  const tag = target && target.tagName ? target.tagName.toLowerCase() : "";
  if (tag === "input" || tag === "textarea" || tag === "select") {
    if (e.key === "Escape") target.blur();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redo();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === "escape") {
    if (state.polyDraft && state.polyDraft.length) {
      state.polyDraft = [];
      scheduleDraw();
    } else if (state.pendingNode) {
      state.pendingNode = null;
      scheduleDraw();
    } else if (state.play) {
      stopPlay();
      scheduleDraw();
    } else if (state.tool !== "inspect") {
      setTool("inspect");
    }
    return;
  }
  if (key === "enter" && (state.tool === "obstacle" || state.tool === "openArea")) {
    e.preventDefault();
    finishPolygonTool(state.tool);
    return;
  }
  if ((key === "backspace" || key === "delete") && (state.tool === "obstacle" || state.tool === "openArea") && state.polyDraft.length) {
    e.preventDefault();
    state.polyDraft.pop();
    scheduleDraw();
    return;
  }
  if (TOOL_KEYS[key]) {
    setTool(TOOL_KEYS[key]);
    return;
  }
  if (key === "f") {
    fitView();
  } else if (key === "p") {
    togglePlay();
  } else if (key === "+" || key === "=") {
    zoomAtCenter(1.25);
  } else if (key === "-" || key === "_") {
    zoomAtCenter(0.8);
  }
}

function populateMaps() {
  el.mapSelect.replaceChildren();
  const world = state.maps.filter((m) => m.kind === "world");
  const caves = state.maps.filter((m) => m.kind === "cave");
  if (world.length) {
    const og = document.createElement("optgroup");
    og.label = "Overworld";
    for (const m of world) {
      const o = document.createElement("option");
      o.value = m.id;
      o.textContent = m.label;
      og.append(o);
    }
    el.mapSelect.append(og);
  }
  const groups = new Map();
  for (const m of caves) {
    const key = m.group || "Caves";
    let og = groups.get(key);
    if (!og) {
      og = document.createElement("optgroup");
      og.label = key;
      groups.set(key, og);
      el.mapSelect.append(og);
    }
    const o = document.createElement("option");
    o.value = m.id;
    o.textContent = m.label;
    og.append(o);
  }
}

function syncShowFromInputs() {
  state.show.dots = el.showDots.checked;
  state.show.edges = el.showEdges.checked;
  state.show.collisions = el.showCollisions ? el.showCollisions.checked : true;
  state.show.edits = el.showEdits.checked;
  state.show.draft = el.showDraft.checked;
  if (el.showTeleports) state.show.teleports = el.showTeleports.checked;
  if (el.showFerries) state.show.ferries = el.showFerries.checked;
}

async function switchWorldTab(tab) {
  if (!state.osnav) return;
  if (tab === "caves") {
    if (state.map?.kind === "cave") return;
    const pick =
      (state.lastCaveId && state.maps.find((m) => m.id === `cave:${state.lastCaveId}`)) ||
      state.maps.find((m) => m.kind === "cave");
    if (!pick) {
      toast("No cave meshes available in this .osnav file.", 2600);
      return;
    }
    await loadMap(pick.id);
  } else {
    if (state.map?.kind === "world") return;
    const world = state.maps.find((m) => m.kind === "world");
    if (world) await loadMap(world.id);
  }
}

function bindControls() {
  el.mapSelect.addEventListener("change", () => loadMap(el.mapSelect.value));
  for (const [tool, id] of Object.entries(TOOL_BUTTONS)) {
    if (el[id]) el[id].addEventListener("click", () => setTool(tool));
  }
  el.clearBtn.addEventListener("click", clearRoute);
  el.resetFixesBtn.addEventListener("click", resetFixes);
  el.fitBtn.addEventListener("click", fitView);
  if (el.topFitBtn) el.topFitBtn.addEventListener("click", fitView);
  if (el.zoomInBtn) el.zoomInBtn.addEventListener("click", () => zoomAtCenter(1.3));
  if (el.zoomOutBtn) el.zoomOutBtn.addEventListener("click", () => zoomAtCenter(1 / 1.3));
  if (el.startBtn) el.startBtn.addEventListener("click", () => setTool(state.tool === "A" ? "inspect" : "A"));
  if (el.goalBtn) el.goalBtn.addEventListener("click", () => setTool(state.tool === "B" ? "inspect" : "B"));
  if (el.swapBtn) {
    el.swapBtn.addEventListener("click", () => {
      if (!state.a && !state.b) return;
      const tmp = state.a;
      state.a = state.b;
      state.b = tmp;
      state.pendingNode = null;
      recomputeRoute();
    });
  }
  el.undoBtn.addEventListener("click", undo);
  el.redoBtn.addEventListener("click", redo);
  el.playBtn.addEventListener("click", togglePlay);
  el.exportFixesBtn.addEventListener("click", exportFixes);
  el.exportFixesBtn2.addEventListener("click", exportFixes);
  el.importFixesBtn.addEventListener("click", () => el.fixFile.click());
  el.fixFile.addEventListener("change", importFixFile);
  el.downloadOsnavBtn.addEventListener("click", downloadOsnav);
  el.floorButtons.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-floor]");
    if (!btn) return;
    selectCaveFloor(Number(btn.dataset.floor));
  });
  el.worldBtns = [...document.querySelectorAll("#worldSwitch .world-btn")];
  for (const btn of el.worldBtns) {
    btn.addEventListener("click", () => switchWorldTab(btn.dataset.world));
  }
  for (const input of [el.showDots, el.showEdges, el.showCollisions, el.showEdits, el.showDraft]) {
    input.addEventListener("change", () => {
      syncShowFromInputs();
      scheduleDraw();
    });
  }
  for (const input of [el.showTeleports, el.showFerries]) {
    if (!input) continue;
    input.addEventListener("change", () => {
      syncShowFromInputs();
      if ((state.map?.kind === "world" || state.map?.kind === "cave") && state.a && state.b) recomputeRoute();
      else scheduleDraw();
    });
  }
  el.areaRadius.addEventListener("input", () => {
    const v = Number(el.areaRadius.value);
    if (Number.isFinite(v) && v > 0) {
      state.areaRadius = Math.max(6, Math.min(40, v));
      if (el.areaRadiusOut) el.areaRadiusOut.textContent = `${state.areaRadius} m`;
    }
  });
  el.areaRadius.addEventListener("change", () => {
    let v = Number(el.areaRadius.value);
    if (!Number.isFinite(v)) v = 16;
    v = Math.max(6, Math.min(40, Math.round(v)));
    state.areaRadius = v;
    el.areaRadius.value = String(v);
    if (el.areaRadiusOut) el.areaRadiusOut.textContent = `${v} m`;
  });
  window.addEventListener("keydown", onKeyDown);
}

async function init() {
  bindCanvas();
  bindControls();
  syncShowFromInputs();
  if (el.areaRadiusOut) el.areaRadiusOut.textContent = `${state.areaRadius} m`;
  updateEndpoints();
  new ResizeObserver(resize).observe($("stage"));
  resize();

  try {
    const osnav = await loadOsnavFile();
    const [worldRes, cavesRes] = await Promise.allSettled([
      fetch("data/world/world.json"),
      fetch("data/caves/index.json"),
    ]);
    const maps = [];
    if (worldRes.status === "fulfilled" && worldRes.value.ok) {
      const wm = await worldRes.value.json();
      maps.push({ id: "world", kind: "world", label: "Whole world", manifestUrl: "data/world/world.json", osnav });
    }
    if (cavesRes.status === "fulfilled" && cavesRes.value.ok) {
      const ci = await cavesRes.value.json();
      for (const entry of ci.caves || []) {
        if (!osnav.caveEntry(entry.id)) continue;
        maps.push({
          id: `cave:${entry.id}`,
          kind: "cave",
          caveId: entry.id,
          label: entry.name,
          group: entry.dungeonName || "Caves",
          manifestUrl: entry.url || entry.layers?.[0]?.url,
          layers: Array.isArray(entry.layers) ? entry.layers : null,
        });
      }
    }
    if (!maps.length && osnav.meta.base) {
      maps.push({ id: "world", kind: "world", label: "Whole world", manifestUrl: "data/world/world.json" });
    }
    state.maps = maps;
    populateMaps();
    if (!maps.length) throw new Error("No map manifests available (expected web/data/world/world.json)");
    await loadSavedPatches();
    await loadMap(maps[0].id);
  } catch (err) {
    el.badge.textContent = "load error";
    el.mapNote.textContent = `Could not load .osnav/preview data: ${err && err.message ? err.message : err}`;
    toast(`Preview load failed: ${err && err.message ? err.message : err}`, 5000);
  }
}

init();
