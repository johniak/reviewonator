# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

`AGENT_TASK_PROMPT.md` is the original product specification and the best source for intent behind the design.

`docs/paper-copper-design-language.md` is the visual design language for the web UI: semantic `--pc-*` color tokens for separate light and dark themes, warm paper surfaces with a copper accent, green/red/amber reserved for diff and review semantics. Follow it for any UI work. Sections on a PR list and PR overview describe a broader product than Reviewonator has; apply the tokens, diff, thread, and review-dialog guidance.

## Commands

Bun 1.3.13 is the runtime, package manager, bundler, and compiler. There is no npm/node path.

```sh
bun install --frozen-lockfile
bun run check            # typecheck + test + build; this is exactly what CI runs
bun run typecheck        # tsc --noEmit
bun run test             # bun run build:web, then vitest run
bun run test:watch       # vitest in watch mode (no web build)
bun run build            # single-file web app + compiled binary in dist/reviewonator
bun run dev -- https://github.com/owner/repo/pull/123 --review-file review.json [--live]
```

Run a single test file or test name:

```sh
bunx vitest run tests/domain/review.test.ts
bunx vitest run tests/server/session.test.ts -t "rejects"
```

`tests/e2e/cli.test.ts` spawns `bun src/cli.ts`, and `src/cli.ts` imports `web-dist/index.txt` at module load. Run `bun run build:web` once before running e2e tests directly through vitest; `bun run test` does this for you.

Install the local build as the real skill and binary to try it from Claude Code: `bun run build && ./scripts/install.sh --local`.

Release: bump `version` in `package.json`, push a tag `v<version>`. The release workflow refuses a tag that does not match the package version. It publishes `scripts/install.sh` as the `install.sh` release asset and then pushes a formula rendered by `scripts/render-formula.ts` to `johniak/homebrew-tap`, which needs the `HOMEBREW_TAP_TOKEN` secret.

## Architecture

Reviewonator is a human-in-the-loop gate between an AI agent and the host of a pull request: GitHub, or GitLab for a merge request. Four pieces talk to each other, plus the install and update layer described below:

1. **Agent skill** (`skills/reviewonator/SKILL.md`) runs inside Claude Code or Codex. It reads the PR through the `reviewonator pr` and `reviewonator issue` commands, never with `gh` itself, writes a review JSON, launches the CLI, and later answers `wait`/`respond` rounds. It is the distributed artifact, not the app's input.
2. **CLI** (`src/cli.ts`) validates the JSON, loads the PR through the host's CLI (`gh` or `glab`), starts a loopback Hono server, prints the UI URL on stderr, opens the browser, and finally prints one JSON result line on stdout. The agent parses that stdout.
3. **Server** (`src/server/`) is a single in-memory `ReviewSession` behind `createApp`. All human and agent interaction is mediated by that session object.
4. **Web UI** (`web/`) is a React SPA. It imports types straight from `src/domain`, so the schema is the only contract between backend and frontend.

### Hosts and the agent's read commands

`src/host/review-host.ts` has the two interfaces a host client implements: `ReviewHost` (what a session needs: load, head SHA, file context, publish, viewed files) and `HostReader` (what the review agent gets). `hostFor` (`src/host/hosts.ts`) picks the client from the URL: `GitHubClient` (`src/github/client.ts`) for `github.com`, `GitLabClient` (`src/gitlab/client.ts`) for `gitlab.com` and for any other server whose address has the shape of a GitLab merge request or issue (`src/domain/merge-request.ts`). `reviewonator pr view|diff|discussion|checks|file|clone <PR_URL>` and `reviewonator issue view <ISSUE_URL>` (`src/host/read-commands.ts`) print what the agent gets. Their output is parsed by strict zod schemas in `src/domain` (`pullRequestOverviewSchema`, `discussionEntrySchema`, `checkSchema`, `issueSchema`), so no raw `gh` JSON leaks into the contract and every host must fill the same fields. These commands verify the host's prerequisites, never write to the host, and run before the skill sync. Only `pr clone` writes on this machine: into a directory that must not exist yet, and it never deletes or replaces a path. It downloads everything in one `gh repo clone` (the PR head rides along as an extra fetch refspec, which `--single-branch` refuses, so every branch comes with full history), then checks out locally with hooks, fsmonitor, and Git LFS filters off, so nothing reaches the host past `gh`.

