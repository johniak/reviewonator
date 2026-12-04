import { parsePatchFiles } from "@pierre/diffs";
import { z } from "zod";
import type { PullRequest } from "../domain/pull-request";
import type { PullRequestDiscussionItem } from "../domain/discussion";
import {
  commentEditSchema,
  isLineInDiff,
  publishRequestSchema,
  reviewDocumentSchema,
  revisionRequestSchema,
  userCommentInputSchema,
  validateReviewLocations,
  type PublishRequest,
  type ReviewComment,
  type ReviewDocument,
  type RevisionRequest,
} from "../domain/review";
import {
  StalePullRequestError,
  UnsupportedByHostError,
  type FileContext,
  type FileRevision,
  type PublishedReview,
  type ReviewHost,
} from "../host/review-host";
import { isUserOwned, mergeAgentComments, reconcileAgentInput } from "./user-owned-comments";

export type SessionResult =
  | {
      status: "revision_requested";
      selectedCommentIds: RevisionRequest["selectedCommentIds"];
      rejectedCommentIds: RevisionRequest["rejectedCommentIds"];
      requests: RevisionRequest["requests"];
      newThreads: RevisionRequest["newThreads"];
      threadReplies: RevisionRequest["threadReplies"];
      dismissedThreads: RevisionRequest["dismissedThreads"];
    }
  | { status: "published"; review: PublishedReview }
  | { status: "cancelled" };

export type AgentWaitResult =
  | (Extract<SessionResult, { status: "revision_requested" }> & { review: ReviewDocument })
  | Exclude<SessionResult, { status: "revision_requested" }>;

const viewedFileRequestSchema = z.object({ path: z.string().min(1), viewed: z.boolean() });

export { StalePullRequestError };
export class ClosedSessionError extends Error {}
/** A user comment change the session refuses; the message is meant for the user. */
export class CommentChangeError extends Error {}

type AgentRequest = Extract<SessionResult, { status: "revision_requested" }>;

export type ReviewSessionOptions = {
  /** Opens the session before the agent has reviewed; the agent sends its work with `deliver`. */
  early?: boolean;
};

export class ReviewSession {
  private state: "open" | "publishing" | "closed" = "open";
  private currentReview: ReviewDocument;
  private readonly resultPromise: Promise<SessionResult>;
  private resolveResult!: (result: SessionResult) => void;
  private readonly fileRevisions = new Map<string, FileRevision>();
  /** User comments the user deleted, so an agent echoing an older review cannot bring them back. */
  private readonly deletedUserCommentIds = new Set<string>();
  private readonly fileContextCache = new Map<string, Promise<FileContext>>();
  private pendingAgentRequests: AgentRequest[] = [];
  private activeAgentRequest?: AgentRequest;
  /** Set while an early session waits for the agent's final delivery. */
  private reviewing: { startedAt: string } | null;
  /** The user's requests sent while reviewing, merged into one and released after the final delivery. */
  private queuedAgentRequest?: AgentRequest;
  private agentWaiters: ((result: AgentWaitResult) => void)[] = [];
  private changeVersion = 0;
  private changeWaiters: ((version: number | null) => void)[] = [];
  /** What the host makes Reviewonator wait for at this moment, in a sentence for the person. */
  private hostWait: string | undefined;
  private readonly viewedFiles: Set<string>;

