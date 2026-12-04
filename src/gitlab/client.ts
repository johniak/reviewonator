import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import { describeDiscussion, type DiscussionEntry } from "../domain/discussion";
import { issueSchema, type Issue } from "../domain/issue";
import { parseGitLabIssueUrl, parseMergeRequestUrl, type GitLabProject } from "../domain/merge-request";
import { locateDiffLine, summarizePatch, unquotePatchPaths } from "../domain/patch";
import {
  checkSchema,
  describePullRequest,
  pullRequestSchema,
  type Check,
  type PullRequest,
  type PullRequestOverview,
} from "../domain/pull-request";
import type { PublishRequest, ReviewComment } from "../domain/review";
import {
  assertRepositoryPath,
  checkOutPullRequestHead,
  cloneEnvironment,
  encodePath,
  isMissingExecutable,
  validateTextFile,
} from "../host/host-tools";
import {
  StalePullRequestError,
  UnsupportedByHostError,
  type FileContext,
  type FileRevision,
  type HostReader,
  type LoadedPullRequest,
  type PublishedReview,
  type PullRequestClone,
  type ReviewHost,
} from "../host/review-host";
import type { CommandResult, CommandRunner, RunOptions } from "../platform/command";
import { changeRequestNote, gitLabDiscussionSchema, gitLabUserSchema, parseMergeRequestDiscussion } from "./discussion";
import { neutralizeQuickActions } from "./quick-actions";

const diffRefsSchema = z.object({ base_sha: z.string(), start_sha: z.string(), head_sha: z.string() });

export type DiffRefs = z.infer<typeof diffRefsSchema>;

const mergeRequestSchema = z.object({
  id: z.number(),
  iid: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  state: z.string(),
  draft: z.boolean().optional(),
  labels: z.array(z.string()),
  author: gitLabUserSchema,
  source_branch: z.string(),
  target_branch: z.string(),
  sha: z.string().nullable(),
  diff_refs: diffRefsSchema.nullable(),
  head_pipeline: z.object({ id: z.number(), project_id: z.number() }).nullable().optional(),
});

type MergeRequest = Omit<z.infer<typeof mergeRequestSchema>, "sha" | "diff_refs"> & { sha: string; diff_refs: DiffRefs };

const commitSchema = z.object({
  id: z.string(),
  title: z.string(),
  committed_date: z.string(),
  author_name: z.string(),
});

const closedIssueSchema = z.object({ web_url: z.string().nullable().optional(), title: z.string() });

const gitLabIssueSchema = z.object({
  iid: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  state: z.string(),
  author: gitLabUserSchema,
  web_url: z.string(),
});

const issueNoteSchema = z.object({
  body: z.string(),
  author: gitLabUserSchema,
  created_at: z.string(),
  system: z.boolean(),
});

const jobSchema = z.object({
  name: z.string(),
  stage: z.string().optional(),
  status: z.string(),
  web_url: z.string().nullable().optional(),
  allow_failure: z.boolean().optional(),
});

// GitLab saves a draft also on a position it cannot find in the diff, and says so only by an empty `line_code`.
const draftNoteSchema = z.object({ id: z.number(), line_code: z.string().nullish() });

const approvalStateSchema = z.object({ user_can_approve: z.boolean(), user_has_approved: z.boolean() });

const reviewerSchema = z.object({ user: z.object({ username: z.string() }), state: z.string() });

const latestNoteSchema = z.object({
  id: z.number(),
  body: z.string(),
  system: z.boolean(),
  author: z.object({ username: z.string() }),
});

/**
 * glab reports each command it ran to GitLab and waits for that request, about half a second on top of every one
 * of the dozens of commands of a review. Reviewonator's commands are not the user's own, so they go unreported.
 */
const withoutUsageReports = { GLAB_SEND_TELEMETRY: "0" };

// The variables glab takes a credential from. They belong to the whole process, not to one server.
const credentialVariables = ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "CI_JOB_TOKEN"];

// How many comments are saved as drafts at the same time. gitlab.com saved ten side by side as fast as one.
// What a server limits is the number of requests in a minute, and a review makes the same number either way.
const draftsSavedAtOnce = 10;

// gitlab.com answers a request over its limit with `Retry-After: 60`, and its limits count by the minute.
const limitPause = 60_000;
// How often one request waits for the limit before the refusal is given back.
const limitPauses = 2;
const describeLimitPause = "GitLab's limit of requests is reached. Reviewonator waits a minute and then goes on by itself.";
const describeLastingLimit = "GitLab's limit of requests is reached, and waiting for it did not help. Try again in a few minutes.";

// The first GitLab whose API publishes a review with a summary and a change request in one call.
const firstVersionWithReviews = [19, 2] as const;

