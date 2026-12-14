import { setTimeout as delay } from "node:timers/promises";

import type { Logger } from "probot";
import { createClient } from "redis";

const DELIVERY_TTL_MS = 10 * 60 * 1000;
const REDIS_CONNECT_TIMEOUT_MS = 2000;

/** Delivery ID -> time it was claimed. Used when Redis is missing or unavailable. */
const localDeliveries = new Map<string, number>();

let client: ReturnType<typeof createClient> | undefined;
let firstConnection: Promise<void> | undefined;

const redisKey = (deliveryId: string) => `fdih-bot:delivery:${deliveryId}`;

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
      client = createClient({ url, disableOfflineQueue: true });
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

  const redis = await getReadyClient(log);
  if (redis) {
    try {
      const claimed = await redis.set(redisKey(deliveryId), "1", {
        condition: "NX",
        expiration: { type: "PX", value: DELIVERY_TTL_MS },
      });

      if (!claimed) {
        log.info({ deliveryId }, "Skipping duplicate webhook delivery (redis)");
      }

      return Boolean(claimed);
    } catch (error) {
      log.warn(
        { err: error, deliveryId },
        "Redis dedupe failed; using in-memory fallback",
      );
    }
  }

  const now = Date.now();
  for (const [id, claimedAt] of localDeliveries) {
    if (now - claimedAt > DELIVERY_TTL_MS) {
      localDeliveries.delete(id);
    }
  }

  if (localDeliveries.has(deliveryId)) {
    log.info({ deliveryId }, "Skipping duplicate webhook delivery");
    return false;
  }

  localDeliveries.set(deliveryId, now);
  return true;
};

/** Give up a claim after a failure so that the delivery can be retried. Never throws. */
export const releaseDelivery = async (deliveryId: string, log: Logger) => {
  if (!deliveryId) {
    return;
  }

  localDeliveries.delete(deliveryId);

  const redis = await getReadyClient(log);
  try {
    await redis?.del(redisKey(deliveryId));
  } catch (error) {
    log.warn(
      { err: error, deliveryId },
      "Failed to release webhook delivery in Redis",
    );
  }
};

export const closeDedupe = () => {
  client?.destroy();
  client = undefined;
  firstConnection = undefined;
  localDeliveries.clear();
};
