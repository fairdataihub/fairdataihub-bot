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

interface Account {
  login: string;
  avatar_url?: string;
}

/** Stands in for a person in messages that are not about one. A PNG, as Slack shows no SVGs. */
const BOT: Account = {
  login: "fairdataihub-bot",
  avatar_url: "https://api.dicebear.com/11.x/voxel-bot/png?seed=bot&size=128",
};

/** Show a message with the avatar of an account next to it */
const withAvatar = (text: string, login: string, avatarUrl: string) => [
  {
    type: "section",
    text: { type: "mrkdwn", text },
    accessory: {
      type: "image",
      image_url: avatarUrl,
      alt_text: `Avatar of ${login}`,
    },
  },
];

const post = async (
  url: string,
  message: { text: string; blocks?: object[] },
) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Link previews would be longer than the messages themselves
    body: JSON.stringify({
      ...message,
      unfurl_links: false,
      unfurl_media: false,
    }),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new SlackError(response.status, await response.text());
  }
};

/** Post a message with an avatar, or without it if Slack rejects that, as when it cannot load the image */
const postWithAvatar = async (
  url: string,
  text: string,
  { login, avatar_url }: Account,
  log: Context["log"],
) => {
  // Not every payload has an avatar
  if (!avatar_url) {
    await post(url, { text });
    return;
  }

  try {
    await post(url, { text, blocks: withAvatar(text, login, avatar_url) });
  } catch (error) {
    if (!(error instanceof SlackError) || error.status !== 400) {
      throw error;
    }
    log.warn({ err: error }, "Slack rejected the avatar; sending only text");
    await post(url, { text });
  }
};

/**
 * Post a message to the Slack webhook, once per webhook delivery even if that is redelivered.
 * Throws if it can be retried, and logs failures that will not go away, like a revoked URL.
 * @param text the message, in mrkdwn
 * @param options.name tells apart several messages for the same delivery
 * @param options.avatarOf account whose avatar to show, a robot by default
 */
export const sendSlackNotification = async (
  { id, log }: Pick<Context, "id" | "log">,
  text: string,
  { name = "", avatarOf = BOT }: { name?: string; avatarOf?: Account } = {},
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
      postWithAvatar(url, text, avatarOf, log).catch((error) =>
        logOrThrow(error, log, {}, "Failed to send Slack notification"),
      ),
    REDELIVERY_WINDOW_MS,
  );
};
