"""Build a taxi level JSON from Overture Maps (OSM-derived) parquet extracts.
Usage: python3 build_level.py <data_dir> <out.json>
"""
import sys, json, math, collections, datetime
import pyarrow.parquet as pq
import numpy as np
from shapely import wkb
from shapely.geometry import LineString, Polygon, MultiPolygon, Point, box, mapping
from shapely.ops import unary_union, transform
import shapely

D, OUT = sys.argv[1], sys.argv[2]
BBOX = (9.975, 53.543, 10.033, 53.595)
LON0, LAT0 = (BBOX[0] + BBOX[2]) / 2, (BBOX[1] + BBOX[3]) / 2
KX = 111320 * math.cos(math.radians(LAT0)); KZ = 110574
def proj(lon, lat): return ((np.asarray(lon) - LON0) * KX, -(np.asarray(lat) - LAT0) * KZ)
P = lambda g: shapely.transform(g, lambda a: np.column_stack(proj(a[:,0], a[:,1])))
CLIP = P(box(*BBOX))
R = lambda v: round(float(v), 1)
def pts(coords): return [[R(x), R(z)] for x, z in coords]

def load(name):
    t = pq.read_table(f"{D}/{name}").to_pandas()
    t["geom"] = [P(wkb.loads(g)) for g in t.geometry]
    t["name"] = t.names.map(lambda n: n["primary"] if n is not None else None) if "names" in t else None
    return t

seg = load("seg.parquet"); lu = load("landuse.parquet"); wat = load("water.parquet")
inf = load("infra.parquet"); bld = load("bld.parquet")

# ---------------- roads ----------------
DRIVE = {"motorway": 3, "trunk": 3, "primary": 3, "secondary": 2, "tertiary": 2, "unclassified": 1,
         "residential": 1, "living_street": 1}
HALF = {"primary": 7.5, "secondary": 6.0, "tertiary": 5.5, "residential": 4.5, "unclassified": 4.5, "living_street": 3.5,
        "motorway": 9, "trunk": 8}
LANES = {"primary": 4, "secondary": 2, "tertiary": 2, "residential": 2, "unclassified": 2, "living_street": 1, "motorway": 4, "trunk": 4}
roads = seg[(seg.subtype == "road") & seg["class"].isin(DRIVE.keys())]

def oneway(ar):
    if ar is None: return False
    for a in ar:
        w = a["when"] or {}
        if a["access_type"] == "denied" and w.get("heading") == "backward" and w.get("using") is None and w.get("vehicle") is None:
            m = w.get("mode")
            if m is None or any(x in ("vehicle", "motor_vehicle", "car") for x in m): return True
    return False
def flag_spans(rf, flag):
    out = []
    if rf is None: return out
    for f in rf:
        if flag in list(f["values"]):
            b = f["between"]; out.append((0.0, 1.0) if b is None else (float(b[0]), float(b[1])))
    return out

key = lambda c: (round(c[0] * 10), round(c[1] * 10))
lines = []  # (coords list, attrs)
for _, r in roads.iterrows():
    g = r.geom.intersection(CLIP)
    if g.is_empty: continue
    parts = [g] if g.geom_type == "LineString" else [p for p in getattr(g, "geoms", []) if p.geom_type == "LineString"]
    full = r.geom.length
    br = flag_spans(r.road_flags, "is_bridge"); tu = flag_spans(r.road_flags, "is_tunnel")
    for p in parts:
        mid = r.geom.project(p.interpolate(0.5, normalized=True)) / max(full, 1e-6)
        a = dict(cls=r["class"], name=r["name"] if isinstance(r["name"], str) else None, oneway=oneway(r.access_restrictions),
                 bridge=any(s <= mid <= e for s, e in br), tunnel=any(s <= mid <= e for s, e in tu),
                 link=r.subclass == "link", src=r.id)
        lines.append((list(p.coords), a))

cnt = collections.Counter()
for c, _ in lines:
    for i, v in enumerate(c): cnt[key(v)] += 2 if i in (0, len(c) - 1) else 1
isnode = lambda v: cnt[key(v)] >= 2
pieces = []
for c, a in lines:
    cur = [c[0]]
    for v in c[1:]:
        cur.append(v)
        if isnode(v): pieces.append((cur, a)); cur = [v]
    if len(cur) > 1: pieces.append((cur, a))

