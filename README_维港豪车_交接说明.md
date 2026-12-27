# 《维港豪车 · HONG KONG HARBOUR》交接说明

本文件夹包含从 `leoquant-daily-hub`（commit `6e16e7d`）完整拷贝的 **《维港豪车 · HONG KONG HARBOUR》** 3D 开放世界项目（已排除 `node_modules`）。

## 目录结构

- `games-src/neon-bay/` — 完整源码工程（`Vite + React + TypeScript + Three.js + @dimforge/rapier3d-compat + Zustand`）
  - `src/rendering/`：`environment.ts`（GLSL 蓝调夜空 + `RGBELoader` 真实 HDRI IBL + `FogExp2`）、`water.ts`（GLSL 维多利亚港波纹与纵向高楼灯光倒影水体）、`postProcessing.ts`（Selective HDR `UnrealBloomPass` + `OutputPass`）
  - `src/world/hongkong/`：`hkTextures.ts`（深蓝玻璃幕墙、花岗岩拼砖、沥青、双语路牌、灯牌）、`hkMapData.ts`（中环道路、地标、Pay 'n' Spray、出生点）、`hkCityBuilder.ts`（中银大厦、Two IFC、怡和大厦、汇丰总行、中环中心、旋转摩天轮、天星码头与天星小轮、通透不锈钢护栏、球形路灯与地面暖光晕）
  - `src/vehicles/rolls-royce/`：`rollsRoyceBuilder.ts`（双拼清漆劳斯莱斯幻影 VIII 参模 + `.glb` 自动热加载 + 5 套高定双拼车漆 + 香港红的/双层巴士/叮叮电车/商务 MPV）、`rollsRoyceSpec.ts`（2560 kg 魔毯悬架参数）
  - `src/physics/`：`hkPhysicsWorld.ts`（Rapier3D 静态城市碰撞）、`raycastVehicle.ts`（四轮独立悬架 Raycast Vehicle，含 `resetForces/resetTorques` 与速度钳制）
  - `src/ai/`：`playerCharacter.ts`（`player.glb` 骨骼动画角色 `Idle/Walk/Run`）、`pedestrianManager.ts`（28 名维港行人 FSM）、`trafficManager.ts`（20 辆靠左行驶香港车流）、`policeManager.ts`（HKPF 蓝白格警车视锥追缉、6.0m 合围与路障）
  - `src/systems/`：`wantedSystem.ts`（1–5★ 通缉与拘捕/消星状态机）、`audioEngine.ts`（引擎、轮胎啸叫、香港斑马线提示音、叮叮电车铃、港警 Hi-Lo 警笛）、`cameraController.ts`
  - `src/ui/`：`HudOverlay.tsx`（极简电影 HUD + `⚙ 场景设置` 折叠抽屉）、`Minimap.tsx`（中环 GPS 雷达小地图）
  - `public/hdr/hk_night.hdr` — Poly Haven CC0 蓝调江景 HDRI（1.6 MB）
  - `public/models/player.glb` — Three.js 官方 MIT 骨骼动画角色（2.1 MB）
- `frontend/games/neon-bay/` — 已构建可直接托管的静态产物（含 `index.html`、`assets/`、`hdr/hk_night.hdr`、`models/player.glb`）
- `tools/colab/` — Google Colab 资产生成工具包
  - `generate_rolls_royce_3d.ipynb` — 劳斯莱斯幻影三视图转四轮分离 `.glb`
  - `fetch_hongkong_osm_map.ipynb` — OpenStreetMap 中环真实路网与建筑抓取导出 `hk_central_map.json`

## 常用命令

```bash
cd games-src/neon-bay
npm install
npx tsc --noEmit && npm run build
```

## 热加载自定义资产路径（零改代码生效）

- 主角模型：`frontend/games/neon-bay/models/player.glb`（同步一份到 `games-src/neon-bay/public/models/player.glb`）
- 劳斯莱斯精模：`frontend/games/neon-bay/models/rolls_royce_phantom.glb`
- 夜空 HDRI：`frontend/games/neon-bay/hdr/hk_night.hdr`
- OSM 中环地图：`frontend/games/neon-bay/data/hk_central_map.json`

## 后端接口约定

- `GET /api/neon-bay/assets` 返回 `{ "ok": true, "rollsRoyceGlb": bool, "playerGlb": bool, "hkNightHdr": bool, "hkOsmMap": bool }`
- 静态 MIME：`.wasm` → `application/wasm`、`.glb` → `model/gltf-binary`、`.hdr` → `application/octet-stream`、`.json` → `application/json`
