// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { GroupSettings, WatchConfig } from "../../src/watch/config";
import type { Inbox, InboxGroup, InboxItem } from "../../src/watch/inbox";
import type { ReviewRecord } from "../../src/watch/records";
import { AGENT_DID_NOT_START, agentStartMinutes, planTick, type Action, type SessionStatus } from "../../src/watch/scheduler";
import type { WatchState } from "../../src/watch/state";

const now = new Date("2026-11-27T12:00:00.000Z");
const REPO = "acme/widgets";
const AUTO = "Automatic";

const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
const urlOf = (number: number, repo = REPO) => `https://github.com/${repo}/pull/${number}`;

function item(number: number, overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    number,
    title: `Change ${number}`,
    url: urlOf(number),
    author: "alice",
    authorAssociation: "MEMBER",
    body: "",
    headSha: `head-${number}`,
    ...overrides,
  };
}

function settings(overrides: Partial<GroupSettings> = {}): GroupSettings {
  return { notify: "dialog", doneWhen: "reviewed", autoReview: false, debounceMinutes: 10, openBrowser: false, ...overrides };
}

function group(name: string, items: InboxItem[], overrides: Partial<GroupSettings> = {}): InboxGroup {
  return { name, resurface: false, settings: settings(overrides), items };
}

const auto = (items: InboxItem[], overrides: Partial<GroupSettings> = {}) => group(AUTO, items, { autoReview: true, ...overrides });

const inbox = (groups: InboxGroup[], repo = REPO): Inbox => ({ repo, configured: true, groups });

/** Pull requests listed in a group without dialogs or automatic reviews, so their queued reviews stay queued. */
const listed = (...numbers: number[]) => ({ inboxes: [inbox([group("Listed", numbers.map((number) => item(number)), { notify: "none" })])] });

function config(overrides: Partial<WatchConfig> = {}): WatchConfig {
  return { pollMinutes: 5, maxConcurrentReviews: 1, readyExpiresHours: 24, repositories: {}, ...overrides };
}

function record(number: number, overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    prUrl: urlOf(number),
    repo: REPO,
    number,
    headSha: `head-${number}`,
    status: "queued",
    openBrowser: false,
    mode: "full",
    queuedAt: ago(30),
    ...overrides,
  };
}

/** The session the watcher's own review agent started, with --watched. */
function session(number: number, overrides: Partial<SessionStatus> = {}): SessionStatus {
  return { prUrl: urlOf(number), reachable: true, open: true, reviewing: false, touchedAt: null, watched: true, ...overrides };
}

/** A session the user started by hand, without --watched. */
const own = (number: number, overrides: Partial<SessionStatus> = {}) => session(number, { watched: false, ...overrides });

/** A repository whose automatic group was checked before, whose heads have settled, and whose dialogs were shown. */
function settled(items: InboxItem[], baseline: Record<string, string> = {}, minutes = 60): WatchState {
  return {
    repos: {
      [REPO]: {
        firstSeen: Object.fromEntries(items.map((entry) => [String(entry.number), { headSha: entry.headSha, at: ago(minutes) }])),
        lastDialog: { [AUTO]: Object.fromEntries(items.map((entry) => [String(entry.number), ago(minutes)])) },
        autoReviewBaseline: { [AUTO]: baseline },
      },
    },
  };
}

type TickInput = Parameters<typeof planTick>[0];

function tick(overrides: Partial<TickInput> = {}) {
  const inboxes = overrides.inboxes ?? [];
  return planTick({
    now,
    inboxes,
    openPrUrls: new Set(inboxes.flatMap((entry) => entry.groups.flatMap((each) => each.items.map((pull) => pull.url)))),
    config: config(),
    state: { repos: {} },
    records: [],
    sessions: [],
    dialogOpen: false,
    reviewsAllowed: true,
    defaultMode: "full",
    ...overrides,
  });
}

const kinds = (actions: Action[]) => actions.map((action) => action.kind);
const ofKind = <K extends Action["kind"]>(actions: Action[], kind: K) =>
  actions.filter((action): action is Extract<Action, { kind: K }> => action.kind === kind);

/** The actions that put a dialog on screen. */
const showsDialog = (action: Action) =>
  action.kind === "dialog" || action.kind === "markFailed" || (action.kind === "markReady" && !action.record.openBrowser);
const label = (action: Action) => (action.kind === "dialog" ? action.group : `${action.kind} #${action.record.number}`);

/** The records as the watcher saves them after performing the actions. */
function apply(records: ReviewRecord[], actions: Action[]): ReviewRecord[] {
  const saved = new Map(records.map((each) => [each.prUrl, each]));
  for (const action of actions) if (action.kind !== "dialog") saved.set(action.record.prUrl, action.record);
  return [...saved.values()];
}

