export type WantedUpdateEvent = 'none' | 'escaped' | 'busted' | 'wasted';

export interface WantedSnapshot {
  stars: number;          // 0..5
  spotted: boolean;
  evadeProgress: number;  // 0..100 (100 = escaped!)
  bustProgress: number;   // 0..100 (100 = BUSTED!)
  event: WantedUpdateEvent;
}

export class WantedSystem {
  private stars = 0;
  private spotted = false;
  private evadeProgress = 0;
  private bustProgress = 0;
  private ended: 'busted' | 'wasted' | null = null;
  private lastCrimeAt = 0;

  public getStars(): number {
    return this.stars;
  }

  public isEnded(): boolean {
    return this.ended !== null;
  }

  public reportCrime(severity: 1 | 2 = 1): { stars: number; escalated: boolean } {
    if (this.ended) return { stars: this.stars, escalated: false };
    const now = performance.now();
    // Prevent spam escalation from the same collision within 1.4s
    if (now - this.lastCrimeAt < 1400 && this.stars >= severity) {
      this.evadeProgress = 0;
      this.spotted = true;
      return { stars: this.stars, escalated: false };
    }
    this.lastCrimeAt = now;
    const prev = this.stars;
    if (this.stars === 0) {
      this.stars = severity;
    } else {
      this.stars = Math.min(5, this.stars + 1);
    }
    this.spotted = true;
    this.evadeProgress = 0;
    return { stars: this.stars, escalated: this.stars > prev };
  }

  public forceAddStar(): number {
    this.ended = null;
    this.stars = Math.min(5, this.stars + 1);
    this.spotted = true;
    this.evadeProgress = 0;
    this.bustProgress = 0;
    return this.stars;
  }

  public clearStars(): void {
    this.stars = 0;
    this.spotted = false;
    this.evadeProgress = 0;
    this.bustProgress = 0;
    this.ended = null;
  }

  public update(
    dt: number,
    params: {
      isSpotted: boolean;
      nearestCopDist: number;
      playerSpeedKmh: number;
      durability: number;
      onFoot: boolean;
    }
  ): WantedSnapshot {
    if (this.ended) {
      return {
        stars: this.stars,
        spotted: false,
        evadeProgress: 0,
        bustProgress: this.ended === 'busted' ? 100 : 0,
        event: 'none',
      };
    }

    let event: WantedUpdateEvent = 'none';

    if (this.stars > 0) {
      if (params.durability <= 10) {
        this.ended = 'wasted';
        return {
          stars: this.stars,
          spotted: false,
          evadeProgress: 0,
          bustProgress: 0,
          event: 'wasted',
        };
      }

      this.spotted = params.isSpotted;
      if (params.isSpotted) {
        this.evadeProgress = 0;
        const canBust = params.nearestCopDist < 10.5 && (params.onFoot || params.playerSpeedKmh < 12);
        if (canBust) {
          this.bustProgress = Math.min(100, this.bustProgress + dt * 40);
          if (this.bustProgress >= 100) {
            this.ended = 'busted';
            event = 'busted';
          }
        } else {
          this.bustProgress = Math.max(0, this.bustProgress - dt * 30);
        }
      } else {
        this.bustProgress = Math.max(0, this.bustProgress - dt * 50);
        this.evadeProgress = Math.min(100, this.evadeProgress + dt * (100 / 16));
        if (this.evadeProgress >= 100) {
          this.clearStars();
          event = 'escaped';
        }
      }
    } else {
      this.spotted = false;
      this.evadeProgress = 0;
      this.bustProgress = 0;
    }

    return {
      stars: this.stars,
      spotted: this.spotted,
      evadeProgress: Math.round(this.evadeProgress),
      bustProgress: Math.round(this.bustProgress),
      event,
    };
  }
}