// A merge request that GitLab is merging right now is "locked"; until that is done it is still open.
const mergeRequestStates: Record<string, PullRequestOverview["state"]> = { closed: "closed", merged: "merged" };

// Every status GitLab has that is not listed here means the job has not finished yet.
const jobStates: Record<string, Check["state"]> = {
  success: "passed",
  failed: "failed",
  canceled: "cancelled",
  canceling: "cancelled",
  skipped: "skipped",
  manual: "skipped",
};

type MergeRequestTarget = GitLabProject & { iid: number };

/**
 * Reads and reviews merge requests through the GitLab CLI, `glab`, with the login the user already has there.
 * No token is read here: every request is a `glab` command.
 */
export class GitLabClient implements ReviewHost, HostReader {
  readonly name = "GitLab";
  private readonly hiddenCredentials: Record<string, undefined>;
  /** The minute this client is waiting for GitLab's limit of requests, shared by every request refused with it. */
  private limitWait: Promise<void> | undefined;
  /** How many such minutes have started, so a caller can tell whether one has passed since it looked. */
  private limitWaits = 0;
  private readonly waitListeners: Array<(reason: string | undefined) => void> = [];

  /**
   * `host` is the server's name as `glab` knows it, such as `gitlab.com`: without a port, which glab refuses in
   * `--hostname` and keeps in its own settings for that server (`api_host`).
   *
   * A credential in the environment is meant for the user's default server, but the address of a merge request or
   * an issue can name any server, also one an attacker wrote into a description. For every server but the default
   * one, glab therefore runs without those variables and can use only a login stored for that server. Newer glab
   * versions refuse this themselves; older ones would send the token wherever they are pointed.
   */
  constructor(
    private readonly runner: CommandRunner,
    private readonly host: string,
    env: Record<string, string | undefined> = process.env,
    /** Lets a minute pass. A test gives its own, so it does not wait. */
    private readonly pause: (milliseconds: number) => Promise<void> = (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
  ) {
    const defaultHost = (env.GITLAB_HOST || env.GITLAB_URI || env.GL_HOST || "gitlab.com")
      .trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[:/].*$/, "");
    this.hiddenCredentials = host.toLowerCase() === defaultHost
      ? {}
      : Object.fromEntries(credentialVariables.map((name) => [name, undefined]));
  }

  onWaiting(listener: (reason: string | undefined) => void): void {
    this.waitListeners.push(listener);
  }

  async verifyPrerequisites(): Promise<void> {
    await this.glab(["--version"]);
    const status = await this.glab(["auth", "status", "--hostname", this.host]);
    if (status.exitCode !== 0) {
      throw new Error(`GitLab CLI is not authenticated for ${this.host}. Run: glab auth login --hostname ${this.host}`);
    }
  }

  async loadPullRequest(prUrl: string): Promise<LoadedPullRequest> {
    const target = this.mergeRequest(prUrl);
    const [mergeRequest, commits, patch, discussions] = await Promise.all([
      this.loadMergeRequest(target),
      this.loadCommits(target),
      this.loadPatch(prUrl),
      this.loadDiscussions(target),
    ]);
    return {
      pullRequest: toPullRequest(target, mergeRequest, commits, patch),
      patch,
      discussion: parseMergeRequestDiscussion(discussions, { url: mergeRequestUrl(target), headSha: mergeRequest.sha }).items,
      // GitLab has no "viewed" flag an API can read or set.
      viewedFiles: [],
    };
  }

  async getHeadSha(prUrl: string): Promise<string> {
    return (await this.loadMergeRequest(this.mergeRequest(prUrl))).sha;
  }

  async loadFileContext(pr: PullRequest, revision: FileRevision): Promise<FileContext> {
    const target = this.mergeRequest(pr.url);
    const refs = readDiffRefs(pr);
    const [oldContent, newContent] = await Promise.all([
      this.loadFileVersion(target, revision.oldObjectId, revision.previousPath ?? revision.path, refs.base_sha),
      this.loadFileVersion(target, revision.newObjectId, revision.path, refs.head_sha),
    ]);
    return { oldContent, newContent };
  }

