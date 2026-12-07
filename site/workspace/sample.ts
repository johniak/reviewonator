import screenshots from "../../docs/assets/screenshots.review.json";
// The page shows the pull request of the screenshots: the fixtures the end-to-end tests serve through `gh`.
import configNew from "../../tests/e2e/fixtures/config.new.txt?raw";
import configOld from "../../tests/e2e/fixtures/config.old.txt?raw";
import conversation from "../../tests/e2e/fixtures/discussion-comments.json?raw";
import inline from "../../tests/e2e/fixtures/discussion-inline.json?raw";
import reviews from "../../tests/e2e/fixtures/discussion-reviews.json?raw";
import metadata from "../../tests/e2e/fixtures/pr.json";
import patch from "../../tests/e2e/fixtures/pr.patch?raw";
import retryNew from "../../tests/e2e/fixtures/retry.new.txt?raw";
import retryOld from "../../tests/e2e/fixtures/retry.old.txt?raw";
import viewed from "../../tests/e2e/fixtures/viewed-files.json";
import { parsePullRequestDiscussion } from "../../src/domain/discussion";
import { unquotePatchPaths } from "../../src/domain/patch";
import { pullRequestSchema, type PullRequest } from "../../src/domain/pull-request";
import { reviewDocumentSchema, type PublishRequest, type ReviewComment, type ReviewDocument } from "../../src/domain/review";
import type { FileContext, FileRevision, LoadedPullRequest, PublishedReview, ReviewHost } from "../../src/host/review-host";

const contents: Record<string, FileContext> = {
  "src/payments/retry.ts": { oldContent: retryOld, newContent: retryNew },
  "src/config.ts": { oldContent: configOld, newContent: configNew },
};