describe("dialogs", () => {
  it("shows the new pull requests of a group in one dialog", () => {
    const { actions, state } = tick({ inboxes: [inbox([group("Awaiting your review", [item(1), item(2)])])] });

    expect(actions).toEqual([{ kind: "dialog", group: "Awaiting your review", repo: REPO, items: [item(1), item(2)] }]);
    expect(state.repos[REPO]!.lastDialog).toEqual({ "Awaiting your review": { 1: now.toISOString(), 2: now.toISOString() } });
  });

  it("shows only the first due group and records only its dialog", () => {
    const inboxes = [inbox([group("Hotfix", [item(1)]), group("Awaiting your review", [item(2)])])];

    const first = tick({ inboxes });
    expect(ofKind(first.actions, "dialog").map((action) => action.group)).toEqual(["Hotfix"]);
    expect(first.state.repos[REPO]!.lastDialog).toEqual({ Hotfix: { 1: now.toISOString() } });

    const second = tick({ now: later(5), inboxes, state: first.state });
    expect(ofKind(second.actions, "dialog").map((action) => action.group)).toEqual(["Awaiting your review"]);
  });

  it("shows no dialog while one is open", () => {
    const { actions, state } = tick({ inboxes: [inbox([group("Awaiting your review", [item(1)])])], dialogOpen: true });

    expect(actions).toEqual([]);
    expect(state.repos[REPO]!.lastDialog).toEqual({});
  });

  it("reminds about a pull request every remindEveryMinutes", () => {
    const state: WatchState = {
      repos: { [REPO]: { firstSeen: {}, lastDialog: { Hotfix: { 1: ago(59), 2: ago(60) } }, autoReviewBaseline: {} } },
    };
    const { actions } = tick({ inboxes: [inbox([group("Hotfix", [item(1), item(2), item(3)], { remindEveryMinutes: 60 })])], state });

    expect(actions).toEqual([{ kind: "dialog", group: "Hotfix", repo: REPO, items: [item(2), item(3)] }]);
  });

  it("does not remind a group without remindEveryMinutes", () => {
    const state: WatchState = { repos: { [REPO]: { firstSeen: {}, lastDialog: { Hotfix: { 1: ago(600) } }, autoReviewBaseline: {} } } };

    expect(tick({ inboxes: [inbox([group("Hotfix", [item(1)])])], state }).actions).toEqual([]);
  });

  it("never shows a dialog for a group with notify none", () => {
    const { actions, state } = tick({
      inboxes: [inbox([group("Release plumbing", [item(1)], { notify: "none", remindEveryMinutes: 5 }), group("Awaiting your review", [item(2)])])],
    });

    expect(ofKind(actions, "dialog").map((action) => action.group)).toEqual(["Awaiting your review"]);
    expect(state.repos[REPO]!.lastDialog["Release plumbing"]).toBeUndefined();
  });

  it("follows inbox order across repositories", () => {
    const gadgets = "acme/gadgets";
    const { actions } = tick({
      inboxes: [inbox([group("Awaiting your review", [item(7, { url: urlOf(7, gadgets) })])], gadgets), inbox([group("Awaiting your review", [item(1)])])],
    });

    expect(ofKind(actions, "dialog").map((action) => action.repo)).toEqual([gadgets]);
  });

  it("shows a dialog again when a pull request comes back to its group", () => {
    const state: WatchState = {
      repos: { [REPO]: { firstSeen: {}, lastDialog: { "Awaiting your review": { 1: ago(10), 2: ago(10) } }, autoReviewBaseline: {} } },
    };

    const away = tick({ inboxes: [inbox([group("Awaiting your review", [item(2)])])], state });
    expect(away.actions).toEqual([]);

    const back = tick({ now: later(5), inboxes: [inbox([group("Awaiting your review", [item(1), item(2)])])], state: away.state });
    expect(back.actions).toEqual([{ kind: "dialog", group: "Awaiting your review", repo: REPO, items: [item(1)] }]);
  });

  it("a long sleep produces one dialog, not a burst", () => {
    const groups = ["Hotfix", "Awaiting your review", "No reviewer requested"].map((name, index) =>
      group(name, [item(index + 1)], { remindEveryMinutes: 60 }));
    let state: WatchState = {
      lastCheckAt: ago(600),
      repos: {
        [REPO]: {
          firstSeen: {},
          lastDialog: Object.fromEntries(groups.map((each, index) => [each.name, { [String(index + 1)]: ago(600) }])),
          autoReviewBaseline: {},
        },
      },
    };
    let records = [
      record(4, { status: "started", startedAt: ago(620) }),
      record(5, { status: "failed", startedAt: ago(620), failure: "The review agent was denied a tool." }),
    ];
    const openPrUrls = new Set([1, 2, 3, 4, 5].map((number) => urlOf(number)));

    const shown: string[] = [];
    [false, true, false, false, false, false, false].forEach((dialogOpen, step) => {
      const result = tick({ now: later(step * 5), inboxes: [inbox(groups)], state, records, sessions: [session(4)], openPrUrls, dialogOpen });
      const visible = result.actions.filter(showsDialog);
      expect(visible.length).toBeLessThanOrEqual(dialogOpen ? 0 : 1);
      shown.push(...visible.map(label));
      state = result.state;
      records = apply(records, result.actions);
    });

    expect(shown).toEqual(["markReady #4", "markFailed #5", "Hotfix", "Awaiting your review", "No reviewer requested"]);
  });

  it("a frequent reminder does not starve another group", () => {
    const groups = [group("Hotfix", [item(1)], { remindEveryMinutes: 5 }), group("Awaiting your review", [item(2)], { remindEveryMinutes: 60 })];
    let state: WatchState = {
      repos: { [REPO]: { firstSeen: {}, lastDialog: { Hotfix: { 1: ago(5) }, "Awaiting your review": { 2: ago(65) } }, autoReviewBaseline: {} } },
    };

    const shown: string[] = [];
    for (let step = 0; step < 3; step += 1) {
      const result = tick({ now: later(step * 5), inboxes: [inbox(groups)], state });
      shown.push(...ofKind(result.actions, "dialog").map((action) => action.group));
      state = result.state;
    }

    expect(shown).toEqual(["Awaiting your review", "Hotfix", "Hotfix"]);
  });

  it("a long sleep settles the debounce and expires ready reviews in the same check", () => {
    const pulls = [item(1), item(2)];
    const state = settled(pulls, {}, 600);
    state.repos[REPO]!.lastDialog = { [AUTO]: { 1: ago(600), 2: ago(600) }, Hotfix: { 3: ago(600) } };

    const { actions } = tick({
      inboxes: [inbox([group("Hotfix", [item(3)], { remindEveryMinutes: 60 }), auto(pulls)])],
      state,
      records: [record(2, { status: "ready", startedAt: ago(25 * 60), readyAt: ago(24 * 60) })],
      sessions: [session(2)],
      config: config({ maxConcurrentReviews: 1 }),
    });

    expect(kinds(actions)).toEqual(["cancelSession", "dialog", "queueReview", "startReview"]);
    expect(ofKind(actions, "cancelSession")[0]!.why).toBe("expired");
    expect(ofKind(actions, "queueReview")[0]!.record.number).toBe(1);
  });
});

