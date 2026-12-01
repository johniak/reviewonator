// @vitest-environment node

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

// A fake `glab` that keeps state in files, and a `gh` that records any call, come first on PATH.
const fixtureDir = resolve("tests/e2e/fixtures/gitlab");
const reviewFile = join(fixtureDir, "review.json");
const mrUrl = "https://gitlab.com/acme/platform/widgets/-/merge_requests/42";
const issueUrl = "https://gitlab.com/acme/platform/widgets/-/issues/7";
const run = promisify(execFile);
const activeChildren = new Set<ReturnType<typeof spawn>>();

afterEach(() => {
  for (const child of activeChildren) child.kill();
  activeChildren.clear();
});

async function environment() {
  const temp = await mkdtemp(join(tmpdir(), "reviewonator-gitlab-"));
  return {
    temp,
    ghCalls: join(temp, "gh-calls.txt"),
    env: {
      ...process.env,
      PATH: `${fixtureDir}${delimiter}${process.env.PATH}`,
      REVIEWONATOR_NO_UPDATE_CHECK: "1",
      REVIEWONATOR_STATE_DIR: join(temp, "state"),
      REVIEWONATOR_CONFIG_DIR: join(temp, "config"),
      REVIEWONATOR_TEST_GH_CALLS: join(temp, "gh-calls.txt"),
    },
  };
}

async function cli(...args: string[]) {
  const { env } = await environment();
  return run("bun", ["src/cli.ts", ...args], { cwd: process.cwd(), env });
}

const json = async (...args: string[]) => JSON.parse((await cli(...args)).stdout);

/**
 * Starts a review session of the merge request, with a GitLab that records what is written to it.
 * It is a one-shot session unless a flag such as `--live` or `--early` says otherwise.
 */
