import { create } from 'zustand';

export type WeatherMode = 'clear' | 'sunset' | 'rain';
export type VehiclePresetId = 'supercar' | 'muscle' | 'police' | 'suv' | 'taxi';
export type CameraMode = 'chase' | 'far' | 'hood';

export interface ToastMessage {
  id: number;
  title: string;
  subtitle?: string;
  accent?: 'cyan' | 'pink' | 'amber' | 'green';
}

export interface StuntStats {
  bestDistance: number;
  totalCashEarned: number;
  lastAirTime: number;
  lastDistance: number;
}

export interface MinimapSnapshot {
  x: number;
  z: number;
  heading: number; // radians, 0 = -Z (north)
  speedKmh: number;
}

export interface GameState {
  ready: boolean;
  loadingText: string;
  speedKmh: number;
  gear: string;
  rpm: number; // 0..1
  nitro: number; // 0..100
  durability: number; // 0..100
  isDrifting: boolean;
  isAirborne: boolean;
  cash: number;
  district: string;
  districtEn: string;
  timeOfDay: number; // 0..24 hours
  autoCycle: boolean;
  weather: WeatherMode;
  vehiclePreset: VehiclePresetId;
  vehicleColor: string;
  cameraMode: CameraMode;
  muted: boolean;
  fps: number;
  toast: ToastMessage | null;
  stuntStats: StuntStats;
  helpOpen: boolean;

  setReady: (ready: boolean, loadingText?: string) => void;
  setTelemetry: (patch: Partial<Pick<GameState, 'speedKmh' | 'gear' | 'rpm' | 'nitro' | 'durability' | 'isDrifting' | 'isAirborne' | 'district' | 'districtEn' | 'timeOfDay' | 'fps'>>) => void;
  setWeather: (weather: WeatherMode) => void;
  setTimeOfDay: (hour: number) => void;
  setAutoCycle: (on: boolean) => void;
  setVehiclePreset: (preset: VehiclePresetId) => void;
  setVehicleColor: (color: string) => void;
  setCameraMode: (mode: CameraMode) => void;
  setMuted: (muted: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  addCash: (amount: number) => void;
  recordStunt: (distance: number, airTime: number, reward: number) => void;
  pushToast: (title: string, subtitle?: string, accent?: ToastMessage['accent']) => void;
  clearToast: () => void;
}

let toastSeq = 1;

export const useGameStore = create<GameState>((set) => ({
  ready: false,
  loadingText: '正在初始化 Rapier3D 物理引擎…',
  speedKmh: 0,
  gear: 'N',
  rpm: 0,
  nitro: 100,
  durability: 100,
  isDrifting: false,
  isAirborne: false,
  cash: 12500,
  district: '中心广场',
  districtEn: 'CENTRAL PLAZA',
  timeOfDay: 18.6, // signature Vice-City golden-pink sunset on entry!
  autoCycle: true,
  weather: 'sunset',
  vehiclePreset: 'supercar',
  vehicleColor: '#ff2e93',
  cameraMode: 'chase',
  muted: false,
  fps: 60,
  toast: null,
  stuntStats: {
    bestDistance: 0,
    totalCashEarned: 0,
    lastAirTime: 0,
    lastDistance: 0,
  },
  helpOpen: false,

  setReady: (ready, loadingText = '') => set({ ready, loadingText }),
  setTelemetry: (patch) => set(patch),
  setWeather: (weather) => set({ weather }),
  setTimeOfDay: (hour) => set({ timeOfDay: ((hour % 24) + 24) % 24 }),
  setAutoCycle: (autoCycle) => set({ autoCycle }),
  setVehiclePreset: (vehiclePreset) => set({ vehiclePreset }),
  setVehicleColor: (vehicleColor) => set({ vehicleColor }),
  setCameraMode: (cameraMode) => set({ cameraMode }),
  setMuted: (muted) => set({ muted }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  addCash: (amount) => set((s) => ({ cash: s.cash + amount })),
  recordStunt: (distance, airTime, reward) =>
    set((s) => ({
      cash: s.cash + reward,
      stuntStats: {
        bestDistance: Math.max(s.stuntStats.bestDistance, distance),
        totalCashEarned: s.stuntStats.totalCashEarned + reward,
        lastAirTime: airTime,
        lastDistance: distance,
      },
    })),
  pushToast: (title, subtitle, accent = 'cyan') =>
    set({ toast: { id: toastSeq++, title, subtitle, accent } }),
  clearToast: () => set({ toast: null }),
}));
