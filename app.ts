import type { Context, Probot } from "probot";

import { claimDelivery, releaseDelivery } from "./src/dedupe.ts";
import { isAllowedOwner } from "./src/filters.ts";
import * as issues from "./src/handlers/issues.ts";
import * as pullRequests from "./src/handlers/pull-requests.ts";
import * as repositories from "./src/handlers/repositories.ts";

type EventName = Context["name"];

/** The parts of a payload that say where an event comes from, if it has them */
interface EventSource {
  repository?: { name: string; owner: { login: string } };
  installation?: { account?: { login?: string } };
}

/** Register a handler that runs once per delivery, for allowed organizations only */
const handle = <E extends EventName>(
  app: Probot,
  event: E,
  handler: (context: Context<E>) => Promise<void>,
) => {
  app.on(event, async (context) => {
    const { repository, installation } = context.payload as EventSource;
    const owner = repository?.owner.login ?? installation?.account?.login;

    if (!isAllowedOwner(owner)) {
      return;
    }

    if (!(await claimDelivery(context.id, context.log))) {
      return;
    }

    context.log.info(
      { event, owner, repo: repository?.name },
      "Handling webhook",
    );

    try {
      await handler(context);
    } catch (error) {
      // Let a manual redelivery from GitHub (which reuses the delivery ID) try again
      await releaseDelivery(context.id, context.log);
      throw error;
    }
  });
};

/** This is the main entrypoint to your Probot app */
export default (app: Probot) => {
  if (process.env.NODE_ENV === "production" && !process.env.WEBHOOK_SECRET) {
    // Probot would fall back to a publicly known secret, so anyone could forge webhooks
    throw new Error("WEBHOOK_SECRET is required in production");
  }

  handle(app, "issues.opened", issues.opened);
  handle(app, "issues.closed", issues.closed);
  handle(app, "issues.labeled", issues.labeled);
  handle(app, "pull_request.opened", pullRequests.opened);
  handle(app, "pull_request.closed", pullRequests.closed);
  handle(app, "pull_request.edited", pullRequests.edited);
  handle(app, "pull_request.ready_for_review", pullRequests.readyForReview);
  handle(app, "star.created", repositories.starred);
  handle(app, "star.deleted", repositories.unstarred);
  handle(app, "fork", repositories.forked);
  handle(app, "release.published", repositories.releasePublished);
  handle(app, "repository.created", repositories.created);
  handle(app, "installation.created", repositories.appInstalled);
  handle(
    app,
    "installation_repositories.added",
    repositories.addedToInstallation,
  );

  app.log.info("Yay, the app was loaded!");
};
