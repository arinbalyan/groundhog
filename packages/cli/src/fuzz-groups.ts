export interface FailureGroup<T> {
  signature: string;
  seed: number;
  count: number;
  tracePath: string;
  result: T;
  minTracePath?: string;
}

/** Distinct failures keyed by signature, in first-seen order. */
export class FailureGroups<T> {
  private readonly groups = new Map<string, FailureGroup<T>>();

  add(signature: string, seed: number, tracePath: string, result: T): { group: FailureGroup<T>; isNew: boolean } {
    const existing = this.groups.get(signature);
    if (existing) {
      existing.count++;
      return { group: existing, isNew: false };
    }
    const group: FailureGroup<T> = { signature, seed, count: 1, tracePath, result };
    this.groups.set(signature, group);
    return { group, isNew: true };
  }

  get size(): number {
    return this.groups.size;
  }

  values(): FailureGroup<T>[] {
    return [...this.groups.values()];
  }
}