const recorded = { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" } as const;

const saved = reviewDocumentSchema.parse(screenshots);

/**
 * The note about the pull request, written as the skill tells an agent to write it: short Markdown in the
 * reviewer's language, each part under its own heading, a hundred words at most.
 */
const note = [
  "### Ticket scope",
  "The ticket asks to retry a payment after the provider times out, instead of failing at once. It also asks for a limit of attempts.",
  "",
  "### Changes",
  "The PR adds the retry in `retry.ts` and two new options in the config.",
  "",
  "### Gaps against the ticket",
  "The loop in `retry.ts` has no limit, so it can retry forever.",
].join("\n");

/** What the agent explains to the reviewer under each finding, never to the author of the pull request. */
const explanations: Record<string, string> = {
  S1: "What: Every attempt has to send the same idempotency key. Why: A timeout can come after the provider has already taken the payment, so a retry without the key can charge the customer a second time.",
  S2: "What: The retry loop needs a limit of attempts. Why: The ticket asks for one, and without it a provider that stays down blocks the worker forever.",
  S3: "What: Nothing reads the retryEnabled option. Why: Someone will turn retries off in the config and be surprised that they still run.",
};

/**
 * The review of the screenshots. The screenshots show a reviewer who reads the agent's notes in another
 * language. The page is in English throughout, so what is private to the reviewer is written here in English:
 * the explanations, and the note about the pull request, in the shape the skill gives it now.
 */
export const review: ReviewDocument = {
  ...saved,
  languages: { ...saved.languages, reviewerNotes: "English" },
  briefing: { ...saved.briefing, text: note },
  comments: saved.comments.map((comment) => ({ ...comment, reviewerExplanation: explanations[comment.id] })),
};

const [aboutTheCharge, aboutTheLoop, aboutTheOption] = review.comments;

/** The file an early session starts with: nothing reviewed yet. */
export const emptyReview: ReviewDocument = {
  version: 2,
  prUrl: review.prUrl,
  languages: review.languages,
  summary: "",
  recommendation: "COMMENT",
  comments: [],
  userThreads: [],
};

/** A finding as the agent delivers it: nothing discussed or decided yet. */
function asDelivered({ discussion: _discussion, ...finding }: ReviewComment): ReviewComment {
  return finding;
}

/**
 * What the reviewer and the agent say in the scenes of the page. The discussion is the one of the screenshots:
 * the question about the first finding, the agent's answer, and the comment as it reads afterwards.
 */
export const script = {
  /** The first finding as the agent first wrote it, before the reviewer asked. */
  firstWording: "A timeout does not prove that the provider rejected the charge. Retrying the call can charge the customer twice.",
  question: aboutTheCharge.discussion![0].body,
  answer: aboutTheCharge.discussion![1].body,
  /** The reviewer's own comment, and the line it is about. */
  ownComment: {
    path: "src/config.ts",
    line: 3,
    side: "RIGHT" as const,
    body: "250 ms is shorter than the provider's own retry window. Please use at least 2 s.",
  },
  /** What the reviewer adds to the second finding before including it. */
  addedSentence: " Three attempts are enough.",
  /** The general comment of the review. */
  generalComment: "The retry is the right idea. It has to be safe to repeat, and it needs a limit, before this can merge.",
};

const delivered: ReviewComment[] = [
  { ...asDelivered(aboutTheCharge), body: script.firstWording },
  asDelivered(aboutTheLoop),
  asDelivered(aboutTheOption),
];
const own: ReviewComment = { id: "H1", type: "line", author: "user", ...script.ownComment };
const unreviewed: ReviewDocument = { ...emptyReview, briefing: review.briefing, summary: review.summary, recommendation: review.recommendation };

/** The same review as the agent sends it to an early session, in two deliveries. */
export const arrivingReview: { briefing: ReviewDocument; findings: ReviewDocument } = {
  briefing: { ...emptyReview, briefing: review.briefing },
  findings: { ...unreviewed, comments: delivered },
};

/** The review at the start of each scene: every scene begins where the one before it ended. */
export const story = {
  /** The agent has delivered its findings and nothing has been said or decided. */
  delivered: { ...unreviewed, comments: delivered },
  /** The reviewer asked about the first finding, and the agent answered and rewrote its comment. */
  discussed: { ...unreviewed, comments: [aboutTheCharge, ...delivered.slice(1)] },
  /** The reviewer added a comment of their own. */
  commented: { ...unreviewed, comments: [aboutTheCharge, ...delivered.slice(1), own] },
  /** Every comment is decided: two findings and the reviewer's comment go out, one finding does not. */
  decided: {
    ...unreviewed,
    comments: [
      { ...aboutTheCharge, included: true },
      { ...delivered[1], body: delivered[1].body + script.addedSentence, edited: true, included: true },
      { ...delivered[2], rejected: true },
      { ...own, included: true },
    ],
  },
} satisfies Record<string, ReviewDocument>;

/** The sample pull request, read from the fixtures the way GitHub's client reads `gh`. */
export function loadSample(): LoadedPullRequest {
  const pullRequest = pullRequestSchema.parse(metadata);
  // The scene of the screenshots has a second person among the authors of the commits.
  pullRequest.commits[1].authors = [{ login: "hubot" }];
  return {
    pullRequest,
    patch: unquotePatchPaths(patch),
    discussion: parsePullRequestDiscussion(conversation, reviews, inline),
    viewedFiles: viewed
      .flatMap((page) => page.data.repository.pullRequest.files.nodes)
      .filter((file) => file.viewerViewedState === "VIEWED")
      .map((file) => file.path),
  };
}

/** What the workspace says on its last screen, where a real review would now be on GitHub. */
export const nothingWasSent = "Nothing was sent. This page runs Reviewonator on a sample pull request, with no GitHub behind it.";

/**
 * GitHub for the page: it serves the sample pull request from files that come with the page, and it publishes
 * nothing. `published` holds what a scene asked it to publish.
 */
export class SampleHost implements ReviewHost {
  readonly name = "GitHub";
  readonly published: Array<{ event: PublishRequest["event"]; body: string; comments: string[] }> = [];
  /** How long a publish takes, in milliseconds, so the page shows the workspace waiting as it does. */
  readonly pause: number;

  constructor({ pause = 900 }: { pause?: number } = {}) {
    this.pause = pause;
  }

  async verifyPrerequisites(): Promise<void> {}

  async loadPullRequest(): Promise<LoadedPullRequest> {
    return loadSample();
  }

  async getHeadSha(): Promise<string> {
    return metadata.headRefOid;
  }

  async loadFileContext(_pr: PullRequest, revision: FileRevision): Promise<FileContext> {
    return contents[revision.path] ?? { oldContent: null, newContent: null };
  }

  fileUrl(pr: PullRequest, path: string): string {
    return `${repositoryOf(pr)}/blob/${pr.headRefOid}/${path}`;
  }

  commitUrl(pr: PullRequest, oid: string): string {
    return `${repositoryOf(pr)}/commit/${oid}`;
  }

  async publishReview(pr: PullRequest, request: PublishRequest, comments: ReviewComment[]): Promise<PublishedReview> {
    await new Promise((done) => setTimeout(done, this.pause));
    this.published.push({ event: request.event, body: request.body, comments: comments.map(({ id }) => id) });
    return { id: 99, url: `${pr.url}#pullrequestreview-99`, state: recorded[request.event], warning: nothingWasSent };
  }

  async setFileViewed(): Promise<void> {}
}

function repositoryOf(pr: PullRequest): string {
  return pr.url.replace(/\/pull\/\d+\/?$/, "");
}