  constructor(
    readonly pullRequest: PullRequest,
    readonly patch: string,
    review: ReviewDocument,
    private readonly host: ReviewHost,
    readonly discussion: PullRequestDiscussionItem[] = [],
    readonly live = false,
    viewedFiles: string[] = [],
    options: ReviewSessionOptions = {},
  ) {
    if (options.early && !live) throw new Error("Early review mode requires a live session.");
    this.reviewing = options.early ? { startedAt: new Date().toISOString() } : null;
    this.currentReview = review;
    this.viewedFiles = new Set(viewedFiles);
    this.resultPromise = new Promise((resolve) => {
      this.resolveResult = resolve;
    });
    host.onWaiting?.((reason) => {
      this.hostWait = reason;
      // Only a publish makes the page wait with nothing to show, so only then does the page hear of it.
      if (this.state === "publishing") this.notifyChanged();
    });
    for (const file of parsePatchFiles(patch, "reviewonator-context", true).flatMap((item) => item.files)) {
      this.fileRevisions.set(file.name, {
        path: file.name,
        previousPath: file.prevName,
        oldObjectId: file.prevObjectId,
        newObjectId: file.newObjectId,
      });
    }
  }

  get review(): ReviewDocument {
    return this.currentReview;
  }

  get version(): number {
    return this.changeVersion;
  }

  get isOpen(): boolean {
    return this.state === "open";
  }

  snapshot() {
    return {
      pullRequest: this.pullRequest,
      patch: this.patch,
      review: this.review,
      live: this.live,
      version: this.version,
      reviewing: this.reviewing,
      agentPending: !this.reviewing && Boolean(this.activeAgentRequest || this.pendingAgentRequests.length),
      discussion: this.discussion,
      host: this.host.name,
      /** What this host cannot do, so the page does not offer it. */
      unsupported: this.host.setFileViewed ? [] : ["viewedFiles" as const],
      /** What the host makes a publish wait for at this moment, such as its limit of requests. */
      waitingForHost: this.state === "publishing" ? this.hostWait ?? null : null,
      viewedFiles: [...this.viewedFiles],
      fileUrls: Object.fromEntries(
        this.pullRequest.files.map((file) => [file.path, this.host.fileUrl(this.pullRequest, file.path)]),
      ),
      commitUrls: Object.fromEntries(
        this.pullRequest.commits.map((commit) => [commit.oid, this.host.commitUrl(this.pullRequest, commit.oid)]),
      ),
    };
  }

  requestRevision(input: unknown): void {
    this.assertOpen();
    if (this.live && !this.reviewing && (this.activeAgentRequest || this.pendingAgentRequests.length > 0)) {
      throw new Error("The AI agent is already working on the previous request.");
    }
    const request = revisionRequestSchema.parse(input);
    const knownIds = new Set(this.review.comments.map((comment) => comment.id));
    const threadsById = new Map(this.review.userThreads.map((thread) => [thread.id, thread]));
    const selectedCommentIds = [...new Set(request.selectedCommentIds)];
    const rejectedCommentIds = [...new Set(request.rejectedCommentIds)];
    const unknownIds = [
      ...request.requests.map(({ commentId }) => commentId),
      ...selectedCommentIds,
      ...rejectedCommentIds,
    ]
      .filter((id) => !knownIds.has(id));
    if (unknownIds.length > 0) {
      throw new Error(`Unknown review comment ids: ${unknownIds.join(", ")}`);
    }
    const duplicateThreadIds = request.newThreads
      .map(({ id }) => id)
      .filter((id) => threadsById.has(id));
    if (duplicateThreadIds.length > 0) {
      throw new Error(`User comment thread ids already exist: ${[...new Set(duplicateThreadIds)].join(", ")}`);
    }
    const unknownThreadIds = [
      ...request.threadReplies.map(({ threadId }) => threadId),
      ...request.dismissedThreads.map(({ threadId }) => threadId),
    ].filter((id) => !threadsById.has(id));
    if (unknownThreadIds.length > 0) {
      throw new Error(`Unknown user comment thread ids: ${[...new Set(unknownThreadIds)].join(", ")}`);
    }
    for (const { threadId } of request.threadReplies) {
      const thread = threadsById.get(threadId)!;
      if (thread.dismissed) throw new Error(`Cannot reply to dismissed user comment thread: ${threadId}`);
      if (thread.findingId) throw new Error(`Cannot reply to a user comment thread converted to a finding: ${threadId}`);
      if (thread.messages.at(-1)?.author !== "agent") {
        throw new Error(`Cannot reply before the agent responds to user comment thread: ${threadId}`);
      }
    }
    for (const { threadId } of request.dismissedThreads) {
      if (threadsById.get(threadId)!.dismissed) {
        throw new Error(`User comment thread is already dismissed: ${threadId}`);
      }
    }
    if (this.reviewing) {
      const commentsById = new Map(this.review.comments.map((comment) => [comment.id, comment]));
      const awaitingReply = [
        ...request.requests.map(({ commentId }) => commentsById.get(commentId)!.discussion?.at(-1)?.author),
        ...request.dismissedThreads.map(({ threadId }) => threadsById.get(threadId)!.messages.at(-1)?.author),
      ].includes("user");
      if (awaitingReply) throw new CommentChangeError("The AI agent has not replied to this discussion yet.");
    }
    const unknownPaths = request.newThreads
      .map(({ path }) => path)
      .filter((path) => !this.fileRevisions.has(path));
    if (unknownPaths.length > 0) {
      throw new Error(`New user comment threads target files outside this pull request: ${[...new Set(unknownPaths)].join(", ")}`);
    }
    const result = {
      status: "revision_requested",
      selectedCommentIds,
      rejectedCommentIds,
      requests: request.requests,
      newThreads: request.newThreads,
      threadReplies: request.threadReplies,
      dismissedThreads: request.dismissedThreads,
    } as const;
    if (!this.live) {
      this.complete(result);
      return;
    }
    this.applyHumanRevision(result);
    if (this.reviewing) {
      this.queuedAgentRequest = mergeQueuedRequests(this.queuedAgentRequest, result);
    } else {
      this.pendingAgentRequests.push(result);
      this.releaseAgentWaiter();
    }
    this.notifyChanged();
  }

