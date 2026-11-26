# My Reviews Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the `my-reviews` skill and its `my-rr` alias. They are backed by `reviewonator inbox`, `reviewonator watch`, and a per-repository rules wizard. Together they list the pull requests that need the user, raise macOS dialogs, and have the watching Claude Code session spawn background review agents.

**Architecture:**
- **Rules:** new pure modules under `src/watch/` turn GitHub data into groups: filters, resurface logic, done state, and scheduling.
- **Effects:** thin effectful modules wrap them, all through `CommandRunner`: the GitHub client, dialogs, the base clone, the permission check, and state files.
- **Watcher:** `reviewonator watch --events` loops, performs the effects, and prints one JSON line per review to start. The skill runs it under Claude Code's Monitor tool.
- **Server:** `ReviewSession` gains touch tracking, an agent status endpoint, and a newer-head notice. That lets the watcher cancel stale or expired automatic reviews.

**Tech Stack:** Bun 1.3.13, TypeScript, zod 4, Hono, React 19, vitest with happy-dom, the fake `gh` shell fixture.

**Spec:** `docs/superpowers/specs/2026-11-26-my-reviews-design.md`. Read it before any task. Its "Calls" list and "The life of a review agent" section are binding.

## Global Constraints

- All user-facing text is English: CLI output, dialogs, and the UI.
- All GitHub access goes through `gh` via `CommandRunner`. Nothing in this feature writes to GitHub.
- Tests never touch the real `$HOME`. Use the env vars below with temp directories:
  - `REVIEWONATOR_CONFIG_DIR`, `REVIEWONATOR_STATE_DIR`, `REVIEWONATOR_CLAUDE_SKILL_DIR`, `REVIEWONATOR_CODEX_SKILL_DIR`;
  - the new `REVIEWONATOR_CLAUDE_SETTINGS`, the path of Claude Code's user `settings.json`, which defaults to `~/.claude/settings.json`.
- Mocks are a last resort:
  - use the fake `gh` fixture for the real `GitHubClient`-style code;
  - use in-memory `CommandRunner` fakes only for `osascript`, `pbcopy`, `open`, and `git`.
- macOS and Claude Code only for `watch` and automatic reviews. Detect with an injected `platform: NodeJS.Platform` and `config.targets.includes("claude")`, never with `process.platform` inside the logic.
- Web UI: Paper Copper `--pc-*` tokens and plain class names in `web/styles.css`. No gradients, no shadows on resting surfaces, and no text under 12px.
- `tests/skills` and `tests/docs` assert literal sentences. Update a test when its sentence changes; never weaken a sentence.
- Work on branch `next`. Commit after each task. Never push without asking the user.
- Commit messages end with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01MgK9CVydpFaaMibLzmNnrB
  ```
- `bun run check` must pass at the end of every task.

### Defaults (exact values)

| Setting | Default |
|---|---|
| `pollMinutes` | 5 |
| `maxConcurrentReviews` | 1 |
| `readyExpiresHours` | 24 |
| `notify` | `"dialog"` |
| `remindEveryMinutes` | unset |
| `doneWhen` | `"reviewed"` |
| `autoReview` | `false` |
| `debounceMinutes` | 10 |
| `openBrowser` | `false` |
| `mode` | unset (the configured review mode) |

- Dialogs give up after 120 seconds.
- A started review with no live session after 60 minutes is marked failed.
- The resurface reasons are exactly `"a comment of yours is outdated"` and `"a file you commented on changed"`.
- With no repository configuration, the built-in groups are:
  - `Awaiting your review`: `requested: "me-or-team"`, `remindEveryMinutes: 60`;
  - resurface: `remindEveryMinutes: 60`.

## Review Focus

1. **Titles with quotes, backslashes, newlines, emoji, or AppleScript syntax.** They must show literally in dialogs and never run as script. Pinned in Task 8.
2. **A `gh` failure in the middle of a check**, such as a network blip, an expired login, or a rate limit. The watcher must log one line to stderr and keep going, without saving state from partial data or reporting pull requests as gone. Pinned in Task 9.
3. **The clock jumping after laptop sleep.** Reminders must not fire a burst: at most one dialog per check. Expiry and debounce use the new time correctly. Pinned in Task 7.
4. **An invalid regular expression, or an unknown field, in a hand-edited config.** Loading must fail with a message that names the repository and rule, before watching starts. Pinned in Task 1.
5. **A pull request closed or merged while its automatic review is queued, running, or ready.**
   - A queued review is dropped.
   - An untouched ready session is cancelled.
   - A touched session stays.

   Pinned in Task 7.

---

### Task 1: Watch configuration (config v2)

**Files:**
- Create: `src/watch/config.ts`
- Modify: `src/install/config.ts` (accept `version: 1 | 2`, always write 2, optional `watch` field)
- Test: `tests/watch/config.test.ts`, extend `tests/install/config.test.ts` if it exists, otherwise put the v1→v2 cases in the new file

**Interfaces:**
- Produces, from `src/watch/config.ts`:
  ```ts
  export type Requested = "me" | "me-or-team" | "nobody" | "any";
  export type Filter = {
    requested?: Requested; base?: string; head?: string; title?: string;
    labels?: string[]; authors?: string[]; authorAssociation?: string[];
    bots?: boolean; draft?: boolean;
  };
  export type GroupSettings = {
    notify: "dialog" | "none"; remindEveryMinutes?: number; doneWhen: "reviewed" | "approved";
    autoReview: boolean; debounceMinutes: number; openBrowser: boolean; mode?: "full" | "early";
    autoReviewAuthors?: string[]; // when set, automatic reviews only for these author associations
  };
  export type Rule = { name: string; match: Filter; except?: Filter } & GroupSettings;
  export type RepositoryWatch = { workingDirectory?: string; ignore: Filter[]; rules: Rule[]; resurface: GroupSettings };
  export type WatchConfig = { pollMinutes: number; maxConcurrentReviews: number; readyExpiresHours: number;
    repositories: Record<string, RepositoryWatch> };
  export const watchConfigSchema: z.ZodType<WatchConfig>; // applies defaults
  export function defaultRepositoryWatch(): RepositoryWatch; // the built-in groups from Global Constraints
  export function repositoryWatch(config: WatchConfig | undefined, repo: string): RepositoryWatch; // configured or default
  export class InvalidWatchConfigError extends Error {}
  ```
- `InstallConfig` gains `watch?: WatchConfig`. `readConfig` accepts versions 1 and 2. `writeConfig` writes `version: 2`.

- [ ] **Step 1: Write failing tests** in `tests/watch/config.test.ts`:
  - `"fills group defaults"`: parsing `{repositories:{"a/b":{rules:[{name:"X",match:{}}]}}}` yields `pollMinutes 5`, `maxConcurrentReviews 1`, `readyExpiresHours 24`, and a rule with `notify "dialog"`, `doneWhen "reviewed"`, `autoReview false`, `debounceMinutes 10`, `openBrowser false`, and resurface defaults.
  - `"rejects an invalid regular expression and names the rule"`: `match.base "^(master"` throws a message containing `a/b` and the rule name.
  - `"rejects unknown filter fields"`: `match.branch` throws.
  - `"rejects a repository key that is not owner/repo"`.
  - `"uses the built-in groups for an unconfigured repository"`: `repositoryWatch(undefined, "a/b").rules` is one rule named `Awaiting your review` with `match.requested "me-or-team"` and `remindEveryMinutes 60`.
  - `"loads a version 1 config and writes it back as version 2"`, through `readConfig` and `writeConfig` with `REVIEWONATOR_CONFIG_DIR`.
- [ ] **Step 2:** Run `bunx vitest run tests/watch/config.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement. Use zod `.strict()` objects. Validate regular expressions with `new RegExp` in a `superRefine`, so the message names `repo` and `rule.name`.
- [ ] **Step 4:** Run the test and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `Add the watch configuration`.

