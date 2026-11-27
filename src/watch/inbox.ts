import { readLiveState } from "../server/live-state";
import { repositoryWatch, type GroupSettings, type Rule, type WatchConfig } from "./config";
import type { WatchGitHub } from "./github";
import type { WatchedPullRequest } from "./pull-request";
import { readReviewRecord, type ReviewRecordStatus } from "./records";
import { isDone, groupByRules } from "./rules";
import { reviewBaseline, resurfaceReason } from "./resurface";

export type InboxItem = {
  number: number;
  title: string;
  url: string;
  author: string;
  authorAssociation: string;
  body: string;
  headSha: string;
  reason?: string;
  review?: ReviewRecordStatus;
  /** The open review session, set while an automatic review is ready and its live session still runs. */
  reviewPage?: string;
};

export type InboxGroup = { name: string; resurface: boolean; settings: GroupSettings; items: InboxItem[] };
export type Inbox = { repo: string; configured: boolean; groups: InboxGroup[] };

export const RESURFACE_GROUP_NAME = "Worth another look";

export async function buildInbox(
  repo: string,
  deps: { github: WatchGitHub; config?: WatchConfig; env: NodeJS.ProcessEnv },
): Promise<Inbox> {
  const { github, config, env } = deps;
  const watch = repositoryWatch(config, repo);
  const viewer = await github.viewer();
  const pulls = await github.openPullRequests(repo, viewer.login);
  const { groups, ungrouped } = groupByRules(pulls, watch, viewer);

  const resurfaced: InboxItem[] = [];
  for (const pull of ungrouped) {
    const baselineSha = reviewBaseline(pull.ownReviews);
    if (baselineSha === null || baselineSha === pull.headSha) continue;
    const comments = await github.ownInlineComments(repo, pull.number, viewer.login);
    const changedFiles = comments.some((comment) => comment.outdated) ? [] : await github.changedFiles(repo, baselineSha, pull.headSha);
    const reason = resurfaceReason({ baselineSha, headSha: pull.headSha, comments, changedFiles });
    if (reason === null || isDone(pull, watch.resurface.doneWhen)) continue;
    resurfaced.push(await toItem(pull, env, reason));
  }

  return {
    repo,
    configured: config?.repositories[repo] !== undefined,
    groups: [
      ...(await Promise.all(groups.map(async ({ rule, items }) => ({
        name: rule.name,
        resurface: false,
        settings: settingsOf(rule),
        items: await Promise.all(items.map((pull) => toItem(pull, env))),
      })))),
      { name: RESURFACE_GROUP_NAME, resurface: true, settings: watch.resurface, items: resurfaced },
    ],
  };
}

export function renderInbox(inboxes: Inbox[]): string {
  const lines: string[] = [];
  for (const inbox of inboxes) {
    if (lines.length > 0) lines.push("");
    lines.push(inbox.repo);
    for (const group of inbox.groups) {
      lines.push("", `  ${group.name}`);
      if (group.items.length === 0) lines.push("    none");
      for (const item of group.items) {
        const notes = [item.reason, item.review && `review ${item.review}`].filter(Boolean).join("; ");
        lines.push(`    #${item.number}  ${item.title}  (${item.author})${notes ? `  - ${notes}` : ""}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

async function toItem(pull: WatchedPullRequest, env: NodeJS.ProcessEnv, reason?: string): Promise<InboxItem> {
  const item: InboxItem = {
    number: pull.number,
    title: pull.title,
    url: pull.url,
    author: pull.author,
    authorAssociation: pull.authorAssociation,
    body: pull.body,
    headSha: pull.headSha,
  };
  if (reason) item.reason = reason;
  const record = await readReviewRecord(pull.url, env);
  if (record && record.headSha === pull.headSha) {
    item.review = record.status;
    if (record.status === "ready") {
      const state = await readLiveState(pull.url, env).catch(() => null);
      if (state && !state.result) item.reviewPage = `${state.baseUrl}/#${state.token}`;
    }
  }
  return item;
}

function settingsOf(rule: Rule): GroupSettings {
  const { name: _name, match: _match, except: _except, ...settings } = rule;
  return settings;
}
