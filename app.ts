import type { Context, Probot } from "probot";

import { runOnce } from "./src/dedupe.ts";
import { isAllowedOwner } from "./src/filters.ts";
import * as comments from "./src/handlers/comments.ts";
import * as issues from "./src/handlers/issues.ts";
import * as pullRequests from "./src/handlers/pull-requests.ts";
import * as repositories from "./src/handlers/repositories.ts";
import * as security from "./src/handlers/security.ts";

type EventName = Context["name"];

/** The parts of a payload that say where an event comes from, if it has them */
interface EventSource {
  repository?: { name: string; owner: { login: string } };
  installation?: { account?: { login?: string } };
  /** Previous owner of a transferred repository */
  changes?: {
    owner?: {
      from: { organization?: { login: string }; user?: { login: string } };
    };
  };
}

/** Register a handler that runs once per delivery, for allowed organizations only */
const handle = <E extends EventName>(
  app: Probot,
  event: E,
  handler: (context: Context<E>) => Promise<void>,
) => {
  app.on(event, async (context) => {
    const { repository, installation, changes } =
      context.payload as EventSource;
    const owner = repository?.owner.login ?? installation?.account?.login;

    const previous = changes?.owner?.from;
    const previousOwner =
      previous?.organization?.login ?? previous?.user?.login;

    // Repositories that leave an allowed organization matter too
    if (!isAllowedOwner(owner) && !isAllowedOwner(previousOwner)) {
      return;
    }

    // If the handler fails, the delivery can be redelivered from the GitHub App settings
    await runOnce(`delivery:${context.id}`, context.log, async () => {
      context.log.info(
        { event, owner, repo: repository?.name },
        "Handling webhook",
      );
      await handler(context);
    });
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
  handle(app, "issues.edited", issues.edited);
  handle(app, "issue_comment.created", comments.created);
  handle(app, "pull_request.opened", pullRequests.opened);
  handle(app, "pull_request.closed", pullRequests.closed);
  handle(app, "pull_request.ready_for_review", pullRequests.readyForReview);
  handle(app, "star.created", repositories.starred);
  handle(app, "star.deleted", repositories.unstarred);
  handle(app, "fork", repositories.forked);
  handle(app, "release.published", repositories.releasePublished);
  handle(app, "repository.created", repositories.created);
  handle(app, "repository.publicized", repositories.publicized);
  handle(app, "repository.archived", repositories.archived);
  handle(app, "repository.transferred", repositories.transferred);
  handle(app, "repository.deleted", repositories.deleted);
  handle(app, "dependabot_alert.created", security.dependabotAlert);
  handle(app, "dependabot_alert.reintroduced", security.dependabotAlert);
  handle(app, "secret_scanning_alert.created", security.secretScanningAlert);
  handle(app, "secret_scanning_alert.reopened", security.secretScanningAlert);
  handle(
    app,
    "secret_scanning_alert.publicly_leaked",
    security.secretScanningAlert,
  );
  handle(app, "installation.created", repositories.appInstalled);
  handle(
    app,
    "installation_repositories.added",
    repositories.addedToInstallation,
  );

  app.log.info("Yay, the app was loaded!");
};
