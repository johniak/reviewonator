import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import packageJson from "../package.json" with { type: "json" };
import favicon from "../web/favicon.svg" with { type: "text" };
import appHtml from "../web-dist/index.txt" with { type: "text" };
import { reviewDocumentSchema, validateReviewLocations } from "./domain/review";
import { GitHubClient } from "./github/client";
import { readReviewRecord, type ReviewRecord } from "./watch/records";
import { waitsForAgent } from "./watch/scheduler";
import { BunCommandRunner, openBrowser } from "./platform/command";
import { createApp } from "./server/app";
import { FilePreferenceStore } from "./server/preferences";
import { ReviewSession } from "./server/session";
import { embeddedAliasFiles, embeddedMyReviewsAliasFiles, embeddedMyReviewsFiles, embeddedSkillFiles } from "./install/embedded-skill";
import { createStdinPrompter } from "./install/prompt";
import { runSetup } from "./install/setup";
import { detectInstallMethod } from "./install/install-method";
import { removeOtherExecutables } from "./install/other-executables";
import { runUninstall } from "./install/uninstall";
import { readConfig } from "./install/config";
import { buildInbox, renderInbox } from "./watch/inbox";
import { WatchGitHub } from "./watch/github";
import { bootTime, releaseWatchLock } from "./watch/lock";
import { reportFailedReview, runWatch } from "./watch/watcher";
import { runWatchSetup } from "./watch/wizard";
import type { WatchConfig } from "./watch/config";
import { GhReleaseSource } from "./update/releases";
import { runUpdate } from "./update/self-update";
import { UpdateChecker } from "./update/update-check";
import { skillUpdateHint, syncSkills, type SyncResult } from "./install/sync";
import type { ReviewDocument } from "./domain/review";
import {
  readLiveState,
  removeLiveState,
  writeLiveState,
  type LiveSessionState,
} from "./server/live-state";

