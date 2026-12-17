// Procedural low-poly models for the top-down taxi game.
// Conventions: meters, Y up, model origin at ground level, vehicles/people face +Z.
import * as THREE from 'three';

/* ------------------------------------------------------------------ */
/* Palette                                                             */
/* ------------------------------------------------------------------ */
export const PALETTE = {
  asphalt: 0x474c5c, sidewalk: 0xe4dccb, grass: 0xa9cf8b, paint: 0xf5ecd7,
  coral: 0xe8735a, teal: 0x4fb3bf, mustard: 0xf2b84b, navy: 0x3e4a6b,
  white: 0xf4f1ea, lavender: 0x8e86c9, red: 0xd9534f, sage: 0x7fae8e,
  taxi: 0xffc93c, glass: 0x33415a, dark: 0x2b2e38, tire: 0x22242c,
  stone: 0xd9d3c7, wood: 0xb98a5e, trunk: 0x8a6a4f, water: 0x62c4d6,
  hedge: 0x6aa56b, lot: 0x585d6e,
};
const P = PALETTE;

export const CAR_COLORS = [
  0xe8735a, // coral
  0x4fb3bf, // teal
  0x3e4a6b, // navy
  0xf4f1ea, // off-white
  0x8e86c9, // lavender
  0xd9534f, // red
  0x7fae8e, // sage
  0x9aa3b5, // silver-blue
];

const HOUSE_WALLS = [0xf4f1ea, 0xf0dfc0, 0xf3c9b5, 0xc6e3df, 0xf6dc9c, 0xd6d1ee, 0xcfe3cf];
const HOUSE_ROOFS = [0xe8735a, 0x3e4a6b, 0x4fb3bf, 0xc8644e, 0x6b7391, 0x7fae8e, 0x8e86c9];
const SHIRTS = [0xe8735a, 0x4fb3bf, 0xf2b84b, 0x8e86c9, 0xd9534f, 0x7fae8e, 0xf4f1ea, 0x3e4a6b, 0xf29fb0, 0x6fa8dc];
const PANTS = [0x3e4a6b, 0x55607d, 0x8a7a66, 0x2f3440, 0x6c7a89, 0xc9b79c];
const SKINS = [0xf6d3b3, 0xe9b98f, 0xc98f62, 0x9c6a43, 0x6e4a2f];
const HAIRS = [0x2b2622, 0x4a3426, 0x7a5230, 0xc89b4f, 0xd9d2c5, 0x8f3f2c, 0x1d1d22];

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
const _mats = new Map();
/** Cached, shared Lambert material by color. */
export function mat(hex, flat = false) {
  const key = hex * 2 + (flat ? 1 : 0);
  let m = _mats.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color: hex, flatShading: flat });
    _mats.set(key, m);
  }
  return m;
}
const _emats = new Map();
function emat(hex, emissive, intensity = 1) {
  const key = hex + ':' + emissive + ':' + intensity;
  let m = _emats.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color: hex, emissive, emissiveIntensity: intensity });
    _emats.set(key, m);
  }
  return m;
}

const _c = new THREE.Color(), _c2 = new THREE.Color();
function mix(a, b, t) { return _c.setHex(a).lerp(_c2.setHex(b), t).getHex(); }
const lighten = (hex, t) => mix(hex, 0xffffff, t);
const darken = (hex, t) => mix(hex, 0x1c1f2a, t);

function rng(seed) {
  let s = (seed === undefined || seed === null) ? (Math.random() * 2 ** 32) >>> 0 : (Math.imul(seed | 0, 2654435761) ^ 0x9e3779b9) >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (arr, r = Math.random) => arr[Math.floor(r() * arr.length) % arr.length];

// Geometry sharing: only used for dynamic models (cars, pedestrians, signals)
// so that static scenery geometry can be safely transformed/merged by the game.
let _share = false;
const _geos = new Map();
function geo(key, make) {
  if (!_share) return make();
  let g = _geos.get(key);
  if (!g) { g = make(); _geos.set(key, g); }
  return g;
}
const boxGeo = (w, h, d) => geo(`b${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d));
const cylGeo = (rt, rb, h, seg) => geo(`c${rt}|${rb}|${h}|${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg));

function add(parent, geometry, material, x = 0, y = 0, z = 0, flat = false) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  m.castShadow = !flat;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}
/** Box with its bottom at y. */
function B(parent, w, h, d, color, x = 0, y = 0, z = 0, flat = false) {
  return add(parent, boxGeo(w, h, d), typeof color === 'number' ? mat(color) : color, x, y + h / 2, z, flat);
}
/** Vertical cylinder with its bottom at y. */
function C(parent, rt, rb, h, seg, color, x = 0, y = 0, z = 0, flat = false) {
  return add(parent, cylGeo(rt, rb, h, seg), typeof color === 'number' ? mat(color, seg <= 8) : color, x, y + h / 2, z, flat);
}

/** Box frustum: bottom wb x db, top wt x dt (top shifted by zTop), bottom at y=0. */
function taperGeo(wb, db, wt, dt, h, zTop = 0) {
  return geo(`t${wb}|${db}|${wt}|${dt}|${h}|${zTop}`, () => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const top = p.getY(i) > 0;
      p.setXYZ(i, p.getX(i) * (top ? wt : wb), top ? h : 0, p.getZ(i) * (top ? dt : db) + (top ? zTop : 0));
    }
    g.computeVertexNormals();
    return g;
  });
}

/** Rounded rectangle slab in XZ (w along X, d along Z), bottom at y=0, with a soft bevel. */
function slabGeo(w, d, h, r, bevel = 0, seg = 3) {
  return geo(`s${w}|${d}|${h}|${r}|${bevel}|${seg}`, () => {
    r = Math.min(r, w / 2 - 0.001, d / 2 - 0.001);
    const x = w / 2, y = d / 2;
    const pts = [];
    [[x - r, -y + r, -0.5], [x - r, y - r, 0], [-x + r, y - r, 0.5], [-x + r, -y + r, 1]].forEach(([cx, cy, a0]) => {
      for (let i = 0; i <= seg; i++) { const a = (a0 + (i / seg) * 0.5) * Math.PI; pts.push(new THREE.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r)); }
    });
    const s = new THREE.Shape(pts);
    const g = new THREE.ExtrudeGeometry(s, {
      depth: h - 2 * bevel, curveSegments: 1, bevelEnabled: bevel > 0,
      bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 1,
    });
    g.rotateX(-Math.PI / 2);
    g.translate(0, bevel, 0);
    return g;
  });
}

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
const css = (hex) => '#' + hex.toString(16).padStart(6, '0');
const _texMats = new Map();
function texMat(key, make) {
  let m = _texMats.get(key);
  if (!m) { m = make(); _texMats.set(key, m); }
  return m;
}
function textMat(text, fg, bg, w = 512, h = 128, font = 'bold 100px "Arial Black", Arial, Helvetica, sans-serif', spacing = 0) {
  return texMat(`txt:${text}:${fg}:${bg}:${w}:${h}`, () => new THREE.MeshLambertMaterial({
    map: canvasTex(w, h, (c) => {
      c.fillStyle = css(bg); c.fillRect(0, 0, w, h);
      c.fillStyle = css(fg); c.font = font; c.textAlign = 'center'; c.textBaseline = 'middle';
      if (spacing && 'letterSpacing' in c) c.letterSpacing = spacing + 'px';
      c.fillText(text, w / 2 + spacing / 2, h / 2 + h * 0.04);
    }),
  }));
}
/** Flat plane lying on the ground plane; texture "up" points to -Z (or +Z if flip). */
function flatPlane(parent, w, d, material, x, y, z, flip = false) {
  const g = new THREE.PlaneGeometry(w, d);
  g.rotateX(-Math.PI / 2);
  if (flip) g.rotateY(Math.PI);
  const m = add(parent, g, material, x, y, z, true);
  return m;
}

/* ------------------------------------------------------------------ */
/* Cars                                                                */
/* ------------------------------------------------------------------ */
const CAR_W = 1.9;
const CAR_SPECS = {
  sedan: { L: 4.6, bodyH: 0.55, cabH: 0.48, cabZ: -0.3, cabL: 2.7, sF: 0.75, sR: 0.65 },
  hatch: { L: 4.2, bodyH: 0.58, cabH: 0.5, cabZ: -0.5, cabL: 2.75, sF: 0.75, sR: 0.32 },
  van: { L: 4.8, bodyH: 0.8, cabH: 0.75, cabZ: -0.32, cabL: 3.95, sF: 0.62, sR: 0.12 },
  pickup: { L: 4.8, bodyH: 0.6, cabH: 0.5, cabZ: 0.2, cabL: 1.95, sF: 0.6, sR: 0.16 },
};
const CAR_TYPES = Object.keys(CAR_SPECS);

function buildCar(color, type, taxi) {
  const s = CAR_SPECS[type] || CAR_SPECS.sedan;
  const g = new THREE.Group();
  const W = CAR_W, L = s.L, y0 = 0.3, yB = y0 + s.bodyH;
  const body = mat(color), roofC = mat(lighten(color, taxi ? 0.12 : 0.1));
  _share = true;

  // chassis shadow line + wheels
  B(g, W - 0.14, 0.22, L - 0.16, P.dark, 0, 0.16, 0);
  const wg = geo('wheel', () => { const c = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 8); c.rotateZ(Math.PI / 2); return c; });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(g, wg, mat(P.tire), sx * (W / 2 - 0.09), 0.34, sz * (L / 2 - 0.85));

  // lower body
  add(g, slabGeo(W, L, s.bodyH, 0.38, 0.08), body, 0, y0, 0);

  // cabin (glass frustum) + roof
  const topL = s.cabL - s.sF - s.sR, zTop = (s.sR - s.sF) / 2;
  add(g, taperGeo(W - 0.14, s.cabL, W - 0.4, topL, s.cabH, zTop), mat(P.glass), 0, yB, s.cabZ);
  add(g, slabGeo(W - 0.32, topL + 0.14, 0.08, 0.22, 0.03), roofC, 0, yB + s.cabH - 0.01, s.cabZ + zTop);
  // body-colored pillars between side windows
  if (type !== 'pickup') {
    const pz = s.cabZ + zTop + (type === 'van' ? 0.75 : 0.05);
    add(g, taperGeo(W - 0.12, 0.16, W - 0.38, 0.16, s.cabH, 0), body, 0, yB, pz);
    if (type === 'van') add(g, taperGeo(W - 0.12, 1.6, W - 0.38, 1.6, s.cabH, 0), body, 0, yB, s.cabZ + zTop - 0.9);
  }

  // mirrors
  const mz = s.cabZ + s.cabL / 2 - 0.3;
  for (const sx of [-1, 1]) B(g, 0.16, 0.1, 0.2, body, sx * (W / 2 + 0.02), yB - 0.02, mz);

  // lights: sit on the body shoulder so they read from above
  const head = emat(0xfff3cf, 0x8a7a4a);
  const tail = new THREE.MeshLambertMaterial({ color: 0xa82f2a, emissive: 0x220000 });
  for (const sx of [-1, 1]) {
    B(g, 0.4, 0.18, 0.16, head, sx * 0.6, yB - 0.15, L / 2 - 0.12);
    B(g, 0.5, 0.18, 0.15, tail, sx * 0.56, yB - 0.15, -L / 2 + 0.11);
  }
  // grille + rear plate strip
  B(g, 0.7, 0.16, 0.06, P.dark, 0, y0 + 0.1, L / 2 - 0.02);
  B(g, 0.5, 0.14, 0.06, P.white, 0, y0 + 0.14, -L / 2 + 0.02);

  if (type === 'pickup') {
    const z1 = s.cabZ - s.cabL / 2 - 0.06, z0 = -L / 2 + 0.14, bl = z1 - z0, zc = (z0 + z1) / 2;
    B(g, W - 0.34, 0.03, bl, P.dark, 0, yB, zc);
    for (const sx of [-1, 1]) B(g, 0.12, 0.14, bl + 0.1, body, sx * (W / 2 - 0.13), yB - 0.01, zc);
    B(g, W - 0.2, 0.14, 0.12, body, 0, yB - 0.01, z0);
    B(g, W - 0.5, 0.2, 0.5, pick([P.wood, 0xd9c9a8, P.sage]), 0, yB + 0.03, zc + bl / 2 - 0.4); // cargo crate
  }
  if (type === 'van') {
    for (const dz of [-1.1, -0.2, 0.7]) B(g, W - 0.6, 0.035, 0.1, mat(lighten(color, 0.32)), 0, yB + s.cabH + 0.06, s.cabZ + zTop + dz);
  }
  if (type === 'sedan' && !taxi) B(g, W - 0.9, 0.03, 0.08, mat(darken(color, 0.18)), 0, yB - 0.005, L / 2 - 1.0);

  if (taxi) {
    const roofY = yB + s.cabH + 0.07, rz = s.cabZ + zTop;
    // checker bands: across hood/trunk and along the doors
    const chk = texMat('checker', () => new THREE.MeshLambertMaterial({
      map: canvasTex(256, 32, (c, w, h) => {
        c.fillStyle = '#f4f1ea'; c.fillRect(0, 0, w, h);
        c.fillStyle = '#2b2e38';
        for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) if ((i + j) % 2 === 0) c.fillRect(i * 16, j * 16, 16, 16);
      }),
    }));
    flatPlane(g, W - 0.5, 0.26, chk, 0, yB + 0.006, s.cabZ + s.cabL / 2 + 0.24);
    flatPlane(g, W - 0.5, 0.26, chk, 0, yB + 0.006, s.cabZ - s.cabL / 2 - 0.22);
    for (const sx of [-1, 1]) {
      const pg = new THREE.PlaneGeometry(2.6, 0.22);
      pg.rotateY(sx * Math.PI / 2);
      add(g, pg, chk, sx * (W / 2 + 0.006), y0 + 0.3, s.cabZ);
    }
    // roof sign: a small light box across the roof, TAXI on its front and back
    // faces (for people on the street), slanted so a sliver shows from above
    const sw = 1.0, sdB = 0.5, sdT = 0.12, sh = 0.32, base = roofY + 0.05;
    B(g, sw + 0.1, 0.06, sdB + 0.08, P.dark, 0, roofY, rz); // mount
    const glow = new THREE.MeshLambertMaterial({ color: 0xfff1c9, emissive: 0x010101 });
    add(g, taperGeo(sw, sdB, sw - 0.06, sdT, sh), glow, 0, base, rz);
    const tex = textMat('TAXI', P.dark, 0xfff6dc, 256, 96, 'bold 84px Arial, Helvetica, sans-serif', 4).map;
    const face = new THREE.MeshLambertMaterial({ map: tex, emissiveMap: tex, emissive: 0x000000 });
    const off = (sdB - sdT) / 2, tilt = Math.atan2(off, sh), fl = Math.hypot(off, sh);
    for (const side of [1, -1]) {
      const pg = new THREE.PlaneGeometry(sw - 0.08, fl * 0.92);
      pg.rotateX(-tilt);
      if (side < 0) pg.rotateY(Math.PI);
      add(g, pg, face, 0, base + sh / 2, rz + side * ((sdB + sdT) / 4 + 0.008));
    }
    g.userData.setVacant = (on) => {
      g.userData.vacant = on;
      glow.color.setHex(on ? 0xfff1c9 : 0xd8d2c2);
      glow.emissive.setHex(on ? 0xffd27a : 0x010101);
      glow.emissiveIntensity = on ? 0.85 : 1;
      face.emissive.setHex(on ? 0xffe2a0 : 0x000000);
    };
    g.userData.setVacant(true);
  }
  _share = false;

  g.userData.setBrake = (on) => {
    tail.color.setHex(on ? 0xc03a30 : 0xa82f2a);
    tail.emissive.setHex(on ? 0xff2412 : 0x220000);
  };
  g.userData.type = taxi ? 'taxi' : type;
  g.userData.length = L;
  g.userData.width = W;
  g.userData.height = yB + s.cabH + 0.07;
  g.userData.radius = Math.hypot(L, W) / 2;
  return g;
}

