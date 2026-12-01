import { z } from "zod";

const authorSchema = z.object({ login: z.string() }).passthrough();

export const pullRequestSchema = z.object({
  additions: z.number(),
  author: authorSchema,
  baseRefName: z.string(),
  baseRefOid: z.string(),
  body: z.string(),
  changedFiles: z.number(),
  commits: z.array(z.object({
    oid: z.string(),
    messageHeadline: z.string(),
    committedDate: z.string(),
    authors: z.array(authorSchema).default([]),
  }).passthrough()),
  deletions: z.number(),
  files: z.array(z.object({
    path: z.string(),
    additions: z.number(),
    deletions: z.number(),
  }).passthrough()),
  headRefName: z.string(),
  headRefOid: z.string(),
  id: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.url(),
}).passthrough();

export type PullRequest = z.infer<typeof pullRequestSchema>;

export const linkedIssueSchema = z.strictObject({ url: z.url(), title: z.string() });

export type LinkedIssue = z.infer<typeof linkedIssueSchema>;

/** What `reviewonator pr view` prints for the review agent. Every host fills the same fields. */
export const pullRequestOverviewSchema = z.strictObject({
  url: z.url(),
  number: z.number(),
  title: z.string(),
  body: z.string(),
  author: z.string(),
  baseRefName: z.string(),
  baseRefOid: z.string(),
  headRefName: z.string(),
  headRefOid: z.string(),
  /** The ref on the repository's remote that holds the head commit, also for a pull request from a fork. */
  headFetchRef: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  isDraft: z.boolean(),
  labels: z.array(z.string()),
  commits: z.array(z.strictObject({
    oid: z.string(),
    messageHeadline: z.string(),
    committedDate: z.string(),
    authors: z.array(z.string()),
  })),
  files: z.array(z.strictObject({
    path: z.string(),
    additions: z.number(),
    deletions: z.number(),
  })),
  linkedIssues: z.array(linkedIssueSchema),
});

export type PullRequestOverview = z.infer<typeof pullRequestOverviewSchema>;

export function describePullRequest(
  pr: PullRequest,
  hostDetails: Pick<PullRequestOverview, "headFetchRef" | "state" | "isDraft" | "labels" | "linkedIssues">,
): PullRequestOverview {
  return pullRequestOverviewSchema.parse({
    url: pr.url,
    number: pr.number,
    title: pr.title,
    body: pr.body,
    author: pr.author.login,
    baseRefName: pr.baseRefName,
    baseRefOid: pr.baseRefOid,
    headRefName: pr.headRefName,
    headRefOid: pr.headRefOid,
    headFetchRef: hostDetails.headFetchRef,
    state: hostDetails.state,
    isDraft: hostDetails.isDraft,
    labels: hostDetails.labels,
    commits: pr.commits.map((commit) => ({
      oid: commit.oid,
      messageHeadline: commit.messageHeadline,
      committedDate: commit.committedDate,
      // A commit author without an account on the host has no login, only a name.
      authors: commit.authors
        .map((author) => author.login || (typeof author.name === "string" ? author.name : ""))
        .filter(Boolean),
    })),
    files: pr.files.map((file) => ({ path: file.path, additions: file.additions, deletions: file.deletions })),
    linkedIssues: hostDetails.linkedIssues,
  });
}

export type GitHubRepository = {
  owner: string;
  name: string;
};

export function parsePullRequestUrl(prUrl: string): GitHubRepository & { number: number } {
  const url = new URL(prUrl);
  const match = url.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/);
  if (url.hostname !== "github.com" || !match) {
    throw new Error("Expected a URL in the form https://github.com/owner/repository/pull/123");
  }
  return { owner: match[1], name: match[2], number: Number(match[3]) };
}

/** One entry of what `reviewonator pr checks` prints for the review agent. Every host fills the same fields. */
export const checkSchema = z.strictObject({
  name: z.string(),
  state: z.enum(["passed", "failed", "pending", "skipped", "cancelled"]),
  workflow: z.string().optional(),
  description: z.string().optional(),
  url: z.string().optional(),
});

export type Check = z.infer<typeof checkSchema>;
