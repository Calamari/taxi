# OSM import

Builds `levels/hamburg-alster.json` from OpenStreetMap data, read from the [Overture Maps](https://overturemaps.org) GeoParquet release on S3 (free, no key). Only the row groups that touch the bounding box are downloaded, so a run takes about a minute.

```sh
pip install pyarrow requests shapely pandas numpy
mkdir -p data
python3 fetch_overture.py theme=transportation/type=segment/ id,subtype,class,subclass,names,road_flags,level_rules,access_restrictions,connectors,geometry,bbox data/seg.parquet
python3 fetch_overture.py theme=base/type=land_use/ id,subtype,class,names,geometry,bbox data/landuse.parquet
python3 fetch_overture.py theme=base/type=water/ id,subtype,class,names,geometry,bbox data/water.parquet
python3 fetch_overture.py theme=base/type=infrastructure/ id,subtype,class,names,geometry,bbox data/infra.parquet
python3 fetch_overture.py theme=buildings/type=building/ id,subtype,class,names,height,num_floors,geometry,bbox data/bld.parquet
python3 build_level.py data ../../levels/hamburg-alster.json
```

The bounding box (`BBOX`) and release (`REL`) are constants at the top of both scripts. For another city, change the box, the landmark list and the example regions in `build_level.py`.

What `build_level.py` does:

- **Roads**: drivable OSM classes only (no service roads, footways or cycleways), split into a graph at shared vertices, chains merged so edges run junction to junction, one-way from access restrictions, bridge and tunnel flags.
- **Traffic lights**: OSM `traffic_signals` points snapped to the nearest junction within 30 m. Signals further away become mid-block crossing lights on the nearest road.
- **Water, parks, plazas, rail yards**: land use and water polygons, merged and clipped so they don't cover roads.
- **Zones**: everything left between roads. Each block is typed by the area of real buildings inside it (residential / commercial / civic / industrial, otherwise mixed), with `density` from building coverage and `floors` from building heights.
- **Landmarks**: a hand-picked list matched against named buildings, with footprint and orientation.
- **Regions**: four rough example districts with sample traffic and pedestrian settings.

Map data © OpenStreetMap contributors (ODbL), via Overture Maps.
