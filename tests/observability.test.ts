import { describe, expect, test } from "bun:test";

import { createLogger } from "../src/log.ts";
import { Metrics } from "../src/metrics.ts";
import { describeError, LoomError } from "../src/errors.ts";

describe("structured logs", () => {
  test("JSON mode is one redacted object per line", () => {
    const lines: string[] = [];
    const log = createLogger({ format: "json", write: (line) => lines.push(line), now: () => new Date(0) });
    log("dispatching", { authorization: "Bearer ghp_secretsecretsecretsecret", target: "https://example.test/x" });
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] as string) as Record<string, unknown>;
    expect(parsed["ts"]).toBe("1970-01-01T00:00:00.000Z");
    expect(parsed["msg"]).toBe("dispatching");
    expect(parsed["authorization"]).toBe("<redacted>");
    expect(lines[0]).not.toContain("ghp_secret");
  });

  test("credential-shaped text is redacted even in the message", () => {
    const lines: string[] = [];
    const log = createLogger({ format: "text", write: (line) => lines.push(line) });
    log(`failed with token ghp_${"a".repeat(36)}`);
    expect(lines[0]).toContain("<redacted:github-token>");
    expect(lines[0]).not.toContain("ghp_aaaa");
  });
});

describe("errors", () => {
  test("hints are actionable and credential text is redacted", () => {
    const rate = describeError(new LoomError("rate_limit_exhausted", "limit hit for ghp_" + "a".repeat(36)));
    expect(rate.hint).toContain("GITHUB_TOKEN");
    expect(rate.message).not.toContain("ghp_aaaa");
    expect(rate.message).toContain("<redacted:github-token>");
    expect(describeError(new LoomError("store_corrupt", "bad object")).hint).toContain("loom verify");
  });
});

describe("metrics", () => {
  test("renders counters and gauges with quoted labels", () => {
    const metrics = new Metrics();
    metrics.increment("loom_http_requests_total", { route: "/webhook", status: 202 });
    metrics.increment("loom_http_requests_total", { route: "/webhook", status: 202 });
    metrics.increment("loom_http_requests_total", { route: "/healthz", status: 200 });
    metrics.gauge("loom_queue_depth", 3);
    const text = metrics.render();
    expect(text).toContain("# TYPE loom_http_requests_total counter");
    expect(text).toContain('loom_http_requests_total{route="/webhook",status="202"} 2');
    expect(text).toContain('loom_http_requests_total{route="/healthz",status="200"} 1');
    expect(text).toContain("# TYPE loom_queue_depth gauge\nloom_queue_depth 3");
  });
});