Capabilities a host may lack are optional methods: `loadIssue`, `loadChecks`, `loadFile`, and `clonePullRequest` on `HostReader`, `setFileViewed` on `ReviewHost`. A missing method is the single source of truth for "unsupported": the read command prints `{"status":"unsupported", ...}` and exits 0 without calling the host, `pr view` lists such commands in `unsupported`, the session snapshot lists `viewedFiles` in `unsupported` so the page hides the Viewed controls, and `/api/viewed-files` answers 501. A host that learns only at run time that it cannot do something throws `UnsupportedByHostError`, which gives the same answer. `pr view`, `pr diff`, and `pr discussion` are mandatory. `pr file --base` reads at the merge base, the left side of the diff, not at the tip of the base branch. The skill names no host tool: a new host is a new client behind these two interfaces, not a skill change. `pr discussion` takes `resolved` and `outdated` of an inline thread from GraphQL `reviewThreads`; the discussion a session shows still derives `outdated` from the REST `position` field.

### GitLab

`GitLabClient` talks to GitLab only through `glab` (`glab api … --hostname <host>`, `glab mr diff --raw`, `glab repo clone`), parses every answer with zod, and fills the same `PullRequest` shape as GitHub. Every call is a `glab` process and a request of its own, close to a second each, so calls that do not depend on each other start together. Each runs with `GLAB_SEND_TELEMETRY=0`: glab otherwise reports every command to GitLab and waits for that request, about half a second more per call. GitLab refuses a request over its limit of requests with HTTP 429 (gitlab.com takes 100 a minute from a user on the Free plan). glab's own commands, such as `glab mr diff`, wait for the limit themselves, but `glab api` gives the refusal back at once (`glab: HTTP 429`). So `callApi` waits a minute and sends the request again, at most twice for one request, and requests that were refused together share the minute. The pause is the last argument of the constructor, so a test does not wait. While it waits the client tells its `onWaiting` listeners a sentence for the person; a request that is still refused after that fails with a sentence that says so, not with glab's `HTTP 429`. `glab` knows a server by its name alone and refuses a port in `--hostname`, so the client's `host` has none; the port stays in the links and in glab's own `api_host` setting. `glab repo clone` starts in the temp directory, because inside a checkout glab takes the server from that checkout's remote, and the clone is refused unless it ends at the merge request's `sha`. Both clients pass the patch through `unquotePatchPaths` (`src/domain/patch.ts`): git writes a file name outside ASCII as a quoted string of bytes, which every reader of the patch would take for the name. In the GitLab shape, line counts come from the patch (`summarizePatch` in `src/domain/patch.ts`), `baseRefOid` is the tip of the target branch (`diff_refs.start_sha`), and the passthrough field `diffRefs` keeps the three commits the diff was made between. `base_sha` is the merge base, which `pr file --base` and the file context read at. `src/gitlab/discussion.ts` maps discussions to the shared timeline; GitLab has no review objects, so the system notes "approved this merge request" and "requested changes" become reviews. GitLab has no `setFileViewed`.

GitLab has no call that publishes a whole review, so `publishReview` is a sequence with one rule: **it may throw only while nothing is public**. First come checks that write nothing (GitLab 19.2 or newer, unchanged `diffRefs`, the right to approve, no earlier drafts of the user, every comment on a line of the patch). Their reads start together and are read in that order, so the same refusal wins as if they ran one by one. Then the comments are saved as draft notes, ten at a time (`saveDrafts`), so GitLab lists the comments of a review in another order than the review has them: within each ten the order is not kept (seen live: 3, 7, 6, 2, 4, 9, 5, 10, 8, 1, then 11, 12). A failure deletes the drafts again, but only once every comment that was on its way has arrived: a draft that landed after the cleanup would go out with the user's next review. So does a draft that comes back without a `line_code`: GitLab saves a draft also on a position it cannot find in the diff and would drop it only while publishing, after the other comments went out. An unchanged line needs both line numbers to be found. Just before publishing, the drafts are listed once more, because GitLab publishes every draft the user has. `draft_notes/bulk_publish` is the point of no return: afterwards the client reads the drafts back and returns a `warning` instead of throwing, so a retry cannot post the same comments twice. It is the one request that does not wait and repeat by itself when GitLab refuses it for a limit (GitLab charges the notes of a review against the limit of new notes there). Such a refusal goes through the two proofs below like any other failure; only when both hold does the client let the minute pass and publish once more. After a failed publish, "nothing is public" needs two proofs: every draft is still there, and the merge request has no new note of the user, system notes included. GitLab creates the comments one by one and deletes the drafts only at the end, and it may record a change request first, so the drafts alone prove nothing. Every write goes through `write`, which turns a `glab` that cannot start into a refusal instead of an exception. An approval is a separate `POST …/approve` with the reviewed `sha`. A change request is read back, because GitLab silently records a plain review for someone who may not approve: from `/reviewers`, or for someone GitLab does not list as a reviewer (the author, or a second reviewer where only one is allowed) from the "requested changes" system note that is newer than the last note seen before publishing. A `COMMENT` review sends `reviewer_state: reviewed`, and GitLab then withdraws the user's earlier change request; the publish dialog says so through `commentEffect` in `web/host.ts`. Every published text goes through `neutralizeQuickActions` (`src/gitlab/quick-actions.ts`), so a line such as `/approve` or `/merge` in a comment never runs as a GitLab quick action. Do not remove that call or publish text around it.

