// @vitest-environment node
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { PullRequest } from "../../src/domain/pull-request";
import type { PublishRequest, ReviewComment } from "../../src/domain/review";
import { GitLabClient } from "../../src/gitlab/client";
import { StalePullRequestError, UnsupportedByHostError } from "../../src/host/review-host";
import { diffRefs, FakeGitLab, mrUrl, patch } from "./fake-gitlab";

const client = (gitlab: FakeGitLab, host = "gitlab.com") => new GitLabClient(gitlab, host);

const api = (gitlab: FakeGitLab) => gitlab.calls.filter(({ args }) => args[0] === "api").map(({ args }) => args.slice(1).join(" "));

describe("GitLabClient prerequisites", () => {
  it("passes when glab is installed and logged in to the merge request's server", async () => {
    const gitlab = new FakeGitLab();

    await client(gitlab, "git.example.com").verifyPrerequisites();

    expect(gitlab.calls.map(({ args }) => args)).toEqual([["--version"], ["auth", "status", "--hostname", "git.example.com"]]);
  });

  it("says how to install glab when it is missing", async () => {
    const gitlab = new FakeGitLab();
    gitlab.installed = false;

    await expect(client(gitlab).verifyPrerequisites())
      .rejects.toThrow("GitLab CLI (glab) is required. Install it from https://gitlab.com/gitlab-org/cli#installation");
  });

  it("says how to log in to that server", async () => {
    const gitlab = new FakeGitLab();
    gitlab.authenticated = false;

    await expect(client(gitlab, "git.example.com").verifyPrerequisites())
      .rejects.toThrow("GitLab CLI is not authenticated for git.example.com. Run: glab auth login --hostname git.example.com");
  });
});

describe("GitLabClient keeps credentials in the environment away from other servers", () => {
  const credentials = ["CI_JOB_TOKEN", "GITLAB_ACCESS_TOKEN", "GITLAB_TOKEN", "OAUTH_TOKEN"];
  const secrets = { GITLAB_TOKEN: "secret", GITLAB_ACCESS_TOKEN: "secret", OAUTH_TOKEN: "secret", CI_JOB_TOKEN: "secret" };
  /** The variables each glab call runs without. */
  const hidden = (gitlab: FakeGitLab) => gitlab.calls
    .filter(({ command }) => command === "glab")
    .map(({ options }) => Object.entries(options?.env ?? {}).filter(([, value]) => value === undefined).map(([name]) => name).sort());

  it("runs every glab command without them for a server that is not the user's default one", async () => {
    const gitlab = new FakeGitLab();
    const other = new GitLabClient(gitlab, "gitlab.com", { ...secrets, GITLAB_HOST: "git.example.com" });

    await other.verifyPrerequisites();
    await other.loadOverview(mrUrl);
    await other.clonePullRequest(mrUrl, "/work/review");

    expect(hidden(gitlab).length).toBeGreaterThan(6);
    expect(hidden(gitlab).every((names) => JSON.stringify(names) === JSON.stringify(credentials))).toBe(true);
    // The clone still names the server for glab, and never carries a credential of its own.
    const clone = gitlab.calls.find(({ args }) => args[1] === "clone");
    expect(clone?.options?.env).toMatchObject({ GITLAB_HOST: "gitlab.com", GIT_TERMINAL_PROMPT: "0" });
    expect(Object.values(clone?.options?.env ?? {})).not.toContain("secret");
  });

  it("hides them from a server named only by a URL, whatever the environment says about itself", async () => {
    const gitlab = new FakeGitLab();

    await new GitLabClient(gitlab, "evil.example", secrets).verifyPrerequisites();

    expect(hidden(gitlab)).toEqual([credentials, credentials]);
  });

  it.each([
    ["gitlab.com when no default is set", "gitlab.com", {}],
    ["the server in GITLAB_HOST, given with its port", "git.example.com", { GITLAB_HOST: "git.example.com:8443" }],
    ["the server in GITLAB_HOST given as an address", "git.example.com", { GITLAB_HOST: "https://Git.Example.com/" }],
    ["the server in GITLAB_URI", "git.example.com", { GITLAB_URI: "git.example.com" }],
    ["the server in GL_HOST", "git.example.com", { GL_HOST: "git.example.com" }],
  ])("leaves them to glab for the default server: %s", async (_name, host, env) => {
    const gitlab = new FakeGitLab();

    await new GitLabClient(gitlab, host, { ...secrets, ...env }).verifyPrerequisites();

    expect(hidden(gitlab)).toEqual([[], []]);
  });
});

describe("GitLabClient keeps glab from reporting each command", () => {
  it("turns glab's usage reports off for its own commands, because each report is one more request to wait for", async () => {
    const gitlab = new FakeGitLab();
    const gitLab = client(gitlab);

    await gitLab.verifyPrerequisites();
    const { pullRequest } = await gitLab.loadPullRequest(mrUrl);
    await gitLab.publishReview(
      pullRequest,
      { confirmed: true, event: "REQUEST_CHANGES", body: "One fix.", selectedCommentIds: [] },
      [{ id: "S1", type: "line", body: "Comment S1.", path: "src/example.ts", line: 2, side: "RIGHT" }],
    );
    await gitLab.clonePullRequest(mrUrl, "/work/review");

    const commands = gitlab.calls.filter(({ command }) => command === "glab");
    expect(commands.length).toBeGreaterThan(15);
    expect(commands.filter(({ options }) => options?.env?.GLAB_SEND_TELEMETRY !== "0").map(({ args }) => args.join(" "))).toEqual([]);
  });
});

describe("GitLabClient with a server on a port of its own", () => {
  it("names the server to glab without the port, and keeps the port in every link", async () => {
    const gitlab = new FakeGitLab();
    const url = "https://git.example.com:8443/acme/platform/widgets/-/merge_requests/42";
    const host = client(gitlab, "git.example.com");

    await host.verifyPrerequisites();
    const { pullRequest } = await host.loadPullRequest(url);

    expect(pullRequest.url).toBe(url);
    expect(host.fileUrl(pullRequest, "src/example.ts")).toBe("https://git.example.com:8443/acme/platform/widgets/-/blob/head-sha/src/example.ts");
    expect(host.commitUrl(pullRequest, "head-sha")).toBe("https://git.example.com:8443/acme/platform/widgets/-/commit/head-sha");
    const named = gitlab.calls.filter(({ args }) => args.includes("--hostname")).map(({ args }) => args[args.indexOf("--hostname") + 1]);
    expect(new Set(named)).toEqual(new Set(["git.example.com"]));
    expect(gitlab.calls.find(({ args }) => args[0] === "mr")?.args)
      .toEqual(["mr", "diff", "42", "--repo", "https://git.example.com/acme/platform/widgets", "--raw"]);
  });
});

