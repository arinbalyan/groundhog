import dns = require("node:dns");
import { HostRequestError, resultOf, send } from "../channel";

export interface LookupAddress {
  address: string;
  family: number;
}

export function lookup(hostname: string): LookupAddress {
  const result = resultOf<LookupAddress>(send({ op: "dns.lookup", hostname }));
  return { address: result.address, family: result.family };
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string, family: number) => void;

export function installDns(): void {
  const module = dns as unknown as Record<string, unknown>;
  module.lookup = ((hostname: string, options: unknown, callback?: LookupCallback) => {
    const cb = (typeof options === "function" ? options : callback) as LookupCallback | undefined;
    queueMicrotask(() => {
      try {
        const found = lookup(hostname);
        cb?.(null, found.address, found.family);
      } catch (error) {
        const err = error as HostRequestError;
        const wrapped = Object.assign(new Error(err.message), { code: err.code ?? "ENOTFOUND" }) as NodeJS.ErrnoException;
        cb?.(wrapped, "", 0);
      }
    });
  }) as unknown as typeof dns.lookup;

  try {
    const promises = dns.promises as unknown as Record<string, unknown>;
    promises.lookup = async (hostname: string) => lookup(hostname);
  } catch {
    // promises namespace is read-only on some runtimes; the callback API still works.
  }
}
