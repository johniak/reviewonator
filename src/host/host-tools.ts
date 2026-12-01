import type { CommandRunner } from "../platform/command";
import type { PullRequestClone } from "./review-host";

export function isMissingExecutable(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

const maximumTextFileSize = 2 * 1024 * 1024;

export function validateTextFile(contents: string, path: string): string {
  if (contents.includes("\0")) {
    throw new Error(`${path} is a binary file, so its text cannot be shown.`);
  }
  if (new TextEncoder().encode(contents).byteLength > maximumTextFileSize) {
    throw new Error(`${path} is larger than 2 MB, the most Reviewonator reads of one file.`);
  }
  return contents;
}

/** Refuses a path that could leave the repository once it becomes part of an API address. */
export function assertRepositoryPath(path: string): void {
  if (path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error("Expected the path of a file in the repository, such as src/app.ts");
  }
}

export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** git must never stop to ask for a password: nobody is there to answer. */
export const cloneEnvironment = { GIT_TERMINAL_PROMPT: "0" };

// A clone holds code nobody has reviewed yet, so git must not run a hook or a file-system monitor there.
const safeGit = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

// Git LFS would download files with git's own credentials during a checkout, past the host's CLI.
// Its files stay pointers instead.
const withoutLfs = ["-c", "filter.lfs.smudge=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false"];

/**
 * Finishes a clone made with `--no-checkout`: checks out the fetched head of the pull request and finds its merge base.
 * Everything here is local, so nothing reaches the host past its CLI.
 */
export async function checkOutPullRequestHead(
  runner: CommandRunner,
  directory: string,
  headRef: string,
  baseRef: string,
): Promise<PullRequestClone> {
  const git = async (...args: string[]) => {
    const result = await runner.run("git", ["-C", directory, ...safeGit, ...args]);
    if (result.exitCode !== 0) throw new Error(`The clone in ${directory} is incomplete. ${result.stderr.trim()}`.trim());
    return result.stdout.trim();
  };
  await git(...withoutLfs, "checkout", "--quiet", "--detach", headRef);
  const headOid = await git("rev-parse", "HEAD");
  const mergeBaseOid = await git("merge-base", "HEAD", baseRef);
  return { directory, headOid, mergeBaseOid };
}
