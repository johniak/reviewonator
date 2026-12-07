// @vitest-environment node
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { reviewDocumentSchema, validateReviewLocations } from "../../src/domain/review";
import { GitHubClient } from "../../src/github/client";
import type { CommandResult, CommandRunner } from "../../src/platform/command";
import { ReviewSession } from "../../src/server/session";
import { arrivingReview, emptyReview, nothingWasSent, review, SampleHost, script, story } from "../../site/workspace/sample";

const fixtures = resolve("tests/e2e/fixtures");
const address = "https://github.com/acme/widgets/pull/42";

/** Runs the `gh` of the fixtures, the one the end-to-end tests put first on the path. */
class FixtureGh implements CommandRunner {
  run(command: string, args: string[], input?: string): Promise<CommandResult> {
    return new Promise((done) => {
      const child = execFile(resolve(fixtures, command), args, (error, stdout, stderr) => {
        done({ stdout, stderr, exitCode: error ? 1 : 0 });
      });
      child.stdin?.end(input ?? "");
    });
  }
}

const github = new GitHubClient(new FixtureGh());

describe("the pull request the page shows", () => {
  it("is the one GitHub's client loads for the screenshots", async () => {
    const real = await github.loadPullRequest(address);
    // The scene of the screenshots has a second person among the authors of the commits.
    real.pullRequest.commits[1].authors = [{ login: "hubot" }];

    expect(await new SampleHost().loadPullRequest()).toEqual(real);
  });

  it("gives the diff the contents of both files, as GitHub does", async () => {
    const host = new SampleHost();
    const { pullRequest, patch } = await host.loadPullRequest();
    const session = new ReviewSession(pullRequest, patch, review, host);
    const real = new ReviewSession(pullRequest, patch, review, github);

    for (const { path } of pullRequest.files) {
      expect(await session.loadFileContext(path)).toEqual(await real.loadFileContext(path));
    }
    expect((await session.loadFileContext("src/config.ts")).newContent).toBe(readFileSync(resolve(fixtures, "config.new.txt"), "utf8"));
  });

  it("names the same pages of a file and of a commit", async () => {
    const host = new SampleHost();
    const { pullRequest } = await host.loadPullRequest();
    expect(host.fileUrl(pullRequest, "src/config.ts")).toBe(github.fileUrl(pullRequest, "src/config.ts"));
    expect(host.commitUrl(pullRequest, "head-sha")).toBe(github.commitUrl(pullRequest, "head-sha"));
    expect(await host.getHeadSha()).toBe(await github.getHeadSha(address));
  });

  it("answers a publish as GitHub would, says that nothing was sent, and keeps what it was asked to publish", async () => {
    const host = new SampleHost({ pause: 0 });
    const { pullRequest } = await host.loadPullRequest();
    const request = { confirmed: true as const, event: "REQUEST_CHANGES" as const, body: "", selectedCommentIds: ["S1"] };

    const real = await github.publishReview(pullRequest, request, [review.comments[0]]);
    // The workspace shows a host's warning on its last screen, and keeps that screen open for it.
    expect(await host.publishReview(pullRequest, request, [review.comments[0]])).toEqual({ ...real, warning: nothingWasSent });
    expect(nothingWasSent).toMatch(/^Nothing was sent/);
    expect(host.published).toEqual([{ event: "REQUEST_CHANGES", body: "", comments: ["S1"] }]);

    const approval = await host.publishReview(pullRequest, { ...request, event: "APPROVE" }, []);
    expect(approval.state).toBe("APPROVED");
    expect((await host.publishReview(pullRequest, { ...request, event: "COMMENT" }, [])).state).toBe("COMMENTED");
  });

  it("remembers which files the visitor marked as viewed", async () => {
    const host = new SampleHost();
    const { pullRequest, patch, viewedFiles } = await host.loadPullRequest();
    const session = new ReviewSession(pullRequest, patch, review, host, [], true, viewedFiles);
    expect(await session.setFileViewed({ path: "src/payments/retry.ts", viewed: true })).toEqual(["src/config.ts", "src/payments/retry.ts"]);
  });
});

