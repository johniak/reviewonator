import { z } from "zod";
import {
  describeDiscussion,
  parsePullRequestDiscussion,
  type DiscussionEntry,
  type PullRequestDiscussionItem,
  type ReviewThreadState,
} from "../domain/discussion";
import { issueSchema, parseIssueUrl, type Issue } from "../domain/issue";
import { unquotePatchPaths } from "../domain/patch";
import {
  checkSchema,
  describePullRequest,
  linkedIssueSchema,
  parsePullRequestUrl,
  pullRequestSchema,
  type Check,
  type GitHubRepository,
  type LinkedIssue,
  type PullRequest,
  type PullRequestOverview,
} from "../domain/pull-request";
import type { PublishRequest, ReviewComment } from "../domain/review";
import type {
  FileContext,
  FileRevision,
  HostReader,
  LoadedPullRequest,
  PublishedReview,
  PullRequestClone,
  ReviewHost,
} from "../host/review-host";
import {
  assertRepositoryPath,
  checkOutPullRequestHead,
  cloneEnvironment,
  encodePath,
  isMissingExecutable,
  validateTextFile,
} from "../host/host-tools";
import type { CommandRunner, RunOptions } from "../platform/command";

const pullRequestFields = [
  "additions", "author", "baseRefName", "baseRefOid", "body", "changedFiles", "commits",
  "deletions", "files", "headRefName", "headRefOid", "id", "number", "title", "url",
].join(",");

const overviewDetailsSchema = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  labels: z.array(z.object({ name: z.string() })),
});

const pullRequestStates = { OPEN: "open", CLOSED: "closed", MERGED: "merged" } as const;

const revisionsSchema = z.object({ baseRefOid: z.string(), headRefOid: z.string() });

const baseBranchSchema = z.object({ baseRefName: z.string() });

// `bucket` is gh's own summary of a check's status and conclusion.
const githubChecksSchema = z.array(z.object({
  name: z.string(),
  bucket: z.enum(["pass", "fail", "pending", "skipping", "cancel"]),
  workflow: z.string().optional(),
  description: z.string().optional(),
  link: z.string().optional(),
}));

const checkStates = { pass: "passed", fail: "failed", pending: "pending", skipping: "skipped", cancel: "cancelled" } as const;

const viewedFilesQuery = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: 100, after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}`;

type ViewedFilesPage = {
  data: { repository: { pullRequest: { files: { nodes: Array<{ path: string; viewerViewedState: string }> } } } };
};

const linkedIssuesQuery = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: 50) { nodes { url title } }
    }
  }
}`;

const linkedIssuesResponseSchema = z.object({
  data: z.object({ repository: z.object({ pullRequest: z.object({
    closingIssuesReferences: z.object({ nodes: z.array(linkedIssueSchema) }),
  }) }) }),
});

