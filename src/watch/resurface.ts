import type { OwnReview } from "./pull-request";

/** The viewer's inline comment on a pull request. `outdated` means GitHub no longer anchors it to a line. */
export type InlineComment = { path: string; outdated: boolean };

export type ResurfaceReason = "a comment of yours is outdated" | "a file you commented on changed";

const OUTDATED: ResurfaceReason = "a comment of yours is outdated";
const FILE_CHANGED: ResurfaceReason = "a file you commented on changed";

/**
 * The commit the viewer last reviewed. A dismissed or pending review does not count while an
 * active one exists, because a dismissed review was invalidated and would start the diff too late.
 */
export function reviewBaseline(ownReviews: OwnReview[]): string | null {
  const active = ownReviews.filter((review) => review.state !== "DISMISSED" && review.state !== "PENDING");
  const newest = newestReview(active) ?? newestReview(ownReviews);
  return newest?.commitSha ?? null;
}

/**
 * Why a pull request the viewer reviewed should come back into view, or null when it should stay
 * hidden. An outdated comment wins over a changed file; an unchanged head never resurfaces.
 */
export function resurfaceReason(input: {
  baselineSha: string;
  headSha: string;
  comments: InlineComment[];
  changedFiles: string[];
}): ResurfaceReason | null {
  if (input.headSha === input.baselineSha) return null;
  if (input.comments.some((comment) => comment.outdated)) return OUTDATED;
  if (input.comments.some((comment) => input.changedFiles.includes(comment.path))) return FILE_CHANGED;
  return null;
}

function newestReview(reviews: OwnReview[]): OwnReview | undefined {
  // ISO-8601 timestamps from GitHub sort correctly as strings, which matches the jq original.
  return reviews.reduce<OwnReview | undefined>(
    (newest, review) => (newest === undefined || review.submittedAt > newest.submittedAt ? review : newest),
    undefined,
  );
}
