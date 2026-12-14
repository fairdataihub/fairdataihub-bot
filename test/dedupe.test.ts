import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { Logger } from "probot";

import { claimDelivery, closeDedupe, releaseDelivery } from "../src/dedupe.ts";
import { FakeRedis } from "./fake-redis.ts";

const KEY = "fdih-bot:delivery:a";

const ignore = () => {};
const log = { info: ignore, warn: ignore, error: ignore } as unknown as Logger;

const claim = () => claimDelivery("a", log);
const release = () => releaseDelivery("a", log);

const waitFor = async (condition: () => boolean) => {
  for (let i = 0; i < 500 && !condition(); i++) {
    await delay(10);
  }
  assert.ok(condition(), "timed out");
};

describe("de-duplication with Redis", { timeout: 30_000 }, () => {
  let redis: FakeRedis;

  beforeEach(async () => {
    redis = new FakeRedis();
    await redis.start();
    process.env.WEBHOOK_DEDUP_REDIS_URL = redis.url;

    // Connect, so that tests start with a working connection
    await claimDelivery("connect", log);
    assert.ok(redis.keys.has("fdih-bot:delivery:connect"));
  });

  afterEach(async () => {
    closeDedupe();
    await redis.stop();
    delete process.env.WEBHOOK_DEDUP_REDIS_URL;
  });

  /** Stop Redis and let the client notice */
  const stopRedis = async () => {
    await redis.stop();
    await delay(50);
  };

  test("claims once, and again after a release", async () => {
    assert.equal(await claim(), true);
    assert.equal(await claim(), false);

    await release();
    assert.equal(redis.keys.has(KEY), false);
    assert.equal(await claim(), true);
  });

  test("admits only one of several concurrent deliveries", async () => {
    const results = await Promise.all([claim(), claim(), claim()]);

    assert.deepEqual(results, [true, false, false]);
  });

  test("respects claims of other instances until they are released", async () => {
    redis.keys.add(KEY);
    assert.equal(await claim(), false);

    redis.keys.delete(KEY);
    assert.equal(await claim(), true);
  });

  test("remembers a Redis claim when Redis goes down", async () => {
    assert.equal(await claim(), true);
    await stopRedis();

    assert.equal(await claim(), false);
  });

  test("shares a claim made during an outage once Redis is back", async () => {
    await stopRedis();
    assert.equal(await claim(), true);

    await redis.start();
    await waitFor(() => redis.keys.has(KEY));

    assert.equal(await claim(), false);
  });

  test("allows a retry during an outage after a release", async () => {
    assert.equal(await claim(), true);
    await stopRedis();
    await release();

    assert.equal(await claim(), true);
    assert.equal(await claim(), false);

    // The retry took over the key, so reconnecting must not delete it
    await redis.start();
    await claimDelivery("other", log);
    await waitFor(() => redis.keys.has("fdih-bot:delivery:other"));
    assert.ok(redis.keys.has(KEY));
  });

  test("deletes a claim released during an outage once Redis is back", async () => {
    assert.equal(await claim(), true);
    await stopRedis();
    await release();
    assert.ok(redis.keys.has(KEY));

    await redis.start();
    await waitFor(() => !redis.keys.has(KEY));

    assert.equal(await claim(), true);
  });
});
