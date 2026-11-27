import { describe, expect, it } from "vitest";
import { watchConfigSchema, type Filter, type RepositoryWatch } from "../../src/watch/config";
import type { OwnReview, Viewer, WatchedPullRequest } from "../../src/watch/pull-request";
import { groupByRules, isDone, matchesFilter } from "../../src/watch/rules";

const viewer: Viewer = { login: "me", teams: ["acme/reviewers"] };

function pr(overrides: Partial<WatchedPullRequest> = {}): WatchedPullRequest {
  return {
    repo: "acme/app",
    number: 1,
    title: "Add a thing",
    url: "https://github.com/acme/app/pull/1",
    body: "",
    author: "alice",
    authorIsBot: false,
    authorAssociation: "MEMBER",
    isDraft: false,
    baseRef: "develop",
    headRef: "feature/thing",
    headSha: "head1",
    labels: [],
    requestedUsers: [],
    requestedTeams: [],
    reviewCount: 0,
    ownReviews: [],
    ...overrides,
  };
}

const matches = (overrides: Partial<WatchedPullRequest>, filter: Filter) => matchesFilter(pr(overrides), filter, viewer);
const review = (state: OwnReview["state"], commitSha: string, submittedAt: string): OwnReview => ({ state, commitSha, submittedAt });

describe("matchesFilter", () => {
  it('matches requested "me" only when the viewer is requested', () => {
    expect(matches({ requestedUsers: ["me"] }, { requested: "me" })).toBe(true);
    expect(matches({ requestedTeams: ["acme/reviewers"] }, { requested: "me" })).toBe(false);
  });

  it('matches requested "me-or-team" through the viewer teams', () => {
    expect(matches({ requestedTeams: ["acme/reviewers"] }, { requested: "me-or-team" })).toBe(true);
    expect(matches({ requestedTeams: ["acme/other"] }, { requested: "me-or-team" })).toBe(false);
    expect(matches({ requestedUsers: ["me"] }, { requested: "me-or-team" })).toBe(true);
  });

  it('matches requested "nobody" only without requests or reviews by anyone', () => {
    expect(matches({}, { requested: "nobody" })).toBe(true);
    expect(matches({ reviewCount: 1 }, { requested: "nobody" })).toBe(false);
    expect(matches({ requestedUsers: ["bob"] }, { requested: "nobody" })).toBe(false);
    expect(matches({ requestedTeams: ["acme/other"] }, { requested: "nobody" })).toBe(false);
  });

  it("matches base, head, and title regular expressions", () => {
    expect(matches({ baseRef: "master" }, { base: "^master$" })).toBe(true);
    expect(matches({ baseRef: "master2" }, { base: "^master$" })).toBe(false);
    expect(matches({ headRef: "hotfix/x" }, { head: "^hotfix/" })).toBe(true);
    expect(matches({ headRef: "feature/x" }, { head: "^hotfix/" })).toBe(false);
    expect(matches({ title: "[HOTFIX] boom" }, { title: "HOTFIX" })).toBe(true);
    expect(matches({ title: "boom" }, { title: "HOTFIX" })).toBe(false);
  });

  it("matches labels when any of them is present", () => {
    expect(matches({ labels: ["bug", "urgent"] }, { labels: ["urgent", "hotfix"] })).toBe(true);
    expect(matches({ labels: ["bug"] }, { labels: ["urgent", "hotfix"] })).toBe(false);
  });

  it("matches authors", () => {
    expect(matches({ author: "alice" }, { authors: ["alice", "bob"] })).toBe(true);
    expect(matches({ author: "carol" }, { authors: ["alice", "bob"] })).toBe(false);
  });

  it("matches author association", () => {
    expect(matches({ authorAssociation: "COLLABORATOR" }, { authorAssociation: ["MEMBER", "COLLABORATOR"] })).toBe(true);
    expect(matches({ authorAssociation: "NONE" }, { authorAssociation: ["MEMBER", "COLLABORATOR"] })).toBe(false);
  });

  it("excludes bots and drafts by default and includes them with true", () => {
    expect(matches({ authorIsBot: true }, {})).toBe(false);
    expect(matches({ authorIsBot: true }, { bots: true })).toBe(true);
    expect(matches({ isDraft: true }, {})).toBe(false);
    expect(matches({ isDraft: true }, { draft: true })).toBe(true);
  });
});

