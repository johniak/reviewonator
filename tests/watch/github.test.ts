// @vitest-environment node

import { execFile } from "node:child_process";
import { delimiter, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandRunner } from "../../src/platform/command";
import { GitHubUnavailableError, WatchGitHub } from "../../src/watch/github";

const fixtureDir = resolve("tests/e2e/fixtures");
const originalPath = process.env.PATH;

beforeEach(() => {
  process.env.PATH = `${fixtureDir}${delimiter}${originalPath}`;
});

afterEach(() => {
  process.env.PATH = originalPath;
  for (const name of ["FAIL", "TEAMS_FORBIDDEN", "TEAMS_RATE_LIMITED", "COMPARE_MISSING", "USER_MALFORMED"]) {
    delete process.env[`REVIEWONATOR_TEST_GH_${name}`];
  }
});

/** Vitest runs on Node, where Bun.spawn does not exist, so the real `gh` fixture runs through child_process. */
const runner: CommandRunner = {
  run: (command, args) =>
    new Promise((resolve) => {
      execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        const code = error && typeof error.code === "number" ? error.code : error ? 1 : 0;
        resolve({ stdout, stderr, exitCode: code });
      });
    }),
};

const github = () => new WatchGitHub(runner);

describe("WatchGitHub", () => {
  it("reads the viewer and their teams", async () => {
    expect(await github().viewer()).toEqual({ login: "me", teams: ["acme/core", "acme/web"] });
  });

  it("reads every page of open pull requests", async () => {
    const pulls = await github().openPullRequests("acme/widgets", "me");
    expect(pulls.map((pull) => pull.number)).toEqual([1, 2, 3]);
    expect(pulls[0]).toMatchObject({
      repo: "acme/widgets",
      title: "Add retries",
      url: "https://github.com/acme/widgets/pull/1",
      body: "Retry payments",
      author: "alice",
      authorIsBot: false,
      authorAssociation: "MEMBER",
      isDraft: false,
      baseRef: "main",
      headRef: "retries",
      headSha: "head1",
      labels: ["bug", "payments"],
      requestedUsers: ["me"],
      requestedTeams: ["acme/core"],
    });
    expect(pulls[1]).toMatchObject({ author: "dependabot", authorIsBot: true, isDraft: true });
    expect(pulls[2]).toMatchObject({ author: "ghost", requestedUsers: [], requestedTeams: [] });
  });

  it("keeps only the viewer's reviews and counts all reviews", async () => {
    const [first] = await github().openPullRequests("acme/widgets", "me");
    expect(first.reviewCount).toBe(3);
    expect(first.ownReviews).toEqual([
      { state: "COMMENTED", commitSha: "old1", submittedAt: "2026-11-01T10:00:00Z" },
      { state: "APPROVED", commitSha: "old2", submittedAt: "2026-11-03T10:00:00Z" },
    ]);
  });

  it("passes the owner and name as strings, so a numeric repository name stays a name", async () => {
    const pulls = await github().openPullRequests("acme/2048", "me");
    expect(pulls.map((pull) => pull.number)).toEqual([1, 2, 3]);
  });

  it("reads the newest reviews of a pull request with more than 100 reviews", async () => {
    const [busy] = await github().openPullRequests("acme/busy", "me");
    expect(busy.reviewCount).toBe(140);
    expect(busy.ownReviews).toEqual([{ state: "APPROVED", commitSha: "head5", submittedAt: "2026-11-21T10:00:00Z" }]);
  });

  it("marks comments without a position as outdated", async () => {
    expect(await github().ownInlineComments("acme/widgets", 7, "me")).toEqual([
      { path: "src/a.ts", outdated: false },
      { path: "src/b.ts", outdated: true },
    ]);
  });

  it("lists files changed between two commits", async () => {
    expect(await github().changedFiles("acme/widgets", "aaa", "bbb")).toEqual(["src/a.ts", "src/z.ts"]);
  });

  it("reads the repository profile", async () => {
    expect(await github().profile("acme/widgets")).toEqual({
      defaultBranch: "main",
      isPublic: true,
      branches: ["main", "release/1.0", "feature/x"],
      protectedBranches: ["main", "release/1.0"],
      labels: ["bug", "enhancement"],
      recentMerged: [{ base: "main", head: "feature/y", title: "Add y", labels: ["enhancement"] }],
    });
  });

  it("throws GitHubUnavailableError when gh fails", async () => {
    process.env.REVIEWONATOR_TEST_GH_FAIL = "1";
    await expect(github().viewer()).rejects.toBeInstanceOf(GitHubUnavailableError);
    await expect(github().openPullRequests("acme/widgets", "me")).rejects.toBeInstanceOf(GitHubUnavailableError);
  });

  it("returns no teams and flags it when the token cannot read them", async () => {
    process.env.REVIEWONATOR_TEST_GH_TEAMS_FORBIDDEN = "1";
    expect(await github().viewer()).toEqual({ login: "me", teams: [], teamsUnavailable: true });
  });

  it("fails, rather than dropping teams, when the teams call is rate limited", async () => {
    // A rate limit is also HTTP 403, but it passes; reading it as missing access would drop team requests for one check.
    process.env.REVIEWONATOR_TEST_GH_TEAMS_RATE_LIMITED = "1";
    await expect(github().viewer()).rejects.toThrow(new GitHubUnavailableError("gh api failed: gh: API rate limit exceeded for user ID 1. (HTTP 403)"));
  });

  it("treats a baseline commit that no longer exists as no changed files", async () => {
    process.env.REVIEWONATOR_TEST_GH_COMPARE_MISSING = "1";
    expect(await github().changedFiles("acme/widgets", "aaa", "bbb")).toEqual([]);
  });

  it("throws GitHubUnavailableError for a malformed user response", async () => {
    process.env.REVIEWONATOR_TEST_GH_USER_MALFORMED = "1";
    await expect(github().viewer()).rejects.toBeInstanceOf(GitHubUnavailableError);
  });
});
