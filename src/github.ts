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

/**
 * Comment on the issue or pull request of the event, at most once per marker.
 */
export const createCommentIfMissing = async (
  context: Context,
  { body, marker }: Comment,
) => {
  const { issues } = context.octokit.rest;
  const target = context.issue();
  const markerText = `<!-- ${marker} -->`;

  const { owner, repo, issue_number } = target;

  // Without this, simultaneous events could all see that the comment is missing and create it
  await runOnce(
    `comment:${owner}/${repo}#${issue_number}:${marker}`,
    context.log,
    async () => {
      const comments = await context.octokit.paginate(issues.listComments, {
        ...target,
        per_page: 100,
      });

      if (comments.some((comment) => comment.body?.includes(markerText))) {
        return;
      }

      await issues.createComment({
        ...target,
        body: `${body}\n\n${markerText}`,
      });
    },
  );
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
