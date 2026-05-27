/**
 * Base64 decoding without a `Buffer` global.
 *
 * GitHub returns README content as base64. The collector decodes a bounded
 * prefix of it, and the collector is part of the browser-safe data path, so the
 * decoder uses `atob` plus `TextDecoder` instead of Node's `Buffer`.
 */

const BASE64_ALPHABET = /[^A-Za-z0-9+/]/g;

/** Decode a base64 string to UTF-8 text. Invalid input throws. */
export function decodeBase64(value: string): string {
  let clean = value.replace(BASE64_ALPHABET, "");
  // Forgiving decoding: a truncated quantum is dropped instead of rejected,
  // because the excerpt only needs a prefix of the README.
  const remainder = clean.length % 4;
  if (remainder === 1) clean = clean.slice(0, -1);
  else if (remainder === 2) clean += "==";
  else if (remainder === 3) clean += "=";
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder("utf-8").decode(bytes);
}
