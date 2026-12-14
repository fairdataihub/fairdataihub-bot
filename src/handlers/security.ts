import type { Context } from "probot";

import {
  escapeMrkdwn,
  link,
  repositoryLink,
  sendSlackNotification,
} from "../slack.ts";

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