  /**
   * Takes the agent's work in an early session: first About this PR, then the final review with every
   * finding. The user's comments, threads, and decisions made meanwhile stay, and the final delivery
   * releases the requests the user queued.
   */
  deliver(input: unknown, final: boolean): void {
    this.assertOpen();
    if (!this.reviewing) throw new Error("The AI agent has already delivered its review.");
    const delivered = reviewDocumentSchema.parse(input);
    validateReviewLocations(delivered, this.patch);
    this.validateDocumentIdentity(delivered);
    for (const comment of delivered.comments) {
      if (comment.author === "user") {
        throw new Error(`The agent cannot deliver comment ${comment.id} as written by the user.`);
      }
      if (comment.edited) throw new Error(`Only the user can mark comment ${comment.id} as edited.`);
      if (comment.id.startsWith("H")) {
        throw new Error(`Comment ids starting with H are reserved for the user's comments: ${comment.id}`);
      }
      if (comment.included || comment.rejected) throw new Error(`New finding ${comment.id} must start pending.`);
      if ((comment.discussion?.length ?? 0) > 0) {
        throw new Error(`The agent cannot start a discussion on new finding ${comment.id}.`);
      }
    }
    if (delivered.userThreads.length > 0) throw new Error("The agent cannot create user discussion threads.");
    if (!final && delivered.comments.length > 0) {
      throw new Error("A delivery before the final one cannot contain findings.");
    }
    const briefing = delivered.briefing ?? this.review.briefing;
    this.currentReview = final
      ? {
          ...this.review,
          ...(briefing ? { briefing } : {}),
          summary: delivered.summary,
          recommendation: delivered.recommendation,
          comments: [...delivered.comments, ...this.review.comments.filter(isUserOwned)],
        }
      : {
          ...this.review,
          ...(briefing ? { briefing } : {}),
          summary: delivered.summary || this.review.summary,
        };
    if (final) {
      this.reviewing = null;
      const queued = this.queuedAgentRequest && this.withoutDeletedItems(this.queuedAgentRequest);
      this.queuedAgentRequest = undefined;
      if (queued) {
        this.pendingAgentRequests.push(queued);
        this.releaseAgentWaiter();
      }
    }
    this.notifyChanged();
  }