export function createCar({ color, type } = {}) {
  if (!CAR_SPECS[type]) type = pick(CAR_TYPES);
  if (color === undefined) color = pick(CAR_COLORS);
  return buildCar(color, type, false);
}

export function createTaxi() {
  return buildCar(P.taxi, 'sedan', true);
}

/* ------------------------------------------------------------------ */
/* Pedestrian                                                          */
/* ------------------------------------------------------------------ */
export function createPedestrian({ shirt, pants, skin, hair } = {}) {
  shirt ??= pick(SHIRTS); pants ??= pick(PANTS); skin ??= pick(SKINS); hair ??= pick(HAIRS);
  const g = new THREE.Group(), body = new THREE.Group();
  g.add(body);
  _share = true;
  const limb = (x, y, parts) => {
    const pv = new THREE.Group();
    pv.position.set(x, y, 0);
    for (const [w, h, d, col, py, pz] of parts) B(pv, w, h, d, col, 0, py, pz || 0);
    body.add(pv);
    return pv;
  };
  const legParts = [[0.2, 0.74, 0.22, pants, -0.74, 0], [0.2, 0.09, 0.32, P.dark, -0.83, 0.05]];
  const legL = limb(0.12, 0.83, legParts), legR = limb(-0.12, 0.83, legParts);
  add(body, taperGeo(0.44, 0.27, 0.6, 0.32, 0.62, 0), mat(shirt), 0, 0.8, 0);
  const armParts = [[0.15, 0.4, 0.17, shirt, -0.4, 0], [0.13, 0.24, 0.15, skin, -0.64, 0]];
  const armL = limb(0.37, 1.4, armParts), armR = limb(-0.37, 1.4, armParts);
  const head = geo('head', () => new THREE.SphereGeometry(0.22, 8, 6));
  add(body, head, mat(skin), 0, 1.56, 0.01);
  const hairG = geo('hair', () => new THREE.SphereGeometry(0.24, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.56));
  const hm = add(body, hairG, mat(hair), 0, 1.575, -0.04);
  hm.rotation.x = -0.28;
  _share = false;

  g.userData.animate = (phase) => {
    const s = Math.sin(phase);
    legL.rotation.x = -s * 0.46; legR.rotation.x = s * 0.46;
    armL.rotation.x = s * 0.42; armR.rotation.x = -s * 0.42;
    body.position.y = Math.abs(Math.cos(phase)) * 0.035 - 0.02;
    body.rotation.y = s * 0.06;
  };
  /** Hailing a taxi: right arm up, waving. t = time in seconds. */
  g.userData.wave = (t) => {
    legL.rotation.x = legR.rotation.x = 0; armL.rotation.x = armR.rotation.x = 0;
    armL.rotation.z = 0;
    // right arm stretched up and forward (towards the taxi), waving side to side:
    // reads as a pointing arm from the top-down camera
    armR.rotation.x = -2.1;
    armR.rotation.z = -0.35 + Math.sin(t * 9) * 0.45;
    body.position.y = -0.02 + Math.abs(Math.sin(t * 4.5)) * 0.03;
    body.rotation.y = 0;
  };
  const baseAnimate = g.userData.animate;
  g.userData.animate = (phase) => { armR.rotation.z = 0; armL.rotation.z = 0; baseAnimate(phase); };
  g.userData.animate(0);
  g.userData.radius = 0.4;
  g.userData.height = 1.78;
  return g;
}

/* ------------------------------------------------------------------ */
/* Houses                                                              */
/* ------------------------------------------------------------------ */
const FLOOR_H = 3.0;

