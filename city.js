// City mode: loads a level JSON (see docs/level-format.md) and builds a drivable city from it.
// Roads, ground areas and landmarks are built once; houses, trees, lamps and traffic lights are
// built per chunk around the camera and dropped again when far away.
import * as THREE from 'three';
import { mergeGeometries } from './lib/BufferGeometryUtils.js';
import * as M from './models.js';
import { makeDamageable, DamageFX } from './damage.js';

const params = new URLSearchParams(location.search);
const LEVEL_URL = params.get('level') || './levels/hamburg-alster.json';
const setLoading = (t) => { const el = document.getElementById('loading'); if (el) el.textContent = t; };
setLoading('Loading the map…');
// ?level=local drives the level currently open in the editor (same browser, same server)
const level = LEVEL_URL === 'local' ? JSON.parse(localStorage.getItem('taxi-level-editor:v1') || 'null') ?? await (await fetch('./levels/hamburg-alster.json')).json()
  : await (await fetch(LEVEL_URL)).json();
setLoading('Building the city…');

// ---------- constants ----------
const COL = { garden: 0xbcd89a, asphalt: 0x474c5c, sidewalk: 0xe4dccb, grass: 0xa9cf8b, park: 0x9fcd84, paint: 0xf5ecd7, paving: 0xd9d0bc, water: 0x62c4d6, rail: 0xb9b0a3, block: 0xd8cfbb };
const SIDEWALK = 2.6;
const CHUNK = 160, LOAD_R = 340, DROP_R = 520;
const ROADS = level.roads, NODES = new Map(ROADS.nodes.map((n) => [n.id, n])), EDGES = new Map(ROADS.edges.map((e) => [e.id, e]));
const DEF = level.defaults || {};
const HALF = { primary: 7.5, secondary: 6, tertiary: 5.5, residential: 4.5, unclassified: 4.5, living_street: 3.5 };
const hw = (e) => DEF.roadClasses?.[e.class]?.halfWidth ?? HALF[e.class] ?? 4.5;
const B = level.bounds;

let seed = 98765;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const rr = (a, b) => a + (b - a) * rnd();
const pick = (a) => a[Math.floor(rnd() * a.length)];
function hashStr(s) { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) % 2147483646 + 1; }

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(COL.grass);
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 1, 900);
camera.up.set(0, 0, -1);
scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b0a0, 1.25));
const sun = new THREE.DirectionalLight(0xfff4e0, 2.3);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.radius = 4; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 400;
scene.add(sun, sun.target);
const SUN_DIR = new THREE.Vector3(-0.55, 1, -0.38).normalize();
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });
const mat = (c) => M.mat(c);

// ---------- geometry helpers ----------
function inRing(ring, x, z) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
const inArea = (a, x, z) => inRing(a.outer, x, z) && !(a.holes || []).some((h) => inRing(h, x, z));
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz;
  let t = L ? ((px - ax) * dx + (pz - az) * dz) / L : 0; t = Math.max(0, Math.min(1, t));
  const x = ax + dx * t, z = az + dz * t;
  return [Math.hypot(px - x, pz - z), x, z, t];
}
function bboxOf(ring) { let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity; for (const [x, z] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); } return { x0, z0, x1, z1 }; }
function signedArea(r) { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return s / 2; }

// spatial grid of road segments: nearest road, clearance checks
const RG = 40, roadGrid = new Map();
for (const e of ROADS.edges) {
  const p = e.points;
  for (let i = 1; i < p.length; i++) {
    const b = bboxOf([p[i - 1], p[i]]), pad = hw(e) + SIDEWALK + 4;
    for (let gx = Math.floor((b.x0 - pad) / RG); gx <= Math.floor((b.x1 + pad) / RG); gx++)
      for (let gz = Math.floor((b.z0 - pad) / RG); gz <= Math.floor((b.z1 + pad) / RG); gz++) {
        const k = gx + ',' + gz; if (!roadGrid.has(k)) roadGrid.set(k, []);
        roadGrid.get(k).push([e, i]);
      }
  }
}
function nearestRoad(x, z) {
  let best = null;
  for (const [e, i] of roadGrid.get(Math.floor(x / RG) + ',' + Math.floor(z / RG)) || []) {
    const a = e.points[i - 1], b = e.points[i];
    const [d] = segDist(x, z, a[0], a[1], b[0], b[1]);
    const clear = d - hw(e);
    if (!best || clear < best.clear) best = { e, d, clear };
  }
  return best;
}
const roadClear = (x, z) => nearestRoad(x, z)?.clear ?? 999; // distance from the asphalt edge

// ---------- ground: areas ----------
function areaGeometry(a, y) {
  const toV = (r) => r.map(([x, z]) => new THREE.Vector2(x, -z));
  const s = new THREE.Shape(toV(a.outer));
  for (const h of a.holes || []) s.holes.push(new THREE.Path(toV(h)));
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(-Math.PI / 2); g.translate(0, y, 0);
  return g;
}
function addMerged(list, color, { recv = true } = {}) {
  if (!list.length) return null;
  const g = mergeGeometries(list.map((x) => (x.index ? x.toNonIndexed() : x)), false);
  const m = new THREE.Mesh(g, mat(color)); m.receiveShadow = recv; m.matrixAutoUpdate = false; scene.add(m);
  return m;
}
{
  const g = new THREE.Mesh(new THREE.PlaneGeometry(B.maxX - B.minX + 1200, B.maxZ - B.minZ + 1200), mat(COL.grass));
  g.rotation.x = -Math.PI / 2; g.position.set((B.minX + B.maxX) / 2, 0, (B.minZ + B.maxZ) / 2); g.receiveShadow = true; scene.add(g);
  const by = { water: [], park: [], plaza: [], rail: [], zone: [], garden: [] };
  const Y = { water: 0.012, park: 0.014, plaza: 0.016, rail: 0.016, zone: 0.018 };
  // residential and civic blocks get green back yards, the rest is paved
  for (const a of level.areas || []) {
    const k = a.kind === 'zone' && ['residential', 'civic', 'open'].includes(a.zone) ? 'garden' : a.kind;
    if (by[k]) by[k].push(areaGeometry(a, Y[a.kind]));
  }
  addMerged(by.water, COL.water); addMerged(by.park, COL.park); addMerged(by.plaza, COL.paving); addMerged(by.rail, COL.rail); addMerged(by.zone, COL.block); addMerged(by.garden, COL.garden);
}

