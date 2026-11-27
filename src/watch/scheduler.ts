import type { WatchConfig } from "./config";
import type { Inbox, InboxGroup, InboxItem } from "./inbox";
import type { ReviewRecord } from "./records";
import type { RepositoryWatchState, WatchState } from "./state";

export const AGENT_DID_NOT_START = "The review agent did not start Reviewonator.";
/** An early review starts Reviewonator right away; a full review starts it only when every finding is written. */
const EARLY_AGENT_START_MINUTES = 60;
const FULL_AGENT_START_MINUTES = 180;
/** How long after the watcher gave up on an agent it may still start Reviewonator, which then still stays quiet. */
const LATE_START_MINUTES = 60;
const MINUTE = 60_000;

/** How long the agent of an automatic review may take to start Reviewonator before its review is failed. */
export function agentStartMinutes(mode: ReviewRecord["mode"]): number {
  return mode === "early" ? EARLY_AGENT_START_MINUTES : FULL_AGENT_START_MINUTES;
}

/**
 * True when Reviewonator is started by the agent of an automatic review that asked not to open the browser. A record
 * older than the agent's time to start, plus a late hour, is left over from an earlier review and opens the browser.
 */
export function startsQuietly(record: ReviewRecord | null, now: Date): boolean {
  if (!record || record.openBrowser || record.startedAt === undefined) return false;
  const waiting = record.status === "started" || (record.status === "failed" && record.failure === AGENT_DID_NOT_START);
  const minutes = (now.getTime() - Date.parse(record.startedAt)) / MINUTE;
  return waiting && minutes < agentStartMinutes(record.mode) + LATE_START_MINUTES;
}

/**
 * What the watcher learned about the live session of a reviewed pull request.
 * - No entry, or `reachable: false`: no session answers. A started review is still being written; a ready one is gone.
 * - `reachable: true, open: false`: the session ended. Report a live state that holds a saved result, and is not older
 *   than the review's start, this way too, because its server has stopped.
 */
export type SessionStatus = { prUrl: string; reachable: boolean; open: boolean; reviewing: boolean; touchedAt: string | null };

/** Every record an action carries is the record as it must be saved after the watcher performs the action. */
export type Action =
  | { kind: "dialog"; group: string; repo: string; items: InboxItem[] }
  | { kind: "queueReview"; record: ReviewRecord }
  | { kind: "startReview"; record: ReviewRecord }
  | { kind: "markReady"; record: ReviewRecord }
  | { kind: "markFailed"; record: ReviewRecord; reason: string }
  | { kind: "cancelSession"; record: ReviewRecord; why: "head-moved" | "expired" | "closed" }
  | { kind: "notifyNewerHead"; record: ReviewRecord; headSha: string }
  | { kind: "finish"; record: ReviewRecord };

type RecordAction = Exclude<Action, { kind: "dialog" }>;

export type TickInput = {
  now: Date;
  inboxes: Inbox[];
  openPrUrls: Set<string>;
  config: WatchConfig;
  state: WatchState;
  records: ReviewRecord[];
  sessions: SessionStatus[];
  dialogOpen: boolean;
  reviewsAllowed: boolean;
  /** The configured review mode, for groups that set none. */
  defaultMode: "full" | "early";
};