  /**
   * GitLab has no call that publishes a whole review at once, so this runs in three parts:
   *
   * 1. Checks that write nothing. Any of them may refuse.
   * 2. The comments, saved as drafts only the user can see. If one fails, the drafts are deleted again.
   * 3. Publishing. From here on something may be public, so nothing throws any more:
   *    whatever went wrong comes back as a warning, and a retry cannot post the same comments twice.
   */
  async publishReview(pr: PullRequest, request: PublishRequest, comments: ReviewComment[]): Promise<PublishedReview> {
    const target = this.mergeRequest(pr.url);
    const endpoint = mergeRequestEndpoint(target);
    const refs = readDiffRefs(pr);

    // The checks write nothing, so they all start at once: each is a glab command to wait for. Their answers are
    // read in this order, so the same refusal comes first as if they ran one after another.
    const supported = this.assertReviewsCanBePublished();
    const current = this.loadMergeRequest(target);
    const approvalState = request.event === "APPROVE"
      ? this.api(`${endpoint}/approvals`, "Could not check whether you may approve.")
        .then((output) => approvalStateSchema.parse(JSON.parse(output)))
      : undefined;
    // What is on the merge request now, to tell afterwards what this review added.
    const latestNotes = this.loadLatestNotes(endpoint);
    const earlierDrafts = this.loadDraftIds(endpoint);
    const currentPatch = this.loadPatch(pr.url);
    await Promise.allSettled([supported, current, approvalState, latestNotes, earlierDrafts, currentPatch]);

    await supported;
    const mergeRequest = await current;
    if (!sameRefs(mergeRequest.diff_refs, refs)) {
      throw new StalePullRequestError(
        "The merge request changed after the review was generated. Run Reviewonator again before publishing.",
      );
    }
    const approval = await approvalState;
    if (approval && !approval.user_has_approved && !approval.user_can_approve) {
      throw new Error("GitLab does not let you approve this merge request. Publish the review as a comment instead.");
    }
    // The newest by time need not have the highest id: GitLab dates a summary back to the start of its review.
    const lastNoteId = Math.max(0, ...(await latestNotes).map((note) => note.id));
    const earlier = await earlierDrafts;
    if (earlier.length > 0) throw new Error(describeOtherDrafts(earlier.length));
    const patch = await currentPatch;
    const drafts = comments.filter((comment) => comment.type === "line").map((comment) => ({
      location: `${comment.path}:${comment.line}`,
      body: { note: neutralizeQuickActions(comment.body), position: toPosition(patch, refs, comment) },
    }));

    const { created, refusal, overLimit } = await this.saveDrafts(endpoint, drafts);
    if (refusal) {
      // The comments already waited two minutes for a limit that did not pass; the cleanup does not wait again.
      const left = await this.deleteDrafts(endpoint, created, !overLimit);
      throw new Error(`${refusal}${describeLeftDrafts(left)}`);
    }
    // GitLab publishes every draft the user has, so one written in GitLab in the meantime would go out too.
    const pending = await this.loadDraftIds(endpoint).catch(() => undefined);
    const others = pending?.filter((id) => !created.includes(id));
    if (!others || others.length > 0) {
      const left = await this.deleteDrafts(endpoint, created);
      throw new Error(
        `${others ? describeOtherDrafts(others.length) : "Could not check your draft comments before publishing."}${describeLeftDrafts(left)}`,
      );
    }

    const summary = neutralizeQuickActions(request.body);
    const reviewerState = { COMMENT: "reviewed", REQUEST_CHANGES: "requested_changes", APPROVE: undefined }[request.event];
    const waitsBefore = this.limitWaits;
    const publishDrafts = () => this.publishDrafts(endpoint, {
      ...(summary.trim() ? { note: summary } : {}),
      ...(reviewerState ? { reviewer_state: reviewerState } : {}),
    }, created, lastNoteId);
    let outcome = await publishDrafts();
    // A refusal for the limit of requests is the one error after which the same publish is sent again, once, and
    // only with the proof that nothing went out. The minute passes first, unless a check has waited for it since.
    if (outcome.nothingIsPublic && isRefusedForLimit(outcome.publish)) {
      if (this.limitWaits === waitsBefore) await this.waitForLimit();
      outcome = await publishDrafts();
    }
    const { publish, remaining, unpublished } = outcome;
    const warnings: string[] = [];

    if (publish.exitCode !== 0) {
      if (outcome.nothingIsPublic) {
        const left = await this.deleteDrafts(endpoint, created);
        throw new Error(`GitLab did not publish the review. ${describeFailure(publish)}${describeLeftDrafts(left)}`);
      }
      // GitLab's own words here: something may be public, so nothing must read as "try again".
      warnings.push(
        remaining === undefined
          ? `GitLab reported an error, and Reviewonator could not check what was published: ${whatGlabSaid(publish)} Look at the merge request before you publish again.`
          : `GitLab reported an error while it published the review: ${whatGlabSaid(publish)}`,
      );
      if (unpublished.length > 0) {
        warnings.push(
          `${countOf(unpublished.length, "draft comment")} of this review remained in GitLab, possibly published already. `
          + "Look at the merge request before you publish or delete what remained.",
        );
      }
    } else if (remaining === undefined) {
      warnings.push("Reviewonator could not check whether GitLab published every comment. Look at the merge request.");
    } else if (unpublished.length > 0) {
      warnings.push(`${countOf(unpublished.length, "comment")} could not be published and stayed as drafts in GitLab.`);
    }

    let state = "COMMENTED";
    if (request.event === "APPROVE") {
      if (warnings.length > 0) {
        warnings.push("The merge request was not approved.");
      } else if (approval?.user_has_approved) {
        state = "APPROVED";
      } else {
        // GitLab answers 409 when the head moved, so an approval can never land on code nobody reviewed.
        const approved = await this.write(`${endpoint}/approve`, "POST", { sha: refs.head_sha });
        if (approved.exitCode === 0) state = "APPROVED";
        else warnings.push(`The review is published, but GitLab refused the approval: ${describeFailure(approved)}`);
      }
    }
    if (request.event === "REQUEST_CHANGES") {
      const recorded = await this.changeRequestWasRecorded(endpoint, lastNoteId).catch(() => undefined);
      if (recorded) state = "CHANGES_REQUESTED";
      else {
        warnings.push(
          recorded === undefined
            ? "Reviewonator could not check whether GitLab recorded the change request."
            : "The review is published, but GitLab did not record a change request. Only someone who may approve this merge request can request changes.",
        );
      }
    }
    return { url: pr.url, state, ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}) };
  }

  fileUrl(pr: PullRequest, path: string): string {
    return `${this.mergeRequest(pr.url).url}/-/blob/${pr.headRefOid}/${encodePath(path)}`;
  }

  commitUrl(pr: PullRequest, oid: string): string {
    return `${this.mergeRequest(pr.url).url}/-/commit/${oid}`;
  }

  async loadOverview(prUrl: string): Promise<PullRequestOverview> {
    const target = this.mergeRequest(prUrl);
    const [mergeRequest, commits, patch, issues] = await Promise.all([
      this.loadMergeRequest(target),
      this.loadCommits(target),
      this.loadPatch(prUrl),
      this.pages(`${mergeRequestEndpoint(target)}/closes_issues?per_page=100`, closedIssueSchema, "Could not load the linked issues."),
    ]);
    return describePullRequest(toPullRequest(target, mergeRequest, commits, patch), {
      headFetchRef: `refs/merge-requests/${target.iid}/head`,
      state: mergeRequestStates[mergeRequest.state] ?? "open",
      isDraft: mergeRequest.draft ?? false,
      labels: mergeRequest.labels,
      // An issue in an outside tracker, such as Jira, has no address on GitLab.
      linkedIssues: issues.flatMap((issue) => (issue.web_url ? [{ url: issue.web_url, title: issue.title }] : [])),
    });
  }

  async loadPatch(prUrl: string): Promise<string> {
    const target = this.mergeRequest(prUrl);
    const result = await this.glab(["mr", "diff", String(target.iid), "--repo", projectUrlForGlab(target), "--raw"]);
    if (result.exitCode !== 0) throw new Error(`Could not load the merge request diff. ${describeFailure(result)}`.trim());
    return unquotePatchPaths(result.stdout);
  }

  async loadDiscussion(prUrl: string): Promise<DiscussionEntry[]> {
    const target = this.mergeRequest(prUrl);
    const [mergeRequest, discussions] = await Promise.all([this.loadMergeRequest(target), this.loadDiscussions(target)]);
    const { items, threads } = parseMergeRequestDiscussion(discussions, { url: mergeRequestUrl(target), headSha: mergeRequest.sha });
    return describeDiscussion(items, threads);
  }

  async loadIssue(issueUrl: string): Promise<Issue> {
    const target = parseGitLabIssueUrl(issueUrl);
    this.assertHost(target);
    const endpoint = `${projectEndpoint(target)}/issues/${target.iid}`;
    const [issue, notes] = await Promise.all([
      this.api(endpoint, "Could not load the issue."),
      this.pages(`${endpoint}/notes?sort=asc&order_by=created_at&per_page=100`, issueNoteSchema, "Could not load the issue's comments."),
    ]);
    const parsed = gitLabIssueSchema.parse(JSON.parse(issue));
    return issueSchema.parse({
      url: parsed.web_url,
      number: parsed.iid,
      title: parsed.title,
      body: parsed.description ?? "",
      state: parsed.state === "closed" ? "closed" : "open",
      author: parsed.author.username,
      comments: notes
        .filter((note) => !note.system)
        .map((note) => ({ author: note.author.username, body: note.body, createdAt: note.created_at })),
    });
  }

  async loadChecks(prUrl: string): Promise<Check[]> {
    const { head_pipeline: pipeline } = await this.loadMergeRequest(this.mergeRequest(prUrl));
    if (!pipeline) return [];
    // The pipeline of a merge request from a fork can belong to the fork, so it is named by its own project.
    const endpoint = `projects/${pipeline.project_id}/pipelines/${pipeline.id}`;
    const [jobs, bridges] = await Promise.all([
      this.pages(`${endpoint}/jobs?per_page=100`, jobSchema, "Could not load the pipeline's jobs."),
      this.pages(`${endpoint}/bridges?per_page=100`, jobSchema, "Could not load the pipeline's jobs."),
    ]);
    return [...jobs, ...bridges].map((job) => checkSchema.parse({
      name: job.name,
      state: jobStates[job.status] ?? "pending",
      ...(job.stage ? { workflow: job.stage } : {}),
      ...(job.status === "failed" && job.allow_failure ? { description: "Allowed to fail" } : {}),
      ...(job.web_url ? { url: job.web_url } : {}),
    }));
  }

  async loadFile(prUrl: string, path: string, revision: "head" | "base"): Promise<string> {
    const target = this.mergeRequest(prUrl);
    assertRepositoryPath(path);
    const mergeRequest = await this.loadMergeRequest(target);
    // GitLab's base_sha is the merge base, the left side of the diff.
    const ref = revision === "head" ? mergeRequest.diff_refs.head_sha : mergeRequest.diff_refs.base_sha;
    const content = await this.loadFileAtRef(target, path, ref);
    if (content === null) throw new Error(`${path} does not exist at the ${revision} of the merge request.`);
    return content;
  }

  async clonePullRequest(prUrl: string, path: string): Promise<PullRequestClone> {
    const target = this.mergeRequest(prUrl);
    // glab starts elsewhere, see below, so the directory must not depend on where a command starts.
    const directory = resolve(path);
    const mergeRequest = await this.loadMergeRequest(target);
    // GitLab keeps the head of every merge request, also one from a fork, under refs/merge-requests on the
    // target project. Fetching it as part of the clone keeps the whole download inside one `glab` command.
    const headRef = `refs/remotes/origin/merge-requests/${target.iid}`;
    const clone = await this.glab([
      "repo", "clone", target.path, directory, "--",
      "--quiet", "--no-tags", "--no-checkout",
      "--config", `remote.origin.fetch=+refs/merge-requests/${target.iid}/head:${headRef}`,
    ], undefined, {
      // Started inside a checkout, glab takes the server from that checkout's remote. So it starts where there is none.
      cwd: tmpdir(),
      env: { ...cloneEnvironment, GITLAB_HOST: this.host },
    });
    if (clone.exitCode !== 0) throw new Error(`Could not clone ${target.path}. ${describeFailure(clone)}`.trim());
    const cloned = await checkOutPullRequestHead(this.runner, directory, headRef, `refs/remotes/origin/${mergeRequest.target_branch}`);
    // The clone must hold the commit the merge request names, not another project's or a newer push.
    if (cloned.headOid !== mergeRequest.sha) {
      throw new Error(
        `The clone in ${directory} is not this merge request: it is at ${cloned.headOid}, and the merge request is at `
        + `${mergeRequest.sha}. Clone again into another directory.`,
      );
    }
    return cloned;
  }

  private mergeRequest(prUrl: string): MergeRequestTarget {
    const target = parseMergeRequestUrl(prUrl);
    this.assertHost(target);
    return target;
  }

  private assertHost(target: GitLabProject): void {
    if (target.host !== this.host) throw new Error(`Expected a URL on ${this.host}, not on ${target.host}.`);
  }

  private async loadMergeRequest(target: MergeRequestTarget): Promise<MergeRequest> {
    const output = await this.api(mergeRequestEndpoint(target), "Could not load the merge request.");
    const mergeRequest = mergeRequestSchema.parse(JSON.parse(output));
    const { sha, diff_refs: refs } = mergeRequest;
    if (!sha || !refs || refs.head_sha !== sha) {
      throw new Error("GitLab is still preparing the diff of this merge request. Try again in a moment.");
    }
    return { ...mergeRequest, sha, diff_refs: refs };
  }

  private async assertReviewsCanBePublished(): Promise<void> {
    const { version } = z.object({ version: z.string() }).parse(JSON.parse(await this.api("version", "Could not read the GitLab version.")));
    const [major, minor] = version.split(".").map(Number);
    const [firstMajor, firstMinor] = firstVersionWithReviews;
    // A version that cannot be read counts as too old: an older GitLab would publish the comments and drop the rest.
    if (!(major > firstMajor || (major === firstMajor && minor >= firstMinor))) {
      throw new UnsupportedByHostError(
        this.name,
        `Publishing a review needs GitLab ${firstMajor}.${firstMinor} or newer, and ${this.host} runs ${version}.`,
      );
    }
  }

  /**
   * Saves the comments as drafts, a few at a time, because each is a glab command to wait for. It never throws:
   * once GitLab refuses a comment no further one starts, and the answer comes only when every comment that was on
   * its way has arrived. A draft that arrived after the others were removed would stay in GitLab and go out with
   * the user's next review. Of several refusals, the one first in the review is named.
   */
  private async saveDrafts(
    endpoint: string,
    drafts: Array<{ location: string; body: unknown }>,
  ): Promise<{ created: number[]; refusal?: string; overLimit: boolean }> {
    const created: number[] = [];
    const refusals: string[] = [];
    let overLimit = false;
    let next = 0;
    const saveNext = async (): Promise<void> => {
      while (refusals.length === 0 && next < drafts.length) {
        const index = next++;
        const draft = drafts[index];
        const result = await this.write(`${endpoint}/draft_notes`, "POST", draft.body);
        const saved = result.exitCode === 0 ? draftNoteSchema.safeParse(parseJson(result.stdout)) : undefined;
        if (!saved?.success) {
          // A comment GitLab did not take for its limit of requests has nothing wrong with it.
          const limited = isRefusedForLimit(result);
          overLimit ||= limited;
          refusals[index] = limited
            ? `The review was not published. ${describeFailure(result)}`
            : `GitLab rejected the comment on ${draft.location}. ${describeFailure(result)}`;
          continue;
        }
        created.push(saved.data.id);
        // Such a draft fails only when it is published, after the other comments went out. So it ends here.
        if (!saved.data.line_code) {
          refusals[index] = `GitLab could not place the comment on ${draft.location} in the diff of the merge request.`;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(draftsSavedAtOnce, drafts.length) }, saveNext));
    return { created, refusal: refusals.find((refusal) => refusal !== undefined), overLimit };
  }

  /** The user's own draft comments on the merge request. GitLab shows nobody else's. */
  private async loadDraftIds(endpoint: string): Promise<number[]> {
    const drafts = await this.pages(`${endpoint}/draft_notes?per_page=100`, draftNoteSchema, "Could not load your draft comments.");
    return drafts.map((draft) => draft.id);
  }

  /** Deletes the drafts this review created and returns the ones GitLab would not delete. */
  private async deleteDrafts(endpoint: string, ids: number[], waitsForLimit = true): Promise<number[]> {
    const left: number[] = [];
    let overLimit = false;
    for (const id of ids) {
      // Once GitLab has refused a removal for its limit of requests, the next one would only be refused too.
      const result: CommandResult | undefined = overLimit
        ? undefined
        : await this.write(`${endpoint}/draft_notes/${id}`, "DELETE", undefined, waitsForLimit);
      if (result?.exitCode === 0) continue;
      left.push(id);
      overLimit ||= result !== undefined && isRefusedForLimit(result);
    }
    return left;
  }

  /**
   * Asks GitLab to publish the drafts and reads back what became of them. GitLab answers an error also after it
   * has published the comments, so only reading back tells what is public.
   */
  private async publishDrafts(endpoint: string, body: unknown, created: number[], lastNoteId: number) {
    // The one request that is never sent again on a refusal alone: it makes the review public.
    const publish = await this.write(`${endpoint}/draft_notes/bulk_publish`, "POST", body, false);
    const remaining = await this.loadDraftIds(endpoint).catch(() => undefined);
    const unpublished = remaining?.filter((id) => created.includes(id)) ?? [];
    // GitLab publishes the comments one by one and removes the drafts only at the end. Drafts that are all still
    // there therefore do not prove that nothing went out; only the merge request without a new note does.
    const nothingIsPublic = publish.exitCode !== 0
      && remaining !== undefined
      && unpublished.length === created.length
      && !(await this.somethingWasPosted(endpoint, lastNoteId));
    return { publish, remaining, unpublished, nothingIsPublic };
  }

  /**
   * Whether the merge request has anything new from the user: a comment, the summary, or the system note of a
   * decision, which GitLab may record before it publishes the comments.
   */
  private async somethingWasPosted(endpoint: string, lastNoteId: number): Promise<boolean> {
    try {
      const username = await this.loadOwnUsername();
      return (await this.loadLatestNotes(endpoint)).some((note) => note.id > lastNoteId && note.author.username === username);
    } catch {
      // Not knowing must count as "maybe posted", or a retry could post the same review twice.
      return true;
    }
  }

  /**
   * GitLab quietly records a plain review for someone who may not request changes, so this asks what it recorded.
   * The reviewers list says it for a reviewer. Someone GitLab could not add as one, such as the author or a second
   * reviewer where only one is allowed, still gets the system note of a change request.
   */
  private async changeRequestWasRecorded(endpoint: string, lastNoteId: number): Promise<boolean> {
    const [username, reviewers] = await Promise.all([
      this.loadOwnUsername(),
      this.pages(`${endpoint}/reviewers?per_page=100`, reviewerSchema, "Could not load the reviewers."),
    ]);
    const own = reviewers.find((reviewer) => reviewer.user.username === username);
    if (own) return own.state === "requested_changes";
    return (await this.loadLatestNotes(endpoint)).some((note) =>
      note.system && note.id > lastNoteId && note.author.username === username && note.body === changeRequestNote);
  }

  /** The newest comments and system notes of the merge request, newest first. */
  private async loadLatestNotes(endpoint: string) {
    const output = await this.api(`${endpoint}/notes?sort=desc&order_by=created_at&per_page=20`, "Could not load the latest comments.");
    return z.array(latestNoteSchema).parse(JSON.parse(output));
  }

  private async loadOwnUsername(): Promise<string> {
    return z.object({ username: z.string() }).parse(JSON.parse(await this.api("user", "Could not load your GitLab account."))).username;
  }

  private loadCommits(target: MergeRequestTarget) {
    return this.pages(`${mergeRequestEndpoint(target)}/commits?per_page=100`, commitSchema, "Could not load the commits.");
  }

  private loadDiscussions(target: MergeRequestTarget) {
    return this.pages(
      `${mergeRequestEndpoint(target)}/discussions?per_page=100`,
      gitLabDiscussionSchema,
      "Could not load the merge request discussion.",
    );
  }

  private async loadFileVersion(
    target: GitLabProject,
    objectId: string | undefined,
    path: string,
    ref: string,
  ): Promise<string | null> {
    if (!objectId || /^0+$/.test(objectId)) return null;
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(objectId)) {
      const blob = await this.callApi(`${projectEndpoint(target)}/repository/blobs/${objectId}/raw`);
      if (blob.exitCode === 0) return validateTextFile(blob.stdout, path);
      if (!isNotFound(blob)) throw new Error(`Could not load ${path} from GitLab. ${describeFailure(blob)}`.trim());
    }
    return this.loadFileAtRef(target, path, ref);
  }

  private async loadFileAtRef(target: GitLabProject, path: string, ref: string): Promise<string | null> {
    const file = await this.callApi(
      `${projectEndpoint(target)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`,
    );
    if (file.exitCode === 0) return validateTextFile(file.stdout, path);
    if (isNotFound(file)) return null;
    throw new Error(`Could not load ${path} from GitLab. ${describeFailure(file)}`.trim());
  }

  /** Every page of a list, which `glab` prints as one JSON object per line. */
  private async pages<T>(endpoint: string, itemSchema: z.ZodType<T>, errorMessage: string): Promise<T[]> {
    const output = await this.api(endpoint, errorMessage, ["--paginate", "--output", "ndjson"]);
    return output.split("\n").filter((line) => line.trim() !== "").map((line) => itemSchema.parse(JSON.parse(line)));
  }

  private async api(endpoint: string, errorMessage: string, flags: string[] = [], body?: unknown): Promise<string> {
    const result = await this.callApi(endpoint, flags, body);
    if (result.exitCode !== 0) throw new Error(`${errorMessage} ${describeFailure(result)}`.trim());
    return result.stdout;
  }

  /**
   * A request that changes something on GitLab. A command that cannot even run counts as refused,
   * so publishing never throws once something may be public.
   */
  private write(endpoint: string, method: string, body?: unknown, waitsForLimit = true): Promise<CommandResult> {
    return this.callApi(endpoint, ["--method", method], body, waitsForLimit).catch((error: unknown) => ({
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: 1,
    }));
  }

  /**
   * A request to GitLab's API. One that GitLab refuses for its limit of requests waits a minute and is sent again:
   * `glab api` gives such a refusal back at once, where glab's own commands, such as `glab mr diff`, wait for the
   * limit themselves. GitLab checks its limits before it does what a request asks.
   */
  private async callApi(endpoint: string, flags: string[] = [], body?: unknown, waitsForLimit = true): Promise<CommandResult> {
    // Without the header an older glab does not say that the body is JSON, and GitLab then ignores every field in it.
    const input = body !== undefined ? ["--input", "-", "--header", "Content-Type: application/json"] : [];
    for (let pauses = 0; ; pauses += 1) {
      const result = await this.glab(
        ["api", endpoint, "--hostname", this.host, ...flags, ...input],
        body !== undefined ? JSON.stringify(body) : undefined,
      );
      if (!waitsForLimit || pauses === limitPauses || !isRefusedForLimit(result)) return result;
      await this.waitForLimit();
    }
  }

  /** Lets the minute of GitLab's limit pass. Requests that were refused together wait for the same minute. */
  private waitForLimit(): Promise<void> {
    if (!this.limitWait) {
      this.limitWaits += 1;
      this.tellWaiting(describeLimitPause);
      this.limitWait = this.pause(limitPause).finally(() => {
        this.limitWait = undefined;
        this.tellWaiting(undefined);
      });
    }
    return this.limitWait;
  }

  private tellWaiting(reason: string | undefined): void {
    for (const listener of this.waitListeners) listener(reason);
  }

  private glab(args: string[], input?: string, options: RunOptions = {}): Promise<CommandResult> {
    const env = { ...withoutUsageReports, ...this.hiddenCredentials, ...options.env };
    return this.runner.run("glab", args, input, { ...options, env }).catch((error: unknown) => {
      if (isMissingExecutable(error)) {
        throw new Error("GitLab CLI (glab) is required. Install it from https://gitlab.com/gitlab-org/cli#installation");
      }
      throw error;
    });
  }
}

