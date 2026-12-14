import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { Logger } from "probot";
import { createClient } from "redis";

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const REDIS_CONNECT_TIMEOUT_MS = 2000;

/**
 * While a task runs, its claim in Redis is only valid for this long and is renewed regularly.
 * If the process crashes, the claim lapses and the task can be retried.
 */
const LEASE_MS = 30 * 1000;
const RENEW_INTERVAL_MS = LEASE_MS / 3;

/** Claim a key or extend the claim, unless someone else has it */
const HOLD_SCRIPT = `
local owner = redis.call("GET", KEYS[1])
if owner and owner ~= ARGV[1] then return 0 end
redis.call("SET", KEYS[1], ARGV[1], "PX", ARGV[2])
return 1`;

/** Delete a key, unless someone else has claimed it since */
const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call("DEL", KEYS[1])`;

interface Claim {
  /** Identifies the owner of the key in Redis */
  token: string;
  state: "running" | "done" | "released";
  /** When to forget the claim. Running claims are kept until they finish. */
  expiresAt: number;
}

type RedisClient = ReturnType<typeof createClient>;

/**
 * Every claim of this instance, including those in Redis. This keeps claims consistent when
 * Redis goes away or comes back, and is all there is when Redis is not configured.
 */
const claims = new Map<string, Claim>();

let client: RedisClient | undefined;
let firstConnection: Promise<void> | undefined;

const hold = async (redis: RedisClient, key: string, claim: Claim) => {
  const ttl =
    claim.state === "running"
      ? LEASE_MS
      : Math.max(claim.expiresAt - Date.now(), 1);

  const held = await redis.eval(HOLD_SCRIPT, {
    keys: [`fdih-bot:once:${key}`],
    arguments: [claim.token, String(ttl)],
  });

  return held === 1;
};

const removeExpiredClaims = () => {
  for (const [key, { state, expiresAt }] of claims) {
    if (state !== "running" && Date.now() >= expiresAt) {
      claims.delete(key);
    }
  }
};

/** Share claims that were made while Redis was unavailable with the other instances */
const publishClaims = async (redis: RedisClient, log: Logger) => {
  removeExpiredClaims();

  const results = await Promise.allSettled(
    [...claims]
      .filter(([, { state }]) => state !== "released")
      .map(([key, claim]) => hold(redis, key, claim)),
  );

  const failed = results.filter(({ status }) => status === "rejected").length;
  if (failed > 0) {
    log.warn({ failed }, "Failed to share claims with Redis");
  }
};

/**
 * Get a Redis client that is ready for commands, or null to rely on this instance's claims.
 * The client reconnects in the background, so it is picked up again once Redis recovers.
 */
const getReadyClient = async (log: Logger) => {
  const url = process.env.WEBHOOK_DEDUP_REDIS_URL || process.env.REDIS_URL;

  if (!url) {
    return null;
  }

  if (!client) {
    try {
      // Without the offline queue, commands fail fast instead of waiting for a reconnect
      const redis: RedisClient = createClient({
        url,
        disableOfflineQueue: true,
      });
      redis.on("ready", () => void publishClaims(redis, log));
      client = redis;
    } catch (error) {
      log.error({ err: error }, "Failed to create Redis dedupe client");
      return null;
    }

    client.on("error", (error) =>
      log.error({ err: error }, "Redis dedupe client error"),
    );

    // connect() keeps retrying and never settles while Redis is down, so bound the wait
    firstConnection = Promise.race([
      client.connect().then(
        () => {},
        () => {},
      ),
      delay(REDIS_CONNECT_TIMEOUT_MS, undefined, { ref: false }),
    ]);
  }

  await firstConnection;

  return client?.isReady ? client : null;
};

/** Hold a claim in Redis, if it is available. Returns false if someone else has the key. */
const holdIfAvailable = async (key: string, claim: Claim, log: Logger) => {
  const redis = await getReadyClient(log);

  // The claim may have been released while waiting for the connection
  if (!redis || claim.state === "released") {
    return true;
  }

  try {
    return await hold(redis, key, claim);
  } catch (error) {
    log.warn({ err: error, key }, "Redis failed; relying on local claims");
    return true;
  }
};

const release = async (key: string, claim: Claim, log: Logger) => {
  // If Redis cannot be reached, the key lapses with its lease. Until then, the claim is kept
  // so that a retry on this instance can take over its token.
  claim.state = "released";
  claim.expiresAt = Date.now() + LEASE_MS;

  const redis = await getReadyClient(log);

  try {
    await redis?.eval(RELEASE_SCRIPT, {
      keys: [`fdih-bot:once:${key}`],
      arguments: [claim.token],
    });
  } catch (error) {
    log.warn({ err: error, key }, "Failed to release claim in Redis");
  }
};

/**
 * Run a task unless it is already running or was done before, here or on another instance.
 * A task that fails can run again.
 * @param key identifies the task
 * @param ttl how long to remember that the task is done
 * @returns whether the task ran
 */
export const runOnce = async (
  key: string,
  log: Logger,
  task: () => Promise<void>,
  ttl = DEFAULT_TTL_MS,
): Promise<boolean> => {
  removeExpiredClaims();

  const previous = claims.get(key);
  if (previous && previous.state !== "released") {
    log.info({ key }, "Skipping duplicate");
    return false;
  }

  const claim: Claim = {
    token: previous?.token ?? randomUUID(),
    state: "running",
    expiresAt: 0,
  };
  claims.set(key, claim);

  if (!(await holdIfAvailable(key, claim, log))) {
    // Forget it here, so that a retry can run on this instance if the other one fails
    claims.delete(key);
    log.info({ key }, "Skipping duplicate of another instance");
    return false;
  }

  const renewal = setInterval(async () => {
    if (!(await holdIfAvailable(key, claim, log))) {
      log.warn({ key }, "Another instance took over a claim that lapsed");
    }
  }, RENEW_INTERVAL_MS);

  try {
    await task();
  } catch (error) {
    clearInterval(renewal);
    await release(key, claim, log);
    throw error;
  }

  clearInterval(renewal);
  claim.state = "done";
  claim.expiresAt = Date.now() + ttl;
  await holdIfAvailable(key, claim, log);

  return true;
};

export const closeDedupe = () => {
  client?.destroy();
  client = undefined;
  firstConnection = undefined;
  claims.clear();
};
