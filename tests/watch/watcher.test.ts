// @vitest-environment node

import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InstallConfig } from "../../src/install/config";
import type { CommandRunner } from "../../src/platform/command";
import { liveStateKey, writeLiveState, type LiveSessionState } from "../../src/server/live-state";
import { parseWatchConfig } from "../../src/watch/config";
import { WatchGitHub } from "../../src/watch/github";
import { requiredAllowRules } from "../../src/watch/permissions";
import { readReviewRecord, writeReviewRecord, type ReviewRecord } from "../../src/watch/records";
import { saveWatchState, type WatchState } from "../../src/watch/state";
import { reportFailedReview, runWatch, type WatchDeps } from "../../src/watch/watcher";

const fixtureDir = resolve("tests/e2e/fixtures");
const originalPath = process.env.PATH;
const REPO = "acme/widgets";
const GROUP = "Unclaimed";
const RESURFACE = "Worth another look";
const start = new Date("2026-11-27T12:00:00.000Z");
const urlOf = (number: number) => `https://github.com/${REPO}/pull/${number}`;
const ago = (minutes: number) => new Date(start.getTime() - minutes * 60_000).toISOString();
const LATER = "button returned:Later, gave up:false\n";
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
  for (const name of ["FAIL_PAGE2", "TEAMS_FORBIDDEN"]) delete process.env[`REVIEWONATOR_TEST_GH_${name}`];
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

