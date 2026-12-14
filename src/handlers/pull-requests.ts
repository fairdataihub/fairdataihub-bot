import type { Context } from "probot";

import { isIgnoredPrBot } from "../filters.ts";
import { type Comment, createCommentIfMissing } from "../github.ts";

type PullRequestContext = Context<
  | "pull_request.opened"
  | "pull_request.closed"
  | "pull_request.edited"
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
    body: "Thank you for submitting this pull request! We appreciate your contribution to the project. Before we can merge it, we need to review the changes you've made to ensure they align with our code standards and meet the requirements of the project. We'll get back to you as soon as we can with feedback. Thanks again!",
    marker: "fdih-bot:pull-request-opened",
  });

export const closed = (context: Context<"pull_request.closed">) =>
  comment(
    context,
    context.payload.pull_request.merged
      ? {
          body: "Thank you for getting this pull request merged. We appreciate your contribution and look forward to your next one!",
          marker: "fdih-bot:pull-request-merged",
        }
      : {
          body: "Thanks for closing this pull request. If you plan to revisit this work later, feel free to reopen it or submit a new pull request.",
          marker: "fdih-bot:pull-request-closed",
        },
  );

export const edited = (context: Context<"pull_request.edited">) =>
  comment(context, {
    body: "Thanks for making updates to your pull request. Our team will take a look and provide feedback as soon as possible. Please wait for any GitHub Actions to complete before editing your pull request. If you have any additional questions or concerns, feel free to let us know. Thank you for your contributions!",
    marker: "fdih-bot:pull-request-edited",
  });

export const readyForReview = (
  context: Context<"pull_request.ready_for_review">,
) =>
  comment(context, {
    body: "Thanks for making your pull request ready for review! Our team will take a look and provide feedback as soon as possible.",
    marker: "fdih-bot:pull-request-ready-for-review",
  });
