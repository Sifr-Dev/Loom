import { describe, expect, test } from "bun:test";

import { SyncQueue } from "../src/queue.ts";
import { isLoomError } from "../src/errors.ts";

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("sync queue", () => {
  test("runs jobs serially in arrival order", async () => {
    const order: number[] = [];
    const queue = new SyncQueue({ maxDepth: 8 });
    const jobs = [1, 2, 3].map((id) =>
      queue.enqueue(`k${id}`, async () => {
        order.push(id);
        await tick(5 - id);
        return id;
      }),
    );
    expect(await Promise.all(jobs.map((job) => job.promise))).toEqual([1, 2, 3]);
    expect(order).toEqual([1, 2, 3]);
    expect(queue.stats.completed).toBe(3);
    expect(queue.stats.active).toBe(0);
  });

  test("dedupes a key that is already queued and shares its result", async () => {
    const queue = new SyncQueue({ maxDepth: 4 });
    let runs = 0;
    const first = queue.enqueue("delivery-1", async () => {
      runs += 1;
      await tick(2);
      return "ok";
    });
    const duplicate = queue.enqueue("delivery-1", async () => {
      runs += 1;
      return "other";
    });
    expect(duplicate.state).toBe("duplicate");
    expect(await duplicate.promise).toBe("ok");
    expect(await first.promise).toBe("ok");
    expect(runs).toBe(1);
    expect(queue.stats.deduped).toBe(1);
  });

  test("rejects with queue_full when the bound is reached", async () => {
    const queue = new SyncQueue({ maxDepth: 1 });
    let release!: () => void;
    const blocker = queue.enqueue("active", async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const queued = queue.enqueue("queued", async () => "second");
    const rejected = queue.enqueue("third", async () => "third");
    expect(queued.state).toBe("accepted");
    expect(rejected.state).toBe("full");
    let caught: unknown;
    try {
      await rejected.promise;
    } catch (error) {
      caught = error;
    }
    expect(isLoomError(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe("queue_full");
    release();
    await blocker.promise;
    await queued.promise;
    expect(queue.stats.rejectedFull).toBe(1);
  });

  test("continues after a failing job and reports the failure", async () => {
    const queue = new SyncQueue({ maxDepth: 4 });
    const bad = queue.enqueue("bad", async () => {
      throw new Error("nope");
    });
    const good = queue.enqueue("good", async () => "fine");
    await expect(bad.promise).rejects.toThrow("nope");
    expect(await good.promise).toBe("fine");
    expect(queue.stats.failed).toBe(1);
    expect(queue.stats.completed).toBe(1);
  });

  test("drain waits for accepted work and close refuses new work", async () => {
    const queue = new SyncQueue({ maxDepth: 4 });
    const job = queue.enqueue("slow", async () => {
      await tick(5);
      return 1;
    });
    const drained = await queue.drain(1000);
    expect(drained.drained).toBe(true);
    expect(await job.promise).toBe(1);

    queue.close();
    const late = queue.enqueue("late", async () => 2);
    expect(late.state).toBe("closed");
  });

  test("drain reports an unmet deadline without hanging", async () => {
    const queue = new SyncQueue({ maxDepth: 4 });
    const job = queue.enqueue("very-slow", async () => {
      await tick(50);
      return 1;
    });
    const drained = await queue.drain(1);
    expect(drained.drained).toBe(false);
    await job.promise;
  });
});
