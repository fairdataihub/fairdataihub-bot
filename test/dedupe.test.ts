import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { Logger } from "probot";

import { closeDedupe, runOnce } from "../src/dedupe.ts";
import { FakeRedis } from "./fake-redis.ts";

const KEY = "fdih-bot:once:a";

const ignore = () => {};
const log = { info: ignore, warn: ignore, error: ignore } as unknown as Logger;

const succeed = (key = "a") => runOnce(key, log, async () => {});

/** Start a task that runs until it is told how to end */
const start = async () => {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const result = runOnce("a", log, () => {
    started.resolve();
    return promise;
  });
  result.catch(ignore);
  await started.promise;

  return {
    finish: async () => {
      resolve();
      await result;
    },
    fail: async () => {
      reject(new Error("failed"));
      await assert.rejects(result, /failed/);
    },
  };
};

const waitFor = async (condition: () => boolean) => {
  for (let i = 0; i < 500 && !condition(); i++) {
    await delay(10);
  }
  assert.ok(condition(), "timed out");
};

describe("runOnce with Redis", { timeout: 30_000 }, () => {
  let redis: FakeRedis;

  beforeEach(async () => {
    redis = new FakeRedis();
    await redis.start();
    process.env.WEBHOOK_DEDUP_REDIS_URL = redis.url;

    // Connect, so that tests start with a working connection
    await succeed("connect");
    assert.ok(redis.get("fdih-bot:once:connect"));
  });

  afterEach(async () => {
    closeDedupe();
    await redis.stop();
    delete process.env.WEBHOOK_DEDUP_REDIS_URL;
  });

  const ttl = () => (redis.get(KEY)?.expiresAt ?? 0) - Date.now();

  /** Stop Redis and let the client notice */
  const stopRedis = async () => {
    await redis.stop();
    await delay(50);
  };

  test("runs a task once, or again if it failed", async () => {
    const task = await start();
    assert.equal(await succeed(), false);

    await task.fail();
    assert.equal(redis.get(KEY), undefined);

    assert.equal(await succeed(), true);
    assert.equal(await succeed(), false);
  });

  test("leaves a task to the instance that claimed it, until that fails", async () => {
    redis.claim(KEY);
    assert.equal(await succeed(), false);

    redis.keys.delete(KEY);
    assert.equal(await succeed(), true);
  });

  test("holds a short lease while running, so that a crash does not block retries", async () => {
    const task = await start();
    assert.ok(ttl() > 0 && ttl() <= 30_000);

    await task.finish();
    assert.ok(ttl() > 9 * 60_000);
  });

  test("renews the lease of a long task", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const task = await start();
    redis.keys.get(KEY)!.expiresAt = Date.now() + 5000;

    t.mock.timers.tick(10_000);
    await waitFor(() => ttl() > 20_000);

    await task.finish();
  });

  test("does not delete a claim that another instance took over", async () => {
    const task = await start();
    redis.claim(KEY);

    await task.fail();

    assert.equal(redis.get(KEY)?.owner, "other");
  });

  test("remembers a task when Redis goes down", async () => {
    await succeed();
    await stopRedis();

    assert.equal(await succeed(), false);
  });

  test("shares a task done during an outage once Redis is back", async () => {
    await stopRedis();
    assert.equal(await succeed(), true);

    await redis.start();
    await waitFor(() => redis.get(KEY) !== undefined);
    assert.equal(await succeed(), false);
  });

  test("allows a retry after a failure during an outage", async () => {
    const task = await start();
    await stopRedis();
    await task.fail();

    // The key could not be deleted, but it is this instance's own
    assert.ok(redis.get(KEY));
    await redis.start();
    await succeed("other");
    await waitFor(() => redis.get("fdih-bot:once:other") !== undefined);

    assert.equal(await succeed(), true);
    assert.equal(await succeed(), false);
  });
});
