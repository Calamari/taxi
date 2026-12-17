import * as THREE from 'three';
import { mergeGeometries } from './lib/BufferGeometryUtils.js';
import * as M from './models.js';
import { makeDamageable, DamageFX } from './damage.js';

// ---------- constants ----------
const B = 60;            // block pitch (road center to road center)
const NB = 4;            // blocks per side
const NN = NB + 1;       // nodes per side
const RHW = 5;           // road half width
const SW = 4;            // sidewalk width
const LANE = 2.5;        // lane center offset
const STOP = 10;         // stop line distance from node center
const W = NB * B;        // city size
const COL = { asphalt: 0x474c5c, sidewalk: 0xe4dccb, grass: 0xa9cf8b, paint: 0xf5ecd7, paving: 0xd6ccb6, curb: 0xcdc3ae };

let seed = 1234567;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const rr = (a, b) => a + (b - a) * rnd();
const pick = (a) => a[Math.floor(rnd() * a.length)];

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(COL.grass);
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 1, 600);
camera.up.set(0, 0, -1);

scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b0a0, 1.25));
const sun = new THREE.DirectionalLight(0xfff4e0, 2.3);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.radius = 4;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 400;
scene.add(sun, sun.target);
const SUN_DIR = new THREE.Vector3(-0.55, 1, -0.38).normalize();

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

const mat = (c) => M.mat(c);
const statics = new THREE.Group();
const boxes = [];   // building AABBs {x0,z0,x1,z1}
const posts = [];   // circle colliders {x,z,r}

function flat(w, d, color, x, y, z) {
  const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, mat(color));
  m.position.set(x, y, z);
  m.receiveShadow = true;
  statics.add(m);
  return m;
}
function roundedSlab(x0, z0, x1, z1, r, h, color, y = 0) {
  const s = new THREE.Shape();
  s.moveTo(x0 + r, z0); s.lineTo(x1 - r, z0); s.quadraticCurveTo(x1, z0, x1, z0 + r);
  s.lineTo(x1, z1 - r); s.quadraticCurveTo(x1, z1, x1 - r, z1);
  s.lineTo(x0 + r, z1); s.quadraticCurveTo(x0, z1, x0, z1 - r);
  s.lineTo(x0, z0 + r); s.quadraticCurveTo(x0, z0, x0 + r, z0);
  const g = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false, curveSegments: 6 });
  g.rotateX(Math.PI / 2); // shape y -> world z, extrusion -> down
  g.translate(0, h, 0);
  const m = new THREE.Mesh(g, mat(color));
  m.position.y = y;
  m.receiveShadow = true; m.castShadow = true;
  statics.add(m);
  return m;
}

// ---------- ground ----------
{
  const g = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), mat(COL.grass));
  g.rotation.x = -Math.PI / 2; g.position.set(W / 2, 0, W / 2); g.receiveShadow = true;
  scene.add(g);
  flat(W + 2 * RHW, W + 2 * RHW, COL.asphalt, W / 2, 0.02, W / 2);
  // outer sidewalk frame
  const o = RHW + SW, L = W + 2 * o;
  const frame = [[W / 2, -RHW - SW / 2, L, SW], [W / 2, W + RHW + SW / 2, L, SW], [-RHW - SW / 2, W / 2, SW, L], [W + RHW + SW / 2, W / 2, SW, L]];
  for (const [x, z, w, d] of frame) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.18, d), mat(COL.sidewalk));
    m.position.set(x, 0.09, z); m.receiveShadow = true; m.castShadow = true; statics.add(m);
  }
}

// nodes / helpers
const nodeXZ = (i, j) => [i * B, j * B];
const inGrid = (i, j) => i >= 0 && j >= 0 && i < NN && j < NN;
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]]; // E S W N  (x,z)
const right = (d) => [-d[1], d[0]];
const degree = (i, j) => DIRS.filter((d) => inGrid(i + d[0], j + d[1])).length;
const lit = (i, j) => degree(i, j) >= 3;

// ---------- road paint ----------
{
  for (let j = 0; j < NN; j++) for (let i = 0; i < NN; i++) {
    const [x, z] = nodeXZ(i, j);
    // dashed center lines on segments going E and S
    for (const d of [[1, 0], [0, 1]]) {
      if (!inGrid(i + d[0], j + d[1])) continue;
      for (let s = STOP + 2; s < B - STOP - 2; s += 6) {
        const cx = x + d[0] * (s + 1.5), cz = z + d[1] * (s + 1.5);
        flat(d[0] ? 3 : 0.25, d[0] ? 0.25 : 3, COL.paint, cx, 0.04, cz);
      }
    }
    if (!lit(i, j)) continue;
    for (const a of DIRS) {
      if (!inGrid(i + a[0], j + a[1])) continue;
      // zebra crossing across this arm (from 5 to 9 along the arm)
      const along = 7, n = right(a);
      for (let k = -4; k <= 4; k++) {
        const off = k * 1.1;
        const cx = x + a[0] * along + n[0] * off, cz = z + a[1] * along + n[1] * off;
        flat(a[0] ? 3.6 : 0.55, a[0] ? 0.55 : 3.6, COL.paint, cx, 0.04, cz);
      }
      // stop line for cars approaching from this arm (their lane is right(-a))
      const d = [-a[0], -a[1]], r = right(d);
      const sx = x + a[0] * (STOP - 0.3) + r[0] * LANE, sz = z + a[1] * (STOP - 0.3) + r[1] * LANE;
      flat(a[0] ? 0.45 : 4.6, a[0] ? 4.6 : 0.45, COL.paint, sx, 0.04, sz);
    }
  }
}

// ---------- blocks ----------
const HOUSE_COLORS = [0xe8735a, 0x4fb3bf, 0xf2b84b, 0x3e4a6b, 0xf4f1ea, 0x8e86c9, 0xd9534f, 0x7fae8e];
const ROOF_COLORS = [0x3e4a6b, 0xd9534f, 0x5b6275, 0xb5573f, 0x8e86c9, 0x4a7a8c];
const BLOCK_KIND = {};
BLOCK_KIND['1,1'] = 'hotel';
BLOCK_KIND['2,2'] = 'atlantic';
BLOCK_KIND['2,1'] = 'lot';
BLOCK_KIND['0,3'] = 'park';
BLOCK_KIND['3,2'] = 'apartments';
BLOCK_KIND['1,2'] = 'apartments';
const trees = [];