const projectEndpoint = (project: GitLabProject) => `projects/${encodeURIComponent(project.path)}`;

const mergeRequestEndpoint = (target: MergeRequestTarget) => `${projectEndpoint(target)}/merge_requests/${target.iid}`;

/** The project's address for `glab`, which knows a server by its name alone and refuses a port. */
function projectUrlForGlab(project: GitLabProject): string {
  const url = new URL(project.url);
  url.port = "";
  return url.href;
}

/** The address of the merge request on the server and in the project the user named, whatever GitLab calls it. */
const mergeRequestUrl = (target: MergeRequestTarget) => `${target.url}/-/merge_requests/${target.iid}`;

/** The commits a merge request's diff was made between. A review must be published against the same ones. */
function readDiffRefs(pr: PullRequest): DiffRefs {
  return diffRefsSchema.parse(pr.diffRefs);
}

function toPullRequest(
  target: MergeRequestTarget,
  mergeRequest: MergeRequest,
  commits: z.infer<typeof commitSchema>[],
  patch: string,
): PullRequest {
  const files = summarizePatch(patch);
  return pullRequestSchema.parse({
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    author: { login: mergeRequest.author.username },
    baseRefName: mergeRequest.target_branch,
    // Like on GitHub: the commit of the target branch the diff was made against. The merge base can be older.
    baseRefOid: mergeRequest.diff_refs.start_sha,
    body: mergeRequest.description ?? "",
    changedFiles: files.length,
    // GitLab lists the newest commit first and knows a commit's author only by name.
    commits: [...commits].reverse().map((commit) => ({
      oid: commit.id,
      messageHeadline: commit.title,
      committedDate: commit.committed_date,
      authors: [{
        login: commit.author_name === mergeRequest.author.name ? mergeRequest.author.username : commit.author_name,
      }],
    })),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    files: files.map((file) => ({ path: file.path, additions: file.additions, deletions: file.deletions })),
    headRefName: mergeRequest.source_branch,
    headRefOid: mergeRequest.sha,
    id: String(mergeRequest.id),
    number: mergeRequest.iid,
    title: mergeRequest.title,
    url: mergeRequestUrl(target),
    diffRefs: mergeRequest.diff_refs,
  });
}