const help = `Reviewonator — review a GitHub pull request visually

Usage:
  reviewonator <PR_URL> --review-file <PATH> [--live] [--early] [--watched] [--no-open] [--port <PORT>]
  reviewonator wait <PR_URL>
  reviewonator respond <PR_URL> --review-file <PATH>
  reviewonator deliver <PR_URL> --review-file <PATH> [--final]
  reviewonator inbox [owner/repo] [--json]
  reviewonator watch [--events [--new-session]]
  reviewonator watch setup [owner/repo]
  reviewonator watch report <PR_URL> --failed <REASON>
  reviewonator setup [--targets claude,codex] [--comment-language L] [--reviewer-language L] [--mode full|early] [--reconfigure]
                     [--claude-skill-dir DIR] [--codex-skill-dir DIR]
  reviewonator update [--force]
  reviewonator uninstall [--targets claude,codex]
  reviewonator --version

Requirements:
  gh must be installed and authenticated.
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      "review-file": { type: "string" },
      live: { type: "boolean", default: false },
      early: { type: "boolean", default: false },
      watched: { type: "boolean", default: false },
      final: { type: "boolean", default: false },
      "no-open": { type: "boolean", default: false },
      port: { type: "string" },
      targets: { type: "string" },
      "comment-language": { type: "string" },
      "reviewer-language": { type: "string" },
      mode: { type: "string" },
      "claude-skill-dir": { type: "string" },
      "skill-dir": { type: "string" },
      "codex-skill-dir": { type: "string" },
      reconfigure: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      events: { type: "boolean", default: false },
      "new-session": { type: "boolean", default: false },
      failed: { type: "string" },
    },
  });

  if (values.help) {
    process.stdout.write(help);
    return;
  }

  if (values.version) {
    process.stdout.write(`Reviewonator ${packageJson.version}\n`);
    return;
  }

  if (positionals[0] === "setup") {
    if (positionals.length !== 1) throw new Error(help);
    const prompter = createStdinPrompter();
    const interactive = isInteractive();
    const log = (line: string) => process.stdout.write(`${line}\n`);
    const runner = new BunCommandRunner();
    try {
      await runSetup({
        targets: values.targets,
        commentLanguage: values["comment-language"],
        reviewerLanguage: values["reviewer-language"],
        mode: values.mode,
        claudeSkillDir: values["claude-skill-dir"] ?? values["skill-dir"],
        codexSkillDir: values["codex-skill-dir"],
        reconfigure: values.reconfigure,
      }, {
        env: process.env,
        files: embeddedSkillFiles,
        aliasFiles: embeddedAliasFiles,
        myReviewsFiles: embeddedMyReviewsFiles,
        myReviewsAliasFiles: embeddedMyReviewsAliasFiles,
        version: packageJson.version,
        interactive,
        prompter,
        log,
        watch: { github: new WatchGitHub(runner), runner, platform: currentPlatform(), cwd: process.cwd() },
      });
      const installMethod = await detectInstallMethod(process.execPath);
      if (installMethod.kind === "homebrew") {
        await removeOtherExecutables({
          executablePath: installMethod.executablePath,
          env: process.env,
          runner,
          interactive,
          prompter,
          log,
        });
      }
    } finally {
      prompter.close?.();
    }
    return;
  }

  if (positionals[0] === "update") {
    if (positionals.length !== 1) throw new Error(help);
    const runner = new BunCommandRunner();
    await runUpdate({ force: values.force }, {
      installMethod: await detectInstallMethod(process.execPath),
      runner,
      releases: new GhReleaseSource(runner),
      version: packageJson.version,
      env: process.env,
      log: (line) => process.stdout.write(`${line}\n`),
    });
    return;
  }

  if (positionals[0] === "uninstall") {
    if (positionals.length !== 1) throw new Error(help);
    await runUninstall({ targets: values.targets }, {
      env: process.env,
      installMethod: await detectInstallMethod(process.execPath),
      log: (line) => process.stdout.write(`${line}\n`),
    });
    return;
  }

  const sync = await syncInstalledSkills();

  if (positionals[0] === "inbox") {
    if (positionals.length > 2) throw new Error(help);
    await showInbox(positionals[1], values.json);
    return;
  }

  if (positionals[0] === "watch") {
    if (positionals[1] === "setup") {
      if (positionals.length > 3) throw new Error(help);
      await watchSetup(positionals[2]);
      return;
    }
    if (positionals[1] === "report") {
      if (!positionals[2] || positionals.length !== 3 || !values.failed?.trim()) throw new Error(help);
      await reportFailedReview(positionals[2], values.failed, process.env);
      return;
    }
    if (positionals.length !== 1) throw new Error(help);
    try {
      await watch(values.events, values["new-session"]);
    } catch (error) {
      // The Monitor tool reads stdout only, so an agent learns why the watcher ended from this line.
      if (values.events) process.stdout.write(`${JSON.stringify({ event: "stopped", text: error instanceof Error ? error.message : String(error) })}\n`);
      throw error;
    }
    return;
  }

  if (positionals[0] === "wait") {
    if (!positionals[1] || positionals.length !== 2) throw new Error(help);
    await waitForLiveRequest(positionals[1]);
    return;
  }

  if (positionals[0] === "respond") {
    if (!positionals[1] || positionals.length !== 2 || !values["review-file"]) throw new Error(help);
    await respondToLiveRequest(positionals[1], values["review-file"], sync);
    return;
  }

  if (positionals[0] === "deliver") {
    if (!positionals[1] || positionals.length !== 2 || !values["review-file"]) throw new Error(help);
    await deliverToLiveSession(positionals[1], values["review-file"], values.final, sync);
    return;
  }

  const prUrl = positionals[0];
  const reviewFile = values["review-file"];
  if (!prUrl || !reviewFile || positionals.length !== 1) {
    throw new Error(help);
  }

  // An early review is always live: the agent delivers its work to the open session.
  const live = values.live || values.early;
  if (values.watched && !live) throw new Error("--watched needs --live or --early.");
  // Only the review agent the watcher started passes --watched, so it is checked before anything starts.
  const automatic = values.watched ? await waitingAutomaticReview(prUrl) : null;
  if (live) await ensureNoActiveLiveSession(prUrl);

  const runner = new BunCommandRunner();
  // Only installs that `reviewonator update` can upgrade are offered an update.
  const updates = (await detectInstallMethod(process.execPath)).kind === "unmanaged"
    ? undefined
    : new UpdateChecker({ version: packageJson.version, env: process.env, releases: new GhReleaseSource(runner) });
  updates?.start();
  const github = new GitHubClient(runner);
  await github.verifyPrerequisites();

  const review = await readReviewFile(reviewFile, sync);
  if (new URL(review.prUrl).href !== new URL(prUrl).href) {
    throw new Error("The review JSON belongs to a different pull request URL.");
  }

  if (values.early && (review.comments.length > 0 || review.userThreads.length > 0)) throw new Error("An early review must start without findings.");

  const loaded = await github.loadPullRequest(prUrl);
  validateReviewLocations(review, loaded.patch);

  const session = new ReviewSession(
    loaded.pullRequest, loaded.patch, review, github, loaded.discussion, live, loaded.viewedFiles,
    { early: values.early },
  );
  const token = crypto.randomUUID();
  const app = createApp({ html: appHtml, favicon, token, session, updates, preferences: new FilePreferenceStore(process.env) });
  const requestedPort = values.port ? Number(values.port) : 0;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65_535) {
    throw new Error("--port must be an integer between 0 and 65535.");
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: requestedPort,
    idleTimeout: 0,
    fetch: app.fetch,
  });
  const url = `http://127.0.0.1:${server.port}/#${token}`;
  process.stderr.write(`Reviewonator is ready at ${url}\n`);

  let liveState: LiveSessionState | undefined;
  if (live) {
    liveState = {
      prUrl,
      baseUrl: `http://127.0.0.1:${server.port}`,
      token,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      ...(automatic ? { watched: true } : {}),
    };
    await writeLiveState(liveState);
    process.stderr.write(`Live discussion is active for ${new URL(prUrl).href}\n`);
  }

  // An automatic review that asked not to open the browser waits quietly until the user comes to it.
  if (!values["no-open"] && (!automatic || automatic.openBrowser)) {
    await openBrowser(url, runner);
  }

  const result = await session.waitForResult();
  updates?.stop();
  if (liveState && result.status !== "revision_requested") await writeLiveState({ ...liveState, result });
  await Bun.sleep(100);
  server.stop(true);
  const printed = result.status === "revision_requested" ? { ...result, review: session.review } : result;
  process.stdout.write(`${JSON.stringify(printed)}\n`);
}

