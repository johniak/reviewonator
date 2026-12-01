import { describe, expect, it } from "vitest";
import { parseIssueUrl } from "../../src/domain/issue";

describe("issue URLs", () => {
  it("extracts repository coordinates", () => {
    expect(parseIssueUrl("https://github.com/acme/widgets/issues/7")).toEqual({ owner: "acme", name: "widgets", number: 7 });
  });

  it("rejects URLs of other hosts, pull requests, and paths that only start like an issue", () => {
    const expected = "Expected a URL in the form https://github.com/owner/repository/issues/123";
    expect(() => parseIssueUrl("https://example.com/acme/widgets/issues/7")).toThrow(expected);
    expect(() => parseIssueUrl("https://github.com/acme/widgets/pull/7")).toThrow(expected);
    expect(() => parseIssueUrl("https://github.com/acme/widgets/issues/7/../../../user")).toThrow(expected);
    expect(() => parseIssueUrl("https://github.com/acme/widgets/issues/7/comments")).toThrow(expected);
  });
});
