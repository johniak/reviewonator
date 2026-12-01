import { describe, expect, it } from "vitest";
import { GitHubClient } from "../../src/github/client";
import type { CommandResult, CommandRunner } from "../../src/platform/command";
import { discussion, patch, pullRequest, review } from "../fixtures";

class RecordingRunner implements CommandRunner {
  readonly calls: Array<{ command: string; args: string[]; input?: string }> = [];

  constructor(private readonly results: CommandResult[]) {}

  async run(command: string, args: string[], input?: string): Promise<CommandResult> {
    this.calls.push({ command, args, input });
    const result = this.results.shift();
    if (!result) throw new Error("No command result was prepared for this call.");
    return result;
  }
}

const success = (stdout = ""): CommandResult => ({ stdout, stderr: "", exitCode: 0 });

const viewedStatePage = (nodes: Array<{ path: string; viewerViewedState: string }>, hasNextPage: boolean) => ({
  data: { repository: { pullRequest: { files: { pageInfo: { hasNextPage, endCursor: "cursor" }, nodes } } } },
});

describe("GitHubClient", () => {
  it("checks both the gh executable and authentication", async () => {
    const runner = new RecordingRunner([success(), success()]);
    await new GitHubClient(runner).verifyPrerequisites();
    expect(runner.calls).toEqual([
      { command: "gh", args: ["--version"], input: undefined },
      { command: "gh", args: ["auth", "status"], input: undefined },
    ]);
  });

  it("loads real PR fields and the complete patch through gh", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify(pullRequest)),
      success(patch),
      success(JSON.stringify([[
        {
          id: 10,
          user: { login: "maintainer", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
          body: "Could we add a **regression test** for this?",
          created_at: "2026-07-14T12:20:00Z",
          html_url: `${pullRequest.url}#issuecomment-10`,
        },
      ]])),
      success(JSON.stringify([[
        {
          id: 11,
          user: { login: "reviewer", avatar_url: null },
          body: "The behavior still needs one correction.",
          state: "CHANGES_REQUESTED",
          submitted_at: "2026-07-14T12:25:00Z",
          html_url: `${pullRequest.url}#pullrequestreview-11`,
        },
      ]])),
      success(JSON.stringify([[
        {
          id: 12,
          user: { login: "reviewer", avatar_url: null },
          body: "This value should not be hard-coded.",
          created_at: "2026-07-14T12:26:00Z",
          html_url: `${pullRequest.url}#discussion_r12`,
          path: "src/example.ts",
          line: 2,
          original_line: 2,
          side: "RIGHT",
          original_side: "RIGHT",
          position: 1,
        },
      ]])),
      success(JSON.stringify([
        viewedStatePage([
          { path: "src/example.ts", viewerViewedState: "VIEWED" },
          { path: "src/changed-since.ts", viewerViewedState: "DISMISSED" },
        ], true),
        viewedStatePage([
          { path: "README.md", viewerViewedState: "UNVIEWED" },
          { path: "docs/guide.md", viewerViewedState: "VIEWED" },
        ], false),
      ])),
    ]);
    const loaded = await new GitHubClient(runner).loadPullRequest(pullRequest.url);
    expect(loaded).toEqual({ pullRequest, patch, discussion, viewedFiles: ["src/example.ts", "docs/guide.md"] });
    expect(runner.calls[0].args.slice(0, 3)).toEqual(["pr", "view", pullRequest.url]);
    expect(runner.calls[1].args).toEqual(["pr", "diff", pullRequest.url, "--color", "never"]);
    expect(runner.calls[1].args).not.toContain("--patch");
    expect(runner.calls.slice(2).map(({ args }) => args)).toEqual([
      ["api", "--paginate", "--slurp", "repos/acme/widgets/issues/42/comments"],
      ["api", "--paginate", "--slurp", "repos/acme/widgets/pulls/42/reviews"],
      ["api", "--paginate", "--slurp", "repos/acme/widgets/pulls/42/comments"],
      [
        "api", "graphql", "--paginate", "--slurp",
        "-f", expect.stringContaining("viewerViewedState"),
        "-f", "owner=acme", "-f", "name=widgets", "-F", "number=42",
      ],
    ]);
    expect(runner.calls[5].args[5]).toContain("pageInfo { hasNextPage endCursor }");
  });

  it("marks and unmarks a file as viewed for the signed-in GitHub user", async () => {
    const runner = new RecordingRunner([success("{}"), success("{}")]);
    const client = new GitHubClient(runner);

    await client.setFileViewed(pullRequest, "src/example.ts", true);
    await client.setFileViewed(pullRequest, "src/example.ts", false);

    expect(runner.calls.map(({ args }) => args)).toEqual([
      [
        "api", "graphql", "-f", expect.stringContaining("markFileAsViewed(input: { pullRequestId: $id, path: $path })"),
        "-f", `id=${pullRequest.id}`, "-f", "path=src/example.ts",
      ],
      [
        "api", "graphql", "-f", expect.stringContaining("unmarkFileAsViewed(input: { pullRequestId: $id, path: $path })"),
        "-f", `id=${pullRequest.id}`, "-f", "path=src/example.ts",
      ],
    ]);
  });

  it("reports when GitHub refuses to change the viewed state", async () => {
    const runner = new RecordingRunner([{ stdout: "", stderr: "HTTP 403: Resource not accessible", exitCode: 1 }]);

    await expect(new GitHubClient(runner).setFileViewed(pullRequest, "src/example.ts", true))
      .rejects.toThrow("Could not update the viewed state of src/example.ts on GitHub. HTTP 403: Resource not accessible");
  });

  it("publishes one atomic GitHub review with selected inline comments", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({ id: 99, html_url: "https://github.com/acme/widgets/pull/42#pullrequestreview-99", state: "CHANGES_REQUESTED" })),
    ]);
    const client = new GitHubClient(runner);
    const published = await client.publishReview(
      pullRequest,
      { confirmed: true, event: "REQUEST_CHANGES", body: review.summary, selectedCommentIds: ["S1"] },
      [review.comments[0]],
    );

    expect(published.id).toBe(99);
    expect(runner.calls[0].args).toEqual([
      "api", "--method", "POST", "repos/acme/widgets/pulls/42/reviews", "--input", "-",
    ]);
    const payload = JSON.parse(runner.calls[0].input!);
    expect(payload).toEqual({
      commit_id: "head-sha",
      body: review.summary,
      event: "REQUEST_CHANGES",
      comments: [{
        path: "src/example.ts",
        line: 2,
        side: "RIGHT",
        body: review.comments[0].body,
      }],
    });
    expect(JSON.stringify(payload)).not.toContain(review.comments[0].reviewerExplanation);
  });

  it("never publishes a private finding discussion to GitHub", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({ id: 101, html_url: "https://github.com/acme/widgets/pull/42#pullrequestreview-101", state: "COMMENTED" })),
    ]);
    const comment = {
      ...review.comments[0],
      discussion: [
        { id: "D1", author: "user" as const, body: "PRIVATE USER MESSAGE" },
        { id: "D2", author: "agent" as const, body: "PRIVATE AGENT RESPONSE" },
      ],
    };

    await new GitHubClient(runner).publishReview(
      pullRequest,
      { confirmed: true, event: "COMMENT", body: "", selectedCommentIds: ["S1"] },
      [comment],
    );

    const payload = JSON.parse(runner.calls[0].input!);
    expect(payload.comments).toEqual([{
      path: "src/example.ts",
      line: 2,
      side: "RIGHT",
      body: comment.body,
    }]);
    expect(JSON.stringify(payload)).not.toContain("PRIVATE USER MESSAGE");
    expect(JSON.stringify(payload)).not.toContain("PRIVATE AGENT RESPONSE");
  });

  it("publishes a user comment on a deleted line with side LEFT", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({ id: 102, html_url: "https://github.com/acme/widgets/pull/42#pullrequestreview-102", state: "COMMENTED" })),
    ]);

    await new GitHubClient(runner).publishReview(
      pullRequest,
      { confirmed: true, event: "COMMENT", body: "", selectedCommentIds: ["H1"] },
      [{
        id: "H1",
        type: "line",
        author: "user",
        edited: true,
        severity: "warning",
        path: "src/example.ts",
        line: 2,
        side: "LEFT",
        body: "Keep the old constant for now.",
      }],
    );

    expect(JSON.parse(runner.calls[0].input!).comments).toEqual([{
      path: "src/example.ts",
      line: 2,
      side: "LEFT",
      body: "Keep the old constant for now.",
    }]);
  });

  it("keeps the GitHub review body empty when the optional user summary is empty", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({ id: 100, html_url: "https://github.com/acme/widgets/pull/42#pullrequestreview-100", state: "CHANGES_REQUESTED" })),
    ]);

    await new GitHubClient(runner).publishReview(
      pullRequest,
      { confirmed: true, event: "REQUEST_CHANGES", body: "", selectedCommentIds: ["S1"] },
      [review.comments[0]],
    );

    expect(JSON.parse(runner.calls[0].input!).body).toBe("");
  });

  it("loads both exact blob versions without exposing an auth token", async () => {
    const runner = new RecordingRunner([success("old contents"), success("new contents")]);
    const context = await new GitHubClient(runner).loadFileContext(pullRequest, {
      path: "src/example.ts",
      oldObjectId: "1111111111111111111111111111111111111111",
      newObjectId: "2222222222222222222222222222222222222222",
    });

    expect(context).toEqual({ oldContent: "old contents", newContent: "new contents" });
    expect(runner.calls.map(({ args }) => args)).toEqual([
      [
        "api", "-H", "Accept: application/vnd.github.raw+json", "--cache", "1h",
        "repos/acme/widgets/git/blobs/1111111111111111111111111111111111111111",
      ],
      [
        "api", "-H", "Accept: application/vnd.github.raw+json", "--cache", "1h",
        "repos/acme/widgets/git/blobs/2222222222222222222222222222222222222222",
      ],
    ]);
    expect(runner.calls.flatMap(({ args }) => args)).not.toContain("auth");
  });

  it("loads abbreviated diff object ids through the contents endpoint", async () => {
    const runner = new RecordingRunner([success("old contents"), success("new contents")]);
    const context = await new GitHubClient(runner).loadFileContext(pullRequest, {
      path: "src/example file.ts",
      oldObjectId: "11111111111",
      newObjectId: "22222222222",
    });

    expect(context).toEqual({ oldContent: "old contents", newContent: "new contents" });
    expect(runner.calls.map(({ args }) => args)).toEqual([
      [
        "api", "-H", "Accept: application/vnd.github.raw+json", "--cache", "1h",
        "repos/acme/widgets/contents/src/example%20file.ts?ref=base-sha",
      ],
      [
        "api", "-H", "Accept: application/vnd.github.raw+json", "--cache", "1h",
        "repos/acme/widgets/contents/src/example%20file.ts?ref=head-sha",
      ],
    ]);
  });

  it("surfaces gh stderr without hiding the actionable failure", async () => {
    const runner = new RecordingRunner([{ stdout: "", stderr: "not logged in", exitCode: 1 }]);
    await expect(new GitHubClient(runner).verifyPrerequisites()).rejects.toThrow(/not logged in/);
  });

  it("says how to install gh when the executable is missing", async () => {
    const runner: CommandRunner = {
      run: async () => {
        throw Object.assign(new Error('Executable not found in $PATH: "gh"'), { code: "ENOENT" });
      },
    };

    await expect(new GitHubClient(runner).verifyPrerequisites())
      .rejects.toThrow("GitHub CLI is required. Install it from https://cli.github.com/");
  });

  it("does not hide a failure to run gh that is not a missing executable", async () => {
    const runner: CommandRunner = {
      run: async () => {
        throw new Error("spawn failed");
      },
    };

    await expect(new GitHubClient(runner).verifyPrerequisites()).rejects.toThrow("spawn failed");
  });
});

