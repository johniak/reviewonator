import { describe, expect, it } from "vitest";
import { describeDiscussion, parsePullRequestDiscussion, type PullRequestDiscussionItem } from "../../src/domain/discussion";

describe("pull request discussion", () => {
  it("normalizes and chronologically combines paginated GitHub discussion sources", () => {
    const discussion = parsePullRequestDiscussion(
      JSON.stringify([[{
        id: 1,
        user: { login: "alice", avatar_url: "https://avatars.example/alice" },
        body: "Conversation comment",
        created_at: "2026-07-14T12:00:00Z",
        html_url: "https://github.com/acme/widgets/pull/42#issuecomment-1",
      }]]),
      JSON.stringify([[{
        id: 2,
        user: { login: "bob", avatar_url: null },
        body: "Please update this.",
        state: "CHANGES_REQUESTED",
        submitted_at: "2026-07-14T12:05:00Z",
        html_url: "https://github.com/acme/widgets/pull/42#pullrequestreview-2",
      }]]),
      JSON.stringify([[{
        id: 3,
        user: null,
        body: "Inline comment",
        created_at: "2026-07-14T12:10:00Z",
        html_url: "https://github.com/acme/widgets/pull/42#discussion_r3",
        path: "src/example.ts",
        line: null,
        original_line: 8,
        side: null,
        original_side: "RIGHT",
        position: null,
        in_reply_to_id: 1,
      }]]),
    );

    expect(discussion.map(({ id }) => id)).toEqual(["conversation-1", "review-2", "inline-3"]);
    expect(discussion[0].author).toEqual({ login: "alice", avatarUrl: "https://avatars.example/alice" });
    expect(discussion[1]).toMatchObject({ kind: "review", state: "CHANGES_REQUESTED" });
    expect(discussion[2]).toMatchObject({
      kind: "inline",
      author: { login: "ghost" },
      path: "src/example.ts",
      line: 8,
      side: "RIGHT",
      outdated: true,
      replyToId: 1,
    });
  });

  it("keeps a bodyless approval because the decision is useful review context", () => {
    const discussion = parsePullRequestDiscussion("[[]]", JSON.stringify([[{
      id: 4,
      user: { login: "alice", avatar_url: null },
      body: null,
      state: "APPROVED",
      submitted_at: "2026-07-14T12:00:00Z",
      html_url: "https://github.com/acme/widgets/pull/42#pullrequestreview-4",
    }]]), "[[]]");

    expect(discussion).toHaveLength(1);
    expect(discussion[0]).toMatchObject({ body: "", state: "APPROVED" });
  });

  it("accepts current inline comments when GitHub omits original_side", () => {
    const discussion = parsePullRequestDiscussion("[[]]", "[[]]", JSON.stringify([[
      {
        id: 3_588_389_185,
        user: { login: "reviewer", avatar_url: null },
        body: "Inline comment",
        created_at: "2026-07-16T09:00:00Z",
        html_url: "https://github.com/acme/widgets/pull/42#discussion_r3588389185",
        path: "src/components/SelectFilter.tsx",
        line: 35,
        original_line: 35,
        side: "RIGHT",
        position: 10,
      },
    ]]));

    expect(discussion).toHaveLength(1);
    expect(discussion[0]).toMatchObject({
      id: "inline-3588389185",
      path: "src/components/SelectFilter.tsx",
      line: 35,
      side: "RIGHT",
    });
  });
});

describe("discussion for the review agent", () => {
  const inline = (id: number, extra: Partial<PullRequestDiscussionItem> = {}): PullRequestDiscussionItem => ({
    id: `inline-${id}`,
    kind: "inline",
    author: { login: "reviewer", avatarUrl: "https://avatars.example/reviewer" },
    body: `Comment ${id}`,
    createdAt: `2026-07-14T12:0${id}:00Z`,
    url: `https://github.com/acme/widgets/pull/42#discussion_r${id}`,
    path: "src/example.ts",
    line: 2,
    side: "RIGHT",
    ...extra,
  });

  it("gives a thread's resolved and outdated state to its first comment and to every reply", () => {
    const entries = describeDiscussion(
      [inline(1), inline(2, { replyToId: 1 }), inline(3)],
      [
        { rootCommentId: 1, resolved: true, outdated: true },
        { rootCommentId: 3, resolved: false, outdated: false },
      ],
    );

    expect(entries).toEqual([
      expect.objectContaining({ id: "inline-1", resolved: true, outdated: true }),
      expect.objectContaining({ id: "inline-2", replyTo: "inline-1", resolved: true, outdated: true }),
      expect.objectContaining({ id: "inline-3", resolved: false, outdated: false }),
    ]);
    expect(entries[0]).not.toHaveProperty("replyTo");
  });

  it("names the author by login only and leaves comments outside the diff without thread state", () => {
    const entries = describeDiscussion([
      {
        id: "review-11",
        kind: "review",
        author: { login: "reviewer", avatarUrl: "https://avatars.example/reviewer" },
        body: "Please fix this.",
        createdAt: "2026-07-14T12:25:00Z",
        url: "https://github.com/acme/widgets/pull/42#pullrequestreview-11",
        state: "CHANGES_REQUESTED",
      },
    ], []);

    expect(entries).toEqual([{
      id: "review-11",
      kind: "review",
      author: "reviewer",
      body: "Please fix this.",
      createdAt: "2026-07-14T12:25:00Z",
      url: "https://github.com/acme/widgets/pull/42#pullrequestreview-11",
      state: "CHANGES_REQUESTED",
    }]);
  });

  it("keeps what the comment itself says about being outdated when its thread is unknown", () => {
    expect(describeDiscussion([inline(1, { outdated: true })], [])[0]).toMatchObject({ outdated: true });
    expect(describeDiscussion([inline(1)], [])[0]).not.toHaveProperty("resolved");
  });
});
