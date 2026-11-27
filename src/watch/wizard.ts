import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { configPath, readConfig, writeConfig } from "../install/config";
import type { Prompter } from "../install/prompt";
import type { CommandRunner } from "../platform/command";
import { liveStateDirectory } from "../server/live-state";
import {
  defaultGroupSettings,
  isRepositoryName,
  parseWatchConfig,
  RESURFACE_GROUP_NAME,
  type Filter,
  type GroupSettings,
  type RepositoryWatch,
  type Rule,
  type WatchConfig,
} from "./config";
import { GitHubUnavailableError, type RepositoryProfile, type WatchGitHub } from "./github";
import { addAllowRules, missingAllowRules, requiredAllowRules } from "./permissions";
import type { Viewer } from "./pull-request";

export type WorkflowProposal = {
  /** What the repository's history shows, one sentence per line. */
  summary: string[];
  ignore: Filter[];
  rules: Rule[];
  resurface: GroupSettings;
  /** Each rule's filter, by rule name, and the ignore list, in plain words. */
  wording: { rules: Record<string, string>; ignore?: string };
};

export type WatchSetupDeps = {
  github: WatchGitHub;
  prompter: Prompter;
  runner: CommandRunner;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  log: (line: string) => void;
  cwd: string;
};

/** Only these plain names count, so a branch name needs no escaping in a pattern; release branches become `release.*`. */
const LONG_LIVED = /^(develop|development|staging|main|master|release.*)$/;
/** Where work lands first comes first, so a chain reads in the order changes are promoted. */
const PROMOTION_ORDER: Array<[RegExp, number]> = [[/^develop(ment)?$/, 0], [/^staging$/, 2], [/^(main|master)$/, 3]];
const URGENT_LABEL = /hotfix|urgent|critical/i;
const AWAITING = "Awaiting your review";
const MEMBERS = ["MEMBER", "OWNER", "COLLABORATOR"];
const PUBLIC = "This repository is public, so automatic reviews run only for pull requests from members, owners, and collaborators.";
const WARNING = "These rules apply to every Claude Code session, not only review agents. "
  + "Bash(gh api:*) can also write to GitHub: approve, merge, comment, change files, or post any file from your disk. "
  + "A pull request can contain hidden instructions, so a review agent could be tricked into doing that. "
  + "Reviewonator never adds Bash(gh:*) or a bypass mode.";

type Branch = { label: string; pattern: string; rank: number };