### Task 2: Pull request model and rules engine

**Files:**
- Create: `src/watch/pull-request.ts`, `src/watch/rules.ts`
- Test: `tests/watch/rules.test.ts`

**Interfaces:**
- Consumes: `Filter`, `Rule`, `RepositoryWatch`, and `GroupSettings` from Task 1.
- Produces:
  ```ts
  // src/watch/pull-request.ts
  export type OwnReview = { state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING"; commitSha: string; submittedAt: string };
  export type WatchedPullRequest = {
    repo: string; number: number; title: string; url: string; body: string;
    author: string; authorIsBot: boolean; authorAssociation: string; isDraft: boolean;
    baseRef: string; headRef: string; headSha: string; labels: string[];
    requestedUsers: string[]; requestedTeams: string[]; // teams as "org/slug"
    reviewCount: number;            // all reviews by anyone
    ownReviews: OwnReview[];        // the viewer's reviews only
  };
  export type Viewer = { login: string; teams: string[] }; // "org/slug"
  // src/watch/rules.ts
  export function matchesFilter(pr: WatchedPullRequest, filter: Filter, viewer: Viewer): boolean;
  export function isDone(pr: WatchedPullRequest, doneWhen: GroupSettings["doneWhen"]): boolean;
  export type RuleGroups = { rule: Rule; items: WatchedPullRequest[] }[];
  export function groupByRules(prs: WatchedPullRequest[], repo: RepositoryWatch, viewer: Viewer): { groups: RuleGroups; ungrouped: WatchedPullRequest[] };
  ```
- Semantics:
  - `requested: "me"` means `requestedUsers` includes the viewer. `"me-or-team"` also matches the viewer's teams. `"nobody"` means no requested users or teams and `reviewCount === 0`.
  - Regular expressions match with `new RegExp(pattern).test`.
  - `bots` and `draft` default to `false`, which excludes bots and drafts.
  - `groupByRules` drops the viewer's own pull requests and anything that matches `ignore`. Each pull request goes to the first rule whose `match` passes and whose `except` fails, unless `isDone` holds for that rule.
  - `ungrouped` is every non-own, non-ignored pull request without a group. Resurface uses it.
  - `isDone`: the viewer's latest own review that is not `PENDING` or `DISMISSED` has `commitSha === headSha`. When `doneWhen === "approved"`, its state must also be `APPROVED`.