describe("debounce", () => {
  it("waits for the head to settle", () => {
    const pulls = [item(1)];

    expect(ofKind(tick({ inboxes: [inbox([auto(pulls)])], state: settled(pulls, {}, 9) }).actions, "queueReview")).toEqual([]);
    expect(ofKind(tick({ inboxes: [inbox([auto(pulls)])], state: settled(pulls, {}, 10) }).actions, "queueReview")).toHaveLength(1);
  });

  it("restarts the debounce when the head changes", () => {
    const state = settled([item(1, { headSha: "old" })]);
    const { actions, state: next } = tick({ inboxes: [inbox([auto([item(1)])])], state });

    expect(actions).toEqual([]);
    expect(next.repos[REPO]!.firstSeen).toEqual({ 1: { headSha: "head-1", at: now.toISOString() } });
  });

  it("does not review authors outside autoReviewAuthors", () => {
    const pulls = [item(1), item(2, { authorAssociation: "CONTRIBUTOR" })];
    const { actions } = tick({
      inboxes: [inbox([auto(pulls, { autoReviewAuthors: ["MEMBER", "OWNER"] })])],
      state: settled(pulls),
      config: config({ maxConcurrentReviews: 5 }),
    });

    expect(ofKind(actions, "queueReview").map((action) => action.record.number)).toEqual([1]);
  });
});

describe("first check", () => {
  it("does not review pull requests open at the first check", () => {
    const { actions, state } = tick({ inboxes: [inbox([auto([item(1), item(2)], { debounceMinutes: 0 })])] });

    expect(kinds(actions)).toEqual(["dialog"]);
    expect(state.repos[REPO]!.autoReviewBaseline).toEqual({ [AUTO]: { 1: "head-1", 2: "head-2" } });
  });

  it("reviews a new head of a baseline pull request", () => {
    const pulls = [item(1), item(2)];
    const { actions } = tick({ inboxes: [inbox([auto(pulls)])], state: settled(pulls, { 1: "head-1", 2: "old" }) });

    expect(ofKind(actions, "queueReview").map((action) => action.record.number)).toEqual([2]);
  });

  it("reviews a pull request that opens after the first check of an empty group", () => {
    const first = tick({ inboxes: [inbox([auto([], { debounceMinutes: 0 })])] });
    expect(first.state.repos[REPO]!.autoReviewBaseline).toEqual({ [AUTO]: {} });

    const second = tick({ now: later(5), inboxes: [inbox([auto([item(3)], { debounceMinutes: 0 })])], state: first.state });
    expect(ofKind(second.actions, "queueReview").map((action) => action.record.number)).toEqual([3]);
  });

  it("records the open pull requests again when automatic reviews are turned back on", () => {
    const off = tick({ inboxes: [inbox([group(AUTO, [item(1)])])], state: settled([item(1)]) });
    expect(off.state.repos[REPO]!.autoReviewBaseline).toEqual({});

    const on = tick({ now: later(5), inboxes: [inbox([auto([item(1)], { debounceMinutes: 0 })])], state: off.state });
    expect(ofKind(on.actions, "queueReview")).toEqual([]);
    expect(on.state.repos[REPO]!.autoReviewBaseline).toEqual({ [AUTO]: { 1: "head-1" } });
  });
});

