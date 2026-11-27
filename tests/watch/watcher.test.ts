// @vitest-environment node

import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GitHubGateway, LoadedPullRequest, PublishedReview } from "../../src/github/client";
import type { InstallConfig } from "../../src/install/config";
import type { CommandRunner } from "../../src/platform/command";
import { createApp } from "../../src/server/app";
import { liveStateKey, writeLiveState, type LiveSessionState } from "../../src/server/live-state";
import { ReviewSession } from "../../src/server/session";
import { parseWatchConfig } from "../../src/watch/config";
import { WatchGitHub } from "../../src/watch/github";
import { requiredAllowRules } from "../../src/watch/permissions";
import { readReviewRecord, writeReviewRecord, type ReviewRecord } from "../../src/watch/records";
import { AGENT_DID_NOT_START } from "../../src/watch/scheduler";
import { saveWatchState, type WatchState } from "../../src/watch/state";
import { reportFailedReview, runWatch, type WatchDeps } from "../../src/watch/watcher";
import { discussion, patch, pullRequest, review } from "../fixtures";

const fixtureDir = resolve("tests/e2e/fixtures");
const originalPath = process.env.PATH;
const REPO = "acme/widgets";
const GROUP = "Unclaimed";
const RESURFACE = "Worth another look";
const start = new Date("2026-11-27T12:00:00.000Z");
const urlOf = (number: number) => `https://github.com/${REPO}/pull/${number}`;
const ago = (minutes: number) => new Date(start.getTime() - minutes * 60_000).toISOString();
const LATER = "button returned:Later, gave up:false\n";
/** The machine booted a week before the fake clock, so every recorded process started after it unless a test says otherwise. */
const BOOT = Date.parse("2026-11-20T00:00:00.000Z");
const GONE = "acme/gone";
const goneUrl = (number: number) => `https://github.com/${GONE}/pull/${number}`;
const GONE_ERROR = "gh api failed: GraphQL: Could not resolve to a Repository with the name 'acme/gone'. (repository)";
const button = (name: string) => `button returned:${name}, gave up:false\n`;

let stateDir: string;
let home: string;
let env: NodeJS.ProcessEnv;
let clock: Date;
let emitted: string[];
let logged: string[];

beforeEach(async () => {
  process.env.PATH = `${fixtureDir}${delimiter}${originalPath}`;
  stateDir = await mkdtemp(join(tmpdir(), "reviewonator-watcher-"));
  home = await mkdtemp(join(tmpdir(), "reviewonator-watcher-home-"));
  env = { REVIEWONATOR_STATE_DIR: stateDir, REVIEWONATOR_CLAUDE_SETTINGS: join(home, ".claude", "settings.json"), HOME: home };
  clock = start;
  emitted = [];
  logged = [];
});

