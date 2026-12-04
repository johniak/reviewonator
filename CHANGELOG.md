# Changelog

Each release's notes on GitHub come from its section below. Releases before 0.11.0 are listed on the [releases page](https://github.com/johniak/reviewonator/releases).

## 0.15.2 - 2026-12-04

### Changed

- When GitLab refuses a request for its limit of requests, Reviewonator waits a minute and goes on by itself instead of failing with `HTTP 429`. gitlab.com takes 100 requests a minute from a user on the Free plan, which a long review, or one published right after reading many files, can reach. While a review is being published, the dialog says that Reviewonator is waiting.
- The Publish button shows a turning icon and keeps its colour while the review is on its way, so a host that takes a few seconds no longer looks stuck.
- Publishing a review to GitLab is several times faster. The checks before publishing run at the same time and the comments are saved ten at a time, so GitLab may list the comments of one review in another order than the review has them: the order within each ten is not kept.
- Reviewonator's `glab` commands no longer send glab's usage report to GitLab. glab waits for that report after every command, which added about half a second to each of the dozens of commands of a review, so loading a merge request is faster too. Your own `glab` commands are not affected.

## 0.15.1 - 2026-12-04

### Changed

- The left sidebar has two tabs, so a long file list no longer pushes **My comments** and **Review findings** out of view. **Comments** holds your comments and the findings, and **Files** holds the changed files and the commits, which start folded. A list that does not fit scrolls on its own and ends in the middle of a row, so you can see that it scrolls.
- Each file in the sidebar shows how many findings it has, in the colour of the most severe one, and a list of eight or more files can be narrowed to the files with findings. **Review findings** counts how many are pending, included, and rejected.

## 0.15.0 - 2026-12-01

### Added

- Reviewonator reviews GitLab merge requests, on gitlab.com and on a server of your own, through the GitLab CLI (`glab`), which must be installed and logged in with `glab auth login`. Give the skill a merge request URL: the workflow, the commands, and the workspace are the same as for a GitHub pull request. Publishing needs GitLab 19.2 or newer, and the workspace has no **Viewed** checkboxes there because GitLab has no such flag.
- When the host records less than you asked for, such as a comment instead of a change request, the final screen says so and stays open.

### Changed

- The review agent reads the pull request through Reviewonator itself, with `reviewonator pr view`, `pr diff`, `pr discussion`, and `issue view`, so the skill no longer runs `gh` commands. Claude Code now asks for permission to run `reviewonator` commands instead of `gh` commands, and in Codex you approve only `reviewonator` commands. Reviewonator itself still needs the GitHub CLI installed and logged in.
- The agent can also read CI checks with `reviewonator pr checks`, read one file at the head or at the merge base with `reviewonator pr file`, and clone the pull request with `reviewonator pr clone`.
- A command the pull request's host cannot serve answers `unsupported` instead of failing, and the page hides what the host cannot do, such as the **Viewed** checkbox.
- The agent sees whether each inline review thread is resolved or outdated, and which comment a reply answers.

### Fixed

- When the GitHub CLI is not installed, Reviewonator says how to install it instead of `Executable not found`.
- A file whose name has a character outside ASCII, such as `café.txt`, appears under its real name. Its diff opens and a comment on it can be published.

## 0.14.1 - 2026-11-23

### Changed

- **About this PR** is split into short sections with headings in your reviewer-note language, such as the ticket's scope, the changes, gaps against the ticket, or what changed since your earlier review, instead of one block of text.

### Fixed

- In the publish preview, a suggested change sits below the comment text instead of beside it.
- Headings and bulleted or numbered lists in comments and notes are shown as headings and lists, not as plain text.

## 0.14.0 - 2026-11-09

### Added

- **Early review mode.** Reviewonator opens right away with the diff, before the AI has reviewed the pull request. **About this PR** shows a spinner until the AI sends it, and the findings appear at once when the AI finishes. Meanwhile you can read the code and write your own comments; messages to the AI are queued and clearly labelled, and publishing waits until the findings arrive. The review panel shows how long the AI has been reviewing.
- `reviewonator setup` asks for a default review mode, **full** or **early**, and `--mode` or `REVIEWONATOR_MODE` answers it without a prompt. Add `full` or `early` after the pull request URL to pick a mode for one review, for example `/rr <PR_URL> early`.
- **About this PR** names the PR author, the ticket author, and anyone else who wrote commits in the pull request.

### Changed

- The agent keeps the general comment and the review summary for problems with the pull request as a whole, and no longer repeats its inline findings there.

## 0.13.1 - 2026-11-05

### Fixed

- `reviewonator update` gives the new version's setup your terminal, so setup can ask about settings that a new release adds.

## 0.13.0 - 2026-11-04

### Added

- **Settings** (the gear button in the header) lets you pick the colour theme: **Paper Copper**, the default, or **Slate**, with cool grey surfaces, a blue accent, and classic green and red diffs. Each theme previews its light and dark colours, and Reviewonator remembers the choice for the next review.

### Changed

- The copper accent in the dark Paper Copper theme is softer, so primary buttons and links no longer glow.

## 0.12.1 - 2026-11-04

### Fixed

- `reviewonator update` runs `brew update` before `brew upgrade`, so a Homebrew installation finds a new release even when Homebrew has not refreshed the tap yet.

## 0.12.0 - 2026-11-03

### Added

- In every message to the AI agent, **Enter** sends it and **Shift+Enter** starts a new line.
- A reply in your own discussion has its own **Send to AI** button, so it no longer waits for the button in the review panel.
- Comments, private explanations, discussion messages, the review summary, and **About this PR** render Markdown the way GitHub does, including code blocks. A GitHub `suggestion` block is labelled **Suggested change**.

### Fixed

- The Homebrew instructions trust the tap before installing, which recent Homebrew versions require.

## 0.11.0 - 2026-11-03

### Added

- **About this PR**: a private note of at most 100 words, in your reviewer-note language, above the diff. The agent writes it from the ticket and the code that actually changed, not from the author's description, and says where the two differ. Collapse it to one line once you have read it; Reviewonator remembers that for the pull request.
- Write your own comments: click **+** beside any diff line, on either side, and choose **Add comment**. Your comments are marked **You** and are published like any selected finding.
- Edit any comment with the pencil on its card. The agent keeps your wording across rounds unless you discuss that comment with it, and an AI finding you changed is marked **Edited**.
- **Send to AI** on a single comment sends just that comment to the agent; other unsent messages wait for the button in the review panel.
- Reviewonator remembers the colour theme, the single-file or all-files view, and the unified or side-by-side diff between runs.

### Fixed

- Long file names no longer push the change counts out of the file list.
- The row under an inline comment has the same background as the code above it.