/** Records osascript, open, pbcopy, git, and `gh repo clone`, answering dialogs from a script of answers. */
function effects(answers: Array<string | Promise<string>> = []) {
  const calls: Call[] = [];
  const runner: CommandRunner = {
    async run(command, args, input) {
      calls.push({ command, args, input });
      if (command === "osascript") return { stdout: await (answers.shift() ?? LATER), stderr: "", exitCode: 0 };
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

function liveState(number: number, overrides: Partial<LiveSessionState> = {}): LiveSessionState {
  return { prUrl: urlOf(number), baseUrl: "http://127.0.0.1:4555", token: `tok-${number}`, pid: process.pid, startedAt: ago(20), ...overrides };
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

const statePath = () => join(stateDir, "watch", "state.json");
const lockPath = () => join(stateDir, "watch", "watch.lock");
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 20));

describe("runWatch", () => {
  it("emits one review event with the context directory", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState({}), env);
    const { runner, calls } = effects();
    const workDir = join(stateDir, "watch", "work", liveStateKey(urlOf(3)));
    const atEmit: Array<{ workDirExists: boolean; status: string }> = [];
    const emit = (line: string) => {
      emitted.push(line);
      const saved = JSON.parse(readFileSync(join(stateDir, "watch", "reviews", `${liveStateKey(urlOf(3))}.json`), "utf8")) as ReviewRecord;
      atEmit.push({ workDirExists: existsSync(workDir), status: saved.status });
    };
    const config = installConfig(unclaimed({ autoReview: true, mode: "early" }));

    await runWatch(deps({ runner, emit, config }), { once: true, events: true });

    const clone = join(stateDir, "watch", "clones", "acme__widgets");
    expect(emitted).toEqual([JSON.stringify({ event: "review", url: urlOf(3), mode: "early", contextDir: clone, workDir })]);
    expect(atEmit).toEqual([{ workDirExists: true, status: "started" }]);
    expect(calls.map((call) => [call.command, ...call.args])).toEqual([
      ["gh", "repo", "clone", REPO, clone, "--", "--depth", "1"],
      ["git", "-C", clone, "fetch", "--depth", "1", "origin", "HEAD"],
      ["git", "-C", clone, "reset", "--hard", "FETCH_HEAD"],
    ]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "started", headSha: "head3", mode: "early", startedAt: start.toISOString() });

    clock = new Date(start.getTime() + 5 * 60_000);
    await runWatch(deps({ runner, emit, config }), { once: true, events: true });
    expect(emitted).toHaveLength(1);
  });

  it("keeps going after gh fails and does not save partial state", async () => {
    await allowAutomaticReviews();
    await saveWatchState(settledState(), env);
    const before = await readFile(statePath(), "utf8");
    // Pull request 3 is on the second page: a check that used the first page alone would think it closed.
    await writeReviewRecord(record(3, { status: "ready", startedAt: ago(30), readyAt: ago(10) }), env);
    await writeLiveState(liveState(3), env);
    const server = sessionServer({ open: true, reviewing: false, touchedAt: null });
    process.env.REVIEWONATOR_TEST_GH_FAIL_PAGE2 = "1";
    const controller = new AbortController();
    const afterFailure: string[] = [];
    let sleeps = 0;
    const sleep = async () => {
      sleeps += 1;
      if (sleeps === 1) {
        afterFailure.push(await readFile(statePath(), "utf8"));
        delete process.env.REVIEWONATOR_TEST_GH_FAIL_PAGE2;
        clock = new Date(start.getTime() + 5 * 60_000);
      } else controller.abort();
    };

    await runWatch(deps({ fetch: server.fetch, sleep }), { signal: controller.signal, events: true });

    expect(logged).toEqual(["GitHub is not reachable: gh api failed: gh: API rate limit exceeded (HTTP 403) Try again later."]);
    expect(afterFailure).toEqual([before]);
    expect(server.requests.filter((request) => request.method === "POST")).toEqual([]);
    expect(await readReviewRecord(urlOf(3), env)).toMatchObject({ status: "ready", headSha: "head3" });
    expect(emitted).toEqual([]);
    // The second check ran on complete data and saved its state.
    expect(JSON.parse(await readFile(statePath(), "utf8"))).toMatchObject({ lastCheckAt: clock.toISOString() });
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

  it("refuses a second watcher while the first is alive", async () => {
    await mkdir(join(stateDir, "watch"), { recursive: true });
    await writeFile(lockPath(), `${process.ppid}\n`);

    await expect(runWatch(deps(), { once: true, events: true })).rejects.toThrow(`Another reviewonator watch is running (pid ${process.ppid}).`);

    expect(await readFile(lockPath(), "utf8")).toBe(`${process.ppid}\n`);
    expect(existsSync(statePath())).toBe(false);
  });

  it("takes over the lock of a watcher that has ended and releases it when done", async () => {
    await mkdir(join(stateDir, "watch"), { recursive: true });
    await writeFile(lockPath(), `${await deadPid()}\n`);
    let held = "";
    const sleep = async () => {
      held = await readFile(lockPath(), "utf8");
      controller.abort();
    };
    const controller = new AbortController();

    await runWatch(deps({ sleep }), { signal: controller.signal, events: true });

    expect(held).toBe(`${process.pid}\n`);
    expect(existsSync(lockPath())).toBe(false);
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

  it("asks for a watch setup when no repository is watched", async () => {
    await expect(runWatch(deps({ config: installConfig({ repositories: {} }) }), { once: true }))
      .rejects.toThrow("No repository to watch. Run reviewonator watch setup.");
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
    await writeLiveState(liveState(3), env);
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

    expect(dialogs()).toEqual([["Review ready", "The review of #3 is ready."]]);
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

  it("does not queue a review chosen in a dialog over one that is still running", async () => {
    await allowAutomaticReviews();
    const running = record(3, { status: "started", startedAt: ago(10) });
    await writeReviewRecord(running, env);
    const { runner } = effects([button("Review")]);

    await runWatch(deps({ runner }), { once: true, events: true });

    expect(await readReviewRecord(urlOf(3), env)).toEqual(running);
  });

  it("does not queue a review chosen in a dialog while automatic reviews are off", async () => {
    const { runner } = effects([button("Review")]);

    await runWatch(deps({ runner }), { once: true });

    expect(await readReviewRecord(urlOf(3), env)).toBeNull();
    expect(logged).toEqual([`Automatic reviews are off, so #3 was not queued. Review it with /rr ${urlOf(3)}.`]);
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
