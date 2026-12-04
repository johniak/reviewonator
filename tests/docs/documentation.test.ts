import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { reviewDocumentSchema, validateReviewLocations } from "../../src/domain/review";

const overviewAsset = "docs/assets/reviewonator-overview.png";
const discussionAsset = "docs/assets/pr-discussion.png";
const mainAsset = "docs/assets/reviewonator-diff.png";
const liveDiscussionAsset = "docs/assets/live-finding-discussion.png";

describe("project documentation", () => {
  it("links the README screenshot and feature guide", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain(`src="${mainAsset}"`);
    expect(readme).toContain("[feature guide](docs/features.md)");
  });

  it("documents the main review workflows with screenshots", () => {
    const guide = readFileSync("docs/features.md", "utf8");

    expect(guide).toContain("Nothing is included by default");
    expect(guide).toContain("PR discussion");
    expect(guide).toContain("**About this PR**");
    expect(guide).toContain("Reviewonator names the author of the pull request, everyone else who authored its commits, and the author of the ticket.");
    expect(guide).toContain("**Viewed** is the same per-user flag as on GitHub");
    expect(guide).toContain("The left sidebar has two tabs. **Comments** holds **My comments** and **Review findings**");
    expect(guide).toContain("**Files** holds the changed files and, folded under their count, the commits");
    expect(guide).toContain("A list that does not fit scrolls on its own and ends in the middle of a row, so you can see there is more below");
    expect(guide).toContain("Each file shows how many findings it has, in the colour of the most severe one");
    expect(guide).toContain("Comment**, **Approve**, or **Request changes");
    expect(guide).toContain("assets/pr-discussion.png");
    expect(guide).toContain("assets/reviewonator-overview.png");
    expect(guide).toContain("The workspace stays open while you talk to the agent");
    expect(guide).toContain("AI working");
    expect(guide).toContain("Each proposed finding also supports a private live discussion");
    expect(guide).toContain("Use **Send to AI** on the finding card");
    expect(guide).toContain("Use **Send to AI** on your comment to send just that comment");
    expect(guide).toContain("In every message to the agent, **Enter** sends it and **Shift+Enter** starts a new line.");
    expect(guide).toContain("Comments, private explanations, and replies render Markdown the way GitHub does, including code blocks");
    expect(guide).toContain("assets/live-finding-discussion.png");
    expect(guide).toContain("assets/reviewonator-diff.png");
  });

  it("documents the live wait and respond workflow", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain("reviewonator wait https://github.com/owner/repository/pull/123");
    expect(readme).toContain("reviewonator respond https://github.com/owner/repository/pull/123");
    expect(readme).toContain("stays open for follow-up rounds");
  });

  it("documents reviewing a GitLab merge request and what GitLab does differently", () => {
    const readme = readFileSync("README.md", "utf8");
    const guide = readFileSync("docs/features.md", "utf8");

    expect(readme).toContain("It reviews GitHub pull requests and [GitLab merge requests](#gitlab-merge-requests).");
    expect(readme).toContain("### GitLab merge requests");
    expect(readme).toContain("/reviewonator https://gitlab.com/group/project/-/merge_requests/123");
    expect(readme).toContain("For GitLab merge requests: [GitLab CLI](https://gitlab.com/gitlab-org/cli) installed and authenticated with `glab auth login`");
    expect(readme).toContain("Reviewonator reaches GitLab only through the GitLab CLI, `glab`, with the login you already have there.");
    expect(readme).toContain("log in to it with `glab auth login --hostname <host>`");
    for (const document of [readme, guide]) {
      expect(document).toContain("Publishing needs GitLab 19.2 or newer.");
      expect(document).toContain("because GitLab would publish them too.");
      expect(document).toContain("line that starts with a command such as `/approve` is published as plain text.");
    }
    expect(readme).toContain("GitLab has no **Viewed** flag that Reviewonator can read or set, so the workspace hides the Viewed checkboxes.");
    expect(readme).toContain("GitLab records it only for someone who may approve the merge request. When GitLab does less than you asked for, the final screen says so.");
    expect(readme).toContain("A **Comment** review therefore withdraws a change request you made earlier, and the publish dialog says so before you confirm.");
    expect(readme).toContain("For a server on a port of its own, `glab` keeps the port in its settings: add `--api-host <host>:<port>` to that login.");
    expect(readme).toContain("The Homebrew formula and `reviewonator update` still use the GitHub CLI, because Reviewonator's own releases live on GitHub.");
    expect(readme).toContain("For every other server Reviewonator runs `glab` without it, so a link to a server you never logged in to cannot receive your token.");
    expect(guide).toContain("## Review a GitLab merge request the same way");
    expect(guide).toContain("the header links to the merge request, the tab is **MR discussion**, and the note is **About this MR**");
    expect(guide).toContain("When GitLab does less than you asked for, the final screen says exactly what happened and stays open instead of closing by itself.");
  });

  it("documents the read commands the agent uses instead of the host's own CLI", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain("reads the pull request through `reviewonator`, reviews it, and writes a validated JSON document");
    expect(readme).toContain("The agent gets the pull request through these commands, so the skill never calls the host's own CLI. None of them writes to the host, and only `pr clone` writes on your machine:");
    expect(readme).toContain("reviewonator pr view https://github.com/owner/repository/pull/123");
    expect(readme).toContain("reviewonator pr diff https://github.com/owner/repository/pull/123");
    expect(readme).toContain("reviewonator pr discussion https://github.com/owner/repository/pull/123");
    expect(readme).toContain("reviewonator pr checks https://github.com/owner/repository/pull/123");
    expect(readme).toContain("reviewonator pr file https://github.com/owner/repository/pull/123 src/app.ts --base");
    expect(readme).toContain("reviewonator pr clone https://github.com/owner/repository/pull/123 path/to/new-directory");
    expect(readme).toContain("reviewonator issue view https://github.com/owner/repository/issues/45");
    expect(readme).toContain("A command the host cannot serve prints `{\"status\": \"unsupported\"}` with the host's name and still exits with 0, so the agent goes on without it.");
    expect(readme).toContain("The Reviewonator skill never calls `gh` itself");
  });

  it("introduces the private briefing and viewed files in the README", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain("Start from **About this PR**: a short private note on what the change really does");
    expect(readme).toContain("Mark files **Viewed**, in sync with GitHub");
  });

  it("trusts the tap before installing with Homebrew", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain("brew trust johniak/tap\nbrew install johniak/tap/reviewonator");
  });

  it("asks for a changelog section in every release", () => {
    const readme = readFileSync("README.md", "utf8");
    const workflow = readFileSync(".github/workflows/release.yml", "utf8");

    expect(readme).toContain("The GitHub release notes come from that CHANGELOG.md section, and the release fails when it is missing.");
    expect(workflow).toContain('bun scripts/release-notes.ts "$GITHUB_REF_NAME" > release-notes.md');
    expect(workflow).toContain("--notes-file release-notes.md");
  });

  it("documents hand-written and edited comments", () => {
    const readme = readFileSync("README.md", "utf8");
    const guide = readFileSync("docs/features.md", "utf8");

    expect(readme).toContain(
      "Click **+** beside a diff line, write your comment, and choose **Add comment** to put it straight into the review, or **Send to AI** to have the agent check it first.",
    );
    expect(guide).toContain("**Send to AI** turns it into a private conversation with the agent");
    expect(guide).toContain(
      "Edit any comment with the pencil on its card. Reviewonator keeps your wording across agent rounds unless you discuss that comment with the agent.",
    );
  });

  it("documents the rr alias", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain("- the `rr` alias next to each selected skill;");
    expect(readme).toContain("/rr https://github.com/owner/repository/pull/123");
    expect(readme).toContain("$rr https://github.com/owner/repository/pull/123");
    expect(readme).toContain("If you already have your own `rr` skill, setup keeps it and skips the alias.");
  });

  it("documents project review rules and the project review skill", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain("## Project review rules");
    expect(readme).toContain("`.claude/skills/review/SKILL.md`");
    expect(readme).toContain("`.agents/skills/review/SKILL.md`");
    expect(readme).toContain("You do not need to invoke it: run `/reviewonator` or `/rr` as usual and the agent reads it.");
    expect(readme).toContain("Reviewonator updates never touch these files.");
    expect(readme).toContain("### Add a project review skill");
    expect(readme).toContain(
      "- Review against your project's own rules: add a `review` skill to the repository and every review follows it.",
    );
    expect(readme).toContain("> [!TIP]\n> Add a `review` skill to your repository");
  });

  it("documents Homebrew, the install script, update and uninstall", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain('brew install johniak/tap/reviewonator\n"$(brew --prefix)/bin/reviewonator" setup');
    expect(readme).toContain(
      "Setup removes the executable that the install script installed and asks before removing any other `reviewonator`.",
    );
    expect(readme).toContain(
      "If Reviewonator is installed with Homebrew, the script removes that installation once the download is verified.",
    );
    expect(readme).toContain(
      "Before it replaces a `reviewonator` that it did not install, the script asks for confirmation; `--force` replaces it without asking.",
    );
    expect(readme).toContain(
      'sh -c "$(curl -fsSL https://github.com/johniak/reviewonator/releases/latest/download/install.sh)"',
    );
    expect(readme).toContain(
      'sh -c "$(wget -qO- https://github.com/johniak/reviewonator/releases/latest/download/install.sh)"',
    );
    expect(readme).toContain('install.sh)" "" --targets claude,codex');
    expect(readme).toContain("Updates never ask for your targets or languages again.");
    expect(readme).toContain("reviewonator update");
    expect(readme).toContain("this runs `brew update` and then `brew upgrade reviewonator`");
    expect(readme).toContain("reviewonator setup --reconfigure");
    expect(readme).toContain(
      "`--targets` is the complete selection: setup removes the managed skill of any agent you leave out.",
    );
    expect(readme).toContain("reviewonator uninstall");
    expect(readme).toContain("./scripts/install.sh --local");
    expect(readme).toContain("REVIEWONATOR_NO_UPDATE_CHECK=1");
    expect(readme).not.toContain("gh repo clone johniak/reviewonator");
    expect(readme).not.toContain("uninstall.sh");
  });

  it("documents the full and early review modes", () => {
    const readme = readFileSync("README.md", "utf8");
    const guide = readFileSync("docs/features.md", "utf8");
    const claude = readFileSync("CLAUDE.md", "utf8");

    expect(readme).toContain(
      "- **Full**: the agent reviews the whole pull request first, and Reviewonator opens when every finding is ready.",
    );
    expect(readme).toContain("- **Early**: Reviewonator opens right away with the diff.");
    expect(readme).toContain("Run `reviewonator setup --reconfigure` to change the default review mode.");
    expect(readme).toContain("/reviewonator https://github.com/owner/repository/pull/123 early");
    expect(readme).toContain(
      "An update asks once for the default review mode when your saved choices do not have one yet.",
    );
    expect(readme).not.toContain("the installed skills are refreshed with your saved languages.");

    expect(guide).toContain("## Start reading before the AI finishes");
    expect(guide).toContain("**About this PR** shows a spinner and **The AI is reading the pull request**");
    expect(guide).toContain("**The AI is reviewing this pull request** with the time the review has been running");
    expect(guide).toContain("**If the agent has stopped, cancel this review and run the skill again.**");
    expect(guide).toContain("the header shows **AI reviewing**");
    expect(guide).toContain("every **Send to AI** button reads **Queue for AI**");
    expect(guide).toContain("**Queued, sent when the AI finishes its review**");
    expect(guide).toContain("**Review and publish** stays disabled with **Available when the AI finishes its review**");

    expect(claude).toContain("- **Reviewing** (`--early`, which implies `--live`)");
    expect(claude).not.toContain("adopts a v0.7 install (managed skills, no config) without asking");
  });

  it.each([mainAsset, overviewAsset, discussionAsset, liveDiscussionAsset])("ships a substantial PNG at %s", (asset) => {
    const image = readFileSync(asset);

    expect([...image.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(image.readUInt32BE(16)).toBe(1920);
    expect(image.readUInt32BE(20)).toBe(1080);
    expect(image.length).toBeGreaterThan(20_000);
  });
});

describe("the scene of the screenshots", () => {
  it("is a review that still opens on the sample pull request of the e2e fixtures", () => {
    const review = reviewDocumentSchema.parse(JSON.parse(readFileSync("docs/assets/screenshots.review.json", "utf8")));

    expect(() => validateReviewLocations(review, readFileSync("tests/e2e/fixtures/pr.patch", "utf8"))).not.toThrow();
    expect(review.prUrl).toBe(JSON.parse(readFileSync("tests/e2e/fixtures/pr.json", "utf8")).url);
  });

  it("is described in CLAUDE.md, so a change to the workspace retakes the screenshots of the same scene", () => {
    const guide = readFileSync("CLAUDE.md", "utf8");

    expect(guide).toContain("docs/assets/screenshots.review.json");
    for (const asset of [mainAsset, liveDiscussionAsset, discussionAsset, overviewAsset]) {
      expect(guide).toContain(asset.replace("docs/assets/", ""));
    }
  });
});
