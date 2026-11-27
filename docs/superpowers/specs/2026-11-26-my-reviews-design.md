# My reviews

## Intent

The user maintains a `my-reviews` skill in the `unicef/hope` repository. It lists open pull requests that need their attention in four groups: review requested from them, reviewed but worth another look, hotfixes on `master`, and pull requests with no reviewer. `/my-reviews watch` checks them every 5 minutes through `/loop` and raises macOS dialogs. The project's own `rr` skill in hope shows that list when it is run without a pull request number, and then reviews the chosen one with Reviewonator.

This works, but it is tied to one repository and one branching workflow. It also costs model tokens every 5 minutes, because the model runs the script and renders the tables on every tick.

Reviewonator ships this as two new skills: `my-reviews` and its short alias `my-rr`. Deterministic code in the binary decides which pull requests need the user, using rules the user configures per repository through a wizard. `/my-reviews` lists them in the terminal. `/my-reviews watch` keeps watching from the Claude Code session it was started in. It raises macOS dialogs and, when a rule says so, spawns agents in that session that review pull requests with Reviewonator.

## Decisions made with the user

- Two new skills, `my-reviews` and the short alias `my-rr`, sit next to `reviewonator` and `rr` the way `rr` sits next to `reviewonator`. The existing `reviewonator` and `rr` skills do not change.
- It is highly configurable and has a configuration wizard. Different teams use different workflows: who is asked to review, whether a hotfix is recognized by the base branch, a head-branch prefix, a label, or a title, and which pull requests are release plumbing that nobody reviews.
- The rules live in the user's Reviewonator configuration, per repository.
- What happens when a pull request appears is a setting:
  - a dialog;
  - reminders;
  - starting the review automatically;
  - whether the browser opens by itself;
  - the delay before an automatic review (debounce).
- Only Claude Code and only macOS, because the reminders are macOS dialogs.
- The list is shown in the terminal.
- Watching runs in a Claude Code session, and that session spawns the review agents. There is no system daemon.
- Automatic reviews are part of this project, not a later step.
- When a pull request comes back as worth another look, the agent reviews the whole pull request again, not only the changes since the user's last review.
- The agent reads the pull request and its code through `gh`, as the skill does today. A local checkout is not required.

## Calls made by Claude (for the user to check)

These are not confirmed by the user. Each is marked *(call N)* where it appears below.

1. `/my-reviews` without arguments shows the tables, then offers to review one of the listed pull requests now, as hope's `rr` does without a number. The review runs in the same session with the `reviewonator` skill.
2. While watching, the binary does all checking and decides what happens. The skill listens to it with Claude Code's Monitor tool, so the model runs only when the binary reports something to do. The binary shows the dialogs itself.
3. Each automatic review is a background subagent of the watching session that follows the `reviewonator` skill for one pull request.
4. Dialogs are English, like the rest of the interface. The user's current dialogs are Polish.
5. Debounce applies only to the automatic review, not to the dialog.
6. A pull request leaves its group, and its reminders stop, when the user has reviewed the current head commit. A rule can require approval instead.
7. One automatic review runs at a time by default.
8. A review agent reads the repository's instructions (`CLAUDE.md`, `AGENTS.md`, the review skill) from merged code, never from the pull request:
   - from the repository's configured working directory, if it has one;
   - otherwise from a clone of the default branch that Reviewonator keeps under the state directory and updates before each review.
9. The wizard is offered at the end of `reviewonator setup` and is also available as `reviewonator watch setup`.
10. A dialog about one pull request acts on it. A dialog about several has a **Choose…** button that opens a picker, and the action then applies to the picked pull request. Reviews beyond the concurrency limit wait in a queue.
11. A repository with no watch configuration uses two built-in groups: **Awaiting your review** (`me-or-team`) and **Worth another look**. The list then suggests `reviewonator watch setup`.
12. The first check of a repository records the pull requests already open, and so does the first check after a rule with `autoReview` is added. They appear in the list and in one dialog, but only pull requests or head commits that appear later start automatic reviews.
13. `my-reviews` and `my-rr` are installed only for the Claude Code target.

## Behavior

### Rules

Each watched repository has an ordered list of rules. A rule has a name, a filter, and settings. The list shows one group per rule, in rule order, plus the built-in **Worth another look** group. A pull request belongs to the first rule that matches it and appears only once.

