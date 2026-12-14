import type { SimEvent } from "@groundhog/protocol";

export interface RuntimeInfo {
  nodeId: string;
  seed: number;
  appRoot: string;
}

export const runtime: RuntimeInfo = { nodeId: "", seed: 0, appRoot: "" };

type Handler<T extends SimEvent["type"]> = (event: Extract<SimEvent, { type: T }>) => void;

const handlers = new Map<SimEvent["type"], Array<(event: SimEvent) => void>>();

export function onEvent<T extends SimEvent["type"]>(type: T, handler: Handler<T>): void {
  const list = handlers.get(type) ?? [];
  list.push(handler as (event: SimEvent) => void);
  handlers.set(type, list);
}

export function dispatchEvent(event: SimEvent): void {
  for (const handler of handlers.get(event.type) ?? []) handler(event);
}

/**
 * Pending async work, mirroring the handles that keep a Node process alive.
 * When it reaches zero the app has nothing left to do and finishes.
 */
let pending = 0;

export function retain(): void {
  pending++;
}

export function release(): void {
  if (pending > 0) pending--;
}

export function hasPendingWork(): boolean {
  return pending > 0;
}