async function startSession(options: { flags?: string[]; reviewFile?: string; env?: NodeJS.ProcessEnv } = {}) {
  const { temp, env: baseEnv, ghCalls } = await environment();
  const gitlab = join(temp, "gitlab");
  const env = { ...baseEnv, REVIEWONATOR_TEST_GITLAB_STATE: gitlab, ...options.env };
  const child = spawn("bun", [
    "src/cli.ts", mrUrl, "--review-file", options.reviewFile ?? reviewFile, "--no-open", "--port", "0", ...(options.flags ?? []),
  ], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeChildren.add(child);
  child.once("exit", () => activeChildren.delete(child));
  // Listening from the start, so an exit is not missed by a test that asks for it late.
  const exited = new Promise<number | null>((done) => child.once("exit", done));
  let stderr = "";
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  const { baseUrl, token } = await new Promise<{ baseUrl: string; token: string }>((ready, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Reviewonator did not start. ${stderr}`)), 10_000);
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/(http:\/\/127\.0\.0\.1:\d+\/)#([\w-]+)/);
      if (!match) return;
      clearTimeout(timeout);
      ready({ baseUrl: match[1], token: match[2] });
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Reviewonator exited with ${code}. ${stderr}`));
    });
  });
  return {
    temp,
    gitlab,
    ghCalls,
    /** Runs an agent command, such as `wait`, against this session. */
    agent: async (...args: string[]) => JSON.parse((await run("bun", ["src/cli.ts", ...args], { cwd: process.cwd(), env })).stdout),
    request: (path: string, body?: unknown) => fetch(new URL(path, baseUrl), {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    exit: () => exited,
    output: () => stdout,
  };
}

const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8"));

describe("Reviewonator with a GitLab merge request, end to end", () => {
  describe("read commands for the review agent", () => {
    it("prints the merge request in the same fields as a GitHub pull request", async () => {
      expect(await json("pr", "view", mrUrl)).toEqual({
        host: "GitLab",
        url: mrUrl,
        number: 42,
        title: "Retry card payments after provider timeouts",
        body: "Retries the charge when the provider times out.\n\nCloses #7",
        author: "octocat",
        baseRefName: "main",
        baseRefOid: "target-sha",
        headRefName: "retry-payments",
        headRefOid: "head-sha",
        headFetchRef: "refs/merge-requests/42/head",
        state: "open",
        isDraft: false,
        labels: ["payments", "bug"],
        commits: [
          { oid: "first-sha", messageHeadline: "Retry the charge after a timeout", committedDate: "2026-07-14T12:00:00Z", authors: ["octocat"] },
          { oid: "head-sha", messageHeadline: "Add the retry delay to the configuration", committedDate: "2026-07-14T12:15:00Z", authors: ["A Colleague"] },
        ],
        files: [
          { path: "src/payments/retry.ts", additions: 6, deletions: 1 },
          { path: "src/config.ts", additions: 2, deletions: 0 },
        ],
        linkedIssues: [{ url: "https://gitlab.com/acme/platform/widgets/-/work_items/7", title: "Retry delay ignores the configured backoff" }],
        unsupported: [],
      });
    });

    it("prints the diff, the discussion, the checks, a file, and an issue", async () => {
      expect((await cli("pr", "diff", mrUrl)).stdout).toBe(await readFile(join(fixtureDir, "mr.patch"), "utf8"));
      expect(await json("pr", "discussion", mrUrl)).toEqual([
        {
          id: "conversation-10", kind: "conversation", author: "maintainer", body: "Could we add a regression test for this?",
          createdAt: "2026-07-14T12:20:00Z", url: `${mrUrl}#note_10`,
        },
        {
          id: "inline-12", kind: "inline", author: "reviewer", body: "Reuse one idempotency key across the attempts.",
          createdAt: "2026-07-14T12:26:00Z", url: `${mrUrl}#note_12`, path: "src/payments/retry.ts", line: 8, side: "RIGHT",
          outdated: false, resolved: true,
        },
        {
          id: "inline-13", kind: "inline", author: "octocat", body: "Done.", createdAt: "2026-07-14T12:40:00Z", url: `${mrUrl}#note_13`,
          path: "src/payments/retry.ts", line: 8, side: "RIGHT", outdated: false, resolved: true, replyTo: "inline-12",
        },
        { id: "review-15", kind: "review", author: "reviewer", body: "", createdAt: "2026-07-14T12:50:00Z", url: `${mrUrl}#note_15`, state: "CHANGES_REQUESTED" },
      ]);
      expect(await json("pr", "checks", mrUrl)).toEqual([
        { name: "test", state: "failed", workflow: "test", url: "https://gitlab.com/acme/platform/widgets/-/jobs/2" },
        { name: "lint", state: "passed", workflow: "test", url: "https://gitlab.com/acme/platform/widgets/-/jobs/1" },
        { name: "deploy", state: "skipped", workflow: "deploy", url: "https://gitlab.com/acme/platform/widgets/-/jobs/3" },
      ]);
      expect((await cli("pr", "file", mrUrl, "src/payments/retry.ts")).stdout)
        .toBe(await readFile(resolve("tests/e2e/fixtures/retry.new.txt"), "utf8"));
      expect((await cli("pr", "file", mrUrl, "src/payments/retry.ts", "--base")).stdout)
        .toBe(await readFile(resolve("tests/e2e/fixtures/retry.old.txt"), "utf8"));
      expect(await json("issue", "view", issueUrl)).toEqual({
        url: "https://gitlab.com/acme/platform/widgets/-/work_items/7",
        number: 7,
        title: "Retry delay ignores the configured backoff",
        body: "A timeout from the provider must not charge the customer again.",
        state: "open",
        author: "reporter",
        comments: [{ author: "maintainer", body: "Confirmed on production.", createdAt: "2026-07-13T09:00:00Z" }],
      });
    }, 30_000);

    it("says where a file is missing", async () => {
      await expect(cli("pr", "file", mrUrl, "src/gone.ts"))
        .rejects.toMatchObject({ code: 1, stdout: "", stderr: "src/gone.ts does not exist at the head of the merge request.\n" });
    });

    it("reads without the GitHub CLI and writes nothing, on GitLab or on this machine", async () => {
      const { temp, env, ghCalls } = await environment();

      // No state directory is given to the fake GitLab, so any write to it would fail the command.
      for (const args of [
        ["pr", "view", mrUrl], ["pr", "diff", mrUrl], ["pr", "discussion", mrUrl], ["pr", "checks", mrUrl],
        ["pr", "file", mrUrl, "src/payments/retry.ts"], ["issue", "view", issueUrl],
      ]) {
        await run("bun", ["src/cli.ts", ...args], { cwd: process.cwd(), env });
      }

      expect(existsSync(ghCalls)).toBe(false);
      expect(await readdir(temp)).toEqual([]);
    }, 30_000);

    const git = async (directory: string, ...args: string[]) => (await run("git", [
      "-C", directory,
      "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false",
      ...args,
    ])).stdout.trim();

    /** A repository as GitLab serves it: the target branch, and the head of merge request 42 under its own ref. */
    async function remoteWithMergeRequest(temp: string) {
      const remote = join(temp, "remote");
      await mkdir(remote);
      await git(remote, "init", "--quiet", "--initial-branch", "main");
      await writeFile(join(remote, "answer.ts"), "export const answer = 41;\n");
      await git(remote, "add", ".");
      await git(remote, "commit", "--quiet", "--message", "Add the answer");
      const mergeBase = await git(remote, "rev-parse", "HEAD");
      await git(remote, "checkout", "--quiet", "-b", "fix-answer");
      await writeFile(join(remote, "answer.ts"), "export const answer = 42;\n");
      await git(remote, "commit", "--quiet", "--all", "--message", "Correct the answer");
      const head = await git(remote, "rev-parse", "HEAD");
      await git(remote, "checkout", "--quiet", "main");
      await writeFile(join(remote, "README.md"), "Widgets\n");
      await git(remote, "add", ".");
      await git(remote, "commit", "--quiet", "--message", "Describe the project");
      // GitLab keeps the head of a merge request here, also when its branch lives in a fork.
      await git(remote, "update-ref", "refs/merge-requests/42/head", head);
      await git(remote, "branch", "--quiet", "-D", "fix-answer");
      return { remote, head, mergeBase };
    }

    it("clones the head of the merge request with its history through glab", async () => {
      const { temp, env } = await environment();
      const { remote, head, mergeBase } = await remoteWithMergeRequest(temp);
      const directory = join(temp, "clone");

      // Started inside this checkout: glab must not take its server from here.
      const { stdout } = await run("bun", ["src/cli.ts", "pr", "clone", mrUrl, directory], {
        cwd: process.cwd(),
        env: { ...env, REVIEWONATOR_TEST_REMOTE: remote, REVIEWONATOR_TEST_GITLAB_HEAD: head },
      });

      expect(JSON.parse(stdout)).toEqual({ directory, headOid: head, mergeBaseOid: mergeBase });
      await rm(remote, { recursive: true });
      expect(await readFile(join(directory, "answer.ts"), "utf8")).toBe("export const answer = 42;\n");
      expect(await git(directory, "diff", "--name-only", "origin/main...HEAD")).toBe("answer.ts");
      expect(await git(directory, "log", "--format=%s", "HEAD")).toBe("Correct the answer\nAdd the answer");
    }, 30_000);

    it("refuses a clone that holds another commit than the merge request names", async () => {
      const { temp, env } = await environment();
      const { remote, head, mergeBase } = await remoteWithMergeRequest(temp);
      const directory = join(temp, "clone");

      // GitLab says the merge request is at another commit than the repository that was cloned.
      await expect(run("bun", ["src/cli.ts", "pr", "clone", mrUrl, directory], {
        cwd: process.cwd(),
        env: { ...env, REVIEWONATOR_TEST_REMOTE: remote, REVIEWONATOR_TEST_GITLAB_HEAD: mergeBase },
      })).rejects.toMatchObject({
        code: 1,
        stdout: "",
        stderr: `The clone in ${directory} is not this merge request: it is at ${head}, and the merge request is at ${mergeBase}. Clone again into another directory.\n`,
      });
    }, 30_000);

    it("says how to log in when glab is not logged in to the merge request's server", async () => {
      const { env } = await environment();

      await expect(run("bun", ["src/cli.ts", "pr", "view", mrUrl], { cwd: process.cwd(), env: { ...env, REVIEWONATOR_TEST_GLAB_LOGGED_OUT: "1" } }))
        .rejects.toMatchObject({
          code: 1,
          stdout: "",
          stderr: "GitLab CLI is not authenticated for gitlab.com. Run: glab auth login --hostname gitlab.com\n",
        });
    });

    it("says how to install the GitLab CLI when it is missing", async () => {
      const { temp, env } = await environment();
      const bin = join(temp, "bin");
      await mkdir(bin);
      await symlink((await run("which", ["bun"])).stdout.trim(), join(bin, "bun"));

      await expect(run(join(bin, "bun"), ["src/cli.ts", "pr", "view", mrUrl], { cwd: process.cwd(), env: { ...env, PATH: bin } }))
        .rejects.toMatchObject({
          code: 1,
          stdout: "",
          stderr: "GitLab CLI (glab) is required. Install it from https://gitlab.com/gitlab-org/cli#installation\n",
        });
    });
  });

  describe("a review session", () => {
    it("opens on the merge request, without Viewed files, and never touches the GitHub CLI", async () => {
      const session = await startSession();

      const snapshot = await (await session.request("/api/session")).json();

      expect(snapshot).toMatchObject({
        host: "GitLab",
        unsupported: ["viewedFiles"],
        viewedFiles: [],
        pullRequest: { url: mrUrl, number: 42, headRefOid: "head-sha", author: { login: "octocat" } },
        fileUrls: { "src/config.ts": "https://gitlab.com/acme/platform/widgets/-/blob/head-sha/src/config.ts" },
        commitUrls: { "first-sha": "https://gitlab.com/acme/platform/widgets/-/commit/first-sha" },
      });
      expect(snapshot.discussion.map((item: { id: string }) => item.id)).toEqual(["conversation-10", "inline-12", "inline-13", "review-15"]);

      const viewed = await session.request("/api/viewed-files", { path: "src/config.ts", viewed: true });
      expect(viewed.status).toBe(501);
      expect(await viewed.json()).toMatchObject({ status: "unsupported", error: "GitLab does not support marking files as viewed." });

      const context = await (await session.request(`/api/file-context?path=${encodeURIComponent("src/payments/retry.ts")}`)).json();
      expect(context.newContent).toBe(await readFile(resolve("tests/e2e/fixtures/retry.new.txt"), "utf8"));
      expect(context.oldContent).toBe(await readFile(resolve("tests/e2e/fixtures/retry.old.txt"), "utf8"));

      expect((await session.request("/api/cancel", {})).status).toBe(200);
      expect(await session.exit()).toBe(0);
      expect(JSON.parse(session.output())).toEqual({ status: "cancelled" });
      expect(existsSync(session.gitlab)).toBe(false);
      expect(existsSync(session.ghCalls)).toBe(false);
    }, 20_000);

    it("publishes only the confirmed selection as one review with a change request", async () => {
      const session = await startSession();

      const response = await session.request("/api/publish", {
        confirmed: true,
        event: "REQUEST_CHANGES",
        body: "Confirmed review body\n/approve",
        selectedCommentIds: ["S1"],
      });

      expect(response.status).toBe(200);
      expect(await session.exit()).toBe(0);
      expect(JSON.parse(session.output())).toEqual({ status: "published", review: { url: mrUrl, state: "CHANGES_REQUESTED" } });
      expect(await readdir(join(session.gitlab, "drafts"))).toEqual([]);
      expect(await readdir(join(session.gitlab, "published"))).toEqual(["700.json"]);
      expect(await readJson(join(session.gitlab, "published", "700.json"))).toEqual({
        note: "A timeout does not prove that the provider rejected the charge. Retrying here without a stable idempotency key can create a second successful payment. Reuse the same key across all attempts.",
        position: {
          position_type: "text",
          base_sha: "merge-base-sha",
          start_sha: "target-sha",
          head_sha: "head-sha",
          old_path: "src/payments/retry.ts",
          new_path: "src/payments/retry.ts",
          new_line: 8,
        },
      });
      // The summary cannot approve the merge request by starting a line with a quick action.
      expect(await readJson(join(session.gitlab, "bulk_publish.json")))
        .toEqual({ note: "Confirmed review body\n\\/approve", reviewer_state: "requested_changes" });
      expect(existsSync(join(session.gitlab, "approve.json"))).toBe(false);
      const sent = JSON.stringify([
        await readJson(join(session.gitlab, "published", "700.json")),
        await readJson(join(session.gitlab, "bulk_publish.json")),
      ]);
      expect(sent).not.toContain("Wszystkie próby muszą używać");
      expect(sent).not.toContain("ACME-142");
      expect(existsSync(session.ghCalls)).toBe(false);
    }, 20_000);

    it("publishes the review and then approves the reviewed commit", async () => {
      const session = await startSession();

      const response = await session.request("/api/publish", { confirmed: true, event: "APPROVE", body: "", selectedCommentIds: [] });

      expect(response.status).toBe(200);
      expect(await session.exit()).toBe(0);
      expect(JSON.parse(session.output())).toEqual({ status: "published", review: { url: mrUrl, state: "APPROVED" } });
      expect(await readJson(join(session.gitlab, "bulk_publish.json"))).toEqual({});
      expect(await readJson(join(session.gitlab, "approve.json"))).toEqual({ sha: "head-sha" });
    }, 20_000);

    it("keeps one live session through wait and respond, and hands the agent GitLab's warning with the result", async () => {
      const session = await startSession({ flags: ["--live"], env: { REVIEWONATOR_TEST_GITLAB_MAY_NOT_REQUEST_CHANGES: "1" } });
      const waiting = session.agent("wait", mrUrl);

      const revision = await session.request("/api/revision", {
        newThreads: [{ id: "U-live", path: "src/payments/retry.ts", line: 8, side: "RIGHT", message: "Can this charge the customer twice?" }],
      });
      expect(revision.status).toBe(200);
      const requested = await waiting;
      expect(requested).toMatchObject({ status: "revision_requested", newThreads: [{ id: "U-live" }] });
      expect(requested.review.prUrl).toBe(mrUrl);

      const answered = structuredClone(requested.review);
      answered.userThreads.find((thread: { id: string }) => thread.id === "U-live").messages
        .push({ id: "U-live-A1", author: "agent", body: "Yes, a timeout can hide an accepted charge." });
      const responseFile = join(session.temp, "response.json");
      await writeFile(responseFile, JSON.stringify(answered));
      expect(await session.agent("respond", mrUrl, "--review-file", responseFile)).toEqual({ status: "accepted" });

      // Nobody is waiting when the human publishes, so the result has to survive in the saved session.
      const published = await session.request("/api/publish", {
        confirmed: true, event: "REQUEST_CHANGES", body: "Please fix the retry.", selectedCommentIds: ["S1"],
      });
      expect(published.status).toBe(200);
      const result = {
        status: "published",
        review: {
          url: mrUrl,
          state: "COMMENTED",
          warning: "The review is published, but GitLab did not record a change request. Only someone who may approve this merge request can request changes.",
        },
      };
      expect(await published.json()).toEqual(result);
      expect(await session.exit()).toBe(0);
      expect(JSON.parse(session.output())).toEqual(result);
      // A wait that comes after the session ended still gets the result, warning included, and only once.
      expect(await session.agent("wait", mrUrl)).toEqual(result);
      await expect(session.agent("wait", mrUrl)).rejects.toThrow(`No live Reviewonator session was found for ${mrUrl}.`);
      expect(await readdir(join(session.gitlab, "published"))).toEqual(["700.json"]);
      expect(existsSync(session.ghCalls)).toBe(false);
    }, 30_000);

    it("opens early on a merge request and takes the briefing and the final review from deliver", async () => {
      const original = await readJson(reviewFile);
      const temp = await mkdtemp(join(tmpdir(), "reviewonator-gitlab-early-"));
      const starting = { ...original, summary: "", recommendation: "COMMENT", comments: [], userThreads: [], briefing: undefined };
      const startingFile = join(temp, "starting.json");
      await writeFile(startingFile, JSON.stringify(starting));
      const session = await startSession({ flags: ["--early"], reviewFile: startingFile });
      const snapshot = async () => await (await session.request("/api/session")).json();

      expect(await snapshot()).toMatchObject({ host: "GitLab", live: true, reviewing: { startedAt: expect.any(String) } });

      const briefingFile = join(temp, "briefing.json");
      await writeFile(briefingFile, JSON.stringify({ ...starting, briefing: original.briefing }));
      expect(await session.agent("deliver", mrUrl, "--review-file", briefingFile)).toEqual({ status: "accepted" });
      expect((await snapshot()).review.briefing.text).toBe(original.briefing.text);

      const finalFile = join(temp, "final.json");
      await writeFile(finalFile, JSON.stringify({ ...original, userThreads: [] }));
      expect(await session.agent("deliver", mrUrl, "--review-file", finalFile, "--final")).toEqual({ status: "accepted" });
      const delivered = await snapshot();
      expect(delivered.reviewing).toBeNull();
      expect(delivered.review.comments.map((comment: { id: string }) => comment.id)).toEqual(["S1", "S2", "G1"]);

      const finished = session.agent("wait", mrUrl);
      expect((await session.request("/api/cancel", {})).status).toBe(200);
      expect(await finished).toEqual({ status: "cancelled" });
      expect(await session.exit()).toBe(0);
      expect(existsSync(session.gitlab)).toBe(false);
    }, 30_000);

    it("publishes nothing without the confirmation", async () => {
      const session = await startSession();

      const response = await session.request("/api/publish", { event: "COMMENT", body: "Not confirmed", selectedCommentIds: ["S1"] });

      expect(response.status).toBe(400);
      expect(existsSync(session.gitlab)).toBe(false);
    }, 20_000);
  });
});
