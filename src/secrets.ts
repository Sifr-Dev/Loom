/**
 * Secret-shaped strings never belong in a public snapshot. Loom refuses to
 * write a blob that matches a credential pattern, and `verify` re-scans the
 * whole store. Reports name the pattern and offset only: the match itself is
 * never echoed into logs.
 */
export type SecretPattern = {
  name: string;
  pattern: RegExp;
};

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { name: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { name: "github-pat", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: "openai-key", pattern: /\bsk-[A-Za-z0-9]{20,}\b/g },
  { name: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "aws-access-key", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: "vercel-hook", pattern: /https:\/\/api\.vercel\.com\/v1\/deploy-hooks\/[A-Za-z0-9]{8,}/g },
];

export type SecretMatch = {
  pattern: string;
  offset: number;
};

/** Pattern names and offsets, never the matched text. */
export function findSecrets(text: string): SecretMatch[] {
  const matches: SecretMatch[] = [];
  for (const { name, pattern } of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      matches.push({ pattern: name, offset: match.index });
      if (matches.length >= 20) return matches;
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  return matches.sort((a, b) => a.offset - b.offset);
}

/** Redact a URL for logs, keeping the origin and the path shape only. */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    const shape = segments.map((segment) => (segment.length > 12 ? "…" : segment)).join("/");
    return `${url.origin}/${shape}${url.search ? "?…" : ""}`;
  } catch {
    return "<invalid-url>";
  }
}

/** Redact a token for logs: keep a 4-character prefix, drop the rest. */
export function redactToken(token: string | null | undefined): string {
  if (!token) return "<none>";
  return token.length <= 8 ? "…" : `${token.slice(0, 4)}…`;
}

/**
 * Replace credential-shaped substrings in free text (error messages, logs).
 * The replacement names the pattern only; the matched bytes never survive.
 */
export function redactText(text: string): string {
  let output = text;
  for (const { name, pattern } of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    output = output.replace(pattern, `<redacted:${name}>`);
  }
  // URL userinfo is never needed in a diagnostic.
  output = output.replace(/(https?:\/\/)[^/@\s]+@/g, "$1<redacted>@");
  return output;
}

/** Redact every string value of a log detail object, recursively. */
export function redactDetail(value: unknown, depth = 0): unknown {
  if (depth > 6) return "<depth>";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactDetail(item, depth + 1));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (/token|secret|authorization|password/i.test(key)) {
        out[key] = "<redacted>";
      } else {
        out[key] = redactDetail(item, depth + 1);
      }
    }
    return out;
  }
  return value;
}
