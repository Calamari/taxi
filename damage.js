// Crash damage for the procedural cars in models.js  (prototype)
//
// makeDamageable(car) converts a car group built from shared cached geometries
// into a few per-instance merged "layers":
//   - one vertex-coloured paint layer (all plain Lambert parts: body, glass, wheels...)
//   - one layer per special material (emissive lights, textured decals)
// Body panels are tessellated so there is something to bend. Impacts then push
// vertices on the CPU (once per crash, nothing per frame), clamp them against a
// rigid passenger cell, rebuild flat normals for the touched triangles, tint
// scuffed panels / shatter glass per triangle, and knock small parts off.
//
// Conventions as in models.js: car-local space, Y up, nose towards +Z, left = +X.
import * as THREE from 'three';

const MAX_EDGE = 0.42;       // tessellation target (m)
const RIGID_DIAG = 0.95;     // parts smaller than this move as a whole (lights, mirrors, grille...)
const GLASS = 0x33415a, TIRE = 0x22242c;
const SCUFF = new THREE.Color(0x1c1f2a), METAL = new THREE.Color(0x9aa0ad), SHATTER = new THREE.Color(0x9fb4cc);

/* ---------- small helpers ---------- */
function hash2(ix, iz, s) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(s, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
/** Smooth value noise in -1..1. Depends on x,z only, so stacked surfaces move together. */
function noise(x, z, s) {
  const ix = Math.floor(x), iz = Math.floor(z);
  let fx = x - ix, fz = z - iz;
  fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, s), b = hash2(ix + 1, iz, s), c = hash2(ix, iz + 1, s), d = hash2(ix + 1, iz + 1, s);
  return (a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz) * 2 - 1;
}
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Split triangles (longest edge first, at midpoints -> crack free) until no edge exceeds maxEdge. */
function tessellate(pos, nor, uv, maxEdge) {
  const oP = [], oN = [], oU = [], m2 = maxEdge * maxEdge;
  const stack = [];
  for (let i = 0; i < pos.length; i += 9) {
    const j = (i / 9) * 6;
    // faces pointing down are never seen from the top-down camera: keep them coarse
    if (nor[i + 1] + nor[i + 4] + nor[i + 7] < -1.5) {
      for (let k = 0; k < 9; k++) { oP.push(pos[i + k]); oN.push(nor[i + k]); }
      for (let k = 0; k < 6; k++) oU.push(uv[j + k]);
      continue;
    }
    stack.push([
      [pos[i], pos[i + 1], pos[i + 2], nor[i], nor[i + 1], nor[i + 2], uv[j], uv[j + 1]],
      [pos[i + 3], pos[i + 4], pos[i + 5], nor[i + 3], nor[i + 4], nor[i + 5], uv[j + 2], uv[j + 3]],
      [pos[i + 6], pos[i + 7], pos[i + 8], nor[i + 6], nor[i + 7], nor[i + 8], uv[j + 4], uv[j + 5]],
    ]);
  }
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  while (stack.length) {
    const t = stack.pop();
    const e = [d2(t[0], t[1]), d2(t[1], t[2]), d2(t[2], t[0])];
    const k = e[0] >= e[1] && e[0] >= e[2] ? 0 : e[1] >= e[2] ? 1 : 2;
    if (e[k] <= m2) {
      for (const v of t) { oP.push(v[0], v[1], v[2]); oN.push(v[3], v[4], v[5]); oU.push(v[6], v[7]); }
      continue;
    }
    const a = t[k], b = t[(k + 1) % 3], c = t[(k + 2) % 3];
    const m = a.map((v, i) => (v + b[i]) / 2);
    stack.push([a, m, c], [m, b, c]);
  }
  return [oP, oN, oU];
}

/* ---------- conversion ---------- */
/**
 * Convert a car from models.js into a damageable one (in place) and return its controller,
 * also stored at car.userData.damage. Safe to call lazily on the first crash.
 */
