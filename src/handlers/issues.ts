import type { Context } from "probot";

import { waitForAll } from "../errors.ts";
import { isIgnoredIssueBot, isStatusRepo } from "../filters.ts";
import { createCommentIfMissing } from "../github.ts";
import { escapeMrkdwn, sendSlackNotification } from "../slack.ts";

/** Pattern that shows a detail is there, and how to ask for it */
type Detail = [pattern: RegExp, description: string];

const BUG_DETAILS: Detail[] = [
  [/\bsteps? to reproduce\b/i, "steps to reproduce"],
  [/\bexpected\b/i, "expected behavior"],
  [/\b(actual|happened)\b/i, "actual behavior"],
  [
    /\b(versions?|environment|os|macos|windows|linux)\b/i,
    "environment details (versions, OS, tooling)",
  ],
];

const ENHANCEMENT_DETAILS: Detail[] = [
  [
    /\b(use cases?|problems?)\b/i,
    "the problem or use case this enhancement solves",
  ],
  [
    /\b(proposed|solutions?|approach(es)?)\b/i,
    "a proposed solution or approach",
  ],
  [/\b(impacts?|benefits?|trade-?offs?)\b/i, "expected impact and trade-offs"],
];

/** Label name -> details that an issue with the label should mention */
const DETAILS_BY_LABEL = new Map([
  ["bug", BUG_DETAILS],
  ["needs-more-info", BUG_DETAILS],
  ["enhancement", ENHANCEMENT_DETAILS],
]);

const isIgnored = ({
  repository,
  issue,
}: Context<"issues.opened" | "issues.closed" | "issues.labeled">["payload"]) =>
  isStatusRepo(repository.name) || isIgnoredIssueBot(issue.user);

export const opened = async (context: Context<"issues.opened">) => {
  const { repository, issue } = context.payload;

  if (isIgnored(context.payload)) {
    return;
  }

  await waitForAll([
    sendSlackNotification(context, [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `New issue opened in ${repository.full_name}`,
          emoji: true,
        },
      },
      { type: "divider" },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Issue title:* ${escapeMrkdwn(issue.title)}`,
          verbatim: true,
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: `*Issue Link:* ${issue.html_url}` },
      },
    ]),

    createCommentIfMissing(context, {
      body: "Hello! Thank you for opening this issue. Your input is valuable and helps improve the project. Can you please provide a detailed description of the problem you're encountering? Any additional information such as steps to reproduce the issue would be greatly appreciated. Thank you!",
      marker: "fdih-bot:issues-opened",
    }),
  ]);
};

export const closed = async (context: Context<"issues.closed">) => {
  if (isIgnored(context.payload)) {
    return;
  }

  await createCommentIfMissing(context, {
    body: "If you're still experiencing any problems, please don't hesitate to open a new issue. Have a great day!",
    marker: "fdih-bot:issues-closed",
  });
};

export const labeled = async (context: Context<"issues.labeled">) => {
  const { issue, label } = context.payload;

  if (!label || isIgnored(context.payload)) {
    return;
  }

  const missingDetails = (DETAILS_BY_LABEL.get(label.name) ?? [])
    .filter(([pattern]) => !pattern.test(issue.body ?? ""))
    .map(([, description]) => `- ${description}`);

  if (missingDetails.length === 0) {
    return;
  }

  await createCommentIfMissing(context, {
    body: [
      "Thanks for the update. To help maintainers review this faster, please add:",
      ...missingDetails,
    ].join("\n"),
    marker: `fdih-bot:issues-labeled:${label.name}`,
  });
};
