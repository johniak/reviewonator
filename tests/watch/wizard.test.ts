// @vitest-environment node

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configPath, readConfig, writeConfig, type InstallConfig } from "../../src/install/config";
import type { Prompter } from "../../src/install/prompt";
import type { CommandRunner } from "../../src/platform/command";
import { parseWatchConfig, type GroupSettings } from "../../src/watch/config";
import { WatchGitHub, type RepositoryProfile } from "../../src/watch/github";
import { requiredAllowRules } from "../../src/watch/permissions";
import type { Viewer } from "../../src/watch/pull-request";
import { proposeWorkflow, runWatchSetup } from "../../src/watch/wizard";

const fixtureDir = resolve("tests/e2e/fixtures");
const originalPath = process.env.PATH;

const merged = (base: string, head: string, count: number, labels: string[] = []) =>
  Array.from({ length: count }, () => ({ base, head, title: `Merge ${head}`, labels }));

/** unicef/hope: develop → staging → master, with fixes that go straight to master and one back-merge. */
const gitflow: RepositoryProfile = {
  defaultBranch: "develop",
  isPublic: false,
  branches: ["develop", "feature/login", "master", "staging"],
  protectedBranches: ["develop", "master", "staging"],
  labels: ["bug", "enhancement"],
  recentMerged: [
    ...merged("develop", "feature/a", 35),
    ...merged("staging", "develop", 4),
    ...merged("master", "staging", 4),
    ...merged("develop", "master-sync", 1),
    ...merged("master", "fix/payment-crash", 6),
  ],
};

/** Everything goes into main; urgent fixes carry a hotfix label, and an unused critical label exists too. */
const trunkWithLabel: RepositoryProfile = {
  defaultBranch: "main",
  isPublic: true,
  branches: ["main", "feature/search"],
  protectedBranches: ["main"],
  labels: ["bug", "critical", "hotfix"],
  recentMerged: [...merged("main", "feature/a", 45), ...merged("main", "fix/login", 3, ["hotfix"]), ...merged("main", "feature/b", 2, ["bug"])],
};

const trunkWithPrefix: RepositoryProfile = {
  defaultBranch: "main",
  isPublic: false,
  branches: ["main"],
  protectedBranches: [],
  labels: ["bug", "critical"],
  recentMerged: [...merged("main", "feature/a", 20), ...merged("main", "hotfix/crash", 2)],
};

const plainTrunk: RepositoryProfile = {
  defaultBranch: "main",
  isPublic: false,
  branches: ["main", "feature/x"],
  protectedBranches: ["main"],
  labels: ["bug"],
  recentMerged: merged("main", "feature/a", 10),
};

const viewer: Viewer = { login: "me", teams: ["unicef/reviewers"] };
const defaults: GroupSettings = { notify: "dialog", doneWhen: "reviewed", autoReview: false, debounceMinutes: 10, openBrowser: false };
const awaiting = { name: "Awaiting your review", match: { requested: "me-or-team" as const }, ...defaults, remindEveryMinutes: 60 };
const unrequested = { name: "No reviewer requested", match: { requested: "nobody" as const }, ...defaults, remindEveryMinutes: 60 };
const hopeLongLived = "^(develop|staging|master)([-_/].*)?$";

