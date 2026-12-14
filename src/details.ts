/** A detail that an issue should have */
export interface Detail {
  /** Names the detail in the model's answer */
  key: keyof typeof DETAIL_FIELDS;
  /** Shows that the detail is there, when no model is available to judge it */
  pattern: RegExp;
  /** How to ask for the detail */
  description: string;
}

/** What to ask the model about every detail */
export const DETAIL_FIELDS = {
  steps: {
    type: "boolean",
    description: "Says what to do to make the bug happen",
  },
  expected: {
    type: "boolean",
    description:
      "Says what should have happened, or makes it obvious, as with a crash",
  },
  actual: {
    type: "boolean",
    description: "Says what happened instead, such as an error or a symptom",
  },
  environment: {
    type: "boolean",
    description:
      "Names at least one relevant version, operating system, browser or tool",
  },
  problem: {
    type: "boolean",
    description: "Says which problem or use case a requested change is for",
  },
  solution: {
    type: "boolean",
    description: "Says how a requested change could work",
  },
  impact: {
    type: "boolean",
    description:
      "Says what a requested change would improve, who benefits, or its trade-offs",
  },
} as const;

export const DETAIL_INSTRUCTIONS =
  "For each detail, answer whether the issue really gives it, in any wording or language. Headings without content, unfilled template text and placeholders like 'n/a' or '?' do not count. If there are \"replies\", they are later comments by the author of the issue, and details in them count too.";

export const BUG_DETAILS: Detail[] = [
  {
    key: "steps",
    pattern: /\bsteps? to reproduce\b/i,
    description: "steps to reproduce",
  },
  {
    key: "expected",
    pattern: /\bexpected\b/i,
    description: "expected behavior",
  },
  {
    key: "actual",
    pattern: /\b(actual|happened)\b/i,
    description: "actual behavior",
  },
  {
    key: "environment",
    pattern: /\b(versions?|environment|os|macos|windows|linux)\b/i,
    description: "environment details (versions, OS, tooling)",
  },
];

export const ENHANCEMENT_DETAILS: Detail[] = [
  {
    key: "problem",
    pattern: /\b(use cases?|problems?)\b/i,
    description: "the problem or use case this enhancement solves",
  },
  {
    key: "solution",
    pattern: /\b(proposed|solutions?|approach(es)?)\b/i,
    description: "a proposed solution or approach",
  },
  {
    key: "impact",
    pattern: /\b(impacts?|benefits?|trade-?offs?)\b/i,
    description: "expected impact and trade-offs",
  },
];