/** Proposes groups for a repository from its branches, labels, and last merged pull requests. */
export function proposeWorkflow(profile: RepositoryProfile, viewer: Viewer): WorkflowProposal {
  const merged = profile.recentMerged;
  const longLived = longLivedBranches(profile.branches);
  const fromLongLived = new RegExp(headPattern(longLived));
  const headOf = (name: string) => longLived.find((branch) => new RegExp(headPattern([branch])).test(name));
  const baseOf = (name: string) => longLived.find((branch) => new RegExp(basePattern([branch])).test(name));
  const promoted = new Set(merged.flatMap((pull) => {
    const head = headOf(pull.head);
    const base = baseOf(pull.base);
    return head && base && head !== base ? [head, base] : [];
  }));
  const chain = longLived.filter((branch) => promoted.has(branch));
  const production = chain.at(-1);
  const recent = merged.length === 1 ? "the last merged pull request" : `the last ${merged.length} pull requests`;
  const labels = longLived.map((branch) => branch.label);

  const summary: string[] = [];
  const ignore: Filter[] = [];
  const wording: WorkflowProposal["wording"] = { rules: {} };
  if (production) {
    summary.push(`${chain.map((branch) => branch.label).join(" → ")}, with release pull requests between them.`);
    ignore.push({ base: basePattern(longLived), head: headPattern(longLived) });
    wording.ignore = `release pull requests between ${list(labels, "and")}.`;
  } else {
    summary.push(`Pull requests go into ${profile.defaultBranch}, with no release pull requests between long-lived branches.`);
  }

  // Into production straight from a feature branch only means something when work normally reaches it through releases,
  // so a production branch that takes most feature pull requests is where work lands, not where hotfixes go.
  const features = merged.filter((pull) => !fromLongLived.test(pull.head));
  const direct = production ? features.filter((pull) => baseOf(pull.base) === production).length : 0;
  const [label, labeled] = profile.labels
    .filter((name) => URGENT_LABEL.test(name))
    .map((name): [string, number] => [name, merged.filter((pull) => pull.labels.includes(name)).length])
    .reduce<[string | undefined, number]>((best, next) => (next[1] > best[1] ? next : best), [undefined, 0]);
  const prefixed = merged.filter((pull) => pull.head.startsWith("hotfix/")).length;
  let hotfix: { match: Filter; except?: Filter; words: string } | undefined;
  if (production && direct > 0 && direct * 2 < features.length) {
    summary.push(`${direct} of ${recent} went straight to ${production.label} from a feature branch.`);
    hotfix = {
      match: { base: `^${production.pattern}$` },
      except: { head: headPattern(longLived) },
      words: `into ${production.label}, not from ${list(labels, "or")}.`,
    };
  } else if (label) {
    summary.push(`${labeled} of ${recent} are labeled ${label}.`);
    hotfix = { match: { labels: [label] }, words: `labeled ${label}.` };
  } else if (prefixed > 0) {
    summary.push(`${prefixed} of ${recent} came from hotfix/ branches.`);
    hotfix = { match: { head: "^hotfix/" }, words: "from hotfix/ branches." };
  } else {
    summary.push(merged.length > 0 ? `Nothing in ${recent} looks like a hotfix.` : "There are no merged pull requests to learn from yet.");
  }
  if (viewer.teamsUnavailable) {
    summary.push("gh cannot read your teams, so only review requests to you are matched. Run gh auth refresh -s read:org.");
  }

  const group = defaultGroupSettings();
  const rules: Rule[] = [];
  if (hotfix) {
    const name = `Hotfix on ${production?.label ?? profile.defaultBranch}`;
    rules.push({ name, match: hotfix.match, ...(hotfix.except ? { except: hotfix.except } : {}), ...group, doneWhen: "approved", remindEveryMinutes: 5 });
    wording.rules[name] = hotfix.words;
  }
  rules.push({ name: AWAITING, match: { requested: "me-or-team" }, ...group, remindEveryMinutes: 60 });
  wording.rules[AWAITING] = viewer.teams.length > 0 ? "review requested from you or your team." : "review requested from you.";
  rules.push({ name: "No reviewer requested", match: { requested: "nobody" }, ...group, remindEveryMinutes: 60 });
  wording.rules["No reviewer requested"] = "nobody requested and nobody reviewed, not from a bot.";
  return { summary, ignore, rules, resurface: { ...group, remindEveryMinutes: 60 }, wording };
}