describe("GitLabClient loads a merge request for a review session", () => {
  it("fills the same pull request shape as GitHub, with the line counts taken from the diff", async () => {
    const gitlab = new FakeGitLab();

    const loaded = await client(gitlab).loadPullRequest(mrUrl);

    expect(loaded.pullRequest).toEqual({
      additions: 3,
      author: { login: "octocat" },
      baseRefName: "main",
      baseRefOid: "target-sha",
      body: "Make the answer reusable.",
      changedFiles: 2,
      commits: [
        { oid: "first-sha", messageHeadline: "Return the correct answer", committedDate: "2026-07-14T12:00:00Z", authors: [{ login: "octocat" }] },
        { oid: "head-sha", messageHeadline: "Explain the answer", committedDate: "2026-07-14T12:15:00Z", authors: [{ login: "Someone Else" }] },
      ],
      deletions: 1,
      files: [
        { path: "src/example.ts", additions: 2, deletions: 1 },
        { path: "docs/notes.md", additions: 1, deletions: 0 },
      ],
      headRefName: "fix-answer",
      headRefOid: "head-sha",
      id: "9001",
      number: 42,
      title: "Return the correct answer",
      url: mrUrl,
      diffRefs,
    });
    expect(loaded.patch).toBe(patch);
    expect(loaded.viewedFiles).toEqual([]);
    expect(gitlab.calls.find(({ args }) => args[0] === "mr")?.args)
      .toEqual(["mr", "diff", "42", "--repo", "https://gitlab.com/acme/platform/widgets", "--raw"]);
    expect(api(gitlab)).toContain("projects/acme%2Fplatform%2Fwidgets/merge_requests/42 --hostname gitlab.com");
    expect(api(gitlab)).toContain(
      "projects/acme%2Fplatform%2Fwidgets/merge_requests/42/commits?per_page=100 --hostname gitlab.com --paginate --output ndjson",
    );
  });

  it("shows the existing discussion in the session", async () => {
    const gitlab = new FakeGitLab();
    gitlab.discussions = [{
      notes: [{ id: 10, type: null, body: "Why now?", author: { username: "maintainer" }, created_at: "2026-07-14T12:00:00Z", system: false }],
    }];

    const { discussion } = await client(gitlab).loadPullRequest(mrUrl);

    expect(discussion).toEqual([{
      id: "conversation-10",
      kind: "conversation",
      author: { login: "maintainer" },
      body: "Why now?",
      createdAt: "2026-07-14T12:00:00Z",
      url: `${mrUrl}#note_10`,
    }]);
  });

  it("has no viewed files to set, so a session reports them as unsupported", () => {
    expect("setFileViewed" in client(new FakeGitLab())).toBe(false);
  });

  it("waits for GitLab to finish the diff of a fresh push", async () => {
    const gitlab = new FakeGitLab();
    gitlab.mergeRequest = { ...gitlab.mergeRequest, sha: "newer-sha" };
    const empty = new FakeGitLab();
    empty.mergeRequest = { ...empty.mergeRequest, diff_refs: null };

    for (const server of [gitlab, empty]) {
      await expect(client(server).loadPullRequest(mrUrl))
        .rejects.toThrow("GitLab is still preparing the diff of this merge request. Try again in a moment.");
    }
  });

  it("reads the head commit a publish is checked against", async () => {
    expect(await client(new FakeGitLab()).getHeadSha(mrUrl)).toBe("head-sha");
  });

  it("links to a file at the reviewed commit and to a commit", async () => {
    const gitlab = new FakeGitLab();
    const { pullRequest } = await client(gitlab).loadPullRequest(mrUrl);

    expect(client(gitlab).fileUrl(pullRequest, "src/a file.ts"))
      .toBe("https://gitlab.com/acme/platform/widgets/-/blob/head-sha/src/a%20file.ts");
    expect(client(gitlab).commitUrl(pullRequest, "abc123")).toBe("https://gitlab.com/acme/platform/widgets/-/commit/abc123");
  });

  it("loads both sides of a file by their blob ids, and by path at the merge base and the head otherwise", async () => {
    const gitlab = new FakeGitLab();
    const { pullRequest } = await client(gitlab).loadPullRequest(mrUrl);
    gitlab.blobs = { "1111111111111111111111111111111111111111": "old by blob", "2222222222222222222222222222222222222222": "new by blob" };
    gitlab.files = { "src/old-name.ts@merge-base-sha": "old by path", "src/example.ts@head-sha": "new by path" };

    const byBlob = await client(gitlab).loadFileContext(pullRequest, {
      path: "src/example.ts",
      previousPath: "src/old-name.ts",
      oldObjectId: "1111111111111111111111111111111111111111",
      newObjectId: "2222222222222222222222222222222222222222",
    });
    const byPath = await client(gitlab).loadFileContext(pullRequest, {
      path: "src/example.ts", previousPath: "src/old-name.ts", oldObjectId: "1111111", newObjectId: "2222222",
    });
    const added = await client(gitlab).loadFileContext(pullRequest, {
      path: "src/example.ts", oldObjectId: "0000000000000000000000000000000000000000", newObjectId: "2222222",
    });

    expect(byBlob).toEqual({ oldContent: "old by blob", newContent: "new by blob" });
    expect(byPath).toEqual({ oldContent: "old by path", newContent: "new by path" });
    expect(added).toEqual({ oldContent: null, newContent: "new by path" });
  });

  it("refuses a URL of another server, and one that is not a merge request", async () => {
    const gitlab = new FakeGitLab();

    await expect(client(gitlab).loadPullRequest("https://git.example.com/acme/widgets/-/merge_requests/42"))
      .rejects.toThrow("Expected a URL on gitlab.com, not on git.example.com.");
    await expect(client(gitlab).loadPatch("https://gitlab.com/acme/widgets/-/issues/42")).rejects.toThrow("/-/merge_requests/123");
    await expect(client(gitlab).loadIssue(mrUrl)).rejects.toThrow("/-/issues/123");
    expect(gitlab.calls).toEqual([]);
  });
});