// ---------- roads ----------
function ribbon(pts, half, y, pos) {
  // flat strip along a polyline, miter joins (clamped)
  const n = pts.length, nm = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    let k = 1;
    if (i > 0 && i < n - 1) {
      const p = pts[i - 1], q = pts[i], r = pts[i + 1];
      const d1 = [q[0] - p[0], q[1] - p[1]], d2 = [r[0] - q[0], r[1] - q[1]];
      const l1 = Math.hypot(...d1) || 1, l2 = Math.hypot(...d2) || 1;
      const cos = (d1[0] * d2[0] + d1[1] * d2[1]) / (l1 * l2);
      k = 1 / Math.max(0.5, Math.sqrt((1 + cos) / 2));
    }
    nm.push([-dz * half * k, dx * half * k]);
  }
  for (let i = 1; i < n; i++) {
    const a = pts[i - 1], b = pts[i], na = nm[i - 1], nb = nm[i];
    const v = [[a[0] + na[0], a[1] + na[1]], [a[0] - na[0], a[1] - na[1]], [b[0] + nb[0], b[1] + nb[1]], [b[0] - nb[0], b[1] - nb[1]]];
    for (const k of [0, 2, 1, 1, 2, 3]) pos.push(v[k][0], y, v[k][1]);
  }
}
function disc(x, z, r, y, pos, seg = 20) {
  for (let k = 0; k < seg; k++) {
    const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
    pos.push(x, y, z, x + Math.cos(a1) * r, y, z + Math.sin(a1) * r, x + Math.cos(a0) * r, y, z + Math.sin(a0) * r);
  }
}
function flatMesh(pos, color) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  // make sure every triangle faces up
  const p = g.attributes.position.array;
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uz = p[i + 5] - p[i + 2], vx = p[i + 6] - p[i], vz = p[i + 8] - p[i + 2];
    if (uz * vx - ux * vz < 0) for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; }
  }
  g.attributes.position.needsUpdate = true; g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat(color)); m.receiveShadow = true; m.matrixAutoUpdate = false; scene.add(m);
  return m;
}
const nodeRadius = new Map(), nodeEdges = new Map();
for (const n of ROADS.nodes) nodeEdges.set(n.id, []);
for (const e of ROADS.edges) {
  nodeEdges.get(e.from)?.push(e); nodeEdges.get(e.to)?.push(e);
  for (const id of [e.from, e.to]) nodeRadius.set(id, Math.max(nodeRadius.get(id) || 0, hw(e)));
}
{
  const side = [], asph = [], paint = [];
  for (const e of ROADS.edges) {
    if (e.tunnel) continue;
    ribbon(e.points, hw(e) + SIDEWALK, 0.05, side);
    ribbon(e.points, hw(e), 0.07, asph);
    if (!e.oneway && e.class !== 'living_street') { // dashed centre line, kept clear of junctions
      const p = e.points; let acc = 0; const trim = 12, len = p.reduce((s, q, i) => (i ? s + Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1]) : 0), 0);
      for (let i = 1; i < p.length; i++) {
        const [ax, az] = p[i - 1], [bx, bz] = p[i], L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / (L || 1), uz = (bz - az) / (L || 1);
        for (let s = Math.ceil(acc / 6) * 6 - acc; s < L; s += 6) {
          const g = acc + s; if (g < trim || g > len - trim || s + 3 > L) continue;
          const x0 = ax + ux * s, z0 = az + uz * s, x1 = x0 + ux * 3, z1 = z0 + uz * 3, nx = -uz * 0.12, nz = ux * 0.12;
          paint.push(x0 + nx, 0.09, z0 + nz, x1 + nx, 0.09, z1 + nz, x0 - nx, 0.09, z0 - nz, x0 - nx, 0.09, z0 - nz, x1 + nx, 0.09, z1 + nz, x1 - nx, 0.09, z1 - nz);
        }
        acc += L;
      }
    }
  }
  for (const n of ROADS.nodes) {
    const es = nodeEdges.get(n.id) || []; if (!es.length || es.every((e) => e.tunnel)) continue;
    const r = nodeRadius.get(n.id);
    disc(n.x, n.z, r + SIDEWALK, 0.05, side); disc(n.x, n.z, r, 0.07, asph);
  }
  flatMesh(side, COL.sidewalk); flatMesh(asph, COL.asphalt); flatMesh(paint, COL.paint);
}

// ---------- colliders (spatial hash) ----------
const CG = 24;
const colGrid = new Map();
function colKeys(b) { const ks = []; for (let gx = Math.floor(b.x0 / CG); gx <= Math.floor(b.x1 / CG); gx++) for (let gz = Math.floor(b.z0 / CG); gz <= Math.floor(b.z1 / CG); gz++) ks.push(gx + ',' + gz); return ks; }
function addCollider(c) { c.keys = colKeys(c.poly ? bboxOf(c.poly) : { x0: c.x - c.r, x1: c.x + c.r, z0: c.z - c.r, z1: c.z + c.r }); for (const k of c.keys) { if (!colGrid.has(k)) colGrid.set(k, new Set()); colGrid.get(k).add(c); } return c; }
function removeCollider(c) { for (const k of c.keys) colGrid.get(k)?.delete(c); }
function collidersNear(x, z) { return colGrid.get(Math.floor(x / CG) + ',' + Math.floor(z / CG)) || []; }

// ---------- landmarks ----------
const LANDMARK_MAKERS = {
  'atlantic-hotel': M.createAtlanticHotel,
  'rathaus': M.createRathaus || M.createHamburgRathaus,
};
function mrrSize(m) {
  // size of the footprint along the landmark's rotation axes
  const a = ((m.rotation || 0) * Math.PI) / 180, ux = Math.cos(a), uz = Math.sin(a);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [x, z] of m.footprint) { const dx = x - m.x, dz = z - m.z, u = dx * ux + dz * uz, v = -dx * uz + dz * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  return { w: u1 - u0, d: v1 - v0, cu: (u0 + u1) / 2, cv: (v0 + v1) / 2, ux, uz };
}
const landmarkPolys = [];
for (const m of level.landmarks || []) {
  const make = LANDMARK_MAKERS[m.type];
  let obj;
  if (m.footprint) landmarkPolys.push(m.footprint);
  if (make && m.footprint) {
    const s = mrrSize(m);
    const opts = { width: Math.max(10, s.w), depth: Math.max(10, s.d) };
    if (m.type === 'rathaus') opts.depth = Math.max(40, s.d - 5); // footprint includes the tower bump
    obj = make({ ...opts, ...(m.props?.model || {}) });
    obj.position.set(m.x + s.cu * s.ux - s.cv * s.uz, 0.05, m.z + s.cu * s.uz + s.cv * s.ux);
    obj.rotation.y = -((m.rotation || 0) * Math.PI) / 180; // level rotation is clockwise on the map from +x
  } else if (m.footprint && m.footprint.length >= 3) {
    // placeholder until a model exists: the real footprint, extruded, with a flat roof
    const shape = new THREE.Shape(m.footprint.map(([x, z]) => new THREE.Vector2(x - m.x, -(z - m.z))));
    const h = m.props?.height ?? 14;
    const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    obj = new THREE.Group();
    const body = new THREE.Mesh(g, mat(0xe9e2f4)); body.castShadow = body.receiveShadow = true; obj.add(body);
    const roof = new THREE.Mesh(new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2).translate(0, h + 0.05, 0), mat(0x8e86c9)); obj.add(roof);
    obj.position.set(m.x, 0.05, m.z);
  } else continue;
  obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  obj.userData.landmark = m;
  scene.add(obj);
  // colliders: the model's own solid parts if it lists them, else the real footprint
  obj.updateMatrixWorld(true);
  const toWorld = (x, z) => { const v = new THREE.Vector3(x, 0, z).applyMatrix4(obj.matrixWorld); return [v.x, v.z]; };
  if (obj.userData.boxes) for (const [x0, z0, x1, z1] of obj.userData.boxes) addCollider({ poly: [toWorld(x0, z0), toWorld(x1, z0), toWorld(x1, z1), toWorld(x0, z1)] });
  else if (m.footprint) addCollider({ poly: m.footprint });
  for (const [x, z, r] of obj.userData.posts || []) { const [wx, wz] = toWorld(x, z); addCollider({ x: wx, z: wz, r }); }
}
const inLandmark = (x, z) => landmarkPolys.some((p) => inRing(p, x, z));

