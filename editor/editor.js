// Taxi level editor: a 2D map editor for level JSON files (see docs/level-format.md).
// World coordinates are meters, x = east, z = south, so the canvas maps them 1:1 (no flip).

const STORE_KEY = 'taxi-level-editor:v1';
const DEFAULT_LEVELS = ['../levels/hamburg-alster.json', './levels/hamburg-alster.json'];

const ROAD_CLASSES = ['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street'];
const ROAD_FALLBACK = { primary: 7.5, secondary: 6, tertiary: 5.5, residential: 4.5, unclassified: 4.5, living_street: 3.5 };
const ZONE_TYPES = ['residential', 'commercial', 'mixed', 'civic', 'industrial', 'open'];
const AREA_KINDS = ['zone', 'park', 'plaza', 'water', 'rail'];
const COL = {
  bg: '#cfe3c0', water: '#7cc6dc', park: '#a9cf8b', plaza: '#e8dcc0', rail: '#c4bcb2', sidewalk: '#e4dccb',
  asphalt: '#474c5c', bridge: '#2c3142', paint: '#f5ecd7', ink: '#2c3142', accent: '#ffc93c', coral: '#e8735a',
  zone: { residential: '#f2b84b', commercial: '#e8735a', mixed: '#f0956a', civic: '#8e86c9', industrial: '#9aa3b5', open: '#d8d2c4' },
};
// Known landmark types. `size` is the default footprint for new placements (w x d in m).
const LANDMARK_TYPES = {
  'atlantic-hotel': { name: 'Hotel Atlantic', size: [38, 30], model: 'model' },
  'rathaus': { name: 'Hamburger Rathaus', size: [110, 46], model: 'model' },
  'hauptbahnhof': { name: 'Hauptbahnhof', size: [220, 120] },
  'dammtor-station': { name: 'Bahnhof Dammtor', size: [80, 40] },
  'st-petri': { name: 'St. Petri', size: [60, 30] },
  'st-jacobi': { name: 'St. Jacobi', size: [60, 30] },
  'st-katharinen': { name: 'St. Katharinen', size: [60, 30] },
  'st-michaelis': { name: 'St. Michaelis (Michel)', size: [70, 45] },
  'st-nikolai': { name: 'St. Nikolai', size: [60, 30] },
  'alsterhaus': { name: 'Alsterhaus', size: [60, 50] },
  'vier-jahreszeiten': { name: 'Hotel Vier Jahreszeiten', size: [60, 40] },
  'fontenay': { name: 'The Fontenay', size: [60, 50] },
  'imam-ali-mosque': { name: 'Imam-Ali-Moschee', size: [30, 30] },
  'schauspielhaus': { name: 'Deutsches Schauspielhaus', size: [70, 50] },
  'thalia-theater': { name: 'Thalia Theater', size: [40, 30] },
  'chilehaus': { name: 'Chilehaus', size: [130, 60] },
  'laeiszhalle': { name: 'Laeiszhalle', size: [80, 50] },
  'deichtorhallen': { name: 'Deichtorhallen', size: [120, 50] },
  'university-main': { name: 'Universität Hauptgebäude', size: [70, 50] },
  'heinrich-hertz-turm': { name: 'Heinrich-Hertz-Turm', size: [20, 20] },
  'alsterfontaene': { name: 'Alsterfontäne', size: [10, 10] },
  'kunsthalle': { name: 'Hamburger Kunsthalle', size: [90, 60] },
  'custom': { name: 'New landmark', size: [30, 30] },
};

// ---------------------------------------------------------------- state
let level = null;
let N = new Map(), E = new Map(), ADJ = new Map(), LIGHT_AT = new Map();
const pathCache = new Map();
const view = { cx: 0, cz: 0, s: 0.2 }; // s = pixels per meter (CSS px)
const layers = { tiles: false, water: true, parks: true, zones: true, rails: true, roads: true, lights: true, landmarks: true, regions: true, labels: true };
let tool = 'select';
const toolOpt = { roadClass: 'residential', oneway: false, areaKind: 'zone', zoneType: 'residential', landmarkType: 'atlantic-hotel' };
let selected = null;   // {type, obj}
let draft = null;      // in-progress drawing
let drag = null;       // in-progress drag
let hover = null;
let undoStack = [], redoStack = [];
let spaceDown = false;

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const $ = (id) => document.getElementById(id);
let W = 0, H = 0, DPR = 1;

// ---------------------------------------------------------------- utils
const clone = (o) => JSON.parse(JSON.stringify(o));
const r1 = (v) => Math.round(v * 10) / 10;
const halfWidth = (cls) => level?.defaults?.roadClasses?.[cls]?.halfWidth ?? ROAD_FALLBACK[cls] ?? 4.5;
// asphalt half width of one edge: from its lane count when the level defines a lane width (same rule as city.js)
const ROAD_MARGIN = { motorway: 0.5, trunk: 0.5, primary: 0.5, secondary: 1.2, tertiary: 1.2, residential: 1, unclassified: 1, living_street: 0.3 };
function edgeHalf(e) {
  const d = level?.defaults || {}, cd = d.roadClasses?.[e.class] || {};
  if (e.width > 0) return e.width / 2;
  if (!d.laneWidth || e.lanes == null) return edgeHalf(e);
  const n = Math.max(e.oneway ? 1 : 2, Math.round(e.lanes) || 1), median = e.oneway ? 0 : Math.max(0, +e.median || 0);
  if (e.class === 'living_street') return n > 1 ? 3.5 : 3;
  return Math.max(6, n * d.laneWidth + median + 2 * (n >= 3 ? 0.5 : cd.margin ?? ROAD_MARGIN[e.class] ?? 1)) / 2;
}
function nextId(prefix, list) {
  let m = -1;
  for (const o of list) { const k = +String(o.id).slice(prefix.length); if (String(o.id).startsWith(prefix) && k > m) m = k; }
  return prefix + (m + 1);
}
function distSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz;
  let t = L ? ((px - ax) * dx + (pz - az) * dz) / L : 0; t = Math.max(0, Math.min(1, t));
  const x = ax + dx * t, z = az + dz * t;
  return { d: Math.hypot(px - x, pz - z), t, x, z };
}
function nearestOnLine(pts, px, pz) {
  let best = { d: Infinity };
  for (let i = 0; i < pts.length - 1; i++) {
    const r = distSeg(px, pz, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (r.d < best.d) best = { ...r, i };
  }
  return best;
}
function inRing(ring, x, z) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
const inPoly = (a, x, z) => inRing(a.outer || a.polygon, x, z) && !(a.holes || []).some((h) => inRing(h, x, z));
function ringArea(r) { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(s / 2); }
function centroid(r) { let x = 0, z = 0; for (const p of r) { x += p[0]; z += p[1]; } return [x / r.length, z / r.length]; }
function lineLength(p) { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return s; }
function pointAt(pts, t) {
  const L = lineLength(pts) * t; let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc + seg >= L) { const k = seg ? (L - acc) / seg : 0; return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k]; }
    acc += seg;
  }
  return pts[pts.length - 1];
}
const w2s = (x, z) => [(x - view.cx) * view.s + W / 2, (z - view.cz) * view.s + H / 2];
const s2w = (sx, sy) => [(sx - W / 2) / view.s + view.cx, (sy - H / 2) / view.s + view.cz];
function toast(msg) { const t = $('toast'); t.textContent = msg; t.style.opacity = 1; clearTimeout(toast.t); toast.t = setTimeout(() => (t.style.opacity = 0), 1800); }

