import { z } from "zod";
import type { CommandRunner } from "../platform/command";
import type { InlineComment } from "./resurface";
import type { OwnReview, Viewer, WatchedPullRequest } from "./pull-request";

export type RepositoryProfile = {
  defaultBranch: string;
  isPublic: boolean;
  branches: string[];
  protectedBranches: string[];
  labels: string[];
  /** The last 50 merged pull requests. */
  recentMerged: { base: string; head: string; title: string; labels: string[] }[];
};

/** Any non-zero exit from `gh`, or output that is not what GitHub documents. Callers skip the check and retry later. */
export class GitHubUnavailableError extends Error {}

/** `reviews(last: 100)`: a busy pull request keeps the viewer's newest reviews, which decide whether they are done. */
const query = `query ReviewonatorOpenPullRequests($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 50, states: OPEN, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url body isDraft
        author { login __typename }
        authorAssociation baseRefName headRefName headRefOid
        labels(first: 20) { nodes { name } }
        reviewRequests(first: 20) {
          nodes { requestedReviewer { ... on User { login } ... on Team { slug organization { login } } } }
        }
        reviews(last: 100) {
          totalCount
          nodes { author { login } state commit { oid } submittedAt }
        }
      }
    }
  }
}`;

const pullRequestNode = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable(),
  isDraft: z.boolean(),
  author: z.object({ login: z.string(), __typename: z.string() }).nullable(),
  authorAssociation: z.string(),
  baseRefName: z.string(),
  headRefName: z.string(),
  headRefOid: z.string(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  reviewRequests: z.object({
    nodes: z.array(z.object({
      requestedReviewer: z.object({
        login: z.string().optional(),
        slug: z.string().optional(),
        organization: z.object({ login: z.string() }).optional(),
      }).nullable(),
    })),
  }),
  reviews: z.object({
    totalCount: z.number(),
    nodes: z.array(z.object({
      author: z.object({ login: z.string() }).nullable(),
      state: z.enum(["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED", "PENDING"]),
      commit: z.object({ oid: z.string() }).nullable(),
      submittedAt: z.string().nullable(),
    })),
  }),
});

const pullRequestPage = z.object({
  data: z.object({
    repository: z.object({
      pullRequests: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        nodes: z.array(pullRequestNode),
      }),
    }),
  }),
});

const userSchema = z.object({ login: z.string() });
const teamSchema = z.object({ slug: z.string(), organization: z.object({ login: z.string() }) });
const commentSchema = z.object({
  user: z.object({ login: z.string() }).nullable(),
  path: z.string(),
  position: z.number().nullable(),
});
const compareSchema = z.object({ files: z.array(z.object({ filename: z.string() })).optional() });
const repositorySchema = z.object({ default_branch: z.string(), private: z.boolean() });
const branchSchema = z.object({ name: z.string(), protected: z.boolean() });
const labelSchema = z.object({ name: z.string() });
const mergedSchema = z.array(z.object({
  baseRefName: z.string(),
  headRefName: z.string(),
  title: z.string(),
  labels: z.array(labelSchema),
}));

/** Read-only GitHub access for the watcher. Every failure surfaces as `GitHubUnavailableError`. */
export class WatchGitHub {
  constructor(private readonly runner: CommandRunner) {}

  async viewer(): Promise<Viewer> {
    const user = this.parse(userSchema, await this.json(["api", "user"]));
    try {
      const teams = await this.pages("user/teams?per_page=100", teamSchema);
      return { login: user.login, teams: teams.map((team) => `${team.organization.login}/${team.slug}`) };
    } catch (error) {
      // A token without read:org cannot list teams; watching still works for direct requests. A rate limit is a 403 too,
      // but it passes, and dropping team requests until then would forget their pull requests.
      const forbidden = error instanceof GitHubUnavailableError && /HTTP (403|404)/.test(error.message);
      if (forbidden && !/rate limit|HTTP 429/i.test(error.message)) {
        return { login: user.login, teams: [], teamsUnavailable: true };
      }
      throw error;
    }
  }

  async openPullRequests(repo: string, viewerLogin: string): Promise<WatchedPullRequest[]> {
    const [owner, name] = repo.split("/");
    const pulls: WatchedPullRequest[] = [];
    let cursor: string | null = null;
    do {
      // -f keeps every value a string; -F would turn a repository named 2048 into a number.
      const args = ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
      if (cursor) args.push("-f", `cursor=${cursor}`);
      const page = this.parse(pullRequestPage, await this.json(args)).data.repository.pullRequests;
      pulls.push(...page.nodes.map((node) => toWatchedPullRequest(repo, node, viewerLogin)));
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor);
    return pulls;
  }