/** `reviewonator watch setup`: proposes groups for one repository, lets the user adjust them, and saves them. */
export async function runWatchSetup(repoArgument: string | undefined, deps: WatchSetupDeps): Promise<void> {
  const { env, prompter, log } = deps;
  const config = await readConfig(env);
  if (!config) throw new Error("Reviewonator is not set up yet. Run reviewonator setup first.");
  const repo = repositoryName(repoArgument ?? await currentRepository(deps) ?? await prompter.ask("Repository to watch (owner/repo): "));
  // Dialogs are macOS dialogs, and automatic reviews run in Claude Code; elsewhere the groups serve reviewonator inbox.
  const desktop = deps.platform === "darwin" && config.targets.includes("claude");
  // Someone who came back for the permissions keeps everything they set up; nothing is read from GitHub for it.
  if (config.watch?.repositories[repo] && await askYesNo(prompter, `Keep the current groups for ${repo}?`, true)) {
    log(`Kept the current groups for ${repo}.`);
    if (desktop) await offerAllowRules(config.watch, deps);
    return;
  }
  let profile: RepositoryProfile;
  let viewer: Viewer;
  try {
    [profile, viewer] = await Promise.all([deps.github.profile(repo), deps.github.viewer()]);
  } catch (error) {
    if (error instanceof GitHubUnavailableError) throw new Error(`Could not read ${repo} from GitHub: ${error.message}`);
    throw error;
  }

  const proposal = proposeWorkflow(profile, viewer);
  if (!desktop) {
    const quiet = <T extends GroupSettings>(settings: T): T => ({ ...settings, notify: "none", autoReview: false });
    proposal.rules = proposal.rules.map(quiet);
    proposal.resurface = quiet(proposal.resurface);
  }
  if (config.watch?.repositories[repo]) log(`This replaces the current my-reviews settings for ${repo}.`);
  for (const line of describeProposal(repo, proposal)) log(line);
  if (!desktop) log("Dialogs and automatic reviews need macOS and Claude Code, so these groups show only in reviewonator inbox.");

  let rules = proposal.rules;
  if (!await askYesNo(prompter, "Use these groups?", true)) {
    rules = rules.filter((rule) => rule.name === AWAITING);
    log(`Kept only ${AWAITING}. Add other groups by editing ${configPath(env)}.`);
  }
  let resurface = proposal.resurface;
  let workingDirectory: string | undefined;
  if (desktop) {
    const asked: Rule[] = [];
    for (const { name, match, except, ...settings } of rules) {
      asked.push({ name, match, ...(except ? { except } : {}), ...await askGroup(name, settings, deps, profile.isPublic) });
    }
    rules = asked;
    resurface = await askGroup(RESURFACE_GROUP_NAME, resurface, deps, profile.isPublic);
    workingDirectory = await askWorkingDirectory(repo, deps);
  }

  const repository: RepositoryWatch = { ...(workingDirectory ? { workingDirectory } : {}), ignore: proposal.ignore, rules, resurface };
  const watch = parseWatchConfig({ ...config.watch, repositories: { ...config.watch?.repositories, [repo]: repository } });
  await writeConfig({ ...config, watch }, env);
  log("");
  log(`Saved the my-reviews settings for ${repo} to ${configPath(env)}.`);
  log("Edit that file to change anything this setup did not ask.");

  // Saved first, so a settings file that cannot be read never loses the answers above.
  if (desktop) await offerAllowRules(watch, deps);
}

/**
 * A dialog's Review button starts a review agent too, so the rules matter without an automatic review; like the watcher,
 * they cover every repository.
 */
async function offerAllowRules(watch: WatchConfig, deps: WatchSetupDeps): Promise<void> {
  const { env, prompter, log } = deps;
  const required = requiredAllowRules({
    stateDir: liveStateDirectory(env),
    workingDirectories: Object.values(watch.repositories).flatMap((repoWatch) => repoWatch.workingDirectory ?? []),
    home: env.HOME ?? homedir(),
  });
  const missing = await missingAllowRules(required, env);
  if (missing.length === 0) {
    log("Claude Code already allows everything an automatic review needs.");
    return;
  }
  log("");
  log("Automatic reviews need these Claude Code permissions:");
  for (const rule of missing) log(`  ${rule}`);
  log(WARNING);
  const settingsFile = env.REVIEWONATOR_CLAUDE_SETTINGS ?? "~/.claude/settings.json";
  if (await askYesNo(prompter, `Add them to ${settingsFile}?`, false)) {
    await addAllowRules(missing, env);
    log(`Added them to ${settingsFile}.`);
  } else {
    log("Automatic reviews stay off until these rules are allowed.");
  }
}