/** The watcher's record of the automatic review whose agent runs this start: running, or failed while waiting for it. */
async function waitingAutomaticReview(prUrl: string): Promise<ReviewRecord> {
  const record = await readReviewRecord(prUrl);
  if (!record || !waitsForAgent(record)) throw new Error(`No automatic review is waiting for ${prUrl}.`);
  return record;
}

async function showInbox(repoArgument: string | undefined, json: boolean): Promise<void> {
  const runner = new BunCommandRunner();
  const config = (await readConfig(process.env))?.watch;
  const repos = repoArgument ? [repoArgument] : await defaultInboxRepositories(runner, config);
  if (repos.length === 0) {
    process.stderr.write("No repository to show. Run reviewonator watch setup.\n");
    process.exitCode = 1;
    return;
  }
  const github = new WatchGitHub(runner);
  const inboxes = [];
  for (const repo of repos) inboxes.push(await buildInbox(repo, { github, config, env: process.env }));
  if (inboxes.some((inbox) => !inbox.configured)) {
    process.stderr.write("Using the default groups. Run reviewonator watch setup to choose your own.\n");
  }
  if ((await github.viewer()).teamsUnavailable) {
    process.stderr.write("Team review requests are not shown: gh cannot read your teams. Run gh auth refresh -s read:org.\n");
  }
  process.stdout.write(json ? `${JSON.stringify(inboxes)}\n` : renderInbox(inboxes));
}

function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY) || process.env.REVIEWONATOR_INTERACTIVE === "1";
}

/** Tests replace the platform; the watcher and the wizard themselves never read process.platform. */
function currentPlatform(): NodeJS.Platform {
  return (process.env.REVIEWONATOR_TEST_PLATFORM || process.platform) as NodeJS.Platform;
}

