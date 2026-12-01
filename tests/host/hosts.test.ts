import { describe, expect, it } from "vitest";
import { GitHubClient } from "../../src/github/client";
import { GitLabClient } from "../../src/gitlab/client";
import { hostFor } from "../../src/host/hosts";
import type { CommandRunner } from "../../src/platform/command";

const runner: CommandRunner = { run: async () => ({ stdout: "", stderr: "", exitCode: 0 }) };

describe("host selection", () => {
  it("serves GitHub pull requests and issues with the GitHub client", () => {
    expect(hostFor("https://github.com/acme/widgets/pull/42", runner)).toBeInstanceOf(GitHubClient);
    expect(hostFor("https://github.com/acme/widgets/issues/7", runner)).toBeInstanceOf(GitHubClient);
  });

  it("serves GitLab merge requests and issues with the GitLab client, on gitlab.com and on a server of your own", () => {
    for (const url of [
      "https://gitlab.com/acme/platform/widgets/-/merge_requests/42",
      "https://gitlab.com/acme/widgets/-/issues/7",
      "https://git.example.com:8443/acme/widgets/-/merge_requests/42",
      "https://git.example.com/acme/widgets/-/work_items/7",
    ]) {
      expect(hostFor(url, runner), url).toBeInstanceOf(GitLabClient);
    }
  });

  it("asks glab about the server in the URL by its name alone, because glab refuses a port there", async () => {
    const calls: string[][] = [];
    const recording: CommandRunner = {
      run: async (_command, args) => {
        calls.push(args);
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    };

    await hostFor("https://git.example.com:8443/acme/widgets/-/merge_requests/42", recording).verifyPrerequisites();

    expect(calls).toContainEqual(["auth", "status", "--hostname", "git.example.com"]);
  });

  it("names the host it does not support", () => {
    for (const url of ["https://example.com/acme/widgets/pull/42", "https://example.com/acme/widgets/issues/7"]) {
      expect(() => hostFor(url, runner)).toThrow(
        "Reviewonator does not support example.com. Expected a GitHub pull request or a GitLab merge request URL.",
      );
    }
  });

  it("says what it expected when the argument is not a URL", () => {
    expect(() => hostFor("acme/widgets#42", runner))
      .toThrow('Expected a pull request, merge request, or issue URL, not "acme/widgets#42".');
  });
});
