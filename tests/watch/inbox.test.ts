// @vitest-environment node

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandRunner } from "../../src/platform/command";
import { liveStateKey, writeLiveState } from "../../src/server/live-state";
import { defaultRepositoryWatch, parseWatchConfig } from "../../src/watch/config";
import { WatchGitHub } from "../../src/watch/github";
import type { InlineComment } from "../../src/watch/resurface";
import { buildInbox, renderInbox, type Inbox } from "../../src/watch/inbox";
import type { WatchedPullRequest } from "../../src/watch/pull-request";
import { writeReviewRecord, type ReviewRecord } from "../../src/watch/records";

const fixtureDir = resolve("tests/e2e/fixtures");
const originalPath = process.env.PATH;
let stateDir: string;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
  process.env.PATH = `${fixtureDir}${delimiter}${originalPath}`;
  stateDir = await mkdtemp(join(tmpdir(), "reviewonator-inbox-"));
  env = { ...process.env, REVIEWONATOR_STATE_DIR: stateDir };
});

afterEach(async () => {
  process.env.PATH = originalPath;
  await rm(stateDir, { recursive: true, force: true });
});

const runner: CommandRunner = {
  run: (command, args) =>
    new Promise((resolve) => {
      execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        resolve({ stdout, stderr, exitCode: error && typeof error.code === "number" ? error.code : error ? 1 : 0 });
      });
    }),
};

const github = () => new WatchGitHub(runner);
const record = (overrides: Partial<ReviewRecord>): ReviewRecord => ({
  prUrl: "https://github.com/acme/widgets/pull/1",
  repo: "acme/widgets",
  number: 1,
  headSha: "head1",
  status: "queued",
  openBrowser: false,
  mode: "full",
  queuedAt: "2026-11-27T10:00:00Z",
  ...overrides,
});

/** Pull request 3 is unrequested, pull request 1 (already reviewed by the viewer) matches no rule. */
const config = parseWatchConfig({
  repositories: { "acme/widgets": { rules: [{ name: "Unclaimed", match: { requested: "nobody" } }] } },
});

/** A real WatchGitHub whose reads are replaced by canned answers, for cases the fixture cannot express. */
class StubGitHub extends WatchGitHub {
  changedFilesCalls = 0;
  constructor(private readonly pulls: WatchedPullRequest[], private readonly comments: InlineComment[], private readonly files: string[] = []) {
    super(runner);
  }
  override async viewer() {
    return { login: "me", teams: [] };
  }
  override async openPullRequests() {
    return this.pulls;
  }
  override async ownInlineComments() {
    return this.comments;
  }
  override async changedFiles() {
    this.changedFilesCalls += 1;
    return this.files;
  }
}

/** A pull request nobody requested the viewer on, reviewed at "old" and now at "head". */
function pull(overrides: Partial<WatchedPullRequest>): WatchedPullRequest {
  return {
    repo: "acme/widgets", number: 9, title: "Reviewed", url: "https://github.com/acme/widgets/pull/9", body: "",
    author: "alice", authorIsBot: false, authorAssociation: "MEMBER", isDraft: false, baseRef: "main",
    headRef: "x", headSha: "head", labels: [], requestedUsers: [], requestedTeams: [], reviewCount: 1,
    ownReviews: [{ state: "COMMENTED", commitSha: "old", submittedAt: "2026-11-01T10:00:00Z" }],
    ...overrides,
  };
}