describe("proposeWorkflow", () => {
  it("proposes ignoring release pull requests and a hotfix group by base for gitflow", () => {
    expect(proposeWorkflow(gitflow, viewer)).toEqual({
      summary: [
        "develop → staging → master, with release pull requests between them.",
        "6 of the last 50 pull requests went straight to master from a feature branch.",
      ],
      ignore: [{ base: "^(develop|staging|master)$", head: hopeLongLived }],
      rules: [
        {
          name: "Hotfix on master", match: { base: "^master$" }, except: { head: hopeLongLived },
          ...defaults, doneWhen: "approved", remindEveryMinutes: 5,
        },
        awaiting,
        unrequested,
      ],
      resurface: { ...defaults, remindEveryMinutes: 60 },
      wording: {
        rules: {
          "Hotfix on master": "into master, not from develop, staging, or master.",
          "Awaiting your review": "review requested from you or your team.",
          "No reviewer requested": "nobody requested and nobody reviewed, not from a bot.",
        },
        ignore: "release pull requests between develop, staging, and master.",
      },
    });
  });

  it("proposes a hotfix group by label for trunk-based development with a hotfix label", () => {
    const proposal = proposeWorkflow(trunkWithLabel, viewer);

    expect(proposal.summary).toEqual([
      "Pull requests go into main, with no release pull requests between long-lived branches.",
      "3 of the last 50 pull requests are labeled hotfix.",
    ]);
    expect(proposal.ignore).toEqual([]);
    expect(proposal.rules).toEqual([
      { name: "Hotfix on main", match: { labels: ["hotfix"] }, ...defaults, doneWhen: "approved", remindEveryMinutes: 5 },
      awaiting,
      unrequested,
    ]);
    expect(proposal.wording).toEqual({
      rules: {
        "Hotfix on main": "labeled hotfix.",
        "Awaiting your review": "review requested from you or your team.",
        "No reviewer requested": "nobody requested and nobody reviewed, not from a bot.",
      },
    });
  });

  it("proposes a hotfix group by head prefix when hotfixes come from hotfix/ branches", () => {
    const proposal = proposeWorkflow(trunkWithPrefix, viewer);

    expect(proposal.summary).toEqual([
      "Pull requests go into main, with no release pull requests between long-lived branches.",
      "2 of the last 22 pull requests came from hotfix/ branches.",
    ]);
    expect(proposal.rules[0]).toEqual({
      name: "Hotfix on main", match: { head: "^hotfix/" }, ...defaults, doneWhen: "approved", remindEveryMinutes: 5,
    });
    expect(proposal.wording.rules["Hotfix on main"]).toBe("from hotfix/ branches.");
  });

  it("proposes no hotfix group when nothing looks like one", () => {
    const proposal = proposeWorkflow(plainTrunk, viewer);

    expect(proposal.summary).toEqual([
      "Pull requests go into main, with no release pull requests between long-lived branches.",
      "Nothing in the last 10 pull requests looks like a hotfix.",
    ]);
    expect(proposal.ignore).toEqual([]);
    expect(proposal.rules).toEqual([awaiting, unrequested]);
  });

  it("never proposes a hotfix group by base without release pull requests", () => {
    // Every feature goes into main from a short-lived branch here, so going into main says nothing about urgency.
    const proposal = proposeWorkflow({ ...plainTrunk, branches: ["main", "release/1.0"] }, viewer);

    expect(proposal.rules.map((rule) => rule.name)).toEqual(["Awaiting your review", "No reviewer requested"]);
  });

  it("never proposes a hotfix group by base when feature work lands on the production branch", () => {
    // Trunk-based with release branches merged back: main is where everything lands, not where hotfixes go.
    const proposal = proposeWorkflow({
      ...plainTrunk,
      branches: ["main", "release/1.0"],
      recentMerged: [...merged("main", "feature/a", 10), ...merged("main", "release/1.0", 1)],
    }, viewer);

    expect(proposal.summary).toEqual([
      "release/* → main, with release pull requests between them.",
      "Nothing in the last 11 pull requests looks like a hotfix.",
    ]);
    expect(proposal.ignore).toEqual([{ base: "^(release.*|main)$", head: "^(release.*|main)([-_/].*)?$" }]);
    expect(proposal.rules.map((rule) => rule.name)).toEqual(["Awaiting your review", "No reviewer requested"]);
  });

  it("treats every release branch as one long-lived branch and orders the chain by promotion", () => {
    const proposal = proposeWorkflow({
      defaultBranch: "main",
      isPublic: false,
      branches: ["develop", "main", "release/1.0", "release/1.1", "feature/x"],
      protectedBranches: ["main"],
      labels: [],
      recentMerged: [
        ...merged("develop", "feature/a", 10),
        ...merged("main", "release/1.0", 1),
        ...merged("main", "release/1.1", 1),
        ...merged("develop", "release/1.1", 1),
        ...merged("main", "fix/crash", 2),
      ],
    }, viewer);
    const longLived = "^(develop|release.*|main)([-_/].*)?$";

    expect(proposal.summary).toEqual([
      "develop → release/* → main, with release pull requests between them.",
      "2 of the last 15 pull requests went straight to main from a feature branch.",
    ]);
    expect(proposal.ignore).toEqual([{ base: "^(develop|release.*|main)$", head: longLived }]);
    expect(proposal.rules[0]).toMatchObject({ name: "Hotfix on main", match: { base: "^main$" }, except: { head: longLived } });
    expect(proposal.wording.rules["Hotfix on main"]).toBe("into main, not from develop, release/*, or main.");
    expect(proposal.wording.ignore).toBe("release pull requests between develop, release/*, and main.");
  });

  it("covers release branches cut after the setup and release heads named after a long-lived branch", () => {
    const proposal = proposeWorkflow({
      ...plainTrunk,
      branches: ["develop", "release-2.0", "staging"],
      defaultBranch: "develop",
      recentMerged: [
        ...merged("develop", "feature/a", 5),
        ...merged("release-2.0", "develop", 1),
        ...merged("staging", "release-2.0", 1),
        ...merged("staging", "fix/x", 1),
      ],
    }, viewer);
    const [ignore] = proposal.ignore;

    expect(ignore).toEqual({ base: "^(develop|release.*|staging)$", head: "^(develop|release.*|staging)([-_/].*)?$" });
    expect(new RegExp(ignore!.base!).test("release/3.0")).toBe(true);
    expect(["release/3.0", "staging-sync", "develop_merge"].every((head) => new RegExp(ignore!.head!).test(head))).toBe(true);
    expect(["feature/staging", "developer-tools", "fix/x"].some((head) => new RegExp(ignore!.head!).test(head))).toBe(false);
    expect(proposal.rules[0]).toMatchObject({ name: "Hotfix on staging", match: { base: "^staging$" } });
  });

  it("says when the viewer's teams cannot be read", () => {
    const proposal = proposeWorkflow(plainTrunk, { login: "me", teams: [], teamsUnavailable: true });

    expect(proposal.summary).toContain("gh cannot read your teams, so only review requests to you are matched. Run gh auth refresh -s read:org.");
    expect(proposal.wording.rules["Awaiting your review"]).toBe("review requested from you.");
  });
});