function describeProposal(repo: string, proposal: WorkflowProposal): string[] {
  const lines = [`${repo} looks like this:`, ...proposal.summary.map((line) => `  ${line}`), "", "Proposed groups:"];
  proposal.rules.forEach((rule, index) => {
    lines.push(`  ${index + 1}) ${rule.name}: ${proposal.wording.rules[rule.name]}`, `     ${describeSettings(rule)}`);
  });
  const resurface = describeSettings(proposal.resurface);
  lines.push(`  ${RESURFACE_GROUP_NAME}: ${resurface[0]!.toLowerCase()}${resurface.slice(1)}`);
  if (proposal.wording.ignore) lines.push(`Ignored: ${proposal.wording.ignore}`);
  return lines;
}

function describeSettings(settings: GroupSettings): string {
  let dialog = "No dialog";
  if (settings.notify === "dialog" && settings.remindEveryMinutes) {
    dialog = `Dialog when it appears, then every ${interval(settings.remindEveryMinutes)}`;
    if (settings.doneWhen === "approved") dialog += " until you approve the current head";
  } else if (settings.notify === "dialog") {
    dialog = "Dialog when it appears";
  }
  return `${dialog}. ${settings.autoReview ? "Automatic review." : "No automatic review."}`;
}

function interval(minutes: number): string {
  if (minutes === 60) return "hour";
  if (minutes % 60 === 0) return `${minutes / 60} hours`;
  return minutes === 1 ? "minute" : `${minutes} minutes`;
}

async function askGroup(name: string, group: GroupSettings, deps: WatchSetupDeps, isPublic: boolean): Promise<GroupSettings> {
  const { prompter, log } = deps;
  log("");
  log(`${name}:`);
  const { remindEveryMinutes, autoReviewAuthors: _limit, ...rest } = group;
  const dialog = await askYesNo(prompter, "Dialog?", group.notify === "dialog");
  // A reminder repeats the dialog, so there is nothing to ask without one.
  const remind = dialog ? await askReminder(prompter, remindEveryMinutes) : remindEveryMinutes;
  const settings: GroupSettings = {
    ...rest,
    notify: dialog ? "dialog" : "none",
    ...(remind === undefined ? {} : { remindEveryMinutes: remind }),
    autoReview: await askYesNo(prompter, "Start the review automatically?", group.autoReview),
  };
  if (!settings.autoReview) return settings;
  settings.openBrowser = await askYesNo(prompter, "Open the browser by itself?", group.openBrowser);
  settings.debounceMinutes = await askMinutes(prompter, "Wait for the last push this many minutes", group.debounceMinutes);
  if (isPublic) {
    // Anyone can open a pull request in a public repository, and a review agent runs with the user's gh login.
    settings.autoReviewAuthors = MEMBERS;
    log(PUBLIC);
  }
  return settings;
}