describe("buildInbox", () => {
  it("lists rule groups in order and puts worth another look last", async () => {
    const inbox = await buildInbox("acme/widgets", { github: github(), config, env });
    expect(inbox.configured).toBe(true);
    expect(inbox.groups.map((group) => group.name)).toEqual(["Unclaimed", "Worth another look"]);
    expect(inbox.groups[0]).toMatchObject({ resurface: false });
    expect(inbox.groups[0].items.map((item) => item.number)).toEqual([3]);
    expect(inbox.groups[0].items[0]).toMatchObject({
      title: "Docs", url: "https://github.com/acme/widgets/pull/3", author: "ghost",
      authorAssociation: "CONTRIBUTOR", body: "Docs", headSha: "head3",
    });
  });

  it("explains why a reviewed pull request is worth another look", async () => {
    const inbox = await buildInbox("acme/widgets", { github: github(), config, env });
    const resurface = inbox.groups[1];
    expect(resurface.resurface).toBe(true);
    expect(resurface.items).toMatchObject([{ number: 1, reason: "a comment of yours is outdated" }]);
  });

  it("uses the default groups when the repository is not configured", async () => {
    const inbox = await buildInbox("acme/widgets", { github: github(), env });
    expect(inbox.configured).toBe(false);
    expect(inbox.groups.map((group) => group.name)).toEqual(["Awaiting your review", "Worth another look"]);
    expect(inbox.groups[0].items.map((item) => item.number)).toEqual([1]);
    expect(inbox.groups[0].settings.remindEveryMinutes).toBe(60);
  });

  it("hides a resurfaced pull request the viewer is done with", async () => {
    // The head went back to a commit the viewer reviewed before, so the latest review, of another commit, is the baseline.
    const reviewed = pull({
      headSha: "head",
      ownReviews: [
        { state: "APPROVED", commitSha: "head", submittedAt: "2026-11-01T10:00:00Z" },
        { state: "COMMENTED", commitSha: "old", submittedAt: "2026-11-02T10:00:00Z" },
      ],
    });
    const visible = pull({ number: 10, url: "https://github.com/acme/widgets/pull/10", headSha: "head" });
    visible.ownReviews = [{ state: "COMMENTED", commitSha: "old", submittedAt: "2026-11-01T10:00:00Z" }];
    const inbox = await buildInbox("acme/widgets", { github: new StubGitHub([reviewed, visible], [{ path: "a.ts", outdated: true }]), config, env });
    expect(inbox.groups.at(-1)?.items.map((item) => item.number)).toEqual([10]);
  });

  it("resurfaces a pull request when a file you commented on changed, without outdated comments", async () => {
    const stub = new StubGitHub([pull({})], [{ path: "src/a.ts", outdated: false }], ["src/a.ts"]);
    const inbox = await buildInbox("acme/widgets", { github: stub, config, env });
    expect(inbox.groups.at(-1)?.items).toMatchObject([{ number: 9, reason: "a file you commented on changed" }]);
    expect(stub.changedFilesCalls).toBe(1);
  });

  it("keeps a reviewed pull request hidden when no commented file changed", async () => {
    const stub = new StubGitHub([pull({})], [{ path: "src/a.ts", outdated: false }], ["src/other.ts"]);
    const inbox = await buildInbox("acme/widgets", { github: stub, config, env });
    expect(inbox.groups.at(-1)?.items).toEqual([]);
  });

  it("does not compare commits when a comment is already outdated", async () => {
    const stub = new StubGitHub([pull({})], [{ path: "src/a.ts", outdated: true }], ["src/a.ts"]);
    await buildInbox("acme/widgets", { github: stub, config, env });
    expect(stub.changedFilesCalls).toBe(0);
  });

  it("shows no review status when a record is corrupt", async () => {
    const [directory] = [join(stateDir, "watch", "reviews")];
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${liveStateKey("https://github.com/acme/widgets/pull/1")}.json`), "{ not json");
    const inbox = await buildInbox("acme/widgets", { github: github(), config, env });
    expect(inbox.groups[1].items[0]).toMatchObject({ number: 1 });
    expect(inbox.groups[1].items[0].review).toBeUndefined();
  });

  it("attaches the review status from a record for the same head", async () => {
    await writeReviewRecord(record({ status: "started" }), env);
    await writeReviewRecord(record({ prUrl: "https://github.com/acme/widgets/pull/3", number: 3, headSha: "stale", status: "ready" }), env);
    const inbox = await buildInbox("acme/widgets", { github: github(), config, env });
    expect(inbox.groups[1].items[0].review).toBe("started");
    expect(inbox.groups[0].items[0].review).toBeUndefined();
  });

  it("links the review page of a ready review with a live session", async () => {
    await writeReviewRecord(record({ status: "ready" }), env);
    await writeLiveState({
      prUrl: "https://github.com/acme/widgets/pull/1", baseUrl: "http://127.0.0.1:4000", token: "tok", pid: 1,
      startedAt: "2026-11-27T10:00:00Z",
    }, env);
    const inbox = await buildInbox("acme/widgets", { github: github(), config, env });
    expect(inbox.groups[1].items[0]).toMatchObject({ review: "ready", reviewPage: "http://127.0.0.1:4000/#tok" });
  });
});

describe("renderInbox", () => {
  const empty: Inbox = {
    repo: "acme/widgets",
    configured: true,
    groups: [{ name: "Awaiting your review", resurface: false, settings: defaultRepositoryWatch().resurface, items: [] }],
  };

  it("prints a none row for an empty group", () => {
    const text = renderInbox([empty]);
    expect(text).toContain("acme/widgets");
    expect(text).toContain("Awaiting your review");
    expect(text).toMatch(/none/);
  });

  it("prints number, title, author, reason and review status", async () => {
    const inbox = await buildInbox("acme/widgets", { github: github(), config, env });
    const text = renderInbox([inbox]);
    expect(text).toContain("#3");
    expect(text).toContain("Docs");
    expect(text).toContain("Worth another look");
    expect(text).toContain("#1");
    expect(text).toContain("a comment of yours is outdated");
  });
});