describe("GitLabClient reads for the review agent", () => {
  it("describes the merge request in the fields every host fills", async () => {
    const gitlab = new FakeGitLab();
    gitlab.mergeRequest = { ...gitlab.mergeRequest, state: "merged", draft: true };
    gitlab.closedIssues = [
      { web_url: "https://gitlab.com/acme/platform/widgets/-/work_items/7", title: "The answer is wrong" },
      { title: "PROJ-12 lives in Jira" },
    ];

    expect(await client(gitlab).loadOverview(mrUrl)).toEqual({
      url: mrUrl,
      number: 42,
      title: "Return the correct answer",
      body: "Make the answer reusable.",
      author: "octocat",
      baseRefName: "main",
      baseRefOid: "target-sha",
      headRefName: "fix-answer",
      headRefOid: "head-sha",
      headFetchRef: "refs/merge-requests/42/head",
      state: "merged",
      isDraft: true,
      labels: ["bug", "backend"],
      commits: [
        { oid: "first-sha", messageHeadline: "Return the correct answer", committedDate: "2026-07-14T12:00:00Z", authors: ["octocat"] },
        { oid: "head-sha", messageHeadline: "Explain the answer", committedDate: "2026-07-14T12:15:00Z", authors: ["Someone Else"] },
      ],
      files: [
        { path: "src/example.ts", additions: 2, deletions: 1 },
        { path: "docs/notes.md", additions: 1, deletions: 0 },
      ],
      linkedIssues: [{ url: "https://gitlab.com/acme/platform/widgets/-/work_items/7", title: "The answer is wrong" }],
    });
  });

  it("counts a merge request GitLab is merging right now as open", async () => {
    const gitlab = new FakeGitLab();
    gitlab.mergeRequest = { ...gitlab.mergeRequest, state: "locked", description: null, draft: undefined };

    expect(await client(gitlab).loadOverview(mrUrl)).toMatchObject({ state: "open", isDraft: false, body: "" });
  });

  it("prints the discussion with the state of each thread", async () => {
    const gitlab = new FakeGitLab();
    const position = { old_path: "src/old-name.ts", new_path: "src/example.ts", old_line: null, new_line: 2, head_sha: "head-sha" };
    gitlab.discussions = [{
      notes: [
        { id: 12, type: "DiffNote", body: "Hard-coded.", author: { username: "reviewer" }, created_at: "2026-07-14T12:26:00Z", system: false, resolved: true, position },
        { id: 13, type: "DiffNote", body: "Fixed.", author: { username: "octocat" }, created_at: "2026-07-14T12:40:00Z", system: false, resolved: true, position },
      ],
    }];

    expect(await client(gitlab).loadDiscussion(mrUrl)).toEqual([
      {
        id: "inline-12", kind: "inline", author: "reviewer", body: "Hard-coded.", createdAt: "2026-07-14T12:26:00Z",
        url: `${mrUrl}#note_12`, path: "src/example.ts", line: 2, side: "RIGHT", outdated: false, resolved: true,
      },
      {
        id: "inline-13", kind: "inline", author: "octocat", body: "Fixed.", createdAt: "2026-07-14T12:40:00Z",
        url: `${mrUrl}#note_13`, path: "src/example.ts", line: 2, side: "RIGHT", outdated: false, resolved: true, replyTo: "inline-12",
      },
    ]);
  });

  it("reads an issue with its comments, without system notes", async () => {
    const gitlab = new FakeGitLab();
    gitlab.issue = {
      iid: 7, title: "The answer is wrong", description: null, state: "opened",
      author: { username: "reporter" }, web_url: "https://gitlab.com/acme/platform/widgets/-/work_items/7",
    };
    gitlab.issueNotes = [
      { body: "Confirmed.", author: { username: "maintainer" }, created_at: "2026-07-13T09:00:00Z", system: false },
      { body: "added ~bug label", author: { username: "maintainer" }, created_at: "2026-07-13T09:01:00Z", system: true },
    ];

    const issue = {
      url: "https://gitlab.com/acme/platform/widgets/-/work_items/7",
      number: 7,
      title: "The answer is wrong",
      body: "",
      state: "open",
      author: "reporter",
      comments: [{ author: "maintainer", body: "Confirmed.", createdAt: "2026-07-13T09:00:00Z" }],
    };
    expect(await client(gitlab).loadIssue("https://gitlab.com/acme/platform/widgets/-/issues/7")).toEqual(issue);
    expect(await client(gitlab).loadIssue("https://gitlab.com/acme/platform/widgets/-/work_items/7")).toEqual(issue);

    gitlab.issue = { ...gitlab.issue, state: "closed" };
    expect((await client(gitlab).loadIssue("https://gitlab.com/acme/platform/widgets/-/issues/7")).state).toBe("closed");
  });

  it("reports the jobs of the head pipeline in words every host shares", async () => {
    const gitlab = new FakeGitLab();
    gitlab.jobs = [
      { name: "test", stage: "test", status: "failed", web_url: "https://gitlab.com/acme/platform/widgets/-/jobs/1", allow_failure: false },
      { name: "lint", stage: "test", status: "success", web_url: "https://gitlab.com/acme/platform/widgets/-/jobs/2" },
      { name: "flaky", stage: "test", status: "failed", allow_failure: true },
      { name: "build", stage: "build", status: "running" },
      { name: "queued", status: "created" },
      { name: "deploy", stage: "deploy", status: "manual" },
      { name: "docs", stage: "deploy", status: "skipped" },
      { name: "stopped", stage: "deploy", status: "canceled" },
    ];
    gitlab.bridges = [{ name: "downstream", stage: "deploy", status: "pending" }];

    expect(await client(gitlab).loadChecks(mrUrl)).toEqual([
      { name: "test", state: "failed", workflow: "test", url: "https://gitlab.com/acme/platform/widgets/-/jobs/1" },
      { name: "lint", state: "passed", workflow: "test", url: "https://gitlab.com/acme/platform/widgets/-/jobs/2" },
      { name: "flaky", state: "failed", workflow: "test", description: "Allowed to fail" },
      { name: "build", state: "pending", workflow: "build" },
      { name: "queued", state: "pending" },
      { name: "deploy", state: "skipped", workflow: "deploy" },
      { name: "docs", state: "skipped", workflow: "deploy" },
      { name: "stopped", state: "cancelled", workflow: "deploy" },
      { name: "downstream", state: "pending", workflow: "deploy" },
    ]);
  });

  it("reports no checks for a merge request without a pipeline", async () => {
    const gitlab = new FakeGitLab();
    gitlab.mergeRequest = { ...gitlab.mergeRequest, head_pipeline: null };

    expect(await client(gitlab).loadChecks(mrUrl)).toEqual([]);
    expect(api(gitlab).some((call) => call.includes("pipelines"))).toBe(false);
  });

  it("reads a file at the head, and with base at the merge base, the left side of the diff", async () => {
    const gitlab = new FakeGitLab();
    gitlab.files = { "src/an example.ts@head-sha": "new\n", "src/an example.ts@merge-base-sha": "old\n", "src/an example.ts@target-sha": "tip\n" };

    expect(await client(gitlab).loadFile(mrUrl, "src/an example.ts", "head")).toBe("new\n");
    expect(await client(gitlab).loadFile(mrUrl, "src/an example.ts", "base")).toBe("old\n");
    expect(api(gitlab)).toContain(
      "projects/acme%2Fplatform%2Fwidgets/repository/files/src%2Fan%20example.ts/raw?ref=merge-base-sha --hostname gitlab.com",
    );
  });

  it("says where a file is missing, refuses binary files, and reads only a path inside the repository", async () => {
    const gitlab = new FakeGitLab();
    gitlab.files = { "logo.png@head-sha": "PNG\0data" };

    await expect(client(gitlab).loadFile(mrUrl, "src/gone.ts", "head"))
      .rejects.toThrow("src/gone.ts does not exist at the head of the merge request.");
    await expect(client(gitlab).loadFile(mrUrl, "logo.png", "head")).rejects.toThrow("logo.png is a binary file, so its text cannot be shown.");
    const before = gitlab.calls.length;
    for (const path of ["", "/etc/passwd", "../other/secret.ts", "src/../../x"]) {
      await expect(client(gitlab).loadFile(mrUrl, path, "head"))
        .rejects.toThrow("Expected the path of a file in the repository, such as src/app.ts");
    }
    expect(gitlab.calls).toHaveLength(before);
  });

  it("clones through glab with the head of the merge request, and checks it out without the host", async () => {
    const gitlab = new FakeGitLab();
    const git = ["-C", "/work/review", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

    const clone = await client(gitlab, "gitlab.com").clonePullRequest(mrUrl, "/work/review");

    expect(clone).toEqual({ directory: "/work/review", headOid: "head-sha", mergeBaseOid: "cloned-merge-base-sha" });
    const [cloneCall, ...gitCalls] = gitlab.calls.slice(1);
    expect(cloneCall).toMatchObject({
      command: "glab",
      args: [
        "repo", "clone", "acme/platform/widgets", "/work/review", "--",
        "--quiet", "--no-tags", "--no-checkout",
        "--config", "remote.origin.fetch=+refs/merge-requests/42/head:refs/remotes/origin/merge-requests/42",
      ],
      // The server is named for glab, and git may never stop to ask for a password. glab starts outside any
      // checkout, because it would take the server from a checkout's remote instead.
      options: { cwd: tmpdir(), env: { GITLAB_HOST: "gitlab.com", GIT_TERMINAL_PROMPT: "0" } },
    });
    expect(gitCalls.map(({ command, args }) => [command, ...args])).toEqual([
      [
        "git", ...git, "-c", "filter.lfs.smudge=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false",
        "checkout", "--quiet", "--detach", "refs/remotes/origin/merge-requests/42",
      ],
      ["git", ...git, "rev-parse", "HEAD"],
      ["git", ...git, "merge-base", "HEAD", "refs/remotes/origin/main"],
    ]);
  });

  it("clones into the directory as the caller sees it, although glab starts elsewhere", async () => {
    const gitlab = new FakeGitLab();

    const clone = await client(gitlab).clonePullRequest(mrUrl, "review");

    expect(clone.directory).toBe(resolve("review"));
    expect(gitlab.calls.find(({ args }) => args[1] === "clone")?.args[3]).toBe(resolve("review"));
    expect(gitlab.calls.filter(({ command }) => command === "git").every(({ args }) => args[1] === resolve("review"))).toBe(true);
  });

  it("refuses a clone that is not at the head of the merge request, such as one of another project", async () => {
    const gitlab = new FakeGitLab();
    gitlab.clonedHead = "another-sha";

    await expect(client(gitlab).clonePullRequest(mrUrl, "/work/review")).rejects.toThrow(
      "The clone in /work/review is not this merge request: it is at another-sha, and the merge request is at head-sha. Clone again into another directory.",
    );
  });

  it("says why a clone failed", async () => {
    const gitlab = new FakeGitLab();
    gitlab.cloneFails = "fatal: could not read from remote repository";

    await expect(client(gitlab).clonePullRequest(mrUrl, "/work/review"))
      .rejects.toThrow("Could not clone acme/platform/widgets. fatal: could not read from remote repository");
    expect(gitlab.calls.some(({ command }) => command === "git")).toBe(false);
  });
});

describe("GitLabClient publishes a review", () => {
  const mergeRequest = "projects/acme%2Fplatform%2Fwidgets/merge_requests/42";
  const comment = (id: string, fields: Partial<ReviewComment>): ReviewComment => ({ id, type: "line", body: `Comment ${id}.`, ...fields });
  const added = comment("S1", { path: "src/example.ts", line: 2, side: "RIGHT" });
  const removed = comment("H1", { path: "src/example.ts", line: 2, side: "LEFT", author: "user" });
  const unchanged = comment("H2", { path: "src/example.ts", line: 4, side: "RIGHT", author: "user" });
  const general = comment("G1", { type: "general" });
  const request = (event: PublishRequest["event"], body = "Overall this needs one fix."): PublishRequest =>
    ({ confirmed: true, event, body, selectedCommentIds: [] });

  async function setUp() {
    const gitlab = new FakeGitLab();
    const { pullRequest } = await client(gitlab).loadPullRequest(mrUrl);
    gitlab.calls.length = 0;
    gitlab.timeline.length = 0;
    return { gitlab, pullRequest };
  }
  const isRead = (args: string[]) => !args.includes("--method");
  const savesDraft = (args: string[]) => args[1] === `${mergeRequest}/draft_notes` && args.includes("POST");
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => comment(`S${index + 1}`, { path: "src/example.ts", line: 2, side: "RIGHT" }));
  const later = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

  it("saves the comments as drafts on their lines and publishes them with the summary as one review", async () => {
    const { gitlab, pullRequest } = await setUp();

    const published = await client(gitlab).publishReview(pullRequest, request("COMMENT"), [added, removed, unchanged, general]);

    expect(published).toEqual({ url: mrUrl, state: "COMMENTED" });
    const place = { position_type: "text", ...diffRefs, old_path: "src/old-name.ts", new_path: "src/example.ts" };
    expect(gitlab.published.map(({ note, position }) => ({ note, position }))).toEqual([
      { note: "Comment S1.", position: { ...place, new_line: 2 } },
      { note: "Comment H1.", position: { ...place, old_line: 2 } },
      { note: "Comment H2.", position: { ...place, old_line: 3, new_line: 4 } },
    ]);
    expect(gitlab.summaries).toEqual(["Overall this needs one fix."]);
    expect(gitlab.bulkPublishRequests).toEqual([{ note: "Overall this needs one fix.", reviewer_state: "reviewed" }]);
    expect(gitlab.drafts).toEqual([]);
    expect(gitlab.writes).toEqual([
      `POST ${mergeRequest}/draft_notes`,
      `POST ${mergeRequest}/draft_notes`,
      `POST ${mergeRequest}/draft_notes`,
      `POST ${mergeRequest}/draft_notes/bulk_publish`,
    ]);
  });

  it("runs the checks that write nothing at the same time, because each is a glab command to wait for", async () => {
    const { gitlab, pullRequest } = await setUp();

    await client(gitlab).publishReview(pullRequest, request("APPROVE"), [added]);

    // The server's version, the merge request, the approvals, the latest notes, the user's drafts, and the diff.
    expect(gitlab.mostAtOnce(isRead)).toBe(6);
    const firstWrite = gitlab.calls.findIndex(({ args }) => !isRead(args));
    expect(gitlab.calls.slice(0, firstWrite).map(({ args }) => args.slice(0, 2).join(" "))).toEqual([
      "api version",
      `api ${mergeRequest}`,
      `api ${mergeRequest}/approvals`,
      `api ${mergeRequest}/notes?sort=desc&order_by=created_at&per_page=20`,
      `api ${mergeRequest}/draft_notes?per_page=100`,
      "mr diff",
    ]);
  });

  it("saves ten comments at a time, so a long review does not wait for one glab command after another", async () => {
    const { gitlab, pullRequest } = await setUp();

    await client(gitlab).publishReview(pullRequest, request("COMMENT"), many(23));

    expect(gitlab.mostAtOnce(savesDraft)).toBe(10);
    expect(gitlab.published.map(({ note }) => note).sort()).toEqual(many(23).map(({ body }) => body).sort());
    expect(gitlab.drafts).toEqual([]);
  });

  it("labels every body it sends as JSON, because GitLab ignores the fields of one that is not", async () => {
    const { gitlab, pullRequest } = await setUp();

    await client(gitlab).publishReview(pullRequest, request("APPROVE"), [added]);

    const withBody = gitlab.calls.filter(({ input }) => input !== undefined);
    expect(withBody.map(({ args }) => args[1])).toEqual([
      `${mergeRequest}/draft_notes`, `${mergeRequest}/draft_notes/bulk_publish`, `${mergeRequest}/approve`,
    ]);
    for (const { args } of withBody) {
      expect(args.slice(-4)).toEqual(["--input", "-", "--header", "Content-Type: application/json"]);
    }
  });

  it("places a comment in a file whose name has characters outside ASCII", async () => {
    const gitlab = new FakeGitLab();
    // git writes such a name as a quoted string of bytes, and GitLab hands the patch on as it is.
    gitlab.patch = [
      'diff --git "a/docs/caf\\303\\251.md" "b/docs/caf\\303\\251.md"',
      "index 1111111..2222222 100644",
      '--- "a/docs/caf\\303\\251.md"',
      '+++ "b/docs/caf\\303\\251.md"',
      "@@ -1 +1,2 @@",
      " Menu",
      "+Espresso",
      "",
    ].join("\n");
    const loaded = await client(gitlab).loadPullRequest(mrUrl);

    expect(loaded.pullRequest.files).toEqual([{ path: "docs/café.md", additions: 1, deletions: 0 }]);
    expect(loaded.patch).toContain("+++ b/docs/café.md");

    await client(gitlab).publishReview(loaded.pullRequest, request("COMMENT"), [comment("S1", { path: "docs/café.md", line: 2, side: "RIGHT" })]);

    expect(gitlab.published[0].position).toMatchObject({ old_path: "docs/café.md", new_path: "docs/café.md", new_line: 2 });
  });

  it("sends no summary when the review has none", async () => {
    const { gitlab, pullRequest } = await setUp();

    await client(gitlab).publishReview(pullRequest, request("COMMENT", ""), [added]);

    expect(gitlab.bulkPublishRequests).toEqual([{ reviewer_state: "reviewed" }]);
    expect(gitlab.summaries).toEqual([]);
  });

  it("never lets review text run a GitLab quick action", async () => {
    const { gitlab, pullRequest } = await setUp();

    await client(gitlab).publishReview(
      pullRequest,
      request("COMMENT", "Not ready.\n/merge"),
      [comment("S1", { path: "src/example.ts", line: 2, side: "RIGHT", body: "Do not ship this.\n/approve" })],
    );

    expect(gitlab.published[0].note).toBe("Do not ship this.\n\\/approve");
    expect(gitlab.summaries).toEqual(["Not ready.\n\\/merge"]);
  });

  it("requests changes, and says so only when GitLab recorded it", async () => {
    const { gitlab, pullRequest } = await setUp();

    expect(await client(gitlab).publishReview(pullRequest, request("REQUEST_CHANGES"), [added]))
      .toEqual({ url: mrUrl, state: "CHANGES_REQUESTED" });
    expect(gitlab.bulkPublishRequests).toEqual([{ note: "Overall this needs one fix.", reviewer_state: "requested_changes" }]);
  });

  it("asks who the user is and what GitLab recorded for the reviewers at the same time", async () => {
    const { gitlab, pullRequest } = await setUp();

    await client(gitlab).publishReview(pullRequest, request("REQUEST_CHANGES"), [added]);

    expect(gitlab.mostAtOnce((args) => args[1] === "user" || args[1] === `${mergeRequest}/reviewers?per_page=100`)).toBe(2);
  });

  it("reports a plain review when GitLab does not let the user request changes", async () => {
    const { gitlab, pullRequest } = await setUp();
    gitlab.mayRequestChanges = false;

    expect(await client(gitlab).publishReview(pullRequest, request("REQUEST_CHANGES"), [added])).toEqual({
      url: mrUrl,
      state: "COMMENTED",
      warning: "The review is published, but GitLab did not record a change request. Only someone who may approve this merge request can request changes.",
    });
    expect(gitlab.published).toHaveLength(1);
  });

  describe("for someone GitLab does not list as a reviewer, such as the author", () => {
    it("knows the change request from GitLab's system note", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.listedAsReviewer = false;

      expect(await client(gitlab).publishReview(pullRequest, request("REQUEST_CHANGES"), [added]))
        .toEqual({ url: mrUrl, state: "CHANGES_REQUESTED" });
    });

    it("does not take a change request from an earlier review for this one", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.listedAsReviewer = false;
      gitlab.mayRequestChanges = false;
      gitlab.notes.unshift({ id: 39, body: "requested changes", system: true, author: { username: "reviewer" } });

      const published = await client(gitlab).publishReview(pullRequest, request("REQUEST_CHANGES"), [added]);

      expect(published.state).toBe("COMMENTED");
      expect(published.warning).toContain("GitLab did not record a change request.");
    });

    it("does not take someone else's change request for this one", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.listedAsReviewer = false;
      gitlab.mayRequestChanges = false;
      gitlab.rejectDraft = () => {
        // Someone else requests changes while this review is being published.
        gitlab.notes.push({ id: 500, body: "requested changes", system: true, author: { username: "someone-else" } });
        return undefined;
      };

      expect((await client(gitlab).publishReview(pullRequest, request("REQUEST_CHANGES"), [added])).state).toBe("COMMENTED");
    });
  });

  it("publishes the review first and then approves the reviewed commit", async () => {
    const { gitlab, pullRequest } = await setUp();

    expect(await client(gitlab).publishReview(pullRequest, request("APPROVE"), [added])).toEqual({ url: mrUrl, state: "APPROVED" });
    expect(gitlab.approvedWith).toEqual([{ sha: "head-sha" }]);
    expect(gitlab.bulkPublishRequests).toEqual([{ note: "Overall this needs one fix." }]);
    expect(gitlab.writes).toEqual([
      `POST ${mergeRequest}/draft_notes`,
      `POST ${mergeRequest}/draft_notes/bulk_publish`,
      `POST ${mergeRequest}/approve`,
    ]);
  });

  it("does not approve twice", async () => {
    const { gitlab, pullRequest } = await setUp();
    gitlab.approvals = { user_can_approve: false, user_has_approved: true };

    expect(await client(gitlab).publishReview(pullRequest, request("APPROVE"), [])).toEqual({ url: mrUrl, state: "APPROVED" });
    expect(gitlab.approvedWith).toEqual([]);
  });

  describe("refuses before it writes anything", () => {
    it("when the user may not approve", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.approvals = { user_can_approve: false, user_has_approved: false };

      await expect(client(gitlab).publishReview(pullRequest, request("APPROVE"), [added]))
        .rejects.toThrow("GitLab does not let you approve this merge request. Publish the review as a comment instead.");
      expect(gitlab.writes).toEqual([]);
    });

    it("when the server is too old to publish a review in one call", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.version = "19.1.4-ee";

      const refused = client(gitlab).publishReview(pullRequest, request("COMMENT"), [added]);

      await expect(refused).rejects.toBeInstanceOf(UnsupportedByHostError);
      await expect(refused).rejects.toThrow("Publishing a review needs GitLab 19.2 or newer, and gitlab.com runs 19.1.4-ee.");
      expect(gitlab.writes).toEqual([]);
    });

    it("when it cannot tell how old the server is", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.version = "unknown";

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added])).rejects.toBeInstanceOf(UnsupportedByHostError);
      expect(gitlab.writes).toEqual([]);
    });

    it.each([
      ["a newer head", { head_sha: "newer-sha" }, { sha: "newer-sha" }],
      ["a rebase", { base_sha: "other-base" }, {}],
      ["a new diff against a newer target", { start_sha: "newer-target" }, {}],
    ])("when the merge request changed: %s", async (_name, refs, fields) => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.mergeRequest = { ...gitlab.mergeRequest, ...fields, diff_refs: { ...diffRefs, ...refs } };

      const refused = client(gitlab).publishReview(pullRequest, request("COMMENT"), [added]);

      await expect(refused).rejects.toBeInstanceOf(StalePullRequestError);
      await expect(refused).rejects.toThrow("The merge request changed after the review was generated.");
      expect(gitlab.writes).toEqual([]);
    });

    it("for the first reason in the order of the checks, also when a later check fails sooner", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.version = "19.1.4-ee";
      gitlab.mergeRequest = { ...gitlab.mergeRequest, diff_refs: { ...diffRefs, base_sha: "other-base" } };
      gitlab.cannotReadDrafts = true;
      gitlab.waitsBefore = (args) => (args[1] === "version" ? later(20) : args[1] === mergeRequest ? later(10) : undefined);

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added])).rejects.toBeInstanceOf(UnsupportedByHostError);

      gitlab.version = "19.7.0";
      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added])).rejects.toBeInstanceOf(StalePullRequestError);
      expect(gitlab.writes).toEqual([]);
    });

    it("when the user already has drafts there, because GitLab would publish them too", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.drafts = [{ id: 1, note: "A private thought." }];

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added])).rejects.toThrow(
        "You have 1 unpublished draft comment on this merge request in GitLab. Publishing this review would send them too. Publish or delete them in GitLab first.",
      );
      expect(gitlab.writes).toEqual([]);
      expect(gitlab.drafts).toEqual([{ id: 1, note: "A private thought." }]);
    });

    it("when a comment is not on a line of the diff", async () => {
      const { gitlab, pullRequest } = await setUp();

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [
        added,
        comment("S9", { path: "src/example.ts", line: 90, side: "RIGHT" }),
      ])).rejects.toThrow("Comment S9 (src/example.ts:90) is not on a line of the merge request diff.");
      expect(gitlab.writes).toEqual([]);
    });
  });

  describe("when GitLab rejects a comment", () => {
    it("removes the drafts it already saved and publishes nothing", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.rejectDraft = ({ note }) => (note === "Comment H1." ? "400 Bad request - Note position is invalid" : undefined);

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added, removed, unchanged]))
        .rejects.toThrow("GitLab rejected the comment on src/example.ts:2. 400 Bad request - Note position is invalid (HTTP 400)");
      expect(gitlab.drafts).toEqual([]);
      expect(gitlab.published).toEqual([]);
      expect(gitlab.summaries).toEqual([]);
      expect(gitlab.bulkPublishRequests).toEqual([]);
    });

    it("publishes nothing when GitLab saved a draft that it cannot place in the diff", async () => {
      const { gitlab, pullRequest } = await setUp();
      // GitLab accepts such a draft and would drop it only while publishing, after the other comments went out.
      gitlab.placesDraft = (position) => position.new_path !== "docs/notes.md";

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [
        added,
        comment("S2", { path: "docs/notes.md", line: 1, side: "RIGHT" }),
        unchanged,
      ])).rejects.toThrow("GitLab could not place the comment on docs/notes.md:1 in the diff of the merge request.");
      expect(gitlab.drafts).toEqual([]);
      expect(gitlab.published).toEqual([]);
      expect(gitlab.bulkPublishRequests).toEqual([]);
    });

    it("starts no further comment, and removes the ones that were already on their way", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.rejectDraft = ({ note }) => (note === "Comment S1." ? "400 Bad request" : undefined);

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), many(23))).rejects.toThrow("GitLab rejected the comment");
      expect(gitlab.writes).toEqual([
        ...Array.from({ length: 10 }, () => `POST ${mergeRequest}/draft_notes`),
        ...Array.from({ length: 9 }, (_, index) => `DELETE ${mergeRequest}/draft_notes/${700 + index}`),
      ]);
      expect(gitlab.drafts).toEqual([]);
    });

    it("waits for a comment GitLab is still saving before it removes the drafts, so none is left behind", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.rejectDraft = ({ note }) => (note === "Comment S2." ? "400 Bad request" : undefined);
      gitlab.waitsBefore = (_args, input) => (input?.includes("Comment S3.") ? later(20) : undefined);

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), many(3))).rejects.toThrow("GitLab rejected the comment");
      // A draft that arrived after the others were removed would stay in GitLab and go out with the next review.
      await later(40);
      expect(gitlab.drafts).toEqual([]);
      expect(gitlab.published).toEqual([]);
    });

    it("names the first rejected comment in the order of the review, also when GitLab rejects a later one sooner", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.rejectDraft = ({ note }) => (note === "Comment S1." || note === "Comment H2." ? "400 Bad request" : undefined);
      gitlab.waitsBefore = (_args, input) => (input?.includes("Comment S1.") ? later(20) : undefined);

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added, unchanged]))
        .rejects.toThrow("GitLab rejected the comment on src/example.ts:2. 400 Bad request (HTTP 400)");
    });

    it("names the drafts it could not remove", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.rejectDraft = ({ note }) => (note === "Comment H2." ? "400 Bad request" : undefined);
      gitlab.refuseDeletingDrafts = true;

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added, removed, unchanged])).rejects.toThrow(
        "GitLab rejected the comment on src/example.ts:4. 400 Bad request (HTTP 400) 2 draft comments could not be removed. Delete them in GitLab before you publish again.",
      );
      expect(gitlab.published).toEqual([]);
    });
  });

  describe("when GitLab refuses a request for its limit of requests", () => {
    const waits = "GitLab's limit of requests is reached. Reviewonator waits a minute and then goes on by itself.";
    const gaveUp = "GitLab's limit of requests is reached, and waiting for it did not help. Try again in a few minutes.";

    /**
     * A client whose minute of waiting passes at once. After it GitLab takes requests again, as it does when the
     * next minute starts, unless a test wants the limit to last.
     */
    function patient(gitlab: FakeGitLab, afterPause = () => { gitlab.requestsLeft = Number.POSITIVE_INFINITY; }) {
      const pauses: number[] = [];
      const said: Array<string | undefined> = [];
      const waiting = new GitLabClient(gitlab, "gitlab.com", process.env, async (milliseconds) => {
        pauses.push(milliseconds);
        // By now every request that was refused together is waiting.
        await later(5);
        afterPause();
      });
      waiting.onWaiting((reason) => said.push(reason));
      return { waiting, pauses, said };
    }

    it("waits a minute, says so, and then saves the comments and publishes the review", async () => {
      const { gitlab, pullRequest } = await setUp();
      // Enough for the four checks and for two of the five comments.
      gitlab.requestsLeft = 6;
      const { waiting, pauses, said } = patient(gitlab);

      const published = await waiting.publishReview(pullRequest, request("COMMENT"), many(5));

      expect(gitlab.refusedForLimit).toEqual(Array.from({ length: 3 }, () => `POST ${mergeRequest}/draft_notes`));
      // The comments that were refused together wait once, not a minute each.
      expect(pauses).toEqual([60_000]);
      expect(said).toEqual([waits, undefined]);
      expect(published).toEqual({ url: mrUrl, state: "COMMENTED" });
      expect(gitlab.published.map(({ note }) => note).sort()).toEqual(many(5).map(({ body }) => body).sort());
      expect(gitlab.drafts).toEqual([]);
    });

    it("waits also for the first request of a publish, which only reads", async () => {
      const { gitlab } = await setUp();
      gitlab.requestsLeft = 0;
      const { waiting, pauses } = patient(gitlab);

      expect(await waiting.getHeadSha(mrUrl)).toBe("head-sha");
      expect(pauses).toEqual([60_000]);
    });

    it("removes its drafts once GitLab takes requests again, when the limit is reached while it cleans up", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.rejectDraft = ({ note }) => (note === "Comment S1." ? "400 Bad request" : undefined);
      // Enough for the four checks and the three comments, but not for removing the two that were saved.
      gitlab.requestsLeft = 7;
      const { waiting, pauses } = patient(gitlab);

      await expect(waiting.publishReview(pullRequest, request("COMMENT"), many(3)))
        .rejects.toThrow(/^GitLab rejected the comment on src\/example\.ts:2\. 400 Bad request \(HTTP 400\)$/);
      expect(pauses).toEqual([60_000]);
      expect(gitlab.drafts).toEqual([]);
    });

    it("publishes once more after a minute when GitLab refuses the publish itself and nothing went out", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.publishesOverNoteLimit = 1;
      const { waiting, pauses, said } = patient(gitlab);

      const published = await waiting.publishReview(pullRequest, request("COMMENT"), [added, unchanged]);

      expect(pauses).toEqual([60_000]);
      expect(said).toEqual([waits, undefined]);
      expect(gitlab.bulkPublishRequests).toHaveLength(2);
      expect(published).toEqual({ url: mrUrl, state: "COMMENTED" });
      expect(gitlab.published.map(({ note }) => note)).toEqual(["Comment S1.", "Comment H2."]);
      expect(gitlab.summaries).toEqual(["Overall this needs one fix."]);
    });

    it("does not wait a second minute when its checks after the refused publish already waited", async () => {
      const { gitlab, pullRequest } = await setUp();
      // Enough for the four checks, the two comments, and the look at the drafts before publishing.
      gitlab.requestsLeft = 7;
      const { waiting, pauses } = patient(gitlab);

      const published = await waiting.publishReview(pullRequest, request("COMMENT"), [added, unchanged]);

      expect(gitlab.refusedForLimit[0]).toBe(`POST ${mergeRequest}/draft_notes/bulk_publish`);
      expect(pauses).toEqual([60_000]);
      expect(published).toEqual({ url: mrUrl, state: "COMMENTED" });
      expect(gitlab.published).toHaveLength(2);
    });

    it("never publishes again when GitLab answers with the limit after comments went out", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.bulkPublishFails = "afterComments";
      gitlab.bulkPublishFailureStatus = 429;
      const { waiting, pauses } = patient(gitlab);

      const published = await waiting.publishReview(pullRequest, request("COMMENT", ""), [added, removed]);

      expect(gitlab.bulkPublishRequests).toHaveLength(1);
      expect(pauses).toEqual([]);
      expect(published.warning).toContain("GitLab reported an error while it published the review");
      // Comments are public, so nothing may read as an invitation to publish once more.
      expect(published.warning).not.toContain("Try again");
      expect(gitlab.published).toHaveLength(2);
    });

    it("gives up when GitLab refuses the publish a second time, and leaves nothing behind", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.publishesOverNoteLimit = 2;
      const { waiting, pauses } = patient(gitlab);

      await expect(waiting.publishReview(pullRequest, request("COMMENT"), [added, unchanged]))
        .rejects.toThrow(`GitLab did not publish the review. ${gaveUp}`);
      expect(pauses).toEqual([60_000]);
      expect(gitlab.bulkPublishRequests).toHaveLength(2);
      expect(gitlab.published).toEqual([]);
      expect(gitlab.drafts).toEqual([]);
    });

    it("gives up after two minutes of a limit that does not pass, with nothing public", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.requestsLeft = 6;
      const { waiting, pauses, said } = patient(gitlab, () => {});

      await expect(waiting.publishReview(pullRequest, request("COMMENT"), many(5))).rejects.toThrow(
        `The review was not published. ${gaveUp} 2 draft comments could not be removed. Delete them in GitLab before you publish again.`,
      );
      expect(pauses).toEqual([60_000, 60_000]);
      expect(said).toEqual([waits, undefined, waits, undefined]);
      // The cleanup does not wait once more for the limit the comments already waited for.
      expect(gitlab.writes.filter((write) => write.startsWith("DELETE"))).toHaveLength(1);
      expect(gitlab.published).toEqual([]);
      expect(gitlab.bulkPublishRequests).toEqual([]);
    });
  });

  describe("when the user's drafts change while the review is being saved", () => {
    it("removes its own drafts and publishes nothing, because GitLab would publish the other draft too", async () => {
      const { gitlab, pullRequest } = await setUp();
      const other = { id: 9, note: "Written in GitLab meanwhile." };
      gitlab.rejectDraft = () => {
        if (!gitlab.drafts.includes(other)) gitlab.drafts.push(other);
        return undefined;
      };

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added, removed])).rejects.toThrow(
        "You have 1 unpublished draft comment on this merge request in GitLab. Publishing this review would send them too. Publish or delete them in GitLab first.",
      );
      expect(gitlab.drafts).toEqual([other]);
      expect(gitlab.bulkPublishRequests).toEqual([]);
    });

    it("publishes nothing when it cannot check the drafts once more", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.rejectDraft = () => {
        gitlab.cannotReadDrafts = true;
        return undefined;
      };

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added]))
        .rejects.toThrow("Could not check your draft comments before publishing.");
      expect(gitlab.drafts).toEqual([]);
      expect(gitlab.bulkPublishRequests).toEqual([]);
    });
  });

  describe("when publishing itself fails", () => {
    it("removes the drafts and fails when nothing became public, so trying again is safe", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.bulkPublishFails = "before";

      await expect(client(gitlab).publishReview(pullRequest, request("APPROVE"), [added, removed]))
        .rejects.toThrow("GitLab did not publish the review. 500 Internal Server Error (HTTP 500)");
      expect(gitlab.drafts).toEqual([]);
      expect(gitlab.published).toEqual([]);
      expect(gitlab.approvedWith).toEqual([]);
    });

    it("does not fail once the comments are public, and leaves the merge request unapproved", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.bulkPublishFails = "afterDrafts";

      expect(await client(gitlab).publishReview(pullRequest, request("APPROVE"), [added])).toEqual({
        url: mrUrl,
        state: "COMMENTED",
        warning: "GitLab reported an error while it published the review: Note is too long (HTTP 422) The merge request was not approved.",
      });
      expect(gitlab.published).toHaveLength(1);
      expect(gitlab.approvedWith).toEqual([]);
    });

    it("does not fail, or delete a draft, when comments became public although GitLab still lists every draft", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.bulkPublishFails = "afterComments";

      // Without a summary, only the new comments on the merge request say that something went out.
      expect(await client(gitlab).publishReview(pullRequest, request("COMMENT", ""), [added, removed])).toEqual({
        url: mrUrl,
        state: "COMMENTED",
        warning: "GitLab reported an error while it published the review: 500 Internal Server Error (HTTP 500) "
          + "2 draft comments of this review remained in GitLab, possibly published already. "
          + "Look at the merge request before you publish or delete what remained.",
      });
      expect(gitlab.published).toHaveLength(2);
      expect(gitlab.writes.filter((write) => write.startsWith("DELETE"))).toEqual([]);
    });

    it("does not fail when GitLab recorded the change request before it failed to publish the comments", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.decidesFirst = true;
      gitlab.bulkPublishFails = "before";

      const published = await client(gitlab).publishReview(pullRequest, request("REQUEST_CHANGES", ""), [added]);

      expect(published.state).toBe("CHANGES_REQUESTED");
      expect(published.warning).toBe(
        "GitLab reported an error while it published the review: 500 Internal Server Error (HTTP 500) "
        + "1 draft comment of this review remained in GitLab, possibly published already. "
        + "Look at the merge request before you publish or delete what remained.",
      );
      expect(gitlab.drafts).toHaveLength(1);
    });

    it("removes the drafts and fails when glab cannot even start for publishing", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.cannotStart = (args) => args[1]?.endsWith("/bulk_publish") ?? false;

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), [added]))
        .rejects.toThrow("GitLab did not publish the review. glab could not be started");
      expect(gitlab.drafts).toEqual([]);
    });

    it("does not fail when glab cannot start for the approval, because the review is public by then", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.cannotStart = (args) => args[1]?.endsWith("/approve") ?? false;

      expect(await client(gitlab).publishReview(pullRequest, request("APPROVE"), [added])).toEqual({
        url: mrUrl,
        state: "COMMENTED",
        warning: "The review is published, but GitLab refused the approval: glab could not be started",
      });
      expect(gitlab.published).toHaveLength(1);
    });

    it("warns, and does not approve, when it cannot check that GitLab published every comment", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.cannotReadDraftsAfterPublish = true;

      expect(await client(gitlab).publishReview(pullRequest, request("APPROVE"), [added])).toEqual({
        url: mrUrl,
        state: "COMMENTED",
        warning: "Reviewonator could not check whether GitLab published every comment. Look at the merge request. The merge request was not approved.",
      });
      expect(gitlab.approvedWith).toEqual([]);
    });

    it("does not fail when only the summary of a review without comments became public", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.bulkPublishFails = "afterSummary";

      const published = await client(gitlab).publishReview(pullRequest, request("COMMENT"), []);

      expect(published.state).toBe("COMMENTED");
      expect(published.warning).toBe("GitLab reported an error while it published the review: 500 Internal Server Error (HTTP 500)");
      expect(gitlab.summaries).toEqual(["Overall this needs one fix."]);
    });

    it("fails a review without comments when its summary did not arrive either", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.bulkPublishFails = "afterDrafts";
      // The same words from an earlier review are not this summary. GitLab dated that summary back to the start
      // of its review, so it is older than the newest comment and still has a higher id.
      gitlab.notes.unshift({ id: 45, body: "Overall this needs one fix.", system: false, author: { username: "reviewer" } });

      await expect(client(gitlab).publishReview(pullRequest, request("COMMENT"), []))
        .rejects.toThrow("GitLab did not publish the review. Note is too long (HTTP 422)");
      expect(gitlab.summaries).toEqual([]);
    });

    it("does not fail, and warns, when it cannot find out what became public", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.bulkPublishFails = "afterDrafts";
      gitlab.cannotReadDraftsAfterPublish = true;

      const published = await client(gitlab).publishReview(pullRequest, request("COMMENT"), [added]);

      expect(published.warning).toBe(
        "GitLab reported an error, and Reviewonator could not check what was published: Note is too long (HTTP 422) Look at the merge request before you publish again.",
      );
    });

    it("says how many comments GitLab kept as drafts although it reported success", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.keepsDraftsPending = [701];

      expect(await client(gitlab).publishReview(pullRequest, request("COMMENT"), [added, removed, unchanged])).toEqual({
        url: mrUrl,
        state: "COMMENTED",
        warning: "1 comment could not be published and stayed as drafts in GitLab.",
      });
      expect(gitlab.published.map((draft) => draft.id)).toEqual([700, 702]);
    });

    it("keeps the review and warns when GitLab refuses the approval afterwards", async () => {
      const { gitlab, pullRequest } = await setUp();
      gitlab.refuseApproval = "401 Unauthorized";

      expect(await client(gitlab).publishReview(pullRequest, request("APPROVE"), [added])).toEqual({
        url: mrUrl,
        state: "COMMENTED",
        warning: "The review is published, but GitLab refused the approval: 401 Unauthorized (HTTP 401)",
      });
      expect(gitlab.published).toHaveLength(1);
    });
  });

  it("publishes against the diff the review was written for", async () => {
    const { gitlab, pullRequest } = await setUp();
    const untouched: PullRequest = { ...pullRequest };

    await client(gitlab).publishReview(pullRequest, request("COMMENT"), [added]);

    expect(pullRequest).toEqual(untouched);
    expect((gitlab.published[0].position as Record<string, unknown>)).toMatchObject(diffRefs);
  });
});