/** Roof with ridge along X. len along X, span along Z. hip = ridge inset from each end (0 = gable). */
function roofGeo(len, span, h, hip = 0, ends = false) {
  const x = len / 2, z = span / 2, rx = Math.max(0, x - hip);
  const A = [-x, 0, -z], Bv = [x, 0, -z], Cv = [x, 0, z], D = [-x, 0, z], R1 = [-rx, h, 0], R2 = [rx, h, 0];
  const t = [D, Cv, R2, D, R2, R1, Bv, A, R1, Bv, R1, R2];
  if (hip > 0 || ends === true) t.push(Cv, Bv, R2);
  if (hip > 0 || ends) t.push(A, D, R1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(t.flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** Complete pitched roof unit (ridge along local X), base at y=0. Returns group. */
function pitchedRoof(len, span, eave, pitch, hip, roofColor, wallColor, r, extras = true, ends = true) {
  const u = new THREE.Group();
  const h = (span / 2) * pitch;
  B(u, len, 0.16, span, P.white, 0, 0, 0); // fascia / eave board
  add(u, roofGeo(len - 0.3, span - 0.3, h, hip), mat(roofColor, true), 0, 0.16, 0);
  if (!hip) {
    const s2 = span - 2 * eave;
    add(u, roofGeo(len - 2 * eave, s2, (s2 / 2) * pitch - 0.02, 0, ends), mat(wallColor, true), 0, 0.16, 0);
  }
  const ridgeLen = len - 2 * hip;
  if (ridgeLen > 0.6) B(u, ridgeLen + (hip ? 0.2 : -0.3), 0.14, 0.42, lighten(roofColor, 0.3), 0, 0.16 + h - 0.08, 0);
  if (extras) {
    const ang = Math.atan(pitch);
    const slopeY = (z) => 0.16 + h * (1 - Math.abs(z) / (span / 2));
    // chimney
    const cx = (r() < 0.5 ? -1 : 1) * Math.min(ridgeLen / 2 - 0.4, len * 0.24) * (ridgeLen > 1.6 ? 1 : 0);
    const cz = -span * 0.17;
    const ch = slopeY(cz) + 0.95;
    B(u, 0.75, ch, 0.75, 0xcdb9a3, cx, 0, cz);
    B(u, 0.98, 0.14, 0.98, P.white, cx, ch, cz);
    B(u, 0.5, 0.06, 0.5, P.dark, cx, ch + 0.14, cz);
    // roof windows on the front slope
    if (r() < 0.75 && ridgeLen > 3) {
      const n = extras.winX !== undefined ? 1 : (r() < 0.5 ? 1 : 2), zz = span * 0.24;
      for (let i = 0; i < n; i++) {
        const px = extras.winX !== undefined ? extras.winX : (n === 1 ? -cx * 0.8 : (i ? 1 : -1) * ridgeLen * 0.25);
        const fr = B(u, 1.25, 0.08, 1.0, P.white, px, slopeY(zz) - 0.03, zz);
        fr.rotation.x = ang;
        const gl = B(u, 1.0, 0.1, 0.76, 0x8fc7d8, px, slopeY(zz) - 0.03, zz);
        gl.rotation.x = ang;
      }
    }
  }
  u.userData.h = h + 0.16;
  return u;
}

function windowsOnWall(g, cx, cz, wallLen, ny, floors, r, { door = false, doorColor = P.navy, y0 = 0 } = {}) {
  // ny: rotation.y of the wall's outward normal relative to +Z
  const n = Math.max(1, Math.floor((wallLen - 0.6) / 2.7));
  const step = wallLen / n;
  const dx = Math.cos(ny), dz = -Math.sin(ny); // wall tangent
  const nx = Math.sin(ny), nz = Math.cos(ny); // wall normal
  const doorIdx = door ? Math.floor(n / 2) : -1;
  for (let f = 0; f < floors; f++) {
    for (let i = 0; i < n; i++) {
      const t = -wallLen / 2 + step * (i + 0.5);
      const px = cx + dx * t, pz = cz + dz * t;
      if (f === 0 && i === doorIdx) {
        const d1 = B(g, 1.3, 2.3, 0.1, P.white, px + nx * 0.02, y0, pz + nz * 0.02); d1.rotation.y = ny;
        const d2 = B(g, 1.0, 2.1, 0.1, doorColor, px + nx * 0.06, y0, pz + nz * 0.06); d2.rotation.y = ny;
        const aw = B(g, 1.9, 0.12, 0.5, doorColor, px + nx * 0.2, y0 + 2.45, pz + nz * 0.2); aw.rotation.y = ny;
        const st = B(g, 1.8, 0.16, 0.5, P.stone, px + nx * 0.22, y0, pz + nz * 0.22); st.rotation.y = ny;
        continue;
      }
      const wy = y0 + f * FLOOR_H + 1.0;
      const fr = B(g, 1.3, 1.45, 0.08, P.white, px + nx * 0.01, wy - 0.07, pz + nz * 0.01); fr.rotation.y = ny;
      const pg = new THREE.PlaneGeometry(1.06, 1.2);
      const gl = add(g, pg, mat(P.glass), px + nx * 0.062, wy + 0.65, pz + nz * 0.062);
      gl.rotation.y = ny;
    }
  }
}
function windowsAround(g, cx, cz, w, d, floors, r, frontDoor, doorColor, y0 = 0) {
  windowsOnWall(g, cx, cz + d / 2, w, 0, floors, r, { door: frontDoor, doorColor, y0 });
  windowsOnWall(g, cx, cz - d / 2, w, Math.PI, floors, r, { y0 });
  windowsOnWall(g, cx + w / 2, cz, d, Math.PI / 2, floors, r, { y0 });
  windowsOnWall(g, cx - w / 2, cz, d, -Math.PI / 2, floors, r, { y0 });
}

function rooftopClutter(g, r, x0, x1, z0, z1, y, accent, opts = {}) {
  // Scatter rooftop items on a grid of cells so nothing overlaps.
  const cell = 3.2, nx = Math.max(1, Math.floor((x1 - x0) / cell)), nz = Math.max(1, Math.floor((z1 - z0) / cell));
  const sx = (x1 - x0) / nx, sz = (z1 - z0) / nz;
  const cells = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) cells.push([x0 + sx * (i + 0.5), z0 + sz * (j + 0.5)]);
  for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
  const items = opts.items || ['hut', 'tank', 'ac', 'ac', 'sky', 'sky', 'solar', 'vent', 'garden', 'ac', 'vent', 'sky'];
  const count = Math.min(cells.length, Math.max(3, Math.round(cells.length * (opts.density ?? 0.62))));
  for (let k = 0; k < count; k++) {
    const [x, z] = cells[k], it = items[k % items.length];
    if (it === 'hut') {
      B(g, 2.4, 2.3, 2.6, P.white, x, y, z);
      B(g, 2.8, 0.18, 3.0, accent, x, y + 2.3, z);
      B(g, 0.9, 1.8, 0.08, P.navy, x, y, z + 1.32);
    } else if (it === 'tank') {
      for (const a of [-1, 1]) for (const b of [-1, 1]) B(g, 0.14, 0.8, 0.14, P.dark, x + a * 0.6, y, z + b * 0.6);
      C(g, 1.0, 1.0, 1.5, 10, P.wood, x, y + 0.8, z);
      C(g, 0.12, 1.12, 0.6, 10, darken(P.wood, 0.25), x, y + 2.3, z);
    } else if (it === 'ac') {
      const w = 1.5 + r() * 0.5;
      B(g, w, 0.8, 1.3, 0xd5d3cd, x, y + 0.12, z);
      B(g, w - 0.2, 0.12, 1.1, P.dark, x, y, z);
      C(g, 0.44, 0.44, 0.05, 12, 0x6c7384, x, y + 0.92, z);
      C(g, 0.12, 0.12, 0.07, 6, 0xd5d3cd, x, y + 0.92, z);
    } else if (it === 'sky') {
      B(g, 1.9, 0.3, 1.5, P.white, x, y, z);
      B(g, 1.55, 0.34, 1.15, 0x9fd6e2, x, y, z);
      B(g, 0.08, 0.36, 1.2, P.white, x, y, z);
    } else if (it === 'solar') {
      for (const dz of [-0.75, 0.75]) {
        const p = B(g, 2.4, 0.08, 1.15, 0x34466e, x, y + 0.34, z + dz);
        p.rotation.x = 0.32;
        B(g, 2.2, 0.3, 0.1, P.dark, x, y, z + dz - 0.4);
      }
    } else if (it === 'vent') {
      C(g, 0.26, 0.26, 0.7, 8, 0xc9c6bf, x - 0.5, y, z);
      C(g, 0.42, 0.42, 0.1, 8, 0x8a8f9c, x - 0.5, y + 0.7, z);
      C(g, 0.2, 0.2, 0.5, 8, 0xc9c6bf, x + 0.5, y, z + 0.4);
      C(g, 0.32, 0.32, 0.08, 8, 0x8a8f9c, x + 0.5, y + 0.5, z + 0.4);
    } else if (it === 'garden') {
      B(g, 2.5, 0.3, 2.2, P.wood, x, y, z);
      B(g, 2.2, 0.34, 1.9, P.grass, x, y, z);
      bush(g, x - 0.5, y + 0.3, z - 0.3, 0.55, P.hedge);
      bush(g, x + 0.5, y + 0.3, z + 0.35, 0.45, 0x8cc16c);
    }
  }
}

function bush(g, x, y, z, rad, color) {
  const m = add(g, new THREE.IcosahedronGeometry(rad, 0), mat(color, true), x, y + rad * 0.6, z);
  m.scale.y = 0.75;
  m.rotation.y = x * 3.1 + z * 1.7;
  return m;
}

export function createHouse({ width = 10, depth = 9, floors = 1, color, roofColor, seed } = {}) {
  const r = rng(seed);
  floors = Math.max(1, Math.min(4, Math.round(floors)));
  color ??= pick(HOUSE_WALLS, r);
  roofColor ??= pick(HOUSE_ROOFS, r);
  const doorColor = pick([P.navy, P.coral, P.teal, P.mustard, P.red, P.sage].filter((c) => c !== color), r);
  const g = new THREE.Group();
  const W = width, D = depth, H = floors * FLOOR_H;

  if (floors <= 2) {
    const e = 0.4, pitch = 0.62 + r() * 0.16;
    let variant = Math.floor(r() * 3); // 0 gable, 1 hip, 2 L-shape cross gable
    if (variant === 2 && (W < 8 || D < 8)) variant = Math.floor(r() * 2);
    const placeRoof = (len, span, hip, cx, cz, alongZ, extras) => {
      const u = pitchedRoof(len, span, e, pitch, hip, roofColor, color, r, extras);
      u.position.set(cx, H, cz);
      if (alongZ) u.rotation.y = Math.PI / 2;
      g.add(u);
      return u;
    };
    if (variant < 2) {
      B(g, W - 2 * e + 0.12, 0.3, D - 2 * e + 0.12, P.stone, 0, 0, 0);
      B(g, W - 2 * e, H, D - 2 * e, color, 0, 0, 0);
      windowsAround(g, 0, 0, W - 2 * e, D - 2 * e, floors, r, true, doorColor);
      const alongZ = D > W, len = alongZ ? D : W, span = alongZ ? W : D;
      const hip = variant === 1 ? Math.min(span / 2, len / 2 - 0.01) : 0;
      placeRoof(len, span, hip, 0, 0, alongZ, true);
    } else {
      // main block at the back, wing projecting to the front on one side
      const side = r() < 0.5 ? -1 : 1;
      const dm = D * (0.56 + r() * 0.08), ww = Math.min(W * (0.42 + r() * 0.08), dm - 0.4);
      const mz = -D / 2 + dm / 2, wx = side * (W / 2 - ww / 2), wd = D - dm + 0.6, wz = D / 2 - (D - dm) / 2 - 0.3;
      B(g, W - 2 * e + 0.12, 0.3, dm - 2 * e + 0.12, P.stone, 0, 0, mz);
      B(g, W - 2 * e, H, dm - 2 * e, color, 0, 0, mz);
      B(g, ww - 2 * e + 0.12, 0.3, wd + 0.12, P.stone, wx, 0, wz - e + 0.3);
      B(g, ww - 2 * e, H, wd, color, wx, 0, wz - e + 0.3);
      // windows
      windowsOnWall(g, 0, mz - (dm - 2 * e) / 2, W - 2 * e, Math.PI, floors, r);
      windowsOnWall(g, W / 2 - e, mz, dm - 2 * e, Math.PI / 2, floors, r);
      windowsOnWall(g, -W / 2 + e, mz, dm - 2 * e, -Math.PI / 2, floors, r);
      windowsOnWall(g, wx, D / 2 - e, ww - 2 * e, 0, floors, r);
      const nookW = W - ww - e, nookX = -side * (W / 2 - e - nookW / 2);
      windowsOnWall(g, nookX, mz + (dm - 2 * e) / 2, nookW, 0, floors, r, { door: true, doorColor });
      // porch deck in the nook (inside the footprint)
      B(g, nookW - 0.4, 0.14, Math.min(2.2, D - dm - 0.3), P.wood, nookX, 0, mz + dm / 2 - e + Math.min(2.2, D - dm - 0.3) / 2);
      // roofs
      const main = placeRoof(W, dm, 0, 0, mz, false, { winX: nookX });
      const wingLen = D - dm + dm / 2;
      const u = pitchedRoof(wingLen, ww, e, Math.min(pitch, (main.userData.h - 0.3) / (ww / 2)), 0, roofColor, color, r, false, 1);
      u.position.set(wx, H, D / 2 - wingLen / 2);
      u.rotation.y = Math.PI / 2;
      g.add(u);
    }
    g.userData.height = H + (Math.min(W, D) / 2) * pitch + 1;
  } else {
    // small apartment block with a flat, detailed roof
    const e = 0.3, trim = P.white;
    const deck = mix(roofColor, 0xe6e0d4, 0.72);
    B(g, W - 2 * e + 0.14, 0.4, D - 2 * e + 0.14, P.stone, 0, 0, 0);
    B(g, W - 2 * e, H, D - 2 * e, color, 0, 0, 0);
    for (let f = 1; f < floors; f++) B(g, W - 2 * e + 0.2, 0.16, D - 2 * e + 0.2, trim, 0, f * FLOOR_H - 0.08, 0);
    windowsAround(g, 0, 0, W - 2 * e, D - 2 * e, floors, r, true, doorColor);
    // entrance canopy (stays inside footprint)
    // parapet
    const pw = 0.4, ph = 0.6, PW = W - 0.1, PD = D - 0.1;
    B(g, PW, 0.2, PD, trim, 0, H - 0.1, 0);
    B(g, PW - 2 * pw + 0.02, 0.06, PD - 2 * pw + 0.02, deck, 0, H + 0.1, 0);
    B(g, PW, ph, pw, color, 0, H + 0.1, PD / 2 - pw / 2);
    B(g, PW, ph, pw, color, 0, H + 0.1, -PD / 2 + pw / 2);
    B(g, pw, ph, PD - 2 * pw, color, PW / 2 - pw / 2, H + 0.1, 0);
    B(g, pw, ph, PD - 2 * pw, color, -PW / 2 + pw / 2, H + 0.1, 0);
    // parapet cap in roof accent color
    B(g, PW + 0.1, 0.1, pw + 0.1, roofColor, 0, H + 0.1 + ph, PD / 2 - pw / 2);
    B(g, PW + 0.1, 0.1, pw + 0.1, roofColor, 0, H + 0.1 + ph, -PD / 2 + pw / 2);
    B(g, pw + 0.1, 0.1, PD - 2 * pw - 0.1, roofColor, PW / 2 - pw / 2, H + 0.1 + ph, 0);
    B(g, pw + 0.1, 0.1, PD - 2 * pw - 0.1, roofColor, -PW / 2 + pw / 2, H + 0.1 + ph, 0);
    const m = pw + 0.7;
    rooftopClutter(g, r, -PW / 2 + m, PW / 2 - m, -PD / 2 + m, PD / 2 - m, H + 0.16, roofColor);
    g.userData.height = H + 3.2;
  }
  g.userData.radius = Math.hypot(W, D) / 2;
  g.userData.floors = floors;
  return g;
}

/* ------------------------------------------------------------------ */
/* Hotel                                                               */
/* ------------------------------------------------------------------ */
function umbrella(g, x, y, z, color) {
  C(g, 0.05, 0.05, 2.1, 5, P.white, x, y, z);
  C(g, 0.05, 1.35, 0.5, 8, color, x, y + 1.9, z);
  C(g, 0.12, 0.12, 0.12, 6, P.white, x, y + 2.36, z);
}
function lounger(g, x, y, z, rotY, towel) {
  const l = new THREE.Group();
  B(l, 0.75, 0.25, 1.9, P.white, 0, 0, 0);
  B(l, 0.6, 0.06, 1.2, towel, 0, 0.25, -0.2);
  l.position.set(x, y, z); l.rotation.y = rotY;
  g.add(l);
}

export function createHotel({ width = 30, depth = 22 } = {}) {
  const g = new THREE.Group();
  const W = width, D = depth, r = rng(7);
  const wall = 0xf4efe4, accent = P.coral, deckWood = 0xdcc096;
  const PH = 7.2; // podium height

  // ---- podium ----
  B(g, W - 0.2, 0.5, D - 0.2, P.stone, 0, 0, 0);
  B(g, W - 0.5, PH, D - 0.5, wall, 0, 0, 0);
  B(g, W - 0.3, 0.3, D - 0.3, accent, 0, 3.75, 0);
  // podium windows: ground-floor glazing and an upper row
  const strip = (len, x, z, ny, y, h) => { const m = B(g, len, h, 0.1, P.glass, x, y, z); m.rotation.y = ny; };
  for (const [y, h] of [[0.7, 2.7], [4.6, 1.6]]) {
    for (const sx of [-1, 1]) strip(W / 2 - 5.6, sx * (W / 4 + 1.9), D / 2 - 0.24, 0, y, h);
    strip(W - 3, 0, -D / 2 + 0.24, 0, y, h);
    strip(D - 3, W / 2 - 0.24, 0, Math.PI / 2, y, h);
    strip(D - 3, -W / 2 + 0.24, 0, Math.PI / 2, y, h);
  }
  strip(6.4, 0, D / 2 - 0.24, 0, 4.6, 1.6);
  // mullions
  for (let x = -W / 2 + 3; x < W / 2 - 2; x += 3) if (Math.abs(x) > 4.4) B(g, 0.3, PH - 0.6, 0.16, wall, x, 0.5, D / 2 - 0.2);

  // entrance: doors, canopy, posts, carpet
  B(g, 5.2, 3.0, 0.16, 0x25303f, 0, 0.5, D / 2 - 0.2);
  B(g, 0.12, 3.0, 0.2, P.mustard, 0, 0.5, D / 2 - 0.18);
  const cz = D / 2 + 1.75;
  B(g, 9.0, 0.35, 4.2, accent, 0, 3.9, cz - 0.15);
  B(g, 9.3, 0.12, 4.4, P.white, 0, 3.82, cz - 0.15);
  for (const sx of [-3, -1, 1, 3]) B(g, 0.6, 0.06, 4.2, P.white, sx * 1.0, 4.25, cz - 0.15);
  flatPlaneV(g, 5.0, 0.7, textMat('HOTEL', P.white, accent, 512, 72, 'bold 60px Arial, Helvetica, sans-serif', 14), 0, 4.08, cz + 1.96);
  for (const sx of [-1, 1]) {
    C(g, 0.16, 0.16, 3.9, 8, P.mustard, sx * 4.0, 0, D / 2 + 3.3);
    C(g, 0.45, 0.5, 0.5, 8, P.stone, sx * 4.0, 0, D / 2 + 3.3);
    bush(g, sx * 4.0, 0.35, D / 2 + 3.3, 0.5, P.hedge).position.y = 0.75;
  }
  B(g, 3.2, 0.05, 4.0, P.red, 0, 0.19, D / 2 + 1.9, true);

  // ---- tower (back-left) ----
  const tw = Math.round(W * 0.62 * 10) / 10, td = Math.round(D * 0.64 * 10) / 10;
  const tx = -W / 2 + tw / 2, tz = -D / 2 + td / 2;
  const nFl = 8, fh = 3.0, TH = PH + nFl * fh; // tower top
  B(g, tw - 0.9, TH - PH, td - 0.9, P.glass, tx, PH, tz);
  for (let f = 0; f <= nFl; f++) B(g, tw - 0.2, f === nFl ? 0.9 : 0.75, td - 0.2, wall, tx, PH + f * fh - (f === nFl ? 0.9 : 0.35), tz);
  // vertical piers
  const piers = (n, len, fn) => { for (let i = 0; i <= n; i++) fn(-len / 2 + 0.5 + (len - 1.0) * (i / n)); };
  piers(6, tw, (t) => { B(g, 0.6, TH - PH, 0.5, wall, tx + t, PH, tz + td / 2 - 0.35); B(g, 0.6, TH - PH, 0.5, wall, tx + t, PH, tz - td / 2 + 0.35); });
  piers(4, td, (t) => { B(g, 0.5, TH - PH, 0.6, wall, tx + tw / 2 - 0.35, PH, tz + t); B(g, 0.5, TH - PH, 0.6, wall, tx - tw / 2 + 0.35, PH, tz + t); });
  // accent fin with a vertical sign (front and right faces)
  B(g, 2.6, TH - PH + 1.6, 0.9, accent, tx + tw / 2 - 2.6, PH, tz + td / 2 - 0.25);
  const vs = texMat('hotelV', () => new THREE.MeshLambertMaterial({
    map: canvasTex(96, 512, (c, w, h) => {
      c.fillStyle = css(accent); c.fillRect(0, 0, w, h);
      c.fillStyle = css(P.white); c.font = 'bold 76px Arial, Helvetica, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      'HOTEL'.split('').forEach((ch, i) => c.fillText(ch, w / 2, 62 + i * 97));
    }),
  }));
  flatPlaneV(g, 2.0, 11, vs, tx + tw / 2 - 2.6, TH - 6.5, tz + td / 2 + 0.21);

  // tower roof: parapet + navy deck with giant HOTEL lettering
  const ry = TH;
  const pw = 0.5, ph = 0.9;
  B(g, tw, ph, pw, wall, tx, ry, tz + td / 2 - pw / 2);
  B(g, tw, ph, pw, wall, tx, ry, tz - td / 2 + pw / 2);
  B(g, pw, ph, td - 2 * pw, wall, tx + tw / 2 - pw / 2, ry, tz);
  B(g, pw, ph, td - 2 * pw, wall, tx - tw / 2 + pw / 2, ry, tz);
  B(g, tw + 0.16, 0.12, pw + 0.16, accent, tx, ry + ph, tz + td / 2 - pw / 2);
  B(g, tw + 0.16, 0.12, pw + 0.16, accent, tx, ry + ph, tz - td / 2 + pw / 2);
  B(g, pw + 0.16, 0.12, td - 2 * pw - 0.16, accent, tx + tw / 2 - pw / 2, ry + ph, tz);
  B(g, pw + 0.16, 0.12, td - 2 * pw - 0.16, accent, tx - tw / 2 + pw / 2, ry + ph, tz);
  const roofDeck = P.navy;
  B(g, tw - 2 * pw + 0.02, 0.1, td - 2 * pw + 0.02, roofDeck, tx, ry, tz);
  const lw = tw - 3.2, lh = lw * 0.25;
  const letters = textMat('HOTEL', P.white, roofDeck, 1024, 256, 'bold 210px Arial, Helvetica, sans-serif', 30);
  flatPlane(g, lw, lh, letters, tx, ry + 0.13, tz + td / 2 - pw - 0.9 - lh / 2);
  B(g, lw, 0.04, 0.22, accent, tx, ry + 0.1, tz + td / 2 - pw - 0.55, true);
  B(g, lw, 0.04, 0.22, accent, tx, ry + 0.1, tz + td / 2 - pw - 1.25 - lh, true);
  // service zone at the back of the roof
  const bz = tz - td / 2 + pw + 2.2;
  B(g, 4.4, 2.6, 3.2, wall, tx - tw / 2 + 3.6, ry + 0.1, bz);
  B(g, 4.9, 0.2, 3.7, accent, tx - tw / 2 + 3.6, ry + 2.7, bz);
  C(g, 0.06, 0.06, 4.5, 5, P.dark, tx - tw / 2 + 3.6, ry + 2.9, bz);
  rooftopClutter(g, r, tx - tw / 2 + 6.6, tx + tw / 2 - 1.2, bz - 1.7, bz + 1.7, ry + 0.1, accent, { items: ['ac', 'ac', 'vent', 'sky', 'ac'], density: 1 });

  // ---- podium terrace ----
  const ty = PH;
  const gp = 0.3, gh = 1.0; // glass-ish parapet around the podium edge
  const rail = mat(0xbfe3e6);
  B(g, W - 0.3, gh, gp, rail, 0, ty, D / 2 - 0.3);
  B(g, gp, gh, D - 0.6, rail, W / 2 - 0.3, ty, 0);
  B(g, W - tw - 0.2, gh, gp, rail, tx + tw / 2 + (W - tw) / 2, ty, -D / 2 + 0.3);
  B(g, gp, gh, D - td - 0.2, rail, -W / 2 + 0.3, ty, tz + td / 2 + (D - td) / 2);
  // decks: right strip (pool) and front strip (lounge + garden)
  const rx0 = tx + tw / 2, rx1 = W / 2 - 0.45, rcx = (rx0 + rx1) / 2, rw = rx1 - rx0;
  const fz0 = tz + td / 2, fz1 = D / 2 - 0.45, fcz = (fz0 + fz1) / 2, fd = fz1 - fz0;
  B(g, rw, 0.1, D - 0.9, deckWood, rcx, ty, 0);
  B(g, tw, 0.1, fd, 0xe9e2d2, tx, ty, fcz);
  // pool
  const pl = Math.min(D - 7, 13), pwid = Math.min(rw - 3.4, 6.5), pz = -D / 2 + 2.2 + pl / 2, px = rcx + 0.9;
  add(g, slabGeo(pwid + 1.2, pl + 1.2, 0.28, 1.2, 0.05, 4), mat(P.white), px, ty + 0.1, pz);
  add(g, slabGeo(pwid, pl, 0.06, 0.8, 0, 4), mat(0x58c6dc), px, ty + 0.34, pz, true).castShadow = false;
  add(g, slabGeo(pwid - 0.5, 2.2, 0.03, 0.6, 0, 3), mat(0x8fdcea), px, ty + 0.39, pz + pl / 2 - 1.5, true).castShadow = false;
  for (let i = 1; i <= 2; i++) B(g, 0.08, 0.03, pl - 4.2, 0x8fdcea, px - pwid / 2 + (pwid * i) / 3, ty + 0.39, pz - 1.2, true);
  // loungers + umbrellas beside the pool
  const lx = rx0 + 1.5;
  const towels = [P.coral, P.mustard, P.teal, P.lavender];
  for (let i = 0, z = pz - pl / 2 + 1.2; z < pz + pl / 2 - 0.5; z += 2.6, i++) {
    lounger(g, lx, ty + 0.1, z, Math.PI / 2, towels[i % 4]);
    if (i % 2 === 0) umbrella(g, lx - 0.2, ty + 0.1, z + 1.3, i % 4 === 0 ? P.coral : P.white);
  }
  // sun deck at the front-right corner
  const cz0 = pz + pl / 2 + 1.6;
  if (D / 2 - cz0 > 3) {
    const zc = (cz0 + D / 2 - 0.6) / 2;
    umbrella(g, rcx - 1.8, ty + 0.1, zc, P.mustard);
    umbrella(g, rcx + 2.4, ty + 0.1, zc + 0.3, P.coral);
    lounger(g, rcx - 0.4, ty + 0.1, zc + 0.2, 0.2, P.teal);
    lounger(g, rcx + 0.9, ty + 0.1, zc - 0.2, -0.15, P.white);
  }
  // front strip: rooftop garden with planters, tables
  const x0 = tx - tw / 2 + 1.2, x1 = tx + tw / 2 - 1.0;
  B(g, 5.6, 0.45, fd - 1.9, P.wood, x0 + 2.8, ty + 0.1, fcz);
  B(g, 5.2, 0.5, fd - 2.3, P.grass, x0 + 2.8, ty + 0.1, fcz);
  for (let i = 0; i < 3; i++) bush(g, x0 + 1.1 + i * 1.7, ty + 0.6, fcz + (i % 2 ? 0.7 : -0.7), 0.85 - (i % 2) * 0.15, i % 2 ? 0x8cc16c : P.hedge);
  for (let x = x0 + 8.2, i = 0; x < x1 - 0.8; x += 3.3, i++) {
    const zz = fcz + (i % 2 ? 0.9 : -0.9);
    C(g, 0.75, 0.75, 0.08, 10, P.white, x, ty + 0.85, zz);
    C(g, 0.08, 0.08, 0.75, 5, P.dark, x, ty + 0.1, zz);
    for (const a of [0, 1, 2, 3]) B(g, 0.45, 0.5, 0.45, [P.coral, P.teal][i % 2], x + Math.cos(a * 1.571 + 0.78) * 1.15, ty + 0.1, zz + Math.sin(a * 1.571 + 0.78) * 1.15);
  }

  g.userData.radius = Math.hypot(W, D + 4) / 2;
  g.userData.height = TH + 4;
  return g;
}
/* ------------------------------------------------------------------ */
/* Hotel Atlantic (Hamburg) – white grand hotel around a courtyard      */
/* ------------------------------------------------------------------ */
/** Group on a wall point: local +Z is the wall's outward normal, +X runs along the wall. */
function onWall(g, x, z, ny, y = 0) {
  const u = new THREE.Group();
  u.position.set(x, y, z); u.rotation.y = ny;
  g.add(u);
  return u;
}

export function createAtlanticHotel({ width = 38, depth = 30 } = {}) {
  const g = new THREE.Group();
  const W = width, D = depth, r = rng(1909);
  const T = 9;                         // wing depth around the courtyard
  const wall = P.white, base = 0xe7e1d3, trim = 0xfffdf8, slate = 0x46506e, deckC = 0x5b6582;
  const copper = mix(P.teal, P.sage, 0.55), gold = P.mustard, accent = P.navy;
  const GH = 4.8, nFl = 4, EH = GH + nFl * FLOOR_H; // ground floor height, eave height
  const PV = 7.6, pc = [W / 2 - 3.5, D / 2 - 3.5];  // corner pavilion size / centre offset
  const CR = 11, cproj = 0.9, zF = D / 2 + cproj;   // centre risalit width / projection / front plane

  // ---- walls: a layered stack (plinth, rusticated ground floor, upper floors, bands, cornice) ----
  const block = (w, d, x, z, h = EH) => {
    B(g, w + 0.24, 0.5, d + 0.24, P.stone, x, 0, z);
    B(g, w + 0.12, GH, d + 0.12, base, x, 0, z);
    B(g, w, h, d, wall, x, 0, z);
    B(g, w + 0.36, 0.24, d + 0.36, trim, x, GH - 0.12, z);
    B(g, w + 0.24, 0.14, d + 0.24, trim, x, GH + (nFl - 1) * FLOOR_H - 0.1, z);
    B(g, w + 0.5, 0.25, d + 0.5, trim, x, h - 0.55, z);
    B(g, w + 0.9, 0.3, d + 0.9, trim, x, h - 0.3, z);
  };
  block(W, T, 0, D / 2 - T / 2);
  block(W, T, 0, -D / 2 + T / 2);
  for (const sx of [-1, 1]) block(T, D - 2 * T, sx * (W / 2 - T / 2), 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) block(PV, PV, sx * pc[0], sz * pc[1]);
  block(CR, 2, 0, zF - 1);

  // ---- windows ----
  const groundRow = (cx, cz, len, ny, { door = false, awning = true } = {}) => {
    const n = Math.max(1, Math.floor((len - 0.6) / 2.7)), step = len / n;
    for (let i = 0; i < n; i++) {
      if (door && i === Math.floor(n / 2)) continue;
      const t = -len / 2 + step * (i + 0.5);
      const u = onWall(g, cx + Math.cos(ny) * t, cz - Math.sin(ny) * t, ny);
      B(u, 1.4, 2.4, 0.1, P.glass, 0, 0.9, 0.08);
      add(u, cylGeo(0.7, 0.7, 0.1, 12), mat(P.glass), 0, 3.3, 0.08).rotation.x = Math.PI / 2;
      B(u, 1.7, 0.16, 0.3, trim, 0, 0.74, 0.14);
      if (awning) B(u, 1.9, 0.08, 1.0, accent, 0, 4.0, 0.5).rotation.x = 0.5;
    }
  };
  const wallRow = (cx, cz, len, ny, opts) => {
    windowsOnWall(g, cx, cz, len, ny, nFl, r, { y0: GH });
    groundRow(cx, cz, len, ny, opts);
  };
  const midX = (CR / 2 + (pc[0] - PV / 2)) / 2, midLen = pc[0] - PV / 2 - CR / 2;
  for (const sx of [-1, 1]) {
    wallRow(sx * midX, D / 2, midLen, 0);                                  // front, between risalits
    wallRow(sx * (W / 2), 0, D - 2 * (PV - 0.3), sx * Math.PI / 2);        // sides
    wallRow(sx * (W / 2 - T), 0, D - 2 * T, -sx * Math.PI / 2, { awning: false }); // courtyard sides
    for (const sz of [-1, 1]) {                                            // corner pavilions
      wallRow(sx * pc[0], sz * (pc[1] + PV / 2), PV, sz > 0 ? 0 : Math.PI);
      wallRow(sx * (pc[0] + PV / 2), sz * pc[1], PV, sx * Math.PI / 2);
    }
  }
  wallRow(0, -D / 2, W - 2 * (PV - 0.3), Math.PI);                         // back
  wallRow(0, zF, CR, 0, { door: true });                                   // centre risalit
  wallRow(0, D / 2 - T, W - 2 * T, Math.PI, { awning: false });            // courtyard
  wallRow(0, -D / 2 + T, W - 2 * T, 0, { awning: false });
  // pilasters on the centre risalit and a balcony over the entrance
  for (const x of [-CR / 2 + 0.35, -CR / 6, CR / 6, CR / 2 - 0.35]) B(g, 0.5, EH - GH - 0.6, 0.18, trim, x, GH, zF + 0.05);
  B(g, CR - 1.2, 0.2, 1.1, trim, 0, GH + 0.5, zF + 0.5);
  B(g, CR - 1.2, 0.7, 0.08, P.dark, 0, GH + 0.7, zF + 1.0);

  // ---- entrance: steps, doors, canopy, carpet ----
  B(g, 6.4, 0.22, 1.4, P.stone, 0, 0, zF + 0.7);
  B(g, 3.6, 3.3, 0.16, 0x25303f, 0, 0.5, zF + 0.06);
  B(g, 0.1, 3.3, 0.2, gold, 0, 0.5, zF + 0.08);
  const cz = zF + 2.4;
  B(g, 8.3, 0.1, 5.0, gold, 0, 3.62, cz);
  B(g, 8.0, 0.7, 4.8, accent, 0, 3.7, cz);
  for (const sx of [-3, -1, 1, 3]) B(g, 0.6, 0.06, 4.8, P.white, sx * 1.0, 4.4, cz);
  flatPlaneV(g, 6.0, 0.55, textMat('ATLANTIC', gold, accent, 512, 48, 'bold 40px Georgia, "Times New Roman", serif', 12), 0, 4.05, cz + 2.41);
  for (const sx of [-1, 1]) {
    C(g, 0.14, 0.14, 3.7, 8, gold, sx * 3.6, 0, zF + 4.3);
    C(g, 0.5, 0.55, 0.6, 8, P.stone, sx * 5.2, 0, zF + 1.0);
    bush(g, sx * 5.2, 0.5, zF + 1.0, 0.6, P.hedge);
  }
  B(g, 3.0, 0.04, 5.2, P.red, 0, 0.03, zF + 2.6, true);

  // ---- mansard roof: overlapping hipped frustums form the ring ----
  const s = 1.7, MH = 3.4, e = 0.3;   // slope inset, roof height, eave setback
  const roof = (w, d, x, z) => {
    add(g, taperGeo(w - e, d - e, w - e - 2 * s, d - e - 2 * s, MH), mat(slate, true), x, EH, z);
    B(g, w - e - 2 * s - 0.3, 0.1, d - e - 2 * s - 0.3, deckC, x, EH + MH - 0.04, z);
  };
  roof(W, T, 0, D / 2 - T / 2);
  roof(W, T, 0, -D / 2 + T / 2);
  for (const sx of [-1, 1]) roof(T, D, sx * (W / 2 - T / 2), 0);
  // balustrade with urns on the cornice
  const urn = (x, z, y = EH + 0.6) => {
    C(g, 0.22, 0.12, 0.42, 6, trim, x, y, z);
    add(g, new THREE.IcosahedronGeometry(0.2, 0), mat(trim, true), x, y + 0.56, z);
  };
  const bal = 0.28;
  for (const sz of [-1, 1]) {
    B(g, W + 2 * bal, 0.6, 0.22, trim, 0, EH, sz * (D / 2 + bal));
    for (let x = -pc[0] + PV / 2 + 1; x <= pc[0] - PV / 2 - 0.9; x += 2.95) if (sz < 0 || Math.abs(x) > CR / 2 + 0.4) urn(x, sz * (D / 2 + bal));
  }
  for (const sx of [-1, 1]) {
    B(g, 0.22, 0.6, D + 2 * bal, trim, sx * (W / 2 + bal), EH, 0);
    for (let z = -pc[1] + PV / 2 + 1; z <= pc[1] - PV / 2 - 0.9; z += 2.6) urn(sx * (W / 2 + bal), z);
  }
  // dormers on the outer slopes
  const dormers = (cx, cz, len, ny) => {
    const n = Math.max(1, Math.floor((len - 0.6) / 2.7)), step = len / n;
    for (let i = 0; i < n; i++) {
      const t = -len / 2 + step * (i + 0.5);
      const u = onWall(g, cx + Math.cos(ny) * t, cz - Math.sin(ny) * t, ny, EH);
      B(u, 1.25, 1.7, 1.5, wall, 0, 0.1, -1.1);
      B(u, 1.5, 0.14, 1.75, slate, 0, 1.8, -1.05);
      B(u, 0.85, 1.05, 0.06, P.glass, 0, 0.5, -0.34);
    }
  };
  for (const sx of [-1, 1]) {
    dormers(sx * midX, D / 2, midLen, 0);
    dormers(sx * (W / 2), 0, D - 2 * (PV - 0.3), sx * Math.PI / 2);
  }
  dormers(0, -D / 2, W - 2 * (PV - 0.3), Math.PI);
  // corner pavilions: steeper roofs with a verdigris cap and a gold finial
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * pc[0], z = sz * pc[1], ph = 5.2;
    for (const a of [-1, 1]) for (const b of [-1, 1]) urn(x + a * (PV / 2 + 0.2), z + b * (PV / 2 + 0.2), EH);
    if (sx > 0 && sz > 0) continue; // the globe corner gets an attic instead (below)
    add(g, taperGeo(PV - 0.2, PV - 0.2, 3.6, 3.6, ph), mat(slate, true), x, EH, z);
    B(g, 4.0, 0.2, 4.0, trim, x, EH + ph, z);
    add(g, taperGeo(3.5, 3.5, 0.5, 0.5, 1.5), mat(copper, true), x, EH + ph + 0.2, z);
    C(g, 0.05, 0.08, 1.5, 5, gold, x, EH + ph + 1.6, z);
  }
  // chimneys and skylights on the flat decks
  const chimney = (x, z, alongZ) => {
    B(g, alongZ ? 0.9 : 2.0, 1.5, alongZ ? 2.0 : 0.9, wall, x, EH + MH, z);
    B(g, alongZ ? 1.1 : 2.2, 0.14, alongZ ? 2.2 : 1.1, trim, x, EH + MH + 1.5, z);
    for (const o of [-0.55, 0.55]) C(g, 0.2, 0.2, 0.4, 6, P.coral, x + (alongZ ? 0 : o), EH + MH + 1.64, z + (alongZ ? o : 0));
  };
  const sky = (x, z) => { B(g, 1.9, 0.3, 1.5, P.white, x, EH + MH, z); B(g, 1.55, 0.34, 1.15, 0x9fd6e2, x, EH + MH, z); };
  for (const x of [-9, -3, 3, 9]) chimney(x, -D / 2 + T / 2 + (x % 2 ? 0.9 : -0.9), false);
  for (const x of [-6, 0, 6]) sky(x, -D / 2 + T / 2);
  for (const sx of [-1, 1]) {
    for (const z of [-5, 0.5, 6]) chimney(sx * (W / 2 - T / 2), z, true);
    for (const z of [-2.3, 3.2]) sky(sx * (W / 2 - T / 2), z);
    chimney(sx * 12.2, D / 2 - T / 2, true);
  }

  // ---- centre attic with flags; the globe carried by two figures sits on the front corner ----
  const AH = 3.0, ad = 3.0, az = zF - ad / 2, ay = EH + AH;
  B(g, CR + 0.2, AH, ad, wall, 0, EH, az);
  B(g, CR + 0.8, 0.25, ad + 0.6, trim, 0, ay - 0.25, az);
  for (const x of [-3.4, 0, 3.4]) {
    const o = add(g, cylGeo(0.62, 0.62, 0.1, 12), mat(P.glass), x, EH + 1.45, zF + 0.02);
    o.rotation.x = Math.PI / 2;
  }
  for (const x of [-CR / 2 + 0.1, CR / 2 - 0.1]) urn(x, zF - 0.3, ay);
  // corner attic (front, +X corner) carrying the globe
  const gx = pc[0], gz = pc[1], cy = EH + AH;
  B(g, PV + 0.2, AH, PV + 0.2, wall, gx, EH, gz);
  B(g, PV + 0.8, 0.25, PV + 0.8, trim, gx, cy - 0.25, gz);
  for (const o of [-1.9, 1.9]) {
    add(g, cylGeo(0.62, 0.62, 0.1, 12), mat(P.glass), gx + o, EH + 1.45, gz + PV / 2 + 0.12).rotation.x = Math.PI / 2;
    add(g, cylGeo(0.62, 0.62, 0.1, 12), mat(P.glass), gx + PV / 2 + 0.12, EH + 1.45, gz + o).rotation.z = Math.PI / 2;
  }
  for (const a of [-1, 1]) for (const b of [-1, 1]) urn(gx + a * (PV / 2 + 0.1), gz + b * (PV / 2 + 0.1), cy);
  B(g, PV - 1.6, 0.12, PV - 1.6, deckC, gx, cy, gz);
  B(g, 4.6, 0.7, 2.6, wall, gx, cy, gz);
  B(g, 5.0, 0.16, 3.0, trim, gx, cy + 0.7, gz);
  const gy = cy + 0.86, GR = 1.7, gc = gy + 2.3 + GR;          // globe centre height
  C(g, 0.45, 0.7, 2.4, 8, P.stone, gx, gy, gz);
  add(g, new THREE.IcosahedronGeometry(GR, 2), mat(copper, true), gx, gc, gz);
  const ringMat = mat(gold);
  const eq = add(g, new THREE.TorusGeometry(GR + 0.04, 0.09, 5, 24), ringMat, gx, gc, gz); eq.rotation.x = Math.PI / 2;
  const mer = add(g, new THREE.TorusGeometry(GR + 0.04, 0.09, 5, 24), ringMat, gx, gc, gz); mer.rotation.y = Math.PI / 2;
  add(g, new THREE.TorusGeometry(GR + 0.04, 0.09, 5, 24), ringMat, gx, gc, gz);
  for (const sx of [-1, 1]) {                                   // the two caryatids
    const f = new THREE.Group();
    add(f, taperGeo(0.8, 0.6, 0.55, 0.45, 1.9), mat(P.stone, true), 0, 0, 0);
    add(f, new THREE.IcosahedronGeometry(0.3, 1), mat(P.stone, true), 0, 2.2, 0);
    const arm = B(f, 0.2, 1.5, 0.24, P.stone, -sx * 0.45, 1.5, 0); arm.rotation.z = sx * 0.55;
    f.position.set(gx + sx * 1.75, gy, gz);
    g.add(f);
  }
  // flags on the attic
  [[-1, P.red], [1, accent]].forEach(([sx, col]) => {
    const x = sx * (CR / 2 - 1.2);
    C(g, 0.06, 0.06, 5.5, 5, P.white, x, ay, az);
    C(g, 0.12, 0.12, 0.12, 6, gold, x, ay + 5.5, az);
    const fl = B(g, 2.2, 0.06, 1.4, col, x + 1.15, ay + 4.9, az + 0.35); fl.rotation.x = 0.75;
    B(g, 2.2, 0.07, 0.3, P.white, x + 1.15, ay + 4.9, az + 0.35).rotation.x = 0.75;
  });
  // roof lettering on the front deck, readable from above
  const lw = 17, lh = lw / 6;
  const lz = az - ad / 2 - 0.45 - lh / 2;
  flatPlane(g, lw, lh, textMat('ATLANTIC', P.white, deckC, 1024, 170, 'bold 128px Georgia, "Times New Roman", serif', 26), 0, EH + MH + 0.08, lz);
  for (const o of [-1, 1]) B(g, lw, 0.04, 0.16, gold, 0, EH + MH + 0.05, lz + o * (lh / 2 + 0.2), true);

  // ---- courtyard garden with a fountain ----
  const cw = W - 2 * T, cd = D - 2 * T;
  B(g, cw, 0.06, cd, 0xd6ccb6, 0, 0, 0, true);
  add(g, slabGeo(cw - 2.4, cd - 2.4, 0.06, 1.5, 0, 3), mat(P.grass), 0, 0.06, 0, true);
  C(g, 2.3, 2.4, 0.45, 16, P.stone, 0, 0.06, 0);
  C(g, 1.95, 1.95, 0.47, 16, 0x58c6dc, 0, 0.06, 0, true);
  C(g, 0.25, 0.4, 1.1, 8, P.stone, 0, 0.06, 0);
  C(g, 0.7, 0.3, 0.14, 10, P.stone, 0, 1.1, 0);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) bush(g, sx * (cw / 2 - 2.4), 0.12, sz * (cd / 2 - 2.4), 0.8, sx * sz > 0 ? P.hedge : 0x8cc16c);
    umbrella(g, sx * 5.2, 0.12, 0, P.white);
    for (const a of [0, 1, 2, 3]) B(g, 0.45, 0.5, 0.45, accent, sx * 5.2 + Math.cos(a * 1.571 + 0.78) * 1.1, 0.12, Math.sin(a * 1.571 + 0.78) * 1.1);
  }

  g.userData.radius = Math.hypot(W, D + 10) / 2;
  g.userData.height = gc + GR + 2;
  g.userData.posts = [[-3.6, zF + 4.3, 0.3], [3.6, zF + 4.3, 0.3], [-5.2, zF + 1.0, 0.6], [5.2, zF + 1.0, 0.6]];
  return g;
}
/** Vertical plane facing +Z. */
function flatPlaneV(parent, w, h, material, x, y, z) {
  return add(parent, new THREE.PlaneGeometry(w, h), material, x, y, z);
}

