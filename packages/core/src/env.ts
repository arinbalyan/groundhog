import type { SimEvent } from "@arinbalyan/groundhog-protocol";

/** An event the network wants delivered, before the host stamps seq/time. */
export type OutboundEvent =
  | { type: "timer"; timerId: number }
  | {
      type: "net.accept";
      serverHandle: number;
      connId: number;
      remoteNode: string;
      remotePort: number;
      side: "server";
    }
  | { type: "net.connected"; connId: number; side: "client" }
  | { type: "net.data"; connId: number; side: "client" | "server"; data: string; streamSeq: number }
  | { type: "net.end"; connId: number; side: "client" | "server"; streamSeq: number }
  | { type: "net.error"; connId: number; side: "client" | "server"; code: string; message: string }
  | { type: "udp.message"; handle: number; remoteNode: string; remotePort: number; data: string }
  | { type: "child.stdout"; handle: number; data: string }
  | { type: "child.stderr"; handle: number; data: string }
  | { type: "child.exit"; handle: number; code: number | null; signal: string | null }
  | { type: "child.message"; handle: number; message: unknown }
  | { type: "child.stdin"; handle: number; data: string }
  | { type: "child.stdinEnd"; handle: number };

export interface NetFaultDecision {
  drop: boolean;
  duplicate: boolean;
  extraDelayMs: number;
}

/**
 * The slice of the host that simulated subsystems are allowed to touch.
 * Keeping it narrow makes network/disk unit-testable without a full host.
 */
export interface SimEnv {
  now(): number;
  schedule(delayMs: number, action: () => void): void;
  trace(kind: string, node?: string, data?: Record<string, unknown>): void;
  deliver(node: string, event: OutboundEvent): void;
  netFault(messageId: number, from: string, to: string): NetFaultDecision;
  isPartitioned(a: string, b: string): boolean;
  resolveHost(host: string): string | undefined;
}

export function isNetEvent(event: OutboundEvent): event is Extract<OutboundEvent, { connId: number }> {
  return "connId" in event;
}

export type StampedEvent = SimEvent;
