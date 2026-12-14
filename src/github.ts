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
  /** Second marker, for a comment that also does the job of another one */
  alsoMarker?: string;
}

/** The most that GitHub lists at once. More would not make a summary better. */
const MAX_CHANGED_FILES = 100;
const LIST_FILES_TIMEOUT_MS = 2000;
const ADD_LABEL_TIMEOUT_MS = 2000;

export const RELEASE_REACTIONS = ["+1", "heart", "hooray", "rocket"] as const;

/** Client for the account behind GITHUB_PAT, or null if it is not configured */
export const createPatOctokit = () =>
  process.env.GITHUB_PAT ? new Octokit({ auth: process.env.GITHUB_PAT }) : null;

const markerText = (marker: string) => `<!-- ${marker} -->`;

const renderComment = ({ body, marker, alsoMarker }: Comment) =>
  [
    `${body}\n`,
    markerText(marker),
    ...(alsoMarker ? [markerText(alsoMarker)] : []),
  ].join("\n");

/** Get the markers at the end of a comment. Those elsewhere may be quoted. */
const getTrailingMarkers = (body = "") =>
  /(?:<!-- fdih-bot:\S+ -->\s*)+$/.exec(body)?.[0] ?? "";

/** List the comments on the issue or pull request of the event */
export const listComments = (context: Context) =>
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

type IssueComment = Awaited<ReturnType<typeof listComments>>[number];

/**
 * Change a comment that the bot made earlier, if it exists and says something else.
 * @param build gets the new text from all comments, and is only called if the comment exists.
 * Its `beforeUpdate` runs first, so that it is repeated if the update has to be retried.
 */
export const updateCommentIfChanged = async (
  context: Context,
  marker: string,
  build: (
    comments: IssueComment[],
  ) => Promise<{ body: string; beforeUpdate: () => Promise<void> }>,
) => {
  const comments = await listComments(context);

  // The bot could also edit comments of users, who may have quoted the marker
  const existing = comments.find(
    ({ user, body }) =>
      user?.type === "Bot" &&
      getTrailingMarkers(body).includes(markerText(marker)),
  );

  if (!existing) {
    return;
  }

  const { body: text, beforeUpdate } = await build(comments);
  const body = `${text}\n\n${getTrailingMarkers(existing.body)}`;

  if (existing.body === body) {
    return;
  }

  await beforeUpdate();
  await context.octokit.rest.issues.updateComment({
    ...context.repo(),
    comment_id: existing.id,
    body,
  });
};

/**
 * List the names of the files that the pull request of the event changes, one per line.
 * This is only nice to have, so it is empty if GitHub fails or is slow.
 */
export const listChangedFiles = async (
  context: Context<"pull_request.opened" | "pull_request.ready_for_review">,
) => {
  const { number, changed_files } = context.payload.pull_request;

  try {
    const { data } = await context.octokit.rest.pulls.listFiles({
      ...context.repo(),
      pull_number: number,
      per_page: MAX_CHANGED_FILES,
      request: {
        retries: 0,
        signal: AbortSignal.timeout(LIST_FILES_TIMEOUT_MS),
      },
    });
    const rest = changed_files - data.length;

    return [
      ...data.map(({ filename }) => filename),
      ...(rest > 0 ? [`(and ${rest} more files)`] : []),
    ].join("\n");
  } catch (error) {
    context.log.warn({ err: error }, "Failed to list changed files");
    return "";
  }
};

/**
 * Add a label to the issue of the event, if the repository has it. GitHub would create it otherwise.
 * This is only nice to have, so it never throws.
 * @returns whether the label was added
 */
export const addExistingLabel = async (context: Context, name: string) => {
  const request = {
    retries: 0,
    signal: AbortSignal.timeout(ADD_LABEL_TIMEOUT_MS),
  };

  try {
    await context.octokit.rest.issues.getLabel({
      ...context.repo(),
      name,
      request,
    });
    await context.octokit.rest.issues.addLabels({
      ...context.issue(),
      labels: [name],
      request,
    });
    return true;
  } catch (error) {
    context.log.warn({ err: error, name }, "Failed to add label");
    return false;
  }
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