# graph
nid = {}; nodes = []
def node_of(v):
    k = key(v)
    if k not in nid: nid[k] = len(nodes); nodes.append([v[0], v[1]])
    return nid[k]
edges = []
for c, a in pieces:
    if LineString(c).length < 0.5: continue
    edges.append(dict(a=node_of(c[0]), b=node_of(c[-1]), pts=c, **a))

# merge degree-2 chains with identical attributes
def sig(e): return (e["cls"], e["name"], e["oneway"], e["bridge"], e["tunnel"], e["link"])
changed = True
while changed:
    changed = False
    inc = collections.defaultdict(list)
    for i, e in enumerate(edges):
        if e is None: continue
        inc[e["a"]].append(i); inc[e["b"]].append(i)
    for n, es in inc.items():
        if len(es) != 2 or es[0] == es[1]: continue
        e1, e2 = edges[es[0]], edges[es[1]]
        if e1 is None or e2 is None or sig(e1) != sig(e2): continue
        if e1["oneway"]:  # need head-to-tail
            if e1["b"] == n and e2["a"] == n: f, s = e1, e2
            elif e2["b"] == n and e1["a"] == n: f, s = e2, e1
            else: continue
            m = dict(f); m["pts"] = f["pts"] + s["pts"][1:]; m["b"] = s["b"]
        else:
            p1 = e1["pts"] if e1["b"] == n else e1["pts"][::-1]
            p2 = e2["pts"] if e2["a"] == n else e2["pts"][::-1]
            m = dict(e1); m["pts"] = p1 + p2[1:]
            m["a"] = e1["a"] if e1["b"] == n else e1["b"]; m["b"] = e2["b"] if e2["a"] == n else e2["a"]
        if m["a"] == m["b"] and len(m["pts"]) < 4: continue
        edges[es[0]] = m; edges[es[1]] = None; changed = True
