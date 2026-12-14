import type { Context } from "probot";

import { forEachInOrder, logOrThrow, waitForAll } from "../errors.ts";
import { addReactionsToRelease, welcomeRepository } from "../github.ts";
import { quip } from "../quips.ts";
import {
  accountLink,
  escapeMrkdwn,
  link,
  repositoryLink,
  sendSlackNotification,
} from "../slack.ts";
import { joinLines, summarize } from "../summaries.ts";

export const starred = async (context: Context<"star.created">) => {
  const { repository, sender } = context.payload;

  await sendSlackNotification(
    context,
    [
      `:star: *New star* on ${repositoryLink(repository.full_name)} from ${accountLink(sender)}`,
      quip("star", context.id),
    ].join("\n"),
    { avatarOf: sender },
  );
};

export const unstarred = async (context: Context<"star.deleted">) => {
  const { repository, sender } = context.payload;

  await sendSlackNotification(
    context,
    [
      `:heavy_minus_sign: *Star removed* from ${repositoryLink(repository.full_name)} by ${accountLink(sender)}`,
      quip("unstar", context.id),
    ].join("\n"),
    { avatarOf: sender },
  );
};

export const forked = async (context: Context<"fork">) => {
  const { repository, forkee, sender } = context.payload;

  await sendSlackNotification(
    context,
    [
      `:fork_and_knife: *New fork* of ${repositoryLink(repository.full_name)}: ${repositoryLink(forkee.full_name)}`,
      quip("fork", context.id),
    ].join("\n"),
    { avatarOf: sender },
  );
};

const announceRelease = async (context: Context<"release.published">) => {
  const { release, repository, sender } = context.payload;
  const { summary, lastLine } = await summarize(
    context,
    repository,
    "release",
    { title: release.name || release.tag_name, body: release.body },
  );

  await sendSlackNotification(
    context,
    joinLines(
      `:rocket: *New ${release.prerelease ? "pre-release" : "release"}* of ${repositoryLink(repository.full_name)}`,
      link(release.html_url, release.name || release.tag_name),
      summary,
      lastLine,
    ),
    { avatarOf: sender },
  );
};

export const releasePublished = async (
  context: Context<"release.published">,
) => {
  const { release, repository } = context.payload;

  // SODA beta releases are frequent, so they are not announced
  if (
    repository.name === "SODA-for-SPARC" &&
    release.name?.toLowerCase().includes("beta")
  ) {
    return;
  }

  await waitForAll([
    addReactionsToRelease(context, {
      ...context.repo(),
      releaseId: release.id,
    }),
    announceRelease(context),
  ]);
};

export const created = async (context: Context<"repository.created">) => {
  const { repository, sender } = context.payload;

  if (repository.fork) {
    return;
  }

  await waitForAll([
    welcomeRepository(context, context.repo()),
    sendSlackNotification(
      context,
      [
        `:sparkles: *New repository* ${repositoryLink(repository.full_name)} created by ${accountLink(sender)}`,
        quip("newRepository", context.id),
      ].join("\n"),
      { avatarOf: sender },
    ),
  ]);
};

export const publicized = async (context: Context<"repository.publicized">) => {
  const { repository, sender } = context.payload;

  await sendSlackNotification(
    context,
    `:unlock: *Repository made public* ${repositoryLink(repository.full_name)} by ${accountLink(sender)}`,
    { avatarOf: sender },
  );
};

export const archived = async (context: Context<"repository.archived">) => {
  const { repository, sender } = context.payload;

  await sendSlackNotification(
    context,
    [
      `:file_cabinet: *Repository archived* ${repositoryLink(repository.full_name)} by ${accountLink(sender)}`,
      quip("archived", context.id),
    ].join("\n"),
    { avatarOf: sender },
  );
};

export const transferred = async (
  context: Context<"repository.transferred">,
) => {
  const { changes, repository, sender } = context.payload;
  const { organization, user } = changes.owner.from;
  const previousOwner = organization?.login ?? user?.login ?? "unknown";

  await sendSlackNotification(
    context,
    `:truck: *Repository transferred* from ${escapeMrkdwn(previousOwner)} to ${repositoryLink(repository.full_name)} by ${accountLink(sender)}`,
    { avatarOf: sender },
  );
};

export const deleted = async (context: Context<"repository.deleted">) => {
  const { repository, sender } = context.payload;

  await sendSlackNotification(
    context,
    `:wastebasket: *Repository deleted* ${escapeMrkdwn(repository.full_name)} by ${accountLink(sender)}`,
    { avatarOf: sender },
  );
};

const welcomeInstalledRepositories = async (
  context: Context<"installation.created" | "installation_repositories.added">,
  { title, repositories }: { title: string; repositories: { name: string }[] },
) => {
  const { account } = context.payload.installation;

  // Enterprise accounts have no login and no repositories
  if (!account || !("login" in account)) {
    return;
  }

  const owner = account.login;

  await forEachInOrder(repositories, async ({ name: repo }) => {
    try {
      // Installation payloads do not say whether a repository is a fork
      const { data: repository } = await context.octokit.rest.repos.get({
        owner,
        repo,
      });

      if (repository.fork) {
        return;
      }

      await waitForAll([
        welcomeRepository(context, { owner, repo }),
        sendSlackNotification(
          context,
          [
            `${title} ${repositoryLink(`${owner}/${repo}`)}`,
            quip("bot", `${context.id}${repo}`),
          ].join("\n"),
          { name: repo },
        ),
      ]);
    } catch (error) {
      logOrThrow(
        error,
        context.log,
        { owner, repo },
        "Failed to process installed repository",
      );
    }
  });
};

export const appInstalled = (context: Context<"installation.created">) =>
  welcomeInstalledRepositories(context, {
    title: ":robot_face: *Bot installed* on",
    repositories: context.payload.repositories ?? [],
  });

export const addedToInstallation = (
  context: Context<"installation_repositories.added">,
) =>
  welcomeInstalledRepositories(context, {
    title: ":heavy_plus_sign: *Bot added* to",
    repositories: context.payload.repositories_added,
  });
