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
type ListCallback = (error: NodeJS.ErrnoException | null, addresses: string[]) => void;

function dnsError(error: unknown, hostname: string): NodeJS.ErrnoException {
  const code = (error as { code?: string }).code ?? "ENOTFOUND";
  return Object.assign(new Error(`queryA ${code} ${hostname}`), { code, hostname }) as NodeJS.ErrnoException;
}

function addresses(hostname: string): string[] {
  return [lookup(hostname).address];
}

function noRecord(hostname: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`queryA ENODATA ${hostname}`), { code: "ENODATA", hostname }) as NodeJS.ErrnoException;
}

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

  module.resolve4 = ((hostname: string, callback: ListCallback) =>
    queueMicrotask(() => {
      try {
        callback(null, addresses(hostname));
      } catch (error) {
        callback(dnsError(error, hostname), []);
      }
    })) as unknown as typeof dns.resolve4;
  module.resolve6 = ((hostname: string, callback: ListCallback) =>
    queueMicrotask(() => callback(null, []))) as unknown as typeof dns.resolve6;
  module.resolve = ((hostname: string, callback: ListCallback) =>
    queueMicrotask(() => {
      try {
        callback(null, addresses(hostname));
      } catch (error) {
        callback(dnsError(error, hostname), []);
      }
    })) as unknown as typeof dns.resolve;
  for (const name of ["resolveMx", "resolveSrv", "resolveTxt", "resolvePtr", "resolveNaptr", "resolveCaa", "resolveNs", "resolveSoa"]) {
    module[name] = ((hostname: string, callback: (error: NodeJS.ErrnoException | null, records?: unknown[]) => void) =>
      queueMicrotask(() => callback(noRecord(hostname), []))) as unknown;
  }

  try {
    const promises = dns.promises as unknown as Record<string, unknown>;
    promises.lookup = async (hostname: string) => lookup(hostname);
    promises.resolve4 = async (hostname: string) => addresses(hostname);
    promises.resolve6 = async () => [];
    promises.resolve = async (hostname: string) => addresses(hostname);
    for (const name of ["resolveMx", "resolveSrv", "resolveTxt", "resolvePtr", "resolveNaptr", "resolveCaa", "resolveNs", "resolveSoa"]) {
      promises[name] = async (hostname: string) => {
        throw noRecord(hostname);
      };
    }
  } catch {
    // promises namespace is read-only on some runtimes; the callback API still works.
  }
}
