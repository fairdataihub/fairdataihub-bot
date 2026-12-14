import type { Context } from "probot";

import { waitForAll } from "../errors.ts";
import { isIgnoredIssueBot, isStatusRepo } from "../filters.ts";
import { createCommentIfMissing } from "../github.ts";
import { link, sendSlackNotification } from "../slack.ts";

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
  const { repository, issue, sender } = context.payload;

  if (isIgnored(context.payload)) {
    return;
  }

  await waitForAll([
    sendSlackNotification(
      context,
      [
        `:memo: *New issue* in ${link(repository.html_url, repository.full_name)}`,
        link(issue.html_url, `#${issue.number}: ${issue.title}`),
        `Opened by ${link(sender.html_url, sender.login)}`,
      ].join("\n"),
    ),

    createCommentIfMissing(context, {
      body: [
        "Thanks for opening this issue! A maintainer will take a look.",
        "",
        "If you haven't included them already, these details will help us:",
        "",
        "- **For a bug:** steps to reproduce it, what you expected, what happened instead, and your environment (versions, OS, tooling)",
        "- **For a feature request:** the problem it would solve and how you'd like it to work",
      ].join("\n"),
      marker: "fdih-bot:issues-opened",
    }),
  ]);
};

export const closed = async (context: Context<"issues.closed">) => {
  if (isIgnored(context.payload)) {
    return;
  }

  await createCommentIfMissing(context, {
    body: "This issue is now closed. If you're still running into the problem, please open a new issue and link back to this one.",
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
      `This issue was labeled \`${label.name}\`, but it looks like some details are missing. To help us move it forward, please add:`,
      "",
      ...missingDetails,
    ].join("\n"),
    marker: `fdih-bot:issues-labeled:${label.name}`,
  });
};
