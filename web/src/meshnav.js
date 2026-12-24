// Reader + rectangular-cell/portal/funnel planner for the OSNAV01 mesh
// archive. All geometry is baked by Go; this module only decodes, snaps,
// searches and reconstructs paths.

const START_ID = -2147483648;
const GOAL_ID = 2147483647;
const VIRTUAL_STATE_BASE = -1000000;
const MANUAL_STATE_BASE = -2000000;
const WORLD_SHORTCUT_LOOKAHEAD = 16;

function decodeBase64(str) {
  const bin = typeof atob === "function" ? atob(str) : Buffer.from(str, "base64").toString("binary");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function gunzip(bytes) {
  if (typeof DecompressionStream !== "function" || typeof Blob !== "function" || typeof Response !== "function") {
    throw new Error("DecompressionStream is required to read gzipped OSNAV01 data");
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

class MinHeap {
  constructor() {
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  push(item) {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f < a[i].f || (a[p].f === a[i].f && a[p].s <= a[i].s)) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        if (l >= a.length) break;
        let c = l;
        if (l + 1 < a.length) {
          const x = a[l + 1];
          const y = a[l];
          if (x.f < y.f || (x.f === y.f && x.s < y.s)) c = l + 1;
        }
        const cur = a[i];
        const ch = a[c];
        if (cur.f < ch.f || (cur.f === ch.f && cur.s <= ch.s)) break;
        [a[i], a[c]] = [a[c], a[i]];
        i = c;
      }
    }
    return top;
  }
}

function tri(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
function eqPt(a, b) {
  return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
}

// Simple Stupid Funnel. portals are ordered left/right endpoints oriented
// along the path direction.
function funnel(start, goal, portals) {
  const path = [{ x: start.x, y: start.y }];
  let apex = path[0];
  let left = apex;
  let right = apex;
  let apexIndex = 0;
  let leftIndex = 0;
  let rightIndex = 0;
  // The goal acts as a final zero-width portal so the funnel is tightened
  // against it before appending the last segment.
  const count = portals.length + 1;
  for (let i = 0; i < count; i++) {
    const isGoal = i === portals.length;
    const Lp = isGoal ? goal : portals[i].left;
    const Rp = isGoal ? goal : portals[i].right;
    if (eqPt(apex, right) || tri(apex, right, Rp) >= 0) {
      if (eqPt(apex, left) || tri(apex, left, Rp) <= 0) {
        right = Rp;
        rightIndex = i;
      } else {
        path.push({ x: left.x, y: left.y });
        apex = left;
        apexIndex = leftIndex;
        left = apex;
        right = apex;
        leftIndex = apexIndex;
        rightIndex = apexIndex;
        i = apexIndex;
        continue;
      }
    }
    if (eqPt(apex, left) || tri(apex, left, Lp) <= 0) {
      if (eqPt(apex, right) || tri(apex, right, Lp) >= 0) {
        left = Lp;
        leftIndex = i;
      } else {
        path.push({ x: right.x, y: right.y });
        apex = right;
        apexIndex = rightIndex;
        left = apex;
        right = apex;
        leftIndex = apexIndex;
        rightIndex = apexIndex;
        i = rightIndex;
        continue;
      }
    }
  }
  if (!eqPt(apex, goal)) path.push({ x: goal.x, y: goal.y });
  return path;
}

function insetPortal(lr, clearance) {
  if (!(clearance > 0)) return lr;
  let dx = lr.right.x - lr.left.x;
  let dy = lr.right.y - lr.left.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9) return lr;
  const mid = { x: (lr.left.x + lr.right.x) * 0.5, y: (lr.left.y + lr.right.y) * 0.5 };
  if (len <= clearance * 2 + 1e-9) return { left: { ...mid }, right: { ...mid } };
  const ux = dx / len;
  const uy = dy / len;
  return {
    left: { x: lr.left.x + ux * clearance, y: lr.left.y + uy * clearance },
    right: { x: lr.right.x - ux * clearance, y: lr.right.y - uy * clearance },
  };
}

function dist2(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clipSegmentRect(ax, ay, bx, by, x0, y0, x1, y1) {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  if (Math.abs(dx) < 1e-12) {
    if (ax < x0 - 1e-7 || ax > x1 + 1e-7) return null;
  } else {
    let a = (x0 - ax) / dx;
    let b = (x1 - ax) / dx;
    if (a > b) {
      const t = a;
      a = b;
      b = t;
    }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1 + 1e-9) return null;
  }
  if (Math.abs(dy) < 1e-12) {
    if (ay < y0 - 1e-7 || ay > y1 + 1e-7) return null;
  } else {
    let a = (y0 - ay) / dy;
    let b = (y1 - ay) / dy;
    if (a > b) {
      const t = a;
      a = b;
      b = t;
    }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1 + 1e-9) return null;
  }
  t0 = Math.max(0, t0);
  t1 = Math.min(1, t1);
  if (t0 > t1) {
    if (t0 - t1 > 1e-9) return null;
    t1 = t0;
  }
  return [t0, t1];
}

function pointRectDistance(px, py, x0, y0, x1, y1) {
  const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0;
  const dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0;
  return Math.hypot(dx, dy);
}

function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function segmentRectDistance(ax, ay, bx, by, x0, y0, x1, y1) {
  if (clipSegmentRect(ax, ay, bx, by, x0, y0, x1, y1)) return 0;
  let best = Math.min(
    pointRectDistance(ax, ay, x0, y0, x1, y1),
    pointRectDistance(bx, by, x0, y0, x1, y1)
  );
  for (const [cx, cy] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
    best = Math.min(best, pointSegmentDistance(cx, cy, ax, ay, bx, by));
  }
  return best;
}

export class MeshNavGraph {
  constructor(bytes, meta, headerLen) {
    this.kind = "mesh";
    this.bytes = bytes;
    this.meta = meta;
    this.headerLen = headerLen;
    this.caves = Array.isArray(meta.caves) ? meta.caves : [];
    this.params = meta.params || {};
    this.cellSize = Number(this.params.cellSize) || 2;
    this.base = meta.base || {};
    this.world = null;
    this._portalSamples = new Map();
    this._clearanceTiles = new Map();
    this._worldReady = null;
    this._worldRaw = null;
    this._chunkOverrides = new Map();
    this._crossOverride = null;
    this._chunkIndex = new Map();
    for (let i = 0; i < (meta.world?.chunks || []).length; i++) {
      const c = meta.world.chunks[i];
      this._chunkIndex.set(`${c.fx},${c.fy}`, i);
    }
    this.caveCache = new Map();
    this.caveOverlays = new Map();
    this.manualNodes = [];
    this.manualEdges = [];
    this.manualEdgeAdj = new Map();
    this._manualById = new Map();
    this.manual = { nodes: [], edges: [], points: [], cellPoints: new Map() };
    this.fixes = meta.fixes || {};
  }

  async ensureWorld() {
    if (this.world) return this.world;
    if (!this._worldReady) {
      this._worldReady = (async () => {
        const w = this.meta.world;
        let raw = this.bytes.subarray(w.offset, w.offset + w.storedBytes);
        if (w.compressed) raw = await gunzip(raw);
        if (raw.length !== w.rawBytes) throw new Error("world mesh raw size mismatch");
        this._worldRaw = raw;
        this._rebuildWorld();
        const baseManual = this.meta.fixes?.world;
        if (baseManual && !this._manualApplied) {
          this.manual = this._buildManualContext(baseManual, false, null);
        }
        return this.world;
      })();
    }
    await this._worldReady;
    return this.world;
  }