// ---------------------------------------------------------------- level / index
function normalize(L) {
  L.roads ||= { nodes: [], edges: [] };
  L.roads.nodes ||= []; L.roads.edges ||= [];
  L.trafficLights ||= []; L.areas ||= []; L.landmarks ||= []; L.regions ||= []; L.rails ||= [];
  L.meta ||= { name: 'Untitled level' };
  L.defaults ||= {};
  return L;
}
function reindex() {
  N = new Map(level.roads.nodes.map((n) => [n.id, n]));
  E = new Map(level.roads.edges.map((e) => [e.id, e]));
  ADJ = new Map();
  for (const n of level.roads.nodes) ADJ.set(n.id, new Set());
  for (const e of level.roads.edges) { ADJ.get(e.from)?.add(e.id); ADJ.get(e.to)?.add(e.id); }
  LIGHT_AT = new Map();
  for (const l of level.trafficLights) if (l.kind === 'junction') LIGHT_AT.set(l.node, l);
}
function setLevel(L, { keepView = false, fromStore = false } = {}) {
  level = normalize(L);
  reindex(); pathCache.clear(); selected = null; draft = null;
  if (!fromStore) { undoStack = []; redoStack = []; }
  $('levelname').textContent = level.meta?.name || '';
  if (!keepView) fitView();
  renderInspector(); renderLevelInfo(); updateStats(); requestDraw();
}
function dirty(obj) { if (obj) pathCache.delete(obj); else pathCache.clear(); }
function changed() { reindex(); updateStats(); scheduleSave(); requestDraw(); updateUndoButtons(); }
function pushUndo() {
  undoStack.push(JSON.stringify(level)); if (undoStack.length > 60) undoStack.shift();
  redoStack = []; updateUndoButtons();
}
function restore(json) {
  const selId = selected && selected.obj.id, selType = selected?.type;
  level = JSON.parse(json); reindex(); pathCache.clear();
  selected = selId ? findById(selType, selId) : null;
  renderInspector(); changed();
}
function undo() { if (!undoStack.length) return; redoStack.push(JSON.stringify(level)); restore(undoStack.pop()); }
function redo() { if (!redoStack.length) return; undoStack.push(JSON.stringify(level)); restore(redoStack.pop()); }
function updateUndoButtons() { $('undo').disabled = !undoStack.length; $('redo').disabled = !redoStack.length; }
function findById(type, id) {
  const list = { node: level.roads.nodes, edge: level.roads.edges, light: level.trafficLights, area: level.areas, landmark: level.landmarks, region: level.regions }[type];
  const obj = list?.find((o) => o.id === id);
  return obj ? { type, obj } : null;
}

let saveT = 0;
function scheduleSave() {
  $('savestate').textContent = 'Unsaved changes…';
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(level)); $('savestate').textContent = 'Saved in this browser · ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
    catch { $('savestate').textContent = 'Could not save in this browser: export the JSON to keep your edits'; }
  }, 600);
}

// ---------------------------------------------------------------- road graph edits
function degree(id) { return ADJ.get(id)?.size || 0; }
function addNode(x, z) { const n = { id: nextId('n', level.roads.nodes), x: r1(x), z: r1(z) }; level.roads.nodes.push(n); N.set(n.id, n); ADJ.set(n.id, new Set()); return n; }
function splitEdge(e, i, x, z) {
  // split edge e at segment i, point (x,z); returns the new node
  const n = addNode(x, z);
  const p = e.points;
  const a = [...p.slice(0, i + 1), [n.x, n.z]], b = [[n.x, n.z], ...p.slice(i + 1)];
  const e2 = { ...clone(e), id: nextId('e', level.roads.edges), from: n.id, to: e.to, points: b };
  e.to = n.id; e.points = a; dirty(e);
  level.roads.edges.push(e2);
  reindex();
  for (const l of level.trafficLights) if (l.kind === 'crossing' && l.edge === e.id) reattachCrossing(l);
  return n;
}
function reattachCrossing(l) {
  let best = null;
  for (const e of level.roads.edges) { const r = nearestOnLine(e.points, l.x, l.z); if (!best || r.d < best.d) best = { ...r, e }; }
  if (!best) return false;
  const pre = lineLength([...best.e.points.slice(0, best.i + 1), [best.x, best.z]]);
  l.edge = best.e.id; l.at = Math.round((pre / Math.max(lineLength(best.e.points), 1e-6)) * 1000) / 1000; l.x = r1(best.x); l.z = r1(best.z);
  return true;
}
function deleteEdge(e) {
  level.roads.edges = level.roads.edges.filter((x) => x !== e);
  reindex();
  for (const id of [e.from, e.to]) if (!degree(id)) deleteNodeOnly(id);
  level.trafficLights = level.trafficLights.filter((l) => !(l.kind === 'crossing' && l.edge === e.id));
}
function deleteNodeOnly(id) {
  level.roads.nodes = level.roads.nodes.filter((n) => n.id !== id);
  level.trafficLights = level.trafficLights.filter((l) => !(l.kind === 'junction' && l.node === id));
}
function deleteNode(n) {
  for (const eid of [...(ADJ.get(n.id) || [])]) { const e = E.get(eid); if (e) deleteEdge(e); reindex(); }
  deleteNodeOnly(n.id);
}
function moveNode(n, x, z) {
  n.x = r1(x); n.z = r1(z);
  for (const eid of ADJ.get(n.id) || []) {
    const e = E.get(eid);
    if (e.from === n.id) e.points[0] = [n.x, n.z];
    if (e.to === n.id) e.points[e.points.length - 1] = [n.x, n.z];
    dirty(e);
  }
}
function toggleSignal(n) {
  const l = LIGHT_AT.get(n.id);
  if (l) { level.trafficLights = level.trafficLights.filter((x) => x !== l); delete n.signal; }
  else { const id = nextId('tl', level.trafficLights); level.trafficLights.push({ id, node: n.id, kind: 'junction' }); n.signal = id; }
}
function deleteLight(l) {
  level.trafficLights = level.trafficLights.filter((x) => x !== l);
  if (l.kind === 'junction') { const n = N.get(l.node); if (n) delete n.signal; }
}
function deleteSelection(sel = selected) {
  if (!sel) return;
  pushUndo();
  const { type, obj } = sel;
  if (type === 'edge') deleteEdge(obj);
  else if (type === 'node') deleteNode(obj);
  else if (type === 'light') deleteLight(obj);
  else if (type === 'area') level.areas = level.areas.filter((a) => a !== obj);
  else if (type === 'landmark') level.landmarks = level.landmarks.filter((a) => a !== obj);
  else if (type === 'region') level.regions = level.regions.filter((a) => a !== obj);
  if (selected?.obj === obj) select(null);
  dirty(); changed();
}

// ---------------------------------------------------------------- picking
function pickAll(wx, wz, { forRoad = false } = {}) {
  const tol = 8 / view.s;
  // traffic lights
  if (layers.lights && !forRoad) {
    for (const l of level.trafficLights) {
      const p = l.kind === 'junction' ? N.get(l.node) : l;
      if (p && Math.hypot(p.x - wx, p.z - wz) < tol * 1.1) return { type: 'light', obj: l };
    }
  }
  if (layers.landmarks && !forRoad) {
    for (const m of level.landmarks) if (Math.hypot(m.x - wx, m.z - wz) < tol * 1.6) return { type: 'landmark', obj: m };
  }
  if (layers.roads) {
    if (view.s > 0.25 || forRoad || tool === 'light') {
      let best = null;
      for (const n of level.roads.nodes) { const d = Math.hypot(n.x - wx, n.z - wz); if (d < tol && (!best || d < best.d)) best = { d, n }; }
      if (best) return { type: 'node', obj: best.n };
    }
    let best = null;
    for (const e of level.roads.edges) {
      const r = nearestOnLine(e.points, wx, wz);
      const lim = Math.max(edgeHalf(e), tol * 0.8);
      if (r.d < lim && (!best || r.d < best.r.d)) best = { r, e };
    }
    if (best) return { type: 'edge', obj: best.e, hit: best.r };
  }
  if (forRoad) return null;
  if (layers.landmarks) for (const m of level.landmarks) if (m.footprint && inRing(m.footprint, wx, wz)) return { type: 'landmark', obj: m };
  if (layers.regions) {
    for (const r of level.regions) {
      const p = r.polygon; const closed = [...p, p[0]];
      if (nearestOnLine(closed, wx, wz).d < tol) return { type: 'region', obj: r };
    }
  }
  let best = null;
  for (const a of level.areas) {
    if (!areaVisible(a)) continue;
    if (inPoly(a, wx, wz)) { const ar = ringArea(a.outer); if (!best || ar < best.ar) best = { a, ar }; }
  }
  if (best) return { type: 'area', obj: best.a };
  return null;
}
function areaVisible(a) {
  if (a.kind === 'water') return layers.water;
  if (a.kind === 'zone') return layers.zones;
  return layers.parks;
}
function snapRoad(wx, wz) {
  const h = pickAll(wx, wz, { forRoad: true });
  if (h?.type === 'node') return { node: h.obj, x: h.obj.x, z: h.obj.z };
  if (h?.type === 'edge') return { edge: h.obj, i: h.hit.i, x: h.hit.x, z: h.hit.z };
  return { x: wx, z: wz };
}