afterEach(async () => {
  process.env.PATH = originalPath;
  for (const name of ["FAIL_PAGE2", "TEAMS_FORBIDDEN", "TEAMS_RATE_LIMITED"]) delete process.env[`REVIEWONATOR_TEST_GH_${name}`];
  await rm(stateDir, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

/** Vitest runs on Node, where Bun.spawn does not exist, so the real `gh` fixture runs through child_process. */
const fixtureRunner: CommandRunner = {
  run: (command, args) =>
    new Promise((resolveRun) => {
      execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        resolveRun({ stdout, stderr, exitCode: error && typeof error.code === "number" ? error.code : error ? 1 : 0 });
      });
    }),
};

type Call = { command: string; args: string[]; input?: string };

/**
 * Records osascript, open, pbcopy, git, and `gh repo clone`, answering dialogs from a script of answers. A clone leaves
 * a checkout behind, as the real one does.
 */
function effects(answers: Array<string | Promise<string>> = []) {
  const calls: Call[] = [];
  const runner: CommandRunner = {
    async run(command, args, input) {
      calls.push({ command, args, input });
      if (command === "osascript") return { stdout: await (answers.shift() ?? LATER), stderr: "", exitCode: 0 };
      if (command === "gh" && args[1] === "clone") await mkdir(join(args[3]!, ".git"), { recursive: true });
      return { stdout: "", stderr: "", exitCode: 0 };
    },
  };
  const dialogs = () => calls.filter((call) => call.command === "osascript").map((call) => call.args.slice(1));
  return { runner, calls, dialogs };
}

type AgentStatus = { open: boolean; reviewing: boolean; touchedAt: string | null };
type SessionRequest = { method: string; url: string; authorization: string | null; body?: unknown };

/** The agent endpoints of a live Reviewonator session, or a session that does not answer. */
function sessionServer(status: AgentStatus | "down", options: { refusePosts?: boolean } = {}) {
  const requests: SessionRequest[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({
      method: init?.method ?? "GET",
      url: url.href,
      authorization: new Headers(init?.headers).get("authorization"),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    if (status === "down") throw new TypeError("fetch failed");
    if (url.pathname === "/api/agent/status") return Response.json(status);
    if (options.refusePosts) return Response.json({ error: "Session closed" }, { status: 500 });
    return Response.json({ status: "accepted" });
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

function installConfig(watch: unknown, overrides: Partial<InstallConfig> = {}): InstallConfig {
  return {
    version: 2,
    targets: ["claude"],
    skillRoots: {},
    languages: { comments: "English", reviewerNotes: "English" },
    watch: parseWatchConfig(watch),
    ...overrides,
  };
}

/** Pull request 3 is the one nobody was asked to review; pull request 1 is worth another look. */
const unclaimed = (settings: Record<string, unknown> = {}) => ({
  repositories: { [REPO]: { rules: [{ name: GROUP, match: { requested: "nobody" }, ...settings }] } },
});

function deps(overrides: Partial<WatchDeps> = {}): WatchDeps {
  return {
    runner: effects().runner,
    github: new WatchGitHub(fixtureRunner),
    env,
    platform: "darwin",
    now: () => clock,
    sleep: async () => {},
    emit: (line) => emitted.push(line),
    log: (line) => logged.push(line),
    fetch: sessionServer("down").fetch,
    config: installConfig(unclaimed()),
    bootTime: BOOT,
    ...overrides,
  };
}

/** A repository checked before: heads settled an hour ago, dialogs shown, and pull request 3 open at the first check. */
function settledState(baseline: Record<string, string> = { 3: "head3" }): WatchState {
  return {
    lastCheckAt: ago(5),
    repos: {
      [REPO]: {
        firstSeen: { 1: { headSha: "head1", at: ago(60) }, 3: { headSha: "head3", at: ago(60) } },
        lastDialog: { [GROUP]: { 3: ago(60) }, [RESURFACE]: { 1: ago(60) } },
        autoReviewBaseline: { [GROUP]: baseline },
      },
    },
  };
}

/** acme/gone cannot be read (the fixture answers that it does not exist); acme/widgets can. */
const twoRepositories = (overrides: Record<string, unknown> = {}) => ({
  ...overrides,
  repositories: {
    [GONE]: { rules: [{ name: GROUP, match: { requested: "nobody" }, autoReview: true }] },
    [REPO]: { rules: [{ name: GROUP, match: { requested: "nobody" }, autoReview: true }] },
  },
});

const goneState = () => ({
  firstSeen: { 7: { headSha: "head7", at: ago(60) } },
  lastDialog: { [GROUP]: { 7: ago(60) } },
  autoReviewBaseline: { [GROUP]: {} },
});

function record(number: number, overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    prUrl: urlOf(number),
    repo: REPO,
    number,
    headSha: `head${number}`,
    status: "queued",
    openBrowser: false,
    mode: "full",
    queuedAt: ago(30),
    ...overrides,
  };
}

/** The live state of a session the watcher's own review agent started, with --watched. */
function liveState(number: number, overrides: Partial<LiveSessionState> = {}): LiveSessionState {
  return { prUrl: urlOf(number), baseUrl: "http://127.0.0.1:4555", token: `tok-${number}`, pid: process.pid, startedAt: ago(20), watched: true, ...overrides };
}

/** The live state of a session the user started by hand, without --watched. */
function userLiveState(number: number, overrides: Partial<LiveSessionState> = {}): LiveSessionState {
  const { watched: _watched, ...state } = liveState(number, overrides);
  return state;
}

async function allowAutomaticReviews(): Promise<void> {
  const allow = requiredAllowRules({ stateDir, workingDirectories: [], home });
  await mkdir(join(home, ".claude"), { recursive: true });
  await writeFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, JSON.stringify({ permissions: { allow } }));
}

async function deadPid(): Promise<number> {
  const child = spawn("true");
  await new Promise((resolveExit) => child.once("exit", resolveExit));
  return child.pid!;
}

/** The pull request behind the real session; the watcher knows a session only by its live state. */
class SessionGitHub implements GitHubGateway {
  async verifyPrerequisites() {}
  async loadPullRequest(): Promise<LoadedPullRequest> { return { pullRequest, patch, discussion, viewedFiles: [] }; }
  async setFileViewed() {}
  async getHeadSha() { return pullRequest.headRefOid; }
  async loadFileContext() { return { oldContent: "", newContent: "" }; }
  async publishReview(): Promise<PublishedReview> { throw new Error("Nothing is published in this test."); }
}

/** A live Reviewonator session for pull request `number`, served by the real app on 127.0.0.1 like the CLI does. */
async function realSession(number: number) {
  const session = new ReviewSession(pullRequest, patch, review, new SessionGitHub(), discussion, true);
  const token = `token-${number}`;
  const app = createApp({ html: "<html></html>", favicon: "<svg></svg>", token, session });
  // Vitest runs on Node, where Bun.serve does not exist, so node:http hands each request to the app's fetch.
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const response = await app.fetch(new Request(`http://127.0.0.1${incoming.url}`, {
      method: incoming.method,
      headers: Object.entries(incoming.headers).flatMap(([name, value]) => (typeof value === "string" ? [[name, value] as [string, string]] : [])),
      body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
    }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const { port } = server.address() as AddressInfo;
  await writeLiveState(liveState(number, { baseUrl: `http://127.0.0.1:${port}`, token }), env);
  return { session, close: () => new Promise<void>((closed) => server.close(() => closed())) };
}

const statePath = () => join(stateDir, "watch", "state.json");
const lockPath = () => join(stateDir, "watch", "watch.lock");
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 20));

describe("runWatch", () => {
  it("emits one review event with the context directory", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    const { runner, calls } = effects();
    const workDir = join(stateDir, "watch", "work", liveStateKey(urlOf(3)));
    // An earlier review that failed left its files behind; the new one starts empty.
    await mkdir(workDir, { recursive: true });
    await writeFile(join(workDir, "review.json"), "{}");
    const atEmit: Array<{ workDir: string[]; status: string }> = [];
    const emit = (line: string) => {
      emitted.push(line);
      const saved = JSON.parse(readFileSync(join(stateDir, "watch", "reviews", `${liveStateKey(urlOf(3))}.json`), "utf8")) as ReviewRecord;
      atEmit.push({ workDir: readdirSync(workDir), status: saved.status });
    };
    const config = installConfig(unclaimed({ autoReview: true, mode: "early" }));

    await runWatch(deps({ runner, emit, config }), { once: true, events: true });

    const clone = join(stateDir, "watch", "clones", "acme__widgets");
    expect(emitted).toEqual([JSON.stringify({ event: "review", url: urlOf(3), mode: "early", contextDir: clone, workDir })]);
    expect(atEmit).toEqual([{ workDir: [], status: "started" }]);
    const safe = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
    expect(calls.map((call) => [call.command, ...call.args])).toEqual([
      ["gh", "repo", "clone", REPO, `${clone}.${process.pid}.tmp`, "--", "--depth", "1"],
      ["git", ...safe, "-C", clone, "fetch", "--depth", "1", "origin", "HEAD"],
      ["git", ...safe, "-C", clone, "reset", "--hard", "FETCH_HEAD"],
      ["git", ...safe, "-C", clone, "clean", "-ffdx"],
    ]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "started", headSha: "head3", mode: "early", startedAt: start.toISOString() });

    clock = new Date(start.getTime() + 5 * 60_000);
    await runWatch(deps({ runner, emit, config }), { once: true, events: true });
    expect(emitted).toHaveLength(1);
  });

  it("keeps going after gh fails and does not save partial state", async () => {
    await allowAutomaticReviews();
    const seeded = settledState();
    await saveWatchState(seeded, env);
    // Pull request 3 is on the second page: a check that used the first page alone would think it closed.
    await writeReviewRecord(record(3, { status: "ready", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: null });
    process.env.REVIEWONATOR_TEST_GH_FAIL_PAGE2 = "1";
    const controller = new AbortController();
    const afterFailure: WatchState[] = [];
    const requestsAfterFailure: number[] = [];
    let sleeps = 0;
    const sleep = async () => {
      sleeps += 1;
      if (sleeps === 1) {
        afterFailure.push(JSON.parse(await readFile(statePath(), "utf8")) as WatchState);
        requestsAfterFailure.push(server.requests.length);
        delete process.env.REVIEWONATOR_TEST_GH_FAIL_PAGE2;
        clock = new Date(start.getTime() + 5 * 60_000);
      } else controller.abort();
    };

    await runWatch(deps({ fetch: server.fetch, sleep }), { signal: controller.signal, events: true });

    expect(logged).toEqual([`GitHub is not reachable for ${REPO}: gh api failed: gh: API rate limit exceeded (HTTP 403)`]);
    // The failed check kept what it knew of the repository, left its reviews alone, and counted the failure.
    expect(afterFailure.map((state) => state.repos)).toEqual([seeded.repos]);
    expect(afterFailure.map((state) => state.failedChecks)).toEqual([{ [REPO]: 1 }]);
    expect(requestsAfterFailure).toEqual([0]);
    expect(server.requests.filter((request) => request.method === "POST")).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "ready", headSha: "head3" });
    expect(emitted).toEqual([]);
    // The second check ran on complete data, saved its state, and forgot the failure.
    const saved = JSON.parse(await readFile(statePath(), "utf8")) as WatchState;
    expect(saved.lastCheckAt).toBe(clock.toISOString());
    expect(saved.failedChecks).toEqual({});
  });

  it("skips the whole check when the viewer cannot be read, as when the teams call is rate limited", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    const before = await readFile(statePath(), "utf8");
    const ready = record(3, { status: "ready", startedAt: ago(30), readyAt: ago(10) });
    await writeReviewRecord(ready, env);
    process.env.REVIEWONATOR_TEST_GH_TEAMS_RATE_LIMITED = "1";

    await runWatch(deps(), { once: true, events: true });

    expect(logged).toEqual(["GitHub is not reachable: gh api failed: gh: API rate limit exceeded for user ID 1. (HTTP 403)"]);
    expect(await readFile(statePath(), "utf8")).toBe(before);
    expect(await readReviewRecord(urlOf(3), env)).toEqual(ready);
    expect(emitted).toEqual([]);
  });

  it("keeps watching the other repositories when one cannot be read", async () => {
    await allowAutomaticReviews();
    const seeded = settledState({});
    seeded.repos[GONE] = goneState();
    await saveWatchState(seeded, env);
    const unreadable = record(7, { prUrl: goneUrl(7), repo: GONE, headSha: "head7", status: "ready", startedAt: ago(30), readyAt: ago(10) });
    await writeReviewRecord(unreadable, env);
    await writeLiveState(liveState(7, { prUrl: goneUrl(7) }), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: null });

    await runWatch(deps({ fetch: server.fetch, config: installConfig(twoRepositories()) }), { once: true, events: true });

    expect(logged).toEqual([`GitHub is not reachable for ${GONE}: ${GONE_ERROR}`]);
    expect(emitted.map((line) => (JSON.parse(line) as { url: string }).url)).toEqual([urlOf(3)]);
    // Read as closed, the unreadable pull request's untouched session would have been cancelled.
    expect(server.requests).toEqual([]);
    expect(await readReviewRecord(goneUrl(7), env)).toEqual(unreadable);
    const saved = JSON.parse(await readFile(statePath(), "utf8")) as WatchState;
    expect(saved.repos[GONE]).toEqual(goneState());
    expect(saved.failedChecks).toEqual({ [GONE]: 1 });
  });

  it("keeps the slot of a running review in a repository that cannot be read", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    await writeReviewRecord(record(7, { prUrl: goneUrl(7), repo: GONE, headSha: "head7", status: "started", startedAt: ago(10) }), env);
    // Unread, the repository's pull requests are in no inbox group, which must not drop its queued review.
    await writeReviewRecord(record(8, { prUrl: goneUrl(8), repo: GONE, headSha: "head8" }), env);

    await runWatch(deps({ config: installConfig(twoRepositories()) }), { once: true, events: true });

    expect(emitted).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "queued" });
    expect(await readReviewRecord(goneUrl(7), env)).toMatchObject({ status: "started" });
    expect(await readReviewRecord(goneUrl(8), env)).toMatchObject({ status: "queued" });
  });

  it("says once that a repository cannot be read after three failed checks in a row", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    const counts: number[] = [];

    for (let check = 0; check < 4; check += 1) {
      await runWatch(deps({ config: installConfig(twoRepositories()) }), { once: true, events: true });
      counts.push(emitted.length);
      clock = new Date(clock.getTime() + 5 * 60_000);
    }

    expect(counts).toEqual([0, 0, 1, 1]);
    expect(emitted).toEqual([JSON.stringify({ event: "notice", text: `Reviewonator cannot read ${GONE}: ${GONE_ERROR}` })]);
    expect(logged).toEqual(Array.from({ length: 4 }, () => `GitHub is not reachable for ${GONE}: ${GONE_ERROR}`));
  });

  it("plans nothing when the watcher is stopped while it reads GitHub", async () => {
    await allowAutomaticReviews();
    // A first check would show a dialog, and unreadable teams would raise a notice.
    process.env.REVIEWONATOR_TEST_GH_TEAMS_FORBIDDEN = "1";
    const controller = new AbortController();
    const stopping: CommandRunner = {
      run: (command, args, input, options) => {
        if (args.some((arg) => arg.includes("ReviewonatorOpenPullRequests"))) controller.abort();
        return fixtureRunner.run(command, args, input, options);
      },
    };
    const { runner, calls } = effects();

    await runWatch(deps({ runner, github: new WatchGitHub(stopping) }), { signal: controller.signal, events: true });

    expect(emitted).toEqual([]);
    expect(calls).toEqual([]);
    expect(existsSync(statePath())).toBe(false);
  });

  it("leaves a review queued when the watcher is stopped after it read GitHub", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    // The stop arrives while the session of pull request 1 is read; nobody would be left to run a review started now.
    await writeLiveState(liveState(1), env);
    const controller = new AbortController();
    const fetch = (async (_input: string | URL | Request, _init?: RequestInit) => {
      controller.abort();
      return Response.json({ open: true, reviewing: false, touchedAt: null });
    }) as typeof globalThis.fetch;
    const { runner, calls } = effects();

    await runWatch(deps({ runner, fetch, config: installConfig(unclaimed({ autoReview: true })) }), { signal: controller.signal, events: true });

    expect(emitted).toEqual([]);
    expect(calls).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "queued" });
  });

  it("leaves a review queued when the stop also kills the clone", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    const controller = new AbortController();
    // Ctrl-C, or a stop sent to the process group, ends gh repo clone too.
    const runner: CommandRunner = {
      async run(command) {
        if (command !== "gh") return { stdout: "", stderr: "", exitCode: 0 };
        controller.abort();
        return { stdout: "", stderr: "", exitCode: 130 };
      },
    };

    await runWatch(deps({ runner, config: installConfig(unclaimed({ autoReview: true })) }), { signal: controller.signal, events: true });

    expect(emitted).toEqual([]);
    expect(logged).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "queued" });
  });

  it("emits no review when the watcher is stopped while the clone is prepared", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    const controller = new AbortController();
    const runner: CommandRunner = {
      async run(command) {
        if (command === "gh") controller.abort();
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    };

    await runWatch(deps({ runner, config: installConfig(unclaimed({ autoReview: true })) }), { signal: controller.signal, events: true });

    expect(emitted).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "queued" });
    expect(existsSync(join(stateDir, "watch", "work", liveStateKey(urlOf(3))))).toBe(false);
  });

  it("fails an automatic review whose repository instructions cannot be prepared", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    const runner: CommandRunner = {
      async run(command, args) {
        return command === "gh" && args[0] === "repo"
          ? { stdout: "", stderr: "fatal: could not read Username\n", exitCode: 128 }
          : { stdout: "", stderr: "", exitCode: 0 };
      },
    };

    await runWatch(deps({ runner, config: installConfig(unclaimed({ autoReview: true })) }), { once: true, events: true });

    const failure = "The repository instructions could not be prepared: gh repo clone acme/widgets failed: fatal: could not read Username";
    expect(emitted).toEqual([]);
    expect(logged).toEqual([`${failure} (${urlOf(3)})`]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "failed", failure, failureShown: false });
  });

  it("turns automatic reviews off and says why when permissions are missing", async () => {
    await saveWatchState(settledState({}), env);
    const { runner, calls } = effects();
    const config = installConfig(unclaimed({ autoReview: true }));
    const missing = requiredAllowRules({ stateDir, workingDirectories: [], home });
    const notice = JSON.stringify({
      event: "notice",
      text: `Automatic reviews are off until these Claude Code permissions are allowed: ${missing.join(", ")}. Run reviewonator watch setup.`,
    });

    await runWatch(deps({ runner, config }), { once: true, events: true });

    expect(emitted).toEqual([notice]);
    expect(calls).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toBeNull();

    // The Monitor restarts the watcher; the same notice must not wake the session again.
    await runWatch(deps({ runner, config }), { once: true, events: true });
    expect(emitted).toEqual([notice]);
  });

  it("reports the notices again in a new session, and only once in it", async () => {
    await saveWatchState(settledState({}), env);
    const config = installConfig(unclaimed({ autoReview: true }));
    const missing = requiredAllowRules({ stateDir, workingDirectories: [], home });
    const notice = JSON.stringify({
      event: "notice",
      text: `Automatic reviews are off until these Claude Code permissions are allowed: ${missing.join(", ")}. Run reviewonator watch setup.`,
    });

    await runWatch(deps({ config }), { once: true, events: true });
    await runWatch(deps({ config }), { once: true, events: true });
    expect(emitted).toEqual([notice]);

    // A new /my-reviews watch has not heard anything yet; its re-arms after a Monitor timeout run without --new-session.
    await runWatch(deps({ config }), { once: true, events: true, newSession: true });
    await runWatch(deps({ config }), { once: true, events: true });
    expect(emitted).toEqual([notice, notice]);
  });

  it("cancels an untouched session through the cancel endpoint", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "ready", headSha: "old3", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: null });

    await runWatch(deps({ fetch: server.fetch }), { once: true, events: true });

    expect(server.requests).toEqual([
      { method: "GET", url: "http://127.0.0.1:4555/api/agent/status", authorization: "Bearer tok-3" },
      { method: "POST", url: "http://127.0.0.1:4555/api/cancel", authorization: "Bearer tok-3", body: {} },
    ]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "cancelled" });
  });

  it("keeps the record when the session does not take the cancel, so the next check asks again", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "ready", headSha: "old3", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: null }, { refusePosts: true });

    await runWatch(deps({ fetch: server.fetch }), { once: true, events: true });

    expect(server.requests.map((request) => request.method)).toEqual(["GET", "POST"]);
    expect(logged).toEqual([`The Reviewonator session of ${urlOf(3)} did not answer. It is checked again next time.`]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "ready" });
  });

  it("tells a touched session about the newer head", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "ready", headSha: "old3", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: ago(5) });

    await runWatch(deps({ fetch: server.fetch }), { once: true, events: true });

    expect(server.requests.filter((request) => request.method === "POST")).toEqual([
      { method: "POST", url: "http://127.0.0.1:4555/api/agent/head", authorization: "Bearer tok-3", body: { headSha: "head3" } },
    ]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "ready", newerHeadNotified: "head3" });
  });

  it("removes the work directory of a review that finished or was cancelled", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    const workDir = (number: number) => join(stateDir, "watch", "work", liveStateKey(urlOf(number)));
    for (const number of [1, 3]) {
      await mkdir(workDir(number), { recursive: true });
      await writeFile(join(workDir(number), "review.json"), "{}");
    }
    // Pull request 3 has a newer head than its untouched review; pull request 1's session saved its result.
    await writeReviewRecord(record(3, { status: "ready", headSha: "old3", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    await writeReviewRecord(record(1, { status: "started", startedAt: ago(30) }), env);
    await writeLiveState(liveState(1, { startedAt: ago(20), result: { status: "cancelled" } }), env);

    await runWatch(deps({ fetch: sessionServer({ open: true, reviewing: false, touchedAt: null }).fetch }), { once: true, events: true });

    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "cancelled" });
    expect(await readReviewRecord(urlOf(1), env)).toMatchObject({ status: "finished" });
    expect(existsSync(workDir(3))).toBe(false);
    expect(existsSync(workDir(1))).toBe(false);
  });

  it("keeps the work directory while the session does not take the cancel", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    const workDir = join(stateDir, "watch", "work", liveStateKey(urlOf(3)));
    await mkdir(workDir, { recursive: true });
    await writeReviewRecord(record(3, { status: "ready", headSha: "old3", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);

    await runWatch(deps({ fetch: sessionServer({ open: true, reviewing: false, touchedAt: null }, { refusePosts: true }).fetch }), { once: true, events: true });

    expect(existsSync(workDir)).toBe(true);
  });

  it("follows a real Reviewonator session on 127.0.0.1: status, newer head, and cancel", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    // Pull request 3 is untouched with a newer head, so its session is cancelled; the user opened pull request 1's.
    const untouched = await realSession(3);
    const touched = await realSession(1);
    touched.session.touch();
    await writeReviewRecord(record(3, { status: "ready", headSha: "old3", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeReviewRecord(record(1, { status: "ready", headSha: "old1", startedAt: ago(30), readyAt: ago(10) }), env);

    await runWatch(deps({ fetch: globalThis.fetch }), { once: true, events: true });

    expect(await untouched.session.waitForResult()).toEqual({ status: "cancelled" });
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "cancelled" });
    expect(touched.session.isOpen).toBe(true);
    expect(touched.session.snapshot().newerHeadSha).toBe("head1");
    expect(await readReviewRecord(urlOf(1), env)).toMatchObject({ status: "ready", newerHeadNotified: "head1" });

    // A review agent that gives up afterwards has its session cancelled by watch report.
    await reportFailedReview(urlOf(1), "denied", env);
    expect(await touched.session.waitForResult()).toEqual({ status: "cancelled" });
    expect(await readReviewRecord(urlOf(1), env)).toMatchObject({ status: "failed", failure: "denied" });
    await Promise.all([untouched.close(), touched.close()]);
  });

  it("adopts the session of a late review agent it started", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "failed", startedAt: ago(200), failure: AGENT_DID_NOT_START, failureShown: true }), env);
    await writeLiveState(liveState(3, { startedAt: ago(5) }), env);
    const { runner, dialogs } = effects();

    await runWatch(deps({ runner, fetch: sessionServer({ open: true, reviewing: false, touchedAt: null }).fetch }), { once: true, events: true });

    expect(dialogs()).toEqual([["Review ready", `The review of ${REPO} #3 is ready.`]]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "ready", readyAt: start.toISOString() });
  });

  it("never adopts, cancels, or tells about new commits a session the user started", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    // Pull request 3 has a newer head than its running review; pull request 1's review agent did not start Reviewonator.
    const started = record(3, { status: "started", headSha: "old3", startedAt: ago(10) });
    const late = record(1, { status: "failed", startedAt: ago(200), failure: AGENT_DID_NOT_START, failureShown: true });
    await writeReviewRecord(started, env);
    await writeReviewRecord(late, env);
    await writeLiveState(userLiveState(3, { startedAt: ago(5) }), env);
    await writeLiveState(userLiveState(1, { startedAt: ago(5) }), env);
    const { runner, dialogs } = effects();

    // Untouched, a session of the review's own agent would be cancelled; touched, it would hear about the newer head.
    for (const status of [{ open: true, reviewing: false, touchedAt: null }, { open: true, reviewing: true, touchedAt: ago(1) }]) {
      const server = sessionServer(status);
      await runWatch(deps({ runner, fetch: server.fetch }), { once: true, events: true });
      expect(server.requests.map((request) => request.method)).toEqual(["GET", "GET"]);
    }

    expect(dialogs()).toEqual([]);
    expect(emitted).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toEqual(started);
    expect(await readReviewRecord(urlOf(1), env)).toEqual(late);
  });

  it("refuses a second watcher while the first is alive", async () => {
    await mkdir(join(stateDir, "watch"), { recursive: true });
    const lock = JSON.stringify({ pid: process.ppid, startedAt: ago(60) });
    await writeFile(lockPath(), lock);

    await expect(runWatch(deps(), { once: true, events: true }))
      .rejects.toThrow(`Another reviewonator watch is running (pid ${process.ppid}). If it is not, delete ${lockPath()}.`);

    expect(await readFile(lockPath(), "utf8")).toBe(lock);
    expect(existsSync(statePath())).toBe(false);
  });

  it("takes over the lock of a watcher that has ended and releases it when done", async () => {
    await mkdir(join(stateDir, "watch"), { recursive: true });
    await writeFile(lockPath(), JSON.stringify({ pid: await deadPid(), startedAt: ago(60) }));
    let held = "";
    const sleep = async () => {
      held = await readFile(lockPath(), "utf8");
      controller.abort();
    };
    const controller = new AbortController();

    await runWatch(deps({ sleep }), { signal: controller.signal, events: true });

    expect(JSON.parse(held)).toEqual({ pid: process.pid, startedAt: start.toISOString() });
    expect(existsSync(lockPath())).toBe(false);
    expect(existsSync(statePath())).toBe(true);
  });

  it("takes over a lock from before the machine booted, even when its pid runs again", async () => {
    await mkdir(join(stateDir, "watch"), { recursive: true });
    await writeFile(lockPath(), JSON.stringify({ pid: process.ppid, startedAt: new Date(BOOT - 60_000).toISOString() }));

    await runWatch(deps(), { once: true, events: true });

    expect(existsSync(lockPath())).toBe(false);
    expect(existsSync(statePath())).toBe(true);
  });

  it("takes over a lock it cannot read", async () => {
    await mkdir(join(stateDir, "watch"), { recursive: true });
    await writeFile(lockPath(), `${process.ppid}\n`);

    await runWatch(deps(), { once: true, events: true });

    expect(existsSync(statePath())).toBe(true);
  });

  it("shows the failed dialog once after watch report", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(10) }), env);

    await reportFailedReview(urlOf(3), "Bash(gh pr diff) was denied.", env);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "failed", failure: "Bash(gh pr diff) was denied.", failureShown: false });

    const { runner, calls, dialogs } = effects([button("Review with /rr")]);
    await runWatch(deps({ runner }), { once: true, events: true });

    expect(dialogs()).toEqual([["Automatic review stopped", "The automatic review of #3 needs you."]]);
    expect(calls.find((call) => call.command === "pbcopy")?.input).toBe(`/rr ${urlOf(3)}`);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "failed", failureShown: true });

    clock = new Date(start.getTime() + 5 * 60_000);
    await runWatch(deps({ runner }), { once: true, events: true });
    expect(dialogs()).toHaveLength(1);
  });

  it("cancels the open session of a reported review, so /rr can start a new one", async () => {
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(10) }), env);
    await writeLiveState(liveState(3, { startedAt: ago(5) }), env);
    const server = sessionServer({ open: true, reviewing: true, touchedAt: null });

    await reportFailedReview(urlOf(3), "Bash(gh pr diff) was denied.", env, server.fetch);

    expect(server.requests).toEqual([{ method: "POST", url: "http://127.0.0.1:4555/api/cancel", authorization: "Bearer tok-3", body: {} }]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "failed", failure: "Bash(gh pr diff) was denied.", failureShown: false });
  });

  it("reports a review whose session does not answer the cancel", async () => {
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(10) }), env);
    await writeLiveState(liveState(3, { startedAt: ago(5) }), env);

    await reportFailedReview(urlOf(3), "denied", env, sessionServer("down").fetch);

    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "failed", failure: "denied" });
  });

  it("leaves a session alone that started before the reported review", async () => {
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(10) }), env);
    await writeLiveState(liveState(3, { startedAt: ago(30) }), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: ago(20) });

    await reportFailedReview(urlOf(3), "denied", env, server.fetch);

    expect(server.requests).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "failed" });
  });

  it.each([
    ["its session saved a result", { status: "started" as const }, { status: "published" as const, review: { id: 1, url: "https://github.com/acme/widgets/pull/3#r", state: "COMMENTED" as const } }],
    ["the watcher finished it", { status: "finished" as const }, undefined],
  ])("refuses to report a review that already finished: %s", async (_name, overrides, result) => {
    const finished = record(3, { startedAt: ago(10), ...overrides });
    await writeReviewRecord(finished, env);
    if (result) await writeLiveState(liveState(3, { startedAt: ago(5), result }), env);
    const server = sessionServer({ open: false, reviewing: false, touchedAt: null });

    await expect(reportFailedReview(urlOf(3), "denied", env, server.fetch)).rejects.toThrow(`The review of ${urlOf(3)} already finished.`);

    expect(server.requests).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toEqual(finished);
  });

  it.each([
    ["while it is open", undefined],
    ["after it saved its result", { status: "published" as const, review: { id: 1, url: "https://github.com/acme/widgets/pull/3#r", state: "COMMENTED" as const } }],
  ])("reports a review and leaves a session the user started alone %s", async (_name, result) => {
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(10) }), env);
    await writeLiveState(userLiveState(3, { startedAt: ago(5), ...(result ? { result } : {}) }), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: null });

    await reportFailedReview(urlOf(3), "denied", env, server.fetch);

    expect(server.requests).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "failed", failure: "denied", failureShown: false });
  });

  it("reports that no automatic review exists for a pull request without a record", async () => {
    await expect(reportFailedReview(urlOf(3), "denied", env)).rejects.toThrow(`No automatic review was found for ${urlOf(3)}.`);
    expect(await readReviewRecord(urlOf(3), env)).toBeNull();
  });

  it("needs macOS and Claude Code", async () => {
    await expect(runWatch(deps({ platform: "linux" }), { once: true })).rejects.toThrow("reviewonator watch needs macOS and Claude Code.");
    const codexOnly = installConfig(unclaimed(), { targets: ["codex"] });
    await expect(runWatch(deps({ config: codexOnly }), { once: true })).rejects.toThrow("reviewonator watch needs macOS and Claude Code.");
    expect(existsSync(lockPath())).toBe(false);
  });

  it("asks for a watch setup when no repository is watched, or Reviewonator is not set up at all", async () => {
    await expect(runWatch(deps({ config: installConfig({ repositories: {} }) }), { once: true }))
      .rejects.toThrow("No repository to watch. Run reviewonator watch setup.");
    await expect(runWatch(deps({ config: null }), { once: true })).rejects.toThrow("No repository to watch. Run reviewonator watch setup.");
    await expect(runWatch(deps({ config: null, platform: "linux" }), { once: true })).rejects.toThrow("reviewonator watch needs macOS and Claude Code.");
  });

  it("starts no automatic reviews without --events", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    const { runner, calls } = effects();

    await runWatch(deps({ runner, config: installConfig(unclaimed({ autoReview: true })) }), { once: true });

    expect(emitted).toEqual([]);
    expect(calls).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toBeNull();
  });

  it("does not start an automatic review while a manual session is open", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    await writeLiveState(userLiveState(3), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: null });

    await runWatch(deps({ fetch: server.fetch, config: installConfig(unclaimed({ autoReview: true })) }), { once: true, events: true });

    expect(server.requests.map((request) => request.url)).toEqual(["http://127.0.0.1:4555/api/agent/status"]);
    expect(emitted).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toBeNull();
  });

  it("sets aside a session that does not answer while its process lives", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    await writeReviewRecord(record(3, { status: "ready", headSha: "old3", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    const server = sessionServer("down");

    await runWatch(deps({ fetch: server.fetch, config: installConfig(unclaimed({ autoReview: true })) }), { once: true, events: true });

    expect(logged).toEqual([`The Reviewonator session of ${urlOf(3)} did not answer. It is checked again next time.`]);
    expect(server.requests.filter((request) => request.method === "POST")).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "ready", headSha: "old3" });
    expect(emitted).toEqual([]);
  });

  it("keeps the slot of a held running review and starts others only when a slot is free", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    await writeReviewRecord(record(1, { status: "queued" }), env);
    const fetch = sessionServer("down").fetch;

    await runWatch(deps({ fetch }), { once: true, events: true });
    expect(emitted).toEqual([]);
    expect(await readReviewRecord(urlOf(1), env)).toMatchObject({ status: "queued" });

    const config = installConfig({ ...unclaimed(), maxConcurrentReviews: 2 });
    await runWatch(deps({ fetch, config }), { once: true, events: true });
    expect(emitted.map((line) => JSON.parse(line).url)).toEqual([urlOf(1)]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "started" });
  });

  it("does not hold a session whose process started before the machine booted", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "ready", startedAt: ago(30), readyAt: ago(10) }), env);
    // This test's own pid is alive, but the session was recorded before the reboot, so the pid now belongs to another process.
    await writeLiveState(liveState(3, { startedAt: ago(20) }), env);

    await runWatch(deps({ bootTime: Date.parse(ago(15)) }), { once: true, events: true });

    expect(logged).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "finished" });
  });

  it("holds a session whose pid answers only with a permission error", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    const ready = record(3, { status: "ready", headSha: "old3", startedAt: ago(30), readyAt: ago(10) });
    await writeReviewRecord(ready, env);
    // A sandboxed watcher gets EPERM even for a live process of its own user, so EPERM means alive. As root, pid 1 is alive too.
    await writeLiveState(liveState(3, { pid: 1 }), env);

    await runWatch(deps(), { once: true, events: true });

    expect(logged).toEqual([`The Reviewonator session of ${urlOf(3)} did not answer. It is checked again next time.`]);
    expect(await readReviewRecord(urlOf(3), env)).toEqual(ready);
  });

  it("finishes a ready review whose session process has ended", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "ready", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3, { pid: await deadPid() }), env);

    await runWatch(deps({ fetch: sessionServer("down").fetch }), { once: true, events: true });

    expect(logged).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "finished" });
  });

  it("finishes a review whose session saved its result, but not for a result older than the review", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(10) }), env);
    await writeLiveState(liveState(3, { startedAt: ago(30), result: { status: "cancelled" } }), env);

    await runWatch(deps(), { once: true, events: true });
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "started" });

    await writeLiveState(liveState(3, { startedAt: ago(5), result: { status: "cancelled" } }), env);
    await runWatch(deps(), { once: true, events: true });
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "finished" });
  });

  it("shows the ready dialog and opens the review page", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(20) }), env);
    await writeLiveState(liveState(3), env);
    const { runner, calls, dialogs } = effects([button("Open")]);

    await runWatch(deps({ runner, fetch: sessionServer({ open: true, reviewing: false, touchedAt: null }).fetch }), { once: true, events: true });

    expect(dialogs()).toEqual([["Review ready", `The review of ${REPO} #3 is ready.`]]);
    expect(calls.filter((call) => call.command === "open").map((call) => call.args)).toEqual([["http://127.0.0.1:4555/#tok-3"]]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "ready", readyAt: start.toISOString() });
  });

  it("shows no ready dialog for a review page that opened by itself", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    await writeReviewRecord(record(3, { status: "started", startedAt: ago(20), openBrowser: true }), env);
    await writeLiveState(liveState(3), env);
    const { runner, calls } = effects();

    await runWatch(deps({ runner, fetch: sessionServer({ open: true, reviewing: false, touchedAt: null }).fetch }), { once: true, events: true });

    expect(calls).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "ready" });
  });

  it("opens the pull request chosen in a dialog", async () => {
    await allowAutomaticReviews();
    const { runner, calls, dialogs } = effects([button("Open")]);

    await runWatch(deps({ runner }), { once: true, events: true });

    expect(dialogs()).toEqual([[`${GROUP} in ${REPO}`, "#3 Docs — ghost"]]);
    expect(calls.filter((call) => call.command === "open").map((call) => call.args)).toEqual([[urlOf(3)]]);
  });

  it("opens the review page from a dialog when the automatic review is ready", async () => {
    await allowAutomaticReviews();
    await writeReviewRecord(record(3, { status: "ready", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    const { runner, calls } = effects([button("Open")]);

    await runWatch(deps({ runner, fetch: sessionServer({ open: true, reviewing: false, touchedAt: null }).fetch }), { once: true, events: true });

    expect(calls.filter((call) => call.command === "open").map((call) => call.args)).toEqual([["http://127.0.0.1:4555/#tok-3"]]);
  });

  it("queues a review chosen in a dialog, even after an earlier review of that head", async () => {
    await allowAutomaticReviews();
    await writeReviewRecord(record(3, { status: "finished" }), env);
    const { runner } = effects([button("Review")]);
    const config = installConfig(unclaimed({ openBrowser: true }), { mode: "early" });

    await runWatch(deps({ runner, config }), { once: true, events: true });

    expect(await readReviewRecord(urlOf(3), env)).toEqual(record(3, { openBrowser: true, mode: "early", queuedAt: start.toISOString() }));
  });

  it("checks again right away when a review is chosen in a dialog", async () => {
    await allowAutomaticReviews();
    const { runner } = effects([button("Review")]);
    const controller = new AbortController();
    const sleeps: number[] = [];
    // The fake clock never moves: only the wake ends the first sleep, and a test that waits a second has failed.
    const sleep = (ms: number, wake?: AbortSignal) => new Promise<void>((resolveSleep) => {
      sleeps.push(ms);
      const stop = () => { controller.abort(); resolveSleep(); };
      if (sleeps.length > 1) return stop();
      const timeout = setTimeout(stop, 1_000);
      wake?.addEventListener("abort", () => { clearTimeout(timeout); resolveSleep(); }, { once: true });
    });

    await runWatch(deps({ runner, sleep }), { signal: controller.signal, events: true });

    expect(emitted.map((line) => JSON.parse(line) as { event: string; url: string })).toMatchObject([{ event: "review", url: urlOf(3) }]);
    expect(sleeps).toEqual([5 * 60_000, 5 * 60_000]);
    expect(clock).toBe(start);
  });

  it("does not queue a review chosen in a dialog over one that is still running", async () => {
    await allowAutomaticReviews();
    const running = record(3, { status: "started", startedAt: ago(10) });
    await writeReviewRecord(running, env);
    const { runner } = effects([button("Review")]);

    await runWatch(deps({ runner }), { once: true, events: true });

    expect(await readReviewRecord(urlOf(3), env)).toEqual(running);
  });

  it("does not queue a review chosen in a dialog when nobody would run it", async () => {
    const { runner } = effects([button("Review")]);

    await runWatch(deps({ runner }), { once: true });

    expect(await readReviewRecord(urlOf(3), env)).toBeNull();
    expect(logged).toEqual([`Reviews start only while /my-reviews watch runs. Review #3 with /rr ${urlOf(3)} instead.`]);
  });

  it("does not queue a review chosen in a dialog while automatic reviews are off for missing permissions", async () => {
    const { runner } = effects([button("Review")]);

    await runWatch(deps({ runner }), { once: true, events: true });

    expect(await readReviewRecord(urlOf(3), env)).toBeNull();
    expect(emitted.at(-1)).toBe(JSON.stringify({
      event: "notice",
      text: `Automatic reviews are off, so #3 was not queued. Review it with /rr ${urlOf(3)}.`,
    }));
  });

  it("says once that macOS does not let it show dialogs", async () => {
    await allowAutomaticReviews();
    const denied = "execution error: Not authorized to send Apple events to System Events. (-1743)";
    // osascript starts its message with offsets into the script, which differ from one dialog script to another.
    const offsets = ["52:281: ", "61:290: "];
    const calls: string[] = [];
    const runner: CommandRunner = {
      async run(command) {
        calls.push(command);
        return command === "osascript" ? { stdout: "", stderr: `${offsets.shift()}${denied}\n`, exitCode: 1 } : { stdout: "", stderr: "", exitCode: 0 };
      },
    };
    const notice = JSON.stringify({
      event: "notice",
      text: `Reviewonator cannot show dialogs: ${denied}. Allow it in System Settings → Privacy & Security → Automation.`,
    });

    // The first check shows the first group's dialog and the second the other group's; the Monitor restarts the watcher between them.
    await runWatch(deps({ runner }), { once: true, events: true });
    expect(emitted).toEqual([notice]);
    clock = new Date(start.getTime() + 5 * 60_000);
    await runWatch(deps({ runner }), { once: true, events: true });

    expect(calls.filter((command) => command === "osascript")).toHaveLength(2);
    expect(emitted).toEqual([notice]);
    expect(logged).toEqual([]);
  });

  it("shows no other dialog while one is open", async () => {
    await allowAutomaticReviews();
    let answer!: (value: string) => void;
    const { runner, dialogs } = effects([new Promise<string>((resolveAnswer) => { answer = resolveAnswer; })]);
    const controller = new AbortController();
    const counts: number[] = [];
    const sleep = async () => {
      await flush();
      counts.push(dialogs().length);
      clock = new Date(clock.getTime() + 5 * 60_000);
      if (counts.length === 2) answer(LATER);
      if (counts.length === 3) controller.abort();
      await flush();
    };

    await runWatch(deps({ runner, sleep }), { signal: controller.signal, events: true });

    // The first check shows the first group; the second waits for it; the third shows the other group.
    expect(counts).toEqual([1, 1, 2]);
    expect(dialogs().map((args) => args[0])).toEqual([`${GROUP} in ${REPO}`, `${RESURFACE} in ${REPO}`]);
  });

  it("says once that team review requests are not shown", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    process.env.REVIEWONATOR_TEST_GH_TEAMS_FORBIDDEN = "1";
    const text = "Team review requests are not shown: gh cannot read your teams. Run gh auth refresh -s read:org.";

    await runWatch(deps(), { once: true, events: true });
    await runWatch(deps(), { once: true, events: true });
    expect(emitted).toEqual([JSON.stringify({ event: "notice", text })]);

    await runWatch(deps(), { once: true });
    expect(logged).toEqual([text]);
  });
});
