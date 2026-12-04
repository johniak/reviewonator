import type { DiscussionEntry, PullRequestDiscussionItem } from "../domain/discussion";
import type { Issue } from "../domain/issue";
import type { Check, PullRequest, PullRequestOverview } from "../domain/pull-request";
import type { PublishRequest, ReviewComment } from "../domain/review";

export type LoadedPullRequest = {
  pullRequest: PullRequest;
  patch: string;
  discussion: PullRequestDiscussionItem[];
  viewedFiles: string[];
};

export type PublishedReview = {
  /** The host's id of the review, when it has such a thing. */
  id?: number;
  url: string;
  /** What the host recorded: `APPROVED`, `CHANGES_REQUESTED`, or `COMMENTED`. It can differ from what was asked for. */
  state: string;
  /** Set when the review is published but part of it did not go through, in words for the user. */
  warning?: string;
};

/** Thrown when the pull request no longer is what the review was written for. */
export class StalePullRequestError extends Error {}

export type FileRevision = {
  path: string;
  previousPath?: string;
  oldObjectId?: string;
  newObjectId?: string;
};

export type FileContext = {
  oldContent: string | null;
  newContent: string | null;
};

/** What `reviewonator pr clone` leaves behind: a checkout of the head with the history back to the merge base. */
export type PullRequestClone = {
  directory: string;
  headOid: string;
  mergeBaseOid: string;
};

/**
 * Thrown when a host finds out only while working that it cannot do something, for example because the
 * server is too old. What a host can never do is an optional method it leaves out instead.
 */
export class UnsupportedByHostError extends Error {
  constructor(readonly host: string, message: string) {
    super(message);
  }
}

/** What a review session needs from the service that hosts the pull request. */
export interface ReviewHost {
  /** The name people know the host by, such as "GitHub". */
  readonly name: string;
  verifyPrerequisites(): Promise<void>;
  loadPullRequest(prUrl: string): Promise<LoadedPullRequest>;
  getHeadSha(prUrl: string): Promise<string>;
  loadFileContext(pr: PullRequest, revision: FileRevision): Promise<FileContext>;
  /** The page of a file at the head of the pull request, and of one of its commits, on the host. */
  fileUrl(pr: PullRequest, path: string): string;
  commitUrl(pr: PullRequest, oid: string): string;
  /**
   * Publishes the review. A host that cannot publish everything at once throws only while nothing is published yet;
   * after that it returns what happened, with a `warning`, so a retry cannot publish the same comments twice.
   */
  publishReview(
    pr: PullRequest,
    request: PublishRequest,
    comments: ReviewComment[],
  ): Promise<PublishedReview>;
  /**
   * Optional: a host whose client sometimes has to wait, as for a limit of requests, tells the listener what it
   * waits for, in a sentence for the person, and `undefined` when it goes on.
   */
  onWaiting?(listener: (reason: string | undefined) => void): void;
  /** Optional: a host without a per-user "viewed" flag leaves it out, and the session reports it as unsupported. */
  setFileViewed?(pr: PullRequest, path: string, viewed: boolean): Promise<void>;
}

/**
 * What the review agent gets from the host through the `pr` and `issue` commands. Nothing here writes to the host.
 * A host leaves out an optional method it cannot serve, and the command then answers `unsupported`.
 */
export interface HostReader {
  readonly name: string;
  verifyPrerequisites(): Promise<void>;
  loadOverview(prUrl: string): Promise<PullRequestOverview>;
  /** The final combined base-to-head diff, the one a session validates comment lines against. */
  loadPatch(prUrl: string): Promise<string>;
  loadDiscussion(prUrl: string): Promise<DiscussionEntry[]>;
  loadIssue?(issueUrl: string): Promise<Issue>;
  loadChecks?(prUrl: string): Promise<Check[]>;
  /** The text of a file at the head, or at the merge base: the right and the left side of the diff. */
  loadFile?(prUrl: string, path: string, revision: "head" | "base"): Promise<string>;
  /** Clones into `directory`, which must not exist yet. The only thing a host client writes on this machine. */
  clonePullRequest?(prUrl: string, directory: string): Promise<PullRequestClone>;
}