// ---------------------------------------------------------------- drawing
let drawQueued = false;
function requestDraw() { if (!drawQueued) { drawQueued = true; requestAnimationFrame(draw); } }
function resize() {
  const r = $('stage').getBoundingClientRect();
  DPR = Math.min(devicePixelRatio || 1, 2); W = r.width; H = r.height;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); cv.style.width = W + 'px'; cv.style.height = H + 'px';
  requestDraw();
}
function fitView() {
  const b = level.bounds || boundsOf();
  view.cx = (b.minX + b.maxX) / 2; view.cz = (b.minZ + b.maxZ) / 2;
  view.s = Math.min(W / (b.maxX - b.minX), H / (b.maxZ - b.minZ)) * 0.95 || 0.2;
  requestDraw();
}
function boundsOf() {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const n of level.roads.nodes) { minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x); minZ = Math.min(minZ, n.z); maxZ = Math.max(maxZ, n.z); }
  if (minX === Infinity) return { minX: -500, minZ: -500, maxX: 500, maxZ: 500 };
  return { minX, minZ, maxX, maxZ };
}
function ringPath(p, ring, close = true) { ring.forEach(([x, z], i) => (i ? p.lineTo(x, z) : p.moveTo(x, z))); if (close) p.closePath(); }
function getPath(obj, kind) {
  let p = pathCache.get(obj);
  if (p) return p;
  p = new Path2D();
  if (kind === 'line') ringPath(p, obj.points, false);
  else if (kind === 'region') ringPath(p, obj.polygon);
  else if (kind === 'footprint') ringPath(p, obj.footprint);
  else { ringPath(p, obj.outer); for (const h of obj.holes || []) ringPath(p, h); }
  pathCache.set(obj, p);
  return p;
}
function worldTransform() { ctx.setTransform(DPR * view.s, 0, 0, DPR * view.s, DPR * (W / 2 - view.cx * view.s), DPR * (H / 2 - view.cz * view.s)); }
function screenTransform() { ctx.setTransform(DPR, 0, 0, DPR, 0, 0); }
function visibleBox() { const [x0, z0] = s2w(0, 0), [x1, z1] = s2w(W, H); return { x0, z0, x1, z1 }; }

// OSM raster tiles (reference only)
const LON = (x) => level.geo.origin.lon + x / level.geo.metersPerDegree.lon;
const LAT = (z) => level.geo.origin.lat - z / level.geo.metersPerDegree.lat;
const X_OF = (lon) => (lon - level.geo.origin.lon) * level.geo.metersPerDegree.lon;
const Z_OF = (lat) => -(lat - level.geo.origin.lat) * level.geo.metersPerDegree.lat;
const tileCache = new Map();
function drawTiles() {
  if (!layers.tiles || !level.geo?.origin) return;
  const lat0 = level.geo.origin.lat;
  const z = Math.max(10, Math.min(19, Math.round(Math.log2((156543 * Math.cos((lat0 * Math.PI) / 180) * view.s * DPR) / 1.2))));
  const n = 2 ** z, vb = visibleBox();
  const tx = (lon) => Math.floor(((lon + 180) / 360) * n);
  const ty = (lat) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n); };
  const lonOf = (x) => (x / n) * 360 - 180;
  const latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const x0 = tx(LON(vb.x0)), x1 = tx(LON(vb.x1)), y0 = ty(LAT(vb.z0)), y1 = ty(LAT(vb.z1));
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 120) return;
  ctx.globalAlpha = 0.85;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const key = `${z}/${x}/${y}`;
    let img = tileCache.get(key);
    if (!img) { img = new Image(); img.crossOrigin = 'anonymous'; img.onload = requestDraw; img.onerror = () => { if (!drawTiles.warned) { drawTiles.warned = true; toast('Map underlay tiles could not load here (works when run locally)'); } }; img.src = `https://tile.openstreetmap.org/${key}.png`; tileCache.set(key, img); }
    if (img.complete && img.naturalWidth) {
      const ax = X_OF(lonOf(x)), bx = X_OF(lonOf(x + 1)), az = Z_OF(latOf(y)), bz = Z_OF(latOf(y + 1));
      ctx.drawImage(img, ax, az, bx - ax, bz - az);
    }
  }
  ctx.globalAlpha = 1;
}