/* ------------------------------------------------------------------ */
/* Hamburg Rathaus – sandstone town hall, copper roofs, clock tower     */
/* ------------------------------------------------------------------ */
let _clockMat = null;
function clockMat() {
  if (!_clockMat) _clockMat = new THREE.MeshLambertMaterial({
    map: canvasTex(128, 128, (c) => {
      c.fillStyle = css(P.mustard); c.fillRect(0, 0, 128, 128);
      c.fillStyle = '#f7f1e1'; c.beginPath(); c.arc(64, 64, 54, 0, Math.PI * 2); c.fill();
      c.strokeStyle = css(P.dark); c.lineCap = 'round';
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2, r0 = i % 3 ? 45 : 40;
        c.lineWidth = i % 3 ? 3 : 6;
        c.beginPath(); c.moveTo(64 + Math.sin(a) * r0, 64 - Math.cos(a) * r0); c.lineTo(64 + Math.sin(a) * 50, 64 - Math.cos(a) * 50); c.stroke();
      }
      const hand = (a, len, w) => { c.lineWidth = w; c.beginPath(); c.moveTo(64, 64); c.lineTo(64 + Math.sin(a) * len, 64 - Math.cos(a) * len); c.stroke(); };
      hand(-1.02, 27, 8); hand(1.05, 40, 5);
    }),
  });
  return _clockMat;
}
/** roofGeo with the ridge along Z (len along Z, span along X). */
function roofGeoZ(len, span, h, hip = 0, ends = false) {
  const q = roofGeo(len, span, h, hip, ends);
  q.rotateY(Math.PI / 2);
  return q;
}