/** Answers each expected question in order and fails on any other question. */
class ScriptedPrompter implements Prompter {
  constructor(private readonly script: Array<[question: string, answer: string]>) {}

  async ask(question: string): Promise<string> {
    const next = this.script.shift();
    if (!next) throw new Error(`Unexpected prompt: ${JSON.stringify(question)}`);
    if (next[0] !== question) throw new Error(`Unexpected prompt: ${JSON.stringify(question)}, expected ${JSON.stringify(next[0])}`);
    return next[1];
  }

  get remaining(): string[] {
    return this.script.map(([question]) => question);
  }
}

/** A real WatchGitHub whose reads come from a fixture profile instead of GitHub. */
class ProfileGitHub extends WatchGitHub {
  readonly asked: string[] = [];
  constructor(private readonly fixture: RepositoryProfile, private readonly who: Viewer = viewer) {
    super(runner);
  }
  override async viewer() {
    return this.who;
  }
  override async profile(repo: string) {
    this.asked.push(repo);
    return this.fixture;
  }
}

/** Vitest runs on Node, where Bun.spawn does not exist, so `gh` (the fixture) and `git` run through child_process. */
const runner: CommandRunner = {
  run: (command, args, _input, options) =>
    new Promise((resolveRun) => {
      execFile(command, args, { cwd: options?.cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        resolveRun({ stdout, stderr, exitCode: error && typeof error.code === "number" ? error.code : error ? 1 : 0 });
      });
    }),
};

const USE = "Use these groups? [Y/n] ";
const DIALOG = "Dialog? [Y/n] ";
const remind = (minutes: number) => `Remind every N minutes (0 for never) [${minutes}]: `;
const AUTO = "Start the review automatically? [y/N] ";
const BROWSER = "Open the browser by itself? [y/N] ";
const DEBOUNCE = "Wait for the last push this many minutes [10]: ";
const WORKDIR = "Working directory for automatic reviews (empty for a clone Reviewonator keeps): ";
const workdirOffer = (directory: string) => `Working directory for automatic reviews (empty for a clone Reviewonator keeps, . for ${directory}): `;
const ANYWAY = "Use it anyway? [y/N] ";
const keepCurrent = (repo: string) => `Keep the current groups for ${repo}? [Y/n] `;
const NEEDS = "Automatic reviews need these Claude Code permissions:";
const add = () => `Add them to ${env.REVIEWONATOR_CLAUDE_SETTINGS}? [y/N] `;
const WARNING = "These rules apply to every Claude Code session, not only review agents. "
  + "Bash(gh api:*) can also write to GitHub: approve, merge, comment, change files, or post any file from your disk. "
  + "A pull request can contain hidden instructions, so a review agent could be tricked into doing that. "
  + "Reviewonator never adds Bash(gh:*) or a bypass mode.";
const PUBLIC = "This repository is public, so automatic reviews run only for pull requests from members, owners, and collaborators.";
const MEMBERS = ["MEMBER", "OWNER", "COLLABORATOR"];

/** Accepts a group's dialog, reminder, and manual review. */
const keep = (minutes: number): Array<[string, string]> => [[DIALOG, ""], [remind(minutes), ""], [AUTO, ""]];

const base: InstallConfig = {
  version: 2,
  targets: ["claude"],
  skillRoots: { claude: "/skills" },
  languages: { comments: "German", reviewerNotes: "French" },
  mode: "early",
};

let root: string;
let home: string;
let cwd: string;
let env: NodeJS.ProcessEnv;
let lines: string[];