// ---------- per-zone content (generated once, deterministically) ----------
const ZONE_STYLE = {
  residential: { w: [9, 14], d: [10, 13], floors: [3, 5] },
  commercial: { w: [14, 24], d: [14, 20], floors: [4, 7] },
  mixed: { w: [10, 18], d: [11, 16], floors: [4, 6] },
  civic: { w: [18, 30], d: [14, 22], floors: [2, 4] },
  industrial: { w: [18, 30], d: [14, 24], floors: [1, 2] },
};
const WALLS = { commercial: [0xf4f1ea, 0xe7e1d3, 0xd6d1ee, 0xc6e3df, 0xf0dfc0], civic: [0xf4f1ea, 0xe8d9c4, 0xd9cfc0], industrial: [0xc9ccd3, 0xb9bfc9, 0xd8d2c4] };
function rectCorners(h) {
  const c = Math.cos(h.rot), s = Math.sin(h.rot), ax = [c, -s], az = [s, c]; // local x and z axes in world (x,z)
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [h.x + ax[0] * i * h.w / 2 + az[0] * j * h.d / 2, h.z + ax[1] * i * h.w / 2 + az[1] * j * h.d / 2]);
}
function rectsOverlap(a, b) {
  for (const r of [a, b]) for (let i = 0; i < 4; i++) {
    const p = r[i], q = r[(i + 1) % 4], nx = -(q[1] - p[1]), nz = q[0] - p[0];
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const v of a) { const d = v[0] * nx + v[1] * nz; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
    for (const v of b) { const d = v[0] * nx + v[1] * nz; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
    if (a1 <= b0 || b1 <= a0) return false;
  }
  return true;
}
const zoneCache = new Map();
function zoneContent(a) {
  if (zoneCache.has(a.id)) return zoneCache.get(a.id);
  seed = hashStr(a.id);
  const out = { houses: [], trees: [] };
  const st = ZONE_STYLE[a.zone];
  if (st) {
    const fl = a.floors || DEF.zoneTypes?.[a.zone]?.floors || st.floors;
    const keep = Math.min(1, 0.35 + (a.density ?? 0.5) * 1.6);
    const ring = a.outer, ccw = signedArea(ring) > 0;
    // walk the block outline as one continuous path so curved, finely cut outlines still get houses
    const cum = [0];
    for (let i = 1; i <= ring.length; i++) { const p = ring[i - 1], q = ring[i % ring.length]; cum.push(cum[i - 1] + Math.hypot(q[0] - p[0], q[1] - p[1])); }
    const per = cum[cum.length - 1];
    const at = (t) => { t = ((t % per) + per) % per; let i = 1; while (cum[i] < t) i++; const p = ring[i - 1], q = ring[i % ring.length], k = (t - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]; };
    let t = rr(0, 4);
    while (t < per - 7) {
      {
        const w = rr(st.w[0], st.w[1]), d = rr(st.d[0], st.d[1]);
        const p = at(t), q = at(t + w), L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (L < w * 0.85) { t += 3; continue; } // a sharp corner: skip ahead
        const ux = (q[0] - p[0]) / L, uz = (q[1] - p[1]) / L;
        const nx = ccw ? uz : -uz, nz = ccw ? -ux : ux; // outward normal (towards the street)
        const h = { x: (p[0] + q[0]) / 2 - nx * (0.8 + d / 2), z: (p[1] + q[1]) / 2 - nz * (0.8 + d / 2), w: L, d, rot: Math.atan2(nx, nz) };
        t += L + (rnd() < 0.25 ? rr(1, 3) : 0.4);
        if (rnd() > keep) continue;
        const cs = rectCorners(h);
        if (!cs.every(([x, z]) => inArea(a, x, z)) || !inArea(a, h.x, h.z)) continue;
        if (cs.some(([x, z]) => roadClear(x, z) < SIDEWALK + 0.4) || roadClear(h.x, h.z) < SIDEWALK + 0.4) continue;
        if (cs.some(([x, z]) => inLandmark(x, z)) || inLandmark(h.x, h.z)) continue;
        if (out.houses.some((o) => Math.hypot(o.x - h.x, o.z - h.z) < (o.w + o.d + w + d) / 2 && rectsOverlap(o.corners, cs))) continue;
        h.corners = cs;
        h.floors = Math.round(rr(fl[0], fl[1] + 0.99) - 0.49);
        h.floors = Math.max(1, Math.min(fl[1], h.floors));
        h.seed = Math.floor(rnd() * 1e6);
        h.color = WALLS[a.zone] ? pick(WALLS[a.zone]) : undefined;
        out.houses.push(h);
      }
    }
  }
  // trees in courtyards / open land
  const b = bboxOf(a.outer), area = (b.x1 - b.x0) * (b.z1 - b.z0);
  const nTrees = Math.min(60, Math.floor(area / (a.zone === 'open' ? 260 : 700)));
  for (let k = 0; k < nTrees * 3 && out.trees.length < nTrees; k++) {
    const x = rr(b.x0, b.x1), z = rr(b.z0, b.z1);
    if (!inArea(a, x, z) || roadClear(x, z) < SIDEWALK + 1 || inLandmark(x, z)) continue;
    if (out.houses.some((h) => Math.hypot(h.x - x, h.z - z) < Math.max(h.w, h.d) * 0.75 && inRing(h.corners, x, z))) continue;
    if (out.houses.some((h) => Math.hypot(h.x - x, h.z - z) < (h.w + h.d) / 2 + 2 && rectsOverlap(h.corners, rectCorners({ x, z, w: 4, d: 4, rot: 0 })))) continue;
    out.trees.push({ x, z, s: rr(0.8, 1.3), seed: Math.floor(rnd() * 1e6) });
  }
  zoneCache.set(a.id, out);
  return out;
}
function parkContent(a) {
  if (zoneCache.has(a.id)) return zoneCache.get(a.id);
  seed = hashStr(a.id);
  const b = bboxOf(a.outer), area = (b.x1 - b.x0) * (b.z1 - b.z0), trees = [];
  const n = Math.min(400, Math.floor(area / 170));
  for (let k = 0; k < n * 2 && trees.length < n; k++) {
    const x = rr(b.x0, b.x1), z = rr(b.z0, b.z1);
    if (!inArea(a, x, z) || roadClear(x, z) < SIDEWALK + 1.5 || inLandmark(x, z)) continue;
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 6)) continue;
    trees.push({ x, z, s: rr(0.9, 1.6), seed: Math.floor(rnd() * 1e6) });
  }
  const out = { houses: [], trees };
  zoneCache.set(a.id, out);
  return out;
}