// A reply names the first comment of its thread, so that comment is enough to find the thread of any comment.
const reviewThreadsQuery = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved isOutdated comments(first: 1) { nodes { databaseId } } }
      }
    }
  }
}`;

const reviewThreadsPagesSchema = z.array(z.object({
  data: z.object({ repository: z.object({ pullRequest: z.object({ reviewThreads: z.object({
    nodes: z.array(z.object({
      isResolved: z.boolean(),
      isOutdated: z.boolean(),
      comments: z.object({ nodes: z.array(z.object({ databaseId: z.number() })) }),
    })),
  }) }) }) }),
}));

// GitHub has no author for an issue or comment whose account was deleted, and shows it as "ghost".
const githubActorSchema = z.object({ login: z.string() }).nullable().transform((actor) => actor?.login ?? "ghost");

const githubIssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string(),
  state: z.string(),
  author: githubActorSchema,
  url: z.url(),
  comments: z.array(z.object({
    author: githubActorSchema,
    body: z.string(),
    createdAt: z.string(),
  })),
});

export class GitHubClient implements ReviewHost, HostReader {
  readonly name = "GitHub";

  constructor(private readonly runner: CommandRunner) {}

  async verifyPrerequisites(): Promise<void> {
    await this.runGh(["--version"], "GitHub CLI is required. Install it from https://cli.github.com/");
    await this.runGh(["auth", "status"], "GitHub CLI is not authenticated. Run: gh auth login");
  }

  async loadPullRequest(prUrl: string): Promise<LoadedPullRequest> {
    const repository = parsePullRequestUrl(prUrl);
    const [pullRequest, patch, discussion, viewed] = await Promise.all([
      this.loadMetadata(prUrl),
      this.loadPatch(prUrl),
      this.loadComments(repository),
      this.runGh([
        "api", "graphql", "--paginate", "--slurp",
        "-f", `query=${viewedFilesQuery}`,
        ...pullRequestVariables(repository),
      ], "Could not load which files you already marked as viewed."),
    ]);
    return {
      pullRequest,
      patch,
      discussion,
      viewedFiles: (JSON.parse(viewed.stdout) as ViewedFilesPage[])
        .flatMap((page) => page.data.repository.pullRequest.files.nodes)
        // GitHub reports DISMISSED when the file changed after it was viewed, which counts as unviewed.
        .filter((file) => file.viewerViewedState === "VIEWED")
        .map((file) => file.path),
    };
  }

  async loadOverview(prUrl: string): Promise<PullRequestOverview> {
    const repository = parsePullRequestUrl(prUrl);
    const [metadata, linkedIssues] = await Promise.all([
      this.runGh(
        ["pr", "view", prUrl, "--json", `${pullRequestFields},state,isDraft,labels`],
        "Could not load pull request metadata.",
      ),
      this.loadLinkedIssues(repository),
    ]);
    const pullRequest: unknown = JSON.parse(metadata.stdout);
    const details = overviewDetailsSchema.parse(pullRequest);
    return describePullRequest(pullRequestSchema.parse(pullRequest), {
      headFetchRef: `refs/pull/${repository.number}/head`,
      state: pullRequestStates[details.state],
      isDraft: details.isDraft,
      labels: details.labels.map((label) => label.name),
      linkedIssues,
    });
  }

  async loadPatch(prUrl: string): Promise<string> {
    parsePullRequestUrl(prUrl);
    const patch = await this.runGh(["pr", "diff", prUrl, "--color", "never"], "Could not load the pull request diff.");
    return unquotePatchPaths(patch.stdout);
  }

  async loadDiscussion(prUrl: string): Promise<DiscussionEntry[]> {
    const repository = parsePullRequestUrl(prUrl);
    const [comments, threads] = await Promise.all([
      this.loadComments(repository),
      this.loadReviewThreads(repository),
    ]);
    return describeDiscussion(comments, threads);
  }

  async loadChecks(prUrl: string): Promise<Check[]> {
    parsePullRequestUrl(prUrl);
    const result = await this.gh(["pr", "checks", prUrl, "--json", "name,bucket,workflow,description,link"]);
    // The JSON decides, not the exit code: gh documents exit code 8 for pending checks,
    // although with --json it ended with 0 for every state we saw.
    const checks = githubChecksSchema.safeParse(parseJson(result.stdout));
    if (checks.success) {
      return checks.data.map((check) => checkSchema.parse({
        name: check.name,
        state: checkStates[check.bucket],
        ...(check.workflow ? { workflow: check.workflow } : {}),
        ...(check.description ? { description: check.description } : {}),
        ...(check.link ? { url: check.link } : {}),
      }));
    }
    if (/no checks reported/i.test(result.stderr)) return [];
    throw new Error(`Could not load the pull request checks. ${result.stderr.trim() || result.stdout.trim()}`);
  }

  async loadFile(prUrl: string, path: string, revision: "head" | "base"): Promise<string> {
    const repository = parsePullRequestUrl(prUrl);
    assertRepositoryPath(path);
    const revisions = await this.runGh(
      ["pr", "view", prUrl, "--json", "baseRefOid,headRefOid"],
      "Could not load the revisions of the pull request.",
    );
    const { baseRefOid, headRefOid } = revisionsSchema.parse(JSON.parse(revisions.stdout));
    // The base branch may have moved since the pull request branched off, so the diff's left side is the merge base.
    const ref = revision === "head" ? headRefOid : await this.loadMergeBase(repository, baseRefOid, headRefOid);
    const missing = `${path} does not exist at the ${revision} of the pull request.`;
    // For a directory the contents API answers with its own JSON listing, so ask what the path is first.
    const kind = await this.gh([
      "api", "--cache", "1h", contentsEndpoint(repository, path, ref),
      "--jq", 'if type == "array" then "directory" else .type end',
    ]);
    if (kind.exitCode !== 0) {
      throw new Error(isNotFound(kind) ? missing : `Could not load ${path} from GitHub. ${kind.stderr.trim()}`);
    }
    const type = kind.stdout.trim();
    if (type !== "file" && type !== "symlink") throw new Error(`${path} is a ${type}, not a file.`);
    const content = await this.loadFileAtRef(repository, path, ref);
    if (content === null) throw new Error(missing);
    return content;
  }

  async clonePullRequest(prUrl: string, directory: string): Promise<PullRequestClone> {
    const repository = parsePullRequestUrl(prUrl);
    const name = `${repository.owner}/${repository.name}`;
    const view = await this.runGh(["pr", "view", prUrl, "--json", "baseRefName"], "Could not load the base branch of the pull request.");
    const { baseRefName } = baseBranchSchema.parse(JSON.parse(view.stdout));
    // GitHub keeps the head of every pull request, also one from a fork, under refs/pull on the base repository.
    // Fetching it as part of the clone uses gh's login for the whole download and keeps the full history,
    // so `git merge-base`, `git diff`, and `git blame` work afterwards without the host.
    const headRef = `refs/remotes/origin/pull/${repository.number}`;
    await this.runGh([
      "repo", "clone", name, directory, "--",
      "--quiet", "--no-tags", "--no-checkout",
      "--config", `remote.origin.fetch=+refs/pull/${repository.number}/head:${headRef}`,
    ], `Could not clone ${name}.`, undefined, { env: cloneEnvironment });
    return checkOutPullRequestHead(this.runner, directory, headRef, `refs/remotes/origin/${baseRefName}`);
  }

  fileUrl(pr: PullRequest, path: string): string {
    const repository = parsePullRequestUrl(pr.url);
    return `https://github.com/${repository.owner}/${repository.name}/blob/${pr.headRefOid}/${encodePath(path)}`;
  }

  commitUrl(pr: PullRequest, oid: string): string {
    const repository = parsePullRequestUrl(pr.url);
    return `https://github.com/${repository.owner}/${repository.name}/commit/${oid}`;
  }

  async loadIssue(issueUrl: string): Promise<Issue> {
    const { owner, name, number } = parseIssueUrl(issueUrl);
    const result = await this.runGh(
      ["issue", "view", String(number), "--repo", `${owner}/${name}`, "--json", "number,title,body,state,author,url,comments"],
      "Could not load the issue.",
    );
    const issue = githubIssueSchema.parse(JSON.parse(result.stdout));
    return issueSchema.parse({
      url: issue.url,
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state.toLowerCase(),
      author: issue.author,
      comments: issue.comments.map(({ author, body, createdAt }) => ({ author, body, createdAt })),
    });
  }

  async getHeadSha(prUrl: string): Promise<string> {
    const result = await this.runGh(
      ["pr", "view", prUrl, "--json", "headRefOid", "--jq", ".headRefOid"],
      "Could not verify the latest pull request revision.",
    );
    return result.stdout.trim();
  }

  async loadFileContext(pr: PullRequest, revision: FileRevision): Promise<FileContext> {
    const repository = parsePullRequestUrl(pr.url);
    const [oldContent, newContent] = await Promise.all([
      this.loadFileVersion(
        repository,
        revision.oldObjectId,
        revision.previousPath ?? revision.path,
        pr.baseRefOid,
      ),
      this.loadFileVersion(repository, revision.newObjectId, revision.path, pr.headRefOid),
    ]);
    return { oldContent, newContent };
  }

  async publishReview(
    pr: PullRequest,
    request: PublishRequest,
    comments: ReviewComment[],
  ): Promise<PublishedReview> {
    const repository = parsePullRequestUrl(pr.url);
    const payload = {
      commit_id: pr.headRefOid,
      body: request.body,
      event: request.event,
      comments: comments
        .filter((comment) => comment.type === "line")
        .map((comment) => ({
          path: comment.path,
          line: comment.line,
          side: comment.side,
          body: comment.body,
        })),
    };
    const result = await this.runGh(
      [
        "api", "--method", "POST",
        `repos/${repository.owner}/${repository.name}/pulls/${pr.number}/reviews`,
        "--input", "-",
      ],
      "GitHub rejected the pull request review.",
      JSON.stringify(payload),
    );
    const response = JSON.parse(result.stdout) as { id: number; html_url: string; state: string };
    return { id: response.id, url: response.html_url, state: response.state };
  }

  async setFileViewed(pr: PullRequest, path: string, viewed: boolean): Promise<void> {
    const mutation = viewed ? "markFileAsViewed" : "unmarkFileAsViewed";
    await this.runGh([
      "api", "graphql",
      "-f", `query=mutation($id: ID!, $path: String!) { ${mutation}(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`,
      "-f", `id=${pr.id}`, "-f", `path=${path}`,
    ], `Could not update the viewed state of ${path} on GitHub.`);
  }

  private async loadMetadata(prUrl: string): Promise<PullRequest> {
    parsePullRequestUrl(prUrl);
    const metadata = await this.runGh(
      ["pr", "view", prUrl, "--json", pullRequestFields],
      "Could not load pull request metadata.",
    );
    return pullRequestSchema.parse(JSON.parse(metadata.stdout));
  }

  private async loadComments(repository: PullRequestCoordinates): Promise<PullRequestDiscussionItem[]> {
    const repo = `repos/${repository.owner}/${repository.name}`;
    const [conversation, reviews, inline] = await Promise.all([
      this.loadDiscussionPage(
        `${repo}/issues/${repository.number}/comments`,
        "Could not load pull request conversation comments.",
      ),
      this.loadDiscussionPage(
        `${repo}/pulls/${repository.number}/reviews`,
        "Could not load existing pull request reviews.",
      ),
      this.loadDiscussionPage(
        `${repo}/pulls/${repository.number}/comments`,
        "Could not load inline pull request comments.",
      ),
    ]);
    return parsePullRequestDiscussion(conversation.stdout, reviews.stdout, inline.stdout);
  }

  private async loadLinkedIssues(repository: PullRequestCoordinates): Promise<LinkedIssue[]> {
    const result = await this.runGh(
      ["api", "graphql", "-f", `query=${linkedIssuesQuery}`, ...pullRequestVariables(repository)],
      "Could not load the issues linked to the pull request.",
    );
    return linkedIssuesResponseSchema.parse(JSON.parse(result.stdout))
      .data.repository.pullRequest.closingIssuesReferences.nodes;
  }

  private async loadReviewThreads(repository: PullRequestCoordinates): Promise<ReviewThreadState[]> {
    const result = await this.runGh(
      ["api", "graphql", "--paginate", "--slurp", "-f", `query=${reviewThreadsQuery}`, ...pullRequestVariables(repository)],
      "Could not load the state of the inline review threads.",
    );
    return reviewThreadsPagesSchema.parse(JSON.parse(result.stdout))
      .flatMap((page) => page.data.repository.pullRequest.reviewThreads.nodes)
      .flatMap((thread) => thread.comments.nodes.map((root) => ({
        rootCommentId: root.databaseId,
        resolved: thread.isResolved,
        outdated: thread.isOutdated,
      })));
  }

  private async loadMergeBase(repository: GitHubRepository, base: string, head: string): Promise<string> {
    const result = await this.runGh(
      ["api", `repos/${repository.owner}/${repository.name}/compare/${base}...${head}`, "--jq", ".merge_base_commit.sha"],
      "Could not find the merge base of the pull request.",
    );
    return result.stdout.trim();
  }

  private gh(args: string[], input?: string, options?: RunOptions) {
    return this.runner.run("gh", args, input, options).catch((error: unknown) => {
      if (isMissingExecutable(error)) {
        throw new Error("GitHub CLI is required. Install it from https://cli.github.com/");
      }
      throw error;
    });
  }

  private async runGh(args: string[], errorMessage: string, input?: string, options?: RunOptions) {
    const result = await this.gh(args, input, options);
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim();
      throw new Error(`${errorMessage}${detail ? ` ${detail}` : ""}`);
    }
    return result;
  }

  private loadDiscussionPage(endpoint: string, errorMessage: string) {
    return this.runGh(["api", "--paginate", "--slurp", endpoint], errorMessage);
  }

  private async loadFileVersion(
    repository: { owner: string; name: string },
    objectId: string | undefined,
    path: string,
    ref: string,
  ): Promise<string | null> {
    if (!objectId || /^0+$/.test(objectId)) {
      return null;
    }

    if (/^[0-9a-f]{40}$/i.test(objectId)) {
      const blob = await this.runner.run("gh", [
        "api",
        "-H", "Accept: application/vnd.github.raw+json",
        "--cache", "1h",
        `repos/${repository.owner}/${repository.name}/git/blobs/${objectId}`,
      ]);
      if (blob.exitCode === 0) return validateTextFile(blob.stdout, path);
      if (!isNotFound(blob)) {
        throw new Error(`Could not load ${path} from GitHub. ${blob.stderr.trim()}`);
      }
    }

    return this.loadFileAtRef(repository, path, ref);
  }

  private async loadFileAtRef(repository: GitHubRepository, path: string, ref: string): Promise<string | null> {
    const contents = await this.runner.run("gh", [
      "api",
      "-H", "Accept: application/vnd.github.raw+json",
      "--cache", "1h",
      contentsEndpoint(repository, path, ref),
    ]);
    if (contents.exitCode === 0) return validateTextFile(contents.stdout, path);
    if (isNotFound(contents)) return null;
    throw new Error(`Could not load ${path} from GitHub. ${contents.stderr.trim()}`);
  }
}

type PullRequestCoordinates = GitHubRepository & { number: number };

function pullRequestVariables(repository: PullRequestCoordinates): string[] {
  return ["-f", `owner=${repository.owner}`, "-f", `name=${repository.name}`, "-F", `number=${repository.number}`];
}

function contentsEndpoint(repository: GitHubRepository, path: string, ref: string): string {
  return `repos/${repository.owner}/${repository.name}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isNotFound(result: { stdout: string; stderr: string }): boolean {
  return /HTTP 404|Not Found/i.test(`${result.stderr}\n${result.stdout}`);
}
