# Taxi – aesthetics test level

A small playable top-down city to test the look of a taxi driving game: flat clean colors, soft shadows, top-down camera. Built with [three.js](https://threejs.org) (r187, vendored in `lib/`), no build step.

![screenshot](docs/screenshot.png)

## Run it

ES modules need to be served over HTTP, so opening `index.html` from disk won't work:

```sh
python3 -m http.server 8000   # or: npx serve .
```

Then open http://localhost:8000.

## Controls

- **W / ↑** accelerate, **S / ↓** brake and reverse, **A D / ← →** steer
- **Space** handbrake, **R** or the Repair button repairs the taxi, **F** toggles the roof sign (lit = free)
- On touch screens: drag the joystick circle (bottom right). Up/down is throttle and brake/reverse, left/right is steering, both analog; release and it springs back to zero.
- The camera is close in when the taxi is stopped and zooms out the faster you drive.

## Fares

About a third of the pedestrians want a ride. While the roof sign is lit (free), they wave at the taxi when it is within ~30 m (yellow pulse under them). Stop with the taxi within 2 m of them and they walk to the rear door and get in. A pulsing coral ring marks a random destination; an arrow at the screen edge points to it when it's off screen. Stop inside the ring to drop them off.

## Files

- `index.html` – page, HUD, importmap (`three` → `./lib/three.module.js`)
- `game.js` – city layout, road graph, traffic lights, AI cars, pedestrians, taxi physics, camera
- `damage.js` – crash damage: dents the car body where it was hit, debris, smoke, and handling penalties (see the `damage-prototype` branch for the research write-up)
- `models.js` – all procedural models (cars, taxi, pedestrians, houses, hotel, Hotel Atlantic, Hamburg Rathaus, traffic lights, lamps, trees, parking lot, park)
- `models-preview.html` – model gallery (`?view=overview|vehicles|people|hotel|atlantic|atlanticFront|rathaus|rathausFront|rathausTower|houses|lots|street|signals|roofs|taxi`)
- `editor/` – level editor, `levels/` – level JSON files, `tools/osm-import/` – OSM → level converter
- `city.html` / `city.js` – drive a level file (`?level=` URL, default `levels/hamburg-alster.json`)
- `tools/` – headless Chrome scripts (puppeteer-core) used for screenshots and a simulation check

## Level editor

`editor/` is a 2D map editor for level files: open http://localhost:8000/editor/ while the server above runs. It loads `levels/hamburg-alster.json` (the Alster area of Hamburg, built from OpenStreetMap by `tools/osm-import/`), lets you draw and delete roads, zones, parks, water, traffic lights, landmarks and regions, and exports the result as JSON. Edits are kept in the browser until you export. The format is described in [`docs/level-format.md`](docs/level-format.md).

## Debug

`window.__game` exposes the player state, cars, pedestrians, keys, and `step(dt, n)` to advance the simulation without rendering.
