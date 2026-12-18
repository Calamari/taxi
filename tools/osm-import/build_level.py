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
LANES = {"primary": 4, "secondary": 2, "tertiary": 2, "residential": 2, "unclassified": 2, "living_street": 2, "motorway": 4, "trunk": 4}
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

# ---- lanes: the extract carries no lane tags, so they come from class + direction ----
LANE_W = 3.2
MARGIN = {"motorway": 0.5, "trunk": 0.5, "primary": 0.5, "secondary": 1.2, "tertiary": 1.2, "residential": 1.0,
          "unclassified": 1.0, "living_street": 0.3}
MEDIAN = 1.6
def set_lanes(e):
    big = e["cls"] in ("motorway", "trunk", "primary")
    if e["cls"] == "living_street": e["lf"], e["lb"] = 1, (0 if e["oneway"] else 1)
    elif e["oneway"]: e["lf"], e["lb"] = (1 if e["link"] else 2 if big or e["cls"] == "secondary" else 1), 0
    else: e["lf"], e["lb"] = (2, 2) if big and not e["link"] else (1, 1)
    e["median"] = 0
def road_width(cls, lanes, median=0):
    if cls == "living_street": return 7.0 if lanes > 1 else 6.0
    return max(6.0, lanes * LANE_W + median + 2 * (0.5 if lanes >= 3 else MARGIN.get(cls, 1.0)))
for e in edges: set_lanes(e)

# merge degree-2 chains with identical attributes
def sig(e): return (e["cls"], e["name"], e["oneway"], e["bridge"], e["tunnel"], e["link"], e["lf"], e["lb"], e["median"])
def merge_chains(edges):
    edges = list(edges)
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
            if e1["oneway"] or e1["lf"] != e1["lb"]:  # need head-to-tail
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
    return [e for e in edges if e is not None]
edges = merge_chains(edges)
print("raw graph:", len({e["a"] for e in edges} | {e["b"] for e in edges}), "nodes", len(edges), "edges", file=sys.stderr)

# ---- dual carriageways and junction clusters ----
# OSM draws big streets as two parallel one-way lines, which gives 2-4 nodes per real intersection.
# 1. find one-way edges that have an opposite one-way twin of the same name on their left,
# 2. give every node of one carriageway a matching node on the twin (splitting it where needed),
# 3. contract matched nodes and very short junction-to-junction edges into one node,
# 4. replace twin edges between the same two nodes by a single two-way edge with a median.
from shapely.strtree import STRtree
from shapely.ops import substring
DUAL_MAX = 34.0      # max distance between the two carriageways
SHORT = 16.0         # junction-to-junction edges shorter than this are contracted
def unit(ls, t):
    p0 = ls.interpolate(max(0, t - 1)); p1 = ls.interpolate(min(ls.length, t + 1))
    dx, dz = p1.x - p0.x, p1.y - p0.y; L = math.hypot(dx, dz) or 1
    return dx / L, dz / L
ow = [i for i, e in enumerate(edges) if e["oneway"] and e["name"] and not e["tunnel"]]
ogeo = [LineString(edges[i]["pts"]) for i in ow]
otree = STRtree(ogeo)
for e in edges: e["dual"] = False
for k, i in enumerate(ow):
    g = ogeo[k]; n = max(2, int(g.length / 8)); hits = 0
    for s in range(n):
        t = (s + 0.5) / n * g.length; p = g.interpolate(t); d = unit(g, t)
        for j in otree.query(p.buffer(DUAL_MAX)):
            j = int(j)
            if j == k or edges[ow[j]]["name"] != edges[i]["name"]: continue
            h = ogeo[j]; u = h.project(p); q = h.interpolate(u); dist = p.distance(q)
            if dist < 3 or dist > DUAL_MAX: continue
            dd = unit(h, u)
            if d[0] * dd[0] + d[1] * dd[1] > -0.6: continue
            if (q.x - p.x) * (-d[1]) + (q.y - p.y) * d[0] > 0: continue  # twin must be on the left
            hits += 1; break
    if hits >= 0.5 * n: edges[i]["dual"] = True
dual = [i for i in ow if edges[i]["dual"]]
print("dual carriageway edges:", len(dual), file=sys.stderr)

parent = list(range(len(nodes)))
def find(x):
    while parent[x] != x: parent[x] = parent[parent[x]]; x = parent[x]
    return x
def union(x, y):
    x, y = find(x), find(y)
    if x != y: parent[max(x, y)] = min(x, y)