edges = [e for e in edges if e is not None]
used = sorted({e["a"] for e in edges} | {e["b"] for e in edges})
remap = {o: i for i, o in enumerate(used)}
deg = collections.Counter()
for e in edges: deg[e["a"]] += 1; deg[e["b"]] += 1
out_nodes = [{"id": f"n{remap[o]}", "x": R(nodes[o][0]), "z": R(nodes[o][1])} for o in used]
out_edges = []
for i, e in enumerate(edges):
    ls = LineString(e["pts"]).simplify(0.8)
    d = {"id": f"e{i}", "from": f"n{remap[e['a']]}", "to": f"n{remap[e['b']]}", "class": e["cls"],
         "lanes": 1 if e["cls"] == "living_street" else (LANES[e["cls"]] // (2 if e["oneway"] else 1) if e["oneway"] else LANES[e["cls"]]),
         "oneway": e["oneway"], "points": pts(ls.coords)}
    if e["name"]: d["name"] = e["name"]
    if e["bridge"]: d["bridge"] = True
    if e["tunnel"]: d["tunnel"] = True
    if e["link"]: d["link"] = True
    out_edges.append(d)
print("roads:", len(out_nodes), "nodes", len(out_edges), "edges", file=sys.stderr)

road_geom = unary_union([LineString(e["pts"]).buffer(HALF[e["cls"]] + 2.5, cap_style="flat" if False else "round", resolution=4)
                          for e in edges if not e["tunnel"]])

# ---------------- traffic lights ----------------
nxz = np.array([[n["x"], n["z"]] for n in out_nodes])
ndeg = np.array([deg[o] for o in used])
lights = {}; crossing = []
sig_pts = inf[(inf["class"] == "traffic_signals")]
for g in sig_pts.geom:
    if g.geom_type != "Point" or not CLIP.contains(g): continue
    d = np.hypot(nxz[:, 0] - g.x, nxz[:, 1] - g.y); d[ndeg < 3] = 1e9
    i = int(d.argmin())
    if d[i] < 30: lights.setdefault(i, 0); lights[i] += 1
    else: crossing.append(g)
out_lights = []
for i in sorted(lights):
    out_nodes[i]["signal"] = f"tl{len(out_lights)}"
    out_lights.append({"id": f"tl{len(out_lights)}", "node": out_nodes[i]["id"], "kind": "junction"})
# mid-block pedestrian lights: snap to nearest edge
from shapely.strtree import STRtree
elines = [LineString(e["points"]) for e in out_edges]
tree = STRtree(elines)
seen = []
for g in crossing:
    j = tree.nearest(g); L = elines[j]
    if L.distance(g) > 12: continue
    t = L.project(g); p = L.interpolate(t)
    if any(math.hypot(p.x - q[0], p.y - q[1]) < 25 for q in seen): continue
    seen.append((p.x, p.y))
    out_lights.append({"id": f"tl{len(out_lights)}", "kind": "crossing", "edge": out_edges[j]["id"],
                       "at": round(t / max(L.length, 1e-6), 3), "x": R(p.x), "z": R(p.y)})
print("lights:", len(out_lights), file=sys.stderr)

# ---------------- areas ----------------
def polys(g):
    if g.is_empty: return []
    if g.geom_type == "Polygon": return [g]
    return [p for p in getattr(g, "geoms", []) if p.geom_type == "Polygon"]
def poly_json(p, tol):
    p = p.simplify(tol)
    if p.is_empty or p.geom_type != "Polygon": return None
    d = {"outer": pts(list(p.exterior.coords)[:-1])}
    hs = [pts(list(h.coords)[:-1]) for h in p.interiors if Polygon(h).area > 50]
    if hs: d["holes"] = hs
    return d

areas = []
def add_area(kind, p, tol=1.5, **kw):
    pj = poly_json(p, tol)
    if not pj: return
    a = {"id": f"a{len(areas)}", "kind": kind}; a.update(kw); a.update(pj); areas.append(a)

water = unary_union([g for g in wat.geom if g.geom_type in ("Polygon", "MultiPolygon")]).intersection(CLIP).buffer(0)
for p in polys(water):
    if p.area > 150:
        nm = None
        for _, r in wat.iterrows():
            if isinstance(r["name"], str) and r.geom.geom_type in ("Polygon", "MultiPolygon") and r.geom.intersection(p).area > 0.5 * p.area: nm = r["name"]; break
        kw = {"name": nm} if nm else {}
        add_area("water", p, 2.0, **kw)

PARK = {"park", "village_green", "garden", "recreation_ground", "dog_park", "cemetery", "grave_yard", "meadow", "playground", "nature_reserve"}
pk = [g for _, r in lu.iterrows() if r["class"] in PARK or (r["class"] == "grass" and r.geom.area > 2500) for g in [r.geom]]
parks = unary_union(pk).intersection(CLIP).difference(water).difference(road_geom).buffer(-1).buffer(1)
for p in polys(parks):
    if p.area > 600:
        nm = None
        for _, r in lu[lu["class"].isin(PARK)].iterrows():
            if isinstance(r["name"], str) and r.geom.intersection(p).area > 0.4 * p.area: nm = r["name"]; break
        kw = {"name": nm} if nm else {}
        add_area("park", p, 1.5, **kw)

rail = unary_union([r.geom for _, r in lu.iterrows() if r["class"] == "railway"]).intersection(CLIP).difference(water).difference(road_geom)
rail = rail.buffer(-1).buffer(1)
for p in polys(rail):
    if p.area > 1500: add_area("rail", p, 2.0)

plaza = unary_union([r.geom for _, r in lu.iterrows() if r["class"] in ("pedestrian", "plaza")]).intersection(CLIP).difference(water).difference(road_geom).difference(parks)
for p in polys(plaza.buffer(-0.5).buffer(0.5)):
    if p.area > 400: add_area("plaza", p, 1.5)
taken = unary_union([water, parks, rail, plaza, road_geom])

# zones: everything left, classified by buildings / landuse
RES = {"residential", "apartments", "house", "detached", "terrace", "semidetached_house", "dormitory", "bungalow"}
COM = {"commercial", "retail", "office", "hotel", "supermarket", "kiosk"}
CIV = {"public", "civic", "government", "university", "school", "college", "kindergarten", "church", "cathedral", "chapel",
       "mosque", "synagogue", "temple", "hospital", "train_station", "transportation", "museum", "library", "fire_station", "religious"}
IND = {"industrial", "warehouse", "manufacture", "service"}
def bcat(c):
    if c in RES: return "residential"
    if c in COM: return "commercial"
    if c in CIV: return "civic"
    if c in IND: return "industrial"
    return None
bld["bcat"] = bld["class"].map(bcat)
import pandas as pd
bld["floors"] = [float(f) if pd.notna(f) and f > 0 else (float(h) / 3.3 if pd.notna(h) and h > 0 else None) for f, h in zip(bld.num_floors, bld.height)]
btree = STRtree(list(bld.geom)); LU_CAT = {"residential": "residential", "commercial": "commercial", "retail": "commercial",
    "industrial": "industrial", "school": "civic", "university": "civic", "college": "civic", "hospital": "civic", "religious": "civic", "kindergarten": "civic"}
lu_c = lu[lu["class"].isin(LU_CAT)]
lutree = STRtree(list(lu_c.geom))
free = CLIP.difference(taken)
nz = 0
for p in polys(free):
    if p.area < 250: continue
    p = p.buffer(-0.3).buffer(0.3)
    if p.is_empty: continue
    for q in polys(p):
        if q.area < 250: continue
        votes = collections.Counter(); cov = 0; fl = []
        for i in btree.query(q):
            b = bld.iloc[int(i)]; a = b.geom.intersection(q).area
            if a <= 0: continue
            cov += a
            if isinstance(b.bcat, str): votes[b.bcat] += a
            if b.floors is not None and b.floors == b.floors: fl += [b.floors] * max(1, int(a / 50))
        for i in lutree.query(q):
            r = lu_c.iloc[int(i)]; a = r.geom.intersection(q).area
            if a > 0: votes[LU_CAT[r["class"]]] += 0.35 * a
        tot = sum(votes.values())
        if not tot: zt = "mixed" if cov > 0.08 * q.area else "open"
        else:
            (top, tv), = votes.most_common(1)
            zt = top if tv / tot > 0.6 else ("mixed" if votes["residential"] and votes["commercial"] else top)
        dens = round(min(1.0, cov / q.area), 2)
        if zt == "open" and q.area < 1500: continue
        floors = [int(round(np.percentile(fl, 20))), int(round(np.percentile(fl, 80)))] if len(fl) >= 3 else None
        z = {"zone": zt, "density": dens}
        if floors: z["floors"] = [max(1, floors[0]), max(1, floors[1])]
        add_area("zone", q, 1.2, **z); nz += 1
print("areas:", collections.Counter(a["kind"] for a in areas), collections.Counter(a.get("zone") for a in areas if a["kind"] == "zone"), file=sys.stderr)

# ---------------- rails (lines) ----------------
rails = []
for _, r in seg[(seg.subtype == "rail") & seg["class"].isin(["standard_gauge", "light_rail"])].iterrows():
    tun = flag_spans(r.road_flags, "is_tunnel") if "road_flags" in r else []
    g = r.geom.intersection(CLIP)
    for p in ([g] if g.geom_type == "LineString" else [x for x in getattr(g, "geoms", []) if x.geom_type == "LineString"]):
        if p.length < 5: continue
        rails.append({"id": f"r{len(rails)}", "class": r["class"], "points": pts(p.simplify(1.0).coords)})

# ---------------- landmarks ----------------
LM = [  # (type, display name, building name regex or (lon,lat), model status)
    ("atlantic-hotel", "Hotel Atlantic", "^Atlantic$", "model", "NW"),
    ("rathaus", "Hamburger Rathaus", "^Rathaus$", "model", "NE"),
    ("hauptbahnhof", "Hamburg Hauptbahnhof", "^Hamburg Hauptbahnhof$", "todo"),
    ("dammtor-station", "Bahnhof Dammtor", "^Hamburg Dammtor Bahnhof$", "todo"),
    ("st-petri", "Hauptkirche St. Petri", "^Hauptkirche St. Petri$", "todo"),
    ("st-jacobi", "Hauptkirche St. Jacobi", "Hauptkirche St. Jacobi$", "todo"),
    ("st-katharinen", "Hauptkirche St. Katharinen", "^Hauptkirche St. Katharinen$", "todo"),
    ("st-michaelis", "Hauptkirche St. Michaelis (Michel)", "^Hauptkirche St. Michaelis$", "todo"),
    ("st-nikolai", "Hauptkirche St. Nikolai", "^Hauptkirche St. Nikolai$", "todo"),
    ("alsterhaus", "Alsterhaus", "^Alsterhaus$", "todo"),
    ("vier-jahreszeiten", "Hotel Vier Jahreszeiten", "^Vier Jahreszeiten$", "todo"),
    ("fontenay", "The Fontenay", "^The Fontenay$", "todo"),
    ("imam-ali-mosque", "Imam-Ali-Moschee (Blaue Moschee)", "^Imam-Ali-Moschee$", "todo"),
    ("schauspielhaus", "Deutsches Schauspielhaus", "^Deutsches Schauspielhaus$", "todo"),
    ("thalia-theater", "Thalia Theater", "^Thalia Theater$", "todo"),
    ("chilehaus", "Chilehaus", "^Chilehaus [ABC]$", "todo"),
    ("laeiszhalle", "Laeiszhalle", "^Laeiszhalle", "todo"),
    ("deichtorhallen", "Deichtorhallen", "^Deichtorhallen$", "todo"),
    ("university-main", "Universität Hamburg Hauptgebäude", "^Universität Hamburg - Hauptgebäude$", "todo"),
    ("heinrich-hertz-turm", "Heinrich-Hertz-Turm (Fernsehturm)", (9.97581, 53.56313), "todo"),
    ("alsterfontaene", "Alsterfontäne", (9.99578, 53.55507), "todo"),
    ("kunsthalle", "Hamburger Kunsthalle", (10.0030, 53.5556), "todo"),
]
import re
landmarks = []
FACE = {"N": (0, -1), "NE": (1, -1), "E": (1, 0), "SE": (1, 1), "S": (0, 1), "SW": (-1, 1), "W": (-1, 0), "NW": (-1, -1)}
for t, nm, q, st, *face in LM:
    if isinstance(q, tuple):
        x, z = proj(*q); g = Point(float(x), float(z))
        if t == "kunsthalle":  # unnamed in source: take the largest building there
            c = [bld.geom.iloc[int(i)] for i in btree.query(g.buffer(60))]
            c = [b for b in c if b.distance(g) < 60]
            g = max(c, key=lambda b: b.area) if c else g
    else:
        m = bld[bld.name.fillna("").str.contains(q)]
        if not len(m): print("landmark not found", nm, file=sys.stderr); continue
        g = unary_union(list(m.geom))
    if not CLIP.contains(g.centroid): print("outside", nm, file=sys.stderr); continue
    L = {"id": f"lm{len(landmarks)}", "type": t, "name": nm, "x": R(g.centroid.x), "z": R(g.centroid.y), "rotation": 0, "model": st}
    if g.geom_type != "Point":
        g2 = g.convex_hull if g.geom_type == "MultiPolygon" else g
        mrr = g2.minimum_rotated_rectangle; c = list(mrr.exterior.coords)
        e1 = (c[1][0] - c[0][0], c[1][1] - c[0][1]); e2 = (c[2][0] - c[1][0], c[2][1] - c[1][1])
        long = e1 if math.hypot(*e1) >= math.hypot(*e2) else e2
        r0 = math.degrees(math.atan2(long[1], long[0])) % 180
        if face:  # turn so the model's front (+Z) looks that way: +Z maps to (-sin r, cos r) on the map
            f = FACE[face[0]]
            r0 = max((r0 + k * 90 for k in range(4)), key=lambda r: -math.sin(math.radians(r)) * f[0] + math.cos(math.radians(r)) * f[1])
        L["rotation"] = round(r0 % 360, 1)
        L["footprint"] = pts(list(g2.simplify(0.8).exterior.coords)[:-1])
    landmarks.append(L)

# ---------------- regions (examples of per-area metadata) ----------------
def rp(lonlats): x, z = proj([a for a, _ in lonlats], [b for _, b in lonlats]); return [[R(a), R(b)] for a, b in zip(x, z)]
regions = [
    {"id": "rg0", "name": "Altstadt / Neustadt (city centre)", "polygon": rp([(9.975, 53.543), (10.009, 53.543), (10.009, 53.5545), (9.999, 53.5575), (9.985, 53.5585), (9.975, 53.556)]),
     "props": {"traffic": {"density": 0.8, "vehicles": {"car": 0.6, "taxi": 0.15, "bus": 0.1, "delivery": 0.15}},
               "pedestrians": {"density": 0.9, "mix": {"tourist": 0.35, "shopper": 0.35, "business": 0.3}}, "fareMultiplier": 1.2}},
    {"id": "rg1", "name": "St. Georg", "polygon": rp([(10.009, 53.543), (10.033, 53.543), (10.033, 53.5575), (10.016, 53.562), (10.0045, 53.558), (10.009, 53.5545)]),
     "props": {"traffic": {"density": 0.6}, "pedestrians": {"density": 0.7, "mix": {"local": 0.5, "tourist": 0.2, "nightlife": 0.3}}}},
    {"id": "rg2", "name": "Rotherbaum / Harvestehude", "polygon": rp([(9.975, 53.556), (9.985, 53.5585), (9.999, 53.5575), (9.998, 53.595), (9.975, 53.595)]),
     "props": {"traffic": {"density": 0.5, "vehicles": {"car": 0.8, "taxi": 0.05, "bus": 0.05, "delivery": 0.1}}, "pedestrians": {"density": 0.4, "mix": {"local": 0.6, "student": 0.4}}}},
    {"id": "rg3", "name": "Uhlenhorst / Winterhude", "polygon": rp([(10.016, 53.562), (10.033, 53.5575), (10.033, 53.595), (10.012, 53.595), (10.010, 53.575)]),
     "props": {"traffic": {"density": 0.45}, "pedestrians": {"density": 0.4, "mix": {"local": 0.8, "jogger": 0.2}}}},
]

def player_spawn(street="Jungfernstieg"):
    # middle of the longest edge of that street, facing along its drawing direction
    c = [e for e in out_edges if e.get("name") == street]
    e = max(c, key=lambda e: LineString(e["points"]).length)
    L = LineString(e["points"]); p = L.interpolate(0.5, normalized=True); q = L.interpolate(0.55, normalized=True)
    return {"x": R(p.x), "z": R(p.y), "heading": round(math.degrees(math.atan2(q.y - p.y, q.x - p.x)) % 360, 1), "edge": e["id"], "street": street}
xs = [p[0] for e in out_edges for p in e["points"]]; zs = [p[1] for e in out_edges for p in e["points"]]
cb = CLIP.bounds
level = {
    "format": "taxi-level", "version": 1,
    "meta": {"name": "Hamburg – Alster", "description": "Außen- and Binnenalster plus ~1 km in every direction.",
             "created": datetime.date.today().isoformat(),
             "source": "Overture Maps Foundation release 2026-12-16.0 (OpenStreetMap contributors)",
             "license": "Map data © OpenStreetMap contributors, ODbL 1.0; Overture Maps"},
    "geo": {"origin": {"lat": LAT0, "lon": LON0}, "projection": "equirectangular", "metersPerDegree": {"lon": round(KX, 3), "lat": KZ},
            "units": "m", "axes": "x = east, z = south (z = -north)", "bboxLonLat": list(BBOX)},
    "bounds": {"minX": R(cb[0]), "minZ": R(cb[1]), "maxX": R(cb[2]), "maxZ": R(cb[3])},
    "defaults": {
        "roadClasses": {c: {"halfWidth": HALF[c], "lanes": LANES[c], "sidewalk": 2.5} for c in DRIVE if c in HALF},
        "zoneTypes": {"residential": {"floors": [3, 5]}, "commercial": {"floors": [4, 7]}, "mixed": {"floors": [4, 6]},
                      "civic": {"floors": [2, 5]}, "industrial": {"floors": [1, 3]}, "open": {"floors": [0, 0]}},
        "trafficLight": {"cycle": 30, "yellow": 3}},
    "roads": {"nodes": out_nodes, "edges": out_edges},
    "trafficLights": out_lights,
    "areas": areas,
    "rails": rails,
    "landmarks": landmarks,
    "regions": regions,
    "spawns": {"player": player_spawn()},
}
json.dump(level, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"), allow_nan=False)
import os; print("wrote", OUT, os.path.getsize(OUT) // 1024, "KB", file=sys.stderr)