export function makeDamageable(car, { fx = null, seed = 1 } = {}) {
  if (car.userData.damage) return car.userData.damage;
  const W = car.userData.width, L = car.userData.length;
  car.updateMatrixWorld(true);
  const inv = car.matrixWorld.clone().invert(), rel = new THREE.Matrix4(), nm = new THREE.Matrix3();
  const builders = new Map(), parts = [];
  const tmpC = new THREE.Color();
  const sources = [];
  car.traverse((o) => { if (o.isMesh) sources.push(o); });

  for (const src of sources) {
    const mtl = src.material;
    const special = !!mtl.map || (mtl.emissive && mtl.emissive.getHex() !== 0);
    const key = special ? mtl.uuid : 'paint';
    let b = builders.get(key);
    if (!b) builders.set(key, b = { key, mtl, special, P: [], N: [], U: [], C: [], soft: [], kind: [], cast: false });
    b.cast ||= src.castShadow;

    let g = src.geometry.clone();
    if (g.index) g = g.toNonIndexed();
    rel.multiplyMatrices(inv, src.matrixWorld);
    g.applyMatrix4(rel);
    let pos = Array.from(g.attributes.position.array);
    let nor = Array.from(g.attributes.normal.array);
    let uv = g.attributes.uv ? Array.from(g.attributes.uv.array) : new Array((pos.length / 3) * 2).fill(0);
    g.computeBoundingBox();
    const bb = g.boundingBox, size = bb.getSize(new THREE.Vector3()), center = bb.getCenter(new THREE.Vector3());
    const hex = mtl.color.getHex();
    const wheel = hex === TIRE && !mtl.map && size.y > 0.5 && size.y < 0.8 && center.y < 0.5;
    const rigid = wheel || size.length() < RIGID_DIAG;
    if (!rigid) [pos, nor, uv] = tessellate(pos, nor, uv, MAX_EDGE);
    if (mtl.map) for (let i = 0; i < pos.length; i++) pos[i] += nor[i] * 0.012; // lift decals off the panel
    const start = b.P.length / 3, count = pos.length / 3;
    for (let i = 0; i < pos.length; i++) { b.P.push(pos[i]); b.N.push(nor[i]); }
    for (let i = 0; i < uv.length; i++) b.U.push(uv[i]);
    tmpC.copy(mtl.color); // already linear
    const kind = hex === GLASS ? 1 : 0;
    for (let i = 0; i < count; i++) { b.C.push(tmpC.r, tmpC.g, tmpC.b); b.soft.push(rigid ? 0 : 1); b.kind.push(kind); }
    parts.push({
      b, start, count, rigid, wheel, center: center.toArray(), off: [0, 0, 0], detached: false,
      // small bolt-on bits can be knocked off; wheels stay (they are needed to read "car")
      detachable: rigid && !wheel && !(mtl.map) && size.length() < 0.8,
      color: hex, mtl: special ? mtl : null, size: size.toArray(),
    });
    g.dispose();
  }

  // swap the many shared-geometry meshes for the merged per-instance layers
  for (const src of sources) src.parent.remove(src);
  const layers = [];
  const paintMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  for (const b of builders.values()) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(b.P);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.N), 3));
    if (b.special) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(b.U), 2));
    else geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(b.C), 3));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.8, 0), Math.hypot(L, W) / 2 + 1);
    const mesh = new THREE.Mesh(geo, b.special ? b.mtl : paintMat);
    mesh.castShadow = b.cast; mesh.receiveShadow = true;
    mesh.userData.car = car;
    car.add(mesh);
    const layer = {
      mesh, geo, n: pos.length / 3, pos, rest: pos.slice(),
      nor: geo.attributes.normal.array, restNor: new Float32Array(b.N),
      col: b.special ? null : geo.attributes.color.array, baseCol: b.special ? null : new Float32Array(b.C),
      soft: new Uint8Array(b.soft), kind: new Uint8Array(b.kind),
      wt: new Float32Array(pos.length / 3),          // scratch: weight of the current impact per vertex
      cracked: new Uint8Array(pos.length / 9),       // per triangle: shattered glass
    };
    b.layer = layer;
    layers.push(layer);
  }
  for (const p of parts) { p.layer = p.b.layer; delete p.b; }

  // rigid passenger cell: vertices can be crushed towards it but never through it
  const cell = { x: W / 2 - 0.3, zf: L / 2 - 0.8, zr: L / 2 - 0.6 };
  const zones = { front: 0, rear: 0, left: 0, right: 0 };
  const roofY = car.userData.height - 0.25;
  const ctrl = {
    car, layers, parts, zones, fx, impacts: 0, lastMs: 0,
    get total() { return Math.min(1, (zones.front + zones.rear + zones.left + zones.right) / 2.5); },
    get triangles() { return layers.reduce((s, l) => s + l.n / 3, 0); },
    get meshes() { return layers.map((l) => l.mesh); },
  };
  let rngState = seed >>> 0 || 1;
  const rnd = () => ((rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0) / 4294967296);

  // limit one displaced point (given its rest position); returns into out[]
  const out = [0, 0, 0];
  function limit(rx, ry, rz, x, y, z) {
    const ax = Math.abs(rx);
    if (ax > cell.x) x = Math.sign(rx) * clamp(Math.sign(rx) * x, cell.x + (ax - cell.x) * 0.12, ax + 0.07);
    else x = clamp(x, rx - 0.04, rx + 0.04);
    const zl = rz > 0 ? cell.zf : cell.zr, az = Math.abs(rz);
    if (az > zl) z = Math.sign(rz) * clamp(Math.sign(rz) * z, zl + (az - zl) * 0.12, az + 0.07);
    else z = clamp(z, rz - 0.04, rz + 0.04);
    const inCell = ax <= cell.x + 0.3 && az <= zl;
    y = clamp(y, Math.max(Math.min(0.14, ry), ry - 0.22), ry + (inCell ? 0.05 : 0.3));
    out[0] = x; out[1] = y; out[2] = z;
  }

  /**
   * Apply an impact in car-local space.
   * p: contact point, d: unit direction the obstacle pushes (into the car),
   * depth: dent depth in metres (0.05 scrape .. 0.55 wreck), radius: optional reach in metres.
   */
  ctrl.impact = function (p, d, depth, radius) {
    const t0 = performance.now();
    const s = clamp(depth, 0, 0.6);
    if (s < 0.01) return;
    const R = radius || 0.8 + s * 1.7, sd = (rnd() * 1e6) | 0;
    const tx = -d.z, tz = d.x; // horizontal tangent
    const F = 1.5;
    const field = (ax, ay, az) => {
      const rx = ax - p.x, ry = (ay - p.y) * 0.45, rz = az - p.z;
      const t = 1 - Math.sqrt(rx * rx + ry * ry + rz * rz) / R;
      if (t <= 0) return 0;
      // the roof (above the window line) is stiffer than the panels below it
      const w = t * t * (3 - 2 * t), m = s * w * (ay > roofY ? 0.4 : 1);
      const n1 = noise(ax * F, az * F, sd), n2 = noise(ax * F + 31.7, az * F - 12.4, sd), n3 = noise(ax * F - 7.1, az * F + 45.3, sd);
      const push = m * (1 + 0.35 * n1), slip = m * 0.22 * n2;
      // panels facing up (hood, trunk, shoulders) buckle upwards around the dent
      const top = clamp((ay - 0.55) / 0.25, 0, 1);
      const lift = top * s * (1.5 * w * (1 - w) * (0.75 + 0.6 * n3) + 0.18 * w * n2);
      fo[0] = d.x * push + tx * slip; fo[1] = (d.y || 0) * push + lift; fo[2] = d.z * push + tz * slip;
      return w;
    };
    const fo = [0, 0, 0];

    for (const l of layers) {
      const { pos, rest, soft, wt } = l;
      for (let i = 0, j = 0; i < l.n; i++, j += 3) {
        wt[i] = 0;
        if (!soft[i]) continue;
        const w = field(rest[j], rest[j + 1], rest[j + 2]);
        if (w === 0) continue;
        wt[i] = w;
        limit(rest[j], rest[j + 1], rest[j + 2], pos[j] + fo[0], pos[j + 1] + fo[1], pos[j + 2] + fo[2]);
        pos[j] = out[0]; pos[j + 1] = out[1]; pos[j + 2] = out[2];
      }
    }
    // rigid parts ride on the dent as a whole; small ones may be knocked off
    for (const part of parts) {
      if (part.detached) continue;
      if (!part.rigid) continue;
      const c = part.center, w = field(c[0], c[1], c[2]);
      if (w === 0) continue;
      const k = part.wheel ? 0.8 : 1;
      limit(c[0], c[1], c[2], c[0] + part.off[0] + fo[0] * k, c[1] + part.off[1] + (part.wheel ? 0 : fo[1] * 0.6), c[2] + part.off[2] + fo[2] * k);
      part.off[0] = out[0] - c[0]; part.off[1] = out[1] - c[1]; part.off[2] = out[2] - c[2];
      const { pos, rest, wt } = part.layer;
      if (part.detachable && s * w > 0.13 && rnd() < s * w * 3.2) {
        part.detached = true;
        for (let i = part.start, j = i * 3; i < part.start + part.count; i++, j += 3) { pos[j] = 0; pos[j + 1] = 0.3; pos[j + 2] = 0; wt[i] = 0; }
        fx?.debrisFromPart(ctrl, part, d, s);
      } else {
        for (let i = part.start, j = i * 3; i < part.start + part.count; i++, j += 3) {
          pos[j] = rest[j] + part.off[0]; pos[j + 1] = rest[j + 1] + part.off[1]; pos[j + 2] = rest[j + 2] + part.off[2];
        }
      }
      part.layer.dirty = true;
    }

    // flat normals + per-triangle tint for the triangles that moved
    for (const l of layers) {
      const { pos, rest, nor, col, baseCol, kind, wt, cracked } = l;
      let any = l.dirty; l.dirty = false;
      for (let i = 0, j = 0, tri = 0; i < l.n; i += 3, j += 9, tri++) {
        const w = Math.max(wt[i], wt[i + 1], wt[i + 2]);
        if (w === 0) continue;
        any = true;
        const ux = pos[j + 3] - pos[j], uy = pos[j + 4] - pos[j + 1], uz = pos[j + 5] - pos[j + 2];
        const vx = pos[j + 6] - pos[j], vy = pos[j + 7] - pos[j + 1], vz = pos[j + 8] - pos[j + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len > 1e-9) {
          nx /= len; ny /= len; nz /= len;
          for (let k = 0; k < 9; k += 3) { nor[j + k] = nx; nor[j + k + 1] = ny; nor[j + k + 2] = nz; }
        }
        if (!col) continue;
        let dm = 0;
        for (let k = 0; k < 9; k += 3) dm = Math.max(dm, Math.hypot(pos[j + k] - rest[j + k], pos[j + k + 1] - rest[j + k + 1], pos[j + k + 2] - rest[j + k + 2]));
        const h = hash2(tri, 17, 91);
        let r = baseCol[j], g = baseCol[j + 1], b = baseCol[j + 2];
        if (kind[i] === 1) {
          if (s * w > 0.09 || dm > 0.05) cracked[tri] = 1;
          if (cracked[tri]) { const a = 0.3 + 0.25 * h; r += (SHATTER.r - r) * a; g += (SHATTER.g - g) * a; b += (SHATTER.b - b) * a; }
        } else {
          const lvl = dm < 0.05 ? 0 : dm < 0.14 ? 1 : dm < 0.28 ? 2 : 3;
          if (lvl >= 3 && h < 0.1) { const a = 0.6; r += (METAL.r - r) * a; g += (METAL.g - g) * a; b += (METAL.b - b) * a; }
          else { const a = [0, 0.07, 0.15, 0.24][lvl] * (0.8 + 0.4 * h); r += (SCUFF.r - r) * a; g += (SCUFF.g - g) * a; b += (SCUFF.b - b) * a; }
        }
        for (let k = 0; k < 9; k += 3) { col[j + k] = r; col[j + k + 1] = g; col[j + k + 2] = b; }
      }
      if (any) {
        l.geo.attributes.position.needsUpdate = true;
        l.geo.attributes.normal.needsUpdate = true;
        if (col) l.geo.attributes.color.needsUpdate = true;
      }
    }

    // zone bookkeeping (drives smoke, handling, score...)
    const dzf = L / 2 - Math.abs(p.z), dxf = W / 2 - Math.abs(p.x);
    const zone = dzf < dxf ? (p.z > 0 ? 'front' : 'rear') : (p.x > 0 ? 'left' : 'right');
    zones[zone] = Math.min(1, zones[zone] + s / 0.55 * 0.6);
    ctrl.impacts++;
    ctrl.lastMs = performance.now() - t0;
    fx?.chips(ctrl, p, d, s);
    return zone;
  };

  const _v = new THREE.Vector3(), _d = new THREE.Vector3(), _q = new THREE.Quaternion();
  /**
   * Impact from a collision in world space.
   * point: contact point, normal: unit direction pushing INTO this car (obstacle -> car),
   * speed: closing speed along the normal in m/s.
   */
  ctrl.impactWorld = function (point, normal, speed) {
    car.updateMatrixWorld();
    _v.copy(point); car.worldToLocal(_v);
    _d.copy(normal).applyQuaternion(car.getWorldQuaternion(_q).invert()); _d.y = 0; _d.normalize();
    _v.x = clamp(_v.x, -W / 2, W / 2); _v.z = clamp(_v.z, -L / 2, L / 2); _v.y = clamp(_v.y, 0.3, 0.9);
    return ctrl.impact(_v, _d, speedToDepth(speed));
  };

  ctrl.repair = function () {
    for (const l of layers) {
      l.pos.set(l.rest); l.nor.set(l.restNor); l.cracked.fill(0);
      l.geo.attributes.position.needsUpdate = true; l.geo.attributes.normal.needsUpdate = true;
      if (l.col) { l.col.set(l.baseCol); l.geo.attributes.color.needsUpdate = true; }
    }
    for (const p of parts) { p.detached = false; p.off[0] = p.off[1] = p.off[2] = 0; }
    zones.front = zones.rear = zones.left = zones.right = 0;
    ctrl.impacts = 0;
  };

  /** Optional gameplay hooks derived from zone damage. */
  ctrl.handling = () => ({
    topSpeed: 1 - 0.35 * zones.front - 0.1 * zones.rear,       // multiply MAXV
    accel: 1 - 0.4 * zones.front,
    steerPull: 0.12 * (zones.left - zones.right),               // add to steering input
    grip: 1 - 0.25 * Math.max(zones.left, zones.right),
  });

  car.userData.damage = ctrl;
  return ctrl;
}

