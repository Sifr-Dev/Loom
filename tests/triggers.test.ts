import { describe, expect, test } from "bun:test";

import { buildSnapshot } from "../src/snapshot.ts";
import { diffSnapshots } from "../src/diff.ts";
import { dispatchTriggers, planTriggers, publicPlan, TRIGGER_SIGNATURE_HEADER } from "../src/triggers.ts";
import { verifySignature } from "../src/webhook/signature.ts";
import { isLoomError } from "../src/errors.ts";
import { SNAPSHOT_SCHEMA, type SnapshotPayload } from "../src/types.ts";

function payload(repos: string[]): SnapshotPayload {
  return {
    schema: SNAPSHOT_SCHEMA,
    source: {
      kind: "github",
      api: "https://api.github.com",
      repos,
      releases: 0,
      includeLatestCommit: false,
    },
    repos: repos.map((id) => ({
      id,
      fullName: id,
      description: null,
      homepage: null,
      topics: [],
      language: null,
      languages: {},
      license: null,
      stars: 0,
      forks: 0,
      watchers: 0,
      openIssues: 0,
      archived: false,
      fork: false,
      defaultBranch: "main",
      createdAt: null,
      updatedAt: null,
      pushedAt: null,
      htmlUrl: `https://github.com/${id}`,
      visibility: "public" as const,
      releases: [],
      head: null,
    })),
    errors: [],
  };
}

const diff = diffSnapshots(buildSnapshot(payload([])), buildSnapshot(payload(["sifr-dev/stele"])));

describe("trigger planning", () => {
  test("dry-run plans never call fetch", async () => {
    let called = 0;
    const result = await dispatchTriggers(
      [{ kind: "vercel", urlEnv: "HOOK_URL" }],
      {
        diff,
        dryRun: true,
        env: { HOOK_URL: "https://api.vercel.com/v1/deploy-hooks/abcdefghijklmnop" },
        fetch: async () => {
          called += 1;
          return new Response(null, { status: 200 });
        },
      },
    );
    expect(called).toBe(0);
    expect(result.results[0]?.dryRun).toBe(true);
    expect(result.results[0]?.ok).toBe(true);
  });

  test("a Vercel deploy hook is a bodyless POST", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const url = "https://api.vercel.com/v1/deploy-hooks/abcdefghijklmnop";
    const result = await dispatchTriggers([{ kind: "vercel", urlEnv: "HOOK_URL" }], {
      diff,
      dryRun: false,
      env: { HOOK_URL: url },
      fetch: async (input, init) => {
        calls.push({ url: input, init });
        return new Response(null, { status: 200 });
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(url);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBeNull();
    expect(result.results[0]?.status).toBe(200);
  });

  test("GitHub dispatch sends the payload and the token", async () => {
    let captured: RequestInit | undefined;
    await dispatchTriggers(
      [{ kind: "github-dispatch", repo: "Sifr-Dev/Stele", eventType: "loom-sync", tokenEnv: "GH_TOKEN" }],
      {
        diff,
        dryRun: false,
        env: { GH_TOKEN: "ghs_fake_token_value" },
        fetch: async (_input, init) => {
          captured = init;
          return new Response(null, { status: 204 });
        },
      },
    );
    const headers = new Headers(captured?.headers);
    expect(headers.get("authorization")).toBe("Bearer ghs_fake_token_value");
    const body = JSON.parse(String(captured?.body));
    expect(body.event_type).toBe("loom-sync");
    expect(body.client_payload.snapshot).toBe(diff.to);
  });

  test("a generic webhook is signed over the exact body", async () => {
    let captured: { body: string; signature: string | null } | null = null;
    await dispatchTriggers(
      [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
      {
        diff,
        dryRun: false,
        env: { SINK_URL: "https://example.test/hook", SINK_SECRET: "sink-secret" },
        fetch: async (_input, init) => {
          captured = {
            body: String(init?.body),
            signature: new Headers(init?.headers).get(TRIGGER_SIGNATURE_HEADER),
          };
          return new Response(null, { status: 200 });
        },
      },
    );
    expect(captured).not.toBeNull();
    const body = captured as unknown as { body: string; signature: string | null };
    const verified = verifySignature({
      secret: "sink-secret",
      body: new TextEncoder().encode(body.body),
      signature: body.signature,
    });
    expect(verified.valid).toBe(true);
  });

  test("a missing environment variable is a hard error", async () => {
    let caught: unknown;
    try {
      await dispatchTriggers([{ kind: "vercel", urlEnv: "MISSING_HOOK" }], { diff, dryRun: false, env: {} });
    } catch (error) {
      caught = error;
    }
    expect(isLoomError(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe("secret_missing");
  });

  test("allowMissing turns a missing secret into a skipped result", async () => {
    const result = await dispatchTriggers([{ kind: "vercel", urlEnv: "MISSING_HOOK" }], {
      diff,
      dryRun: false,
      env: {},
      allowMissing: true,
    });
    expect(result.results[0]?.skipped).toBe(true);
    expect(result.results[0]?.ok).toBe(false);
  });

  test("a non-2xx response is a failed trigger, not an exception", async () => {
    const result = await dispatchTriggers([{ kind: "vercel", urlEnv: "HOOK_URL" }], {
      diff,
      dryRun: false,
      env: { HOOK_URL: "https://example.test/hook" },
      fetch: async () => new Response(null, { status: 500 }),
    });
    expect(result.results[0]?.ok).toBe(false);
    expect(result.results[0]?.error).toBe("HTTP 500");
  });

  test("plans expose a redacted target and no secret URL", () => {
    const url = "https://api.vercel.com/v1/deploy-hooks/supersecretvalue123456";
    const plans = planTriggers([{ kind: "vercel", urlEnv: "HOOK_URL" }], {
      diff,
      dryRun: true,
      env: { HOOK_URL: url },
    });
    const plan = plans[0];
    expect(plan?.url).toBe(url);
    expect(plan?.target).not.toBe(url);
    expect(plan?.target).not.toContain("supersecretvalue123456");
    expect(JSON.stringify(publicPlan(plan!))).not.toContain("supersecretvalue123456");
  });

  test("a GitHub dispatch plan never contains the token", () => {
    const plans = planTriggers(
      [{ kind: "github-dispatch", repo: "Sifr-Dev/Stele", eventType: "loom-sync", tokenEnv: "GH_TOKEN" }],
      { diff, dryRun: true, env: { GH_TOKEN: "ghs_fake_token_value" } },
    );
    expect(JSON.stringify(publicPlan(plans[0]!))).not.toContain("ghs_fake_token_value");
  });
});
