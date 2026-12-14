import { resultOf, send } from "../channel";

let cache: number[] = [];

function nextRandom(): number {
  if (cache.length === 0) {
    cache = resultOf<number[]>(send({ op: "random", count: 128 }));
    cache.reverse();
  }
  return cache.pop() as number;
}

export function installMath(): void {
  Math.random = nextRandom;
}