describe("queue", () => {
  it("queues an eligible pull request with its group's browser and review mode", () => {
    const pulls = [item(1), item(2)];
    const state = settled(pulls);
    state.repos[REPO]!.lastDialog = { [AUTO]: { 1: ago(60) }, Second: { 2: ago(60) } };
    state.repos[REPO]!.autoReviewBaseline = { [AUTO]: {}, Second: {} };
    const running = record(9, { status: "started", startedAt: ago(1) });

    const { actions } = tick({
      inboxes: [inbox([auto([item(1)], { openBrowser: true, mode: "early" }), { ...auto([item(2)]), name: "Second" }])],
      state,
      defaultMode: "early",
      records: [running],
      openPrUrls: new Set([urlOf(1), urlOf(2), urlOf(9)]),
    });

    expect(actions).toEqual([
      { kind: "queueReview", record: { prUrl: urlOf(1), repo: REPO, number: 1, headSha: "head-1", status: "queued", openBrowser: true, mode: "early", queuedAt: now.toISOString() } },
      { kind: "queueReview", record: { prUrl: urlOf(2), repo: REPO, number: 2, headSha: "head-2", status: "queued", openBrowser: false, mode: "early", queuedAt: now.toISOString() } },
    ]);
  });

  it("uses the configured review mode when the group has none", () => {
    const { actions } = tick({ inboxes: [inbox([auto([item(1)])])], state: settled([item(1)]), defaultMode: "full" });

    expect(ofKind(actions, "queueReview")[0]!.record.mode).toBe("full");
  });

  it("starts a review queued in the same check", () => {
    const { actions } = tick({ inboxes: [inbox([auto([item(1)])])], state: settled([item(1)]) });

    expect(kinds(actions)).toEqual(["queueReview", "startReview"]);
    expect(ofKind(actions, "startReview")[0]!.record).toEqual({
      ...ofKind(actions, "queueReview")[0]!.record,
      status: "started",
      startedAt: now.toISOString(),
    });
  });

  it("reviews a pull request and head only once", () => {
    const pulls = [item(1), item(2), item(3), item(4)];
    const { actions } = tick({
      inboxes: [inbox([auto(pulls)])],
      state: settled(pulls),
      records: [
        record(1, { status: "finished" }),
        record(2, { status: "cancelled" }),
        record(3, { status: "failed", failure: "Denied", failureShown: true }),
        record(4, { status: "queued" }),
      ],
      config: config({ maxConcurrentReviews: 5 }),
    });

    expect(ofKind(actions, "queueReview")).toEqual([]);
    expect(ofKind(actions, "startReview").map((action) => action.record.number)).toEqual([4]);
  });

  it("reviews a new head after the earlier review ended", () => {
    const pulls = [item(1), item(2), item(3)];
    const { actions } = tick({
      inboxes: [inbox([auto(pulls)])],
      state: settled(pulls),
      records: [
        record(1, { status: "finished", headSha: "old" }),
        record(2, { status: "cancelled", headSha: "old" }),
        record(3, { status: "failed", headSha: "old", failure: "Denied", failureShown: true }),
      ],
      config: config({ maxConcurrentReviews: 5 }),
    });

    expect(ofKind(actions, "queueReview").map((action) => action.record.number)).toEqual([1, 2, 3]);
  });

  it("does not queue a new head while a review of the pull request is in progress", () => {
    const pulls = [item(1), item(2)];
    const { actions } = tick({
      inboxes: [inbox([auto(pulls)])],
      state: settled(pulls),
      records: [
        record(1, { status: "started", headSha: "old", startedAt: ago(5) }),
        record(2, { status: "ready", headSha: "old", startedAt: ago(20), readyAt: ago(10) }),
      ],
      sessions: [session(2, { touchedAt: ago(5) })],
      config: config({ maxConcurrentReviews: 5 }),
    });

    expect(kinds(actions)).toEqual(["notifyNewerHead"]);
  });

  it("does not queue a review while the user has a live session for the pull request", () => {
    const { actions } = tick({ inboxes: [inbox([auto([item(1)])])], state: settled([item(1)]), sessions: [own(1)] });

    expect(actions).toEqual([]);
  });

  it("does not queue or start reviews when they are not allowed", () => {
    const pulls = [item(1), item(2)];
    const { actions } = tick({
      inboxes: [inbox([auto(pulls)])],
      state: settled(pulls),
      records: [record(2)],
      reviewsAllowed: false,
    });

    expect(actions).toEqual([]);
  });

  it("ready reviews do not count toward the limit", () => {
    const { actions } = tick({
      inboxes: [inbox([group("Awaiting your review", [item(1), item(2)])])],
      state: { repos: { [REPO]: { firstSeen: {}, lastDialog: { "Awaiting your review": { 1: ago(5), 2: ago(5) } }, autoReviewBaseline: {} } } },
      records: [record(1, { status: "ready", startedAt: ago(20), readyAt: ago(10) }), record(2)],
      sessions: [session(1)],
    });

    expect(ofKind(actions, "startReview").map((action) => action.record.number)).toEqual([2]);
  });

  it("starts the oldest queued reviews while fewer than maxConcurrentReviews are running", () => {
    const open = new Set([1, 2, 3, 4].map((number) => urlOf(number)));
    const records = [
      record(1, { status: "started", startedAt: ago(5) }),
      record(2, { queuedAt: ago(10) }),
      record(3, { queuedAt: ago(30) }),
      record(4, { queuedAt: ago(20) }),
    ];

    const limited = tick({ ...listed(1, 2, 3, 4), openPrUrls: open, records, config: config({ maxConcurrentReviews: 1 }) });
    expect(limited.actions).toEqual([]);

    const { actions } = tick({ ...listed(1, 2, 3, 4), openPrUrls: open, records, config: config({ maxConcurrentReviews: 2 }) });
    expect(actions).toEqual([{ kind: "startReview", record: { ...records[2]!, status: "started", startedAt: now.toISOString() } }]);
  });

  it("does not start a review while the user has a live session for the pull request", () => {
    const records = [record(1, { queuedAt: ago(30) }), record(2, { queuedAt: ago(10) })];
    const { actions } = tick({ ...listed(1, 2), records, sessions: [own(1)] });

    expect(actions).toEqual([{ kind: "startReview", record: { ...records[1]!, status: "started", startedAt: now.toISOString() } }]);
  });

  it("starts a queued review regardless of the debounce", () => {
    const state: WatchState = {
      repos: { [REPO]: { firstSeen: { 1: { headSha: "head-1", at: now.toISOString() } }, lastDialog: { Hotfix: { 1: ago(1) } }, autoReviewBaseline: {} } },
    };
    const { actions } = tick({ inboxes: [inbox([group("Hotfix", [item(1)])])], state, records: [record(1, { queuedAt: ago(1) })] });

    expect(kinds(actions)).toEqual(["startReview"]);
  });

  it("starts a queued review at the current head", () => {
    const { actions } = tick({
      inboxes: [inbox([group("Hotfix", [item(1)])])],
      state: { repos: { [REPO]: { firstSeen: {}, lastDialog: { Hotfix: { 1: ago(1) } }, autoReviewBaseline: {} } } },
      records: [record(1, { headSha: "old" })],
    });

    expect(ofKind(actions, "startReview")[0]!.record.headSha).toBe("head-1");
  });

  it("drops a queued review of an open pull request that left the inbox, as when the viewer is done with it", () => {
    const { actions } = tick({ openPrUrls: new Set([urlOf(7)]), records: [record(7)] });

    expect(actions).toEqual([{ kind: "finish", record: { ...record(7), status: "finished" } }]);
  });

  it("starts a queued review of a pull request in any group of its repository, the resurface group too", () => {
    const resurfaced = { ...group("Worth another look", [item(7)], { notify: "none" }), resurface: true };
    const { actions } = tick({ inboxes: [inbox([resurfaced])], records: [record(7)] });

    expect(actions).toEqual([{ kind: "startReview", record: { ...record(7), status: "started", startedAt: now.toISOString() } }]);
  });

  it("drops a queued review of a closed pull request", () => {
    const { actions } = tick({ records: [record(5)] });

    expect(actions).toEqual([{ kind: "finish", record: { ...record(5), status: "finished" } }]);
  });
});

