import { create } from 'zustand';

export type LightingPreset = 'bluehour' | 'sunset' | 'day';
export type QualityTier = 'balanced' | 'ultra';
export type PlayMode = 'driving' | 'on_foot';
export type DrivableVehicleKind = 'rolls_royce' | 'hk_taxi' | 'hk_bus' | 'hk_mpv' | 'hk_tram';
export type CameraMode = 'chase' | 'far' | 'hood';

export interface ToastMessage {
  id: number;
  title: string;
  subtitle?: string;
  accent?: 'gold' | 'cyan' | 'red' | 'green';
}

export interface MinimapVehicleDot {
  x: number;
  z: number;
  kind: DrivableVehicleKind;
}

export interface MinimapCopDot {
  x: number;
  z: number;
  heading: number;
  pursuing: boolean;
}

export interface MinimapSnapshot {
  x: number;
  z: number;
  heading: number; // radians, 0 = -Z (north / Victoria Harbour)
  speedKmh: number;
  mode: PlayMode;
  rrX: number;
  rrZ: number;
  traffic: MinimapVehicleDot[];
  cops: MinimapCopDot[];
  roadblocks: Array<{ x: number; z: number }>;
  witnessPos: { x: number; z: number } | null;
}

export interface GameState {
  ready: boolean;
  loadingText: string;
  mode: PlayMode;
  activeVehicleKind: DrivableVehicleKind;
  vehicleLabel: string;
  rollsRoyceGlbLoaded: boolean;
  hkOsmLoaded: boolean;

  speedKmh: number;
  gear: string;
  rpm: number; // 0..1
  nitro: number; // 0..100
  durability: number; // 0..100
  isDrifting: boolean;
  isAirborne: boolean;
  cash: number;
  streetName: string;
  streetEn: string;

  lightingPreset: LightingPreset;
  rainEnabled: boolean;
  quality: QualityTier;
  cameraMode: CameraMode;
  muted: boolean;
  fps: number;
  helpOpen: boolean;

  interactPrompt: string | null;
  witnessAlert: { active: boolean; progress: number };
  wantedStars: number;
  wantedSpotted: boolean;
  evadeProgress: number;
  bustProgress: number;
  gameOverState: null | 'busted' | 'wasted';
  lastFine: number;
  paintName: string;
  trafficCount: number;
  pedCount: number;
  toast: ToastMessage | null;

  setReady: (ready: boolean, loadingText?: string) => void;
  setTelemetry: (patch: Partial<GameState>) => void;
  setLightingPreset: (preset: LightingPreset) => void;
  setRainEnabled: (on: boolean) => void;
  setQuality: (q: QualityTier) => void;
  setCameraMode: (mode: CameraMode) => void;
  setMuted: (muted: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  pushToast: (title: string, subtitle?: string, accent?: ToastMessage['accent']) => void;
  clearToast: () => void;
}

let toastSeq = 1;

export const useGameStore = create<GameState>((set) => ({
  ready: false,
  loadingText: '正在初始化维多利亚港实景引擎…',
  mode: 'driving',
  activeVehicleKind: 'rolls_royce',
  vehicleLabel: '劳斯莱斯幻影 Phantom VIII',
  rollsRoyceGlbLoaded: false,
  hkOsmLoaded: false,

  speedKmh: 0,
  gear: 'N',
  rpm: 0,
  nitro: 100,
  durability: 100,
  isDrifting: false,
  isAirborne: false,
  cash: 168000,
  streetName: '干諾道中',
  streetEn: 'CONNAUGHT RD CENTRAL',

  lightingPreset: 'bluehour', // 默认推荐：蓝调时刻·东方之珠夜景
  rainEnabled: false,
  quality: 'balanced',
  cameraMode: 'chase',
  muted: false,
  fps: 60,
  helpOpen: false,

  interactPrompt: null,
  witnessAlert: { active: false, progress: 0 },
  wantedStars: 0,
  wantedSpotted: false,
  evadeProgress: 0,
  bustProgress: 0,
  gameOverState: null,
  lastFine: 0,
  paintName: '午夜蓝 × 香槟银',
  trafficCount: 0,
  pedCount: 0,
  toast: null,

  setReady: (ready, loadingText = '') => set({ ready, loadingText }),
  setTelemetry: (patch) => set(patch),
  setLightingPreset: (lightingPreset) => set({ lightingPreset }),
  setRainEnabled: (rainEnabled) => set({ rainEnabled }),
  setQuality: (quality) => set({ quality }),
  setCameraMode: (cameraMode) => set({ cameraMode }),
  setMuted: (muted) => set({ muted }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  pushToast: (title, subtitle, accent = 'gold') =>
    set({ toast: { id: toastSeq++, title, subtitle, accent } }),
  clearToast: () => set({ toast: null }),
}));
