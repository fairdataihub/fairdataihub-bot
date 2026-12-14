import type { Context } from "probot";

import { runOnce } from "./dedupe.ts";
import { logOrThrow } from "./errors.ts";

/** A Slack Block Kit block */
type Block = { type: string } & Record<string, unknown>;

const SLACK_TIMEOUT_MS = 5000;

/** GitHub allows redelivering a webhook for 3 days */
const REDELIVERY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

class SlackError extends Error {
  readonly status: number;

  constructor(status: number, body: string) {
    super(`Slack responded with ${status}: ${body}`);
    this.status = status;
  }
}

/**
 * Escape untrusted text for mrkdwn. Without this, an issue titled `<!channel>` pings everyone.
 * @see https://docs.slack.dev/messaging/formatting-message-text#escaping
 */
export const escapeMrkdwn = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const post = async (url: string, blocks: Block[]) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ blocks }),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new SlackError(response.status, await response.text());
  }
};

/**
 * Post a message to the Slack webhook, once per webhook delivery even if that is redelivered.
 * Throws if it can be retried, and logs failures that will not go away, like a revoked URL.
 * @param name tells apart several messages for the same delivery
 */
export const sendSlackNotification = async (
  { id, log }: Pick<Context, "id" | "log">,
  blocks: Block[],
  name = "",
) => {
  const url = process.env.SLACK_WEBHOOK_URL;

  if (!url) {
    log.warn("SLACK_WEBHOOK_URL is not configured; skipping notification.");
    return;
  }

  await runOnce(
    `slack:${id}:${name}`,
    log,
    () =>
      post(url, blocks).catch((error) =>
        logOrThrow(error, log, {}, "Failed to send Slack notification"),
      ),
    REDELIVERY_WINDOW_MS,
  );
};

/** Build a message with a DiceBear avatar next to it */
export const avatarMessage = (text: string, avatarPath: string): Block[] => [
  {
    type: "section",
    text: { type: "mrkdwn", text },
    accessory: {
      type: "image",
      image_url: `https://api.dicebear.com/5.x/${avatarPath}`,
      alt_text: "image",
    },
  },
  { type: "divider" },
];