  waitForAgentRequest(): Promise<AgentWaitResult> {
    if (this.state === "closed") {
      return this.resultPromise.then((result) => result.status === "revision_requested"
        ? this.agentResult(result)
        : result);
    }
    if (this.activeAgentRequest) return Promise.resolve(this.agentResult(this.activeAgentRequest));
    const next = this.pendingAgentRequests.shift();
    if (next) {
      this.activeAgentRequest = next;
      return Promise.resolve(this.agentResult(next));
    }
    return new Promise((resolve) => this.agentWaiters.push(resolve));
  }

  respond(input: unknown): void {
    this.assertOpen();
    if (!this.live) throw new Error("Agent responses require a live review session.");
    if (this.reviewing) throw new Error("The AI agent has not delivered its review yet.");
    if (!this.activeAgentRequest) throw new Error("There is no user request waiting for an agent response.");
    const discussedIds = new Set(this.activeAgentRequest.requests.map(({ commentId }) => commentId));
    const nextReview = reviewDocumentSchema.parse(
      reconcileAgentInput(input, this.review.comments, discussedIds, this.deletedUserCommentIds),
    );
    validateReviewLocations(nextReview, this.patch);
    this.validateAgentResponse(nextReview);
    this.currentReview = {
      ...nextReview,
      comments: mergeAgentComments(this.review.comments, nextReview.comments, discussedIds, this.deletedUserCommentIds),
    };
    this.activeAgentRequest = undefined;
    this.notifyChanged();
    this.releaseAgentWaiter();
  }

  addUserComment(input: unknown): ReviewComment {
    this.assertOpen();
    const { path, line, side, body } = userCommentInputSchema.parse(input);
    if (!isLineInDiff(this.patch, { path, line, side })) {
      throw new CommentChangeError(`Comments can only be placed on lines inside the pull request diff: ${path}:${line}`);
    }
    const ids = new Set(this.review.comments.map(({ id }) => id));
    let number = 1;
    while (ids.has(`H${number}`) || this.deletedUserCommentIds.has(`H${number}`)) number += 1;
    const comment: ReviewComment = { id: `H${number}`, type: "line", author: "user", path, line, side, body };
    this.replaceComments([...this.review.comments, comment]);
    return comment;
  }

  editComment(id: string, input: unknown): ReviewComment {
    this.assertOpen();
    const { body, severity } = commentEditSchema.parse(input);
    const current = this.findComment(id);
    if (current.discussion?.at(-1)?.author === "user") {
      throw new CommentChangeError("The AI agent is checking this comment. Edit it after the agent responds.");
    }
    const byUser = current.author === "user";
    if (!byUser && severity !== undefined) throw new CommentChangeError("Only comments you wrote can change severity.");
    const { severity: currentSeverity, ...rest } = current;
    const nextSeverity = severity === undefined ? currentSeverity : severity ?? undefined;
    const updated: ReviewComment = {
      ...rest,
      ...(nextSeverity ? { severity: nextSeverity } : {}),
      body,
      ...(byUser ? {} : { edited: true }),
    };
    this.replaceComments(this.review.comments.map((comment) => comment.id === id ? updated : comment));
    return updated;
  }

  deleteUserComment(id: string): void {
    this.assertOpen();
    if (this.findComment(id).author !== "user") throw new CommentChangeError("Only comments you wrote can be deleted.");
    this.deletedUserCommentIds.add(id);
    this.replaceComments(this.review.comments.filter((comment) => comment.id !== id));
  }

  waitForChange(afterVersion: number): Promise<number | null> {
    if (this.changeVersion > afterVersion) return Promise.resolve(this.changeVersion);
    if (this.state === "closed") return Promise.resolve(null);
    return new Promise((resolve) => this.changeWaiters.push(resolve));
  }

