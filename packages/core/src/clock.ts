/** Virtual clock. Time only moves forward, and only when the host says so. */
export class VirtualClock {
  private current = 0;

  now(): number {
    return this.current;
  }

  advanceTo(time: number): void {
    if (time < this.current) {
      throw new Error(`VirtualClock: cannot move backwards from ${this.current} to ${time}`);
    }
    this.current = time;
  }

  advanceBy(delta: number): void {
    if (delta < 0) throw new Error("VirtualClock: cannot advance by a negative delta");
    this.current += delta;
  }
}