The page takes its words from the session's `host` (`web/host.ts`: "merge request", "MR", the link to the host's review documentation), and the completion screen shows the state and the `warning` the host returned, not the event that was asked for. Tests run the real `GitLabClient` against `FakeGitLab` (`tests/gitlab/fake-gitlab.ts`), an in-memory GitLab behind the `CommandRunner`, and e2e tests against a fake `glab` script (`tests/e2e/fixtures/glab`).

### Install, update, and skill sync

The binary owns skill installation, because Homebrew cannot write to `$HOME`. `src/install/embedded-skill.ts` embeds `skills/reviewonator/**` and the `skills/rr/SKILL.md` alias (only `src/cli.ts` imports it; Vite cannot load those text imports). `reviewonator setup` (`src/install/setup.ts`) writes the skills and saves targets, languages, and the default review mode to `~/.config/reviewonator/config.json` (`REVIEWONATOR_CONFIG_DIR`); it prompts on first install or with `--reconfigure`, and otherwise asks only for the review mode, when the saved config has none and the terminal is interactive. It adopts a v0.7 install (managed skills, no config) and keeps its targets and languages without prompting for them, but still asks for the mode when interactive. A non-interactive setup without `--mode` or `REVIEWONATOR_MODE` saves no mode, writes `full` into the skill, and prints how to choose the early mode. Each skill directory carries `.reviewonator-managed` with the binary version. Before the review, `wait`, `respond`, and `deliver` commands, `src/install/sync.ts` rewrites managed skills that are older than the binary, but only when `detectInstallMethod(process.execPath)` says Homebrew (`/Cellar/reviewonator/`) or install script (binary marker); `bun src/cli.ts` is unmanaged and never touches installed skills. `reviewonator update` (`src/update/self-update.ts`) delegates to `brew upgrade` or downloads the release through `gh`, verifies its checksum, renames it over itself, and runs the new binary's `setup`. `src/update/update-check.ts` looks up the latest release in the background (cached for 24 hours in the state directory, off with `REVIEWONATOR_NO_UPDATE_CHECK=1`) and feeds `/api/update-notice`, which the UI reads once after load. `scripts/install.sh` is a POSIX bootstrap for `sh -c "$(curl …)"`: it downloads with `curl` or `wget`, verifies the checksum, installs the binary, and runs `reviewonator setup` with every option it does not handle itself.

### Two session modes

- **One-shot** (no `--live`): the first `/api/revision`, `/api/publish`, or `/api/cancel` closes the session, the server stops, and the CLI exits with the result. The skill restarts the CLI for the next round.
- **Live** (`--live`): the browser stays open across rounds. The CLI writes a state file (`src/server/live-state.ts`, under `$XDG_STATE_HOME/reviewonator` or `REVIEWONATOR_STATE_DIR`, keyed by a hash of the PR URL) holding the base URL and token. `reviewonator wait <PR_URL>` long-polls `/api/agent/wait`; `reviewonator respond <PR_URL> --review-file` posts a full replacement review to `/api/agent/respond`. The browser learns about changes over SSE on `/api/events` and refetches `/api/session`. The stream stays open until the session ends, also while a review is being published. Final results in live mode are persisted to the state file so a late `wait` can still pick them up.
- **A host that makes a publish wait** tells the session through `onWaiting`, an optional method of `ReviewHost`. Only while it publishes, the session puts the sentence into the snapshot as `waitingForHost` and counts it as a change, and the publish dialog shows it. A page that is not live listens to `/api/events` for the time of a publish, and reads the session once the stream is connected, so it hears this too.
- **Reviewing** (`--early`, which implies `--live`): an early session opens before the agent has reviewed. The starting file must have no comments and no user threads. `ReviewSession` holds a `reviewing` state (with `startedAt`, reported by `snapshot()`) until the agent's final delivery. `reviewonator deliver <PR_URL> --review-file [--final]` posts to `/api/agent/deliver`, which calls `ReviewSession.deliver`: a delivery may contain only pending agent findings without discussions, never user-owned comments, `H` IDs, decisions, or `userThreads`; a non-final delivery has no comments and sets the briefing (and the summary, only when it is not empty); the final one also sets the summary, recommendation, and findings, keeps the earlier briefing when it has none, and ends the reviewing state. The session keeps everything the user did meanwhile. While reviewing, the user's sends are merged into one queued request instead of being refused, `wait` blocks, and `respond` and publish are refused; the final delivery releases the queued request to `wait`. A cancel during the review is saved in the state file, so a later `deliver` prints `cancelled` and exits 0, and a new start for that PR may replace a leftover `cancelled` result.