/**
 * Hamburg Rathaus. Real-world size by default (110 x 46 m body, the tower stands 4.7 m proud
 * of the front). The main facade and the tower face +Z, like the Atlantic's entrance.
 * towerHeight is stylised (the real one is 112 m) so the spire stays readable from the
 * top-down camera.
 */
export function createRathaus({ width = 110, depth = 46, towerHeight = 62 } = {}) {
  const g = new THREE.Group();
  const W = Math.max(84, width), D = Math.max(40, depth);
  const sand = 0xdccaa6, base = 0xbfb39c, trim = 0xefe3c8, bronze = 0x8a7350;
  const copper = mix(P.teal, P.sage, 0.55), copperD = darken(copper, 0.2), gold = P.mustard;
  const GH = 5.5, MF = 6.5, UF = 4.0, EH = GH + MF + UF;   // ground / main / upper floor, eave height
  const T = 16, SW = 16, BT = 12;                          // front wing depth, side wing width, back wing depth
  const CH = Math.min(20.5, W / 2 - SW - 8), NOTCH = 9;    // festival hall half width, depth of the rear court
  const PJ = 1.2;                                          // projection of the end pavilions
  const pitch = 1.06, RH = (T / 2) * pitch;                // main roof height
  const TW = 13, tz = D / 2 + 4.7 - TW / 2;                // tower width / centre
  const zF = D / 2, zf = D / 2 - T / 2;
  const cm = mat(copper, true);

  // ---- walls ----
  const block = (w, d, x, z, h = EH) => {
    B(g, w + 0.3, 0.6, d + 0.3, P.stone, x, 0, z);
    B(g, w + 0.14, GH, d + 0.14, base, x, 0, z);
    B(g, w, h, d, sand, x, 0, z);
    B(g, w + 0.4, 0.28, d + 0.4, trim, x, GH - 0.14, z);
    B(g, w + 0.3, 0.2, d + 0.3, trim, x, GH + MF - 0.1, z);
    B(g, w + 0.9, 0.4, d + 0.9, trim, x, h - 0.4, z);
  };
  const sx2 = W / 2 - SW / 2, cw = W / 2 - SW - CH, cxm = (CH + W / 2 - SW) / 2;
  block(W - 2 * SW, T, 0, zf);                                         // front wing
  for (const sx of [-1, 1]) {
    block(SW, D + PJ, sx * sx2, PJ / 2);                               // side wings, ending in the front pavilions
    block(cw, BT, sx * cxm, -D / 2 + BT / 2);                          // back wings
  }
  const hz0 = -D / 2 + NOTCH, hz1 = D / 2 - T;
  block(2 * CH, hz1 - hz0, 0, (hz0 + hz1) / 2);                        // festival hall

  // ---- windows ----
  const halfDisc = (u, r, color, x, y, z) => add(u, new THREE.CircleGeometry(r, 6, 0, Math.PI), mat(color), x, y, z);
  const win = (u, w, h, y, arch = false, x = 0) => {
    const z = y < GH ? 0.08 : 0;                         // the ground floor masonry stands a little proud
    B(u, w + 0.5, h + 0.3, 0.12, trim, x, y - 0.2, z);
    add(u, new THREE.PlaneGeometry(w, h), mat(P.glass), x, y + h / 2, z + 0.07);
    if (arch) { halfDisc(u, w / 2 + 0.25, trim, x, y + h + 0.1, z + 0.062); halfDisc(u, w / 2, P.glass, x, y + h, z + 0.072); }
  };
  const row = (cx, cz, len, ny, style) => {
    const n = Math.max(1, Math.round(len / 4.6)), step = len / n;
    for (let i = 0; i < n; i++) {
      const t = -len / 2 + step * (i + 0.5);
      style(onWall(g, cx + Math.cos(ny) * t, cz - Math.sin(ny) * t, ny), i, n, step);
    }
  };
  const front = (u, i, n, step) => {
    win(u, 1.9, 2.4, 1.3, true);
    win(u, 2.1, 3.4, GH + 1.0, true);
    B(u, 3.1, 2.3, 0.12, trim, 0, GH + MF + 0.8, 0);
    for (const o of [-0.72, 0.72]) add(u, new THREE.PlaneGeometry(1.05, 1.8), mat(P.glass), o, GH + MF + 1.95, 0.07);
    if (i < n - 1) {                                                   // bronze statues between the main-floor windows
      B(u, 0.9, 0.25, 0.55, trim, step / 2, GH + 1.3, 0.2);
      B(u, 0.55, 2.3, 0.4, bronze, step / 2, GH + 1.55, 0.2);
    }
  };
  const plain = (u) => {
    win(u, 1.7, 2.2, 1.5);
    win(u, 1.9, 3.3, GH + 1.1, true);
    win(u, 2.3, 1.8, GH + MF + 1.0);
  };
  const court = (u) => {
    for (const [h, y] of [[2.2, 1.5], [3.6, GH + 1.1], [1.8, GH + MF + 1.0]]) add(u, new THREE.PlaneGeometry(1.9, h), mat(P.glass), 0, y + h / 2, y < GH ? 0.1 : 0.02);
  };
  const czm = (BT - T) / 2, cdep = D - T - BT;
  for (const sx of [-1, 1]) {
    row(sx * (TW / 2 + W / 2 - SW) / 2, zF, W / 2 - SW - TW / 2, 0, front);     // front, tower to pavilion
    row(sx * sx2, zF + PJ, SW - 3.4, 0, front);                                 // pavilion fronts
    row(sx * (W / 2), PJ / 2, D + PJ - 4, sx * Math.PI / 2, plain);             // sides
    row(sx * (W / 2 - (SW + cw) / 2), -D / 2, SW + cw - 3, Math.PI, plain);     // back
    row(sx * cxm, hz1, cw, Math.PI, court);                                     // inner courtyards
    row(sx * cxm, -D / 2 + BT, cw, 0, court);
    row(sx * CH, czm, cdep, sx * Math.PI / 2, court);
    row(sx * (W / 2 - SW), czm, cdep, -sx * Math.PI / 2, court);
    B(g, cw, 0.08, cdep, 0xd6ccb6, sx * cxm, 0, czm, true);
  }
  row(0, hz0, 2 * CH - 3, Math.PI, plain);                                      // festival hall, towards the rear court

  // ---- copper roofs ----
  add(g, roofGeo(W - SW, T - 0.3, RH), cm, 0, EH, zf);                                         // front wing
  add(g, roofGeo(2 * CH - 0.3, hz1 - hz0 + T / 2, RH + 0.9, 9), cm, 0, EH, (hz0 + zf) / 2);    // festival hall (hipped)
  for (const sx of [-1, 1]) {
    add(g, roofGeoZ(D + PJ - 1.2, SW - 0.3, RH), cm, sx * sx2, EH, PJ / 2);                    // side wings
    add(g, roofGeo(cw + SW / 2, BT - 0.3, (BT / 2) * pitch, 0, true), cm, sx * (cxm + SW / 4), EH, -D / 2 + BT / 2);
    for (const sz of [-1, 1]) {
      // stone gables closing the side wing roofs, with a round window and a gold finial
      const gz = sz > 0 ? zF + PJ - 0.5 : -D / 2 + 0.5, x = sx * sx2;
      add(g, roofGeoZ(1.0, SW + 0.3, RH + 1.4, 0, true), mat(sand, true), x, EH, gz);
      const o = add(g, new THREE.CircleGeometry(1.3, 10), mat(P.glass), x, EH + 3.2, gz + sz * 0.52); if (sz < 0) o.rotation.y = Math.PI;
      add(g, new THREE.ConeGeometry(0.3, 1.8, 5), mat(gold, true), x, EH + RH + 2.2, gz);
      // corner turrets
      const tx = sx * (W / 2 - 0.2), tzc = sz > 0 ? zF + PJ - 0.2 : -D / 2 + 0.2;
      C(g, 1.25, 1.25, EH + 1.6, 8, sand, tx, 0, tzc);
      C(g, 1.5, 1.5, 0.3, 8, trim, tx, EH + 1.6, tzc);
      add(g, new THREE.ConeGeometry(1.4, 4.4, 8), cm, tx, EH + 1.9 + 2.2, tzc);
      C(g, 0.05, 0.08, 1.2, 5, gold, tx, EH + 6.2, tzc);
    }
  }
  // gabled stone dormers along the eaves
  const dormer = (x, z, ny) => {
    const u = onWall(g, x, z, ny, EH);
    B(u, 2.6, 2.8, 3.0, sand, 0, 0, -1.6);
    add(u, roofGeoZ(3.3, 3.0, 1.7, 0, true), cm, 0, 2.8, -1.6);
    add(u, new THREE.PlaneGeometry(1.3, 1.7), mat(P.glass), 0, 1.5, -0.08);
  };
  const fl = W / 2 - SW - TW / 2;
  for (const sx of [-1, 1]) {
    for (const k of [1, 2, 3]) dormer(sx * (TW / 2 + (k * fl) / 4), zF, 0);
    for (let k = 1; k <= 4; k++) dormer(sx * (W / 2), -D / 2 + (k * (D + PJ)) / 5, sx * Math.PI / 2);
    for (const k of [1, 2]) dormer(sx * (CH + (k * cw) / 3), -D / 2, Math.PI);
  }
  // ridge turret on the festival hall
  const ry = EH + RH + 0.5, rz = (hz0 + zf) / 2;
  C(g, 1.5, 1.7, 2.6, 8, copperD, 0, ry, rz);
  add(g, new THREE.ConeGeometry(1.8, 5.0, 8), cm, 0, ry + 2.6 + 2.5, rz);
  C(g, 0.05, 0.08, 1.4, 5, gold, 0, ry + 7.5, rz);

  // ---- tower ----
  const S1 = EH + RH + 1.5, k = Math.max(0.4, (towerHeight - S1 - 3.25) / 32.45);
  B(g, TW + 0.3, 0.6, TW + 0.3, P.stone, 0, 0, tz);
  B(g, TW + 0.14, GH, TW + 0.14, base, 0, 0, tz);
  B(g, TW, S1, TW, sand, 0, 0, tz);
  for (const y of [GH - 0.14, GH + MF - 0.1, EH - 0.4]) B(g, TW + 0.4, 0.28, TW + 0.4, trim, 0, y, tz);
  for (const a of [-1, 1]) for (const b of [-1, 1]) B(g, 1.6, S1, 1.6, trim, a * (TW / 2 - 0.55), 0, tz + b * (TW / 2 - 0.55));
  const tf = onWall(g, 0, tz + TW / 2, 0);
  B(tf, 5.6, 4.3, 0.2, trim, 0, 0.3, 0.02);                                       // portal surround
  add(tf, cylGeo(2.8, 2.8, 0.2, 12), mat(trim), 0, 4.6, 0.12).rotation.x = Math.PI / 2;
  B(tf, 4.4, 4.3, 0.3, 0x25303f, 0, 0.3, 0.05);                                   // wrought-iron gate
  add(tf, cylGeo(2.2, 2.2, 0.3, 12), mat(0x25303f), 0, 4.6, 0.2).rotation.x = Math.PI / 2;
  for (const x of [-1.1, 0, 1.1]) B(tf, 0.1, 6.0 - Math.abs(x) * 0.4, 0.34, gold, x, 0.3, 0.06);
  B(tf, 4.4, 0.12, 0.36, gold, 0, 4.5, 0.06);
  B(tf, 7.6, 0.3, 1.5, trim, 0, GH + 1.9, 0.75);                                  // balcony
  B(tf, 7.6, 0.9, 0.12, trim, 0, GH + 2.2, 1.44);
  win(tf, 2.6, 4.2, GH + 2.3, true);
  B(tf, 2.6, 3.0, 0.16, P.red, 0, EH + 1.4, 0.08);                                // Hamburg arms: white castle on red
  B(tf, 1.5, 1.1, 0.2, P.white, 0, EH + 2.0, 0.1);
  for (const x of [-0.5, 0, 0.5]) B(tf, 0.34, 0.7 + (x ? 0 : 0.25), 0.2, P.white, x, EH + 3.1, 0.1);
  B(g, 9.5, 0.24, 2.4, P.stone, 0, 0, tz + TW / 2 + 1.2);                         // steps
  for (let i = 0; i < 4; i++) {                                                   // belfry openings above the roofs
    const u = onWall(g, Math.sin(i * Math.PI / 2) * TW / 2, tz + Math.cos(i * Math.PI / 2) * TW / 2, i * Math.PI / 2, S1 - 7.4);
    for (const x of [-2, 2]) win(u, 1.5, 4.6, 0, true, x);
  }
  // clock stage
  const CW = TW - 2, y1 = S1 + 0.5, CS = 7 * k, y2 = y1 + CS;
  B(g, TW + 1.6, 0.5, TW + 1.6, trim, 0, S1, tz);
  B(g, CW, CS, CW, sand, 0, y1, tz);
  for (let i = 0; i < 4; i++) {
    const u = onWall(g, Math.sin(i * Math.PI / 2) * CW / 2, tz + Math.cos(i * Math.PI / 2) * CW / 2, i * Math.PI / 2, y1 + CS / 2);
    add(u, new THREE.CircleGeometry(Math.min(3.1, CS * 0.45), 20), clockMat(), 0, 0, 0.06);
  }
  B(g, CW + 1.6, 0.5, CW + 1.6, trim, 0, y2, tz);
  for (const a of [-1, 1]) for (const b of [-1, 1]) {
    const x = a * (TW / 2 + 0.2), z = tz + b * (TW / 2 + 0.2);                    // pinnacles on the lower gallery
    C(g, 0.5, 0.6, 2.2, 6, trim, x, S1 + 0.5, z);
    add(g, new THREE.ConeGeometry(0.7, 2.2, 6), cm, x, S1 + 2.7 + 1.1, z);
    const x2 = a * (CW / 2 + 0.1), z2 = tz + b * (CW / 2 + 0.1);                  // corner turrets on the upper gallery
    C(g, 0.85, 0.85, 2.6, 8, sand, x2, y2 + 0.5, z2);
    add(g, new THREE.ConeGeometry(1.05, 3.4, 8), cm, x2, y2 + 3.1 + 1.7, z2);
    C(g, 0.04, 0.06, 0.9, 5, gold, x2, y2 + 6.4, z2);
  }
  // copper helm: pyramid, lantern, bulb, second lantern, spire
  const y3 = y2 + 0.5, H1 = 6.5 * k, H2 = 4 * k, H3 = 3 * k, H4 = 2.6 * k;
  add(g, taperGeo(CW - 0.6, CW - 0.6, 6.2, 6.2, H1), cm, 0, y3, tz);
  const y4 = y3 + H1;
  C(g, 3.7, 3.7, 0.3, 8, trim, 0, y4, tz);
  C(g, 3.2, 3.2, H2, 8, copperD, 0, y4 + 0.3, tz);
  const y5 = y4 + 0.3 + H2;
  C(g, 3.7, 3.7, 0.3, 8, trim, 0, y5, tz);
  C(g, 1.6, 3.5, H3, 8, copper, 0, y5 + 0.3, tz);
  const y6 = y5 + 0.3 + H3;
  C(g, 1.35, 1.35, H4, 8, copperD, 0, y6, tz);
  C(g, 1.8, 1.8, 0.25, 8, gold, 0, y6 + H4, tz);
  const y7 = y6 + H4 + 0.25, H5 = Math.max(4, towerHeight - y7 - 2);
  add(g, new THREE.ConeGeometry(1.6, H5, 8), cm, 0, y7 + H5 / 2, tz);
  C(g, 0.06, 0.1, 2.0, 5, gold, 0, y7 + H5 - 0.3, tz);
  add(g, new THREE.IcosahedronGeometry(0.4, 1), mat(gold, true), 0, y7 + H5 + 0.5, tz);

  // ---- forecourt flags and the Hygieia fountain in the rear court ----
  const pz = tz + TW / 2 + 3.5, posts = [];
  for (const sx of [-1, 1]) {
    const x = sx * 10.5;
    C(g, 0.3, 0.4, 0.6, 8, P.stone, x, 0, pz);
    C(g, 0.09, 0.11, 13, 6, P.white, x, 0.6, pz);
    C(g, 0.16, 0.16, 0.16, 6, gold, x, 13.6, pz);
    B(g, 3.0, 0.06, 1.9, P.red, x + 1.55, 12.5, pz + 0.45).rotation.x = 0.75;
    B(g, 0.9, 0.08, 0.7, P.white, x + 1.55, 12.5, pz + 0.45).rotation.x = 0.75;
    posts.push([x, pz, 0.4]);
  }
  const fz = -D / 2 + NOTCH / 2;
  B(g, 2 * CH, 0.08, NOTCH, 0xd6ccb6, 0, 0, fz, true);
  C(g, 3.0, 3.1, 0.6, 12, P.stone, 0, 0.08, fz);
  C(g, 2.6, 2.6, 0.62, 12, 0x58c6dc, 0, 0.08, fz, true);
  C(g, 0.5, 0.8, 2.0, 8, P.stone, 0, 0.08, fz);
  C(g, 1.3, 0.5, 0.2, 8, P.stone, 0, 2.0, fz);
  add(g, taperGeo(0.7, 0.6, 0.4, 0.35, 1.7), mat(bronze, true), 0, 2.2, fz);
  add(g, new THREE.IcosahedronGeometry(0.27, 0), mat(bronze, true), 0, 4.1, fz);
  posts.push([0, fz, 3.1]);

  g.userData.radius = Math.hypot(W, D + 10) / 2;
  g.userData.height = y7 + H5 + 1;
  g.userData.posts = posts;
  // solid parts as local rectangles [x0, z0, x1, z1], for collision
  g.userData.boxes = [
    [-W / 2 + SW, hz1, W / 2 - SW, zF], [-CH, hz0, CH, hz1], [-TW / 2, zF, TW / 2, tz + TW / 2],
    [-W / 2, -D / 2, -W / 2 + SW, zF + PJ], [W / 2 - SW, -D / 2, W / 2, zF + PJ],
    [-W / 2 + SW, -D / 2, -CH, -D / 2 + BT], [CH, -D / 2, W / 2 - SW, -D / 2 + BT],
  ];
  return g;
}