function addTree(x, z, size = 1) {
  const t = M.createTree({ seed: Math.floor(rnd() * 1e6), size });
  t.position.set(x, 0.2, z); t.rotation.y = rnd() * 6.28;
  statics.add(t); posts.push({ x, z, r: 0.6 * size });
}
function addHouse(cx, cz, w, d, rot, floors) {
  const h = M.createHouse({ width: w, depth: d, floors, color: pick(HOUSE_COLORS), roofColor: pick(ROOF_COLORS), seed: Math.floor(rnd() * 1e6) });
  h.position.set(cx, 0.2, cz); h.rotation.y = rot;
  statics.add(h);
  const sw = Math.abs(Math.sin(rot)) > 0.5;
  const hw = (sw ? d : w) / 2, hd = (sw ? w : d) / 2;
  boxes.push({ x0: cx - hw, x1: cx + hw, z0: cz - hd, z1: cz + hd });
}
function houseRow(cx, cz, side, floorsFn) {
  // side: 'S' row faces +Z, 'N' row faces -Z ; fills 42 m along x
  let x = -20.5;
  const items = [];
  while (true) {
    const w = rr(9, 13);
    if (x + w > 20.5) { if (20.5 - x >= 7.5) items.push([x, 20.5 - x]); break; }
    items.push([x, w]); x += w + rr(1, 2.2);
  }
  for (const [x0, w] of items) {
    const d = rr(10, 12.5);
    const zc = side === 'S' ? cz + 21 - 1.2 - d / 2 : cz - 21 + 1.2 + d / 2;
    addHouse(cx + x0 + w / 2, zc, w, d, side === 'S' ? 0 : Math.PI, floorsFn());
  }
}

for (let j = 0; j < NB; j++) for (let i = 0; i < NB; i++) {
  const x0 = i * B, z0 = j * B, cx = x0 + B / 2, cz = z0 + B / 2;
  roundedSlab(x0 + RHW, z0 + RHW, x0 + B - RHW, z0 + B - RHW, 3.5, 0.18, COL.sidewalk);
  const kind = BLOCK_KIND[`${i},${j}`] || 'houses';
  if (kind === 'lot') {
    const lot = M.createParkingLot({ width: 42, depth: 42 });
    lot.position.set(cx, 0, cz); statics.add(lot);
    for (const s of lot.userData.spots) {
      if (rnd() < 0.45) continue;
      const c = M.createCar({ color: pick(M.CAR_COLORS) });
      const x = cx + s.x, z = cz + s.z;
      c.position.set(x, 0.22, z); c.rotation.y = s.rot + (rnd() < 0.5 ? Math.PI : 0);
      statics.add(c);
      const f = [Math.sin(c.rotation.y), Math.cos(c.rotation.y)];
      for (const o of [-1.4, 0, 1.4]) posts.push({ x: x + f[0] * o, z: z + f[1] * o, r: 0.95 });
    }
    continue;
  }
  if (kind === 'park') {
    const p = M.createPark({ width: 42, depth: 42 });
    p.position.set(cx, 0, cz); statics.add(p);
    continue;
  }
  roundedSlab(cx - 21, cz - 21, cx + 21, cz + 21, 2, 0.02, COL.grass, 0.18);
  if (kind === 'hotel') {
    const h = M.createHotel({ width: 30, depth: 22 });
    h.position.set(cx, 0.2, cz - 5); statics.add(h);
    boxes.push({ x0: cx - 15, x1: cx + 15, z0: cz - 16, z1: cz + 6 });
    flat(12, 12, COL.paving, cx, 0.215, cz + 15);
    for (const s of [-1, 1]) { addTree(cx + s * 13, cz + 12); addTree(cx + s * 18.5, cz + 17, 0.8); }
    continue;
  }
  if (kind === 'atlantic') {
    // Hotel Atlantic: fills most of the block, entrance and forecourt on the south side
    const aw = 38, ad = 30, az = cz - 4;
    const h = M.createAtlanticHotel({ width: aw, depth: ad });
    h.position.set(cx, 0.2, az); statics.add(h);
    boxes.push({ x0: cx - aw / 2 - 0.3, x1: cx + aw / 2 + 0.3, z0: az - ad / 2 - 0.3, z1: az + ad / 2 + 0.3 });
    boxes.push({ x0: cx - 5.5, x1: cx + 5.5, z0: az + ad / 2, z1: az + ad / 2 + 0.9 });
    for (const [px, pz, pr] of h.userData.posts) posts.push({ x: cx + px, z: az + pz, r: pr });
    flat(24, 10, COL.paving, cx, 0.215, cz + 16);
    for (const s of [-1, 1]) { addTree(cx + s * 16, cz + 15.5); addTree(cx + s * 19, cz + 19, 0.8); }
    continue;
  }
  const tall = kind === 'apartments';
  const floorsFn = () => tall ? (rnd() < 0.6 ? 4 : 3) : (rnd() < 0.7 ? 1 : 2);
  houseRow(cx, cz, 'S', floorsFn);
  houseRow(cx, cz, 'N', floorsFn);
  // middle houses facing east / west
  addHouse(cx + 21 - 1.2 - 5, cz, rr(9, 11), 10, Math.PI / 2, floorsFn());
  addHouse(cx - 21 + 1.2 + 5, cz, rr(9, 11), 10, -Math.PI / 2, floorsFn());
  for (let k = 0; k < 4; k++) addTree(cx + rr(-6, 6), cz + rr(-4, 4), rr(0.7, 1.1));
}
// trees outside the city
for (let k = 0; k < 160; k++) {
  const a = rnd() * Math.PI * 2, rad = rr(W * 0.5 + 25, W * 0.5 + 110);
  const x = W / 2 + Math.cos(a) * rad * 1.1, z = W / 2 + Math.sin(a) * rad;
  if (x > -18 && x < W + 18 && z > -18 && z < W + 18) continue;
  addTree(x, z, rr(0.9, 1.6));
}
// street lamps, one per sidewalk per segment
for (let j = 0; j < NN; j++) for (let i = 0; i < NN; i++) {
  const [x, z] = nodeXZ(i, j);
  for (const d of [[1, 0], [0, 1]]) {
    if (!inGrid(i + d[0], j + d[1])) continue;
    for (const side of [-1, 1]) {
      const r = right(d);
      const px = x + d[0] * (B / 2 + side * 8) + r[0] * side * (RHW + 0.6);
      const pz = z + d[1] * (B / 2 + side * 8) + r[1] * side * (RHW + 0.6);
      const ux = -r[0] * side, uz = -r[1] * side; // head points toward the road
      const l = M.createStreetLamp();
      l.position.set(px, 0.18, pz); l.rotation.y = Math.atan2(uz, -ux);
      statics.add(l); posts.push({ x: px, z: pz, r: 0.3 });
    }
  }
}