/** Closing speed (m/s) -> dent depth (m). Below ~7 km/h nothing happens. */
export function speedToDepth(speed) {
  return clamp((speed - 2) * 0.03, 0, 0.55);
}

/* ---------- debris + smoke ---------- */
export class DamageFX {
  constructor(scene, { maxDebris = 70, maxPuffs = 40 } = {}) {
    this.scene = scene; this.maxDebris = maxDebris; this.maxPuffs = maxPuffs;
    this.debris = []; this.puffs = [];
    this.chipGeo = [new THREE.BoxGeometry(0.16, 0.05, 0.11), new THREE.BoxGeometry(0.09, 0.04, 0.2), new THREE.TetrahedronGeometry(0.1)];
    this.puffGeo = new THREE.IcosahedronGeometry(0.5, 0);
    this.mats = new Map();
    this.r = Math.random;
  }
  mat(hex) {
    let m = this.mats.get(hex);
    if (!m) this.mats.set(hex, m = new THREE.MeshLambertMaterial({ color: hex, flatShading: true }));
    return m;
  }
  _spawn(mesh, ctrl, local, d, s, kick) {
    const car = ctrl.car, r = this.r;
    mesh.position.copy(local); car.localToWorld(mesh.position);
    mesh.quaternion.copy(car.quaternion);
    mesh.castShadow = true; mesh.receiveShadow = true;
    this.scene.add(mesh);
    // thrown back out of the dent, with some sideways scatter
    const out = new THREE.Vector3(-d.x + (r() - 0.5) * 1.6, 0, -d.z + (r() - 0.5) * 1.6).applyQuaternion(car.quaternion).multiplyScalar(kick * (0.5 + r()));
    const cv = car.userData.vel;
    if (cv) { out.x += cv.x * 0.5; out.z += cv.z * 0.5; }
    this.debris.push({ mesh, v: out.setY(1.5 + r() * 3 * Math.min(1, s * 3)), spin: new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).multiplyScalar(14), life: 14, rest: false });
    while (this.debris.length > this.maxDebris) this.scene.remove(this.debris.shift().mesh);
  }
  /** A real part (mirror, lamp, grille, plate) breaks off and tumbles away. */
  debrisFromPart(ctrl, part, d, s) {
    const l = part.layer, g = new THREE.BufferGeometry();
    const pos = l.rest.slice(part.start * 3, (part.start + part.count) * 3);
    for (let i = 0; i < pos.length; i += 3) { pos[i] -= part.center[0]; pos[i + 1] -= part.center[1]; pos[i + 2] -= part.center[2]; }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(l.restNor.slice(part.start * 3, (part.start + part.count) * 3), 3));
    const mesh = new THREE.Mesh(g, part.mtl ? this.mat(new THREE.Color().copy(part.mtl.color).multiplyScalar(0.55).getHex()) : this.mat(part.color));
    mesh.userData.own = true;
    const c = new THREE.Vector3(part.center[0] + part.off[0], part.center[1] + part.off[1], part.center[2] + part.off[2]);
    this._spawn(mesh, ctrl, c, d, s, 5);
  }
  /** Small paint / glass chips at the contact point. */
  chips(ctrl, p, d, s) {
    const n = Math.round(s * 16), r = this.r;
    const paint = ctrl.parts.find((q) => !q.rigid && q.color !== GLASS && q.size[1] > 0.4)?.color ?? 0x888888;
    for (let i = 0; i < n; i++) {
      const hex = r() < 0.6 ? paint : r() < 0.5 ? 0x2b2e38 : 0xbfd0dc;
      const mesh = new THREE.Mesh(this.chipGeo[(r() * 3) | 0], this.mat(hex));
      mesh.scale.setScalar(0.7 + r() * 0.9);
      this._spawn(mesh, ctrl, new THREE.Vector3(p.x + (r() - 0.5) * 0.8, 0.5 + r() * 0.3, p.z + (r() - 0.5) * 0.8), d, s, 2.5 + s * 9);
    }
  }
  /** Call every frame. cars: iterable of damage controllers (for engine smoke). */
  update(dt, ctrls = []) {
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const o = this.debris[i], m = o.mesh;
      o.life -= dt;
      if (!o.rest) {
        o.v.y -= 18 * dt;
        m.position.addScaledVector(o.v, dt);
        m.rotation.x += o.spin.x * dt; m.rotation.y += o.spin.y * dt; m.rotation.z += o.spin.z * dt;
        if (m.position.y < 0.05) {
          m.position.y = 0.05;
          if (Math.abs(o.v.y) < 1.2) { o.rest = true; m.rotation.x = 0; m.rotation.z = 0; }
          else { o.v.y *= -0.35; o.v.x *= 0.6; o.v.z *= 0.6; o.spin.multiplyScalar(0.6); }
        }
      }
      if (o.life < 1) m.scale.multiplyScalar(Math.max(0, 1 - dt * 3));
      if (o.life <= 0) { this.scene.remove(m); if (m.userData.own) m.geometry.dispose(); this.debris.splice(i, 1); }
    }
    for (const c of ctrls) {
      if (c.zones.front < 0.75) continue;
      c._smoke = (c._smoke || 0) - dt;
      if (c._smoke > 0) continue;
      c._smoke = 0.22 - 0.1 * c.zones.front;
      const m = new THREE.Mesh(this.puffGeo, new THREE.MeshLambertMaterial({ color: c.zones.front > 0.95 ? 0x6f7380 : 0xd9dce3, flatShading: true, transparent: true, opacity: 0.8, depthWrite: false }));
      m.position.set((this.r() - 0.5) * 0.5, 0.95, c.car.userData.length / 2 - 1.0); c.car.localToWorld(m.position);
      m.rotation.set(this.r() * 6, this.r() * 6, 0);
      m.scale.setScalar(0.35);
      this.scene.add(m);
      this.puffs.push({ mesh: m, age: 0 });
      while (this.puffs.length > this.maxPuffs) { const p = this.puffs.shift(); this.scene.remove(p.mesh); p.mesh.material.dispose(); }
    }
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i], m = p.mesh;
      p.age += dt;
      const k = p.age / 1.8;
      m.position.y += 1.3 * dt; m.position.x += 0.5 * dt; m.position.z -= 0.25 * dt;
      m.scale.setScalar(0.35 + k * 0.9);
      m.material.opacity = 0.8 * (1 - k) ** 1.5;
      if (k >= 1) { this.scene.remove(m); m.material.dispose(); this.puffs.splice(i, 1); }
    }
  }
  clear() {
    for (const o of this.debris) this.scene.remove(o.mesh);
    for (const p of this.puffs) { this.scene.remove(p.mesh); p.mesh.material.dispose(); }
    this.debris.length = 0; this.puffs.length = 0;
  }
}
