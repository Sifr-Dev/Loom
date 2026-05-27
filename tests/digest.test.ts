import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { digestOf } from "../src/digest.ts";
import { sha256Bytes, sha256Hex } from "../src/sha256.ts";

function native(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

describe("sha256", () => {
  test("matches the published test vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  test("agrees with node:crypto at every padding boundary", () => {
    const lengths = [0, 1, 2, 3, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000];
    for (const length of lengths) {
      const bytes = new Uint8Array(length);
      for (let index = 0; index < length; index += 1) bytes[index] = (index * 37 + 11) & 0xff;
      expect(`len ${length}: ${sha256Hex(bytes)}`).toBe(`len ${length}: ${native(bytes)}`);
    }
  });

  test("hashes UTF-8 text the way the platform does", () => {
    for (const value of ["Loom", "loom/site@1", "مرحبا", "naïve", "a\u0000b", "🚀"]) {
      expect(`${value}: ${sha256Hex(value)}`).toBe(`${value}: ${native(value)}`);
    }
  });

  test("agrees with node:crypto on a multi-block payload", () => {
    const value = "a".repeat(200_000);
    expect(sha256Hex(value)).toBe(native(value));
    const bytes = sha256Bytes(new TextEncoder().encode(value));
    expect(bytes).toHaveLength(32);
    expect(Buffer.from(bytes).toString("hex")).toBe(native(value));
  });

  test("content addresses are stable for the same logical value", () => {
    expect(digestOf({ b: 1, a: [2, 3] })).toBe(digestOf({ a: [2, 3], b: 1 }));
    expect(digestOf({ b: 1, a: [2, 3] })).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});