A filter has `match` and an optional `except`, with the same fields. A pull request matches when it satisfies every field in `match` and does not satisfy `except`. All fields are optional:

- `requested`: who is asked to review. The default is `any`.
  - `me`: review requested directly from the user.
  - `me-or-team`: from the user or a team they belong to.
  - `nobody`: nobody is requested and nobody has reviewed yet.
  - `any`.
- `base`, `head`, `title`: regular expressions for the base branch, the head branch, and the title.
- `labels`: the pull request has at least one of these labels.
- `authors`: the author is one of these logins.
- `authorAssociation`: GitHub's author association, such as `MEMBER`, `COLLABORATOR`, or `FIRST_TIME_CONTRIBUTOR`.
- `bots`: whether bot authors match. The default is `false`.
- `draft`: whether drafts match. The default is `false`.

The user's own pull requests never match. The repository also has an `ignore` list of filters for release plumbing, such as `develop` to `staging`. An ignored pull request is in no group and never resurfaces.

Settings per rule:

- `notify`: `dialog` or `none`.
- `remindEveryMinutes`: repeat the dialog while the pull request is still waiting. Without a value there are no reminders.
- `doneWhen`: `reviewed` or `approved`, meaning the user has submitted a review of, or approved, the current head commit. The default is `reviewed` *(call 6)*. A pull request that is done leaves the group until its head moves.
- `autoReview`: start the review automatically.
- `debounceMinutes`: how long the head commit must stay unchanged before the automatic review starts *(call 5)*.
- `openBrowser`: whether the Reviewonator page opens by itself when the automatic review is ready. When it does not, a dialog says the review is ready.
- `mode`: `full` or `early` for the automatic review. The default is the configured review mode.

### Worth another look

This group is built in, because it depends on the user's review history rather than a filter. The logic is ported unchanged from `list-my-reviews.sh`, including its self-test cases:

1. Take the user's latest submitted review that is not dismissed or pending. If every review of theirs is dismissed, take the newest one.
2. If its commit is the current head, nothing changed, so the pull request is hidden.
3. If any inline comment of the user's is now outdated, show it with the reason "a comment of yours is outdated".
4. Otherwise, if a commit since that review changed a file the user commented on, show it with the reason "a file you commented on changed".
5. Otherwise hide it.

A pull request that already belongs to a rule's group is not shown here. The repository has one settings block for this group, with the same settings as a rule. An automatic review of a resurfaced pull request reviews the whole pull request.

### The wizard

`reviewonator watch setup [owner/repo]` configures one repository. Without an argument it uses the repository of the current directory, if there is one, and otherwise asks. `reviewonator setup` offers it at the end when Claude Code is among the targets *(call 9)*. The rules work on any platform. On macOS it also asks about dialogs and automatic reviews.

The wizard looks at the repository first, through `gh`:

- the default branch, protected branches, and long-lived branches such as `develop`, `staging`, `main`, `master`, and `release/*`;
- labels that look like urgency, such as `hotfix`, `urgent`, or `critical`;
- the last 50 merged pull requests: their base and head pairs, head prefixes such as `hotfix/`, title prefixes such as `[HOTFIX]`, and labels;
- the user's teams that are asked for reviews in this repository;
- whether the repository is public.

From that it proposes the rules in plain words, for example:

```
unicef/hope looks like this:
  develop → staging → master, with release pull requests between them.
  6 of the last 50 pull requests went straight to master from a feature branch.

Proposed groups:
  1) Hotfix on master: into master, not from develop, staging, or master.
     Dialog every 5 minutes until you approve the current head.
  2) Awaiting your review: review requested from you or your team.
     Dialog when it appears, then every hour. No automatic review.
  3) No reviewer requested: nobody requested and nobody reviewed, not from a bot.
     Dialog when it appears. No automatic review.
  Worth another look: dialog when it appears. No automatic review.
Ignored: release pull requests between develop, staging, and master.
```

The user accepts or changes each group's settings with short prompts. For a public repository, the wizard proposes limiting automatic reviews to `MEMBER` and `COLLABORATOR` authors. It also asks for the optional working directory *(call 8)*, and offers the current directory when it is a checkout of that repository.