dgeo = {i: LineString(edges[i]["pts"]) for i in dual}
dlist = list(dual); dtree = STRtree([dgeo[i] for i in dlist])
splits = collections.defaultdict(list)   # edge index -> [(distance along, node to join)]
for i in dual:
    e = edges[i]
    for n, t_end in ((e["a"], 0.0), (e["b"], dgeo[i].length)):
        p = Point(nodes[n]); best = None; d = unit(dgeo[i], t_end)
        for j in dtree.query(p.buffer(DUAL_MAX)):
            j = dlist[int(j)]; o = edges[j]
            if j == i or o["name"] != e["name"] or n in (o["a"], o["b"]): continue
            h = dgeo[j]; u = h.project(p); q = h.interpolate(u); dist = p.distance(q)
            if dist > DUAL_MAX: continue
            dd = unit(h, u)
            if d[0] * dd[0] + d[1] * dd[1] > -0.5: continue                       # same carriageway further on
            if dist > 1 and (q.x - p.x) * (-d[1]) + (q.y - p.y) * d[0] > 0: continue  # twin is on the left
            if best is None or dist < best[0]: best = (dist, j)
        if not best: continue
        j = best[1]; g = dgeo[j]; u = g.project(p)
        if u < 10: union(n, edges[j]["a"])
        elif u > g.length - 10: union(n, edges[j]["b"])
        else: splits[j].append((u, n))
for j, sp in splits.items():
    e = edges[j]; g = dgeo[j]; sp.sort()
    cuts = []  # [u, [nodes]]
    for u, n in sp:
        if cuts and u - cuts[-1][0] < 10: cuts[-1][1].append(n)
        else: cuts.append([u, [n]])
    prev_u, prev_n = 0.0, e["a"]; first = True
    for u, ns in cuts + [[g.length, None]]:
        c = list(substring(g, prev_u, u).coords)
        if ns is None: nn = e["b"]
        else:
            nn = len(nodes); nodes.append([c[-1][0], c[-1][1]]); parent.append(nn)
            for n in ns: union(n, nn)
        piece = dict(e); piece.update(a=prev_n, b=nn, pts=c)
        if first: edges[j] = piece; first = False
        else: edges.append(piece)
        prev_u, prev_n = u, nn
# short edges between two junctions
deg0 = collections.Counter()
for e in edges: deg0[e["a"]] += 1; deg0[e["b"]] += 1
for e in edges:
    if e["tunnel"] or e["a"] == e["b"]: continue
    if LineString(e["pts"]).length < SHORT and deg0[e["a"]] >= 3 and deg0[e["b"]] >= 3: union(e["a"], e["b"])
# cluster centres
members = collections.defaultdict(list)
for n in {x for e in edges for x in (e["a"], e["b"])}: members[find(n)].append(n)
centre = {}
for r, ms in members.items():
    centre[r] = [sum(nodes[m][0] for m in ms) / len(ms), sum(nodes[m][1] for m in ms) / len(ms)]
big = sorted(((max(math.hypot(nodes[m][0] - centre[r][0], nodes[m][1] - centre[r][1]) for m in ms), len(ms), round(centre[r][0]), round(centre[r][1])) for r, ms in members.items() if len(ms) > 1), reverse=True)
print("junction clusters:", len(big), "largest radius/size:", [(round(a, 1), *b) for a, *b in big[:8]], file=sys.stderr)
def refit(pts, A, B):
    ls = LineString(pts); L = ls.length
    da = math.hypot(pts[0][0] - A[0], pts[0][1] - A[1]); db = math.hypot(pts[-1][0] - B[0], pts[-1][1] - B[1])
    ca = 0 if da < 0.05 else da + 6; cb = 0 if db < 0.05 else db + 6
    if ca + cb >= L - 1: return [tuple(A), tuple(B)]
    mid = list(substring(ls, ca, L - cb).coords)
    return ([tuple(A)] if ca else []) + mid + ([tuple(B)] if cb else [])
ne = []
for e in edges:
    a, b = find(e["a"]), find(e["b"])
    pts_ = refit(e["pts"], centre[a], centre[b])
    L = LineString(pts_).length
    if a == b and L < 90: continue          # connector / u-turn inside a junction
    if L < 0.5: continue
    m = dict(e); m.update(a=a, b=b, pts=pts_); ne.append(m)
for r, c in centre.items(): nodes[r] = c
edges = ne

# twins between the same two nodes -> one two-way road; other near-duplicates are dropped
RANK = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street"]
def midline(p1, p2):
    l1, l2 = LineString(p1), LineString(p2); n = max(2, int(max(l1.length, l2.length) / 6))
    out = []
    for k in range(n + 1):
        a = l1.interpolate(k / n, normalized=True); b = l2.interpolate(k / n, normalized=True)
        out.append(((a.x + b.x) / 2, (a.y + b.y) / 2))
    return out
groups = collections.defaultdict(list)
for i, e in enumerate(edges):
    if e["a"] != e["b"]: groups[frozenset((e["a"], e["b"]))].append(i)
