import { format } from "node:util";
import { resultOf, send } from "../channel";

type Level = "log" | "info" | "warn" | "error";

function emit(level: Level, args: unknown[]): void {
  try {
    resultOf(send({ op: "log", level, message: format(...args) }));
  } catch {
    // logging must never crash the app
  }
}

export function installConsole(): void {
  const target = console as unknown as Record<string, unknown>;
  for (const level of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    target[level] = (...args: unknown[]) => emit(level === "debug" || level === "trace" ? "log" : level, args);
  }
}