/** Every loop below ends on an empty answer, which is also what the prompter returns at the end of input. */
async function askYesNo(prompter: Prompter, question: string, fallback: boolean): Promise<boolean> {
  for (;;) {
    const answer = (await prompter.ask(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `)).trim();
    if (!answer) return fallback;
    if (/^y(es)?$/i.test(answer)) return true;
    if (/^no?$/i.test(answer)) return false;
  }
}

/** Enter keeps the proposed reminder; 0 (or "never") turns it off. */
async function askReminder(prompter: Prompter, current: number | undefined): Promise<number | undefined> {
  const question = `Remind every N minutes (0 for never)${current === undefined ? "" : ` [${current}]`}: `;
  for (;;) {
    const answer = (await prompter.ask(question)).trim().toLowerCase();
    if (!answer) return current;
    if (answer === "never" || /^0+$/.test(answer)) return undefined;
    if (/^\d+$/.test(answer)) return Number(answer);
  }
}

async function askMinutes(prompter: Prompter, question: string, current: number): Promise<number> {
  for (;;) {
    const answer = (await prompter.ask(`${question} [${current}]: `)).trim();
    if (!answer) return current;
    if (/^\d+$/.test(answer)) return Number(answer);
  }
}

/**
 * An empty answer means the clone Reviewonator keeps. Inside a checkout of the repository, "." means its top level,
 * where the repository's instructions are. The review agent reads its instructions from this directory, so a checkout of
 * another repository needs a second yes (a fork, for example).
 */
async function askWorkingDirectory(repo: string, deps: WatchSetupDeps): Promise<string | undefined> {
  const { prompter, runner, log } = deps;
  const toplevel = await isCheckoutOf(deps.cwd, repo, runner) ? await topLevel(deps.cwd, runner) : undefined;
  const question = `Working directory for automatic reviews (empty for a clone Reviewonator keeps${toplevel ? `, . for ${toplevel}` : ""}): `;
  const home = deps.env.HOME ?? homedir();
  for (;;) {
    const answer = (await prompter.ask(question)).trim();
    if (!answer) return undefined;
    if (answer === "." && toplevel) return toplevel;
    const expanded = answer === "~" ? home : answer.startsWith("~/") ? join(home, answer.slice(2)) : answer;
    const directory = resolve(deps.cwd, expanded);
    if (!await stat(directory).then((info) => info.isDirectory(), () => false)) {
      log(`${directory} is not a directory.`);
      continue;
    }
    if (await isCheckoutOf(directory, repo, runner)) return directory;
    log(`${directory} is not a checkout of ${repo}.`);
    if (await askYesNo(prompter, "Use it anyway?", false)) return directory;
  }
}

async function topLevel(directory: string, runner: CommandRunner): Promise<string | undefined> {
  const result = await runner.run("git", ["-C", directory, "rev-parse", "--show-toplevel"]);
  return result.exitCode === 0 && result.stdout.trim() ? result.stdout.trim() : undefined;
}

async function isCheckoutOf(directory: string, repo: string, runner: CommandRunner): Promise<boolean> {
  const result = await runner.run("git", ["-C", directory, "remote", "get-url", "origin"]);
  if (result.exitCode !== 0) return false;
  const remote = result.stdout.trim().match(/^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
  return remote?.[1]?.toLowerCase() === repo.toLowerCase();
}

async function currentRepository(deps: WatchSetupDeps): Promise<string | undefined> {
  const result = await deps.runner.run("gh", ["repo", "view", "--json", "nameWithOwner"], undefined, { cwd: deps.cwd });
  if (result.exitCode !== 0) return undefined;
  try {
    const { nameWithOwner } = JSON.parse(result.stdout) as { nameWithOwner?: unknown };
    return typeof nameWithOwner === "string" ? nameWithOwner : undefined;
  } catch {
    return undefined;
  }
}

function repositoryName(input: string): string {
  if (isRepositoryName(input)) return input;
  throw new Error(`"${input}" is not a repository. Write it as owner/repo.`);
}

function longLivedBranches(names: string[]): Branch[] {
  const branches = new Map<string, Branch>();
  for (const name of names.filter((branch) => LONG_LIVED.test(branch))) {
    // All release branches count as one, so the patterns also cover releases cut after this setup.
    const branch = name.startsWith("release")
      ? { label: "release/*", pattern: "release.*", rank: 1 }
      : { label: name, pattern: name, rank: PROMOTION_ORDER.find(([pattern]) => pattern.test(name))![1] };
    branches.set(branch.pattern, branch);
  }
  return [...branches.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
}

const basePattern = (branches: Branch[]) => `^(${branches.map((branch) => branch.pattern).join("|")})$`;
/** Release pull requests often come from a branch named after a long-lived one, such as `staging-sync`. */
const headPattern = (branches: Branch[]) => `^(${branches.map((branch) => branch.pattern).join("|")})([-_/].*)?$`;

function list(items: string[], conjunction: "and" | "or"): string {
  if (items.length <= 2) return items.join(` ${conjunction} `);
  return `${items.slice(0, -1).join(", ")}, ${conjunction} ${items.at(-1)}`;
}
