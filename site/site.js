const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const TAU = Math.PI * 2;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (a, b, t) => a + (b - a) * t;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const COLORS = {
  bg: "#080808",
  ink: "#f2f0eb",
  muted: "#8a8883",
  faint: "#5d5a56",
  line: "rgba(255, 255, 255, 0.055)",
  lineStrong: "rgba(255, 255, 255, 0.11)",
  red: "#e1263a",
  redBright: "#ff586b",
  open: "#63d6a4",
  edge: "#ffb863",
};

function monoFont(size, weight = 500) {
  return `${weight} ${size}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function fitCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const bw = Math.round(rect.width * dpr);
  const bh = Math.round(rect.height * dpr);
  if (canvas.width !== bw) canvas.width = bw;
  if (canvas.height !== bh) canvas.height = bh;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: rect.width, h: rect.height, dpr };
}

function canvasPoint(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function setTryText(element, text, action) {
  if (!element) return;
  element.textContent = "";
  element.append(text, " ");
  const span = document.createElement("span");
  span.className = "try-act";
  span.textContent = action;
  element.append(span);
}

const REPO_URL = "https://github.com/turkerdev/osnav";
const LOCAL_PREVIEW_URL = "http://127.0.0.1:4173/";

function isLocalPreviewHost() {
  const host = location.hostname;
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host.endsWith(".localhost")
  );
}

function updatePreviewLinks() {
  const local = isLocalPreviewHost();
  const host = location.hostname && location.hostname !== "0.0.0.0" ? location.hostname : "127.0.0.1";
  const preview = `http://${host}:4173/`;
  $$("[data-preview-link]").forEach((link) => {
    if (local) {
      link.href = preview;
      link.removeAttribute("target");
      link.removeAttribute("rel");
    } else {
      link.href = REPO_URL;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    const label = link.querySelector("[data-preview-label]");
    if (label) {
      const text = local ? link.dataset.labelLocal : link.dataset.labelHosted;
      if (text) label.textContent = text;
    }
  });
  $$("[data-preview-url]").forEach((node) => {
    node.textContent = LOCAL_PREVIEW_URL;
  });
}

function setupTabsets() {
  $$("[data-tabset]").forEach((root) => {
    const tabs = $$('.tabs [role="tab"][data-tab]', root);
    const panels = $$('[role="tabpanel"][data-panel]', root);
    if (!tabs.length) return;

    const activate = (name, focus = false) => {
      let activeTab = null;
      tabs.forEach((tab) => {
        const active = tab.dataset.tab === name;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        if (active) activeTab = tab;
      });
      panels.forEach((panel) => {
        panel.hidden = panel.dataset.panel !== name;
      });
      if (focus && activeTab) activeTab.focus();
    };

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => activate(tab.dataset.tab));
      tab.addEventListener("keydown", (event) => {
        let next = null;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
        if (event.key === "Home") next = 0;
        if (event.key === "End") next = tabs.length - 1;
        if (next === null) return;
        event.preventDefault();
        activate(tabs[next].dataset.tab, true);
      });
    });
  });
}

function setupFileExplorer() {
  const root = $("#fileExplorer");
  if (!root) return;
  const segments = $$("[data-seg]", root);
  const details = $$("[data-detail]", root);

  const activate = (name, focus = false) => {
    let activeSegment = null;
    segments.forEach((segment) => {
      const active = segment.dataset.seg === name;
      segment.setAttribute("aria-selected", String(active));
      segment.tabIndex = active ? 0 : -1;
      if (active) activeSegment = segment;
    });
    details.forEach((detail) => {
      detail.hidden = detail.dataset.detail !== name;
    });
    if (focus && activeSegment) activeSegment.focus();
  };

  segments.forEach((segment, index) => {
    segment.addEventListener("click", () => activate(segment.dataset.seg));
    segment.addEventListener("keydown", (event) => {
      let next = null;
      if (event.key === "ArrowRight") next = (index + 1) % segments.length;
      if (event.key === "ArrowLeft") next = (index - 1 + segments.length) % segments.length;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = segments.length - 1;
      if (next === null) return;
      event.preventDefault();
      activate(segments[next].dataset.seg, true);
    });
  });
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

function setupCopyButtons() {
  $$("[data-copy]").forEach((button) => {
    let resetTimer = 0;
    button.addEventListener("click", async () => {
      const ok = await copyText(button.dataset.copy);
      const label = $(".copy-label", button);
      button.classList.toggle("is-copied", ok);
      if (label) label.textContent = ok ? "copied" : "failed";
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        button.classList.remove("is-copied");
        if (label) label.textContent = "copy";
      }, 1500);
    });
  });
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return total;
}

function cumulativeLengths(points) {
  const cumulative = [0];
  for (let i = 1; i < points.length; i += 1) {
    cumulative.push(
      cumulative[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y),
    );
  }
  return cumulative;
}

function pointAlong(points, cumulative, distance) {
  if (!points.length) return { x: 0, y: 0 };
  const total = cumulative[cumulative.length - 1];
  const target = clamp(distance, 0, total);
  for (let i = 1; i < points.length; i += 1) {
    if (cumulative[i] >= target) {
      const span = cumulative[i] - cumulative[i - 1];
      const t = span > 0 ? (target - cumulative[i - 1]) / span : 0;
      return {
        x: lerp(points[i - 1].x, points[i].x, t),
        y: lerp(points[i - 1].y, points[i].y, t),
      };
    }
  }
  return points[points.length - 1];
}

function subPolyline(points, cumulative, from, to) {
  if (!points.length) return [];
  const start = pointAlong(points, cumulative, from);
  const end = pointAlong(points, cumulative, to);
  const result = [start];
  for (let i = 1; i < points.length - 1; i += 1) {
    if (cumulative[i] > from && cumulative[i] < to) result.push(points[i]);
  }
  result.push(end);
  return result;
}

function sampleQuadratic(p0, cp, p1, steps = 24) {
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const inv = 1 - t;
    points.push({
      x: inv * inv * p0.x + 2 * inv * t * cp.x + t * t * p1.x,
      y: inv * inv * p0.y + 2 * inv * t * cp.y + t * t * p1.y,
    });
  }
  return points;
}

