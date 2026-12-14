import { setTimeout as delay } from "node:timers/promises";

import type { Logger } from "probot";
import { createClient } from "redis";

const DELIVERY_TTL_MS = 10 * 60 * 1000;
const REDIS_CONNECT_TIMEOUT_MS = 2000;

interface Claim {
  claimedAt: number;
  /**
   * - `claiming`: waiting for Redis to accept the claim
   * - `local`: only held here, because Redis is missing or unavailable
   * - `redis`: Redis has the key, or may have it if the connection broke while setting it
   * - `released`: given up here, but the key still has to be deleted from Redis
   */
  state: "claiming" | "local" | "redis" | "released";
}

type RedisClient = ReturnType<typeof createClient>;

/**
 * Every claim of this instance by delivery ID, including those in Redis. This keeps claims
 * consistent when Redis goes away or comes back between a delivery and its retry.
 */
const claims = new Map<string, Claim>();

let client: RedisClient | undefined;
let firstConnection: Promise<void> | undefined;

const redisKey = (deliveryId: string) => `fdih-bot:delivery:${deliveryId}`;

const removeExpiredClaims = () => {
  for (const [id, { claimedAt }] of claims) {
    if (Date.now() - claimedAt >= DELIVERY_TTL_MS) {
      claims.delete(id);
    }
  }
};

/** Delete the key of a released claim. It stays `released` on failure, to be retried later. */
const deleteReleased = async (
  redis: RedisClient,
  deliveryId: string,
  claim: Claim,
) => {
  await redis.del(redisKey(deliveryId));

  // A retry may have claimed the delivery again in the meantime
  if (claims.get(deliveryId) === claim) {
    claims.delete(deliveryId);
  }
};

/** Share a claim that was made while Redis was unavailable with the other instances */
const publishLocal = async (
  redis: RedisClient,
  deliveryId: string,
  claim: Claim,
) => {
  claim.state = "redis";
  const remaining = claim.claimedAt + DELIVERY_TTL_MS - Date.now();

  try {
    await redis.set(redisKey(deliveryId), "1", {
      condition: "NX",
      expiration: { type: "PX", value: Math.max(remaining, 1) },
    });
  } catch (error) {
    if (claim.state === "redis") {
      claim.state = "local";
    }
    throw error;
  }
};

/** Bring Redis up to date with what happened while it was unavailable */
const syncClaims = async (redis: RedisClient, log: Logger) => {
  removeExpiredClaims();

  const results = await Promise.allSettled(
    [...claims].map(async ([id, claim]) => {
      if (claim.state === "released") {
        await deleteReleased(redis, id, claim);
      } else if (claim.state === "local") {
        await publishLocal(redis, id, claim);
      }
    }),
  );

  const failed = results.filter(({ status }) => status === "rejected").length;
  if (failed > 0) {
    log.warn({ failed }, "Failed to sync webhook deliveries to Redis");
  }
};

/**
 * Get a Redis client that is ready for commands, or null to use the in-memory fallback.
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
      redis.on("ready", () => void syncClaims(redis, log));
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

/**
 * Claim a webhook delivery so that it is only handled once.
 * @returns false if the delivery was already claimed
 */
export const claimDelivery = async (
  deliveryId: string,
  log: Logger,
): Promise<boolean> => {
  if (!deliveryId) {
    return true;
  }

  removeExpiredClaims();

  const previous = claims.get(deliveryId);
  if (previous && previous.state !== "released") {
    log.info({ deliveryId }, "Skipping duplicate webhook delivery");
    return false;
  }

  // The key of a released claim may still be in Redis, but it is ours to take over
  const ownsKey = previous !== undefined;
  const claim: Claim = { claimedAt: Date.now(), state: "claiming" };
  claims.set(deliveryId, claim);

  const redis = await getReadyClient(log);
  if (!redis) {
    claim.state = ownsKey ? "redis" : "local";
    return true;
  }

  claim.state = "redis";

  try {
    const claimed = await redis.set(redisKey(deliveryId), "1", {
      condition: ownsKey ? undefined : "NX",
      expiration: { type: "PX", value: DELIVERY_TTL_MS },
    });

    if (!claimed) {
      // Another instance has it. Forget it here, so that a retry can be claimed if that one fails.
      claims.delete(deliveryId);
      log.info({ deliveryId }, "Skipping duplicate webhook delivery (redis)");
      return false;
    }
  } catch (error) {
    log.warn(
      { err: error, deliveryId },
      "Redis dedupe failed; using in-memory fallback",
    );
  }

  return true;
};

/**
 * Give up a claim after a failure so that the delivery can be retried. Never throws.
 * If Redis is unavailable, the key is deleted once it is back.
 */
export const releaseDelivery = async (deliveryId: string, log: Logger) => {
  const claim = claims.get(deliveryId);

  if (!claim) {
    return;
  }

  if (claim.state !== "redis") {
    claims.delete(deliveryId);
    return;
  }

  claim.state = "released";

  const redis = await getReadyClient(log);
  if (!redis) {
    return;
  }

  try {
    await deleteReleased(redis, deliveryId, claim);
  } catch (error) {
    log.warn(
      { err: error, deliveryId },
      "Failed to release webhook delivery in Redis; will retry on reconnect",
    );
  }
};

export const closeDedupe = () => {
  client?.destroy();
  client = undefined;
  firstConnection = undefined;
  claims.clear();
};
