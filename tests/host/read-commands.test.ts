import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { DiscussionEntry } from "../../src/domain/discussion";
import type { Issue } from "../../src/domain/issue";
import type { Check, PullRequestOverview } from "../../src/domain/pull-request";
import { runReadCommand } from "../../src/host/read-commands";
import { UnsupportedByHostError, type HostReader, type PullRequestClone } from "../../src/host/review-host";
import { patch, prUrl } from "../fixtures";

const issueUrl = "https://github.com/acme/widgets/issues/7";

const overview: PullRequestOverview = {
  url: prUrl,
  number: 42,
  title: "Return the correct answer",
  body: "Make the answer reusable.",
  author: "octocat",
  baseRefName: "main",
  baseRefOid: "base-sha",
  headRefName: "fix-answer",
  headRefOid: "head-sha",
  headFetchRef: "refs/pull/42/head",
  state: "open",
  isDraft: false,
  labels: ["bug"],
  commits: [],
  files: [{ path: "src/example.ts", additions: 2, deletions: 1 }],
  linkedIssues: [{ url: issueUrl, title: "The answer is wrong" }],
};

const entries: DiscussionEntry[] = [{
  id: "inline-12",
  kind: "inline",
  author: "reviewer",
  body: "This value should not be hard-coded.",
  createdAt: "2026-07-14T12:26:00Z",
  url: `${prUrl}#discussion_r12`,
  path: "src/example.ts",
  line: 2,
  side: "RIGHT",
  resolved: false,
  outdated: false,
}];

const issue: Issue = {
  url: issueUrl,
  number: 7,
  title: "The answer is wrong",
  body: "It should be 42.",
  state: "open",
  author: "reporter",
  comments: [],
};

const checks: Check[] = [{ name: "test", state: "failed", workflow: "CI", url: "https://ci.example/1" }];

const clone: PullRequestClone = { directory: "/tmp/review", headOid: "head-sha", mergeBaseOid: "merge-base-sha" };

/** A host that can only do what every host must do. */
class MinimalReader implements HostReader {
  readonly name: string = "Tiny Git";
  readonly calls: string[] = [];

  async verifyPrerequisites() { this.calls.push("verifyPrerequisites"); }
  async loadOverview(url: string) { this.calls.push(`loadOverview ${url}`); return overview; }
  async loadPatch(url: string) { this.calls.push(`loadPatch ${url}`); return patch; }
  async loadDiscussion(url: string) { this.calls.push(`loadDiscussion ${url}`); return entries; }
}

class FakeReader extends MinimalReader implements HostReader {
  override readonly name = "GitHub";

  async loadIssue(url: string) { this.calls.push(`loadIssue ${url}`); return issue; }
  async loadChecks(url: string) { this.calls.push(`loadChecks ${url}`); return checks; }
  async loadFile(url: string, path: string, revision: "head" | "base") {
    this.calls.push(`loadFile ${url} ${path} ${revision}`);
    return "export const answer = 42;\n";
  }
  async clonePullRequest(url: string, directory: string) {
    this.calls.push(`clonePullRequest ${url} ${directory}`);
    return clone;
  }
}

async function readFrom(reader: HostReader, positionals: string[], flags: { base?: boolean } = {}) {
  let output = "";
  await runReadCommand(positionals, flags, { hostFor: () => reader, write: (text) => { output += text; } });
  return output;
}

async function read(...positionals: string[]) {
  const reader = new FakeReader();
  return { reader, output: await readFrom(reader, positionals) };
}

