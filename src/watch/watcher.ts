import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { InstallConfig } from "../install/config";
import type { CommandRunner } from "../platform/command";
import { liveStateDirectory, liveStateKey, readLiveState, type LiveSessionState } from "../server/live-state";
import { prepareContextDirectory } from "./clone";
import { repositoryWatch, type GroupSettings, type WatchConfig } from "./config";
import { DialogUnavailableError, showFailedDialog, showGroupDialog, showReadyDialog, type DialogChoice } from "./dialog";
import { GitHubUnavailableError, type WatchGitHub } from "./github";
import { buildInbox, type Inbox, type InboxItem } from "./inbox";
import { isRunning, releaseWatchLock, takeWatchLock } from "./lock";
import { missingAllowRules, requiredAllowRules } from "./permissions";
import type { Viewer, WatchedPullRequest } from "./pull-request";
import { listReviewRecords, readReviewRecord, writeReviewRecord, type ReviewRecord, type ReviewRecordStatus } from "./records";
import { planTick, type Action, type SessionStatus } from "./scheduler";
import { loadWatchState, saveWatchState, type WatchState } from "./state";

export const WATCH_NEEDS_MACOS = "reviewonator watch needs macOS and Claude Code.";
const TEAMS_UNAVAILABLE = "Team review requests are not shown: gh cannot read your teams. Run gh auth refresh -s read:org.";
const MINUTE = 60_000;
const SESSION_TIMEOUT_MS = 1_000;
/** After this many checks in a row that cannot read a repository, the watcher says so. */
const UNREADABLE_NOTICE_CHECKS = 3;
/** The records whose live session the watcher follows. */
const FOLLOWED: ReviewRecordStatus[] = ["queued", "started", "ready", "failed"];

export type WatchDeps = {
  runner: CommandRunner;
  github: WatchGitHub;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  now: () => Date;
  /** Waits between checks; resolves early when `wake` aborts, as it does when a review was chosen in a dialog. */
  sleep: (ms: number, wake: AbortSignal) => Promise<void>;
  emit: (line: string) => void;
  log: (line: string) => void;
  fetch: typeof fetch;
  /** Null before reviewonator setup. */
  config: InstallConfig | null;
  /** When the machine booted, in milliseconds since the epoch: a process recorded before it has ended. */
  bootTime: number;
};

/**
 * `events` is `--events`: the my-reviews skill reads the event lines and runs the reviews they start. Without it nobody
 * would run them, so no review is queued or started, and notices go to `log`. `newSession` is `--new-session`, the
 * first start of a `/my-reviews watch`: that session has heard no notice yet, so the saved ones are forgotten.
 */
export type WatchOptions = { once?: boolean; signal?: AbortSignal; events?: boolean; newSession?: boolean };

export async function runWatch(deps: WatchDeps, options: WatchOptions = {}): Promise<void> {
  if (deps.platform !== "darwin" || (deps.config && !deps.config.targets.includes("claude"))) throw new Error(WATCH_NEEDS_MACOS);
  const watch = deps.config?.watch;
  if (!watch || Object.keys(watch.repositories).length === 0) throw new Error("No repository to watch. Run reviewonator watch setup.");
  await takeWatchLock(deps.env, deps.now(), deps.bootTime);
  try {
    if (options.events && options.newSession) {
      const { notices: _heard, dialogProblem: _problem, ...state } = await loadWatchState(deps.env);
      await saveWatchState(state, deps.env);
    }
    const watcher = new Watcher(deps, watch, options.events === true, options.signal);
    await watcher.checkPermissions();
    while (!options.signal?.aborted) {
      await watcher.check();
      if (options.once) break;
      await deps.sleep(watch.pollMinutes * MINUTE, watcher.wake);
      watcher.rearmWake();
    }
    if (options.once) await watcher.settled();
  } finally {
    releaseWatchLock(deps.env);
  }
}

/**
 * `watch report`, run for a review agent that cannot finish; the next check shows the failed dialog. A session the
 * agent left open is cancelled first, so the dialog's /rr can start a new one and automatic reviews are not held back.
 */
