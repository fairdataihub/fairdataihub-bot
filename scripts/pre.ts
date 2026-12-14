/**
 * One-off backfill: star every repository in the organization and react to its releases,
 * using the account behind GITHUB_PAT. Run with `pnpm backfill`.
 */
import { createPatOctokit, RELEASE_REACTIONS } from "../src/github.ts";

const ORG = "fairdataihub";

const octokit = createPatOctokit();

if (!octokit) {
  console.error("GITHUB_PAT is required");
  process.exit(1);
}

const repositories = await octokit.paginate(octokit.rest.repos.listForOrg, {
  org: ORG,
  per_page: 100,
});

for (const { name: repo } of repositories) {
  try {
    console.log(`Starring ${ORG}/${repo}`);
    await octokit.rest.activity.starRepoForAuthenticatedUser({
      owner: ORG,
      repo,
    });

    const releases = await octokit.paginate(octokit.rest.repos.listReleases, {
      owner: ORG,
      repo,
      per_page: 100,
    });

    for (const release of releases.filter(({ draft }) => !draft)) {
      console.log(`Adding reactions to ${repo} ${release.tag_name}`);

      for (const content of RELEASE_REACTIONS) {
        await octokit.rest.reactions.createForRelease({
          owner: ORG,
          repo,
          release_id: release.id,
          content,
        });
      }
    }
  } catch (error) {
    // Keep going, e.g. archived repositories reject reactions
    console.error(`Failed to process ${ORG}/${repo}:`, error);
    process.exitCode = 1;
  }
}
