---
name: my-reviews
description: Use when the user invokes /my-reviews or asks which pull requests need their review. Lists the pull requests that need your review, grouped by your Reviewonator rules, and with the argument watch keeps watching and starts background reviews.
---

# My reviews

Reviewonator decides which pull requests need the user. This skill shows them and runs the watcher. It never writes to GitHub.

Arguments: none shows the list, `watch` keeps watching, `setup` is described below, and `owner/repo` limits the list to one repository. Write every message to the user in the language the user writes in; keep pull request titles verbatim.

## The list

Run reviewonator inbox --json and render every group as its own boxed Markdown table, even when it is empty. Add `owner/repo` after `inbox` when the user gave one. The output is a JSON array with one entry per repository: `{ repo, configured, groups: [{ name, resurface, settings, items }] }`. Each item has `number`, `title`, `url`, `author`, `authorAssociation`, `body`, `headSha`, and optionally `reason`, `review` and `reviewPage`.

- Put the repository and the group name above each table. Columns: number, title, author, summary, and `reason` only for a group with `resurface: true`. Add a status column only when some item has `review`.
- Keep every cell short: the summary is one sentence of at most 12 words. Write it from the item's `body` and `title`, and show the title itself verbatim.
- An empty group still gets its table, with one row saying `Nothing here`.

Then offer at most four pull requests to review now, in group order, and follow the reviewonator skill for the chosen one. Pass the mode word `full` or `early` only when the user asks for one. When a pull request's automatic review is ready, open its Reviewonator page instead of starting another review. Run `open <reviewPage>` for an item that has a `reviewPage`.

## Setup

`reviewonator watch setup` is interactive and needs a terminal. When the user passes `setup`, or asks to change what is watched, tell them to run `! reviewonator watch setup` themselves; never run it yourself.

## Watching

For watch, start reviewonator watch --events with the Monitor tool, using the longest timeout, and start it again whenever it expires. The watcher prints one JSON line per event on stdout; diagnostics go to stderr. Show the list once before the first line arrives. Do not print the tables again on every check.

- For each line with "event":"review", spawn one background agent that follows the reviewonator skill for that URL and mode, reads the repository's instructions from contextDir, and keeps every temporary file in workDir. The line is `{"event":"review","url","mode","contextDir","workDir"}`. Put all of this in the agent's prompt:
  - the pull request `url` and the `mode` word to pass to the reviewonator skill;
  - `contextDir` is only for reading the repository's instructions (CLAUDE.md, AGENTS.md and the like); never modify contextDir;
  - `workDir` holds the review JSON and every temporary file;
  - Tell the review agent to run every reviewonator wait with the Bash tool's longest timeout.
  - If the review agent cannot finish because a tool was denied, run reviewonator watch report <PR_URL> --failed "<reason>". Give the agent this instruction too, so it runs that command itself with the real URL and the denied tool as the reason.
- For each line with "event":"notice", show its text to the user once.
- If the Monitor reports that another watcher is running (`Another reviewonator watch is running (pid N)…`), tell the user once and do not retry.

Never add allow rules, never ask for a bypass permission mode and never run gh commands that write. A review that needs a permission the agent lacks is reported with `watch report … --failed`, and the user decides.
