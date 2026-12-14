import type { Context } from "probot";

import { ask } from "./openrouter.ts";
import { quip } from "./quips.ts";
import { escapeMrkdwn } from "./slack.ts";

const MAX_LINE_LENGTH = 250;

/** What to ask the model for a Slack message */
export const SUMMARY_FIELDS = {
  summary: {
    type: "string",
    description:
      "One plain sentence of at most 25 words with what the input says beyond its title. Empty if it adds nothing. No links or formatting.",
  },
  quip: {
    type: "string",
    description:
      "A playful, friendly one-liner of at most 12 words for the team about this topic, ending with one Unicode emoji. Never joke about the author or the quality of their work. Empty if the topic is serious, such as security, data loss, a conflict or harm to people.",
  },
} as const;

export const SUMMARY_INSTRUCTIONS =
  "You help a software team to decide in their Slack channel whether something on GitHub needs their attention. Only state what the input says.";

/** Make an answer safe to show as one line, as it can repeat untrusted text */
export const toLine = (text: string) =>
  escapeMrkdwn(text.replace(/\s+/g, " ").trim().slice(0, MAX_LINE_LENGTH));

/**
 * The summary and last line of a Slack message. Either can be empty.
 * Without an answer, there is no summary and the last line is a canned one.
 */
export const toSlackLines = (
  answer: { summary: string; quip: string } | null,
  ...fallback: Parameters<typeof quip>
) =>
  answer
    ? { summary: toLine(answer.summary), lastLine: toLine(answer.quip) }
    : { summary: "", lastLine: quip(...fallback) };

/**
 * Summarize a pull request or release for Slack.
 * @param input what to summarize, or null to do without the model
 */
export const summarize = async (
  context: Pick<Context, "id" | "log">,
  repository: { private?: boolean },
  event: Parameters<typeof quip>[0],
  input: { title: string; body?: string | null; files?: string } | null,
) => {
  const answer =
    input?.body?.trim() || input?.files
      ? await ask(context, repository, {
          instructions: input.files
            ? `${SUMMARY_INSTRUCTIONS} "files" lists the names of changed files. Use them to say which parts are affected, but do not guess what changed in them.`
            : SUMMARY_INSTRUCTIONS,
          input,
          fields: SUMMARY_FIELDS,
        })
      : null;

  return toSlackLines(answer, event, context.id);
};

/** Leave out quoted lines of a comment, which someone else wrote */
export const withoutQuotes = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .trim();

/** Join the lines of a message, leaving out empty ones */
export const joinLines = (...lines: string[]) =>
  lines.filter((line) => line !== "").join("\n");