export async function reportFailedReview(prUrl: string, reason: string, env: NodeJS.ProcessEnv, fetchSession: typeof fetch = fetch): Promise<void> {
  const record = await readReviewRecord(prUrl, env);
  if (!record) throw new Error(`No automatic review was found for ${prUrl}.`);
  const finished = new Error(`The review of ${prUrl} already finished.`);
  if (record.status === "finished" || record.status === "cancelled") throw finished;
  const live = await readLiveState(prUrl, env).catch(() => null);
  // Only a session the agent started with --watched is the review's own; one from before this review is an earlier one's.
  const own = live?.watched === true && !(record.startedAt !== undefined && Date.parse(live.startedAt) < Date.parse(record.startedAt));
  if (own && live.result) throw finished;
  if (own) {
    await fetchSession(new URL("/api/cancel", live.baseUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${live.token}`, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(5 * SESSION_TIMEOUT_MS),
    }).catch(() => undefined);
  }
  await writeReviewRecord({ ...record, status: "failed", failure: reason, failureShown: false }, env);
}

const agentStatusSchema = z.object({ open: z.boolean(), reviewing: z.boolean(), touchedAt: z.string().nullable() });

/** A session whose process lives but did not answer is held: nothing is decided about it in this check. */
type SessionReading = { status: SessionStatus; live?: LiveSessionState } | { held: true };

class Watcher {
  private reviewsAllowed: boolean;
  /** Notices that hold for this whole run, such as missing permissions. */
  private readonly standing: string[] = [];
  /** What a terminal run last reported; a run with events keeps this in the state file instead. */
  private reported: string[] = [];
  private dialog: Promise<void> | null = null;
  /** Checks and dialog answers take turns, so an answer never interleaves with a check's writes. */
  private turn: Promise<unknown> = Promise.resolve();
  /** Aborted when the next check should not wait for the poll; it stays aborted until the sleep it ends is over. */
  private waker = new AbortController();

  constructor(
    private readonly deps: WatchDeps,
    private readonly watch: WatchConfig,
    private readonly events: boolean,
    private readonly signal: AbortSignal | undefined,
  ) {
    this.reviewsAllowed = events;
  }

  /** Review agents run in the background, where a tool that needs permission is denied without asking. */
  async checkPermissions(): Promise<void> {
    if (!this.events) return;
    const { env } = this.deps;
    const required = requiredAllowRules({
      stateDir: liveStateDirectory(env),
      workingDirectories: Object.values(this.watch.repositories).flatMap((repo) => repo.workingDirectory ?? []),
      home: env.HOME ?? homedir(),
    });
    const missing = await missingAllowRules(required, env);
    if (missing.length === 0) return;
    this.reviewsAllowed = false;
    this.standing.push(`Automatic reviews are off until these Claude Code permissions are allowed: ${missing.join(", ")}. Run reviewonator watch setup.`);
  }

  check(): Promise<void> {
    return this.inTurn(() => this.checkNow());
  }

  get wake(): AbortSignal {
    return this.waker.signal;
  }

  /** A wake that came during a check ends the sleep after it, so it is kept until a sleep has seen it. */
  rearmWake(): void {
    if (this.waker.signal.aborted) this.waker = new AbortController();
  }

  async settled(): Promise<void> {
    await this.dialog;
  }

  private async checkNow(): Promise<void> {
    const { env, log } = this.deps;
    const github = forOneCheck(this.deps.github);
    let viewer: Viewer;
    try {
      viewer = await github.viewer();
    } catch (error) {
      if (!(error instanceof GitHubUnavailableError)) throw error;
      // Without the viewer no repository can be grouped, and planning would forget every listed pull request.
      log(`GitHub is not reachable: ${firstLine(error.message)}`);
      return;
    }
    const inboxes: Inbox[] = [];
    const openPrUrls = new Set<string>();
    /** Repository → the first line of why it could not be read. */
    const unreadable = new Map<string, string>();
    for (const repo of Object.keys(this.watch.repositories)) {
      try {
        const inbox = await buildInbox(repo, { github, config: this.watch, env });
        const pulls = await github.openPullRequests(repo, viewer.login);
        inboxes.push(inbox);
        for (const pull of pulls) openPrUrls.add(pull.url);
      } catch (error) {
        if (!(error instanceof GitHubUnavailableError)) throw error;
        // Planning on what was read of it would take its unread pull requests for closed ones, so the repository waits.
        unreadable.set(repo, firstLine(error.message));
        log(`GitHub is not reachable for ${repo}: ${firstLine(error.message)}`);
      }
    }
    // A stopped check shows no dialog and reports nothing; the next watcher checks again.
    if (this.signal?.aborted) return;

    const [state, records] = await Promise.all([loadWatchState(env), listReviewRecords(env)]);
    // The reviews of an unreadable repository are held like an unanswered session: its state entry is not planned either.
    const withheld = records.filter((record) => unreadable.has(record.repo)).map((record) => record.prUrl);
    const sessions = await this.readSessions(records.filter((record) => !withheld.includes(record.prUrl)), inboxes);
    const held = new Set([...sessions.held, ...withheld]);
    // A held session counts as open, so no other review starts for its pull request, and a held running review keeps its slot.
    const heldRunning = records.filter((record) => held.has(record.prUrl) && record.status === "started").length;
    const planned = planTick({
      now: this.deps.now(),
      inboxes,
      openPrUrls,
      config: { ...this.watch, maxConcurrentReviews: this.watch.maxConcurrentReviews - heldRunning },
      state,
      records: records.filter((record) => !held.has(record.prUrl)),
      sessions: [...sessions.statuses, ...[...held].map((prUrl) => ({ prUrl, reachable: true, open: true, reviewing: true, touchedAt: null, watched: false }))],
      dialogOpen: this.dialog !== null,
      reviewsAllowed: this.reviewsAllowed,
      defaultMode: this.defaultMode(),
    });
    const failedChecks = Object.fromEntries([...unreadable.keys()].map((repo) => [repo, (state.failedChecks?.[repo] ?? 0) + 1]));
    planned.state.failedChecks = failedChecks;
    const unreadableNotices = [...unreadable]
      .filter(([repo]) => failedChecks[repo]! >= UNREADABLE_NOTICE_CHECKS)
      .map(([repo, reason]) => `Reviewonator cannot read ${repo}: ${reason}`);
    this.report([
      ...this.standing,
      ...(viewer.teamsUnavailable ? [TEAMS_UNAVAILABLE] : []),
      ...unreadableNotices,
      ...(planned.state.dialogProblem ? [planned.state.dialogProblem] : []),
    ], planned.state);
    for (const action of planned.actions) await this.perform(action, inboxes, sessions.live);
    await saveWatchState(planned.state, env);
  }

  /**
   * Sessions of the followed reviews and of every listed pull request, because a session the user started by hand
   * holds automatic reviews of its pull request back.
   */
  private async readSessions(records: ReviewRecord[], inboxes: Inbox[]) {
    const byUrl = new Map(records.map((record) => [record.prUrl, record]));
    const urls = [...new Set([
      ...records.filter((record) => FOLLOWED.includes(record.status)).map((record) => record.prUrl),
      ...inboxes.flatMap((inbox) => inbox.groups.flatMap((group) => group.items.map((item) => item.url))),
    ])];
    const readings = await Promise.all(urls.map((url) => this.readSession(url, byUrl.get(url))));
    const statuses: SessionStatus[] = [];
    const live = new Map<string, LiveSessionState>();
    const held = new Set<string>();
    readings.forEach((reading, index) => {
      const url = urls[index]!;
      if ("held" in reading) {
        held.add(url);
        this.deps.log(`The Reviewonator session of ${url} did not answer. It is checked again next time.`);
        return;
      }
      statuses.push(reading.status);
      if (reading.live) live.set(url, reading.live);
    });
    return { statuses, live, held };
  }

  private async readSession(prUrl: string, record: ReviewRecord | undefined): Promise<SessionReading> {
    const gone: SessionStatus = { prUrl, reachable: false, open: false, reviewing: false, touchedAt: null, watched: false };
    const live = await readLiveState(prUrl, this.deps.env).catch(() => null);
    if (!live) return { status: gone };
    const watched = live.watched === true;
    if (live.result) {
      // A result saved before this review started belongs to an earlier session.
      const earlier = record?.startedAt !== undefined && Date.parse(live.startedAt) < Date.parse(record.startedAt);
      return earlier ? { status: gone } : { status: { ...gone, reachable: true, watched } };
    }
    try {
      const response = await this.deps.fetch(new URL("/api/agent/status", live.baseUrl), {
        headers: { authorization: `Bearer ${live.token}` },
        signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { status: { prUrl, reachable: true, watched, ...agentStatusSchema.parse(await response.json()) }, live };
    } catch {
      return isRunning(live.pid, live.startedAt, this.deps.bootTime) ? { held: true } : { status: gone };
    }
  }

  private async perform(action: Action, inboxes: Inbox[], live: Map<string, LiveSessionState>): Promise<void> {
    const { env, runner } = this.deps;
    switch (action.kind) {
      case "dialog": {
        const group = inboxes.find((inbox) => inbox.repo === action.repo)?.groups.find((entry) => entry.name === action.group);
        const shown = showGroupDialog(runner, `${action.group} in ${action.repo}`, action.items);
        this.showDialog(shown, (choice) => this.followChoice(choice, action.repo, group!.settings));
        return;
      }
      case "queueReview":
        await writeReviewRecord(action.record, env);
        return;
      case "finish":
        await writeReviewRecord(action.record, env);
        await removeWorkDirectory(action.record.prUrl, env);
        return;
      case "startReview":
        await this.startReview(action.record);
        return;
      case "markReady": {
        await writeReviewRecord(action.record, env);
        const { number, prUrl, openBrowser } = action.record;
        // A page that opened by itself needs no dialog.
        if (!openBrowser) {
          this.showDialog(showReadyDialog(runner, action.record.repo, number), (answer) => (answer === "open" ? this.openReviewPage(prUrl) : undefined));
        }
        return;
      }
      case "markFailed":
        await writeReviewRecord(action.record, env);
        this.showDialog(showFailedDialog(runner, action.record.number, action.record.prUrl), () => undefined);
        return;
      // A session that did not take the request keeps its record, so the next check asks again.
      case "cancelSession":
        if (await this.post(live.get(action.record.prUrl), action.record.prUrl, "/api/cancel", {})) {
          await writeReviewRecord(action.record, env);
          await removeWorkDirectory(action.record.prUrl, env);
        }
        return;
      case "notifyNewerHead":
        if (await this.post(live.get(action.record.prUrl), action.record.prUrl, "/api/agent/head", { headSha: action.headSha })) {
          await writeReviewRecord(action.record, env);
        }
        return;
    }
  }

  private async startReview(record: ReviewRecord): Promise<void> {
    const { env, runner } = this.deps;
    // A stopped watcher's Monitor is gone, so nobody would run the review; it stays queued for the next watcher.
    if (this.signal?.aborted) return;
    let contextDir: string;
    try {
      contextDir = await prepareContextDirectory(runner, record.repo, repositoryWatch(this.watch, record.repo), env);
    } catch (error) {
      // The stop may have ended the clone too; that is no failure of the repository.
      if (this.signal?.aborted) return;
      // Retrying would block the queue for good when the clone cannot be read, so the user is told instead.
      const failure = `The repository instructions could not be prepared: ${oneLine(messageOf(error))}`;
      this.deps.log(`${failure} (${record.prUrl})`);
      await writeReviewRecord({ ...record, status: "failed", failure, failureShown: false }, env);
      return;
    }
    if (this.signal?.aborted) return;
    // A failed review leaves its files behind, so each review starts in an empty directory.
    await removeWorkDirectory(record.prUrl, env);
    const workDir = workDirectory(record.prUrl, env);
    await mkdir(workDir, { recursive: true, mode: 0o700 });
    // The Reviewonator process the agent starts reads this record, so it is saved before the agent is spawned.
    await writeReviewRecord(record, env);
    this.deps.emit(JSON.stringify({ event: "review", url: record.prUrl, mode: record.mode, contextDir, workDir }));
  }

  /** The dialog stays on screen beside the checks; until it closes, the scheduler plans no other. */
  private showDialog<T>(shown: Promise<T>, then: (answer: T) => Promise<void> | void): void {
    this.dialog = shown
      .then((answer) => this.inTurn(async () => then(answer)))
      .catch((error) => (error instanceof DialogUnavailableError
        ? this.inTurn(() => this.reportDialogProblem(error.message))
        : this.deps.log(`The dialog failed: ${oneLine(messageOf(error))}`)))
      .catch((error) => this.deps.log(`The dialog failed: ${oneLine(messageOf(error))}`))
      .finally(() => {
        this.dialog = null;
      });
  }

  /** Said once, like the other notices: the state remembers it, so every later check reports it as already said. */
  private async reportDialogProblem(reason: string): Promise<void> {
    const { env } = this.deps;
    const text = `Reviewonator cannot show dialogs: ${reason}. Allow it in System Settings → Privacy & Security → Automation.`;
    const state = await loadWatchState(env);
    const reported = this.events ? state.notices ?? [] : this.reported;
    if (!reported.includes(text)) {
      this.say(text);
      if (this.events) state.notices = [...reported, text];
      else this.reported = [...reported, text];
    }
    state.dialogProblem = text;
    await saveWatchState(state, env);
  }

  private async followChoice(choice: DialogChoice, repo: string, settings: GroupSettings): Promise<void> {
    const { item } = choice;
    if (!item) return;
    if (choice.action === "open") await this.open(item.reviewPage ?? item.url);
    if (choice.action === "review") await this.queueChosen(item, repo, settings);
  }

  /** A review chosen in a dialog skips the debounce and waits in the queue like any automatic review. */
  private async queueChosen(item: InboxItem, repo: string, settings: GroupSettings): Promise<void> {
    if (!this.events) {
      // Without --events no skill reads the review event, so nothing would run the review.
      this.say(`Reviews start only while /my-reviews watch runs. Review #${item.number} with /rr ${item.url} instead.`);
      return;
    }
    if (!this.reviewsAllowed) {
      this.say(`Automatic reviews are off, so #${item.number} was not queued. Review it with /rr ${item.url}.`);
      return;
    }
    const { env } = this.deps;
    const existing = await readReviewRecord(item.url, env);
    // A queued, running, or ready review is already on its way; an ended one does not stop a new one.
    if (existing && ["queued", "started", "ready"].includes(existing.status)) return;
    await writeReviewRecord({
      prUrl: item.url,
      repo,
      number: item.number,
      headSha: item.headSha,
      status: "queued",
      openBrowser: settings.openBrowser,
      mode: settings.mode ?? this.defaultMode(),
      queuedAt: this.deps.now().toISOString(),
    }, env);
    // The user is waiting for this review, so the next check starts it without waiting for the poll.
    this.waker.abort();
  }

  private async openReviewPage(prUrl: string): Promise<void> {
    const live = await readLiveState(prUrl, this.deps.env).catch(() => null);
    await this.open(live && !live.result ? `${live.baseUrl}/#${live.token}` : prUrl);
  }

  private async open(url: string): Promise<void> {
    const result = await this.deps.runner.run("open", [url]);
    if (result.exitCode !== 0) this.deps.log(`Could not open ${url}: ${oneLine(result.stderr)}`);
  }

  private async post(live: LiveSessionState | undefined, prUrl: string, path: string, body: object): Promise<boolean> {
    if (live) {
      try {
        const response = await this.deps.fetch(new URL(path, live.baseUrl), {
          method: "POST",
          headers: { authorization: `Bearer ${live.token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(5 * SESSION_TIMEOUT_MS),
        });
        if (response.ok) return true;
      } catch {
        // Reported below.
      }
    }
    this.deps.log(`The Reviewonator session of ${prUrl} did not answer. It is checked again next time.`);
    return false;
  }

  /**
   * Reports each notice once while it holds. Runs with events remember them in the state file, because the Monitor
   * restarts the watcher at least every 30 minutes and every line it prints wakes the session.
   */
  private report(notices: string[], state: WatchState): void {
    const reported = this.events ? state.notices ?? [] : this.reported;
    for (const text of notices) if (!reported.includes(text)) this.say(text);
    if (this.events) state.notices = notices;
    else this.reported = notices;
  }

  private say(text: string): void {
    if (this.events) this.deps.emit(JSON.stringify({ event: "notice", text }));
    else this.deps.log(text);
  }

  private defaultMode(): "full" | "early" {
    return this.deps.config?.mode ?? "full";
  }

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const result = this.turn.then(task);
    this.turn = result.catch(() => undefined);
    return result;
  }
}

/** Where a review agent keeps its files. The watcher removes it when the review ends, so the agent needs no rm. */
function workDirectory(prUrl: string, env: NodeJS.ProcessEnv): string {
  return join(liveStateDirectory(env), "watch", "work", liveStateKey(prUrl));
}

async function removeWorkDirectory(prUrl: string, env: NodeJS.ProcessEnv): Promise<void> {
  await rm(workDirectory(prUrl, env), { recursive: true, force: true });
}

/** The same client, reading the viewer and each repository's pull requests once, so the inbox and the open set agree. */
function forOneCheck(github: WatchGitHub): WatchGitHub {
  let viewer: Promise<Viewer> | undefined;
  const pulls = new Map<string, Promise<WatchedPullRequest[]>>();
  return Object.assign(Object.create(github) as WatchGitHub, {
    viewer: () => (viewer ??= github.viewer()),
    openPullRequests: (repo: string, login: string) => {
      if (!pulls.has(repo)) pulls.set(repo, github.openPullRequests(repo, login));
      return pulls.get(repo)!;
    },
  });
}

function firstLine(text: string): string {
  return text.split("\n")[0]!.trim();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
