import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";

import nock from "nock";
import { Probot, ProbotOctokit } from "probot";

import app from "../app.ts";
import { closeDedupe } from "../src/dedupe.ts";
import { quip } from "../src/quips.ts";

const issueOpened = JSON.parse(
  readFileSync(
    new URL("fixtures/issues.opened.json", import.meta.url),
    "utf-8",
  ),
);

const REPO = "/repos/fairdataihub/testing-things";
const ENV_KEYS = [
  "SLACK_WEBHOOK_URL",
  "OPENROUTER_API_KEY",
  "OPENROUTER_MODEL",
  "OPENROUTER_PRIVATE_REPOS",
  "GITHUB_PAT",
  "WEBHOOK_DEDUP_REDIS_URL",
  "REDIS_URL",
];

const account = {
  login: "fairdataihub",
  html_url: "https://github.com/fairdataihub",
  avatar_url: "https://avatars.githubusercontent.com/u/1?v=4",
};
const repository = {
  name: "testing-things",
  full_name: "fairdataihub/testing-things",
  html_url: "https://github.com/fairdataihub/testing-things",
  fork: false,
  owner: account,
};
const installation = { id: 2 };
const user = { login: "contributor", type: "User" };
const renovate = { login: "renovate[bot]", type: "Bot" };

interface SlackMessage {
  text: string;
  blocks?: {
    text: { text: string };
    accessory: { image_url: string; alt_text: string };
  }[];
}

