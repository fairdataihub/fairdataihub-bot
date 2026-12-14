import type { Logger } from "probot";

/** A Slack Block Kit block */
type Block = { type: string } & Record<string, unknown>;

const SLACK_TIMEOUT_MS = 5000;

/**
 * Escape untrusted text for mrkdwn. Without this, an issue titled `<!channel>` pings everyone.
 * @see https://docs.slack.dev/messaging/formatting-message-text#escaping
 */
export const escapeMrkdwn = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Post blocks to the Slack webhook. Failures are logged and never thrown. */
export const sendSlackNotification = async (log: Logger, blocks: Block[]) => {
  const url = process.env.SLACK_WEBHOOK_URL;

  if (!url) {
    log.warn("SLACK_WEBHOOK_URL is not configured; skipping notification.");
    return;
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ blocks }),
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });

    if (!response.ok) {
      log.error(
        { status: response.status, body: await response.text() },
        "Slack notification request failed",
      );
    }
  } catch (error) {
    log.error({ err: error }, "Failed to send Slack notification");
  }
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