drop = set(); nmerged = 0
for key_, idx in groups.items():
    if len(idx) < 2: continue
    idx = [i for i in idx if not edges[i]["tunnel"]]
    done = False
    for i in idx:
        for j in idx:
            e1, e2 = edges[i], edges[j]
            if done or i >= j or i in drop or j in drop: continue
            if not (e1["oneway"] and e2["oneway"] and e1["a"] == e2["b"]): continue
            if LineString(e1["pts"]).hausdorff_distance(LineString(e2["pts"][::-1])) > DUAL_MAX + 12: continue
            e1["pts"] = midline(e1["pts"], e2["pts"][::-1]); e1["oneway"] = False
            e1["lb"] = e2["lf"]; e1["median"] = MEDIAN; e1["link"] = False
            e1["bridge"] = e1["bridge"] and e2["bridge"]
            if RANK.index(e2["cls"]) < RANK.index(e1["cls"]) or not e1["name"]: e1["cls"] = e2["cls"]; e1["name"] = e2["name"]
            drop.add(j); nmerged += 1
    rest = sorted((i for i in idx if i not in drop), key=lambda i: (edges[i]["link"], edges[i]["oneway"], RANK.index(edges[i]["cls"])))
    kept = []
    for i in rest:
        e = edges[i]; g = LineString(e["pts"])
        dup = False
        for k in kept:
            o = edges[k]
            if g.hausdorff_distance(LineString(o["pts"] if o["a"] == e["a"] else o["pts"][::-1])) < 30 and (not o["oneway"] or (e["oneway"] and o["a"] == e["a"])):
                dup = True; break
        if dup: drop.add(i)
        else: kept.append(i)
edges = [e for i, e in enumerate(edges) if i not in drop]
print("merged carriageway pairs:", nmerged, "dropped duplicates:", len(drop) - nmerged, file=sys.stderr)
edges = merge_chains(edges)
left = [e for e in edges if e["oneway"] and e["dual"]]
print("carriageway halves left unpaired:", len(left), "total m:", round(sum(LineString(e["pts"]).length for e in left)), file=sys.stderr)

used = sorted({e["a"] for e in edges} | {e["b"] for e in edges})
remap = {o: i for i, o in enumerate(used)}
deg = collections.Counter()
for e in edges: deg[e["a"]] += 1; deg[e["b"]] += 1
out_nodes = [{"id": f"n{remap[o]}", "x": R(nodes[o][0]), "z": R(nodes[o][1])} for o in used]
out_edges = []
for i, e in enumerate(edges):
    ls = LineString(e["pts"]).simplify(0.8)
    e["width"] = road_width(e["cls"], e["lf"] + e["lb"], e["median"])
    d = {"id": f"e{i}", "from": f"n{remap[e['a']]}", "to": f"n{remap[e['b']]}", "class": e["cls"],
         "lanes": e["lf"] + e["lb"], "lanesForward": e["lf"], "lanesBackward": e["lb"],
         "oneway": e["oneway"], "points": pts(ls.coords)}
    d["points"][0] = [out_nodes[remap[e["a"]]]["x"], out_nodes[remap[e["a"]]]["z"]]
    d["points"][-1] = [out_nodes[remap[e["b"]]]["x"], out_nodes[remap[e["b"]]]["z"]]
    if e["median"]: d["median"] = e["median"]
    if e["name"]: d["name"] = e["name"]
    if e["bridge"]: d["bridge"] = True
    if e["tunnel"]: d["tunnel"] = True
    if e["link"]: d["link"] = True
    out_edges.append(d)
print("roads:", len(out_nodes), "nodes", len(out_edges), "edges", file=sys.stderr)

road_geom = unary_union([LineString(e["pts"]).buffer(e["width"] / 2 + 2.5, cap_style="flat" if False else "round", resolution=4)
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
    if d[i] < 35: lights.setdefault(i, 0); lights[i] += 1
    else: crossing.append(g)
out_lights = []
for i in sorted(lights):
    out_nodes[i]["signal"] = f"tl{len(out_lights)}"
    out_lights.append({"id": f"tl{len(out_lights)}", "node": out_nodes[i]["id"], "kind": "junction"})
# mid-block pedestrian lights: snap to nearest edge
elines = [LineString(e["points"]) for e in out_edges]
tree = STRtree(elines)
seen = []
for g in crossing:
    j = tree.nearest(g); L = elines[j]
    if L.distance(g) > 12: continue
    t = L.project(g); p = L.interpolate(t)
    if any(math.hypot(p.x - q[0], p.y - q[1]) < 30 for q in seen): continue
    if any(math.hypot(p.x - nxz[i][0], p.y - nxz[i][1]) < 45 for i in lights): continue  # belongs to a junction's light set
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
    # stand in the first forward lane, not on the centre line or the median
    lf, lb = e["lanesForward"], e["lanesBackward"]
    off = (lb - lf) * LANE_W / 2 + e.get("median", 0) / 2 + LANE_W / 2 if lf + lb > 1 else 0
    hx, hz = q.x - p.x, q.y - p.y; hl = math.hypot(hx, hz) or 1
    p = Point(p.x - hz / hl * off, p.y + hx / hl * off)
    return {"x": R(p.x), "z": R(p.y), "heading": round(math.degrees(math.atan2(hz, hx)) % 360, 1), "edge": e["id"], "street": street}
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
        "laneWidth": LANE_W,
        "roadClasses": {c: {"halfWidth": road_width(c, LANES[c]) / 2, "lanes": LANES[c], "margin": MARGIN[c], "sidewalk": 2.5} for c in DRIVE if c in HALF},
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
