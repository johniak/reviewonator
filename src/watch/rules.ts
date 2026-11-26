import type { Filter, GroupSettings, RepositoryWatch, Rule } from "./config";
import type { Viewer, WatchedPullRequest } from "./pull-request";

export type RuleGroups = { rule: Rule; items: WatchedPullRequest[] }[];

export function matchesFilter(pr: WatchedPullRequest, filter: Filter, viewer: Viewer): boolean {
  if (pr.authorIsBot && !filter.bots) return false;
  if (pr.isDraft && !filter.draft) return false;
  if (!matchesRequested(pr, filter.requested, viewer)) return false;
  if (filter.base !== undefined && !new RegExp(filter.base).test(pr.baseRef)) return false;
  if (filter.head !== undefined && !new RegExp(filter.head).test(pr.headRef)) return false;
  if (filter.title !== undefined && !new RegExp(filter.title).test(pr.title)) return false;
  if (filter.labels && filter.labels.length > 0 && !filter.labels.some((label) => pr.labels.includes(label))) return false;
  if (filter.authors && filter.authors.length > 0 && !filter.authors.some((login) => sameLogin(login, pr.author))) return false;
  if (filter.authorAssociation && filter.authorAssociation.length > 0 && !filter.authorAssociation.includes(pr.authorAssociation)) return false;
  return true;
}

/** True when the viewer's latest finished review covers the current head commit. */
export function isDone(pr: WatchedPullRequest, doneWhen: GroupSettings["doneWhen"]): boolean {
  const latest = pr.ownReviews
    .filter((review) => review.state !== "PENDING" && review.state !== "DISMISSED")
    .reduce<WatchedPullRequest["ownReviews"][number] | undefined>(
      (best, review) => (best === undefined || Date.parse(review.submittedAt) >= Date.parse(best.submittedAt) ? review : best),
      undefined,
    );
  if (latest === undefined || latest.commitSha !== pr.headSha) return false;
  return doneWhen === "approved" ? latest.state === "APPROVED" : true;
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
    if (repo.ignore.some((filter) => matchesFilter(pr, filter, viewer))) continue;
    const group = groups.find(
      ({ rule }) => matchesFilter(pr, rule.match, viewer) && !(rule.except && matchesFilter(pr, rule.except, viewer)) && !isDone(pr, rule.doneWhen),
    );
    if (group) group.items.push(pr);
    else ungrouped.push(pr);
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