// ---------- traffic lights ----------
const CYCLE = 28, GREEN = 10, YELLOW = 2.5, ALLRED = 1.5;
const nodes = {};
for (let j = 0; j < NN; j++) for (let i = 0; i < NN; i++) {
  const n = { i, j, lit: lit(i, j), offset: ((i * 7 + j * 11) % 28), lights: [], state: { ew: 'green', ns: 'green' } };
  nodes[`${i},${j}`] = n;
  if (!n.lit) continue;
  const [x, z] = nodeXZ(i, j);
  for (const a of DIRS) {
    if (!inGrid(i + a[0], j + a[1])) continue;
    const d = [-a[0], -a[1]], r = right(d);
    const px = x + a[0] * 10.5 + r[0] * 6, pz = z + a[1] * 10.5 + r[1] * 6;
    const tl = M.createTrafficLight({ armLength: 4 });
    tl.position.set(px, 0.18, pz); tl.rotation.y = Math.atan2(-d[0], -d[1]);
    scene.add(tl); posts.push({ x: px, z: pz, r: 0.35 });
    n.lights.push({ tl, axis: a[0] ? 'ew' : 'ns', cur: null });
  }
}
function phaseOf(n, t) {
  const p = (t + n.offset) % CYCLE, h = CYCLE / 2;
  const q = p % h, first = p < h;
  const s = q < GREEN ? 'green' : q < GREEN + YELLOW ? 'yellow' : 'red';
  return first ? { ew: s, ns: 'red', q } : { ew: 'red', ns: s, q };
}
function updateLights(t) {
  for (const k in nodes) {
    const n = nodes[k];
    if (!n.lit) continue;
    n.state = phaseOf(n, t);
    for (const L of n.lights) {
      const s = n.state[L.axis];
      if (s !== L.cur) { L.cur = s; L.tl.userData.setState(s); }
    }
  }
}

// ---------- merge static scenery ----------
function mergeStatic(root) {
  root.updateMatrixWorld(true);
  const buckets = new Map(), loose = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (Array.isArray(o.material)) { loose.push(o); return; }
    let g = o.geometry.clone();
    if (g.index) g = g.toNonIndexed();
    g.applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    if (!o.material.map && g.attributes.uv) g.deleteAttribute('uv');
    if (o.material.map && !g.attributes.uv) { loose.push(o); return; }
    g.morphAttributes = {};
    const key = o.material.uuid + (o.castShadow ? 'c' : '') + (o.receiveShadow ? 'r' : '');
    if (!buckets.has(key)) buckets.set(key, { m: o.material, cast: o.castShadow, recv: o.receiveShadow, list: [] });
    buckets.get(key).list.push(g);
  });
  for (const b of buckets.values()) {
    const merged = mergeGeometries(b.list, false);
    if (!merged) { console.warn('merge failed for', b.m); continue; }
    const m = new THREE.Mesh(merged, b.m);
    m.castShadow = b.cast; m.receiveShadow = b.recv; m.matrixAutoUpdate = false;
    scene.add(m);
  }
  for (const o of loose) scene.attach(o);
}
mergeStatic(statics);

