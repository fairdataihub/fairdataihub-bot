import { Octokit } from "@octokit/rest";
import type { Context, Logger } from "probot";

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

  const comments = await context.octokit.paginate(issues.listComments, {
    ...target,
    per_page: 100,
  });

  if (comments.some((comment) => comment.body?.includes(markerText))) {
    return;
  }

  await issues.createComment({ ...target, body: `${body}\n\n${markerText}` });
};

/** Star a repository. Only user accounts can star, so this needs GITHUB_PAT. Never throws. */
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
    log.error({ err: error, owner, repo }, "Failed to star repository");
  }
};

/** React to a release, retrying failures with GITHUB_PAT. Never throws. */
export const addReactionsToRelease = async (
  context: Context,
  { owner, repo, releaseId }: Repo & { releaseId: number },
) => {
  const patOctokit = createPatOctokit();

  await Promise.all(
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
        context.log.error(
          { err: error, owner, repo, releaseId, reaction: content },
          "Failed to add release reaction",
        );
      }
    }),
  );
};

/** Star a repository and react to its published releases */
export const welcomeRepository = async (
  context: Context,
  { owner, repo }: Repo,
) => {
  await starRepository(context.log, { owner, repo });

  const { data: releases } = await context.octokit.rest.repos.listReleases({
    owner,
    repo,
  });

  for (const release of releases) {
    if (!release.draft) {
      await addReactionsToRelease(context, {
        owner,
        repo,
        releaseId: release.id,
      });
    }
  }
};