The configuration file is the way to change anything the wizard does not ask. Non-interactive setup does not configure watching.

### The list

`reviewonator inbox [owner/repo] [--json]` prints the groups for:

- the given repository;
- otherwise the repository of the current directory;
- otherwise every watched repository.

Each row shows the number, title, and author. The last column holds the resurface reason or the state of an automatic review: queued, reviewing, or ready. An empty group shows "none". `--json` prints the same data for the skill.

`/my-reviews` and `/my-rr` run `reviewonator inbox --json` and render the groups as boxed tables, with a one-line summary of each pull request written by the agent. The table rules of today's `my-reviews` stay: short cells, an empty group still gets its table, and any hotfix-like group comes first. The skill then offers to review one of them now, at most four options in group order, and follows the `reviewonator` skill for the chosen one *(call 1)*. When an automatic review of that pull request is already ready, it opens that page instead of starting another review.

### Watching

`/my-reviews watch` starts `reviewonator watch --events` under Claude Code's Monitor tool and tells the user how to stop it *(call 2)*. The binary checks every `pollMinutes` (default 5) and stays silent while nothing needs Claude, so no model turns run between events. It:

- fetches the pull requests;
- applies the rules and the resurface check;
- shows dialogs and reminders;
- tracks automatic reviews.

Only one watcher runs at a time; a second `watch` exits with a message. Watching ends when the session ends or the user stops it. Review agents still running in that session end with it.

When an automatic review should start, the binary prints one JSON line, for example:

```json
{"event":"review","url":"https://github.com/unicef/hope/pull/1644","mode":"full","contextDir":"/Users/me/Projects/hope"}
```

The skill then spawns a background subagent *(call 3)*. The subagent follows the `reviewonator` skill for that URL and mode, and reads the repository's instructions from `contextDir` *(call 8)*. The watching session says in one line which review it started, and nothing else.

On Linux, and on an installation without Claude Code, `watch` prints that it needs macOS and Claude Code. `inbox` works everywhere.

### Dialogs and reminders

A dialog appears when a pull request first enters a group with `notify: dialog`, and again every `remindEveryMinutes` while it is still waiting. Pull requests that are due at the same time share one dialog per group. The dialog lists them as `#number title — author` and offers:

- **Open**: opens the pull request on GitHub, or the Reviewonator page when its automatic review is ready;
- **Review**: starts the review now, as an automatic review that ignores the debounce;
- **Later**: closes the dialog.

With several pull requests, **Open** and **Review** become one **Choose…** button. It opens a picker, then asks which action to take for the picked pull request *(call 10)*. A review started from a dialog waits in the queue when `maxConcurrentReviews` (default 1, *call 7*) reviews are already running.

A dialog closes itself after 2 minutes. While one is open, no other dialog appears, so unanswered dialogs never pile up. The text is passed to `osascript` as arguments, never pasted into the script, because titles come from pull request authors.

### Automatic reviews

The binary starts an automatic review for a pull request when all of these hold:

- the pull request is in a group with `autoReview`;
- its head has not changed for `debounceMinutes`;
- no automatic review is running for it, and the user has no live session for it;
- fewer than `maxConcurrentReviews` reviews are running.

An automatic review starts at most once per pull request and head commit. A pull request that resurfaces later may start a new one if its group allows it. Pull requests that were already open at the first check do not start automatic reviews *(call 12)*.

The agent starts Reviewonator with `--watched`, and that process finds the watcher's record for that pull request; without a running record, or one failed because the agent was late, it refuses to start. When `openBrowser` is false, it does not open the browser. The watcher follows only sessions started with `--watched`; a live session the user started holds automatic reviews of its pull request back, but the watcher never adopts, cancels, or notifies it. Without `--watched`, Reviewonator opens the browser as it always did. The review is ready:

- in full mode, when its live state file exists, because the agent starts the page only after the whole review;
- in early mode, when the final delivery has arrived.

The binary then shows a dialog "Review of #number is ready" with **Open** and **Later**. With `openBrowser`, the page opens as it does today.

What happens to a review agent after its review is ready is described in **The life of a review agent** below.

### State

`watch/state.json` in the state directory keeps, per pull request:

- the head commit and when the watcher first saw it, for the debounce;
- when each group's dialog was last shown;
- the automatic review's record: head commit, status, and the Reviewonator URL once it is ready.

It also keeps the pull requests found at the first check. Deleting the file resets the first check too, so nothing already open is reviewed automatically.

## The life of a review agent (decided with the user)

A ready review agent stays in the skill's `wait` loop until the user publishes or cancels. Meanwhile it blocks a manual `/rr` of that pull request and `reviewonator update`, and every `wait` that ends at the Bash tool's time limit costs a model turn. So:

- **Limit:** only reviews in progress count toward `maxConcurrentReviews`. A ready review does not.
- **Touched:** the session records the first time the page loads the session, and the first time the user does anything the server sees: a comment, an edit, a deletion, a viewed file, or a send. Include and reject decisions live only in the browser until a send, so opening the page already counts as touching the review. The watcher reads this through a new agent status endpoint with the session token from the live state file, so the watcher itself never counts as opening the page.
- **Head moves:**
  - If the user has not touched the review, the watcher cancels the session through the same cancel the page uses. The agent's `wait` returns `cancelled` and the agent ends. A new automatic review starts for the new head after the debounce, if the group allows it.
  - If the user has touched it, the session stays. The watcher tells the session the new head, and the page shows a notice that new commits arrived after this review, so publishing will fail as stale.
- **Expiry:** a ready review the user has not touched for `readyExpiresHours` (global setting, default 24) is cancelled the same way.
- **Turns while waiting:** the prompt the watching session gives a review agent asks it to run every `reviewonator wait` with the Bash tool's longest timeout. The `reviewonator` skill itself does not change.

## Permissions of review agents (ruling)

Whether a background subagent can ask the user for a permission depends on the Claude Code version. Recent reports say gated tool calls are denied without a prompt. Automatic reviews therefore work only with pre-approved permissions:

- `reviewonator watch setup` lists the Claude Code allow rules an automatic review needs. They cover `gh` reads, `git` for the clone, `reviewonator`, and file access to the state directory. After an explicit yes, it adds the missing ones to `~/.claude/settings.json`. It never adds a rule silently, and it never adds `Bash(gh:*)` or bypass modes.
- `/my-reviews watch` checks those rules when it starts. It names any that are missing, and runs without automatic reviews until they are added.
- When a review agent is denied a tool anyway, it stops and reports. The watcher shows a dialog that the automatic review of #number needs the user, with **Review with /rr**, which copies `/rr <PR_URL>` to the clipboard, and **Later**.

## Architecture notes

- **GitHub data.** One GraphQL query per repository per check fetches the open pull requests with the fields filters need, the requested reviewers and teams, and the user's reviews. The resurface check makes extra calls only for pull requests the user reviewed whose head has moved. All calls go through `gh` and `CommandRunner`. Nothing here writes to GitHub.
- **Configuration.** The configuration becomes `version: 2` with an optional `watch` block. It holds `pollMinutes`, `maxConcurrentReviews`, `readyExpiresHours`, and `repositories` keyed by `owner/repo`. Each repository has `workingDirectory`, `ignore`, `rules`, and `resurface`. A `version: 1` file still loads and is written back as version 2.
- **Rules engine.** These are pure functions of the fetched data, the state, and the clock:
  - matching and grouping;
  - the resurface decision;
  - the debounce, reminders, and the first-check record;
  - scheduling automatic reviews.
- **Skills.**
  - `skills/my-reviews/SKILL.md` is the new skill.
  - `skills/my-rr/SKILL.md` is an alias that reads it, the way `skills/rr/SKILL.md` reads `reviewonator`.
  - Both are embedded, installed, synced, and uninstalled like the existing skills, for the Claude Code target only *(call 13)*.
  - The `reviewonator` and `rr` skills do not change.

Example for hope, reproducing today's `my-reviews`:

```json
"unicef/hope": {
  "ignore": [{ "base": "^(develop|staging|master)$", "head": "^(develop|staging|master)([-_/].*)?$" }],
  "rules": [
    { "name": "Hotfix on master", "match": { "base": "^master$" },
      "notify": "dialog", "remindEveryMinutes": 5, "doneWhen": "approved", "autoReview": false },
    { "name": "Awaiting your review", "match": { "requested": "me-or-team" },
      "notify": "dialog", "remindEveryMinutes": 60, "autoReview": false },
    { "name": "No reviewer requested", "match": { "requested": "nobody" },
      "notify": "dialog", "remindEveryMinutes": 60, "autoReview": false }
  ],
  "resurface": { "notify": "dialog", "remindEveryMinutes": 60, "autoReview": false }
}
```