// ---------- chunks ----------
const chunkKey = (x, z) => Math.floor(x / CHUNK) + ',' + Math.floor(z / CHUNK);
const chunkAreas = new Map();   // key -> areas touching it
for (const a of level.areas || []) {
  if (a.kind !== 'zone' && a.kind !== 'park') continue;
  const b = bboxOf(a.outer);
  for (let i = Math.floor(b.x0 / CHUNK); i <= Math.floor(b.x1 / CHUNK); i++) for (let j = Math.floor(b.z0 / CHUNK); j <= Math.floor(b.z1 / CHUNK); j++) {
    const k = i + ',' + j; if (!chunkAreas.has(k)) chunkAreas.set(k, []); chunkAreas.get(k).push(a);
  }
}
// street lamps along roads, both sides, away from junctions
const lampsByChunk = new Map();
for (const e of ROADS.edges) {
  if (e.tunnel || e.bridge) continue;
  const p = e.points; let acc = 0; const total = p.reduce((s, q, i) => (i ? s + Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1]) : 0), 0);
  const step = 38;
  for (let i = 1; i < p.length; i++) {
    const [ax, az] = p[i - 1], [bx, bz] = p[i], L = Math.hypot(bx - ax, bz - az); if (!L) continue;
    const ux = (bx - ax) / L, uz = (bz - az) / L;
    for (let s = Math.ceil((acc + 1) / step) * step - acc; s < L; s += step) {
      const g = acc + s; if (g < 14 || g > total - 14) continue;
      const side = ((g / step) | 0) % 2 ? 1 : -1, off = hw(e) + 0.7; // alternate sides
      const x = ax + ux * s - uz * side * off, z = az + uz * s + ux * side * off;
      const tx = uz * side, tz = -ux * side; // from the lamp towards the road
      const k = chunkKey(x, z); if (!lampsByChunk.has(k)) lampsByChunk.set(k, []);
      lampsByChunk.get(k).push({ x, z, rot: Math.atan2(tz, -tx) });
    }
    acc += L;
  }
}
// traffic lights: one signal head per approach
const CYCLE = DEF.trafficLight?.cycle ?? 30, YELLOW = DEF.trafficLight?.yellow ?? 3, ALLRED = 1.5;
const junctions = new Map(); // node id -> {offset, approaches:[{edge, axis, d}]}
const lightsByChunk = new Map();
for (const tl of level.trafficLights || []) {
  if (tl.kind === 'junction') {
    const n = NODES.get(tl.node); if (!n) continue;
    const es = nodeEdges.get(n.id) || []; if (es.length < 2) continue;
    const J = { id: n.id, n, offset: tl.offset ?? hashStr(tl.id) % CYCLE, cycle: tl.cycle ?? CYCLE, approaches: [] };
    let ref = null;
    for (const e of es) {
      const pts = e.from === n.id ? e.points : [...e.points].reverse();
      // only approaches that cars can come in on
      if (e.oneway && e.from === n.id) continue;
      const q = pts[1]; let ax = q[0] - n.x, az = q[1] - n.z; const L = Math.hypot(ax, az) || 1; ax /= L; az /= L;
      if (!ref) ref = [ax, az];
      const axis = Math.abs(ax * ref[0] + az * ref[1]) > 0.7 ? 0 : 1;
      J.approaches.push({ edge: e.id, axis, a: [ax, az] });
    }
    junctions.set(n.id, J);
    for (const ap of J.approaches) {
      const e = EDGES.get(ap.edge), d = [-ap.a[0], -ap.a[1]], r = [-d[1], d[0]];
      const back = nodeRadius.get(n.id) + 2.5, side = e.oneway ? hw(e) + 0.9 : hw(e) + 0.9;
      const x = n.x + ap.a[0] * back + r[0] * side, z = n.z + ap.a[1] * back + r[1] * side;
      const k = chunkKey(x, z); if (!lightsByChunk.has(k)) lightsByChunk.set(k, []);
      lightsByChunk.get(k).push({ J, ap, x, z, rot: Math.atan2(-d[0], -d[1]), arm: Math.min(6, Math.max(3, hw(e) * (e.oneway ? 1.2 : 0.7))) });
    }
  } else if (tl.kind === 'crossing') {
    const e = EDGES.get(tl.edge); if (!e) continue;
    let best = null; for (let i = 1; i < e.points.length; i++) { const r = segDist(tl.x, tl.z, ...e.points[i - 1], ...e.points[i]); if (!best || r[0] < best.d) best = { d: r[0], i }; }
    const a = e.points[best.i - 1], b = e.points[best.i]; let ux = b[0] - a[0], uz = b[1] - a[1]; const L = Math.hypot(ux, uz) || 1; ux /= L; uz /= L;
    const J = { id: tl.id, crossing: true, offset: hashStr(tl.id) % 30, cycle: tl.cycle ?? 30, approaches: [{ edge: e.id, axis: 0 }], x: tl.x, z: tl.z };
    junctions.set(tl.id, J);
    for (const s of [1, -1]) {
      if (e.oneway && s < 0) continue;
      const d = [ux * s, uz * s], r = [-d[1], d[0]];
      const x = tl.x - d[0] * 3 + r[0] * (hw(e) + 0.9), z = tl.z - d[1] * 3 + r[1] * (hw(e) + 0.9);
      const k = chunkKey(x, z); if (!lightsByChunk.has(k)) lightsByChunk.set(k, []);
      lightsByChunk.get(k).push({ J, ap: J.approaches[0], x, z, rot: Math.atan2(-d[0], -d[1]), arm: Math.min(5, hw(e) * 0.8 + 1) });
    }
  }
}
function signalState(J, axis, t) {
  const p = (t + J.offset) % J.cycle;
  if (J.crossing) { const g = J.cycle - 10; return p < g ? 'green' : p < g + YELLOW ? 'yellow' : 'red'; }
  const h = J.cycle / 2, q = p % h, mine = (p < h ? 0 : 1) === axis;
  if (!mine) return 'red';
  return q < h - YELLOW - ALLRED ? 'green' : q < h - ALLRED ? 'yellow' : 'red';
}

