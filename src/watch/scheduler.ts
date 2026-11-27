import type { WatchConfig } from "./config";
import type { Inbox, InboxItem } from "./inbox";
import type { ReviewRecord } from "./records";
import type { RepositoryWatchState, WatchState } from "./state";

export const AGENT_DID_NOT_START = "The review agent did not start Reviewonator.";
const AGENT_START_MINUTES = 60;
const MINUTE = 60_000;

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
  for (const inbox of input.inboxes) state.repos[inbox.repo] = trackRepository(inbox, state.repos[inbox.repo], at);

  const actions: Action[] = [];
  if (!input.dialogOpen) {
    const dialog = planDialog(input.inboxes, state, now);
    if (dialog) actions.push(dialog);
  }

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

  for (const record of input.records) {
    const action = followRecord(record, {
      now,
      session: sessions.get(record.prUrl),
      open: input.openPrUrls.has(record.prUrl),
      head: items.get(record.prUrl)?.headSha,
      readyExpiresHours: config.readyExpiresHours,
    });
    if (action) perform(action);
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
    // Groups may share a name (nothing forbids a rule named like the resurface group), so entries merge, never replace.
    if (Object.keys(kept).length > 0) next.lastDialog[group.name] = { ...next.lastDialog[group.name], ...kept };
    // The first check of a group with automatic reviews records what is already open, so none of it is reviewed.
    // Turning automatic reviews off forgets that record, so turning them on again records anew.
    if (group.settings.autoReview) {
      const baseline = previous?.autoReviewBaseline[group.name]
        ?? Object.fromEntries(group.items.map((item) => [String(item.number), item.headSha]));
      next.autoReviewBaseline[group.name] = { ...next.autoReviewBaseline[group.name], ...baseline };
    }
  }
  return next;
}

/** At most one dialog per check: the due pull requests of the first group, in inbox order, that has any. */
function planDialog(inboxes: Inbox[], state: WatchState, now: Date): Action | null {
  for (const inbox of inboxes) {
    const { lastDialog } = state.repos[inbox.repo]!;
    for (const group of inbox.groups) {
      if (group.settings.notify !== "dialog") continue;
      const shown = lastDialog[group.name] ?? {};
      const remind = group.settings.remindEveryMinutes;
      const due = group.items.filter((item) => {
        const last = shown[String(item.number)];
        return last === undefined || (remind !== undefined && now.getTime() - Date.parse(last) >= remind * MINUTE);
      });
      if (due.length === 0) continue;
      lastDialog[group.name] = { ...shown, ...Object.fromEntries(due.map((item) => [String(item.number), now.toISOString()])) };
      return { kind: "dialog", group: group.name, repo: inbox.repo, items: due };
    }
  }
  return null;
}

type RecordContext = { now: Date; session: SessionStatus | undefined; open: boolean; head: string | undefined; readyExpiresHours: number };

/** At most one action per record and check, so each carried record holds every change. */
function followRecord(record: ReviewRecord, context: RecordContext): RecordAction | null {
  const { now, session, open, head } = context;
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

  switch (record.status) {
    case "queued":
      return open ? null : finish();
    case "started":
      if (!session?.reachable) return minutesSince(record.startedAt) >= AGENT_START_MINUTES ? fail(AGENT_DID_NOT_START) : null;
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

/** A review that ended no longer stops a review of a newer head. */
function isOver(record: ReviewRecord): boolean {
  return record.status === "finished" || record.status === "cancelled" || (record.status === "failed" && record.failureShown === true);
}