function initHeroField() {
  const canvas = $("#heroField");
  if (!canvas) return;
  let ctx = null;
  let w = 0;
  let h = 0;
  let nodes = [];
  let links = [];
  let route = null;
  let routeCum = [];
  let routeLength = 0;
  let raf = 0;
  let visible = true;
  let reduced = reducedMotion.matches;

  function rebuild() {
    const random = mulberry32(0x05a03);
    const count = clamp(Math.round((w * h) / 21000), 26, 74);
    const routePicks = [];
    nodes = [];
    for (let i = 0; i < count; i += 1) {
      nodes.push({
        x: 0.035 + random() * 0.93,
        y: 0.075 + random() * 0.85,
        r: 0.9 + random() * 1.5,
        tw: random() * TAU,
        speed: 0.35 + random() * 0.8,
      });
    }
    links = [];
    const maxDist = Math.min(w, h) * 0.25;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const dx = (nodes[i].x - nodes[j].x) * w;
        const dy = (nodes[i].y - nodes[j].y) * h;
        const distance = Math.hypot(dx, dy);
        if (distance < maxDist) {
          links.push({ a: i, b: j, strength: 1 - distance / maxDist });
        }
      }
    }
    const targetCount = 7;
    for (let i = 0; i < targetCount; i += 1) {
      const tx = 0.05 + (0.9 * i) / (targetCount - 1);
      const ty = 0.52 + 0.25 * Math.sin(i * 1.18 + 0.4);
      let best = -1;
      let bestDist = Infinity;
      for (let n = 0; n < nodes.length; n += 1) {
        if (routePicks.includes(n)) continue;
        const dx = (nodes[n].x - tx) * w;
        const dy = (nodes[n].y - ty) * h;
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
          bestDist = d;
          best = n;
        }
      }
      if (best >= 0) routePicks.push(best);
    }
    routePicks.sort((a, b) => nodes[a].x - nodes[b].x);
    route = routePicks.map((index) => ({ x: nodes[index].x * w, y: nodes[index].y * h }));
    routeCum = cumulativeLengths(route);
    routeLength = routeCum[routeCum.length - 1] || 1;
  }

  function draw(now) {
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    const routeSet = new Set();
    if (route) {
      for (const link of links) {
        const a = nodes[link.a];
        const b = nodes[link.b];
        ctx.beginPath();
        ctx.moveTo(a.x * w, a.y * h);
        ctx.lineTo(b.x * w, b.y * h);
        ctx.strokeStyle = `rgba(242, 240, 235, ${0.035 + link.strength * 0.055})`;
        ctx.lineWidth = 0.75;
        ctx.stroke();
      }
    }
    if (!route) return;
    route.forEach((point, index) => {
      for (let n = 0; n < nodes.length; n += 1) {
        if (Math.abs(nodes[n].x * w - point.x) < 0.01 && Math.abs(nodes[n].y * h - point.y) < 0.01) {
          routeSet.add(n);
        }
      }
    });
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const twinkle = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(now * 0.00055 * node.speed + node.tw);
      ctx.beginPath();
      ctx.arc(node.x * w, node.y * h, node.r, 0, TAU);
      ctx.fillStyle = routeSet.has(i)
        ? `rgba(242, 240, 235, ${0.32 + twinkle * 0.28})`
        : `rgba(242, 240, 235, ${0.1 + twinkle * 0.11})`;
      ctx.fill();
    }
    ctx.save();
    ctx.beginPath();
    route.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.strokeStyle = "rgba(225, 38, 58, 0.2)";
    ctx.lineWidth = 1.2;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();

    const cycle = 10500;
    const t = reduced ? 0.62 : ((now % cycle) + cycle) % cycle / cycle;
    const headDist = t * routeLength;
    const trailDist = Math.max(0, headDist - routeLength * 0.3);
    const trail = subPolyline(route, routeCum, trailDist, headDist);
    const head = pointAlong(route, routeCum, headDist);
    if (trail.length > 1) {
      const gradient = ctx.createLinearGradient(trail[0].x, trail[0].y, head.x, head.y);
      gradient.addColorStop(0, "rgba(225, 38, 58, 0)");
      gradient.addColorStop(0.45, "rgba(225, 38, 58, 0.48)");
      gradient.addColorStop(1, "rgba(255, 88, 107, 0.9)");
      ctx.save();
      ctx.beginPath();
      trail.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.strokeStyle = gradient;
      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.shadowColor = "rgba(225, 38, 58, 0.7)";
      ctx.shadowBlur = 12;
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.shadowColor = "rgba(225, 38, 58, 0.9)";
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 2.4, 0, TAU);
    ctx.fillStyle = "#ffd6da";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(head.x, head.y, 5.5, 0, TAU);
    ctx.strokeStyle = "rgba(255, 88, 107, 0.4)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  function frame(now) {
    raf = 0;
    if (!visible) return;
    draw(now);
    if (!reduced) raf = requestAnimationFrame(frame);
  }

  function kick() {
    if (raf || reduced || !visible) return;
    raf = requestAnimationFrame(frame);
  }

  function resize() {
    const fit = fitCanvas(canvas);
    if (!fit) return;
    ctx = fit.ctx;
    w = fit.w;
    h = fit.h;
    rebuild();
    draw(performance.now());
  }

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(resize).observe(canvas);
  } else {
    window.addEventListener("resize", resize);
  }
  if (typeof IntersectionObserver !== "undefined") {
    new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      if (visible) {
        draw(performance.now());
        kick();
      }
    }).observe(canvas);
  }
  reducedMotion.addEventListener("change", (event) => {
    reduced = event.matches;
    if (reduced) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      draw(performance.now());
    } else {
      kick();
    }
  });
  resize();
  kick();
}

const GRID_COLS = 30;
const GRID_ROWS = 16;
const CELL_METERS = 2;
const GRID_DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function blockRect(blocked, cols, rows, x, y, width, height) {
  for (let yy = Math.max(0, y); yy < Math.min(rows, y + height); yy += 1) {
    for (let xx = Math.max(0, x); xx < Math.min(cols, x + width); xx += 1) {
      blocked[yy * cols + xx] = 1;
    }
  }
}

function createRoutePreset(definition) {
  const blocked = new Uint8Array(GRID_COLS * GRID_ROWS);
  blockRect(blocked, GRID_COLS, GRID_ROWS, 0, 0, GRID_COLS, 1);
  blockRect(blocked, GRID_COLS, GRID_ROWS, 0, GRID_ROWS - 1, GRID_COLS, 1);
  blockRect(blocked, GRID_COLS, GRID_ROWS, 0, 0, 1, GRID_ROWS);
  blockRect(blocked, GRID_COLS, GRID_ROWS, GRID_COLS - 1, 0, 1, GRID_ROWS);
  for (const wall of definition.walls || []) {
    blockRect(blocked, GRID_COLS, GRID_ROWS, wall.x, wall.y, wall.w, wall.h);
  }
  const clearCell = (cell) => {
    if (!cell) return;
    if (cell.x > 0 && cell.x < GRID_COLS - 1 && cell.y > 0 && cell.y < GRID_ROWS - 1) {
      blocked[cell.y * GRID_COLS + cell.x] = 0;
    }
  };
  clearCell(definition.start);
  clearCell(definition.end);
  for (const teleport of definition.teleports || []) {
    clearCell(teleport.from);
    clearCell(teleport.to);
  }
  const links = (definition.teleports || []).map((teleport, index) => ({
    id: index,
    kind: "teleport",
    a: teleport.from,
    b: teleport.to,
    cost: 0.5,
    bidirectional: true,
  }));
  return { ...definition, blocked, links };
}

const ROUTE_PRESETS = {
  plaza: createRoutePreset({
    name: "plaza",
    start: { x: 4, y: 10 },
    end: { x: 24, y: 5 },
    walls: [
      { x: 14, y: 1, w: 1, h: 13 },
      { x: 4, y: 2, w: 4, h: 3 },
      { x: 21, y: 2, w: 3, h: 2 },
      { x: 7, y: 9, w: 3, h: 2 },
      { x: 20, y: 10, w: 4, h: 3 },
    ],
  }),
  stairs: createRoutePreset({
    name: "stairs",
    start: { x: 4, y: 3 },
    end: { x: 25, y: 3 },
    walls: [
      { x: 14, y: 1, w: 1, h: 11 },
      { x: 20, y: 4, w: 1, h: 11 },
      { x: 4, y: 7, w: 6, h: 1 },
      { x: 24, y: 8, w: 4, h: 3 },
    ],
    stairs: { x: 15, y: 4, w: 5, h: 8 },
  }),
  teleport: createRoutePreset({
    name: "teleport",
    start: { x: 4, y: 11 },
    end: { x: 25, y: 11 },
    walls: [
      { x: 14, y: 1, w: 2, h: 14 },
      { x: 5, y: 7, w: 3, h: 1 },
      { x: 21, y: 8, w: 3, h: 1 },
      { x: 2, y: 2, w: 2, h: 2 },
    ],
    teleports: [
      {
        from: { x: 10, y: 4 },
        to: { x: 19, y: 4 },
      },
    ],
    abyss: { x: 14, y: 1, w: 2, h: 14 },
  }),
};

const ROUTE_HINTS = {
  plaza: ["a small town square.", "drag A or B to move the route."],
  stairs: ["a stepped passage.", "the route climbs the stairs to reach B."],
  teleport: ["a chasm with no shared edge.", "the only crossing is the teleport portal."],
};