function mergeInto(root, target) {
  root.updateMatrixWorld(true);
  const buckets = new Map(), loose = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (Array.isArray(o.material)) { loose.push(o); return; }
    let g = o.geometry.clone(); if (g.index) g = g.toNonIndexed();
    g.applyMatrix4(o.matrixWorld);
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal'].includes(name)) g.deleteAttribute(name);
    if (!g.attributes.normal) g.computeVertexNormals();
    g.morphAttributes = {};
    const key = o.material.uuid + (o.castShadow ? 'c' : '');
    if (!buckets.has(key)) buckets.set(key, { m: o.material, cast: o.castShadow, list: [] });
    buckets.get(key).list.push(g);
  });
  for (const b of buckets.values()) {
    const merged = mergeGeometries(b.list, false); b.list.forEach((g) => g.dispose());
    if (!merged) continue;
    const m = new THREE.Mesh(merged, b.m); m.castShadow = b.cast; m.receiveShadow = true; m.matrixAutoUpdate = false;
    target.add(m);
  }
  for (const o of loose) target.attach(o);
}
const chunks = new Map();
const animLights = new Set();
function buildChunk(key) {
  const [ci, cj] = key.split(',').map(Number);
  const x0 = ci * CHUNK, z0 = cj * CHUNK, inside = (x, z) => x >= x0 && x < x0 + CHUNK && z >= z0 && z < z0 + CHUNK;
  const tmp = new THREE.Group(), live = new THREE.Group(), cols = [], lights = [];
  for (const a of chunkAreas.get(key) || []) {
    const c = a.kind === 'park' ? parkContent(a) : zoneContent(a);
    for (const h of c.houses) {
      if (!inside(h.x, h.z)) continue;
      const fl = Math.min(4, h.floors);
      const o = M.createHouse({ width: h.w, depth: h.d, floors: fl, color: h.color, seed: h.seed });
      o.position.set(h.x, 0.05, h.z); o.rotation.y = h.rot;
      if (h.floors > 4) o.scale.y = h.floors / 4;
      o.traverse((m) => { if (m.isMesh) m.castShadow = true; });
      tmp.add(o);
      cols.push(addCollider({ poly: h.corners }));
    }
    for (const t of c.trees) {
      if (!inside(t.x, t.z)) continue;
      const o = M.createTree({ seed: t.seed, size: t.s }); o.position.set(t.x, 0.05, t.z); o.rotation.y = t.seed % 6;
      o.traverse((m) => { if (m.isMesh) m.castShadow = true; });
      tmp.add(o); cols.push(addCollider({ x: t.x, z: t.z, r: 0.6 * t.s }));
    }
  }
  for (const l of lampsByChunk.get(key) || []) {
    const o = M.createStreetLamp(); o.position.set(l.x, 0.05, l.z); o.rotation.y = l.rot;
    o.traverse((m) => { if (m.isMesh) m.castShadow = true; });
    tmp.add(o); cols.push(addCollider({ x: l.x, z: l.z, r: 0.3 }));
  }
  for (const s of lightsByChunk.get(key) || []) {
    const o = M.createTrafficLight({ armLength: s.arm }); o.position.set(s.x, 0.05, s.z); o.rotation.y = s.rot;
    o.traverse((m) => { if (m.isMesh) m.castShadow = true; });
    live.add(o); cols.push(addCollider({ x: s.x, z: s.z, r: 0.35 }));
    lights.push({ o, s, cur: null });
  }
  mergeInto(tmp, live);
  scene.add(live);
  const ch = { key, group: live, cols, lights };
  for (const l of lights) animLights.add(l);
  chunks.set(key, ch);
}
function dropChunk(ch) {
  scene.remove(ch.group);
  ch.group.traverse((o) => { if (o.isMesh && o.matrixAutoUpdate === false) o.geometry.dispose(); });
  for (const c of ch.cols) removeCollider(c);
  for (const l of ch.lights) animLights.delete(l);
  chunks.delete(ch.key);
}
function updateChunks(cx, cz, budget = 1) {
  const want = [];
  for (let i = Math.floor((cx - LOAD_R) / CHUNK); i <= Math.floor((cx + LOAD_R) / CHUNK); i++)
    for (let j = Math.floor((cz - LOAD_R) / CHUNK); j <= Math.floor((cz + LOAD_R) / CHUNK); j++) {
      const mx = (i + 0.5) * CHUNK, mz = (j + 0.5) * CHUNK, d = Math.hypot(mx - cx, mz - cz);
      if (d < LOAD_R + CHUNK * 0.5 && !chunks.has(i + ',' + j)) want.push([d, i + ',' + j]);
    }
  want.sort((a, b) => a[0] - b[0]);
  for (const [, k] of want.slice(0, budget)) buildChunk(k);
  for (const ch of chunks.values()) {
    const [i, j] = ch.key.split(',').map(Number);
    if (Math.hypot((i + 0.5) * CHUNK - cx, (j + 0.5) * CHUNK - cz) > DROP_R) dropChunk(ch);
  }
  return want.length;
}
function updateLights(t) {
  for (const l of animLights) {
    const st = signalState(l.s.J, l.s.ap.axis, t);
    if (st !== l.cur) { l.cur = st; l.o.userData.setState(st); }
  }
}