const sameRefs = (left: DiffRefs, right: DiffRefs) =>
  left.base_sha === right.base_sha && left.start_sha === right.start_sha && left.head_sha === right.head_sha;

/** Where GitLab places a comment: an added line by its new number, a removed one by its old, an unchanged one by both. */
function toPosition(patch: string, refs: DiffRefs, comment: ReviewComment) {
  const line = comment.path && comment.line && comment.side
    ? locateDiffLine(patch, { path: comment.path, line: comment.line, side: comment.side })
    : undefined;
  if (!line) {
    throw new Error(`Comment ${comment.id} (${comment.path}:${comment.line}) is not on a line of the merge request diff.`);
  }
  return {
    position_type: "text",
    ...refs,
    old_path: line.previousPath,
    new_path: line.path,
    ...(line.oldLine !== undefined ? { old_line: line.oldLine } : {}),
    ...(line.newLine !== undefined ? { new_line: line.newLine } : {}),
  };
}

const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const describeOtherDrafts = (count: number) => `You have ${countOf(count, "unpublished draft comment")} on this merge request in GitLab. `
  + "Publishing this review would send them too. Publish or delete them in GitLab first.";

const describeLeftDrafts = (left: number[]) => left.length === 0
  ? ""
  : ` ${countOf(left.length, "draft comment")} could not be removed. Delete them in GitLab before you publish again.`;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isNotFound(result: CommandResult): boolean {
  return /HTTP 404/.test(result.stderr);
}

/** GitLab answers 429 to a request over one of its limits; `glab api` prints the status, as for 404 above. */
function isRefusedForLimit(result: CommandResult): boolean {
  return result.exitCode !== 0 && /HTTP 429/.test(result.stderr);
}

/** What went wrong, in words for the person. A request reaches this refused for the limit only after it waited. */
function describeFailure(result: CommandResult): string {
  return isRefusedForLimit(result) ? describeLastingLimit : whatGlabSaid(result);
}

/** What `glab` said went wrong, without its own name in front. */
function whatGlabSaid(result: CommandResult): string {
  return (result.stderr.trim() || result.stdout.trim()).replace(/^glab: /, "");
}
