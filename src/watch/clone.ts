import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CommandRunner } from "../platform/command";
import { liveStateDirectory } from "../server/live-state";
import type { RepositoryWatch } from "./config";

async function run(runner: CommandRunner, command: string, args: string[]): Promise<void> {
  const result = await runner.run(command, args);
  if (result.exitCode !== 0) {
    throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed: ${result.stderr.trim()}`);
  }
}

/** The directory the agent reviews in: the configured one, or a shallow base clone kept at the default branch. */
export async function prepareContextDirectory(
  runner: CommandRunner,
  repo: string,
  repoWatch: RepositoryWatch,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  if (repoWatch.workingDirectory) return repoWatch.workingDirectory;
  const directory = join(liveStateDirectory(env), "watch", "clones", repo.replace("/", "__"));
  if (!existsSync(directory)) {
    await mkdir(dirname(directory), { recursive: true });
    await run(runner, "gh", ["repo", "clone", repo, directory, "--", "--depth", "1"]);
  }
  await run(runner, "git", ["-C", directory, "fetch", "--depth", "1", "origin", "HEAD"]);
  await run(runner, "git", ["-C", directory, "reset", "--hard", "FETCH_HEAD"]);
  return directory;
}
