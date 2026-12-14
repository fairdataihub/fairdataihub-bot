import type { Context } from "probot";

import {
  BUG_DETAILS,
  type Detail,
  DETAIL_FIELDS,
  DETAIL_INSTRUCTIONS,
  ENHANCEMENT_DETAILS,
} from "../details.ts";
import { forEachInOrder, waitForAll } from "../errors.ts";
import {
  isBot,
  isByTeam,
  isIgnoredIssueBot,
  isStatusRepo,
} from "../filters.ts";
import {
  addExistingLabel,
  type Comment,
  createCommentIfMissing,
  listComments,
  removeLabel,
  updateCommentIfChanged,
} from "../github.ts";
import { ask } from "../openrouter.ts";
import { link, sendSlackNotification } from "../slack.ts";
import {
  joinLines,
  SUMMARY_FIELDS,
  SUMMARY_INSTRUCTIONS,
  toSlackLines,
  withoutQuotes,
} from "../summaries.ts";

const NEEDS_MORE_INFO = "needs-more-info";

/** Label name -> details that an issue with the label should mention */
const DETAILS_BY_LABEL = new Map<string, Detail[]>([
  ["bug", BUG_DETAILS],
  [NEEDS_MORE_INFO, BUG_DETAILS],
  ["enhancement", ENHANCEMENT_DETAILS],
]);

const isIgnored = ({
  repository,
  issue,
}: Context<
  | "issues.opened"
  | "issues.closed"
  | "issues.labeled"
  | "issues.edited"
  | "issue_comment.created"
>["payload"]) => isStatusRepo(repository.name) || isIgnoredIssueBot(issue.user);

/** Comment on an issue, unless its author is on the team and knows how this works */
const commentForOutsiders = async (
  context: Context<"issues.opened" | "issues.closed">,
  comment: Comment,
) => {
  if (!isByTeam(context.payload.issue)) {
    await createCommentIfMissing(context, comment);
  }
};

const GENERIC_REQUEST = [
  "If you haven't included them already, these details will help us:",
  "",
  "- **For a bug:** steps to reproduce it, what you expected, what happened instead, and your environment (versions, OS, tooling)",
  "- **For a feature request:** the problem it would solve and how you'd like it to work",
];

/** Ask the model everything about a new issue at once */
const assess = ({ log, payload }: Context<"issues.opened">) =>
  ask({ log }, payload.repository, {
    instructions: `${SUMMARY_INSTRUCTIONS}\n\n${DETAIL_INSTRUCTIONS}`,
    input: { title: payload.issue.title, body: payload.issue.body },
    fields: {
      ...SUMMARY_FIELDS,
      kind: {
        type: "string",
        enum: ["bug", "enhancement", "other"],
        description:
          "bug if something does not work as it should, enhancement if a change or new feature is requested, other for questions and anything unclear",
      },
      ...DETAIL_FIELDS,
    },
  });

/** Ask the author of a new issue for the details that are missing */
const requestDetails = (assessment: Awaited<ReturnType<typeof assess>>) => {
  if (!assessment) {
    return GENERIC_REQUEST;
  }

  const missing = (DETAILS_BY_LABEL.get(assessment.kind) ?? []).filter(
    ({ key }) => !assessment[key],
  );

  return missing.length === 0
    ? []
    : [
        "If you can, please add these details to the issue description or a reply:",
        "",
        ...missing.map(({ description }) => `- ${description}`),
      ];
};

const detailsMarker = (label: string) => `fdih-bot:issues-labeled:${label}`;

/** Add the label that fits a new issue, and describe that for Slack */
const labelIssue = async (
  context: Context<"issues.opened">,
  assessment: Awaited<ReturnType<typeof assess>>,
) => {
  const isLabeled = context.payload.issue.labels?.some(({ name }) =>
    DETAILS_BY_LABEL.has(name),
  );

  if (!assessment || assessment.kind === "other" || isLabeled) {
    return "";
  }

  return (await addExistingLabel(context, assessment.kind))
    ? `Labeled as \`${assessment.kind}\``
    : `Suggested label: \`${assessment.kind}\``;
};