### Review document and protocol rules

`src/domain/review.ts` is the canonical schema (zod, `version: 2`). Key constraints the rest of the code depends on:

- Every finding has `body` (public English comment) and `reviewerExplanation` (private, must contain two localized `What:`/`Why:`-style sections). Only `body` is ever sent to GitHub.
- Line findings must target an **added** line on the `RIGHT` side. `validateReviewLocations` parses the patch with `@pierre/diffs` and rejects anything else, both at startup and on every agent response.
- `userThreads` are private user-to-agent discussions on diff lines. They are never published.
- `ReviewSession.validateAgentResponse` enforces what the agent may change between rounds: new findings start pending, user `included`/`rejected` decisions are immutable, discussion history is append-only with exactly one agent reply per requested item, only the user can dismiss a thread.

The same rules are documented for the agent in `skills/reviewonator/references/review-schema.md` and `SKILL.md`. A protocol change touches all three places plus the session tests. `tests/skills/` and `tests/docs/` assert literal sentences from `SKILL.md`, `README.md`, and `docs/features.md`, so wording edits there fail tests by design; update the test, do not weaken the sentence.

The lines starting with `Review language configuration:` and `Review mode configuration:` in `SKILL.md` are markers that `reviewonator setup` (`src/install/skill.ts`) rewrites with the user's chosen languages and default review mode. Keep their exact shape.

### Safety invariants (do not relax)

- Server binds `127.0.0.1` only. The session token is in the URL fragment and required as `Bearer` on every `/api/*` route (query param on the SSE route). The agent CLI reuses the same token from the state file.
- All host access goes through the host's CLI over `CommandRunner`: `gh` for GitHub (`GitHubClient` for pull requests, `GhReleaseSource` for releases) and `glab` for GitLab (`GitLabClient`). No token is read, passed, or sent to the browser. Only the bootstrap `scripts/install.sh` downloads public release assets with `curl`/`wget`, because it runs before Reviewonator exists.
- A GitLab address can name any server, and `glab` takes a token from process-wide variables (`GITLAB_TOKEN`, `GITLAB_ACCESS_TOKEN`, `OAUTH_TOKEN`, `CI_JOB_TOKEN`). `GitLabClient` removes them from every `glab` call unless the server is the user's default one (`GITLAB_HOST`, `GITLAB_URI`, `GL_HOST`, else gitlab.com), so a crafted merge request or issue link cannot draw the token to another server. Only `glab` 1.126 and newer refuse this themselves. Every body goes to `glab api` with an explicit `Content-Type: application/json`, because GitLab silently ignores the fields of an unlabelled one.
- `publish` re-reads the PR head SHA and throws `StalePullRequestError` (HTTP 409) if it moved since the review was generated. The GitLab client also compares all three `diffRefs`, so a moved target branch is stale too. The payload is built only from `body`, `path`, `line`, `side` of the selected comments.
- Nothing is included by default. Publishing requires `confirmed: true` in the request, which the UI sets only from the confirmation dialog.

### Web styling

`web/styles.css` holds the Paper Copper tokens (`--pc-*`, light under `:root`/`[data-theme="light"]`, dark under `[data-theme="dark"]`) and all component CSS; components use plain class names, not Tailwind utilities. UI preferences (theme, single/all files, unified/split diff) cannot live in localStorage, because every run serves the page from a new port and so a new origin. `FilePreferenceStore` (`src/server/preferences.ts`) keeps them in `preferences.json` in the state directory, `GET /` fills the `reviewonator-preferences` JSON element in `web/index.html` with them, and `POST /api/preferences` saves a change; `usePreference` in `web/preferences.ts` reads that element and saves through the API. `web/theme.ts` resolves the System/Light/Dark preference and an inline script in `web/index.html` applies it before first paint, so keep the two in sync. The diff library takes its surface from `--diffs-light-bg`/`--diffs-dark-bg` set on the `diffs-container` host in `.diff-surface`, derives the add/delete line tints from that surface itself, and gets `themeType` from the resolved theme. No gradients, shadows on resting surfaces, uppercase micro-labels, or text under 12px.