async function watchSetup(repo: string | undefined): Promise<void> {
  // A non-interactive setup does not configure watching.
  if (!isInteractive()) {
    process.stderr.write("reviewonator watch setup needs an interactive terminal.\n");
    process.exitCode = 1;
    return;
  }
  const runner = new BunCommandRunner();
  const prompter = createStdinPrompter();
  try {
    await runWatchSetup(repo, {
      github: new WatchGitHub(runner),
      prompter,
      runner,
      env: process.env,
      platform: currentPlatform(),
      log: (line) => process.stdout.write(`${line}\n`),
      cwd: process.cwd(),
    });
  } finally {
    prompter.close?.();
  }
}

async function watch(events: boolean, newSession: boolean): Promise<void> {
  const config = await readConfig(process.env);
  const platform = currentPlatform();
  const runner = new BunCommandRunner();
  const stop = new AbortController();
  // A watcher that stops removes its lock, so the next one starts without asking whether this one still runs.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stop.abort();
      // A check stuck in gh must not keep a stopped watcher alive.
      setTimeout(() => {
        releaseWatchLock(process.env);
        process.exit();
      }, 5_000).unref();
    });
  }
  await runWatch({
    runner,
    github: new WatchGitHub(runner),
    env: process.env,
    platform,
    now: () => new Date(),
    sleep: (ms, wake) => delay(ms, undefined, { signal: AbortSignal.any([stop.signal, wake]) }).catch(() => undefined),
    emit: (line) => process.stdout.write(`${line}\n`),
    log: (line) => process.stderr.write(`${line}\n`),
    fetch,
    config,
    bootTime: bootTime(),
  }, { events, newSession, signal: stop.signal });
  // A dialog still on screen must not keep a stopped watcher running.
  process.exit();
}

async function defaultInboxRepositories(runner: BunCommandRunner, config: WatchConfig | undefined): Promise<string[]> {
  const current = await runner.run("gh", ["repo", "view", "--json", "nameWithOwner"]);
  if (current.exitCode === 0) {
    try {
      const { nameWithOwner } = JSON.parse(current.stdout) as { nameWithOwner?: unknown };
      if (typeof nameWithOwner === "string") return [nameWithOwner];
    } catch {
      // Fall back to the configured repositories below.
    }
  }
  return Object.keys(config?.repositories ?? {});
}

/** Refreshes managed skills after an upgrade; development runs never touch installed skills. */
async function syncInstalledSkills(): Promise<SyncResult | null> {
  const method = await detectInstallMethod(process.execPath);
  if (method.kind === "unmanaged") return null;
  const result = await syncSkills({
    env: process.env,
    files: embeddedSkillFiles,
    aliasFiles: embeddedAliasFiles,
    myReviewsFiles: embeddedMyReviewsFiles,
    myReviewsAliasFiles: embeddedMyReviewsAliasFiles,
    version: packageJson.version,
  });
  for (const warning of result.warnings) process.stderr.write(`${warning}\n`);
  return result;
}

async function readReviewFile(path: string, sync: SyncResult | null): Promise<ReviewDocument> {
  return withSkillUpdateHint(sync, async () => reviewDocumentSchema.parse(await Bun.file(path).json()));
}