describe("fairdataihub-bot", () => {
  let probot: Probot;
  let github: nock.Scope;

  beforeEach(() => {
    ENV_KEYS.forEach((key) => delete process.env[key]);
    nock.disableNetConnect();

    github = nock("https://api.github.com");

    probot = new Probot({
      githubToken: "test",
      logLevel: "fatal",
      // disable request throttling and retries for testing
      Octokit: ProbotOctokit.defaults({
        retry: { enabled: false },
        throttle: { enabled: false },
      }),
    });
    probot.load(app);
  });

  afterEach(() => {
    closeDedupe();
    nock.cleanAll();
    nock.enableNetConnect();
  });

  /** Deliver an event whose payload only has the parts that the bot uses */
  const deliver = (event: { id: string; name: string; payload: object }) =>
    probot.receive(event as Parameters<Probot["receive"]>[0]);

  /** Expect one comment; returns the array that its body is added to */
  const expectComment = (number: number, existing: { body: string }[] = []) => {
    const bodies: string[] = [];
    github
      .get(`${REPO}/issues/${number}/comments`)
      .query(true)
      .reply(200, existing);
    github
      .post(`${REPO}/issues/${number}/comments`)
      // Not in a body filter, as nock also runs those for other requests
      .reply(201, async (request: Request) => {
        const { body } = (await request.json()) as { body: string };
        bodies.push(body);
        return {};
      });
    return bodies;
  };

  /** Expect `times` Slack messages; returns the array that they are added to */
  const expectSlack = (times = 1) => {
    const messages: SlackMessage[] = [];
    process.env.SLACK_WEBHOOK_URL = "https://hooks.slack.com/services/test";
    nock("https://hooks.slack.com")
      .post("/services/test", (body) => Boolean(messages.push(body)))
      .times(times)
      .reply(200, "ok");
    return messages;
  };

  const expectReactions = (releaseId: number) =>
    github
      .post(`${REPO}/releases/${releaseId}/reactions`)
      .times(4)
      .reply(201, {});

  const expectStar = () => {
    process.env.GITHUB_PAT = "pat";
    github.put("/user/starred/fairdataihub/testing-things").reply(204);
  };

  /** Expect a new issue to be labeled, unless the repository does not have the label */
  const expectLabel = (name: string, status = 200) => {
    github.get(`${REPO}/labels/${name}`).reply(status, { name });
    if (status === 200) {
      github
        .post(`${REPO}/issues/1/labels`, { labels: [name] })
        .reply(200, [{ name }]);
    }
  };

  const assertAllRequested = () => assert.deepEqual(nock.pendingMocks(), []);

  test("refuses to load in production without a webhook secret", async (t) => {
    const { NODE_ENV, WEBHOOK_SECRET } = process.env;
    t.after(() => {
      for (const [key, value] of Object.entries({ NODE_ENV, WEBHOOK_SECRET })) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    });

    process.env.NODE_ENV = "production";
    delete process.env.WEBHOOK_SECRET;
    await assert.rejects(
      async () => probot.load(app),
      /WEBHOOK_SECRET is required/,
    );

    process.env.WEBHOOK_SECRET = "secret";
    await probot.load(app);
  });

  describe("issues", () => {
    test("comments when an issue is opened", async () => {
      const comments = expectComment(1);

      await deliver({ id: "1", name: "issues", payload: issueOpened });

      assertAllRequested();
      assert.match(comments[0]!, /Thanks for opening this issue!/);
      assert.match(comments[0]!, /<!-- fdih-bot:issues-opened -->/);
    });

    test("does not comment again when the marker already exists", async () => {
      const comments = expectComment(1, [
        { body: "existing\n\n<!-- fdih-bot:issues-opened -->" },
      ]);

      await deliver({ id: "1", name: "issues", payload: issueOpened });

      assert.equal(comments.length, 0);
    });

    test("escapes issue titles sent to Slack", async () => {
      const messages = expectSlack();
      expectComment(1);

      await deliver({
        id: "1",
        name: "issues",
        payload: {
          action: "opened",
          issue: {
            number: 1,
            user,
            title: "<!channel> a & b",
            html_url: "https://example.com",
          },
          repository,
          installation,
          sender: account,
        },
      });

      assertAllRequested();
      assert.equal(
        messages[0]!.text,
        [
          ":memo: *New issue* in <https://github.com/fairdataihub/testing-things|fairdataihub/testing-things>",
          "<https://example.com|#1: &lt;!channel&gt; a &amp; b>",
          "Opened by <https://github.com/fairdataihub|fairdataihub>",
          quip("issue", "1"),
        ].join("\n"),
      );

      const [block] = messages[0]!.blocks!;
      assert.equal(block!.text.text, messages[0]!.text);
      assert.equal(block!.accessory.alt_text, "Avatar of fairdataihub");
      assert.equal(block!.accessory.image_url, account.avatar_url);
    });

    for (const [reason, overrides] of [
      [
        "other organizations",
        { repository: { ...repository, owner: { login: "someone" } } },
      ],
      [
        "status repositories",
        { repository: { ...repository, name: "upptime" } },
      ],
      ["ignored bots", { issue: { number: 1, user: renovate, title: "t" } }],
    ] as const) {
      test(`ignores issues from ${reason}`, async () => {
        const comments = expectComment(1);
        const messages = expectSlack();

        await deliver({
          id: "1",
          name: "issues",
          payload: {
            action: "opened",
            issue: { number: 1, user, title: "t" },
            repository,
            installation,
            ...overrides,
          },
        });

        assert.equal(comments.length, 0);
        assert.equal(messages.length, 0);
      });
    }

    const label = (name: string, body: string) =>
      deliver({
        id: "1",
        name: "issues",
        payload: {
          action: "labeled",
          label: { name },
          issue: { number: 4, user, body },
          repository,
          installation,
        },
      });

    test("asks for missing details when an issue is labeled", async () => {
      const comments = expectComment(4);

      await label("bug", "App fails sometimes.");

      assertAllRequested();
      assert.match(comments[0]!, /please add/);
      assert.match(comments[0]!, /steps to reproduce/);
      assert.match(comments[0]!, /<!-- fdih-bot:issues-labeled:bug -->/);
    });

    test("only counts whole words as details", async () => {
      const comments = expectComment(4);

      await label("bug", "It actually closes unexpectedly, unlike most apps.");

      assert.match(comments[0]!, /expected behavior/);
      assert.match(comments[0]!, /actual behavior/);
      assert.match(comments[0]!, /environment details/);
    });

    test("does not ask for details that are there", async () => {
      const comments = expectComment(4);

      await label(
        "bug",
        "Steps to reproduce: X. Expected: Y. Actual: Z. Environment: macOS.",
      );

      assert.equal(comments.length, 0);
    });
  });

  describe("edited issues", () => {
    const COMPLETE =
      "Steps to reproduce: X. Expected: Y. Actual: Z. Environment: macOS.";

    const edit = (
      label: string,
      body: string,
      changes: object = { body: {} },
    ) =>
      deliver({
        id: "1",
        name: "issues",
        payload: {
          action: "edited",
          changes,
          issue: { number: 4, user, body, labels: [{ name: label }] },
          repository,
          installation,
        },
      });

    const expectComments = (label: string, body = "asking", type = "Bot") =>
      github
        .get(`${REPO}/issues/4/comments`)
        .query(true)
        .reply(200, [
          {
            id: 9,
            user: { type },
            body: `${body}\n\n<!-- fdih-bot:issues-labeled:${label} -->`,
          },
        ]);

    const expectUpdate = () => {
      const bodies: string[] = [];
      github
        .patch(`${REPO}/issues/comments/9`, ({ body }) =>
          Boolean(bodies.push(body)),
        )
        .reply(200, {});
      return bodies;
    };

    const expectLabelRemoval = (status = 200) =>
      github
        .delete(`${REPO}/issues/4/labels/needs-more-info`)
        .reply(status, []);

    test("updates the list of missing details", async () => {
      expectComments("bug");
      const updates = expectUpdate();

      await edit("bug", "Steps to reproduce: X. Expected: Y.");

      assertAllRequested();
      assert.doesNotMatch(updates[0]!, /steps to reproduce/);
      assert.match(updates[0]!, /- actual behavior/);
      assert.match(updates[0]!, /<!-- fdih-bot:issues-labeled:bug -->$/);
    });

    for (const status of [200, 404]) {
      test(`finishes when the details are complete and removing the label returns ${status}`, async () => {
        expectComments("needs-more-info");
        expectLabelRemoval(status);
        const updates = expectUpdate();

        await edit("needs-more-info", COMPLETE);

        assertAllRequested();
        assert.match(updates[0]!, /Thanks for adding the missing details/);
      });
    }

    test("removes the label on a retry", async () => {
      expectComments("needs-more-info");
      expectLabelRemoval(500);
      await assert.rejects(edit("needs-more-info", COMPLETE));

      expectComments("needs-more-info");
      expectLabelRemoval();
      expectUpdate();
      await edit("needs-more-info", COMPLETE);

      assertAllRequested();
    });

    test("keeps the label if the details were complete before", async () => {
      expectComments(
        "needs-more-info",
        "Thanks for adding the missing details! A maintainer will take a look.",
      );

      // Any other request would fail, as it is not mocked
      await edit("needs-more-info", COMPLETE);

      assertAllRequested();
    });

    test("does not touch comments of users", async () => {
      expectComments("needs-more-info", "quote", "User");

      await edit("needs-more-info", COMPLETE);

      assertAllRequested();
    });

    test("ignores edits of the title and issues with other labels", async () => {
      await edit("bug", COMPLETE, { title: {} });
      await edit("question", COMPLETE);
    });
  });

  describe("comments", () => {
    const COMPLETE =
      "Steps to reproduce: X. Expected: Y. Actual: Z. Environment: macOS.";

    const comment = (
      comment: object = {},
      issue: object = {},
      repo: object = {},
    ) =>
      deliver({
        id: "1",
        name: "issue_comment",
        payload: {
          action: "created",
          issue: { number: 4, user: account, title: "Fix <b>", ...issue },
          comment: {
            user,
            body: "> quoted\n\nAny <!channel>\nnews?",
            html_url: "https://example.com/comment",
            author_association: "NONE",
            ...comment,
          },
          repository: { ...repository, ...repo },
          installation,
          sender: user,
        },
      });

    for (const [kind, issue] of [
      ["an issue", {}],
      ["a pull request", { pull_request: {} }],
    ] as const) {
      test(`announces a comment on ${kind}`, async () => {
        const messages = expectSlack();

        await comment({}, issue);

        assertAllRequested();
        assert.equal(
          messages[0]!.text,
          [
            ":speech_balloon: *New comment* in <https://github.com/fairdataihub/testing-things|fairdataihub/testing-things>",
            "<https://example.com/comment|#4: Fix &lt;b&gt;>",
            "Any &lt;!channel&gt; news?",
            "Posted by <https://github.com/contributor|contributor>",
          ].join("\n"),
        );
      });
    }

    for (const [source, overrides, repo] of [
      ["the team", { author_association: "MEMBER" }, {}],
      ["bots", { user: renovate }, {}],
      ["status repositories", {}, { name: "upptime" }],
    ] as const) {
      test(`does not announce comments from ${source}`, async () => {
        const messages = expectSlack();

        await comment(overrides, {}, repo);

        assert.equal(messages.length, 0);
      });
    }

    const expectRequest = (reply: string) =>
      github
        .get(`${REPO}/issues/4/comments`)
        .query(true)
        .reply(200, [
          {
            id: 9,
            user: { type: "Bot" },
            body: "asking\n\n<!-- fdih-bot:issues-labeled:needs-more-info -->",
          },
          { id: 10, user, body: reply },
        ]);
    const waiting = { user, labels: [{ name: "needs-more-info" }] };

    test("removes the label when the author replies with the details", async () => {
      expectRequest(COMPLETE);
      github.delete(`${REPO}/issues/4/labels/needs-more-info`).reply(200, []);
      github
        .patch(`${REPO}/issues/comments/9`, ({ body }) =>
          /^Thanks for adding/.test(body),
        )
        .reply(200, {});

      await comment({ body: COMPLETE }, waiting);

      assertAllRequested();
    });

    test("does not count details that the author only quotes", async () => {
      expectRequest(`> ${COMPLETE}\n\nWhat do you mean?`);
      github
        .patch(`${REPO}/issues/comments/9`, ({ body }) =>
          /- steps to reproduce/.test(body),
        )
        .reply(200, {});

      await comment({}, waiting);

      assertAllRequested();
    });

    test("does not check for details when someone else replies", async () => {
      // Listing the comments would fail, as it is not mocked
      await comment({ user: { login: "other", type: "User" } }, waiting);
    });

    test("counts earlier replies when an issue is labeled", async () => {
      github
        .get(`${REPO}/issues/4/comments`)
        .query(true)
        .reply(200, [{ id: 10, user, body: COMPLETE }]);

      await deliver({
        id: "1",
        name: "issues",
        payload: {
          action: "labeled",
          label: { name: "bug" },
          issue: { number: 4, user, body: "It fails", comments: 1 },
          repository,
          installation,
          sender: account,
        },
      });

      assertAllRequested();
    });
  });

  describe("team members", () => {
    for (const association of ["OWNER", "MEMBER", "COLLABORATOR"]) {
      test(`announces items by ${association} without commenting`, async () => {
        const messages = expectSlack(2);
        const item = {
          number: 1,
          user,
          title: "t",
          html_url: "https://example.com",
          author_association: association,
        };

        for (const [name, key] of [
          ["issues", "issue"],
          ["pull_request", "pull_request"],
        ] as const) {
          for (const action of ["opened", "closed"]) {
            await deliver({
              id: `${name}-${action}`,
              name,
              payload: {
                action,
                [key]: item,
                repository,
                installation,
                sender: account,
              },
            });
          }
        }

        assertAllRequested();
        assert.equal(messages.length, 2);
      });
    }
  });

  describe("pull requests", () => {
    const send = (action: string, pullRequest: object) =>
      deliver({
        id: "1",
        name: "pull_request",
        payload: {
          action,
          pull_request: { number: 2, user, ...pullRequest },
          repository,
          installation,
        },
      });

    for (const [action, pullRequest, marker] of [
      ["opened", {}, "pull-request-opened"],
      ["ready_for_review", {}, "pull-request-ready-for-review"],
      ["closed", { merged: true }, "pull-request-merged"],
      ["closed", { merged: false }, "pull-request-closed"],
    ] as const) {
      test(`comments with the ${marker} marker`, async () => {
        const comments = expectComment(2);

        await send(action, pullRequest);

        assertAllRequested();
        assert.ok(comments[0]!.endsWith(`<!-- fdih-bot:${marker} -->`));
      });
    }

    test("ignores renovate", async () => {
      const comments = expectComment(2);
      const messages = expectSlack();

      await send("opened", { user: renovate });

      assert.equal(comments.length, 0);
      assert.equal(messages.length, 0);
    });

    for (const [action, title] of [
      ["opened", ":twisted_rightwards_arrows: *New pull request*"],
      ["ready_for_review", ":eyes: *Pull request ready for review*"],
    ] as const) {
      test(`announces a pull request when it is ${action}`, async () => {
        const messages = expectSlack();
        expectComment(2);

        await send(action, {
          draft: false,
          title: "Fix <b>",
          html_url: "https://example.com",
        });

        assertAllRequested();
        assert.equal(
          messages[0]!.text,
          [
            `${title} in <https://github.com/fairdataihub/testing-things|fairdataihub/testing-things>`,
            "<https://example.com|#2: Fix &lt;b&gt;>",
            "Opened by <https://github.com/contributor|contributor>",
            quip("pullRequest", "1"),
          ].join("\n"),
        );
      });
    }

    test("does not announce drafts", async () => {
      const messages = expectSlack();
      const comments = expectComment(2);

      await send("opened", { draft: true });

      assert.equal(messages.length, 0);
      assert.equal(comments.length, 1);
    });

    test("welcomes first-time contributors", async () => {
      const comments = expectComment(2);

      await send("opened", { author_association: "FIRST_TIME_CONTRIBUTOR" });

      assert.match(comments[0]!, /your first pull request here/);
    });
  });

  describe("repositories", () => {
    for (const [name, payload, expected] of [
      [
        "star",
        { action: "created" },
        /\*New star\* on .*fairdataihub\/testing-things> from /,
      ],
      [
        "star",
        { action: "deleted" },
        /\*Star removed\* from .*fairdataihub\/testing-things> by /,
      ],
      [
        "fork",
        { forkee: { full_name: "contributor/testing-things" } },
        /\*New fork\* of .*fairdataihub\/testing-things>: .*contributor\/testing-things>/,
      ],
    ] as const) {
      test(`announces ${name} ${"action" in payload ? payload.action : ""}`, async () => {
        const messages = expectSlack();

        await deliver({
          id: "1",
          name,
          payload: { ...payload, repository, installation, sender: account },
        });

        assertAllRequested();
        assert.match(messages[0]!.text, expected);
      });
    }

    test("reacts to a release, falling back to the PAT", async () => {
      process.env.GITHUB_PAT = "pat";
      const messages = expectSlack();
      github.post(`${REPO}/releases/7/reactions`).times(4).reply(403, {});
      expectReactions(7);

      await deliver({
        id: "1",
        name: "release",
        payload: {
          action: "published",
          release: {
            id: 7,
            name: null,
            tag_name: "v1.2.0",
            prerelease: false,
            html_url: "https://example.com/v1.2.0",
          },
          repository,
          installation,
          sender: account,
        },
      });

      assertAllRequested();
      assert.equal(messages.length, 1);
      assert.match(
        messages[0]!.text,
        /\*New release\* of .*\n<https:\/\/example\.com\/v1\.2\.0\|v1\.2\.0>\n.+$/,
      );
    });

    test("welcomes a created repository", async () => {
      const messages = expectSlack();
      expectStar();
      github
        .get(`${REPO}/releases`)
        .query(true)
        .reply(200, [
          { id: 7, draft: false },
          { id: 8, draft: true },
        ]);
      expectReactions(7);

      // The installation in this event has no account
      await deliver({
        id: "1",
        name: "repository",
        payload: {
          action: "created",
          repository,
          installation,
          sender: account,
        },
      });

      assertAllRequested();
      assert.match(
        messages[0]!.text,
        /\*New repository\* .*fairdataihub\/testing-things> created by /,
      );
    });

    test("reacts to releases on every page", async () => {
      github
        .get(`${REPO}/releases`)
        .query({ per_page: 100 })
        .reply(200, [{ id: 7, draft: false }], {
          link: `<https://api.github.com${REPO}/releases?per_page=100&page=2>; rel="next"`,
        })
        .get(`${REPO}/releases`)
        .query({ per_page: 100, page: 2 })
        .reply(200, [{ id: 9, draft: false }]);
      expectReactions(7);
      expectReactions(9);

      await deliver({
        id: "1",
        name: "repository",
        payload: {
          action: "created",
          repository,
          installation,
          sender: account,
        },
      });

      assertAllRequested();
    });

    for (const [name, action, key, expected] of [
      ["installation", "created", "repositories", /\*Bot installed\* on /],
      [
        "installation_repositories",
        "added",
        "repositories_added",
        /\*Bot added\* to /,
      ],
    ] as const) {
      test(`welcomes repositories on ${name}.${action}, except forks`, async () => {
        const messages = expectSlack();
        expectStar();
        github.get(REPO).reply(200, { fork: false });
        github.get("/repos/fairdataihub/a-fork").reply(200, { fork: true });
        github.get(`${REPO}/releases`).query(true).reply(200, []);

        await deliver({
          id: "1",
          name,
          payload: {
            action,
            installation: { ...installation, account },
            [key]: [{ name: "a-fork" }, { name: "testing-things" }],
          },
        });

        assertAllRequested();
        assert.equal(messages.length, 1);
        assert.match(messages[0]!.text, expected);
      });
    }
  });

  test("varies the last line by delivery, but not when it is retried", () => {
    const lines = ["1", "2", "3"].map((id) => quip("star", id));

    assert.equal(new Set(lines).size, 3);
    assert.equal(quip("star", "1"), lines[0]);
  });

  describe("security and visibility", () => {
    for (const [action, expected] of [
      ["publicized", /\*Repository made public\* .*testing-things> by /],
      ["archived", /\*Repository archived\* .*testing-things> by /],
      ["deleted", /\*Repository deleted\* fairdataihub\/testing-things by /],
    ] as const) {
      test(`announces that a repository was ${action}`, async () => {
        const messages = expectSlack();

        await deliver({
          id: "1",
          name: "repository",
          payload: { action, repository, installation, sender: account },
        });

        assertAllRequested();
        assert.match(messages[0]!.text, expected);
      });
    }

    const transfer = (from: object, to: string) =>
      deliver({
        id: "1",
        name: "repository",
        payload: {
          action: "transferred",
          changes: { owner: { from } },
          repository: {
            ...repository,
            full_name: `${to}/testing-things`,
            owner: { login: to },
          },
          installation,
          sender: account,
        },
      });

    for (const [direction, from, to, expected] of [
      [
        "into",
        { user: { login: "someone" } },
        "fairdataihub",
        /from someone to .*fairdataihub\/testing-things>/,
      ],
      [
        "out of",
        { organization: { login: "fairdataihub" } },
        "someone",
        /from fairdataihub to .*someone\/testing-things>/,
      ],
    ] as const) {
      test(`announces a transfer ${direction} the organization`, async () => {
        const messages = expectSlack();

        await transfer(from, to);

        assertAllRequested();
        assert.match(messages[0]!.text, expected);
      });
    }

    test("ignores transfers between other owners", async () => {
      const messages = expectSlack();

      await transfer({ user: { login: "someone" } }, "someone-else");

      assert.equal(messages.length, 0);
    });

    const alert = (action: string, severity: string) =>
      deliver({
        id: "1",
        name: "dependabot_alert",
        payload: {
          action,
          alert: {
            html_url: "https://example.com/alert",
            dependency: {
              package: { name: "lodash" },
              manifest_path: "pnpm-lock.yaml",
            },
            security_advisory: { severity, summary: "Bad <input>" },
          },
          repository,
          installation,
          sender: account,
        },
      });

    for (const [action, severity, name] of [
      ["created", "critical", "Critical"],
      ["reintroduced", "high", "High"],
    ] as const) {
      test(`announces a ${severity} alert that was ${action}`, async () => {
        const messages = expectSlack();

        await alert(action, severity);

        assertAllRequested();
        assert.equal(
          messages[0]!.text,
          [
            `:rotating_light: *${name} severity Dependabot alert* in <https://github.com/fairdataihub/testing-things|fairdataihub/testing-things>`,
            "<https://example.com/alert|Bad &lt;input&gt;>",
            "lodash in pnpm-lock.yaml",
          ].join("\n"),
        );
        assert.match(
          messages[0]!.blocks![0]!.accessory.image_url,
          /dicebear\.com\/.*\/voxel-bot\/png/,
        );
      });
    }

    for (const [action, validity, title, lastLine] of [
      [
        "created",
        "active",
        "Secret detected",
        "\nIt still works, so revoke it first.",
      ],
      ["reopened", "unknown", "Secret detected", ""],
      ["publicly_leaked", "inactive", "Secret leaked publicly", ""],
    ] as const) {
      test(`announces a secret that was ${action}, without the secret`, async () => {
        const messages = expectSlack();

        await deliver({
          id: "1",
          name: "secret_scanning_alert",
          payload: {
            action,
            alert: {
              html_url: "https://example.com/alert",
              secret: "hunter2",
              secret_type: "some_token",
              secret_type_display_name: "Some Token",
              validity,
            },
            repository,
            installation,
            sender: account,
          },
        });

        assertAllRequested();
        assert.equal(
          messages[0]!.text,
          `:rotating_light: *${title}* in <https://github.com/fairdataihub/testing-things|fairdataihub/testing-things>\n<https://example.com/alert|Some Token>${lastLine}`,
        );
        assert.doesNotMatch(JSON.stringify(messages), /hunter2/);
      });
    }

    test("ignores alerts of lower severity", async () => {
      const messages = expectSlack();

      await alert("created", "medium");

      assert.equal(messages.length, 0);
    });
  });

  describe("with a model", () => {
    const publicRepository = { ...repository, private: false };
    const ANSWER = {
      summary: "The export crashes on large files.",
      quip: "Export? More like ex-port. 🚢",
      kind: "bug",
      steps: true,
      expected: true,
      actual: true,
      environment: false,
      problem: false,
      solution: false,
      impact: false,
    };
    const CANNED_COMMENT = /If you haven't included them already/;

    /** Expect one question; returns the array that the request is added to */
    const expectModel = (answer: object | string, { status = 200 } = {}) => {
      const requests: {
        model: string;
        messages: { role: string; content: string }[];
      }[] = [];
      process.env.OPENROUTER_API_KEY = "key";
      nock("https://openrouter.ai", {
        reqheaders: { authorization: "Bearer key" },
      })
        .post("/api/v1/chat/completions", (body) =>
          Boolean(requests.push(body)),
        )
        .reply(status, {
          choices: [
            {
              message: {
                content:
                  typeof answer === "string" ? answer : JSON.stringify(answer),
              },
            },
          ],
        });
      return requests;
    };

    const sendIssue = (action: string, issue: object = {}, rest: object = {}) =>
      deliver({
        id: "1",
        name: "issues",
        payload: {
          action,
          issue: {
            number: 1,
            user,
            title: "Export fails",
            body: "1. Open the app 2. Click export 3. It crashes",
            html_url: "https://example.com",
            ...issue,
          },
          repository: publicRepository,
          installation,
          sender: account,
          ...rest,
        },
      });

    test("summarizes a new issue and asks only for what is missing", async () => {
      const requests = expectModel(ANSWER);
      const messages = expectSlack();
      const comments = expectComment(1);
      expectLabel("bug");

      await sendIssue("opened");

      assertAllRequested();
      assert.deepEqual(JSON.parse(requests[0]!.messages[1]!.content), {
        title: "Export fails",
        body: "1. Open the app 2. Click export 3. It crashes",
      });
      assert.deepEqual(messages[0]!.text.split("\n").slice(1), [
        "<https://example.com|#1: Export fails>",
        ANSWER.summary,
        "Opened by <https://github.com/fairdataihub|fairdataihub>",
        "Labeled as `bug`",
        ANSWER.quip,
      ]);
      assert.match(comments[0]!, /- environment details/);
      assert.doesNotMatch(comments[0]!, /steps to reproduce|use case/);
      assert.ok(
        comments[0]!.endsWith(
          "<!-- fdih-bot:issues-opened -->\n<!-- fdih-bot:issues-labeled:bug -->",
        ),
      );
    });

    test("only suggests a label that the repository does not have", async () => {
      expectModel(ANSWER);
      const messages = expectSlack();
      expectComment(1);
      expectLabel("bug", 404);

      await sendIssue("opened");

      assertAllRequested();
      assert.match(messages[0]!.text, /\nSuggested label: `bug`\n/);
    });

    test("announces and comments even if labeling fails", async () => {
      expectModel(ANSWER);
      const messages = expectSlack();
      const comments = expectComment(1);
      github.get(`${REPO}/labels/bug`).reply(200, {});
      github.post(`${REPO}/issues/1/labels`).reply(500);

      await sendIssue("opened");

      assertAllRequested();
      assert.match(messages[0]!.text, /\nSuggested label: `bug`\n/);
      assert.equal(comments.length, 1);
    });

    test("does not ask for details when a bot adds the label", async () => {
      // Any request would fail, as none is mocked
      await sendIssue(
        "labeled",
        { body: "" },
        { label: { name: "bug" }, sender: { login: "x[bot]", type: "Bot" } },
      );
    });

    test("finishes the request of the first comment after a reply", async () => {
      const requests = expectModel({ ...ANSWER, environment: true });
      const markers =
        "<!-- fdih-bot:issues-opened -->\n<!-- fdih-bot:issues-labeled:bug -->";
      github
        .get(`${REPO}/issues/1/comments`)
        .query(true)
        .reply(200, [
          { id: 9, user: { type: "Bot" }, body: `asking\n\n${markers}` },
          { id: 10, user, body: "> environment?\n\nmacOS 26" },
          { id: 11, user: { login: "other", type: "User" }, body: "Me too" },
        ]);
      const updates: string[] = [];
      github
        .patch(`${REPO}/issues/comments/9`, ({ body }) =>
          Boolean(updates.push(body)),
        )
        .reply(200, {});

      await deliver({
        id: "1",
        name: "issue_comment",
        payload: {
          action: "created",
          issue: {
            number: 1,
            user,
            title: "Export fails",
            body: "It crashes",
            labels: [{ name: "bug" }],
          },
          comment: { user, body: "macOS 26", html_url: "https://example.com" },
          repository: publicRepository,
          installation,
          sender: user,
        },
      });

      assertAllRequested();
      assert.deepEqual(JSON.parse(requests[0]!.messages[1]!.content), {
        title: "Export fails",
        body: "It crashes",
        replies: "macOS 26",
      });
      assert.match(updates[0]!, /^Thanks for adding the missing details/);
      assert.ok(updates[0]!.endsWith(markers));
    });

    test("does not ask for anything when a new issue is a question", async () => {
      expectModel({ ...ANSWER, kind: "other" });
      const messages = expectSlack();
      const comments = expectComment(1);

      await sendIssue("opened");

      assert.equal(
        comments[0],
        "Thanks for opening this issue! A maintainer will take a look.\n\n<!-- fdih-bot:issues-opened -->",
      );
      assert.doesNotMatch(messages[0]!.text, /Suggested label/);
    });

    test("does not suggest a label when the issue has one", async () => {
      expectModel(ANSWER);
      const messages = expectSlack();
      expectComment(1);

      await sendIssue("opened", { labels: [{ name: "enhancement" }] });

      assert.doesNotMatch(messages[0]!.text, /Suggested label|Labeled as/);
    });

    test("escapes answers and leaves out empty ones", async () => {
      expectModel({ ...ANSWER, summary: "<!channel>\nhi", quip: "" });
      expectLabel("bug");
      const messages = expectSlack();
      expectComment(1);

      await sendIssue("opened");

      const lines = messages[0]!.text.split("\n");
      assert.equal(lines[2], "&lt;!channel&gt; hi");
      assert.equal(lines.at(-1), "Labeled as `bug`");
    });

    for (const [problem, answer, options] of [
      ["an error", ANSWER, { status: 500 }],
      ["an exhausted balance", ANSWER, { status: 402 }],
      ["invalid JSON", "Sure! Here you go", {}],
      ["a missing field", { kind: "bug" }, {}],
      ["an unknown kind", { ...ANSWER, kind: "<!channel>" }, {}],
    ] as const) {
      test(`does without the model after ${problem}`, async () => {
        expectModel(answer, options);
        const messages = expectSlack();
        const comments = expectComment(1);

        await sendIssue("opened");

        assert.match(comments[0]!, CANNED_COMMENT);
        assert.ok(messages[0]!.text.endsWith(quip("issue", "1")));
      });
    }

    test("does not wait for a slow answer", { timeout: 8000 }, async (t) => {
      const { fetch } = globalThis;
      t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) =>
        url.startsWith("https://openrouter.ai/")
          ? new Promise((_, reject) => {
              // The timer of the signal alone does not keep the process running
              const keepAlive = setTimeout(() => {}, 10_000);
              init.signal!.addEventListener("abort", () => {
                clearTimeout(keepAlive);
                reject(init.signal!.reason);
              });
            })
          : fetch(url, init),
      );
      process.env.OPENROUTER_API_KEY = "key";
      const messages = expectSlack();
      const comments = expectComment(1);

      await sendIssue("opened");

      assert.match(comments[0]!, CANNED_COMMENT);
      assert.equal(messages.length, 1);
    });

    test("only sends text of private repositories if that is enabled", async () => {
      const requests = expectModel(ANSWER);
      const rest = { repository: { ...repository, private: true } };

      const canned = expectComment(1);
      await sendIssue("opened", {}, rest);
      assert.equal(requests.length, 0);
      assert.match(canned[0]!, CANNED_COMMENT);

      closeDedupe();
      process.env.OPENROUTER_PRIVATE_REPOS = "true";
      process.env.OPENROUTER_MODEL = "some/model";
      expectComment(1);
      await sendIssue("opened", {}, rest);
      assert.equal(requests[0]!.model, "some/model");
    });

    test("accepts details in any wording when an issue is labeled", async () => {
      expectModel({ ...ANSWER, environment: true });
      const comments = expectComment(1);

      await sendIssue("labeled", {}, { label: { name: "bug" } });

      assert.equal(comments.length, 0);
    });

    test("does not accept headings without details", async () => {
      expectModel({ ...ANSWER, steps: false });
      const comments = expectComment(1);

      await sendIssue(
        "labeled",
        { body: "Steps to reproduce: n/a. Expected: ?. Actual: ?. OS: ?" },
        { label: { name: "bug" } },
      );

      assertAllRequested();
      assert.match(comments[0]!, /- steps to reproduce/);
    });

    test("only asks about edits if the bot had asked for details", async () => {
      const requests = expectModel(ANSWER);
      const edit = () =>
        sendIssue(
          "edited",
          { labels: [{ name: "bug" }] },
          { changes: { body: {} } },
        );
      const comments = (existing: object[]) =>
        github
          .get(`${REPO}/issues/1/comments`)
          .query(true)
          .reply(200, existing);

      comments([]);
      await edit();
      assert.equal(requests.length, 0);

      closeDedupe();
      comments([
        {
          id: 9,
          user: { type: "Bot" },
          body: "asking\n\n<!-- fdih-bot:issues-labeled:bug -->",
        },
      ]);
      github
        .patch(`${REPO}/issues/comments/9`, ({ body }) =>
          /- environment details/.test(body),
        )
        .reply(200, {});
      await edit();
      assertAllRequested();
    });

    const openPullRequest = (pullRequest: object = {}, repo: object = {}) =>
      deliver({
        id: "1",
        name: "pull_request",
        payload: {
          action: "opened",
          pull_request: {
            number: 2,
            user,
            title: "Fix",
            body: "Fixes the export",
            html_url: "https://example.com",
            changed_files: 2,
            head: { repo: { full_name: repository.full_name } },
            ...pullRequest,
          },
          repository: { ...publicRepository, ...repo },
          installation,
          sender: account,
        },
      });

    const expectFiles = (status = 200) =>
      github
        .get(`${REPO}/pulls/2/files`)
        .query({ per_page: 100 })
        .reply(status, [
          { filename: "src/export.ts", patch: "+secret code" },
          { filename: "README.md" },
        ]);

    for (const [title, pullRequest, status, files] of [
      ["and its files", {}, 200, "src/export.ts\nREADME.md"],
      [
        "with more files than are listed",
        { changed_files: 500 },
        200,
        "src/export.ts\nREADME.md\n(and 498 more files)",
      ],
      [
        "without a description",
        { body: null },
        200,
        "src/export.ts\nREADME.md",
      ],
      ["when its files cannot be listed", {}, 500, ""],
    ] as const) {
      test(`summarizes a pull request ${title}`, async () => {
        const requests = expectModel(ANSWER);
        const messages = expectSlack();
        expectComment(2);
        expectFiles(status);

        await openPullRequest(pullRequest);

        assertAllRequested();
        assert.deepEqual(JSON.parse(requests[0]!.messages[1]!.content), {
          title: "Fix",
          body: "body" in pullRequest ? null : "Fixes the export",
          files,
        });
        assert.ok(messages[0]!.text.includes(`\n${ANSWER.summary}\n`));
        assert.ok(messages[0]!.text.endsWith(ANSWER.quip));
      });
    }

    for (const [source, pullRequest, repo] of [
      [
        "a fork",
        { head: { repo: { full_name: "contributor/testing-things" } } },
        {},
      ],
      ["a deleted fork", { head: { repo: null } }, {}],
      ["a private repository", {}, { private: true }],
    ] as const) {
      test(`announces a pull request from ${source} without the model`, async () => {
        const requests = expectModel(ANSWER);
        const messages = expectSlack();
        const comments = expectComment(2);
        const files = expectFiles();

        await openPullRequest(pullRequest, repo);

        assert.equal(requests.length, 0);
        assert.ok(files.pendingMocks().some((mock) => mock.includes("/files")));
        assert.equal(comments.length, 1);
        assert.ok(messages[0]!.text.endsWith(quip("pullRequest", "1")));
      });
    }

    test("summarizes releases", async () => {
      expectModel(ANSWER);
      const messages = expectSlack();
      expectReactions(7);

      await deliver({
        id: "1",
        name: "release",
        payload: {
          action: "published",
          release: {
            id: 7,
            name: null,
            tag_name: "v1",
            body: "Fixes the export",
            html_url: "https://example.com",
          },
          repository: publicRepository,
          installation,
          sender: account,
        },
      });

      assertAllRequested();
      assert.ok(messages[0]!.text.includes(`\n${ANSWER.summary}\n`));
      assert.ok(messages[0]!.text.endsWith(ANSWER.quip));
    });
  });

  describe("failures", () => {
    const openIssue = () =>
      deliver({ id: "retry", name: "issues", payload: issueOpened });

    test("sends the Slack alert once when only the comment has to be retried", async () => {
      const messages = expectSlack();
      github.get(`${REPO}/issues/1/comments`).query(true).reply(500);
      await assert.rejects(openIssue());

      const comments = expectComment(1);
      await openIssue();

      assert.equal(messages.length, 1);
      assert.equal(comments.length, 1);
    });

    test("comments even if Slack fails, and retries only Slack", async () => {
      process.env.SLACK_WEBHOOK_URL = "https://hooks.slack.com/services/test";
      nock("https://hooks.slack.com").post("/services/test").reply(503);
      const comments = expectComment(1);
      await assert.rejects(openIssue());
      assert.equal(comments.length, 1);

      const messages = expectSlack();
      github
        .get(`${REPO}/issues/1/comments`)
        .query(true)
        .optionally()
        .reply(200, [{ body: "<!-- fdih-bot:issues-opened -->" }]);
      await openIssue();

      assert.equal(messages.length, 1);
      assert.equal(comments.length, 1);
    });

    test("sends only text when Slack rejects the avatar", async () => {
      process.env.SLACK_WEBHOOK_URL = "https://hooks.slack.com/services/test";
      const rejected: SlackMessage[] = [];
      nock("https://hooks.slack.com")
        .post("/services/test", (body) => Boolean(rejected.push(body)))
        .reply(400, "invalid_blocks");
      const messages = expectSlack();
      expectComment(1);

      await deliver({
        id: "retry",
        name: "issues",
        payload: { ...issueOpened, sender: account },
      });

      assertAllRequested();
      assert.ok(rejected[0]!.blocks);
      assert.equal(messages[0]!.blocks, undefined);
      assert.equal(messages[0]!.text, rejected[0]!.text);
    });

    test("does not fail when Slack rejects the message for good", async () => {
      process.env.SLACK_WEBHOOK_URL = "https://hooks.slack.com/services/test";
      nock("https://hooks.slack.com").post("/services/test").reply(404);
      expectComment(1);

      await openIssue();

      assertAllRequested();
    });

    test("retries an installation without repeating its Slack messages", async () => {
      const install = () =>
        deliver({
          id: "retry",
          name: "installation",
          payload: {
            action: "created",
            installation: { ...installation, account },
            repositories: [{ name: "broken" }, { name: "testing-things" }],
          },
        });
      const messages = expectSlack(2);

      // The first repository fails, which must not stop the second one
      github.get("/repos/fairdataihub/broken").reply(502);
      github.get(REPO).times(2).reply(200, { fork: false });
      github.get(`${REPO}/releases`).query(true).times(2).reply(200, []);
      await assert.rejects(install());
      assert.equal(messages.length, 1);

      github.get("/repos/fairdataihub/broken").reply(200, { fork: false });
      github
        .get("/repos/fairdataihub/broken/releases")
        .query(true)
        .reply(200, []);
      await install();

      assertAllRequested();
      assert.equal(messages.length, 2);
    });

    test("does not fail an installation for a missing permission", async () => {
      github.get("/repos/fairdataihub/private").reply(404);

      await deliver({
        id: "1",
        name: "installation",
        payload: {
          action: "created",
          installation: { ...installation, account },
          repositories: [{ name: "private" }],
        },
      });

      assertAllRequested();
    });
  });

  describe("deliveries", () => {
    const receive = () =>
      deliver({ id: "same", name: "issues", payload: issueOpened });

    test("handles a delivery once", async () => {
      const first = expectComment(1);
      const second = expectComment(1);

      await receive();
      await receive();

      assert.equal(first.length + second.length, 1);
    });

    test("comments once for simultaneous events on the same issue", async () => {
      const first = expectComment(1);
      const second = expectComment(1);

      await Promise.all(
        ["1", "2"].map((id) =>
          deliver({ id, name: "issues", payload: issueOpened }),
        ),
      );

      assert.equal(first.length + second.length, 1);
    });

    test("handles a redelivery after a failure", async () => {
      github.get(`${REPO}/issues/1/comments`).query(true).reply(500);
      await assert.rejects(receive());

      const comments = expectComment(1);
      await receive();

      assert.equal(comments.length, 1);
    });

    test(
      "falls back to memory when Redis is unreachable",
      { timeout: 10_000 },
      async () => {
        process.env.WEBHOOK_DEDUP_REDIS_URL = "redis://127.0.0.1:1";
        const first = expectComment(1);
        const second = expectComment(1);

        await receive();
        await receive();

        assert.equal(first.length + second.length, 1);
      },
    );
  });
});