// ---------- AI cars ----------
const cars = [];
function legStraight(i, j, d) {
  const [x, z] = nodeXZ(i, j), r = right(d);
  const p0 = [x + d[0] * STOP + r[0] * LANE, z + d[1] * STOP + r[1] * LANE];
  const p1 = [x + d[0] * (B - STOP) + r[0] * LANE, z + d[1] * (B - STOP) + r[1] * LANE];
  return { pts: [p0, p1], to: [i + d[0], j + d[1]], d, kind: 'straight' };
}
function legTurn(i, j, d, d2) {
  const [x, z] = nodeXZ(i, j), r = right(d), r2 = right(d2);
  const p0 = [x - d[0] * STOP + r[0] * LANE, z - d[1] * STOP + r[1] * LANE];
  const p2 = [x + d2[0] * STOP + r2[0] * LANE, z + d2[1] * STOP + r2[1] * LANE];
  let p1;
  if (d[0] === d2[0] && d[1] === d2[1]) p1 = [(p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2];
  else { const t = (p2[0] - p0[0]) * d[0] + (p2[1] - p0[1]) * d[1]; p1 = [p0[0] + d[0] * t, p0[1] + d[1] * t]; }
  const pts = [];
  for (let k = 0; k <= 12; k++) {
    const t = k / 12, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
    pts.push([a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1]]);
  }
  return { pts, to: [i, j], d: d2, kind: 'turn', from: d };
}
function measure(leg) {
  leg.lens = [0];
  for (let k = 1; k < leg.pts.length; k++) {
    const a = leg.pts[k - 1], b = leg.pts[k];
    leg.lens.push(leg.lens[k - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  leg.total = leg.lens[leg.lens.length - 1];
  return leg;
}
function chooseNext(i, j, d) {
  const opts = DIRS.filter((d2) => !(d2[0] === -d[0] && d2[1] === -d[1]) && inGrid(i + d2[0], j + d2[1]));
  const straight = opts.find((d2) => d2[0] === d[0] && d2[1] === d[1]);
  if (straight && rnd() < 0.5) return straight;
  return pick(opts);
}
function samplePath(leg, s, out) {
  let k = 1;
  while (k < leg.lens.length - 1 && leg.lens[k] < s) k++;
  const a = leg.pts[k - 1], b = leg.pts[k], seg = leg.lens[k] - leg.lens[k - 1] || 1;
  const t = Math.min(1, Math.max(0, (s - leg.lens[k - 1]) / seg));
  out.x = a[0] + (b[0] - a[0]) * t; out.z = a[1] + (b[1] - a[1]) * t;
  out.h = Math.atan2(b[0] - a[0], b[1] - a[1]);
}
function spawnCar(i, j, d, s) {
  const mesh = M.createCar({ color: pick(M.CAR_COLORS) });
  scene.add(mesh);
  const leg = measure(legStraight(i, j, d));
  const car = { mesh, leg, s, v: 0, cruise: rr(9, 12.5), len: mesh.userData.length || 4.5, next: chooseNext(leg.to[0], leg.to[1], d), x: 0, z: 0, h: 0, stuck: 0, ghost: 0, brake: false };
  samplePath(leg, s, car);
  cars.push(car);
}
{
  const edges = [];
  for (let j = 0; j < NN; j++) for (let i = 0; i < NN; i++) for (const d of DIRS) if (inGrid(i + d[0], j + d[1])) edges.push([i, j, d]);
  const used = new Map();
  let n = 0, tries = 0;
  while (n < 30 && tries++ < 500) {
    const [i, j, d] = pick(edges), key = `${i},${j},${d}`;
    const s = rr(0, B - 2 * STOP - 4);
    const arr = used.get(key) || [];
    if (arr.some((o) => Math.abs(o - s) < 9)) continue;
    arr.push(s); used.set(key, arr);
    spawnCar(i, j, d, s); n++;
  }
}

// ---------- pedestrians ----------
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const cornerIdx = (sx, sz) => CORNERS.findIndex((c) => c[0] === sx && c[1] === sz);
const peds = [];
function cornerPos(p, bi, bj, k) {
  const c = CORNERS[k], ins = RHW + SW / 2 + p.lo;
  const x = c[0] < 0 ? bi * B + ins : (bi + 1) * B - ins;
  const z = c[1] < 0 ? bj * B + ins : (bj + 1) * B - ins;
  return [x, z];
}
function pedTarget(p) {
  p.a = [p.x, p.z];
  p.b = cornerPos(p, p.bi, p.bj, p.k);
  p.segLen = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) || 0.01;
  p.t = 0;
}
for (let n = 0; n < 80; n++) {
  const mesh = M.createPedestrian();
  scene.add(mesh);
  const p = { fare: rnd() < 0.3, mesh, bi: Math.floor(rnd() * NB), bj: Math.floor(rnd() * NB), k: Math.floor(rnd() * 4), dir: rnd() < 0.5 ? 1 : -1, lo: rr(-1.1, 1.1), speed: rr(1.1, 1.6), phase: rnd() * 6, mode: 'walk', wait: 0, dodge: [0, 0], dv: [0, 0], hop: 0, h: 0 };
  const a = cornerPos(p, p.bi, p.bj, p.k), b = cornerPos(p, p.bi, p.bj, (p.k + p.dir + 4) % 4), t = rnd();
  p.x = a[0] + (b[0] - a[0]) * t; p.z = a[1] + (b[1] - a[1]) * t;
  p.k = (p.k + p.dir + 4) % 4;
  pedTarget(p);
  peds.push(p);
}
function canCross(n, carAxis) {
  if (!n.lit) return false;
  const other = carAxis === 'ew' ? 'ns' : 'ew';
  return n.state[carAxis] === 'red' && n.state[other] === 'green' && n.state.q < GREEN - 5;
}
function pedArrive(p) {
  if (p.mode === 'cross') { p.mode = 'walk'; p.k = (p.k + p.dir + 4) % 4; pedTarget(p); return; }
  const c = CORNERS[p.k];
  const node = nodes[`${p.bi + (c[0] > 0 ? 1 : 0)},${p.bj + (c[1] > 0 ? 1 : 0)}`];
  const opts = [];
  if (p.bi + c[0] >= 0 && p.bi + c[0] < NB) opts.push('h');
  if (p.bj + c[1] >= 0 && p.bj + c[1] < NB) opts.push('v');
  if (opts.length && rnd() < 0.6) { p.mode = 'wait'; p.want = pick(opts); p.node = node; p.wait = 0; return; }
  p.k = (p.k + p.dir + 4) % 4; pedTarget(p);
}
function pedStartCross(p) {
  const c = CORNERS[p.k];
  if (p.want === 'h') { p.bi += c[0]; p.k = cornerIdx(-c[0], c[1]); }
  else { p.bj += c[1]; p.k = cornerIdx(c[0], -c[1]); }
  p.mode = 'cross';
  pedTarget(p);
  p.k = p.k; // arrive at this corner, then continue along the new block
}

// ---------- player ----------
const taxi = M.createTaxi();
scene.add(taxi);
// ---------- crash damage ----------
const fx = new DamageFX(scene);
const taxiDmg = makeDamageable(taxi, { fx, seed: 7 });
taxi.userData.vel = new THREE.Vector3();
const damaged = new Set([taxiDmg]);
const hits = [];   // collected during collision, applied once transforms are current
function repairTaxi() { taxiDmg.repair(); }
document.getElementById('repair').addEventListener('click', repairTaxi);

const P = { x: B * 1.5, z: B * 2 + LANE, h: Math.PI / 2, vf: 0, vl: 0, steer: 0 };
const keys = {};
const KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'hand' };
let touched = false;
addEventListener('keydown', (e) => { if (e.code === 'KeyR') repairTaxi(); if (e.code === 'KeyF') taxi.userData.setVacant(!taxi.userData.vacant); const k = KEYMAP[e.code]; if (k) { keys[k] = true; e.preventDefault(); hideHelp(); } });
addEventListener('keyup', (e) => { const k = KEYMAP[e.code]; if (k) keys[k] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
// analog joystick (touch / mouse): x = steer, y = throttle, both -1..1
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
  const release = (e) => {
    if (e.pointerId !== id) return;
    id = null; stick.x = 0; stick.y = 0;
    knob.classList.add('back'); knob.style.transform = '';
    pad.classList.remove('on');
  };
  pad.addEventListener('pointerdown', (e) => {
    id = e.pointerId; pad.setPointerCapture(id); knob.classList.remove('back'); pad.classList.add('on'); hideHelp(); move(e); e.preventDefault();
  });
  pad.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
  pad.addEventListener('pointerup', release);
  pad.addEventListener('pointercancel', release);
  pad.addEventListener('lostpointercapture', release);
}
function hideHelp() { if (touched) return; touched = true; setTimeout(() => (document.getElementById('help').style.opacity = 0), 4000); }

const MAXV = 32, CAR_R = 1.0;
function updatePlayer(dt) {
  const hand = keys.hand;
  // throttle -1..1 and steer -1..1 from keys or the analog stick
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
  // keep momentum direction when yawing -> lateral slip
  const fx = Math.sin(P.h), fz = Math.cos(P.h);
  let vx = fx * P.vf + -fz * P.vl, vz = fz * P.vf + fx * P.vl;
  P.h += yaw * dt;
  const nfx = Math.sin(P.h), nfz = Math.cos(P.h);
  P.vf = vx * nfx + vz * nfz;
  P.vl = vx * -nfz + vz * nfx;
  P.vl *= Math.exp(-dt * (hand ? 1.2 : 7 * hd.grip));
  vx = nfx * P.vf - nfz * P.vl; vz = nfz * P.vf + nfx * P.vl;
  P.x += vx * dt; P.z += vz * dt;
  collidePlayer();
  taxi.position.set(P.x, 0.02, P.z);
  taxi.rotation.y = P.h;
  taxi.userData.vel.set(vx, 0, vz);
  applyHits();
  taxi.userData.setBrake?.(down && P.vf > 0.5 || hand);
}
function pushPlayer(nx, nz, depth, cx, cz, other = null) {
  P.x += nx * depth; P.z += nz * depth;
  const fx = Math.sin(P.h), fz = Math.cos(P.h);
  let vx = fx * P.vf - fz * P.vl, vz = fz * P.vf + fx * P.vl;
  const vn = vx * nx + vz * nz;
  // closing speed along the contact normal (relative to the other car if any)
  let close = -vn;
  if (other) close += Math.sin(other.h) * other.v * nx + Math.cos(other.h) * other.v * nz;
  if (close > 2 && !hits.some((h) => h.other === other)) hits.push({ x: cx - nx * CAR_R, z: cz - nz * CAR_R, nx, nz, speed: close, other });
  if (vn < 0) { vx -= nx * vn * 1.35; vz -= nz * vn * 1.35; vx *= 0.8; vz *= 0.8; }
  P.vf = vx * fx + vz * fz; P.vl = vx * -fz + vz * fx;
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
      c.v *= 0.3; c.dazed = Math.min(3, 0.6 + h.speed * 0.12); // stops for a moment after a crash
    }
  }
  hits.length = 0;
}
function circles(x, z, h, len) {
  const fx = Math.sin(h), fz = Math.cos(h), o = len / 2 - 1;
  return [[x - fx * o, z - fz * o], [x, z], [x + fx * o, z + fz * o]];
}
function collidePlayer() {
  for (let it = 0; it < 2; it++) {
    for (const [cx, cz] of circles(P.x, P.z, P.h, 4.6)) {
      for (const b of boxes) {
        if (cx < b.x0 - 2 || cx > b.x1 + 2 || cz < b.z0 - 2 || cz > b.z1 + 2) continue;
        const qx = Math.max(b.x0, Math.min(cx, b.x1)), qz = Math.max(b.z0, Math.min(cz, b.z1));
        let dx = cx - qx, dz = cz - qz, d = Math.hypot(dx, dz);
        if (d >= CAR_R) continue;
        if (d < 1e-4) { // center inside box: push out along smallest axis
          const pen = [[cx - b.x0, -1, 0], [b.x1 - cx, 1, 0], [cz - b.z0, 0, -1], [b.z1 - cz, 0, 1]].sort((a, c) => a[0] - c[0])[0];
          pushPlayer(pen[1], pen[2], pen[0] + CAR_R, cx, cz); continue;
        }
        pushPlayer(dx / d, dz / d, CAR_R - d, cx, cz);
      }
      for (const p of posts) {
        const dx = cx - p.x, dz = cz - p.z, d = Math.hypot(dx, dz), r = CAR_R + p.r;
        if (d < r && d > 1e-4) pushPlayer(dx / d, dz / d, r - d, cx, cz);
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
  const lim = 150;
  P.x = Math.max(-lim + W / 2 - 60, Math.min(W / 2 + lim + 60, P.x));
  P.z = Math.max(-lim + W / 2 - 60, Math.min(W / 2 + lim + 60, P.z));
}

// ---------- AI update ----------
const tmp = {};
function updateCars(dt) {
  for (const c of cars) {
    const fx = Math.sin(c.h), fz = Math.cos(c.h);
    const cruise = c.dmg ? c.cruise * c.dmg.handling().topSpeed : c.cruise;
    let target = c.leg.kind === 'turn' ? (c.leg.from[0] === c.leg.d[0] && c.leg.from[1] === c.leg.d[1] ? cruise : 6) : cruise;
    if (c.dazed > 0) { c.dazed -= dt; target = 0; }
    const rem = c.leg.total - c.s;
    if (c.leg.kind === 'straight') {
      const turning = !(c.next[0] === c.leg.d[0] && c.next[1] === c.leg.d[1]);
      if (turning) target = Math.min(target, Math.sqrt(36 + 2 * 3 * rem));
      const n = nodes[`${c.leg.to[0]},${c.leg.to[1]}`];
      if (n.lit) {
        const st = n.state[c.leg.d[0] ? 'ew' : 'ns'];
        if (st === 'red' || (st === 'yellow' && rem > 4 + c.v * 0.4)) target = Math.min(target, Math.sqrt(2 * 5 * Math.max(0, rem - 0.6)));
      }
    }
    // obstacles ahead
    const look = c.leg.kind === 'turn' ? 7 : 8 + c.v * 1.4;
    let carBlocked = false;
    const check = (ox, oz, olen, latW, isCar) => {
      const rx = ox - c.x, rz = oz - c.z;
      const ahead = rx * fx + rz * fz;
      if (ahead <= 0 || ahead > look + olen) return;
      const lat = rx * -fz + rz * fx;
      if (Math.abs(lat) > latW) return;
      const gap = ahead - c.len / 2 - olen / 2;
      const v = Math.sqrt(2 * 6 * Math.max(0, gap - 1.5));
      if (v < target) { target = v; if (isCar) carBlocked = true; else carBlocked = false; }
    };
    if (c.ghost <= 0) for (const o of cars) if (o !== c && Math.abs(o.x - c.x) < 30 && Math.abs(o.z - c.z) < 30) check(o.x, o.z, o.len, 1.8, true);
    check(P.x, P.z, 4.6, 2.0, false);
    for (const p of peds) if (Math.abs(p.x - c.x) < 14 && Math.abs(p.z - c.z) < 14) check(p.x, p.z, 0.6, 1.5, false);
    if (target < 0.3 && carBlocked) { c.stuck += dt; if (c.stuck > 5) { c.ghost = 2; c.stuck = 0; } } else c.stuck = 0;
    c.ghost -= dt;
    if (target > c.v) c.v = Math.min(target, c.v + 3.5 * dt);
    else c.v = Math.max(target, c.v - 14 * dt);
    c.v = Math.max(0, c.v);
    c.brake = target < c.v - 0.3 || c.v < 0.2;
    c.s += c.v * dt;
    while (c.s >= c.leg.total) {
      c.s -= c.leg.total;
      if (c.leg.kind === 'straight') {
        const [i, j] = c.leg.to;
        c.leg = measure(legTurn(i, j, c.leg.d, c.next));
      } else {
        const [i, j] = c.leg.to;
        c.leg = measure(legStraight(i, j, c.leg.d));
        c.next = chooseNext(c.leg.to[0], c.leg.to[1], c.leg.d);
      }
    }
    samplePath(c.leg, c.s, c);
    c.mesh.position.set(c.x, 0.02, c.z);
    c.mesh.rotation.y = c.h;
    if (c.brake !== c.lastBrake) { c.mesh.userData.setBrake?.(c.brake); c.lastBrake = c.brake; }
  }
}
// ---------- fares ----------
const HAIL_RANGE = 32, PICKUP_DIST = 2;
const fare = { passenger: null, dest: null, count: 0, toast: 0 };
let clock = 0;
const destRing = new THREE.Group();
{
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xff7a59, transparent: true, depthWrite: false });
  const fillMat = new THREE.MeshBasicMaterial({ color: 0xff7a59, transparent: true, opacity: 0.18, depthWrite: false });
  const r1 = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.2, 48), ringMat);
  const r2 = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.25, 32), ringMat);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(2.6, 48), fillMat);
  for (const m of [r1, r2, disc]) { m.rotation.x = -Math.PI / 2; destRing.add(m); }
  r2.position.y = 0.01;
  destRing.userData = { r1, r2, ringMat, fillMat };
  destRing.visible = false;
  scene.add(destRing);
}
// soft yellow pulse under people who are hailing the taxi
const hailGeo = new THREE.RingGeometry(0.55, 0.8, 28); hailGeo.rotateX(-Math.PI / 2);
const hailMat = new THREE.MeshBasicMaterial({ color: 0xffc93c, transparent: true, opacity: 0.8, depthWrite: false });
const hailRings = [];
function hailRing(i) {
  if (!hailRings[i]) { const m = new THREE.Mesh(hailGeo, hailMat); scene.add(m); hailRings[i] = m; }
  return hailRings[i];
}
const taxiLocal = (x, z) => {
  const dx = x - P.x, dz = z - P.z, c = Math.cos(P.h), s = Math.sin(P.h);
  return [dx * c - dz * s, dx * s + dz * c];
};
const taxiWorld = (lx, lz) => {
  const c = Math.cos(P.h), s = Math.sin(P.h);
  return [P.x + lx * c + lz * s, P.z - lx * s + lz * c];
};
function distToTaxi(x, z) {
  const [lx, lz] = taxiLocal(x, z);
  return Math.hypot(Math.max(Math.abs(lx) - 0.95, 0), Math.max(Math.abs(lz) - 2.3, 0));
}
function pickDestination() {
  for (let tries = 0; tries < 50; tries++) {
    const bi = Math.floor(rnd() * NB), bj = Math.floor(rnd() * NB), k = Math.floor(rnd() * 4);
    const tmpP = { lo: 0 };
    const a = cornerPos(tmpP, bi, bj, k), b = cornerPos(tmpP, bi, bj, (k + 1) % 4), t = rr(0.2, 0.8);
    const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
    if (Math.hypot(x - P.x, z - P.z) < 110 && tries < 45) continue;
    return { x, z, bi, bj, k: (k + 1) % 4 };
  }
}
function startRide(p) {
  fare.passenger = p; p.mode = 'ride'; p.mesh.visible = false;
  taxi.userData.setVacant(false);
  fare.dest = pickDestination();
  destRing.position.set(fare.dest.x, 0.24, fare.dest.z);
  destRing.visible = true;
}
function endRide() {
  const p = fare.passenger, d = fare.dest;
  // step out of the rear door on the side closest to the destination
  const [lx] = taxiLocal(d.x, d.z), side = lx >= 0 ? 1 : -1;
  const [ox, oz] = taxiWorld(side * 1.25, -0.5);
  p.x = ox; p.z = oz; p.mesh.visible = true; p.fare = false;
  p.mode = 'alight'; p.a = [ox, oz]; p.b = [d.x, d.z]; p.segLen = Math.hypot(d.x - ox, d.z - oz) || 0.01; p.t = 0;
  p.bi = d.bi; p.bj = d.bj; p.k = d.k; p.dir = 1; p.lo = 0;
  fare.passenger = null; fare.dest = null; fare.count++; fare.toast = 3;
  destRing.visible = false;
  taxi.userData.setVacant(true);
  // keep the number of potential fares in the city steady
  const others = peds.filter((q) => !q.fare && q.mode === 'walk' && q !== p);
  if (others.length) pick(others).fare = true;
}
function updateFare(dt) {
  clock += dt;
  const speed = Math.hypot(P.vf, P.vl);
  if (fare.dest) {
    const u = destRing.userData, k = (clock * 1.3) % 1;
    u.r1.scale.setScalar(0.85 + 0.3 * k); u.ringMat.opacity = 0.95 - 0.55 * k;
    u.fillMat.opacity = 0.12 + 0.1 * Math.sin(clock * 4);
    if (Math.hypot(fare.dest.x - P.x, fare.dest.z - P.z) < 5.5 && speed < 1) endRide();
  }
  fare.toast -= dt;
  let n = 0;
  const k = (clock * 1.6) % 1;
  for (const p of peds) if (p.mode === 'hail' || p.mode === 'board') { const r = hailRing(n++); r.visible = true; r.position.set(p.x, 0.2, p.z); r.scale.setScalar(0.8 + k * 0.9); }
  hailMat.opacity = 0.85 * (1 - k);
  for (let i = n; i < hailRings.length; i++) hailRings[i].visible = false;
}
function hailUpdate(p, dt, speed) {
  // returns true when the fare logic handled this pedestrian this frame
  const vacant = taxi.userData.vacant && !fare.passenger;
  if (p.mode === 'ride') return true;
  if (p.mode === 'alight') {
    p.t += (1.4 * dt) / p.segLen;
    p.phase += 1.4 * dt * (Math.PI * 2 / 1.4);
    if (p.t >= 1) { p.x = p.b[0]; p.z = p.b[1]; p.mode = 'walk'; pedTarget(p); }
    else { p.x = p.a[0] + (p.b[0] - p.a[0]) * p.t; p.z = p.a[1] + (p.b[1] - p.a[1]) * p.t; p.h = Math.atan2(p.b[0] - p.a[0], p.b[1] - p.a[1]); }
    place(p, 0.18, p.phase);
    return true;
  }
  if (p.mode === 'board') {
    if (!vacant || speed > 1.2) { p.mode = 'hail'; return false; }
    const [lx] = taxiLocal(p.x, p.z), side = lx >= 0 ? 1 : -1;
    const [tx, tz] = taxiWorld(side * 1.25, -0.5);
    const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
    if (d < 0.25) { startRide(p); return true; }
    const st = Math.min(d, 1.7 * dt);
    p.x += (dx / d) * st; p.z += (dz / d) * st; p.h = Math.atan2(dx, dz);
    p.phase += 1.7 * dt * (Math.PI * 2 / 1.4);
    place(p, 0.1, p.phase);
    return true;
  }
  if (!p.fare || p.mode === 'cross') return false;
  const dTaxi = distToTaxi(p.x, p.z);
  if (p.mode === 'hail') {
    if (!vacant || dTaxi > HAIL_RANGE + 8) { p.mode = 'walk'; pedTarget(p); return false; }
    if (dTaxi <= PICKUP_DIST && speed < 1) { p.mode = 'board'; return true; }
    p.h = Math.atan2(P.x - p.x, P.z - p.z);
    p.dodge[0] = p.dodge[1] = 0;
    p.mesh.position.set(p.x, 0.18, p.z); p.mesh.rotation.y = p.h;
    p.mesh.userData.wave(clock + p.phase);
    return true;
  }
  if (vacant && dTaxi < HAIL_RANGE && (p.mode === 'walk' || p.mode === 'wait')) { p.mode = 'hail'; return true; }
  return false;
}
function place(p, y, phase) {
  p.dodge[0] = p.dodge[1] = 0;
  p.mesh.position.set(p.x, y, p.z); p.mesh.rotation.y = p.h; p.mesh.userData.animate(phase);
}