describe("isDone", () => {
  const head = "head1";
  it("is done for reviewed when the latest review covers the head", () => {
    expect(isDone(pr({ ownReviews: [review("COMMENTED", head, "2026-01-01T00:00:00Z")] }), "reviewed")).toBe(true);
    expect(isDone(pr({ ownReviews: [review("COMMENTED", "old", "2026-01-01T00:00:00Z")] }), "reviewed")).toBe(false);
    expect(isDone(pr(), "reviewed")).toBe(false);
  });

  it("needs an approval of the head for approved", () => {
    expect(isDone(pr({ ownReviews: [review("COMMENTED", head, "2026-01-01T00:00:00Z")] }), "approved")).toBe(false);
    expect(isDone(pr({ ownReviews: [review("APPROVED", head, "2026-01-01T00:00:00Z")] }), "approved")).toBe(true);
  });

  it("falls back to an earlier review when the latest one is dismissed or pending", () => {
    const reviews = [
      review("APPROVED", head, "2026-01-01T00:00:00Z"),
      review("DISMISSED", head, "2026-01-02T00:00:00Z"),
      review("PENDING", head, "2026-01-03T00:00:00Z"),
    ];
    expect(isDone(pr({ ownReviews: reviews }), "approved")).toBe(true);
    expect(isDone(pr({ ownReviews: [review("APPROVED", "old", "2026-01-01T00:00:00Z"), review("DISMISSED", head, "2026-01-02T00:00:00Z")] }), "approved")).toBe(false);
  });

  it("counts any finished review of the current head for reviewed, even when a later one covers another commit", () => {
    // The head went back to a commit the viewer had already reviewed.
    const reviews = [review("APPROVED", head, "2026-01-01T00:00:00Z"), review("CHANGES_REQUESTED", "old", "2026-01-02T00:00:00Z")];
    expect(isDone(pr({ ownReviews: reviews }), "reviewed")).toBe(true);
  });

  it("stays done for approved when a comment follows the approval of the same head", () => {
    // A reply to a review comment is a COMMENTED review, which neither approves nor withdraws an approval.
    const reviews = [review("APPROVED", head, "2026-01-01T00:00:00Z"), review("COMMENTED", head, "2026-01-02T00:00:00Z")];
    expect(isDone(pr({ ownReviews: reviews }), "approved")).toBe(true);
  });

  it("lets the latest approval or change request of the head decide for approved", () => {
    const approved = review("APPROVED", head, "2026-01-01T00:00:00Z");
    const changes = review("CHANGES_REQUESTED", head, "2026-01-02T00:00:00Z");
    expect(isDone(pr({ ownReviews: [approved, changes] }), "approved")).toBe(false);
    expect(isDone(pr({ ownReviews: [{ ...changes, submittedAt: "2025-12-31T00:00:00Z" }, approved] }), "approved")).toBe(true);
    // An approval of an earlier head does not cover new commits.
    expect(isDone(pr({ ownReviews: [review("APPROVED", "old", "2026-01-03T00:00:00Z"), review("COMMENTED", head, "2026-01-04T00:00:00Z")] }), "approved")).toBe(false);
  });

  it("lets the later entry win between reviews submitted at the same time", () => {
    const at = "2026-01-01T00:00:00Z";
    expect(isDone(pr({ ownReviews: [review("CHANGES_REQUESTED", head, at), review("APPROVED", head, at)] }), "approved")).toBe(true);
    expect(isDone(pr({ ownReviews: [review("APPROVED", head, at), review("CHANGES_REQUESTED", head, at)] }), "approved")).toBe(false);
  });

  it("treats a review without a submission time as the oldest", () => {
    const reviews = [review("CHANGES_REQUESTED", head, ""), review("APPROVED", head, "2026-01-01T00:00:00Z")];
    expect(isDone(pr({ ownReviews: reviews }), "approved")).toBe(true);
  });
});

function watch(input: unknown): RepositoryWatch {
  return watchConfigSchema.parse({ repositories: { "acme/app": input } }).repositories["acme/app"]!;
}

