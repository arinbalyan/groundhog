import crypto = require("node:crypto");
import { resultOf, send } from "../channel";

function randomBuffer(size: number): Buffer {
  const encoded = resultOf<string>(send({ op: "randomBytes", count: Math.max(0, Math.floor(size)) }));
  return Buffer.from(encoded, "base64");
}

function uuidFromBytes(bytes: Buffer): string {
  const hex = bytes.toString("hex");
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

function fillView(view: ArrayBufferView): ArrayBufferView {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  randomBuffer(bytes.length).copy(bytes);
  return view;
}

export function installCrypto(): void {
  const module = crypto as unknown as Record<string, unknown>;
  module.randomBytes = ((size: number, callback?: (error: Error | null, buffer: Buffer) => void) => {
    const buffer = randomBuffer(size);
    if (typeof callback === "function") queueMicrotask(() => callback(null, buffer));
    return buffer;
  }) as unknown as typeof crypto.randomBytes;
  module.randomFillSync = ((buffer: NodeJS.ArrayBufferView, offset = 0, size?: number) => {
    const view = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, size ?? buffer.byteLength - offset);
    randomBuffer(view.length).copy(view);
    return buffer;
  }) as unknown as typeof crypto.randomFillSync;
  module.randomUUID = (() => uuidFromBytes(randomBuffer(16))) as unknown as typeof crypto.randomUUID;

  const webcrypto = globalThis.crypto as unknown as Record<string, unknown> | undefined;
  if (webcrypto) {
    try {
      webcrypto.getRandomValues = ((view: ArrayBufferView) => fillView(view)) as unknown as typeof globalThis.crypto.getRandomValues;
    } catch {
      // older runtimes expose a read-only webcrypto object; the node:crypto shims still apply.
    }
    try {
      webcrypto.randomUUID = (() => uuidFromBytes(randomBuffer(16))) as unknown as typeof globalThis.crypto.randomUUID;
    } catch {
      // ignore
    }
  }
}