beforeEach(async () => {
  process.env.PATH = `${fixtureDir}${delimiter}${originalPath}`;
  root = await realpath(await mkdtemp(join(tmpdir(), "reviewonator-wizard-")));
  home = join(root, "home");
  cwd = join(home, "elsewhere");
  await mkdir(cwd, { recursive: true });
  env = {
    REVIEWONATOR_CONFIG_DIR: join(root, "config"),
    REVIEWONATOR_STATE_DIR: join(home, ".local", "state", "reviewonator"),
    REVIEWONATOR_CLAUDE_SETTINGS: join(home, ".claude", "settings.json"),
    HOME: home,
  };
  lines = [];
  await writeConfig(base, env);
});

afterEach(async () => {
  process.env.PATH = originalPath;
  delete process.env.REVIEWONATOR_TEST_GH_FAIL;
  await rm(root, { recursive: true, force: true });
});

function deps(prompter: Prompter, overrides: { github?: WatchGitHub; platform?: NodeJS.Platform; cwd?: string } = {}) {
  return {
    github: overrides.github ?? new ProfileGitHub(gitflow),
    prompter,
    runner,
    env,
    platform: overrides.platform ?? ("darwin" as NodeJS.Platform),
    log: (line: string) => lines.push(line),
    cwd: overrides.cwd ?? cwd,
  };
}

