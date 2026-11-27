import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Reviewonator skill", () => {
  it("can be discovered and invoked by both Claude Code and Codex", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("Claude Code or Codex");
    expect(skill).toContain("/reviewonator or $reviewonator");
  });

  it("handles Codex sandbox isolation without exposing GitHub credentials", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill.match(/Only in Codex on macOS, never in Claude Code/g)).toHaveLength(3);
    expect(skill).toContain("sandbox cannot read GitHub CLI credentials from Keychain");
    expect(skill).toContain("retry the check outside the sandbox with escalated permissions");
    expect(skill).toContain("request escalated execution for authenticated `gh` commands");
    expect(skill).toContain("Do not introduce `GH_TOKEN` or `GITHUB_TOKEN`");
    expect(skill).toContain("Reviewonator's child `gh` process");
    expect(skill).toContain("execution approval does not authorize publication");
  });

  it("inherits repository review expertise and requires adversarial boundary analysis", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain(".claude/skills/review/SKILL.md");
    expect(skill).toContain("gh pr diff <PR_URL> --color never");
    expect(skill).toContain("Do not use `--patch`");
    expect(skill).toContain("read the complete final version of every changed source, test, migration, configuration, and fixture file");
    expect(skill).toContain("Trust boundaries and data flow");
    expect(skill).toContain("trace the payload field by field from source to destination");
    expect(skill).toContain("Serialization safety is not confidentiality or authorization");
    expect(skill).toContain("fully enabled and fully configured production path");
    expect(skill).toContain("Coverage of helpers, stubs, obsolete dispatch tables");
    expect(skill).toContain("identify the exact installed version from the manifest or lockfile");
    expect(skill).toContain("consult its official documentation for that version");
    expect(skill).toContain("Do not rely on remembered API behavior");
    expect(skill).toContain("follow them with the same depth as a direct invocation");
    expect(skill).toContain("overrides only the final output shape");
    expect(skill).toContain("Do not weaken, shorten, or suppress the repository skill's verified findings");
  });

  it("finishes the complete review instead of stopping after one strong finding", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("read the complete final version of every changed source, test, migration, configuration, and fixture file");
    expect(skill).toContain("Give each candidate a disposition");
    expect(skill).toContain("Do not stop after finding the first serious issue");
    expect(skill).toContain("Write every verified, actionable, non-duplicate finding");
    expect(skill).toContain("the human, not the agent, decides whether to include, revise, or reject them");
    expect(skill).toContain("There is no preferred, minimum, or maximum finding count");
    expect(skill).toContain("never optimize for fewer comments");
    expect(skill).not.toContain("Prefer a small number of high-confidence findings");
  });

  it("checks regressions in existing callers and implicit framework side effects", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("every existing and new caller");
    expect(skill).toContain("compare that caller's base and head behavior explicitly");
    expect(skill).toContain("Existing-caller regression");
    expect(skill).toContain("caught exceptions used to escape");
    expect(skill).toContain("an atomic operation used to roll back");
    expect(skill).toContain("Framework lifecycle and cardinality");
    expect(skill).toContain("ORM cascades, signals, hooks, middleware");
    expect(skill).toContain("external work performed while database locks or transactions remain open");
  });

  it("enforces explicit repository conventions as review findings", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("Repository conventions");
    expect(skill).toContain("fixture and factory use");
    expect(skill).toContain("transaction markers");
    expect(skill).toContain("query-count requirements");
    expect(skill).toContain("passing tests do not override an authoritative project rule");
  });

  it("requires evidence for every omitted candidate and preserves lower-severity findings", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("with the evidence that justifies that disposition");
    expect(skill).toContain("lower severity is never a reason to discard");
    expect(skill).toContain("audit every ledger disposition once more");
    expect(skill).toContain("Every `verified finding` must appear in JSON");
    expect(skill).toContain("Do not silently downgrade a behavioral regression");
  });

  it("does not downgrade destructive defects or merge separate findings for brevity", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("shared root cause alone is not enough");
    expect(skill).toContain("Unauthorized destructive behavior, deletion or corruption of data");
    expect(skill).toContain("Recommend `REQUEST_CHANGES` whenever such a defect remains unresolved");
  });

  it("keeps the human confirmation workflow and avoids premature review narration", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("Start `reviewonator <PR_URL> --review-file <JSON_PATH> --live` as a persistent background process");
    expect(skill).toContain("then wait until it prints the ready URL. When the my-reviews watcher started you, add `--watched` to the command that starts Reviewonator. Do not start a second browser session for later rounds.");
    expect(skill).toContain("do not dump the verdict, findings, or a second review summary into chat");
    expect(skill).toContain("Never publish with `gh pr review` or `gh api` from the skill");
    expect(skill).toContain("requires explicit user confirmation in its UI");
  });

  it("uses the languages selected during installation", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain(
      "Review language configuration: write public pull request comments and the review summary in English; write private reviewer explanations in English.",
    );
    expect(skill).toContain("Review mode configuration: the default review mode is full.");
    expect(skill).not.toContain("Read [references/languages.md]");
    expect(skill).toContain("configured comment language");
    expect(skill).toContain("configured reviewer-note language");
    expect(skill).toContain("Copy both language names literally");
    expect(skill).toContain("never infer or restore defaults");
    expect(skill).toContain("inspect the completed JSON and correct it");
  });

  it("keeps public review comments compact without dropping the actionable content", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("normally 2–4 sentences and at most about 80 words");
    expect(skill).toContain("problem, consequence, and required change once");
    expect(skill).toContain("Go longer only when shortening it would make the fix ambiguous");
    expect(skill).toContain("Use simple, familiar words");
    expect(skill).toContain("Prefer short, plain sentences");
    expect(skill).toContain("Do not use fancy, academic, or overly formal language");
    expect(skill).toContain("a thoughtful human teammate would write it");
    expect(skill).toContain("rewrite anything that sounds generated, templated, or like a linter message");
  });

  it("keeps user-authored line comments as private discussions with the agent", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("replace the local JSON's starting state with the returned `review`");
    expect(skill).toContain("For every thread named by `newThreads` or `threadReplies`");
    expect(skill).toContain("preserve the entire history verbatim and append exactly one agent response");
    expect(skill).toContain("verify the concern instead of trusting it blindly");
    expect(skill).toContain("If the user is right");
    expect(skill).toContain("create a normal review finding");
    expect(skill).toContain("If the agent still disagrees");
    expect(skill).toContain("keep the thread open so the user can reply again");
    expect(skill).toContain("Threads named by `dismissedThreads`");
    expect(skill).toContain("only the user may dismiss their discussion");
    expect(skill).toContain("must never be copied into the GitHub review");
  });

  it("keeps one live browser session through repeated wait and respond rounds", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("Do not start a second browser session for later rounds");
    expect(skill).toContain("Run `reviewonator wait <PR_URL>` in the foreground");
    expect(skill).toContain("reviewonator respond <PR_URL> --review-file <JSON_PATH>");
    expect(skill).toContain("Continue this wait/respond loop in the same browser session");
    expect(skill).toContain("returns the unanswered request again");
  });

  it("answers finding discussions live without publishing their private history", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("preserve its complete `discussion` history");
    expect(skill).toContain("already ends with the user's new message");
    expect(skill).toContain("append exactly one direct agent response");
    expect(skill).toContain("Keep the finding");
    expect(skill).toContain("Never publish the private discussion");
    expect(skill).toContain("agent-authored finding-discussion");
  });

  it("answers the reviewer naturally instead of returning a rewrite status", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("a natural, direct answer to the human's latest message");
    expect(skill).toContain("explain the code problem itself in simple terms");
    expect(skill).toContain("use a concrete example when helpful");
    expect(skill).toContain("Do not reply with a change log");
    expect(skill).toContain("Do not merely describe how the canonical comment was rewritten");
    expect(skill).toContain("Answer first");
    expect(skill).toContain("optional short final sentence");
  });

  it("preserves explicit human decisions across revision rounds", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("already contains the human's latest selection, rejection, messages, and dismissals");
    expect(skill).toContain("Preserve every unaffected finding and thread");
    expect(skill).toContain("New findings start pending");
  });

  it("briefs the reviewer from the ticket and the code, never from the author's description", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");
    const schema = await readFile("skills/reviewonator/references/review-schema.md", "utf8");

    expect(skill).toContain("gh pr view <PR_URL> --json closingIssuesReferences");
    expect(skill).toContain("ticket keys such as `ABC-123`");
    expect(skill).toContain("plus its title, URL, and `author` (the person who created the ticket) when known");
    expect(skill).toContain("If you cannot read the ticket itself, treat the PR as having no ticket");
    expect(skill).toContain("`briefing.text` is a private note for the human reviewer");
    expect(skill).toContain("at most 100 words");
    expect(skill).toContain("never on the PR title, description, or the author's summary");
    expect(skill).toContain("With no ticket, only explain what the PR actually changes and do not mention mismatches");
    expect(skill).toContain("Format it as short Markdown, never as one block of text");
    expect(skill).toContain("put each part under its own `###` heading");
    expect(skill).toContain("Write each heading as a short, natural section title in the reviewer-note language");
    expect(skill).toContain("instead of translating these word for word");
    expect(skill).toContain("`briefing.text`, and agent-authored private message");
    expect(schema).toContain('"briefing": {');
    expect(schema).toContain("`briefing` is a private note for the reviewer and is never published to GitHub");
  });

  it("never requires or invents a review summary", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");

    expect(skill).toContain("`summary` is always optional");
    expect(skill).toContain("Never repeat, list, or summarize the findings in it");
    expect(skill).toContain("A general comment is a last resort for a problem with the PR as a whole");
    expect(skill).toContain("never repeat or summarize inline findings in one");
    expect(skill).toContain("Use an empty string whenever no separate overall message adds value");
    expect(skill).toContain("Never manufacture a summary merely to justify");
  });

  it("runs an early review that opens Reviewonator before the agent reviews", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");
    const schema = await readFile("skills/reviewonator/references/review-schema.md", "utf8");

    expect(skill).toContain(
      "Accept an optional mode word, `full` or `early`, after the pull request URL; without one, use the mode in **Review mode configuration**.",
    );
    expect(skill).toContain("## Run an early review");
    expect(skill).toContain("In early mode, deliver the About this PR note before you start the review.");
    expect(skill).toContain("1. Do steps 1 to 3 of **Run the workflow**.");
    expect(skill).toContain(
      "Start `reviewonator <PR_URL> --review-file <JSON_PATH> --early` as a persistent background process, as in step 12, and wait until it prints the ready URL.",
    );
    expect(skill).toContain(
      "Write the About this PR note into `briefing` and run `reviewonator deliver <PR_URL> --review-file <JSON_PATH>`.",
    );
    expect(skill).toContain("Do steps 4 to 11 of **Run the workflow** exactly as in full mode");
    expect(skill).toContain("deliver every finding at once with `--final`");
    expect(skill).toContain("reviewonator deliver <PR_URL> --review-file <JSON_PATH> --final");
    expect(skill).toContain("Continue with steps 13 and 14 of **Run the workflow**.");
    expect(skill).toContain("Never run `reviewonator wait` or `reviewonator respond` before the final delivery.");
    expect(skill).toContain("If `deliver` prints `cancelled`, report that nothing was published and stop.");
    expect(skill).toContain("connection ended unexpectedly");
    expect(skill).toContain("run the same `deliver` command once more");
    expect(skill).toContain(
      'If the retried `deliver` fails with "The AI agent has already delivered its review.", the earlier delivery was accepted, so continue with the next step; after `--final`, that is the `wait` loop of step 13.',
    );
    expect(skill).toContain("If `deliver` rejects the file, correct the file and run the same `deliver` command again.");
    expect(skill).toContain(
      'If `deliver` fails with "This review session is no longer open.", the human ended the session, so run the same `deliver` command once more; it then prints `cancelled`.',
    );
    expect(skill).toContain(
      "If the background Reviewonator process exits while you review, run `deliver` to read its result, and stop on `cancelled`.",
    );
    expect(skill).not.toContain("Findings in batches");

    expect(schema).toContain("## Early review deliveries");
    expect(schema).toContain(
      "An early review starts from a file with the configured `languages`, an empty `summary`, the `COMMENT` recommendation, no `briefing`, and empty `comments` and `userThreads`.",
    );
    expect(schema).toContain("`reviewonator deliver <PR_URL> --review-file <PATH>` sends the About this PR note.");
    expect(schema).toContain("`reviewonator deliver <PR_URL> --review-file <PATH> --final` sends the finished review.");
    expect(schema).toContain("Reviewonator keeps the user's comments and threads; leave `userThreads` empty in a delivery.");
  });

  it("keeps comments the user wrote or edited", async () => {
    const skill = await readFile("skills/reviewonator/SKILL.md", "utf8");
    const schema = await readFile("skills/reviewonator/references/review-schema.md", "utf8");

    expect(skill).toContain(
      'Comments with "author": "user" or "edited": true belong to the user: keep them, and change their body or severity only when the user discussed that comment in this round.',
    );
    expect(skill).toContain(
      'Never set "author": "user" or "edited" yourself, and never use IDs that start with H; Reviewonator restores the user\'s version of user-owned comments.',
    );
    expect(schema).toContain(
      '`author` is `"agent"` (default) or `"user"`. A user-written comment may omit `severity` and `reviewerExplanation`, and may target any line inside the diff on either side.',
    );
  });
});
