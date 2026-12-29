# IRON SLIP 3D

Pure-mouse photorealistic first-person 3D boxing game built on **Three.js 0.170.0 ES Modules** (no bundler, no `npm install`).

## Assets & Attribution
- **Powered by Poly Haven** (CC0 HDRIs & PBR textures) via `scripts/fetch_assets.mjs`.
- Missing external assets seamlessly fall back to high-resolution procedural PBR maps and `RoomEnvironment` inside `src/assets_loader.js` so the game always boots cleanly.

## Hot-Swapping a Custom Opponent Rig
Place a Mixamo/rigged GLB file at:
```
assets/models/opponent.glb
```
`src/assets_loader.js` will automatically detect and expose it as `opponentGltf` without code changes.