describe("running reviews", () => {
  const open = new Set([urlOf(1), urlOf(2)]);

  it("marks a started review ready when its session has finished reviewing", () => {
    const { actions } = tick({
      openPrUrls: open,
      records: [record(1, { status: "started", startedAt: ago(20) }), record(2, { status: "started", startedAt: ago(20), mode: "early" })],
      sessions: [session(1), session(2, { reviewing: true })],
      config: config({ maxConcurrentReviews: 2 }),
    });

    expect(actions).toEqual([
      { kind: "markReady", record: { ...record(1), status: "ready", startedAt: ago(20), readyAt: now.toISOString() } },
    ]);
  });

  it("waits for an agent that has not started Reviewonator yet", () => {
    const { actions } = tick({
      openPrUrls: open,
      records: [record(1, { status: "started", startedAt: ago(59) }), record(2, { status: "started", startedAt: ago(30) })],
      sessions: [session(2, { reachable: false, open: false })],
      config: config({ maxConcurrentReviews: 2 }),
    });

    expect(actions).toEqual([]);
  });

  it("gives the agent of an early review an hour and the agent of a full review three hours to start Reviewonator", () => {
    expect([agentStartMinutes("early"), agentStartMinutes("full")]).toEqual([60, 180]);
    const records = [
      record(1, { status: "started", startedAt: ago(59), mode: "early" }),
      record(2, { status: "started", startedAt: ago(179) }),
    ];
    const input = { ...listed(1, 2), records, config: config({ maxConcurrentReviews: 2 }) };

    expect(tick(input).actions).toEqual([]);
    expect(tick({ ...input, now: later(1) }).actions.map((action) => [action.kind, (action as { record: ReviewRecord }).record.number])).toEqual([
      ["markFailed", 1],
    ]);
    expect(tick({ ...input, records: [records[1]!], now: later(1) }).actions.map((action) => action.kind)).toEqual(["markFailed"]);
  });

  it("fails a started review whose agent did not start Reviewonator in time", () => {
    const records = [record(1, { status: "started", startedAt: ago(60), mode: "early" }), record(2, { status: "started", startedAt: ago(90), mode: "early" })];
    const input = { openPrUrls: open, sessions: [session(2, { reachable: false, open: false })], config: config({ maxConcurrentReviews: 2 }) };
    const failed = (each: ReviewRecord) => ({
      kind: "markFailed",
      reason: AGENT_DID_NOT_START,
      record: { ...each, status: "failed", failure: AGENT_DID_NOT_START, failureShown: true },
    });

    const first = tick({ ...input, records });
    expect(AGENT_DID_NOT_START).toBe("The review agent did not start Reviewonator.");
    // One failure dialog per check; the other review keeps its slot until the next check shows it.
    expect(first.actions).toEqual([failed(records[0]!)]);

    const second = tick({ ...input, now: later(5), state: first.state, records: apply(records, first.actions) });
    expect(second.actions).toEqual([failed(records[1]!)]);
  });

  it("a long sleep does not fail a review its agent is still writing", () => {
    let state: WatchState = { lastCheckAt: ago(180), repos: {} };
    let records = [record(1, { status: "started", startedAt: ago(190), mode: "early" }), record(2, { queuedAt: ago(185) })];

    const checks: string[][] = [];
    for (let step = 0; step <= 12; step += 1) {
      const result = tick({ ...listed(1, 2), now: later(step * 5), state, records });
      checks.push(kinds(result.actions));
      if (step === 0) expect(result.state).toMatchObject({ lastCheckAt: now.toISOString(), awakeSince: now.toISOString() });
      if (step === 1) expect(result.state).toMatchObject({ lastCheckAt: later(5).toISOString(), awakeSince: now.toISOString() });
      state = result.state;
      records = apply(records, result.actions);
    }

    // The agent slept with the laptop, so its hour starts at the wake-up, and the queued review waits for the slot.
    expect(checks.slice(0, 12)).toEqual(Array.from({ length: 12 }, () => []));
    expect(checks[12]).toEqual(["markFailed", "startReview"]);
  });

  it("adopts a late session after the start timeout", () => {
    const late = record(1, { status: "failed", startedAt: ago(90), failure: AGENT_DID_NOT_START, failureShown: true });
    const denied = record(3, { status: "failed", startedAt: ago(90), failure: "The review agent was denied a tool.", failureShown: true });
    const waiting = record(2, { queuedAt: ago(10) });
    const openPrUrls = new Set([1, 2, 3].map((number) => urlOf(number)));

    // While the late agent still writes its review it holds the slot again.
    const writing = tick({ ...listed(1, 2, 3), openPrUrls, records: [late, denied, waiting], sessions: [session(1, { reviewing: true }), session(3)] });
    expect(writing.actions).toEqual([]);

    const done = tick({ ...listed(1, 2, 3), now: later(5), openPrUrls, records: [late, denied, waiting], sessions: [session(1), session(3)] });
    const { failure: _failure, failureShown: _shown, ...started } = late;
    expect(done.actions).toEqual([
      { kind: "markReady", record: { ...started, status: "ready", readyAt: later(5).toISOString() } },
      { kind: "startReview", record: { ...waiting, status: "started", startedAt: later(5).toISOString() } },
    ]);
  });

  it("holds the slot of a review whose dialog waits for the next check", () => {
    const records = [
      record(1, { status: "started", startedAt: ago(20) }),
      record(3, { status: "started", startedAt: ago(60), mode: "early" }),
      record(2, { queuedAt: ago(10) }),
    ];
    const input = { ...listed(1, 2, 3), records, sessions: [session(1)], config: config({ maxConcurrentReviews: 2 }) };

    expect(tick({ ...input, dialogOpen: true }).actions).toEqual([]);
    expect(kinds(tick(input).actions)).toEqual(["markReady", "startReview"]);
  });

  it("marks a review ready while a dialog is open when it opens the browser itself", () => {
    const started = record(1, { status: "started", startedAt: ago(20), openBrowser: true });

    const { actions } = tick({ openPrUrls: open, records: [started], sessions: [session(1)], dialogOpen: true });

    expect(actions).toEqual([{ kind: "markReady", record: { ...started, status: "ready", readyAt: now.toISOString() } }]);
  });

  it("finishes a started review whose session ended", () => {
    const { actions } = tick({
      openPrUrls: open,
      records: [record(1, { status: "started", startedAt: ago(20) })],
      sessions: [session(1, { open: false })],
    });

    expect(actions).toEqual([{ kind: "finish", record: { ...record(1), status: "finished", startedAt: ago(20) } }]);
  });

  it("frees the slot of a review that became ready for the next queued review", () => {
    const { actions } = tick({
      ...listed(1, 2),
      records: [record(1, { status: "started", startedAt: ago(20) }), record(2)],
      sessions: [session(1)],
    });

    expect(kinds(actions)).toEqual(["markReady", "startReview"]);
  });
});