function updatePeds(dt) {
  const pv = Math.hypot(P.vf, P.vl);
  for (const p of peds) {
    if (hailUpdate(p, dt, pv)) continue;
    let moving = false;
    if (p.mode === 'wait') {
      p.wait += dt;
      const cAxis = p.want === 'h' ? 'ns' : 'ew';
      if (canCross(p.node, cAxis) || p.wait > 60) pedStartCross(p);
    } else {
      const sp = p.mode === 'cross' ? p.speed * 1.35 : p.speed;
      p.t += (sp * dt) / p.segLen;
      moving = true;
      if (p.t >= 1) { p.x = p.b[0]; p.z = p.b[1]; pedArrive(p); }
      else {
        p.x = p.a[0] + (p.b[0] - p.a[0]) * p.t; p.z = p.a[1] + (p.b[1] - p.a[1]) * p.t;
        p.h = Math.atan2(p.b[0] - p.a[0], p.b[1] - p.a[1]);
      }
      p.phase += sp * dt * (Math.PI * 2 / 1.4);
    }
    // dodge the taxi
    const dx = p.x + p.dodge[0] - P.x, dz = p.z + p.dodge[1] - P.z, d = Math.hypot(dx, dz);
    if (d < 4.2 && pv > 2 && p.hop <= 0) {
      const fx = Math.sin(P.h), fz = Math.cos(P.h);
      const side = Math.sign(dx * -fz + dz * fx) || 1;
      p.dv = [-fz * side * 7, fx * side * 7]; p.hop = 0.5;
    }
    if (p.hop > 0) p.hop -= dt;
    p.dodge[0] += p.dv[0] * dt; p.dodge[1] += p.dv[1] * dt;
    p.dv[0] *= Math.exp(-dt * 6); p.dv[1] *= Math.exp(-dt * 6);
    if (p.hop <= 0) { p.dodge[0] *= Math.exp(-dt * 1.2); p.dodge[1] *= Math.exp(-dt * 1.2); }
    const onCurb = p.mode !== 'cross';
    const hy = p.hop > 0 ? Math.sin((0.5 - p.hop) / 0.5 * Math.PI) * 0.7 : 0;
    p.mesh.position.set(p.x + p.dodge[0], (onCurb ? 0.18 : 0.02) + hy, p.z + p.dodge[1]);
    p.mesh.rotation.y = p.h;
    p.mesh.userData.animate(moving ? p.phase : 0);
  }
}

