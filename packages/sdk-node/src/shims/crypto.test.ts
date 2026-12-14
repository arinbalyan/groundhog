import { beforeEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../channel", () => ({ send, resultOf: (response: { result?: unknown }) => response.result }));

import { installCrypto } from "./crypto";

describe("crypto shim", () => {
  beforeEach(() => {
    send.mockReset();
    installCrypto();
  });

  it("fills randomBytes from the host", () => {
    send.mockReturnValue({ kind: "result", result: Buffer.from("hello").toString("base64"), time: 0 });
    expect(require("node:crypto").randomBytes(5).toString()).toBe("hello");
    expect(send).toHaveBeenCalledWith({ op: "randomBytes", count: 5 });
  });

  it("produces a v4-shaped UUID", () => {
    send.mockReturnValue({ kind: "result", result: Buffer.alloc(16, 0xab).toString("base64"), time: 0 });
    expect(require("node:crypto").randomUUID()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("fills a typed array through webcrypto", () => {
    send.mockReturnValue({ kind: "result", result: Buffer.from([1, 2, 3, 4]).toString("base64"), time: 0 });
    const view = new Uint8Array(4);
    globalThis.crypto.getRandomValues(view);
    expect([...view]).toEqual([1, 2, 3, 4]);
  });
});
