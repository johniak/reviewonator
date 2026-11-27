import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CommandRunner } from "../platform/command";
import { liveStateDirectory } from "../server/live-state";
import type { RepositoryWatch } from "./config";

/** A clone's own configuration can run commands (core.fsmonitor, hooks), so every git command here turns them off. */
const SAFE_GIT = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

async function run(runner: CommandRunner, command: string, args: string[], name: string): Promise<void> {
  const result = await runner.run(command, args);
  if (result.exitCode !== 0) throw new Error(`${name} failed: ${result.stderr.trim()}`);
}

const git = (runner: CommandRunner, directory: string, args: string[]) =>
  run(runner, "git", [...SAFE_GIT, "-C", directory, ...args], `git ${args[0]}`);

/**
 * The directory the agent reviews in: the configured one, which is only read, or a shallow base clone kept at the
 * default branch. The clone is reset and cleaned before each review, so nothing a review left in it reaches the next.
 */
export async function prepareContextDirectory(
  runner: CommandRunner,
  repo: string,
  repoWatch: RepositoryWatch,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  if (repoWatch.workingDirectory) return repoWatch.workingDirectory;
  const directory = join(liveStateDirectory(env), "watch", "clones", repo.replace("/", "__"));
  // A clone that stopped halfway leaves a directory without .git, so only a finished clone is renamed into place.
  if (!existsSync(join(directory, ".git"))) {
    const temporary = `${directory}.${process.pid}.tmp`;
    await mkdir(dirname(directory), { recursive: true });
    await rm(temporary, { recursive: true, force: true });
    try {
      await run(runner, "gh", ["repo", "clone", repo, temporary, "--", "--depth", "1"], `gh repo clone ${repo}`);
      await rm(directory, { recursive: true, force: true });
      await rename(temporary, directory);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  await git(runner, directory, ["fetch", "--depth", "1", "origin", "HEAD"]);
  await git(runner, directory, ["reset", "--hard", "FETCH_HEAD"]);
  await git(runner, directory, ["clean", "-ffdx"]);
  return directory;
}