function simplifyGridChunk(cells) {
  if (cells.length <= 2) return cells.slice();
  const result = [cells[0]];
  for (let i = 1; i < cells.length - 1; i += 1) {
    const dx1 = cells[i].x - cells[i - 1].x;
    const dy1 = cells[i].y - cells[i - 1].y;
    const dx2 = cells[i + 1].x - cells[i].x;
    const dy2 = cells[i + 1].y - cells[i].y;
    if (dx1 !== dx2 || dy1 !== dy2) result.push(cells[i]);
  }
  result.push(cells[cells.length - 1]);
  return result;
}

function planGrid({ cols, rows, start, end, isBlocked, links = [] }) {
  const total = cols * rows;
  const startIndex = start.y * cols + start.x;
  const endIndex = end.y * cols + end.x;
  const dist = new Float64Array(total).fill(Infinity);
  const previous = new Int32Array(total).fill(-1);
  const previousLink = new Int32Array(total).fill(-1);
  const visited = new Uint8Array(total);
  const outgoing = new Map();

  links.forEach((link, index) => {
    const add = (from, to) => {
      const key = from.y * cols + from.x;
      if (!outgoing.has(key)) outgoing.set(key, []);
      outgoing.get(key).push({ to: to.y * cols + to.x, cost: link.cost ?? 1, index });
    };
    add(link.a, link.b);
    if (link.bidirectional !== false) add(link.b, link.a);
  });

  dist[startIndex] = 0;
  for (let iteration = 0; iteration < total; iteration += 1) {
    let current = -1;
    let best = Infinity;
    for (let i = 0; i < total; i += 1) {
      if (!visited[i] && dist[i] < best) {
        best = dist[i];
        current = i;
      }
    }
    if (current === -1) break;
    visited[current] = 1;
    if (current === endIndex) break;

    const cx = current % cols;
    const cy = (current - cx) / cols;
    for (const [dx, dy] of GRID_DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      if (isBlocked(nx, ny)) continue;
      const next = ny * cols + nx;
      const alt = dist[current] + 1;
      if (alt < dist[next]) {
        dist[next] = alt;
        previous[next] = current;
        previousLink[next] = -1;
      }
    }
    const extra = outgoing.get(current);
    if (extra) {
      for (const edge of extra) {
        if (isBlocked(edge.to % cols, Math.floor(edge.to / cols))) continue;
        const alt = dist[current] + edge.cost;
        if (alt < dist[edge.to]) {
          dist[edge.to] = alt;
          previous[edge.to] = current;
          previousLink[edge.to] = edge.index;
        }
      }
    }
  }

  if (!Number.isFinite(dist[endIndex])) return null;

  const reversed = [];
  let cursor = endIndex;
  while (cursor !== -1) {
    const x = cursor % cols;
    const y = (cursor - x) / cols;
    const linkIndex = previousLink[cursor];
    reversed.push({
      cell: { x, y },
      link: linkIndex >= 0 ? links[linkIndex] : null,
    });
    cursor = previous[cursor];
  }
  reversed.reverse();

  const nodes = reversed.map((entry) => entry.cell);
  const chunks = [];
  const jumps = [];
  let chunk = [nodes[0]];
  for (let i = 1; i < reversed.length; i += 1) {
    const entry = reversed[i];
    if (entry.link) {
      chunks.push(chunk);
      jumps.push({
        kind: entry.link.kind || "link",
        from: reversed[i - 1].cell,
        to: entry.cell,
        link: entry.link,
      });
      chunk = [entry.cell];
    } else {
      chunk.push(entry.cell);
    }
  }
  chunks.push(chunk);
  return { nodes, chunks, jumps, cost: dist[endIndex] };
}

function gridLayout(w, h, topPad = 28, sidePad = 16, bottomPad = 12) {
  const availableW = w - sidePad * 2;
  const availableH = h - topPad - bottomPad;
  const cell = Math.min(availableW / GRID_COLS, availableH / GRID_ROWS);
  const gridW = cell * GRID_COLS;
  const gridH = cell * GRID_ROWS;
  return {
    cell,
    ox: (w - gridW) / 2,
    oy: topPad + (availableH - gridH) / 2,
    gridW,
    gridH,
  };
}

function cellCenter(layout, x, y) {
  return {
    x: layout.ox + (x + 0.5) * layout.cell,
    y: layout.oy + (y + 0.5) * layout.cell,
  };
}

function pixelToCell(layout, x, y) {
  return {
    x: clamp(Math.floor((x - layout.ox) / layout.cell), 0, GRID_COLS - 1),
    y: clamp(Math.floor((y - layout.oy) / layout.cell), 0, GRID_ROWS - 1),
  };
}

function nearestWalkable(cols, rows, isBlocked, target) {
  let best = null;
  let bestDist = Infinity;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      if (isBlocked(x, y)) continue;
      const dx = x - target.x;
      const dy = y - target.y;
      const distance = dx * dx + dy * dy;
      if (distance < bestDist) {
        bestDist = distance;
        best = { x, y };
      }
    }
  }
  return best || { ...target };
}

function drawHatch(ctx, x, y, w, h, color, spacing = 6, lineWidth = 1) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  for (let offset = -h; offset < w + h; offset += spacing) {
    ctx.beginPath();
    ctx.moveTo(x + offset, y + h);
    ctx.lineTo(x + offset + h, y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawGridBase(ctx, layout, options) {
  const { cell, ox, oy, gridW, gridH } = layout;
  const cols = options.cols || GRID_COLS;
  const rows = options.rows || GRID_ROWS;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const px = ox + x * cell;
      const py = oy + y * cell;
      const border = x === 0 || y === 0 || x === cols - 1 || y === rows - 1;
      const blocked = options.isBlocked(x, y);
      if (blocked) {
        ctx.fillStyle = border ? "#0e0e0d" : "#151514";
        ctx.fillRect(px, py, cell + 0.4, cell + 0.4);
        if (!border) {
          drawHatch(ctx, px, py, cell, cell, "rgba(255,255,255,0.075)", Math.max(5, cell * 0.32));
        }
      } else {
        ctx.fillStyle = (x + y) % 2 === 0 ? "#0d0d0c" : "#0c0c0b";
        ctx.fillRect(px, py, cell + 0.4, cell + 0.4);
      }
    }
  }
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.035)";
  ctx.lineWidth = 0.75;
  ctx.beginPath();
  for (let x = 0; x <= cols; x += 1) {
    const px = ox + x * cell;
    ctx.moveTo(px, oy);
    ctx.lineTo(px, oy + gridH);
  }
  for (let y = 0; y <= rows; y += 1) {
    const py = oy + y * cell;
    ctx.moveTo(ox, py);
    ctx.lineTo(ox + gridW, py);
  }
  ctx.stroke();
  ctx.strokeStyle = "#282624";
  ctx.lineWidth = 1;
  ctx.strokeRect(ox + 0.5, oy + 0.5, gridW - 1, gridH - 1);
  ctx.restore();
}

function drawCanvasLabels(ctx, w, left, right) {
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.font = monoFont(9, 600);
  ctx.fillStyle = "#6b6863";
  ctx.textAlign = "left";
  ctx.fillText(left, 30, 18);
  ctx.font = monoFont(9, 500);
  ctx.fillStyle = "#4f4d49";
  ctx.textAlign = "right";
  ctx.fillText(right, w - 30, 18);
  ctx.restore();
}

function drawCanvasBackdrop(ctx, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, w, h);
  const glow = ctx.createRadialGradient(w * 0.82, h * 0.12, 0, w * 0.82, h * 0.12, Math.max(w, h) * 0.75);
  glow.addColorStop(0, "rgba(225, 38, 58, 0.055)");
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
}

function teleportControl(layout, p0, p1) {
  return {
    x: (p0.x + p1.x) / 2,
    y: Math.min(p0.y, p1.y) - layout.cell * 1.35,
  };
}

function edgeControl(layout, p0, p1) {
  return {
    x: (p0.x + p1.x) / 2,
    y: Math.min(p0.y, p1.y) - layout.cell * 1.9,
  };
}

