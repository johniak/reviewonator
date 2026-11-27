// @vitest-environment node
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandRunner } from "../../src/platform/command";
import { prepareContextDirectory } from "../../src/watch/clone";

function recorder(): CommandRunner & { calls: string[][] } {
  const calls: string[][] = [];
  return { calls, async run(command, args) { calls.push([command, ...args]); return { stdout: "", stderr: "", exitCode: 0 }; } };
}

const watch = { ignore: [], rules: [] } as never;

describe("prepareContextDirectory", () => {
  it("returns a configured working directory untouched", async () => {
    const runner = recorder();
    expect(await prepareContextDirectory(runner, "o/r", { ...(watch as object), workingDirectory: "/work/r" } as never, {})).toBe("/work/r");
    expect(runner.calls).toEqual([]);
  });

  it("clones on first use, then fetches and resets", async () => {
    const state = await mkdtemp(join(tmpdir(), "rr-clone-"));
    const env = { REVIEWONATOR_STATE_DIR: state };
    const dir = join(state, "watch", "clones", "o__r");
    const runner = recorder();
    expect(await prepareContextDirectory(runner, "o/r", watch, env)).toBe(dir);
    expect(runner.calls).toEqual([
      ["gh", "repo", "clone", "o/r", dir, "--", "--depth", "1"],
      ["git", "-C", dir, "fetch", "--depth", "1", "origin", "HEAD"],
      ["git", "-C", dir, "reset", "--hard", "FETCH_HEAD"],
    ]);
  });

  it("skips the clone when the directory exists", async () => {
    const state = await mkdtemp(join(tmpdir(), "rr-clone-"));
    const dir = join(state, "watch", "clones", "o__r");
    await mkdir(dir, { recursive: true });
    const runner = recorder();
    await prepareContextDirectory(runner, "o/r", watch, { REVIEWONATOR_STATE_DIR: state });
    expect(runner.calls.map((call) => call[1])).toEqual(["-C", "-C"]);
  });

  it("fails with the command output", async () => {
    const state = await mkdtemp(join(tmpdir(), "rr-clone-"));
    const runner: CommandRunner = { async run() { return { stdout: "", stderr: "no access", exitCode: 1 }; } };
    await expect(prepareContextDirectory(runner, "o/r", watch, { REVIEWONATOR_STATE_DIR: state })).rejects.toThrow(/no access/);
  });
});
