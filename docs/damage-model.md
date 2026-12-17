# Car damage model: research and prototype

Try it: serve the repo (`python3 -m http.server 8000`) and open `damage-prototype.html`. Click or tap a car to hit it there; the slider sets impact speed. Buttons: Auto crash, Repair, Zoom.

![after auto crash](damage-4-autocrash.png)

## Recommendation

CPU vertex deformation on a per-car merged geometry, plus a light layer of part effects. It changes the silhouette (the strongest cue from a top-down camera), dents land exactly where the car was hit, and it stays in the flat low-poly style.

How `damage.js` works (`models.js` is untouched):

- **Conversion:** `makeDamageable(car)` replaces the car's shared-geometry meshes with per-instance merged layers: one vertex-coloured paint layer (body, glass, wheels, trim) plus one layer per special material (lights, taxi sign/checker). 3 draw calls per car, 6 for the taxi. `setBrake` keeps working.
- **Vertex density:** soft panels are tessellated by longest-edge bisection to 0.42 m edges (crack-free, chunky facets). Cars go from ~550 to 3.0–4.4k triangles.
- **Impact:** `impact(point, dir, depth)` pushes vertices along the impact direction with a smoothstep falloff and low-frequency noise. Hood and trunk buckle upward around the dent.
- **Clamp:** a rigid passenger cell and a stiffer roof keep cars from inverting; after 14 heavy hits they still read as cars.
- **Shading:** flat normals and per-triangle tint (scuffed paint, bare metal, shattered glass) are recomputed only for touched triangles.
- **Parts:** lights, mirrors, grille and plate ride the dent and can break off as debris; paint/glass chips at the contact point; smoke above 0.75 front damage.
- **Repair** restores the rest arrays exactly.

![wreck after 14 hits](damage-5-wreck.png)

## Alternatives considered

| Option | Verdict |
|---|---|
| Morph targets per zone | Cheap and keeps shared geometry, but every front hit looks the same and isn't localised. Fallback for distant AI cars. |
| Vertex-shader impact uniforms | No CPU updates, but needs the same merge and tessellation, a patched Lambert and shadow depth material, and a hard cap on impacts. Saves under 1 ms per crash. |
| Parts only | Cheap, but the models have no separate hood/doors/bumpers and the silhouette never changes. Good as a supplement. |

## Integrating into the game

1. In `game.js`, import `makeDamageable`, `DamageFX`, `speedToDepth`; create one `DamageFX(scene)` and call `fx.update(dt, damagedCtrls)` each frame.
2. Convert lazily with `makeDamageable(mesh, { fx })` on a car's first real impact, so undamaged cars keep shared caches. Pre-convert the taxi at load.
3. In `pushPlayer`, when `vn < -2` (≈7 km/h): contact point `(cx - nx*CAR_R, 0.6, cz - nz*CAR_R)`, call `taxiDmg.impactWorld(point, (nx,0,nz), -vn)`; for the other car use the opposite normal and relative speed.
4. `ctrl.zones.{front, rear, left, right}` accumulate 0..1 damage per zone.
5. Optional: `ctrl.handling()` returns `topSpeed`, `accel`, `steerPull`, `grip` multipliers (written, not yet exercised).
6. Tag parts in `models.js` (`mesh.userData.part = 'wheel' | 'mirror' | 'headlight' …`) to replace heuristics; optionally add real bumper meshes to knock off.
7. Later: respawn or repair AI wrecks; merged per-type templates for all cars to cut draw calls.

## Performance

- Per impact: mean 0.57–0.77 ms, p95 0.9–1.6 ms (headless desktop Chrome, software GL). Repair 0.04 ms. Zero per-frame cost.
- Phones not measured; expect a few ms per crash.
- About 0.5 MB per damaged car. Debris and smoke are capped (70/40); move to an `InstancedMesh` pool for production.

## Open questions

- At high zoom light scrapes don't read; only smoke and debris do. Exaggerate dents with zoom or speed?
- Shattered glass looks a bit like grey rock up close; needs a polish pass.
- A ~50 km/h T-bone gives only ~27 cm of dent; the speed-to-depth curve may want to be steeper.
- Gameplay: should AI cars react to damage, and is there a wreck or repair-shop loop?
