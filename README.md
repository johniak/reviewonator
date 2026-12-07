<div align="center">
  <img src="docs/assets/logo-cream.png" width="120" height="120" alt="Reviewonator logo">
  <h1>Reviewonator</h1>
  <p><strong>AI review, human decision.</strong></p>

  [![CI](https://github.com/johniak/reviewonator/actions/workflows/ci.yml/badge.svg)](https://github.com/johniak/reviewonator/actions/workflows/ci.yml)
  [![GitHub release](https://img.shields.io/github/v/release/johniak/reviewonator)](https://github.com/johniak/reviewonator/releases)
  [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
</div>

Reviewonator turns an AI-generated pull request review into a focused, local review workspace. Inspect every finding in its diff context, revise the proposed wording, choose what to include, and publish only after an explicit confirmation.

Reviewonator supports Claude Code and Codex through one shared review workflow. It reviews GitHub pull requests and [GitLab merge requests](#gitlab-merge-requests).

<p align="center">
  <img src="docs/assets/reviewonator-diff.png" width="1280" alt="Reviewonator review workspace showing About this PR, changed code, a private discussion, and inline findings">
</p>

**[Watch Reviewonator play a review in your browser](https://johniak.github.io/reviewonator/)**: the real workspace on a sample pull request, with nothing to install and nothing sent anywhere.

See the [feature guide](docs/features.md) for a visual walkthrough of the review workspace, comment decisions, pull request discussion, and safe publishing flow.

## Why Reviewonator?

- Start from **About this PR**: a short private note on what the change really does, written from the ticket and the code rather than the author's description, with the authors of the pull request, its commits, and the ticket.
- Start reading at once in early mode: the diff opens right away and the AI findings follow when the agent finishes.
- Review findings appear next to the exact changed lines, with clearly visible severity levels.
- Read existing conversation comments, submitted reviews, and inline review comments without leaving the diff workspace.
- Browse one file at a time or scroll through all changed files.
- Switch between unified and side-by-side diffs.
- Choose the **Paper Copper** or **Slate** theme, light or dark. Reviewonator remembers it and your diff layout for the next review.
- Expand context beyond the patch without exposing a GitHub token to the browser.
- Review against your project's own rules: add a `review` skill to the repository and every review follows it.
- Keep private reviewer explanations separate from comments sent to the pull request.
- Read comments, explanations, and replies rendered as Markdown, with GitHub suggestion blocks labelled **Suggested change**.
- Discuss any proposed finding with the AI agent live and send a reply directly from its card.
- Write your own comments on any diff line next to the agent's findings.
- Mark files **Viewed**, in sync with GitHub, so the ones you understood collapse out of the way.
- Edit, include, or exclude each inline and general comment. Nothing is included by default.
- Preview the complete GitHub review before choosing **Comment**, **Approve**, or **Request changes**.
- Cancel safely: Reviewonator never publishes automatically.

## How it works

1. The installed Claude Code or Codex skill reads the pull request through `reviewonator`, reviews it, and writes a validated JSON document.
2. The `reviewonator` executable retrieves pull request data through your authenticated GitHub CLI session, or through the GitLab CLI for a merge request.
3. A local loopback-only web application opens in your browser. In [early mode](#review-modes) it opens before the agent has finished, and the agent's note and findings arrive when they are ready.
4. You inspect and edit the proposed review.
5. Reviewonator publishes only the selected content after an explicit confirmation.

Your GitHub or GitLab credentials remain in the CLI process. They are never embedded in the page or written to the review JSON.

## Requirements

- macOS or Linux on x64 or ARM64
- [GitHub CLI](https://cli.github.com/) installed and authenticated with `gh auth login`
- For GitLab merge requests: [GitLab CLI](https://gitlab.com/gitlab-org/cli) installed and authenticated with `glab auth login`
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code/overview), Codex, or both
- Access to the pull request you want to review

[Bun](https://bun.sh/) is required only when building from source.

## Install

### Homebrew

```sh
brew trust johniak/tap
brew install johniak/tap/reviewonator
"$(brew --prefix)/bin/reviewonator" setup
```

Recent Homebrew versions load formulas only from taps you trust, so the first line trusts the Reviewonator tap. Homebrew installs the executable and the GitHub CLI. Setup then installs the agent skill. The full path runs the Homebrew executable even when an older `reviewonator` comes first on your `PATH`. Setup removes the executable that the install script installed and asks before removing any other `reviewonator`.

### Install script

Without Homebrew, run the install script with `curl` or `wget`. No clone is needed:

```sh
sh -c "$(curl -fsSL https://github.com/johniak/reviewonator/releases/latest/download/install.sh)"
```

```sh
sh -c "$(wget -qO- https://github.com/johniak/reviewonator/releases/latest/download/install.sh)"
```

The script downloads the latest release for your platform, verifies its SHA-256 checksum, installs the executable in `~/.local/bin/reviewonator`, and runs `reviewonator setup`. Make sure `~/.local/bin` is on your `PATH`, or pass `--bin-dir DIR`.

If Reviewonator is installed with Homebrew, the script removes that installation once the download is verified. Before it replaces a `reviewonator` that it did not install, the script asks for confirmation; `--force` replaces it without asking.

### Setup

`reviewonator setup` first requires an explicit multi-select choice for Claude Code, Codex, or both. It never chooses an agent integration silently. It then asks which language the agent should use for published review comments and for private reviewer notes. Both language choices default to English. Last, it asks for the default [review mode](#review-modes), full or early; full is the default. It installs:

- the Claude Code skill in `~/.claude/skills/reviewonator`, when selected;
- the Codex skill in `~/.agents/skills/reviewonator`, when selected;
- the `rr` alias next to each selected skill; `/rr` and `$rr` start the same review as `/reviewonator` and `$reviewonator`.

If you already have your own `rr` skill, setup keeps it and skips the alias.

Your choices are saved in `~/.config/reviewonator/config.json`. Updates never ask for your targets or languages again. An update asks once for the default review mode when your saved choices do not have one yet. If it cannot ask, the mode stays full and setup prints how to choose it. Run `reviewonator setup --reconfigure` to change your choices.

Non-interactive installation must provide `--targets` or `REVIEWONATOR_TARGETS`; setup never guesses. `--targets` accepts `claude`, `codex`, or a comma-separated selection. `--targets` is the complete selection: setup removes the managed skill of any agent you leave out. `REVIEWONATOR_COMMENT_LANGUAGE`, `REVIEWONATOR_REVIEWER_LANGUAGE`, and `REVIEWONATOR_MODE` (`full` or `early`, also `--mode`) provide the remaining non-interactive configuration. Custom skill locations are supported with `--claude-skill-dir` and `--codex-skill-dir`. The install script passes these options to setup:

```sh
sh -c "$(curl -fsSL https://github.com/johniak/reviewonator/releases/latest/download/install.sh)" "" --targets claude,codex \
  --comment-language English \
  --reviewer-language English
```

To install from a source checkout instead:

```sh
bun install --frozen-lockfile
bun run build
./scripts/install.sh --local
```

Reviewonator uses ownership markers and refuses to overwrite or remove files it does not manage.

### Codex and GitHub authentication

On macOS, Codex's sandbox may be unable to read the GitHub CLI token stored in Keychain even though `gh auth status` succeeds in your normal terminal. The Reviewonator skill never calls `gh` itself; it handles this by requesting permission to run the `reviewonator` commands outside the sandbox. Approve only the narrowly scoped commands shown by Codex. This permission lets the process use your existing `gh` login; it does not publish a review. Publication still requires separate, explicit confirmation in the Reviewonator UI.

Do not work around the sandbox by copying the GitHub token into a prompt, configuration file, `GH_TOKEN`, or `GITHUB_TOKEN`.

## Use

Invoke the installed skill with a pull request URL.

In Claude Code:

```text
/reviewonator https://github.com/owner/repository/pull/123
```

In Codex:

```text
$reviewonator https://github.com/owner/repository/pull/123
```

The shorter `rr` alias runs the same skill: `/rr https://github.com/owner/repository/pull/123` in Claude Code or `$rr https://github.com/owner/repository/pull/123` in Codex.

> [!TIP]
> Add a `review` skill to your repository to make every review follow your project's own rules. See [Project review rules](#project-review-rules).

### GitLab merge requests

Pass a merge request URL instead of a pull request URL. The skill, the commands, and the workspace are the same:

```text
/reviewonator https://gitlab.com/group/project/-/merge_requests/123
```

Reviewonator reaches GitLab only through the GitLab CLI, `glab`, with the login you already have there. A server of your own is recognized by its merge request URL; log in to it with `glab auth login --hostname <host>`. For a server on a port of its own, `glab` keeps the port in its settings: add `--api-host <host>:<port>` to that login.

What is different on GitLab:

- GitLab has no **Viewed** flag that Reviewonator can read or set, so the workspace hides the Viewed checkboxes.
- Publishing needs GitLab 19.2 or newer. Reviewonator saves the selected comments as your draft comments and publishes them with the summary as one review. It refuses to publish while you have other unpublished draft comments on that merge request, because GitLab would publish them too.
- **Approve** publishes the review and then approves the reviewed commit. **Request changes** sets your review state; GitLab records it only for someone who may approve the merge request. When GitLab does less than you asked for, the final screen says so.
- GitLab keeps one decision per reviewer. A **Comment** review therefore withdraws a change request you made earlier, and the publish dialog says so before you confirm.
- A review never runs a GitLab quick action: a line that starts with a command such as `/approve` is published as plain text.
- A token in the environment, such as `GITLAB_TOKEN`, is used only for your default server: the one in `GITLAB_HOST`, or gitlab.com. For every other server Reviewonator runs `glab` without it, so a link to a server you never logged in to cannot receive your token.
- The Homebrew formula and `reviewonator update` still use the GitHub CLI, because Reviewonator's own releases live on GitHub.

### Review modes

Reviewonator has two review modes:

- **Full**: the agent reviews the whole pull request first, and Reviewonator opens when every finding is ready.
- **Early**: Reviewonator opens right away with the diff. **About this PR** appears after a moment and the AI findings when the agent finishes. Meanwhile you can read the code and write your own comments; questions to the AI wait until it finishes, and so does publishing.

Setup asks for your default mode. Run `reviewonator setup --reconfigure` to change the default review mode. To pick a mode for one review, add `full` or `early` after the URL:

```text
/reviewonator https://github.com/owner/repository/pull/123 early
```

The agent's review is just as thorough in both modes. See the [feature guide](docs/features.md#start-reading-before-the-ai-finishes) for what you see during an early review.

### In the workspace

The live Reviewonator workspace opens once for the whole review. In the application:

1. Read **About this PR** above the diff to see what the change is for.
2. Read the private reviewer explanation for each finding.
3. Edit the public comment with the pencil on its card if needed.
4. Select only the findings and comments you want to publish.
5. Open the publish preview, choose the GitHub review event, and optionally write a review summary.
6. Confirm the exact payload.

Click **+** beside a diff line, write your comment, and choose **Add comment** to put it straight into the review, or **Send to AI** to have the agent check it first. Your own comments are marked **You**, start pending like every finding, and the agent never changes them or your edits unless you discuss that comment with it.

You can start a private live discussion either on an AI finding or on any diff line. The open workspace sends your message to the agent, shows its answer in place, and stays open for follow-up rounds. In early mode, your messages wait until the agent's findings arrive. These discussions are never published directly to GitHub.

The review summary is optional for every event, including **Approve** and **Request changes**.

## Project review rules

The agent reviews every pull request against the rules of its repository. Before it writes any finding, it reads:

- `CLAUDE.md`, `AGENTS.md`, and the nested instruction files closest to each changed file;
- a project review skill in `.claude/skills/review/SKILL.md` (Claude Code) or `.agents/skills/review/SKILL.md` (Codex), when the repository has one.

### Add a project review skill

The project review skill is where review-only requirements belong, for example "every behavior change needs a test" or "use only functional pytest tests". Create `.claude/skills/review/SKILL.md` for Claude Code or `.agents/skills/review/SKILL.md` for Codex:

```markdown
---
name: review
description: Project-specific pull request review rules.
---

- Every behavior change is covered by tests.
- Use only functional pytest tests; do not mock the database.
```

Its process, checklist, and standards are authoritative: the agent turns every applicable rule into a checklist for the changed files and reports a confirmed violation as a finding. Reviewonator decides only the output format, the review workspace, and publishing.

You do not need to invoke it: run `/reviewonator` or `/rr` as usual and the agent reads it. The skill lives in your repository, so Reviewonator updates never touch these files.

## Update and uninstall

Update to the latest release with:

```sh
reviewonator update
```

For a Homebrew installation this runs `brew update` and then `brew upgrade reviewonator`, so a new release is found even when Homebrew has not refreshed the tap yet; otherwise Reviewonator downloads the latest release, verifies its checksum, and replaces itself. Either way, the installed skills are refreshed with your saved languages and review mode. An update waits until an open live review has finished; `--force` overrides this and, for an install-script installation, also reinstalls or downgrades to the latest release. Running the install script again works too.

When a newer release exists, the review page shows a small notice with the update command. Set `REVIEWONATOR_NO_UPDATE_CHECK=1` to turn the check off.

Check the installed version with:

```sh
reviewonator --version
```

Remove one or both agent integrations with:

```sh
reviewonator uninstall
reviewonator uninstall --targets codex
```

The executable remains installed while another managed integration still uses it. A Homebrew installation is then removed with `brew uninstall reviewonator`.

## Development

```sh
bun install --frozen-lockfile
bun run dev -- https://github.com/owner/repository/pull/123 --review-file path/to/review.json
```

For a live development session, add `--live`. Agent-side development commands can then wait for work and return an updated review without reopening the browser:

```sh
bun run dev -- https://github.com/owner/repository/pull/123 --review-file path/to/review.json --live
reviewonator wait https://github.com/owner/repository/pull/123
reviewonator respond https://github.com/owner/repository/pull/123 --review-file path/to/updated-review.json
```

For an early session, start with `--early` and a review file without findings, then deliver the agent's work before the first `wait`:

```sh
bun run dev -- https://github.com/owner/repository/pull/123 --review-file path/to/start.json --early
reviewonator deliver https://github.com/owner/repository/pull/123 --review-file path/to/briefing.json
reviewonator deliver https://github.com/owner/repository/pull/123 --review-file path/to/review.json --final
```

The agent gets the pull request through these commands, so the skill never calls the host's own CLI. None of them writes to the host, and only `pr clone` writes on your machine:

```sh
reviewonator pr view https://github.com/owner/repository/pull/123        # metadata, state, labels, commits, files, linked issues
reviewonator pr diff https://github.com/owner/repository/pull/123        # the final combined diff
reviewonator pr discussion https://github.com/owner/repository/pull/123  # comments, reviews, inline threads
reviewonator pr checks https://github.com/owner/repository/pull/123      # CI checks and their state
reviewonator pr file https://github.com/owner/repository/pull/123 src/app.ts --base  # one file at the head, or at the merge base
reviewonator pr clone https://github.com/owner/repository/pull/123 path/to/new-directory  # a clone with the head checked out
reviewonator issue view https://github.com/owner/repository/issues/45    # a linked issue
```

A command the host cannot serve prints `{"status": "unsupported"}` with the host's name and still exits with 0, so the agent goes on without it. `pr view` lists such commands in `unsupported`.

Useful commands:

```sh
bun run typecheck   # TypeScript validation
bun run test        # Production web build and full test suite
bun run build       # Single-file web app and native executable
bun run check       # Typecheck, tests, and production build
```

Tests exercise domain validation, GitHub integration boundaries, the HTTP server, browser behavior, the CLI, installation, and release packaging. Please do not replace real behavior with mocks unless an integration cannot be exercised practically.

## Release process

1. Update the version in `package.json`.
2. Add a `## <version> - <date>` section to [CHANGELOG.md](CHANGELOG.md).
3. Ensure `bun run check` passes.
4. Create and push a tag such as `v0.1.0`.

The GitHub release notes come from that CHANGELOG.md section, and the release fails when it is missing. The release workflow builds binaries for macOS and Linux on x64 and ARM64, packages the skill and license notices, creates SHA-256 checksums, and publishes a GitHub Release with `install.sh`. It then updates the formula in [johniak/homebrew-tap](https://github.com/johniak/homebrew-tap), which requires the `HOMEBREW_TAP_TOKEN` repository secret: a fine-grained token with contents write access to the tap.

## Project status

Reviewonator is an early-stage project. Its review workflow and JSON contract may evolve before version 1.0. Claude Code and Codex are supported today.

## Contributing and security

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.

Please report vulnerabilities privately according to [SECURITY.md](SECURITY.md), not through a public issue.

## License

Reviewonator is available under the [MIT License](LICENSE). Third-party attribution is documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
