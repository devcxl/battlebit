# First-person asset notices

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