// ---------- camera ----------
const camState = { x: P.x, z: P.z, H: 24 };
const H_MIN = 24, H_MAX = 135;
function updateCamera(dt) {
  if (camState.lock === 'manual') return;
  if (camState.lock) { camera.position.set(camState.x, camState.H, camState.z); camera.lookAt(camState.x, 0, camState.z); placeSun(camState.x, camState.z); return; }
  const speed = Math.abs(P.vf);
  const f = Math.min(1, speed / MAXV);
  const targetH = H_MIN + (H_MAX - H_MIN) * Math.pow(f, 1.15);
  camState.H += (targetH - camState.H) * (1 - Math.exp(-dt * (targetH > camState.H ? 1.1 : 0.8)));
  const fx = Math.sin(P.h), fz = Math.cos(P.h);
  const lead = 0.55;
  const tx = P.x + (fx * P.vf - fz * P.vl) * lead, tz = P.z + (fz * P.vf + fx * P.vl) * lead;
  const k = 1 - Math.exp(-dt * 4);
  camState.x += (tx - camState.x) * k; camState.z += (tz - camState.z) * k;
  camera.position.set(camState.x, camState.H, camState.z);
  camera.lookAt(camState.x, 0, camState.z);
  // shadow frustum follows the view
  const half = camState.H * Math.tan(THREE.MathUtils.degToRad(17.5));
  const R = Math.ceil((half * Math.hypot(1, camera.aspect) * 1.25 + 8) / 10) * 10;
  const sc = sun.shadow.camera;
  if (sc.right !== R) { sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.updateProjectionMatrix(); }
  placeSun(camState.x, camState.z);
}
function placeSun(cx, cz) {
  const R = sun.shadow.camera.right || 60;
  const texel = (2 * R) / 4096;
  const sx = Math.round(cx / texel) * texel, sz = Math.round(cz / texel) * texel;
  sun.target.position.set(sx, 0, sz);
  sun.position.set(sx + SUN_DIR.x * 150, SUN_DIR.y * 150, sz + SUN_DIR.z * 150);
}

