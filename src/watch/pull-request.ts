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