// ---------- AI cars on the road graph ----------
// Directed lanes: for each edge one lane per allowed direction, offset to the right.
const lanes = [];
const lanesFrom = new Map();
for (const e of ROADS.edges) {
  if (e.tunnel) continue;
  for (const dir of e.oneway ? [1] : [1, -1]) {
    const pts = dir > 0 ? e.points : [...e.points].reverse();
    const from = dir > 0 ? e.from : e.to, to = dir > 0 ? e.to : e.from;
    const off = e.oneway ? 0 : Math.max(1.6, hw(e) * 0.45);
    const p = pts.map((q, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let dx = b[0] - a[0], dz = b[1] - a[1]; const L = Math.hypot(dx, dz) || 1;
      return [q[0] - (dz / L) * off, q[1] + (dx / L) * off];
    });
    const lane = { e, from, to, pts: p };
    measure(lane);
    // trim the junction area at both ends
    const tA = nodeEdges.get(from).length > 1 ? nodeRadius.get(from) + 1 : 0, tB = nodeEdges.get(to).length > 1 ? nodeRadius.get(to) + 1 : 0;
    if (lane.total - tA - tB < 4) continue;
    lane.s0 = tA; lane.s1 = lane.total - tB;
    lanes.push(lane);
    if (!lanesFrom.has(from)) lanesFrom.set(from, []);
    lanesFrom.get(from).push(lane);
  }
}
function measure(leg) {
  leg.lens = [0];
  for (let k = 1; k < leg.pts.length; k++) leg.lens.push(leg.lens[k - 1] + Math.hypot(leg.pts[k][0] - leg.pts[k - 1][0], leg.pts[k][1] - leg.pts[k - 1][1]));
  leg.total = leg.lens[leg.lens.length - 1];
  return leg;
}
function sample(leg, s, out) {
  let k = 1;
  while (k < leg.lens.length - 1 && leg.lens[k] < s) k++;
  const a = leg.pts[k - 1], b = leg.pts[k], seg = leg.lens[k] - leg.lens[k - 1] || 1;
  const t = Math.min(1, Math.max(0, (s - leg.lens[k - 1]) / seg));
  out.x = a[0] + (b[0] - a[0]) * t; out.z = a[1] + (b[1] - a[1]) * t;
  out.h = Math.atan2(b[0] - a[0], b[1] - a[1]);
}
function turnLeg(lane, next) {
  const p0 = { }, p2 = { }; sample(lane, lane.s1, p0); sample(next, next.s0, p2);
  const n = NODES.get(lane.to);
  const c = [(p0.x + p2.x) / 2 * 0.4 + n.x * 0.6, (p0.z + p2.z) / 2 * 0.4 + n.z * 0.6];
  const pts = [];
  for (let k = 0; k <= 10; k++) { const t = k / 10, a = (1 - t) ** 2, b = 2 * (1 - t) * t, d = t * t; pts.push([a * p0.x + b * c[0] + d * p2.x, a * p0.z + b * c[1] + d * p2.z]); }
  return measure({ pts, turn: true, next });
}
function chooseNext(lane) {
  const opts = (lanesFrom.get(lane.to) || []).filter((l) => l.e !== lane.e);
  if (!opts.length) return (lanesFrom.get(lane.to) || [])[0] || null; // dead end: turn around
  return pick(opts);
}
const cars = [];
function placeCar(c, lane, s) { c.lane = lane; c.leg = null; c.s = s; c.next = chooseNext(lane); sample(lane, s, c); }
function spawnCarNear(x, z, minD, maxD) {
  for (let tries = 0; tries < 40; tries++) {
    const lane = pick(lanes), s = rr(lane.s0, lane.s1), p = {}; sample(lane, s, p);
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < minD || d > maxD) continue;
    if (cars.some((c) => Math.hypot(c.x - p.x, c.z - p.z) < 10)) continue;
    return p.lane = lane, { lane, s };
  }
  return null;
}
function signalAhead(c) {
  // state of the light the car meets at the end of its lane (null = none)
  const J = junctions.get(c.lane.to);
  if (!J) return null;
  const ap = J.approaches.find((a) => a.edge === c.lane.e.id);
  return ap ? signalState(J, ap.axis, simTime) : null;
}