function linkArcPoints(layout, jump) {
  const p0 = cellCenter(layout, jump.from.x, jump.from.y);
  const p1 = cellCenter(layout, jump.to.x, jump.to.y);
  const control = jump.kind === "teleport" ? teleportControl(layout, p0, p1) : edgeControl(layout, p0, p1);
  return sampleQuadratic(p0, control, p1, jump.kind === "teleport" ? 26 : 30);
}

function buildGeometry(layout, route) {
  const parts = [];
  route.chunks.forEach((chunk, index) => {
    if (index > 0) {
      const jump = route.jumps[index - 1];
      parts.push({
        kind: jump.kind === "teleport" ? "teleport" : "edge",
        pts: linkArcPoints(layout, jump),
      });
    }
    const simplified = simplifyGridChunk(chunk);
    if (simplified.length) {
      parts.push({
        kind: "walk",
        pts: simplified.map((cell) => cellCenter(layout, cell.x, cell.y)),
      });
    }
  });
  let total = 0;
  for (const part of parts) {
    part.cum = cumulativeLengths(part.pts);
    part.length = part.cum[part.cum.length - 1] || 0;
    total += part.length;
  }
  return { parts, total };
}

function strokeGeometryPart(ctx, kind, points, cell) {
  if (points.length < 2) return;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  if (kind === "walk") {
    ctx.shadowColor = "rgba(225, 38, 58, 0.65)";
    ctx.shadowBlur = 11;
    ctx.strokeStyle = COLORS.red;
    ctx.lineWidth = Math.max(2.3, cell * 0.145);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255, 225, 228, 0.5)";
    ctx.lineWidth = Math.max(0.75, cell * 0.032);
    ctx.stroke();
  } else if (kind === "teleport") {
    ctx.setLineDash([Math.max(4, cell * 0.2), Math.max(4, cell * 0.18)]);
    ctx.shadowColor = "rgba(255, 88, 107, 0.7)";
    ctx.shadowBlur = 10;
    ctx.strokeStyle = COLORS.redBright;
    ctx.lineWidth = Math.max(2.1, cell * 0.12);
    ctx.stroke();
  } else {
    ctx.shadowColor = "rgba(255, 184, 99, 0.65)";
    ctx.shadowBlur = 11;
    ctx.strokeStyle = COLORS.edge;
    ctx.lineWidth = Math.max(2.2, cell * 0.125);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255, 240, 218, 0.6)";
    ctx.lineWidth = Math.max(0.75, cell * 0.03);
    ctx.stroke();
  }
  ctx.restore();
}

function drawGeometry(ctx, geometry, progress, cell) {
  const budget = geometry.total * clamp(progress, 0, 1);
  let remaining = budget;
  let head = null;
  for (const part of geometry.parts) {
    if (remaining <= 0) break;
    if (part.length <= 0) {
      head = part.pts[part.pts.length - 1] || head;
      continue;
    }
    if (remaining >= part.length) {
      strokeGeometryPart(ctx, part.kind, part.pts, cell);
      remaining -= part.length;
      head = part.pts[part.pts.length - 1];
      continue;
    }
    const partial = subPolyline(part.pts, part.cum, 0, remaining);
    strokeGeometryPart(ctx, part.kind, partial, cell);
    head = partial[partial.length - 1] || null;
    remaining = 0;
  }
  return head;
}

function drawHeadMarker(ctx, point, color = COLORS.red) {
  if (!point) return;
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.arc(point.x, point.y, 5.4, 0, TAU);
  ctx.fillStyle = "rgba(255, 245, 243, 0.95)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(point.x, point.y, 2.5, 0, TAU);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.restore();
}

function markerRadius(layout) {
  return Math.max(8, layout.cell * 0.36);
}

function drawEndpointMarker(ctx, point, label, kind, radius, active = false) {
  const r = radius * (active ? 1.12 : 1);
  ctx.save();
  if (kind === "start") {
    ctx.beginPath();
    ctx.arc(point.x, point.y, r + 3.5, 0, TAU);
    ctx.strokeStyle = active ? "rgba(242, 240, 235, 0.6)" : "rgba(242, 240, 235, 0.24)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(point.x, point.y, r, 0, TAU);
    ctx.fillStyle = COLORS.ink;
    ctx.shadowColor = "rgba(242, 240, 235, 0.45)";
    ctx.shadowBlur = active ? 16 : 10;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#090909";
    ctx.font = monoFont(Math.round(r * 1.12), 700);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, point.x, point.y + 0.6);
  } else {
    const size = r * 2;
    ctx.shadowColor = "rgba(225, 38, 58, 0.75)";
    ctx.shadowBlur = active ? 19 : 12;
    roundRectPath(ctx, point.x - r, point.y - r, size, size, r * 0.34);
    ctx.fillStyle = COLORS.red;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.font = monoFont(Math.round(r * 1.12), 700);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, point.x, point.y + 0.6);
  }
  ctx.restore();
}

function drawTeleportOverlay(ctx, layout, preset) {
  if (!preset.teleports || !preset.teleports.length) return;
  const { cell } = layout;
  for (const teleport of preset.teleports) {
    const p0 = cellCenter(layout, teleport.from.x, teleport.from.y);
    const p1 = cellCenter(layout, teleport.to.x, teleport.to.y);
    const control = teleportControl(layout, p0, p1);
    ctx.save();
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = "rgba(225, 38, 58, 0.4)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.quadraticCurveTo(control.x, control.y, p1.x, p1.y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const point of [p0, p1]) {
      ctx.beginPath();
      ctx.arc(point.x, point.y, cell * 0.36, 0, TAU);
      ctx.strokeStyle = "rgba(255, 88, 107, 0.85)";
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(point.x, point.y, cell * 0.3, 0.2, 1.3);
      ctx.strokeStyle = "rgba(255, 88, 107, 0.6)";
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(point.x, point.y, cell * 0.3, 2.2, 3.3);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(point.x, point.y, cell * 0.11, 0, TAU);
      ctx.fillStyle = COLORS.redBright;
      ctx.fill();
    }
    ctx.font = monoFont(8.5, 600);
    ctx.fillStyle = "rgba(255, 105, 123, 0.8)";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText("teleport", control.x, control.y - 5);
    ctx.restore();
  }
}