export const opened = async (context: Context<"issues.opened">) => {
  const { repository, issue, sender } = context.payload;

  if (isIgnored(context.payload)) {
    return;
  }

  const assessment = await assess(context);
  const { summary, lastLine } = toSlackLines(assessment, "issue", context.id);
  const request = requestDetails(assessment);

  const announce = async () => {
    const labeling = await labelIssue(context, assessment);

    await sendSlackNotification(
      context,
      joinLines(
        `:memo: *New issue* in ${link(repository.html_url, repository.full_name)}`,
        link(issue.html_url, `#${issue.number}: ${issue.title}`),
        summary,
        `Opened by ${link(sender.html_url, sender.login)}`,
        labeling,
        lastLine,
      ),
      { avatarOf: sender },
    );
  };

  await waitForAll([
    announce(),
    commentForOutsiders(context, {
      body: [
        "Thanks for opening this issue! A maintainer will take a look.",
        ...(request.length > 0 ? ["", ...request] : []),
      ].join("\n"),
      marker: "fdih-bot:issues-opened",
      // Keeps the request up to date, and stops another one when the label is added
      ...(assessment && request.length > 0
        ? { alsoMarker: detailsMarker(assessment.kind) }
        : {}),
    }),
  ]);
};

export const closed = async (context: Context<"issues.closed">) => {
  if (isIgnored(context.payload)) {
    return;
  }

  await commentForOutsiders(context, {
    body: "This issue is now closed. If you're still running into the problem, please open a new issue and link back to this one.",
    marker: "fdih-bot:issues-closed",
  });
};

type IssueComments = Awaited<ReturnType<typeof listComments>>;

/** Join what the author of the issue wrote in comments */
const getReplies = (
  { user }: { user: { login: string } | null },
  comments: IssueComments,
) =>
  comments
    .filter((comment) => user && comment.user?.login === user.login)
    .map(({ body }) => withoutQuotes(body ?? ""))
    .filter((body) => body !== "")
    .join("\n\n");

/** Build the comment about the details that an issue with the label is missing */
const checkDetails = async (
  context: Context<
    "issues.labeled" | "issues.edited" | "issue_comment.created"
  >,
  label: string,
  details: Detail[],
  comments: IssueComments,
) => {
  const { issue, repository } = context.payload;
  const replies = getReplies(issue, comments);
  const text = `${issue.body ?? ""}\n\n${replies}`;
  const answer = text.trim()
    ? await ask(context, repository, {
        instructions: DETAIL_INSTRUCTIONS,
        input: {
          title: issue.title,
          body: issue.body,
          replies: replies || undefined,
        },
        fields: DETAIL_FIELDS,
      })
    : null;

  const missing = details
    .filter(({ key, pattern }) => (answer ? !answer[key] : !pattern.test(text)))
    .map(({ description }) => `- ${description}`);
  const complete = missing.length === 0;

  return {
    complete,
    body: complete
      ? "Thanks for adding the missing details! A maintainer will take a look."
      : [
          `This issue was labeled \`${label}\`, but it looks like some details are missing. To help us move it forward, please add these to the issue description or a reply:`,
          "",
          ...missing,
        ].join("\n"),
  };
};

export const labeled = async (context: Context<"issues.labeled">) => {
  const { issue, label, sender } = context.payload;
  const details = label && DETAILS_BY_LABEL.get(label.name);

  // This bot labels new issues itself, and has already asked for what they are missing
  if (!details || isIgnored(context.payload) || isBot(sender)) {
    return;
  }

  const { complete, body } = await checkDetails(
    context,
    label.name,
    details,
    issue.comments > 0 ? await listComments(context) : [],
  );

  if (!complete) {
    await createCommentIfMissing(context, {
      body,
      marker: detailsMarker(label.name),
    });
  }
};

/** Check again for the details that the bot asked for */
export const recheckDetails = async (
  context: Context<"issues.edited" | "issue_comment.created">,
) => {
  const { issue } = context.payload;

  if (isIgnored(context.payload)) {
    return;
  }

  await forEachInOrder(issue.labels ?? [], async ({ name }) => {
    const details = DETAILS_BY_LABEL.get(name);

    if (!details) {
      return;
    }

    // The label stays if the bot did not ask for anything: a maintainer wants something else
    await updateCommentIfChanged(
      context,
      detailsMarker(name),
      async (comments) => {
        const { complete, body } = await checkDetails(
          context,
          name,
          details,
          comments,
        );

        return {
          body,
          beforeUpdate: async () => {
            if (complete && name === NEEDS_MORE_INFO) {
              await removeLabel(context, name);
            }
          },
        };
      },
    );
  });
};

export const edited = async (context: Context<"issues.edited">) => {
  if (context.payload.changes.body) {
    await recheckDetails(context);
  }
};