describe("groupByRules", () => {
  const rule = (name: string, match: Filter, extra: object = {}) => ({ name, match, ...extra });

  it("drops the viewer's own pull requests", () => {
    const repo = watch({ rules: [rule("All", {})] });
    const result = groupByRules([pr({ author: "me" })], repo, viewer);
    expect(result.groups[0]!.items).toEqual([]);
    expect(result.ungrouped).toEqual([]);
  });

  it("lets ignore win over every rule", () => {
    const repo = watch({ ignore: [{ head: "^release" }], rules: [rule("All", {})] });
    const result = groupByRules([pr({ headRef: "release/1" })], repo, viewer);
    expect(result.groups[0]!.items).toEqual([]);
    expect(result.ungrouped).toEqual([]);
  });

  it("ignores draft and bot pull requests with an ignore that does not mention them", () => {
    const repo = watch({ ignore: [{ base: "^staging$", head: "^develop$" }], rules: [rule("All", { bots: true, draft: true })] });
    const result = groupByRules([pr({ baseRef: "staging", headRef: "develop", isDraft: true }), pr({ number: 2, baseRef: "staging", headRef: "develop", authorIsBot: true })], repo, viewer);
    expect(result.groups[0]!.items).toEqual([]);
    expect(result.ungrouped).toEqual([]);
  });

  it("still applies an explicit bots or draft value in ignore", () => {
    const repo = watch({ ignore: [{ head: "^develop$", bots: false }], rules: [] });
    const bot = pr({ headRef: "develop", authorIsBot: true });
    expect(groupByRules([bot], repo, viewer).ungrouped).toEqual([bot]);
  });

  it("lets except exclude a bot pull request when the rule match includes bots", () => {
    const repo = watch({ rules: [rule("Bots", { bots: true }, { except: { head: "^(develop|staging)" } })] });
    const result = groupByRules([pr({ headRef: "develop", authorIsBot: true })], repo, viewer);
    expect(result.groups[0]!.items).toEqual([]);
  });

  it("keeps draft pull requests out of ungrouped but bot ones in", () => {
    const repo = watch({ rules: [] });
    const bot = pr({ number: 2, authorIsBot: true });
    const result = groupByRules([pr({ isDraft: true }), bot], repo, viewer);
    expect(result.ungrouped).toEqual([bot]);
  });

  it("removes a match with except", () => {
    const repo = watch({ rules: [rule("Base", { base: "^develop$" }, { except: { labels: ["wip"] } })] });
    const result = groupByRules([pr({ number: 1 }), pr({ number: 2, labels: ["wip"] })], repo, viewer);
    expect(result.groups[0]!.items.map((item) => item.number)).toEqual([1]);
    expect(result.ungrouped.map((item) => item.number)).toEqual([2]);
  });

  it("puts a pull request in the first matching rule", () => {
    const repo = watch({ rules: [rule("First", { base: "develop" }), rule("Second", {})] });
    const result = groupByRules([pr()], repo, viewer);
    expect(result.groups.map((group) => group.items.length)).toEqual([1, 0]);
  });

  it("leaves a done pull request out of a rule and lists it as ungrouped", () => {
    const repo = watch({ rules: [rule("All", {})] });
    const done = pr({ ownReviews: [review("COMMENTED", "head1", "2026-01-01T00:00:00Z")] });
    const result = groupByRules([done], repo, viewer);
    expect(result.groups[0]!.items).toEqual([]);
    expect(result.ungrouped).toEqual([done]);
  });

  it("applies the done rule of each rule on its own", () => {
    const repo = watch({ rules: [rule("Hotfix", { base: "^master$" }, { doneWhen: "approved" }), rule("All", {})] });
    const commented = pr({ baseRef: "master", ownReviews: [review("COMMENTED", "head1", "2026-01-01T00:00:00Z")] });
    const result = groupByRules([commented], repo, viewer);
    expect(result.groups[0]!.items).toEqual([commented]);
  });

  describe("hope configuration", () => {
    const hope = watch({
      ignore: [{ base: "^(develop|staging|master)$", head: "^(develop|staging|master)([-_/].*)?$" }],
      rules: [
        { name: "Hotfix on master", match: { base: "^master$" }, notify: "dialog", remindEveryMinutes: 5, doneWhen: "approved", autoReview: false },
        { name: "Awaiting your review", match: { requested: "me-or-team" }, notify: "dialog", remindEveryMinutes: 60, autoReview: false },
        { name: "No reviewer requested", match: { requested: "nobody" }, notify: "dialog", remindEveryMinutes: 60, autoReview: false },
      ],
      resurface: { notify: "dialog", remindEveryMinutes: 60, autoReview: false },
    });

    it("ignores develop to staging, groups a feature into master as a hotfix, and ignores staging to master", () => {
      const release = pr({ number: 1, baseRef: "staging", headRef: "develop" });
      const hotfix = pr({ number: 2, baseRef: "master", headRef: "feature/fix" });
      const promotion = pr({ number: 3, baseRef: "master", headRef: "staging" });
      const draftRelease = pr({ number: 4, baseRef: "staging", headRef: "develop", isDraft: true });
      const botRelease = pr({ number: 5, baseRef: "staging", headRef: "develop", authorIsBot: true });
      const result = groupByRules([release, hotfix, promotion, draftRelease, botRelease], hope, viewer);
      expect(result.groups.map((group) => [group.rule.name, group.items.map((item) => item.number)])).toEqual([
        ["Hotfix on master", [2]],
        ["Awaiting your review", []],
        ["No reviewer requested", []],
      ]);
      expect(result.ungrouped).toEqual([]);
    });
  });
});