async function checkout(remote: string, directory = join(home, "checkout")): Promise<string> {
  await mkdir(directory, { recursive: true });
  for (const args of [["init", "--quiet"], ["remote", "add", "origin", remote]]) {
    const result = await runner.run("git", ["-C", directory, ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr);
  }
  return directory;
}

const savedRepository = async (repo: string) => (await readConfig(env))?.watch?.repositories[repo];

describe("runWatchSetup", () => {
  it("accepting the defaults writes the proposed configuration", async () => {
    const prompter = new ScriptedPrompter([[USE, ""], ...keep(5), ...keep(60), ...keep(60), ...keep(60), [WORKDIR, ""], [add(), ""]]);

    await runWatchSetup("unicef/hope", deps(prompter));

    expect(prompter.remaining).toEqual([]);
    expect(lines.slice(0, 13)).toEqual([
      "unicef/hope looks like this:",
      "  develop → staging → master, with release pull requests between them.",
      "  6 of the last 50 pull requests went straight to master from a feature branch.",
      "",
      "Proposed groups:",
      "  1) Hotfix on master: into master, not from develop, staging, or master.",
      "     Dialog when it appears, then every 5 minutes until you approve the current head. No automatic review.",
      "  2) Awaiting your review: review requested from you or your team.",
      "     Dialog when it appears, then every hour. No automatic review.",
      "  3) No reviewer requested: nobody requested and nobody reviewed, not from a bot.",
      "     Dialog when it appears, then every hour. No automatic review.",
      "  Worth another look: dialog when it appears, then every hour. No automatic review.",
      "Ignored: release pull requests between develop, staging, and master.",
    ]);
    // The hope configuration from the design, with the hotfix group also excluding release pull requests.
    expect(await readConfig(env)).toEqual({
      ...base,
      watch: parseWatchConfig({
        repositories: {
          "unicef/hope": {
            ignore: [{ base: "^(develop|staging|master)$", head: hopeLongLived }],
            rules: [
              { name: "Hotfix on master", match: { base: "^master$" }, except: { head: hopeLongLived }, remindEveryMinutes: 5, doneWhen: "approved" },
              { name: "Awaiting your review", match: { requested: "me-or-team" }, remindEveryMinutes: 60 },
              { name: "No reviewer requested", match: { requested: "nobody" }, remindEveryMinutes: 60 },
            ],
            resurface: { remindEveryMinutes: 60 },
          },
        },
      }),
    });
    expect(lines).toContain(`Saved the my-reviews settings for unicef/hope to ${configPath(env)}.`);
    expect(lines).toContain(`Edit that file to change anything this setup did not ask.`);
    // A dialog's Review button starts a review agent too, so the rules are offered without an automatic review.
    expect(lines).toContain(NEEDS);
    expect(lines).toContain(WARNING);
    expect(lines.at(-1)).toBe("Automatic reviews stay off until these rules are allowed.");
    await expect(readFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("replaces only this repository and keeps the rest of the configuration", async () => {
    const other = { rules: [{ name: "Mine", match: { requested: "me" } }] };
    await writeConfig({ ...base, watch: parseWatchConfig({ pollMinutes: 7, maxConcurrentReviews: 2, repositories: { "a/b": other, "unicef/hope": {} } }) }, env);
    const prompter = new ScriptedPrompter([
      [keepCurrent("unicef/hope"), "n"], [USE, ""], ...keep(5), ...keep(60), ...keep(60), ...keep(60), [WORKDIR, ""], [add(), ""],
    ]);

    await runWatchSetup("unicef/hope", deps(prompter));

    const config = await readConfig(env);
    expect(config).toMatchObject({ targets: ["claude"], skillRoots: { claude: "/skills" }, languages: base.languages, mode: "early" });
    expect(config?.watch).toMatchObject({ pollMinutes: 7, maxConcurrentReviews: 2, readyExpiresHours: 24 });
    expect(config?.watch?.repositories["a/b"]).toEqual(parseWatchConfig({ repositories: { "a/b": other } }).repositories["a/b"]);
    expect(config?.watch?.repositories["unicef/hope"]?.rules).toHaveLength(3);
    expect(lines[0]).toBe("This replaces the current my-reviews settings for unicef/hope.");
  });

  it("keeps the current groups of a configured repository and goes straight to the allow rules", async () => {
    const work = await checkout("git@github.com:unicef/hope.git", join(home, "hope"));
    const current = parseWatchConfig({
      repositories: {
        "unicef/hope": {
          workingDirectory: work,
          ignore: [{ labels: ["wip"] }],
          rules: [{ name: "Mine", match: { requested: "me" }, autoReview: true, debounceMinutes: 3 }],
          resurface: { notify: "none" },
        },
      },
    });
    await writeConfig({ ...base, watch: current }, env);
    const github = new ProfileGitHub(gitflow);
    const prompter = new ScriptedPrompter([[keepCurrent("unicef/hope"), ""], [add(), "y"]]);

    await runWatchSetup("unicef/hope", deps(prompter, { github }));

    expect(prompter.remaining).toEqual([]);
    expect(github.asked).toEqual([]);
    expect((await readConfig(env))?.watch).toEqual(current);
    expect(lines[0]).toBe("Kept the current groups for unicef/hope.");
    const required = requiredAllowRules({ stateDir: env.REVIEWONATOR_STATE_DIR!, workingDirectories: [work], home });
    const settings = JSON.parse(await readFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, "utf8")) as { permissions: { allow: string[] } };
    expect(settings.permissions.allow).toEqual(required);
  });

  it("keeps the current groups without asking for allow rules off macOS", async () => {
    const current = parseWatchConfig({ repositories: { "unicef/hope": { rules: [{ name: "Mine", match: { requested: "me" }, notify: "none" }] } } });
    await writeConfig({ ...base, watch: current }, env);
    const prompter = new ScriptedPrompter([[keepCurrent("unicef/hope"), "y"]]);

    await runWatchSetup("unicef/hope", deps(prompter, { platform: "linux" }));

    expect(prompter.remaining).toEqual([]);
    expect((await readConfig(env))?.watch).toEqual(current);
    expect(lines).toEqual(["Kept the current groups for unicef/hope."]);
  });

  it("turning on an automatic review and accepting adds the allow rules", async () => {
    const work = await checkout("git@github.com:unicef/hope.git", join(home, "hope"));
    const prompter = new ScriptedPrompter([
      [USE, ""],
      ...keep(5),
      [DIALOG, ""], [remind(60), ""], [AUTO, "y"], [BROWSER, "y"], [DEBOUNCE, "15"],
      ...keep(60), ...keep(60),
      [WORKDIR, "~/hope"],
      [add(), "y"],
    ]);

    await runWatchSetup("unicef/hope", deps(prompter));

    expect(prompter.remaining).toEqual([]);
    const saved = await savedRepository("unicef/hope");
    expect(saved?.workingDirectory).toBe(work);
    expect(saved?.rules[1]).toMatchObject({ name: "Awaiting your review", autoReview: true, openBrowser: true, debounceMinutes: 15 });
    // A private repository reviews every author.
    expect(saved?.rules[1]?.autoReviewAuthors).toBeUndefined();
    expect(saved?.rules.filter((rule) => rule.autoReview)).toHaveLength(1);
    const required = requiredAllowRules({ stateDir: env.REVIEWONATOR_STATE_DIR!, workingDirectories: [work], home });
    expect(required).toContain("Read(~/hope/**)");
    const warning = lines.indexOf(WARNING);
    expect(lines.slice(warning - required.length - 1, warning)).toEqual(["Automatic reviews need these Claude Code permissions:", ...required.map((rule) => `  ${rule}`)]);
    const settings = JSON.parse(await readFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, "utf8")) as { permissions: { allow: string[] } };
    expect(settings.permissions.allow).toEqual(required);
    expect(lines.at(-1)).toBe(`Added them to ${env.REVIEWONATOR_CLAUDE_SETTINGS}.`);
  });

  it("lists only the allow rules that are missing and adds those", async () => {
    const required = requiredAllowRules({ stateDir: env.REVIEWONATOR_STATE_DIR!, workingDirectories: [], home });
    await mkdir(join(home, ".claude"));
    await writeFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, JSON.stringify({ permissions: { allow: [...required.slice(1), "Bash(ls:*)"] } }));
    const prompter = new ScriptedPrompter([
      [USE, ""], ...keep(5), [DIALOG, ""], [remind(60), ""], [AUTO, "y"], [BROWSER, ""], [DEBOUNCE, ""], ...keep(60), ...keep(60), [WORKDIR, ""],
      [`Add them to ${env.REVIEWONATOR_CLAUDE_SETTINGS}? [y/N] `, "yes"],
    ]);

    await runWatchSetup("unicef/hope", deps(prompter));

    expect(prompter.remaining).toEqual([]);
    const warning = lines.indexOf(WARNING);
    expect(lines.slice(warning - 2, warning)).toEqual(["Automatic reviews need these Claude Code permissions:", `  ${required[0]}`]);
    const settings = JSON.parse(await readFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, "utf8")) as { permissions: { allow: string[] } };
    expect(settings.permissions.allow).toEqual([...required.slice(1), "Bash(ls:*)", required[0]]);
  });

  it("declining the allow rules leaves the settings untouched", async () => {
    await mkdir(join(home, ".claude"));
    const original = '{\n  "theme": "dark"\n}\n';
    await writeFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, original);
    const prompter = new ScriptedPrompter([
      [USE, ""], [DIALOG, ""], [remind(5), ""], [AUTO, "yes"], [BROWSER, ""], [DEBOUNCE, ""], ...keep(60), ...keep(60), ...keep(60),
      [WORKDIR, ""],
      [`Add them to ${env.REVIEWONATOR_CLAUDE_SETTINGS}? [y/N] `, ""],
    ]);

    await runWatchSetup("unicef/hope", deps(prompter));

    expect(prompter.remaining).toEqual([]);
    expect(await readFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, "utf8")).toBe(original);
    expect(lines).toContain(WARNING);
    expect(lines.at(-1)).toBe("Automatic reviews stay off until these rules are allowed.");
    expect((await savedRepository("unicef/hope"))?.rules[0]).toMatchObject({ autoReview: true, openBrowser: false, debounceMinutes: 10 });
  });

  it.each([
    ["with", [[DIALOG, ""], [remind(5), ""], [AUTO, "y"], [BROWSER, ""], [DEBOUNCE, ""]]],
    ["without", keep(5)],
  ] as Array<[string, Array<[string, string]>]>)("asks nothing about permissions %s an automatic review when Claude Code already allows them", async (_name, hotfix) => {
    await mkdir(join(home, ".claude"));
    const required = requiredAllowRules({ stateDir: env.REVIEWONATOR_STATE_DIR!, workingDirectories: [], home });
    await writeFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, JSON.stringify({ permissions: { allow: required } }));
    const prompter = new ScriptedPrompter([[USE, ""], ...hotfix, ...keep(60), ...keep(60), ...keep(60), [WORKDIR, ""]]);

    await runWatchSetup("unicef/hope", deps(prompter));

    expect(prompter.remaining).toEqual([]);
    expect(lines.at(-1)).toBe("Claude Code already allows everything an automatic review needs.");
    expect(lines).not.toContain(WARNING);
  });

  it("limits automatic reviews in a public repository to members, owners, and collaborators", async () => {
    const prompter = new ScriptedPrompter([
      [USE, ""],
      [DIALOG, ""], [remind(5), ""], [AUTO, ""],
      [DIALOG, ""], [remind(60), ""], [AUTO, "y"], [BROWSER, ""], [DEBOUNCE, ""],
      ...keep(60),
      [DIALOG, ""], [remind(60), ""], [AUTO, "y"], [BROWSER, ""], [DEBOUNCE, ""],
      [WORKDIR, ""],
      [`Add them to ${env.REVIEWONATOR_CLAUDE_SETTINGS}? [y/N] `, "n"],
    ]);

    await runWatchSetup("acme/site", deps(prompter, { github: new ProfileGitHub(trunkWithLabel) }));

    const saved = await savedRepository("acme/site");
    expect(saved?.rules.map((rule) => rule.autoReviewAuthors)).toEqual([undefined, MEMBERS, undefined]);
    expect(saved?.resurface.autoReviewAuthors).toEqual(MEMBERS);
    expect(lines.filter((line) => line === PUBLIC)).toHaveLength(2);
  });

  it("keeps the proposed reminder on Enter and turns it off on 0 or never", async () => {
    const prompter = new ScriptedPrompter([
      [USE, ""],
      [DIALOG, ""], [remind(5), "soon"], [remind(5), "never"], [AUTO, ""],
      [DIALOG, ""], [remind(60), "0"], [AUTO, ""],
      [DIALOG, ""], [remind(60), "30"], [AUTO, ""],
      [DIALOG, "n"], [AUTO, ""],
      [WORKDIR, ""],
      [add(), ""],
    ]);

    await runWatchSetup("unicef/hope", deps(prompter));

    expect(prompter.remaining).toEqual([]);
    const saved = await savedRepository("unicef/hope");
    expect(saved?.rules.map((rule) => [rule.notify, rule.remindEveryMinutes])).toEqual([["dialog", undefined], ["dialog", undefined], ["dialog", 30]]);
    // Without a dialog there is nothing to repeat, so the reminder question is skipped.
    expect(saved?.resurface).toMatchObject({ notify: "none" });
  });

  it.each([
    ["off macOS", "linux" as NodeJS.Platform, ["claude", "codex"] as InstallConfig["targets"]],
    ["without Claude Code", "darwin" as NodeJS.Platform, ["codex"] as InstallConfig["targets"]],
  ])("saves the rules without dialogs or automatic reviews %s", async (_name, platform, targets) => {
    await writeConfig({ ...base, targets }, env);
    const prompter = new ScriptedPrompter([[USE, ""]]);

    await runWatchSetup("unicef/hope", deps(prompter, { platform }));

    expect(prompter.remaining).toEqual([]);
    const saved = await savedRepository("unicef/hope");
    expect(saved?.workingDirectory).toBeUndefined();
    expect(saved?.rules.map((rule) => rule.name)).toEqual(["Hotfix on master", "Awaiting your review", "No reviewer requested"]);
    expect([...saved!.rules, saved!.resurface].every((group) => group.notify === "none" && !group.autoReview)).toBe(true);
    expect(lines).toContain("     No dialog. No automatic review.");
    expect(lines).toContain("  Worth another look: no dialog. No automatic review.");
    expect(lines).toContain("Dialogs and automatic reviews need macOS and Claude Code, so these groups show only in reviewonator inbox.");
  });

  it("keeps only Awaiting your review and the ignore list when the groups are declined", async () => {
    const prompter = new ScriptedPrompter([[USE, "n"], ...keep(60), ...keep(60), [WORKDIR, ""], [add(), ""]]);

    await runWatchSetup("unicef/hope", deps(prompter));

    expect(prompter.remaining).toEqual([]);
    const saved = await savedRepository("unicef/hope");
    expect(saved?.rules).toEqual([awaiting]);
    expect(saved?.ignore).toEqual([{ base: "^(develop|staging|master)$", head: hopeLongLived }]);
    expect(lines).toContain(`Kept only Awaiting your review. Add other groups by editing ${configPath(env)}.`);
  });

  it("uses the repository of the current directory", async () => {
    const github = new ProfileGitHub(gitflow);
    const prompter = new ScriptedPrompter([[USE, ""]]);

    await runWatchSetup(undefined, deps(prompter, { github, platform: "linux" }));

    expect(github.asked).toEqual(["acme/widgets"]);
    expect(lines[0]).toBe("acme/widgets looks like this:");
  });

  it("asks for the repository when the current directory has none", async () => {
    process.env.REVIEWONATOR_TEST_GH_FAIL = "1";
    const github = new ProfileGitHub(gitflow);
    const prompter = new ScriptedPrompter([["Repository to watch (owner/repo): ", "unicef/hope"], [USE, ""]]);

    await runWatchSetup(undefined, deps(prompter, { github, platform: "linux" }));

    expect(github.asked).toEqual(["unicef/hope"]);
  });

  it.each([
    ["hope", undefined],
    ["https://github.com/unicef/hope", undefined],
    ["unicef/hope/extra", undefined],
    [undefined, "not a repo"],
    [undefined, ""],
  ])("refuses a repository that is not owner/repo (%s, answer %j)", async (argument, answer) => {
    process.env.REVIEWONATOR_TEST_GH_FAIL = "1";
    const github = new ProfileGitHub(gitflow);
    const prompter = new ScriptedPrompter(answer === undefined ? [] : [["Repository to watch (owner/repo): ", answer]]);

    await expect(runWatchSetup(argument, deps(prompter, { github })))
      .rejects.toThrow(`"${argument ?? answer}" is not a repository. Write it as owner/repo.`);
    expect(github.asked).toEqual([]);
    expect((await readConfig(env))?.watch).toBeUndefined();
  });

  it("accepts every repository name the configuration accepts, such as a managed user's login", async () => {
    const github = new ProfileGitHub(gitflow);

    await runWatchSetup("octo_emu/app.web", deps(new ScriptedPrompter([[USE, ""]]), { github, platform: "linux" }));

    expect(github.asked).toEqual(["octo_emu/app.web"]);
    expect(await savedRepository("octo_emu/app.web")).toBeDefined();
  });

  it("needs reviewonator setup first", async () => {
    await rm(configPath(env));
    const github = new ProfileGitHub(gitflow);

    await expect(runWatchSetup("unicef/hope", deps(new ScriptedPrompter([]), { github })))
      .rejects.toThrow("Reviewonator is not set up yet. Run reviewonator setup first.");
    expect(github.asked).toEqual([]);
  });

  it.each([
    "git@github.com:unicef/hope.git",
    "https://github.com/unicef/hope.git",
    "https://github.com/Unicef/Hope",
    "ssh://git@github.com/unicef/hope.git",
  ])("offers the checkout from %s for ., and an empty answer keeps the clone", async (remote) => {
    const directory = await checkout(remote);
    const prompter = new ScriptedPrompter([[USE, ""], ...keep(5), ...keep(60), ...keep(60), ...keep(60), [workdirOffer(directory), ""], [add(), ""]]);

    await runWatchSetup("unicef/hope", deps(prompter, { cwd: directory }));

    expect(prompter.remaining).toEqual([]);
    expect((await savedRepository("unicef/hope"))?.workingDirectory).toBeUndefined();
  });

  it("saves the top level of the checkout for . from a subdirectory", async () => {
    const directory = await checkout("git@github.com:unicef/hope.git");
    const subdirectory = join(directory, "src", "app");
    await mkdir(subdirectory, { recursive: true });
    const prompter = new ScriptedPrompter([[USE, ""], ...keep(5), ...keep(60), ...keep(60), ...keep(60), [workdirOffer(directory), "."], [add(), ""]]);

    await runWatchSetup("unicef/hope", deps(prompter, { cwd: subdirectory }));

    expect(prompter.remaining).toEqual([]);
    expect((await savedRepository("unicef/hope"))?.workingDirectory).toBe(directory);
  });

  it("asks before using a directory that is not a checkout of the repository", async () => {
    const other = await checkout("git@github.com:unicef/other.git");
    const plain = join(home, "plain");
    await mkdir(plain);
    const prompter = new ScriptedPrompter([
      [USE, ""], ...keep(5), ...keep(60), ...keep(60), ...keep(60),
      [WORKDIR, "missing"],
      [WORKDIR, "."],
      [ANYWAY, ""],
      [WORKDIR, "~/plain"],
      [ANYWAY, "n"],
      [WORKDIR, ""],
      [add(), ""],
    ]);

    await runWatchSetup("unicef/hope", deps(prompter, { cwd: other }));

    expect(prompter.remaining).toEqual([]);
    expect(lines).toContain(`${join(other, "missing")} is not a directory.`);
    expect(lines).toContain(`${other} is not a checkout of unicef/hope.`);
    expect(lines).toContain(`${plain} is not a checkout of unicef/hope.`);
    expect((await savedRepository("unicef/hope"))?.workingDirectory).toBeUndefined();
  });

  it("uses a checkout of another repository, such as a fork, after a yes, as an absolute path", async () => {
    const fork = await checkout("git@github.com:someone/hope.git");
    const prompter = new ScriptedPrompter([[USE, ""], ...keep(5), ...keep(60), ...keep(60), ...keep(60), [WORKDIR, "."], [ANYWAY, "y"], [add(), ""]]);

    await runWatchSetup("unicef/hope", deps(prompter, { cwd: fork }));

    expect(prompter.remaining).toEqual([]);
    expect((await savedRepository("unicef/hope"))?.workingDirectory).toBe(fork);
  });

  it("lists the rules for every watched repository's working directory", async () => {
    const other = join(home, "other");
    await mkdir(other);
    await writeConfig({ ...base, watch: parseWatchConfig({ repositories: { "a/b": { workingDirectory: other } } }) }, env);
    const prompter = new ScriptedPrompter([[USE, ""], ...keep(5), ...keep(60), ...keep(60), ...keep(60), [WORKDIR, ""], [add(), "y"]]);

    await runWatchSetup("unicef/hope", deps(prompter));

    expect(prompter.remaining).toEqual([]);
    const required = requiredAllowRules({ stateDir: env.REVIEWONATOR_STATE_DIR!, workingDirectories: [other], home });
    expect(lines).toContain("  Read(~/other/**)");
    const settings = JSON.parse(await readFile(env.REVIEWONATOR_CLAUDE_SETTINGS!, "utf8")) as { permissions: { allow: string[] } };
    expect(settings.permissions.allow).toEqual(required);
  });

  it("reads the profile through the real gh client", async () => {
    const prompter = new ScriptedPrompter([[USE, ""]]);

    await runWatchSetup("acme/widgets", deps(prompter, { github: new WatchGitHub(runner), platform: "linux" }));

    expect(lines.slice(0, 3)).toEqual([
      "acme/widgets looks like this:",
      "  Pull requests go into main, with no release pull requests between long-lived branches.",
      "  Nothing in the last merged pull request looks like a hotfix.",
    ]);
    expect((await savedRepository("acme/widgets"))?.rules.map((rule) => rule.name)).toEqual(["Awaiting your review", "No reviewer requested"]);
  });
});
