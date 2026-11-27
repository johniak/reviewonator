export type OwnReview = {
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";
  commitSha: string;
  submittedAt: string;
};

export type WatchedPullRequest = {
  repo: string;
  number: number;
  title: string;
  url: string;
  body: string;
  author: string;
  authorIsBot: boolean;
  authorAssociation: string;
  isDraft: boolean;
  baseRef: string;
  headRef: string;
  headSha: string;
  labels: string[];
  requestedUsers: string[];
  /** Requested teams written as "org/slug". */
  requestedTeams: string[];
  /** All reviews by anyone. */
  reviewCount: number;
  /** The viewer's reviews only. */
  ownReviews: OwnReview[];
};

export type Viewer = {
  login: string;
  teams: string[];
  /** True when GitHub refused to list the viewer's teams, so team requests cannot be matched. */
  teamsUnavailable?: boolean;
};

/** The reviews that count as the viewer having reviewed: not dismissed, not a pending draft. */
export const FINISHED_REVIEWS: OwnReview["state"][] = ["APPROVED", "CHANGES_REQUESTED", "COMMENTED"];

/**
 * The latest of the viewer's reviews in `states`, only of `head` when given. A review whose time cannot be read counts as
 * the oldest, and between reviews submitted at the same time the later entry wins, so every caller agrees on ties.
 */
export function latestReview(reviews: OwnReview[], states: OwnReview["state"][], head?: string): OwnReview | undefined {
  const time = (review: OwnReview) => {
    const parsed = Date.parse(review.submittedAt);
    return Number.isNaN(parsed) ? -Infinity : parsed;
  };
  return reviews
    .filter((review) => states.includes(review.state) && (head === undefined || review.commitSha === head))
    .reduce<OwnReview | undefined>((latest, review) => (latest === undefined || time(review) >= time(latest) ? review : latest), undefined);
}