/* ------------------------------------------------------------------ */
/* Traffic light / street lamp                                         */
/* ------------------------------------------------------------------ */
const LAMP = { red: [0xff3528, 0x4d2624], yellow: [0xffbe12, 0x4d4124], green: [0x22d46a, 0x224a33] };

export function createTrafficLight({ armLength = 4 } = {}) {
  const g = new THREE.Group();
  const pole = 0x5a6072;
  _share = true;
  C(g, 0.2, 0.24, 0.5, 8, P.dark, 0, 0, 0);
  C(g, 0.1, 0.12, 5.4, 8, pole, 0, 0, 0);
  B(g, armLength + 0.1, 0.14, 0.14, pole, -armLength / 2, 5.18, 0);
  // horizontal signal head hanging under the arm end, lamps facing +Z (toward
  // oncoming traffic), tilted back a little so the lit lamp still reads from above
  const hx = -armLength + 0.7;
  const head = new THREE.Group();
  head.position.set(hx, 4.75, 0);
  head.rotation.x = -0.6;
  g.add(head);
  B(g, 0.08, 0.32, 0.08, pole, hx, 4.86, 0); // hanger
  B(head, 1.36, 0.5, 0.38, P.dark, 0, -0.25, 0);
  B(head, 1.5, 0.64, 0.05, 0x1d2028, 0, -0.32, -0.21); // backplate
  const mats = {};
  const lampG = geo('tlBulb', () => { const c = new THREE.SphereGeometry(0.2, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2); c.rotateX(Math.PI / 2); return c; });
  ['red', 'yellow', 'green'].forEach((k, i) => {
    const m = mats[k] = new THREE.MeshLambertMaterial({ color: LAMP[k][1], emissive: 0x000000 });
    add(head, lampG, m, -0.42 + i * 0.42, 0, 0.19);
    B(head, 0.34, 0.03, 0.1, P.dark, -0.42 + i * 0.42, 0.2, 0.22); // short visor
  });
  _share = false;
  g.userData.state = null;
  g.userData.setState = (state) => {
    g.userData.state = state;
    for (const k in mats) {
      const on = k === state;
      mats[k].color.setHex(LAMP[k][1]);
      mats[k].emissive.setHex(on ? LAMP[k][0] : 0x000000);
    }
  };
  g.userData.setState('red');
  g.userData.radius = armLength + 1;
  return g;
}