/** Decides one check of the watcher. It performs nothing; the watcher saves the records and state and runs the actions. */
export function planTick(input: TickInput): { actions: Action[]; state: WatchState } {
  const { now, config } = input;
  const at = now.toISOString();
  const state = structuredClone(input.state);
  // A gap longer than two checks means the laptop slept, and review agents slept with it.
  if (state.lastCheckAt !== undefined && now.getTime() - Date.parse(state.lastCheckAt) > 2 * config.pollMinutes * MINUTE) state.awakeSince = at;
  state.lastCheckAt = at;
  for (const inbox of input.inboxes) state.repos[inbox.repo] = trackRepository(inbox, state.repos[inbox.repo], at);

  const actions: Action[] = [];
  // One dialog per check, shared by ready, failed, and group dialogs, and none while one is open.
  let dialogs = input.dialogOpen ? 0 : 1;
  const items = new Map(input.inboxes.flatMap((inbox) => inbox.groups.flatMap((group) => group.items.map((item) => [item.url, item] as const))));
  const sessions = new Map(input.sessions.map((session) => [session.prUrl, session]));
  const records = new Map(input.records.map((record) => [record.prUrl, record]));
  const perform = (action: RecordAction) => {
    actions.push(action);
    records.set(action.record.prUrl, action.record);
  };
  const hasLiveSession = (prUrl: string) => {
    const session = sessions.get(prUrl);
    return Boolean(session?.reachable && session.open);
  };

  for (const saved of input.records) {
    const session = sessions.get(saved.prUrl);
    const record = adoptLateSession(saved, session);
    records.set(record.prUrl, record);
    const action = followRecord(record, {
      now,
      session,
      open: input.openPrUrls.has(record.prUrl),
      listed: items.has(record.prUrl),
      head: items.get(record.prUrl)?.headSha,
      readyExpiresHours: config.readyExpiresHours,
      awakeSince: state.awakeSince,
    });
    if (!action) continue;
    if (showsDialog(action)) {
      // A transition that cannot show its dialog waits as it is for the next check.
      if (dialogs === 0) continue;
      dialogs -= 1;
    }
    perform(action);
  }

  if (dialogs > 0) {
    const dialog = planDialog(input.inboxes, state, now);
    if (dialog) actions.push(dialog);
  }

  if (!input.reviewsAllowed) return { actions, state };

  for (const inbox of input.inboxes) {
    const repository = state.repos[inbox.repo]!;
    for (const group of inbox.groups) {
      const { autoReview, autoReviewAuthors, debounceMinutes, openBrowser, mode } = group.settings;
      if (!autoReview) continue;
      for (const item of group.items) {
        const key = String(item.number);
        if (repository.autoReviewBaseline[group.name]?.[key] === item.headSha) continue;
        if (autoReviewAuthors && !autoReviewAuthors.includes(item.authorAssociation)) continue;
        if (now.getTime() - Date.parse(repository.firstSeen[key]!.at) < debounceMinutes * MINUTE) continue;
        const existing = records.get(item.url);
        if (existing && (existing.headSha === item.headSha || !isOver(existing))) continue;
        if (hasLiveSession(item.url)) continue;
        perform({
          kind: "queueReview",
          record: {
            prUrl: item.url,
            repo: inbox.repo,
            number: item.number,
            headSha: item.headSha,
            status: "queued",
            openBrowser,
            mode: mode ?? input.defaultMode,
            queuedAt: at,
          },
        });
      }
    }
  }

  let running = [...records.values()].filter((record) => record.status === "started").length;
  const queued = [...records.values()]
    .filter((record) => record.status === "queued")
    .sort((left, right) => Date.parse(left.queuedAt) - Date.parse(right.queuedAt));
  for (const record of queued) {
    if (running >= config.maxConcurrentReviews) break;
    if (hasLiveSession(record.prUrl)) continue;
    // The agent reviews the head it finds, so a head that moved while the review waited must not look stale later.
    const headSha = items.get(record.prUrl)?.headSha ?? record.headSha;
    perform({ kind: "startReview", record: { ...record, headSha, status: "started", startedAt: at } });
    running += 1;
  }

  return { actions, state };
}

/** Records the heads and dialogs of the pull requests in the inbox, forgetting those that left it. */
function trackRepository(inbox: Inbox, previous: RepositoryWatchState | undefined, at: string): RepositoryWatchState {
  const next: RepositoryWatchState = { firstSeen: {}, lastDialog: {}, autoReviewBaseline: {} };
  for (const group of inbox.groups) {
    const shown = previous?.lastDialog[group.name] ?? {};
    const kept: Record<string, string> = {};
    for (const item of group.items) {
      const key = String(item.number);
      const seen = previous?.firstSeen[key];
      next.firstSeen[key] = seen?.headSha === item.headSha ? seen : { headSha: item.headSha, at };
      if (shown[key] !== undefined) kept[key] = shown[key];
    }
    // The configuration gives every group its own name, so a group's entries are its own.
    if (Object.keys(kept).length > 0) next.lastDialog[group.name] = kept;
    // The first check of a group with automatic reviews records what is already open, so none of it is reviewed.
    // Turning automatic reviews off forgets that record, so turning them on again records anew.
    if (group.settings.autoReview) {
      next.autoReviewBaseline[group.name] = previous?.autoReviewBaseline[group.name]
        ?? Object.fromEntries(group.items.map((item) => [String(item.number), item.headSha]));
    }
  }
  return next;
}

/**
 * The due pull requests of one group: the group whose oldest due pull request has waited longest, so a frequent
 * reminder cannot starve another group. Ties go to inbox order.
 */