function drawPresetDecor(ctx, layout, preset) {
  const { cell, ox, oy } = layout;
  if (preset.stairs) {
    const s = preset.stairs;
    const x = ox + s.x * cell;
    const y = oy + s.y * cell;
    const width = s.w * cell;
    const height = s.h * cell;
    ctx.save();
    ctx.fillStyle = "rgba(255, 255, 255, 0.028)";
    ctx.fillRect(x, y, width, height);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.085)";
    ctx.lineWidth = 1;
    for (let yy = y + cell * 0.5; yy < y + height; yy += Math.max(5, cell * 0.5)) {
      ctx.beginPath();
      ctx.moveTo(x + 2, yy);
      ctx.lineTo(x + width - 2, yy);
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
    ctx.fillStyle = "rgba(242, 240, 235, 0.36)";
    ctx.font = monoFont(Math.max(8, Math.min(10, cell * 0.42)), 600);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText("STAIRS", x + width / 2, y + 5);
    ctx.restore();
  }
  if (preset.abyss) {
    const a = preset.abyss;
    const x = ox + a.x * cell;
    const y = oy + a.y * cell;
    const width = a.w * cell;
    const height = a.h * cell;
    ctx.save();
    ctx.fillStyle = "rgba(2, 2, 2, 0.64)";
    ctx.fillRect(x, y, width, height);
    drawHatch(ctx, x, y, width, height, "rgba(225, 38, 58, 0.11)", Math.max(8, cell * 0.6), 1);
    ctx.strokeStyle = "rgba(225, 38, 58, 0.28)";
    ctx.setLineDash([3, 6]);
    ctx.beginPath();
    ctx.moveTo(x + width / 2, y + 6);
    ctx.lineTo(x + width / 2, y + height - 6);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.translate(x + width / 2, y + height / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = "rgba(242, 240, 235, 0.34)";
    ctx.font = monoFont(8.5, 600);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("CHASM · NO SHARED EDGE", 0, 0);
    ctx.restore();
  }
}

function initRouteDemo() {
  const canvas = $("#routeCanvas");
  if (!canvas) return;
  const hint = $("#routeTry");
  const stats = {
    dist: $("#routeDist"),
    points: $("#routePoints"),
    cells: $("#routeCells"),
    jumps: $("#routeJumps"),
  };
  const presetButtons = $$("[data-route-preset]");
  const replay = $("#routeReplay");

  let ctx = null;
  let w = 0;
  let h = 0;
  let layout = null;
  let preset = ROUTE_PRESETS.plaza;
  let start = { ...preset.start };
  let end = { ...preset.end };
  let route = null;
  let geometry = null;
  let progress = 1;
  let revealRaf = 0;
  let dragging = null;
  let seen = false;

  const isBlocked = (x, y) => preset.blocked[y * GRID_COLS + x] === 1;

  function updateStats() {
    if (!route) {
      Object.values(stats).forEach((node) => {
        if (node) node.textContent = "—";
      });
      return;
    }
    const walkSteps = route.nodes.length - 1 - route.jumps.length;
    const distance = walkSteps * CELL_METERS;
    const points = route.chunks.reduce((sum, chunk) => sum + simplifyGridChunk(chunk).length, 0);
    const teleports = route.jumps.filter((jump) => jump.kind === "teleport").length;
    stats.dist.textContent = `${distance.toFixed(1)} m`;
    stats.points.textContent = String(points);
    stats.cells.textContent = String(route.nodes.length);
    stats.jumps.textContent = String(teleports);
  }

  function rebuild(animate) {
    if (!layout) return;
    route = planGrid({
      cols: GRID_COLS,
      rows: GRID_ROWS,
      start,
      end,
      isBlocked,
      links: preset.links,
    });
    geometry = route ? buildGeometry(layout, route) : null;
    updateStats();
    canvas.setAttribute(
      "aria-label",
      route
        ? `Toy navigation mesh for ${preset.name}. Route is ${stats.dist.textContent} with ${stats.points.textContent} points and ${stats.jumps.textContent} teleports.`
        : `Toy navigation mesh for ${preset.name}. No route connects A and B.`,
    );
    if (animate) playReveal(950);
    else {
      progress = 1;
      draw();
    }
  }

  function draw() {
    if (!ctx || !layout) return;
    drawCanvasBackdrop(ctx, w, h);
    drawGridBase(ctx, layout, { isBlocked });
    drawPresetDecor(ctx, layout, preset);
    const compact = w < 460;
    drawCanvasLabels(
      ctx,
      w,
      compact ? `MESH · ${preset.name.toUpperCase()}` : `TOY MESH · ${preset.name.toUpperCase()}`,
      compact
        ? `${GRID_COLS}×${GRID_ROWS} · ${CELL_METERS} m`
        : `${GRID_COLS} × ${GRID_ROWS} CELLS · ${CELL_METERS} m`,
    );
    drawTeleportOverlay(ctx, layout, preset);
    if (geometry) {
      const head = drawGeometry(ctx, geometry, progress, layout.cell);
      if (progress < 0.999 && progress > 0) drawHeadMarker(ctx, head);
    }
    const radius = markerRadius(layout);
    const startPoint = cellCenter(layout, start.x, start.y);
    const endPoint = cellCenter(layout, end.x, end.y);
    drawEndpointMarker(ctx, startPoint, "A", "start", radius, dragging === "start");
    drawEndpointMarker(ctx, endPoint, "B", "end", radius, dragging === "end");
  }

  function playReveal(duration = 1300) {
    if (revealRaf) cancelAnimationFrame(revealRaf);
    revealRaf = 0;
    if (reducedMotion.matches) {
      progress = 1;
      draw();
      return;
    }
    const begin = performance.now();
    progress = 0;
    const step = (now) => {
      revealRaf = 0;
      const t = clamp((now - begin) / duration, 0, 1);
      progress = 1 - Math.pow(1 - t, 3);
      draw();
      if (t < 1) revealRaf = requestAnimationFrame(step);
    };
    revealRaf = requestAnimationFrame(step);
  }

  function resize() {
    const fit = fitCanvas(canvas);
    if (!fit) return;
    ctx = fit.ctx;
    w = fit.w;
    h = fit.h;
    layout = gridLayout(w, h);
    if (route) geometry = buildGeometry(layout, route);
    draw();
  }

  function setPreset(name) {
    const next = ROUTE_PRESETS[name];
    if (!next) return;
    preset = next;
    start = { ...preset.start };
    end = { ...preset.end };
    presetButtons.forEach((button) => {
      const active = button.dataset.routePreset === name;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
    });
    const [text, action] = ROUTE_HINTS[name];
    setTryText(hint, text, action);
    rebuild(seen);
  }

  function hitMarker(px, py) {
    if (!layout) return null;
    const radius = markerRadius(layout) + 7;
    const a = cellCenter(layout, start.x, start.y);
    const b = cellCenter(layout, end.x, end.y);
    const da = Math.hypot(px - a.x, py - a.y);
    const db = Math.hypot(px - b.x, py - b.y);
    if (da <= radius && da <= db) return "start";
    if (db <= radius) return "end";
    return null;
  }

  canvas.addEventListener("pointerdown", (event) => {
    const point = canvasPoint(canvas, event);
    const hit = hitMarker(point.x, point.y);
    if (!hit) return;
    event.preventDefault();
    dragging = hit;
    if (revealRaf) cancelAnimationFrame(revealRaf);
    revealRaf = 0;
    progress = 1;
    canvas.setPointerCapture?.(event.pointerId);
    canvas.style.cursor = "grabbing";
    draw();
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!layout) return;
    const point = canvasPoint(canvas, event);
    if (!dragging) {
      canvas.style.cursor = hitMarker(point.x, point.y) ? "grab" : "crosshair";
      return;
    }
    const cell = pixelToCell(layout, point.x, point.y);
    const snapped = nearestWalkable(GRID_COLS, GRID_ROWS, isBlocked, cell);
    const target = dragging === "start" ? start : end;
    if (target.x === snapped.x && target.y === snapped.y) return;
    if (dragging === "start") start = snapped;
    else end = snapped;
    rebuild(false);
  });

  const releaseDrag = (event) => {
    if (!dragging) return;
    dragging = null;
    canvas.releasePointerCapture?.(event.pointerId);
    canvas.style.cursor = "crosshair";
    draw();
  };
  canvas.addEventListener("pointerup", releaseDrag);
  canvas.addEventListener("pointercancel", releaseDrag);
  canvas.addEventListener("pointerleave", () => {
    if (!dragging) canvas.style.cursor = "crosshair";
  });

  presetButtons.forEach((button, index) => {
    button.addEventListener("click", () => setPreset(button.dataset.routePreset));
    button.addEventListener("keydown", (event) => {
      let nextIndex = null;
      if (event.key === "ArrowRight") nextIndex = (index + 1) % presetButtons.length;
      if (event.key === "ArrowLeft") nextIndex = (index - 1 + presetButtons.length) % presetButtons.length;
      if (event.key === "Home") nextIndex = 0;
      if (event.key === "End") nextIndex = presetButtons.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      presetButtons[nextIndex].focus();
      setPreset(presetButtons[nextIndex].dataset.routePreset);
    });
  });

  replay?.addEventListener("click", () => playReveal(1300));

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(resize).observe(canvas);
  } else {
    window.addEventListener("resize", resize);
  }
  if (typeof IntersectionObserver !== "undefined") {
    new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !seen) {
          seen = true;
          playReveal(1400);
        }
      },
      { threshold: 0.35 },
    ).observe(canvas);
  } else {
    seen = true;
  }
  resize();
  rebuild(false);
}