export function createStreetLamp() {
  const g = new THREE.Group();
  const pole = 0x5a6072;
  C(g, 0.16, 0.2, 0.45, 8, P.dark, 0, 0, 0);
  C(g, 0.07, 0.09, 5.6, 6, pole, 0, 0, 0);
  B(g, 1.3, 0.1, 0.1, pole, -0.6, 5.5, 0);
  B(g, 0.95, 0.07, 0.5, emat(0xfff1c4, 0xb39b55), -1.0, 5.4, 0);
  B(g, 0.8, 0.12, 0.36, P.dark, -1.0, 5.46, 0);
  g.userData.radius = 1.5;
  return g;
}

/* ------------------------------------------------------------------ */
/* Tree                                                                */
/* ------------------------------------------------------------------ */
const GREENS = [[0x6fb06c, 0x8fc97a], [0x86c06a, 0xa6d680], [0x4f9a76, 0x6fb58c]];

export function createTree({ seed, size = 1 } = {}) {
  const r = rng(seed);
  const g = new THREE.Group();
  const s = size * (0.9 + r() * 0.25);
  let [c0, c1] = pick(GREENS, r);
  const v = r();
  const blob = (rad, x, y, z, col, sy = 0.82) => {
    const m = add(g, new THREE.IcosahedronGeometry(rad, 1), mat(col, true), x, y, z);
    m.scale.y = sy;
    m.rotation.set(r() * 3, r() * 3, 0);
    return m;
  };
  if (v < 0.24) {
    // layered conifer
    [c0, c1] = GREENS[2];
    C(g, 0.14 * s, 0.2 * s, 1.4 * s, 6, P.trunk, 0, 0, 0);
    const a = r() * 3;
    [[1.75, 1.0, 2.0, c0], [1.35, 2.2, 1.9, mix(c0, c1, 0.5)], [0.9, 3.5, 1.7, c1]].forEach(([rad, y, h, col], i) => {
      const m = C(g, 0, rad * s, h * s, 8, col, 0, y * s, 0);
      m.rotation.y = a + i * 0.4;
    });
    g.userData.radius = 1.75 * s;
    g.userData.height = 5.2 * s;
  } else if (v < 0.66) {
    // round canopy with a lighter crown
    if (r() < 0.14) { c0 = 0xf0a7a4; c1 = 0xf7c6c0; } // blossom tree
    C(g, 0.16 * s, 0.24 * s, 2.4 * s, 6, P.trunk, 0, 0, 0);
    blob(1.9 * s, 0, 3.3 * s, 0, c0);
    blob(1.15 * s, (r() - 0.5) * 0.9 * s, 4.25 * s, (r() - 0.5) * 0.9 * s, c1, 0.7);
    g.userData.radius = 1.9 * s;
    g.userData.height = 5.1 * s;
  } else {
    // cluster of three blobs
    C(g, 0.18 * s, 0.26 * s, 2.3 * s, 6, P.trunk, 0, 0, 0);
    const a = r() * 6.28;
    const cols = [c0, mix(c0, c1, 0.5), c1];
    for (let i = 0; i < 3; i++) {
      const ang = a + i * 2.094, rad = (1.35 - i * 0.12) * s;
      blob(rad, Math.cos(ang) * 0.85 * s, (2.9 + i * 0.5) * s, Math.sin(ang) * 0.85 * s, cols[i]);
    }
    g.userData.radius = 2.2 * s;
    g.userData.height = 5 * s;
  }
  return g;
}

/* ------------------------------------------------------------------ */
/* Parking lot                                                         */
/* ------------------------------------------------------------------ */
function arrowGeo() {
  const s = new THREE.Shape();
  s.moveTo(-0.14, -1.2); s.lineTo(0.14, -1.2); s.lineTo(0.14, 0.3); s.lineTo(0.55, 0.3);
  s.lineTo(0, 1.2); s.lineTo(-0.55, 0.3); s.lineTo(-0.14, 0.3); s.closePath();
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(-Math.PI / 2); // points toward -Z
  return g;
}

export function createParkingLot({ width = 42, depth = 42 } = {}) {
  const g = new THREE.Group();
  const W = width, D = depth, Y = 0.22, r = rng(11);
  const BW = 2.7, BD = 5.2, AISLE = 7;
  const curb = 0xd8d0be, line = mat(P.paint);
  const spots = [];
  B(g, W, 0.04, D, P.lot, 0, 0.18, 0, true);

  // vertical layout
  const m = 1.0;
  const inner = D - 2 * m - 2 * BD - AISLE; // room between the two outer aisles... for double rows
  const n = Math.max(0, Math.floor((inner) / (2 * BD + AISLE)));
  const used = 2 * BD + AISLE + n * (2 * BD + AISLE);
  const mz = (D - used) / 2; // green margin front/back
  const gap = Math.min(10, W * 0.3);
  const x0 = -W / 2 + m, x1 = W / 2 - m;

  // border: curbs + planted strips
  const strip = (w, d, x, z) => {
    B(g, w, 0.16, d, curb, x, Y - 0.02, z);
    if (w > 1.4 && d > 1.4) B(g, w - 0.6, 0.06, d - 0.6, P.grass, x, Y + 0.13, z, true);
  };
  strip(W, mz, 0, -D / 2 + mz / 2);
  const fw = (W - gap) / 2;
  strip(fw, mz, -W / 2 + fw / 2, D / 2 - mz / 2);
  strip(fw, mz, W / 2 - fw / 2, D / 2 - mz / 2);
  strip(m, D - 2 * mz, -W / 2 + m / 2, 0);
  strip(m, D - 2 * mz, W / 2 - m / 2, 0);

  const bayRow = (zc, rot, xa, xb, skipGap) => {
    const cnt = Math.floor((xb - xa) / BW), start = (xa + xb) / 2 - (cnt * BW) / 2;
    const nose = rot === 0 ? 1 : -1; // direction the car nose points
    for (let i = 0; i <= cnt; i++) {
      const x = start + i * BW;
      const blockedL = skipGap && Math.abs(x - BW / 2) < gap / 2 + BW / 2, blockedR = skipGap && Math.abs(x + BW / 2) < gap / 2 + BW / 2;
      if (!(blockedL && blockedR)) B(g, 0.12, 0.03, BD - 0.2, line, x, Y, zc, true);
      if (i < cnt && !blockedR) {
        spots.push({ x: x + BW / 2, z: zc, rot });
        B(g, 1.7, 0.1, 0.22, curb, x + BW / 2, Y, zc + nose * (BD / 2 - 0.55)); // wheel stop
      }
    }
  };
  // back row (nose toward -Z) and front row (nose toward +Z)
  const zBack = -D / 2 + mz + BD / 2, zFront = D / 2 - mz - BD / 2;
  bayRow(zBack, Math.PI, x0, x1, false);
  bayRow(zFront, 0, x0, x1, true);
  // inner double rows with end islands
  const side = 6.6, isl = 1.8;
  for (let k = 0; k < n; k++) {
    const zc = -D / 2 + mz + BD + AISLE + k * (2 * BD + AISLE) + BD;
    const xa = x0 + side + isl, xb = x1 - side - isl;
    bayRow(zc - BD / 2, 0, xa, xb, false);
    bayRow(zc + BD / 2, Math.PI, xa, xb, false);
    const cnt = Math.floor((xb - xa) / BW), half = (cnt * BW) / 2;
    B(g, cnt * BW, 0.03, 0.12, line, (xa + xb) / 2, Y, zc, true);
    for (const sx of [-1, 1]) {
      const ix = (xa + xb) / 2 + sx * (half + isl / 2 + 0.1);
      add(g, slabGeo(isl, 2 * BD, 0.18, 0.8, 0.04), mat(curb), ix, Y - 0.02, zc);
      add(g, slabGeo(isl - 0.6, 2 * BD - 0.6, 0.06, 0.55, 0), mat(P.grass), ix, Y + 0.13, zc, true).castShadow = false;
      const t = createTree({ seed: 31 + k * 2 + sx, size: 0.8 });
      t.position.set(ix, Y + 0.1, zc);
      g.add(t);
      for (const dz of [-3, 3]) bush(g, ix, Y + 0.1, zc + dz, 0.6, P.hedge);
    }
    // aisle arrows
  }
  // arrows on the aisles (one-way loop hint)
  const ag = arrowGeo();
  const arrow = (x, z, rotY) => { const a = add(g, ag, line, x, Y + 0.03, z, true); a.rotation.y = rotY; };
  const aisleZ = [];
  for (let k = 0; k <= n; k++) aisleZ.push(-D / 2 + mz + BD + AISLE / 2 + k * (2 * BD + AISLE));
  aisleZ.forEach((z, i) => { for (const fx of [-0.22, 0.22]) arrow(fx * W, z, i % 2 ? Math.PI / 2 : -Math.PI / 2); });

  // entrance on +Z: island with pay booth and barriers, big painted P
  const ez = D / 2 - mz / 2;
  add(g, slabGeo(1.6, Math.max(mz, 3) + 1.4, 0.2, 0.7, 0.04), mat(curb), 0, Y - 0.02, ez - 0.3);
  B(g, 1.3, 2.2, 2.0, P.white, 0, Y + 0.16, ez - 0.2);
  B(g, 1.34, 0.7, 2.04, P.glass, 0, Y + 1.3, ez - 0.2);
  B(g, 1.9, 0.18, 2.6, P.coral, 0, Y + 2.36, ez - 0.2);
  for (const sx of [-1, 1]) {
    B(g, 0.3, 1.1, 0.3, P.mustard, sx * 1.0, Y, ez + 1.2);
    for (let i = 0; i < 4; i++) B(g, 0.85, 0.12, 0.12, i % 2 ? P.white : P.red, sx * (1.5 + i * 0.85), Y + 0.95, ez + 1.2);
    arrow(sx * (gap / 4 + 0.4), ez - 0.3, sx > 0 ? 0 : Math.PI);
  }
  const pm = texMat('psign', () => new THREE.MeshLambertMaterial({
    map: canvasTex(256, 256, (c, w, h) => {
      c.fillStyle = css(P.lot); c.fillRect(0, 0, w, h);
      c.fillStyle = '#4a7fd6'; c.beginPath(); c.roundRect(14, 14, w - 28, h - 28, 40); c.fill();
      c.fillStyle = '#f5ecd7'; c.font = 'bold 190px Arial, Helvetica, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('P', w / 2, h / 2 + 12);
    }),
  }));
  flatPlane(g, 3.6, 3.6, pm, 0, Y + 0.03, zFront - BD / 2 - AISLE / 2);

  // greenery on the back strip
  if (mz > 2) {
    for (let x = -W / 2 + 3; x < W / 2 - 2; x += 5.5 + r() * 2) {
      if (r() < 0.6) { const t = createTree({ seed: Math.floor(r() * 999), size: 0.75 }); t.position.set(x, Y + 0.1, -D / 2 + mz / 2); g.add(t); }
      else bush(g, x, Y + 0.12, -D / 2 + mz / 2, 0.8, P.hedge);
    }
    for (const sx of [-1, 1]) for (let x = gap / 2 + 2.2; x < W / 2 - 1.5; x += 4.2) bush(g, sx * x, Y + 0.12, D / 2 - mz / 2, 0.7, x % 2 > 1 ? P.hedge : 0x8cc16c);
  }

  g.userData.spots = spots;
  g.userData.entrance = { x: 0, z: D / 2, width: gap };
  g.userData.radius = Math.hypot(W, D) / 2;
  return g;
}