// ---------- player ----------
const taxi = M.createTaxi();
scene.add(taxi);
const fx = new DamageFX(scene);
const taxiDmg = makeDamageable(taxi, { fx, seed: 7 });
taxi.userData.vel = new THREE.Vector3();
const damaged = new Set([taxiDmg]);
const hits = [];
document.getElementById('repair').addEventListener('click', () => taxiDmg.repair());
const sp = level.spawns?.player || { x: 0, z: 0, heading: 0 };
const spR = ((sp.heading || 0) * Math.PI) / 180;
const P = { x: sp.x, z: sp.z, h: Math.atan2(Math.cos(spR), Math.sin(spR)), vf: 0, vl: 0, steer: 0 };
const keys = {};
const KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'hand' };
let touched = false;
addEventListener('keydown', (e) => { if (e.code === 'KeyR') taxiDmg.repair(); if (e.code === 'KeyF') taxi.userData.setVacant?.(!taxi.userData.vacant); const k = KEYMAP[e.code]; if (k) { keys[k] = true; e.preventDefault(); hideHelp(); } });
addEventListener('keyup', (e) => { const k = KEYMAP[e.code]; if (k) keys[k] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
const stick = { x: 0, y: 0 };
{
  const pad = document.getElementById('stick'), knob = pad.querySelector('i');
  let id = null;
  const move = (e) => {
    const r = pad.getBoundingClientRect(), R = r.width / 2;
    let dx = e.clientX - (r.left + R), dy = e.clientY - (r.top + R);
    const max = R * 0.62, d = Math.hypot(dx, dy);
    if (d > max) { dx *= max / d; dy *= max / d; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const dz = (v) => (Math.abs(v) < 0.12 ? 0 : (v - Math.sign(v) * 0.12) / 0.88);
    stick.x = dz(dx / max); stick.y = dz(-dy / max);
  };
  const release = (e) => { if (e.pointerId !== id) return; id = null; stick.x = 0; stick.y = 0; knob.classList.add('back'); knob.style.transform = ''; pad.classList.remove('on'); };
  pad.addEventListener('pointerdown', (e) => { id = e.pointerId; pad.setPointerCapture(id); knob.classList.remove('back'); pad.classList.add('on'); hideHelp(); move(e); e.preventDefault(); });
  pad.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
  pad.addEventListener('pointerup', release); pad.addEventListener('pointercancel', release); pad.addEventListener('lostpointercapture', release);
}
function hideHelp() { if (touched) return; touched = true; setTimeout(() => (document.getElementById('help').style.opacity = 0), 4000); }

const MAXV = 32, CAR_R = 1.0;
const waterAreas = (level.areas || []).filter((a) => a.kind === 'water').map((a) => ({ a, b: bboxOf(a.outer) }));
const inWater = (x, z) => waterAreas.some(({ a, b }) => x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && inArea(a, x, z));
function updatePlayer(dt) {
  const hand = keys.hand;
  const thr = Math.max(-1, Math.min(1, (keys.up ? 1 : 0) - (keys.down ? 1 : 0) + stick.y));
  const hd = taxiDmg.handling();
  const steerIn = Math.max(-1, Math.min(1, (keys.left ? 1 : 0) - (keys.right ? 1 : 0) - stick.x + hd.steerPull));
  const VMAX = MAXV * hd.topSpeed;
  const up = thr > 0, down = thr < 0, amt = Math.abs(thr);
  P.steer += (steerIn - P.steer) * Math.min(1, dt * 8);
  if (up) { const top = VMAX * amt; P.vf += (P.vf < 0 ? 22 * amt : P.vf > top ? -(2 + P.vf * 0.25) : 13 * hd.accel * amt * (1 - P.vf / (VMAX + 4))) * dt; }
  else if (down) P.vf -= (P.vf > 0.5 ? 24 : 7) * amt * dt;
  else P.vf -= Math.sign(P.vf) * Math.min(Math.abs(P.vf), (2 + Math.abs(P.vf) * 0.25) * dt);
  if (hand) P.vf -= Math.sign(P.vf) * Math.min(Math.abs(P.vf), 9 * dt);
  P.vf = Math.max(-9, Math.min(MAXV, P.vf));
  const angle = (0.62 / (1 + Math.abs(P.vf) / 14)) * (hand ? 1.5 : 1);
  const yaw = (P.vf * Math.tan(angle * P.steer)) / 2.7;
  const fx0 = Math.sin(P.h), fz0 = Math.cos(P.h);
  let vx = fx0 * P.vf + -fz0 * P.vl, vz = fz0 * P.vf + fx0 * P.vl;
  P.h += yaw * dt;
  const nfx = Math.sin(P.h), nfz = Math.cos(P.h);
  P.vf = vx * nfx + vz * nfz; P.vl = vx * -nfz + vz * nfx;
  P.vl *= Math.exp(-dt * (hand ? 1.2 : 7 * hd.grip));
  vx = nfx * P.vf - nfz * P.vl; vz = nfz * P.vf + nfx * P.vl;
  const ox = P.x, oz = P.z;
  P.x += vx * dt; P.z += vz * dt;
  // the Alster is not a road: stop at the quay unless on a bridge / road
  if (inWater(P.x + nfx * 2, P.z + nfz * 2) && roadClear(P.x, P.z) > 0.5) {
    const speed = Math.abs(P.vf);
    P.x = ox; P.z = oz;
    if (speed > 3) hits.push({ x: P.x + nfx * 2.3, z: P.z + nfz * 2.3, nx: -nfx, nz: -nfz, speed, other: null });
    P.vf *= -0.2; P.vl = 0;
  }
  collidePlayer();
  taxi.position.set(P.x, 0.07, P.z);
  taxi.rotation.y = P.h;
  taxi.userData.vel.set(vx, 0, vz);
  applyHits();
  taxi.userData.setBrake?.((down && P.vf > 0.5) || hand);
}
function pushPlayer(nx, nz, depth, cx, cz, other = null) {
  P.x += nx * depth; P.z += nz * depth;
  const fx0 = Math.sin(P.h), fz0 = Math.cos(P.h);
  let vx = fx0 * P.vf - fz0 * P.vl, vz = fz0 * P.vf + fx0 * P.vl;
  const vn = vx * nx + vz * nz;
  let close = -vn;
  if (other) close += Math.sin(other.h) * other.v * nx + Math.cos(other.h) * other.v * nz;
  if (close > 2 && !hits.some((h) => h.other === other)) hits.push({ x: cx - nx * CAR_R, z: cz - nz * CAR_R, nx, nz, speed: close, other });
  if (vn < 0) { vx -= nx * vn * 1.35; vz -= nz * vn * 1.35; vx *= 0.8; vz *= 0.8; }
  P.vf = vx * fx0 + vz * fz0; P.vl = vx * -fz0 + vz * fx0;
}
const _pt = new THREE.Vector3(), _n = new THREE.Vector3();
function applyHits() {
  for (const h of hits) {
    _pt.set(h.x, 0.6, h.z);
    taxiDmg.impactWorld(_pt, _n.set(h.nx, 0, h.nz), h.speed);
    if (h.other) {
      const c = h.other;
      if (!c.dmg) { c.dmg = makeDamageable(c.mesh, { fx, seed: cars.indexOf(c) + 11 }); c.mesh.userData.vel = new THREE.Vector3(); damaged.add(c.dmg); }
      c.dmg.impactWorld(_pt, _n.set(-h.nx, 0, -h.nz), h.speed);
      c.v *= 0.3; c.dazed = Math.min(3, 0.6 + h.speed * 0.12);
    }
  }
  hits.length = 0;
}
function circles(x, z, h, len) { const f = [Math.sin(h), Math.cos(h)], o = len / 2 - 1; return [[x - f[0] * o, z - f[1] * o], [x, z], [x + f[0] * o, z + f[1] * o]]; }
function polyPush(poly, cx, cz, r) {
  // returns [nx, nz, depth] to push a circle out of a polygon, or null
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const [d, qx, qz] = segDist(cx, cz, a[0], a[1], b[0], b[1]);
    if (!best || d < best.d) best = { d, qx, qz };
  }
  const inside = inRing(poly, cx, cz);
  if (!inside && best.d >= r) return null;
  let nx = cx - best.qx, nz = cz - best.qz; const L = Math.hypot(nx, nz) || 1; nx /= L; nz /= L;
  if (inside) return [-nx, -nz, best.d + r];
  return [nx, nz, r - best.d];
}
function collidePlayer() {
  for (let it = 0; it < 2; it++) {
    for (const [cx, cz] of circles(P.x, P.z, P.h, 4.6)) {
      for (const c of collidersNear(cx, cz)) {
        if (c.poly) { const r = polyPush(c.poly, cx, cz, CAR_R); if (r) pushPlayer(r[0], r[1], r[2], cx, cz); }
        else { const dx = cx - c.x, dz = cz - c.z, d = Math.hypot(dx, dz), rr2 = CAR_R + c.r; if (d < rr2 && d > 1e-4) pushPlayer(dx / d, dz / d, rr2 - d, cx, cz); }
      }
      for (const c of cars) {
        if (Math.abs(c.x - P.x) > 8 || Math.abs(c.z - P.z) > 8) continue;
        for (const [ox, oz] of circles(c.x, c.z, c.h, c.len)) {
          const dx = cx - ox, dz = cz - oz, d = Math.hypot(dx, dz), r = CAR_R * 2;
          if (d < r && d > 1e-4) pushPlayer(dx / d, dz / d, (r - d) * 0.5, cx, cz, c);
        }
      }
    }
  }
  P.x = Math.max(B.minX, Math.min(B.maxX, P.x)); P.z = Math.max(B.minZ, Math.min(B.maxZ, P.z));
}

// ---------- AI update ----------
const N_CARS = +(params.get('cars') ?? 70), CAR_MIN = 70, CAR_MAX = 380;
function updateCars(dt) {
  while (cars.length < N_CARS) {
    const spot = spawnCarNear(P.x, P.z, cars.length < N_CARS / 2 && simTime < 1 ? 20 : CAR_MIN, CAR_MAX);
    if (!spot) break;
    const mesh = M.createCar({ color: pick(M.CAR_COLORS) }); scene.add(mesh);
    const c = { mesh, v: rr(4, 9), cruise: rr(9, 13), len: mesh.userData.length || 4.5, x: 0, z: 0, h: 0, stuck: 0, ghost: 0 };
    placeCar(c, spot.lane, spot.s); cars.push(c);
  }
  for (let ci = cars.length - 1; ci >= 0; ci--) {
    const c = cars[ci];
    if (Math.hypot(c.x - P.x, c.z - P.z) > CAR_MAX + 120) { // recycle far cars near the player
      const spot = spawnCarNear(P.x, P.z, CAR_MIN + 40, CAR_MAX);
      if (spot) { placeCar(c, spot.lane, spot.s); c.v = 6; c.dazed = 0; if (c.dmg) { c.dmg.repair(); } }
      continue;
    }
    const fx0 = Math.sin(c.h), fz0 = Math.cos(c.h);
    const cruise = c.dmg ? c.cruise * c.dmg.handling().topSpeed : c.cruise;
    let target = c.leg ? 6.5 : Math.min(cruise, c.lane.e.class === 'living_street' ? 5 : cruise);
    if (c.dazed > 0) { c.dazed -= dt; target = 0; }
    if (!c.leg) {
      const rem = c.lane.s1 - c.s;
      target = Math.min(target, Math.sqrt(36 + 2 * 3 * Math.max(0, rem))); // slow down for the turn
      const st = signalAhead(c);
      if (st === 'red' || (st === 'yellow' && rem > 4 + c.v * 0.4)) target = Math.min(target, Math.sqrt(2 * 5 * Math.max(0, rem - 0.6)));
    }
    const look = c.leg ? 7 : 8 + c.v * 1.4;
    let carBlocked = false;
    const check = (ox, oz, olen, latW, isCar) => {
      const rx = ox - c.x, rz = oz - c.z, ahead = rx * fx0 + rz * fz0;
      if (ahead <= 0 || ahead > look + olen) return;
      if (Math.abs(rx * -fz0 + rz * fx0) > latW) return;
      const v = Math.sqrt(2 * 6 * Math.max(0, ahead - c.len / 2 - olen / 2 - 1.5));
      if (v < target) { target = v; carBlocked = isCar; }
    };
    if (c.ghost <= 0) for (const o of cars) if (o !== c && Math.abs(o.x - c.x) < 30 && Math.abs(o.z - c.z) < 30) check(o.x, o.z, o.len, 1.8, true);
    check(P.x, P.z, 4.6, 2.0, false);
    if (target < 0.3 && carBlocked) { c.stuck += dt; if (c.stuck > 5) { c.ghost = 2; c.stuck = 0; } } else c.stuck = 0;
    c.ghost -= dt;
    c.v = target > c.v ? Math.min(target, c.v + 3.5 * dt) : Math.max(target, c.v - 14 * dt);
    c.v = Math.max(0, c.v);
    c.brake = target < c.v - 0.3 || c.v < 0.2;
    c.s += c.v * dt;
    for (let guard = 0; guard < 4; guard++) {
      if (c.leg) {
        if (c.s < c.leg.total) break;
        c.s = c.s - c.leg.total + c.leg.next.s0; c.lane = c.leg.next; c.leg = null; c.next = chooseNext(c.lane);
      } else {
        if (c.s < c.lane.s1) break;
        if (!c.next) { c.s = c.lane.s0; break; }
        c.s -= c.lane.s1; c.leg = turnLeg(c.lane, c.next);
      }
    }
    sample(c.leg || c.lane, c.s, c);
    c.mesh.position.set(c.x, 0.07, c.z);
    c.mesh.rotation.y = c.h;
    if (c.brake !== c.lastBrake) { c.mesh.userData.setBrake?.(c.brake); c.lastBrake = c.brake; }
  }
}

// ---------- camera ----------
const camState = { x: P.x, z: P.z, H: 24 };
const H_MIN = 24, H_MAX = 135;
function updateCamera(dt) {
  if (camState.lock) { camera.position.set(camState.x, camState.H, camState.z); camera.lookAt(camState.x, 0, camState.z); placeSun(camState.x, camState.z); fitShadow(); return; }
  const f = Math.min(1, Math.abs(P.vf) / MAXV);
  const targetH = H_MIN + (H_MAX - H_MIN) * Math.pow(f, 1.15);
  camState.H += (targetH - camState.H) * (1 - Math.exp(-dt * (targetH > camState.H ? 1.1 : 0.8)));
  const fx0 = Math.sin(P.h), fz0 = Math.cos(P.h);
  const tx = P.x + (fx0 * P.vf - fz0 * P.vl) * 0.55, tz = P.z + (fz0 * P.vf + fx0 * P.vl) * 0.55;
  const k = 1 - Math.exp(-dt * 4);
  camState.x += (tx - camState.x) * k; camState.z += (tz - camState.z) * k;
  camera.position.set(camState.x, camState.H, camState.z);
  camera.lookAt(camState.x, 0, camState.z);
  fitShadow();
  placeSun(camState.x, camState.z);
}
function fitShadow() {
  const half = camState.H * Math.tan(THREE.MathUtils.degToRad(17.5));
  const R = Math.ceil((half * Math.hypot(1, camera.aspect) * 1.25 + 8) / 10) * 10;
  const sc = sun.shadow.camera;
  if (sc.right !== R) { sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.updateProjectionMatrix(); }
}
function placeSun(cx, cz) {
  const R = sun.shadow.camera.right || 60, texel = (2 * R) / 4096;
  const sx = Math.round(cx / texel) * texel, sz = Math.round(cz / texel) * texel;
  sun.target.position.set(sx, 0, sz);
  sun.position.set(sx + SUN_DIR.x * 150, SUN_DIR.y * 150, sz + SUN_DIR.z * 150);
}

// ---------- HUD: street name ----------
const streetEl = document.getElementById('street');
let streetT = 0;
function updateHud(dt) {
  streetT -= dt; if (streetT > 0) return; streetT = 0.25;
  const r = nearestRoad(P.x, P.z);
  const name = r && r.clear < 6 ? (r.e.name || 'unnamed street') : '';
  const txt = name || (inWater(P.x, P.z) ? 'Alster' : 'off road');
  if (streetEl.textContent !== txt) streetEl.textContent = txt;
}

// ---------- boot ----------
let simTime = 0;
{
  let built = 0;
  while (updateChunks(P.x, P.z, 1) > 0 && built++ < 40) {
    const k = [...chunks.keys()].pop();
    const [i, j] = k.split(',').map(Number);
    if (Math.hypot((i + 0.5) * CHUNK - P.x, (j + 0.5) * CHUNK - P.z) > 260) break;
  }
}
function frame(dt) {
  simTime += dt;
  updateLights(simTime);
  updatePlayer(dt);
  updateCars(dt);
  fx.update(dt, damaged);
  updateCamera(dt);
  updateHud(dt);
}
let last = performance.now(), first = true;
const speedEl = document.getElementById('speed');
function loop(now) {
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000)); last = now;
  frame(dt);
  updateChunks(camState.x, camState.z, 1);
  renderer.render(scene, camera);
  speedEl.firstChild.nodeValue = Math.round(Math.abs(P.vf) * 3.6) + ' ';
  if (first) { first = false; document.getElementById('loading').remove(); }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
window.__game = { level, P, cars, keys, camState, renderer, scene, camera, chunks, updateChunks, step(dt, n) { for (let k = 0; k < n; k++) frame(dt); }, taxiDmg };
