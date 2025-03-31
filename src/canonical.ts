/**
 * Canonical JSON: one byte sequence per logical value.
 *
 * Every digest Loom publishes is taken over this encoding, so two runs that
 * observe the same GitHub state produce the same snapshot id regardless of key
 * insertion order, file system order, or how the payload was assembled.
 */

export type JsonPrimitive = null | boolean | number | string;
export type JsonValue = JsonPrimitive | JsonValue[] | { readonly [key: string]: JsonValue };

export class CanonicalJsonError extends Error {
  override name = "CanonicalJsonError";
}

function encode(value: unknown, path: string): string {
  if (value === null) return "null";

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number": {
      if (!Number.isFinite(value)) {
        throw new CanonicalJsonError(`non-finite number at ${path}`);
      }
      // JSON.stringify(-0) is "0"; normalise so the digest cannot fork on sign.
      return JSON.stringify(value === 0 ? 0 : value);
    }
    case "string":
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new CanonicalJsonError(`unsupported ${typeof value} at ${path}`);
  }

  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index];
      if (item === undefined) {
        throw new CanonicalJsonError(`undefined array element at ${path}[${index}]`);
      }
      parts.push(encode(item, `${path}[${index}]`));
    }
    return `[${parts.join(",")}]`;
  }

  const record = value as Record<string, unknown>;
  const proto = Object.getPrototypeOf(record) as object | null;
  if (proto !== Object.prototype && proto !== null) {
    throw new CanonicalJsonError(`non-plain object at ${path}`);
  }

  // Default sort() compares UTF-16 code units, which is stable across locales
  // and platforms. localeCompare would not be.
  const keys = Object.keys(record).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const item = record[key];
    if (item === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${encode(item, `${path}.${key}`)}`);
  }
  return `{${parts.join(",")}}`;
}

/** Serialise a JSON value with object keys sorted by code unit. */
export function canonicalize(value: unknown): string {
  return encode(value, "$");
}

/** UTF-8 bytes of {@link canonicalize}. */
export function canonicalBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalize(value));
}

/** Recursively sort object keys, returning a new value. Arrays keep their order. */
export function sortKeysDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeysDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item === undefined) continue;
      out[key] = sortKeysDeep(item);
    }
    return out as T;
  }
  return value;
}

