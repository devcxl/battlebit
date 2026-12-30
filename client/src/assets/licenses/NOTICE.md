# First-person and scene asset notices

## `models/fp/rifle_hands.glb`

- Title: Low Poly FPS Rifle and Hands (`rifle.glb`)
- Author: Robin Lamb
- Source: https://opengameart.org/content/low-poly-fps-rifle-and-hands
- Download: https://opengameart.org/sites/default/files/rifle_0.zip
- License: CC0 1.0 Universal (public domain dedication) — see `CC0-1.0.txt`
- Original SHA-256 (`rifle.glb`): `96fb56cca8bcc2c73e0c3870924d8b1bfd2986b5f4fc4aca3e8483d57e656b0c`
- Size: 56,920 bytes
- Contents: gun + two hands (3 skinned meshes), 1 skin, 1 `fire` animation clip, 492 triangles. No embedded textures; PBR materials are created at runtime in `client/src/render/first-person-gltf.ts`.
- Local changes: extracted `rifle.glb` unchanged; runtime scaling/orientation normalization and procedural PBR material overrides only.
- Raw archive/original `.blend`/`.fbx`/`.obj` are not stored in the repository.

Full metadata is recorded in `ASSET_MANIFEST.json`.

## Golden Frontline scene assets (CC0, Poly Haven)

All Golden Frontline scene textures, HDRI and props are Poly Haven CC0-1.0 assets converted offline by `tools/scene-import/build-golden-scene-assets.py`. Raw source files are not stored in the repository; per-file SHA-256, source URLs, authors and local changes are recorded in `ASSET_MANIFEST.json` (ids prefixed `golden_scene_`).

| Asset | Author | Source | License | Runtime files |
| --- | --- | --- | --- | --- |
| Poly Haven asphalt_02 PBR texture set | Rob Tuytel | https://polyhaven.com/a/asphalt_02 | CC0-1.0 | diffuse.webp, normal.webp, arm.webp |
| Poly Haven grass_ground PBR texture set | Charlotte Baglioni | https://polyhaven.com/a/grass_ground | CC0-1.0 | diffuse.webp, normal.webp, arm.webp |
| Poly Haven brown_mud_03 PBR texture set | Rob Tuytel | https://polyhaven.com/a/brown_mud_03 | CC0-1.0 | diffuse.webp, normal.webp, arm.webp |
| Poly Haven concrete_wall_004 PBR texture set | Dario Barresi + Charlotte Baglioni | https://polyhaven.com/a/concrete_wall_004 | CC0-1.0 | diffuse.webp, normal.webp, arm.webp |
| Wasteland Clouds Pure Sky (512x256 HDRI) | Jarod Guest (Sky Edits) + Sergej Majboroda (Original) | https://polyhaven.com/a/wasteland_clouds_puresky | CC0-1.0 | wasteland_clouds_puresky_512.hdr |
| Poly Haven Concrete Road Barrier | Amal Kumar | https://polyhaven.com/a/concrete_road_barrier | CC0-1.0 | barrier.glb |
| Poly Haven Old Military Crate (variant a) | Jack Mavar | https://polyhaven.com/a/old_military_crate | CC0-1.0 | crate.glb |
| Poly Haven Rock 07 | Jenelle van Heerden | https://polyhaven.com/a/rock_07 | CC0-1.0 | rock.glb |
| Poly Haven Shrub 03 (4-variant cluster) | Rico Cilliers | https://polyhaven.com/a/shrub_03 | CC0-1.0 | shrub.glb |
| Poly Haven Ammo Box | DanKit | https://polyhaven.com/a/ammo_box | CC0-1.0 | ammo_box.glb |
| Poly Haven Modular Fort 01 (wall_thin_straight_02) | Rico Cilliers | https://polyhaven.com/a/modular_fort_01 | CC0-1.0 | fort_wall.glb |