describe("GitHubClient reads for the review agent", () => {
  it("describes the pull request with its linked issues and the ref that holds its head", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({
        ...pullRequest,
        author: { login: "octocat", name: "The Octocat", is_bot: false },
        commits: [{ ...pullRequest.commits[0], authors: [{ login: "octocat", email: "octocat@example.com" }] }],
        state: "OPEN",
        isDraft: true,
        labels: [{ id: "L1", name: "bug", color: "d73a4a" }, { id: "L2", name: "payments", color: "0e8a16" }],
      })),
      success(JSON.stringify({
        data: { repository: { pullRequest: { closingIssuesReferences: { nodes: [
          { url: "https://github.com/acme/widgets/issues/7", title: "The answer is wrong" },
        ] } } } },
      })),
    ]);

    const overview = await new GitHubClient(runner).loadOverview(pullRequest.url);

    expect(overview).toEqual({
      url: pullRequest.url,
      number: 42,
      title: "Return the correct answer",
      body: "Make the answer reusable.",
      author: "octocat",
      baseRefName: "main",
      baseRefOid: "base-sha",
      headRefName: "fix-answer",
      headRefOid: "head-sha",
      headFetchRef: "refs/pull/42/head",
      state: "open",
      isDraft: true,
      labels: ["bug", "payments"],
      commits: [{
        oid: "head-sha",
        messageHeadline: "Return the correct answer",
        committedDate: "2026-07-14T12:00:00Z",
        authors: ["octocat"],
      }],
      files: [{ path: "src/example.ts", additions: 2, deletions: 1 }],
      linkedIssues: [{ url: "https://github.com/acme/widgets/issues/7", title: "The answer is wrong" }],
    });
    expect(runner.calls[0].args.slice(0, 4)).toEqual(["pr", "view", pullRequest.url, "--json"]);
    expect(runner.calls[0].args[4].split(",")).toEqual(expect.arrayContaining(["state", "isDraft", "labels"]));
    expect(runner.calls[1].args.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(runner.calls[1].args.join(" ")).toContain("closingIssuesReferences");
    expect(runner.calls[1].args.slice(-6)).toEqual(["-f", "owner=acme", "-f", "name=widgets", "-F", "number=42"]);
  });

  it("writes file names with characters outside ASCII in the diff the way people write them", async () => {
    const quoted = 'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"\n--- "a/caf\\303\\251.txt"\n+++ "b/caf\\303\\251.txt"\n@@ -1 +1,2 @@\n a\n+b\n';
    const runner = new RecordingRunner([success(quoted)]);

    expect(await new GitHubClient(runner).loadPatch(pullRequest.url))
      .toBe("diff --git a/café.txt b/café.txt\n--- a/café.txt\n+++ b/café.txt\n@@ -1 +1,2 @@\n a\n+b\n");
  });

  it("loads the final combined diff", async () => {
    const runner = new RecordingRunner([success(patch)]);

    expect(await new GitHubClient(runner).loadPatch(pullRequest.url)).toBe(patch);
    expect(runner.calls).toEqual([
      { command: "gh", args: ["pr", "diff", pullRequest.url, "--color", "never"], input: undefined },
    ]);
  });

  it("loads the discussion with the resolved and outdated state of every inline thread", async () => {
    const inlineComment = (id: number, extra: object = {}) => ({
      id,
      user: { login: "reviewer", avatar_url: null },
      body: `Inline ${id}`,
      created_at: `2026-07-14T12:3${id}:00Z`,
      html_url: `${pullRequest.url}#discussion_r${id}`,
      path: "src/example.ts",
      line: 2,
      original_line: 2,
      side: "RIGHT",
      original_side: "RIGHT",
      position: 1,
      ...extra,
    });
    const threadsPage = (nodes: object[], hasNextPage: boolean) => ({
      data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage, endCursor: "cursor" }, nodes } } } },
    });
    const runner = new RecordingRunner([
      success(JSON.stringify([[{
        id: 1,
        user: { login: "maintainer", avatar_url: null },
        body: "Please add a test.",
        created_at: "2026-07-14T12:20:00Z",
        html_url: `${pullRequest.url}#issuecomment-1`,
      }]])),
      success(JSON.stringify([[]])),
      success(JSON.stringify([[inlineComment(2), inlineComment(3, { in_reply_to_id: 2 })], [inlineComment(4)]])),
      success(JSON.stringify([
        threadsPage([{ isResolved: true, isOutdated: true, comments: { nodes: [{ databaseId: 2 }] } }], true),
        threadsPage([{ isResolved: false, isOutdated: false, comments: { nodes: [{ databaseId: 4 }] } }], false),
      ])),
    ]);

    const entries = await new GitHubClient(runner).loadDiscussion(pullRequest.url);

    expect(entries).toEqual([
      {
        id: "conversation-1",
        kind: "conversation",
        author: "maintainer",
        body: "Please add a test.",
        createdAt: "2026-07-14T12:20:00Z",
        url: `${pullRequest.url}#issuecomment-1`,
      },
      expect.objectContaining({ id: "inline-2", path: "src/example.ts", line: 2, side: "RIGHT", resolved: true, outdated: true }),
      expect.objectContaining({ id: "inline-3", replyTo: "inline-2", resolved: true, outdated: true }),
      expect.objectContaining({ id: "inline-4", resolved: false, outdated: false }),
    ]);
    expect(runner.calls.map(({ args }) => args.slice(0, 4))).toEqual([
      ["api", "--paginate", "--slurp", "repos/acme/widgets/issues/42/comments"],
      ["api", "--paginate", "--slurp", "repos/acme/widgets/pulls/42/reviews"],
      ["api", "--paginate", "--slurp", "repos/acme/widgets/pulls/42/comments"],
      ["api", "graphql", "--paginate", "--slurp"],
    ]);
    expect(runner.calls[3].args.join(" ")).toContain("reviewThreads");
  });

  it("reads an issue by its coordinates, never by the URL text it was given", async () => {
    const runner = new RecordingRunner([success(JSON.stringify({
      number: 7,
      title: "The answer is wrong",
      body: "It should be 42.",
      state: "OPEN",
      author: { login: "reporter", name: "A Reporter" },
      url: "https://github.com/acme/widgets/issues/7",
      comments: [
        {
          author: { login: "maintainer" },
          body: "Confirmed.",
          createdAt: "2026-07-13T09:00:00Z",
          url: "https://github.com/acme/widgets/issues/7#issuecomment-1",
          viewerDidAuthor: false,
        },
        { author: null, body: "Same here.", createdAt: "2026-07-13T10:00:00Z" },
      ],
    }))]);

    const issue = await new GitHubClient(runner).loadIssue("https://github.com/acme/widgets/issues/7/?utm=1#issuecomment-1");

    expect(issue).toEqual({
      url: "https://github.com/acme/widgets/issues/7",
      number: 7,
      title: "The answer is wrong",
      body: "It should be 42.",
      state: "open",
      author: "reporter",
      comments: [
        { author: "maintainer", body: "Confirmed.", createdAt: "2026-07-13T09:00:00Z" },
        { author: "ghost", body: "Same here.", createdAt: "2026-07-13T10:00:00Z" },
      ],
    });
    expect(runner.calls).toEqual([{
      command: "gh",
      args: ["issue", "view", "7", "--repo", "acme/widgets", "--json", "number,title,body,state,author,url,comments"],
      input: undefined,
    }]);
  });

  it("reports each check in words every host shares", async () => {
    const runner = new RecordingRunner([success(JSON.stringify([
      { name: "test", bucket: "fail", state: "FAILURE", workflow: "CI", description: "", link: "https://github.com/acme/widgets/actions/runs/1" },
      { name: "lint", bucket: "pass", state: "SUCCESS", workflow: "CI", description: "No problems", link: "" },
      { name: "deploy", bucket: "pending", state: "IN_PROGRESS", workflow: "", description: "", link: "" },
      { name: "docs", bucket: "skipping", state: "SKIPPED", workflow: "", description: "", link: "" },
      { name: "e2e", bucket: "cancel", state: "CANCELLED", workflow: "", description: "", link: "" },
    ]))]);

    const checks = await new GitHubClient(runner).loadChecks(pullRequest.url);

    expect(checks).toEqual([
      { name: "test", state: "failed", workflow: "CI", url: "https://github.com/acme/widgets/actions/runs/1" },
      { name: "lint", state: "passed", workflow: "CI", description: "No problems" },
      { name: "deploy", state: "pending" },
      { name: "docs", state: "skipped" },
      { name: "e2e", state: "cancelled" },
    ]);
    expect(runner.calls).toEqual([{
      command: "gh",
      args: ["pr", "checks", pullRequest.url, "--json", "name,bucket,workflow,description,link"],
      input: undefined,
    }]);
  });

  it("trusts the JSON of the checks whatever exit code gh ends with", async () => {
    const runner = new RecordingRunner([
      { stdout: JSON.stringify([{ name: "deploy", bucket: "pending" }]), stderr: "", exitCode: 8 },
    ]);

    expect(await new GitHubClient(runner).loadChecks(pullRequest.url)).toEqual([{ name: "deploy", state: "pending" }]);
  });

  it("reports no checks for a pull request that has none", async () => {
    const runner = new RecordingRunner([
      { stdout: "", stderr: "no checks reported on the 'fix-answer' branch\n", exitCode: 1 },
    ]);

    expect(await new GitHubClient(runner).loadChecks(pullRequest.url)).toEqual([]);
  });

  it("fails with what gh said when the checks cannot be read", async () => {
    const runner = new RecordingRunner([{ stdout: "", stderr: "unknown flag: --json\n", exitCode: 1 }]);

    await expect(new GitHubClient(runner).loadChecks(pullRequest.url))
      .rejects.toThrow("Could not load the pull request checks. unknown flag: --json");
  });

  it("reads a file at the head commit", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({ baseRefOid: "base-sha", headRefOid: "head-sha" })),
      success("file\n"),
      success("export const answer = 42;\n"),
    ]);

    expect(await new GitHubClient(runner).loadFile(pullRequest.url, "src/an example.ts", "head"))
      .toBe("export const answer = 42;\n");
    expect(runner.calls.map(({ args }) => args)).toEqual([
      ["pr", "view", pullRequest.url, "--json", "baseRefOid,headRefOid"],
      [
        "api", "--cache", "1h", "repos/acme/widgets/contents/src/an%20example.ts?ref=head-sha",
        "--jq", 'if type == "array" then "directory" else .type end',
      ],
      [
        "api", "-H", "Accept: application/vnd.github.raw+json", "--cache", "1h",
        "repos/acme/widgets/contents/src/an%20example.ts?ref=head-sha",
      ],
    ]);
  });

  it("reads the base version at the merge base, the left side of the diff", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({ baseRefOid: "base-sha", headRefOid: "head-sha" })),
      success("merge-base-sha\n"),
      success("file\n"),
      success("export const answer = 41;\n"),
    ]);

    expect(await new GitHubClient(runner).loadFile(pullRequest.url, "src/example.ts", "base"))
      .toBe("export const answer = 41;\n");
    expect(runner.calls.slice(1).map(({ args }) => args)).toEqual([
      ["api", "repos/acme/widgets/compare/base-sha...head-sha", "--jq", ".merge_base_commit.sha"],
      [
        "api", "--cache", "1h", "repos/acme/widgets/contents/src/example.ts?ref=merge-base-sha",
        "--jq", 'if type == "array" then "directory" else .type end',
      ],
      [
        "api", "-H", "Accept: application/vnd.github.raw+json", "--cache", "1h",
        "repos/acme/widgets/contents/src/example.ts?ref=merge-base-sha",
      ],
    ]);
  });

  it("says where a file is missing, and refuses binary files", async () => {
    const shas = success(JSON.stringify({ baseRefOid: "base-sha", headRefOid: "head-sha" }));
    const missing = new RecordingRunner([shas, { stdout: "", stderr: "gh: Not Found (HTTP 404)", exitCode: 1 }]);
    const binary = new RecordingRunner([shas, success("file\n"), success("PNG\0data")]);

    await expect(new GitHubClient(missing).loadFile(pullRequest.url, "src/gone.ts", "head"))
      .rejects.toThrow("src/gone.ts does not exist at the head of the pull request.");
    await expect(new GitHubClient(binary).loadFile(pullRequest.url, "logo.png", "head"))
      .rejects.toThrow("logo.png is a binary file, so its text cannot be shown.");
  });

  it("clones the repository together with the head of the pull request and checks that head out", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({ baseRefName: "main" })),
      success(),
      success(),
      success("head-sha\n"),
      success("merge-base-sha\n"),
    ]);
    const git = ["git", "-C", "/work/review", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

    const clone = await new GitHubClient(runner).clonePullRequest(pullRequest.url, "/work/review");

    expect(clone).toEqual({ directory: "/work/review", headOid: "head-sha", mergeBaseOid: "merge-base-sha" });
    expect(runner.calls.map(({ command, args }) => [command, ...args])).toEqual([
      ["gh", "pr", "view", pullRequest.url, "--json", "baseRefName"],
      [
        "gh", "repo", "clone", "acme/widgets", "/work/review", "--",
        "--quiet", "--no-tags", "--no-checkout",
        "--config", "remote.origin.fetch=+refs/pull/42/head:refs/remotes/origin/pull/42",
      ],
      [
        ...git, "-c", "filter.lfs.smudge=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false",
        "checkout", "--quiet", "--detach", "refs/remotes/origin/pull/42",
      ],
      [...git, "rev-parse", "HEAD"],
      [...git, "merge-base", "HEAD", "refs/remotes/origin/main"],
    ]);
  });

  it("says why a clone failed", async () => {
    const runner = new RecordingRunner([
      success(JSON.stringify({ baseRefName: "main" })),
      { stdout: "", stderr: "fatal: could not read from remote repository\n", exitCode: 1 },
    ]);

    await expect(new GitHubClient(runner).clonePullRequest(pullRequest.url, "/work/review"))
      .rejects.toThrow("Could not clone acme/widgets. fatal: could not read from remote repository");
    expect(runner.calls).toHaveLength(2);
  });

  it("prints a file only, never the host's listing of a directory or a submodule", async () => {
    const shas = () => success(JSON.stringify({ baseRefOid: "base-sha", headRefOid: "head-sha" }));
    const directory = new RecordingRunner([shas(), success("directory\n")]);
    const submodule = new RecordingRunner([shas(), success("submodule\n")]);

    await expect(new GitHubClient(directory).loadFile(pullRequest.url, "src", "head"))
      .rejects.toThrow("src is a directory, not a file.");
    await expect(new GitHubClient(submodule).loadFile(pullRequest.url, "vendor/lib", "head"))
      .rejects.toThrow("vendor/lib is a submodule, not a file.");
    expect(directory.calls).toHaveLength(2);
    expect(submodule.calls).toHaveLength(2);
  });

  it("reads only a path inside the repository", async () => {
    const runner = new RecordingRunner([]);
    const client = new GitHubClient(runner);

    for (const path of ["", "/etc/passwd", "../other/secret.ts", "src/../../x", "src//x.ts", "src/./x.ts", "src/x.ts/"]) {
      await expect(client.loadFile(pullRequest.url, path, "head"))
        .rejects.toThrow("Expected the path of a file in the repository, such as src/app.ts");
    }
    expect(runner.calls).toEqual([]);
  });

  it("links to a file at the reviewed commit and to a commit", () => {
    const client = new GitHubClient(new RecordingRunner([]));

    expect(client.fileUrl(pullRequest, "src/a file.ts")).toBe("https://github.com/acme/widgets/blob/head-sha/src/a%20file.ts");
    expect(client.commitUrl(pullRequest, "abc123")).toBe("https://github.com/acme/widgets/commit/abc123");
  });

  it("refuses a URL that is not a pull request or an issue before running gh", async () => {
    const runner = new RecordingRunner([]);
    const client = new GitHubClient(runner);

    await expect(client.loadOverview("https://github.com/acme/widgets/issues/42")).rejects.toThrow("/pull/123");
    await expect(client.loadPatch("https://github.com/acme/widgets/tree/main")).rejects.toThrow("/pull/123");
    await expect(client.loadDiscussion("https://example.com/acme/widgets/pull/42")).rejects.toThrow("/pull/123");
    await expect(client.loadIssue("https://github.com/acme/widgets/pull/42")).rejects.toThrow("/issues/123");
    await expect(client.loadChecks("https://github.com/acme/widgets/issues/42")).rejects.toThrow("/pull/123");
    await expect(client.loadFile("https://github.com/acme/widgets/issues/42", "src/a.ts", "head")).rejects.toThrow("/pull/123");
    await expect(client.clonePullRequest("https://github.com/acme/widgets/issues/42", "/work/review")).rejects.toThrow("/pull/123");
    expect(runner.calls).toEqual([]);
  });
});