function initCaveDemo() {
  const canvas = $("#caveCanvas");
  if (!canvas) return;
  const distEl = $("#caveDist");
  const pointsEl = $("#cavePoints");
  const replay = $("#caveReplay");
  const FLOOR_COLS = 8;
  const FLOOR_ROWS = 4;
  const STAIR_METERS = 14;
  const CYCLE = 6400;
  const HOLD = 1900;

  let ctx = null;
  let w = 0;
  let h = 0;
  let layout = null;
  let fullPoints = [];
  let fullCum = [];
  let fullTotal = 1;
  let routeMeters = 0;
  let routePointCount = 0;
  let progress = 0;
  let animStart = performance.now();
  let raf = 0;
  let visible = true;
  let ready = false;

  function floorPoint(floor, c, r) {
    return {
      x: floor.x + (c / FLOOR_COLS) * floor.w,
      y: floor.y + (r / FLOOR_ROWS) * floor.h,
    };
  }

  function computeLayout() {
    const compact = w < 560;
    const fw = w * (compact ? 0.335 : 0.35);
    const fh = h * (compact ? 0.265 : 0.3);
    const upper = {
      x: w * 0.055,
      y: h * (compact ? 0.22 : 0.16),
      w: fw,
      h: fh,
      label: "LAYER 1",
      sublabel: "UPPER",
      obstacles: [
        [2.45, 2.55, 0.34],
        [6.1, 1.05, 0.3],
        [1.35, 3.25, 0.27],
      ],
    };
    const lower = {
      x: w * (compact ? 0.585 : 0.595),
      y: h * (compact ? 0.625 : 0.585),
      w: fw,
      h: fh,
      label: "LAYER 0",
      sublabel: "LOWER",
      obstacles: [
        [1.75, 2.7, 0.34],
        [6.05, 1.25, 0.32],
        [2.35, 3.3, 0.25],
      ],
    };
    return {
      upper,
      lower,
      upperAnchor: floorPoint(upper, FLOOR_COLS, FLOOR_ROWS),
      lowerAnchor: floorPoint(lower, 0, 0),
      stairHalf: Math.min(w * 0.034, h * (compact ? 0.075 : 0.08)),
    };
  }

  function buildRouteGeometry() {
    const lowerGrid = [
      [7.2, 3.15],
      [4.25, 3.15],
      [4.25, 1.1],
      [1.35, 1.1],
      [0, 0],
    ];
    const upperGrid = [
      [8, 4],
      [7.15, 3.15],
      [4.45, 3.15],
      [4.45, 1.15],
      [1.5, 1.15],
    ];
    const lowerPts = lowerGrid.map(([c, r]) => floorPoint(layout.lower, c, r));
    const upperPts = upperGrid.map(([c, r]) => floorPoint(layout.upper, c, r));
    const stairPts = [];
    const stairSteps = 14;
    for (let i = 0; i <= stairSteps; i += 1) {
      const t = i / stairSteps;
      stairPts.push({
        x: lerp(layout.lowerAnchor.x, layout.upperAnchor.x, t),
        y: lerp(layout.lowerAnchor.y, layout.upperAnchor.y, t),
      });
    }
    fullPoints = [...lowerPts, ...stairPts, ...upperPts];
    fullCum = cumulativeLengths(fullPoints);
    fullTotal = fullCum[fullCum.length - 1] || 1;
    routePointCount = countCorners(fullPoints);
    const lowerCellDistance = lowerGrid.reduce(
      (sum, point, index) =>
        index === 0
          ? 0
          : sum + Math.hypot(point[0] - lowerGrid[index - 1][0], point[1] - lowerGrid[index - 1][1]),
      0,
    );
    const upperCellDistance = upperGrid.reduce(
      (sum, point, index) =>
        index === 0
          ? 0
          : sum + Math.hypot(point[0] - upperGrid[index - 1][0], point[1] - upperGrid[index - 1][1]),
      0,
    );
    routeMeters = (lowerCellDistance + upperCellDistance) * CELL_METERS + STAIR_METERS;
    if (distEl) distEl.textContent = `${routeMeters.toFixed(1)} m`;
    if (pointsEl) pointsEl.textContent = String(routePointCount);
  }

  function countCorners(points) {
    if (points.length <= 2) return points.length;
    let count = 1;
    let prevDx = 0;
    let prevDy = 0;
    for (let i = 1; i < points.length; i += 1) {
      const dx = points[i].x - points[i - 1].x;
      const dy = points[i].y - points[i - 1].y;
      const length = Math.hypot(dx, dy);
      if (length < 0.01) continue;
      const nx = dx / length;
      const ny = dy / length;
      if (count === 1 || Math.abs(nx - prevDx) > 0.015 || Math.abs(ny - prevDy) > 0.015) {
        count += 1;
        prevDx = nx;
        prevDy = ny;
      }
    }
    return count;
  }

  function drawFloor(ctx2, floor, accentColor) {
    const { x, y, w: fw, h: fh } = floor;
    ctx2.save();
    ctx2.fillStyle = "#040404";
    roundRectPath(ctx2, x + 4, y + 7, fw, fh, 2);
    ctx2.fill();
    ctx2.fillStyle = "#0e0e0d";
    ctx2.fillRect(x, y, fw, fh);
    ctx2.strokeStyle = "#2b2927";
    ctx2.lineWidth = 1;
    ctx2.strokeRect(x + 0.5, y + 0.5, fw - 1, fh - 1);
    ctx2.strokeStyle = "rgba(255, 255, 255, 0.05)";
    ctx2.lineWidth = 0.75;
    ctx2.beginPath();
    for (let c = 1; c < FLOOR_COLS; c += 1) {
      const px = x + (c / FLOOR_COLS) * fw;
      ctx2.moveTo(px, y);
      ctx2.lineTo(px, y + fh);
    }
    for (let r = 1; r < FLOOR_ROWS; r += 1) {
      const py = y + (r / FLOOR_ROWS) * fh;
      ctx2.moveTo(x, py);
      ctx2.lineTo(x + fw, py);
    }
    ctx2.stroke();
    ctx2.strokeStyle = accentColor;
    ctx2.lineWidth = 1.5;
    ctx2.beginPath();
    ctx2.moveTo(x, y + 0.5);
    ctx2.lineTo(x + 22, y + 0.5);
    ctx2.stroke();

    const cellW = fw / FLOOR_COLS;
    const cellH = fh / FLOOR_ROWS;
    for (const [c, r, scale] of floor.obstacles) {
      const px = x + (c / FLOOR_COLS) * fw;
      const py = y + (r / FLOOR_ROWS) * fh;
      const radius = Math.max(2.5, Math.min(cellW, cellH) * scale);
      ctx2.beginPath();
      ctx2.ellipse(px + 1.5, py + 2, radius, radius * 0.8, -0.2, 0, TAU);
      ctx2.fillStyle = "#050505";
      ctx2.fill();
      ctx2.beginPath();
      ctx2.ellipse(px, py, radius, radius * 0.8, -0.2, 0, TAU);
      ctx2.fillStyle = "#1a1917";
      ctx2.fill();
      ctx2.strokeStyle = "#2d2b28";
      ctx2.lineWidth = 0.9;
      ctx2.stroke();
    }
    ctx2.restore();
  }

  function drawFloorLabel(ctx2, floor, align = "left") {
    ctx2.save();
    ctx2.textBaseline = "alphabetic";
    ctx2.textAlign = "left";
    ctx2.font = monoFont(9.5, 700);
    const labelWidth = ctx2.measureText(floor.label).width;
    ctx2.font = monoFont(9.5, 500);
    const sublabel = ` · ${floor.sublabel}`;
    const subWidth = ctx2.measureText(sublabel).width;
    const startX = align === "right" ? floor.x + floor.w - labelWidth - subWidth : floor.x;
    const y = floor.y - 9;
    ctx2.font = monoFont(9.5, 700);
    ctx2.fillStyle = "#dedad3";
    ctx2.fillText(floor.label, startX, y);
    ctx2.font = monoFont(9.5, 500);
    ctx2.fillStyle = "#6d6a65";
    ctx2.fillText(sublabel, startX + labelWidth, y);
    ctx2.restore();
  }

  function drawStaircase(ctx2) {
    const p0 = layout.upperAnchor;
    const p1 = layout.lowerAnchor;
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    const half = layout.stairHalf;
    const steps = 8;
    ctx2.save();
    ctx2.beginPath();
    ctx2.moveTo(p0.x + nx * half, p0.y + ny * half);
    ctx2.lineTo(p1.x + nx * half, p1.y + ny * half);
    ctx2.lineTo(p1.x - nx * half, p1.y - ny * half);
    ctx2.lineTo(p0.x - nx * half, p0.y - ny * half);
    ctx2.closePath();
    ctx2.fillStyle = "#080808";
    ctx2.fill();
    for (let i = 0; i < steps; i += 1) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      const ax = p0.x + dx * t0;
      const ay = p0.y + dy * t0;
      const bx = p0.x + dx * t1;
      const by = p0.y + dy * t1;
      ctx2.beginPath();
      ctx2.moveTo(ax + nx * half, ay + ny * half);
      ctx2.lineTo(bx + nx * half, by + ny * half);
      ctx2.lineTo(bx - nx * half, by - ny * half);
      ctx2.lineTo(ax - nx * half, ay - ny * half);
      ctx2.closePath();
      ctx2.fillStyle = i % 2 === 0 ? "#1e1d1b" : "#151413";
      ctx2.fill();
      ctx2.strokeStyle = "rgba(255, 255, 255, 0.11)";
      ctx2.lineWidth = 0.8;
      ctx2.stroke();
    }
    ctx2.strokeStyle = "rgba(225, 38, 58, 0.55)";
    ctx2.lineWidth = 1.2;
    ctx2.beginPath();
    ctx2.moveTo(p0.x - nx * half, p0.y - ny * half);
    ctx2.lineTo(p1.x - nx * half, p1.y - ny * half);
    ctx2.moveTo(p0.x + nx * half, p0.y + ny * half);
    ctx2.lineTo(p1.x + nx * half, p1.y + ny * half);
    ctx2.stroke();
    ctx2.restore();
  }

  function draw(now = performance.now()) {
    if (!ctx || !layout) return;
    drawCanvasBackdrop(ctx, w, h);
    drawFloor(ctx, layout.upper, COLORS.red);
    drawFloor(ctx, layout.lower, COLORS.red);
    drawStaircase(ctx);
    drawFloorLabel(ctx, layout.upper, "left");
    drawFloorLabel(ctx, layout.lower, "right");
    const compact = w < 460;
    drawCanvasLabels(ctx, w, compact ? "CAVE · 2 LAYERS" : "CAVE ROUTE · 2 LAYERS", `STAIRS +${STAIR_METERS} m`);

    if (fullPoints.length) {
      const eased = progress >= 1 ? 1 : progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
      const headDist = fullTotal * eased;
      const partial = subPolyline(fullPoints, fullCum, 0, headDist);
      if (partial.length > 1) {
        ctx.save();
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.beginPath();
        partial.forEach((point, index) => {
          if (index === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        });
        ctx.shadowColor = "rgba(225, 38, 58, 0.7)";
        ctx.shadowBlur = 12;
        ctx.strokeStyle = COLORS.red;
        ctx.lineWidth = Math.max(2.4, w * 0.0035);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = "rgba(255, 225, 228, 0.52)";
        ctx.lineWidth = Math.max(0.8, w * 0.001);
        ctx.stroke();
        ctx.restore();
      }
      if (progress > 0 && progress < 1) {
        drawHeadMarker(ctx, pointAlong(fullPoints, fullCum, headDist), COLORS.red);
      }
    }

    const radius = Math.max(8, Math.min(11, w * 0.0155));
    const startPt = floorPoint(layout.lower, 7.2, 3.15);
    const endPt = floorPoint(layout.upper, 1.5, 1.15);
    drawEndpointMarker(ctx, startPt, "A", "start", radius, false);
    const done = progress >= 0.999;
    drawEndpointMarker(ctx, endPt, "B", "end", radius, false);

    if (done) {
      const pulse = reducedMotion.matches ? 0 : 0.5 + 0.5 * Math.sin(now * 0.006);
      ctx.save();
      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, radius + 5 + pulse * 3, 0, TAU);
      ctx.strokeStyle = `rgba(255, 88, 107, ${0.14 + pulse * 0.28})`;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }
  }

  function frame(now) {
    raf = 0;
    if (!visible || !ready) return;
    if (reducedMotion.matches) {
      progress = 1;
      draw(now);
      return;
    }
    const elapsed = (now - animStart + (CYCLE + HOLD) * 10) % (CYCLE + HOLD);
    progress = elapsed < CYCLE ? elapsed / CYCLE : 1;
    draw(now);
    raf = requestAnimationFrame(frame);
  }

  function startLoop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (!ready) return;
    animStart = performance.now();
    if (reducedMotion.matches) {
      progress = 1;
      draw(performance.now());
      return;
    }
    if (!visible) return;
    progress = 0;
    raf = requestAnimationFrame(frame);
  }

  function resize() {
    const fit = fitCanvas(canvas);
    if (!fit) return;
    ctx = fit.ctx;
    w = fit.w;
    h = fit.h;
    layout = computeLayout();
    ready = true;
    buildRouteGeometry();
    draw(performance.now());
  }

  replay?.addEventListener("click", startLoop);

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(resize).observe(canvas);
  } else {
    window.addEventListener("resize", resize);
  }
  if (typeof IntersectionObserver !== "undefined") {
    new IntersectionObserver(
      (entries) => {
        visible = entries[0].isIntersecting;
        if (visible) {
          if (!raf) startLoop();
        } else if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      },
      { threshold: 0.1 },
    ).observe(canvas);
  }
  reducedMotion.addEventListener("change", () => startLoop());
  resize();
  startLoop();
}