describe("sessions the user started", () => {
  it("never marks ready or cancels a session the user started for a running review", () => {
    // Pull request 2 has a newer head and pull request 4 is closed; their review agents have not started Reviewonator yet.
    const records = [
      record(1, { status: "started", startedAt: ago(20) }),
      record(2, { status: "started", headSha: "old", startedAt: ago(20) }),
      record(4, { status: "started", startedAt: ago(20) }),
    ];
    const input = { ...listed(1, 2), records, config: config({ maxConcurrentReviews: 3 }) };

    expect(tick({ ...input, sessions: [own(1), own(2), own(4)] }).actions).toEqual([]);
    expect(tick({ ...input, sessions: [session(1), session(2), session(4)] }).actions.map((action) => action.kind)).toEqual([
      "markReady", "cancelSession", "cancelSession",
    ]);
  });

  it("fails a running review whose agent did not start Reviewonator, although the user started a session", () => {
    const started = record(1, { status: "started", startedAt: ago(180) });

    expect(tick({ ...listed(1), records: [started], sessions: [own(1, { reviewing: true })] }).actions).toEqual([
      { kind: "markFailed", reason: AGENT_DID_NOT_START, record: { ...started, status: "failed", failure: AGENT_DID_NOT_START, failureShown: true } },
    ]);
  });

  it("does not adopt a session the user started after the review agent did not start Reviewonator", () => {
    const late = record(1, { status: "failed", startedAt: ago(200), failure: AGENT_DID_NOT_START, failureShown: true });
    const waiting = record(2, { queuedAt: ago(10) });

    // The failed review holds no slot, so the queued one starts.
    const { actions } = tick({ ...listed(1, 2), records: [late, waiting], sessions: [own(1, { reviewing: true })] });
    expect(actions).toEqual([{ kind: "startReview", record: { ...waiting, status: "started", startedAt: now.toISOString() } }]);
  });

  it("never tells a session the user started about new commits, or expires it", () => {
    const ready = record(1, { status: "ready", headSha: "old", startedAt: ago(26 * 60), readyAt: ago(25 * 60) });
    const finished = { kind: "finish", record: { ...ready, status: "finished" } };

    // The ready review's own session is gone, so the review is over.
    expect(tick({ ...listed(1), records: [ready], sessions: [own(1, { touchedAt: ago(5) })] }).actions).toEqual([finished]);
    expect(tick({ ...listed(1), records: [{ ...ready, headSha: "head-1" }], sessions: [own(1)] }).actions).toEqual([
      { ...finished, record: { ...finished.record, headSha: "head-1" } },
    ]);
  });
});

