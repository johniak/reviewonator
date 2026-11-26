import { describe, expect, it } from "vitest";
import type { OwnReview } from "../../src/watch/pull-request";
import { resurfaceReason, reviewBaseline, type InlineComment } from "../../src/watch/resurface";

const OUTDATED = "a comment of yours is outdated";
const FILE_CHANGED = "a file you commented on changed";

function review(state: OwnReview["state"], submittedAt: string, commitSha: string): OwnReview {
  return { state, submittedAt, commitSha };
}

function comment(path: string, outdated = false): InlineComment {
  return { path, outdated };
}

describe("resurfaceReason", () => {
  it("hides a pull request whose head is still the reviewed commit", () => {
    expect(
      resurfaceReason({
        baselineSha: "abc",
        headSha: "abc",
        comments: [comment("x", true)],
        changedFiles: ["x"],
      }),
    ).toBeNull();
  });

  it("shows a pull request when a comment of yours is outdated", () => {
    expect(
      resurfaceReason({
        baselineSha: "abc",
        headSha: "def",
        comments: [comment("x", true)],
        changedFiles: [],
      }),
    ).toBe(OUTDATED);
  });

  it("shows a pull request when a file you commented on changed", () => {
    expect(
      resurfaceReason({
        baselineSha: "abc",
        headSha: "def",
        comments: [comment("x")],
        changedFiles: ["x"],
      }),
    ).toBe(FILE_CHANGED);
  });

  it("prefers the outdated reason when both an outdated comment and a changed file apply", () => {
    expect(
      resurfaceReason({
        baselineSha: "abc",
        headSha: "def",
        comments: [comment("x", true), comment("y")],
        changedFiles: ["y"],
      }),
    ).toBe(OUTDATED);
  });

  it("hides a pull request when only unrelated files changed", () => {
    expect(
      resurfaceReason({
        baselineSha: "abc",
        headSha: "def",
        comments: [comment("x")],
        changedFiles: ["y"],
      }),
    ).toBeNull();
  });

  it("hides a bare approval when new commits touch nothing you commented on", () => {
    expect(
      resurfaceReason({
        baselineSha: "abc",
        headSha: "def",
        comments: [],
        changedFiles: ["y"],
      }),
    ).toBeNull();
  });
});

describe("reviewBaseline", () => {
  it("takes the newest submitted review", () => {
    expect(
      reviewBaseline([
        review("APPROVED", "2026-01-01T00:00:00Z", "aaa"),
        review("COMMENTED", "2026-02-01T00:00:00Z", "bbb"),
      ]),
    ).toBe("bbb");
  });

  it("does not let a dismissed review shadow the active review it sits on top of", () => {
    expect(
      reviewBaseline([
        review("CHANGES_REQUESTED", "1", "aaa"),
        review("DISMISSED", "2", "bbb"),
      ]),
    ).toBe("aaa");
  });

  it("falls back to the newest review when all of them were dismissed", () => {
    expect(
      reviewBaseline([
        review("DISMISSED", "1", "aaa"),
        review("DISMISSED", "2", "bbb"),
      ]),
    ).toBe("bbb");
  });

  it("ignores a pending review when an active one exists", () => {
    expect(
      reviewBaseline([
        review("COMMENTED", "1", "aaa"),
        review("PENDING", "2", "bbb"),
      ]),
    ).toBe("aaa");
  });

  it("returns null when there is no review of yours", () => {
    expect(reviewBaseline([])).toBeNull();
  });
});
