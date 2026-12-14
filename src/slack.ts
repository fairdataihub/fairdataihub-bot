import type { Context } from "probot";

import { runOnce } from "./dedupe.ts";
import { logOrThrow } from "./errors.ts";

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

/** Build a mrkdwn link, escaping its label */
export const link = (url: string, label: string) =>
  `<${url}|${escapeMrkdwn(label)}>`;

/** Link to an account. Not every payload has a URL for it. */
export const accountLink = ({
  login,
  html_url,
}: {
  login: string;
  html_url?: string;
}) => link(html_url ?? `https://github.com/${login}`, login);

/** Link to a repository by its full name. Installation payloads have no URL for it. */
export const repositoryLink = (fullName: string) =>
  link(`https://github.com/${fullName}`, fullName);

const post = async (url: string, text: string) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Link previews would be longer than the messages themselves
    body: JSON.stringify({ text, unfurl_links: false, unfurl_media: false }),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new SlackError(response.status, await response.text());
  }
};

/**
 * Post a message to the Slack webhook, once per webhook delivery even if that is redelivered.
 * Throws if it can be retried, and logs failures that will not go away, like a revoked URL.
 * @param text the message, in mrkdwn
 * @param name tells apart several messages for the same delivery
 */
export const sendSlackNotification = async (
  { id, log }: Pick<Context, "id" | "log">,
  text: string,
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
      post(url, text).catch((error) =>
        logOrThrow(error, log, {}, "Failed to send Slack notification"),
      ),
    REDELIVERY_WINDOW_MS,
  );
};
