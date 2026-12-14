import { Octokit } from "@octokit/rest";
import type { Context, Logger } from "probot";

import { runOnce } from "./dedupe.ts";
import { forEachInOrder, logOrThrow, waitForAll } from "./errors.ts";

interface Repo {
  owner: string;
  repo: string;
}

export interface Comment {
  body: string;
  /** Identifies the comment, so that it is only posted once */
  marker: string;
}

export const RELEASE_REACTIONS = ["+1", "heart", "hooray", "rocket"] as const;

/** Client for the account behind GITHUB_PAT, or null if it is not configured */
export const createPatOctokit = () =>
  process.env.GITHUB_PAT ? new Octokit({ auth: process.env.GITHUB_PAT }) : null;

const markerText = (marker: string) => `<!-- ${marker} -->`;

const renderComment = ({ body, marker }: Comment) =>
  `${body}\n\n${markerText(marker)}`;

const listComments = (context: Context) =>
  context.octokit.paginate(context.octokit.rest.issues.listComments, {
    ...context.issue(),
    per_page: 100,
  });

/**
 * Comment on the issue or pull request of the event, at most once per marker.
 */
export const createCommentIfMissing = async (
  context: Context,
  comment: Comment,
) => {
  const { marker } = comment;
  const target = context.issue();
  const { owner, repo, issue_number } = target;

  // Without this, simultaneous events could all see that the comment is missing and create it
  await runOnce(
    `comment:${owner}/${repo}#${issue_number}:${marker}`,
    context.log,
    async () => {
      const comments = await listComments(context);

      if (comments.some(({ body }) => body?.includes(markerText(marker)))) {
        return;
      }

      await context.octokit.rest.issues.createComment({
        ...target,
        body: renderComment(comment),
      });
    },
  );
};

/**
 * Change a comment that the bot made earlier, if it exists and says something else.
 * @param beforeUpdate runs first, so that it is repeated if the update has to be retried
 */
export const updateCommentIfChanged = async (
  context: Context,
  comment: Comment,
  beforeUpdate?: () => Promise<void>,
) => {
  const body = renderComment(comment);
  const comments = await listComments(context);

  // The bot could also edit comments of users, who may have quoted the marker
  const existing = comments.find(
    ({ user, body }) =>
      user?.type === "Bot" && body?.endsWith(markerText(comment.marker)),
  );

  if (!existing || existing.body === body) {
    return;
  }

  await beforeUpdate?.();
  await context.octokit.rest.issues.updateComment({
    ...context.repo(),
    comment_id: existing.id,
    body,
  });
};

/** Remove a label from the issue of the event */
export const removeLabel = async (context: Context, name: string) => {
  const target = context.issue();

  try {
    await context.octokit.rest.issues.removeLabel({ ...target, name });
  } catch (error) {
    // Someone else may have removed it in the meantime
    logOrThrow(
      error,
      context.log,
      { ...target, name },
      "Failed to remove label",
    );
  }
};

/** Star a repository. Only user accounts can star, so this needs GITHUB_PAT. */
const starRepository = async (log: Logger, { owner, repo }: Repo) => {
  const octokit = createPatOctokit();

  if (!octokit) {
    log.warn(
      { owner, repo },
      "Skipping star because GITHUB_PAT is not configured",
    );
    return;
  }

  try {
    await octokit.rest.activity.starRepoForAuthenticatedUser({ owner, repo });
  } catch (error) {
    logOrThrow(error, log, { owner, repo }, "Failed to star repository");
  }
};

/** React to a release, retrying failures with GITHUB_PAT */
export const addReactionsToRelease = async (
  context: Context,
  { owner, repo, releaseId }: Repo & { releaseId: number },
) => {
  const patOctokit = createPatOctokit();

  await waitForAll(
    RELEASE_REACTIONS.map(async (content) => {
      const params = { owner, repo, release_id: releaseId, content };

      try {
        await context.octokit.rest.reactions
          .createForRelease(params)
          .catch((error) => {
            if (!patOctokit) {
              throw error;
            }
            return patOctokit.rest.reactions.createForRelease(params);
          });
      } catch (error) {
        logOrThrow(
          error,
          context.log,
          { owner, repo, releaseId, reaction: content },
          "Failed to add release reaction",
        );
      }
    }),
  );
};

const reactToReleases = async (context: Context, { owner, repo }: Repo) => {
  const releases = await context.octokit.paginate(
    context.octokit.rest.repos.listReleases,
    { owner, repo, per_page: 100 },
  );

  await forEachInOrder(
    releases.filter(({ draft }) => !draft),
    ({ id }) => addReactionsToRelease(context, { owner, repo, releaseId: id }),
  );
};

/** Star a repository and react to its published releases */
export const welcomeRepository = (context: Context, target: Repo) =>
  waitForAll([
    starRepository(context.log, target),
    reactToReleases(context, target),
  ]);