- [ ] **Step 1: Write failing tests**, one per behavior, named after it:
  - `"me"` vs a team request;
  - `"me-or-team"` with a team;
  - `"nobody"` with an earlier review by someone else, which must not match;
  - base, head, and title regular expressions;
  - `labels` any-of;
  - `authors`;
  - `authorAssociation`;
  - bots and drafts excluded by default and included with `true`;
  - `except` removes a match;
  - `ignore` wins over every rule;
  - own pull requests dropped;
  - first rule wins;
  - `isDone` with `reviewed` and `approved`, including a dismissed latest review that falls back to an earlier one;
  - a hope fixture (see the spec's example config): `develop→staging` is ignored, `feature→master` lands in `Hotfix on master`, and `staging→master` is ignored.
- [ ] **Step 2:** Run `bunx vitest run tests/watch/rules.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `Group pull requests by watch rules`.

### Task 3: Worth another look

**Files:**
- Create: `src/watch/resurface.ts`
- Test: `tests/watch/resurface.test.ts`

**Interfaces:**
- Consumes: `WatchedPullRequest` and `OwnReview` from Task 2.
- Produces:
  ```ts
  export type InlineComment = { path: string; outdated: boolean };
  export function reviewBaseline(ownReviews: OwnReview[]): string | null; // commit sha
  export function resurfaceReason(input: { baselineSha: string; headSha: string; comments: InlineComment[]; changedFiles: string[] }):
    "a comment of yours is outdated" | "a file you commented on changed" | null;
  ```
- `reviewBaseline`:
  1. Take the newest `submittedAt` among reviews that are not `DISMISSED` or `PENDING`.
  2. Otherwise take the newest of all of them.
  3. Return `null` when there are none.

- [ ] **Step 1:** Port every `--self-test` case of `~/Projects/hope/.claude/skills/my-reviews/list-my-reviews.sh` as a named test. The cases are already in the spec's **Worth another look** steps 1–5:
  - same head hides;
  - outdated shows;
  - file changed shows;
  - unrelated change hides;
  - bare approval hides;
  - dismissed does not shadow an active review;
  - all dismissed falls back to the newest;
  - no review of mine gives `null`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. These are pure functions.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `Port the worth-another-look decision`.

### Task 4: GitHub data for watching

**Files:**
- Create: `src/watch/github.ts`
- Modify: `tests/e2e/fixtures/gh` (new cases), new fixture JSON files under `tests/e2e/fixtures/watch/`
- Test: `tests/watch/github.test.ts` (`// @vitest-environment node`, runs the real class with `BunCommandRunner` against the fixture on `PATH`, the way `tests/e2e` does)

**Interfaces:**
- Consumes: `CommandRunner`, plus `WatchedPullRequest`, `Viewer`, and `InlineComment` from Tasks 2 and 3.
- Produces:
  ```ts
  export type RepositoryProfile = {
    defaultBranch: string; isPublic: boolean; branches: string[]; protectedBranches: string[];
    labels: string[]; recentMerged: { base: string; head: string; title: string; labels: string[] }[]; // last 50
  };
  export class WatchGitHub {
    constructor(runner: CommandRunner);
    viewer(): Promise<Viewer>;                                  // gh api user, gh api user/teams --paginate
    openPullRequests(repo: string, viewerLogin: string): Promise<WatchedPullRequest[]>; // GraphQL, paginated
    ownInlineComments(repo: string, number: number, login: string): Promise<InlineComment[]>; // outdated = position == null
    changedFiles(repo: string, baseSha: string, headSha: string): Promise<string[]>;      // compare API
    profile(repo: string): Promise<RepositoryProfile>;
  }
  export class GitHubUnavailableError extends Error {} // any non-zero gh exit
  ```
- The GraphQL query is named `ReviewonatorOpenPullRequests`. It requests 50 pull requests per page with `states: OPEN` and follows `pageInfo.endCursor`. For each it fetches: `number title url body isDraft author{login __typename} authorAssociation baseRefName headRefName headRefOid labels(first:20) reviewRequests(first:20){requestedReviewer{... on User{login} ... on Team{slug organization{login}}}} reviews(first:100){totalCount nodes{author{login} state commit{oid} submittedAt}}`. `authorIsBot` is `author.__typename === "Bot"`.

- [ ] **Step 1:** Extend the fake `gh` with branches matched on argument content, like the existing ones:
  - `api user`, which prints `{"login":"me"}` or honors `--jq .login`;
  - `api user/teams`;
  - `api graphql` containing `ReviewonatorOpenPullRequests`. Return two pages: page 1 has `hasNextPage: true`, and page 2 is selected when the arguments contain the cursor;
  - `/pulls/7/comments`;
  - `/compare/aaa...bbb`;
  - the profile calls.
  Add the JSON fixtures.
- [ ] **Step 2:** Write failing tests:
  - `"reads every page of open pull requests"`: 3 pull requests across two pages, mapped fields asserted for one, a bot author, and a team request `acme/core`.
  - `"keeps only the viewer's reviews and counts all reviews"`.
  - `"marks comments without a position as outdated"`.
  - `"lists files changed between two commits"`.
  - `"reads the repository profile"`.
  - `"throws GitHubUnavailableError when gh fails"`: a fixture env var `REVIEWONATOR_TEST_GH_FAIL=1` makes the fake exit 1.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Implement. Parse with zod. Run `gh api graphql -f query=... -F owner= -F name= [-F cursor=]`.
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6:** Commit: `Read pull requests for watching through gh`.

### Task 5: Inbox and `reviewonator inbox`

**Files:**
- Create: `src/watch/inbox.ts`, `src/watch/records.ts`
- Modify: `src/cli.ts` (the `inbox` subcommand and help text)
- Test: `tests/watch/inbox.test.ts`, and an `inbox` case in `tests/e2e/cli.test.ts`

**Interfaces:**
- Consumes: Tasks 1 through 4.
- Produces:
  ```ts
  // src/watch/records.ts: one JSON file per pull request in <stateDir>/watch/reviews/<key>.json (key = live-state hash function)
  export type ReviewRecordStatus = "queued" | "started" | "ready" | "failed" | "finished" | "cancelled";
  export type ReviewRecord = { prUrl: string; repo: string; number: number; headSha: string; status: ReviewRecordStatus;
    openBrowser: boolean; mode: "full" | "early"; queuedAt: string; startedAt?: string; readyAt?: string; failure?: string;
    failureShown?: boolean; newerHeadNotified?: string };
  export function readReviewRecord(prUrl: string, env?: NodeJS.ProcessEnv): Promise<ReviewRecord | null>;
  export function writeReviewRecord(record: ReviewRecord, env?: NodeJS.ProcessEnv): Promise<void>; // atomic, 0600
  export function listReviewRecords(env?: NodeJS.ProcessEnv): Promise<ReviewRecord[]>;
  // src/watch/inbox.ts
  export type InboxItem = { number: number; title: string; url: string; author: string; authorAssociation: string; body: string;
    headSha: string; reason?: string; review?: ReviewRecordStatus };
  export type InboxGroup = { name: string; resurface: boolean; settings: GroupSettings; items: InboxItem[] };
  export type Inbox = { repo: string; configured: boolean; groups: InboxGroup[] };
  export function buildInbox(repo: string, deps: { github: WatchGitHub; config?: WatchConfig; env: NodeJS.ProcessEnv }): Promise<Inbox>;
  export function renderInbox(inboxes: Inbox[]): string; // plain text table per group, "none" row when empty
  ```
- Reuse `liveStatePath`'s hashing: export a `liveStateKey(prUrl)` from `src/server/live-state.ts` instead of duplicating it.
- `buildInbox` steps:
  1. Run `groupByRules`.
  2. For `ungrouped` pull requests with a baseline whose `headSha` differs, run `ownInlineComments`. Run `changedFiles` only when no comment is outdated.
  3. Hide resurfaced pull requests that are `isDone(…, resurface.doneWhen)`.
  4. Attach `review` from records whose `headSha` matches.
  Groups appear in rule order, with resurface last, named `Worth another look`.
- CLI: `reviewonator inbox [owner/repo] [--json]`.
  - Repository resolution: the argument, else `gh repo view --json nameWithOwner` in the current directory, else every configured repository. If none is configured, print `No repository to show. Run reviewonator watch setup.` and exit 1.
  - `--json` prints `Inbox[]`.
  - An unconfigured repository adds the stderr line `Using the default groups. Run reviewonator watch setup to choose your own.`

- [ ] **Step 1:** Write failing unit tests, using the fixture `gh` and temp state dir:
  - group order;
  - the resurface reason;
  - a done pull request hidden;
  - the `review` status attached from a record;
  - default groups when unconfigured;
  - `renderInbox` prints a `none` row for an empty group.
- [ ] **Step 2:** Write a failing e2e test, `"prints the inbox as JSON for a repository"`, running `bun src/cli.ts inbox acme/widgets --json` with the fixture `gh`.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6:** Commit: `Add reviewonator inbox`.

### Task 6: Session touch, agent status, newer head, and the auto-review browser setting

**Files:**
- Modify: `src/server/session.ts`, `src/server/app.ts`, `src/cli.ts` (browser opening on start), `web/` (snapshot type plus a notice component), `web/styles.css`
- Create: `web/components/NewerHeadNotice.tsx`
- Test: `tests/server/session.test.ts`, `tests/server/app.test.ts`, `tests/web/NewerHeadNotice.test.tsx`, plus an e2e case in `tests/e2e/cli.test.ts`

**Interfaces:**
- Consumes: `readReviewRecord` from Task 5.
- Produces:
  - `ReviewSession`:
    - `touch(): void` sets `touchedAt` once;
    - `agentStatus(): { open: boolean; reviewing: boolean; touchedAt: string | null }`;
    - `setNewerHead(sha: string): void` stores it, ignores a repeat, and notifies SSE.
  - `snapshot()` gains `newerHeadSha: string | null`.
  - Routes, both bearer-token protected like every `/api/*` route:
    - `GET /api/agent/status` returns `agentStatus()` and never touches;
    - `POST /api/agent/head {headSha: string}` returns `{status:"accepted"}`.
  - `GET /api/session` calls `session.touch()`.
  - `addUserComment`, `editComment`, `deleteUserComment`, `setFileViewed`, and `requestRevision` call `touch()`.
- CLI start: when `--live` and `readReviewRecord(prUrl)` returns a record whose `status` is `"started"` and whose `openBrowser` is `false`, skip `openBrowser` exactly as `--no-open` does.
- Notice copy, shown at the top of the review pane: **"New commits were pushed after this review."** Detail: **"Publishing will fail. Cancel this review and review the pull request again."** Use the `--pc-*` warning tokens already used for review semantics.

- [ ] **Step 1:** Write failing tests:
  - session: `touchedAt` starts null, the first call sets it, a later call keeps it; each listed user action touches; `deliver` and `respond` do not touch;
  - `agentStatus` reflects `reviewing` in early mode;
  - `setNewerHead` appears in the snapshot and bumps the version once;
  - app: status does not touch, and `/api/session` does;
  - head endpoint validation rejects a missing `headSha`;
  - e2e: `"does not open the browser for an automatic review that asks not to"`, using a record written to the temp state dir and asserting no `open` invocation. Put fake `open` and `xdg-open` scripts first on `PATH`, appending their arguments to a capture file, and assert the file stays empty.
  - web: the notice renders the exact copy when `newerHeadSha` is set and nothing when it is null.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `bun run test`. Expected: PASS.
- [ ] **Step 5:** Commit: `Track when a review is touched and show newer commits`.

### Task 7: Scheduler (pure)

**Files:**
- Create: `src/watch/state.ts` (types plus load and save for `<stateDir>/watch/state.json`), `src/watch/scheduler.ts`
- Test: `tests/watch/scheduler.test.ts`

**Interfaces:**
- Consumes: `Inbox` from Task 5, `ReviewRecord` from Task 5, and `WatchConfig` from Task 1.
- Produces:
  ```ts
  // src/watch/state.ts
  export type WatchState = {
    repos: Record<string, {
      firstSeen: Record<string, { headSha: string; at: string }>;            // key = PR number; head seen time for debounce
      lastDialog: Record<string, Record<string, string>>;                   // group name → PR number → ISO time
      autoReviewBaseline: Record<string, Record<string, string>>;           // group name → PR number → head sha at first check
    }>;
  };
  export function loadWatchState(env?: NodeJS.ProcessEnv): Promise<WatchState>; // missing file → empty
  export function saveWatchState(state: WatchState, env?: NodeJS.ProcessEnv): Promise<void>;
  // src/watch/scheduler.ts
  export type SessionStatus = { prUrl: string; reachable: boolean; open: boolean; reviewing: boolean; touchedAt: string | null };
  export type Action =
    | { kind: "dialog"; group: string; repo: string; items: InboxItem[] }
    | { kind: "queueReview"; record: ReviewRecord }
    | { kind: "startReview"; record: ReviewRecord }          // queued → started, emit event
    | { kind: "markReady"; record: ReviewRecord }            // shows the ready dialog
    | { kind: "markFailed"; record: ReviewRecord; reason: string }
    | { kind: "cancelSession"; record: ReviewRecord; why: "head-moved" | "expired" | "closed" }
    | { kind: "notifyNewerHead"; record: ReviewRecord; headSha: string }
    | { kind: "finish"; record: ReviewRecord };
  export function planTick(input: { now: Date; inboxes: Inbox[]; openPrUrls: Set<string>; config: WatchConfig;
    state: WatchState; records: ReviewRecord[]; sessions: SessionStatus[]; dialogOpen: boolean; reviewsAllowed: boolean }):
    { actions: Action[]; state: WatchState };
  ```
- Rules, each with its own test (test names in quotes):
  - **Dialogs.** A pull request whose number has no `lastDialog` entry in its group is new. When `notify === "dialog"` and it is new, it is due. A pull request with `remindEveryMinutes` set is also due when `now - lastDialog >= remindEveryMinutes`.
    - Due items of one group form one dialog.
    - At most one `dialog` action per tick, taking the first group in inbox order. None when `dialogOpen`.
    - Only the shown group's `lastDialog` entries are updated.
    - `"a long sleep produces one dialog, not a burst"`.
  - **Debounce.** `firstSeen[number]` resets whenever `headSha` changes. An auto-review item is eligible when `now - firstSeen.at >= debounceMinutes` (`"waits for the head to settle"`) and, when the group has `autoReviewAuthors`, its `authorAssociation` is in that list (`"does not review authors outside autoReviewAuthors"`).
  - **Baseline.**
    - `"does not review pull requests open at the first check"`: on the first tick that sees an `autoReview` group (no `autoReviewBaseline[group]`), record every item's head and queue nothing.
    - `"reviews a new head of a baseline pull request"`: later, an item whose head equals its baseline sha is skipped, and a new head is eligible.
  - **Queue.**
    - Eligible items without a record for that head get `queueReview` with `status:"queued"`.
    - `startReview` runs oldest queued first while `started` count < `maxConcurrentReviews` and `reviewsAllowed` (`"ready reviews do not count toward the limit"`).
    - A queued record whose pull request left the inbox or closed is dropped with `finish` (`"drops a queued review of a closed pull request"`).
  - **Ready.** A `started` record with a reachable, open session where `reviewing` is false gets `markReady`. A `started` record with no session 60 minutes after `startedAt` gets `markFailed` with reason `"The review agent did not start Reviewonator."`
  - **Head moved.** For a `ready` or `started` record with an open session whose pull request head differs from `record.headSha`:
    - untouched gives `cancelSession` `"head-moved"` (`"cancels an untouched review when new commits arrive"`);
    - touched gives `notifyNewerHead` once per sha, recorded in `record.newerHeadNotified` (`"keeps a touched review and tells it about new commits"`).
  - **Expired.** A `ready`, untouched record with `now - readyAt >= readyExpiresHours` gets `cancelSession` `"expired"`.
  - **Closed.** A pull request not in `openPrUrls` with a ready, untouched session gets `cancelSession` `"closed"` (`"cancels an untouched review of a closed pull request"`). A touched one stays (`"keeps a touched review of a closed pull request"`).
  - **Failed.** A `failed` record without `failureShown` gets one `markFailed`, which sets `failureShown` (`"shows a failure once"`).
  - **Finished.** A record whose session is gone or closed gets `finish`.

- [ ] **Step 1:** Write the failing tests listed above, using a fixed `now` and inline inbox fixtures.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `planTick` as a pure function that returns the new state.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `Plan dialogs and automatic reviews`.

### Task 8: macOS effects: dialogs, base clone, permissions

**Files:**
- Create: `src/watch/dialog.ts`, `src/watch/clone.ts`, `src/watch/permissions.ts`
- Test: `tests/watch/dialog.test.ts`, `tests/watch/clone.test.ts`, `tests/watch/permissions.test.ts`

**Interfaces:**
- Consumes: `CommandRunner` and `InboxItem`.
- Produces:
  ```ts
  // dialog.ts
  export type DialogChoice = { action: "open" | "review" | "later"; item?: InboxItem };
  export function showGroupDialog(runner: CommandRunner, title: string, items: InboxItem[]): Promise<DialogChoice>;
  export function showReadyDialog(runner: CommandRunner, number: number): Promise<"open" | "later">;
  export function showFailedDialog(runner: CommandRunner, number: number, prUrl: string): Promise<void>; // "Review with /rr" → pbcopy "/rr <url>"
  // clone.ts
  export function prepareContextDirectory(runner: CommandRunner, repo: string, repoWatch: RepositoryWatch, env: NodeJS.ProcessEnv): Promise<string>;
  // permissions.ts
  export function requiredAllowRules(input: { stateDir: string; workingDirectories: string[]; home: string }): string[];
  export function missingAllowRules(required: string[], env: NodeJS.ProcessEnv): Promise<string[]>;   // reads REVIEWONATOR_CLAUDE_SETTINGS or ~/.claude/settings.json
  export function addAllowRules(rules: string[], env: NodeJS.ProcessEnv): Promise<void>;              // merges into permissions.allow, keeps everything else, atomic write
  ```
- **Dialogs** run `osascript` with an AppleScript program on stdin and every dynamic string as an argument (`osascript - <arg>...`), the same technique as hope's `watch.sh`, through `tell application "System Events"` and `giving up after 120`.
  - One item: buttons `{"Later", "Review", "Open"}`, default `"Open"`.
  - Several items: `{"Later", "Choose…"}`. Choosing runs `choose from list` over `#number title — author`, then a second dialog `{"Cancel", "Review", "Open"}` for the picked pull request.
  - Read the clicked button from stdout `button returned:X`. A give-up or a non-zero exit is `"later"`.
- **Ready dialog:** title `Review ready`, text `The review of #<number> is ready.`, buttons `{"Later", "Open"}`.
- **Failed dialog:** title `Automatic review stopped`, text `The automatic review of #<number> needs you.`, buttons `{"Later", "Review with /rr"}`. The second button runs `pbcopy` with `/rr <url>` on stdin.
- **Context directory:**
  - With `workingDirectory`, return it.
  - Otherwise use `<stateDir>/watch/clones/<owner>__<name>`. Clone with `gh repo clone <repo> <dir> -- --depth 1` if missing. Then run `git -C <dir> fetch --depth 1 origin HEAD` and `git -C <dir> reset --hard FETCH_HEAD`, and return the directory.
- **Required allow rules (ruling, refined by Task 12's acceptance run):**
  ```
  Bash(gh --version:*)  Bash(gh auth status:*)  Bash(gh pr view:*)  Bash(gh pr diff:*)  Bash(gh pr checks:*)
  Bash(gh issue view:*)  Bash(gh api:*)  Bash(git -C:*)  Bash(git worktree:*)
  Bash(reviewonator --help:*)  Bash(reviewonator https:*)  Bash(reviewonator wait:*)  Bash(reviewonator respond:*)
  Bash(reviewonator deliver:*)  Bash(reviewonator watch report:*)
  Read(<stateDir>/**)  Edit(<stateDir>/**)  plus Read(<dir>/**) for every workingDirectory
  ```
  Paths under `home` are written as `~/…`, and other absolute paths as `//…`. The list must never contain `Bash(gh:*)` or any permission mode. The wizard shows a warning that `Bash(gh api:*)` can also write to GitHub.

- [ ] **Step 1:** Write failing tests, with a recording fake runner:
  - `"passes titles as arguments, never inside the script"`: a title `He said "hi" \ end tell & do shell script "x"` 🎉 appears verbatim in args and nowhere in stdin.
  - one-item buttons map to actions;
  - several items go through `choose from list`, then the action dialog;
  - a give-up returns later;
  - the ready dialog;
  - the failed dialog copies `/rr <url>` through `pbcopy`;
  - clone on first use, then fetch and reset;
  - the working directory is returned untouched;
  - the required rules for a home-relative and an absolute state dir;
  - `missingAllowRules` on a missing settings file returns all rules;
  - `addAllowRules` keeps existing keys and rules and does not duplicate.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `Add dialogs, the base clone, and the permission check`.

### Task 9: The watcher and `reviewonator watch`

**Files:**
- Create: `src/watch/watcher.ts`
- Modify: `src/cli.ts` (`watch [--events]` and `watch report <PR_URL> --failed <reason>`, plus help)
- Test: `tests/watch/watcher.test.ts`, plus e2e cases in `tests/e2e/cli.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 4, 5, 7, and 8, plus `readLiveState` and `liveStateDirectory`.
- Produces:
  ```ts
  export type WatchDeps = { runner: CommandRunner; github: WatchGitHub; env: NodeJS.ProcessEnv; platform: NodeJS.Platform;
    now: () => Date; sleep: (ms: number) => Promise<void>; emit: (line: string) => void; log: (line: string) => void;
    fetch: typeof fetch; config: InstallConfig };
  export function runWatch(deps: WatchDeps, options: { once?: boolean; signal?: AbortSignal }): Promise<void>;
  ```
- **Startup.**
  - Off macOS, or without the `claude` target, print `reviewonator watch needs macOS and Claude Code.` and exit 1.
  - Take `<stateDir>/watch/watch.lock` holding the pid. If that pid is alive, print `Another reviewonator watch is running (pid N).` and exit 1. A dead pid's lock is taken over.
  - Compute the required rules. When `missingAllowRules` is non-empty, set `reviewsAllowed = false`. Emit one line: `{"event":"notice","text":"Automatic reviews are off until these Claude Code permissions are allowed: …. Run reviewonator watch setup."}`.
- **Each tick:**
  1. For every configured repository, run `buildInbox`, and collect open URLs from `openPullRequests`.
  2. Build the session statuses. For each record, read the live state. Call `GET {baseUrl}/api/agent/status` with the bearer token and a 1 second timeout. If it is unreachable, set `reachable:false`.
  3. Run `planTick`.
  4. Execute the actions:
     - write records;
     - for `startReview`, run `prepareContextDirectory`, then `emit({"event":"review","url","mode","contextDir","workDir"})`, where `workDir` is `<stateDir>/watch/work/<key>`, created first;
     - `cancelSession` posts `/api/cancel`;
     - `notifyNewerHead` posts `/api/agent/head`;
     - show dialogs without awaiting them in the loop: keep `dialogOpen` true until the dialog promise settles, then handle its choice. `open` runs `open <url or ready page>`, and `review` writes a queued record that ignores the debounce;
     - `markReady` shows the ready dialog only when `openBrowser` is false;
     - `markFailed` shows the failed dialog.
  5. Save the state.
  6. Sleep `pollMinutes`.
- **Errors.** A `GitHubUnavailableError` in a tick logs `GitHub is not reachable: <message>` to stderr and skips planning for that tick, without saving state.
- **`watch report`** sets the record to `failed` with the reason. The next tick's `planTick` turns it into one `markFailed` dialog (Task 7, `failureShown`).
- `bun src/cli.ts watch --events` passes `emit = (line) => stdout.write(line + "\n")`. Without `--events`, review events are logged as human text and no reviews start, which suits a terminal.

- [ ] **Step 1:** Write failing tests in `tests/watch/watcher.test.ts`. Use `runWatch(…, {once:true})` with a fake clock, a recording runner, a fake `fetch` for session endpoints, and the fixture-backed `WatchGitHub`:
  - `"emits one review event with the context directory"`;
  - `"keeps going after gh fails and does not save partial state"` (Review Focus 2);
  - `"turns automatic reviews off and says why when permissions are missing"`;
  - `"cancels an untouched session through the cancel endpoint"`;
  - `"tells a touched session about the newer head"`;
  - `"refuses a second watcher while the first is alive"`;
  - `"shows the failed dialog once after watch report"`.
- [ ] **Step 2:** Write e2e tests: `watch` on a fake non-darwin platform prints the needs-macOS line (inject through env `REVIEWONATOR_TEST_PLATFORM`, read only in `src/cli.ts`), and `watch report` writes the record.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run `bun run test`. Expected: PASS.
- [ ] **Step 6:** Commit: `Add reviewonator watch`.

### Task 10: The wizard

**Files:**
- Create: `src/watch/wizard.ts`
- Modify: `src/cli.ts` (`watch setup [owner/repo]`), `src/install/setup.ts` (offer at the end)
- Test: `tests/watch/wizard.test.ts`, plus setup tests in the existing setup test file

**Interfaces:**
- Consumes: `RepositoryProfile` and `WatchGitHub.viewer` from Task 4, Task 1's config, Task 8's permission functions, and `Prompter`.
- Produces:
  ```ts
  export type WorkflowProposal = { summary: string[]; ignore: Filter[]; rules: Rule[]; resurface: GroupSettings };
  export function proposeWorkflow(profile: RepositoryProfile, viewer: Viewer): WorkflowProposal; // pure
  export function runWatchSetup(repo: string | undefined, deps: { github: WatchGitHub; prompter: Prompter; runner: CommandRunner;
    env: NodeJS.ProcessEnv; platform: NodeJS.Platform; log: (line: string) => void; cwd: string }): Promise<void>;
  ```
- **`proposeWorkflow` detection:**
  - **Long-lived branches** are those of `develop|development|staging|main|master|release.*` that exist.
  - **Promotion chain:** use the long-lived base/head pairs in `recentMerged`.
  - **Production branch:** the default branch, or the last branch of the chain.
  - **Ignore:** propose one filter with `base` = the long-lived branches and `head` = `^(<long-lived>)([-_/].*)?$` when the chain exists.
  - **Hotfix rule**, named `Hotfix on <production>`, `doneWhen "approved"`, `remindEveryMinutes 5`:
    - when at least 1 of the last 50 merged pull requests went into the production branch from a non-long-lived head, match `base:^<production>$`, with `except.head` = the long-lived regex;
    - else, when a label in `hotfix|urgent|critical` exists and is used in `recentMerged`, match `labels:[that label]`;
    - else, when ≥1 `recentMerged` head starts with `hotfix/`, match `head:^hotfix/`.
  - **Then** `Awaiting your review` (`me-or-team`, remind 60) and `No reviewer requested` (`nobody`, remind 60).
  - **Public repositories:** every rule's `match.authorAssociation` defaults to `["MEMBER","OWNER","COLLABORATOR"]`, but only for `autoReview`. It is applied when the user turns `autoReview` on, through a separate rule field `autoReviewAuthors` *(ruling)*. `autoReviewAuthors` is defined in Task 1's `GroupSettings`.
- **Prompts**, in order:
  1. Print the summary and the proposed groups, in the spec's example format.
  2. Ask `Use these groups? [Y/n]`.
  3. For each group, ask:
     - `Dialog? [Y/n]`;
     - `Remind every N minutes (empty for never) [N]`;
     - on macOS only: `Start the review automatically? [y/N]`;
     - if yes: `Open the browser by itself? [y/N]` and `Wait for the last push this many minutes [10]`.
  4. Ask `Working directory for automatic reviews (empty for a clone Reviewonator keeps) [<cwd if it is a checkout of repo>]`.
  5. If any `autoReview`: show the missing allow rules and the `gh api` warning, then `Add them to ~/.claude/settings.json? [y/N]`.
  6. Save to the config.
- **Gating.** Off macOS, the wizard still saves the rules but never asks about dialogs or automatic reviews, and sets `notify:"none"` and `autoReview:false`.
- **`reviewonator setup`**, when interactive and `targets` includes `claude`, ends with `Set up my-reviews for a repository now? [y/N]`. On yes, it calls `runWatchSetup(undefined, …)`.

- [ ] **Step 1:** Write failing `proposeWorkflow` tests for three fixture profiles:
  - gitflow, hope-like: ignore plus `Hotfix on master` by base;
  - trunk-based with a `hotfix` label: the hotfix rule by label;
  - `hotfix/` prefixes: the rule by head;
  - plus `"proposes no hotfix group when nothing looks like one"`.
- [ ] **Step 2:** Write failing `runWatchSetup` tests with a scripted prompter:
  - accepting the defaults writes the expected config;
  - turning on `autoReview` and accepting adds the rules to a temp `REVIEWONATOR_CLAUDE_SETTINGS`;
  - declining leaves the settings untouched;
  - a non-darwin run writes `notify:"none"` and asks no dialog questions;
  - the setup offer appears only with the `claude` target.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6:** Commit: `Add the my-reviews setup wizard`.

### Task 11: The `my-reviews` and `my-rr` skills

**Files:**
- Create: `skills/my-reviews/SKILL.md`, `skills/my-rr/SKILL.md`
- Modify: `src/install/embedded-skill.ts`, `src/install/skill.ts` (directory helpers), `src/install/setup.ts`, `src/install/sync.ts`, `src/install/uninstall.ts`
- Test: `tests/skills/my-reviews-skill.test.ts`, plus install, sync, and uninstall tests in the existing install test files

**Interfaces:**
- Consumes: the CLI contracts from Tasks 5 and 9: the `inbox --json` shape and the event line shapes.
- Produces:
  - `embeddedMyReviewsFiles: SkillFile[]` and `embeddedMyReviewsAliasFiles: SkillFile[]`;
  - `myReviewsDirectory(root)`, which returns `<root>/my-reviews`, and `myReviewsAliasDirectory(root)`, which returns `<root>/my-rr`.
  - Both skills are written, synced, and removed with the same `.reviewonator-managed` marker as `rr`, for the `claude` target only.
- **`skills/my-rr/SKILL.md`** mirrors `skills/rr/SKILL.md`. Its description begins `Short alias for the my-reviews skill.`, and it says to read `../my-reviews/SKILL.md` and follow it exactly with the same arguments.
- **`skills/my-reviews/SKILL.md`.** The frontmatter `description` states it lists the pull requests that need the user's review and, with `watch`, keeps watching. Sentences the tests assert, verbatim:
  - `Run reviewonator inbox --json and render every group as its own boxed Markdown table, even when it is empty.`
  - `Keep every cell short: the summary is one sentence of at most 12 words.`
  - `Then offer at most four pull requests to review now, in group order, and follow the reviewonator skill for the chosen one.`
  - `When a pull request's automatic review is ready, open its Reviewonator page instead of starting another review.`
  - `For watch, start reviewonator watch --events with the Monitor tool, using the longest timeout, and start it again whenever it expires.`
  - `For each line with "event":"review", spawn one background agent that follows the reviewonator skill for that URL and mode, reads the repository's instructions from contextDir, and keeps every temporary file in workDir.`
  - `Tell the review agent to run every reviewonator wait with the Bash tool's longest timeout.`
  - `If the review agent cannot finish because a tool was denied, run reviewonator watch report <PR_URL> --failed "<reason>".`
  - `For each line with "event":"notice", show its text to the user once.`
  - `Do not print the tables again on every check.`

- [ ] **Step 1:** Write failing tests:
  - skill text asserts the sentences above;
  - `setup --targets claude` installs `my-reviews` and `my-rr`;
  - `--targets codex` installs neither;
  - `--targets claude,codex` installs them only under the Claude root;
  - sync rewrites them when older than the binary;
  - uninstall removes them.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Write the skills and the install changes.
- [ ] **Step 4:** Run `bun run check`. Expected: PASS.
- [ ] **Step 5:** Commit: `Add the my-reviews and my-rr skills`.

### Task 12: Documentation and acceptance

**Files:**
- Modify: `README.md` (a new "My reviews" section), `docs/features.md`, `CLAUDE.md` (architecture: `src/watch/`, the new endpoints, the `REVIEWONATOR_CLAUDE_SETTINGS` env, and the skills), `CHANGELOG.md` (an `## Unreleased` "Added" entry)
- Test: `tests/docs/*` sentence assertions for the README section's key sentences

The README section explains:

- what `/my-reviews` and `/my-rr` show;
- `reviewonator watch setup`;
- `/my-reviews watch`;
- the permissions automatic reviews need, with the `Bash(gh api:*)` warning;
- that it is macOS and Claude Code only.

- [ ] **Step 1:** Write the docs and their sentence tests.
- [ ] **Step 2:** Run `bun run check`. Expected: PASS.
- [ ] **Step 3:** Commit: `Document my-reviews`.
- [ ] **Step 4 (controller, with the user):** Run the acceptance check on the user's machine:
  1. `bun run build && ./scripts/install.sh --local`.
  2. `reviewonator watch setup unicef/hope`.
  3. In a Claude Code session, `/my-reviews`, then `/my-reviews watch` with one rule temporarily set to `autoReview` and `debounceMinutes: 0` on a test pull request.
  4. Record which tool calls were denied.
  5. Update `requiredAllowRules` and its test to the measured list, and commit: `Match the automatic review permissions to a real run`.
  6. Confirm the spec's "To verify" items 1–4 and note the results in the CHANGELOG entry's commit message.