## Security

- Nothing here publishes. Publishing still needs the confirmation in the Reviewonator page.
- A review agent reads text written by the pull request author, with the user's `gh` login and shell. It works only with the allow rules the user approved in the wizard (see **Permissions of review agents**). Reviewonator never asks for skipped permissions, bypass modes, or `Bash(gh:*)`. The documentation warns that an allow rule such as `Bash(gh:*)` lets an instruction hidden in a pull request write to GitHub.
- Repository instructions come from merged code, never from the pull request's head *(call 8)*. The pull request could otherwise rewrite the review rules or add hooks.
- For public repositories, the wizard proposes limiting automatic reviews to members and collaborators.

## To verify before building

These are assumptions about Claude Code 2.1.332 and macOS that the plan must check first:

1. A skill can start `reviewonator watch --events` under the Monitor tool, and the session wakes only when the binary prints a line. The Monitor tool's own description says each monitor expires after at most 30 minutes and must be re-armed. Re-arming costs one model turn per 30 quiet minutes, so the skill re-arms it on expiry, and the binary keeps its state across restarts.
2. A background subagent can follow the whole `reviewonator` skill for hours: it starts Reviewonator in the background and runs `wait`/`respond` rounds. Meanwhile the watching session keeps monitoring and can spawn more agents.
3. Which permission rules a review agent actually needs, measured on a real automatic review of a test pull request.
4. A subagent waiting in `wait` with the longest Bash timeout takes a model turn at most once per timeout.

If 1 or 2 is false, the user must be asked again.

## Goals, non-goals, anti-goals

Goals:

- Everything hope's `my-reviews` and the list mode of hope's `rr` do, for any repository and workflow, set up by a wizard.
- No model turns while nothing needs the user.
- An automatic review that is ready when the user comes to it.

Non-goals:

- Linux, Windows, and Codex for watching and automatic reviews.
- Other notification channels such as Slack, email, or push.
- A system daemon that watches while no Claude Code session is open.
- A web page listing pull requests.
- Reviewing only the changes since the user's last review.
- Quiet hours.
- Assigning or requesting reviewers on GitHub.
- Changes to the `reviewonator` and `rr` skills.

Anti-goals:

- Anything that publishes, approves, comments, or changes GitHub without the user.
- The browser opening by itself unless the rule says so.
- Running code from the pull request.
- A model running on a timer.

## Hope after this change

Hope's project skills `my-reviews` and `rr` have the same names as Reviewonator's `my-reviews` and `rr`, so in hope one hides the other. Once this ships, hope's two skills can be removed. The one thing hope's `rr` adds is reading the Azure Boards ticket. That instruction belongs in hope's `review` skill or `CLAUDE.md`, which the `reviewonator` skill already reads.

## Tests

- **Rules engine:** every filter field, `except`, `ignore`, first match wins, own pull requests, and drafts.
- **Resurface:** the self-test cases of `list-my-reviews.sh` as unit tests, plus GitHub fixture cases.
- **Watcher**, with a fake clock and a fake runner:
  - the dialog on first appearance, reminders, and the dialog lock;
  - `doneWhen` and the debounce;
  - the concurrency limit and the queue;
  - one automatic review per head and the first-check record;
  - the ready dialog, and an existing live session;
  - the JSON event lines.
- **GitHub:** the fake `gh` fixture gains GraphQL responses, and the real `GitHubClient` code runs against it.
- **Wizard:** the scripted prompter against fixture repositories with gitflow, trunk-based, and label-based hotfix workflows.
- **Configuration:** loading version 1, writing version 2, and invalid rules.
- **Install:** `my-reviews` and `my-rr` are installed, synced, and uninstalled for Claude Code and never for Codex.
- **Skill text:** the sentences of the new skills.

## Documentation

- README: a new "My reviews" section.
- `docs/features.md`.
- `CLAUDE.md`: architecture notes.
- CHANGELOG.