  _rebuildWorld() {
    const metaChunks = this.meta.world.chunks;
    const raw = this._worldRaw;
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const cs = this.cellSize;
    const nChunks = metaChunks.length;
    const firstCells = new Uint32Array(nChunks);
    const cellCounts = new Uint32Array(nChunks);
    const portalCounts = new Uint32Array(nChunks);
    let totalCells = 0;
    for (let ci = 0; ci < nChunks; ci++) {
      const mc = metaChunks[ci];
      const ov = this._chunkOverrides.get(ci);
      const cc = ov ? ov.cellCount : mc.cells;
      const pc = ov ? ov.portalCount : mc.portals;
      firstCells[ci] = totalCells;
      cellCounts[ci] = cc;
      portalCounts[ci] = pc;
      totalCells += cc;
    }
    const cross = this._crossOverride
      ? this._crossOverride
      : (() => {
          const cnt = this.meta.world.crossCount || 0;
          const arr = new Uint16Array(cnt * 4);
          const baseOff = raw.length - cnt * 8;
          for (let i = 0; i < cnt * 4; i++) arr[i] = dv.getUint16(baseOff + i * 2, true);
          return arr;
        })();
    const crossCount = cross.length / 4;
    let totalPortals = crossCount;
    for (let ci = 0; ci < nChunks; ci++) totalPortals += portalCounts[ci];

    const x0 = new Uint16Array(totalCells);
    const y0 = new Uint16Array(totalCells);
    const x1 = new Uint16Array(totalCells);
    const y1 = new Uint16Array(totalCells);
    const pa = new Uint32Array(totalPortals);
    const pb = new Uint32Array(totalPortals);
    let pi = 0;
    for (let ci = 0; ci < nChunks; ci++) {
      const mc = metaChunks[ci];
      const first = firstCells[ci];
      const cc = cellCounts[ci];
      const pc = portalCounts[ci];
      const ov = this._chunkOverrides.get(ci);
      let cells, portals;
      if (ov) {
        cells = ov.cells;
        portals = ov.portals;
      } else {
        const cellOff = mc.offset;
        for (let i = 0; i < cc; i++) {
          x0[first + i] = dv.getUint16(cellOff + i * 8, true);
          y0[first + i] = dv.getUint16(cellOff + i * 8 + 2, true);
          x1[first + i] = dv.getUint16(cellOff + i * 8 + 4, true);
          y1[first + i] = dv.getUint16(cellOff + i * 8 + 6, true);
        }
        const portalOff = cellOff + cc * 8;
        for (let i = 0; i < pc; i++) {
          pa[pi + i] = first + dv.getUint16(portalOff + i * 4, true);
          pb[pi + i] = first + dv.getUint16(portalOff + i * 4 + 2, true);
        }
        pi += pc;
        continue;
      }
      for (let i = 0; i < cc; i++) {
        x0[first + i] = cells[i * 4];
        y0[first + i] = cells[i * 4 + 1];
        x1[first + i] = cells[i * 4 + 2];
        y1[first + i] = cells[i * 4 + 3];
      }
      for (let i = 0; i < pc; i++) {
        pa[pi + i] = first + portals[i * 2];
        pb[pi + i] = first + portals[i * 2 + 1];
      }
      pi += pc;
    }
    for (let k = 0; k < crossCount; k++) {
      const cA = cross[k * 4];
      const lA = cross[k * 4 + 1];
      const cB = cross[k * 4 + 2];
      const lB = cross[k * 4 + 3];
      pa[pi] = firstCells[cA] + lA;
      pb[pi] = firstCells[cB] + lB;
      pi++;
    }
    // Portal midpoints in frame metres.
    const midX = new Float32Array(totalPortals);
    const midY = new Float32Array(totalPortals);
    for (let p = 0; p < totalPortals; p++) {
      const a = pa[p];
      const b = pb[p];
      const ax0 = x0[a] * cs;
      const ay0 = y0[a] * cs;
      const ax1 = x1[a] * cs;
      const ay1 = y1[a] * cs;
      const bx0 = x0[b] * cs;
      const by0 = y0[b] * cs;
      const bx1 = x1[b] * cs;
      const by1 = y1[b] * cs;
      if (ax1 === bx0 || bx1 === ax0) {
        midX[p] = Math.max(ax0, bx0);
        midY[p] = (Math.max(ay0, by0) + Math.min(ay1, by1)) * 0.5;
      } else {
        midX[p] = (Math.max(ax0, bx0) + Math.min(ax1, bx1)) * 0.5;
        midY[p] = Math.max(ay0, by0);
      }
    }
    // Cell incidence lists: incidence 2p belongs to pa[p], 2p+1 to pb[p].
    const deg = new Uint32Array(totalCells);
    for (let p = 0; p < totalPortals; p++) {
      deg[pa[p]]++;
      deg[pb[p]]++;
    }
    const cellOffsets = new Uint32Array(totalCells + 1);
    for (let i = 0; i < totalCells; i++) cellOffsets[i + 1] = cellOffsets[i] + deg[i];
    const cellInc = new Uint32Array(totalPortals * 2);
    const cur = new Uint32Array(cellOffsets.subarray(0, totalCells));
    for (let p = 0; p < totalPortals; p++) {
      cellInc[cur[pa[p]]++] = p * 2;
      cellInc[cur[pb[p]]++] = p * 2 + 1;
    }
    // Spatial CSR buckets (32 cells = 64 m).
    const bucketCells = 32;
    const cellsPerSector = Math.round((this.base.sectorSize || 192) / cs);
    const mapCols = (this.base.sectorCols || Math.ceil((this.base.chunkCols || 1) * 4)) * cellsPerSector;
    const mapRows = (this.base.sectorRows || Math.ceil((this.base.chunkRows || 1) * 4)) * cellsPerSector;
    const bucketsX = Math.max(1, Math.ceil(mapCols / bucketCells));
    const bucketsY = Math.max(1, Math.ceil(mapRows / bucketCells));
    const nb = bucketsX * bucketsY;
    const counts = new Uint32Array(nb);
    const cellBuckets = (i) => {
      const bx0 = Math.floor(x0[i] / bucketCells);
      const bx1 = Math.floor((x1[i] - 1) / bucketCells);
      const by0 = Math.floor(y0[i] / bucketCells);
      const by1 = Math.floor((y1[i] - 1) / bucketCells);
      return [bx0, bx1, by0, by1];
    };
    for (let i = 0; i < totalCells; i++) {
      const [bx0, bx1, by0, by1] = cellBuckets(i);
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          if (bx >= 0 && by >= 0 && bx < bucketsX && by < bucketsY) {
            counts[by * bucketsX + bx]++;
          }
        }
      }
    }
    const spatialOffsets = new Uint32Array(nb + 1);
    for (let i = 0; i < nb; i++) spatialOffsets[i + 1] = spatialOffsets[i] + counts[i];
    const spatialCells = new Uint32Array(spatialOffsets[nb]);
    const cursor = new Uint32Array(spatialOffsets.subarray(0, nb));
    for (let i = 0; i < totalCells; i++) {
      const [bx0, bx1, by0, by1] = cellBuckets(i);
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          if (bx >= 0 && by >= 0 && bx < bucketsX && by < bucketsY) {
            spatialCells[cursor[by * bucketsX + bx]++] = i;
          }
        }
      }
    }
    const chunkInfo = metaChunks.map((mc, ci) => ({
      fx: mc.fx, fy: mc.fy, firstCell: firstCells[ci],
      cellCount: cellCounts[ci], portalCount: portalCounts[ci],
    }));
    this.world = {
      cellCount: totalCells,
      portalCount: totalPortals,
      x0, y0, x1, y1, pa, pb, midX, midY,
      cellOffsets, cellInc,
      chunks: chunkInfo,
      firstCells, cellCounts, portalCounts,
      bucketsX, bucketsY, bucketCells,
      spatialOffsets, spatialCells,
      cs,
    };
    this._portalSamples = new Map();
    this._clearanceTiles = new Map();
  }

  _stateCell(s) {
    const w = this.world;
    const p = s >> 1;
    return (s & 1) ? w.pb[p] : w.pa[p];
  }

  _cellContains(i, x, y) {
    const w = this.world;
    const cs = w.cs;
    return x >= w.x0[i] * cs && x <= w.x1[i] * cs && y >= w.y0[i] * cs && y <= w.y1[i] * cs;
  }

  _nearestWorld(x, y, maxDist = 40) {
    const w = this.world;
    if (!w) return null;
    const cs = w.cs;
    const bucketM = w.bucketCells * cs;
    const r = Math.max(0, Math.ceil(Math.max(0, maxDist) / bucketM));
    const bx = Math.floor(x / bucketM);
    const by = Math.floor(y / bucketM);
    let best = null;
    let bestDist = maxDist;
    for (let gy = by - r; gy <= by + r; gy++) {
      if (gy < 0 || gy >= w.bucketsY) continue;
      for (let gx = bx - r; gx <= bx + r; gx++) {
        if (gx < 0 || gx >= w.bucketsX) continue;
        const b = gy * w.bucketsX + gx;
        const start = w.spatialOffsets[b];
        const end = w.spatialOffsets[b + 1];
        for (let k = start; k < end; k++) {
          const i = w.spatialCells[k];
          const cx0 = w.x0[i] * cs;
          const cy0 = w.y0[i] * cs;
          const cx1 = w.x1[i] * cs;
          const cy1 = w.y1[i] * cs;
          const px = x < cx0 ? cx0 : x > cx1 ? cx1 : x;
          const py = y < cy0 ? cy0 : y > cy1 ? cy1 : y;
          const d = Math.hypot(px - x, py - y);
          if (d < bestDist || (best && d === bestDist && i < best.cell)) {
            bestDist = d;
            best = { cell: i, id: i, x: px, y: py, dist: d };
            if (d === 0) return best;
          }
        }
      }
    }
    return best;
  }

  async nearestWorld(x, y, maxDistance = 40) {
    await this.ensureWorld();
    return this._nearestWorld(x, y, maxDistance);
  }

  _routeClearance() {
    return (Number(this.params?.clearance) || 1) * 3;
  }

  _portalLRWorld(a, b, clearance) {
    if (clearance === undefined) clearance = this._routeClearance();
    const w = this.world;
    const cs = w.cs;
    const ax0 = w.x0[a] * cs;
    const ay0 = w.y0[a] * cs;
    const ax1 = w.x1[a] * cs;
    const ay1 = w.y1[a] * cs;
    const bx0 = w.x0[b] * cs;
    const by0 = w.y0[b] * cs;
    const bx1 = w.x1[b] * cs;
    const by1 = w.y1[b] * cs;
    if (ax1 === bx0 || bx1 === ax0) {
      const x = Math.max(ax0, bx0);
      const lo = Math.max(ay0, by0);
      const hi = Math.min(ay1, by1);
      if (ax1 === bx0) return insetPortal({ left: { x, y: hi }, right: { x, y: lo } }, clearance);
      return insetPortal({ left: { x, y: lo }, right: { x, y: hi } }, clearance);
    }
    const y = Math.max(ay0, by0);
    const lo = Math.max(ax0, bx0);
    const hi = Math.min(ax1, bx1);
    if (ay1 === by0) return insetPortal({ left: { x: lo, y }, right: { x: hi, y } }, clearance);
    return insetPortal({ left: { x: hi, y }, right: { x: lo, y } }, clearance);
  }

  _portalSamplesWorld(p) {
    let pts = this._portalSamples.get(p);
    if (pts) return pts;
    const lr = this._portalLRWorld(this.world.pa[p], this.world.pb[p]);
    pts = new Float64Array(8);
    for (let i = 0; i < 4; i++) {
      const t = i / 3;
      pts[i * 2] = lr.left.x + (lr.right.x - lr.left.x) * t;
      pts[i * 2 + 1] = lr.left.y + (lr.right.y - lr.left.y) * t;
    }
    this._portalSamples.set(p, pts);
    return pts;
  }

  _cellCore(cell, neighbors, clearance) {
    const w = this.world;
    const cs = w.cs;
    const x0 = w.x0[cell] * cs;
    const y0 = w.y0[cell] * cs;
    const x1 = w.x1[cell] * cs;
    const y1 = w.y1[cell] * cs;
    let cx = Math.min(clearance, (x1 - x0) / 2);
    let cy = Math.min(clearance, (y1 - y0) / 2);
    for (const nb of neighbors) {
      const lr = this._portalLRWorld(cell, nb, clearance);
      const loX = Math.min(lr.left.x, lr.right.x);
      const hiX = Math.max(lr.left.x, lr.right.x);
      const loY = Math.min(lr.left.y, lr.right.y);
      const hiY = Math.max(lr.left.y, lr.right.y);
      const bx0 = w.x0[nb] * cs;
      const by0 = w.y0[nb] * cs;
      const bx1 = w.x1[nb] * cs;
      const by1 = w.y1[nb] * cs;
      if (Math.abs(x1 - bx0) < 1e-6 || Math.abs(bx1 - x0) < 1e-6) {
        cy = Math.min(cy, Math.max(0, hiY - y0), Math.max(0, y1 - loY));
      } else {
        cx = Math.min(cx, Math.max(0, hiX - x0), Math.max(0, x1 - loX));
      }
    }
    return { x0: x0 + cx, y0: y0 + cy, x1: x1 - cx, y1: y1 - cy };
  }

  _safePortalSegments(cells, clearance) {
    const w = this.world;
    const cs = w.cs;
    const cores = cells.map((cell, i) => {
      const neighbors = [];
      if (i > 0) neighbors.push(cells[i - 1]);
      if (i + 1 < cells.length) neighbors.push(cells[i + 1]);
      return this._cellCore(cell, neighbors, clearance);
    });
    const segs = [];
    for (let i = 0; i + 1 < cells.length; i++) {
      const a = cells[i];
      const b = cells[i + 1];
      const ca = cores[i];
      const cb = cores[i + 1];
      const ax0 = w.x0[a] * cs;
      const ay0 = w.y0[a] * cs;
      const ax1 = w.x1[a] * cs;
      const ay1 = w.y1[a] * cs;
      const bx0 = w.x0[b] * cs;
      const by0 = w.y0[b] * cs;
      const bx1 = w.x1[b] * cs;
      const by1 = w.y1[b] * cs;
      const lr = this._portalLRWorld(a, b, clearance);
      const loX = Math.min(lr.left.x, lr.right.x);
      const hiX = Math.max(lr.left.x, lr.right.x);
      const loY = Math.min(lr.left.y, lr.right.y);
      const hiY = Math.max(lr.left.y, lr.right.y);
      const east = Math.abs(ax1 - bx0) < 1e-6;
      const west = Math.abs(bx1 - ax0) < 1e-6;
      const startExit = i === 0;
      const goalEntry = i + 1 === cells.length - 1;
      if (east || west) {
        let aLo = startExit ? loY : Math.max(loY, ca.y0);
        let aHi = startExit ? hiY : Math.min(hiY, ca.y1);
        let bLo = goalEntry ? loY : Math.max(loY, cb.y0);
        let bHi = goalEntry ? hiY : Math.min(hiY, cb.y1);
        if (aLo > aHi) {
          const m = (aLo + aHi) / 2;
          aLo = aHi = m;
        }
        if (bLo > bHi) {
          const m = (bLo + bHi) / 2;
          bLo = bHi = m;
        }
        const aX = startExit ? (east ? ax1 : ax0) : (east ? ca.x1 : ca.x0);
        const bX = goalEntry ? (east ? bx0 : bx1) : (east ? cb.x0 : cb.x1);
        if (east) {
          segs.push({ left: { x: aX, y: aHi }, right: { x: aX, y: aLo } });
          segs.push({ left: { x: bX, y: bHi }, right: { x: bX, y: bLo } });
        } else {
          segs.push({ left: { x: aX, y: aLo }, right: { x: aX, y: aHi } });
          segs.push({ left: { x: bX, y: bLo }, right: { x: bX, y: bHi } });
        }
      } else {
        const north = Math.abs(ay1 - by0) < 1e-6;
        let aLo = startExit ? loX : Math.max(loX, ca.x0);
        let aHi = startExit ? hiX : Math.min(hiX, ca.x1);
        let bLo = goalEntry ? loX : Math.max(loX, cb.x0);
        let bHi = goalEntry ? hiX : Math.min(hiX, cb.x1);
        if (aLo > aHi) {
          const m = (aLo + aHi) / 2;
          aLo = aHi = m;
        }
        if (bLo > bHi) {
          const m = (bLo + bHi) / 2;
          bLo = bHi = m;
        }
        const aY = startExit ? (north ? ay1 : ay0) : (north ? ca.y1 : ca.y0);
        const bY = goalEntry ? (north ? by0 : by1) : (north ? cb.y0 : cb.y1);
        if (north) {
          segs.push({ left: { x: aLo, y: aY }, right: { x: aHi, y: aY } });
          segs.push({ left: { x: bLo, y: bY }, right: { x: bHi, y: bY } });
        } else {
          segs.push({ left: { x: aHi, y: aY }, right: { x: aLo, y: aY } });
          segs.push({ left: { x: bHi, y: bY }, right: { x: bLo, y: bY } });
        }
      }
    }
    return segs;
  }

  _clearanceTile(tx, ty) {
    const key = tx * 65536 + ty;
    let tile = this._clearanceTiles.get(key);
    if (tile) return tile;
    const w = this.world;
    tile = new Uint8Array(64 * 64);
    const gx0 = tx * 64;
    const gy0 = ty * 64;
    const b = w.bucketCells;
    const bx0 = Math.max(0, Math.floor(gx0 / b));
    const bx1 = Math.min(w.bucketsX - 1, Math.floor((gx0 + 63) / b));
    const by0 = Math.max(0, Math.floor(gy0 / b));
    const by1 = Math.min(w.bucketsY - 1, Math.floor((gy0 + 63) / b));
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        const bucket = by * w.bucketsX + bx;
        for (let k = w.spatialOffsets[bucket]; k < w.spatialOffsets[bucket + 1]; k++) {
          const i = w.spatialCells[k];
          const ix0 = Math.max(w.x0[i], gx0);
          const iy0 = Math.max(w.y0[i], gy0);
          const ix1 = Math.min(w.x1[i], gx0 + 64);
          const iy1 = Math.min(w.y1[i], gy0 + 64);
          if (ix0 >= ix1 || iy0 >= iy1) continue;
          for (let gy = iy0; gy < iy1; gy++) {
            const off = (gy - gy0) * 64 + (ix0 - gx0);
            tile.fill(1, off, off + (ix1 - ix0));
          }
        }
      }
    }
    this._clearanceTiles.set(key, tile);
    return tile;
  }

  _gridCellBlocked(gx, gy) {
    if (gx < 0 || gy < 0) return true;
    const tx = Math.floor(gx / 64);
    const ty = Math.floor(gy / 64);
    const tile = this._clearanceTile(tx, ty);
    return tile[(gy - ty * 64) * 64 + (gx - tx * 64)] === 0;
  }

  _worldLineObstacleClear(ax, ay, bx, by, clearance) {
    if (!(clearance > 0)) return true;
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-9) return true;
    const cs = this.world.cs;
    const step = 1.0;
    const n = Math.max(1, Math.ceil(len / step));
    const reach = clearance + step * 0.5 + cs * Math.SQRT2 * 0.5;
    const checked = new Set();
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      const gx0 = Math.floor((x - reach) / cs - 0.5);
      const gx1 = Math.ceil((x + reach) / cs - 0.5);
      const gy0 = Math.floor((y - reach) / cs - 0.5);
      const gy1 = Math.ceil((y + reach) / cs - 0.5);
      for (let gy = gy0; gy <= gy1; gy++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const key = gy * 32768 + gx;
          if (checked.has(key)) continue;
          checked.add(key);
          if (!this._gridCellBlocked(gx, gy)) continue;
          const d = segmentRectDistance(ax, ay, bx, by, gx * cs, gy * cs, (gx + 1) * cs, (gy + 1) * cs);
          if (d < clearance - 1e-3) return false;
        }
      }
    }
    return true;
  }

  _worldLineClear(ax, ay, bx, by) {
    const w = this.world;
    if (Math.hypot(bx - ax, by - ay) < 1e-9) return true;
    const eps = 1e-7;
    const bucketM = w.bucketCells * w.cs;
    const dx = bx - ax;
    const dy = by - ay;
    const targetX = Math.floor(bx / bucketM);
    const targetY = Math.floor(by / bucketM);
    let gx = Math.floor(ax / bucketM);
    let gy = Math.floor(ay / bucketM);
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    let tMaxX = Infinity;
    let tMaxY = Infinity;
    let tDeltaX = Infinity;
    let tDeltaY = Infinity;
    if (dx !== 0) {
      tMaxX = ((dx > 0 ? gx + 1 : gx) * bucketM - ax) / dx;
      tDeltaX = bucketM / Math.abs(dx);
    }
    if (dy !== 0) {
      tMaxY = ((dy > 0 ? gy + 1 : gy) * bucketM - ay) / dy;
      tDeltaY = bucketM / Math.abs(dy);
    }
    const candidates = new Set();
    const seenBuckets = new Set();
    const addBucket = (ix, iy) => {
      if (ix < 0 || iy < 0 || ix >= w.bucketsX || iy >= w.bucketsY) return;
      const key = iy * w.bucketsX + ix;
      if (seenBuckets.has(key)) return;
      seenBuckets.add(key);
      const start = w.spatialOffsets[key];
      const end = w.spatialOffsets[key + 1];
      for (let k = start; k < end; k++) candidates.add(w.spatialCells[k]);
    };
    const addNeighborhood = (ix, iy) => {
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) addBucket(ix + ox, iy + oy);
      }
    };
    addNeighborhood(gx, gy);
    let guard = 0;
    while ((gx !== targetX || gy !== targetY) && guard++ < 100000) {
      if (tMaxX < tMaxY) {
        gx += stepX;
        tMaxX += tDeltaX;
      } else if (tMaxY < tMaxX) {
        gy += stepY;
        tMaxY += tDeltaY;
      } else {
        gx += stepX;
        gy += stepY;
        tMaxX += tDeltaX;
        tMaxY += tDeltaY;
      }
      addNeighborhood(gx, gy);
    }
    const intervals = new Map();
    const cs = w.cs;
    for (const cell of candidates) {
      const clipped = clipSegmentRect(
        ax, ay, bx, by,
        w.x0[cell] * cs, w.y0[cell] * cs,
        w.x1[cell] * cs, w.y1[cell] * cs
      );
      if (clipped) intervals.set(cell, { t0: clipped[0], t1: clipped[1], entry: Infinity });
    }
    if (intervals.size === 0) return false;
    const open = new MinHeap();
    for (const [cell, interval] of intervals) {
      if (interval.t0 <= eps) {
        interval.entry = 0;
        open.push({ s: cell, f: 0 });
      }
    }
    while (open.size) {
      const item = open.pop();
      const cell = item.s;
      const interval = intervals.get(cell);
      if (item.f > interval.entry + eps) continue;
      if (interval.t1 >= 1 - eps) {
        return this._worldLineObstacleClear(ax, ay, bx, by, this._routeClearance());
      }
      const entry = interval.entry;
      for (let k = w.cellOffsets[cell]; k < w.cellOffsets[cell + 1]; k++) {
        const t = w.cellInc[k];
        const p = t >> 1;
        const other = w.pa[p] === cell ? w.pb[p] : w.pa[p];
        if (other === cell) continue;
        const next = intervals.get(other);
        if (!next) continue;
        const door = this._portalLRWorld(cell, other);
        const doorHit = clipSegmentRect(
          ax, ay, bx, by,
          Math.min(door.left.x, door.right.x) - eps,
          Math.min(door.left.y, door.right.y) - eps,
          Math.max(door.left.x, door.right.x) + eps,
          Math.max(door.left.y, door.right.y) + eps
        );
        if (!doorHit) continue;
        const lo = Math.max(entry, interval.t0, next.t0, doorHit[0]);
        const hi = Math.min(interval.t1, next.t1, doorHit[1]);
        if (lo > hi + eps) continue;
        const nextEntry = Math.min(lo, next.t1);
        if (nextEntry < next.entry - eps) {
          next.entry = nextEntry;
          open.push({ s: other, f: nextEntry });
        }
      }
    }
    return false;
  }

  _simplifyWorldPath(points) {
    if (!points || points.length <= 2) return points;
    const clear = (a, b) => this._worldLineClear(a.x, a.y, b.x, b.y);
    const stackShortcut = (input) => {
      const out = [];
      for (const pt of input) {
        out.push(pt);
        while (out.length >= 3) {
          const a = out[out.length - 3];
          const c = out[out.length - 1];
          if (!clear(a, c)) break;
          out.splice(out.length - 2, 1);
        }
      }
      return out;
    };
    const stacked = stackShortcut(points);
    if (stacked.length <= 3) return stacked;
    const out = [stacked[0]];
    let anchor = 0;
    while (anchor < stacked.length - 1) {
      let best = anchor + 1;
      if (anchor + 1 < stacked.length - 1) {
        const last = stacked[stacked.length - 1];
        if (clear(stacked[anchor], last)) {
          best = stacked.length - 1;
        } else {
          const limit = Math.min(stacked.length - 1, anchor + WORLD_SHORTCUT_LOOKAHEAD);
          for (let j = limit; j > anchor + 1; j--) {
            if (clear(stacked[anchor], stacked[j])) {
              best = j;
              break;
            }
          }
        }
      }
      out.push(stacked[best]);
      anchor = best;
    }
    return stackShortcut(out);
  }

  _worldTeleportContext(teleports, snapRadius) {
    if (!teleports) return null;
    const cities = Array.isArray(teleports) ? teleports : teleports.cities;
    if (!Array.isArray(cities) || !cities.length) return null;
    const rawLinks = Array.isArray(teleports.links) ? teleports.links : [];
    const virtuals = new Map();
    const cityToVid = new Map();
    for (let i = 0; i < cities.length; i++) {
      const city = cities[i];
      if (!city || !Number.isFinite(Number(city.x)) || !Number.isFinite(Number(city.y))) continue;
      const cx = Number(city.x);
      const cy = Number(city.y);
      const anchor = this._nearestWorld(cx, cy, snapRadius);
      if (!anchor) continue;
      const vid = i;
      const cityId = city.id != null ? String(city.id) : String(i);
      const kind = city.kind === "ferry" ? "ferry" : "teleport";
      const v = {
        vid,
        kind,
        city: { ...city, id: cityId, x: cx, y: cy, kind },
        cityId,
        name: city.name || cityId,
        anchorCell: anchor.cell,
        anchorX: anchor.x,
        anchorY: anchor.y,
        anchorDist: Math.max(0, Math.hypot(anchor.x - cx, anchor.y - cy)),
        links: new Set(),
      };
      virtuals.set(vid, v);
      cityToVid.set(cityId, vid);
      if (city.id != null) cityToVid.set(city.id, vid);
      cityToVid.set(i, vid);
    }
    const resolveCity = (ref) => {
      if (cityToVid.has(ref)) return cityToVid.get(ref);
      if (typeof ref === "number" && cityToVid.has(String(ref))) return cityToVid.get(String(ref));
      if (typeof ref === "string" && cityToVid.has(Number(ref))) return cityToVid.get(Number(ref));
      return undefined;
    };
    for (const item of rawLinks) {
      const a = Array.isArray(item) ? item[0] : item && (item.a ?? item.from);
      const b = Array.isArray(item) ? item[1] : item && (item.b ?? item.to);
      const va = resolveCity(a);
      const vb = resolveCity(b);
      if (va === undefined || vb === undefined) continue;
      const v1 = virtuals.get(va);
      const v2 = virtuals.get(vb);
      if (!v1 || !v2 || v1 === v2) continue;
      v1.links.add(vb);
      v2.links.add(va);
    }
    if (!virtuals.size) return null;
    const anchorToVids = new Map();
    for (const v of virtuals.values()) {
      if (!anchorToVids.has(v.anchorCell)) anchorToVids.set(v.anchorCell, []);
      anchorToVids.get(v.anchorCell).push(v.vid);
    }
    return { virtuals, anchorToVids };
  }

  _teleportHeuristic(tele, goal, isCave = false) {
    const virtuals = [...tele.virtuals.values()];
    const n = virtuals.length;
    const hV = new Map();
    const visited = new Set();
    const pdist = isCave
      ? (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0))
      : (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const ptOf = (v) => isCave
      ? { x: v.anchorX, y: v.anchorY, z: v.anchorZ }
      : { x: v.anchorX, y: v.anchorY };
    for (const v of virtuals) {
      const d = v.anchorDist + pdist(ptOf(v), goal);
      hV.set(v.vid, d);
    }
    // Solve the relaxed virtual graph: leave at any anchor and walk straight,
    // jump zero-cost along directed links, or walk between anchors and enter.
    for (let iter = 0; iter < n; iter++) {
      let best = null;
      let bestD = Infinity;
      for (const v of virtuals) {
        if (visited.has(v.vid)) continue;
        const d = hV.get(v.vid);
        if (d < bestD) {
          bestD = d;
          best = v;
        }
      }
      if (!best) break;
      visited.add(best.vid);
      for (const u of virtuals) {
        if (visited.has(u.vid)) continue;
        let cand = Infinity;
        if (u.links.has(best.vid)) cand = bestD;
        const walk = u.anchorDist + pdist(ptOf(u), ptOf(best)) + best.anchorDist + bestD;
        if (walk < cand) cand = walk;
        if (cand < hV.get(u.vid)) hV.set(u.vid, cand);
      }
    }
    const bases = virtuals.map((v) => ({
      x: isCave ? v.anchorX : v.anchorX,
      y: v.anchorY,
      z: isCave ? v.anchorZ : 0,
      c: v.anchorDist + hV.get(v.vid),
    }));
    const hVirtual = (vid) => hV.get(vid) ?? 0;
    const hPoint = (x, y, z = 0) => {
      let best = isCave ? Math.hypot(x - goal.x, y - goal.y, z - (goal.z || 0))
        : Math.hypot(x - goal.x, y - goal.y);
      for (const b of bases) {
        const d = isCave
          ? Math.hypot(x - b.x, y - b.y, z - b.z) + b.c
          : Math.hypot(x - b.x, y - b.y) + b.c;
        if (d < best) best = d;
      }
      return best;
    };
    return { hPoint, hVirtual };
  }

  async planWorld(from, to, opts = {}) {
    await this.ensureWorld();
    return this._planWorld(from, to, opts);
  }

  _planWorld(from, to, {
    maxSnap = 40,
    teleports = null,
    useTeleports = true,
    teleportSnap = 80,
  } = {}) {
    const w = this.world;
    const start = this._nearestWorld(from.x, from.y, maxSnap);
    if (!start) return { error: "no-start-dot" };
    const goal = this._nearestWorld(to.x, to.y, maxSnap);
    if (!goal) return { error: "no-goal-dot" };
    if (start.cell === goal.cell) {
      const d = dist2(start.x, start.y, goal.x, goal.y);
      return {
        nodes: [
          { x: start.x, y: start.y },
          { x: goal.x, y: goal.y },
        ],
        distance: d,
        snapStart: start.dist,
        snapGoal: goal.dist,
        teleportHops: 0,
        teleportCities: [],
        ferryHops: 0,
        ferryStops: [],
      };
    }
    const tele = useTeleports && teleports ? this._worldTeleportContext(teleports, teleportSnap) : null;
    const teleH = tele ? this._teleportHeuristic(tele, { x: goal.x, y: goal.y }, false) : null;
    const manual = this.manual && this.manual.points && this.manual.points.length ? this.manual : null;
    const virtualState = (vid) => VIRTUAL_STATE_BASE - vid;
    const isVirtualState = (s) => s <= VIRTUAL_STATE_BASE && s > MANUAL_STATE_BASE;
    const isManualState = (s) => s <= MANUAL_STATE_BASE && s > -100000000;
    const manualState = (idx) => MANUAL_STATE_BASE - idx;
    const manualPointOf = (s) => (manual ? manual.points[MANUAL_STATE_BASE - s] : null);
    const portalSamples = (p) => this._portalSamplesWorld(p);
    const portalState = (inc, e) => (inc << 2) | e;
    const portalPoint = (s) => {
      const pts = portalSamples(s >> 3);
      const i = (s & 3) * 2;
      return [pts[i], pts[i + 1]];
    };
    const portalCell = (s) => {
      const inc = s >> 2;
      const p = inc >> 1;
      return (inc & 1) ? w.pb[p] : w.pa[p];
    };
    const G = { x: goal.x, y: goal.y };
    const gScore = new Map();
    const came = new Map();
    const closed = new Set();
    const heap = new MinHeap();
    const hPoint = (x, y) => (teleH ? teleH.hPoint(x, y) : dist2(x, y, G.x, G.y));
    const hState = (s) => {
      if (isManualState(s)) {
        const ep = manualPointOf(s);
        return ep ? hPoint(ep.x, ep.y) : Infinity;
      }
      if (isVirtualState(s)) {
        const vid = VIRTUAL_STATE_BASE - s;
        if (teleH) return teleH.hVirtual(vid);
        const v = tele.virtuals.get(vid);
        return v ? hPoint(v.city.x, v.city.y) : Infinity;
      }
      const pts = portalSamples(s >> 3);
      const i = (s & 3) * 2;
      return hPoint(pts[i], pts[i + 1]);
    };
    const relax = (state, g, parent, f) => {
      if (closed.has(state)) return;
      if (g < (gScore.get(state) ?? Infinity) - 1e-9) {
        gScore.set(state, g);
        came.set(state, parent);
        heap.push({ s: state, f });
      }
    };
    for (let k = w.cellOffsets[start.cell]; k < w.cellOffsets[start.cell + 1]; k++) {
      const t = w.cellInc[k];
      const p = t >> 1;
      const ninc = t ^ 1;
      const pts = portalSamples(p);
      for (let e = 0; e < 4; e++) {
        const ns = portalState(ninc, e);
        const g = dist2(start.x, start.y, pts[e * 2], pts[e * 2 + 1]);
        relax(ns, g, START_ID, g + hState(ns));
      }
    }
    if (tele) {
      for (const vid of tele.anchorToVids.get(start.cell) || []) {
        const v = tele.virtuals.get(vid);
        const g = dist2(start.x, start.y, v.anchorX, v.anchorY) + v.anchorDist;
        const vs = virtualState(vid);
        relax(vs, g, START_ID, g + hState(vs));
      }
    }
    if (manual) {
      for (const ep of manual.cellPoints.get(start.cell) || []) {
        const g = dist2(start.x, start.y, ep.x, ep.y);
        const ms = manualState(ep.idx);
        relax(ms, g, START_ID, g + hState(ms));
      }
    }
    let found = false;
    while (heap.size) {
      const it = heap.pop();
      const s = it.s;
      if (closed.has(s)) continue;
      closed.add(s);
      if (s === GOAL_ID) {
        found = true;
        break;
      }
      const g = gScore.get(s);
      if (isManualState(s)) {
        const ep = manualPointOf(s);
        if (!ep) continue;
        const C = ep.cell;
        if (C === goal.cell) {
          const total = g + dist2(ep.x, ep.y, G.x, G.y);
          if (total < (gScore.get(GOAL_ID) ?? Infinity)) {
            gScore.set(GOAL_ID, total);
            came.set(GOAL_ID, s);
            heap.push({ s: GOAL_ID, f: total });
          }
          continue;
        }
        for (const eq of ep.adj) {
          if (!eq || eq.idx < 0) continue;
          const ms = manualState(eq.idx);
          const ng = g + dist2(ep.x, ep.y, eq.x, eq.y);
          relax(ms, ng, s, ng + hState(ms));
        }
        for (let k = w.cellOffsets[C]; k < w.cellOffsets[C + 1]; k++) {
          const t = w.cellInc[k];
          const p = t >> 1;
          const ninc = t ^ 1;
          const pts = portalSamples(p);
          for (let e = 0; e < 4; e++) {
            const ns = portalState(ninc, e);
            const ng = g + dist2(ep.x, ep.y, pts[e * 2], pts[e * 2 + 1]);
            relax(ns, ng, s, ng + hState(ns));
          }
        }
        if (tele) {
          for (const vid of tele.anchorToVids.get(C) || []) {
            const v = tele.virtuals.get(vid);
            const ng = g + dist2(ep.x, ep.y, v.anchorX, v.anchorY) + v.anchorDist;
            const vs = virtualState(vid);
            relax(vs, ng, s, ng + hState(vs));
          }
        }
        continue;
      }
      if (isVirtualState(s)) {
        const v = tele.virtuals.get(VIRTUAL_STATE_BASE - s);
        if (!v) continue;
        for (const wvid of v.links) {
          const ws = virtualState(wvid);
          relax(ws, g, s, g + hState(ws));
        }
        const C = v.anchorCell;
        if (C === goal.cell) {
          const total = g + v.anchorDist + dist2(v.anchorX, v.anchorY, G.x, G.y);
          if (total < (gScore.get(GOAL_ID) ?? Infinity)) {
            gScore.set(GOAL_ID, total);
            came.set(GOAL_ID, s);
            heap.push({ s: GOAL_ID, f: total });
          }
        }
        if (manual) {
          for (const ep of manual.cellPoints.get(C) || []) {
            const ng = g + v.anchorDist + dist2(v.anchorX, v.anchorY, ep.x, ep.y);
            const ms = manualState(ep.idx);
            relax(ms, ng, s, ng + hState(ms));
          }
        }
        for (let k = w.cellOffsets[C]; k < w.cellOffsets[C + 1]; k++) {
          const t = w.cellInc[k];
          const p = t >> 1;
          const ninc = t ^ 1;
          const pts = portalSamples(p);
          for (let e = 0; e < 4; e++) {
            const ns = portalState(ninc, e);
            const ng = g + v.anchorDist + dist2(v.anchorX, v.anchorY, pts[e * 2], pts[e * 2 + 1]);
            relax(ns, ng, s, ng + hState(ns));
          }
        }
        continue;
      }
      const [px, py] = portalPoint(s);
      const cell = portalCell(s);
      if (cell === goal.cell) {
        const total = g + dist2(px, py, G.x, G.y);
        if (total < (gScore.get(GOAL_ID) ?? Infinity)) {
          gScore.set(GOAL_ID, total);
          came.set(GOAL_ID, s);
          heap.push({ s: GOAL_ID, f: total });
        }
        continue;
      }
      if (tele) {
        for (const vid of tele.anchorToVids.get(cell) || []) {
          const v = tele.virtuals.get(vid);
          const ng = g + dist2(px, py, v.anchorX, v.anchorY) + v.anchorDist;
          const vs = virtualState(vid);
          relax(vs, ng, s, ng + hState(vs));
        }
      }
      if (manual) {
        for (const ep of manual.cellPoints.get(cell) || []) {
          const ng = g + dist2(px, py, ep.x, ep.y);
          const ms = manualState(ep.idx);
          relax(ms, ng, s, ng + hState(ms));
        }
      }
      const inc = s >> 2;
      for (let k = w.cellOffsets[cell]; k < w.cellOffsets[cell + 1]; k++) {
        const t = w.cellInc[k];
        if (t === inc) continue;
        const q = t >> 1;
        const ninc = t ^ 1;
        const pts = portalSamples(q);
        for (let e = 0; e < 4; e++) {
          const ns = portalState(ninc, e);
          const ng = g + dist2(px, py, pts[e * 2], pts[e * 2 + 1]);
          relax(ns, ng, s, ng + hState(ns));
        }
      }
    }
    if (!found) return { error: "unreachable" };
    const raw = [];
    for (let cur = GOAL_ID; cur !== START_ID; cur = came.get(cur)) {
      raw.push(cur);
      if (cur === undefined) return { error: "unreachable" };
    }
    raw.reverse();
    raw.pop();
    const nodes = [{ x: start.x, y: start.y }];
    let distance = 0;
    const appendNode = (p, force = false) => {
      const last = nodes[nodes.length - 1];
      if (!force && last && !last.virtual && !p.virtual && Math.hypot(last.x - p.x, last.y - p.y) < 1e-9) {
        return;
      }
      nodes.push(p);
    };
    const addStraight = (a, b) => {
      distance += dist2(a.x, a.y, b.x, b.y);
      appendNode(b);
    };
    const addFunnelLeg = (fromPt, target, cells, portals, forceEnd = false) => {
      const segs = this._safePortalSegments(cells, this._routeClearance());
      const pts = this._simplifyWorldPath(
        funnel({ x: fromPt.x, y: fromPt.y }, { x: target.x, y: target.y }, segs)
      );
      for (let i = 1; i < pts.length; i++) {
        distance += dist2(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
        const p = { x: pts[i].x, y: pts[i].y };
        appendNode(p, forceEnd && i === pts.length - 1);
      }
      if (pts.length === 1) addStraight(fromPt, target);
    };
    let curPoint = { x: start.x, y: start.y };
    let curCell = start.cell;
    let idx = 0;
    let finished = false;
    while (idx < raw.length) {
      if (isManualState(raw[idx])) {
        const chain = [];
        while (idx < raw.length && isManualState(raw[idx])) {
          const ep = manualPointOf(raw[idx]);
          if (ep) chain.push(ep);
          idx++;
        }
        if (!chain.length) continue;
        const first = chain[0];
        if (dist2(curPoint.x, curPoint.y, first.x, first.y) > 1e-9) {
          addStraight(curPoint, { x: first.x, y: first.y });
        }
        curPoint = { x: first.x, y: first.y };
        curCell = first.cell;
        for (let ci = 1; ci < chain.length; ci++) {
          const prev = chain[ci - 1];
          const next = chain[ci];
          distance += dist2(prev.x, prev.y, next.x, next.y);
          appendNode({ x: next.x, y: next.y }, true);
          curPoint = { x: next.x, y: next.y };
          curCell = next.cell;
        }
        continue;
      }
      if (isVirtualState(raw[idx])) {
        const chain = [];
        while (idx < raw.length && isVirtualState(raw[idx])) {
          const v = tele.virtuals.get(VIRTUAL_STATE_BASE - raw[idx]);
          if (v) chain.push(v);
          idx++;
        }
        if (!chain.length) continue;
        const first = chain[0];
        const anchorFirst = { x: first.anchorX, y: first.anchorY };
        if (dist2(curPoint.x, curPoint.y, anchorFirst.x, anchorFirst.y) > 1e-9) {
          addStraight(curPoint, anchorFirst);
          curPoint = anchorFirst;
        }
        for (const v of chain) {
          appendNode({
            x: v.city.x, y: v.city.y, virtual: true, kind: v.kind,
            cityId: v.cityId, cityName: v.name, region: v.city.region, z: v.city.z,
          }, true);
        }
        distance += chain[0].anchorDist;
        const lastV = chain[chain.length - 1];
        const anchorLast = { x: lastV.anchorX, y: lastV.anchorY };
        appendNode(anchorLast, true);
        distance += lastV.anchorDist;
        curPoint = anchorLast;
        curCell = lastV.anchorCell;
        continue;
      }
      const group = [];
      while (idx < raw.length && !isVirtualState(raw[idx]) && !isManualState(raw[idx])) {
        group.push(raw[idx]);
        idx++;
      }
      const cells = [curCell];
      const portals = [];
      for (const s of group) {
        const inc = s >> 2;
        const p = inc >> 1;
        portals.push(p);
        cells.push((inc & 1) ? w.pb[p] : w.pa[p]);
      }
      let target;
      let targetIsGoal = false;
      if (idx < raw.length) {
        if (isManualState(raw[idx])) {
          const ep = manualPointOf(raw[idx]);
          if (!ep) return { error: "unreachable" };
          target = { x: ep.x, y: ep.y };
        } else {
          const vFirst = tele.virtuals.get(VIRTUAL_STATE_BASE - raw[idx]);
          if (!vFirst) return { error: "unreachable" };
          target = { x: vFirst.anchorX, y: vFirst.anchorY };
        }
      } else {
        target = { x: goal.x, y: goal.y };
        targetIsGoal = true;
      }
      addFunnelLeg(curPoint, target, cells, portals, targetIsGoal);
      curPoint = target;
      curCell = cells[cells.length - 1];
      if (targetIsGoal) finished = true;
    }
    if (!finished) {
      addStraight(curPoint, { x: goal.x, y: goal.y });
    }
    let teleportHops = 0;
    let ferryHops = 0;
    const teleportCities = [];
    const ferryStops = [];
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].virtual) {
        if (nodes[i].kind === "ferry") ferryStops.push(nodes[i].cityName);
        else teleportCities.push(nodes[i].cityName);
      }
      if (i > 0 && nodes[i].virtual && nodes[i - 1].virtual) {
        if (nodes[i].kind === "ferry") ferryHops++;
        else teleportHops++;
      }
    }
    return {
      nodes,
      distance,
      snapStart: start.dist,
      snapGoal: goal.dist,
      teleportHops,
      teleportCities,
      ferryHops,
      ferryStops,
    };
  }

  _buildManualContext(manual, isCave, cave) {
    const nodes = (manual?.nodes || []).map((n) => ({
      id: String(n.id ?? ""),
      x: Number(n.x) || 0,
      y: Number(n.y) || 0,
      z: Number(n.z) || 0,
      layer: Number.isInteger(n.layer) ? n.layer : 0,
      manual: true,
    }));
    const pointByKey = new Map();
    const points = [];
    const cellPoints = new Map();
    const resolvePoint = (p, layerHint = 0) => {
      const layer = isCave ? (Number.isInteger(p.layer) ? p.layer : layerHint) : 0;
      const x = Number(p.x);
      const y = Number(p.y);
      const z = isCave ? Number(p.z) || 0 : 0;
      const id = p.id != null ? String(p.id) : "";
      const sameCoord = `${layer}|${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      const key = id ? `${layer}|id:${id}` : sameCoord;
      let ep = pointByKey.get(key);
      if (ep) return ep;
      let anchor = null;
      if (isCave) {
        anchor = this._caveNearest(cave, { x, y, z }, 4, { layer });
        if (!anchor) anchor = this._caveNearest(cave, { x, y, z }, 4);
      } else {
        anchor = this._nearestWorld(x, y, 2.5);
      }
      ep = {
        key, id, x, y, z, layer,
        manual: Boolean(p.manual),
        cell: anchor ? (isCave ? anchor.id : anchor.cell) : -1,
        anchorX: anchor ? anchor.x : x,
        anchorY: anchor ? anchor.y : y,
        anchorZ: anchor ? anchor.z : z,
        adj: [],
        idx: -1,
      };
      pointByKey.set(key, ep);
      return ep;
    };
    const edges = [];
    for (const e of manual?.edges || []) {
      if (!e || !e.a || !e.b) continue;
      const a = resolvePoint(e.a);
      const b = resolvePoint(e.b);
      if (a === b) continue;
      edges.push({ a, b });
      a.adj.push(b);
      b.adj.push(a);
    }
    for (const ep of pointByKey.values()) {
      if (ep.cell < 0) continue;
      ep.idx = points.length;
      points.push(ep);
      if (!cellPoints.has(ep.cell)) cellPoints.set(ep.cell, []);
      cellPoints.get(ep.cell).push(ep);
    }
    return { nodes, edges, points, cellPoints };
  }

  applyWorldFixes(overlay = {}) {
    this.fixes = overlay || {};
    this._manualApplied = overlay.manual !== undefined || Boolean(overlay.chunks || overlay.crossPortals);
    this._chunkOverrides = new Map();
    for (const ch of overlay.chunks || []) {
      const ci = this._chunkIndex.get(`${ch.fx},${ch.fy}`);
      if (ci === undefined) continue;
      const cells = Uint16Array.from(ch.cells || []);
      const portals = Uint16Array.from(ch.portals || []);
      this._chunkOverrides.set(ci, {
        cells,
        portals,
        cellCount: Math.floor(cells.length / 4),
        portalCount: Math.floor(portals.length / 2),
      });
    }
    this._crossOverride = overlay.crossPortals ? Uint16Array.from(overlay.crossPortals) : null;
    if (this.world) {
      this._rebuildWorld();
    }
    const manual = overlay.manual !== undefined ? overlay.manual : (this.meta.fixes?.world || {});
    this.manual = this._buildManualContext(manual || {}, false, null);
  }

  async applyCaveFixes(caveId, overlay = {}) {
    const entry = this.caveEntry(caveId);
    if (!entry) throw new Error(`unknown cave ${caveId}`);
    let cave;
    if (overlay && overlay.data) {
      let raw = decodeBase64(overlay.data);
      if (overlay.compressed) raw = await gunzip(raw);
      cave = this._decodeCave(entry, raw);
      this.caveCache.set(entry.id, cave);
    } else {
      cave = await this.loadCave(entry);
    }
    const manual = overlay.manual !== undefined ? overlay.manual : (this.meta.fixes?.caves?.[caveId] || {});
    cave.manual = this._buildManualContext(manual || {}, true, cave);
    return cave;
  }

  caveEntry(regionOrId) {
    return this.caves.find((c) => c.region === regionOrId || c.id === regionOrId) || null;
  }

  async loadCave(regionOrId) {
    const entry = typeof regionOrId === "object" ? regionOrId : this.caveEntry(regionOrId);
    if (!entry) throw new Error(`unknown cave ${regionOrId}`);
    if (this.caveCache.has(entry.id)) {
      const c = this.caveCache.get(entry.id);
      if (typeof c.then !== "function") return c;
      return c;
    }
    const promise = (async () => {
      let raw = this.bytes.subarray(entry.offset, entry.offset + entry.storedBytes);
      if (entry.compressed) raw = await gunzip(raw);
      if (raw.length !== entry.rawBytes) throw new Error(`cave ${entry.id}: raw size mismatch`);
      return this._decodeCave(entry, raw);
    })();
    this.caveCache.set(entry.id, promise);
    const cave = await promise;
    this.caveCache.set(entry.id, cave);
    return cave;
  }

  _decodeCave(entry, raw) {
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    let off = 0;
    const cellCount = dv.getUint32(off, true);
    off += 4;
    const portalCount = dv.getUint32(off, true);
    off += 4;
    const stairCount = dv.getUint32(off, true);
    off += 4;
    const cs = this.cellSize;
    const layers = entry.layers || [];
    const ox = layers.map((l) => Number(l.originX) || 0);
    const oy = layers.map((l) => Number(l.originY) || 0);
    const fx0 = new Uint16Array(cellCount);
    const fy0 = new Uint16Array(cellCount);
    const fx1 = new Uint16Array(cellCount);
    const fy1 = new Uint16Array(cellCount);
    const layer = new Uint16Array(cellCount);
    const corners = new Float32Array(cellCount * 4);
    const x0 = new Float32Array(cellCount);
    const y0 = new Float32Array(cellCount);
    const x1 = new Float32Array(cellCount);
    const y1 = new Float32Array(cellCount);
    for (let i = 0; i < cellCount; i++) {
      fx0[i] = dv.getUint16(off, true);
      fy0[i] = dv.getUint16(off + 2, true);
      fx1[i] = dv.getUint16(off + 4, true);
      fy1[i] = dv.getUint16(off + 6, true);
      for (let c = 0; c < 4; c++) corners[i * 4 + c] = dv.getFloat32(off + 8 + c * 4, true);
      layer[i] = dv.getUint16(off + 24, true);
      const li = layer[i];
      const lx = ox[li] || 0;
      const ly = oy[li] || 0;
      x0[i] = fx0[i] * cs + lx;
      y0[i] = fy0[i] * cs + ly;
      x1[i] = fx1[i] * cs + lx;
      y1[i] = fy1[i] * cs + ly;
      off += 26;
    }
    const pa = new Uint32Array(portalCount);
    const pb = new Uint32Array(portalCount);
    for (let p = 0; p < portalCount; p++) {
      pa[p] = dv.getUint32(off, true);
      pb[p] = dv.getUint32(off + 4, true);
      off += 8;
    }
    const stairs = [];
    for (let i = 0; i < stairCount; i++) {
      const a = dv.getUint32(off, true);
      const b = dv.getUint32(off + 4, true);
      const ax = dv.getFloat32(off + 8, true);
      const ay = dv.getFloat32(off + 12, true);
      const az = dv.getFloat32(off + 16, true);
      const bx = dv.getFloat32(off + 20, true);
      const by = dv.getFloat32(off + 24, true);
      const bz = dv.getFloat32(off + 28, true);
      off += 32;
      stairs.push({ a, b, ax, ay, az, bx, by, bz });
    }
    const stairByKey = new Map();
    for (const s of stairs) stairByKey.set(s.a < s.b ? s.a * 4294967296 + s.b : s.b * 4294967296 + s.a, s);
    const portalX = new Float32Array(portalCount * 2);
    const portalY = new Float32Array(portalCount * 2);
    const portalZ = new Float32Array(portalCount * 2);
    const portalCross = new Float32Array(portalCount);
    const isStairPortal = new Uint8Array(portalCount);
    const cellCross = (i, px, py) => {
      const tx = clamp((px - x0[i]) / (x1[i] - x0[i] || 1), 0, 1);
      const ty = clamp((py - y0[i]) / (y1[i] - y0[i] || 1), 0, 1);
      const c0 = corners[i * 4];
      const c1 = corners[i * 4 + 1];
      const c2 = corners[i * 4 + 2];
      const c3 = corners[i * 4 + 3];
      return (1 - ty) * ((1 - tx) * c0 + tx * c1) + ty * ((1 - tx) * c2 + tx * c3);
    };
    for (let p = 0; p < portalCount; p++) {
      const a = pa[p];
      const b = pb[p];
      const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      const st = stairByKey.get(key);
      if (st && layer[a] !== layer[b]) {
        isStairPortal[p] = 1;
        const aIsA = st.a === a;
        const ax = aIsA ? st.ax : st.bx;
        const ay = aIsA ? st.ay : st.by;
        const az = aIsA ? st.az : st.bz;
        const bx = aIsA ? st.bx : st.ax;
        const by = aIsA ? st.by : st.ay;
        const bz = aIsA ? st.bz : st.az;
        portalX[p * 2] = ax;
        portalY[p * 2] = ay;
        portalZ[p * 2] = az;
        portalX[p * 2 + 1] = bx;
        portalY[p * 2 + 1] = by;
        portalZ[p * 2 + 1] = bz;
        portalCross[p] = Math.hypot(ax - bx, ay - by, az - bz);
      } else {
        if (x1[a] === x0[b] || x1[b] === x0[a]) {
          const mx = Math.max(x0[a], x0[b]);
          const lo = Math.max(y0[a], y0[b]);
          const hi = Math.min(y1[a], y1[b]);
          const my = (lo + hi) * 0.5;
          const mz = cellCross(a, mx, my);
          portalX[p * 2] = portalX[p * 2 + 1] = mx;
          portalY[p * 2] = portalY[p * 2 + 1] = my;
          portalZ[p * 2] = portalZ[p * 2 + 1] = mz;
        } else {
          const my = Math.max(y0[a], y0[b]);
          const lo = Math.max(x0[a], x0[b]);
          const hi = Math.min(x1[a], x1[b]);
          const mx = (lo + hi) * 0.5;
          const mz = cellCross(a, mx, my);
          portalX[p * 2] = portalX[p * 2 + 1] = mx;
          portalY[p * 2] = portalY[p * 2 + 1] = my;
          portalZ[p * 2] = portalZ[p * 2 + 1] = mz;
        }
      }
    }
    const deg = new Uint32Array(cellCount);
    for (let p = 0; p < portalCount; p++) {
      deg[pa[p]]++;
      deg[pb[p]]++;
    }
    const cellOffsets = new Uint32Array(cellCount + 1);
    for (let i = 0; i < cellCount; i++) cellOffsets[i + 1] = cellOffsets[i] + deg[i];
    const cellInc = new Uint32Array(portalCount * 2);
    const cur = new Uint32Array(cellOffsets.subarray(0, cellCount));
    for (let p = 0; p < portalCount; p++) {
      cellInc[cur[pa[p]]++] = p * 2;
      cellInc[cur[pb[p]]++] = p * 2 + 1;
    }
    // Cave spatial buckets in raw metres.
    const B = 64;
    const buckets = new Map();
    const key = (bx, by) => (bx + 32768) * 65536 + (by + 32768);
    for (let i = 0; i < cellCount; i++) {
      const bx0 = Math.floor(x0[i] / B);
      const bx1 = Math.floor((x1[i] - 1e-6) / B);
      const by0 = Math.floor(y0[i] / B);
      const by1 = Math.floor((y1[i] - 1e-6) / B);
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          const k = key(bx, by);
          let arr = buckets.get(k);
          if (!arr) buckets.set(k, (arr = []));
          arr.push(i);
        }
      }
    }
    const cave = {
      entry,
      count: cellCount,
      portalCount,
      fx0, fy0, fx1, fy1, x0, y0, x1, y1,
      layer, corners,
      pa, pb, cellOffsets, cellInc,
      portalX, portalY, portalZ, portalCross, isStairPortal,
      stairs,
      bucketSize: B,
      buckets,
      manual: { nodes: [], edges: [], points: [], cellPoints: new Map() },
    };
    const baseManual = this.meta.fixes?.caves?.[entry.id];
    if (baseManual && (baseManual.nodes?.length || baseManual.edges?.length)) {
      cave.manual = this._buildManualContext(baseManual, true, cave);
    }
    return cave;
  }

  _caveCellZ(cave, i, px, py) {
    const tx = clamp((px - cave.x0[i]) / (cave.x1[i] - cave.x0[i] || 1), 0, 1);
    const ty = clamp((py - cave.y0[i]) / (cave.y1[i] - cave.y0[i] || 1), 0, 1);
    const c = cave.corners;
    const o = i * 4;
    return (1 - ty) * ((1 - tx) * c[o] + tx * c[o + 1]) + ty * ((1 - tx) * c[o + 2] + tx * c[o + 3]);
  }

  _caveNearest(cave, p, maxDistance = 60, opts = {}) {
    const px = Number(p.x) || 0;
    const py = Number(p.y) || 0;
    const pz = Number(p.z) || 0;
    const B = cave.bucketSize;
    const r = Math.ceil(maxDistance / B) + 2;
    const bx = Math.floor(px / B);
    const by = Math.floor(py / B);
    let best = null;
    let bestDist = maxDistance;
    const wantLayer = opts.layer != null ? opts.layer : null;
    const seen = new Set();
    for (let gy = by - r; gy <= by + r; gy++) {
      for (let gx = bx - r; gx <= bx + r; gx++) {
        const arr = cave.buckets.get((gx + 32768) * 65536 + (gy + 32768));
        if (!arr) continue;
        for (const i of arr) {
          if (seen.has(i)) continue;
          seen.add(i);
          if (wantLayer != null && cave.layer[i] !== wantLayer) continue;
          const qx = clamp(px, cave.x0[i], cave.x1[i]);
          const qy = clamp(py, cave.y0[i], cave.y1[i]);
          const qz = this._caveCellZ(cave, i, qx, qy);
          const d = opts.ignoreZ ? Math.hypot(qx - px, qy - py) : Math.hypot(qx - px, qy - py, qz - pz);
          if (d < bestDist || (best && d === bestDist && i < best.id)) {
            bestDist = d;
            best = { id: i, cell: i, x: qx, y: qy, z: qz, dist: d, layer: cave.layer[i] };
            if (d === 0) return best;
          }
        }
      }
    }
    return best;
  }

  async nearestCave(regionOrId, p, maxDistance = 60) {
    const cave = await this.loadCave(regionOrId);
    const hit = this._caveNearest(cave, p, maxDistance);
    if (!hit) return null;
    return { ...hit, cave: cave.entry };
  }

  _cavePortalLRLocal(cave, a, b) {
    const clearance = Number(this.params?.caveClearance) || 0.5;
    if (cave.x1[a] === cave.x0[b] || cave.x1[b] === cave.x0[a]) {
      const x = Math.max(cave.x0[a], cave.x0[b]);
      const lo = Math.max(cave.y0[a], cave.y0[b]);
      const hi = Math.min(cave.y1[a], cave.y1[b]);
      if (cave.x1[a] === cave.x0[b]) return insetPortal({ left: { x, y: hi }, right: { x, y: lo } }, clearance);
      return insetPortal({ left: { x, y: lo }, right: { x, y: hi } }, clearance);
    }
    const y = Math.max(cave.y0[a], cave.y0[b]);
    const lo = Math.max(cave.x0[a], cave.x0[b]);
    const hi = Math.min(cave.x1[a], cave.x1[b]);
    if (cave.y1[a] === cave.y0[b]) return insetPortal({ left: { x: lo, y }, right: { x: hi, y } }, clearance);
    return insetPortal({ left: { x: hi, y }, right: { x: lo, y } }, clearance);
  }

  _caveZAt(cave, layer, x, y) {
    const B = cave.bucketSize;
    const bx = Math.floor(x / B);
    const by = Math.floor(y / B);
    let fallback = null;
    let fallbackD = Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = cave.buckets.get((bx + dx + 32768) * 65536 + (by + dy + 32768));
        if (!arr) continue;
        for (const i of arr) {
          if (cave.layer[i] !== layer) continue;
          if (x >= cave.x0[i] - 1e-6 && x <= cave.x1[i] + 1e-6 && y >= cave.y0[i] - 1e-6 && y <= cave.y1[i] + 1e-6) {
            return this._caveCellZ(cave, i, x, y);
          }
          const cx = clamp(x, cave.x0[i], cave.x1[i]);
          const cy = clamp(y, cave.y0[i], cave.y1[i]);
          const d = Math.hypot(cx - x, cy - y);
          if (d < fallbackD) {
            fallbackD = d;
            fallback = i;
          }
        }
      }
    }
    return fallback != null ? this._caveCellZ(cave, fallback, x, y) : 0;
  }

  async planCave(regionOrId, from, to, opts = {}) {
    const cave = await this.loadCave(regionOrId);
    return this._planCave(cave, from, to, opts);
  }

  _caveTeleportContext(cave, teleports, snapRadius) {
    if (!teleports) return null;
    const stops = Array.isArray(teleports)
      ? teleports
      : Array.isArray(teleports.stops)
        ? teleports.stops
        : teleports.cities;
    if (!Array.isArray(stops) || !stops.length) return null;
    const rawLinks = Array.isArray(teleports.links) ? teleports.links : [];
    const virtuals = new Map();
    const stopToVid = new Map();
    const anchorToVids = new Map();
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i];
      if (!stop || !Number.isFinite(Number(stop.x)) || !Number.isFinite(Number(stop.y))) continue;
      const sx = Number(stop.x);
      const sy = Number(stop.y);
      const sz = Number(stop.z || 0);
      const anchor = this._caveNearest(cave, { x: sx, y: sy, z: sz }, snapRadius);
      if (!anchor) continue;
      const stopKey = String(stop.id != null ? stop.id : i);
      const vid = i;
      const v = {
        vid,
        kind: "teleport",
        cityId: stopKey,
        name: stop.name || stopKey,
        x: sx, y: sy, z: sz,
        anchorCell: anchor.id,
        anchorX: anchor.x,
        anchorY: anchor.y,
        anchorZ: anchor.z,
        anchorDist: anchor.dist,
        links: new Set(),
      };
      virtuals.set(vid, v);
      stopToVid.set(stopKey, vid);
      if (!anchorToVids.has(anchor.id)) anchorToVids.set(anchor.id, []);
      anchorToVids.get(anchor.id).push(vid);
    }
    for (const item of rawLinks) {
      const a = Array.isArray(item) ? item[0] : item && (item.a ?? item.from);
      const b = Array.isArray(item) ? item[1] : item && (item.b ?? item.to);
      const va = a == null ? undefined : stopToVid.get(String(a));
      const vb = b == null ? undefined : stopToVid.get(String(b));
      if (va === undefined || vb === undefined || va === vb) continue;
      const v1 = virtuals.get(va);
      const v2 = virtuals.get(vb);
      if (!v1 || !v2) continue;
      v1.links.add(vb);
    }
    if (!virtuals.size) return null;
    return { virtuals, anchorToVids };
  }

  _planCave(cave, from, to, {
    maxSnap = 60,
    teleports = null,
    useTeleports = true,
    teleportSnap = 40,
  } = {}) {
    const start = this._caveNearest(cave, from, maxSnap);
    if (!start) return { error: "no-start-dot", cave: cave.entry };
    const goal = this._caveNearest(cave, to, maxSnap);
    if (!goal) return { error: "no-goal-dot", cave: cave.entry };
    if (start.id === goal.id) {
      const d = Math.hypot(goal.x - start.x, goal.y - start.y, goal.z - start.z);
      return {
        nodes: [
          { x: start.x, y: start.y, z: start.z, layer: start.layer },
          { x: goal.x, y: goal.y, z: goal.z, layer: goal.layer },
        ],
        distance: d,
        snapStart: start.dist,
        snapGoal: goal.dist,
        teleportHops: 0,
        teleportCities: [],
        ferryHops: 0,
        ferryStops: [],
        cave: cave.entry,
      };
    }
    const tele = useTeleports && teleports ? this._caveTeleportContext(cave, teleports, teleportSnap) : null;
    const teleH = tele ? this._teleportHeuristic(tele, { x: goal.x, y: goal.y, z: goal.z }, true) : null;
    const manual = cave.manual && cave.manual.points && cave.manual.points.length ? cave.manual : null;
    const virtualState = (vid) => VIRTUAL_STATE_BASE - vid;
    const isVirtualState = (s) => s <= VIRTUAL_STATE_BASE && s > MANUAL_STATE_BASE;
    const isManualState = (s) => s <= MANUAL_STATE_BASE && s > -100000000;
    const manualState = (idx) => MANUAL_STATE_BASE - idx;
    const manualPointOf = (s) => (manual ? manual.points[MANUAL_STATE_BASE - s] : null);
    const G = { x: goal.x, y: goal.y, z: goal.z };
    const pdist = (ax, ay, az, bx, by, bz) => Math.hypot(bx - ax, by - ay, bz - az);
    const hPoint = (x, y, z) => (teleH ? teleH.hPoint(x, y, z) : pdist(x, y, z, G.x, G.y, G.z));
    const hState = (s) => {
      if (isManualState(s)) {
        const ep = manualPointOf(s);
        return ep ? hPoint(ep.x, ep.y, ep.z) : Infinity;
      }
      if (isVirtualState(s)) {
        const vid = VIRTUAL_STATE_BASE - s;
        if (teleH) return teleH.hVirtual(vid);
        const v = tele.virtuals.get(vid);
        return v ? hPoint(v.x, v.y, v.z) : Infinity;
      }
      return hPoint(cave.portalX[s], cave.portalY[s], cave.portalZ[s]);
    };
    const gScore = new Map();
    const came = new Map();
    const closed = new Set();
    const heap = new MinHeap();
    const relax = (state, g, parent, f) => {
      if (closed.has(state)) return;
      if (g < (gScore.get(state) ?? Infinity) - 1e-9) {
        gScore.set(state, g);
        came.set(state, parent);
        heap.push({ s: state, f });
      }
    };
    for (let k = cave.cellOffsets[start.cell]; k < cave.cellOffsets[start.cell + 1]; k++) {
      const t = cave.cellInc[k];
      const q = t >> 1;
      const ns = t ^ 1;
      const g =
        pdist(start.x, start.y, start.z, cave.portalX[t], cave.portalY[t], cave.portalZ[t]) +
        cave.portalCross[q];
      relax(ns, g, START_ID, g + hState(ns));
    }
    if (tele) {
      for (const vid of tele.anchorToVids.get(start.cell) || []) {
        const v = tele.virtuals.get(vid);
        const g = pdist(start.x, start.y, start.z, v.anchorX, v.anchorY, v.anchorZ) + v.anchorDist;
        const vs = virtualState(vid);
        relax(vs, g, START_ID, g + hState(vs));
      }
    }
    if (manual) {
      for (const ep of manual.cellPoints.get(start.cell) || []) {
        const g = pdist(start.x, start.y, start.z, ep.x, ep.y, ep.z);
        const ms = manualState(ep.idx);
        relax(ms, g, START_ID, g + hState(ms));
      }
    }
    let found = false;
    while (heap.size) {
      const it = heap.pop();
      const s = it.s;
      if (closed.has(s)) continue;
      closed.add(s);
      if (s === GOAL_ID) {
        found = true;
        break;
      }
      const g = gScore.get(s);
      if (isManualState(s)) {
        const ep = manualPointOf(s);
        if (!ep) continue;
        const C = ep.cell;
        if (C === goal.cell) {
          const total = g + pdist(ep.x, ep.y, ep.z, G.x, G.y, G.z);
          if (total < (gScore.get(GOAL_ID) ?? Infinity)) {
            gScore.set(GOAL_ID, total);
            came.set(GOAL_ID, s);
            heap.push({ s: GOAL_ID, f: total });
          }
          continue;
        }
        for (const eq of ep.adj) {
          if (!eq || eq.idx < 0) continue;
          const ms = manualState(eq.idx);
          const ng = g + pdist(ep.x, ep.y, ep.z, eq.x, eq.y, eq.z);
          relax(ms, ng, s, ng + hState(ms));
        }
        for (let k = cave.cellOffsets[C]; k < cave.cellOffsets[C + 1]; k++) {
          const t = cave.cellInc[k];
          const q = t >> 1;
          const ns = t ^ 1;
          const ng =
            g + pdist(ep.x, ep.y, ep.z, cave.portalX[t], cave.portalY[t], cave.portalZ[t]) +
            cave.portalCross[q];
          relax(ns, ng, s, ng + hState(ns));
        }
        if (tele) {
          for (const vid of tele.anchorToVids.get(C) || []) {
            const v = tele.virtuals.get(vid);
            const ng = g + pdist(ep.x, ep.y, ep.z, v.anchorX, v.anchorY, v.anchorZ) + v.anchorDist;
            const vs = virtualState(vid);
            relax(vs, ng, s, ng + hState(vs));
          }
        }
        continue;
      }
      if (isVirtualState(s)) {
        const v = tele.virtuals.get(VIRTUAL_STATE_BASE - s);
        if (!v) continue;
        for (const wvid of v.links) {
          const ws = virtualState(wvid);
          relax(ws, g, s, g + hState(ws));
        }
        const C = v.anchorCell;
        if (C === goal.cell) {
          const total = g + v.anchorDist + pdist(v.anchorX, v.anchorY, v.anchorZ, G.x, G.y, G.z);
          if (total < (gScore.get(GOAL_ID) ?? Infinity)) {
            gScore.set(GOAL_ID, total);
            came.set(GOAL_ID, s);
            heap.push({ s: GOAL_ID, f: total });
          }
        }
        if (manual) {
          for (const ep of manual.cellPoints.get(C) || []) {
            const ng = g + v.anchorDist + pdist(v.anchorX, v.anchorY, v.anchorZ, ep.x, ep.y, ep.z);
            const ms = manualState(ep.idx);
            relax(ms, ng, s, ng + hState(ms));
          }
        }
        for (let k = cave.cellOffsets[C]; k < cave.cellOffsets[C + 1]; k++) {
          const t = cave.cellInc[k];
          const q = t >> 1;
          const ns = t ^ 1;
          const ng =
            g + v.anchorDist +
            pdist(v.anchorX, v.anchorY, v.anchorZ, cave.portalX[t], cave.portalY[t], cave.portalZ[t]) +
            cave.portalCross[q];
          relax(ns, ng, s, ng + hState(ns));
        }
        continue;
      }
      const cell = this._stateCellCave(cave, s);
      const px = cave.portalX[s];
      const py = cave.portalY[s];
      const pz = cave.portalZ[s];
      if (cell === goal.cell) {
        const total = g + pdist(px, py, pz, G.x, G.y, G.z);
        if (total < (gScore.get(GOAL_ID) ?? Infinity)) {
          gScore.set(GOAL_ID, total);
          came.set(GOAL_ID, s);
          heap.push({ s: GOAL_ID, f: total });
        }
        continue;
      }
      if (tele) {
        for (const vid of tele.anchorToVids.get(cell) || []) {
          const v = tele.virtuals.get(vid);
          const ng = g + pdist(px, py, pz, v.anchorX, v.anchorY, v.anchorZ) + v.anchorDist;
          const vs = virtualState(vid);
          relax(vs, ng, s, ng + hState(vs));
        }
      }
      if (manual) {
        for (const ep of manual.cellPoints.get(cell) || []) {
          const ng = g + pdist(px, py, pz, ep.x, ep.y, ep.z);
          const ms = manualState(ep.idx);
          relax(ms, ng, s, ng + hState(ms));
        }
      }
      for (let k = cave.cellOffsets[cell]; k < cave.cellOffsets[cell + 1]; k++) {
        const t = cave.cellInc[k];
        if (t === s) continue;
        const q = t >> 1;
        const ns = t ^ 1;
        const ng =
          g + pdist(px, py, pz, cave.portalX[t], cave.portalY[t], cave.portalZ[t]) +
          cave.portalCross[q];
        relax(ns, ng, s, ng + hState(ns));
      }
    }
    if (!found) return { error: "unreachable", cave: cave.entry };
    const raw = [];
    for (let cur = GOAL_ID; cur !== START_ID; cur = came.get(cur)) {
      raw.push(cur);
      if (cur === undefined) return { error: "unreachable", cave: cave.entry };
    }
    raw.reverse();
    raw.pop();

    const nodes = [];
    let distance = 0;
    const appendRaw = (pt, force = false) => {
      const last = nodes[nodes.length - 1];
      if (
        !force && last && !last.virtual && !pt.virtual &&
        last.layer === pt.layer &&
        pdist(last.x, last.y, last.z, pt.x, pt.y, pt.z) < 1e-6
      ) {
        return;
      }
      nodes.push(pt);
    };
    const appendStraight = (a, b) => {
      distance += pdist(a.x, a.y, a.z, b.x, b.y, b.z);
      appendRaw({ x: b.x, y: b.y, z: b.z, layer: b.layer }, false);
    };
    const addWalkLeg = (fromPt, fromCell, states, target) => {
      const cells = [fromCell];
      const portals = [];
      for (const s of states) {
        portals.push(s >> 1);
        cells.push(this._stateCellCave(cave, s));
      }
      const legPts = [{ x: fromPt.x, y: fromPt.y, z: fromPt.z, layer: fromPt.layer }];
      const pushLeg = (pt) => legPts.push({ x: pt.x, y: pt.y, z: pt.z, layer: pt.layer });
      const segStart = legPts[0];
      let segLayer = fromPt.layer;
      const pending = [];
      const finishFunnel = (segStartPt, targetPt) => {
        if (pending.length) {
          const rawPts = funnel(
            { x: segStartPt.x, y: segStartPt.y },
            { x: targetPt.x, y: targetPt.y },
            pending
          );
          if (rawPts.length === 1) {
            pushLeg(targetPt);
          } else {
            for (let j = 1; j < rawPts.length; j++) {
              if (j === rawPts.length - 1) {
                pushLeg(targetPt);
              } else {
                const z = this._caveZAt(cave, segLayer, rawPts[j].x, rawPts[j].y);
                pushLeg({ x: rawPts[j].x, y: rawPts[j].y, z, layer: segLayer });
              }
            }
          }
        } else {
          pushLeg(targetPt);
        }
      };
      let curStart = legPts[0];
      for (let i = 0; i < portals.length; i++) {
        const p = portals[i];
        const a = cells[i];
        const b = cells[i + 1];
        if (cave.isStairPortal[p]) {
          const aInc = cave.pa[p] === a ? p * 2 : p * 2 + 1;
          const bInc = aInc ^ 1;
          const sideA = {
            x: cave.portalX[aInc], y: cave.portalY[aInc], z: cave.portalZ[aInc],
            layer: cave.layer[a],
          };
          finishFunnel(curStart, sideA);
          const sideB = {
            x: cave.portalX[bInc], y: cave.portalY[bInc], z: cave.portalZ[bInc],
            layer: cave.layer[b],
          };
          pushLeg(sideB);
          curStart = sideB;
          segLayer = sideB.layer;
          pending.length = 0;
        } else {
          pending.push(this._cavePortalLRLocal(cave, a, b));
        }
      }
      finishFunnel(curStart, target);
      let legDist = 0;
      for (let i = 1; i < legPts.length; i++) {
        legDist += pdist(
          legPts[i - 1].x, legPts[i - 1].y, legPts[i - 1].z,
          legPts[i].x, legPts[i].y, legPts[i].z
        );
        appendRaw(legPts[i]);
      }
      return legDist;
    };
    let curPoint = { x: start.x, y: start.y, z: start.z, layer: start.layer };
    let curCell = start.cell;
    appendRaw(curPoint);
    let idx = 0;
    let finished = false;
    while (idx < raw.length) {
      if (isManualState(raw[idx])) {
        const chain = [];
        while (idx < raw.length && isManualState(raw[idx])) {
          const ep = manualPointOf(raw[idx]);
          if (ep) chain.push(ep);
          idx++;
        }
        if (!chain.length) continue;
        const first = chain[0];
        const firstPt = {
          x: first.x, y: first.y, z: first.z,
          layer: first.layer != null ? first.layer : cave.layer[first.cell],
        };
        if (pdist(curPoint.x, curPoint.y, curPoint.z, firstPt.x, firstPt.y, firstPt.z) > 1e-6) {
          appendStraight(curPoint, firstPt);
        }
        curPoint = firstPt;
        curCell = first.cell;
        for (let ci = 1; ci < chain.length; ci++) {
          const prev = chain[ci - 1];
          const next = chain[ci];
          const prevPt = {
            x: prev.x, y: prev.y, z: prev.z,
            layer: prev.layer != null ? prev.layer : cave.layer[prev.cell],
          };
          const nextPt = {
            x: next.x, y: next.y, z: next.z,
            layer: next.layer != null ? next.layer : cave.layer[next.cell],
          };
          distance += pdist(prevPt.x, prevPt.y, prevPt.z, nextPt.x, nextPt.y, nextPt.z);
          appendRaw(nextPt, true);
          curPoint = nextPt;
          curCell = next.cell;
        }
        continue;
      }
      if (isVirtualState(raw[idx])) {
        const chain = [];
        while (idx < raw.length && isVirtualState(raw[idx])) {
          const v = tele.virtuals.get(VIRTUAL_STATE_BASE - raw[idx]);
          if (v) chain.push(v);
          idx++;
        }
        if (!chain.length) continue;
        const first = chain[0];
        const anchorFirst = {
          x: first.anchorX, y: first.anchorY, z: first.anchorZ,
          layer: cave.layer[first.anchorCell],
        };
        if (pdist(curPoint.x, curPoint.y, curPoint.z, anchorFirst.x, anchorFirst.y, anchorFirst.z) > 1e-6) {
          appendStraight(curPoint, anchorFirst);
        }
        curPoint = anchorFirst;
        for (const v of chain) {
          appendRaw({
            x: v.x, y: v.y, z: v.z, virtual: true, kind: v.kind,
            cityId: v.cityId, cityName: v.name, region: cave.entry.region,
            layer: cave.layer[v.anchorCell],
          }, true);
        }
        distance += chain[0].anchorDist;
        const lastV = chain[chain.length - 1];
        const anchorLast = {
          x: lastV.anchorX, y: lastV.anchorY, z: lastV.anchorZ,
          layer: cave.layer[lastV.anchorCell],
        };
        appendRaw(anchorLast, true);
        distance += lastV.anchorDist;
        curPoint = anchorLast;
        curCell = lastV.anchorCell;
        continue;
      }
      const group = [];
      while (
        idx < raw.length &&
        !isVirtualState(raw[idx]) &&
        !isManualState(raw[idx])
      ) {
        group.push(raw[idx]);
        idx++;
      }
      let target;
      let targetIsGoal = false;
      if (idx < raw.length) {
        if (isManualState(raw[idx])) {
          const ep = manualPointOf(raw[idx]);
          if (!ep) return { error: "unreachable", cave: cave.entry };
          target = {
            x: ep.x, y: ep.y, z: ep.z,
            layer: ep.layer != null ? ep.layer : cave.layer[ep.cell],
          };
        } else {
          const vFirst = tele.virtuals.get(VIRTUAL_STATE_BASE - raw[idx]);
          if (!vFirst) return { error: "unreachable", cave: cave.entry };
          target = {
            x: vFirst.anchorX, y: vFirst.anchorY, z: vFirst.anchorZ,
            layer: cave.layer[vFirst.anchorCell],
          };
        }
      } else {
        target = { x: goal.x, y: goal.y, z: goal.z, layer: goal.layer };
        targetIsGoal = true;
      }
      distance += addWalkLeg(curPoint, curCell, group, target);
      curPoint = target;
      if (group.length) curCell = this._stateCellCave(cave, group[group.length - 1]);
      if (targetIsGoal) finished = true;
    }
    if (!finished) {
      appendStraight(curPoint, { x: goal.x, y: goal.y, z: goal.z, layer: goal.layer });
    }
    let teleportHops = 0;
    const teleportCities = [];
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].virtual) teleportCities.push(nodes[i].cityName);
      if (i > 0 && nodes[i].virtual && nodes[i - 1].virtual) teleportHops++;
    }
    return {
      nodes,
      distance,
      snapStart: start.dist,
      snapGoal: goal.dist,
      teleportHops,
      teleportCities,
      ferryHops: 0,
      ferryStops: [],
      cave: cave.entry,
    };
  }

  _stateCellCave(cave, s) {
    const p = s >> 1;
    return (s & 1) ? cave.pb[p] : cave.pa[p];
  }
}

export async function parseMeshOsnav(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 24) throw new Error("osnav file too short");
  const magic = String.fromCharCode(...bytes.slice(0, 8)).replace(/\0+$/, "");
  if (magic !== "OSNAV01") throw new Error(`bad mesh osnav magic ${magic}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = dv.getUint32(8, true);
  if (24 + headerLen > bytes.length) throw new Error("mesh header truncated");
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(24, 24 + headerLen)));
  return new MeshNavGraph(bytes, meta, headerLen);
}
