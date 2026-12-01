import { describe, expect, it } from "vitest";
import { describeDiscussion } from "../../src/domain/discussion";
import { gitLabDiscussionSchema, parseMergeRequestDiscussion } from "../../src/gitlab/discussion";

const url = "https://gitlab.com/acme/widgets/-/merge_requests/42";
const author = (username: string) => ({ username, name: username, avatar_url: `https://gitlab.com/${username}.png` });
const position = { old_path: "src/a.ts", new_path: "src/b.ts", old_line: null, new_line: 8, head_sha: "head-sha" };

const discussions = [
  { notes: [{ id: 5, type: null, body: "requested review from @reviewer", author: author("octocat"), created_at: "2026-07-14T10:00:00Z", system: true }] },
  { notes: [{ id: 10, type: null, body: "Why now?", author: author("maintainer"), created_at: "2026-07-14T12:00:00Z", system: false }] },
  {
    notes: [
      { id: 12, type: "DiffNote", body: "Needs an idempotency key.", author: author("reviewer"), created_at: "2026-07-14T12:26:00Z", system: false, resolved: true, position },
      { id: 13, type: "DiffNote", body: "Added.", author: author("octocat"), created_at: "2026-07-14T12:40:00Z", system: false, resolved: true, position },
      { id: 14, type: null, body: "changed this line in version 3 of the diff", author: author("octocat"), created_at: "2026-07-14T12:41:00Z", system: true },
    ],
  },
  {
    notes: [{
      id: 15, type: "DiffNote", body: "This was removed too early.", author: author("reviewer"), created_at: "2026-07-14T12:50:00Z", system: false, resolved: false,
      position: { old_path: "src/a.ts", new_path: "src/b.ts", old_line: 3, new_line: null, head_sha: "older-sha" },
    }],
  },
  { notes: [{ id: 16, type: null, body: "requested changes", author: author("reviewer"), created_at: "2026-07-14T12:51:00Z", system: true }] },
  { notes: [{ id: 17, type: "DiscussionNote", body: "A thread about the plan.", author: { username: "ghostly" }, created_at: "2026-07-14T13:00:00Z", system: false, resolved: false }] },
  { notes: [{ id: 18, type: null, body: "approved this merge request", author: author("maintainer"), created_at: "2026-07-14T14:00:00Z", system: true }] },
].map((discussion) => gitLabDiscussionSchema.parse(discussion));

describe("parseMergeRequestDiscussion", () => {
  const { items, threads } = parseMergeRequestDiscussion(discussions, { url, headSha: "head-sha" });

  it("lists comments, diff threads, approvals, and change requests in order, without other system notes", () => {
    expect(items.map((item) => [item.id, item.kind])).toEqual([
      ["conversation-10", "conversation"],
      ["inline-12", "inline"],
      ["inline-13", "inline"],
      ["inline-15", "inline"],
      ["review-16", "review"],
      ["conversation-17", "conversation"],
      ["review-18", "review"],
    ]);
  });

  it("places a diff comment on its line and side, and marks one GitLab could not move as outdated", () => {
    expect(items[1]).toEqual({
      id: "inline-12",
      kind: "inline",
      author: { login: "reviewer", avatarUrl: "https://gitlab.com/reviewer.png" },
      body: "Needs an idempotency key.",
      createdAt: "2026-07-14T12:26:00Z",
      url: `${url}#note_12`,
      path: "src/b.ts",
      line: 8,
      side: "RIGHT",
    });
    expect(items[2]).toMatchObject({ id: "inline-13", replyToId: 12 });
    expect(items[3]).toMatchObject({ id: "inline-15", line: 3, side: "LEFT", outdated: true });
    expect(items[3]).not.toHaveProperty("replyToId");
  });

  it("shows an approval and a change request as reviews", () => {
    expect(items[4]).toEqual({
      id: "review-16",
      kind: "review",
      author: { login: "reviewer", avatarUrl: "https://gitlab.com/reviewer.png" },
      body: "",
      createdAt: "2026-07-14T12:51:00Z",
      url: `${url}#note_16`,
      state: "CHANGES_REQUESTED",
    });
    expect(items[6]).toMatchObject({ kind: "review", state: "APPROVED", author: { login: "maintainer" } });
    expect(items[5].author).toEqual({ login: "ghostly" });
  });

  it("gives the agent the resolved and outdated state of each thread and what a reply answers", () => {
    expect(threads).toEqual([
      { rootCommentId: 12, resolved: true, outdated: false },
      { rootCommentId: 15, resolved: false, outdated: true },
    ]);
    const entries = describeDiscussion(items, threads);
    expect(entries[1]).toMatchObject({ id: "inline-12", resolved: true, outdated: false, author: "reviewer" });
    expect(entries[2]).toMatchObject({ id: "inline-13", resolved: true, outdated: false, replyTo: "inline-12" });
    expect(entries[3]).toMatchObject({ id: "inline-15", resolved: false, outdated: true });
  });
});
