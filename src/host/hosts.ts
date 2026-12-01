import { isGitLabUrl } from "../domain/merge-request";
import { GitHubClient } from "../github/client";
import { GitLabClient } from "../gitlab/client";
import type { CommandRunner } from "../platform/command";
import type { HostReader, ReviewHost } from "./review-host";

/** Picks the client of the service that hosts this pull request, merge request, or issue. */
export function hostFor(url: string, runner: CommandRunner): ReviewHost & HostReader {
  const parsed = URL.parse(url);
  if (!parsed) throw new Error(`Expected a pull request, merge request, or issue URL, not "${url}".`);
  if (parsed.hostname === "github.com") return new GitHubClient(runner);
  // GitLab also runs on servers of its own, so there it is known by the shape of the address.
  if (isGitLabUrl(url)) return new GitLabClient(runner, parsed.hostname);
  throw new Error(
    `Reviewonator does not support ${parsed.hostname}. Expected a GitHub pull request or a GitLab merge request URL.`,
  );
}