function initFixDemo() {
  const canvas = $("#fixCanvas");
  if (!canvas) return;
  const distEl = $("#fixDist");
  const savedEl = $("#fixSaved");
  const opsEl = $("#fixOps");
  const hint = $("#fixTry");
  const toggleButtons = $$("[data-fix]");
  const codeLines = $$("[data-fix-code]");
  const resetButton = $("#fixReset");

  const START = { x: 3, y: 8 };
  const END = { x: 26, y: 8 };
  const WALL = { x: 12, y: 1, w: 6, h: 11 };
  const OPEN = { x: 12, y: 7, w: 6, h: 3 };
  const MANUAL = { from: { x: 10, y: 8 }, to: { x: 22, y: 8 } };

  let ctx = null;
  let w = 0;
  let h = 0;
  let layout = null;
  let progress = 1;
  let revealRaf = 0;
  let route = null;
  let geometry = null;
  let baseDistance = 0;
  const state = { openArea: false, addEdge: false };

  function insideRect(x, y, rect) {
    return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
  }

  function isWallCell(x, y) {
    if (x <= 0 || y <= 0 || x >= GRID_COLS - 1 || y >= GRID_ROWS - 1) return true;
    return insideRect(x, y, WALL);
  }

  function isOpenCell(x, y) {
    return insideRect(x, y, OPEN);
  }

  function planFix() {
    const isBlocked = (x, y) => {
      if (!isWallCell(x, y)) return false;
      if (state.openArea && isOpenCell(x, y)) return false;
      return true;
    };
    const links = state.addEdge
      ? [
          {
            id: 0,
            kind: "edge",
            a: MANUAL.from,
            b: MANUAL.to,
            cost: 1,
            bidirectional: false,
          },
        ]
      : [];
    return planGrid({
      cols: GRID_COLS,
      rows: GRID_ROWS,
      start: START,
      end: END,
      isBlocked,
      links,
    });
  }

  function activeOpCount() {
    return Number(state.openArea) + Number(state.addEdge);
  }

  function setHint() {
    if (state.openArea && state.addEdge) {
      setTryText(hint, "both fixes compiled.", "openArea clears the wall; addEdge stays the shortcut.");
    } else if (state.openArea) {
      setTryText(hint, "openArea opens the collision wall.", "the route cuts straight through the new opening.");
    } else if (state.addEdge) {
      setTryText(hint, "addEdge links two points by hand.", "the route skips the wall entirely.");
    } else {
      setTryText(hint, "a wall blocks the shortest line.", "toggle a fix and watch the route reopen.");
    }
  }

  function syncControls() {
    toggleButtons.forEach((button) => {
      button.setAttribute("aria-pressed", String(Boolean(state[button.dataset.fix])));
    });
    codeLines.forEach((line) => {
      const active = Boolean(state[line.dataset.fixCode]);
      line.classList.toggle("is-active", active);
    });
    if (opsEl) opsEl.textContent = String(activeOpCount());
  }

  function updateStats() {
    if (!route) {
      if (distEl) distEl.textContent = "—";
      if (savedEl) savedEl.textContent = "—";
      return;
    }
    const distance = route.cost * CELL_METERS;
    const saved = Math.max(0, baseDistance - distance);
    if (distEl) distEl.textContent = `${distance.toFixed(1)} m`;
    if (savedEl) {
      savedEl.textContent = saved > 0.05 ? `+${saved.toFixed(1)} m` : "—";
      savedEl.classList.toggle("is-positive", saved > 0.05);
    }
  }

  function rebuild(animate) {
    if (!layout) return;
    route = planFix();
    geometry = route ? buildGeometry(layout, route) : null;
    updateStats();
    if (canvas) {
      canvas.setAttribute(
        "aria-label",
        route
          ? `Fix compiler toy mesh. Current route is ${distEl?.textContent || ""} with ${activeOpCount()} active fixes.`
          : "Fix compiler toy mesh with no route.",
      );
    }
    if (animate) playReveal(700);
    else {
      progress = 1;
      draw();
    }
  }

  function drawOpenArea() {
    const { cell, ox, oy } = layout;
    const x = ox + OPEN.x * cell;
    const y = oy + OPEN.y * cell;
    const width = OPEN.w * cell;
    const height = OPEN.h * cell;
    ctx.save();
    if (state.openArea) {
      ctx.fillStyle = "rgba(99, 214, 164, 0.17)";
      ctx.fillRect(x, y, width, height);
      drawHatch(ctx, x, y, width, height, "rgba(99, 214, 164, 0.2)", Math.max(6, cell * 0.42));
      ctx.strokeStyle = "rgba(99, 214, 164, 0.85)";
      ctx.lineWidth = 1.2;
      ctx.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
      ctx.fillStyle = "rgba(190, 246, 224, 0.95)";
      ctx.font = monoFont(Math.max(8, Math.min(9.5, cell * 0.4)), 700);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText("openArea", x + 5, y + 5);
    } else {
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "rgba(99, 214, 164, 0.38)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 2.5, y + 2.5, width - 5, height - 5);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(99, 214, 164, 0.42)";
      ctx.font = monoFont(Math.max(8, Math.min(9.5, cell * 0.4)), 600);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText("openArea?", x + 7, y + 7);
    }
    ctx.restore();
  }

  function drawManualEdge() {
    const { cell } = layout;
    const p0 = cellCenter(layout, MANUAL.from.x, MANUAL.from.y);
    const p1 = cellCenter(layout, MANUAL.to.x, MANUAL.to.y);
    const control = edgeControl(layout, p0, p1);
    const pts = sampleQuadratic(p0, control, p1, 30);
    ctx.save();
    if (!state.addEdge) {
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(255, 184, 99, 0.28)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(control.x, control.y, p1.x, p1.y);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      pts.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.shadowColor = "rgba(255, 184, 99, 0.7)";
      ctx.shadowBlur = 14;
      ctx.strokeStyle = "rgba(255, 184, 99, 0.38)";
      ctx.lineWidth = Math.max(5, cell * 0.3);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    for (const point of [p0, p1]) {
      const radius = Math.max(2.6, cell * 0.15);
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, TAU);
      ctx.fillStyle = state.addEdge ? COLORS.edge : "rgba(255, 184, 99, 0.4)";
      ctx.fill();
      ctx.strokeStyle = "rgba(9, 9, 9, 0.75)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.font = monoFont(Math.max(8.5, Math.min(10, cell * 0.43)), 600);
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = state.addEdge ? COLORS.edge : "rgba(255, 184, 99, 0.45)";
    ctx.fillText(state.addEdge ? "addEdge · manual link" : "addEdge?", control.x, control.y - 6);
    ctx.restore();
  }

  function draw() {
    if (!ctx || !layout) return;
    drawCanvasBackdrop(ctx, w, h);
    drawGridBase(ctx, layout, {
      isBlocked: (x, y) => {
        if (!isWallCell(x, y)) return false;
        if (state.openArea && isOpenCell(x, y)) return false;
        return true;
      },
    });
    drawOpenArea();
    const compact = w < 520;
    drawCanvasLabels(
      ctx,
      w,
      compact ? "FIX COMPILER · MESH" : "FIX COMPILER · /API/MESH/FIXES",
      compact
        ? `${GRID_COLS}×${GRID_ROWS} · ${CELL_METERS} m`
        : `${GRID_COLS} × ${GRID_ROWS} CELLS · ${CELL_METERS} m`,
    );
    drawManualEdge();
    if (geometry) {
      const head = drawGeometry(ctx, geometry, progress, layout.cell);
      if (progress < 0.999 && progress > 0) drawHeadMarker(ctx, head, state.addEdge ? COLORS.edge : COLORS.red);
    }
    const radius = markerRadius(layout);
    drawEndpointMarker(ctx, cellCenter(layout, START.x, START.y), "A", "start", radius, false);
    drawEndpointMarker(ctx, cellCenter(layout, END.x, END.y), "B", "end", radius, false);
  }

  function playReveal(duration = 700) {
    if (revealRaf) cancelAnimationFrame(revealRaf);
    revealRaf = 0;
    if (reducedMotion.matches) {
      progress = 1;
      draw();
      return;
    }
    const begin = performance.now();
    progress = 0;
    const step = (now) => {
      revealRaf = 0;
      const t = clamp((now - begin) / duration, 0, 1);
      progress = 1 - Math.pow(1 - t, 3);
      draw();
      if (t < 1) revealRaf = requestAnimationFrame(step);
    };
    revealRaf = requestAnimationFrame(step);
  }

  function resize() {
    const fit = fitCanvas(canvas);
    if (!fit) return;
    ctx = fit.ctx;
    w = fit.w;
    h = fit.h;
    layout = gridLayout(w, h, 28, 16, 14);
    if (route) geometry = buildGeometry(layout, route);
    draw();
  }

  function resetState() {
    state.openArea = false;
    state.addEdge = false;
    syncControls();
    setHint();
    rebuild(true);
  }

  toggleButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const name = button.dataset.fix;
      state[name] = !state[name];
      syncControls();
      setHint();
      rebuild(true);
    });
  });
  resetButton?.addEventListener("click", resetState);

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(resize).observe(canvas);
  } else {
    window.addEventListener("resize", resize);
  }

  baseDistance = planFix().cost * CELL_METERS;
  syncControls();
  setHint();
  resize();
  rebuild(false);
}

updatePreviewLinks();
setupTabsets();
setupFileExplorer();
setupCopyButtons();
initHeroField();
initRouteDemo();
initCaveDemo();
initFixDemo();