describe("new commits", () => {
  const lastDialog = { Hotfix: { 1: ago(5), 2: ago(5) } };
  const state: WatchState = { repos: { [REPO]: { firstSeen: {}, lastDialog, autoReviewBaseline: {} } } };
  const inboxes = [inbox([group("Hotfix", [item(1), item(2)])])];

  it("cancels an untouched review when new commits arrive", () => {
    const { actions } = tick({
      inboxes,
      state,
      records: [
        record(1, { status: "ready", headSha: "old", startedAt: ago(30), readyAt: ago(20) }),
        record(2, { status: "started", headSha: "old", startedAt: ago(30), mode: "early" }),
      ],
      sessions: [session(1), session(2, { reviewing: true })],
    });

    expect(actions).toEqual([
      { kind: "cancelSession", why: "head-moved", record: { ...record(1), status: "cancelled", headSha: "old", startedAt: ago(30), readyAt: ago(20) } },
      { kind: "cancelSession", why: "head-moved", record: { ...record(2), status: "cancelled", headSha: "old", startedAt: ago(30), mode: "early" } },
    ]);
  });

  it("keeps a touched review and tells it about new commits", () => {
    const records = [
      record(1, { status: "ready", headSha: "old", startedAt: ago(30), readyAt: ago(20) }),
      record(2, { status: "started", headSha: "old", startedAt: ago(30), mode: "early" }),
    ];
    const sessions = [session(1, { touchedAt: ago(10) }), session(2, { reviewing: true, touchedAt: ago(10) })];

    const first = tick({ inboxes, state, records, sessions });
    expect(first.actions).toEqual([
      { kind: "notifyNewerHead", headSha: "head-1", record: { ...records[0]!, newerHeadNotified: "head-1" } },
      { kind: "notifyNewerHead", headSha: "head-2", record: { ...records[1]!, newerHeadNotified: "head-2" } },
    ]);

    const again = tick({ now: later(5), inboxes, state, records: ofKind(first.actions, "notifyNewerHead").map((action) => action.record), sessions });
    expect(again.actions).toEqual([]);
  });

  it("marks a touched review ready first and tells it about new commits on the next check", () => {
    const records = [record(1, { status: "started", headSha: "old", startedAt: ago(30), mode: "early" })];
    const sessions = [session(1, { touchedAt: ago(10) })];

    const first = tick({ inboxes, state, records, sessions });
    expect(kinds(first.actions)).toEqual(["markReady"]);

    const next = tick({ now: later(5), inboxes, state, records: ofKind(first.actions, "markReady").map((action) => action.record), sessions });
    expect(next.actions).toEqual([
      { kind: "notifyNewerHead", headSha: "head-1", record: { ...records[0]!, status: "ready", readyAt: now.toISOString(), newerHeadNotified: "head-1" } },
    ]);
  });
});

describe("expiry", () => {
  const open = new Set([urlOf(1)]);

  it("cancels an untouched ready review after readyExpiresHours", () => {
    const fresh = record(1, { status: "ready", startedAt: ago(30 * 60), readyAt: ago(24 * 60 - 1) });
    const stale = { ...fresh, readyAt: ago(24 * 60) };

    expect(tick({ openPrUrls: open, records: [fresh], sessions: [session(1)] }).actions).toEqual([]);
    expect(tick({ openPrUrls: open, records: [stale], sessions: [session(1)] }).actions).toEqual([
      { kind: "cancelSession", why: "expired", record: { ...stale, status: "cancelled" } },
    ]);
  });

  it("keeps a touched ready review past readyExpiresHours", () => {
    const { actions } = tick({
      openPrUrls: open,
      records: [record(1, { status: "ready", startedAt: ago(50 * 60), readyAt: ago(48 * 60) })],
      sessions: [session(1, { touchedAt: ago(47 * 60) })],
    });

    expect(actions).toEqual([]);
  });
});

