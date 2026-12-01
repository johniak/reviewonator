import { describe, expect, it } from "vitest";
import { isGitLabUrl, isMergeRequestUrl, parseGitLabIssueUrl, parseMergeRequestUrl } from "../../src/domain/merge-request";

describe("GitLab URLs", () => {
  it("reads the server, the project with every group, and the number of a merge request", () => {
    expect(parseMergeRequestUrl("https://gitlab.com/acme/platform/widgets/-/merge_requests/42")).toEqual({
      host: "gitlab.com",
      path: "acme/platform/widgets",
      url: "https://gitlab.com/acme/platform/widgets",
      iid: 42,
    });
  });

  it("accepts a server of your own with a port, a trailing slash, and an old link without the separator", () => {
    expect(parseMergeRequestUrl("https://git.example.com:8443/acme/widgets/-/merge_requests/7/")).toEqual({
      // glab knows a server by its name alone. The port stays in the links.
      host: "git.example.com",
      path: "acme/widgets",
      url: "https://git.example.com:8443/acme/widgets",
      iid: 7,
    });
    expect(parseMergeRequestUrl("https://gitlab.com/acme/widgets/merge_requests/7").path).toBe("acme/widgets");
  });

  it("refuses anything that is not exactly a merge request", () => {
    for (const url of [
      "https://gitlab.com/acme/widgets/-/merge_requests/42/diffs",
      "https://gitlab.com/acme/widgets/-/merge_requests",
      "https://gitlab.com/widgets/-/merge_requests/42",
      "https://gitlab.com/acme//widgets/-/merge_requests/42",
      "https://gitlab.com/acme/widgets/-/issues/42",
      "https://gitlab.com/acme/-/widgets/-/merge_requests/42",
      // A name that a command could read as an option, also when it is written encoded.
      "https://gitlab.com/--paginate/widgets/-/merge_requests/42",
      "https://gitlab.com/acme/-g/-/merge_requests/42",
      "https://gitlab.com/%2D-paginate/widgets/-/merge_requests/42",
      "https://gitlab.com/acme/wid gets/-/merge_requests/42",
      "ftp://gitlab.com/acme/widgets/-/merge_requests/42",
      "javascript://gitlab.com/acme/widgets/-/merge_requests/42",
      "not a url",
    ]) {
      expect(() => parseMergeRequestUrl(url), url)
        .toThrow("Expected a URL in the form https://gitlab.com/group/project/-/merge_requests/123");
      expect(isMergeRequestUrl(url), url).toBe(false);
    }
    expect(isMergeRequestUrl("https://gitlab.com/acme/widgets/-/merge_requests/42")).toBe(true);
  });

  it("reads an issue, also under its newer work item address", () => {
    expect(parseGitLabIssueUrl("https://gitlab.com/acme/widgets/-/issues/7"))
      .toEqual({ host: "gitlab.com", path: "acme/widgets", url: "https://gitlab.com/acme/widgets", iid: 7 });
    expect(parseGitLabIssueUrl("https://gitlab.com/acme/widgets/-/work_items/7").iid).toBe(7);
    expect(() => parseGitLabIssueUrl("https://gitlab.com/acme/widgets/-/merge_requests/7"))
      .toThrow("Expected a URL in the form https://gitlab.com/group/project/-/issues/123");
  });

  it("recognizes GitLab by its host or by the shape of the address", () => {
    expect(isGitLabUrl("https://gitlab.com/acme/widgets")).toBe(true);
    expect(isGitLabUrl("https://git.example.com/acme/widgets/-/merge_requests/1")).toBe(true);
    expect(isGitLabUrl("https://git.example.com/acme/widgets/-/work_items/1")).toBe(true);
    expect(isGitLabUrl("https://example.com/acme/widgets/pull/42")).toBe(false);
    // Other services have this address too, so it does not say GitLab.
    expect(isGitLabUrl("https://example.com/acme/widgets/issues/7")).toBe(false);
    expect(isGitLabUrl("https://gitlab.com/acme/widgets/issues/7")).toBe(true);
    expect(isGitLabUrl("nonsense")).toBe(false);
  });
});