async function withSkillUpdateHint<T>(sync: SyncResult | null, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    const hint = sync && skillUpdateHint(sync);
    if (!hint) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${hint}`);
  }
}

async function waitForLiveRequest(prUrl: string): Promise<void> {
  const state = await readLiveState(prUrl);
  if (state.result) {
    process.stdout.write(`${JSON.stringify(state.result)}\n`);
    await removeLiveState(prUrl);
    return;
  }
  await assertLiveServerReachable(state);
  const result = await liveRequest(state, "/api/agent/wait", undefined, "wait");
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (isFinalResult(result)) await removeLiveState(prUrl);
}

async function respondToLiveRequest(prUrl: string, reviewFile: string, sync: SyncResult | null): Promise<void> {
  const state = await readLiveState(prUrl);
  if (state.result) throw new Error("This live Reviewonator session has already finished.");
  await assertLiveServerReachable(state);
  // The live session validates the response after restoring the user's version of their comments,
  // so only the target pull request is checked here.
  const review = await Bun.file(reviewFile).json() as { prUrl?: unknown };
  if (typeof review.prUrl !== "string" || new URL(review.prUrl).href !== new URL(prUrl).href) {
    throw new Error("The review JSON belongs to a different pull request URL.");
  }
  const result = await withSkillUpdateHint(sync, () => liveRequest(state, "/api/agent/respond", {
    method: "POST",
    body: JSON.stringify(review),
  }, "respond"));
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function deliverToLiveSession(
  prUrl: string,
  reviewFile: string,
  final: boolean,
  sync: SyncResult | null,
): Promise<void> {
  const state = await readLiveState(prUrl);
  if (state.result) {
    if (state.result.status !== "cancelled") throw new Error("This live Reviewonator session has already finished.");
    // The human cancelled while the agent was reviewing; nothing was published and nothing is left to deliver.
    process.stdout.write(`${JSON.stringify(state.result)}\n`);
    await removeLiveState(prUrl);
    return;
  }
  await assertLiveServerReachable(state);
  const review = await readReviewFile(reviewFile, sync);
  if (new URL(review.prUrl).href !== new URL(prUrl).href) {
    throw new Error("The review JSON belongs to a different pull request URL.");
  }
  const result = await withSkillUpdateHint(sync, () => liveRequest(state, "/api/agent/deliver", {
    method: "POST",
    body: JSON.stringify({ review, final }),
  }, "deliver"));
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function liveRequest(
  state: LiveSessionState,
  path: string,
  init?: RequestInit,
  operation = "request",
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(new URL(path, state.baseUrl), {
      ...init,
      headers: {
        authorization: `Bearer ${state.token}`,
        "content-type": "application/json",
        ...init?.headers,
      },
    });
  } catch {
    const retry = operation === "wait"
      ? `reviewonator wait ${state.prUrl}`
      : `the reviewonator ${operation} command for ${state.prUrl}`;
    throw new Error(
      `The live session was reachable, but the ${operation} connection ended unexpectedly. `
      + `Retry ${retry}.`,
    );
  }
  const payload = await response.json() as { error?: string; details?: Array<{ message?: string }> };
  if (!response.ok) {
    const details = (payload.details ?? []).map((issue) => issue.message).filter(Boolean).join("; ");
    const message = payload.error ?? "The live Reviewonator request failed.";
    throw new Error(details ? `${message}: ${details}` : message);
  }
  return payload;
}

async function assertLiveServerReachable(state: LiveSessionState): Promise<void> {
  try {
    const response = await fetch(new URL("/health", state.baseUrl), { signal: AbortSignal.timeout(1_000) });
    if (response.ok) return;
  } catch {
    // Report the saved process as unavailable below.
  }
  throw new Error(
    `No running Reviewonator server was found for ${state.prUrl}. `
    + "The saved live session is stale; start the review again.",
  );
}

function isFinalResult(result: unknown): boolean {
  return typeof result === "object"
    && result !== null
    && "status" in result
    && (result.status === "published" || result.status === "cancelled");
}

async function ensureNoActiveLiveSession(prUrl: string): Promise<void> {
  let state: LiveSessionState;
  try {
    state = await readLiveState(prUrl);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("No live Reviewonator session")) return;
    throw error;
  }
  if (state.result?.status === "cancelled") {
    // Nothing was published, so nothing is lost by starting over.
    await removeLiveState(prUrl);
    return;
  }
  if (state.result) {
    throw new Error(`A completed live session is waiting for the agent. Run reviewonator wait ${prUrl} first.`);
  }
  try {
    const response = await fetch(new URL("/health", state.baseUrl), { signal: AbortSignal.timeout(1_000) });
    if (response.ok) throw new Error(`A live Reviewonator session is already open for ${prUrl}.`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("A live Reviewonator session is already open")) {
      throw error;
    }
  }
  await removeLiveState(prUrl);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