describe("closed pull requests", () => {
  it("cancels an untouched review of a closed pull request", () => {
    const records = [
      record(4, { status: "ready", startedAt: ago(30), readyAt: ago(20) }),
      record(5, { status: "started", startedAt: ago(30), mode: "early" }),
    ];
    const { actions } = tick({ records, sessions: [session(4), session(5, { reviewing: true })] });

    expect(actions).toEqual(records.map((each) => ({ kind: "cancelSession", why: "closed", record: { ...each, status: "cancelled" } })));
  });

  it("keeps a touched review of a closed pull request", () => {
    const { actions } = tick({
      records: [record(4, { status: "ready", startedAt: ago(30), readyAt: ago(20) })],
      sessions: [session(4, { touchedAt: ago(10) })],
    });

    expect(actions).toEqual([]);
  });

  it("waits for the session of a running review of a closed pull request", () => {
    const { actions } = tick({ records: [record(4, { status: "started", startedAt: ago(30) })] });

    expect(actions).toEqual([]);
  });
});

describe("endings", () => {
  it("shows a failure once", () => {
    const failed = record(1, { status: "failed", startedAt: ago(30), failure: "The review agent was denied a tool." });

    const first = tick({ openPrUrls: new Set([urlOf(1)]), records: [failed] });
    expect(first.actions).toEqual([
      { kind: "markFailed", reason: "The review agent was denied a tool.", record: { ...failed, failureShown: true } },
    ]);

    const second = tick({ openPrUrls: new Set([urlOf(1)]), records: [ofKind(first.actions, "markFailed")[0]!.record] });
    expect(second.actions).toEqual([]);
  });

  it("explains a failure that has no reason", () => {
    const failed = record(1, { status: "failed", startedAt: ago(30) });

    expect(tick({ openPrUrls: new Set([urlOf(1)]), records: [failed] }).actions).toEqual([{
      kind: "markFailed",
      reason: "The automatic review failed.",
      record: { ...failed, failure: "The automatic review failed.", failureShown: true },
    }]);
  });

  it("finishes a ready review whose session is gone or closed", () => {
    const ready = (number: number) => record(number, { status: "ready", startedAt: ago(30), readyAt: ago(20) });
    const { actions } = tick({
      openPrUrls: new Set([1, 2, 3].map((number) => urlOf(number))),
      records: [ready(1), ready(2), ready(3)],
      sessions: [session(2, { reachable: false, open: false }), session(3, { open: false })],
    });

    expect(actions).toEqual([1, 2, 3].map((number) => ({ kind: "finish", record: { ...ready(number), status: "finished" } })));
  });

  it("leaves finished and cancelled reviews alone", () => {
    const { actions } = tick({
      records: [record(1, { status: "finished" }), record(2, { status: "cancelled" })],
      sessions: [session(1), session(2)],
    });

    expect(actions).toEqual([]);
  });
});

describe("state", () => {
  it("keeps state only for pull requests and groups in the inbox and leaves other repositories alone", () => {
    const other = { firstSeen: { 3: { headSha: "x", at: ago(5) } }, lastDialog: { Old: { 3: ago(5) } }, autoReviewBaseline: { Old: { 3: "x" } } };
    const state: WatchState = {
      repos: {
        [REPO]: {
          firstSeen: { 1: { headSha: "head-1", at: ago(30) }, 9: { headSha: "gone", at: ago(30) } },
          lastDialog: { Hotfix: { 1: ago(30), 9: ago(30) }, Removed: { 4: ago(30) } },
          autoReviewBaseline: { [AUTO]: { 9: "gone" }, Removed: { 4: "x" } },
        },
        "acme/other": other,
      },
    };

    const { state: next } = tick({ inboxes: [inbox([group("Hotfix", [item(1)]), auto([])])], state });

    expect(next).toEqual({
      lastCheckAt: now.toISOString(),
      repos: {
        [REPO]: {
          firstSeen: { 1: { headSha: "head-1", at: ago(30) } },
          lastDialog: { Hotfix: { 1: ago(30) } },
          autoReviewBaseline: { [AUTO]: { 9: "gone" } },
        },
        "acme/other": other,
      },
    });
  });

  it("does not change its input", () => {
    const pulls = [item(1), item(2)];
    const input = {
      inboxes: [inbox([group("Hotfix", [item(3)]), auto(pulls)])],
      state: settled(pulls, { 2: "old" }),
      records: [record(2, { status: "ready", headSha: "old", startedAt: ago(30), readyAt: ago(20) }), record(4)],
      sessions: [session(2, { touchedAt: ago(1) })],
    };
    const before = structuredClone(input);

    const { actions } = tick(input);

    expect(actions.length).toBeGreaterThan(0);
    expect(input).toEqual(before);
  });
});