  loadFileContext(path: string): Promise<FileContext> {
    const revision = this.fileRevisions.get(path);
    if (!revision) {
      throw new Error(`File is not part of this pull request: ${path}`);
    }
    const cached = this.fileContextCache.get(path);
    if (cached) return cached;
    const request = this.host.loadFileContext(this.pullRequest, revision);
    this.fileContextCache.set(path, request);
    request.catch(() => this.fileContextCache.delete(path));
    return request;
  }

  async setFileViewed(input: unknown): Promise<string[]> {
    this.assertOpen();
    const { path, viewed } = viewedFileRequestSchema.parse(input);
    if (!this.fileRevisions.has(path)) {
      throw new Error(`File is not part of this pull request: ${path}`);
    }
    if (!this.host.setFileViewed) {
      throw new UnsupportedByHostError(this.host.name, `${this.host.name} does not support marking files as viewed.`);
    }
    await this.host.setFileViewed(this.pullRequest, path, viewed);
    if (viewed) this.viewedFiles.add(path);
    else this.viewedFiles.delete(path);
    return [...this.viewedFiles];
  }

  async publish(input: unknown): Promise<PublishedReview> {
    this.assertOpen();
    if (this.reviewing) throw new CommentChangeError("Publishing is available when the AI finishes its review.");
    const request = publishRequestSchema.parse(input);
    const byId = new Map(this.review.comments.map((comment) => [comment.id, comment]));
    const selectedIds = [...new Set(request.selectedCommentIds)];
    const selectedComments = selectedIds.map((id) => {
      const comment = byId.get(id);
      if (!comment) {
        throw new Error(`Unknown review comment id: ${id}`);
      }
      return comment;
    });

    this.state = "publishing";
    // A wait that began earlier, as for the contents of a file, now holds the publish up, so the page hears of it.
    if (this.hostWait) this.notifyChanged();
    try {
      const currentHead = await this.host.getHeadSha(this.pullRequest.url);
      if (currentHead !== this.pullRequest.headRefOid) {
        throw new StalePullRequestError(
          "New commits were pushed after the review was generated. Run Reviewonator again before publishing.",
        );
      }
      const published = await this.host.publishReview(
        this.pullRequest,
        { ...request, selectedCommentIds: selectedIds },
        selectedComments,
      );
      this.complete({ status: "published", review: published });
      return published;
    } catch (error) {
      this.state = "open";
      throw error;
    }
  }

  cancel(): void {
    this.assertOpen();
    this.complete({ status: "cancelled" });
  }

  waitForResult(): Promise<SessionResult> {
    return this.resultPromise;
  }

  private assertOpen(): void {
    if (this.state !== "open") {
      throw new ClosedSessionError("This review session is no longer open.");
    }
  }

  private complete(result: SessionResult): void {
    this.state = "closed";
    this.resolveResult(result);
    const agentResult = result.status === "revision_requested" ? this.agentResult(result) : result;
    for (const resolve of this.agentWaiters.splice(0)) resolve(agentResult);
    for (const resolve of this.changeWaiters.splice(0)) resolve(null);
  }

  private applyHumanRevision(request: AgentRequest): void {
    const selected = new Set(request.selectedCommentIds);
    const rejected = new Set(request.rejectedCommentIds);
    const findingReplies = new Map(request.requests.map(({ commentId, message }) => [commentId, message]));
    const comments = this.review.comments.map((comment) => {
      const message = findingReplies.get(comment.id);
      return {
        ...comment,
        included: selected.has(comment.id) || undefined,
        rejected: rejected.has(comment.id) || undefined,
        discussion: message ? [
          ...(comment.discussion ?? []),
          { id: crypto.randomUUID(), author: "user" as const, body: message },
        ] : comment.discussion,
      };
    });
    const replies = new Map(request.threadReplies.map(({ threadId, message }) => [threadId, message]));
    const dismissals = new Map(request.dismissedThreads.map(({ threadId, reason }) => [threadId, reason]));
    const userThreads = this.review.userThreads.map((thread) => {
      const reply = replies.get(thread.id);
      const dismissalReason = dismissals.get(thread.id);
      if (reply) {
        return {
          ...thread,
          messages: [...thread.messages, { id: crypto.randomUUID(), author: "user" as const, body: reply }],
        };
      }
      if (dismissalReason) return { ...thread, dismissed: true, dismissalReason };
      return thread;
    });
    for (const thread of request.newThreads) {
      userThreads.push({
        id: thread.id,
        path: thread.path,
        line: thread.line,
        side: thread.side,
        messages: [{ id: crypto.randomUUID(), author: "user", body: thread.message }],
      });
    }
    this.currentReview = { ...this.review, comments, userThreads };
  }

