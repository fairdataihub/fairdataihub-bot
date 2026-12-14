import type { Context } from "probot";

import { waitForAll } from "../errors.ts";
import { isByTeam, isFirstContribution, isIgnoredPrBot } from "../filters.ts";
import {
  type Comment,
  createCommentIfMissing,
  listChangedFiles,
} from "../github.ts";
import { canAsk } from "../openrouter.ts";
import {
  accountLink,
  link,
  repositoryLink,
  sendSlackNotification,
} from "../slack.ts";
import { joinLines, summarize } from "../summaries.ts";

type PullRequestContext = Context<
  | "pull_request.opened"
  | "pull_request.closed"
  | "pull_request.ready_for_review"
>;

/** Comment on a pull request, unless its author is on the team and knows how this works */
const commentForOutsiders = async (
  context: PullRequestContext,
  message: Comment,
) => {
  const { pull_request } = context.payload;

  if (isIgnoredPrBot(pull_request.user) || isByTeam(pull_request)) {
    return;
  }

  await createCommentIfMissing(context, message);
};

/** Get what to summarize, or null for pull requests from forks, which are not sent to the model */
const getSummaryInput = async (
  context: Context<"pull_request.opened" | "pull_request.ready_for_review">,
) => {
  const { pull_request, repository } = context.payload;
  const { title, body, head } = pull_request;

  // The repository of the branch is missing if the fork was deleted
  if (head?.repo?.full_name !== repository.full_name || !canAsk(repository)) {
    return null;
  }

  return { title, body, files: await listChangedFiles(context) };
};

/** Announce a pull request that can be reviewed */
const announce = async (
  context: Context<"pull_request.opened" | "pull_request.ready_for_review">,
  title: string,
) => {
  const { pull_request, repository, sender } = context.payload;

  if (isIgnoredPrBot(pull_request.user)) {
    return;
  }

  const author = pull_request.user ?? sender;
  const { summary, lastLine } = await summarize(
    context,
    repository,
    "pullRequest",
    await getSummaryInput(context),
  );

  await sendSlackNotification(
    context,
    joinLines(
      `${title} in ${repositoryLink(repository.full_name)}`,
      link(
        pull_request.html_url,
        `#${pull_request.number}: ${pull_request.title}`,
      ),
      summary,
      `Opened by ${accountLink(author)}`,
      lastLine,
    ),
    { avatarOf: author },
  );
};

export const opened = async (context: Context<"pull_request.opened">) => {
  const { pull_request } = context.payload;

  await waitForAll([
    // Drafts are announced once they are ready for review
    ...(pull_request.draft
      ? []
      : [announce(context, ":twisted_rightwards_arrows: *New pull request*")]),

    commentForOutsiders(context, {
      body: [
        isFirstContribution(pull_request)
          ? "Welcome, and thank you for your first pull request here! We're glad you want to contribute. A maintainer will review it before it can be merged, and you can ask questions here at any time."
          : "Thanks for opening this pull request! A maintainer will review it before it can be merged.",
        "",
        "To help the review go smoothly, please check that:",
        "",
        "- The description explains what changed and why",
        "- Any related issues are linked",
        "- All automated checks pass",
      ].join("\n"),
      marker: "fdih-bot:pull-request-opened",
    }),
  ]);
};

export const closed = (context: Context<"pull_request.closed">) =>
  commentForOutsiders(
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
  waitForAll([
    announce(context, ":eyes: *Pull request ready for review*"),
    commentForOutsiders(context, {
      body: "This pull request is now ready for review. A maintainer will take a look. In the meantime, please make sure all automated checks pass.",
      marker: "fdih-bot:pull-request-ready-for-review",
    }),
  ]);
