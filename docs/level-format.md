# Level format (`taxi-level`, version 1)

A level is one JSON file. The editor (`editor/`) reads and writes it, and the game loads it and fills in the 3D city: roads from the road graph, houses inside zones, trees in parks, models for landmarks.

The first level, `levels/hamburg-alster.json`, covers the Außen- and Binnenalster plus about 1 km in every direction (3.8 × 5.7 km). It is generated from OpenStreetMap data by `tools/osm-import/`.

## Conventions

- **Units are meters.** `x` points east, `z` points south, the same as the game (the camera looks down with north up). `y` (height) is never stored; everything sits on the ground.
- `geo` holds the projection, so any point converts back to latitude/longitude: `lon = origin.lon + x / metersPerDegree.lon`, `lat = origin.lat - z / metersPerDegree.lat`.
- Points are `[x, z]` pairs rounded to 0.1 m. Polygons are open rings (the last point is not repeated).
- Every feature has a stable string `id` (`n12`, `e40`, `tl3`, `a7`, `lm0`, `rg2`). References use ids, never array positions.
- **Every feature may carry `props`**, a free-form object for anything the format doesn't define yet. The editor shows it as a JSON box in the inspector and keeps it untouched. Unknown top-level keys and unknown feature keys must be preserved by tools that rewrite the file.

## Top level

```jsonc
{
  "format": "taxi-level", "version": 1,
  "meta":   { "name": "...", "description": "...", "created": "2026-12-17", "source": "...", "license": "..." },
  "geo":    { "origin": {"lat": 53.569, "lon": 10.004}, "projection": "equirectangular",
              "metersPerDegree": {"lon": 66185.1, "lat": 110574}, "units": "m", "axes": "x = east, z = south", "bboxLonLat": [...] },
  "bounds": { "minX": -1917.1, "minZ": -2874.9, "maxX": 1917.1, "maxZ": 2874.9 },
  "defaults": { "roadClasses": {...}, "zoneTypes": {...}, "trafficLight": {...} },
  "roads": { "nodes": [...], "edges": [...] },
  "trafficLights": [...],
  "areas": [...],
  "rails": [...],
  "landmarks": [...],
  "regions": [...],
  "spawns": { "player": { "x": 63, "z": 1323, "heading": 0 } }
}
```

## Roads: a graph

`roads.nodes` are junctions, dead ends and the joints where road attributes change:

```json
{ "id": "n12", "x": 63.2, "z": 1290.4, "signal": "tl5" }
```

`roads.edges` connect two nodes. `points` is the centre line including both end points, so curves are kept:

```json
{ "id": "e40", "from": "n12", "to": "n13", "class": "secondary", "lanes": 4, "lanesForward": 2, "lanesBackward": 2,
  "median": 1.6, "oneway": false, "name": "An der Alster", "bridge": true,
  "points": [[63.2, 1290.4], [80.1, 1275.0], [101.7, 1262.3]] }
```

- `class` is one of `primary`, `secondary`, `tertiary`, `residential`, `unclassified`, `living_street`.
- `oneway: true` means traffic only goes `from` → `to`.
- `lanes` is the total number of lanes. `lanesForward` (`from` → `to`) and `lanesBackward` say how they are split; they are used only when they add up to `lanes`, otherwise the lanes are split evenly (a one-way road has all lanes forward). If `lanes` is missing, `defaults.roadClasses[class].lanes` applies.
- `median` (optional, metres, two-way roads only) puts a raised strip between the two directions.
- Width is not stored. It follows from the lanes: `lanes × defaults.laneWidth + median + 2 × margin`, at least 6 m, where `margin` is `defaults.roadClasses[class].margin` (0.5 m once a road has three or more lanes). A `living_street` is 6 m (one-way) or 7 m wide. An edge can override this with `width` (metres of asphalt). Levels without `defaults.laneWidth` fall back to `defaults.roadClasses[class].halfWidth`. The sidewalk is added on both sides.
- Lanes sit to the right of the direction of travel (right-hand traffic): forward lanes right of the centre, lane 0 next to the centre or median.

The importer has no lane tags to work with, so it derives the lane count from the class and direction. It also tidies what OSM draws for big streets:

- Dual carriageways (two parallel one-way lines with the same name, up to 34 m apart) become one two-way edge along the middle with a `median`. Halves that have no clean twin stay as one-way edges.
- The 2–4 nodes that such streets leave at every intersection, and junctions joined by edges shorter than 16 m, are merged into one node, so each real intersection is one junction with one set of lights.
- Optional flags: `bridge`, `tunnel` (the game can skip drawing tunnels), `link` (slip road), `name`.
- The game builds its AI driving graph straight from this: one path per lane, offset from `points`; junction behaviour at nodes. It also paints the lane markings: dashes between lanes of one direction, a double line (or the median) between directions on roads with three or more lanes, dashes on two-lane roads, and stop lines at lights.

## Traffic lights

```json
{ "id": "tl5", "kind": "junction", "node": "n12" }
{ "id": "tl311", "kind": "crossing", "edge": "e40", "at": 0.42, "x": 88.0, "z": 1270.1 }
```

- `junction` lights control a whole intersection (the node also has `signal` pointing back at the light).
- `junction` lights get one signal head per incoming road, on the pavement to the right of the stop line. Roads running along the widest road share one green phase, the roads across it the other.
- `crossing` lights are mid-block pedestrian lights, placed at fraction `at` along the edge (`x`/`z` are a convenience copy). The importer drops crossing lights closer than 45 m to a junction that has lights.
- Optional: `cycle` and `offset` in seconds; otherwise `defaults.trafficLight` applies. A later version can add per-approach phases here.

## Areas

Polygons with a `kind`:

| kind | meaning | extra fields |
|---|---|---|
| `zone` | where the game spawns ordinary buildings | `zone`, `density`, `floors` |
| `park` | grass, trees, paths, playgrounds | `name` |
| `plaza` | paved pedestrian space | `name` |
| `water` | lakes, canals, the Alster | `name` |
| `rail` | railway yards and track beds | |

```json
{ "id": "a7", "kind": "zone", "zone": "residential", "density": 0.42, "floors": [4, 6],
  "outer": [[...], ...], "holes": [[[...], ...]] }
```

- `zone` is one of `residential`, `commercial`, `mixed`, `civic`, `industrial`, `open`. The game picks house models that fit the type.
- `density` (0–1) is roughly how much of the block is built over (from real building footprints). Use it for how tightly to pack houses.
- `floors` is `[min, max]`, taken from real building heights where they are known; otherwise use `defaults.zoneTypes[zone].floors`.
- Zone outlines already leave room for roads and sidewalks, but a loader should still keep houses clear of any road edge, since roads can be edited after zones were drawn.

## Rails

Railway centre lines for drawing tracks (not drivable): `{ "id": "r3", "class": "standard_gauge", "points": [...] }`.

## Landmarks

Unique buildings that need their own model:

```json
{ "id": "lm0", "type": "atlantic-hotel", "name": "Hotel Atlantic", "x": 63.6, "z": 1319.5,
  "rotation": 132.4, "model": "model", "footprint": [[...], ...] }
```

- `type` names the model to build (`createAtlanticHotel()` for `atlantic-hotel`). `model` is `model` when a 3D model exists, `todo` when it still has to be built.
- `rotation` is in degrees, clockwise on the map, 0 = facing east (+x). The game turns the model by it.
- `footprint` is the real building outline, for scale and so the loader can keep zone houses out of it.

## Regions: extra info for parts of the map

Regions are the extension point for things the game will need later per neighbourhood: kinds of cars, kinds of people, fares, time of day, events. They are polygons with free `props`:

```json
{ "id": "rg0", "name": "Altstadt / Neustadt (city centre)", "polygon": [[...], ...],
  "props": {
    "traffic":     { "density": 0.8, "vehicles": { "car": 0.6, "taxi": 0.15, "bus": 0.1, "delivery": 0.15 } },
    "pedestrians": { "density": 0.9, "mix": { "tourist": 0.35, "shopper": 0.35, "business": 0.3 } },
    "fareMultiplier": 1.2
  } }
```

How the game resolves a setting at a point:

1. the feature's own `props` (a single road, zone or landmark),
2. otherwise the smallest region containing the point,
3. otherwise `defaults`.

Nothing in `props` is required, so new keys can be added at any time without changing the version. Bump `version` only when an existing field changes meaning.

## Regenerating the Hamburg level

See `tools/osm-import/README.md`.