describe("read commands for the review agent", () => {
  it("prints the pull request overview as JSON after checking the host's prerequisites", async () => {
    const { reader, output } = await read("pr", "view", prUrl);

    expect(JSON.parse(output)).toEqual({ host: "GitHub", ...overview, unsupported: [] });
    expect(output.endsWith("}\n")).toBe(true);
    expect(reader.calls).toEqual(["verifyPrerequisites", `loadOverview ${prUrl}`]);
  });

  it("prints the checks as JSON", async () => {
    const { reader, output } = await read("pr", "checks", prUrl);

    expect(JSON.parse(output)).toEqual(checks);
    expect(reader.calls).toEqual(["verifyPrerequisites", `loadChecks ${prUrl}`]);
  });

  it("prints a file of the head, or of the base with --base, exactly as the host returned it", async () => {
    const reader = new FakeReader();

    expect(await readFrom(reader, ["pr", "file", prUrl, "src/example.ts"])).toBe("export const answer = 42;\n");
    expect(await readFrom(reader, ["pr", "file", prUrl, "src/example.ts"], { base: true })).toBe("export const answer = 42;\n");
    expect(reader.calls.filter((call) => call.startsWith("loadFile"))).toEqual([
      `loadFile ${prUrl} src/example.ts head`,
      `loadFile ${prUrl} src/example.ts base`,
    ]);
  });

  it("clones the pull request into a new directory and prints where its commits are", async () => {
    const directory = join(await mkdtemp(join(tmpdir(), "reviewonator-clone-")), "review");

    const { reader, output } = await read("pr", "clone", prUrl, directory);

    expect(JSON.parse(output)).toEqual(clone);
    expect(reader.calls).toEqual(["verifyPrerequisites", `clonePullRequest ${prUrl} ${directory}`]);
  });

  it("hands the host an absolute directory", async () => {
    const { reader } = await read("pr", "clone", prUrl, "reviewonator-clone-that-does-not-exist");

    expect(reader.calls[1]).toBe(`clonePullRequest ${prUrl} ${resolve("reviewonator-clone-that-does-not-exist")}`);
  });

  it("refuses to clone into a directory that already exists", async () => {
    const existing = await mkdtemp(join(tmpdir(), "reviewonator-clone-"));
    const reader = new FakeReader();

    await expect(readFrom(reader, ["pr", "clone", prUrl, existing]))
      .rejects.toThrow(`${existing} already exists. Name a directory that does not exist yet.`);
    expect(reader.calls).toEqual([]);
  });

  describe("on a host that cannot do everything", () => {
    it("lists the commands the host cannot serve in the pull request overview", async () => {
      const output = await readFrom(new MinimalReader(), ["pr", "view", prUrl]);

      expect(JSON.parse(output)).toEqual({
        host: "Tiny Git",
        ...overview,
        unsupported: ["pr checks", "pr file", "pr clone", "issue view"],
      });
    });

    it.each([
      [["pr", "checks", prUrl]],
      [["pr", "file", prUrl, "src/example.ts"]],
      [["pr", "clone", prUrl, "/tmp/review"]],
      [["issue", "view", issueUrl]],
    ])("answers unsupported for %j without calling the host", async (positionals) => {
      const reader = new MinimalReader();

      const output = await readFrom(reader, positionals);

      expect(JSON.parse(output)).toEqual({
        status: "unsupported",
        command: positionals.slice(0, 2).join(" "),
        host: "Tiny Git",
        message: `Tiny Git cannot serve "reviewonator ${positionals.slice(0, 2).join(" ")}".`,
      });
      expect(reader.calls).toEqual([]);
    });

    it("answers unsupported when the host finds out only while reading", async () => {
      const reader = new FakeReader();
      reader.loadChecks = async () => { throw new UnsupportedByHostError("GitHub", "This GitHub server is too old to report checks."); };

      expect(JSON.parse(await readFrom(reader, ["pr", "checks", prUrl]))).toEqual({
        status: "unsupported",
        command: "pr checks",
        host: "GitHub",
        message: "This GitHub server is too old to report checks.",
      });
    });
  });

  it("prints the diff exactly as the host returned it", async () => {
    const { reader, output } = await read("pr", "diff", prUrl);

    expect(output).toBe(patch);
    expect(reader.calls).toEqual(["verifyPrerequisites", `loadPatch ${prUrl}`]);
  });

  it("prints the discussion as JSON", async () => {
    const { output } = await read("pr", "discussion", prUrl);

    expect(JSON.parse(output)).toEqual(entries);
  });

  it("prints an issue as JSON", async () => {
    const { reader, output } = await read("issue", "view", issueUrl);

    expect(JSON.parse(output)).toEqual(issue);
    expect(reader.calls).toEqual(["verifyPrerequisites", `loadIssue ${issueUrl}`]);
  });

  it("explains the usage for an unknown action, a missing URL, or the wrong number of arguments", async () => {
    for (const positionals of [
      ["pr"], ["pr", "merge", prUrl], ["pr", "view"], ["pr", "view", prUrl, "extra"], ["issue", "close", issueUrl],
      ["pr", "file", prUrl], ["pr", "file", prUrl, "a.ts", "b.ts"], ["pr", "clone", prUrl],
    ]) {
      const reader = new FakeReader();
      await expect(readFrom(reader, positionals)).rejects.toThrow("reviewonator pr file <PR_URL> <PATH> [--base]");
      expect(reader.calls).toEqual([]);
    }
  });

  it("accepts --base only where it means something", async () => {
    const reader = new FakeReader();

    await expect(readFrom(reader, ["pr", "diff", prUrl], { base: true })).rejects.toThrow("reviewonator pr file <PR_URL> <PATH> [--base]");
    expect(reader.calls).toEqual([]);
  });

  it("stops before reading when the host's prerequisites are missing", async () => {
    const reader = new FakeReader();
    reader.verifyPrerequisites = async () => { throw new Error("GitHub CLI is not authenticated. Run: gh auth login"); };
    let output = "";

    await expect(runReadCommand(["pr", "view", prUrl], {}, { hostFor: () => reader, write: (text) => { output += text; } }))
      .rejects.toThrow("gh auth login");
    expect(output).toBe("");
    expect(reader.calls).toEqual([]);
  });
});
