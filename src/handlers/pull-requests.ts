import type { Context } from "probot";

import { isIgnoredPrBot } from "../filters.ts";
import { type Comment, createCommentIfMissing } from "../github.ts";

type PullRequestContext = Context<
  | "pull_request.opened"
  | "pull_request.closed"
  | "pull_request.ready_for_review"
>;

const comment = async (context: PullRequestContext, message: Comment) => {
  if (isIgnoredPrBot(context.payload.pull_request.user)) {
    return;
  }

  await createCommentIfMissing(context, message);
};

export const opened = (context: Context<"pull_request.opened">) =>
  comment(context, {
    body: [
      "Thanks for opening this pull request! A maintainer will review it before it can be merged.",
      "",
      "To help the review go smoothly, please check that:",
      "",
      "- The description explains what changed and why",
      "- Any related issues are linked",
      "- All automated checks pass",
    ].join("\n"),
    marker: "fdih-bot:pull-request-opened",
  });

export const closed = (context: Context<"pull_request.closed">) =>
  comment(
    context,
    context.payload.pull_request.merged
      ? {
          body: "This pull request has been merged. Thank you for your contribution!",
          marker: "fdih-bot:pull-request-merged",
        }
      : {
          body: "This pull request was closed without being merged. If you'd like to continue this work, you can reopen it or open a new pull request.",
          marker: "fdih-bot:pull-request-closed",
        },
  );

export const readyForReview = (
  context: Context<"pull_request.ready_for_review">,
) =>
  comment(context, {
    body: "This pull request is now ready for review. A maintainer will take a look. In the meantime, please make sure all automated checks pass.",
    marker: "fdih-bot:pull-request-ready-for-review",
  });
