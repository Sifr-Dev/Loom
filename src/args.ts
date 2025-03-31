import { usageError } from "./errors.ts";

export type FlagKind = "string" | "number" | "boolean";
export type FlagSpec = Record<string, FlagKind>;
export type FlagValue = string | number | boolean;

export type ParsedArgs = {
  command: string | null;
  positionals: string[];
  flags: Record<string, FlagValue>;
};

export const COMMON_FLAGS: FlagSpec = { help: "boolean", version: "boolean" };

function parseFlagValue(name: string, kind: FlagKind, raw: string): FlagValue {
  if (kind === "string") return raw;
  if (kind === "number") {
    const value = Number(raw);
    if (!Number.isFinite(value)) throw usageError(`--${name} expects a number, got ${raw}`);
    return value;
  }
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw usageError(`--${name} is a boolean flag`);
}

/** Small, strict flag parser. Unknown flags are usage errors, never ignored. */
export function parseArgs(argv: readonly string[], spec: FlagSpec): ParsedArgs {
  const flags: Record<string, FlagValue> = {};
  const positionals: string[] = [];
  let command: string | null = null;
  let endOfFlags = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] as string;

    if (endOfFlags) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      endOfFlags = true;
      continue;
    }
    if (token === "-h") {
      flags["help"] = true;
      continue;
    }
    if (token === "-v") {
      flags["version"] = true;
      continue;
    }

    if (token.startsWith("--")) {
      const body = token.slice(2);
      const equals = body.indexOf("=");
      let name = equals === -1 ? body : body.slice(0, equals);
      let inline: string | null = equals === -1 ? null : body.slice(equals + 1);

      let negated = false;
      if (!(name in spec) && name.startsWith("no-")) {
        name = name.slice(3);
        negated = true;
      }

      const kind = spec[name];
      if (kind === undefined) throw usageError(`unknown flag --${name}`);

      if (kind === "boolean") {
        flags[name] = negated ? false : inline === null ? true : parseFlagValue(name, "boolean", inline);
        continue;
      }
      if (negated) throw usageError(`--no-${name} is not valid for a ${kind} flag`);
      if (inline === null) {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith("--")) throw usageError(`--${name} expects a value`);
        inline = next;
        index += 1;
      }
      flags[name] = parseFlagValue(name, kind, inline);
      continue;
    }

    if (token.startsWith("-") && token.length > 1) {
      throw usageError(`unknown flag ${token}`);
    }

    if (command === null && positionals.length === 0) {
      command = token;
    } else {
      positionals.push(token);
    }
  }

  return { command, positionals, flags };
}

export function stringFlag(flags: Record<string, FlagValue>, name: string): string | null {
  const value = flags[name];
  return typeof value === "string" ? value : null;
}

export function numberFlag(flags: Record<string, FlagValue>, name: string): number | null {
  const value = flags[name];
  return typeof value === "number" ? value : null;
}

export function booleanFlag(flags: Record<string, FlagValue>, name: string): boolean {
  return flags[name] === true;
}