/* ------------------------------------------------------------------ */
/* Park                                                                */
/* ------------------------------------------------------------------ */
function bench(g, x, y, z, rotY) {
  const b = new THREE.Group();
  B(b, 1.9, 0.1, 0.55, P.wood, 0, 0.42, 0);
  B(b, 1.9, 0.5, 0.1, P.wood, 0, 0.5, -0.28);
  for (const sx of [-0.75, 0.75]) B(b, 0.1, 0.42, 0.5, P.dark, sx, 0, 0);
  b.position.set(x, y, z); b.rotation.y = rotY;
  g.add(b);
}
function flowerBed(g, r, x, y, z, rad, colors) {
  C(g, rad + 0.18, rad + 0.18, 0.16, 12, P.stone, x, y, z);
  C(g, rad, rad, 0.2, 12, 0x86a86a, x, y, z);
  const n = 7;
  for (let i = 0; i < n; i++) {
    const a = (i / (n - 1)) * 6.283, rr = i === n - 1 ? 0 : rad * 0.62;
    const m = add(g, new THREE.IcosahedronGeometry(rad * 0.3, 0), mat(colors[i % colors.length], true), x + Math.cos(a) * rr, y + 0.26, z + Math.sin(a) * rr);
    m.scale.y = 0.6; m.rotation.y = r() * 3;
  }
}

export function createPark({ width = 42, depth = 42 } = {}) {
  const g = new THREE.Group();
  const W = width, D = depth, Y = 0.22, r = rng(5);
  const path = 0xefe5cd, S = Math.min(W, D) / 42;
  B(g, W, 0.04, D, 0xa3cc85, 0, 0.18, 0, true);

  // hedge border with gates at the four mid-sides
  const gate = 4.4, hw = 0.8, hh = 0.75, hi = 0.25;
  for (const sz of [-1, 1]) for (const sx of [-1, 1]) {
    const lx = (W - gate) / 2 - hi, lz = (D - gate) / 2 - hi;
    B(g, lx, hh, hw, P.hedge, sx * (gate / 2 + lx / 2), Y, sz * (D / 2 - hi - hw / 2));
    B(g, hw, hh, lz - hw, P.hedge, sx * (W / 2 - hi - hw / 2), Y, sz * (gate / 2 + (lz + hw) / 2));
  }
  // paths + central plaza
  const pw = 3.2 * Math.max(0.8, S);
  B(g, W, 0.03, pw, path, 0, Y, 0, true);
  B(g, pw, 0.03, D, path, 0, Y, 0, true);
  const pr = 7.2 * S;
  C(g, pr, pr, 0.035, 28, path, 0, Y, 0, true);
  C(g, pr - 0.5 * S, pr - 0.5 * S, 0.02, 28, 0xe4d8ba, 0, Y + 0.035, 0, true);
  C(g, pr - 0.9 * S, pr - 0.9 * S, 0.02, 28, path, 0, Y + 0.045, 0, true);

  // fountain
  const fy = Y + 0.05, fr = 3.0 * S;
  C(g, fr, fr + 0.15, 0.55, 20, P.stone, 0, fy, 0);
  C(g, fr - 0.4, fr - 0.4, 0.05, 20, P.water, 0, fy + 0.52, 0, true);
  C(g, 0.35 * S, 0.55 * S, 1.2, 8, P.stone, 0, fy + 0.5, 0);
  C(g, 1.25 * S, 0.5 * S, 0.3, 12, P.stone, 0, fy + 1.5, 0);
  C(g, 1.0 * S, 1.0 * S, 0.04, 12, 0x9fe0ea, 0, fy + 1.79, 0, true);
  C(g, 0.16, 0.22, 0.5, 6, P.white, 0, fy + 1.8, 0);

  // benches + flower beds around the plaza
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + i * Math.PI / 2, br = pr - 1.3 * S;
    bench(g, Math.cos(a) * br, Y + 0.06, Math.sin(a) * br, Math.atan2(-Math.cos(a), -Math.sin(a)));
    const fb = pr + 2.3 * S;
    flowerBed(g, r, Math.cos(a) * fb, Y, Math.sin(a) * fb, 1.45 * S, [[P.coral, P.white, P.mustard], [P.lavender, P.white, 0xf29fb0], [P.mustard, P.coral, P.white], [0xf29fb0, P.lavender, P.white]][i]);
  }

  // obstacle list for tree placement: [x, z, radius]
  const obs = [[0, 0, pr + 4.5 * S]];
  const qx = W / 4 + pw / 4, qz = D / 4 + pw / 4;

  // pond (back-left quadrant)
  {
    const cx = -qx - 0.5, cz = -qz - 0.5, rad = Math.min(W, D) * 0.125;
    const pts = [];
    const n = 9, ph = r() * 6;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, rr = rad * (0.78 + 0.3 * Math.sin(a * 2 + ph) + 0.12 * Math.sin(a * 3 + 1));
      pts.push(new THREE.Vector3(Math.cos(a) * rr * 1.15, Math.sin(a) * rr * 0.9, 0));
    }
    const out = new THREE.CatmullRomCurve3(pts, true).getPoints(36).map((p) => new THREE.Vector2(p.x, p.y));
    const mk = (scale, h) => { const s = new THREE.ExtrudeGeometry(new THREE.Shape(out.map((p) => p.clone().multiplyScalar(scale))), { depth: h, bevelEnabled: false }); s.rotateX(-Math.PI / 2); return s; };
    add(g, mk(1.14, 0.05), mat(0xf0e2b8), cx, Y, cz, true);
    add(g, mk(1.0, 0.04), mat(P.water), cx, Y + 0.04, cz, true);
    add(g, mk(0.62, 0.02), mat(0x7fd3e2), cx - 0.3, Y + 0.075, cz + 0.2, true);
    for (let i = 0; i < 5; i++) {
      const a = r() * 6.28, d = rad * (0.2 + r() * 0.45);
      C(g, 0.38, 0.38, 0.03, 7, 0x6fb06c, cx + Math.cos(a) * d * 1.1, Y + 0.1, cz + Math.sin(a) * d * 0.8, true);
      if (i % 2 === 0) C(g, 0.13, 0.13, 0.1, 5, 0xf29fb0, cx + Math.cos(a) * d * 1.1 + 0.1, Y + 0.12, cz + Math.sin(a) * d * 0.8);
    }
    // little pier
    B(g, 1.3, 0.14, rad * 0.9, P.wood, cx + rad * 0.5, Y + 0.08, cz + rad * 0.75);
    obs.push([cx, cz, rad * 1.45]);
  }
  // gazebo (back-right quadrant)
  {
    const cx = qx + 0.5, cz = -qz - 0.5;
    C(g, 3.0, 3.1, 0.3, 6, P.stone, cx, Y, cz);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * 6.283; C(g, 0.1, 0.1, 2.6, 5, P.white, cx + Math.cos(a) * 2.6, Y + 0.3, cz + Math.sin(a) * 2.6); }
    C(g, 0.2, 3.5, 1.5, 6, P.coral, cx, Y + 2.9, cz);
    C(g, 3.6, 3.6, 0.12, 6, P.white, cx, Y + 2.82, cz);
    C(g, 0.16, 0.16, 0.5, 6, P.white, cx, Y + 4.35, cz);
    B(g, 1.6, 0.03, qz - 3.0 - pw / 2 + 1, path, cx, Y, cz + 3 + (qz - 3.0 - pw / 2) / 2, true);
    obs.push([cx, cz, 5.2], [cx, cz + 5, 2.5]);
  }
  // playground (front-right quadrant)
  {
    const cx = qx + 0.5, cz = qz + 0.5;
    add(g, slabGeo(9.5, 8, 0.14, 2.4, 0.03, 4), mat(P.wood), cx, Y, cz);
    add(g, slabGeo(8.9, 7.4, 0.05, 2.1, 0, 4), mat(0xf3e2b3), cx, Y + 0.11, cz, true).castShadow = false;
    // slide
    B(g, 1.3, 1.5, 1.3, P.teal, cx - 2.4, Y + 0.1, cz - 1.4);
    B(g, 1.5, 0.12, 1.5, P.mustard, cx - 2.4, Y + 1.6, cz - 1.4);
    const sl = B(g, 0.9, 0.1, 3.1, P.coral, cx - 2.4, Y + 0.85, cz + 0.55);
    sl.rotation.x = 0.5;
    // merry-go-round
    C(g, 1.25, 1.25, 0.18, 12, P.mustard, cx + 1.9, Y + 0.3, cz + 0.9);
    C(g, 0.1, 0.1, 0.95, 5, P.dark, cx + 1.9, Y + 0.1, cz + 0.9);
    const b1 = B(g, 2.3, 0.08, 0.14, P.red, cx + 1.9, Y + 0.95, cz + 0.9); b1.rotation.y = 0.5;
    const b2 = B(g, 2.3, 0.08, 0.14, P.red, cx + 1.9, Y + 0.95, cz + 0.9); b2.rotation.y = 0.5 + Math.PI / 2;
    // seesaw
    const ss = B(g, 0.3, 0.1, 3.0, P.lavender, cx + 1.6, Y + 0.6, cz - 2.2); ss.rotation.set(0.14, 1.2, 0);
    B(g, 0.5, 0.5, 0.5, P.dark, cx + 1.6, Y + 0.1, cz - 2.2);
    bench(g, cx - 0.5, Y, cz + 4.9, Math.PI);
    obs.push([cx, cz, 6.6]);
  }
  // lawn with picnic blankets (front-left quadrant)
  {
    const cx = -qx - 0.5, cz = qz + 0.5;
    const bl = (x, z, c, a) => { const m = B(g, 2.2, 0.04, 1.7, c, x, Y, z, true); m.rotation.y = a; B(g, 0.45, 0.25, 0.35, P.wood, x + 0.3, Y + 0.04, z - 0.2).rotation.y = a; };
    bl(cx - 1.5, cz - 1.0, P.red, 0.4);
    bl(cx + 2.4, cz + 1.8, P.lavender, -0.3);
    obs.push([cx - 1.5, cz - 1, 2.6], [cx + 2.4, cz + 1.8, 2.6]);
  }

  // trees: rejection sampling in the free lawn areas
  const trees = [];
  const target = Math.round((W * D) / 95);
  for (let tries = 0; tries < 600 && trees.length < target; tries++) {
    const x = (r() - 0.5) * (W - 7), z = (r() - 0.5) * (D - 7);
    if (Math.abs(x) < pw / 2 + 2.2 || Math.abs(z) < pw / 2 + 2.2) continue;
    if (obs.some(([ox, oz, or]) => Math.hypot(x - ox, z - oz) < or + 1.6)) continue;
    if (trees.some(([tx, tz]) => Math.hypot(x - tx, z - tz) < 4.4)) continue;
    trees.push([x, z]);
    const t = createTree({ seed: 100 + tries, size: 0.85 + r() * 0.35 });
    t.position.set(x, Y, z);
    g.add(t);
  }
  // shrubs along the path edges
  for (let i = 0; i < 10; i++) {
    const along = (r() - 0.5) * 0.8, sgn = r() < 0.5 ? -1 : 1, horiz = i % 2 === 0;
    const a = along * (horiz ? W : D), b = sgn * (pw / 2 + 1.0);
    if (Math.abs(a) < pr + 3.5) continue;
    bush(g, horiz ? a : b, Y, horiz ? b : a, 0.6 + r() * 0.3, i % 3 ? P.hedge : 0x8cc16c);
  }

  g.userData.radius = Math.hypot(W, D) / 2;
  return g;
}
