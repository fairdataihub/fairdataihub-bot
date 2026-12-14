import type { Context } from "probot";

import { forEachInOrder, logOrThrow, waitForAll } from "../errors.ts";
import { addReactionsToRelease, welcomeRepository } from "../github.ts";
import { avatarMessage, sendSlackNotification } from "../slack.ts";

interface Account {
  login: string;
  html_url?: string;
}

interface Repository {
  name: string;
  html_url: string;
  owner: Account;
}

const accountLink = (account: Account) =>
  `<${account.html_url ?? `https://github.com/${account.login}`}|${account.login}>`;

const repositoryLink = (repository: Repository) =>
  `The <${repository.html_url}|${repository.name}> repository in the ${accountLink(repository.owner)} organization`;

export const starred = async (context: Context<"star.created">) => {
  const { id, payload } = context;

  await sendSlackNotification(
    context,
    avatarMessage(
      `New star created! :star: \n ${repositoryLink(payload.repository)} was just starred by ${accountLink(payload.sender)}! :tada: `,
      `thumbs/png?seed=${id}`,
    ),
  );
};

export const unstarred = async (context: Context<"star.deleted">) => {
  const { id, payload } = context;

  await sendSlackNotification(
    context,
    avatarMessage(
      `Star removed! :star: \n ${repositoryLink(payload.repository)} lost a star from ${accountLink(payload.sender)}! :cry: `,
      `micah/png?seed=${id}&mouth=frown,nervous,sad,surprised`,
    ),
  );
};

export const forked = async (context: Context<"fork">) => {
  const { id, payload } = context;

  await sendSlackNotification(
    context,
    avatarMessage(
      `New fork created! :fork_and_knife: \n ${repositoryLink(payload.repository)} was just forked by ${accountLink(payload.forkee.owner)}! :monocle_face: `,
      `shapes/png?seed=${id}`,
    ),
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
    sendSlackNotification(
      context,
      avatarMessage(
        `New release published! :rocket: \n ${repositoryLink(repository)} just published a new release! :tada: `,
        `big-smile/png?seed=${context.id}`,
      ),
    ),
  ]);
};

const announceInstallation = (
  context: Context,
  { title, repo, account }: { title: string; repo: string; account: Account },
) =>
  sendSlackNotification(
    context,
    avatarMessage(
      `${title} \n The app was installed to the ${repo} repository in the ${accountLink(account)} organization! :tada:`,
      `fun-emoji/png?seed=${context.id}`,
    ),
    repo,
  );

export const created = async (context: Context<"repository.created">) => {
  const { repository } = context.payload;

  if (repository.fork) {
    return;
  }

  await waitForAll([
    welcomeRepository(context, context.repo()),
    announceInstallation(context, {
      title: "New repository created! ✨",
      repo: repository.name,
      account: repository.owner,
    }),
  ]);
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
        announceInstallation(context, { title, repo, account }),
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
    title: "New installation created! :rocket:",
    repositories: context.payload.repositories ?? [],
  });

export const addedToInstallation = (
  context: Context<"installation_repositories.added">,
) =>
  welcomeInstalledRepositories(context, {
    title: "New repository added! ➕",
    repositories: context.payload.repositories_added,
  });
