import type { Context } from "probot";

import { forEachInOrder, waitForAll } from "../errors.ts";
import { isByTeam, isIgnoredIssueBot, isStatusRepo } from "../filters.ts";
import {
  type Comment,
  createCommentIfMissing,
  removeLabel,
  updateCommentIfChanged,
} from "../github.ts";
import { quip } from "../quips.ts";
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

const NEEDS_MORE_INFO = "needs-more-info";

/** Label name -> details that an issue with the label should mention */
const DETAILS_BY_LABEL = new Map([
  ["bug", BUG_DETAILS],
  [NEEDS_MORE_INFO, BUG_DETAILS],
  ["enhancement", ENHANCEMENT_DETAILS],
]);

const isIgnored = ({
  repository,
  issue,
}: Context<
  "issues.opened" | "issues.closed" | "issues.labeled" | "issues.edited"
>["payload"]) => isStatusRepo(repository.name) || isIgnoredIssueBot(issue.user);

/** Comment on an issue, unless its author is on the team and knows how this works */
const commentForOutsiders = async (
  context: Context<"issues.opened" | "issues.closed">,
  comment: Comment,
) => {
  if (!isByTeam(context.payload.issue)) {
    await createCommentIfMissing(context, comment);
  }
};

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
        quip("issue", context.id),
      ].join("\n"),
    ),

    commentForOutsiders(context, {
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

  await commentForOutsiders(context, {
    body: "This issue is now closed. If you're still running into the problem, please open a new issue and link back to this one.",
    marker: "fdih-bot:issues-closed",
  });
};

/** Build the comment about the details that an issue with the label is missing */
const checkDetails = (
  label: string,
  details: Detail[],
  issueBody: string | null,
) => {
  const missing = details
    .filter(([pattern]) => !pattern.test(issueBody ?? ""))
    .map(([, description]) => `- ${description}`);
  const complete = missing.length === 0;

  return {
    complete,
    comment: {
      body: complete
        ? "Thanks for adding the missing details! A maintainer will take a look."
        : [
            `This issue was labeled \`${label}\`, but it looks like some details are missing. To help us move it forward, please add these to the issue description:`,
            "",
            ...missing,
          ].join("\n"),
      marker: `fdih-bot:issues-labeled:${label}`,
    },
  };
};

export const labeled = async (context: Context<"issues.labeled">) => {
  const { issue, label } = context.payload;
  const details = label && DETAILS_BY_LABEL.get(label.name);

  if (!details || isIgnored(context.payload)) {
    return;
  }

  const { complete, comment } = checkDetails(label.name, details, issue.body);

  if (!complete) {
    await createCommentIfMissing(context, comment);
  }
};

/** Check again for the details that the bot asked for */
export const edited = async (context: Context<"issues.edited">) => {
  const { changes, issue } = context.payload;

  if (!changes.body || isIgnored(context.payload)) {
    return;
  }

  await forEachInOrder(issue.labels ?? [], async ({ name }) => {
    const details = DETAILS_BY_LABEL.get(name);

    if (!details) {
      return;
    }

    const { complete, comment } = checkDetails(name, details, issue.body);

    // The label stays if the bot did not ask for anything: a maintainer wants something else
    await updateCommentIfChanged(context, comment, async () => {
      if (complete && name === NEEDS_MORE_INFO) {
        await removeLabel(context, name);
      }
    });
  });
};