  async ownInlineComments(repo: string, number: number, login: string): Promise<InlineComment[]> {
    const comments = await this.pages(`repos/${repo}/pulls/${number}/comments?per_page=100`, commentSchema);
    return comments
      .filter((comment) => comment.user?.login.toLowerCase() === login.toLowerCase())
      .map((comment) => ({ path: comment.path, outdated: comment.position === null }));
  }

  async changedFiles(repo: string, baseSha: string, headSha: string): Promise<string[]> {
    let pages: unknown[];
    try {
      pages = await this.slurp(`repos/${repo}/compare/${baseSha}...${headSha}?per_page=100`);
    } catch (error) {
      // A force-pushed or collected baseline commit is gone for good; retrying would never help.
      if (error instanceof GitHubUnavailableError && /HTTP (404|422)/.test(error.message)) return [];
      throw error;
    }
    return pages.flatMap((page) => this.parse(compareSchema, page).files ?? []).map((file) => file.filename);
  }

  async profile(repo: string): Promise<RepositoryProfile> {
    const [repository, branches, labels, merged] = await Promise.all([
      this.json(["api", `repos/${repo}`]),
      this.pages(`repos/${repo}/branches?per_page=100`, branchSchema),
      this.pages(`repos/${repo}/labels?per_page=100`, labelSchema),
      this.json([
        "pr", "list", "--repo", repo, "--state", "merged", "--limit", "50",
        "--json", "baseRefName,headRefName,title,labels",
      ]),
    ]);
    const details = this.parse(repositorySchema, repository);
    return {
      defaultBranch: details.default_branch,
      isPublic: !details.private,
      branches: branches.map((branch) => branch.name),
      protectedBranches: branches.filter((branch) => branch.protected).map((branch) => branch.name),
      labels: labels.map((label) => label.name),
      recentMerged: this.parse(mergedSchema, merged).map((pull) => ({
        base: pull.baseRefName,
        head: pull.headRefName,
        title: pull.title,
        labels: pull.labels.map((label) => label.name),
      })),
    };
  }

  private async json(args: string[]): Promise<unknown> {
    const result = await this.runner.run("gh", args);
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim();
      throw new GitHubUnavailableError(`gh ${args[0]} failed${detail ? `: ${detail}` : ""}`);
    }
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw new GitHubUnavailableError(`gh ${args[0]} returned output that is not JSON.`);
    }
  }

  /** `--slurp` wraps every page in one array. */
  private async slurp(endpoint: string): Promise<unknown[]> {
    return this.parse(z.array(z.unknown()), await this.json(["api", "--paginate", "--slurp", endpoint]));
  }

  private async pages<T>(endpoint: string, item: z.ZodType<T>): Promise<T[]> {
    const pages = await this.slurp(endpoint);
    return pages.flatMap((page) => this.parse(z.array(item), page));
  }

  private parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new GitHubUnavailableError(`GitHub returned an unexpected response: ${parsed.error.message}`);
    return parsed.data;
  }
}

function toWatchedPullRequest(repo: string, node: z.infer<typeof pullRequestNode>, viewerLogin: string): WatchedPullRequest {
  const reviewers = node.reviewRequests.nodes.flatMap((request) => request.requestedReviewer ?? []);
  const ownReviews: OwnReview[] = node.reviews.nodes
    .filter((review) => review.author?.login.toLowerCase() === viewerLogin.toLowerCase())
    .map((review) => ({
      state: review.state,
      commitSha: review.commit?.oid ?? "",
      submittedAt: review.submittedAt ?? "",
    }));
  return {
    repo,
    number: node.number,
    title: node.title,
    url: node.url,
    body: node.body ?? "",
    author: node.author?.login ?? "ghost",
    authorIsBot: node.author?.__typename === "Bot",
    authorAssociation: node.authorAssociation,
    isDraft: node.isDraft,
    baseRef: node.baseRefName,
    headRef: node.headRefName,
    headSha: node.headRefOid,
    labels: node.labels.nodes.map((label) => label.name),
    requestedUsers: reviewers.flatMap((reviewer) => (reviewer.login ? [reviewer.login] : [])),
    requestedTeams: reviewers.flatMap((reviewer) =>
      reviewer.slug && reviewer.organization ? [`${reviewer.organization.login}/${reviewer.slug}`] : []),
    reviewCount: node.reviews.totalCount,
    ownReviews,
  };
}