// ---------- HUD: fare status + off-screen arrow ----------
const hudStatus = document.getElementById('status'), arrow = document.getElementById('arrow'), arrowDist = arrow.querySelector('b');
const _pv = new THREE.Vector3();
function updateHud() {
  let msg;
  if (fare.toast > 0) msg = `Thanks! ${fare.count} fare${fare.count === 1 ? '' : 's'} done`;
  else if (fare.dest) msg = `Drive to the marker · ${Math.round(Math.hypot(fare.dest.x - P.x, fare.dest.z - P.z))} m`;
  else if (peds.some((p) => p.mode === 'hail' || p.mode === 'board')) msg = 'Someone is waving! Stop right next to them';
  else msg = 'Free · look for people waving';
  if (hudStatus.textContent !== msg) hudStatus.textContent = msg;
  if (!fare.dest) { arrow.style.display = 'none'; return; }
  _pv.set(fare.dest.x, 0.3, fare.dest.z).project(camera);
  const inView = Math.abs(_pv.x) < 0.85 && _pv.y < 0.7 && _pv.y > -0.85 && _pv.z < 1;
  if (inView) { arrow.style.display = 'none'; return; }
  // direction on screen from the centre
  let sx = _pv.x, sy = _pv.y;
  if (_pv.z > 1) { sx = -sx; sy = -sy; }
  const ang = Math.atan2(-sy * innerHeight, sx * innerWidth);
  // where the ray from the screen centre leaves a safe rectangle (keeps clear of the HUD at the top)
  const cx = innerWidth / 2, cy = innerHeight / 2, L = 48, R = innerWidth - 48, T = innerWidth < 700 ? 150 : 110, Bt = innerHeight - 60;
  const c = Math.cos(ang), s = Math.sin(ang);
  const t = Math.min(Math.abs(c) < 1e-6 ? 1e9 : ((c > 0 ? R : L) - cx) / c, Math.abs(s) < 1e-6 ? 1e9 : ((s > 0 ? Bt : T) - cy) / s);
  arrow.style.display = 'grid';
  arrow.style.transform = `translate(${cx + c * t - 30}px, ${cy + s * t - 30}px)`;
  arrow.querySelector('i').style.transform = `rotate(${ang}rad)`;
  arrowDist.textContent = Math.round(Math.hypot(fare.dest.x - P.x, fare.dest.z - P.z)) + ' m';
}

