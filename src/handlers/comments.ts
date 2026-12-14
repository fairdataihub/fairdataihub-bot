import type { Context } from "probot";

import { waitForAll } from "../errors.ts";
import { isBot, isByTeam, isStatusRepo } from "../filters.ts";
import {
  accountLink,
  link,
  repositoryLink,
  sendSlackNotification,
} from "../slack.ts";
import { joinLines, toLine, withoutQuotes } from "../summaries.ts";
import { recheckDetails } from "./issues.ts";

/** Announce a comment by someone outside the team, who may be waiting for an answer */
const announce = async (context: Context<"issue_comment.created">) => {
  const { comment, issue, repository, sender } = context.payload;

  if (isByTeam(comment)) {
    return;
  }

  const author = comment.user ?? sender;

  await sendSlackNotification(
    context,
    joinLines(
      `:speech_balloon: *New comment* in ${repositoryLink(repository.full_name)}`,
      link(comment.html_url, `#${issue.number}: ${issue.title}`),
      toLine(withoutQuotes(comment.body)),
      `Posted by ${accountLink(author)}`,
    ),
    { avatarOf: author },
  );
};

/** Handle a comment on an issue or pull request */
export const created = async (context: Context<"issue_comment.created">) => {
  const { comment, issue, repository } = context.payload;

  if (isStatusRepo(repository.name) || isBot(comment.user)) {
    return;
  }

  const isReplyByAuthor =
    !issue.pull_request &&
    comment.user !== null &&
    comment.user.login === issue.user?.login;

  await waitForAll([
    announce(context),
    ...(isReplyByAuthor ? [recheckDetails(context)] : []),
  ]);
};
