import { DrivableVehicleKind } from '../../store/gameStore';

export interface VehiclePhysicsSpec {
  id: DrivableVehicleKind;
  name: string;
  en: string;
  mass: number;
  maxEngineForce: number;
  maxSpeedKmh: number;
  brakeForce: number;
  suspensionRest: number;
  suspensionStiff: number;
  suspensionDamp: number;
  gripLat: number;
  gripDrift: number;
  chassisW: number;
  chassisH: number;
  chassisL: number;
  wheelRadius: number;
  wheelBase: number;
  trackWidth: number;
}

export const HK_VEHICLE_SPECS: Record<DrivableVehicleKind, VehiclePhysicsSpec> = {
  rolls_royce: {
    id: 'rolls_royce',
    name: '劳斯莱斯幻影 Phantom VIII',
    en: 'ROLLS-ROYCE PHANTOM',
    mass: 2560, // Authentic stately curb weight!
    maxEngineForce: 28500, // Effortless V12 twin-turbo torque wave
    maxSpeedKmh: 250,
    brakeForce: 32000,
    suspensionRest: 0.44,
    suspensionStiff: 58000, // "Magic Carpet Ride" plush composure
    suspensionDamp: 7800,
    gripLat: 11.4,
    gripDrift: 4.5,
    chassisW: 2.02,
    chassisH: 0.72,
    chassisL: 5.52,
    wheelRadius: 0.39,
    wheelBase: 3.45,
    trackWidth: 1.74,
  },
  hk_taxi: {
    id: 'hk_taxi',
    name: '香港红的 (市区的士)',
    en: 'URBAN RED TAXI',
    mass: 1520,
    maxEngineForce: 14500,
    maxSpeedKmh: 165,
    brakeForce: 17500,
    suspensionRest: 0.42,
    suspensionStiff: 34000,
    suspensionDamp: 4200,
    gripLat: 9.8,
    gripDrift: 3.8,
    chassisW: 1.82,
    chassisH: 0.64,
    chassisL: 4.6,
    wheelRadius: 0.34,
    wheelBase: 2.75,
    trackWidth: 1.56,
  },
  hk_bus: {
    id: 'hk_bus',
    name: '香港双层空调巴士',
    en: 'DOUBLE-DECKER BUS',
    mass: 6800,
    maxEngineForce: 46000,
    maxSpeedKmh: 92,
    brakeForce: 58000,
    suspensionRest: 0.56,
    suspensionStiff: 138000,
    suspensionDamp: 19000,
    gripLat: 8.6,
    gripDrift: 5.2,
    chassisW: 2.52,
    chassisH: 1.65,
    chassisL: 10.6,
    wheelRadius: 0.52,
    wheelBase: 6.1,
    trackWidth: 2.15,
  },
  hk_mpv: {
    id: 'hk_mpv',
    name: '中环行政商务 MPV',
    en: 'EXECUTIVE MPV',
    mass: 2180,
    maxEngineForce: 21000,
    maxSpeedKmh: 185,
    brakeForce: 24500,
    suspensionRest: 0.46,
    suspensionStiff: 48000,
    suspensionDamp: 6200,
    gripLat: 10.0,
    gripDrift: 4.4,
    chassisW: 1.92,
    chassisH: 0.94,
    chassisL: 4.95,
    wheelRadius: 0.37,
    wheelBase: 3.0,
    trackWidth: 1.66,
  },
  hk_tram: {
    id: 'hk_tram',
    name: '港岛叮叮双层电车',
    en: 'HK TRAM DING-DING',
    mass: 5200,
    maxEngineForce: 32000,
    maxSpeedKmh: 62,
    brakeForce: 42000,
    suspensionRest: 0.42,
    suspensionStiff: 112000,
    suspensionDamp: 16000,
    gripLat: 12.0,
    gripDrift: 9.0,
    chassisW: 2.08,
    chassisH: 1.6,
    chassisL: 8.8,
    wheelRadius: 0.38,
    wheelBase: 5.2,
    trackWidth: 1.4,
  },
};