describe("the review the page shows", () => {
  it("is the review of the screenshots, with what is private to the reviewer in English, and it fits the diff", async () => {
    const saved = reviewDocumentSchema.parse(JSON.parse(readFileSync("docs/assets/screenshots.review.json", "utf8")));
    // The screenshots show the reviewer's notes in another language. The page is in English throughout.
    const inTheSavedWords = {
      ...review,
      languages: saved.languages,
      briefing: { ...review.briefing, text: saved.briefing!.text },
      comments: review.comments.map((comment, index) => ({ ...comment, reviewerExplanation: saved.comments[index].reviewerExplanation })),
    };
    expect(inTheSavedWords).toEqual(saved);
    expect(review.languages).toEqual({ comments: "English", reviewerNotes: "English" });
    for (const comment of review.comments) expect(comment.reviewerExplanation).toMatch(/^What: \S.+ Why: \S.+\.$/);
    expect(JSON.stringify(review)).not.toMatch(/[\u0100-\u017F\u00F3\u00D3]/);
    expect(reviewDocumentSchema.parse(review)).toEqual(review);
    validateReviewLocations(review, (await new SampleHost().loadPullRequest()).patch);
  });

  it("has a note about the pull request in the shape the skill asks an agent for", () => {
    // The rule the note follows. A change to it in the skill is a change to make here too.
    expect(readFileSync("skills/reviewonator/SKILL.md", "utf8")).toContain("put each part under its own `###` heading");

    const parts = review.briefing!.text.split(/^### /m).slice(1).map((part) => part.trim().split("\n"));
    expect(review.briefing!.text.startsWith("### ")).toBe(true);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const [heading, ...text] of parts) {
      expect(heading).toMatch(/^\S.{2,40}$/);
      // One or two short sentences under each heading.
      expect(text.join(" ").match(/[.!?](\s|$)/g)?.length, heading).toBeGreaterThanOrEqual(1);
      expect(text.join(" ").match(/[.!?](\s|$)/g)?.length, heading).toBeLessThanOrEqual(2);
    }
    expect(reviewDocumentSchema.parse(review).briefing).toEqual(review.briefing);
  });

  it("can arrive in an early session: first the note about the pull request, then the findings", async () => {
    const host = new SampleHost();
    const { pullRequest, patch } = await host.loadPullRequest();
    const session = new ReviewSession(pullRequest, patch, emptyReview, host, [], true, [], { early: true });

    session.deliver(arrivingReview.briefing, false);
    expect(session.review.briefing).toEqual(review.briefing);
    expect(session.review.comments).toEqual([]);

    session.deliver(arrivingReview.findings, true);
    expect(session.snapshot().reviewing).toBeNull();
    expect(session.review).toEqual(story.delivered);
  });

  it.each(Object.entries(story))("can open a session where the scene before it ended: %s", async (_stage, document) => {
    const host = new SampleHost();
    const { pullRequest, patch } = await host.loadPullRequest();
    expect(reviewDocumentSchema.parse(document)).toEqual(document);
    expect(new ReviewSession(pullRequest, patch, document, host, [], true).review).toEqual(document);
  });

  it("tells one story: a discussion that changes a comment, a comment of the reviewer's own, and a decision on each", () => {
    const [first] = story.delivered.comments;
    expect(first.body).toBe(script.firstWording);
    expect(story.discussed.comments[0]).toEqual(review.comments[0]);
    expect(story.discussed.comments[0].discussion!.map(({ body }) => body)).toEqual([script.question, script.answer]);
    expect(story.commented.comments.at(-1)).toMatchObject({ id: "H1", author: "user", ...script.ownComment });
    expect(story.decided.comments.map(({ id, included, rejected, edited }) => ({ id, included, rejected, edited }))).toEqual([
      { id: "S1", included: true, rejected: undefined, edited: undefined },
      { id: "S2", included: true, rejected: undefined, edited: true },
      { id: "S3", included: undefined, rejected: true, edited: undefined },
      { id: "H1", included: true, rejected: undefined, edited: undefined },
    ]);
    expect(story.decided.comments[1].body).toBe(review.comments[1].body + script.addedSentence);
  });
});