The left panel (`NavigationPanel`, `.navigation-panel`) has two tabs: Comments (`MyCommentNavigation`, `ReviewFindingNavigation`) and Files (`FileNavigation`, the commits). Both tab panels stay in the page and the closed one is `hidden`, so the file filter survives a switch; `App` picks the starting tab when the session loads, Comments when the review has findings or user threads and Files otherwise, and never switches it afterwards. A `.navigation-tabpanel` is a grid of `.navigation-section`s with rows of `minmax(0, max-content)`: a section is as tall as its content, and when they do not all fit, the long ones share the height in equal parts and each list scrolls under its own heading. Below 1024px the panel scrolls as one page instead. `NavigationPanel` ends each list that does not fit in the middle of a row (`halfRowCut`), with a `max-height` it works out again when a tab is shown, the panel changes size, or its lists change, so the cut row shows that the list scrolls. On a tab switch that happens in a layout effect, before `FileNavigation` scrolls its open file into view, or the row it scrolled to would be cut off. A closed tab and a folded list (`FoldingHeading`) keep their element with `hidden`; the global `[hidden]` rule is what hides it, because every list sets its own `display`.

### Screenshots

`README.md` and `docs/features.md` show four screenshots from `docs/assets`. A change to what the workspace looks like retakes them in the same change, and each must keep showing what it showed before: the same pull request, the same review, the same moment. Only the interface may differ.

The scene is the sample pull request of the e2e fixtures with the review in `docs/assets/screenshots.review.json`:

1. Copy `tests/e2e/fixtures` to the scratchpad and, in the copy of `pr.json`, make `hubot` the author of the second commit.
2. Run `bun run build:web`, then `bun src/cli.ts https://github.com/acme/widgets/pull/42 --review-file docs/assets/screenshots.review.json --live --no-open` with the copied fixtures first on `PATH` (they hold the fake `gh`), `REVIEWONATOR_STATE_DIR` and `REVIEWONATOR_CONFIG_DIR` in the scratchpad, and `REVIEWONATOR_NO_UPDATE_CHECK=1`.
3. Add the reviewer's own comment: `POST /api/comments` with the session token and `{"path":"src/config.ts","line":3,"side":"RIGHT","body":"250 ms is shorter than the provider's own retry window. Please use at least 2 s."}`.
4. Open the page in headless Chrome at 1920×1080, device scale 1, `prefers-color-scheme: light`, and wait a few seconds, until the diff has its file contents ("Expandable context").

The four screenshots, in this order, because the last one changes the session:

- `reviewonator-diff.png`: the page as it loads.
- `live-finding-discussion.png`: the diff scrolled to 120px above finding S1 (`#review-comment-S1`), so its private discussion is in view.
- `pr-discussion.png`: the page as it loads, with the discussion tab of the right panel open.
- `reviewonator-overview.png`: S1 and S2 included, the publish dialog open, its confirmation ticked, and nothing focused.

Look at each new image next to the old one before replacing it. `tests/docs` checks that the review still opens on the fixture's patch; `tests/e2e/cli.test.ts` checks that the fake `gh` gives the diff the real contents of both files, without which the diff of the scene is wrong.

### Build pipeline

`vite build` (root `web/`, `vite-plugin-singlefile`) emits one `web-dist/index.html`; `scripts/prepare-web.ts` copies it to `index.txt`; `src/cli.ts` imports that file as text. `bun build --compile` then produces a single self-contained executable with the UI embedded. `web-dist/` and `dist/` are gitignored, so a fresh clone cannot run the CLI until `build:web` has run.

### Tests

Vitest with `happy-dom` by default; node-only files opt out with `// @vitest-environment node`. The seams for GitHub are the `GitHubGateway` and `CommandRunner` interfaces: e2e tests run the real `GitHubClient` against a fake `gh` shell script placed first on `PATH` (`tests/e2e/fixtures/gh`), while server and client unit tests pass an in-memory gateway or runner. `tests/scripts/installation.test.ts` runs the real `install.sh` under `sh -c` against a release built by `package-release.sh` and served over `file://`. Install and update tests use temp directories through `REVIEWONATOR_CONFIG_DIR`, `REVIEWONATOR_CLAUDE_SKILL_DIR`, `REVIEWONATOR_CODEX_SKILL_DIR`, and `REVIEWONATOR_STATE_DIR`; never let them touch the real `$HOME`. Web tests use Testing Library against real components with a stubbed `ResizeObserver` (`tests/setup.ts`).

`bun run dev` needs a real, authenticated `gh` because the CLI verifies it at startup; the test suite does not.
