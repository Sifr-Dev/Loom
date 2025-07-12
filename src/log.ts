import { redactDetail, redactText } from "./secrets.ts";
import { usageError } from "./errors.ts";

export type LogFormat = "text" | "json";
export type LoomLogger = (message: string, detail?: Record<string, unknown>) => void;

export type LoggerOptions = {
  format?: LogFormat;
  write?: (line: string) => void;
  level?: "debug" | "info" | "warn" | "error";
  now?: () => Date;
};

/**
 * Structured-or-text logging with two invariants: every line is redacted, and
 * JSON mode is one object per line so a collector can parse it without a
 * multi-line regex. Text mode stays readable in a terminal.
 */
export function createLogger(options: LoggerOptions = {}): LoomLogger {
  const format = options.format ?? "text";
  const write = options.write ?? ((line: string) => console.error(line));
  const level = options.level ?? "info";
  const now = options.now ?? (() => new Date());

  return (message: string, detail?: Record<string, unknown>): void => {
    const safeDetail = detail ? (redactDetail(detail) as Record<string, unknown>) : undefined;
    if (format === "json") {
      write(
        JSON.stringify({
          ts: now().toISOString(),
          level,
          component: "loom",
          msg: redactText(message),
          ...(safeDetail ?? {}),
        }),
      );
      return;
    }
    const suffix = safeDetail && Object.keys(safeDetail).length > 0 ? ` ${JSON.stringify(safeDetail)}` : "";
    write(`loom: ${redactText(message)}${suffix}`);
  };
}

/** Resolve `--log-format` without accepting an unknown value silently. */
export function parseLogFormat(value: string | null): LogFormat {
  if (value === null || value === "text") return "text";
  if (value === "json") return "json";
  throw usageError(`--log-format must be text or json, got ${value}`);
}
