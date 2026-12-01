import { createContext, useContext } from "react";

/** The words the page uses for the service that hosts the review, so it never says "pull request" on GitLab. */
export type HostTerms = {
  /** The name people know the host by, such as "GitHub". */
  name: string;
  /** What the host calls a change under review: "pull request" or "merge request". */
  request: string;
  /** The short form of that: "PR" or "MR". */
  abbreviation: string;
  /** Where the host explains how its reviews work. */
  reviewsHelpUrl?: string;
  /** What a review without a decision also does on this host, when the person publishing has to know it. */
  commentEffect?: string;
};

const github: HostTerms = {
  name: "GitHub",
  request: "pull request",
  abbreviation: "PR",
  reviewsHelpUrl: "https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests",
};

const gitlab: HostTerms = {
  name: "GitLab",
  request: "merge request",
  abbreviation: "MR",
  reviewsHelpUrl: "https://docs.gitlab.com/user/project/merge_requests/reviews/",
  // GitLab keeps one decision per reviewer, so a plain review replaces an earlier change request.
  commentEffect: "GitLab withdraws a change request you made earlier.",
};

/** The terms of a host by the name its session reports. A host this page does not know keeps the common words. */
export function hostTerms(host: string): HostTerms {
  if (host === gitlab.name) return gitlab;
  if (host === github.name) return github;
  return { name: host, request: github.request, abbreviation: github.abbreviation };
}

const HostContext = createContext<HostTerms>(github);

export const HostProvider = HostContext.Provider;

export const useHost = () => useContext(HostContext);
