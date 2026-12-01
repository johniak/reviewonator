import { describe, expect, it } from "vitest";
import { describePullRequest, parsePullRequestUrl } from "../../src/domain/pull-request";
import { pullRequest } from "../fixtures";

describe("pull request URLs", () => {
  it("extracts repository coordinates", () => {
    expect(parsePullRequestUrl(pullRequest.url)).toEqual({ owner: "acme", name: "widgets", number: 42 });
  });

  it("rejects non-GitHub and non-PR URLs", () => {
    expect(() => parsePullRequestUrl("https://example.com/acme/widgets/pull/42")).toThrow();
    expect(() => parsePullRequestUrl("https://github.com/acme/widgets/issues/42")).toThrow();
  });
});

describe("pull request overview for the review agent", () => {
  it("keeps only the fields every host can provide", () => {
    const overview = describePullRequest(
      {
        ...pullRequest,
        commits: [{
          ...pullRequest.commits[0],
          authors: [
            { login: "octocat", email: "octocat@example.com" },
            { login: "", name: "Someone Without An Account", email: "someone@example.com" },
          ],
        }],
      },
      {
        headFetchRef: "refs/pull/42/head",
        state: "merged",
        isDraft: false,
        labels: ["bug"],
        linkedIssues: [{ url: "https://github.com/acme/widgets/issues/7", title: "Wrong answer" }],
      },
    );

    expect(overview).toEqual({
      url: pullRequest.url,
      number: 42,
      title: "Return the correct answer",
      body: "Make the answer reusable.",
      author: "octocat",
      baseRefName: "main",
      baseRefOid: "base-sha",
      headRefName: "fix-answer",
      headRefOid: "head-sha",
      headFetchRef: "refs/pull/42/head",
      state: "merged",
      isDraft: false,
      labels: ["bug"],
      commits: [{
        oid: "head-sha",
        messageHeadline: "Return the correct answer",
        committedDate: "2026-07-14T12:00:00Z",
        authors: ["octocat", "Someone Without An Account"],
      }],
      files: [{ path: "src/example.ts", additions: 2, deletions: 1 }],
      linkedIssues: [{ url: "https://github.com/acme/widgets/issues/7", title: "Wrong answer" }],
    });
  });
});
