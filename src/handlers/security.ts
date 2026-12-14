import type { Context } from "probot";

import {
  escapeMrkdwn,
  link,
  repositoryLink,
  sendSlackNotification,
} from "../slack.ts";
import { joinLines } from "../summaries.ts";

/** Severity of the alerts to announce -> how to name it */
const ANNOUNCED_SEVERITIES = new Map([
  ["critical", "Critical"],
  ["high", "High"],
]);

export const dependabotAlert = async (
  context: Context<
    "dependabot_alert.created" | "dependabot_alert.reintroduced"
  >,
) => {
  const { alert, repository } = context.payload;
  const { dependency, security_advisory: advisory } = alert;
  const severity = ANNOUNCED_SEVERITIES.get(advisory.severity);

  if (!severity) {
    return;
  }

  const location = [dependency.package?.name, dependency.manifest_path]
    .filter((part) => part !== undefined)
    .join(" in ");

  await sendSlackNotification(
    context,
    [
      `:rotating_light: *${severity} severity Dependabot alert* in ${repositoryLink(repository.full_name)}`,
      link(alert.html_url, advisory.summary),
      escapeMrkdwn(location),
    ].join("\n"),
  );
};

/** Announce a leaked secret. The message must never include the secret itself. */
export const secretScanningAlert = async (
  context: Context<
    | "secret_scanning_alert.created"
    | "secret_scanning_alert.reopened"
    | "secret_scanning_alert.publicly_leaked"
  >,
) => {
  const { action, alert, repository } = context.payload;
  const title =
    action === "publicly_leaked" ? "Secret leaked publicly" : "Secret detected";

  await sendSlackNotification(
    context,
    joinLines(
      `:rotating_light: *${title}* in ${repositoryLink(repository.full_name)}`,
      link(
        alert.html_url ?? `${repository.html_url}/security/secret-scanning`,
        alert.secret_type_display_name ?? alert.secret_type ?? "Unknown type",
      ),
      alert.validity === "active" ? "It still works, so revoke it first." : "",
    ),
  );
};
