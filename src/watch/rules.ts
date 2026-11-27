import type { Filter, GroupSettings, RepositoryWatch, Rule } from "./config";
import { FINISHED_REVIEWS, latestReview, type Viewer, type WatchedPullRequest } from "./pull-request";

export type RuleGroups = { rule: Rule; items: WatchedPullRequest[] }[];

/**
 * A rule's `match` excludes bots and drafts unless the filter says otherwise. Used as `ignore` or
 * `except` (`exclusion: true`), an unset `bots` or `draft` does not constrain anything.
 */
export function matchesFilter(pr: WatchedPullRequest, filter: Filter, viewer: Viewer, options: { exclusion?: boolean } = {}): boolean {
  if (pr.authorIsBot && !(filter.bots ?? options.exclusion)) return false;
  if (pr.isDraft && !(filter.draft ?? options.exclusion)) return false;
  if (!matchesRequested(pr, filter.requested, viewer)) return false;
  if (filter.base !== undefined && !new RegExp(filter.base).test(pr.baseRef)) return false;
  if (filter.head !== undefined && !new RegExp(filter.head).test(pr.headRef)) return false;
  if (filter.title !== undefined && !new RegExp(filter.title).test(pr.title)) return false;
  if (filter.labels && filter.labels.length > 0 && !filter.labels.some((label) => pr.labels.includes(label))) return false;
  if (filter.authors && filter.authors.length > 0 && !filter.authors.some((login) => sameLogin(login, pr.author))) return false;
  if (filter.authorAssociation && filter.authorAssociation.length > 0 && !filter.authorAssociation.includes(pr.authorAssociation)) return false;
  return true;
}

/**
 * True when the viewer is done with the current head. For `reviewed`, any finished review of it counts. For `approved`,
 * the latest approval or change request of it decides, so a comment after an approval (a reply, for example) keeps it done.
 */
export function isDone(pr: WatchedPullRequest, doneWhen: GroupSettings["doneWhen"]): boolean {
  if (doneWhen === "approved") return latestReview(pr.ownReviews, ["APPROVED", "CHANGES_REQUESTED"], pr.headSha)?.state === "APPROVED";
  return latestReview(pr.ownReviews, FINISHED_REVIEWS, pr.headSha) !== undefined;
}

export function groupByRules(
  prs: WatchedPullRequest[],
  repo: RepositoryWatch,
  viewer: Viewer,
): { groups: RuleGroups; ungrouped: WatchedPullRequest[] } {
  const groups: RuleGroups = repo.rules.map((rule) => ({ rule, items: [] }));
  const ungrouped: WatchedPullRequest[] = [];
  for (const pr of prs) {
    if (sameLogin(pr.author, viewer.login)) continue;
    if (repo.ignore.some((filter) => matchesFilter(pr, filter, viewer, { exclusion: true }))) continue;
    const group = groups.find(
      ({ rule }) => matchesFilter(pr, rule.match, viewer) && !(rule.except && matchesFilter(pr, rule.except, viewer, { exclusion: true })) && !isDone(pr, rule.doneWhen),
    );
    if (group) group.items.push(pr);
    else if (!pr.isDraft) ungrouped.push(pr);
  }
  return { groups, ungrouped };
}

function matchesRequested(pr: WatchedPullRequest, requested: Filter["requested"], viewer: Viewer): boolean {
  switch (requested) {
    case undefined:
    case "any":
      return true;
    case "me":
      return pr.requestedUsers.some((login) => sameLogin(login, viewer.login));
    case "me-or-team":
      return pr.requestedUsers.some((login) => sameLogin(login, viewer.login)) || pr.requestedTeams.some((team) => viewer.teams.includes(team));
    case "nobody":
      return pr.requestedUsers.length === 0 && pr.requestedTeams.length === 0 && pr.reviewCount === 0;
  }
}

function sameLogin(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
