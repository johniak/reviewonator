# Changelog

Each release's notes on GitHub come from its section below. Releases before 0.11.0 are listed on the [releases page](https://github.com/johniak/reviewonator/releases).

## Unreleased

### Added

- **My reviews.** `/my-reviews` (and the short `/my-rr`) lists the pull requests that need your review, grouped by rules you choose, and `reviewonator inbox` shows the same list in a terminal. `reviewonator watch setup` proposes the groups for a repository from its branches, labels, and recent pull requests; `reviewonator setup` offers it too.
- `/my-reviews watch` keeps watching from your Claude Code session. It shows a macOS dialog when a pull request needs you, can remind you again, and can start a review in the background. That review starts Reviewonator with `--watched`; a review you start yourself opens the browser as always, and the watcher never cancels it. It works on macOS with Claude Code only and never writes to GitHub.
- Automatic reviews need Claude Code allow rules such as `Bash(gh api:*)`, read access to the repository, and write access to the review's own work directory only. The wizard adds them to your settings only after an explicit yes and warns that they apply to every Claude Code session and that `gh api`, which a review needs to read review threads, can also write to GitHub or post any file from your disk.
- Homebrew and install-script users get the new skills on the next `reviewonator update` or the next review command.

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
