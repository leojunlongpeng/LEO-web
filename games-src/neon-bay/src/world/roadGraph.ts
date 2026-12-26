import { ROAD_X, ROAD_Z } from './cityConfig';

export interface RoadNode {
  id: string;
  ix: number;
  iz: number;
  x: number;
  z: number;
}

export type SignalPhase = 'NS_GREEN' | 'NS_YELLOW' | 'EW_GREEN' | 'EW_YELLOW';

export interface TrafficSignalState {
  phase: SignalPhase;
  elapsed: number;
}

export function buildRoadGraph(): RoadNode[] {
  const nodes: RoadNode[] = [];
  for (let ix = 0; ix < ROAD_X.length; ix++) {
    for (let iz = 0; iz < ROAD_Z.length; iz++) {
      nodes.push({
        id: `n_${ix}_${iz}`,
        ix,
        iz,
        x: ROAD_X[ix],
        z: ROAD_Z[iz],
      });
    }
  }
  return nodes;
}

export class TrafficSignalController {
  private timer = 0;
  private readonly cycle = 16; // seconds per full 4-way cycle

  update(dt: number): SignalPhase {
    this.timer = (this.timer + dt) % this.cycle;
    if (this.timer < 6.5) return 'NS_GREEN';
    if (this.timer < 8.0) return 'NS_YELLOW';
    if (this.timer < 14.5) return 'EW_GREEN';
    return 'EW_YELLOW';
  }
}