function draw() {
  drawQueued = false;
  if (!level) return;
  screenTransform();
  ctx.fillStyle = COL.bg; ctx.fillRect(0, 0, W, H);
  worldTransform();
  const s = view.s, px = 1 / s;
  drawTiles();
  const tilesOn = layers.tiles;
  ctx.globalAlpha = tilesOn ? 0.55 : 1;

  // areas
  const order = ['water', 'park', 'plaza', 'rail', 'zone'];
  for (const k of order) {
    for (const a of level.areas) {
      if (a.kind !== k || !areaVisible(a)) continue;
      if (k === 'zone') { ctx.fillStyle = COL.zone[a.zone] || COL.zone.open; ctx.globalAlpha = (tilesOn ? 0.45 : 1) * (0.35 + 0.6 * Math.min(1, (a.density ?? 0.5) * 1.6)); }
      else { ctx.fillStyle = COL[k]; ctx.globalAlpha = tilesOn ? 0.55 : 1; }
      ctx.fill(getPath(a), 'evenodd');
    }
  }
  ctx.globalAlpha = tilesOn ? 0.7 : 1;

  // rails
  if (layers.rails) {
    ctx.strokeStyle = '#8b8378'; ctx.lineWidth = Math.max(1.4, 1.2 * px); ctx.setLineDash([6 * px, 4 * px]);
    for (const r of level.rails) ctx.stroke(getPath(r, 'line'));
    ctx.setLineDash([]);
  }

  // roads
  if (layers.roads) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const edges = level.roads.edges;
    const byClass = [...ROAD_CLASSES].reverse();
    if (s > 0.6) { // sidewalks
      ctx.strokeStyle = COL.sidewalk;
      for (const e of edges) { if (e.tunnel) continue; ctx.lineWidth = 2 * edgeHalf(e) + 5; ctx.stroke(getPath(e, 'line')); }
    }
    for (const e of edges) if (e.bridge) { ctx.strokeStyle = COL.bridge; ctx.lineWidth = 2 * edgeHalf(e) + Math.max(3, 3 * px); ctx.stroke(getPath(e, 'line')); }
    for (const cls of byClass) {
      for (const e of edges) {
        if (e.class !== cls && !(cls === 'residential' && !ROAD_CLASSES.includes(e.class))) continue;
        ctx.strokeStyle = COL.asphalt;
        ctx.lineWidth = Math.max(2 * edgeHalf(e), (cls === 'primary' ? 2.6 : cls === 'secondary' ? 2 : 1.4) * px);
        if (e.tunnel) { ctx.globalAlpha = 0.35; ctx.setLineDash([8 * px, 6 * px]); }
        ctx.stroke(getPath(e, 'line'));
        if (e.tunnel) { ctx.globalAlpha = tilesOn ? 0.7 : 1; ctx.setLineDash([]); }
      }
    }
    if (s > 2.2) { // centre paint
      ctx.strokeStyle = COL.paint; ctx.lineWidth = 0.25; ctx.setLineDash([3, 3]);
      for (const e of edges) if (!e.oneway) ctx.stroke(getPath(e, 'line'));
      ctx.setLineDash([]);
    }
  }
  ctx.globalAlpha = 1;

  // landmarks footprints
  if (layers.landmarks) {
    for (const m of level.landmarks) if (m.footprint) {
      ctx.fillStyle = m.model === 'model' ? 'rgba(255,201,60,.75)' : 'rgba(142,134,201,.55)';
      ctx.fill(getPath(m, 'footprint')); ctx.strokeStyle = COL.ink; ctx.lineWidth = 1.2 * px; ctx.stroke(getPath(m, 'footprint'));
    }
  }
  // regions
  if (layers.regions) {
    for (const r of level.regions) {
      const sel = selected?.obj === r;
      ctx.fillStyle = sel ? 'rgba(44,49,66,.10)' : 'rgba(44,49,66,.035)'; ctx.fill(getPath(r, 'region'));
      ctx.strokeStyle = sel ? COL.ink : 'rgba(44,49,66,.55)'; ctx.lineWidth = (sel ? 3 : 2) * px; ctx.setLineDash([10 * px, 6 * px]);
      ctx.stroke(getPath(r, 'region')); ctx.setLineDash([]);
    }
  }

  // selection (world space)
  if (selected) drawSelectionWorld(px);

  // ---------- screen-space overlays ----------
  screenTransform();
  if (layers.roads && s > 0.55) drawOnewayArrows();
  if (layers.roads && s > 0.3) drawNodes();
  if (layers.lights) drawLights();
  if (layers.landmarks) drawLandmarkPins();
  if (layers.labels) drawLabels();
  if (selected) drawHandles();
  drawDraft();
  drawScale();
}
function drawSelectionWorld(px) {
  const { type, obj } = selected;
  ctx.strokeStyle = COL.accent; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  if (type === 'edge') { ctx.lineWidth = 2 * edgeHalf(obj) + 6 * px; ctx.globalAlpha = 0.9; ctx.stroke(getPath(obj, 'line')); ctx.globalAlpha = 1; ctx.strokeStyle = COL.asphalt; ctx.lineWidth = Math.max(2 * edgeHalf(obj), 2 * px); ctx.stroke(getPath(obj, 'line')); }
  if (type === 'area') { ctx.lineWidth = 3 * px; ctx.stroke(getPath(obj)); ctx.fillStyle = 'rgba(255,201,60,.25)'; ctx.fill(getPath(obj), 'evenodd'); }
  if (type === 'landmark' && obj.footprint) { ctx.lineWidth = 3 * px; ctx.stroke(getPath(obj, 'footprint')); }
}
function drawOnewayArrows() {
  const vb = visibleBox();
  ctx.fillStyle = 'rgba(245,236,215,.95)';
  const step = Math.max(40, 90 / view.s);
  for (const e of level.roads.edges) {
    if (!e.oneway) continue;
    const p = e.points; let acc = step / 2, carry = 0;
    for (let i = 1; i < p.length; i++) {
      const [ax, az] = p[i - 1], [bx, bz] = p[i];
      const L = Math.hypot(bx - ax, bz - az);
      if (Math.max(ax, bx) < vb.x0 - 50 || Math.min(ax, bx) > vb.x1 + 50 || Math.max(az, bz) < vb.z0 - 50 || Math.min(az, bz) > vb.z1 + 50) { carry += L; continue; }
      let d = acc - carry;
      while (d < L) {
        const t = d / L, [sx, sy] = w2s(ax + (bx - ax) * t, az + (bz - az) * t), ang = Math.atan2(bz - az, bx - ax);
        const k = Math.min(7, Math.max(4, edgeHalf(e) * view.s * 0.6));
        ctx.save(); ctx.translate(sx, sy); ctx.rotate(ang);
        ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(-k * 0.7, -k * 0.6); ctx.lineTo(-k * 0.7, k * 0.6); ctx.closePath(); ctx.fill(); ctx.restore();
        d += step; acc += step;
      }
      carry += L;
    }
  }
}
function drawNodes() {
  const vb = visibleBox();
  for (const n of level.roads.nodes) {
    if (n.x < vb.x0 || n.x > vb.x1 || n.z < vb.z0 || n.z > vb.z1) continue;
    const d = degree(n.id);
    if (d === 2 && view.s < 1.2 && hover?.obj !== n) continue;
    const [x, y] = w2s(n.x, n.z);
    ctx.beginPath(); ctx.arc(x, y, d === 1 ? 4 : 3.2, 0, 7);
    ctx.fillStyle = d === 1 ? COL.coral : '#fff'; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = COL.ink; ctx.stroke();
  }
}
function drawLights() {
  const r = view.s > 0.5 ? 6 : view.s > 0.2 ? 4.5 : 3;
  for (const l of level.trafficLights) {
    const p = l.kind === 'junction' ? N.get(l.node) : l;
    if (!p) continue;
    const [x, y] = w2s(p.x, p.z);
    if (x < -10 || y < -10 || x > W + 10 || y > H + 10) continue;
    const sel = selected?.obj === l;
    ctx.beginPath(); ctx.arc(x, y, l.kind === 'junction' ? r : r * 0.75, 0, 7);
    ctx.fillStyle = l.kind === 'junction' ? '#d9534f' : '#f29a3a'; ctx.fill();
    ctx.lineWidth = sel ? 3 : 1.5; ctx.strokeStyle = sel ? COL.accent : '#fff'; ctx.stroke();
  }
}
function drawLandmarkPins() {
  ctx.font = '800 12px Nunito, sans-serif'; ctx.textBaseline = 'middle';
  for (const m of level.landmarks) {
    const [x, y] = w2s(m.x, m.z);
    if (x < -100 || y < -20 || x > W + 100 || y > H + 20) continue;
    const sel = selected?.obj === m;
    ctx.save(); ctx.translate(x, y); ctx.rotate(((m.rotation || 0) * Math.PI) / 180);
    ctx.beginPath(); ctx.roundRect(-8, -8, 16, 16, 4);
    ctx.fillStyle = m.model === 'model' ? COL.accent : '#fff'; ctx.fill();
    ctx.lineWidth = sel ? 3 : 2; ctx.strokeStyle = COL.ink; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, -3); ctx.lineTo(9, 0); ctx.lineTo(0, 3); ctx.fillStyle = COL.ink; ctx.fill(); // facing marker
    ctx.restore();
    if (view.s > 0.28 || sel) label(m.name || m.type, x + 13, y, sel ? COL.accent : '#fff');
  }
}
function label(text, x, y, bg = '#fff') {
  const w = ctx.measureText(text).width;
  ctx.fillStyle = bg; ctx.globalAlpha = 0.92; ctx.beginPath(); ctx.roundRect(x - 4, y - 9, w + 8, 18, 6); ctx.fill(); ctx.globalAlpha = 1;
  ctx.fillStyle = COL.ink; ctx.fillText(text, x, y + 0.5);
}
function drawLabels() {
  ctx.font = '800 13px Nunito, sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  for (const r of level.regions) if (layers.regions) { const [cx, cz] = centroid(r.polygon); const [x, y] = w2s(cx, cz); ctx.fillStyle = 'rgba(44,49,66,.7)'; ctx.fillText(r.name || r.id, x, y); }
  ctx.font = 'italic 700 12px Nunito, sans-serif';
  for (const a of level.areas) {
    if (!a.name || !areaVisible(a) || a.kind === 'zone') continue;
    const ar = ringArea(a.outer) * view.s * view.s; if (ar < 9000) continue;
    const [cx, cz] = centroid(a.outer); const [x, y] = w2s(cx, cz);
    ctx.fillStyle = a.kind === 'water' ? '#1f5f7a' : '#3c6b35'; ctx.fillText(a.name, x, y);
  }
  if (view.s > 1.1) { // street names
    ctx.font = '700 11px Nunito, sans-serif'; ctx.fillStyle = '#fff';
    const vb = visibleBox();
    for (const e of level.roads.edges) {
      if (!e.name) continue;
      const L = lineLength(e.points); if (L * view.s < ctx.measureText(e.name).width + 30) continue;
      const [mx, mz] = pointAt(e.points, 0.5); if (mx < vb.x0 || mx > vb.x1 || mz < vb.z0 || mz > vb.z1) continue;
      const a = pointAt(e.points, 0.45), b = pointAt(e.points, 0.55);
      let ang = Math.atan2(b[1] - a[1], b[0] - a[0]); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
      const [x, y] = w2s(mx, mz); ctx.save(); ctx.translate(x, y); ctx.rotate(ang); ctx.fillText(e.name, 0, 0.5); ctx.restore();
    }
  }
  ctx.textAlign = 'left';
}
function vertexList(sel) {
  if (!sel) return null;
  if (sel.type === 'area') return [sel.obj.outer, true];
  if (sel.type === 'region') return [sel.obj.polygon, true];
  if (sel.type === 'edge') return [sel.obj.points, false];
  return null;
}
function drawHandles() {
  const vl = vertexList(selected); if (!vl) return;
  const [pts, closed] = vl;
  pts.forEach(([x, z], i) => {
    if (!closed && (i === 0 || i === pts.length - 1)) return;
    const [sx, sy] = w2s(x, z);
    ctx.beginPath(); ctx.rect(sx - 4, sy - 4, 8, 8); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = COL.ink; ctx.stroke();
  });
}
function drawDraft() {
  if (!draft) return;
  const pts = [...draft.pts, draft.cursor].filter(Boolean).map((p) => w2s(p.x ?? p[0], p.z ?? p[1]));
  if (!pts.length) return;
  ctx.lineWidth = draft.kind === 'road' ? Math.max(3, 2 * halfWidth(toolOpt.roadClass) * view.s) : 2.5;
  ctx.strokeStyle = draft.kind === 'road' ? 'rgba(71,76,92,.75)' : COL.ink; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.setLineDash(draft.kind === 'road' ? [] : [6, 4]);
  ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (draft.kind !== 'road' && pts.length > 2) ctx.closePath();
  if (draft.kind !== 'road') { ctx.fillStyle = draft.kind === 'region' ? 'rgba(44,49,66,.1)' : hexA(areaColor(), 0.45); ctx.fill(); }
  ctx.stroke(); ctx.setLineDash([]);
  pts.forEach(([x, y], i) => { ctx.beginPath(); ctx.arc(x, y, i === 0 ? 5 : 3.5, 0, 7); ctx.fillStyle = i === 0 ? COL.accent : '#fff'; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = COL.ink; ctx.stroke(); });
  if (draft.kind === 'road' && draft.cursor?.snap) { const [x, y] = w2s(draft.cursor.x, draft.cursor.z); ctx.beginPath(); ctx.arc(x, y, 8, 0, 7); ctx.strokeStyle = COL.accent; ctx.lineWidth = 3; ctx.stroke(); }
}
function areaColor() { return toolOpt.areaKind === 'zone' ? COL.zone[toolOpt.zoneType] : COL[toolOpt.areaKind]; }
function hexA(hex, a) { const v = parseInt(hex.slice(1), 16); return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`; }
function drawScale() {
  const target = 120 / view.s; const p = 10 ** Math.floor(Math.log10(target)); const m = [1, 2, 5].map((k) => k * p).filter((v) => v <= target).pop() || p;
  const w = m * view.s, x = W - w - 16, y = H - 34;
  ctx.fillStyle = 'rgba(244,241,234,.9)'; ctx.beginPath(); ctx.roundRect(x - 8, y - 14, w + 16, 24, 6); ctx.fill();
  ctx.strokeStyle = COL.ink; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4); ctx.moveTo(x + w, y - 4); ctx.lineTo(x + w, y + 4); ctx.stroke();
  ctx.font = '800 11px Nunito, sans-serif'; ctx.fillStyle = COL.ink; ctx.textAlign = 'center'; ctx.fillText(m >= 1000 ? m / 1000 + ' km' : m + ' m', x + w / 2, y - 6); ctx.textAlign = 'left';
}

// ---------------------------------------------------------------- tools
const TOOLS = [
  { id: 'select', label: 'Select', key: 'V', icon: '➤' },
  { id: 'road', label: 'Road', key: 'R', icon: '━' },
  { id: 'area', label: 'Zone', key: 'Z', icon: '▰' },
  { id: 'light', label: 'Lights', key: 'T', icon: '●' },
  { id: 'landmark', label: 'Landmark', key: 'L', icon: '★' },
  { id: 'region', label: 'Region', key: 'G', icon: '⬚' },
  { id: 'erase', label: 'Erase', key: 'X', icon: '✕' },
  { id: 'pan', label: 'Pan', key: 'H', icon: '✥' },
];
function setTool(id) {
  tool = id; draft = null;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('on', b.dataset.tool === id));
  renderToolOpts(); requestDraw();
  cv.style.cursor = id === 'pan' ? 'grab' : id === 'select' ? 'default' : 'crosshair';
}
function renderTools() {
  $('tools').innerHTML = TOOLS.map((t) => `<button class="tool" data-tool="${t.id}" title="${t.label} (${t.key})">${t.icon} ${t.label}<kbd>${t.key}</kbd></button>`).join('');
  $('tools').onclick = (e) => { const b = e.target.closest('.tool'); if (b) setTool(b.dataset.tool); };
}
const opt = (v, cur, label = v) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
function renderToolOpts() {
  const el = $('toolopts');
  const hints = {
    select: 'Click anything to inspect and edit it. Drag road junctions, landmarks and the square vertex handles of the selected road or area. Double-click a selected road or area outline to add a vertex, Alt-click a vertex to remove it.',
    road: 'Click to start, click to add bends. Clicking an existing junction or road connects to it and finishes. Double-click or <kbd>Enter</kbd> ends the road in open space.',
    area: 'Click to add corners. Click the first corner, double-click or press <kbd>Enter</kbd> to close.',
    light: 'Click a junction to add or remove its traffic light. Click along a road to add a pedestrian crossing light. Click a light to remove it.',
    landmark: 'Pick a landmark and click the map to place it. Select it afterwards to rotate it, <kbd>[</kbd> <kbd>]</kbd> rotate by 15°.',
    region: 'Regions carry extra info for everything inside them (traffic, pedestrians, …). Draw one like an area, then edit its properties in the inspector.',
    erase: 'Click a road, junction, light, area, landmark or region outline to delete it.',
    pan: 'Drag to move the map.',
  };
  let h = '';
  if (tool === 'road') {
    h += `<div class="field"><span>Class</span><select id="o-roadClass">${ROAD_CLASSES.map((c) => opt(c, toolOpt.roadClass)).join('')}</select></div>`;
    h += `<label class="row"><input type="checkbox" id="o-oneway"${toolOpt.oneway ? ' checked' : ''}> One way (in drawing direction)</label>`;
  }
  if (tool === 'area') {
    h += `<div class="field"><span>Kind</span><select id="o-areaKind">${AREA_KINDS.map((c) => opt(c, toolOpt.areaKind)).join('')}</select></div>`;
    if (toolOpt.areaKind === 'zone') h += `<div class="field"><span>Zone type</span><select id="o-zoneType">${ZONE_TYPES.map((c) => opt(c, toolOpt.zoneType)).join('')}</select></div>`;
  }
  if (tool === 'landmark') h += `<div class="field"><span>Type</span><select id="o-landmarkType">${Object.entries(LANDMARK_TYPES).map(([k, v]) => opt(k, toolOpt.landmarkType, v.name)).join('')}</select></div>`;
  el.innerHTML = h + `<div class="hint">${hints[tool]}</div>`;
  for (const k of ['roadClass', 'areaKind', 'zoneType', 'landmarkType']) { const s = $('o-' + k); if (s) s.onchange = () => { toolOpt[k] = s.value; renderToolOpts(); requestDraw(); }; }
  const ow = $('o-oneway'); if (ow) ow.onchange = () => (toolOpt.oneway = ow.checked);
}
function renderLayers() {
  const names = { tiles: 'OSM map underlay', water: 'Water', parks: 'Parks, plazas, rail yards', zones: 'Building zones', rails: 'Railway lines', roads: 'Roads', lights: 'Traffic lights', landmarks: 'Landmarks', regions: 'Regions', labels: 'Labels' };
  $('layers').innerHTML = Object.keys(names).map((k) => `<label class="row"><input type="checkbox" data-layer="${k}"${layers[k] ? ' checked' : ''}> ${names[k]}</label>`).join('');
  $('layers').onchange = (e) => { const k = e.target.dataset.layer; if (k) { layers[k] = e.target.checked; requestDraw(); } };
  $('legend').innerHTML = ZONE_TYPES.map((z) => `<div><span class="swatch" style="background:${COL.zone[z]}"></span>${z}</div>`).join('') +
    `<div><span class="swatch" style="background:${COL.park}"></span>park</div><div><span class="swatch" style="background:${COL.water}"></span>water</div><div><span class="swatch" style="background:${COL.plaza}"></span>plaza</div><div><span class="swatch" style="background:${COL.rail}"></span>rail</div>`;
}

function finishRoad(endSnap) {
  const d = draft; if (!d) return;
  const pts = [...d.pts]; if (endSnap) pts.push(endSnap);
  if (pts.length < 2) { draft = null; requestDraw(); return; }
  pushUndo();
  const resolve = (p) => {
    if (p.node) return N.get(p.node.id) || addNode(p.x, p.z);
    if (p.edge) {
      const e = E.get(p.edge.id); if (!e) return addNode(p.x, p.z);
      const r = nearestOnLine(e.points, p.x, p.z);
      if (Math.hypot(r.x - e.points[0][0], r.z - e.points[0][1]) < 1) return N.get(e.from);
      const L = e.points[e.points.length - 1]; if (Math.hypot(r.x - L[0], r.z - L[1]) < 1) return N.get(e.to);
      return splitEdge(e, r.i, r.x, r.z);
    }
    return addNode(p.x, p.z);
  };
  const a = resolve(pts[0]); reindex();
  const b = resolve(pts[pts.length - 1]); reindex();
  if (a.id === b.id && pts.length < 3) { draft = null; changed(); return; }
  const mid = pts.slice(1, -1).map((p) => [r1(p.x), r1(p.z)]);
  const cls = toolOpt.roadClass, lanes = level.defaults?.roadClasses?.[cls]?.lanes ?? 2;
  const e = { id: nextId('e', level.roads.edges), from: a.id, to: b.id, class: cls, lanes: toolOpt.oneway ? Math.max(1, lanes / 2) : lanes, oneway: toolOpt.oneway, points: [[a.x, a.z], ...mid, [b.x, b.z]] };
  level.roads.edges.push(e);
  draft = null; changed(); select({ type: 'edge', obj: e }, true);
  toast('Road added');
}
function finishPolygon() {
  const d = draft; if (!d || d.pts.length < 3) { toast('An area needs at least 3 corners'); return; }
  pushUndo();
  const ring = d.pts.map((p) => [r1(p.x), r1(p.z)]);
  let obj, type;
  if (d.kind === 'region') {
    obj = { id: nextId('rg', level.regions), name: 'New region', polygon: ring, props: { traffic: { density: 0.5 }, pedestrians: { density: 0.5 } } };
    level.regions.push(obj); type = 'region';
  } else {
    obj = { id: nextId('a', level.areas), kind: toolOpt.areaKind, outer: ring };
    if (toolOpt.areaKind === 'zone') Object.assign(obj, { zone: toolOpt.zoneType, density: 0.5 });
    level.areas.push(obj); type = 'area';
  }
  draft = null; changed(); select({ type, obj }, true);
}
function placeLandmark(x, z) {
  pushUndo();
  const t = toolOpt.landmarkType, def = LANDMARK_TYPES[t];
  const [w, d] = def.size; const hw = w / 2, hd = d / 2;
  const m = { id: nextId('lm', level.landmarks), type: t, name: def.name, x: r1(x), z: r1(z), rotation: 0, model: def.model || 'todo',
    footprint: [[x - hw, z - hd], [x + hw, z - hd], [x + hw, z + hd], [x - hw, z + hd]].map(([a, b]) => [r1(a), r1(b)]) };
  level.landmarks.push(m); changed(); select({ type: 'landmark', obj: m }, true);
}
function rotateLandmark(m, deg) {
  const old = m.rotation || 0; m.rotation = Math.round((((old + deg) % 360) + 360) % 360 * 10) / 10;
  if (m.footprint) {
    const a = ((m.rotation - old) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    m.footprint = m.footprint.map(([x, z]) => [r1(m.x + (x - m.x) * c - (z - m.z) * s), r1(m.z + (x - m.x) * s + (z - m.z) * c)]);
  }
  dirty(m);
}

// ---------------------------------------------------------------- pointer handling
const pointers = new Map();
let pinch = null;
function evW(e) { const r = cv.getBoundingClientRect(); const sx = e.clientX - r.left, sy = e.clientY - r.top; const [x, z] = s2w(sx, sy); return { sx, sy, x, z }; }
cv.addEventListener('contextmenu', (e) => e.preventDefault());
cv.addEventListener('pointerdown', (e) => {
  cv.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: view.s }; drag = null; return; }
  const p = evW(e);
  if (e.button === 1 || e.button === 2 || spaceDown || tool === 'pan') { drag = { kind: 'pan', sx: p.sx, sy: p.sy, cx: view.cx, cz: view.cz }; cv.style.cursor = 'grabbing'; return; }
  if (e.button !== 0) return;
  onPrimaryDown(p, e);
});
cv.addEventListener('pointermove', (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const p = evW(e);
  const lon = level?.geo?.origin ? LON(p.x).toFixed(5) : '', lat = level?.geo?.origin ? LAT(p.z).toFixed(5) : '';
  $('coords').textContent = `x ${p.x.toFixed(0)} m · z ${p.z.toFixed(0)} m${lat ? ` · ${lat}, ${lon}` : ''} · zoom ${view.s.toFixed(2)} px/m`;
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
    zoomAt(W / 2, H / 2, (pinch.s * d) / pinch.d / view.s); return;
  }
  if (drag) return onDragMove(p, e);
  if (draft) {
    if (draft.kind === 'road') { const sn = snapRoad(p.x, p.z); draft.cursor = { ...sn, snap: !!(sn.node || sn.edge) }; }
    else draft.cursor = { x: p.x, z: p.z };
    requestDraw(); return;
  }
  if (tool === 'select' || tool === 'erase' || tool === 'light') {
    const h = pickAll(p.x, p.z);
    const was = hover?.obj; hover = h;
    cv.style.cursor = h ? 'pointer' : tool === 'select' ? 'default' : 'crosshair';
    if (was !== h?.obj) requestDraw();
  }
});
const endPointer = (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (drag) { const was = drag; drag = null; if (was.kind === 'pan') cv.style.cursor = tool === 'pan' ? 'grab' : 'default'; if (was.moved && was.kind !== 'pan') { if (was.kind === 'light') reattachCrossing(was.obj); changed(); renderInspector(); } }
};
cv.addEventListener('pointerup', endPointer);
cv.addEventListener('pointercancel', endPointer);
cv.addEventListener('dblclick', (e) => {
  const p = evW(e);
  if (draft?.kind === 'road') { draft.pts.pop(); finishRoad(); return; }
  if (draft) { draft.pts.pop(); finishPolygon(); return; }
  if (tool === 'select' && selected) {
    const vl = vertexList(selected); if (!vl) return;
    const [pts, closed] = vl; const ring = closed ? [...pts, pts[0]] : pts;
    const r = nearestOnLine(ring, p.x, p.z);
    if (r.d < 10 / view.s) { pushUndo(); pts.splice(r.i + 1, 0, [r1(r.x), r1(r.z)]); dirty(selected.obj); changed(); }
  }
});
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = cv.getBoundingClientRect();
  zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
}, { passive: false });
function zoomAt(sx, sy, k) {
  const [wx, wz] = s2w(sx, sy);
  view.s = Math.max(0.03, Math.min(12, view.s * k));
  view.cx = wx - (sx - W / 2) / view.s; view.cz = wz - (sy - H / 2) / view.s;
  requestDraw();
}

function onPrimaryDown(p, e) {
  if (tool === 'road') {
    const sn = snapRoad(p.x, p.z);
    if (!draft) { draft = { kind: 'road', pts: [sn], cursor: null }; requestDraw(); return; }
    if ((sn.node || sn.edge) && draft.pts.length >= 1) {
      const first = draft.pts[0];
      if (!(sn.node && first.node && sn.node.id === first.node.id && draft.pts.length < 2)) { finishRoad(sn); return; }
    }
    draft.pts.push(sn); requestDraw(); return;
  }
  if (tool === 'area' || tool === 'region') {
    if (!draft) { draft = { kind: tool, pts: [{ x: p.x, z: p.z }] }; requestDraw(); return; }
    const f = draft.pts[0];
    if (draft.pts.length >= 3 && Math.hypot(f.x - p.x, f.z - p.z) * view.s < 10) { finishPolygon(); return; }
    draft.pts.push({ x: p.x, z: p.z }); requestDraw(); return;
  }
  if (tool === 'landmark') { placeLandmark(p.x, p.z); return; }
  if (tool === 'light') {
    const h = pickAll(p.x, p.z);
    if (h?.type === 'light') { pushUndo(); deleteLight(h.obj); changed(); toast('Traffic light removed'); return; }
    if (h?.type === 'node') { pushUndo(); toggleSignal(h.obj); changed(); toast(LIGHT_AT.has(h.obj.id) ? 'Traffic light added' : 'Traffic light removed'); return; }
    if (h?.type === 'edge') {
      pushUndo();
      const l = { id: nextId('tl', level.trafficLights), kind: 'crossing', x: h.hit.x, z: h.hit.z };
      reattachCrossing(l); level.trafficLights.push(l); changed(); select({ type: 'light', obj: l }, true); toast('Crossing light added'); return;
    }
    toast('Click a junction or a road'); return;
  }
  if (tool === 'erase') { const h = pickAll(p.x, p.z); if (h) { deleteSelection(h); toast('Deleted ' + ({ edge: 'road', node: 'junction', light: 'traffic light' }[h.type] || h.type)); } return; }
  // select
  const vl = vertexList(selected);
  if (vl) {
    const [pts, closed] = vl;
    for (let i = 0; i < pts.length; i++) {
      if (!closed && (i === 0 || i === pts.length - 1)) continue;
      const [sx, sy] = w2s(pts[i][0], pts[i][1]);
      if (Math.abs(sx - p.sx) < 7 && Math.abs(sy - p.sy) < 7) {
        if (e.altKey) { if (pts.length > (closed ? 3 : 2)) { pushUndo(); pts.splice(i, 1); dirty(selected.obj); changed(); } return; }
        drag = { kind: 'vertex', pts, i, obj: selected.obj }; return;
      }
    }
  }
  const h = pickAll(p.x, p.z);
  select(h);
  if (h?.type === 'node') drag = { kind: 'node', obj: h.obj };
  else if (h?.type === 'landmark') drag = { kind: 'landmark', obj: h.obj, ox: p.x - h.obj.x, oz: p.z - h.obj.z };
  else if (h?.type === 'light' && h.obj.kind === 'crossing') drag = { kind: 'light', obj: h.obj };
  else if (!h) drag = { kind: 'pan', sx: p.sx, sy: p.sy, cx: view.cx, cz: view.cz };
}
function onDragMove(p) {
  const d = drag;
  if (d.kind === 'pan') { view.cx = d.cx - (p.sx - d.sx) / view.s; view.cz = d.cz - (p.sy - d.sy) / view.s; requestDraw(); return; }
  if (!d.moved) { pushUndo(); d.moved = true; }
  if (d.kind === 'node') moveNode(d.obj, p.x, p.z);
  if (d.kind === 'vertex') { d.pts[d.i] = [r1(p.x), r1(p.z)]; dirty(d.obj); }
  if (d.kind === 'light') { d.obj.x = r1(p.x); d.obj.z = r1(p.z); }
  if (d.kind === 'landmark') {
    const m = d.obj, nx = r1(p.x - d.ox), nz = r1(p.z - d.oz), dx = nx - m.x, dz = nz - m.z;
    m.x = nx; m.z = nz; if (m.footprint) m.footprint = m.footprint.map(([x, z]) => [r1(x + dx), r1(z + dz)]); dirty(m);
  }
  requestDraw();
}

// ---------------------------------------------------------------- keyboard
addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select')) return;
  const k = e.key;
  if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 's') { e.preventDefault(); exportJSON(); return; }
  if (k === ' ') { spaceDown = true; cv.style.cursor = 'grab'; e.preventDefault(); return; }
  if (k === 'Escape') { if (draft) { draft = null; requestDraw(); } else select(null); return; }
  if (k === 'Enter') { if (draft?.kind === 'road') finishRoad(); else if (draft) finishPolygon(); return; }
  if (k === 'Backspace' && draft) { draft.pts.pop(); if (!draft.pts.length) draft = null; requestDraw(); e.preventDefault(); return; }
  if ((k === 'Delete' || k === 'Backspace') && selected) { deleteSelection(); e.preventDefault(); return; }
  if ((k === '[' || k === ']') && selected?.type === 'landmark') { pushUndo(); rotateLandmark(selected.obj, k === ']' ? 15 : -15); changed(); renderInspector(); return; }
  if (k === 'f' || k === 'F') { fitView(); return; }
  if (k === '+' || k === '=') return zoomAt(W / 2, H / 2, 1.3);
  if (k === '-') return zoomAt(W / 2, H / 2, 1 / 1.3);
  const t = TOOLS.find((t) => t.key.toLowerCase() === k.toLowerCase());
  if (t && !e.ctrlKey && !e.metaKey) setTool(t.id);
});
addEventListener('keyup', (e) => { if (e.key === ' ') { spaceDown = false; cv.style.cursor = tool === 'pan' ? 'grab' : 'default'; } });

// ---------------------------------------------------------------- inspector
function select(sel, fromTool = false) {
  selected = sel; renderInspector(); requestDraw();
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderInspector() {
  const el = $('inspector');
  if (!selected) { el.innerHTML = `<div class="muted">Nothing selected. Use the Select tool <kbd>V</kbd> and click a road, junction, light, zone, park, landmark or region outline.</div>`; return; }
  const { type, obj } = selected;
  const f = [];
  const text = (k, label) => f.push(`<div class="field"><span>${label}</span><input type="text" data-k="${k}" value="${esc(obj[k])}"></div>`);
  const num = (k, label, step = 1) => f.push(`<div class="field"><span>${label}</span><input type="number" step="${step}" data-k="${k}" data-num value="${obj[k] ?? ''}"></div>`);
  const sel = (k, label, opts) => f.push(`<div class="field"><span>${label}</span><select data-k="${k}">${opts.map((o) => opt(o, obj[k])).join('')}</select></div>`);
  const chk = (k, label) => f.push(`<label class="row"><input type="checkbox" data-k="${k}" data-bool${obj[k] ? ' checked' : ''}> ${label}</label>`);
  let title = type, extra = '';
  if (type === 'edge') {
    title = 'Road'; text('name', 'Name'); sel('class', 'Class', ROAD_CLASSES.includes(obj.class) ? ROAD_CLASSES : [obj.class, ...ROAD_CLASSES]); num('lanes', 'Lanes'); if (!obj.oneway) { num('lanesForward', 'Lanes from → to'); num('lanesBackward', 'Lanes to → from'); num('median', 'Median (m)', 0.1); }
    chk('oneway', 'One way (from → to)'); chk('bridge', 'Bridge'); chk('tunnel', 'Tunnel');
    extra = `<div class="muted">${Math.round(lineLength(obj.points))} m · ${obj.from} → ${obj.to}</div><div class="btnrow"><button data-act="reverse">Reverse direction</button><button class="danger" data-act="delete">Delete road</button></div>`;
  } else if (type === 'node') {
    title = 'Junction';
    const d = degree(obj.id);
    extra = `<div class="muted">${d} connected road${d === 1 ? '' : 's'}${d === 1 ? ' (dead end)' : ''}. Drag to move it.</div><div class="btnrow"><button data-act="signal">${LIGHT_AT.has(obj.id) ? 'Remove traffic light' : 'Add traffic light'}</button><button class="danger" data-act="delete">Delete junction + roads</button></div>`;
  } else if (type === 'light') {
    title = obj.kind === 'junction' ? 'Traffic light (junction)' : 'Traffic light (pedestrian crossing)';
    num('offset', 'Phase offset s', 1); num('cycle', 'Cycle s', 1);
    extra = `<div class="muted">${obj.kind === 'junction' ? 'At junction ' + obj.node : 'On road ' + obj.edge + ' at ' + Math.round((obj.at || 0) * 100) + '%. Drag to move along roads.'}. Empty cycle uses the level default.</div><div class="btnrow"><button class="danger" data-act="delete">Remove light</button></div>`;
  } else if (type === 'area') {
    title = obj.kind === 'zone' ? 'Building zone' : 'Area';
    sel('kind', 'Kind', AREA_KINDS);
    if (obj.kind === 'zone') {
      sel('zone', 'Zone type', ZONE_TYPES);
      f.push(`<div class="field"><span>Density</span><input type="range" min="0" max="1" step="0.05" data-k="density" data-num value="${obj.density ?? 0.5}"></div>`);
      f.push(`<div class="field"><span>Floors</span><span style="display:flex;gap:6px"><input type="number" min="0" data-floor="0" value="${obj.floors?.[0] ?? ''}" placeholder="min"><input type="number" min="0" data-floor="1" value="${obj.floors?.[1] ?? ''}" placeholder="max"></span></div>`);
    }
    text('name', 'Name');
    extra = `<div class="muted">${Math.round(ringArea(obj.outer)).toLocaleString()} m² · ${obj.outer.length} corners${obj.holes ? ` · ${obj.holes.length} hole(s)` : ''}</div><div class="btnrow"><button class="danger" data-act="delete">Delete area</button></div>`;
  } else if (type === 'landmark') {
    title = 'Landmark';
    sel('type', 'Type', Object.keys(LANDMARK_TYPES).includes(obj.type) ? Object.keys(LANDMARK_TYPES) : [obj.type, ...Object.keys(LANDMARK_TYPES)]);
    text('name', 'Name');
    f.push(`<div class="field"><span>Rotation °</span><input type="number" step="5" data-rot value="${obj.rotation || 0}"></div>`);
    sel('model', 'Model', ['model', 'todo']);
    extra = `<div class="muted">Model "model" means a 3D model exists in models.js, "todo" means it still needs building. The outline is the real footprint for reference.</div><div class="btnrow"><button data-act="rotl">⟲ 15°</button><button data-act="rotr">⟳ 15°</button><button class="danger" data-act="delete">Delete</button></div>`;
  } else if (type === 'region') {
    title = 'Region'; text('name', 'Name');
    extra = `<div class="muted">Region properties apply to everything inside the outline (cars, people, fares, …).</div><div class="btnrow"><button class="danger" data-act="delete">Delete region</button></div>`;
  }
  const propsJson = JSON.stringify(obj.props || {}, null, 1);
  el.innerHTML = `<div style="font-weight:800;font-size:16px">${title}</div><div class="idline">${obj.id}</div>${f.join('')}
    <div class="field" style="grid-template-columns:1fr"><span>Custom properties (JSON)</span><textarea id="props" spellcheck="false">${esc(propsJson)}</textarea></div>${extra}`;
  el.querySelectorAll('[data-k]').forEach((inp) => {
    inp.addEventListener(inp.type === 'range' ? 'input' : 'change', () => {
      if (inp.type !== 'range' || !inp._pushed) { pushUndo(); inp._pushed = true; }
      const k = inp.dataset.k;
      let v = inp.dataset.bool !== undefined ? inp.checked : inp.dataset.num !== undefined ? (inp.value === '' ? undefined : +inp.value) : inp.value;
      if (v === undefined || v === '' || v === false) delete obj[k]; else obj[k] = v;
      if (k === 'oneway') obj.oneway = !!inp.checked;
      if (type === 'area' && k === 'kind') { if (v === 'zone') { obj.zone ||= 'residential'; obj.density ??= 0.5; } else { delete obj.zone; delete obj.density; delete obj.floors; } }
      if (type === 'landmark' && k === 'type' && LANDMARK_TYPES[v] && (!obj.name || obj.name === 'New landmark')) obj.name = LANDMARK_TYPES[v].name;
      dirty(obj); changed();
      if (inp.tagName === 'SELECT' || inp.type === 'checkbox') renderInspector();
    });
    if (inp.type === 'range') inp.addEventListener('change', () => (inp._pushed = false));
  });
  el.querySelectorAll('[data-floor]').forEach((inp) => inp.addEventListener('change', () => {
    pushUndo(); const fl = obj.floors ? [...obj.floors] : [null, null]; fl[+inp.dataset.floor] = inp.value === '' ? null : +inp.value;
    if (fl[0] == null && fl[1] == null) delete obj.floors; else obj.floors = [fl[0] ?? fl[1], fl[1] ?? fl[0]];
    changed();
  }));
  const rot = el.querySelector('[data-rot]'); if (rot) rot.onchange = () => { pushUndo(); rotateLandmark(obj, +rot.value - (obj.rotation || 0)); changed(); };
  const ta = $('props');
  ta.onchange = () => {
    try { const v = JSON.parse(ta.value || '{}'); if (typeof v !== 'object' || Array.isArray(v)) throw 0; pushUndo(); if (Object.keys(v).length) obj.props = v; else delete obj.props; ta.classList.remove('bad'); changed(); }
    catch { ta.classList.add('bad'); toast('Properties must be a JSON object'); }
  };
  el.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => {
    const a = b.dataset.act;
    if (a === 'delete') deleteSelection();
    if (a === 'reverse') { pushUndo(); [obj.from, obj.to] = [obj.to, obj.from]; obj.points.reverse(); if (obj.lanesForward != null && obj.lanesBackward != null) [obj.lanesForward, obj.lanesBackward] = [obj.lanesBackward, obj.lanesForward]; dirty(obj); changed(); }
    if (a === 'signal') { pushUndo(); toggleSignal(obj); changed(); renderInspector(); }
    if (a === 'rotl' || a === 'rotr') { pushUndo(); rotateLandmark(obj, a === 'rotr' ? 15 : -15); changed(); renderInspector(); }
  }));
}
function renderLevelInfo() {
  const m = level.meta || {};
  $('levelinfo').innerHTML = `
    <div class="field"><span>Name</span><input type="text" id="meta-name" value="${esc(m.name)}"></div>
    <div class="muted" style="margin:6px 0">${esc(m.description || '')}</div>
    <div class="muted" style="font-size:11px">${esc(m.license || '')}</div>
    <h2>Jump to landmark</h2>
    <select id="goto"><option value="">Choose…</option>${level.landmarks.map((l) => `<option value="${l.id}">${esc(l.name || l.type)}</option>`).join('')}</select>`;
  $('meta-name').onchange = (e) => { pushUndo(); level.meta.name = e.target.value; $('levelname').textContent = e.target.value; changed(); };
  $('goto').onchange = (e) => {
    const l = level.landmarks.find((x) => x.id === e.target.value); if (!l) return;
    view.cx = l.x; view.cz = l.z; view.s = Math.max(view.s, 1.2); select({ type: 'landmark', obj: l }); e.target.value = '';
  };
}
function updateStats() {
  const km = level.roads.edges.reduce((s, e) => s + lineLength(e.points), 0) / 1000;
  const dead = level.roads.nodes.filter((n) => degree(n.id) === 1).length;
  const z = level.areas.filter((a) => a.kind === 'zone').length, pk = level.areas.filter((a) => a.kind === 'park').length;
  $('stats').textContent = `${level.roads.edges.length} roads (${km.toFixed(1)} km) · ${level.roads.nodes.length} junctions (${dead} dead ends) · ${level.trafficLights.length} traffic lights · ${z} zones · ${pk} parks · ${level.landmarks.length} landmarks · ${level.regions.length} regions`;
}

// ---------------------------------------------------------------- load / save
function levelFileName() {
  return ((level.meta?.name || 'level').toLowerCase().normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '') || 'level') + '.json';
}
async function exportJSON() {
  const name = levelFileName();
  level.meta.modified = new Date().toISOString();
  const json = JSON.stringify(level);
  // Inside a claude.ai artifact, downloads go through the platform; elsewhere a plain download link works.
  if (window.claude?.use) {
    try {
      const dl = await window.claude.use('downloads');
      if (dl) { await dl.save({ filename: name, data: json, mimeType: 'application/json' }); toast('Exported ' + name); return; }
    } catch (err) { console.warn('download refused', err); }
  }
  const blob = new Blob([json], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Exported ' + name + ' (if nothing downloads, use Copy JSON)');
}
async function copyJSON() {
  try { await navigator.clipboard.writeText(JSON.stringify(level)); toast('Level JSON copied to the clipboard'); }
  catch { toast('Copy was blocked by the browser'); }
}
function openText(txt, label) {
  try { const L = JSON.parse(txt); if (!L.roads && !L.areas) throw new Error('not a level'); setLevel(L); scheduleSave(); toast('Opened ' + label); }
  catch (err) { toast('Could not open: ' + err.message); }
}
$('file').onchange = async (e) => { const f = e.target.files[0]; if (f) openText(await f.text(), f.name); e.target.value = ''; };
$('save').onclick = exportJSON;
$('copy').onclick = copyJSON;
$('undo').onclick = undo; $('redo').onclick = redo;
let resetArmed = 0;
$('reload').onclick = async () => {
  if (Date.now() - resetArmed > 4000) { resetArmed = Date.now(); $('reload').textContent = 'Click again to discard edits'; setTimeout(() => ($('reload').textContent = 'Reset'), 4000); return; }
  resetArmed = 0; $('reload').textContent = 'Reset';
  try { localStorage.removeItem(STORE_KEY); } catch {}
  await loadDefault(); toast('Reloaded the bundled level');
};
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').style.display = 'grid'; });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').style.display = 'none'; });
addEventListener('drop', async (e) => { e.preventDefault(); $('drop').style.display = 'none'; const f = e.dataTransfer.files[0]; if (f) openText(await f.text(), f.name); });

async function loadDefault() {
  const q = new URLSearchParams(location.search).get('level');
  for (const url of q ? [q] : DEFAULT_LEVELS) {
    try { const r = await fetch(url); if (r.ok) { setLevel(await r.json()); $('savestate').textContent = 'Loaded ' + url.split('/').pop(); return true; } } catch (err) { console.error('load failed', url, err); }
  }
  setLevel({ format: 'taxi-level', version: 1, meta: { name: 'Empty level' }, roads: { nodes: [], edges: [] } });
  toast('No level found, started an empty one');
}

// ---------------------------------------------------------------- boot
// "Drive" only works where the game sits next to the editor (a local checkout); flush edits before opening it
fetch('../city.html', { method: 'HEAD' }).then((r) => { if (r.ok) $('drive').hidden = false; }).catch(() => {});
$('drive').addEventListener('click', () => { clearTimeout(saveT); try { localStorage.setItem(STORE_KEY, JSON.stringify(level)); } catch {} });
renderTools(); renderLayers(); setTool('select');
new ResizeObserver(resize).observe($('stage')); resize();
(async () => {
  let stored = null;
  try { stored = localStorage.getItem(STORE_KEY); } catch {}
  if (stored && !new URLSearchParams(location.search).has('level')) {
    try { setLevel(JSON.parse(stored)); $('savestate').textContent = 'Restored your edits from this browser'; toast('Restored your local edits'); }
    catch { await loadDefault(); }
  } else await loadDefault();
  updateUndoButtons();
})();
window.__editor = { get level() { return level; }, view, layers, setTool, select, pickAll, undo, redo, requestDraw, toolOpt };
