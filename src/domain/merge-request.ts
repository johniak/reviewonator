/** Where a GitLab project lives: the server, the project's full path, and its page. */
export type GitLabProject = {
  /** The server's name as `glab` knows it: without a port, which glab keeps in its own settings for that server. */
  host: string;
  /** The full path with every group, such as `group/subgroup/project`. */
  path: string;
  url: string;
};

// GitLab puts `/-/` between the project and what belongs to it; old links leave it out.
const mergeRequestPath = /^\/(.+?)(?:\/-)?\/merge_requests\/(\d+)\/?$/;
const issuePath = /^\/(.+?)(?:\/-)?\/(?:issues|work_items)\/(\d+)\/?$/;
// The names GitLab allows for a group or a project. None of them can be mistaken for an option of a command.
const pathSegment = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

function parseProjectUrl(value: string, pattern: RegExp, example: string): GitLabProject & { iid: number } {
  const url = URL.parse(value);
  const match = url && /^https?:$/.test(url.protocol) ? url.pathname.match(pattern) : null;
  const segments = match?.[1].split("/") ?? [];
  // A project always sits in a namespace, so its path has at least two names.
  if (!url || !match || segments.length < 2 || !segments.every((segment) => pathSegment.test(segment))) {
    throw new Error(`Expected a URL in the form ${example}`);
  }
  return { host: url.hostname, path: match[1], url: `${url.origin}/${match[1]}`, iid: Number(match[2]) };
}

export function parseMergeRequestUrl(mergeRequestUrl: string): GitLabProject & { iid: number } {
  return parseProjectUrl(mergeRequestUrl, mergeRequestPath, "https://gitlab.com/group/project/-/merge_requests/123");
}

export function parseGitLabIssueUrl(issueUrl: string): GitLabProject & { iid: number } {
  return parseProjectUrl(issueUrl, issuePath, "https://gitlab.com/group/project/-/issues/123");
}

/**
 * True for an address only GitLab uses, on gitlab.com or on a server of your own.
 * Other services also have `/issues/7`, so on another server an issue counts only with GitLab's `/-/` in front.
 */
export function isGitLabUrl(value: string): boolean {
  const url = URL.parse(value);
  if (!url) return false;
  return url.hostname === "gitlab.com"
    || mergeRequestPath.test(url.pathname)
    || /\/-\/(?:issues|work_items)\/\d+\/?$/.test(url.pathname);
}

export function isMergeRequestUrl(value: string): boolean {
  try {
    parseMergeRequestUrl(value);
    return true;
  } catch {
    return false;
  }
}