// ---------- hot reload / boot ----------
let simTime = 0;
function start(data) {
  if (data && typeof data.x === 'number') Object.assign(P, { x: data.x, z: data.z, h: data.h });
  camState.x = P.x; camState.z = P.z;
  window.claude?.hot?.snapshot?.(() => ({ x: P.x, z: P.z, h: P.h }));
  let last = performance.now(), first = true;
  const speedEl = document.getElementById('speed');
  function frame(now) {
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000)); last = now; simTime += dt;
    updateLights(simTime);
    updatePlayer(dt);
    updateCars(dt);
    updatePeds(dt);
    updateFare(dt);
    fx.update(dt, damaged);
    updateHud();
    updateCamera(dt);
    renderer.render(scene, camera);
    speedEl.firstChild.nodeValue = Math.round(Math.abs(P.vf) * 3.6) + ' ';
    if (first) { first = false; document.getElementById('loading').remove(); }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
window.__game = { step(dt, n) { for (let k = 0; k < n; k++) { simTime += dt; updateLights(simTime); updatePlayer(dt); updateCars(dt); updatePeds(dt); updateFare(dt); fx.update(dt, damaged); updateCamera(dt); } }, fare, startRide, destRing, taxiDmg, P, cars, peds, keys, camState, renderer, scene, camera };
window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {});