  private validateDocumentIdentity(next: ReviewDocument): void {
    if (new URL(next.prUrl).href !== new URL(this.review.prUrl).href) {
      throw new Error("The agent response belongs to a different pull request.");
    }
    if (JSON.stringify(next.languages) !== JSON.stringify(this.review.languages)) {
      throw new Error("The agent cannot change review language settings during a live session.");
    }
  }

  /** Drops queued items whose comment the user deleted; returns nothing when no item is left. */
  private withoutDeletedItems(request: AgentRequest): AgentRequest | undefined {
    const commentIds = new Set(this.review.comments.map(({ id }) => id));
    const filtered = {
      ...request,
      selectedCommentIds: request.selectedCommentIds.filter((id) => commentIds.has(id)),
      rejectedCommentIds: request.rejectedCommentIds.filter((id) => commentIds.has(id)),
      requests: request.requests.filter(({ commentId }) => commentIds.has(commentId)),
    };
    const itemCount = filtered.requests.length + filtered.newThreads.length
      + filtered.threadReplies.length + filtered.dismissedThreads.length;
    return itemCount > 0 ? filtered : undefined;
  }

  private validateAgentResponse(next: ReviewDocument): void {
    this.validateDocumentIdentity(next);
    const nextComments = new Map(next.comments.map((comment) => [comment.id, comment]));
    const currentCommentIds = new Set(this.review.comments.map(({ id }) => id));
    const requestedCommentIds = new Set(this.activeAgentRequest!.requests.map(({ commentId }) => commentId));
    for (const comment of next.comments) {
      if (!currentCommentIds.has(comment.id) && (comment.included || comment.rejected)) {
        throw new Error(`New finding ${comment.id} must start pending.`);
      }
      if (!currentCommentIds.has(comment.id) && (comment.discussion?.length ?? 0) > 0) {
        throw new Error(`The agent cannot start a discussion on new finding ${comment.id}.`);
      }
    }
    for (const current of this.review.comments) {
      const updated = nextComments.get(current.id);
      if (!updated) {
        if (requestedCommentIds.has(current.id)) {
          throw new Error(`The agent cannot remove finding ${current.id} while responding to its discussion.`);
        }
        continue;
      }
      if (Boolean(updated.included) !== Boolean(current.included)
        || Boolean(updated.rejected) !== Boolean(current.rejected)) {
        throw new Error(`The agent cannot change the user's decision for finding ${current.id}.`);
      }
      const currentDiscussion = current.discussion ?? [];
      const updatedDiscussion = updated.discussion ?? [];
      for (const [index, message] of currentDiscussion.entries()) {
        if (JSON.stringify(updatedDiscussion[index]) !== JSON.stringify(message)) {
          throw new Error(`The agent cannot edit discussion history for finding ${current.id}.`);
        }
      }
      const additions = updatedDiscussion.slice(currentDiscussion.length);
      if (requestedCommentIds.has(current.id)) {
        if (additions.length !== 1 || additions[0]?.author !== "agent") {
          throw new Error(`The agent must add exactly one response to finding discussion ${current.id}.`);
        }
      } else if (additions.length > 0) {
        throw new Error(`Finding ${current.id} is not waiting for an agent response.`);
      }
    }
    const currentThreads = new Map(this.review.userThreads.map((thread) => [thread.id, thread]));
    const nextThreads = new Map(next.userThreads.map((thread) => [thread.id, thread]));
    const requestedThreadIds = new Set([
      ...this.activeAgentRequest!.newThreads.map(({ id }) => id),
      ...this.activeAgentRequest!.threadReplies.map(({ threadId }) => threadId),
    ]);
    for (const id of nextThreads.keys()) {
      if (!currentThreads.has(id)) throw new Error(`The agent cannot create user discussion thread ${id}.`);
    }
    for (const [id, current] of currentThreads) {
      const updated = nextThreads.get(id);
      if (!updated) throw new Error(`The agent cannot remove user discussion thread ${id}.`);
      if (updated.path !== current.path || updated.line !== current.line || updated.side !== current.side) {
        throw new Error(`The agent cannot move user discussion thread ${id}.`);
      }
      if (updated.dismissed !== current.dismissed || updated.dismissalReason !== current.dismissalReason) {
        throw new Error(`Only the user can dismiss discussion thread ${id}.`);
      }
      for (const [index, message] of current.messages.entries()) {
        if (JSON.stringify(updated.messages[index]) !== JSON.stringify(message)) {
          throw new Error(`The agent cannot edit discussion history in thread ${id}.`);
        }
      }
      const additions = updated.messages.slice(current.messages.length);
      const waitingForAgent = requestedThreadIds.has(id);
      if (waitingForAgent) {
        if (additions.length !== 1 || additions[0]?.author !== "agent") {
          throw new Error(`The agent must add exactly one response to discussion thread ${id}.`);
        }
      } else if (additions.length > 0) {
        throw new Error(`Discussion thread ${id} is not waiting for an agent response.`);
      }
      if (current.findingId && updated.findingId !== current.findingId) {
        throw new Error(`The agent cannot change the finding linked to discussion thread ${id}.`);
      }
      if (!current.findingId && updated.findingId && !waitingForAgent) {
        throw new Error(`The agent cannot link a finding to discussion thread ${id} without a user message.`);
      }
    }
  }