function planDialog(inboxes: Inbox[], state: WatchState, now: Date): Action | null {
  let chosen: { repo: string; group: InboxGroup; due: InboxItem[]; since: number } | null = null;
  for (const inbox of inboxes) {
    const repository = state.repos[inbox.repo]!;
    for (const group of inbox.groups) {
      if (group.settings.notify !== "dialog") continue;
      const due = group.items
        .map((item) => ({ item, at: dueAt(item, group, repository) }))
        // An unreadable saved time counts as due, so the dialog replaces it.
        .filter((entry) => entry.at !== null && !(entry.at > now.getTime()));
      if (due.length === 0) continue;
      const since = Math.min(...due.map((entry) => entry.at!));
      if (chosen === null || since < chosen.since) chosen = { repo: inbox.repo, group, due: due.map((entry) => entry.item), since };
    }
  }
  if (chosen === null) return null;
  const { lastDialog } = state.repos[chosen.repo]!;
  lastDialog[chosen.group.name] = {
    ...lastDialog[chosen.group.name],
    ...Object.fromEntries(chosen.due.map((item) => [String(item.number), now.toISOString()])),
  };
  return { kind: "dialog", group: chosen.group.name, repo: chosen.repo, items: chosen.due };
}

/** When a pull request's dialog falls due: when it was first seen, or a reminder after the last dialog; null for never. */
function dueAt(item: InboxItem, group: InboxGroup, repository: RepositoryWatchState): number | null {
  const key = String(item.number);
  const last = repository.lastDialog[group.name]?.[key];
  if (last === undefined) return Date.parse(repository.firstSeen[key]!.at);
  const remind = group.settings.remindEveryMinutes;
  return remind === undefined ? null : Date.parse(last) + remind * MINUTE;
}

type RecordContext = {
  now: Date;
  session: SessionStatus | undefined;
  open: boolean;
  /** In a group of its repository's inbox. Records of a repository that could not be read never reach the plan. */
  listed: boolean;
  head: string | undefined;
  readyExpiresHours: number;
  awakeSince: string | undefined;
};

/** At most one action per record and check, so each carried record holds every change. */
function followRecord(record: ReviewRecord, context: RecordContext): RecordAction | null {
  const { now, session, open, listed, head } = context;
  const live = Boolean(session?.reachable && session.open);
  const touched = Boolean(session?.touchedAt);
  const headMoved = head !== undefined && head !== record.headSha;
  const cancel = (why: "head-moved" | "expired" | "closed"): RecordAction => ({ kind: "cancelSession", why, record: { ...record, status: "cancelled" } });
  const finish = (): RecordAction => ({ kind: "finish", record: { ...record, status: "finished" } });
  const fail = (reason: string): RecordAction => ({ kind: "markFailed", reason, record: { ...record, status: "failed", failure: reason, failureShown: true } });
  const notifyNewerHead = (): RecordAction | null =>
    touched && headMoved && record.newerHeadNotified !== head
      ? { kind: "notifyNewerHead", headSha: head!, record: { ...record, newerHeadNotified: head } }
      : null;
  const minutesSince = (time: string | undefined) => (now.getTime() - Date.parse(time ?? record.queuedAt)) / MINUTE;
  // The agent's time starts again when the watcher wakes, because the agent slept too.
  const agentMinutes = () => Math.min(minutesSince(record.startedAt), minutesSince(context.awakeSince ?? record.startedAt));

  switch (record.status) {
    // A pull request that is closed, or that the user is done with, no longer needs the review it waits for.
    case "queued":
      return listed ? null : finish();
    case "started":
      if (!session?.reachable) return agentMinutes() >= agentStartMinutes(record.mode) ? fail(AGENT_DID_NOT_START) : null;
      if (!session.open) return finish();
      if (!touched && !open) return cancel("closed");
      if (!touched && headMoved) return cancel("head-moved");
      if (!session.reviewing) return { kind: "markReady", record: { ...record, status: "ready", readyAt: now.toISOString() } };
      return notifyNewerHead();
    case "ready":
      if (!live) return finish();
      if (touched) return notifyNewerHead();
      if (!open) return cancel("closed");
      if (headMoved) return cancel("head-moved");
      return minutesSince(record.readyAt) >= context.readyExpiresHours * 60 ? cancel("expired") : null;
    case "failed":
      return record.failureShown ? null : fail(record.failure ?? "The automatic review failed.");
    default:
      return null;
  }
}

/** Ready and failed reviews show a dialog, except a ready review whose page opens in the browser by itself. */
function showsDialog(action: RecordAction): boolean {
  return action.kind === "markFailed" || (action.kind === "markReady" && !action.record.openBrowser);
}

/** An agent that starts Reviewonator after its review was failed for not starting it is followed again as started. */
function adoptLateSession(record: ReviewRecord, session: SessionStatus | undefined): ReviewRecord {
  if (record.status !== "failed" || record.failure !== AGENT_DID_NOT_START || !session?.reachable || !session.open) return record;
  const { failure: _failure, failureShown: _failureShown, ...rest } = record;
  return { ...rest, status: "started" };
}

/** A review that ended no longer stops a review of a newer head. */
function isOver(record: ReviewRecord): boolean {
  return record.status === "finished" || record.status === "cancelled" || (record.status === "failed" && record.failureShown === true);
}
