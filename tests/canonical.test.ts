import { describe, expect, test } from "bun:test";

import { CanonicalJsonError, canonicalBytes, canonicalize, sortKeysDeep } from "../src/canonical.ts";
import { digestOf, digestHex, isDigest, sha256Hex, shortDigest } from "../src/digest.ts";

describe("canonical JSON", () => {
  test("sorts object keys by code unit", () => {
    expect(canonicalize({ b: 1, a: 2, c: { z: true, y: null } })).toBe('{"a":2,"b":1,"c":{"y":null,"z":true}}');
  });

  test("preserves array order", () => {
    expect(canonicalize([3, 1, 2])).toBe("[3,1,2]");
  });

  test("serialises strings with JSON escaping", () => {
    expect(canonicalize({ text: 'quote " backslash \\ newline \n' })).toBe(
      '{"text":"quote \\" backslash \\\\ newline \\n"}',
    );
  });

  test("normalises negative zero", () => {
    expect(canonicalize(-0)).toBe("0");
    expect(canonicalize(0)).toBe("0");
  });

  test("rejects non-finite numbers", () => {
    expect(() => canonicalize(Number.NaN)).toThrow(CanonicalJsonError);
    expect(() => canonicalize({ n: Number.POSITIVE_INFINITY })).toThrow(CanonicalJsonError);
  });

  test("rejects undefined in arrays and non-plain objects", () => {
    expect(() => canonicalize([undefined])).toThrow(CanonicalJsonError);
    expect(() => canonicalize(new Date())).toThrow(CanonicalJsonError);
    expect(() => canonicalize(new Map())).toThrow(CanonicalJsonError);
  });

  test("omits undefined object members", () => {
    expect(canonicalize({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  test("sorts keys deeply without reordering arrays", () => {
    expect(sortKeysDeep({ b: [{ d: 1, c: 2 }], a: 0 })).toEqual({ a: 0, b: [{ c: 2, d: 1 }] });
  });

  test("canonical bytes are UTF-8 of the canonical form", () => {
    expect(new TextDecoder().decode(canonicalBytes({ b: "é", a: 1 }))).toBe('{"a":1,"b":"é"}');
  });
});

describe("digests", () => {
  test("sha256 of a known string", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  test("digest is stable regardless of key insertion order", () => {
    expect(digestOf({ a: 1, b: 2 })).toBe(digestOf({ b: 2, a: 1 }));
  });

  test("digest changes when a value changes", () => {
    expect(digestOf({ a: 1 })).not.toBe(digestOf({ a: 2 }));
  });

  test("digests are prefixed and valid", () => {
    const digest = digestOf({ ok: true });
    expect(digest.startsWith("sha256:")).toBe(true);
    expect(isDigest(digest)).toBe(true);
    expect(digestHex(digest)).toHaveLength(64);
    expect(shortDigest(digest, 6)).toHaveLength("sha256:".length + 6);
  });

  test("rejects malformed digests", () => {
    expect(isDigest("sha256:xyz")).toBe(false);
    expect(isDigest("md5:0000")).toBe(false);
    expect(() => digestHex("nope")).toThrow();
  });
});