  private releaseAgentWaiter(): void {
    if (this.activeAgentRequest || this.pendingAgentRequests.length === 0 || this.agentWaiters.length === 0) return;
    this.activeAgentRequest = this.pendingAgentRequests.shift();
    const resolve = this.agentWaiters.shift();
    if (resolve && this.activeAgentRequest) resolve(this.agentResult(this.activeAgentRequest));
  }

  private agentResult(request: AgentRequest): Extract<AgentWaitResult, { status: "revision_requested" }> {
    return { ...request, review: this.review };
  }

  private findComment(id: string): ReviewComment {
    const comment = this.review.comments.find((candidate) => candidate.id === id);
    if (!comment) throw new CommentChangeError(`Unknown review comment id: ${id}`);
    return comment;
  }

  private replaceComments(comments: ReviewComment[]): void {
    this.currentReview = { ...this.review, comments };
    this.notifyChanged();
  }

  private notifyChanged(): void {
    this.changeVersion += 1;
    for (const resolve of this.changeWaiters.splice(0)) resolve(this.changeVersion);
  }
}

/** Each send carries the user's whole selection, so the latest one wins; every message is kept. */
function mergeQueuedRequests(queued: AgentRequest | undefined, next: AgentRequest): AgentRequest {
  if (!queued) return next;
  return {
    status: "revision_requested",
    selectedCommentIds: next.selectedCommentIds,
    rejectedCommentIds: next.rejectedCommentIds,
    requests: [...queued.requests, ...next.requests],
    newThreads: [...queued.newThreads, ...next.newThreads],
    threadReplies: [...queued.threadReplies, ...next.threadReplies],
    dismissedThreads: [...queued.dismissedThreads, ...next.dismissedThreads],
  };
}
